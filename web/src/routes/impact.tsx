import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { ImpactHistory, shortDate } from "~/components/impact-history";
import { Fig, PageHeader, Section, useUrlState } from "~/components/page";
import { Skeleton } from "~/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHead } from "~/components/ui/table";
import { fmtAgo } from "~/lib/format";
import { cn } from "~/lib/utils";
import { impactQuery, type ImpactChange, type ImpactTemplate } from "~/queries/impact";

export function meta() {
  return [{ title: "Deployments · Dispatcher" }];
}

const action = "min-h-7 text-left font-medium text-primary underline-offset-3 hover:underline focus-visible:outline-2 focus-visible:outline-ring";
const select = "h-9 max-w-full min-w-0 border border-input bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring";

function Choices({ label, options, value, change }: {
  label: string; options: [string, string][]; value: string; change: (key: string) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full border bg-muted p-0.5">
      {options.map(([key, text]) => <button key={key} aria-pressed={key === value} onClick={() => change(key)}
        className={cn("min-h-7 px-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-9",
          key === value ? "bg-background ring-1 ring-foreground/25" : "text-muted-foreground hover:text-foreground")}>
        {text}
      </button>)}
    </div>
  );
}

function Watch({ templates, selected, choose, stale, filter, setFilter, activeMetric }: {
  templates: ImpactTemplate[]; selected: string; choose: (t: ImpactTemplate, metric: string) => void; activeMetric: string; stale: boolean;
  filter: string; setFilter: (filter: string) => void;
}) {
  const [expanded, expand] = useState(false);
  const rows = templates.flatMap(t => [
    ...(t.quiet && filter !== "deploys" ? [{ t, pause: t.quiet, metric: "New projects", key: "projects" }] : []),
    ...(t.quietDeployments && filter !== "projects" ? [{ t, pause: t.quietDeployments, metric: "Deployments", key: "deploys" }] : []),
  ]).sort((a, b) => a.key === b.key ? b.pause.expected - a.pause.expected : a.key === "projects" ? -1 : 1);
  return (
    <section aria-labelledby="watch-title" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-foreground pb-2">
        <div>
          <h2 id="watch-title" className="text-xl font-semibold">Unusually quiet</h2>
          <p className="max-w-prose text-sm text-muted-foreground">
            No gains for two or more days when the previous four weeks suggest at least three.
          </p>
        </div>
        <Choices label="Show pauses in" value={filter} change={key => { setFilter(key); expand(false); }}
          options={[["both", "All pauses"], ["projects", "New projects"], ["deploys", "Deployments"]]} />
      </div>
      {stale ? <p role="status" className="bg-muted p-3 text-sm">The latest sample is over 150 minutes old. Refresh the data to check for pauses.</p>
        : !rows.length ? <p className="text-sm">No unusual pauses among templates with enough history.</p>
        : <>
          <Table aria-label="Templates with unexpected pauses">
            <TableHeader><TableRow>
              <TableHead>Template</TableHead>
              <TableHead className="hidden sm:table-cell">No increase in</TableHead>
              <TableHead numeric>Quiet for</TableHead>
              <TableHead numeric className="hidden md:table-cell">Prior 28 days</TableHead>
              <TableHead numeric hint="At the rate observed over the 28 days before the pause">Expected</TableHead>
              <TableHead numeric>Health</TableHead>
              <TableHead className="hidden pl-8 lg:table-cell">Inspect</TableHead>
            </TableRow></TableHeader>
            <TableBody>{(expanded ? rows : rows.slice(0, 4)).map(({ t, pause, metric, key }) =>
              <TableRow key={t.code + key} className={selected === t.code && activeMetric === key ? "bg-muted" : undefined}>
                <TableRowHead className="max-w-32 sm:max-w-72">
                  <button className={cn(action, "w-full wrap-anywhere")} aria-pressed={selected === t.code && activeMetric === key} aria-label={t.name + " · " + metric}
                    onClick={() => choose(t, key)} title={t.name}>{t.name}</button>
                  <span className="block text-xs text-muted-foreground sm:hidden">{metric}</span>
                </TableRowHead>
                <TableCell className="hidden sm:table-cell">{metric}</TableCell>
                <TableCell numeric>{pause.days}d</TableCell>
                <TableCell numeric className="hidden md:table-cell">{pause.previous28}</TableCell>
                <TableCell numeric>{pause.expected.toFixed(1)}</TableCell>
                <TableCell numeric className={t.health != null && t.health < 75 ? "text-destructive" : ""}>
                  {t.health == null ? "—" : Math.round(t.health) + "%"}
                </TableCell>
                <TableCell className="hidden pl-8 lg:table-cell">
                  <button className={action} onClick={() => choose(t, key)}>View charts</button>
                </TableCell>
              </TableRow>)}</TableBody>
          </Table>
          {rows.length > 4 && <button className={action} aria-expanded={expanded} onClick={() => expand(!expanded)}>
            {expanded ? "Show fewer pauses" : "Show all " + rows.length + " pauses"}
          </button>}
        </>}
    </section>
  );
}

