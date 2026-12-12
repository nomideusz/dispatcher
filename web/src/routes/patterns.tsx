import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { Levers } from "~/components/levers";
import { PageHeader, Section, useHashFollow } from "~/components/page";
import { buildStrategy, CatalogTiers, Cohorts, Concentration, EarlyRead, NewProjectsByWeek, NotTakenUp, StrategyDocket, Trend } from "~/components/strategy";
import { TemplateFunnel } from "~/components/template-funnel";
import { TemplateScatter } from "~/components/template-scatter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Skeleton } from "~/components/ui/skeleton";
import { PaidBySize, Payers, Segments } from "~/components/what-to-publish";
import { fmtAgo } from "~/lib/format";
import { healthSeriesQuery, timelineQuery, verdictsQuery } from "~/queries/analytics";
import { candidatesQuery } from "~/queries/candidates";
import { payoutHistoryQuery } from "~/queries/payouts";
import { searchQuery } from "~/queries/search";
import { upgradesQuery } from "~/queries/upgrades";
import type { Route } from "./+types/patterns";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Patterns · Dispatcher" }];
}

/** Is the catalog strategy working, and where the next hour goes: the
 * opening figures, the levers, then the evidence under them: the trend, how
 * new templates come to pay, which templates are used and which pay, what
 * earns from use to money by segment, whether payers
 * stay, and every template by outcome. Whole-life, so no range. */
export default function Patterns() {
  const timeline = useQuery(timelineQuery(0));
  // Payer chains are whole-life whatever the days; 30 shares Money's default cache.
  const payouts = useQuery(payoutHistoryQuery(30));
  const upgrades = useQuery(upgradesQuery);
  const search = useQuery(searchQuery);
  const candidates = useQuery(candidatesQuery);
  const verdicts = useQuery(verdictsQuery);
  const health = useQuery(healthSeriesQuery);
  const data = timeline.data;
  const payers = payouts.data?.payers;
  // Without payouts the page still builds from the timeline; only the payer
  // figures and the two payer sections drop out.
  const noPayers = payouts.isError && !payers;
  const model = useMemo(
    () => (data && (payers || noPayers) ? buildStrategy(data, payers ?? null) : null),
    [data, payers, noPayers],
  );
  useHashFollow(!!model);
  const sub = "Whether publishing pays, and whether the next hour goes to fixing, upgrading, search or a new template";

  return (
    <main className="viz shell space-y-6 py-6">
      <PageHeader
        title="Patterns"
        sub={data ? `${sub} · sampled ${fmtAgo(data.sampledAt, new Date().toISOString())} ago` : sub}
      />
      {(timeline.isPending || (data && !model && payouts.isPending)) && <Skeleton className="h-96 w-full" />}
      {timeline.isError && (
        <p role="alert" className="text-sm text-(--viz-critical)">
          Couldn&apos;t load analytics. Check that the API is running, then reload.
        </p>
      )}
      {!timeline.isError && noPayers && (
        <p role="alert" className="text-sm text-(--viz-critical)">
          Couldn&apos;t load payouts, so paying deployers, What earns and Do payers stay are left out. Reload to try again.
        </p>
      )}
      {timeline.isSuccess && !data && (
        <p className="text-sm text-muted-foreground">No data yet. Refresh from the bar to collect it.</p>
      )}
      {data && model && (
        <>
          <StrategyDocket data={data} model={model} />
          <Levers
            data={data}
            upgrades={upgrades.data}
            search={search.data}
            candidates={candidates.data}
            health={health.data}
            failed={{ upgrades: upgrades.isError, search: search.isError, candidates: candidates.isError }}
          />
          <Trend data={data} model={model} />
          <Section
            id="new"
            title="Do new templates pay?"
            text="How each publishing month does at the same age, how soon a template of each size earns its first kickback, whether new projects fade after launch, and what day 21 says about day 45. The case for publishing more rests here."
          >
            <div className="grid gap-x-8 gap-y-8 xl:grid-cols-2">
              <Cohorts model={model} />
              <PaidBySize data={data} />
            </div>
            <NewProjectsByWeek data={data} />
            <EarlyRead verdicts={verdicts.data} />
          </Section>
          <Section
            id="reach"
            title="Use and pay"
            text="Which templates people use and which of those pay, one dot each, then the whole catalog from deploy to kickback. Today's counts and the last 30 days; What earns below cuts the same question by kind, size and origin."
          >
            <div className="grid gap-x-8 lg:grid-cols-12">
              <Card className="lg:col-span-7">
                <CardHeader>
                  <CardTitle>Reach vs money</CardTitle>
                  <CardDescription>
                    Running instances against kickback in the last 30 days. Dots above a diagonal earn
                    more per running instance than its label. Far right and low: popular but unpaid.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <TemplateScatter
                    templates={data.templates}
                    payers={new Map(payouts.data?.byTemplate?.map((t) => [t.templateId, t.payers]))}
                  />
                </CardContent>
              </Card>
              <Card className="max-lg:border-t lg:col-span-5 lg:border-l lg:pl-8">
                <CardHeader>
                  <CardTitle>From deploy to kickback</CardTitle>
                  <CardDescription>Railway&apos;s counts across all templates, widest first</CardDescription>
                </CardHeader>
                <CardContent className="flex-1">
                  <TemplateFunnel templates={data.templates} payers={payouts.data?.byTemplate?.reduce((s, t) => s + t.payers, 0)} />
                </CardContent>
              </Card>
            </div>
          </Section>
          {payers && <Segments data={data} payers={payers} />}
          {payers && <Payers payers={payers} />}
          <Section
            id="outcomes"
            title="Templates by outcome"
            text="Every template in exactly one row. Earners are worth repairing, in-use ones may be one fix from paying, those that stopped paying lost the users they had, and those nobody took up after 45 days cost upkeep for nothing."
          >
            <CatalogTiers data={data} />
            <div className="pt-4">
              <Concentration data={data} />
            </div>
            <div id="idle" className="scroll-mt-4 lg:scroll-mt-20">
              <NotTakenUp data={data} />
            </div>
          </Section>
        </>
      )}
    </main>
  );
}
