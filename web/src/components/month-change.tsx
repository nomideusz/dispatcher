import { Bar, BarChart, CartesianGrid, Cell, LabelList, ReferenceLine, Tooltip, XAxis, YAxis } from "recharts";
import { cursor, Key, tick } from "~/components/chart-kit";
import { Disclosure, Fig } from "~/components/page";
import { ChartContainer } from "~/components/ui/chart";
import { fmtCents, fmtNum, fmtUsdTick } from "~/lib/format";
import { monthChange, type Step } from "~/lib/month-change";
import type { PayerChain } from "~/queries/payouts";

const STEPS: { key: Step; label: string; what: string }[] = [
  { key: "first", label: "First-time payers", what: "Their first invoice for a template" },
  { key: "more", label: "Paid more", what: "Invoiced in both periods, more this time" },
  { key: "back", label: "Came back", what: "Paid again after missing a month" },
  { key: "timing", label: "Billing dates", what: "Invoices that fell just inside or outside the 30 days, nothing lost or won" },
  { key: "less", label: "Paid less", what: "Invoiced in both periods, less this time" },
  { key: "missed", label: "Missed an invoice", what: "Paid last time, and the next invoice never came" },
];
const COLORS = { total: "var(--chart-1)", up: "var(--chart-2)", down: "var(--chart-4)" };
const signed = (cents: number, text: string) => `${cents >= 0 ? "+" : "−"}${text}`;

type Row = { label: string; what: string; cents: number; payers: number | null; span: [number, number]; tone: keyof typeof COLORS; text: string };

/** Why the month moved: from the previous 30 days of invoices to the last,
 * one step for each thing payers did. */
export function MonthChange({ payers, sampledAt }: { payers: PayerChain[]; sampledAt: string }) {
  const { previous, current, steps } = monthChange(payers, sampledAt);
  if (previous === 0 || current === 0) {
    return <p className="text-sm text-muted-foreground">Needs invoices in both periods. There aren&apos;t any in one of them yet.</p>;
  }
  const whole = (cents: number) => fmtUsdTick(Math.abs(cents) / 100);
  const total = (label: string, cents: number): Row => ({ label, what: "All invoices of the 30 days", cents, payers: null, span: [0, cents], tone: "total", text: whole(cents) });
  const rows: Row[] = [total("30 days before", previous)];
  let run = previous;
  for (const s of STEPS) {
    const { cents, payers: n } = steps[s.key];
    if (n === 0) continue;
    rows.push({ ...s, cents, payers: n, span: [Math.min(run, run + cents), Math.max(run, run + cents)], tone: cents >= 0 ? "up" : "down", text: signed(cents, whole(cents)) });
    run += cents;
  }
  rows.push(total("Last 30 days", current));

  const missed = steps.missed;
  // Eight columns don't leave a phone room for their names, so there the
  // steps run down the page. Read once per render, like the scatter's names.
  const phone = window.innerWidth < 640;
  const money = { type: "number", ...tick, tickCount: 4, tickFormatter: (v: number) => fmtUsdTick(v / 100) } as const;
  const names = { type: "category", dataKey: "label", ...tick, interval: 0 } as const;

  return (
    <div className="space-y-2">
      <Key items={[{ label: "Added", color: COLORS.up }, { label: "Took away", color: COLORS.down }]} />
      <ChartContainer config={{}} className="aspect-auto h-72 w-full">
        <BarChart
          data={rows}
          layout={phone ? "vertical" : "horizontal"}
          margin={{ top: 20, right: phone ? 48 : 8, left: 0, bottom: 0 }}
          barCategoryGap="18%"
          aria-label={`Kickback from the previous 30 days to the last: ${rows.map((r) => `${r.label} ${r.text}`).join(", ")}`}
        >
          <CartesianGrid vertical={phone} horizontal={!phone} />
          {phone ? <XAxis {...money} /> : <XAxis {...names} tickMargin={8} />}
          {phone ? <YAxis {...names} width={104} /> : <YAxis {...money} width={52} />}
          <Tooltip isAnimationActive={false} cursor={cursor} content={<StepTip />} />
          <Bar dataKey="span" isAnimationActive={false}>
            {rows.map((r) => (
              <Cell key={r.label} fill={COLORS[r.tone]} />
            ))}
            <LabelList dataKey="text" position={phone ? "right" : "top"} offset={6} fill="var(--foreground)" className="font-mono" fontSize={12} />
          </Bar>
          {phone ? <ReferenceLine x={previous} stroke="var(--muted-foreground)" strokeDasharray="3 3" /> : <ReferenceLine y={previous} stroke="var(--muted-foreground)" strokeDasharray="3 3" />}
        </BarChart>
      </ChartContainer>
      <p className="text-sm text-muted-foreground">
        {steps.first.payers > 0 && (
          <>
            <Fig>{fmtNum(steps.first.payers)}</Fig> first-time payers brought <Fig>{fmtCents(steps.first.cents)}</Fig>
            {missed.payers > 0 ? "; " : "."}
          </>
        )}
        {missed.payers > 0 && (
          <>
            <Fig>{fmtNum(missed.payers)}</Fig> who missed an invoice took <Fig>{fmtCents(-missed.cents)}</Fig> away. Some of those return: a cheap month pays us nothing.
          </>
        )}
      </p>
      <Disclosure label="How this is counted">
        <p>
          Invoices matched to a template, by the time they were billed, over two rolling spans of 30 days up to the last sample. Earnings above counts
          whole UTC days and when Railway&apos;s total moved, so the figures differ a little.
        </p>
        <p>
          A payer is one deployer&apos;s run of invoices for one template. Billing months have 28 to 31 days, so an invoice can fall outside a 30-day span
          with nothing wrong; Billing dates holds those.
        </p>
      </Disclosure>
    </div>
  );
}

function StepTip({ active, payload }: { active?: boolean; payload?: readonly { payload?: Row }[] }) {
  const r = payload?.[0]?.payload;
  if (!active || !r) return null;
  return (
    <div className="max-w-56 border bg-popover px-2.5 py-1.5 text-xs">
      <div className="mb-1 font-medium">{r.label}</div>
      <div className="flex justify-between gap-4 text-muted-foreground">
        {r.payers == null ? "Total" : `${fmtNum(r.payers)} payer${r.payers === 1 ? "" : "s"}`}
        <span className="text-foreground tabular-nums">{r.payers == null ? fmtCents(r.cents) : signed(r.cents, fmtCents(Math.abs(r.cents)))}</span>
      </div>
      <div className="mt-1 text-muted-foreground">{r.what}</div>
    </div>
  );
}
