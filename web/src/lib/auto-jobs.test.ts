import assert from "node:assert/strict";
import { test } from "node:test";
import type { AutoRun } from "~/queries/auto";
import { isOverdue, latest } from "./auto-jobs";

const run = (startedAt: string, changes: Partial<AutoRun> = {}): AutoRun => ({
  id: startedAt, job: "publish", status: "ok", exitCode: 0, startedAt, endedAt: startedAt, retryAt: null, summary: "", updatedAt: startedAt, ...changes,
});
const slot = "2026-12-25T16:14:26Z";
const wait = run("2026-12-25T12:26:33Z", { status: "idle", retryAt: slot });
const published = run("2026-12-23T07:54:00Z");

test("drafts waiting for a slot show next to the last real publish run", () => {
  assert.deepEqual(latest([wait, published], "publish"), { last: published, waiting: wait });
  assert.equal(isOverdue(wait, Date.parse("2026-12-25T16:20:00Z")), false);
  assert.equal(isOverdue(wait, Date.parse("2026-12-25T17:00:00Z")), true);
});

test("a wait ends when a publish run starts or nothing is approved any more", () => {
  const running = run("2026-12-25T16:14:30Z", { status: "running", endedAt: null });
  assert.deepEqual(latest([running, wait, published], "publish"), { last: running, waiting: undefined });
  const nothing = run("2026-12-25T18:40:00Z", { status: "idle" });
  assert.deepEqual(latest([nothing, published], "publish"), { last: published, waiting: undefined });
  assert.equal(latest([nothing], "publish").last, nothing);
});

test("other jobs keep showing their latest run, idle or not", () => {
  const idle = run("2026-12-25T05:00:00Z", { job: "scout", status: "idle" });
  assert.deepEqual(latest([wait, idle, run("2026-12-24T05:00:00Z", { job: "scout" })], "scout"), { last: idle, waiting: undefined });
});
