import { useQuery } from "@tanstack/react-query";
import Markdown, { type Components } from "react-markdown";
import { Link } from "react-router";
import remarkGfm from "remark-gfm";
import { DOCKET, Fig, PageHeader, Section, useHashFollow, useUrlState } from "~/components/page";
import { Skeleton } from "~/components/ui/skeleton";
import { diedSilently, type Gap, isOneOff, isOverdue, isProblem, JOBS, jobLabel, latest, missingRuns, nextRun, schedule, waitsForSlot } from "~/lib/auto-jobs";
import { fmtAgo, fmtNum } from "~/lib/format";
import { cn } from "~/lib/utils";
import { type AutoNeed, type AutoRun, autoRunQuery, autoRunsQuery } from "~/queries/auto";
import type { Route } from "./+types/automation";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Automation · Dispatcher" }];
}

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

const DAYS = [14, 30, 90];
const ONE_OFF = "once";
const LINK = "underline decoration-current/40 underline-offset-3 hover:decoration-current";
/** The row's columns from sm; below it the first four share a line. */
const ROW = "grid w-full gap-1 px-3 py-2 text-left text-sm sm:grid-cols-[3.5rem_6rem_7.5rem_1fr_3.5rem] sm:gap-3";
const ROW_HEAD = "flex flex-wrap items-baseline gap-x-3 sm:contents";
const STATUS_TEXT = "text-xs font-medium uppercase tracking-wide sm:pt-0.5";

type Entry = { at: number; run: AutoRun } | { at: number; gap: Gap };

export default function AutomationPage() {
  const [params, set] = useUrlState();
  const days = DAYS.find((d) => d === Number(params.get("days"))) ?? DAYS[0];
  const job = params.get("job");
  const onlyProblems = params.get("show") === "problems";
  const query = useQuery(autoRunsQuery(days));
  const open = params.get("run");
  const now = Date.now();
  useHashFollow(query.isSuccess);

  const runs = query.data?.runs ?? [];
  const inJob = (key: string) => !job || (job === ONE_OFF ? isOneOff(key) : key === job);
  const shown = runs.filter((r) => inJob(r.job));
  const gaps = query.isSuccess ? missingRuns(runs, days, now).filter((g) => inJob(g.job.key)) : [];
  const troubled = shown.filter((r) => isProblem(r, now));
  const entries: Entry[] = [
    ...(onlyProblems ? troubled : shown).map((run) => ({ at: Date.parse(run.startedAt), run })),
    ...gaps.map((gap) => ({ at: gap.due, gap })),
  ].sort((a, b) => b.at - a.at);
  const byDay: [string, Entry[]][] = [];
  for (const e of entries) {
    const key = localDay(new Date(e.at).toISOString());
    const last = byDay[byDay.length - 1];
    if (last && last[0] === key) last[1].push(e);
    else byDay.push([key, [e]]);
  }

  return (
    <main className="viz shell space-y-6 py-6">
      <PageHeader title="Automation" sub="What the unattended jobs did, and what they need from you. Times are your local time." />

      {query.isError && (
        <p role="alert" className="text-sm text-(--viz-critical)">
          Couldn&apos;t load the runs. Check that the API is running, then reload.
        </p>
      )}

      {!query.isError && (
        <div className={cn(DOCKET, "grid-cols-2 lg:grid-cols-3 xl:grid-cols-6")}>
          {JOBS.map((j) => {
            const { last, waiting } = latest(runs, j.key);
            const overdue = waiting && isOverdue(waiting, now);
            const s = last && statusOf(last, now);
            const next = nextRun(j, now);
            const owed = last?.retryAt && (last.status === "limit" || last.status === "deferred");
            return (
              <div key={j.key} className="min-w-0 space-y-1.5 px-3 py-3 sm:px-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="text-sm font-semibold">{j.label}</span>
                  <span className="text-xs text-muted-foreground">{schedule(j)}</span>
                </div>
                {query.isPending ? (
                  <Skeleton className="h-5 w-32" />
                ) : last && s ? (
                  <p className="text-sm">
                    <Link to={runLink(last.id, days)} preventScrollReset className={LINK}>
                      <span className={cn("font-medium", s.className)}>{s.label}</span>{" "}
                      <span className="text-muted-foreground tabular-nums">{fmtAgo(last.startedAt, new Date(now).toISOString())} ago</span>
                    </Link>
                  </p>
                ) : (
                  <p className="text-sm text-muted-foreground">No run in {days} days</p>
                )}
                {owed ? (
                  <p className="text-xs text-(--viz-caution)">Resumes {shortDayClock.format(new Date(last.retryAt!))}</p>
                ) : waiting ? (
                  <p className={cn("text-xs", overdue && "text-(--viz-caution)")}>
                    {overdue ? "Was due" : "Next"} {shortDayClock.format(new Date(waiting.retryAt!))}
                  </p>
                ) : (
                  next && <p className="text-xs">Next {shortDayClock.format(next)}</p>
                )}
                {waiting && <p className="text-xs break-words">{waiting.summary}</p>}
                <p className="text-xs text-muted-foreground max-sm:hidden">{j.what}</p>
              </div>
            );
          })}
        </div>
      )}

      {query.isSuccess && <NeedsYou needs={query.data.needs} days={days} />}

      <Section
        id="runs"
        title="Runs"
        text="Newest first. Open a run for its report and log. A scheduled run that left no trace is listed as missing. Publishing is also checked every 6 hours, and only the latest check that found nothing to publish yet is listed."
      >
        <div className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
          <Choices
            label="Job"
            value={job ?? ""}
            options={[["", "All jobs"], ...JOBS.map((j) => [j.key, j.label] as const), [ONE_OFF, "One-offs"]]}
            onPick={(v) => set({ job: v || null })}
          />
          <Choices
            label="Outcome"
            value={onlyProblems ? "problems" : ""}
            options={[["", "Every run"], ["problems", "Problems only"]]}
            onPick={(v) => set({ show: v || null })}
          />
          <Choices
            label="Range"
            value={String(days)}
            options={DAYS.map((d) => [String(d), `${d} days`] as const)}
            onPick={(v) => set({ days: v === String(DAYS[0]) ? null : v })}
          />
        </div>
        {query.isPending && <Skeleton className="h-64 w-full" />}
        {query.isSuccess && (
          <p className="text-sm text-muted-foreground">
            <Fig>{fmtNum(shown.length)}</Fig> {shown.length === 1 ? "run" : "runs"} in <Fig>{days}</Fig> days: <Fig>{fmtNum(troubled.length)}</Fig> with a
            problem, <Fig>{fmtNum(gaps.length)}</Fig> missing.
          </p>
        )}
        {byDay.map(([key, dayEntries]) => (
          <div key={key} className="space-y-1">
            <h3 className="pt-2 text-sm font-semibold">{dayHeading.format(dayEntries[0].at)}</h3>
            <ul className="divide-y border">
              {dayEntries.map((e) =>
                "run" in e ? (
                  <RunRow
                    key={e.run.id}
                    run={e.run}
                    now={now}
                    open={open === e.run.id}
                    onToggle={() => set({ run: open === e.run.id ? null : e.run.id })}
                  />
                ) : (
                  <GapRow key={`${e.gap.job.key}-${e.at}`} gap={e.gap} />
                ),
              )}
            </ul>
          </div>
        ))}
      </Section>
    </main>
  );
}

