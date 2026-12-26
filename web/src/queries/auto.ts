import { queryOptions } from "@tanstack/react-query";
import { api } from "~/lib/api";

export type AutoJob = "scout" | "monitor" | "build" | "publish" | "upgrades" | "recheck" | "alpha";

/** One run of the unattended jobs (auto/run.sh on pop-os), posted by the job
 * itself through dispatcherctl when it starts and when it ends. */
export interface AutoRun {
  /** STAMP-JOB, as the report file is named: 2026-12-07-0106-build. */
  id: string;
  job: AutoJob | string;
  /** limit: stopped by the Claude usage limit, resumes at retryAt.
   * deferred: put off until retryAt without starting. skipped: could not
   * start (a login, the lock). idle: checked, nothing to do (publish keeps
   * only its latest; with retryAt, approved drafts wait for a slot then). */
  status: "running" | "ok" | "failed" | "timeout" | "limit" | "deferred" | "skipped" | "idle";
  exitCode: number | null;
  startedAt: string;
  endedAt: string | null;
  retryAt: string | null;
  summary: string;
  updatedAt: string;
  /** Codex finished it after Claude met its usage limit. */
  codex?: boolean;
  /** Only on the single-run fetch. */
  report?: string;
  log?: string;
}

/** What a run asks of the owner: its report's "Needs you" section. */
export interface AutoNeed {
  id: string;
  job: AutoJob | string;
  startedAt: string;
  /** What the heading adds after "Needs you:". */
  title?: string;
  text: string;
}

export const autoRunsQuery = (days: number) =>
  queryOptions({
    queryKey: ["auto-runs", days],
    queryFn: ({ signal }) => api.get("auto/runs", { searchParams: { days }, signal }).json<{ runs: AutoRun[]; needs: AutoNeed[] }>(),
    // A running job posts its end on its own; look again every minute.
    refetchInterval: 60_000,
  });

export const autoRunQuery = (id: string) =>
  queryOptions({
    queryKey: ["auto-run", id],
    queryFn: ({ signal }) => api.get(`auto/runs/${encodeURIComponent(id)}`, { signal }).json<AutoRun>(),
  });