type Entry = { template: ImpactTemplate; event: ImpactChange };
function Comparisons({ entries, open }: { entries: Entry[]; open: (entry: Entry) => void }) {
  if (!entries.length) return <p className="text-sm">No changes recorded. Pick a day on the chart to compare the weeks around it.</p>;
  return <Table rows={entries.length} limit={50} aria-label="Changes and outcomes">
    <TableHeader><TableRow>
      <TableHead>Template and edit</TableHead><TableHead numeric>Before</TableHead>
      <TableHead numeric>After</TableHead><TableHead numeric>Difference</TableHead>
      <TableHead className="hidden pl-8 sm:table-cell">Evidence</TableHead>
    </TableRow></TableHeader>
    <TableBody>{entries.map(({ template, event }, index) => {
      const flags = [!event.before && "Short baseline", !event.after && "Incomplete follow-up", event.overlap && "Other edits",
        (event.before?.shortGap || event.after?.shortGap) && "Sampling gap"].filter(Boolean);
      const note = event.noteId && <Link className={action} to={"/research?open=note:" + event.noteId}>Note <Fig>{event.noteId}</Fig></Link>;
      return <TableRow key={index}>
        <TableRowHead className="max-w-32 sm:max-w-72">
          <button className={cn(action, "w-full wrap-anywhere")} title={template.name} onClick={() => open({ template, event })}>
            {template.name}
          </button>
          <div className="text-xs text-muted-foreground"><Fig>{shortDate(event.date)}</Fig> · {event.change}
            {event.query && " · “" + event.query + "”"}</div>
          <div className="text-xs sm:hidden">{flags.join(" · ")} {note}</div>
        </TableRowHead>
        {(["before", "after", "delta"] as const).map(col => <TableCell key={col} numeric>
          {(["newProjects", "deployments"] as const).map(key => {
            const a = event.before?.[key], b = event.after?.[key];
            const value = col === "before" ? a : col === "after" ? b : a != null && b != null ? b - a : null;
            return <div key={key} className={key === "deployments" ? "text-xs text-muted-foreground" : "font-medium"}>
              <span className="sr-only">{key === "deployments" ? "Deployments " : "New projects "}</span>
              {value == null ? "—" : col === "delta" && value > 0 ? "+" + value : value}
            </div>;
          })}
        </TableCell>)}
        <TableCell className="hidden pl-8 sm:table-cell">{flags.join(" · ") || "Complete"} {note}</TableCell>
      </TableRow>;
    })}</TableBody>
  </Table>;
}

