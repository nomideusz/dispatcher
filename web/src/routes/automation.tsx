import { useQuery } from "@tanstack/react-query";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { DOCKET, PageHeader, Section, useUrlState } from "~/components/page";
import { Skeleton } from "~/components/ui/skeleton";
import { fmtAgo } from "~/lib/format";
import { cn } from "~/lib/utils";
import { type AutoRun, autoRunQuery, autoRunsQuery } from "~/queries/auto";
import type { Route } from "./+types/automation";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Automation · Dispatcher" }];
}

/** The jobs and when hp's timers start them (auto/hp/*.timer, Europe/Warsaw). */
const JOBS = [
  ["scout", "Scout", "Daily 06:00", "New apps and the app-store backlog → proposals"],
  ["monitor", "Monitor", "Daily 06:30", "Read-only routine check"],
  ["build", "Build", "Daily 07:15", "Candidates → tested, approved drafts"],
  ["publish", "Publish", "When a slot frees", "Approved drafts → live templates, 3 a day at most; also checked every 6 h from 00:40"],
  ["upgrades", "Upgrades", "Mondays 09:30", "Upgrade queue report"],
  ["recheck", "Recheck", "Sundays 05:00", "Old skips whose reason may have changed"],
] as const;

const STATUS: Record<AutoRun["status"], { label: string; className: string }> = {
  running: { label: "Running", className: "text-primary" },
  ok: { label: "Done", className: "text-(--viz-up)" },
  failed: { label: "Failed", className: "text-(--viz-critical)" },
  timeout: { label: "Timed out", className: "text-(--viz-critical)" },
  limit: { label: "Usage limit", className: "text-(--viz-caution)" },
  deferred: { label: "Put off", className: "text-(--viz-caution)" },
  skipped: { label: "Skipped", className: "text-(--viz-caution)" },
  idle: { label: "Nothing to do", className: "text-muted-foreground" },
};

// The jobs run on Warsaw time and are read at a desk there: local time, not
// the UTC the money pages use.
const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const dayHeading = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long" });
const shortDayClock = new Intl.DateTimeFormat("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" });

function localDay(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function duration(run: AutoRun) {
  if (!run.endedAt) return "";
  const minutes = Math.round((new Date(run.endedAt).getTime() - new Date(run.startedAt).getTime()) / 60_000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export default function AutomationPage() {
  const [params, set] = useUrlState();
  const days = Number(params.get("days")) === 30 ? 30 : 14;
  const runs = useQuery(autoRunsQuery(days));
  const open = params.get("run");
  const now = new Date().toISOString();

  const byDay: [string, AutoRun[]][] = [];
  for (const run of runs.data?.runs ?? []) {
    const key = localDay(run.startedAt);
    const last = byDay[byDay.length - 1];
    if (last && last[0] === key) last[1].push(run);
    else byDay.push([key, [run]]);
  }

  return (
    <main className="viz shell space-y-6 py-6">
      <PageHeader
        title="Automation"
        sub="What the unattended jobs on pop-os did: every run with its report and log. Times are your local time."
      />

      {runs.isError && (
        <p role="alert" className="text-sm text-(--viz-critical)">
          Couldn&apos;t load the runs. Check that the API is running, then reload.
        </p>
      )}

      <div className={cn(DOCKET, "sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6")}>
        {JOBS.map(([job, label, when, what]) => {
          const last = runs.data?.runs.find((r) => r.job === job);
          const s = last ? STATUS[last.status] : undefined;
          return (
            <div key={job} className="min-w-0 space-y-1.5 px-4 py-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm font-semibold">{label}</span>
                <span className="text-xs text-muted-foreground">{when}</span>
              </div>
              {runs.isPending ? (
                <Skeleton className="h-5 w-32" />
              ) : last && s ? (
                <button
                  type="button"
                  onClick={() => set({ run: last.id })}
                  className="block w-full cursor-pointer text-left text-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className={cn("font-medium", s.className)}>{s.label}</span>{" "}
                  <span className="text-muted-foreground tabular-nums">{fmtAgo(last.startedAt, now)} ago</span>
                </button>
              ) : (
                <p className="text-sm text-muted-foreground">No run in {days} days</p>
              )}
              {last?.retryAt && (last.status === "limit" || last.status === "deferred") && (
                <p className="text-xs text-(--viz-caution)">Resumes {shortDayClock.format(new Date(last.retryAt))}</p>
              )}
              <p className="text-xs text-muted-foreground">{what}</p>
            </div>
          );
        })}
      </div>

      <Section
        id="runs"
        title="Runs"
        text={`Newest first, the last ${days} days. A publish check that found nothing to do keeps only its latest; checks hp makes without waking pop-os aren't listed.`}
      >
        <div className="flex gap-3 text-sm">
          {[14, 30].map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => set({ days: d === 14 ? null : String(d) })}
              className="cursor-pointer text-muted-foreground underline-offset-3 hover:text-foreground aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:underline"
            >
              {d} days
            </button>
          ))}
        </div>
        {runs.isPending && <Skeleton className="h-64 w-full" />}
        {runs.isSuccess && byDay.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No runs recorded yet. Each job posts itself here when it starts and when it ends.
          </p>
        )}
        {byDay.map(([key, dayRuns]) => (
          <div key={key} className="space-y-1">
            <h3 className="pt-2 text-sm font-semibold">{dayHeading.format(new Date(dayRuns[0].startedAt))}</h3>
            <ul className="divide-y border">
              {dayRuns.map((run) => (
                <RunRow
                  key={run.id}
                  run={run}
                  open={open === run.id}
                  onToggle={() => set({ run: open === run.id ? null : run.id })}
                />
              ))}
            </ul>
          </div>
        ))}
      </Section>
    </main>
  );
}

