import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { ImpactCatalog } from "~/components/impact-catalog";
import { ChangeDetail, ChangesTable, TemplateChanges } from "~/components/impact-changes";
import { ImpactHistory } from "~/components/impact-history";
import { ImpactKinds, kindLabel } from "~/components/impact-kinds";
import { ImpactQuiet } from "~/components/impact-quiet";
import { Fig, PageHeader, Section, useUrlState } from "~/components/page";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { fmtAgo, fmtDay } from "~/lib/format";
import { type Entry, entryId, type Group, groupChanges, SHOWS, type Show } from "~/lib/impact-groups";
import { cn } from "~/lib/utils";
import { impactQuery, type ImpactChange } from "~/queries/impact";

export function meta() {
  return [{ title: "Impact · Dispatcher" }];
}

const action = "min-h-7 text-left font-medium text-primary underline-offset-3 hover:underline focus-visible:outline-2 focus-visible:outline-ring";
const select = "h-9 max-w-full min-w-0 border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring";

function Choices({ label, options, value, change }: {
  label: string; options: [string, string][]; value: string; change: (key: string) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full border bg-muted p-0.5">
      {options.map(([key, text]) => <button type="button" key={key} aria-pressed={key === value} onClick={() => change(key)}
        className={cn("h-7 px-2 text-xs font-medium tabular-nums focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:h-9",
          key === value ? "bg-background ring-1 ring-foreground/25" : "text-muted-foreground hover:text-foreground")}>
        {text}
      </button>)}
    </div>
  );
}

const SHOW_LABELS: Record<Show, string> = { moved: "Something moved", early: "Too few days", flat: "No clear change", all: "All" };

const jump = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "start" }));

