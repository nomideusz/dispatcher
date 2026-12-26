import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { Delta } from "~/components/delta";
import { MONEY_RANGE_DAYS, RangeToggle, useRangeDays } from "~/components/range-toggle";
import { Earnings } from "~/components/earnings";
import { DOCKET, DocketCell, Fig, PageHeader, Section, useHashFollow } from "~/components/page";
import { behindTemplateCount } from "~/components/upgrade-queue";
import { AutoWithdraw } from "~/components/auto-withdraw-dialog";
import { Forecast } from "~/components/forecast";
import { MonthChange } from "~/components/month-change";
import { PayoutHistory } from "~/components/payout-history";
import { ReferralEarnings } from "~/components/referrals";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { Skeleton } from "~/components/ui/skeleton";
import { dayDate, dayKey, fmtAgo, fmtCents, fmtDay, fmtNum, fmtUsd, shortName, shortNames } from "~/lib/format";
import { cn } from "~/lib/utils";
import {
  qualifiesForBonus,
  SUPPORT_BONUS_THRESHOLD,
  type TimelineResponse,
  timelineQuery,
  useRefreshAnalytics,
} from "~/queries/analytics";
import { candidatesQuery } from "~/queries/candidates";
import { type PayoutHistory as PayoutHistoryData, payoutHistoryQuery } from "~/queries/payouts";
import { upgradesQuery } from "~/queries/upgrades";
import {
  accountLabel,
  scheduleDescription,
  withdrawAccountsQuery,
  withdrawSettingsQuery,
} from "~/queries/withdraw";
import type { Route } from "./+types/analytics";

export function meta({}: Route.MetaArgs) {
  return [{ title: "Money · Dispatcher" }];
}

export default function Money() {
  const [days, setDays] = useRangeDays(MONEY_RANGE_DAYS);
  const timeline = useQuery(timelineQuery(days));
  const payouts = useQuery(payoutHistoryQuery(days));
  const data = timeline.data;
  // Old /payouts links land on #payouts.
  useHashFollow(!!data);

  return (
    <main className="viz shell space-y-6 py-6">
      <PageHeader
        title="Money"
        sub={
          data
            ? `Sampled ${fmtAgo(data.sampledAt, new Date().toISOString())} ago · tracking since ${fmtDay(data.trackedSince)}`
            : "Earnings, payouts, what needs you and what is next"
        }
      >
        {data && <RangeToggle value={days} onChange={setDays} options={MONEY_RANGE_DAYS} />}
      </PageHeader>

      {timeline.isPending && <DashboardSkeleton />}
      {timeline.isError && (
        <p role="alert" className="text-sm text-(--viz-critical)">
          Couldn&apos;t load analytics. Check that the API is running, then reload.
        </p>
      )}
      {timeline.isSuccess && !data && <EmptyState />}

      {data && (
        <>
          <Docket data={data} />
          <Held data={data} payouts={payouts.data} />

          <Section
            id="earnings"
            title="Earnings"
            text="What each day earned in the range above, by template size. Point at or tap a day to see which templates earned."
          >
            <Card>
              <CardContent>
                <Earnings data={data} />
              </CardContent>
            </Card>
          </Section>

          {payouts.data && (
            <Section
              id="change"
              title="What changed the month"
              text="The last 30 days of invoices against the 30 before, and what payers did in between. The range above doesn’t change it."
            >
              <MonthChange payers={payouts.data.payers} sampledAt={data.sampledAt} />
            </Section>
          )}

          {payouts.data && (
            <Section
              id="forecast"
              title="Forecast"
              text="Estimated kickback for the next 30 days, based on past renewals and recent first payments. The range above doesn’t change it."
            >
              <Card>
                <CardContent>
                  <Forecast data={data} history={payouts.data} />
                </CardContent>
              </Card>
            </Section>
          )}

          <Section
            id="referrals"
            title="Referrals"
            text="What Railway pays for users who signed up with our referral link. A referred user stays pending until Railway credits the referral. Read hourly; the range above doesn't change it."
          >
            <ReferralEarnings />
          </Section>

          <Section
            id="payouts"
            title="Payouts"
            text="Kickback withdrawn as cash or credits, and the deployers who pay it. The range above sets the withdrawn figure and the withdrawals; Payers always lists everyone, latest invoice first. What is not yet withdrawn is the balance at the top of the page."
          >
            <PayoutHistory days={days} />
          </Section>
        </>
      )}
    </main>
  );
}

/** The docket header: today's takings, the range, the balance and whether
 * auto-withdraw will pay it, and the catalog. Each figure appears once. */
