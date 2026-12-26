import { type PointerEvent, useState } from "react";
import { Link } from "react-router";
import { detailLink } from "~/components/health-watch";
import { Key } from "~/components/chart-kit";
import { Fig } from "~/components/page";
import { fmtDay, fmtNum, shortNames } from "~/lib/format";
import { GRID_FALL, healthGrid } from "~/lib/health-grid";
import type { HealthSeries, TimelineTemplate } from "~/queries/analytics";

/** Full health sinks into the page and trouble stands out: the further under
 * 90%, the stronger the ink. One hue, so it reads without telling red from
 * green. */
const shade = (v: number) =>
  v >= 90 ? "var(--muted)" : `color-mix(in oklab, var(--viz-critical) ${Math.round(20 + ((90 - v) / 90) * 80)}%, var(--muted))`;

/** Which falls came together: one row per template, one cell per day, in the
 * order they fell. A fall down one column is Railway or a shared image; a
 * fall in one row is that template. */
export function HealthGrid({ templates, series }: { templates: TimelineTemplate[]; series: HealthSeries }) {
  const { rows, falls } = healthGrid(templates, series);
  const [at, setAt] = useState<{ row: number | null; day: number } | null>(null);
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">No template&apos;s health moved much in these {fmtNum(series.days.length)} days.</p>;
  const name = shortNames(templates.map((t) => t.name));
  const { days } = series;
  const most = Math.max(1, ...falls.map((f) => f.length));
  const worst = falls.reduce((best, f, i) => (f.length >= falls[best].length ? i : best), 0);
  const read = (e: PointerEvent) => {
    const cell = (e.target as HTMLElement).closest<HTMLElement>("[data-day]");
    if (cell) setAt({ day: Number(cell.dataset.day), row: cell.dataset.row == null ? null : Number(cell.dataset.row) });
  };
  const cols = { gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` };
  const line = "grid grid-cols-[6.5rem_1fr_2.5rem] items-center gap-x-2 sm:grid-cols-[15rem_1fr_3rem]";
  const list = (ids: TimelineTemplate[]) => ids.slice(0, 6).map((t) => name(t.name)).join(", ") + (ids.length > 6 ? ` and ${ids.length - 6} more` : "");

  return (
    <div className="space-y-2">
      <Key
        items={[
          { label: "90% or more", color: shade(100) },
          { label: "50%", color: shade(50) },
          { label: "0%", color: shade(0) },
        ]}
      />
      {/* What the pointer is on. Two lines are always there, so the grid under it holds still. */}
      <p className="line-clamp-2 min-h-10 text-sm" aria-hidden>
        {at == null ? (
          <span className="text-muted-foreground">Point at or tap a day.</span>
        ) : at.row != null ? (
          <>
            <span className="font-medium">{name(rows[at.row].t.name)}</span>, {fmtDay(days[at.day])}:{" "}
            <Fig>{rows[at.row].health[at.day] == null ? "no score" : `${rows[at.row].health[at.day]!.toFixed(0)}%`}</Fig>
          </>
        ) : (
          <>
            <span className="font-medium">{fmtDay(days[at.day])}</span>: <Fig>{fmtNum(falls[at.day].length)}</Fig> fell {GRID_FALL} points or more
            {falls[at.day].length > 0 && <span className="text-muted-foreground">. {list(falls[at.day])}</span>}
          </>
        )}
      </p>
      <div onPointerOver={read} onPointerDown={read} onPointerLeave={(e) => e.pointerType === "mouse" && setAt(null)}>
        <div className={line}>
          <span className="text-right text-xs text-muted-foreground">Falls that day</span>
          <div className="grid h-12 items-end" style={cols} role="img" aria-label={`Templates that fell ${GRID_FALL} points or more, by day. Most: ${falls[worst].length} on ${fmtDay(days[worst])}`}>
            {falls.map((f, i) => (
              <span key={days[i]} data-day={i} className="flex h-full items-end pr-px">
                <span className="w-full bg-(--chart-1)" style={{ height: `${(f.length / most) * 100}%` }} />
              </span>
            ))}
          </div>
          <span className="text-xs text-muted-foreground">Now</span>
        </div>
        <ul className="mt-1 space-y-px">
          {rows.map((r, j) => (
            <li key={r.t.templateId} className={line}>
              <Link
                to={detailLink(r.t.templateId)}
                preventScrollReset
                className="truncate text-right text-xs leading-5 underline decoration-current/40 underline-offset-3 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring"
              >
                {/* A phone has room for what sets the desktops apart, not for the name they share. */}
                <span className="sm:hidden">{name(r.t.name).split(" · ").at(-1)}</span>
                <span className="max-sm:hidden">{name(r.t.name)}</span>
              </Link>
              <div className="grid h-4" style={cols} role="img" aria-label={`Biggest fall ${r.fall.toFixed(0)} points on ${fmtDay(days[r.fellOn])}`}>
                {r.health.map((v, i) => (
                  <span key={days[i]} data-day={i} data-row={j} className="pr-px">
                    <span className="block h-full" style={{ background: v == null ? "transparent" : shade(v) }} />
                  </span>
                ))}
              </div>
              <span className="text-xs tabular-nums">{r.now.toFixed(0)}%</span>
            </li>
          ))}
        </ul>
        <div className={line} aria-hidden>
          <span />
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>{fmtDay(days[0])}</span>
            <span>{fmtDay(days[Math.floor(days.length / 2)])}</span>
            <span>{fmtDay(days[days.length - 1])}</span>
          </div>
          <span />
        </div>
      </div>
      <p className="max-w-[80ch] text-xs text-muted-foreground">
        The most falls on one day were <Fig>{fmtNum(falls[worst].length)}</Fig>, on {fmtDay(days[worst])}: {list(falls[worst])}. The bars count every scored
        template; the rows are the <Fig>{fmtNum(rows.length)}</Fig> most used among those whose health moved 25 points or more, in the order of their biggest one-day fall. A blank cell is a day without a score.
      </p>
    </div>
  );
}