function RunRow({ run, open, onToggle }: { run: AutoRun; open: boolean; onToggle: () => void }) {
  const s = STATUS[run.status] ?? STATUS.failed;
  const job = JOBS.find(([j]) => j === run.job)?.[1] ?? run.job;
  return (
    <li id={run.id}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="grid w-full cursor-pointer gap-1 px-3 py-2 text-left text-sm outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:grid-cols-[3.5rem_5.5rem_7.5rem_1fr_3.5rem] sm:gap-3"
      >
        <span className="tabular-nums text-muted-foreground">{clock.format(new Date(run.startedAt))}</span>
        <span className="font-medium">{job}</span>
        <span className={cn("text-xs font-medium uppercase tracking-wide sm:pt-0.5", s.className)}>{s.label}</span>
        <span className="min-w-0">
          {run.summary || <span className="text-muted-foreground">No report</span>}
          {run.retryAt && (run.status === "limit" || run.status === "deferred") && (
            <span className="block text-xs text-(--viz-caution)">
              Resumes {shortDayClock.format(new Date(run.retryAt))}
            </span>
          )}
        </span>
        <span className="tabular-nums text-muted-foreground sm:text-right">
          {run.status === "running" ? "…" : duration(run)}
        </span>
      </button>
      {open && <RunDetail id={run.id} />}
    </li>
  );
}

const md: Components = {
  h1: ({ node, ...p }) => <h4 className="mt-4 text-base font-semibold first:mt-0" {...p} />,
  h2: ({ node, ...p }) => <h4 className="mt-4 text-base font-semibold first:mt-0" {...p} />,
  h3: ({ node, ...p }) => <h5 className="mt-3 font-semibold" {...p} />,
  h4: ({ node, ...p }) => <h5 className="mt-3 font-semibold" {...p} />,
  p: ({ node, ...p }) => <p className="my-2" {...p} />,
  ul: ({ node, ...p }) => <ul className="my-2 list-disc space-y-1 pl-5" {...p} />,
  ol: ({ node, ...p }) => <ol className="my-2 list-decimal space-y-1 pl-5" {...p} />,
  a: ({ node, ...p }) => <a className="break-all underline underline-offset-3" target="_blank" rel="noreferrer" {...p} />,
  code: ({ node, ...p }) => <code className="bg-muted px-1 py-0.5 font-mono text-[0.8125rem]" {...p} />,
  pre: ({ node, ...p }) => <pre className="my-2 overflow-x-auto bg-muted p-2 font-mono text-xs [&_code]:bg-transparent [&_code]:p-0" {...p} />,
  table: ({ node, ...p }) => (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse text-left text-[0.8125rem]" {...p} />
    </div>
  ),
  th: ({ node, ...p }) => <th className="border-b border-foreground px-2 py-1 font-semibold" {...p} />,
  td: ({ node, ...p }) => <td className="border-b px-2 py-1 align-top" {...p} />,
  blockquote: ({ node, ...p }) => <blockquote className="my-2 border-l-2 pl-3 text-muted-foreground" {...p} />,
  hr: () => <hr className="my-4" />,
};

/** run.sh heads the file with "# job stamp", which repeats the row. With text
 * output, the messages Claude printed while it worked come next, and the
 * report proper opens with Claude's own "# " heading (autoRunBody in Go). */
function splitReport(text: string): { messages: string; report: string } {
  const body = text.replace(/^# [a-z]+ [0-9-]+[ \t]*\n/, "");
  const at = body.search(/^# /m);
  if (at <= 0) return { messages: "", report: body };
  return { messages: body.slice(0, at).trim(), report: body.slice(at) };
}

function RunDetail({ id }: { id: string }) {
  const q = useQuery(autoRunQuery(id));
  if (q.isPending) return <Skeleton className="mx-3 mb-3 h-40" />;
  if (q.isError)
    return (
      <p role="alert" className="px-3 pb-3 text-sm text-(--viz-critical)">
        Couldn&apos;t load this run.
      </p>
    );
  const run = q.data;
  const { messages, report } = splitReport(run.report ?? "");
  return (
    <div className="space-y-3 border-t bg-background px-3 py-3 text-sm sm:pl-[calc(3.5rem+5.5rem+1.5rem+0.75rem)]">
      <p className="text-xs text-muted-foreground tabular-nums">
        {run.id}
        {run.exitCode != null && ` · exit ${run.exitCode}`}
        {run.endedAt && ` · ended ${clock.format(new Date(run.endedAt))}`}
      </p>
      {messages && (
        <details>
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
            Messages while it worked
          </summary>
          <div className="mt-1 max-w-[90ch] border-l-2 pl-3 leading-relaxed text-muted-foreground">
            <Markdown remarkPlugins={[remarkGfm]} components={md}>
              {messages}
            </Markdown>
          </div>
        </details>
      )}
      {report.trim() ? (
        <div className="max-w-[90ch] leading-relaxed">
          <Markdown remarkPlugins={[remarkGfm]} components={md}>
            {report}
          </Markdown>
        </div>
      ) : (
        <p className="text-muted-foreground">{run.status === "running" ? "The report arrives when the run ends." : "No report."}</p>
      )}
      {run.log?.trim() && (
        <details>
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">Log</summary>
          <pre className="mt-2 max-h-96 overflow-auto bg-muted p-2 font-mono text-xs whitespace-pre-wrap">{run.log}</pre>
        </details>
      )}
    </div>
  );
}
