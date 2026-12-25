import { GROUPS, groupOf } from "~/components/chart-kit";
import { DAY, daysToPay, lifeOf, paidCurve } from "~/lib/catalog";
import type { TimelineResponse } from "~/queries/analytics";
import { PSEUDO_TEMPLATE_IDS, type PayerChain, type PayoutTemplateTotal } from "~/queries/payouts";

const H = 30;
const stage = () => ({ settled: 0, renewed: 0, billed: 0, received: 0 });
type Stage = ReturnType<typeof stage>;

function observe(s: Stage, previous: number, next: number) {
  s.settled++;
  if (next > 0) s.renewed++;
  s.billed += previous;
  s.received += next;
}

// A skipped month is a zero at the original due date. Only once the
// following cycle resolves does it also belong in the comeback sample.
export function renewalRates(payers: PayerChain[]) {
  const first = stage(), repeat = stage(), skip = stage();
  for (const p of payers) {
    const bills = p.invoiceCents;
    for (let i = 0; i < bills.length; i++) {
      const current = bills[i];
      const next = bills[i + 1];
      const due = i === 0 ? first : repeat;
      if (next != null) {
        const gap = p.gaps.includes(i + 1);
        observe(due, current, gap ? 0 : next);
        if (gap) observe(skip, current, next);
      } else if (p.status === "skipped" || p.status === "lapsed") {
        observe(due, current, 0);
        if (p.status === "lapsed") observe(skip, current, 0);
      }
    }
  }

  // With few decisions a single small first bill followed by a large
  // second one can dominate. Pool ordinary renewals until the group has
  // 20 observations. Comebacks have a different base rate, so use their
  // observed frequency alone until that sample is large enough.
  const pooled = {
    settled: first.settled + repeat.settled, renewed: first.renewed + repeat.renewed,
    billed: first.billed + repeat.billed, received: first.received + repeat.received,
  };
  function rates(group: Stage) {
    const sample = group !== skip && group.settled < 20 ? pooled : group;
    const flat = sample.settled ? sample.renewed / sample.settled : 0;
    const dollars = sample.settled >= 20 && sample.billed ? sample.received / sample.billed : flat;
    return { ...group, flat, dollars, pooled: sample !== group };
  }
  return { first: rates(first), repeat: rates(repeat), skip: rates(skip), settled: pooled.settled };
}

export function buildForecast(data: TimelineResponse, chains: PayerChain[], totals: PayoutTemplateTotal[]) {
  const now = Date.parse(data.sampledAt);
  const from = Math.floor(now / DAY) * DAY - (H - 1) * DAY;
  const catalog = new Map(data.templates
    .filter((t) => !PSEUDO_TEMPLATE_IDS.has(t.templateId))
    .map((t) => [t.templateId, t]));
  const sizes: string[] = GROUPS.map((g) => g.label);
  if (data.templates.some((t) => t.services < 1)) sizes.push("Unknown");
  const size = (t: TimelineResponse["templates"][number]) => t.services < 1 ? GROUPS.length : groupOf(t);
  const payers = chains.filter((p) => catalog.has(p.templateId));
  const rates = renewalRates(payers);
  const amounts = sizes.map(() => ({ existing: 0, newPayers: 0, previous: 0 }));
  let due = 0, flat = 0, starterCents = 0, onPaying = 0;
  // Use the earliest payment we know of, even if the snapshot observed
  // the first payment after the month turned.
  const paid = new Map([...catalog.values()].map((t) => [t.templateId, t.firstPaidAt ? Date.parse(t.firstPaidAt) : Infinity]));
  for (const p of payers) paid.set(p.templateId, Math.min(paid.get(p.templateId)!, Date.parse(p.firstAt)));
  const starters = new Set([...paid].filter(([, at]) => at >= from && at <= now).map(([id]) => id));
  for (const p of payers) {
    const group = amounts[size(catalog.get(p.templateId)!)];
    if (p.status !== "lapsed" && Date.parse(p.nextDueAt) <= now + H * DAY) {
      const r = p.status === "skipped" ? rates.skip : p.invoices > 1 ? rates.repeat : rates.first;
      due++;
      group.existing += p.lastCents * r.dollars;
      flat += p.lastCents * r.flat;
    }
    if (Date.parse(p.firstAt) >= from) {
      // A chain can already have a renewal in February. Count its first bill once.
      if (starters.has(p.templateId)) starterCents += p.invoiceCents[0];
      else {
        onPaying++;
        group.newPayers += p.invoiceCents[0];
      }
    }
  }
  for (const t of totals) {
    const template = catalog.get(t.templateId);
    const group = template && amounts[size(template)];
    if (group) group.previous += t.payerCents;
  }
  const perStarter = starters.size ? starterCents / starters.size : 0;
  const groups = sizes.map((label, i) => {
    const ts = [...catalog.values()].filter((t) => size(t) === i).map((t) => {
      const first = paid.get(t.templateId)!;
      return Number.isFinite(first) ? { ...t, firstPaidAt: new Date(first).toISOString() } : t;
    });
    const life = ts.flatMap((t) => lifeOf(t, now) ?? []);
    const curve = paidCurve(life, Math.max(0, ...life.map((l) => l.age)) + H);
    // Past the last day with enough templates (n only falls with the day),
    // assume nobody else pays.
    const thin = curve.findIndex((c) => c.share == null);
    const unpaidAt = (d: number) => 1 - (curve[thin < 0 ? d : Math.min(d, thin - 1)]?.share ?? 0);
    const unpaid = life.filter((l) => l.paid == null);
    const expected = unpaid.reduce((s, l) => {
      const remaining = unpaidAt(l.age);
      return s + (remaining > 0 ? (remaining - unpaidAt(l.age + H)) / remaining : 0);
    }, 0);
    const days = ts.flatMap((t) => daysToPay(t) ?? []).sort((a, b) => a - b);
    const { existing, newPayers, previous } = amounts[i];
    const cents = Math.round(expected * perStarter);
    return {
      label, templates: ts.length, unpaid: unpaid.length,
      paid30: curve[H]?.share ?? null,
      medianDays: days.length ? days[Math.floor(days.length / 2)] : null,
      expected, cents, existing: Math.round(existing), newPayers, previous,
      total: Math.round(existing) + newPayers + cents,
    };
  });
  const sum = (key: "existing" | "newPayers" | "previous" | "cents" | "expected" | "total") =>
    groups.reduce((s, g) => s + g[key], 0);
  return {
    rates, groups, due, existing: sum("existing"), newPayers: sum("newPayers"), onPaying,
    expected: sum("expected"), starters: starters.size, perStarter, later: sum("cents"),
    previous: sum("previous"), total: sum("total"), flat: Math.round(flat) + sum("newPayers") + sum("cents"),
  };
}
