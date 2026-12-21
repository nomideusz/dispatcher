import { useState } from "react";
import { cn } from "~/lib/utils";
import type { ImpactDay, ImpactTemplate, Rank } from "~/queries/impact";

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
export const shortDate = (date: string) => dateFormat.format(new Date(date));
const position = (r: Rank | null) => !r ? "—" : "#" + r.first + (r.last > r.first ? "–" + r.last : "");
type Track = {
  title: string;
  hint: string;
  color: string;
  value: (d: ImpactDay) => number | null;
  label: (d: ImpactDay) => string;
  bars?: boolean;
  rank?: boolean;
  ceiling?: number;
};

function Plot({ days, track, cursor, shaded, marks, edit, windowSize }: {
  days: ImpactDay[]; track: Track; cursor: number; shaded: number; marks: Set<string>; edit: number; windowSize: number;
}) {
  const values = days.map(track.value);
  const known = values.filter((x): x is number => x != null);
  const low = track.rank && known.length ? Math.min(...known) : 0;
  const high = track.ceiling ?? Math.max(low + 1, ...known);
  const step = 1000 / days.length;
  const x = (i: number) => step * (i + 0.5);
  const y = (v: number) => {
    const fraction = (v - low) / (high - low);
    return 6 + (track.rank ? fraction : 1 - fraction) * 46;
  };
  return (
    <div className="relative my-1 h-12 min-w-0" aria-hidden>
      <svg viewBox="0 0 1000 58" preserveAspectRatio="none" className="size-full">
        <rect x={1000 - shaded * step} width={shaded * step} height="58" fill="var(--muted)" />
        {edit >= 0 && <>
          <rect x={(edit - windowSize) * step} width={windowSize * step} height="58" fill="var(--muted)" />
          <rect x={(edit + 1) * step} width={windowSize * step} height="58" fill="var(--muted)" />
        </>}
        {days.map((d, i) => (
          <line key={d.date} x1={x(i)} x2={x(i)} y2="58"
            vectorEffect="non-scaling-stroke" stroke={marks.has(d.date) ? "var(--viz-caution)" : "var(--border)"}
            strokeDasharray={marks.has(d.date) ? "3 2" : undefined} opacity={i !== edit && (marks.has(d.date) || i % Math.ceil(days.length / 15) === 0) ? 1 : 0} />
        ))}
        <rect x={cursor * step} width={step} height="58" fill="var(--foreground)" opacity=".09" />
        {values.map((v, i) => {
          if (v == null) return null;
          if (track.bars) return <rect key={i} x={x(i) - step * .3} y={y(v)} height={v === 0 ? 1 : 52 - y(v)}
            width={step * .6} fill={track.color} />;
          const prev = values[i - 1];
          return <g key={i} stroke={track.color}>
            {prev != null && <line x1={x(i-1)} x2={x(i)} y1={y(prev)} y2={y(v)} strokeWidth="2" vectorEffect="non-scaling-stroke" />}
            {(i === cursor || (prev == null && values[i+1] == null)) &&
              <line x1={x(i)} x2={x(i)} y1={y(v)-2} y2={y(v)+2} strokeWidth="4" vectorEffect="non-scaling-stroke" />}
          </g>;
        })}
        {edit >= 0 && <line x1={x(edit)} x2={x(edit)} y2="58" stroke="var(--viz-caution)"
          strokeWidth="2" vectorEffect="non-scaling-stroke" />}
      </svg>
      {!known.length && <span className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">
        {track.title === "Search" && days.some(d => d.search === 0) ? "Outside results" : "No readings"}
      </span>}
    </div>
  );
}

