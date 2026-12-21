import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";
import { Link } from "react-router";
import { ImpactHistory, shortDate } from "~/components/impact-history";
import { Fig, PageHeader, Section, useUrlState } from "~/components/page";
import { Skeleton } from "~/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHead, useSort } from "~/components/ui/table";
import { fmtAgo } from "~/lib/format";
import { cn } from "~/lib/utils";
import { impactQuery, type ImpactChange, type ImpactEdit, type ImpactTemplate } from "~/queries/impact";

export function meta() {
  return [{ title: "Impact · Dispatcher" }];
}

const tableStyle = "[&_thead_button]:min-h-7 [&_thead_button]:items-center max-sm:[&_tr>*:not(:first-child)]:pl-1";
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

type Chart = { open: string; panel: ReactNode; toggle: (key: string, t: ImpactTemplate, event?: ImpactChange, metric?: string) => void };

function TemplateName({ chart, id, template, label, event, metric }: {
  chart: Chart; id: string; template: ImpactTemplate; label: string; event?: ImpactChange; metric?: string;
}) {
  const open = chart.open === id;
  return <button type="button" className={cn(action, "flex w-full items-center gap-1 wrap-anywhere")}
    aria-expanded={open} aria-controls={open ? "template-detail" : undefined}
    aria-label={template.name + " · " + label + (open ? " · Hide charts" : " · View charts")}
    onClick={() => chart.toggle(id, template, event, metric)}>
    <ChevronRight className={cn("size-4 shrink-0", open && "rotate-90")} aria-hidden />
    {template.name}
  </button>;
}

function ChartRow({ chart, cols }: { chart: Chart; cols: number }) {
  return <TableRow data-panel>
    <TableCell colSpan={cols} className="bg-background py-3">{chart.panel}</TableCell>
  </TableRow>;
}

type PauseSort = "template" | "metric" | "days" | "previous28" | "expected" | "health";

function Watch({ templates, chart, stale, filter, setFilter }: {
  templates: ImpactTemplate[]; chart: Chart; stale: boolean;
  filter: string; setFilter: (filter: string) => void;
}) {
  const [expanded, expand] = useState(false);
  const pauses = templates.flatMap(t => [
    ...(t.quiet && filter !== "deploys" ? [{ t, pause: t.quiet, metric: "New projects", key: "projects" }] : []),
    ...(t.quietDeployments && filter !== "projects" ? [{ t, pause: t.quietDeployments, metric: "Deployments", key: "deploys" }] : []),
  ]);
  const { rows, head } = useSort(pauses, ({ t, pause, metric }, key: PauseSort) => {
    if (key === "template") return t.name;
    if (key === "metric") return metric;
    if (key === "health") return t.health;
    return pause[key];
  }, "expected", ["template", "metric"]);
  return (
    <section id="watch" tabIndex={-1} aria-labelledby="watch-title" className="scroll-mt-20 space-y-3 outline-none">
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
          <Table aria-label="Templates with unexpected pauses" className={tableStyle}>
            <TableHeader><TableRow>
              {head("template", "Template")}
              {head("metric", "No increase in", { className: "hidden sm:table-cell" })}
              {head("days", "Quiet for", { numeric: true })}
              {head("previous28", "Prior 28 days", { numeric: true, className: "hidden md:table-cell" })}
              {head("expected", "Expected", { numeric: true, hint: "At the rate observed over the 28 days before the pause" })}
              {head("health", "Health", { numeric: true })}
            </TableRow></TableHeader>
            <TableBody>{(expanded ? rows : rows.slice(0, 4)).map(({ t, pause, metric, key }) => {
              const id = "pause/" + t.code + "/" + key;
              const open = chart.open === id;
              return <Fragment key={id}>
                <TableRow data-open={open || undefined} className={cn("scroll-mt-28", open && "bg-muted")}>
                  <TableRowHead className="max-w-32 sm:max-w-72">
                    <TemplateName chart={chart} id={id} template={t} metric={key} label={metric} />
                    <span className="block text-xs text-muted-foreground sm:hidden">{metric}</span>
                  </TableRowHead>
                  <TableCell className="hidden sm:table-cell">{metric}</TableCell>
                  <TableCell numeric>{pause.days}d</TableCell>
                  <TableCell numeric className="hidden md:table-cell">{pause.previous28}</TableCell>
                  <TableCell numeric>{pause.expected.toFixed(1)}</TableCell>
                  <TableCell numeric className={t.health != null && t.health < 75 ? "text-destructive" : ""}>
                    {t.health == null ? "—" : Math.round(t.health) + "%"}
                  </TableCell>
                </TableRow>
                {open && <ChartRow chart={chart} cols={6} />}
              </Fragment>;
            })}</TableBody>
          </Table>
          {rows.length > 4 && <button className={action} aria-expanded={expanded} onClick={() => expand(!expanded)}>
            {expanded ? "Show fewer pauses" : "Show all " + rows.length + " pauses"}
          </button>}
        </>}
    </section>
  );
}

