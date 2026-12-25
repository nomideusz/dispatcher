import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImpactChange, ImpactTemplate } from "~/queries/impact";
import { entryId, groupChanges } from "./impact-groups";

const still = { search: 0, newProjects: 0, deployments: 0, health: 0 } as const;
const change = (date: string, extra: Partial<ImpactChange> = {}): ImpactChange => ({
  date, change: "Upgrade", days: 7, before: null, after: null, search: null, health: null, moved: still, overlap: false, ...extra,
});
const template = (code: string, changes: ImpactChange[]): ImpactTemplate => ({
  templateId: code, code, name: code, health: null, quiet: null, quietDeployments: null, changes,
});
const early = change("2026-12-20", { short: "running", days: 2 });
const rose = change("2026-12-10", { change: "Name", moved: { ...still, newProjects: 1 } });
const flat = change("2026-12-01");
const any = () => true;
const templates = [template("a", [flat, early, rose]), template("b", [flat]), template("c", [early, flat]), template("d", [])];

test("each changed template is one row and counts under one result", () => {
  const { groups, count } = groupChanges(templates, "all", any);
  assert.deepEqual(groups.map(entryId), ["a/2026-12-20", "b/2026-12-01", "c/2026-12-20"]);
  assert.deepEqual(count, { moved: 1, early: 1, flat: 1, all: 3 });
});

test("a result shows the latest change that had it", () => {
  assert.deepEqual(groupChanges(templates, "moved", any).groups.map(entryId), ["a/2026-12-10"]);
  assert.deepEqual(groupChanges(templates, "early", any).groups.map(entryId), ["c/2026-12-20"]);
  assert.deepEqual(groupChanges(templates, "flat", any).groups.map(entryId), ["b/2026-12-01"]);
});

test("only matching changes decide the row and the counts", () => {
  const { groups, count } = groupChanges(templates, "all", (_, e) => e.change === "Name");
  assert.deepEqual(groups.map(entryId), ["a/2026-12-10"]);
  assert.deepEqual(count, { moved: 1, early: 0, flat: 0, all: 1 });
});