function Docket({ data }: { data: TimelineResponse }) {
  const accounts = useQuery(withdrawAccountsQuery);
  const withdraw = useQuery(withdrawSettingsQuery);
  const { window: w, points, templates } = data;

  // The window runs to now, partway through today: divide by the days
  // actually elapsed, or every morning reads low.
  const elapsed = points[0]
    ? Math.max(1, (Date.parse(data.sampledAt) - Date.parse(`${points[0].date}T00:00:00Z`)) / 86_400_000)
    : w.days;
  const perDay = w.earnedCents / elapsed;
  const lifetime = templates.reduce((s, t) => s + t.lifetimeCents, 0);
  const first = points.find((p) => p.running != null);
  const last = points[points.length - 1];
  const activeNow = templates.reduce((s, t) => s + t.activeProjects, 0);
  const runningNow = templates.reduce((s, t) => s + (t.running ?? 0), 0);
  const runningChange = first?.running != null ? runningNow - first.running : null;
  const since = points[0]?.date ?? "";
  const added = templates.filter((t) => t.publishedAt && dayKey(t.publishedAt) >= since).length;
  const earning = templates.filter((t) => t.earnedCents > 0).length;
  // A previous range that reaches back before the first kickback compares
  // against nothing: +48,000% is true and useless.
  const firstPaid = Math.min(...templates.map((t) => (t.firstPaidAt ? Date.parse(t.firstPaidAt) : Infinity)));
  const comparable = firstPaid <= dayDate(since).getTime() - w.days * 86_400_000;

  // The window ends today, so the last point is today's money so far.
  const today = points[points.length - 1];
  const yesterday = points[points.length - 2];
  const name = shortNames(templates.map((t) => t.name));
  const earnedToday = templates
    .map((t) => [name(t.name), t.activity.find((a) => a.date === today?.date)?.earnedCents ?? 0] as const)
    .filter(([, c]) => c > 0)
    .sort((a, b) => b[1] - a[1]);

  const balance = accounts.data?.availableBalance;
  const minimum = accounts.data?.minimumBalance ?? 10_000;
  const auto = withdraw.data;
  const autoAccount = auto && accounts.data?.accounts.find((a) => a.id === auto.withdrawalAccountId);

  return (
    <section aria-label="Docket" className={cn(DOCKET, "grid-cols-2 lg:grid-cols-4")}>
      <DocketCell label="Today · UTC" value={fmtCents(today?.earnedCents ?? 0)}>
        {yesterday && (
          <p>
            <Fig>{fmtCents(yesterday.earnedCents)}</Fig> yesterday
          </p>
        )}
        <p className="line-clamp-2">
          {earnedToday.length === 0
            ? "Nothing yet today"
            : [
                ...earnedToday.slice(0, 3).map(([n, c]) => (
                  <span key={n}>
                    {n} <Fig>{fmtCents(c)}</Fig>
                  </span>
                )),
                ...(earnedToday.length > 3 ? [<span key="more">+{earnedToday.length - 3} more</span>] : []),
              ].flatMap((n, i) => (i === 0 ? [n] : [" · ", n]))}
        </p>
      </DocketCell>

      <DocketCell label={`Last ${w.days} days`} value={fmtCents(w.earnedCents)}>
        <Delta
          pct={
            comparable && w.previousEarnedCents > 0
              ? ((w.earnedCents - w.previousEarnedCents) / w.previousEarnedCents) * 100
              : null
          }
          suffix={`on the previous ${w.days}`}
        />
        <p>
          <Fig>{fmtCents(perDay)}</Fig> a day · <Fig>{fmtCents(lifetime)}</Fig> lifetime
        </p>
      </DocketCell>

      <DocketCell
        label="Balance"
        value={accounts.isPending ? null : balance != null ? fmtCents(balance) : "—"}
      >
        {balance != null && (
          <p>
            {balance > minimum
              ? auto?.enabled
                ? [
                    "Auto-withdraw",
                    scheduleDescription(auto.schedule),
                    autoAccount ? accountLabel(autoAccount) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : "Withdrawable · auto-withdraw is off"
              : (
                  <>
                    <Fig>{fmtCents(minimum - balance)}</Fig> to the <Fig>{fmtCents(minimum)}</Fig> minimum
                    {perDay > 0 && (
                      <>
                        {" "}
                        · ~<Fig>{Math.ceil((minimum - balance) / perDay)}</Fig> days at this pace
                      </>
                    )}
                  </>
                )}
          </p>
        )}
        {balance != null && (
          <p>
            <AutoWithdraw inline />
          </p>
        )}
        {accounts.isError && <p>Couldn&apos;t read the balance from Railway.</p>}
      </DocketCell>

      <DocketCell label="Templates" value={fmtNum(templates.length)}>
        {last?.published != null && last.published !== templates.length && (
          <p>
            <Fig>{fmtNum(last.published)}</Fig> published on Railway,{" "}
            <Fig>{fmtNum(Math.abs(last.published - templates.length))}</Fig>{" "}
            {last.published > templates.length ? "not in our catalog yet" : "no longer published"}
          </p>
        )}
        <p>
          {/* Running instances, not active projects: a live service is what
              earns, and a project can stay "active" with its services down. */}
          <Fig>{fmtNum(runningNow)}</Fig> running
          {runningChange != null && first && (
            <>
              {" "}
              <span className={runningChange >= 0 ? "text-(--viz-up)" : "text-(--viz-down)"}>
                (<Fig>{`${runningChange >= 0 ? "+" : ""}${fmtNum(runningChange)}`}</Fig>
                <span className="max-sm:hidden"> since {fmtDay(first.date)}</span>)
              </span>
            </>
          )}
        </p>
        <p>
          {/* A phone's half-width cell keeps the line to what earned. */}
          <span className="max-sm:hidden">
            <Fig>{fmtNum(activeNow)}</Fig> active projects ·{" "}
          </span>
          <Fig>{fmtNum(earning)}</Fig> earned
          <span className="max-sm:hidden">
            {" "}
            · <Fig>{fmtNum(added)}</Fig> added
          </span>{" "}
          in {w.days} days
        </p>
      </DocketCell>
    </section>
  );
}

type HeldItem = { key: string; text: ReactNode };

/** The held tray: what needs you, named, each name a jump to its
 * consignment row; then chores and the next verifiable steps. Only facts the
 * data shows, never a recommendation. */
function Held({
  data,
  payouts,
}: {
  data: TimelineResponse;
  payouts: PayoutHistoryData | undefined;
}) {
  const upgrades = useQuery(upgradesQuery);
  const candidates = useQuery(candidatesQuery);
  const accounts = useQuery(withdrawAccountsQuery);
  const withdraw = useQuery(withdrawSettingsQuery);
  const { search } = useLocation();
  const name = shortNames(data.templates.map((t) => t.name));
  const jump = (t: { templateId: string; name: string }) => (
    <Link
      to={`/templates${search}#t-${t.templateId}`}
      className="font-semibold text-foreground underline decoration-(--viz-critical) decoration-1 hover:decoration-2"
    >
      {name(t.name)}
    </Link>
  );
  const list = (nodes: ReactNode[]) =>
    nodes.flatMap((n, i) => (i === 0 ? [n] : [i === nodes.length - 1 ? " and " : ", ", n]));

  const held: HeldItem[] = [];
  if (Date.now() - Date.parse(data.sampledAt) > 24 * 3_600_000) {
    held.push({
      key: "stale",
      text: <>No snapshot since {fmtDay(data.sampledAt)}: the collector has stopped, so every figure below is old.</>,
    });
  }
  const failing = data.templates
    .filter((t) => (t.running ?? t.activeProjects) > 0 && t.health != null && t.health < 50)
    // What a failing deploy costs us first: earners, then the most used.
    .sort((a, b) => (b.earned30d ?? 0) - (a.earned30d ?? 0) || (b.running ?? 0) - (a.running ?? 0));
  for (const t of failing) {
    held.push({
      key: `health-${t.templateId}`,
      text: (
        <>
          {jump(t)} deploy health {t.health?.toFixed(0)}%,{" "}
          {t.running != null ? `${fmtNum(t.running)} running` : `${fmtNum(t.activeProjects)} active projects`}
        </>
      ),
    });
  }
  const atRisk = data.templates.filter((t) => !qualifiesForBonus(t));
  if (atRisk.length > 0) {
    held.push({
      key: "support",
      text: (
        <>
          {list([
            ...atRisk.slice(0, 5).map((t) => <span key={t.templateId}>{jump(t)}</span>),
            ...(atRisk.length > 5 ? [<span key="more">{fmtNum(atRisk.length - 5)} more</span>] : []),
          ])}{" "}
          {atRisk.length === 1 ? "is" : "are"} below the{" "}
          {SUPPORT_BONUS_THRESHOLD}% support-bonus line
        </>
      ),
    });
  }
  const next: HeldItem[] = [];
  const direct = candidates.data?.copies.length ?? 0;
  const suspected = candidates.data?.suspectedCopies?.length ?? 0;
  if (direct || suspected) {
    next.push({
      key: "copies",
      text: (
        <Link to={`/templates${search}#copies`} className="text-primary underline">
          Review copies · {fmtNum(direct)} direct, {fmtNum(suspected)} suspected
        </Link>
      ),
    });
  }
  const balance = accounts.data?.availableBalance;
  const minimum = accounts.data?.minimumBalance ?? 10_000;
  if (balance != null && balance > minimum && withdraw.data && !withdraw.data.enabled) {
    next.push({
      key: "withdraw",
      text: (
        // The Balance cell at the top holds the withdraw controls.
        <span>
          <Fig>{fmtCents(balance)}</Fig> withdrawable, auto-withdraw is off
        </span>
      ),
    });
  }
  const behind = upgrades.data ? behindTemplateCount(upgrades.data) : 0;
  // The server orders the queue most-earning first: name the one that pays.
  const top = upgrades.data?.find((u) => u.behind === "minor" || u.behind === "patch");
  if (behind > 0 && top) {
    next.push({
      key: "upgrades",
      text: (
        <Link to="/upgrades" className="text-primary underline">
          Upgrade {shortName(top.name ?? top.templateId)}
          {top.earningsLast30Days ? ` (${fmtUsd(top.earningsLast30Days)} in 30 days)` : ""}
          {behind > 1 ? ` and ${fmtNum(behind - 1)} more` : ""}
        </Link>
      ),
    });
  }
  const shortlist = (candidates.data?.groups ?? []).filter((g) => g.status === "shortlist");
  if (shortlist.length > 0) {
    next.push({
      key: "shortlist",
      text: (
        <>
          Shortlisted to build:{" "}
          <Link to="/candidates" className="text-primary underline">
            {shortlist.slice(0, 3).map((g) => shortName(g.leader.name)).join(", ")}
            {shortlist.length > 3 ? ` +${shortlist.length - 3} more` : ""}
          </Link>
        </>
      ),
    });
  }
  if (payouts && payouts.totals.pendingCount > 0) {
    next.push({
      key: "pending",
      text: (
        <a href="#payouts" className="text-primary underline">
          {fmtCents(payouts.totals.pendingCents)} in flight across {fmtNum(payouts.totals.pendingCount)} pending{" "}
          {payouts.totals.pendingCount === 1 ? "payout" : "payouts"}
        </a>
      ),
    });
  }

  return (
    <section aria-labelledby="held-title" aria-live="polite" className="bg-(--tray) px-4 py-3.5 sm:px-5">
      <div className="flex flex-col gap-x-6 gap-y-1.5 sm:flex-row sm:items-baseline">
        <h2
          id="held-title"
          className={cn(
            "shrink-0 text-sm font-bold tracking-[0.06em] uppercase",
            held.length > 0 ? "text-(--viz-critical)" : "text-(--viz-up)",
          )}
        >
          {held.length > 0 ? `Held · ${held.length}` : "Nothing held"}
          {held.length > 0 && (
            <span className="ml-2 font-normal tracking-normal normal-case text-muted-foreground">needs you</span>
          )}
        </h2>
        {held.length > 0 ? (
          <ul className="flex flex-col gap-x-6 gap-y-1 sm:flex-row sm:flex-wrap">
            {held.map((h) => (
              <li key={h.key}>{h.text}</li>
            ))}
          </ul>
        ) : (
          <p>
            Every template in use is over 50% deploy health and over the {SUPPORT_BONUS_THRESHOLD}%
            support-bonus line.
          </p>
        )}
      </div>
      {next.length > 0 && (
        <div className="mt-2 flex flex-col gap-x-6 gap-y-1 border-t border-foreground/15 pt-2 text-sm sm:flex-row sm:flex-wrap sm:items-baseline">
          <span className="font-semibold">Next</span>
          {next.map((n) => (
            <span key={n.key}>{n.text}</span>
          ))}
        </div>
      )}
    </section>
  );
}

function EmptyState() {
  const refresh = useRefreshAnalytics();
  return (
    <Card>
      <CardContent className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">
          No data yet. It&apos;s collected every hour, or you can collect it now.
        </p>
        <Button onClick={() => refresh.mutate()} disabled={refresh.isPending}>
          {refresh.isPending ? "Refreshing…" : "Refresh now"}
        </Button>
        {refresh.isError && (
          <p className="text-sm text-(--viz-critical)">
            Couldn&apos;t refresh — check the server logs and try again.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function DashboardSkeleton() {
  return (
    <>
      <section className={cn(DOCKET, "grid-cols-2 lg:grid-cols-4")}>
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="space-y-2 p-4 sm:px-5">
            <Skeleton className="h-3.5 w-20" />
            <Skeleton className="h-9 w-28" />
            <Skeleton className="h-3.5 w-36" />
          </div>
        ))}
      </section>
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-96 w-full" />
    </>
  );
}