/** The run opened in the list, whatever the list was filtered to. */
const runLink = (id: string, days: number) => `?${days === DAYS[0] ? "" : `days=${days}&`}run=${id}#${id}`;

const statusOf = (run: AutoRun, now: number) =>
  diedSilently(run, now)
    ? { label: "Never ended", className: "text-(--viz-critical)" }
    : waitsForSlot(run)
      ? { label: "Waiting", className: "text-muted-foreground" }
      : (STATUS[run.status] ?? STATUS.failed);

function Choices({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: string;
  options: (readonly [string, string])[];
  onPick: (value: string) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-x-3 gap-y-1">
      {options.map(([key, text]) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          onClick={() => onPick(key)}
          className="cursor-pointer py-0.5 text-muted-foreground underline-offset-3 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:underline"
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** What the latest reports ask of the owner. */
function NeedsYou({ needs, days }: { needs: AutoNeed[]; days: number }) {
  return (
    <Section
      id="needs"
      title="Needs you"
      text="Copied from the latest reports. The monitor goes over everything each morning, so its list replaces older ones."
    >
      {needs.length === 0 && <p className="text-sm text-muted-foreground">No report in the last 7 days asks for anything.</p>}
      {needs.map((n) => (
        <article key={n.id} className="max-w-[80ch] text-sm leading-relaxed">
          <h3 className="text-sm font-semibold">
            {n.title && `${n.title} · `}
            <Link to={runLink(n.id, days)} preventScrollReset className={LINK}>
              {jobLabel(n.job)}, {shortDayClock.format(new Date(n.startedAt))}
            </Link>
          </h3>
          <Markdown remarkPlugins={[remarkGfm]} components={md}>
            {n.text}
          </Markdown>
        </article>
      ))}
    </Section>
  );
}

function GapRow({ gap }: { gap: Gap }) {
  return (
    <li className={ROW}>
      <span className={ROW_HEAD}>
        <span className="tabular-nums text-muted-foreground">{clock.format(gap.due)}</span>
        <span className="font-medium">{gap.job.label}</span>
        <span className={cn(STATUS_TEXT, "text-(--viz-caution)")}>Missing</span>
      </span>
      <span className="text-muted-foreground">Due then, but Dispatcher has no record of it. It didn&apos;t start, or it couldn&apos;t post here.</span>
    </li>
  );
}

function RunRow({ run, now, open, onToggle }: { run: AutoRun; now: number; open: boolean; onToggle: () => void }) {
  const s = statusOf(run, now);
  return (
    <li id={run.id} className="scroll-mt-4 lg:scroll-mt-20">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={cn(ROW, "cursor-pointer outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset")}
      >
        <span className={ROW_HEAD}>
          <span className="tabular-nums text-muted-foreground">{clock.format(new Date(run.startedAt))}</span>
          <span className="min-w-0 font-medium">
            {jobLabel(run.job)}
            {isOneOff(run.job) && (
              <span className="text-xs font-normal break-words text-muted-foreground max-sm:ml-1.5 sm:block">{run.job.slice(5)}</span>
            )}
            {run.codex && <span className="text-xs font-normal text-muted-foreground max-sm:ml-1.5 sm:block">by Codex</span>}
          </span>
          <span className={cn(STATUS_TEXT, s.className)}>{s.label}</span>
          <span className="tabular-nums text-muted-foreground max-sm:ml-auto sm:order-last sm:text-right">
            {run.status === "running" ? "…" : duration(run)}
          </span>
        </span>
        <span className="min-w-0">
          <span className={cn("block", !open && "line-clamp-2")}>{run.summary || <span className="text-muted-foreground">No report</span>}</span>
          {run.retryAt && (run.status === "limit" || run.status === "deferred") && (
            <span className="block text-xs text-(--viz-caution)">Resumes {shortDayClock.format(new Date(run.retryAt))}</span>
          )}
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
    <div className="space-y-3 border-t bg-background px-3 py-3 text-sm sm:pl-[calc(3.5rem+6rem+1.5rem+0.75rem)]">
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
