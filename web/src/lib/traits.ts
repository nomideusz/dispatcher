import { GROUPS } from "~/components/chart-kit";
import { DAY, earned30, FAIR_CHANCE_DAYS, inUse, lifeOf, paidCurve, payerStats } from "~/lib/catalog";
import { KINDS, ORIGINS, type TimelineResponse, type TimelineTemplate } from "~/queries/analytics";
import type { CandidateGroup } from "~/queries/candidates";
import type { PayerChain } from "~/queries/payouts";

export const kindLabel = (k: string) => KINDS.find((x) => x.key === k)?.label ?? "Unsorted";
export const originLabel = (k: string) => ORIGINS.find((x) => x.key === k)?.label ?? "Unsorted";

/** Under this many templates old enough, a row has no typical figure. */
const MIN_MATURE = 3;
/** Days in which a new template shows its first projects. */
const EARLY_DAYS = 14;
/** Two shares this many standard errors apart differ by more than luck. */
const APART = 2;

/** Templates that share something, and how they do at the same age. */
export type TraitRow = {
  label: string;
  templates: number;
  /** Templates at least FAIR_CHANCE_DAYS old, and how many of them had paid by that day. */
  old: number;
  oldPaid: number;
  /** Share paid by day FAIR_CHANCE_DAYS, by paidCurve; null under five that old. */
  paid: number | null;
  /** Mean kickback in a template's first FAIR_CHANCE_DAYS, over those that
   * old less the top earner, so one hit doesn't set it. */
  typical: number | null;
  earned: number;
  running: number;
  /** Payers whose second invoice fell due, and how many paid it. */
  returned: number;
  due: number;
};
export type Trait = { key: "kind" | "demand" | "origin" | "size" | "early"; title: string; hint?: string; rows: TraitRow[] };

/** Kickback in a template's first FAIR_CHANCE_DAYS, from its daily activity
 * (which needs the whole-life timeline, days=0). */
const firstDays = (t: TimelineTemplate) => {
  const pub = Date.parse(`${t.publishedAt!.slice(0, 10)}T00:00:00Z`);
  return t.activity.reduce((n, a) => ((Date.parse(`${a.date}T00:00:00Z`) - pub) / DAY < FAIR_CHANCE_DAYS ? n + a.earnedCents / 100 : n), 0);
};

function row(label: string, ts: TimelineTemplate[], payers: PayerChain[], now: number): TraitRow {
  const life = ts.flatMap((t) => lifeOf(t, now) ?? []);
  const old = life.filter((l) => l.age >= FAIR_CHANCE_DAYS);
  const firsts = ts
    .filter((t) => t.publishedAt && (now - Date.parse(t.publishedAt)) / DAY >= FAIR_CHANCE_DAYS)
    .map(firstDays)
    .sort((a, b) => b - a)
    .slice(1);
  const ids = new Set(ts.map((t) => t.templateId));
  const p = payerStats(payers.filter((c) => ids.has(c.templateId)));
  return {
    label,
    templates: ts.length,
    old: old.length,
    oldPaid: old.filter((l) => l.paid != null && l.paid <= FAIR_CHANCE_DAYS).length,
    paid: paidCurve(life, FAIR_CHANCE_DAYS)[FAIR_CHANCE_DAYS].share,
    typical: firsts.length + 1 >= MIN_MATURE ? firsts.reduce((s, v) => s + v, 0) / firsts.length : null,
    earned: ts.reduce((s, t) => s + earned30(t), 0),
    running: ts.reduce((s, t) => s + inUse(t), 0),
    returned: p.returned,
    due: p.due,
  };
}

/** New projects in a template's first two weeks; null when we can't know:
 * younger than that, published before tracking, or a collection gap fell
 * inside, whose projects all land on the day collection resumed. */
