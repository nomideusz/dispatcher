import assert from "node:assert/strict";
import { test } from "node:test";
import { buildStrategy, tiersOf } from "~/components/strategy";
import type { TimelineResponse, TimelineTemplate } from "~/queries/analytics";
import type { PayerChain, PayoutTemplateTotal } from "~/queries/payouts";
import { deploymentFrequency, earningsByAge, invoiceRevenue, kickbackPath, patternsTimeline } from "./patterns";

const template = (changes: Partial<TimelineTemplate> = {}) => ({
  templateId: "a",
  publishedAt: "2026-09-01T10:00:00Z",
  firstSeenAt: "2026-09-01T11:00:00Z",
  deploymentsSince: "2026-09-01T11:00:00Z",
  projects: 0,
  activeProjects: 0,
  running: 0,
  activity: [],
  firstPaidAt: null,
  earned30d: 0,
  previous30Cents: 0,
  ...changes,
} as TimelineTemplate);
const timeline = (templates: TimelineTemplate[]): TimelineResponse => ({
  trackedSince: "2026-08-26T09:00:00Z",
  sampledAt: "2026-12-01T12:00:00Z",
  templates,
  points: [],
  gaps: [],
  previous30Cents: 0,
  window: { days: 0, earnedCents: 0, previousEarnedCents: 0, newProjects: 0, previousNewProjects: null },
});
const day = (date: string, earnedCents = 0, newDeployments = 0) => ({ date, earnedCents, newProjects: 0, newDeployments });

test("Patterns matches Money, keeping the previous partial day and archived earnings separate", () => {
  const data = timeline([template({
    activity: [day("2026-11-01", 500), day("2026-11-02", 200), day("2026-12-01", 100)],
    previous30Cents: 180, earned30d: 99,
  })]);
  data.points = [day("2026-11-01", 500), day("2026-11-02", 200), day("2026-12-01", 130)].map((d) => ({
    ...d, projects: null, activeProjects: null, running: null, deployedTemplates: null, activeTemplates: null,
    earningTemplates: null, lifetimeCents: null, published: 1, services: 1,
  }));
  data.previous30Cents = 200;
  const normalized = patternsTimeline(data);
  assert.equal(data.templates[0].earned30d, 99);
  assert.equal(normalized.templates[0].earned30d, 3);
  const model = buildStrategy(normalized, null);
  assert.equal(model.total, 3.3);
  assert.equal(model.previous, 2);
  assert.equal(model.weeks.at(-1)?.other, 0.3);
  assert.equal(model.otherChange, 0.1);
});

test("Repeat counts change at the second invoice, even if a later cycle was skipped", () => {
  const payer = { firstAt: "2026-09-01", secondAt: "2026-11-01", lastAt: "2026-12-01", invoices: 3, nextDueAt: "2027-01-01" } as PayerChain;
  const { weeks } = buildStrategy(timeline([template()]), [payer]);
  assert.equal(weeks.find((w) => w.week === "2026-10-19")?.repeat, 0);
  assert.equal(weeks.find((w) => w.week === "2026-10-26")?.repeat, 1);
});

test("Each idle template has one outcome, distinguishing past projects and past payments", () => {
  const rows = tiersOf([template(), template({ projects: 2 }), template({ firstPaidAt: "2026-10-01" }),
    template({ publishedAt: "2026-11-20" }), template({ activeProjects: 1 })], Date.parse("2026-12-01"));
  assert.deepEqual(rows.filter((r) => r.rows.length).map((r) => [r.label, r.rows.length]), [
    ["In use, not paying", 1], ["Stopped paying", 1], ["Too young to call", 1], ["Tried, now idle", 1], ["No projects", 1],
  ]);
});

test("Age averages include zero earners, exclude incomplete launches and skip gaps at the cutoff", () => {
  const data = timeline([template({ activity: [day("2026-09-30", 600), day("2026-10-01", 400)] }),
    template(), template({ firstSeenAt: "2026-09-10" }), template({ publishedAt: "2026-10-20", firstSeenAt: "2026-10-20" }),
    template({ publishedAt: "2026-07-01" })]);
  assert.deepEqual(earningsByAge(data, data.templates).map((v) => [v.count, v.mean]), [[3, 2], [2, 5], [2, 5]]);
  data.gaps = [{ from: "2026-10-30", to: "2026-11-01" }];
  assert.equal(earningsByAge(data, data.templates)[1].mean, null);
});

test("Deployment frequency uses distinct early days, excludes early payers, late tracking and young templates", () => {
  const burst = day("2026-09-05", 0, 100);
  const data = timeline([
    template(), template({ activity: [burst, day("2026-09-15", 0, 2)] }),
    template({ activity: [burst, day("2026-09-14", 0, 1)], firstPaidAt: "2026-09-15" }),
    template({ firstPaidAt: "2026-09-10" }), template({ deploymentsSince: "2026-09-10" }),
    template({ publishedAt: "2026-11-01", deploymentsSince: "2026-11-01" }),
  ]);
  assert.deepEqual(deploymentFrequency(data).map((g) => [g.count, g.paid]), [[1, 0], [1, 0], [1, 1]]);
  data.gaps = [{ from: "2026-09-03", to: "2026-09-05" }];
  assert.ok(deploymentFrequency(data).every((g) => !g.count));
});

test("Unmatched payments stay outside first and repeat invoices", () => {
  const rows = [{ templateId: "a", cents: 100, firstInvoiceCents: 60 },
    { templateId: "untracked", cents: 25, firstInvoiceCents: 25 }] as PayoutTemplateTotal[];
  assert.deepEqual(invoiceRevenue(rows), { first: 60, repeat: 40, unmatched: 25 });
});

test("A template's path starts when tracking did, at what it had earned by then", () => {
  const data = timeline([]);
  data.sampledAt = "2026-09-05T12:00:00Z";
  const old = template({ publishedAt: "2026-08-24T10:00:00Z", firstSeenAt: "2026-08-26T09:00:00Z", lifetimeCents: 900, activity: [day("2026-08-27", 300), day("2026-09-05", 100)] });
  assert.deepEqual(kickbackPath(old, data), [null, null, 5, 8, 8, 8, 8, 8, 8, 8, 8, 8, 9]);
  assert.deepEqual(kickbackPath(template({ publishedAt: "2026-09-04T10:00:00Z", firstSeenAt: "2026-09-04T11:00:00Z", lifetimeCents: 0 }), data), [0, 0]);
});
