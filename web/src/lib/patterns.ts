import { DAY, FAIR_CHANCE_DAYS } from "~/lib/catalog";
import type { TimelineResponse, TimelineTemplate } from "~/queries/analytics";
import { PSEUDO_TEMPLATE_IDS, type PayoutTemplateTotal } from "~/queries/payouts";

export const utc = (date: string) => Date.parse(date.slice(0, 10));
export const monthStart = (end: string) => new Date(utc(end) - 29 * DAY).toISOString().slice(0, 10);

/** Money includes today and the 29 preceding UTC dates. Keep the recalculated
 * per-template figures local to Patterns, leaving Railway's cached figures alone. */
export function patternsTimeline(data: TimelineResponse): TimelineResponse {
  const end = data.points.at(-1)?.date ?? data.sampledAt.slice(0, 10);
  const from = monthStart(end);
  return {
    ...data,
    templates: data.templates.map((t) => ({
      ...t,
      earned30d: t.activity.reduce((s, a) => a.date >= from && a.date <= end ? s + a.earnedCents : s, 0) / 100,
    })),
  };
}

export const MILESTONES = [30, 60, 90] as const;

/** Whole UTC dates from publication. A gap across the cutoff makes that
 * total unknowable, even if a later snapshot recovers the missed earnings. */
export function earningsByAge(data: TimelineResponse, templates: TimelineTemplate[]) {
  const tracked = Date.parse(data.trackedSince);
  const now = Date.parse(data.sampledAt);
  return MILESTONES.map((days) => {
    let count = 0;
    let cents = 0;
    for (const t of templates) {
      if (!t.publishedAt) continue;
      const published = Date.parse(t.publishedAt);
      if (published < tracked || Date.parse(t.firstSeenAt) - published >= DAY) continue;
      const start = utc(t.publishedAt);
      const end = start + days * DAY;
      if (end > now || data.gaps.some((g) => Date.parse(g.from) < end && Date.parse(g.to) >= end)) continue;
      count++;
      for (const a of t.activity) {
        const date = utc(a.date);
        if (date >= start && date < end) cents += a.earnedCents;
      }
    }
    return { days, count, mean: count ? cents / count / 100 : null };
  });
}

/** Day 14 is the decision point. Exclude templates already paid by then,
 * missing launch data, disrupted early counts, and incomplete outcomes. */
export function deploymentFrequency(data: TimelineResponse) {
  const groups = ["None", "One", "Two or more"].map((label) => ({ label, count: 0, paid: 0 }));
  const now = Date.parse(data.sampledAt);
  for (const t of data.templates) {
    if (!t.publishedAt || !t.deploymentsSince) continue;
    const published = Date.parse(t.publishedAt);
    const start = utc(t.publishedAt);
    const cutoff = start + 14 * DAY;
    const end = start + FAIR_CHANCE_DAYS * DAY;
    if (published < Date.parse(data.trackedSince) || Date.parse(t.deploymentsSince) - published >= DAY || end > now) continue;
    if (data.gaps.some((g) => Date.parse(g.from) < cutoff && Date.parse(g.to) >= published)) continue;
    const paid = t.firstPaidAt ? Date.parse(t.firstPaidAt) : Infinity;
    if (paid < cutoff) continue;
    const n = t.activity.filter((a) => a.newDeployments && utc(a.date) >= start && utc(a.date) < cutoff).length;
    const group = groups[Math.min(n, 2)];
    group.count++;
    if (paid < end) group.paid++;
  }
  return groups;
}

/** A template's kickback so far at the end of each day of its life, day 0
 * the day it was published; null for days before we tracked it, whose
 * earnings are known only as a sum. */
export function kickbackPath(t: TimelineTemplate, data: TimelineResponse): (number | null)[] {
  if (!t.publishedAt) return [];
  const start = utc(t.publishedAt);
  const age = Math.floor((utc(data.sampledAt) - start) / DAY);
  const tracked = Math.max(0, Math.floor((utc(t.firstSeenAt) - start) / DAY));
  const daily = Array<number>(age + 1).fill(0);
  let sum = 0;
  for (const a of t.activity) {
    daily[Math.min(age, Math.max(0, (utc(a.date) - start) / DAY))] += a.earnedCents;
    sum += a.earnedCents;
  }
  // What it had earned when tracking began: its lifetime less every rise since.
  let cents = Math.max(0, t.lifetimeCents - sum);
  return daily.map((d, day) => {
    cents += d;
    return day < tracked ? null : cents / 100;
  });
}

export function invoiceRevenue(rows: PayoutTemplateTotal[]) {
  let first = 0;
  let repeat = 0;
  let unmatched = 0;
  for (const t of rows) {
    if (PSEUDO_TEMPLATE_IDS.has(t.templateId)) {
      unmatched += t.cents;
      continue;
    }
    first += t.firstInvoiceCents;
    repeat += t.cents - t.firstInvoiceCents;
  }
  return { first, repeat, unmatched };
}
