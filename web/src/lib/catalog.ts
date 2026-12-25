import type { TimelineTemplate } from "~/queries/analytics";
import type { PayerChain } from "~/queries/payouts";

export const DAY = 86_400_000;
/** A first invoice can take a month to arrive, so by this age a template has
 * had a fair chance to show use. */
export const FAIR_CHANCE_DAYS = 45;
/** Under this, search sorts a template below unscored listings in its tier:
 * 70-74 ranks with the low band, 75 and up with the middle one (probe log,
 * measured 3 Dec). */
export const HEALTH_FLOOR = 75;

export const publishedOn = (t: TimelineTemplate) => t.publishedAt ?? t.firstSeenAt;
export const ageDays = (t: TimelineTemplate, now: number) => (now - Date.parse(publishedOn(t))) / DAY;
export const earned30 = (t: TimelineTemplate) => t.earned30d ?? 0;
/** Running instances, 0 before metrics were collected. */
export const inUse = (t: TimelineTemplate) => t.running ?? 0;
/** Someone is using it now: an instance running or a project still active.
 * A project can be active with nothing running (a sleeping or crashed
 * service), and that still counts as taken up. */
export const usedNow = (t: TimelineTemplate) => (t.running ?? 0) > 0 || t.activeProjects > 0;
/** Not in use and nothing earned in 30 days. */
export const idleNow = (t: TimelineTemplate) => earned30(t) === 0 && !usedNow(t);
/** Never paid and idle now. Project history distinguishes listings nobody
 * tried from ones whose users have since left. */
export const idleUnpaid = (t: TimelineTemplate, now: number) =>
  idleNow(t) && !t.firstPaidAt && ageDays(t, now) >= FAIR_CHANCE_DAYS;
export const notTakenUp = (t: TimelineTemplate, now: number) => idleUnpaid(t, now) && t.projects === 0;
export const triedThenIdle = (t: TimelineTemplate, now: number) => idleUnpaid(t, now) && t.projects > 0;
/** Paid at some point, but idle now. */
export const stoppedPaying = (t: TimelineTemplate) => idleNow(t) && !!t.firstPaidAt;

/** Whole days from publishing to the first kickback; null if it never paid. */
export const daysToPay = (t: TimelineTemplate) =>
  t.publishedAt && t.firstPaidAt
    ? Math.max(0, Math.floor((Date.parse(t.firstPaidAt) - Date.parse(t.publishedAt)) / DAY))
    : null;

export type Life = { age: number; paid: number | null };
export const lifeOf = (t: TimelineTemplate, now: number): Life | null =>
  t.publishedAt ? { age: Math.floor((now - Date.parse(t.publishedAt)) / DAY), paid: daysToPay(t) } : null;

/** Share paid by each day 0..last after publishing, Kaplan–Meier: each
 * day's payers over the templates still unpaid and at least that old, so a
 * young template that already paid counts now instead of once it ages past
 * the day. n is how many are that old; under min the share is null. */
export function paidCurve(life: Life[], last: number, min = 5) {
  let unpaid = 1;
  return Array.from({ length: last + 1 }, (_, day) => {
    const old = life.filter((l) => l.age >= day);
    const atRisk = old.filter((l) => l.paid == null || l.paid >= day).length;
    if (atRisk > 0) unpaid *= 1 - old.filter((l) => l.paid === day).length / atRisk;
    return { share: old.length < min ? null : 1 - unpaid, n: old.length };
  });
}

/** How a set of payer chains behaves. returned of due: chains that paid their
 * second invoice when it fell due. kept of keptDue: the same for every later
 * invoice. cameBack of skips: skipped invoices followed by one the next
 * month, over those settled either way. A payer who skips and comes back
 * counts as a miss and then as a comeback, never as on time. The same rates
 * Money's forecast renews payers by. */
export function payerStats(chains: PayerChain[]) {
  const invoices = chains.reduce((s, p) => s + p.invoices, 0);
  const cents = chains.reduce((s, p) => s + p.totalCents, 0);
  const missed = (p: PayerChain) => p.status === "skipped" || p.status === "lapsed";
  const firstGaps = chains.filter((p) => p.gaps.includes(1)).length;
  const cameBack = chains.reduce((s, p) => s + p.gaps.length, 0);
  const laterGaps = cameBack - firstGaps;
  const returned = chains.filter((p) => p.invoices >= 2).length - firstGaps;
  const kept = chains.reduce((s, p) => s + Math.max(0, p.invoices - 2), 0) - laterGaps;
  const lapsed = chains.filter((p) => p.status === "lapsed").length;
  return {
    payers: chains.length,
    active: chains.filter((p) => !missed(p)).length,
    skipped: chains.filter((p) => p.status === "skipped").length,
    lapsed,
    perInvoice: invoices > 0 ? cents / 100 / invoices : null,
    returned,
    due: returned + firstGaps + chains.filter((p) => p.invoices === 1 && missed(p)).length,
    kept,
    keptDue: kept + laterGaps + chains.filter((p) => p.invoices >= 2 && missed(p)).length,
    cameBack,
    skips: cameBack + lapsed,
  };
}
