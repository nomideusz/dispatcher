import { CartesianGrid, LabelList, ReferenceArea, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZAxis } from "recharts";
import { Key, tick } from "~/components/chart-kit";
import { Fig } from "~/components/page";
import { ChartContainer } from "~/components/ui/chart";
import { fmtNum } from "~/lib/format";
import { inView } from "~/lib/search-views";
import type { SearchKeyword } from "~/queries/search";

/** Railway returns 20 results; a keyword that finds none of ours gets a
 * column of its own past them. */
const UNLISTED = 22;
const POSITIONS = [1, 5, 10, 15, 20, UNLISTED];
const DEMAND = [1, 10, 100, 1_000, 10_000, 100_000];
const f = Math.log10;

type Dot = { k: SearchKeyword; x: number; y: number; worth: number | null; label?: string; labelLeft?: string };
type Move = "rose" | "fell" | "held";

const moveOf = (k: SearchKeyword): Move => {
  if (!k.searchedBefore || k.best === k.prevBest) return "held";
  return (k.best ?? UNLISTED) < (k.prevBest ?? UNLISTED) ? "rose" : "fell";
};
/** The same small offset for a keyword every time, so dots on one position
 * fan out instead of printing as one. */
const fan = (query: string) => {
  let h = 0;
  for (const c of query) h = (h * 31 + c.charCodeAt(0)) % 997;
  return (h / 996 - 0.5) * 0.7;
};

const MARKS: { move: Move; label: string; color: string; shape: "triangle" | "circle"; opacity: number }[] = [
  { move: "held", label: "Same as a week ago, or new", color: "var(--chart-other)", shape: "circle", opacity: 0.45 },
  { move: "fell", label: "Fell", color: "var(--chart-4)", shape: "triangle", opacity: 1 },
  { move: "rose", label: "Rose", color: "var(--chart-2)", shape: "triangle", opacity: 1 },
];

/** Where a climb would pay: every keyword by our best position and the
 * demand behind it. The band is the Gaps list; the names in it are the ones
 * where #1 would add the most. */