type Entry = { template: ImpactTemplate; event: ImpactChange };

function Wording({ edits }: { edits: ImpactEdit[] }) {
  return (
    <TableRow data-panel className="bg-muted/40">
      <TableCell colSpan={8} className="px-3 first:pl-3">
        {edits.map((edit, i) => <div key={i} className="space-y-2 py-1">
          {(["name", "description"] as const).map(field => {
            const pair = edit[field];
            if (!pair) return null;
            return <div key={field} className="grid gap-1 md:grid-cols-[1fr_3fr_3fr] md:gap-4">
              <div className="flex flex-wrap items-baseline gap-x-2 font-medium">
                {field === "name" ? "Name" : "Description"}
                {edit.time && <span className="text-xs text-muted-foreground">Seen <Fig>{edit.time}</Fig> UTC</span>}
                {edit.noteId && <Link className={action} to={"/research?open=note:" + edit.noteId}>Note <Fig>{edit.noteId}</Fig></Link>}
              </div>
              {(["before", "after"] as const).map(side =>
                <div key={side} className="grid grid-cols-[3rem_1fr] items-baseline gap-1 wrap-anywhere">
                  <span className="text-xs font-medium text-muted-foreground">{side === "before" ? "Before" : "After"}</span>
                  <span className="whitespace-pre-wrap">{pair[side] || <em>Empty</em>}</span>
                </div>)}
            </div>;
          })}
        </div>)}
      </TableCell>
    </TableRow>
  );
}

const labels = { newProjects: "New projects", deployments: "Deployments" };
type Measure = keyof typeof labels;
type Figure = "before" | "after" | "delta";
type ChangeSort = Figure | "template" | "date" | "edit" | "evidence";

function figure(event: ImpactChange, measure: Measure, column: Figure) {
  const before = event.before?.[measure], after = event.after?.[measure];
  if (column === "before") return before;
  if (column === "after") return after;
  return before != null && after != null ? after - before : null;
}

function evidence(event: ImpactChange) {
  return [!event.before && "Short baseline", !event.after && "Incomplete follow-up", event.overlap && "Other edits",
    (event.before?.shortGap || event.after?.shortGap) && "Sampling gap"].filter(Boolean).join(" · ") || "Complete";
}

function entryId({ template, event }: Entry) {
  // A custom date stays open when the chart's search term changes.
  return [template.code, event.date, event.change, event.noteId, event.change === "Selected date" ? "" : event.query].join("/");
}

