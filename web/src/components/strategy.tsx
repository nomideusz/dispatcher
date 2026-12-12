import type { ReactNode } from "react";
import { Link } from "react-router";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, Tooltip, XAxis, YAxis } from "recharts";
import { cursor, Key, shareTop, Tip, tick } from "~/components/chart-kit";
import { DOCKET, DocketCell, Fig, Section } from "~/components/page";
import { ChartContainer } from "~/components/ui/chart";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableMeter, TableRow, TableRowHead, useSort } from "~/components/ui/table";
import { VerdictGuide } from "~/components/verdict-guide";
import { kindLabel } from "~/components/what-to-publish";
import { ageDays, DAY, daysToPay, earned30, EDGE_CODE, FAIR_CHANCE_DAYS, HEALTH_FLOOR, inUse, idleNow, lifeOf, notTakenUp, paidCurve, publishedOn, stoppedPaying, usedNow } from "~/lib/catalog";
import { fmtDay, fmtNum, fmtUsd, fmtUsdTick, shortNames } from "~/lib/format";
import { cn } from "~/lib/utils";
import { ORIGINS, type TimelineResponse, type TimelineTemplate, type VerdictsResponse } from "~/queries/analytics";
import type { PayerChain } from "~/queries/payouts";

const pct = (v: number) => `${Math.round(v * 100)}%`;
/** Most recent publishing months shown on their own; older ones share a layer. */
const SEPARATE_MONTHS = 3;
/** A month gets its own batch only once it is this many days old: before
 * that it holds a handful of templates, and giving it a layer would shift
 * every batch, and "since" in the docket, on the 1st of each month. */
const MONTH_SETTLE_DAYS = 14;
/** Skips the running green: beside teal it fails the validator's normal-vision floor. */
const COLORS = ["var(--chart-1)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"];
/** The age chart stops here: past it only the oldest batch has a line. */
const AGE_DAYS = 60;
/** Almost nothing is paid in the first two weeks, so a shorter line shows nothing. */
const MIN_LINE_DAYS = 14;
/** A batch's line stops once fewer of its templates than this are that old:
 * under it one payer swings the line 10+ points. */
const MIN_BATCH = 10;
/** Shorter collection gaps don't move a weekly figure. */
const NOTABLE_GAP = 2 * DAY;
/** The week-of-life chart runs this far. */
const LIFE_WEEKS = 12;
/** A week's point needs this many templates that old: under it one hit
 * moves the share 5+ points. */
const MIN_WEEK = 20;
/** The concentration chart marks these ranks. */
const TOP_MARKS = [5, 10, 20];
/** A payer still counts for a day past the estimated next invoice, so an invoice
 * that lands a little late doesn't read as a lapse. Our allowance, not Railway's. */
const PAYER_GRACE = DAY;

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const utc = (date: string) => Date.parse(`${date}T00:00:00Z`);
const monthLabel = (month: string) =>
  new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));
/** The word joiner keeps a minus on the same line as its figure. */
const signed = (v: number, abs: string) => `${v >= 0 ? "+" : "−⁠"}${abs}`;
export const signedUsd = (v: number) => signed(v, fmtUsd(Math.abs(v)));
const signedNum = (v: number) => signed(v, fmtNum(Math.abs(v)));

/** Invoices a payer had sent by a moment. Between the first and the last
 * they are spread evenly, which is how a monthly bill falls. */
const invoicesBy = (p: PayerChain, at: number) => {
  const first = Date.parse(p.firstAt);
  const last = Date.parse(p.lastAt);
  if (at < first) return 0;
  if (at >= last || p.invoices < 2) return p.invoices;
  return 1 + Math.floor(((at - first) / (last - first)) * (p.invoices - 1));
};

type Batch = { key: string; label: string; color: string; templates: TimelineTemplate[] };

/** Templates by the month they were published: the newest settled months
 * apart, the rest as one "before" layer. A month younger than
 * MONTH_SETTLE_DAYS joins the newest settled one ("Nov–Dec"). Oldest first,
 * so colours stay with the batch. */
function batchesOf(templates: TimelineTemplate[], today: string): Batch[] {
  const months = [...new Set(templates.map((t) => publishedOn(t).slice(0, 7)))].sort();
  const settledBy = iso(utc(today) - MONTH_SETTLE_DAYS * DAY).slice(0, 7);
  const settled = months.filter((m) => m <= settledBy);
  const separate = (settled.length ? settled : months).slice(-SEPARATE_MONTHS);
  const newest = separate[separate.length - 1];
  const joined = months.filter((m) => m > newest);
  const older = months.some((m) => m < separate[0]);
  const keys = older ? ["before", ...separate] : separate;
  return keys.map((key, i) => ({
    key,
    label:
      key === "before"
        ? `Before ${monthLabel(separate[0])}`
        : key === newest && joined.length
          ? `${monthLabel(key)}–${monthLabel(joined[joined.length - 1])}`
          : monthLabel(key),
    color: COLORS[i],
    templates: templates.filter((t) => {
      const month = publishedOn(t).slice(0, 7);
      return key === "before" ? month < separate[0] : key === newest ? month >= key : month === key;
    }),
  }));
}

export type StrategyModel = ReturnType<typeof buildStrategy>;

/** Payers are null when payouts failed to load: the payer figures are left
 * out and the rest still builds. */
