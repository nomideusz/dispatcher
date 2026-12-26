import { useQuery } from "@tanstack/react-query";
import { HealthDetail } from "~/components/health-detail";
import { HealthGrid } from "~/components/health-grid";
import { HealthRecoveries } from "~/components/health-recoveries";
import { HealthTrend } from "~/components/health-trend";
import { type FixableRow, FixableTable } from "~/components/health-fixable";
import { HealthWatch } from "~/components/health-watch";
import { ReadmeLinks } from "~/components/readme-links";
import { DOCKET, DocketCell, Fig, PageHeader, Section, useHashFollow, useUrlState } from "~/components/page";
import { Skeleton } from "~/components/ui/skeleton";
import { earned30, HEALTH_FLOOR } from "~/lib/catalog";
import { fmtAgo, fmtNum } from "~/lib/format";
import { HEALTH_FALL, isFast, isFixable, leftWindow, onWatch, readHealth, SCORE_WINDOW_DAYS, SCORED_DEPLOYS, scoredToBlame, SLOW_FILL_DAYS, searchStake, WATCH_DAYS } from "~/lib/health";
import { cn } from "~/lib/utils";
import { healthFitQuery, healthSeriesQuery, timelineQuery } from "~/queries/analytics";
import { linksQuery } from "~/queries/links";
import { searchQuery } from "~/queries/search";
import { upgradesQuery } from "~/queries/upgrades";
import type { Route } from "./+types/health";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Health · Dispatcher" }];
}

