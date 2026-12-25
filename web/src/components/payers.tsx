import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis } from "recharts";
import { cursor, Key, Tip, tick } from "~/components/chart-kit";
import { Disclosure, DOCKET, DocketCell, Fig, Section } from "~/components/page";
import { ChartContainer } from "~/components/ui/chart";
import { payerStats } from "~/lib/catalog";
import { invoiceRevenue } from "~/lib/patterns";
import { fmtCents, fmtNum, fmtUsd } from "~/lib/format";
import { cn } from "~/lib/utils";
import type { PayerChain, PayoutTemplateTotal } from "~/queries/payouts";

const pct = (v: number) => `${Math.round(v * 100)}%`;
/** A first-invoice month gets its own bar from this many payers; the
 * sparse early months join the first that reaches it. */
const MIN_COHORT = 10;
const monthShort = (month: string) =>
  new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));

/** Payers by the month of their first invoice: how many still pay, how many
 * skipped their last due invoice and how many lapsed. */
function payerCohorts(payers: PayerChain[]) {
  type Count = { n: number; paying: number; skipped: number };
  const by = new Map<string, Count>();
  for (const p of payers) {
    const m = p.firstAt.slice(0, 7);
    const c = by.get(m) ?? { n: 0, paying: 0, skipped: 0 };
    c.n++;
    if (p.status === "skipped") c.skipped++;
    else if (p.status !== "lapsed") c.paying++;
    by.set(m, c);
  }
  const rows: ({ month: string; label: string; lapsed: number } & Count)[] = [];
  type Carry = { from: string } & Count;
  let carry = null as Carry | null;
  for (const m of [...by.keys()].sort()) {
    const c = by.get(m)!;
    const prior: Carry | null = carry;
    const n: number = c.n + (prior?.n ?? 0);
    const paying: number = c.paying + (prior?.paying ?? 0);
    const skipped: number = c.skipped + (prior?.skipped ?? 0);
    if (rows.length === 0 && n < MIN_COHORT) {
      carry = { from: prior?.from ?? m, n, paying, skipped };
      continue;
    }
    const label = prior && rows.length === 0 ? `${monthShort(prior.from)}–${monthShort(m)}` : monthShort(m);
    rows.push({ month: m, label, n, paying, skipped, lapsed: n - paying - skipped });
    carry = null;
  }
  const rest: Carry | null = carry;
  if (rest) rows.push({ month: rest.from, label: monthShort(rest.from), n: rest.n, paying: rest.paying, skipped: rest.skipped, lapsed: rest.n - rest.paying - rest.skipped });
  return rows;
}

/** Do payers stay: how often an invoice is followed by the next, and what
 * one is worth. Each cut's own rate is in What pays. */
export function Payers({ payers, totals }: { payers: PayerChain[]; totals: PayoutTemplateTotal[] }) {
  const { first, repeat, unmatched } = invoiceRevenue(totals);
  const s = payerStats(payers);
  const last = payers
    .filter((p) => p.status === "new" || p.status === "returning")
    .map((p) => p.lastCents / 100)
    .sort((a, b) => a - b);
  const sum = last.reduce((a, b) => a + b, 0);
  const top = last.slice(-5).reduce((a, b) => a + b, 0);
  return (
    <Section
      id="payers"
      title="Payers"
      text="Kickback repeats only while a deployer keeps paying Railway for the project."
    >
      <div className={cn(DOCKET, "grid-cols-2 lg:grid-cols-4")}>
        <DocketCell small label="Paying now" value={fmtNum(s.active)}>
          of <Fig>{fmtNum(s.payers)}</Fig> deployers who ever paid; <Fig>{fmtNum(s.skipped)}</Fig> skipped their last invoice, <Fig>{fmtNum(s.lapsed)}</Fig> lapsed
        </DocketCell>
        <DocketCell small label="Pay a second invoice" value={s.due ? pct(s.returned / s.due) : "—"}>
          <Fig>{fmtNum(s.returned)}</Fig> of the <Fig>{fmtNum(s.due)}</Fig> whose second fell due, on time
        </DocketCell>
        <DocketCell small label="Then keep paying" value={s.keptDue ? pct(s.kept / s.keptDue) : "—"}>
          <Fig>{fmtNum(s.kept)}</Fig> of the <Fig>{fmtNum(s.keptDue)}</Fig> later invoices that fell due were paid on time
          {s.skips > 0 && (
            <>
              ; <Fig>{fmtNum(s.cameBack)}</Fig> of <Fig>{fmtNum(s.skips)}</Fig> skips were followed by a return
            </>
          )}
        </DocketCell>
        <DocketCell small label="A typical invoice" value={last.length ? fmtUsd(last[Math.floor(last.length / 2)]) : "—"}>
          kickback, the median of what each payer last paid
          {sum > 0 && last.length > 5 && (
            <>
              ; the <Fig>5</Fig> biggest are <Fig>{pct(top / sum)}</Fig> of the total
            </>
          )}
        </DocketCell>
      </div>
      <section className="space-y-2" aria-labelledby="invoice-revenue">
        <h3 id="invoice-revenue" className="text-base font-semibold">Kickback by invoice, last 30 days</h3>
        <div className={cn(DOCKET, "grid-cols-2")}>
          <DocketCell small label="New payers" value={fmtCents(first)}>
            First invoices
          </DocketCell>
          <DocketCell small label="Returning payers" value={fmtCents(repeat)}>
            {first + repeat > 0 && <><Fig>{pct(repeat / (first + repeat))}</Fig> of matched kickback · </>}
            Second and later invoices
          </DocketCell>
        </div>
        <p className="text-xs text-muted-foreground">
          Invoices are grouped by billing dates for each template. A payer can contribute to both amounts. Invoice dates can differ from when Money records the gain.
          {unmatched > 0 && <> Another <Fig>{fmtCents(unmatched)}</Fig> could not be matched to a template and is excluded.</>}
        </p>
      </section>
      <PayerCohorts payers={payers} />
      <Disclosure label="How payers are counted">
        <p>
          A payer is one deployer&apos;s run of invoices for one template, a month apart; Railway doesn&apos;t name them.
          A month within the plan&apos;s included usage ($5 Hobby, $20 Pro) seems to pay no kickback, so one missed invoice is a skip and two in a row a lapse.
        </p>
        <p>
          The chart puts each payer under the month of its first invoice. Most who first paid in the last two months haven&apos;t had a second invoice fall due, so those months read high.
        </p>
      </Disclosure>
    </Section>
  );
}

