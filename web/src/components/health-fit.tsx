import { CartesianGrid, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { Fig } from "~/components/page";
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "~/components/ui/chart";
import { HEALTH_FLOOR } from "~/lib/catalog";
import { fmtDayTime, fmtNum } from "~/lib/format";
import { failingDays, needCount, SCORED_DEPLOYS } from "~/lib/health";
import type { FitNeed, TemplateFit } from "~/queries/analytics";

const percent = (v: number) => (v > 0 && v < 0.01 ? "under 1%" : `${Math.round(v * 100)}%`);
/** A chance drawn from a few hundred tries: none hit is small, not never. */
const chance = (v: number) => (v < 0.01 ? "under 1%" : percent(v));
const projects = (n: FitNeed) => `${needCount(n)} healthy new ${n.high === 1 ? "project" : "projects"}`;
const when = (n: FitNeed) => (n.days == null ? "but not at this pace" : n.days < 1 ? "within a day at this pace" : `about ${fmtNum(Math.round(n.days))} ${Math.round(n.days) === 1 ? "day" : "days"} at this pace`);

/** The way back in a table cell: the projects, and the days at this pace. */
export function NeedCell({ need, there }: { need: FitNeed | null | undefined; there: boolean }) {
  if (there) return <span className="text-muted-foreground">there</span>;
  if (!need) return <span className="text-muted-foreground">—</span>;
  return (
    <>
      {needCount(need)} <span className="font-sans text-xs text-muted-foreground">{need.days == null ? "too slow" : need.days < 1 ? "< 1d" : `~${Math.round(need.days)}d`}</span>
    </>
  );
}

/** The counted deploys in the order they were made, the likely failing ones
 * filled. New ones come in on the right; with a full set each pushes one out
 * on the left. */
export function CountedDeploys({ fit }: { fit: TemplateFit }) {
  const oldestFirst = [...fit.deploys].reverse();
  const days = failingDays(fit);
  return (
    <div className="min-w-0 space-y-2">
      <div className="text-xs text-muted-foreground">
        <span className="font-medium text-foreground">What the score counts</span> · oldest to newest; the redder, the likelier it is down
      </div>
      <ol className="flex h-14 w-full gap-0.5" aria-label={`${fit.counted} counted deploys, oldest first, ${fit.down} down`}>
        {oldestFirst.map((d, i) => {
          const text = `Made ${fmtDayTime(d.madeAt)} UTC ${d.project ? "with a new project" : "as a redeploy"}: ${percent(d.down)} likely down`;
          return (
            <li key={i} title={text} className="relative h-full min-w-0 flex-1 border border-border">
              <span className="absolute inset-0 bg-(--viz-critical)" style={{ opacity: d.down }} />
              <span className="sr-only">{text}</span>
            </li>
          );
        })}
      </ol>
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>{fit.counted >= SCORED_DEPLOYS ? "next out" : "oldest"}</span>
        <span>newest</span>
      </div>
      <p className="text-sm text-muted-foreground">
        <Fig>{fmtNum(fit.down)}</Fig> of <Fig>{fmtNum(fit.counted)}</Fig> down{fit.certain < 0.8 && ` (${percent(fit.certain)} sure of the count, other counts read the same)`}.
        {fit.down > 0 && (days ? ` Most likely made ${days}.` : " The hourly readings don't single out which.")}
      </p>
    </div>
  );
}

const config = {
  path: { label: "All healthy", color: "var(--chart-1)" },
  pathFails: { label: "Failing as often as now", color: "var(--chart-5)" },
} satisfies ChartConfig;

/** Where the score goes as new projects arrive. */
export function WayBack({ fit }: { fit: TemplateFit }) {
  if (!fit.path || !fit.pathFails) return null;
  const rows = fit.path.map((v, i) => ({ n: i, path: v, pathFails: fit.pathFails![i] }));
  const aim = fit.toFloor ?? fit.toFull;
  return (
    <div className="min-w-0 space-y-2">
      <div className="text-xs text-muted-foreground">
        <span className="font-medium text-foreground">The way back</span> · health after each new project: solid if all come up healthy, dashed if{" "}
        {percent(fit.failRate)} fail
      </div>
      <ChartContainer config={config} className="aspect-auto h-36 w-full">
        <LineChart accessibilityLayer data={rows} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="n" type="number" domain={[0, rows.length - 1]} tickLine={false} axisLine={false} tickMargin={8} ticks={[0, 5, 10, 15, 20, 25, 30]} />
          <YAxis tickLine={false} axisLine={false} width={40} domain={[0, 100]} ticks={[0, 50, 100]} tickFormatter={(v: number) => `${v}%`} />
          <ReferenceLine y={HEALTH_FLOOR} stroke="var(--muted-foreground)" strokeDasharray="3 3" strokeOpacity={0.6} />
          <ChartTooltip
            content={
              <ChartTooltipContent
                labelFormatter={(_, p) => `After ${p?.[0]?.payload.n} new projects`}
                formatter={(value, name) => (
                  <div className="flex flex-1 items-center justify-between gap-4 leading-none">
                    <span className="text-muted-foreground">{config[name as keyof typeof config].label}</span>
                    <span className="font-mono font-medium text-foreground tabular-nums">{Number(value).toFixed(0)}%</span>
                  </div>
                )}
              />
            }
          />
          <Line dataKey="path" type="monotone" stroke="var(--chart-1)" strokeWidth={2} dot={false} isAnimationActive={false} />
          <Line dataKey="pathFails" type="monotone" stroke="var(--chart-5)" strokeWidth={2} strokeDasharray="5 3" dot={false} isAnimationActive={false} />
        </LineChart>
      </ChartContainer>
      {aim && (
        <p className="text-sm text-muted-foreground">
          {fit.toFloor && (
            <>
              {HEALTH_FLOOR}% takes {projects(fit.toFloor)}, {when(fit.toFloor)}
              {fit.toFloor.chance != null && `; ${chance(fit.toFloor.chance)} likely if they fail as often as now`}.{" "}
            </>
          )}
          {fit.toFull && (
            <>
              100% takes {projects(fit.toFull)}, {when(fit.toFull)}
              {fit.toFull.chance != null && `; ${chance(fit.toFull.chance)} likely if they fail as often as now`}.
            </>
          )}
        </p>
      )}
    </div>
  );
}
