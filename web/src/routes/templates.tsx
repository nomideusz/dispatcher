import { useQuery } from "@tanstack/react-query";
import { Copies } from "~/components/candidates";
import { PageHeader, Section, useHashFollow } from "~/components/page";
import { RangeToggle, useRangeDays } from "~/components/range-toggle";
import { TemplatesTable } from "~/components/templates-table";
import { Skeleton } from "~/components/ui/skeleton";
import { fmtAgo, fmtDayTime } from "~/lib/format";
import { timelineQuery, verdictsQuery } from "~/queries/analytics";
import { candidatesQuery } from "~/queries/candidates";
import { payoutHistoryQuery } from "~/queries/payouts";
import type { Route } from "./+types/templates";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Templates · Dispatcher" }];
}

export default function Templates() {
  const [days, setDays] = useRangeDays();
  const timeline = useQuery(timelineQuery(days));
  const payouts = useQuery(payoutHistoryQuery(days));
  const candidates = useQuery(candidatesQuery);
  const verdicts = useQuery(verdictsQuery);
  const data = timeline.data;
  const byTemplate = payouts.data?.byTemplate;
  const market = candidates.data;
  // The Held tray on Money links to #t-<id> rows and to #copies.
  useHashFollow(timeline.isFetched && candidates.isFetched);

  return (
    <main className="viz shell space-y-6 py-6">
      <PageHeader
        title="Templates"
        sub={
          data
            ? `Every template we publish, what it earns and how it is used · sampled ${fmtAgo(data.sampledAt, new Date().toISOString())} ago`
            : "Every template we publish, what it earns and how it is used"
        }
      >
        {data && <RangeToggle value={days} onChange={setDays} />}
      </PageHeader>

      {timeline.isPending && <Skeleton className="h-96 w-full" />}
      {timeline.isError && (
        <p role="alert" className="text-sm text-(--viz-critical)">
          Couldn&apos;t load analytics. Check that the API is running, then reload.
        </p>
      )}
      {timeline.isSuccess && !data && (
        <p className="text-sm text-muted-foreground">No data yet. Refresh from the bar to collect it.</p>
      )}

      {data && (
        <Section
          id="catalog"
          title="Catalog"
          text={`New and Earned cover the last ${data.window.days} days. Now always covers 30 days. Day 21 shows the early signal. Open a row for the figures behind both.`}
        >
          {verdicts.isError && <p role="alert" className="text-sm text-(--viz-critical)">Couldn&apos;t load the current assessment or day-21 signal. Reload to try again.</p>}
          <TemplatesTable templates={data.templates} byTemplate={byTemplate} dates={data.points.map((p) => p.date)} trackedSince={data.trackedSince} verdicts={verdicts.data} />
        </Section>
      )}

      <Section
        id="copies"
        title="Copies"
        text={market?.fetchedAt
          ? `Railway marketplace checked ${fmtDayTime(market.fetchedAt)} UTC. Active projects are still up. Recent projects started in the last 90 days.`
          : "The daily marketplace check looks for other listings that reuse our work."}
      >
        {candidates.isPending && <Skeleton className="h-16 w-full" />}
        {candidates.isError && (
          <p role="alert" className="text-sm text-(--viz-critical)">
            Couldn&apos;t load the latest check. Reload to try again.
          </p>
        )}
        {market && !market.fetchedAt && <p className="text-sm">Waiting for the first marketplace check.</p>}
        {market?.fetchedAt && <Copies copies={market.copies} suspected={market.suspectedCopies ?? []} />}
      </Section>
    </main>
  );
}