/** Of the payers who first paid in each month, how many still pay: the
 * kickback that repeats, by when it started. */
function PayerCohorts({ payers }: { payers: PayerChain[] }) {
  const rows = payerCohorts(payers);
  if (rows.length < 2) return null;
  const thisMonth = new Date().toISOString().slice(0, 7);
  // The current and previous months haven't had most second invoices fall due.
  const settled = rows.filter((r) => r.month < monthBefore(thisMonth));
  return (
    <section className="min-w-0 space-y-2 pt-2">
      <h3 className="text-base font-semibold">Still paying, by month of first invoice</h3>
      <Key
        items={[
          { label: "Still paying", color: "var(--chart-1)", value: fmtNum(rows.reduce((s, r) => s + r.paying, 0)) },
          { label: "Skipped the last invoice", color: "var(--chart-4)", value: fmtNum(rows.reduce((s, r) => s + r.skipped, 0)) },
          { label: "Lapsed", color: "var(--chart-other)", value: fmtNum(rows.reduce((s, r) => s + r.lapsed, 0)) },
        ]}
      />
      <ChartContainer config={{}} className="aspect-auto h-56 w-full">
        <BarChart data={rows} margin={{ top: 6, right: 8, left: 0, bottom: 0 }} aria-label="Payers by month of first invoice, still paying, skipped and lapsed">
          <CartesianGrid vertical={false} />
          <XAxis dataKey="label" {...tick} tickMargin={6} />
          <YAxis width={36} {...tick} tickCount={4} allowDecimals={false} />
          <Tooltip
            isAnimationActive={false}
            cursor={cursor}
            content={(p) => (
              <Tip
                {...p}
                swatch="fill"
                title={(l) => `First paid ${l}`}
                format={fmtNum}
                footer={() => {
                  const r = p.payload?.[0]?.payload as (typeof rows)[number] | undefined;
                  return r ? <>Still paying <span className="tabular-nums text-foreground">{pct(r.paying / r.n)}</span> of {fmtNum(r.n)}</> : null;
                }}
              />
            )}
          />
          <Bar name="Still paying" dataKey="paying" stackId="p" fill="var(--chart-1)" isAnimationActive={false} />
          <Bar name="Skipped" dataKey="skipped" stackId="p" fill="var(--chart-4)" isAnimationActive={false} />
          <Bar name="Lapsed" dataKey="lapsed" stackId="p" fill="var(--chart-other)" isAnimationActive={false} />
        </BarChart>
      </ChartContainer>
      {settled.length > 0 && (
        <p className="text-sm text-muted-foreground">
          Of those who started up to {monthShort(settled[settled.length - 1].month)},{" "}
          <Fig>{pct(settled.reduce((s, r) => s + r.paying, 0) / settled.reduce((s, r) => s + r.n, 0))}</Fig> still pay.
        </p>
      )}
    </section>
  );
}

/** The month before a YYYY-MM month. */
const monthBefore = (month: string) => {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};