function earlyProjects(t: TimelineTemplate, data: TimelineResponse, now: number) {
  if (!t.publishedAt) return null;
  const from = Date.parse(t.publishedAt);
  const to = from + EARLY_DAYS * DAY;
  if (to > now || from < Date.parse(data.trackedSince)) return null;
  if (data.gaps.some((g) => Date.parse(g.from) < to && Date.parse(g.to) > from && Date.parse(g.to) - Date.parse(g.from) >= 2 * DAY)) return null;
  const day = Date.parse(`${t.publishedAt.slice(0, 10)}T00:00:00Z`);
  return t.activity.reduce((n, a) => (Date.parse(`${a.date}T00:00:00Z`) < day + EARLY_DAYS * DAY ? n + a.newProjects : n), 0);
}

/** The catalog cut by what a template is and how it started, so the cuts
 * compare on one figure: the share that has paid by day FAIR_CHANCE_DAYS.
 * Without the market read there is no demand cut. */
export function traitsOf(data: TimelineResponse, payers: PayerChain[], market: CandidateGroup[] | undefined): Trait[] {
  const now = Date.parse(data.sampledAt);
  const cut = (labels: [string, (t: TimelineTemplate) => boolean][]) =>
    labels.map(([label, has]) => row(label, data.templates.filter(has), payers, now)).filter((r) => r.templates > 0);
  const byPaid = (rows: TraitRow[]) => [...rows].sort((a, b) => (b.paid ?? -1) - (a.paid ?? -1));

  const known = <T extends string>(all: readonly { key: T; label: string }[], of: (t: TimelineTemplate) => string) =>
    byPaid(cut([
      ...all.map((k): [string, (t: TimelineTemplate) => boolean] => [k.label, (t) => of(t) === k.key]),
      ["Unsorted", (t) => !all.some((k) => k.key === of(t))],
    ]));

  const others = new Map<string, number>();
  for (const g of market ?? [])
    for (const id of g.ours) others.set(id, Math.max(others.get(id) ?? 0, g.recent - g.ourRecent));
  const demand = (from: number, to: number) => (t: TimelineTemplate) => {
    const n = others.get(t.templateId);
    return n != null && n >= from && n < to;
  };
  const early = new Map(data.templates.map((t) => [t.templateId, earlyProjects(t, data, now)]));

  return [
    { key: "kind", title: "What it's for", rows: known(KINDS, (t) => t.kind) },
    ...(market
      ? [{
          key: "demand" as const,
          title: "New projects on others' listings of the app, last 90 days",
          hint: "What other creators' templates of the same app draw today, from the daily market read",
          rows: cut([["100 or more", demand(100, Infinity)], ["20–99", demand(20, 100)], ["1–19", demand(1, 20)], ["None", demand(0, 1)]]),
        }]
      : []),
    { key: "origin", title: "Original or competitive", rows: known(ORIGINS, (t) => t.origin) },
    { key: "size", title: "How many services", rows: cut(GROUPS.map((g) => [g.label, (t) => g.has(t.services)])) },
    {
      key: "early",
      title: "New projects in its first two weeks",
      hint: "Templates published since tracking began and at least 14 days old. An early sign, not something to choose",
      rows: cut([
        ["Two or more", (t) => (early.get(t.templateId) ?? -1) >= 2],
        ["One", (t) => early.get(t.templateId) === 1],
        ["None", (t) => early.get(t.templateId) === 0],
      ]),
    },
  ];
}

/** Whether two shares, k of n each, differ by too much to be luck. */
export function differ(k1: number, n1: number, k2: number, n2: number) {
  if (n1 < 5 || n2 < 5) return false;
  const all = (k1 + k2) / (n1 + n2);
  const error = Math.sqrt(all * (1 - all) * (1 / n1 + 1 / n2));
  return error > 0 && Math.abs(k1 / n1 - k2 / n2) / error >= APART;
}

/** The same for two rows, from the templates old enough to have had their
 * FAIR_CHANCE_DAYS. */
export const apart = (a: TraitRow, b: TraitRow) => differ(a.oldPaid, a.old, b.oldPaid, b.old);