function Comparisons({ entries, chart, selectedDay, measure }: {
  entries: Entry[]; chart: Chart; selectedDay?: Entry; measure: Measure;
}) {
  const [expanded, expand] = useState(false);
  const measures: Measure[] = measure === "newProjects" ? ["newProjects", "deployments"] : ["deployments", "newProjects"];
  const { rows, head } = useSort(entries, ({ template, event }, key: ChangeSort) => {
    switch (key) {
      case "template": return template.name;
      case "date": return event.date;
      case "edit": return event.change;
      case "evidence": return evidence(event);
      default: return figure(event, measure, key);
    }
  }, "date", ["template", "edit", "evidence"]);
  const limit = 8;
  const visible = expanded ? rows : rows.slice(0, limit);
  if (!entries.length && !selectedDay) return <p className="text-sm">No matching edits. Change the filters or pick a day on the chart.</p>;
  const numeric = { numeric: true, hint: "Sort by " + labels[measure].toLowerCase() };
  return <>
    <Table aria-label="Changes and outcomes" className={tableStyle}>
      <TableHeader><TableRow>
        {head("template", "Template")}
        {head("date", "Date")}
        {head("edit", "Edit", { className: "hidden md:table-cell" })}
        <TableHead className="hidden sm:table-cell">Measure</TableHead>
        {head("before", "Before", numeric)}
        {head("after", "After", numeric)}
        {head("delta", <><span className="sm:hidden">Diff.</span><span className="hidden sm:inline">Difference</span></>, numeric)}
        {head("evidence", "Evidence", { className: "hidden pl-8 lg:table-cell" })}
      </TableRow></TableHeader>
      <TableBody>{(selectedDay ? [selectedDay, ...visible] : visible).map(entry => {
        const { template, event } = entry;
        const id = entryId(entry);
        const open = chart.open === id;
        const note = event.noteId && <Link className={action} to={"/research?open=note:" + event.noteId}>Note <Fig>{event.noteId}</Fig></Link>;
        const status = <>{evidence(event)} {note}</>;
        const edit = <>{event.change}{event.query && " · “" + event.query + "”"}</>;
        return <Fragment key={id}>
          <TableRow data-open={open || undefined} rule={open || event.edits?.length ? "none" : "bottom"} className={cn("scroll-mt-28", open && "bg-muted")}>
            <TableRowHead className="max-w-32 wrap-anywhere sm:max-w-72">
              <TemplateName chart={chart} id={id} template={template} event={event} label={event.change + " · " + shortDate(event.date)} />
              <div className="text-xs text-muted-foreground md:hidden">{edit}</div>
              <div className="text-xs lg:hidden">{status}</div>
            </TableRowHead>
            <TableCell className="text-xs whitespace-nowrap tabular-nums">{shortDate(event.date)}</TableCell>
            <TableCell className="hidden max-w-56 wrap-anywhere md:table-cell">{edit}</TableCell>
            <TableCell className="hidden sm:table-cell">
              <div>{labels[measures[0]]}</div>
              <div className="text-xs text-muted-foreground">{labels[measures[1]]}</div>
            </TableCell>
            {(["before", "after", "delta"] as const).map(col => <TableCell key={col} numeric>
              {measures.map(key => {
                const value = figure(event, key, col);
                return <div key={key} className={key !== measure ? "text-xs text-muted-foreground" : "font-medium"}>
                  <span className="sr-only">{labels[key]} </span>
                  {value == null ? "—" : col === "delta" && value > 0 ? "+" + value : value}
                </div>;
              })}
            </TableCell>)}
            <TableCell className="hidden max-w-64 pl-8 lg:table-cell">{status}</TableCell>
          </TableRow>
          {!!event.edits?.length && <Wording edits={event.edits} />}
          {open && <ChartRow chart={chart} cols={8} />}
        </Fragment>;
      })}</TableBody>
    </Table>
    {entries.length > limit && <button className={cn(action, "text-sm")} aria-expanded={expanded} onClick={() => expand(!expanded)}>
      {expanded ? "Show fewer changes" : <>Show all <Fig>{entries.length}</Fig> changes</>}
    </button>}
  </>;
}

