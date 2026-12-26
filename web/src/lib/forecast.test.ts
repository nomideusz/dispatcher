import assert from "node:assert/strict";
import { test } from "node:test";
import type { TimelineResponse } from "~/queries/analytics";
import type { PayerChain, PayoutTemplateTotal } from "~/queries/payouts";
import { buildForecast, renewalRates } from "./forecast";

const chain = (bills: number[], patch: Partial<PayerChain> = {}): PayerChain => ({
  name: "test", templateName: "Example", templateId: "a", rank: 1,
  status: bills.length === 1 ? "new" : "returning", gaps: [],
  firstAt: "2026-10-15", secondAt: null, lastAt: "2026-11-15", nextDueAt: "2026-12-15",
  invoiceCents: bills, invoiceAt: bills.map(() => "2026-11-15"), invoices: bills.length, lastCents: bills.at(-1)!,
  totalCents: bills.reduce((s, v) => s + v, 0), ...patch,
});

test("Each invoice has one outcome, with a separate chance after a skip", () => {
  const { first, repeat, skip } = renewalRates([
    chain([100, 200, 300, 400], { gaps: [2] }),
    chain([50], { status: "skipped" }),
    chain([60], { status: "lapsed" }),
    chain([700]),
  ]);
  assert.deepEqual([first.settled, first.renewed, first.billed, first.received], [3, 1, 210, 200]);
  assert.deepEqual([repeat.settled, repeat.renewed, repeat.billed, repeat.received], [2, 1, 500, 400]);
  assert.deepEqual([skip.settled, skip.renewed, skip.billed, skip.received], [2, 1, 260, 300]);
  assert.equal(first.dollars, 2 / 5); // pooled renewals, too few to use dollars
  assert.equal(skip.dollars, 0.5);
});

test("Dollar retention includes larger bills and lost payers, while the flat scenario counts renewals", () => {
  const paid = Array.from({ length: 10 }, () => chain([100, 180]));
  const missed = Array.from({ length: 10 }, () => chain([100], { status: "skipped" }));
  const r = renewalRates([...paid, ...missed]);
  assert.equal(r.first.flat, 0.5);
  assert.equal(r.first.dollars, 0.9);
  assert.equal(r.repeat.dollars, 0.9);
  assert.equal(r.skip.dollars, 0);
});

const data = {
  sampledAt: "2026-03-01T12:00:00Z",
  templates: [
    { templateId: "a", services: 1, firstPaidAt: "2025-11-10", publishedAt: "2025-09-10" },
    { templateId: "b", services: 4, firstPaidAt: "2026-01-31", publishedAt: "2026-01-20" },
  ],
} as TimelineResponse;

test("First invoices are counted once, including multiple customers of a new earner and a short February", () => {
  const f = buildForecast(data, [
    chain([100, 250], { firstAt: "2026-02-01", nextDueAt: "2026-04-01" }),
    chain([60], { templateId: "b", firstAt: "2026-01-31", nextDueAt: "2026-03-03" }),
    chain([90], { templateId: "b", firstAt: "2026-02-02", nextDueAt: "2026-03-02" }),
    chain([8500], { templateId: "untracked", firstAt: "2026-02-15" }),
    chain([9200], { templateId: "archived", firstAt: "2026-02-25" }),
  ], [{ templateId: "a", payerCents: 350 }, { templateId: "unknown", payerCents: 600 }] as PayoutTemplateTotal[]);
  assert.equal(f.newPayers, 100);
  assert.equal(f.onPaying, 1);
  assert.equal(f.starters, 1);
  assert.equal(f.perStarter, 150);
  assert.equal(f.previous, 350);
  assert.equal(f.due, 2);
  assert.equal(f.existing, 150);
  assert.equal(f.total, f.existing + f.newPayers + f.later);
});

test("A cold start and an empty catalog never invent renewal evidence", () => {
  const f = buildForecast({ ...data, templates: [] }, [chain([900])], []);
  assert.equal(f.rates.settled, 0);
  assert.equal(f.total, 0);
  assert.equal(f.flat, 0);
});
