import assert from "node:assert/strict";
import { test } from "node:test";
import type { PayerChain } from "~/queries/payouts";
import { monthChange } from "./month-change";

const payer = (status: PayerChain["status"], bills: [string, number][], templateId = "a") =>
  ({ templateId, status, invoiceAt: bills.map(([at]) => `${at}T12:00:00Z`), invoiceCents: bills.map(([, c]) => c) }) as PayerChain;

test("The steps add up to the change, each payer in one", () => {
  const r = monthChange(
    [
      payer("new", [["2026-12-10", 500]]),
      payer("returning", [["2026-11-10", 100], ["2026-12-10", 300]]),
      payer("returning", [["2026-11-12", 400], ["2026-12-12", 150]]),
      payer("returning", [["2026-11-14", 70], ["2026-12-14", 70]]),
      payer("returning", [["2026-10-05", 90], ["2026-12-05", 80]]),
      payer("skipped", [["2026-11-05", 250]]),
      payer("new", [["2026-12-20", 999]], "untracked"),
    ],
    "2026-12-26T13:00:00Z",
  );
  assert.deepEqual(r.steps, {
    first: { cents: 500, payers: 1 },
    more: { cents: 200, payers: 1 },
    back: { cents: 80, payers: 1 },
    timing: { cents: 0, payers: 0 },
    less: { cents: -250, payers: 1 },
    missed: { cents: -250, payers: 1 },
  });
  assert.deepEqual([r.previous, r.current], [820, 1100]);
  assert.equal(Object.values(r.steps).reduce((s, x) => s + x.cents, 0), r.current - r.previous);
});

test("A 31-day billing month is timing, not a payer lost or won back", () => {
  // Billed on the 25th: at noon on the 24th the last invoice is 30 days old.
  const due = monthChange([payer("new", [["2026-12-25", 200]])], "2027-01-24T13:00:00Z");
  assert.deepEqual(due.steps.timing, { cents: -200, payers: 1 });
  // Sixty-one days back and thirty: the earlier one fell off the far edge.
  const kept = monthChange([payer("returning", [["2026-10-25", 200], ["2026-11-25", 200]])], "2026-12-25T11:00:00Z");
  assert.deepEqual(kept.steps.timing, { cents: 200, payers: 1 });
});