export function buildStrategy(data: TimelineResponse, payers: PayerChain[] | null) {
  const { templates, points } = data;
  const today = data.sampledAt.slice(0, 10);
  const batches = batchesOf(templates, today);

  /** What each batch earned in the 30 days to `end`. Railway's own figure is a
   * rolling 30×24h, which touches 31 dates, so this counts 31 to agree with it. */
  const earnedBy = (end: string) => {
    const from = iso(utc(end) - 30 * DAY);
    return batches.map((b) =>
      b.templates.reduce(
        (s, t) => s + t.activity.reduce((n, a) => (a.date >= from && a.date <= end ? n + a.earnedCents / 100 : n), 0),
        0,
      ),
    );
  };

  /** Templates that earned in the 30 days to `end`, over the same 31 dates
   * as earnedBy. Counted from activity, not Railway's earningTemplates,
   * which lags a day, so today's figure is the docket's "Earning". */
  const earningBy = (end: string) => {
    const from = iso(utc(end) - 30 * DAY);
    return templates.filter((t) => t.activity.reduce((n, a) => (a.date >= from && a.date <= end ? n + a.earnedCents : n), 0) > 0).length;
  };

  /** The catalog, its payers and its month of kickback, as of the end of a day. */
  const snapshot = (end: string) => {
    const seen = points.filter((p) => p.date <= end);
    let sample = null;
    for (let i = seen.length - 1; i >= 0 && !sample; i--) if (seen[i].running != null) sample = seen[i];
    const published = seen[seen.length - 1]?.published ?? 0;
    const endMs = utc(end);
    const paying = payers?.filter(
      (p) => Date.parse(p.firstAt) <= endMs + DAY && endMs <= Date.parse(p.nextDueAt) + PAYER_GRACE,
    );
    // Those on a second or later invoice by then: the kickback that repeats.
    const repeat = paying ? paying.filter((p) => invoicesBy(p, endMs + DAY) >= 2).length : null;
    const earned = earnedBy(end);
    const total = earned.reduce((s, v) => s + v, 0);
    return {
      published,
      earning: earningBy(end),
      running: sample ? (sample.running ?? 0) - (sample.edgeRunning ?? 0) : null,
      paying: paying ? paying.length : null,
      repeat,
      firstInvoice: paying && repeat != null ? paying.length - repeat : null,
      total,
      ...Object.fromEntries(earned.map((v, i) => [`b${i}`, v])),
    };
  };

  // Week by week from the Monday of the week tracking began. A week still under
  // way has no new-project bars, nor has the one tracking began partway through: a
  // part-week reads as a collapse. Edge's surge is left out, as in running.
  const start = utc(data.trackedSince.slice(0, 10));
  const monday = start - ((new Date(start).getUTCDay() + 6) % 7) * DAY;
  const weeks = [];
  for (let w = monday; iso(w) <= today; w += 7 * DAY) {
    const from = iso(w);
    const end = iso(Math.min(w + 6 * DAY, utc(today)));
    const whole = iso(w + 6 * DAY) < today && w >= start;
    let projectsPaid = 0;
    let projectsUnpaid = 0;
    for (const t of templates) {
      if (t.code === EDGE_CODE) continue;
      const n = t.activity.reduce((s, a) => (a.date >= from && a.date <= end ? s + a.newProjects : s), 0);
      if (t.lifetimeCents > 0) projectsPaid += n;
      else projectsUnpaid += n;
    }
    weeks.push({
      week: from,
      projectsPaid: whole ? projectsPaid : null,
      projectsUnpaid: whole ? projectsUnpaid : null,
      ...snapshot(end),
    });
  }
  const monthAgo = snapshot(iso(utc(today) - 30 * DAY));

  // Growth over the last 30 days, per batch.
  const now = earnedBy(today);
  const then = earnedBy(iso(utc(today) - 30 * DAY));
  const change = now.map((v, i) => v - then[i]);
  const growth = change.reduce((s, v) => s + v, 0);
  const fromNew = batches.reduce((s, b, i) => (b.key === "before" ? s : s + change[i]), 0);
  const newTemplates = batches.reduce((s, b) => (b.key === "before" ? s : s + b.templates.length), 0);

  // Share of each batch paid by each day of its templates' own lives,
  // Kaplan–Meier as in the size chart, so a batch still filling up (most of
  // October came in its last week) shows the days its older templates have
  // lived instead of waiting for the youngest. Ages are each template's own,
  // so a payer's repeat invoices count the same in every batch.
  const nowMs = Date.parse(data.sampledAt);
  const curves = batches.map((b) => paidCurve(b.templates.flatMap((t) => lifeOf(t, nowMs) ?? []), AGE_DAYS, MIN_BATCH));
  const reach = curves.map((c) => c.reduce((last, p, day) => (p.share != null ? day : last), -1));
  const drawn = reach.map((r) => r > MIN_LINE_DAYS);
  const ageRows = Array.from({ length: AGE_DAYS + 1 }, (_, age) => {
    const row: Record<string, number | null> = { age };
    curves.forEach((c, i) => {
      row[`b${i}`] = drawn[i] ? c[age].share : null;
      row[`n${i}`] = c[age].n;
    });
    return row;
  });
  // One day every drawn line has reached, so the key compares like with like.
  const ends = reach.filter((_, i) => drawn[i]);
  const checkpoint = ends.length ? Math.min(...ends) : null;
  const atCheckpoint = curves.map((c, i) => (drawn[i] && checkpoint != null ? c[checkpoint] : null));

  return { batches, weeks, monthAgo, now, growth, fromNew, newTemplates, ageRows, drawn, checkpoint, atCheckpoint };
}

/** Where every template stands today. Exactly one row per template. */
export function tiersOf(templates: TimelineTemplate[], nowMs: number) {
  const defs: { label: string; hint: string; has: (t: TimelineTemplate) => boolean }[] = [
    { label: "Earning $5+", hint: "in the last 30 days", has: (t) => earned30(t) >= 5 },
    { label: "Earning under $5", hint: "in the last 30 days", has: (t) => earned30(t) > 0 && earned30(t) < 5 },
    {
      label: "In use, not paying",
      hint: "an instance running or a project active, nothing earned in 30 days",
      has: (t) => earned30(t) === 0 && usedNow(t),
    },
    {
      label: "Stopped paying",
      hint: "paid before, nothing in use or earned in 30 days",
      has: (t) => stoppedPaying(t),
    },
    {
      label: "Too young to call",
      hint: `under ${FAIR_CHANCE_DAYS} days old, never paid, nothing in use`,
      has: (t) => idleNow(t) && !t.firstPaidAt && !notTakenUp(t, nowMs),
    },
    {
      label: "Not taken up",
      hint: `${FAIR_CHANCE_DAYS}+ days old, never paid, nothing in use`,
      has: (t) => notTakenUp(t, nowMs),
    },
  ];
  return defs.map((d) => {
    const rows = templates.filter(d.has);
    return {
      ...d,
      rows,
      earned: rows.reduce((s, t) => s + earned30(t), 0),
      running: rows.reduce((s, t) => s + inUse(t), 0),
      // Rows with no money and no use tie on both, so the last paid and then
      // the newest come first instead of whatever order the API sent.
      biggest: [...rows]
        .sort(
          (a, b) =>
            earned30(b) - earned30(a) ||
            inUse(b) - inUse(a) ||
            (b.lastPaidAt ?? "").localeCompare(a.lastPaidAt ?? "") ||
            publishedOn(b).localeCompare(publishedOn(a)),
        )
        .slice(0, 3),
      unhealthy: rows.filter((t) => t.health != null && t.health < HEALTH_FLOOR).length,
    };
  });
}

/** The page's opening figures: is the monthly kickback growing and where
 * from, how concentrated it is, how often a template comes to pay and what
 * one that does brings in. */
