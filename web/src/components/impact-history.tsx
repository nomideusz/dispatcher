import { useState } from "react";
import { DayTracks, type Track } from "~/components/day-tracks";
import { kindList } from "~/components/impact-kinds";
import { fmtDay } from "~/lib/format";
import type { ImpactDay, ImpactTemplate, Rank } from "~/queries/impact";

const position = (r: Rank | null) => !r ? "—" : "#" + r.first + (r.last > r.first ? "–" + r.last : "");

/** One template's days. `anchor` is the change being compared, over
 * `compared` days on each side; without one, any pause is shaded. */
export function ImpactHistory({ template, range, onCompare, anchor, compared }: {
  template: ImpactTemplate; range: number; anchor: string; compared: number; onCompare: (date: string) => void;
}) {
  const [picked, pick] = useState<number | null>(null);
  const [latest, showLatest] = useState(false);
  const history = template.days ?? [];
  const center = history.findIndex(d => d.date === anchor);
  // Keep the edit visible even when it predates the most recent chart range.
  const start = Math.max(0, Math.min(history.length - range,
    center < 0 || latest ? history.length - range : center - Math.floor(range / 2)));
  const days = history.slice(start, start + range);
  if (!days.length) return <p>No daily readings yet.</p>;
  const edit = days.findIndex(d => d.date === anchor);
  const cursor = Math.min(days.length - 1, picked ?? (edit < 0 || latest ? days.length - 1 : edit));
  const current = days[cursor];
  const changes = template.changes.filter(c => c.change !== "Selected date");
  const marks = new Set(changes.map(c => c.date));
  const tracks: Track<ImpactDay>[] = [
    { title: "New projects", hint: "Daily gains", bars: true, color: "var(--chart-1)",
      value: d => d.newProjects, label: d => String(d.newProjects ?? "—") },
    { title: "Deployments", hint: "Includes redeploys", bars: true, color: "var(--viz-down)",
      value: d => d.deployments, label: d => String(d.deployments ?? "—") },
    { title: "Search", hint: template.searchQuery ? "“" + template.searchQuery + "”" : "No keyword", rank: true, color: "var(--chart-3)",
      empty: days.some(d => d.search === 0) ? "Outside results" : undefined,
      value: d => d.search || null, label: d => d.search === 0 ? "Out" : d.search ? "#" + d.search : "—" },
    { title: "Health", hint: "Last score", ceiling: 100, color: "var(--chart-2)",
      value: d => d.health, label: d => d.health == null ? "—" : Math.round(d.health) + "%" },
    { title: "Catalog", hint: "Recent projects", rank: true, color: "var(--chart-5)",
      value: d => d.catalog?.first ?? null, label: d => position(d.catalog) },
    { title: "Popular", hint: "Lifetime projects", rank: true, color: "var(--chart-4)",
      value: d => d.popular?.first ?? null, label: d => position(d.popular) },
  ];

  const pause = anchor ? null : template.quiet ?? template.quietDeployments;
  // Events are newest first, but transitions within a day are chronological.
  // Show every step on a rename day, even when the last edit reversed the first.
  const renames = changes.slice().reverse().flatMap(c => (c.edits ?? []).flatMap(e => e.name ? [{ date: c.date, ...e.name }] : []));
  const today = renames.filter(r => r.date === current.date);
  const previous = renames.filter(r => r.date < current.date).at(-1);
  const name = today.length
    ? [today[0].before, ...today.map(r => r.after)].join(" → ")
    : previous?.after ?? renames[0]?.before;
  const reading = [fmtDay(current.date), name, ...tracks.map(t => t.title + " " + t.label(current))].filter(Boolean).join(", ");
  return (
    <div>
      {center >= 0 && <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <button type="button" className="inline-flex min-h-7 items-center gap-1 font-medium text-primary underline-offset-3 hover:underline"
          onClick={() => { showLatest(false); pick(null); }}>
          <span className="h-4 w-0.5 bg-[var(--viz-caution)]" aria-hidden />
          {kindList(changes.find(c => c.date === anchor)?.change ?? "Selected date")} · {fmtDay(anchor)}
        </button>
        <span className="text-muted-foreground">{edit < 0 ? "Outside this range. Press the date to return."
          : compared > 0 ? "Shading marks the days compared." : "No full days to compare yet."}</span>
      </div>}
      <DayTracks days={days} tracks={tracks} cursor={cursor} reading={reading} marks={marks} edit={edit} compared={compared}
        shaded={pause ? Math.min(days.length, pause.days + 1) : 0}
        onPick={pick} onLatest={() => { showLatest(true); pick(null); }} />
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-t pt-2 text-sm">
        <p><span className="font-medium tabular-nums">{fmtDay(current.date)}</span>
          {current.date === new Date().toISOString().slice(0, 10) ? " · Today so far" : !current.complete ? " · Incomplete project data" : ""}
          {current.shortGap && " · Sampling gap"}
          {changes.filter(c => c.date === current.date).map(c => " · " + kindList(c.change)).join("")}
        </p>
        {current.date >= history[Math.max(0, history.length - 90)].date && current.date !== anchor &&
        <button type="button" className="min-h-7 text-primary underline underline-offset-3" onClick={() => onCompare(current.date)}>
          Compare the days around {fmtDay(current.date)}
        </button>}
      </div>
      {name && <p className="my-1 text-sm wrap-anywhere">
        <strong>{today.length ? "Name change" : "Listed as"}</strong> · {name}
      </p>}
      <p className="text-xs text-muted-foreground">
        {pause && (template.quiet ? "Shading marks the pause in new projects. " : "Shading marks the deployment pause. ")}
        {days.some((d, i) => i !== edit && marks.has(d.date)) && "Dashed lines mark other changes. "}
        Higher positions appear nearer the top.</p>
      <details className="mt-2 text-sm">
        <summary className="w-fit cursor-pointer py-1 text-primary">How to read these numbers</summary>
        <div className="max-w-prose space-y-2 py-2 text-muted-foreground">
          <p>New projects count increases in Railway’s project total. Deployments include redeploys and usually update daily. Health shows the last score each day. A dash means no reading or no score. For gaps within a day, totals use the counter change across the gap. Changes that reversed during the gap may be missed.</p>
          <p>Search shows this listing’s position for the selected keyword. “Out” means it was absent from the returned results.</p>
          <p>Catalog and Popular are estimated from daily marketplace counts. The line uses the best position in a tie. The full catalog sorts by recent projects. Only the first eight eligible listings appear on Popular. Higher project counts can improve rank, too.</p>
        </div>
      </details>
    </div>
  );
}