export function ImpactHistory({ template, range, onCompare, pauseType, anchor, windowSize }: {
  windowSize: number; pauseType: string; anchor: string; template: ImpactTemplate; range: number; onCompare: (date: string) => void;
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
  const tracks: Track[] = [
    { title: "New projects", hint: "Daily gains", bars: true, color: "var(--chart-1)",
      value: d => d.newProjects, label: d => String(d.newProjects ?? "—") },
    { title: "Deployments", hint: "Includes redeploys", bars: true, color: "var(--viz-down)",
      value: d => d.deployments, label: d => String(d.deployments ?? "—") },
    { title: "Health", hint: "Last score", ceiling: 100, color: "var(--chart-2)",
      value: d => d.health, label: d => d.health == null ? "—" : Math.round(d.health) + "%" },
    { title: "Search", hint: template.searchQuery || "No keyword", rank: true, color: "var(--chart-3)",
      value: d => d.search || null, label: d => d.search === 0 ? "Out" : d.search ? "#" + d.search : "—" },
    { title: "Catalog", hint: "Recent projects", rank: true, color: "var(--chart-5)",
      value: d => d.catalog?.first ?? null, label: d => position(d.catalog) },
    { title: "Popular", hint: "Lifetime projects", rank: true, color: "var(--chart-4)",
      value: d => d.popular?.first ?? null, label: d => position(d.popular) },
  ];

  const grid = "grid grid-cols-[6rem_minmax(0,1fr)_5rem] items-center sm:grid-cols-[10rem_minmax(0,1fr)_8rem]";
  const deploymentPause = pauseType === "deploys" || (pauseType === "both" && !template.quiet);
  const pause = !pauseType ? null : deploymentPause ? template.quietDeployments : template.quiet;
  // Events are newest first, but transitions within a day are chronological.
  // Show every step on a rename day, even when the last edit reversed the first.
  const renames = changes.slice().reverse().flatMap(c => (c.edits ?? []).flatMap(e => e.name ? [{ date: c.date, ...e.name }] : []));
  const today = renames.filter(r => r.date === current.date);
  const previous = renames.filter(r => r.date < current.date).at(-1);
  const name = today.length
    ? [today[0].before, ...today.map(r => r.after)].join(" → ")
    : previous?.after ?? renames[0]?.before;
  const reading = [shortDate(current.date), name, ...tracks.map(t => t.title + " " + t.label(current))].filter(Boolean).join(", ");
  return (
    <div>
      {center >= 0 && <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <button className="inline-flex min-h-7 items-center gap-1 font-medium text-primary underline-offset-3 hover:underline"
          onClick={() => { showLatest(false); pick(null); }}>
          <span className="h-4 w-0.5 bg-[var(--viz-caution)]" aria-hidden />
          {renames.some(r => r.date === anchor) ? "Name changed" : "Comparison date"} · {shortDate(anchor)}
        </button>
        {edit >= 0 ? <span className="text-muted-foreground">Shaded periods cover up to {windowSize} days on each side.</span>
          : <span className="text-muted-foreground">Outside this range. Select the comparison date to return.</span>}
      </div>}
      <div className={cn(grid, "pb-1 text-xs text-muted-foreground tabular-nums")}>
        <span>UTC</span>
        <div className="flex justify-between">
          {[0, .25, .5, .75, 1].map(f => <span key={f} className={f !== 0 && f !== 1 ? "hidden sm:block" : ""}>
            {shortDate(days[Math.round(f * (days.length - 1))].date)}
          </span>)}
        </div>
        <strong className="text-right text-foreground">{shortDate(current.date)}</strong>
      </div>
      <div className="relative">
        {tracks.map(t => (
          <div className={cn(grid, "border-t")} key={t.title}>
            <div className="pr-1 text-sm font-semibold">{t.title}
              <div className="wrap-anywhere text-xs font-normal text-muted-foreground" title={t.hint}>{t.hint}</div>
            </div>
            <Plot days={days} track={t} cursor={cursor} marks={marks} edit={edit} windowSize={windowSize}
              shaded={pause ? Math.min(days.length, pause.days + 1) : 0} />
            <span className="text-right text-xs font-medium wrap-anywhere tabular-nums sm:text-sm">{t.label(current)}</span>
          </div>
        ))}
        <div aria-hidden className="absolute inset-y-0 right-20 left-24 cursor-crosshair touch-pan-y sm:right-32 sm:left-40"
          onClick={e => {
            const box = e.currentTarget.getBoundingClientRect();
            pick(Math.max(0, Math.min(days.length - 1, Math.floor((e.clientX - box.left) * days.length / box.width))));
          }} />
      </div>
      <div className={cn(grid, "border-t text-xs text-muted-foreground")}>
        <label htmlFor="reading-date">Read a day</label>
        <input id="reading-date" type="range" min={0} max={days.length - 1} value={cursor}
          aria-valuetext={reading} onChange={e => pick(e.currentTarget.valueAsNumber)}
          className="m-0 h-8 w-full cursor-pointer accent-primary focus-visible:outline-2 focus-visible:outline-ring" />
        <button className="min-h-8 text-right text-primary underline-offset-3 hover:underline" onClick={() => { showLatest(true); pick(null); }}>Latest</button>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-t pt-2 text-sm">
        <p><span className="font-medium tabular-nums">{shortDate(current.date)}</span>
          {current.date === new Date().toISOString().slice(0, 10) ? " · Today so far" : !current.complete ? " · Incomplete project data" : ""}
          {current.shortGap && " · Sampling gap"}
          {changes.filter(c => c.date === current.date).map(c => " · " + c.change).join("")}
        </p>
        {current.date >= history[Math.max(0, history.length - 90)].date &&
        <button className="min-h-7 text-primary underline underline-offset-3" onClick={() => onCompare(current.date)}>
          Compare weeks around {shortDate(current.date)}
        </button>}
      </div>
      {name && <p className="my-1 text-sm wrap-anywhere">
        <strong>{today.length ? "Name change" : "Listed as"}</strong> · {name}
      </p>}
      <p className="text-xs text-muted-foreground">Select a day on the chart or move the slider.
        {pause && (deploymentPause ? " Shading marks the deployment pause." : " Shading marks the pause in new projects.")} {days.some((d, i) => i !== edit && marks.has(d.date)) && "Dashed lines mark other changes."} Higher positions appear nearer the top.</p>
      <details className="mt-2 text-sm">
        <summary className="w-fit cursor-pointer py-1 text-primary">How to read these numbers</summary>
        <div className="max-w-prose space-y-2 py-2 text-muted-foreground">
          <p>New projects count increases in Railway’s project total. Deployments include redeploys and usually update daily. Health shows the last score each day. A dash means no reading or no score. For gaps of up to six hours within a day, totals use the counter change across the gap. Changes that reversed during the gap may be missed.</p>
          <p>Search shows this listing’s position for the selected keyword. “Out” means it was absent from the returned results.</p>
          <p>Catalog and Popular are estimated from daily marketplace counts. The line uses the best position in a tie. The full catalog sorts by recent projects. Only the first eight eligible listings appear on Popular. Higher project counts can improve rank, too.</p>
        </div>
      </details>
    </div>
  );
}