export function StrategyDocket({ data, model }: { data: TimelineResponse; model: StrategyModel }) {
  const { batches, growth, fromNew, newTemplates } = model;
  const { templates } = data;
  const name = shortNames(templates.map((t) => t.name));
  const nowMs = Date.parse(data.sampledAt);
  const total = templates.reduce((s, t) => s + earned30(t), 0);
  const ranked = [...templates].sort((a, b) => earned30(b) - earned30(a));
  const topShare = (n: number) => (total > 0 ? ranked.slice(0, n).reduce((s, t) => s + earned30(t), 0) / total : 0);
  const earners = ranked.filter((t) => earned30(t) > 0);
  const median = earners.length ? earned30(earners[Math.floor(earners.length / 2)]) : 0;
  const old = templates.filter((t) => ageDays(t, nowMs) >= FAIR_CHANCE_DAYS);
  const paid = paidCurve(templates.flatMap((t) => lifeOf(t, nowMs) ?? []), FAIR_CHANCE_DAYS);
  const since = batches.find((b) => b.key !== "before")?.label;

  return (
    <div className={cn(DOCKET, "grid-cols-2 lg:grid-cols-4")}>
      <DocketCell label="Monthly kickback" value={fmtUsd(total)}>
        <Fig>{signedUsd(growth)}</Fig> in 30 days: <Fig>{signedUsd(fromNew)}</Fig> from the <Fig>{fmtNum(newTemplates)}</Fig>{" "}
        published since {since}, <Fig>{signedUsd(growth - fromNew)}</Fig> from the <Fig>{fmtNum(templates.length - newTemplates)}</Fig> before
      </DocketCell>
      <DocketCell label="Earning" value={`${fmtNum(earners.length)} of ${fmtNum(templates.length)}`}>
        {ranked[0] && (
          <>
            {name(ranked[0].name)} alone is <Fig>{Math.round(topShare(1) * 100)}%</Fig>, the top <Fig>5</Fig>{" "}
            <Fig>{Math.round(topShare(5) * 100)}%</Fig>
          </>
        )}
      </DocketCell>
      <DocketCell label={`Paid by day ${FAIR_CHANCE_DAYS}`} value={paid[FAIR_CHANCE_DAYS].share == null ? "—" : pct(paid[FAIR_CHANCE_DAYS].share!)}>
        of templates, counting young ones for the days they&apos;ve been live
        {paid[30].share != null && (
          <>
            ; <Fig>{pct(paid[30].share!)}</Fig> by day <Fig>30</Fig>
          </>
        )}
      </DocketCell>
      <DocketCell label="One that pays brings" value={fmtUsd(median)}>
        a month, the median of the <Fig>{fmtNum(earners.length)}</Fig> earning; the average is{" "}
        <Fig>{fmtUsd(earners.length ? total / earners.length : 0)}</Fig>.{" "}
        <Fig>{fmtNum(old.filter((t) => earned30(t) === 0).length)}</Fig> of the <Fig>{fmtNum(old.length)}</Fig> past day{" "}
        <Fig>{FAIR_CHANCE_DAYS}</Fig> earn nothing
      </DocketCell>
    </div>
  );
}

/** Is publishing paying: the month's kickback by publishing month, then the
 * catalog, its new projects, its use and its payers, week by week. */