export default function Health() {
  const timeline = useQuery(timelineQuery(30));
  const series = useQuery(healthSeriesQuery);
  const fitQ = useQuery(healthFitQuery);
  const search = useQuery(searchQuery);
  const upgrades = useQuery(upgradesQuery);
  const links = useQuery(linksQuery);
  const [params, setParams] = useUrlState();
  const data = timeline.data;
  useHashFollow(!!data && series.isFetched);

  const scored = data?.templates.filter((t) => t.health != null) ?? [];
  const reads = series.data
    ? scored.flatMap((t) => {
        const r = readHealth(t, series.data);
        return r ? [{ t, r }] : [];
      })
    : [];
  const fits = new Map(fitQ.data?.templates.map((f) => [f.templateId, f]));
  const keywords = search.data?.keywords;
  const stakeOf = (templateId: string) => (keywords ? searchStake(templateId, keywords) : null);
  const fixable: FixableRow[] = reads.filter(({ r }) => isFixable(r)).map((x) => ({ ...x, stake: stakeOf(x.t.templateId), fit: fits.get(x.t.templateId) ?? null }));
  const watched = reads.filter(({ r }) => onWatch(r));

  const at100 = scored.filter((t) => t.health === 100).length;
  const low = scored.filter((t) => t.health! < HEALTH_FLOOR);
  const falling = reads.filter(({ r }) => r.change != null && r.change <= -HEALTH_FALL);
  const fallingScored = falling.filter(({ r }) => scoredToBlame(r));
  const fallingWindow = fallingScored.filter(({ r }) => leftWindow(r));
  const slowWatched = watched.filter(({ r }) => !isFast(r));

  // The detail opens on ?t=, else on what most needs a look.
  const byEarned = (rows: { t: (typeof scored)[number] }[]) => [...rows].sort((a, b) => earned30(b.t) - earned30(a.t));
  const fallback = byEarned(fixable)[0]?.t ?? byEarned(watched)[0]?.t ?? scored[0];
  const selected = scored.find((t) => t.templateId === params.get("t")) ?? fallback;
  const upgradedOn = upgrades.data
    ? upgrades.data.filter((u) => u.templateId === selected?.templateId).reduce((d, u) => (u.upgradedOn > d ? u.upgradedOn : d), "")
    : "";

  return (
    <main className="viz shell space-y-6 py-6">
      <PageHeader
        title="Health"
        sub={
          data
            ? `Deploy health of every scored template, what it costs in search and what to fix first · sampled ${fmtAgo(data.sampledAt, new Date().toISOString())} ago`
            : "Deploy health of every scored template, what it costs in search and what to fix first"
        }
      />

      {(timeline.isPending || series.isPending) && <Skeleton className="h-96 w-full" />}
      {(timeline.isError || series.isError) && (
        <p role="alert" className="text-sm text-(--viz-critical)">
          Couldn&apos;t load the health history. Check that the API is running, then reload.
        </p>
      )}

      {data && series.data && (
        <>
          <div className={cn(DOCKET, "grid-cols-2 lg:grid-cols-4")}>
            <DocketCell label="At exactly 100" value={fmtNum(at100)}>
              <p>
                of <Fig>{fmtNum(scored.length)}</Fig> scored
              </p>
              <p>the top band in search</p>
            </DocketCell>
            <DocketCell label="Still fixable" value={fmtNum(fixable.length)}>
              <p>short of 100, {SCORED_DEPLOYS} new projects within {SLOW_FILL_DAYS} days</p>
              <p>a fix shows in days</p>
            </DocketCell>
            <DocketCell label={`Under ${HEALTH_FLOOR}%`} value={fmtNum(low.length)}>
              <p>
                <Fig>{fmtNum(low.filter((t) => earned30(t) > 0).length)}</Fig> of them earning
              </p>
              <p>sorted below unscored listings</p>
            </DocketCell>
            <DocketCell label={`Falling, ${WATCH_DAYS} days`} value={fmtNum(falling.length)}>
              <p>
                lost {HEALTH_FALL} points or more; <Fig>{fmtNum(fallingScored.length)}</Fig> on deploys already in the score
                {fallingWindow.length > 0 && (
                  <>
                    , <Fig>{fmtNum(fallingWindow.length)}</Fig> of them as healthy deploys turned {SCORE_WINDOW_DAYS} days old and left it
                  </>
                )}
              </p>
            </DocketCell>
          </div>

          <Section
            id="trend"
            title="Under the floor, day by day"
            text={`How many templates sat under ${HEALTH_FLOOR}% each day, and how many of those earn. A drop across many templates at once shows here before it shows one row at a time.`}
          >
            <HealthTrend templates={data.templates} series={series.data} />
          </Section>

          <Section
            id="together"
            title="Which falls came together"
            text="Day by day, in the order templates fell. Falls lined up on one day point to Railway or a shared image; a fall in one row alone points to that template."
          >
            <HealthGrid templates={data.templates} series={series.data} />
          </Section>

          <Section
            id="fixable"
            title="Still fixable"
            text={`Short of 100 while ${SCORED_DEPLOYS} new deploys still arrive within ${SLOW_FILL_DAYS} days. New deploys set these scores, so newer ones push a bad one out and a fix shows within days. Let one slip and the lost rank slows new projects until fewer than ${SCORED_DEPLOYS} arrive in ${SCORE_WINDOW_DAYS} days: then healthy deploys expire before they can push a bad one out, and it stays until it recovers or its owner deletes it.`}
          >
            <FixableTable rows={fixable} />
          </Section>

          <Section
            id="watch"
            title="Health watch"
            text={`Under ${HEALTH_FLOOR}%, or ${HEALTH_FALL} points down in ${WATCH_DAYS} days, with the most money at stake first. ${
              slowWatched.length
                ? `${slowWatched.length} of ${watched.length} take over ${SLOW_FILL_DAYS} days to get ${SCORED_DEPLOYS} new deploys. Their healthy ones leave the score at ${SCORE_WINDOW_DAYS} days old while a failing one stays until it recovers, is deleted or ${SCORED_DEPLOYS} newer ones replace it, so waiting alone lowers them. A push doesn't redeploy it: only healthy new deploys raise the score.`
                : "Judge a fix by the new projects since, not by the calendar."
            }`}
          >
            <HealthWatch templates={data.templates} series={series.data} fits={fits} />
          </Section>

          <Section
            id="recoveries"
            title="Back to 100"
            text="Templates that spent 6 hours or more under 100, fell to 92% or lower, and came back to exactly 100 for at least 6 hours, across every snapshot we have. What cleared the failures on one is the pattern to try on the ones still down."
          >
            <HealthRecoveries />
          </Section>

          {selected && (
            <Section
              id="detail"
              title="One template"
              text="Hour by hour against the projects that arrived, which counted deploys are likely down, how many new projects bring it back, every move with what moved beside it, and where it shows in search. Pick one here or press a name above."
            >
              <HealthDetail
                templates={scored}
                selected={selected}
                onSelect={(id) => setParams({ t: id })}
                read={reads.find(({ t }) => t.templateId === selected.templateId)?.r ?? null}
                fit={fits.get(selected.templateId) ?? null}
                stake={stakeOf(selected.templateId)}
                upgradedOn={upgradedOn}
              />
            </Section>
          )}
        </>
      )}

      <Section
        id="links"
        title="Readme links"
        text="Every link in every published template's marketplace readme, read daily. A dead deploy button sends visitors to a missing template, and one unknown code also blanks a batch of 50 templates on zaur.app. Fix the repo's README, then republish so the marketplace copy matches."
      >
        {links.isPending && <Skeleton className="h-24 w-full" />}
        {links.isError && (
          <p role="alert" className="text-sm text-(--viz-critical)">
            Couldn&apos;t load the link check. Reload to try again.
          </p>
        )}
        {links.data && <ReadmeLinks report={links.data} />}
      </Section>
    </main>
  );
}
