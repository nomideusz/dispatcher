import { useMemo } from "react";
import { Disclosure, DOCKET, DocketCell, Fig } from "~/components/page";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHead } from "~/components/ui/table";
import { buildForecast } from "~/lib/forecast";
import { fmtCents, fmtNum, fmtUsdTick } from "~/lib/format";
import { cn } from "~/lib/utils";
import type { TimelineResponse } from "~/queries/analytics";
import type { PayoutHistory } from "~/queries/payouts";

const pct = (v: number) => `${Math.round(v * 100)}%`;
const estimate = (cents: number) => fmtUsdTick(cents / 100);

export function Forecast({ data, history }: { data: TimelineResponse; history: PayoutHistory }) {
  const f = useMemo(() => buildForecast(data, history.payers, history.byTemplate), [data, history]);
  if (!f.rates.settled) return (
    <p className="text-sm text-muted-foreground">Waiting for the first renewal cycle to finish before estimating the next 30 days.</p>
  );
  const change = f.previous ? (f.total - f.previous) / f.previous : null;
  return (
    <div className="space-y-4">
      <div className={cn(DOCKET, "grid-cols-2 lg:grid-cols-4")}>
        <DocketCell label="Next 30 days" value={`~${estimate(f.total)}`} small>
          {change == null ? "No prior earnings to compare" : <>
            <Fig>{change > 0 ? "+" : ""}{pct(change)}</Fig> vs <Fig>{fmtCents(f.previous)}</Fig> in the last 30 days
          </>}
        </DocketCell>
        <DocketCell label="Returning payers" value={estimate(f.existing)} small>
          <Fig>{fmtNum(f.due)}</Fig> due, including those who missed one payment
        </DocketCell>
        <DocketCell label="New payers" value={estimate(f.newPayers)} small>
          <Fig>{fmtNum(f.onPaying)}</Fig> joined established templates in the last 30 days
        </DocketCell>
        <DocketCell label="Newly earning templates" value={estimate(f.later)} small>
          {f.starters ? <>About <Fig>{Math.round(f.expected)}</Fig> could start earning, at <Fig>{fmtCents(f.perStarter)}</Fig> each</> :
            "No first payments in the last 30 days to estimate their value"}
        </DocketCell>
      </div>
      <p className="text-sm">
        If returning payers paid the same amount as last time, the estimate would be <Fig>{estimate(f.flat)}</Fig>.
        <span className="text-muted-foreground"> Both estimates allow for missed payments.</span>
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Size</TableHead>
            <TableHead numeric className="max-lg:hidden">Templates</TableHead>
            <TableHead numeric className="max-sm:hidden">Unpaid</TableHead>
            <TableHead numeric className="max-lg:hidden" hint="Estimated share earning by day 30, counting young templates for the days observed">Paid by 30d</TableHead>
            <TableHead numeric className="max-lg:hidden" hint="Median time to the first payment among templates that earned">Typical wait</TableHead>
            <TableHead numeric hint="Number of unpaid templates expected to earn in the next 30 days">Starts</TableHead>
            <TableHead numeric className="max-sm:hidden" hint="Expected earnings from templates yet to pay">From starts</TableHead>
            <TableHead numeric className="max-md:hidden" hint="Expected earnings from payers due again">Renewals</TableHead>
            <TableHead numeric className="max-md:hidden" hint="First invoices on templates already earning">New payers</TableHead>
            <TableHead numeric>Last 30d</TableHead>
            <TableHead numeric>Next 30d</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {f.groups.map((g) => (
            <TableRow key={g.label}>
              <TableRowHead className="whitespace-nowrap">{g.label}</TableRowHead>
              <TableCell numeric className="max-lg:hidden">{fmtNum(g.templates)}</TableCell>
              <TableCell numeric className="max-sm:hidden">{fmtNum(g.unpaid)}</TableCell>
              <TableCell numeric className="max-lg:hidden">{g.paid30 == null ? "—" : pct(g.paid30)}</TableCell>
              <TableCell numeric className="max-lg:hidden">{g.medianDays == null ? "—" : `${g.medianDays}d`}</TableCell>
              <TableCell numeric>{g.expected.toFixed(1)}</TableCell>
              <TableCell numeric className="max-sm:hidden">{estimate(g.cents)}</TableCell>
              <TableCell numeric className="max-md:hidden">{estimate(g.existing)}</TableCell>
              <TableCell numeric className="max-md:hidden">{estimate(g.newPayers)}</TableCell>
              <TableCell numeric>{fmtCents(g.previous)}</TableCell>
              <TableCell numeric className="font-medium">{estimate(g.total)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Disclosure label="How the forecast works">
        <p>We use invoices matched to current templates. The last 30 days can differ from Earnings because invoices and snapshots arrive at different times.</p>
        <p>For each group we compare dollars paid at the next billing date with dollars billed previously. A missed payment counts as zero. A larger renewal can offset a missed one.</p>
        {([["First renewal", f.rates.first], ["Later renewals", f.rates.repeat], ["After a skip", f.rates.skip]] as const).map(([label, r]) => (
          <p key={label}>
            <strong className="font-medium text-foreground">{label}</strong> · {r.renewed} of {r.settled} paid.
            {" "}{r.pooled ? "With fewer than 20 outcomes we use the combined renewal history." :
              r.settled < 20 ? "With fewer than 20 outcomes we assume unchanged bills." :
                <>For every dollar previously billed, we received <Fig>{fmtCents(r.dollars * 100)}</Fig>.</>}
          </p>
        ))}
        <p>New payers on established templates follow the last 30 days’ pace. We estimate starts by age and service count. The {f.starters} templates that first earned in the last 30 days set the average value of a start. Only their new payers’ first invoices count.</p>
        <p>Large invoices and changes in demand can move the result either way. The estimates are scenarios, and totals are rounded independently.</p>
      </Disclosure>
    </div>
  );
}
