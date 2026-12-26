import type { AutoRun } from "~/queries/auto";

/** The unattended jobs and when hp's timers start them (auto/hp/*.timer).
 * `at` is Warsaw time; a job without one runs when there is something to do. */
export type Job = { key: string; label: string; what: string; at?: string; weekday?: number; since?: string };
export const JOBS: Job[] = [
  { key: "scout", label: "Scout", at: "06:00", what: "New apps and the app-store backlog → proposals" },
  { key: "monitor", label: "Monitor", at: "06:30", what: "Read-only check of everything; asks you what it can't decide" },
  { key: "build", label: "Build", at: "07:15", what: "Candidates → tested, approved drafts" },
  { key: "publish", label: "Publish", what: "Approved drafts → live templates, 3 a day at most" },
  { key: "alpha", label: "Alpha", at: "13:00", since: "2026-12-27", what: "t3os, while it is an alpha: new release → tested → live" },
  { key: "upgrades", label: "Upgrades", at: "09:30", weekday: 1, what: "Upgrade queue report" },
  { key: "recheck", label: "Recheck", at: "05:00", weekday: 0, since: "2026-12-07", what: "Old skips whose reason may have changed" },
];

/** The timers were set on 28 November 2026, after that day's runs were due. */
const SINCE = "2026-11-29";
const MINUTE = 60_000;
const DAY = 86_400_000;
/** A job waits up to 2 hours for another to finish before it posts. */
const GRACE = 180 * MINUTE;
/** No job runs longer than 5 hours, so one still "running" past this died
 * without a word (the computer went off). */
const LONGEST = 330 * MINUTE;

const WEEKDAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
export const schedule = (job: Job) =>
  job.at ? `${job.weekday == null ? "Daily" : WEEKDAYS[job.weekday]} ${job.at}` : "When a slot frees";

const warsaw = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Warsaw", hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});
/** A Warsaw clock reading as a moment. */
function warsawMs(day: string, time: string) {
  const asUtc = Date.parse(`${day}T${time}:00Z`);
  const p = Object.fromEntries(warsaw.formatToParts(asUtc).map((x) => [x.type, x.value]));
  return asUtc - (Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) - asUtc);
}

/** When the job was or will be due between two moments, oldest first. */
function dueTimes(job: Job, from: number, to: number) {
  const due: number[] = [];
  if (!job.at) return due;
  for (let d = from - DAY; d <= to + DAY; d += DAY) {
    const day = new Date(d).toISOString().slice(0, 10);
    if (job.weekday != null && new Date(d).getUTCDay() !== job.weekday) continue;
    if (day < (job.since ?? SINCE)) continue;
    const at = warsawMs(day, job.at);
    if (at >= from && at <= to) due.push(at);
  }
  return due;
}

/** A check that found approved drafts but no free slot until retryAt. */
export const waitsForSlot = (run: AutoRun) => run.job === "publish" && run.status === "idle" && run.retryAt != null;

/** What a job's card shows (runs are newest first). Publishing is checked every
 * few hours: its last real run stays on the card, and a newer check that found
 * drafts waiting says when they go out. */
export function latest(runs: AutoRun[], key: string) {
  const own = runs.filter((r) => r.job === key);
  if (key !== "publish") return { last: own[0], waiting: undefined };
  return { last: own.find((r) => r.status !== "idle") ?? own[0], waiting: own[0] && waitsForSlot(own[0]) ? own[0] : undefined };
}
/** The slot freed a while ago and no publish run has started since. */
export const isOverdue = (run: AutoRun, now: number) => now - Date.parse(run.retryAt!) > 15 * MINUTE;

export const nextRun = (job: Job, now: number) => dueTimes(job, now, now + 8 * DAY)[0] ?? null;

export type Gap = { job: Job; due: number };
/** Scheduled runs that left no record. A late one (hp catches up after it was
 * off) counts until the next is due. */
export function missingRuns(runs: AutoRun[], days: number, now: number): Gap[] {
  return JOBS.flatMap((job) => {
    const started = runs.filter((r) => r.job === job.key).map((r) => Date.parse(r.startedAt));
    const due = dueTimes(job, now - days * DAY, now + 8 * DAY);
    return due
      .filter((at, i) => at + GRACE < now && !started.some((s) => s >= at - 10 * MINUTE && s < (due[i + 1] ?? Infinity) - 10 * MINUTE))
      .map((at) => ({ job, due: at }));
  });
}

/** Still "running", but longer than any job may take. */
export const diedSilently = (run: AutoRun, now: number) =>
  run.status === "running" && now - Date.parse(run.updatedAt) > LONGEST;
export const isProblem = (run: AutoRun, now: number) =>
  run.status === "failed" || run.status === "timeout" || run.status === "skipped" || diedSilently(run, now);

/** A one-off's id is once-NAME, after its brief in auto/jobs/once. */
export const isOneOff = (job: string) => job.startsWith("once-");
export const jobLabel = (job: string) => (isOneOff(job) ? "One-off" : (JOBS.find((j) => j.key === job)?.label ?? job));
