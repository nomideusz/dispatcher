import { queryOptions } from "@tanstack/react-query";
import { api } from "~/lib/api";

/** One withdrawal, mirrored from Railway into Dispatcher's database by the
 * collector. Credit payouts have no Railway id and are always reported as
 * COMPLETED — they settle the moment they exist. An "accrual" is a kickback
 * that went to the withdrawable balance instead (payouts set to cash): read
 * off the template snapshots, earned but not paid out. */
export interface Payout {
  id: string;
  createdAt: string;
  amountCents: number;
  status: string;
  kind: "cash" | "credits" | "accrual";
  /** "Bank ••8149" / "Card ••4242" / "Railway credits" / "Available balance". */
  destination: string;
  /** Template that earned this credit payout or accrual, from snapshot deltas.
   * Empty while the match is pending, "unknown" if it never resolved,
   * "untracked" if the payout predates the first snapshot. */
  templateId: string;
  templateName: string;
}

/** One day of the chart. Amounts are cumulative from the start of the selected
 * window, and count is the running number of payouts behind them.
 * published is how many templates existed by that day; services is the
 * services those templates define. */
export interface PayoutPoint {
  date: string; // YYYY-MM-DD
  cashCents: number;
  creditsCents: number;
  count: number;
  published: number;
  services: number;
}

/** The selected range against the range of equal length before it. */
export interface PayoutWindow {
  days: number;
  totalCents: number;
  previousCents: number;
  changePct: number | null;
  count: number;
}

export interface PayoutTotals {
  lifetimeCents: number;
  cashCents: number;
  creditsCents: number;
  pendingCents: number;
  pendingCount: number;
  count: number;
  firstPayoutAt: string | null;
  lastPayoutAt: string | null;
}

/** One template's share of the window's kickbacks: credit payouts and
 * accruals. Payouts still
 * awaiting attribution group under templateId "pending", ones the matcher
 * gave up on under "unknown", ones older than the first snapshot under
 * "untracked". */
export const PSEUDO_TEMPLATE_IDS = new Set(["pending", "unknown", "untracked"]);

export interface PayoutTemplateTotal {
  templateId: string;
  templateName: string;
  /** Rows, amount and invoices (batches of service rows) in the selected
   * range; invoicesPrevious for the range of equal length before it. */
  count: number;
  cents: number;
  invoices: number;
  invoicesPrevious: number;
  /** Service rows from first invoices within this range, in cents. */
  firstInvoiceCents: number;
  /** Estimated paying deployers: invoices over the trailing 30-day billing
   * cycle regardless of the selected range, the cycle before it, and what the
   * trailing cycle's invoices added up to. */
  payers: number;
  payersPrevious: number;
  payerCents: number;
  /** Payer chains as of now: one invoice so far / paid again / the latest
   * due invoice never came / two in a row never came, the second within the
   * trailing cycle. */
  new: number;
  returning: number;
  skipped: number;
  lapsed: number;
  /** All-time payout from the latest snapshot; lists templates whose
   * earnings predate tracking. */
  lifetimeCents: number;
}

/** One deployer's run of invoices for one template, linked by billing
 * rhythm: invoices exactly a calendar month or 30 days apart, within
 * minutes, are the same deployer. One skipped cycle doesn't end the run: a
 * month within the plan's included usage seems to pay us nothing. */
export interface PayerChain {
  /** Stable pseudonym derived from template + first invoice. */
  name: string;
  /** 1 = biggest total across all payers. */
  rank: number;
  templateId: string;
  templateName: string;
  firstAt: string;
  secondAt: string | null;
  lastAt: string;
  /** The next invoice due; for a skipped payer the one after the missed
   * one, for a lapsed payer the second one missed. */
  nextDueAt: string;
  invoices: number;
  /** Skipped cycles the payer came back from, each as how many invoices were
   * paid before it. */
  gaps: number[];
  totalCents: number;
  lastCents: number;
  /** Oldest first, without entries for missed cycles. */
  invoiceCents: number[];
  /** When each of those was billed, in the same order. */
  invoiceAt: string[];
  status: "new" | "returning" | "skipped" | "lapsed";
}

export interface PayoutHistory {
  points: PayoutPoint[];
  window: PayoutWindow;
  totals: PayoutTotals;
  /** Every row inside the selected window; totalRows is how many exist in all. */
  payouts: Payout[];
  totalRows: number;
  /** The window's kickbacks per template, largest earner first. */
  byTemplate: PayoutTemplateTotal[];
  /** Every payer chain in rank order, biggest lifetime total first. */
  payers: PayerChain[];
}

/** Served from Dispatcher's own database — the collector mirrors Railway's
 * paginated history on every refresh and after each withdrawal, so the
 * dashboard never waits on Railway to paint. */
export const payoutHistoryQuery = (days: number) =>
  queryOptions({
    queryKey: ["payouts", "history", days],
    queryFn: ({ signal }) =>
      api
        .get("payouts", { searchParams: { days }, signal })
        .json<PayoutHistory>(),
    placeholderData: (previous) => previous,
  });
