import { DAY } from "~/lib/catalog";
import { PSEUDO_TEMPLATE_IDS, type PayerChain } from "~/queries/payouts";

/** A payer this long without an invoice was away; less is one cycle that
 * straddled the edge of the 30 days. */
const AWAY = 45 * DAY;

export type Step = "first" | "more" | "back" | "timing" | "less" | "missed";

/** The last 30 days of invoices against the 30 before, split by what each
 * payer did. The steps add up to the difference between the two totals.
 *
 * Billing months run 28 to 31 days, so an invoice can land just inside or
 * outside a window with nothing changed: those are "timing", never a payer
 * lost or won back. */
export function monthChange(payers: PayerChain[], sampledAt: string) {
  const now = Date.parse(sampledAt);
  const from = now - 30 * DAY;
  const steps: Record<Step, { cents: number; payers: number }> = {
    first: { cents: 0, payers: 0 },
    more: { cents: 0, payers: 0 },
    back: { cents: 0, payers: 0 },
    timing: { cents: 0, payers: 0 },
    less: { cents: 0, payers: 0 },
    missed: { cents: 0, payers: 0 },
  };
  let previous = 0;
  let current = 0;
  for (const p of payers) {
    if (PSEUDO_TEMPLATE_IDS.has(p.templateId)) continue;
    let before = 0;
    let after = 0;
    let lastBefore = -Infinity;
    let firstAfter = Infinity;
    p.invoiceAt.forEach((iso, i) => {
      const at = Date.parse(iso);
      if (at > now) return;
      if (at > from) {
        after += p.invoiceCents[i];
        firstAfter = Math.min(firstAfter, at);
      } else {
        lastBefore = Math.max(lastBefore, at);
        if (at > from - 30 * DAY) before += p.invoiceCents[i];
      }
    });
    if (!before && !after) continue;
    previous += before;
    current += after;
    if (before === after) continue;
    const step: Step =
      before && after
        ? after > before ? "more" : "less"
        : after
          ? lastBefore === -Infinity ? "first" : firstAfter - lastBefore > AWAY ? "back" : "timing"
          : p.status === "skipped" || p.status === "lapsed" ? "missed" : "timing";
    steps[step].cents += after - before;
    steps[step].payers++;
  }
  return { previous, current, steps };
}