export default function Impact() {
  const [params, set] = useUrlState();
  const windowSize = params.get("window") === "7" ? 7 : 14;
  const span = params.get("span") === "90" ? 90 : params.get("span") === "14" ? 14 : 30;
  const report = useQuery(impactQuery(windowSize));
  const all = report.data?.templates ?? [];
  const filter = params.get("watch") ?? "both";
  const expected = (t: ImpactTemplate) => Math.max(
    filter === "deploys" ? 0 : t.quiet?.expected ?? 0,
    filter === "projects" ? 0 : t.quietDeployments?.expected ?? 0,
  );
  const firstWatched = all.reduce((best, t) => expected(t) > expected(best) ? t : best, all[0]);
  const selected = all.find(t => t.code === params.get("template")) ?? firstWatched ?? all[0];
  const metric = params.get("metric") ?? (filter === "deploys" || (filter === "both" && (selected?.quietDeployments?.expected ?? 0) > (selected?.quiet?.expected ?? 0)) ? "deploys" : "projects");
  const query = params.get("query") ?? "";
  const on = params.get("on") ?? "";
  const [open, setOpen] = useState(params.has("template") && !on ? "browse" : "");
  const detail = useQuery({ ...impactQuery(windowSize, selected?.code, query, on), enabled: !!selected && !!(open || on) });
  const t = detail.data?.templates[0];
  const keywords = [...new Set([t?.searchQuery, ...(t?.keywords ?? []), ...(selected?.changes.map(c => c.query) ?? [])].filter((q): q is string => !!q))];
  const [scope, setScope] = useState("");
  const [measure, setMeasure] = useState<Measure>("newProjects");
  const [field, setField] = useState("all");
  const anchor = params.get("date") || on;
  const changes = all.flatMap(template => template.changes.map(event => ({ template, event })));
  const active = on && t?.changes.find(c => c.change === "Selected date");
  const entries = changes.filter(({ template, event }) =>
    (!scope || template.code === scope) &&
    (field === "all" || event.change.split(", ").some(label => label.toLowerCase() === field.toLowerCase())));
  const sorted = [...all].sort((a, b) => a.name.localeCompare(b.name));
  const jump = (id: string) => requestAnimationFrame(() => {
    const el = document.getElementById(id);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "start" });
  });
  const browse = open === "browse";
  const controls = selected && (
    <div className={cn("flex flex-wrap items-end gap-3", browse ? "border-b border-foreground pb-2" : "border-t pt-2")}>
      {browse && <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">Template
        <select className={cn(select, "w-60 text-foreground max-sm:w-full")} value={selected.code}
          onChange={e => set({template: e.target.value, metric: null, query: null, on: null, date:null})}>
          {sorted.map(row => <option value={row.code} key={row.code}>{row.name}</option>)}
        </select>
      </label>}
      <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">Search term
        <select className={cn(select, "w-48 text-foreground max-sm:w-full")} value={t?.searchQuery || ""} disabled={!keywords.length}
          onChange={e => set({query: e.target.value})}>
          {!keywords.length && <option value="">{detail.isPending ? "Loading…" : "No tracked terms"}</option>}
          {keywords.map(q => <option key={q}>{q}</option>)}
        </select>
      </label>
      <div><Choices label="Chart range" value={String(span)} change={key => set({ span: key })}
        options={[["14","14 days"],["30","30 days"],["90","90 days"]]} /></div>
      {selected.health != null && <Link className={cn(action, "text-sm sm:ml-auto")} to={"/health?t=" + selected.templateId}>Check health</Link>}
    </div>
  );
  // The URL can lag the disclosure by one render. Never put the previous
  // template's readings under the newly opened name.
  const loading = detail.isPending || (!browse && selected && !(
    open.startsWith("pause/") ? open === "pause/" + selected.code + "/" + metric
      : open.startsWith(selected.code + "/" + anchor + "/")
  ));
  const panel = selected && (
    <section id="template-detail" aria-label={"Daily activity for " + selected.name} className="space-y-3">
      {browse && controls}
      {loading ? <Skeleton className="h-96" /> : detail.isError ?
        <p role="alert">Couldn’t load the daily readings. <button className={action} onClick={() => detail.refetch()}>Retry</button></p>
        : t ? <ImpactHistory key={t.templateId + span + anchor} template={t} windowSize={windowSize} pauseType={anchor ? "" : metric} anchor={anchor} range={span} onCompare={date => {
            setOpen(""); set({on: date, date: null, template: selected.code}); setScope(selected.code); setField("all"); jump("comparisons");
          }} /> : <p>No readings for this template.</p>}
      {!browse && controls}
    </section>
  );
  const chart: Chart = {
    open, panel,
    toggle(id, template, event, metric) {
      if (open === id) {
        setOpen("");
        set({date: null, ...(!on && !scope ? {template: null, metric: null, query: null} : {})});
        return;
      }
      setOpen(id);
      set({ template: template.code, metric: metric ?? null, query: event?.query ?? null,
        on: event?.change === "Selected date" ? event.date : null, date: event?.date ?? null });
      // Closing an earlier chart can move the new trigger out of view.
      requestAnimationFrame(() => {
        const row = document.querySelector<HTMLElement>("main tr[data-open]");
        if (!row) return;
        const top = row.getBoundingClientRect().top;
        if (top < 112 || top > window.innerHeight / 2) row.scrollIntoView({ block: "start" });
      });
    },
  };
  return <main className="viz shell space-y-6 py-6">
    <PageHeader title="Impact" sub="Compare activity around edits and investigate unusual pauses.">
      {report.data && <span className="text-sm text-muted-foreground">Sampled {fmtAgo(report.data.sampledAt, new Date().toISOString())} ago · UTC</span>}
      {selected && <div className="flex items-center gap-4 text-sm">
        <button className={action} onClick={() => jump("watch")}>Unusually quiet</button>
        <button className={action} aria-expanded={browse} onClick={() => setOpen(browse ? "" : "browse")}>
          {browse ? "Hide charts" : "View charts"}
        </button>
      </div>}
    </PageHeader>
    {report.isPending ? <Skeleton className="h-52" /> : report.isError ?
      <p role="alert">Couldn’t load impact data. <button className={action} onClick={() => report.refetch()}>Retry</button></p>
      : !selected ? <p>Waiting for the first published template sample.</p> : <>
        {browse && panel}
        <div tabIndex={-1} id="comparisons" className="scroll-mt-16 outline-none [&>section]:pt-0">
          <Section id="changes" title="Before and after" text="Select a template name for daily charts. Totals use full UTC days on each side of the edit, excluding the day itself. Other edits may affect the result.">
            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              <select aria-label="Filter changes by template" className={cn(select, "w-60 max-sm:w-full")}
                value={scope}
                onChange={e => {
                  const code = e.target.value;
                  setOpen("");
                  setScope(code);
                  set({template: code || null, metric: null, query: null, on: null, date: null});
                }}>
                <option value="">All templates</option>
                {sorted.map(row => <option value={row.code} key={row.code}>{row.name}</option>)}
              </select>
              <Choices label="Changes to show" options={[["all","All edits"],["Name","Names"],["Description","Descriptions"]]}
                value={field} change={value => { setOpen(""); setField(value); if (on && value !== "all") set({on:null}); }} />
              <Choices label="Days on each side" options={[["7","7 days"],["14","14 days"]]}
                value={String(windowSize)} change={key => set({window:key})} />
              <div className="flex flex-wrap items-center gap-2 text-sm lg:ml-auto">
                <span className="text-muted-foreground">Sort figures by</span>
                <Choices label="Primary measure" options={Object.entries(labels)} value={measure}
                  change={key => setMeasure(key as Measure)} />
              </div>
            </div>
            {on && <div className="flex flex-wrap items-center justify-between bg-muted px-3 py-1 text-sm">
              <span>Comparing {selected.name} around <Fig>{on}</Fig></span>
              {detail.isPending && <span role="status">Loading totals…</span>}
              {detail.isError && <span role="alert">Couldn’t load that date. <button className={action} onClick={() => detail.refetch()}>Retry</button></span>}
              <button className={action} onClick={() => { setOpen(""); set({on:null, date:null}); }}>Clear date</button>
            </div>}
            <Comparisons key={field + "/" + scope} measure={measure}
              entries={entries} selectedDay={active && t ? { template:t, event:active } : undefined} chart={chart} />
          </Section>
        </div>
        <Watch templates={all} chart={chart} filter={filter} stale={!!report.data?.stale}
          setFilter={key => {
            if (open.startsWith("pause/")) setOpen("");
            set({watch:key});
          }} />
      </>}
  </main>;
}
