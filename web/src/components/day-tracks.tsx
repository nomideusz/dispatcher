import { useId } from "react";
import { fmtDay } from "~/lib/format";
import { cn } from "~/lib/utils";

/** One series on the shared day axis. */
export type Track<D> = {
  title: string;
  hint: string;
  color: string;
  value: (d: D) => number | null;
  label: (d: D) => string;
  bars?: boolean;
  /** Position: 1 sits at the top. */
  rank?: boolean;
  /** Scale to the readings, not from zero, so a small drift shows. */
  fit?: boolean;
  ceiling?: number;
  /** What to say when no day has a reading. */
  empty?: string;
};

/** One burst would flatten every other day. Past four times a busy day the
 * bars are cut, and marked as cut. */
function cutoff(known: number[]) {
  const sorted = [...known].sort((a, b) => b - a);
  const busy = sorted[Math.floor(sorted.length / 10)] ?? 0;
  return busy >= 10 && sorted[0] > busy * 4 ? Math.round(busy * 1.5) : null;
}

type Marks = {
  /** Dates with a change. */
  marks: Set<string>;
  /** The day being compared, -1 for none, and the days on each side. */
  edit?: number;
  compared?: number;
  /** How many of the latest days to shade. */
  shaded?: number;
};

function Plot<D extends { date: string }>({ days, track, cursor, cut, marks, edit = -1, compared = 0, shaded = 0 }: Marks & {
  days: D[]; track: Track<D>; cursor: number; cut: number | null;
}) {
  const values = days.map(track.value);
  const known = values.filter((x): x is number => x != null);
  const zoom = track.rank || track.fit;
  const low = zoom && known.length ? Math.min(...known) : 0;
  const high = cut ?? track.ceiling ?? Math.max(low + (track.fit ? 0.02 : 1), ...known);
  const step = 1000 / days.length;
  const x = (i: number) => step * (i + 0.5);
  const y = (v: number) => {
    const fraction = Math.min(1, (v - low) / (high - low));
    return 6 + (track.rank ? fraction : 1 - fraction) * 46;
  };
  return (
    <div className="relative my-1 h-12 min-w-0" aria-hidden>
      <svg viewBox="0 0 1000 58" preserveAspectRatio="none" className="size-full">
        <rect x={1000 - shaded * step} width={shaded * step} height="58" fill="var(--muted)" />
        {edit >= 0 && <>
          <rect x={(edit - compared) * step} width={compared * step} height="58" fill="var(--muted)" />
          <rect x={(edit + 1) * step} width={compared * step} height="58" fill="var(--muted)" />
        </>}
        {days.map((d, i) => (
          <line key={d.date} x1={x(i)} x2={x(i)} y2="58"
            vectorEffect="non-scaling-stroke" stroke={marks.has(d.date) ? "var(--viz-caution)" : "var(--border)"}
            strokeDasharray={marks.has(d.date) ? "3 2" : undefined} opacity={i !== edit && (marks.has(d.date) || i % Math.ceil(days.length / 15) === 0) ? 1 : 0} />
        ))}
        <rect x={cursor * step} width={step} height="58" fill="var(--foreground)" opacity=".09" />
        {values.map((v, i) => {
          if (v == null) return null;
          if (track.bars) return <g key={i}>
            <rect x={x(i) - step * .3} y={y(v)} height={v === 0 ? 1 : 52 - y(v)} width={step * .6} fill={track.color} />
            {cut != null && v > cut && <rect x={x(i) - step * .4} y="13" width={step * .8} height="4" fill="var(--background)" />}
          </g>;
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
        {track.empty ?? "No readings"}
      </span>}
    </div>
  );
}

/** A fitted track has no zero line, so it names its ends. */
function Range<D>({ days, track }: { days: D[]; track: Track<D> }) {
  const known = days.filter(d => track.value(d) != null).sort((a, b) => track.value(a)! - track.value(b)!);
  if (!known.length) return null;
  return <span className="block tabular-nums">{track.label(known[0])} – {track.label(known.at(-1)!)}</span>;
}

const grid = "grid grid-cols-[6rem_minmax(0,1fr)_5rem] items-center sm:grid-cols-[10rem_minmax(0,1fr)_8rem]";

/** Several series over the same days, read together: press a day or move the
 * slider and every reading follows. */
export function DayTracks<D extends { date: string }>({ days, tracks, cursor, onPick, onLatest, reading, ...marks }: Marks & {
  days: D[]; tracks: Track<D>[]; cursor: number;
  onPick: (i: number) => void; onLatest: () => void;
  /** The whole day in words, for the slider. */
  reading: string;
}) {
  const id = useId();
  return <>
    <div className={cn(grid, "pb-1 text-xs text-muted-foreground tabular-nums")}>
      <span>UTC</span>
      <div className="flex justify-between">
        {[0, .25, .5, .75, 1].map(f => <span key={f} className={f !== 0 && f !== 1 ? "hidden sm:block" : ""}>
          {fmtDay(days[Math.round(f * (days.length - 1))].date)}
        </span>)}
      </div>
      <strong className="text-right text-foreground">{fmtDay(days[cursor].date)}</strong>
    </div>
    <div className="relative">
      {tracks.map(t => {
        const cut = t.bars ? cutoff(days.map(t.value).filter(v => v != null)) : null;
        return <div className={cn(grid, "border-t")} key={t.title}>
          <div className="pr-1 text-sm font-semibold">{t.title}
            <div className="wrap-anywhere text-xs font-normal text-muted-foreground">
              {cut != null ? <>Bars cut at <span className="tabular-nums">{cut}</span></> : t.hint}
              {t.fit && <Range days={days} track={t} />}
            </div>
          </div>
          <Plot days={days} track={t} cursor={cursor} cut={cut} {...marks} />
          <span className="text-right text-xs font-medium wrap-anywhere tabular-nums sm:text-sm">{t.label(days[cursor])}</span>
        </div>;
      })}
      <div aria-hidden className="absolute inset-y-0 right-20 left-24 cursor-crosshair touch-pan-y sm:right-32 sm:left-40"
        onClick={e => {
          const box = e.currentTarget.getBoundingClientRect();
          onPick(Math.max(0, Math.min(days.length - 1, Math.floor((e.clientX - box.left) * days.length / box.width))));
        }} />
    </div>
    <div className={cn(grid, "border-t text-xs text-muted-foreground")}>
      <label htmlFor={id}>Read a day</label>
      <input id={id} type="range" min={0} max={days.length - 1} value={cursor}
        aria-valuetext={reading} onChange={e => onPick(e.currentTarget.valueAsNumber)}
        className="m-0 h-8 w-full cursor-pointer accent-primary focus-visible:outline-2 focus-visible:outline-ring" />
      <button type="button" className="min-h-8 text-right text-primary underline-offset-3 hover:underline" onClick={onLatest}>Latest</button>
    </div>
  </>;
}
