import { Link } from "react-router";
import { NeedCell } from "~/components/health-fit";
import { Fig } from "~/components/page";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHead, useSort } from "~/components/ui/table";
import { earned30, HEALTH_FLOOR } from "~/lib/catalog";
import { fmtDay, fmtLongDay, fmtNum, fmtUsd, shortNames } from "~/lib/format";
import { failingDays, FIX_TEST_PROJECTS, HEALTH_FALL, type HealthRead, leftWindow, onWatch, readHealth, SCORE_WINDOW_DAYS, SCORED_DEPLOYS, scoredToBlame, SLOW_FILL_DAYS, sleepNote, WATCH_DAYS, windowNote } from "~/lib/health";
import { cn } from "~/lib/utils";
import type { HealthSeries, TemplateFit, TimelineTemplate } from "~/queries/analytics";

const plural = (n: number, one: string, many = `${one}s`) => `${fmtNum(n)} ${n === 1 ? one : many}`;

/** What the figures say, in words. */
function reading(r: HealthRead) {
  const since = r.fix?.newSince;
  switch (r.state) {
    case "fellSinceFix":
      return `Fell from ${r.fix!.healthThen!.toFixed(0)}% to ${r.now.toFixed(0)}% since the fix pushed ${fmtDay(r.fix!.on)}, with ${plural(since!, "new project")}: deploys made before the fix went down or left the score, which the fix didn't reach`;
    case "untested":
      return `Fix pushed ${fmtDay(r.fix!.on)}${r.fix!.healthThen != null ? ` at ${r.fix!.healthThen.toFixed(0)}%` : ""}: ${plural(since!, "new project")} since, too few to judge it`;
    case "notHeld":
      return since == null
        ? `Fix pushed ${fmtDay(r.fix!.on)} and still under ${HEALTH_FLOOR}%`
        : `Fix pushed ${fmtDay(r.fix!.on)} didn't hold: ${plural(since, "new project")} since, still under ${HEALTH_FLOOR}%`;
    case "scoredFail":
      return (r.newProjects ?? 0) <= 2
        ? `Falling with ${plural(r.newProjects ?? 0, "new project")}: deploys already in the score went down or left it`
        : `Fell in hours with no new project, ${plural(r.newProjects ?? 0, "new project")} around it: deploys already in the score went down or left it`;
    case "newFail":
      return `Falling as ${plural(r.newProjects ?? 0, "new project")} landed: canary a fresh deploy`;
    default:
      return "Low and steady, no fix recorded";
  }
}

/** How many counted deploys are down and when those were made. */
function downNote(fit: TemplateFit | undefined) {
  if (!fit?.down) return "";
  const days = failingDays(fit);
  return ` · ${fmtNum(fit.down)} of ${plural(fit.counted, "counted deploy")} down${days ? `, most likely made ${days}` : ""}`;
}

/** Days to fill the scored set: whole days, and past a year only that,
 * since a stretch with one or no new project can't say more. */
export const fmtFill = (days: number) => (days > 365 ? "> 1 yr" : days < 1 ? "< 1d" : `${fmtNum(Math.round(days))}d`);

/** Opens a template in the Health page's detail section. */
export const detailLink = (templateId: string) => ({ search: `?t=${encodeURIComponent(templateId)}`, hash: "#detail" });

const SPARK_W = 96;
const SPARK_H = 24;

/** Health over the series on a fixed 0–100 scale, so rows compare: the
 * dashed line is the floor and the tick is the day a fix was pushed. */
export function Spark({ r }: { r: HealthRead }) {
  const n = r.spark.length;
  if (n < 2) return null;
  const x = (i: number) => (i / (n - 1)) * SPARK_W;
  const y = (v: number) => SPARK_H - 1 - (v / 100) * (SPARK_H - 2);
  // Unscored days break the line instead of bridging it.
  const runs: string[] = [];
  let run: string[] = [];
  r.spark.forEach((v, i) => {
    if (v == null) {
      if (run.length) runs.push(run.join(" "));
      run = [];
    } else run.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  });
  if (run.length) runs.push(run.join(" "));
  const fixAt = r.fix ? r.days.findIndex((d) => d >= r.fix!.on) : -1;
  return (
    <svg width={SPARK_W} height={SPARK_H} className="block overflow-visible" role="img" aria-label={`Health from ${fmtLongDay(r.days[0])} to ${fmtLongDay(r.days[n - 1])}`}>
      <line x1={0} x2={SPARK_W} y1={y(HEALTH_FLOOR)} y2={y(HEALTH_FLOOR)} stroke="var(--muted-foreground)" strokeOpacity={0.5} strokeDasharray="2 2" />
      {fixAt >= 0 && (
        <line x1={x(fixAt)} x2={x(fixAt)} y1={0} y2={SPARK_H} stroke="var(--chart-5)" strokeWidth={1.5}>
          <title>Fix pushed {fmtLongDay(r.fix!.on)}</title>
        </line>
      )}
      {runs.map((points) => (
        <polyline key={points} points={points} fill="none" stroke="var(--chart-1)" strokeWidth={1.5} strokeLinejoin="round" />
      ))}
    </svg>
  );
}