export function SearchMap({ keywords, worth, onOpen }: { keywords: SearchKeyword[]; worth: (k: SearchKeyword) => number | null; onOpen: (query: string) => void }) {
  const options = { hidePlumbing: true, withNames: true };
  const dots: Dot[] = keywords
    .filter((k) => k.demand > 0 && inView(k, "all", options))
    .map((k) => ({ k, x: (k.best ?? UNLISTED) + fan(k.query), y: f(k.demand), worth: worth(k) }));
  if (dots.length === 0) return null;
  const gaps = dots.filter((d) => inView(d.k, "gaps", options)).sort((a, b) => (b.worth ?? 0) - (a.worth ?? 0));
  const top = Math.max(...dots.map((d) => d.y)) + 0.15;

  // Names go to the most valuable gaps first, wherever one still fits. Read
  // once per render, like the other scatter's.
  const phone = window.innerWidth < 640;
  const named: Dot[] = [];
  for (const d of gaps) {
    if (named.length >= (phone ? 5 : 12)) break;
    const wide = (d.k.query.length * (phone ? 0.55 : 0.17)) + 0.6;
    const left = d.x + wide > UNLISTED + 1;
    const from = left ? d.x - wide : d.x;
    const clash = named.some((n) => {
      const w = n.k.query.length * (phone ? 0.55 : 0.17) + 0.6;
      const start = n.labelLeft ? n.x - w : n.x;
      return Math.abs(n.y - d.y) < 0.2 && from < start + w && from + wide > start;
    });
    if (clash || from < 0.4) continue;
    if (left) d.labelLeft = d.k.query;
    else d.label = d.k.query;
    named.push(d);
  }
  const best = gaps[0];
  const listed = gaps.filter((d) => d.k.best != null).length;

  return (
    <div className="space-y-2">
      <Key items={[...MARKS].reverse().map((m) => ({ label: `${m.move === "rose" ? "▲ " : m.move === "fell" ? "▼ " : ""}${m.label}`, color: m.color, value: fmtNum(dots.filter((d) => moveOf(d.k) === m.move).length) }))} />
      <ChartContainer config={{}} className="aspect-auto h-96 w-full">
        <ScatterChart aria-label="Keywords by our best position and the demand behind them" margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} />
          <ReferenceArea x1={3.5} x2={UNLISTED + 0.6} y1={0} y2={top} fill="var(--muted)" fillOpacity={0.6} stroke="none" />
          <XAxis type="number" dataKey="x" domain={[0.4, UNLISTED + 0.6]} ticks={POSITIONS} interval={0} {...tick} tickMargin={6} tickFormatter={(p: number) => (p === UNLISTED ? "None" : `#${p}`)} />
          <YAxis type="number" dataKey="y" width={52} domain={[-0.1, top]} ticks={DEMAND.map(f).filter((t) => t <= top)} {...tick} tickFormatter={(t: number) => fmtNum(Math.round(10 ** t))} />
          <ZAxis range={[36, 36]} />
          <Tooltip isAnimationActive={false} cursor={false} content={<DotTip />} />
          {MARKS.map((m) => (
            <Scatter
              key={m.move}
              data={dots.filter((d) => moveOf(d.k) === m.move)}
              fill={m.color}
              fillOpacity={m.opacity}
              shape={(p: { cx?: number; cy?: number }) => <Mark cx={p.cx ?? 0} cy={p.cy ?? 0} move={m.move} color={m.color} opacity={m.opacity} />}
              isAnimationActive={false}
              className="cursor-pointer"
              onClick={(item: unknown) => {
                const k = (item as { payload?: Dot }).payload?.k;
                if (k) onOpen(k.query);
              }}
            >
              <LabelList dataKey="label" position="right" offset={8} fill="var(--foreground)" fontSize={12} />
              <LabelList dataKey="labelLeft" position="left" offset={8} fill="var(--foreground)" fontSize={12} />
            </Scatter>
          ))}
        </ScatterChart>
      </ChartContainer>
      <p className="max-w-[80ch] text-xs text-muted-foreground">
        The band holds the <Fig>{fmtNum(gaps.length)}</Fig> gaps: people deploy what the keyword finds and we aren&apos;t in its top 3.{" "}
        <Fig>{fmtNum(gaps.length - listed)}</Fig> of them don&apos;t list us at all.
        {best?.worth != null && best.worth >= 1 && (
          <>
            {" "}
            The biggest is &ldquo;{best.k.query}&rdquo;, where #1 would add up to <Fig>{fmtNum(Math.round(best.worth))}</Fig> recent projects.
          </>
        )}{" "}
        Demand is on a log scale; databases and starters are left out. Press a dot to open its keyword below.
      </p>
    </div>
  );
}

function Mark({ cx, cy, move, color, opacity }: { cx: number; cy: number; move: Move; color: string; opacity: number }) {
  const common = { fill: color, fillOpacity: opacity, stroke: "var(--card)", strokeWidth: 1 };
  if (move === "held") return <circle cx={cx} cy={cy} r={4} {...common} />;
  const s = move === "rose" ? -1 : 1;
  return <path d={`M${cx} ${cy + 6 * s}L${cx - 5.5} ${cy - 4 * s}L${cx + 5.5} ${cy - 4 * s}Z`} {...common} />;
}

function DotTip({ active, payload }: { active?: boolean; payload?: readonly { payload?: Dot }[] }) {
  const d = payload?.[0]?.payload;
  if (!active || !d) return null;
  const { k } = d;
  const rows: [string, string][] = [
    ["We rank", k.best == null ? "not listed" : `#${k.best}`],
    ...(moveOf(k) === "held" ? [] : [["A week ago", k.prevBest == null ? "not listed" : `#${k.prevBest}`] as [string, string]]),
    ["Demand, 90 days", fmtNum(k.demand)],
    ...(d.worth != null && d.worth >= 1 ? [["Worth at #1", fmtNum(Math.round(d.worth))] as [string, string]] : []),
    ["First result", k.top[0]?.ours ? "ours" : (k.top[0]?.name ?? "none")],
  ];
  return (
    <div className="max-w-64 min-w-44 border bg-popover px-2.5 py-1.5 text-xs">
      <div className="mb-1 font-medium">{k.query}</div>
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between gap-4">
          <span className="shrink-0 text-muted-foreground">{label}</span>
          <span className="truncate tabular-nums">{value}</span>
        </div>
      ))}
    </div>
  );
}
