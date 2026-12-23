import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { Findings } from "~/components/findings";
import { PageHeader, Section, useHashFollow } from "~/components/page";
import { buildStrategy, CatalogTiers, Cohorts, EarlyRead, NewProjectsByWeek, NotTakenUp, StrategyDocket, Trend } from "~/components/strategy";
import { Payers } from "~/components/payers";
import { TemplateFunnel } from "~/components/template-funnel";
import { TemplateScatter } from "~/components/template-scatter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Skeleton } from "~/components/ui/skeleton";
import { WhatPays } from "~/components/what-pays";
import { fmtAgo } from "~/lib/format";
import { traitsOf } from "~/lib/traits";
import { timelineQuery, verdictsQuery } from "~/queries/analytics";
import { candidatesQuery } from "~/queries/candidates";
import { payoutHistoryQuery } from "~/queries/payouts";
import type { Route } from "./+types/patterns";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Patterns · Dispatcher" }];
}

/** What the catalog has taught so far: the opening figures, the findings in
 * words, then what each rests on: which templates pay, the trend, how new
 * ones start, whether payers stay, use against money, and every template by
 * outcome. Whole-life, so no range. */
export default function Patterns() {
  const timeline = useQuery(timelineQuery(0));
  // Payer chains are whole-life whatever the days; 30 shares Money's default cache.
  const payouts = useQuery(payoutHistoryQuery(30));
  const candidates = useQuery(candidatesQuery);
  const verdicts = useQuery(verdictsQuery);
  const data = timeline.data;
  const payers = payouts.data?.payers;
  // Without payouts the page still builds from the timeline; only the payer
  // figures and the two payer sections drop out.
  const noPayers = payouts.isError && !payers;
  const model = useMemo(
    () => (data && (payers || noPayers) ? buildStrategy(data, payers ?? null) : null),
    [data, payers, noPayers],
  );
  // The market read only adds the demand cut, so a failure costs just that.
  const market = candidates.data?.groups;
  const traits = useMemo(() => (data && model ? traitsOf(data, payers ?? [], market) : []), [data, model, payers, market]);
  useHashFollow(!!model);
  const sub = "What the templates that pay have in common, and whether publishing more pays";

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
          Couldn&apos;t load payouts, so paying deployers, Come back and the Payers section are left out. Reload to try again.
        </p>
      )}
      {timeline.isSuccess && !data && (
        <p className="text-sm text-muted-foreground">No data yet. Refresh from the bar to collect it.</p>
      )}
      {data && model && (
        <>
          <StrategyDocket data={data} model={model} />
          <Findings data={data} model={model} traits={traits} payers={payers ?? null} />
          <WhatPays traits={traits} />
          {candidates.isError && (
            <p role="alert" className="text-sm text-(--viz-critical)">
              Couldn&apos;t load the market read, so the cut by others&apos; new projects is left out. Reload to try again.
            </p>
          )}
          <Trend data={data} model={model} />
          <Section
            id="new"
            title="Do new templates pay?"
            text="How each publishing month does at the same age, whether new projects fade after launch, and what day 21 says about day 45."
          >
            <div className="grid gap-x-8 gap-y-8 xl:grid-cols-2">
              <Cohorts model={model} />
              <NewProjectsByWeek data={data} />
            </div>
            <EarlyRead verdicts={verdicts.data} />
          </Section>
          {payers && <Payers payers={payers} />}
          <Section
            id="reach"
            title="Use and pay"
            text="Which templates people use and which of those pay, then the whole catalog from deploy to kickback. Today's counts and the last 30 days."
          >
            <div className="grid gap-x-8 lg:grid-cols-12">
              <Card className="lg:col-span-7">
                <CardHeader>
                  <CardTitle>Reach vs money</CardTitle>
                  <CardDescription>
                    One dot per template. Above a diagonal it earns more per running instance than the label. Far right and low: popular but unpaid.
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
          <Section
            id="outcomes"
            title="Templates by outcome"
            text="Every template in exactly one row."
          >
            <CatalogTiers data={data} />
            <div id="idle" className="scroll-mt-4 lg:scroll-mt-20">
              <NotTakenUp data={data} />
            </div>
          </Section>
        </>
      )}
    </main>
  );
}