export default function Impact() {
  const [params, set] = useUrlState();
  const windowSize = params.get("window") === "14" ? 14 : 7;
  const span = params.get("span") === "90" ? 90 : params.get("span") === "14" ? 14 : 30;
  const kind = params.get("kind") ?? "";
  const scope = params.get("template") ?? "";
  const day = params.get("date") ?? "";
  const on = params.get("on") ?? "";
  // One template or one day is a short list, so it opens in full.
  const show = SHOWS.find(s => s === params.get("show")) ?? (scope || day ? "all" : "moved");

  const report = useQuery(impactQuery(windowSize));
  const all = report.data?.templates ?? [];
  const entries = all.flatMap(template => template.changes.map(event => ({ template, event })));
  const { groups, count } = groupChanges(all, show, (template, event) =>
    (!scope || template.code === scope) && (!day || event.date === day) && (!kind || event.change.split(", ").includes(kind)));
  // A chosen template is one row, so it starts open; "-" is that row closed.
  const open = params.get("open") ?? (scope && groups[0] ? entryId(groups[0]) : "");

  // The daily readings: of the open change's template, or the chosen one.
  const opened = entries.find(e => entryId(e) === open);
  const code = opened?.template.code ?? scope;
  const selected = all.find(t => t.code === code);
  const query = params.get("query") ?? opened?.event.search?.moves[0]?.query ?? opened?.event.query ?? "";
  const detail = useQuery({
    ...impactQuery(windowSize, code, query, on), enabled: !!selected,
    // Another keyword or date keeps the chart up while it loads.
    placeholderData: last => last?.templates[0]?.code === code ? last : undefined,
  });
  const t = detail.data?.templates[0];
  const manual = on ? t?.changes.find(c => c.change === "Selected date") : undefined;
  const pinned = manual && t && scope === t.code ? { template: t, event: manual } : undefined;
  const event: ImpactChange | undefined = open === scope + "/on" ? pinned?.event
    : t?.changes.find(c => c.date === opened?.event.date && c.change !== "Selected date");
  // A picked date needs a row even when the template never changed.
  const rows: Group[] = groups.length || !pinned ? groups : [{ ...pinned, result: "flat" }];
  const openCode = opened?.template.code ?? (open === scope + "/on" ? scope : undefined);
  const inTemplate: Entry[] = selected
    ? [...(pinned ? [pinned] : []), ...selected.changes.map(event => ({ template: selected, event }))] : [];
  const keywords = [...new Set([t?.searchQuery, ...(t?.keywords ?? [])])].filter((q): q is string => !!q);

  const spans = <Choices label="Days on the chart" value={String(span)} change={key => set({ span: key === "30" ? null : key })}
    options={[["14", "14d"], ["30", "30d"], ["90", "90d"]]} />;
  const chart = selected && (detail.isError
    ? <p role="alert">Couldn’t load the daily readings. <button type="button" className={action} onClick={() => detail.refetch()}>Retry</button></p>
    : !t ? <Skeleton className="h-96" /> : <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">Keyword on the chart
          <select className={cn(select, "w-60")} value={t.searchQuery ?? ""} disabled={!keywords.length} onChange={e => set({ query: e.target.value })}>
            {!keywords.length && <option value="">No tracked keywords</option>}
            {keywords.map(q => <option key={q}>{q}</option>)}
          </select>
        </label>
        {spans}
        {selected.health != null && <Link className={cn(action, "text-sm sm:ml-auto")} to={"/health?t=" + selected.templateId}>Check health</Link>}
      </div>
      <ImpactHistory key={code + span + (event?.date ?? "")} template={t} anchor={event?.date ?? ""} compared={event?.days ?? 0} range={span}
        onCompare={date => { set({ template: code, on: date, date: null, kind: null, show: null, open: code + "/on" }); jump("changes"); }} />
    </div>);

  const toggle = (group: Group) => {
    set({ open: openCode === group.template.code ? scope ? "-" : null : entryId(group), query: null });
    // Closing an earlier row can move the pressed one out of view.
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>("#changes tr[data-open]");
      const top = row?.getBoundingClientRect().top ?? 200;
      if (top < 112 || top > window.innerHeight / 2) row?.scrollIntoView({ block: "start" });
    });
  };
  const clear = { template: null, kind: null, date: null, on: null, show: null, open: null, query: null };

  return <main className="viz shell space-y-6 py-6">
    <PageHeader title="Impact" sub="What followed our changes in search, new projects, deployments and health.">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
        {report.data && <span>Sampled {fmtAgo(report.data.sampledAt, new Date().toISOString())} ago · UTC days</span>}
        <div className="flex items-center gap-2">Compare
          <Choices label="Days compared on each side of a change" options={[["7", "7 days"], ["14", "14 days"]]}
            value={String(windowSize)} change={key => set({ window: key === "7" ? null : key })} />
          each side</div>
      </div>
    </PageHeader>
    {report.isPending ? <Skeleton className="h-96" /> : report.isError ?
      <p role="alert">Couldn’t load impact data. <button type="button" className={action} onClick={() => report.refetch()}>Retry</button></p>
      : !all.length ? <p>Waiting for the first published template sample.</p> : <>
        {!!report.data?.kinds?.length && <ImpactKinds kinds={report.data.kinds} days={windowSize} since={report.data.days?.[0]?.date} kind={kind}
          onKind={k => { set({ ...clear, kind: k === kind ? null : k }); if (k !== kind) jump("changes"); }} />}
        <Section id="changes" title="Changes" text="One row per template, with its latest matching change and the days before and after it. Press a template for all its changes, their wording and keywords, and the daily chart.">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex flex-wrap gap-1" role="group" aria-label="Show templates by result">
              {SHOWS.map(s => <Button key={s} size="xs" aria-pressed={s === show} variant={s === show ? "secondary" : "ghost"}
                onClick={() => set({ show: s, open: null, query: null })}>
                {SHOW_LABELS[s]} <span className="text-muted-foreground tabular-nums">{count[s]}</span>
              </Button>)}
            </div>
            <div className="flex flex-wrap items-center gap-2 max-sm:w-full sm:ml-auto">
              <select aria-label="Kind of change" className={cn(select, "max-sm:flex-1")} value={kind}
                onChange={e => set({ kind: e.target.value || null, open: null, query: null })}>
                <option value="">All kinds</option>
                {(report.data?.kinds ?? []).map(k => <option key={k.kind} value={k.kind}>{kindLabel(k.kind)}</option>)}
              </select>
              <select aria-label="Template" className={cn(select, "sm:w-60 max-sm:w-0 max-sm:flex-1")} value={scope}
                onChange={e => set({ ...clear, template: e.target.value || null })}>
                <option value="">All templates</option>
                {[...all].sort((a, b) => a.name.localeCompare(b.name)).map(row => <option value={row.code} key={row.code}>{row.name}</option>)}
              </select>
            </div>
          </div>
          {(day || on) && <div className="flex flex-wrap items-center justify-between gap-x-4 bg-muted px-3 py-1 text-sm">
            <span>{day ? <>Changes on <Fig>{fmtDay(day)}</Fig></> : <>{selected?.name} around <Fig>{fmtDay(on)}</Fig></>}</span>
            <button type="button" className={action} onClick={() => set({ date: null, on: null, open: null })}>Clear date</button>
          </div>}
          <ChangesTable key={[scope, day, kind, show].join("/")} groups={rows} open={openCode} window={windowSize} onToggle={toggle}
            empty={<>No changes match. <button type="button" className={action} onClick={() => set(clear)}>Show what moved</button></>}
            panel={<div className="space-y-6">
              {inTemplate.length > 1 && <TemplateChanges key={code} entries={inTemplate} selected={open} window={windowSize}
                onSelect={entry => set({ open: entryId(entry), query: null })} />}
              {event ? <ChangeDetail event={event} window={windowSize} /> : !detail.isError && <Skeleton className="h-24" />}
              {chart}
            </div>} />
          {scope && !rows.length && <div className="pt-4">{chart}</div>}
        </Section>
        {!!report.data?.days?.length && <Section id="days" title="The catalog day by day" text="All templates together, with the changes made each day.">
          {spans}
          <ImpactCatalog key={span} days={report.data.days} range={span}
            onDay={date => { set({ ...clear, date }); jump("changes"); }} />
        </Section>}
        <ImpactQuiet templates={all} stale={!!report.data?.stale}
          onOpen={q => { set({ ...clear, template: q.code }); jump("changes"); }} />
      </>}
  </main>;
}