export default function Impact() {
  const [params, set] = useUrlState();
  const windowSize = params.get("window") === "7" ? 7 : 14;
  const span = params.get("span") === "90" ? 90 : params.get("span") === "14" ? 14 : 30;
  const report = useQuery(impactQuery(windowSize));
  const all = report.data?.templates ?? [];
  const filter = params.get("watch") ?? "both";
  const firstWatched = filter === "deploys"
    ? all.filter(t => t.quietDeployments).sort((a,b) => b.quietDeployments!.expected - a.quietDeployments!.expected)[0]
    : all[0];
  const selected = all.find(t => t.code === params.get("template")) ?? firstWatched ?? all[0];
  const metric = params.get("metric") ?? (filter === "deploys" || (filter === "both" && !selected?.quiet) ? "deploys" : "projects");
  const query = params.get("query") ?? "";
  const on = params.get("on") ?? "";
  const detail = useQuery({ ...impactQuery(windowSize, selected?.code, query, on), enabled: !!selected });
  const t = detail.data?.templates[0];
  const keywords = [...new Set([t?.searchQuery, ...(t?.keywords ?? []), ...(selected?.changes.map(c => c.query) ?? [])].filter((q): q is string => !!q))];
  const [scope, setScope] = useState("all");
  const anchor = params.get("date") || on;
  const changes = all.flatMap(template => template.changes.map(event => ({ template, event })))
    .sort((a,b) => b.event.date.localeCompare(a.event.date));
  const active = t?.changes.find(c => c.change === "Selected date");
  const entries = scope === "all" ? changes : changes.filter(e => e.template.code === selected?.code);
  const sorted = [...all].sort((a, b) => a.name.localeCompare(b.name));
  const jump = (id: string) => requestAnimationFrame(() => {
    const el = document.getElementById(id);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "start" });
  });
  const choose = (template: ImpactTemplate, event?: ImpactChange, metric: string | null = null) => {
    set({ template: template.code, metric, query: event?.query ?? null, on: null, date: event?.date ?? null,
      ...(event && event.date < (report.data?.sampledAt || "").slice(0, 10) ? { span: "90" } : {}) });
    jump("template-detail");
  };
  return <main className="viz shell space-y-6 py-6">
    <PageHeader title="Deployments" sub="Spot unusual pauses and compare new projects with changes in search, marketplace rank and health.">
      {report.data && <span className="text-sm text-muted-foreground">Sampled {fmtAgo(report.data.sampledAt, new Date().toISOString())} ago · UTC</span>}
    </PageHeader>
    {report.isPending ? <Skeleton className="h-52" /> : report.isError ?
      <p role="alert">Couldn’t load deployments. <button className={action} onClick={() => report.refetch()}>Retry</button></p>
      : !selected ? <p>Waiting for the first published template sample.</p> : <>
        <Watch templates={all} selected={selected.code} choose={(t, key) => choose(t, undefined, key)} filter={filter} activeMetric={metric}
          setFilter={key => set({watch:key, metric:null, template:null, query:null, on:null, date:null})} stale={!!report.data?.stale} />
        <section id="template-detail" aria-labelledby="template-heading" tabIndex={-1} className="scroll-mt-20 space-y-3 outline-none">
          <div className="flex flex-wrap items-end justify-between gap-3 border-b border-foreground pb-2">
            <div className="min-w-0">
              <h2 id="template-heading" className="text-xl font-semibold wrap-anywhere">{selected.name}</h2>
              {selected.health != null && <Link className={cn(action, "text-sm")} to={"/health?t=" + selected.templateId}>Check health</Link>}
            </div>
            <div className="grid min-w-0 grid-cols-2 items-end gap-3 max-sm:w-full sm:flex sm:flex-wrap">
              <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">Template
                <select className={cn(select, "w-60 text-foreground max-sm:w-full")} value={selected.code}
                  onChange={e => set({template: e.target.value, metric: null, query: null, on: null, date:null})}>
                  {sorted.map(row => <option value={row.code} key={row.code}>{row.name}</option>)}
                </select>
              </label>
              <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">Search term
                <select className={cn(select, "w-48 text-foreground max-sm:w-full")} value={t?.searchQuery || ""} disabled={!keywords.length}
                  onChange={e => set({query: e.target.value})}>
                  {!keywords.length && <option value="">{detail.isPending ? "Loading…" : "No tracked terms"}</option>}
                  {keywords.map(q => <option key={q}>{q}</option>)}
                </select>
              </label>
              <div className="col-span-2"><Choices label="Chart range" value={String(span)} change={key => set({ span: key })}
                options={[["14","14 days"],["30","30 days"],["90","90 days"]]} /></div>
            </div>
          </div>
          {detail.isPending ? <Skeleton className="h-96" /> : detail.isError ?
            <p role="alert">Couldn’t load the daily readings. <button className={action} onClick={() => on ? set({on:null}) : detail.refetch()}>Retry</button></p>
            : t ? <ImpactHistory key={t.templateId + span + anchor} template={t} pauseType={metric} anchor={anchor} range={span} onCompare={date => {
                set({on: date, date: null, template: selected.code}); setScope("selected"); jump("comparisons");
              }} /> : <p>No readings for this template.</p>}
        </section>
        <div tabIndex={-1} id="comparisons" className="scroll-mt-16 outline-none">
          <Section id="changes" title="Before and after" text="New projects appear above deployments. Both periods use complete UTC days and skip the change date. Other edits can affect the result.">
            <div className="flex flex-wrap justify-between gap-2">
              <Choices label="Changes to show" options={[["all","All templates"],["selected","Selected template"]]}
                value={scope} change={setScope} />
              <Choices label="Days on each side" options={[["7","7 days each"],["14","14 days each"]]}
                value={String(windowSize)} change={key => set({window:key})} />
            </div>
            {on && <div className="flex flex-wrap items-center justify-between bg-muted px-3 py-1 text-sm">
              <span>Comparing {selected.name} around {on}</span>
              <button className={action} onClick={() => set({on:null})}>Clear date</button>
            </div>}
            <Comparisons entries={active && t ? [{ template:t, event:active }, ...entries] : entries} open={({template,event}) => choose(template,event)} />
          </Section>
        </div>
      </>}
  </main>;
}