/** The templates whose health needs a look, with what would tell why:
 * the fall, the deploys that came in while it fell, and whether a recorded
 * fix has had deploys to prove itself on. */
export function HealthWatch({ templates, series, fits }: { templates: TimelineTemplate[]; series: HealthSeries; fits: Map<string, TemplateFit> }) {
  const name = shortNames(templates.map((t) => t.name));
  const watched = templates.flatMap((t) => {
    const r = readHealth(t, series);
    return r && onWatch(r) ? [{ t, r }] : [];
  });
  const { rows, head } = useSort(
    watched,
    ({ t, r }, key: "name" | "health" | "change" | "newProjects" | "redeploys" | "fill" | "floor" | "full" | "fix" | "earned" | "running") =>
      ({
        name: name(t.name),
        health: r.now,
        change: r.change,
        newProjects: r.newProjects,
        redeploys: r.redeploys,
        fill: r.fillDays,
        floor: r.now >= HEALTH_FLOOR ? 0 : fits.get(t.templateId)?.toFloor?.projects,
        full: fits.get(t.templateId)?.toFull?.projects,
        fix: r.fix?.newSince,
        earned: earned30(t),
        running: t.running,
      })[key],
    "earned",
    ["name", "health", "change", "floor", "full"],
  );
  if (watched.length === 0) {
    return <p className="text-sm text-muted-foreground">Nothing under {HEALTH_FLOOR}% and nothing falling.</p>;
  }
  const low = watched.filter(({ r }) => r.now < HEALTH_FLOOR);
  const count = (state: HealthRead["state"]) => watched.filter(({ r }) => r.state === state).length;
  // The same rule as the page's Falling figure, so the two agree.
  const falling = watched.filter(({ r }) => r.change != null && r.change <= -HEALTH_FALL);
  const fallingScored = falling.filter(({ r }) => scoredToBlame(r));
  const fallingWindow = fallingScored.filter(({ r }) => leftWindow(r)).length;
  return (
    <div className="space-y-3">
      <p className="max-w-[80ch] text-sm text-muted-foreground">
        <Fig>{fmtNum(low.length)}</Fig> under {HEALTH_FLOOR}%, <Fig>{fmtNum(low.filter(({ t }) => earned30(t) > 0).length)}</Fig> of
        them earning{watched.length > low.length && <>; <Fig>{fmtNum(watched.length - low.length)}</Fig> more falling</>}.{" "}
        <Fig>{fmtNum(falling.length)}</Fig> fell {HEALTH_FALL} points or more in {WATCH_DAYS} days, <Fig>{fmtNum(fallingScored.length)}</Fig> of
        them on deploys already in the score
        {fallingWindow > 0 && (
          <>
            , <Fig>{fmtNum(fallingWindow)}</Fig> of those as healthy deploys turned {SCORE_WINDOW_DAYS} days old and left it
          </>
        )}
        . Of the fixes, <Fig>{fmtNum(count("untested"))}</Fig> can&apos;t be judged yet,{" "}
        <Fig>{fmtNum(count("notHeld"))}</Fig> didn&apos;t hold
        {count("fellSinceFix") > 0 && (
          <>
            , and <Fig>{fmtNum(count("fellSinceFix"))}</Fig> fell since with no new projects to blame
          </>
        )}
        .
      </p>
      <Table rows={rows.length} limit={50} className="min-w-[72rem]">
        <TableHeader>
          <TableRow>
            {head("name", "Template")}
            {head("health", "Health", { numeric: true, hint: `Share of the latest ${SCORED_DEPLOYS} deploys at most that are up now; healthy ones leave at ${SCORE_WINDOW_DAYS} days old. Under ${HEALTH_FLOOR}% search sorts it below unscored listings` })}
            {head("change", `${WATCH_DAYS} days`, { numeric: true, hint: `Points gained or lost over the last ${WATCH_DAYS} days` })}
            <TableHead className="max-sm:hidden" hint={`Health day by day on a 0 to 100 scale. The dashed line is ${HEALTH_FLOOR}%; the upright one is the day a fix was pushed`}>
              Last {series.days.length}d
            </TableHead>
            {head("newProjects", "New", { numeric: true, hint: `Projects made from it in the last ${WATCH_DAYS} days. Only these can show whether the current image deploys well` })}
            {head("redeploys", "Redeploys", { numeric: true, hint: `Deployments in the last ${WATCH_DAYS} days beyond the new projects: deployers redeploying what they already run, and our own canaries. Railway counts them about once a day` })}
            {head("fill", `To ${SCORED_DEPLOYS}`, { numeric: true, hint: `Days for new projects to bring ${SCORED_DEPLOYS} deploys at the last ${WATCH_DAYS} days' pace, one per service. Within ${SLOW_FILL_DAYS} days all ${SCORED_DEPLOYS} count: health moves in steps of 4 as new deploys land, and newer ones push a bad one out. Past that the healthy ones expire at ${SCORE_WINDOW_DAYS} days before they can, so a failing one stays until it recovers or is deleted` })}
            {head("floor", `To ${HEALTH_FLOOR}%`, { numeric: true, hint: `New projects that bring it back to ${HEALTH_FLOOR}% if they come up healthy, and the days that takes at this pace` })}
            {head("full", "To 100%", { numeric: true, hint: "New projects that push every failing deploy out if they come up healthy, and the days that takes at this pace" })}
            {head("fix", "Since fix", { numeric: true, hint: `New projects since the fix went out (since the end of its day when only the day was recorded). Under ${FIX_TEST_PROJECTS}, the fix can't be judged: health reads deploys made before it, which a push doesn't redeploy` })}
            {head("earned", "Earned 30d", { numeric: true })}
            {head("running", "Running", { numeric: true, hint: `Running instances: services up now. Health doesn't count these, only the latest deploys` })}
            <TableHead>Reading</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(({ t, r }) => (
            <TableRow key={t.templateId}>
              <TableRowHead>
                <Link to={detailLink(t.templateId)} preventScrollReset className="underline decoration-current/40 underline-offset-3 hover:decoration-current">
                  {name(t.name)}
                </Link>
              </TableRowHead>
              <TableCell numeric className={cn(r.now < HEALTH_FLOOR && "font-medium")}>{r.now.toFixed(0)}%</TableCell>
              <TableCell numeric className={cn(!r.change && "text-muted-foreground")}>
                {r.change == null ? "—" : r.change === 0 ? "0" : `${r.change > 0 ? "+" : "−"}${Math.abs(r.change).toFixed(0)}`}
              </TableCell>
              <TableCell className="max-sm:hidden">
                <Spark r={r} />
              </TableCell>
              <TableCell numeric className={cn(!r.newProjects && "text-muted-foreground")}>{r.newProjects == null ? "—" : fmtNum(r.newProjects)}</TableCell>
              <TableCell numeric className={cn(!r.redeploys && "text-muted-foreground")}>{r.redeploys == null ? "—" : fmtNum(r.redeploys)}</TableCell>
              <TableCell
                numeric
                className={cn(r.fillDays == null && "text-muted-foreground")}
                title={r.fillDays != null && r.fillDays > SLOW_FILL_DAYS ? `Too slow to fill the ${SCORED_DEPLOYS}: healthy deploys expire at ${SCORE_WINDOW_DAYS} days first` : undefined}
              >
                {r.fillDays == null ? "—" : fmtFill(r.fillDays)}
              </TableCell>
              <TableCell numeric className="whitespace-nowrap"><NeedCell need={fits.get(t.templateId)?.toFloor} there={r.now >= HEALTH_FLOOR} /></TableCell>
              <TableCell numeric className="whitespace-nowrap"><NeedCell need={fits.get(t.templateId)?.toFull} there={r.now >= 100} /></TableCell>
              <TableCell numeric className={cn(!r.fix && "text-muted-foreground")} title={r.fix?.healthThen != null ? `Fix pushed ${fmtLongDay(r.fix.on)}, at ${r.fix.healthThen.toFixed(0)}% health` : undefined}>
                {r.fix ? (r.fix.newSince == null ? fmtDay(r.fix.on) : fmtNum(r.fix.newSince)) : "—"}
              </TableCell>
              <TableCell numeric className={cn(!earned30(t) && "text-muted-foreground")}>{fmtUsd(earned30(t))}</TableCell>
              <TableCell numeric>{t.running == null ? "—" : fmtNum(t.running)}</TableCell>
              <TableCell className="min-w-56 text-xs text-muted-foreground">
                {reading(r)}
                {downNote(fits.get(t.templateId))}
                {windowNote(r)}
                {sleepNote(r)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
