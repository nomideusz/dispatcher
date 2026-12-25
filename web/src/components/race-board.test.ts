import assert from "node:assert/strict";
import { test } from "node:test";
import type { TimelineResponse } from "~/queries/analytics";
import type { PayerChain } from "~/queries/payouts";
import { buildRace } from "./race-board";

function cohort(publishedAt: string, scoredOn: string) {
  return Array.from({ length: 5 }, (_, i) => ({
    templateId: `${publishedAt}-${i}`,
    name: `Template ${publishedAt}-${i}`,
    publishedAt,
    activity: i === 0 ? [{ date: scoredOn, earnedCents: 700, newProjects: 15 }] : [],
  }));
}

const data = {
  trackedSince: "2026-08-26T09:00:00Z",
  sampledAt: "2026-10-01T12:00:00Z",
  templates: [
    ...cohort("2026-07-01", "2026-08-27"),
    ...cohort("2026-08-01", "2026-08-27"),
    ...cohort("2026-09-01", "2026-09-02"),
  ],
} as TimelineResponse;

test("From launch places older cohorts at their actual age without delaying Board full", () => {
  const race = buildRace(data, "kickback", "months", "launch", "total", "kept", "full");
  assert.equal(race.days[0], "Day 0");
  assert.deepEqual(
    race.racers.map((r) => [r.label, race.days[r.first], r.cum.at(-1)]),
    [["July", "Day 57", 700], ["August", "Day 26", 700], ["September", "Day 1", 700]],
  );
});

test("Per template skips untracked ages and counts older cohorts once tracked", () => {
  const race = buildRace(data, "projects", "months", "launch", "per", "kept", "first");
  assert.equal(race.all.cum[race.days.indexOf("Day 3")], 3);
  assert.deepEqual(race.racers.map((r) => [r.label, r.cum.at(-1)]), [
    ["July (5)", 3],
    ["August (5)", 3],
    ["September (5)", 3],
  ]);
});

test("Last 30 days counts both boundaries and excludes the starting frame", () => {
  const recent = {
    ...data,
    templates: [{ ...data.templates[0], activity: ["2026-09-01", "2026-09-02", "2026-10-01"].map(
      (date) => ({ date, earnedCents: 0, newProjects: 3 }),
    ) }],
  };
  const race = buildRace(recent, "projects", "templates", "recent", "total", "kept", "first");
  assert.equal(race.days.length, 30);
  assert.equal(race.days[0], "2026-09-02");
  assert.equal(race.all.cum[0], 3);
  assert.equal(race.all.cum.at(-1), 6);
});

test("Deployment days counts a burst once and Deployments counts every deploy", () => {
  const deployments = {
    ...data,
    templates: [{ ...data.templates[0], deploymentsSince: "2026-09-10", activity: [
      { date: "2026-09-11", earnedCents: 0, newProjects: 0, newDeployments: 50 },
      { date: "2026-09-16", earnedCents: 0, newProjects: 0, newDeployments: 2 },
    ] }],
  };
  for (const [measure, total] of [["deployments", 52], ["deployDays", 2]] as const) {
    const race = buildRace(deployments, measure, "months", "launch", "total", "kept", "first");
    assert.equal(race.all.cum.at(-1), total);
    assert.equal(race.days[race.racers[0].first], "Day 72");
  }
});

test("Repeat payers counts the second invoice once, even when the first predates the race", () => {
  const templateId = data.templates[0].templateId;
  const payers = [
    { templateId, firstAt: "2026-08-03", secondAt: "2026-09-03", lastAt: "2026-10-01" },
    { templateId, firstAt: "2026-09-04", secondAt: null },
    { templateId: "unknown", firstAt: "2026-09-04", secondAt: null },
  ] as PayerChain[];
  for (const [measure, date] of [["payers", "2026-09-04"], ["returns", "2026-09-03"]] as const) {
    const race = buildRace(data, measure, "templates", "recent", "total", "kept", "first", payers);
    assert.equal(race.all.cum.at(-1), 1);
    assert.equal(race.days[race.racers[0].first], date);
  }
});
