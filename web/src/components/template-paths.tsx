import { useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, Tooltip, XAxis, YAxis } from "recharts";
import { cursor, Key, Tip, tick } from "~/components/chart-kit";
import { Fig } from "~/components/page";
import { ChartContainer } from "~/components/ui/chart";
import { fmtNum, fmtUsd, fmtUsdTick, shortNames } from "~/lib/format";
import { kickbackPath } from "~/lib/patterns";
import type { TimelineResponse } from "~/queries/analytics";

/** Past this only the July templates have a line. */
const PATH_DAYS = 120;
/** The one compared opens on the best earner this young: older ones have
 * mostly shown what they are. */
const YOUNG_DAYS = 60;
const HIT_COLORS = ["var(--chart-3)", "var(--chart-4)", "var(--chart-5)"];
const PICKED = "var(--chart-1)";

/** Is a young template on a hit's path: every template that ever paid, by
 * its own age, with the three biggest named and one to compare. */
export function TemplatePaths({ data }: { data: TimelineResponse }) {
  const { paths, rows } = useMemo(() => {
    const name = shortNames(data.templates.map((t) => t.name));
    const paths = data.templates
      .map((t) => ({ id: t.templateId, name: name(t.name), lifetime: t.lifetimeCents, path: kickbackPath(t, data) }))
      .filter((p) => p.path.length > 0)
      .sort((a, b) => b.lifetime - a.lifetime);
    const paid = paths.filter((p) => p.lifetime > 0);
    const rows = Array.from({ length: PATH_DAYS + 1 }, (_, day) => ({
      day,
      ...Object.fromEntries(paid.map((p) => [p.id, p.path[day] ?? null])),
    }));
    return { paths, rows };
  }, [data]);
  const paid = paths.filter((p) => p.lifetime > 0);
  const hits = paid.slice(0, HIT_COLORS.length);
  const others = paid.slice(HIT_COLORS.length);
  const [pick, setPick] = useState<string | null>(null);
  const picked = others.find((p) => p.id === pick) ?? others.find((p) => p.path.length - 1 <= YOUNG_DAYS) ?? others[0];
  if (!picked) return null;

  const day = Math.min(PATH_DAYS, picked.path.length - 1);
  const at = picked.path[day] ?? 0;
  // Every template that lived that day, the ones that never paid included.
  const peers = paths.filter((p) => p.id !== picked.id && p.path[day] != null);
  const ahead = peers.filter((p) => p.path[day]! > at).length;
  const line = (id: string, name: string, color: string, width: number) => (
    <Line key={id} name={name} type="stepAfter" dataKey={id} stroke={color} strokeWidth={width} dot={false} isAnimationActive={false} />
  );

  return (
    <section className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 className="text-base font-semibold">Is a young one on a hit&apos;s path?</h3>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          Compare
          <select
            value={picked.id}
            onChange={(e) => setPick(e.target.value)}
            className="h-8 max-w-56 border bg-background px-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {[...others].sort((a, b) => a.name.localeCompare(b.name)).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}, day {p.path.length - 1}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Key
        items={[picked, ...hits].map((p, i) => ({
          label: p.name,
          color: i === 0 ? PICKED : HIT_COLORS[i - 1],
          line: true,
          value: (
            <>
              {p.path[day] == null ? "—" : fmtUsd(p.path[day]!)}
              {i === 0 && <span className="font-sans font-normal text-muted-foreground"> by day {day}</span>}
            </>
          ),
        })).concat([{ label: `${fmtNum(others.length - 1)} others that paid`, color: "var(--chart-other)", line: true, value: <></> }])}
      />
      <ChartContainer config={{}} className="aspect-auto h-72 w-full lg:h-80">
        <LineChart data={rows} margin={{ top: 6, right: 8, left: 0, bottom: 0 }} aria-label={`Kickback so far by days since publishing: ${picked.name} against ${hits.map((h) => h.name).join(", ")}`}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="day" type="number" domain={[0, PATH_DAYS]} ticks={[0, 30, 60, 90, 120]} {...tick} tickMargin={6} tickFormatter={(d: number) => `Day ${d}`} />
          <YAxis width={44} {...tick} tickCount={5} tickFormatter={fmtUsdTick} />
          <Tooltip
            isAnimationActive={false}
            cursor={cursor}
            content={(p) => (
              <Tip
                {...p}
                payload={p.payload?.filter((x) => x.dataKey === picked.id || hits.some((h) => h.id === x.dataKey)).sort((a, b) => Number(b.value) - Number(a.value)) as never}
                title={(l) => `Day ${l} after publishing`}
                format={fmtUsd}
              />
            )}
          />
          {others.filter((p) => p.id !== picked.id).map((p) => (
            <Line key={p.id} type="stepAfter" dataKey={p.id} stroke="var(--chart-other)" strokeOpacity={0.4} strokeWidth={1} dot={false} activeDot={false} isAnimationActive={false} />
          ))}
          <ReferenceLine x={day} stroke="var(--muted-foreground)" strokeDasharray="3 3" />
          {hits.map((h, i) => line(h.id, h.name, HIT_COLORS[i], 2))}
          {line(picked.id, picked.name, PICKED, 3)}
        </LineChart>
      </ChartContainer>
      <p className="text-xs text-muted-foreground">
        {at > 0 ? (
          <>
            By day <Fig>{day}</Fig>, {picked.name} had earned more than <Fig>{fmtNum(peers.length - ahead)}</Fig> of the <Fig>{fmtNum(peers.length)}</Fig> other
            templates we can read at that age.
          </>
        ) : (
          <>
            {picked.name} had earned nothing by day <Fig>{day}</Fig>.
          </>
        )}{" "}
        The key reads every line at that day. Lines of templates older than our tracking start on the day it began, at what they had earned by then.
      </p>
    </section>
  );
}
