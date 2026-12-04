import { CartesianGrid, Line, LineChart, Tooltip, XAxis, YAxis } from "recharts";
import { cursor, Key, Tip, tick } from "~/components/chart-kit";
import { Fig } from "~/components/page";
import { ChartContainer } from "~/components/ui/chart";
import { earned30, EDGE_CODE, HEALTH_FLOOR } from "~/lib/catalog";
import { fmtDay, fmtNum, fmtUsd } from "~/lib/format";
import type { HealthSeries, TimelineTemplate } from "~/queries/analytics";

/** Is health work winning: how many templates sat under the floor each day,
 * today's earners apart. One template at a time hides a drop across many at
 * once (24 Nov). Edge is left out, as on Patterns. */
export function HealthTrend({ templates, series }: { templates: TimelineTemplate[]; series: HealthSeries }) {
  const byId = new Map(templates.map((t) => [t.templateId, t]));
  const rows = series.days.map((day, i) => {
    let scored = 0;
    let under = 0;
    let earning = 0;
    let stake = 0;
    for (const s of series.templates) {
      const t = byId.get(s.templateId);
      const h = s.health[i];
      if (t?.code === EDGE_CODE || h == null) continue;
      scored++;
      if (h >= HEALTH_FLOOR) continue;
      under++;
      if (t && earned30(t) > 0) {
        earning++;
        stake += earned30(t);
      }
    }
    return { day, scored, under, earning, stake };
  });
  const last = rows[rows.length - 1];
  const first = rows[0];
  if (!last) return null;
  return (
    <div className="space-y-2">
      <Key
        items={[
          { label: "Earning now, under the floor", color: "var(--chart-1)", line: true, value: fmtNum(last.earning) },
          { label: "All scored, under the floor", color: "var(--chart-other)", line: true, value: fmtNum(last.under) },
        ]}
      />
      <ChartContainer config={{}} className="aspect-auto h-48 w-full">
        <LineChart data={rows} margin={{ top: 6, right: 8, left: 0, bottom: 0 }} aria-label={`Templates under ${HEALTH_FLOOR}% health, day by day`}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="day" {...tick} tickMargin={6} minTickGap={36} tickFormatter={fmtDay} />
          <YAxis width={36} {...tick} tickCount={4} allowDecimals={false} />
          <Tooltip
            isAnimationActive={false}
            cursor={cursor}
            content={(p) => (
              <Tip
                {...p}
                title={(l) => fmtDay(String(l))}
                format={fmtNum}
                footer={() => {
                  const r = p.payload?.[0]?.payload as (typeof rows)[number] | undefined;
                  return r ? (
                    <>
                      Of <span className="tabular-nums text-foreground">{fmtNum(r.scored)}</span> scored; {fmtUsd(r.stake)} a month on the earners
                    </>
                  ) : null;
                }}
              />
            )}
          />
          <Line name="All scored" type="stepAfter" dataKey="under" stroke="var(--chart-other)" strokeWidth={2} dot={false} isAnimationActive={false} />
          <Line name="Earning now" type="stepAfter" dataKey="earning" stroke="var(--chart-1)" strokeWidth={2} dot={false} isAnimationActive={false} />
        </LineChart>
      </ChartContainer>
      <p className="text-xs text-muted-foreground">
        Templates under {HEALTH_FLOOR}% on each day&apos;s last reading. &ldquo;Earning now&rdquo; means earning in the last 30 days as of today, so
        the line shows today&apos;s earners going back; <Fig>{fmtUsd(last.stake)}</Fig> a month rides on the{" "}
        <Fig>{fmtNum(last.earning)}</Fig> under the floor now. Scored templates grew from <Fig>{fmtNum(first.scored)}</Fig> to{" "}
        <Fig>{fmtNum(last.scored)}</Fig> over these {fmtNum(rows.length)} days, so a rising count is partly more templates being scored.
      </p>
    </div>
  );
}