export function Trend({ data, model }: { data: TimelineResponse; model: StrategyModel }) {
  const { batches, weeks, monthAgo, now } = model;
  const { templates } = data;
  const name = shortNames(templates.map((t) => t.name));
  const last = weeks[weeks.length - 1];
  const lastWholeWeek = [...weeks].reverse().find((w) => w.projectsPaid != null);
  const longGaps = data.gaps.filter((g) => Date.parse(g.to) - Date.parse(g.from) >= NOTABLE_GAP);
  const edge = templates.find((t) => t.code === EDGE_CODE);
  const axis = { dataKey: "week", ...tick, tickMargin: 6, minTickGap: 36, tickFormatter: fmtDay };
  const sync = { data: weeks, syncId: "strategy", margin: { top: 6, right: 4, left: 0, bottom: 0 } };
  const weekTitle = (l: string | number) => `Week of ${fmtDay(String(l))}`;

  return (
    <Section
      id="trend"
      title="Is it working?"
      text="What publishing has added since tracking began, week by week. Monthly kickback is Railway's trailing 30 days, which can take in a day more than “Last 30 days” on Money."
    >
      <section className="space-y-2">
        <h3 className="text-base font-semibold">Monthly kickback, by when the template was published</h3>
        <Key
          items={batches.map((b, i) => ({
            label: `${b.label} (${fmtNum(b.templates.length)})`,
            color: b.color,
            value: fmtUsd(now[i]),
          }))}
        />
        <ChartContainer config={{}} className="aspect-auto h-56 w-full lg:h-64">
          <AreaChart {...sync} aria-label="Trailing 30-day kickback, stacked by publishing month">
            <CartesianGrid vertical={false} />
            <XAxis {...axis} />
            <YAxis width={44} {...tick} tickCount={4} tickFormatter={fmtUsdTick} />
            <Tooltip
              isAnimationActive={false}
              cursor={cursor}
              content={(p) => (
                <Tip
                  {...p}
                  swatch="fill"
                  title={weekTitle}
                  format={fmtUsd}
                  footer={(l) => {
                    const w = weeks.find((x) => x.week === l);
                    return w ? <>Total <span className="tabular-nums text-foreground">{fmtUsd(w.total)}</span></> : null;
                  }}
                />
              )}
            />
            {batches.map((b, i) => (
              <Area
                key={b.key}
                name={b.label}
                dataKey={`b${i}`}
                stackId="k"
                stroke="var(--card)"
                strokeWidth={2}
                fill={b.color}
                fillOpacity={1}
                isAnimationActive={false}
              />
            ))}
          </AreaChart>
        </ChartContainer>
        <p className="text-xs text-muted-foreground">
          The top edge is the month&apos;s kickback, <Fig>{fmtUsd(last.total)}</Fig> now and <Fig>{fmtUsd(monthAgo.total)}</Fig> 30 days ago.
          A new layer that stays thin means new templates add little; older layers shrinking means the catalog is losing earners.
        </p>
      </section>

      <div className="grid gap-x-6 gap-y-5 pt-2 sm:grid-cols-2 xl:grid-cols-4">
        <Panel
          title="Templates"
          keyItems={[
            { label: "Published", color: "var(--chart-other)", line: true, value: fmtNum(last.published) },
            { label: "Earning", color: "var(--chart-1)", line: true, value: fmtNum(last.earning) },
          ]}
        >
          <LineChart {...sync} aria-label="Templates published and earning, week by week">
            <CartesianGrid vertical={false} />
            <XAxis {...axis} />
            <YAxis width={36} {...tick} tickCount={3} allowDecimals={false} />
            <Tooltip isAnimationActive={false} cursor={cursor} content={(p) => <Tip {...p} title={weekTitle} format={fmtNum} />} />
            <Line name="Published" type="stepAfter" dataKey="published" stroke="var(--chart-other)" strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line name="Earning" type="stepAfter" dataKey="earning" stroke="var(--chart-1)" strokeWidth={2} dot={false} isAnimationActive={false} />
          </LineChart>
        </Panel>

        <Panel
          title="New projects a week"
          keyItems={[
            { label: "On templates that have paid", color: "var(--chart-1)", value: fmtNum(lastWholeWeek?.projectsPaid ?? 0) },
            { label: "Never paid", color: "var(--chart-other)", value: fmtNum(lastWholeWeek?.projectsUnpaid ?? 0) },
          ]}
        >
          <BarChart {...sync} aria-label="New projects per week, on templates that have and have not paid">
            <CartesianGrid vertical={false} />
            <XAxis {...axis} />
            <YAxis width={36} {...tick} tickCount={3} allowDecimals={false} />
            <Tooltip isAnimationActive={false} cursor={cursor} content={(p) => <Tip {...p} title={weekTitle} format={fmtNum} />} />
            <Bar name="Have paid" dataKey="projectsPaid" stackId="d" fill="var(--chart-1)" isAnimationActive={false} />
            <Bar name="Never paid" dataKey="projectsUnpaid" stackId="d" fill="var(--chart-other)" isAnimationActive={false} />
          </BarChart>
        </Panel>

        <Panel
          title="Running instances"
          figure={fmtNum(last.running ?? 0)}
          note={
            monthAgo.running != null && last.running != null ? (
              <>
                <Fig>{signedNum(last.running - monthAgo.running)}</Fig> in 30 days
              </>
            ) : undefined
          }
        >
          <LineChart {...sync} aria-label="Running instances, week by week">
            <CartesianGrid vertical={false} />
            <XAxis {...axis} />
            <YAxis width={36} {...tick} tickCount={3} allowDecimals={false} />
            <Tooltip isAnimationActive={false} cursor={cursor} content={(p) => <Tip {...p} title={weekTitle} format={fmtNum} />} />
            <Line name="Running" type="stepAfter" dataKey="running" stroke="var(--chart-1)" strokeWidth={2} dot={false} isAnimationActive={false} />
          </LineChart>
        </Panel>

        {last.paying != null && (
        <Panel
          title="Paying deployers"
          keyItems={[
            { label: "Paid before", color: "var(--chart-1)", value: fmtNum(last.repeat ?? 0) },
            { label: "On a first invoice", color: "var(--chart-other)", value: fmtNum(last.firstInvoice ?? 0) },
          ]}
        >
          <AreaChart {...sync} aria-label="Paying deployers, those who paid before and those on a first invoice, week by week">
            <CartesianGrid vertical={false} />
            <XAxis {...axis} />
            <YAxis width={36} {...tick} tickCount={3} allowDecimals={false} />
            <Tooltip
              isAnimationActive={false}
              cursor={cursor}
              content={(p) => (
                <Tip
                  {...p}
                  swatch="fill"
                  title={weekTitle}
                  format={fmtNum}
                  footer={(l) => {
                    const w = weeks.find((x) => x.week === l);
                    return w?.paying != null ? <>Paying <span className="tabular-nums text-foreground">{fmtNum(w.paying)}</span></> : null;
                  }}
                />
              )}
            />
            <Area name="Paid before" type="stepAfter" dataKey="repeat" stackId="p" stroke="var(--card)" strokeWidth={1} fill="var(--chart-1)" fillOpacity={1} isAnimationActive={false} />
            <Area name="On a first invoice" type="stepAfter" dataKey="firstInvoice" stackId="p" stroke="var(--card)" strokeWidth={1} fill="var(--chart-other)" fillOpacity={1} isAnimationActive={false} />
          </AreaChart>
        </Panel>
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        New projects count whole weeks, so the one under way and the one tracking began in are left out, and the key shows the last whole week.
        “Have paid” means at any time so far, so a template that paid late counts in its earlier weeks too.
        {last.paying != null && monthAgo.paying != null ? (
          <>
            {" "}Paying deployers are read from invoices: <Fig>{fmtNum(last.paying)}</Fig> now, <Fig>{signedNum(last.paying - monthAgo.paying)}</Fig> in 30 days.
            Those who paid before are the kickback that repeats.
          </>
        ) : (
          " Paying deployers are left out: payouts didn't load."
        )}
        {edge?.running
          ? ` New projects and running instances leave out ${name(edge.name)} (${fmtNum(edge.running)} running), whose mid-October surge would flatten every other week; it has earned ${fmtUsd(earned30(edge))} so far.`
          : ""}
        {longGaps.map((g) => (
          <span key={g.from}>
            {" "}
            Nothing was collected from {fmtDay(g.from.slice(0, 10))} to {fmtDay(g.to.slice(0, 10))}, so those projects land in the week it resumed.
          </span>
        ))}
      </p>

      <SinceStart data={data} />
    </Section>
  );
}

/** Everything so far, day by day from the first template: the kickback in
 * all, the catalog that earned it, the projects made from it, and what
 * each template has brought on average. Four charts, not one with two
 * scales: dollars and counts don't share an axis. */
function SinceStart({ data }: { data: TimelineResponse }) {
  const { points, templates } = data;
  const paidOn = templates.flatMap((t) => (t.firstPaidAt ? [t.firstPaidAt.slice(0, 10)] : [])).sort();
  // Both totals only grow, so a day without a reading (a collection gap)
  // carries the last one instead of breaking the line.
  let kickback: number | null = null;
  let projectsSoFar: number | null = null;
  let paid = 0;
  const all = points.map((p) => {
    if (p.lifetimeCents != null) kickback = p.lifetimeCents / 100;
    if (p.projects != null) projectsSoFar = p.projects;
    while (paid < paidOn.length && paidOn[paid] <= p.date) paid++;
    return {
      day: p.date,
      kickback,
      published: p.published,
      paid,
      projects: projectsSoFar,
      perTemplate: kickback != null && p.published > 0 ? kickback / p.published : null,
    };
  });
  if (all.length === 0) return null;
  // The first template sat alone for two months (5 May to 9 Jul 2026), a
  // flat stretch that squeezes the rest into a third of each chart. Start
  // where a second one went up; the totals carry what came before.
  const second = all.findIndex((d) => d.published >= 2);
  const days = second > 0 ? all.slice(second) : all;
  const last = days[days.length - 1];
  const monthAgoDay = iso(utc(last.day) - 30 * DAY);
  const monthAgo = [...days].reverse().find((d) => d.day <= monthAgoDay) ?? days[0];
  const firstProjects = days.find((d) => d.projects != null);
  const edge = templates.find((t) => t.code === EDGE_CODE);
  const kickbackNow = last.kickback ?? 0;
  const projects = last.projects ?? 0;
  const axis = { dataKey: "day", ...tick, tickMargin: 6, minTickGap: 36, tickFormatter: fmtDay };
  const sync = { data: days, syncId: "since-start", margin: { top: 6, right: 4, left: 0, bottom: 0 } };
  const dayTitle = (l: string | number) => fmtDay(String(l));
  const delta = (now: number | null, then: number | null, fmt: (v: number) => string) =>
    now != null && then != null ? (
      <>
        <Fig>{fmt(now - then)}</Fig> in 30 days
      </>
    ) : undefined;

  return (
    <section className="space-y-2 pt-4">
      <h3 className="text-base font-semibold">Since publishing began</h3>
      <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2 xl:grid-cols-4">
        <Panel title="Kickback in all" figure={fmtUsd(kickbackNow)} note={delta(last.kickback, monthAgo.kickback, signedUsd)}>
          <AreaChart {...sync} aria-label="Kickback earned in all, day by day since the first template">
            <CartesianGrid vertical={false} />
            <XAxis {...axis} />
            <YAxis width={44} {...tick} tickCount={3} tickFormatter={fmtUsdTick} />
            <Tooltip isAnimationActive={false} cursor={cursor} content={(p) => <Tip {...p} swatch="fill" title={dayTitle} format={fmtUsd} />} />
            <Area name="Kickback in all" type="stepAfter" dataKey="kickback" stroke="var(--chart-1)" strokeWidth={2} fill="var(--chart-1)" fillOpacity={0.15} isAnimationActive={false} />
          </AreaChart>
        </Panel>

        <Panel
          title="Templates"
          keyItems={[
            { label: "Published", color: "var(--chart-other)", line: true, value: fmtNum(last.published) },
            { label: "Have ever paid", color: "var(--chart-1)", line: true, value: fmtNum(last.paid) },
          ]}
        >
          <LineChart {...sync} aria-label="Templates published and templates that have ever paid, day by day">
            <CartesianGrid vertical={false} />
            <XAxis {...axis} />
            <YAxis width={44} {...tick} tickCount={3} allowDecimals={false} />
            <Tooltip isAnimationActive={false} cursor={cursor} content={(p) => <Tip {...p} title={dayTitle} format={fmtNum} />} />
            <Line name="Published" type="stepAfter" dataKey="published" stroke="var(--chart-other)" strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line name="Have ever paid" type="stepAfter" dataKey="paid" stroke="var(--chart-1)" strokeWidth={2} dot={false} isAnimationActive={false} />
          </LineChart>
        </Panel>

        <Panel title="Projects" figure={fmtNum(projects)} note={delta(last.projects, monthAgo.projects, signedNum)}>
          <LineChart {...sync} aria-label="Projects made from the templates in all, day by day since tracking began">
            <CartesianGrid vertical={false} />
            <XAxis {...axis} />
            <YAxis width={44} {...tick} tickCount={3} allowDecimals={false} />
            <Tooltip isAnimationActive={false} cursor={cursor} content={(p) => <Tip {...p} title={dayTitle} format={fmtNum} />} />
            <Line name="Projects" type="stepAfter" dataKey="projects" stroke="var(--chart-1)" strokeWidth={2} dot={false} isAnimationActive={false} />
          </LineChart>
        </Panel>

        <Panel
          title="Kickback per template"
          figure={last.perTemplate == null ? "—" : fmtUsd(last.perTemplate)}
          note={
            projects > 0 ? (
              <>
                on average; <Fig>{fmtUsd(kickbackNow / projects)}</Fig> per project
              </>
            ) : undefined
          }
        >
          <LineChart {...sync} aria-label="Kickback in all divided by templates published, day by day">
            <CartesianGrid vertical={false} />
            <XAxis {...axis} />
            <YAxis width={44} {...tick} tickCount={3} tickFormatter={fmtUsdTick} />
            <Tooltip isAnimationActive={false} cursor={cursor} content={(p) => <Tip {...p} title={dayTitle} format={fmtUsd} />} />
            <Line name="Per template" type="stepAfter" dataKey="perTemplate" stroke="var(--chart-1)" strokeWidth={2} dot={false} isAnimationActive={false} />
          </LineChart>
        </Panel>
      </div>
      <p className="text-xs text-muted-foreground">
        Kickback in all is what Railway has credited the published templates, withdrawn or not.
        {days[0] !== all[0] &&
          ` The charts start on ${fmtDay(days[0].day)}, when a second template went up; the first had been up alone since ${fmtDay(all[0].day)} and earned ${fmtUsd(days[0].kickback ?? 0)}, which the totals include.`}
        {firstProjects && ` Projects start on ${fmtDay(firstProjects.day)}, when tracking began, at Railway's own count to that day.`}
        {edge && projects > 0 && ` ${fmtNum(edge.projects)} of the ${fmtNum(projects)} are ${shortNames(templates.map((t) => t.name))(edge.name)}.`}
        {" "}Per template rising means the catalog earns faster than it grows; falling means new templates are joining faster than they pay.
      </p>
    </section>
  );
}

/** The share of each publishing month paid by each day of its templates'
 * own lives, so batches compare at the same age instead of the newest
 * looking worst for being young. */
export function Cohorts({ model }: { model: StrategyModel }) {
  const { batches, ageRows, drawn, checkpoint, atCheckpoint } = model;
  // A batch too young to draw can still have paid (Evolution API on day 5),
  // so say how many have, or the hidden line reads as nothing earned.
  const tooYoung = batches
    .filter((_, i) => !drawn[i])
    .map((b) => {
      const paid = b.templates.filter((t) => daysToPay(t) != null).length;
      return `${b.label} (${fmtNum(paid)} of ${fmtNum(b.templates.length)} ${paid === 1 ? "has" : "have"} paid)`;
    });
  return (
    <section className="min-w-0 space-y-2">
      <h3 className="text-base font-semibold">Do newer batches do better?</h3>
      <Key
        items={batches.flatMap((b, i) => {
          const at = atCheckpoint[i];
          if (!at || at.share == null) return [];
          return [{
            label: `${b.label} (${fmtNum(b.templates.length)})`,
            color: b.color,
            line: true,
            value: (
              <>
                {pct(at.share)}
                <span className="font-sans font-normal text-muted-foreground"> by day {checkpoint}</span>
              </>
            ),
          }];
        })}
      />
      <ChartContainer config={{}} className="aspect-auto h-56 w-full lg:h-64">
        <LineChart data={ageRows} margin={{ top: 6, right: 8, left: 0, bottom: 0 }} aria-label="Share of each publishing month's templates paid, by days since publishing">
          <CartesianGrid vertical={false} />
          <XAxis dataKey="age" {...tick} tickMargin={6} type="number" domain={[0, AGE_DAYS]} ticks={[0, 15, 30, 45, 60]} tickFormatter={(d: number) => `Day ${d}`} />
          <YAxis width={44} {...tick} tickCount={4} domain={[0, shareTop]} tickFormatter={pct} />
          <Tooltip
            isAnimationActive={false}
            cursor={cursor}
            content={(p) => (
              <Tip
                {...p}
                title={(l) => `Day ${l} after publishing`}
                format={(v, k) => `${pct(v)} paid · of ${p.payload?.[0]?.payload?.[`n${k.slice(1)}`]}`}
              />
            )}
          />
          {checkpoint != null && <ReferenceLine x={checkpoint} stroke="var(--border)" strokeDasharray="3 3" />}
          {batches.map((b, i) => !drawn[i] ? null : (
            <Line key={b.key} name={b.label} type="stepAfter" dataKey={`b${i}`} stroke={b.color} strokeWidth={2} dot={false} isAnimationActive={false} />
          ))}
        </LineChart>
      </ChartContainer>
      <p className="text-xs text-muted-foreground">
        Share of each publishing month&apos;s templates that had earned any kickback by each day after publishing, each counted by its own age.
        Young templates count for the days they&apos;ve been live, and a line stops where fewer than {MIN_BATCH} of its month are that old.
        {checkpoint != null && (
          <>
            {" "}The key reads day <Fig>{checkpoint}</Fig>, the furthest every line reaches. A newer line under an older one at the same day means the newer batch is starting slower.
          </>
        )}
        {" "}A first invoice can take a month to arrive, so almost nothing shows before day 15.
        {tooYoung.length > 0 && ` ${tooYoung.join(" and ")} ${tooYoung.length > 1 ? "are" : "is"} too young to draw.`}
      </p>
    </section>
  );
}

/** What the day-21 read has told so far: the stored checkpoint of the
 * verdict backtest, in the two groups it compares. */
export function EarlyRead({ verdicts }: { verdicts: VerdictsResponse | null | undefined }) {
  const c = verdicts?.checkpoint;
  if (!verdicts || !c) return null;
  const count = (state: string) => verdicts.templates.filter((v) => v.state === state).length;
  const rose = `added ${fmtUsd(verdicts.minOutcomeRise)}+ by day ${c.horizon}`;
  return (
    <section className="min-w-0 space-y-2">
      <h3 className="text-base font-semibold">Does day 21 tell?</h3>
      <div className={cn(DOCKET, "sm:grid-cols-3")}>
        <DocketCell small label="Paid by day 21" value={`${fmtNum(c.p1.truePositives)} of ${fmtNum(c.p1.trueN)}`}>
          {rose}
        </DocketCell>
        <DocketCell small label="Nothing by day 21" value={`${fmtNum(c.p1.falsePositives)} of ${fmtNum(c.p1.falseN)}`}>
          {rose}
        </DocketCell>
        <DocketCell small label="Read today" value={`${fmtNum(count("keep"))} keep`}>
          <Fig>{fmtNum(count("no signal"))}</Fig> no signal, <Fig>{fmtNum(count("too early"))}</Fig> under 22 days old.{" "}
          <Link to="/templates?sort=verdict" className="text-primary underline">
            Templates by verdict
          </Link>
        </DocketCell>
      </div>
      <p className="text-xs text-muted-foreground">
        Each template is read once, at day 21. This is the test of that reading, made once on {fmtDay(c.judgedAt)} over the{" "}
        <Fig>{fmtNum(c.n)}</Fig> templates published since tracking began that had reached day {c.horizon}
        {c.p1.result === "pass"
          ? ": paid by day 21 passed, so those templates read keep on Templates."
          : c.p1.result === "fail"
            ? ": paid by day 21 failed, so no template reads keep."
            : ": too few templates to say, so no template reads keep yet."}
        {" "}The groups are small, and day 90 is tested next.
      </p>
      <VerdictGuide verdicts={verdicts} label="What the Verdict column means" />
    </section>
  );
}

export type Tier = ReturnType<typeof tiersOf>[number];

/** Where every template stands today, one row per outcome, then the ones
 * nobody took up by name. */
export function CatalogTiers({ data }: { data: TimelineResponse }) {
  const { templates } = data;
  const name = shortNames(templates.map((t) => t.name));
  const tiers = tiersOf(templates, Date.parse(data.sampledAt));
  const edge = templates.find((t) => t.code === EDGE_CODE);
  const stopped = templates
    .filter(stoppedPaying)
    .sort((a, b) => (b.lastPaidAt ?? "").localeCompare(a.lastPaidAt ?? ""));
  return (
    <section className="min-w-0 space-y-2">
      <Table rows={tiers.length} className="min-w-[34rem] sm:min-w-[44rem]">
        <TableHeader>
          <TableRow>
            <TableHead>Outcome</TableHead>
            <TableHead>Templates</TableHead>
            <TableHead numeric>Kickback, 30 days</TableHead>
            <TableHead numeric>Running</TableHead>
            <TableHead numeric>{`Under ${HEALTH_FLOOR}% health`}</TableHead>
            <TableHead className="max-sm:hidden">Biggest</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tiers.map((t) => (
            <TableRow key={t.label}>
              <TableRowHead>
                <div className="font-medium">{t.label}</div>
                <div className="text-xs text-muted-foreground">{t.hint}</div>
              </TableRowHead>
              <TableCell>
                <div className="flex items-center gap-2">
                  <span className="w-8 text-right tabular-nums">{fmtNum(t.rows.length)}</span>
                  <TableMeter value={t.rows.length / templates.length} color="var(--chart-1)" className="w-20 max-sm:hidden" />
                </div>
              </TableCell>
              <TableCell numeric>{fmtUsd(t.earned)}</TableCell>
              <TableCell numeric>{fmtNum(t.running)}</TableCell>
              <TableCell numeric>{t.unhealthy > 0 ? fmtNum(t.unhealthy) : "—"}</TableCell>
              <TableCell className="max-w-64 truncate text-xs text-muted-foreground max-sm:hidden">
                {t.biggest.map((x) => name(x.name)).join(", ") || "—"}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {stopped.length > 0 && (
        <p className="text-sm text-muted-foreground">
          Stopped paying:{" "}
          {stopped.map((t, i) => (
            <span key={t.templateId}>
              {i > 0 && ", "}
              <Link to={`/templates#t-${t.templateId}`} className="text-foreground underline decoration-current/40 underline-offset-3 hover:decoration-current">
                {name(t.name)}
              </Link>
              {t.lastPaidAt && <> last paid {fmtDay(t.lastPaidAt.slice(0, 10))}</>}
              {t.health != null && t.health < HEALTH_FLOOR && <>, health {t.health.toFixed(0)}%</>}
            </span>
          ))}
          . Each had a deployer who paid, then left, so it may be broken; look at its health and upgrades before the ones nobody took up.
        </p>
      )}
      {edge?.running ? (
        <p className="text-xs text-muted-foreground">
          Running leaves out {name(edge.name)}&apos;s <Fig>{fmtNum(edge.running)}</Fig>, mostly from a mid-October surge. It
          hasn&apos;t earned yet, which is too early to judge: Linux templates took about 40 days to earn.
        </p>
      ) : null}
    </section>
  );
}

type IdleKey = "name" | "kind" | "origin" | "services" | "age" | "projects";

/** The templates nobody took up, by name: the list a decision to stop
 * maintaining starts from. */
export function NotTakenUp({ data }: { data: TimelineResponse }) {
  const { templates } = data;
  const nowMs = Date.parse(data.sampledAt);
  const name = shortNames(templates.map((t) => t.name));
  const idle = templates.filter((t) => notTakenUp(t, nowMs));
  const originLabel = (k: string) => ORIGINS.find((x) => x.key === k)?.label ?? "Unsorted";
  const { rows, head } = useSort(
    idle,
    (t, key: IdleKey) =>
      ({
        name: name(t.name),
        kind: kindLabel(t.kind),
        origin: originLabel(t.origin),
        services: t.services,
        age: ageDays(t, nowMs),
        projects: t.projects,
      })[key],
    "age",
    ["name", "kind", "origin"],
  );
  if (idle.length === 0) return null;
  const kinds = new Map<string, number>();
  for (const t of idle) kinds.set(t.kind, (kinds.get(t.kind) ?? 0) + 1);
  const tally = [...kinds.entries()].sort((a, b) => b[1] - a[1]);
  const originals = idle.filter((t) => t.origin === "original").length;
  return (
    <section className="min-w-0 space-y-2 pt-4">
      <h3 className="text-base font-semibold">Not taken up, by name</h3>
      <p className="max-w-[80ch] text-sm text-muted-foreground">
        <Fig>{fmtNum(idle.length)}</Fig> templates past day {FAIR_CHANCE_DAYS} that have never paid and have nothing in use:{" "}
        {tally.map(([k, n], i) => (
          <span key={k}>
            {i > 0 && ", "}
            <Fig>{fmtNum(n)}</Fig> {kindLabel(k)}
          </span>
        ))}
        ; <Fig>{fmtNum(originals)}</Fig> of them originals. Each still takes its turn in the upgrade queue.
      </p>
      <Table rows={rows.length} limit={50} className="min-w-[34rem]">
        <TableHeader>
          <TableRow>
            {head("name", "Template")}
            {head("kind", "Kind")}
            {head("origin", "Origin", { className: "max-sm:hidden" })}
            {head("services", "Services", { numeric: true, className: "max-sm:hidden" })}
            {head("age", "Days old", { numeric: true })}
            {head("projects", "Projects", { numeric: true, hint: "Projects other people ever made from it; none is active now" })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((t) => (
            <TableRow key={t.templateId}>
              <TableRowHead>
                <Link to={`/templates#t-${t.templateId}`} className="underline decoration-current/40 underline-offset-3 hover:decoration-current">
                  {name(t.name)}
                </Link>
              </TableRowHead>
              <TableCell className="text-muted-foreground">{kindLabel(t.kind)}</TableCell>
              <TableCell className="text-muted-foreground max-sm:hidden">{originLabel(t.origin)}</TableCell>
              <TableCell numeric className="max-sm:hidden">{fmtNum(t.services)}</TableCell>
              <TableCell numeric>{fmtNum(Math.floor(ageDays(t, nowMs)))}</TableCell>
              <TableCell numeric>{fmtNum(t.projects)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

/** Does a new template's pull fade after launch or build up? For each week
 * of a template's life, the share that got at least one new project, over
 * the templates published since tracking began that have lived that whole
 * week. A share, not a mean: a few hits (the Linux desktops) set any mean,
 * and the median is 0 every week. A template sits out a week that touches a
 * collection gap, whose projects all land on the day collection resumed. */
export function NewProjectsByWeek({ data }: { data: TimelineResponse }) {
  const today = utc(data.sampledAt.slice(0, 10));
  const tracked = data.trackedSince.slice(0, 10);
  const gaps = data.gaps
    .filter((g) => Date.parse(g.to) - Date.parse(g.from) >= NOTABLE_GAP)
    .map((g) => [utc(g.from.slice(0, 10)), utc(g.to.slice(0, 10))] as const);
  const ts = data.templates.filter((t) => t.code !== EDGE_CODE && t.publishedAt && t.publishedAt.slice(0, 10) >= tracked);
  const rows = Array.from({ length: LIFE_WEEKS }, (_, w) => {
    let n = 0;
    let any = 0;
    let sum = 0;
    for (const t of ts) {
      const from = utc(t.publishedAt!.slice(0, 10)) + w * 7 * DAY;
      const to = from + 7 * DAY;
      if (to > today || gaps.some(([a, b]) => a < to && b >= from)) continue;
      const k = t.activity.reduce((s, a) => {
        const d = utc(a.date);
        return d >= from && d < to ? s + a.newProjects : s;
      }, 0);
      n++;
      if (k > 0) any++;
      sum += k;
    }
    return { week: w + 1, share: n >= MIN_WEEK ? any / n : null, mean: n ? sum / n : 0, n };
  }).filter((r) => r.share != null);
  if (rows.length < 2) return null;
  const first = rows[0];
  const last = rows[rows.length - 1];
  return (
    <section className="min-w-0 space-y-2">
      <h3 className="text-base font-semibold">Does the pull fade after launch?</h3>
      <Key
        items={[
          {
            label: `Got a new project that week (${fmtNum(ts.length)} templates)`,
            color: "var(--chart-1)",
            line: true,
            value: (
              <>
                {pct(first.share!)}
                <span className="font-sans font-normal text-muted-foreground"> week 1, </span>
                {pct(last.share!)}
                <span className="font-sans font-normal text-muted-foreground"> week {last.week}</span>
              </>
            ),
          },
        ]}
      />
      <ChartContainer config={{}} className="aspect-auto h-56 w-full lg:h-64">
        <LineChart data={rows} margin={{ top: 6, right: 8, left: 0, bottom: 0 }} aria-label="Share of templates that got a new project, by week since publishing">
          <CartesianGrid vertical={false} />
          <XAxis dataKey="week" type="number" domain={[1, last.week]} ticks={rows.map((r) => r.week)} {...tick} tickMargin={6} tickFormatter={(w: number) => `Wk ${w}`} />
          <YAxis width={44} {...tick} tickCount={4} domain={[0, shareTop(Math.max(...rows.map((r) => r.share!)))]} tickFormatter={pct} />
          <Tooltip
            isAnimationActive={false}
            cursor={cursor}
            content={(p) => (
              <Tip
                {...p}
                title={(l) => `Week ${l} after publishing`}
                format={(v) => {
                  const r = p.payload?.[0]?.payload as (typeof rows)[number] | undefined;
                  return r ? `${pct(v)} of ${fmtNum(r.n)} · ${r.mean.toFixed(1)} new projects each on average` : pct(v);
                }}
              />
            )}
          />
          <Line name="Got a new project" type="monotone" dataKey="share" stroke="var(--chart-1)" strokeWidth={2} dot={{ r: 2.5 }} isAnimationActive={false} />
        </LineChart>
      </ChartContainer>
      <p className="text-xs text-muted-foreground">
        Share of templates published since tracking began that got at least one new project in each week of their life, Edge left out.
        Each week counts the templates that have lived all of it, and a point stops where fewer than {MIN_WEEK} have.
        A template sits out a week that touches a collection gap, since the gap&apos;s projects land on the day collection resumed.
        A falling line is a launch bump that fades; a flat or rising one means templates keep their pull as they settle in search.
        Means are in the tooltip: a few hits set them, so the share is the line.
      </p>
    </section>
  );
}

/** How much of the month's kickback rides on the top templates: the share
 * the top N earn between them, N from 1 to every earner. */
export function Concentration({ data }: { data: TimelineResponse }) {
  const name = shortNames(data.templates.map((t) => t.name));
  const ranked = data.templates.filter((t) => earned30(t) > 0).sort((a, b) => earned30(b) - earned30(a));
  const total = ranked.reduce((s, t) => s + earned30(t), 0);
  if (ranked.length < 2 || total <= 0) return null;
  let cum = 0;
  const rows = ranked.map((t, i) => {
    cum += earned30(t);
    return { rank: i + 1, share: cum / total, name: name(t.name), earned: earned30(t) };
  });
  const at = (n: number) => rows[Math.min(n, rows.length) - 1].share;
  const half = rows.find((r) => r.share >= 0.5)!.rank;
  const marks = TOP_MARKS.filter((n) => n < rows.length);
  return (
    <section className="min-w-0 space-y-2">
      <h3 className="text-base font-semibold">How much rides on the top few</h3>
      <Key
        items={[1, ...marks].map((n) => ({
          label: n === 1 ? `Top 1 (${rows[0].name})` : `Top ${n}`,
          color: "var(--chart-1)",
          value: pct(at(n)),
        }))}
      />
      <ChartContainer config={{}} className="aspect-auto h-48 w-full">
        <AreaChart data={rows} margin={{ top: 6, right: 8, left: 0, bottom: 0 }} aria-label="Share of the month's kickback earned by the top templates, by rank">
          <CartesianGrid vertical={false} />
          <XAxis dataKey="rank" type="number" domain={[1, rows.length]} ticks={[1, ...marks, rows.length]} {...tick} tickMargin={6} />
          <YAxis width={44} {...tick} domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 1]} tickFormatter={pct} />
          <Tooltip
            isAnimationActive={false}
            cursor={cursor}
            content={(p) => (
              <Tip
                {...p}
                swatch="fill"
                title={(l) => `Top ${l}`}
                format={(v) => {
                  const r = p.payload?.[0]?.payload as (typeof rows)[number] | undefined;
                  return r ? `${pct(v)} · #${r.rank} ${r.name} ${fmtUsd(r.earned)}` : pct(v);
                }}
              />
            )}
          />
          {marks.map((n) => (
            <ReferenceLine key={n} x={n} stroke="var(--border)" strokeDasharray="3 3" />
          ))}
          <Area name="Share of kickback" type="stepAfter" dataKey="share" stroke="var(--chart-1)" strokeWidth={2} fill="var(--chart-1)" fillOpacity={0.15} isAnimationActive={false} />
        </AreaChart>
      </ChartContainer>
      <p className="text-xs text-muted-foreground">
        The {fmtNum(ranked.length)} templates that earned in the last 30 days, biggest first, and the share of the month&apos;s kickback the top ones
        earn between them. Half of it comes from the top <Fig>{fmtNum(half)}</Fig>, so a health or upgrade slip on one of those moves the month.
      </p>
    </section>
  );
}

/** One small multiple: a title, its figure or key, one chart with one axis. */
function Panel({
  title,
  figure,
  note,
  keyItems,
  children,
}: {
  title: string;
  figure?: string;
  note?: ReactNode;
  keyItems?: { label: string; color: string; line?: boolean; value?: ReactNode }[];
  children: React.ComponentProps<typeof ChartContainer>["children"];
}) {
  return (
    <section className="min-w-0 space-y-1.5">
      <h3 className="text-sm font-medium">{title}</h3>
      {keyItems ? (
        <div className="min-h-9">
          <Key items={keyItems} />
        </div>
      ) : (
        <p className="min-h-9 text-xs text-muted-foreground">
          <span className="font-mono text-base font-semibold text-foreground tabular-nums">{figure}</span>
          {note && <span> {note}</span>}
        </p>
      )}
      <ChartContainer config={{}} className="aspect-auto h-36 w-full">
        {children}
      </ChartContainer>
    </section>
  );
}
