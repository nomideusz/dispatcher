package main

import (
	"context"
	"fmt"
	"log"
	"math"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"gorm.io/gorm"
)

// railwayCreditWithdrawalTypename is the union arm Railway uses for payouts
// taken as Railway credits instead of cash.
const railwayCreditWithdrawalTypename = "CreditWithdrawalInfo"

// payoutKindAccrual marks a kickback that went to the withdrawable balance
// instead of out as a credit payout (see loadAccruals). It is earned, not
// paid out: it feeds the per-template breakdown and payers, never the
// withdrawal totals, or a later cash withdrawal of it would count twice.
const payoutKindAccrual = "accrual"

const (
	// dayKeyLayout is both the daily bucket key and the wire format for a
	// point on the chart.
	dayKeyLayout = "2006-01-02"
	// defaultPayoutWindowDays matches the analytics chart's default range.
	defaultPayoutWindowDays = 30
	maxPayoutWindowDays     = 365
)

// windowDays reads ?days=N (1 to maxPayoutWindowDays, default 30). days=0 is
// all-time: every whole UTC day since the first template was published.
func windowDays(r *http.Request, db *gorm.DB, now time.Time) int {
	v, err := strconv.Atoi(r.URL.Query().Get("days"))
	switch {
	case err != nil:
		return defaultPayoutWindowDays
	case v == 0:
		first, err := scanTime(r.Context(), db, `SELECT COALESCE(MIN(published_at), MIN(sampled_at))
			FROM template_snapshots WHERE status = 'PUBLISHED'`)
		if err != nil || first == nil {
			return defaultPayoutWindowDays
		}
		day := 24 * time.Hour
		return int(now.UTC().Truncate(day).Sub(first.Truncate(day))/day) + 1
	case v >= 1 && v <= maxPayoutWindowDays:
		return v
	}
	return defaultPayoutWindowDays
}

// voidPayoutStatuses are the withdrawal states where no money actually moved.
// Everything else — COMPLETED, PENDING, and any state Railway adds later —
// counts toward the totals, so an unrecognized status never silently drops a
// payout out of the chart.
var voidPayoutStatuses = map[string]bool{
	"FAILED":    true,
	"CANCELLED": true,
	"CANCELED":  true,
	"REJECTED":  true,
}

func isVoidPayout(status string) bool { return voidPayoutStatuses[status] }

// payoutPoint is one day of the chart. Amounts are cumulative from the start
// of the selected window, so the line only ever climbs; Count is the running
// number of payouts behind it. Published is how many workspace templates
// existed as of that day, and Services is the services those templates
// define (see applyPublishedCounts).
type payoutPoint struct {
	Date         string `json:"date"` // YYYY-MM-DD
	CashCents    int64  `json:"cashCents"`
	CreditsCents int64  `json:"creditsCents"`
	Count        int    `json:"count"`
	Published    int    `json:"published"`
	Services     int    `json:"services"`
}

// payoutWindow summarizes the selected range against the range of equal length
// immediately before it, for a "+8.4% vs previous 30d" read.
type payoutWindow struct {
	Days          int      `json:"days"`
	TotalCents    int64    `json:"totalCents"`
	PreviousCents int64    `json:"previousCents"`
	ChangePct     *float64 `json:"changePct"`
	Count         int      `json:"count"`
}

// payoutTotals carries the lifetime figures the chart deliberately does not
// plot. The chart is scoped to the selected window; a cumulative line that
// also spanned all time would need a second y-scale, whose alignment is
// arbitrary and invents a trend.
type payoutTotals struct {
	LifetimeCents int64      `json:"lifetimeCents"`
	CashCents     int64      `json:"cashCents"`
	CreditsCents  int64      `json:"creditsCents"`
	PendingCents  int64      `json:"pendingCents"`
	PendingCount  int        `json:"pendingCount"`
	Count         int        `json:"count"`
	FirstPayoutAt *time.Time `json:"firstPayoutAt"`
	LastPayoutAt  *time.Time `json:"lastPayoutAt"`
}

// payoutTemplateTotal is one line of the per-template breakdown: how many
// credit payouts a template earned in the selected window, what they added up
// to, and how many deployers that looks like. Payouts still awaiting
// attribution group under "pending", ones the matcher gave up on under
// "unknown" (see attribute.go).
//
// Railway writes one kickback row per billed service, and a deployer's
// services are billed together: a single-service template pays out one row
// at a time, a four-service template four rows within a couple of seconds.
// A run of rows for one template closer together than payerBatchGap is
// therefore one deployer's invoice, and since Railway invoices each customer
// once per billing cycle, invoices in one cycle (payerCycleDays) ≈ paying
// deployers. That is why Payers is always measured over the trailing cycle,
// whatever range the chart shows: a 7-day range only sees the deployers whose
// billing date fell that week, a 90-day range sees each deployer three times.
// Two deployers invoiced in the same billing run would merge into one
// (undercount); a deployer charged more than once a cycle would split
// (overcount). Estimate, not census.
type payoutTemplateTotal struct {
	TemplateID   string `json:"templateId"`
	TemplateName string `json:"templateName"`
	// Count, Cents and Invoices cover the selected range; InvoicesPrevious
	// the range of equal length before it.
	Count            int   `json:"count"`
	Cents            int64 `json:"cents"`
	Invoices         int   `json:"invoices"`
	InvoicesPrevious int   `json:"invoicesPrevious"`
	// First invoices only, counting just the service rows inside the window.
	FirstInvoiceCents int64 `json:"firstInvoiceCents"`
	// Payers is the invoice count over the trailing payerCycleDays,
	// PayersPrevious over the cycle before that, and PayerCents what the
	// trailing cycle's invoices added up to — so PayerCents/Payers is what one
	// paying deployer is worth per cycle.
	Payers         int   `json:"payers"`
	PayersPrevious int   `json:"payersPrevious"`
	PayerCents     int64 `json:"payerCents"`
	// New, Returning, Skipped and Lapsed count payer chains (see
	// chainPayers) as of now: new = one invoice so far, returning = paid
	// again, skipped = the latest due invoice never came, lapsed = two in a
	// row never came, the second due within the trailing cycle.
	New       int `json:"new"`
	Returning int `json:"returning"`
	Skipped   int `json:"skipped"`
	Lapsed    int `json:"lapsed"`
	// LifetimeCents is the template's all-time payout from the latest
	// snapshot. It is what lists a template whose earnings all predate
	// tracking, and it keeps the breakdown honest against the "before
	// tracking" line.
	LifetimeCents int64 `json:"lifetimeCents"`
}

// payerChain is one deployer's run of invoices for one template, linked by
// billing rhythm: Railway invoices a customer on a fixed cadence at a fixed
// time of day, so two invoices of the same template exactly one calendar month
// or thirty days apart, within payerCycleTolerance, are the same deployer
// (observed: Jul 25 00:08 → Aug 25 00:07, Aug 2 15:13 → Sep 2 15:14, and a
// 30-day pair 13 minutes off, while unrelated invoices were hours off). One
// missed cycle doesn't end the chain: Railway charges a customer only for
// usage past what the plan includes ($5 Hobby, $20 Pro), so a cheap month
// seems to pay us nothing while the project runs on (its docs don't say so
// outright, but payers whose kickback was under 20 cents paid the next month
// 31% of the time, the rest 60-70%). Two in a row do; paying again later
// starts a new one.
type payerChain struct {
	// Name is a stable pseudonym derived from the template and first invoice
	// (see payerName); Rank orders every chain by TotalCents, 1 = biggest.
	Name         string     `json:"name"`
	Rank         int        `json:"rank"`
	TemplateID   string     `json:"templateId"`
	TemplateName string     `json:"templateName"`
	FirstAt      time.Time  `json:"firstAt"`
	SecondAt     *time.Time `json:"secondAt"` // first return, even if a later cycle was missed
	LastAt       time.Time  `json:"lastAt"`
	NextDueAt    time.Time  `json:"nextDueAt"`
	Invoices     int        `json:"invoices"`
	TotalCents   int64      `json:"totalCents"`
	LastCents    int64      `json:"lastCents"`
	// Completed invoices, oldest first. Skipped cycles have no entry.
	InvoiceCents []int64 `json:"invoiceCents"`
	// InvoiceAt is when each of those was billed, in the same order.
	InvoiceAt []time.Time `json:"invoiceAt"`
	// Gaps lists the skipped cycles the payer came back from, each as how
	// many invoices were paid before it.
	Gaps []int `json:"gaps"`
	// Status is "new" (one invoice, next not yet due), "returning" (paid
	// more than once, next not yet due), "skipped" (the last due invoice
	// never came, allowing payerLapseGrace; NextDueAt is then the one after)
	// or "lapsed" (neither did that one).
	Status string `json:"status"`
	// firstEarliest and lastEarliest are those invoices' Earliest (see
	// invoice).
	firstEarliest, lastEarliest time.Time
}

const (
	payerCycleTolerance = 20 * time.Minute
	// totalPayoutLag bounds how long after Railway bills a kickback the
	// template's totalPayout moves: 12 min to 8 h 10 min for every credit
	// payout, Aug–Sep 2026. A rise between two snapshots was billed after
	// the earlier one less this lag.
	totalPayoutLag = 9 * time.Hour
	// payerLapseGrace is how long after NextDueAt a missing invoice still
	// counts as "not yet due". Railway bills on a fixed cadence at a fixed
	// time of day (observed pairs land within minutes), and the collector
	// mirrors hourly, so an invoice a day past due isn't coming this cycle.
	payerLapseGrace = 24 * time.Hour
	// payerReturnQuiet is how far either side of a return after a skipped
	// cycle must hold no other new payer of the template (see joinSkipped).
	payerReturnQuiet = 48 * time.Hour
)

// invoice is one deployer's batch of service rows for one template.
type invoice struct {
	Start       time.Time
	Cents       int64
	WindowCents int64
	// Earliest is the earliest the billing can have happened: Start for
	// ledger rows, which carry the exact time, and for an accrual the
	// snapshot before it less totalPayoutLag (Start is then the snapshot
	// that saw it).
	Earliest time.Time
}

// templateLifetime is one template's all-time payout as of the latest
// snapshot, keyed by template id when passed to buildPayoutHistory.
type templateLifetime struct {
	TemplateID  string
	Name        string
	TotalPayout float64
}

// payerCycleDays is Railway's billing cycle: each customer is invoiced once
// per month, so one cycle of invoices counts each paying deployer once.
const payerCycleDays = 30

// payerBatchGap separates one deployer's invoice rows from the next
// invoice. Rows of one invoice land ~1s apart; distinct invoices for the same
// template have been hours apart.
const payerBatchGap = 5 * time.Minute

type payoutHistoryResponse struct {
	Points []payoutPoint `json:"points"`
	Window payoutWindow  `json:"window"`
	Totals payoutTotals  `json:"totals"`
	// Payouts is every row in the selected window, newest first, and TotalRows
	// how many exist in all — so the table can say what lies outside the window.
	Payouts   []Payout `json:"payouts"`
	TotalRows int      `json:"totalRows"`
	// ByTemplate breaks the window's credit payouts down per template, largest
	// earner first.
	ByTemplate []payoutTemplateTotal `json:"byTemplate"`
	// Payers lists every payer chain (see payerChain) in rank order, biggest
	// lifetime total first.
	Payers []payerChain `json:"payers"`
}

func loadPayoutRows(ctx context.Context, db *gorm.DB) ([]Payout, error) {
	payouts := []Payout{}
	err := db.WithContext(ctx).Raw(`
		SELECT id, created_at, amount_cents, status, kind, destination, template_id, template_name
		FROM payouts
		ORDER BY created_at DESC`).Scan(&payouts).Error
	if err != nil {
		return nil, err
	}
	accruals, err := loadAccruals(ctx, db)
	return append(payouts, accruals...), err
}

// handlePayoutHistory reads the mirrored Railway history from DuckDB.
// ?days=N bounds the chart window.
func handlePayoutHistory(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		days := windowDays(r, db, time.Now())
		payouts, err := loadPayoutRows(r.Context(), db)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		lifetime := []templateLifetime{}
		err = db.WithContext(r.Context()).Raw(`
			SELECT template_id, name, total_payout
			FROM template_snapshots
			WHERE sampled_at = (SELECT MAX(sampled_at) FROM template_snapshots) AND total_payout > 0`).Scan(&lifetime).Error
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		now := time.Now().UTC()
		hist := buildPayoutHistory(payouts, lifetime, days, now)
		publishes, err := loadTemplatePublishes(r.Context(), db)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		applyPublishedCounts(hist.Points, publishes)
		writeJSON(w, http.StatusOK, hist)
	}
}

// buildPayoutHistory turns the stored payouts into the windowed cumulative
// series, the window/previous-window comparison, lifetime totals, the recent
// rows the table shows and the per-template breakdown of the window. lifetime
// (all-time payout per template from the latest snapshot) adds the templates
// whose earnings predate the payouts on file.
func buildPayoutHistory(payouts []Payout, lifetime []templateLifetime, days int, now time.Time) payoutHistoryResponse {
	resp := payoutHistoryResponse{
		Points:     []payoutPoint{},
		Payouts:    []Payout{},
		ByTemplate: []payoutTemplateTotal{},
		Payers:     []payerChain{},
		Window:     payoutWindow{Days: days},
		TotalRows:  len(payouts),
	}

	// The window is the last N whole UTC days including today, so the axis
	// lines up with the daily buckets rather than a ragged clock time.
	today := now.UTC().Truncate(24 * time.Hour)
	windowStart := today.AddDate(0, 0, -(days - 1))
	previousStart := windowStart.AddDate(0, 0, -days)

	// Newest first for the table, which lists the whole window: the range
	// picker scopes the chart, so it scopes the rows too. The SQL already
	// orders this way, but the pure function must not depend on its caller.
	sorted := slices.Clone(payouts)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].CreatedAt.After(sorted[j].CreatedAt) })
	for _, p := range sorted {
		if p.CreatedAt.UTC().Before(windowStart) {
			continue
		}
		p.CreatedAt = p.CreatedAt.UTC()
		resp.Payouts = append(resp.Payouts, p)
	}

	perDayCash := map[string]int64{}
	perDayCredits := map[string]int64{}
	perDayCount := map[string]int{}
	byTemplate := map[string]*payoutTemplateTotal{}
	invoices := map[string][]invoice{} // per template key, newest first; Start = earliest row of the batch
	cycleStart := today.AddDate(0, 0, -(payerCycleDays - 1))
	previousCycleStart := cycleStart.AddDate(0, 0, -payerCycleDays)
	lastCreditAt := map[string]time.Time{} // per template key, for batch detection
	templateKey := func(p Payout) (key, name string) {
		key, name = p.TemplateID, p.TemplateName
		if key == "" {
			return "pending", "pending"
		}
		if name == "" {
			name = key
		}
		return key, name
	}
	// newInvoice reports whether this row starts a new batch for its
	// template. Rows arrive newest first, so a gap is measured backwards.
	newInvoice := func(key string, at time.Time) bool {
		last, seen := lastCreditAt[key]
		lastCreditAt[key] = at
		return !seen || last.Sub(at) > payerBatchGap
	}

	for _, p := range sorted {
		at := p.CreatedAt.UTC()
		if isVoidPayout(p.Status) {
			continue
		}
		credits := p.Kind == "credits"
		accrual := p.Kind == payoutKindAccrual
		earliest := at
		if accrual {
			earliest = p.billedAfter
		}

		// Accruals are earned, not withdrawn: they stay out of the
		// withdrawal totals and chart.
		if !accrual {
			resp.Totals.Count++
			resp.Totals.LifetimeCents += p.AmountCents
			if credits {
				resp.Totals.CreditsCents += p.AmountCents
			} else {
				resp.Totals.CashCents += p.AmountCents
			}
			if p.Status == "PENDING" {
				resp.Totals.PendingCount++
				resp.Totals.PendingCents += p.AmountCents
			}
			if resp.Totals.LastPayoutAt == nil || at.After(*resp.Totals.LastPayoutAt) {
				resp.Totals.LastPayoutAt = &at
			}
			if resp.Totals.FirstPayoutAt == nil || at.Before(*resp.Totals.FirstPayoutAt) {
				resp.Totals.FirstPayoutAt = &at
			}

			switch {
			case !at.Before(windowStart):
				key := at.Format(dayKeyLayout)
				perDayCount[key]++
				if credits {
					perDayCredits[key] += p.AmountCents
				} else {
					perDayCash[key] += p.AmountCents
				}
				resp.Window.TotalCents += p.AmountCents
				resp.Window.Count++
			case !at.Before(previousStart):
				resp.Window.PreviousCents += p.AmountCents
			}
		}

		// Credit payouts and accruals are both a template's kickbacks; cash
		// withdraws what they already added up to.
		if p.Kind == "cash" {
			continue
		}
		// Batches are detected over the whole history so an invoice straddling
		// a window edge is still one invoice; the counters then pick windows.
		key, name := templateKey(p)
		if byTemplate[key] == nil {
			byTemplate[key] = &payoutTemplateTotal{TemplateID: key, TemplateName: name}
		}
		t := byTemplate[key]
		isNew := newInvoice(key, at)
		if isNew {
			invoices[key] = append(invoices[key], invoice{Start: at, Cents: p.AmountCents, Earliest: earliest})
		} else {
			last := &invoices[key][len(invoices[key])-1]
			last.Start, last.Cents = at, last.Cents+p.AmountCents
			if earliest.Before(last.Earliest) {
				last.Earliest = earliest
			}
		}
		switch {
		case !at.Before(windowStart):
			t.Count++
			t.Cents += p.AmountCents
			invoices[key][len(invoices[key])-1].WindowCents += p.AmountCents
			if isNew {
				t.Invoices++
			}
		case !at.Before(previousStart):
			if isNew {
				t.InvoicesPrevious++
			}
		}
		switch {
		case !at.Before(cycleStart):
			t.PayerCents += p.AmountCents
			if isNew {
				t.Payers++
			}
		case !at.Before(previousCycleStart):
			if isNew {
				t.PayersPrevious++
			}
		}
	}

	if resp.Window.PreviousCents > 0 {
		pct := float64(resp.Window.TotalCents-resp.Window.PreviousCents) / float64(resp.Window.PreviousCents) * 100
		resp.Window.ChangePct = &pct
	}
	for key, t := range byTemplate {
		chains := chainPayers(key, t.TemplateName, invoices[key], now)
		// Classify after joining skips. A payer who came back after a missed
		// month contributes a repeat invoice, even if it starts a new run.
		first := make(map[time.Time]bool, len(chains))
		for _, c := range chains {
			first[c.FirstAt] = true
			switch c.Status {
			case "new":
				t.New++
			case "returning":
				t.Returning++
			case "skipped":
				t.Skipped++
			case "lapsed":
				if !c.NextDueAt.Before(cycleStart) {
					t.Lapsed++
				}
			}
		}
		for _, inv := range invoices[key] {
			if first[inv.Start] {
				t.FirstInvoiceCents += inv.WindowCents
			}
		}
		resp.Payers = append(resp.Payers, chains...)
	}
	sort.Slice(resp.Payers, func(i, j int) bool {
		a, b := resp.Payers[i], resp.Payers[j]
		if a.TotalCents != b.TotalCents {
			return a.TotalCents > b.TotalCents
		}
		return a.FirstAt.Before(b.FirstAt)
	})
	for i := range resp.Payers {
		resp.Payers[i].Rank = i + 1
	}
	for _, l := range lifetime {
		if byTemplate[l.TemplateID] == nil {
			byTemplate[l.TemplateID] = &payoutTemplateTotal{TemplateID: l.TemplateID, TemplateName: l.Name}
		}
		byTemplate[l.TemplateID].LifetimeCents = int64(math.Round(l.TotalPayout * 100))
	}
	for _, t := range byTemplate {
		if t.Count > 0 || t.InvoicesPrevious > 0 || t.Payers > 0 || t.PayersPrevious > 0 || t.LifetimeCents > 0 {
			resp.ByTemplate = append(resp.ByTemplate, *t)
		}
	}
	sort.Slice(resp.ByTemplate, func(i, j int) bool {
		a, b := resp.ByTemplate[i], resp.ByTemplate[j]
		if a.Cents != b.Cents {
			return a.Cents > b.Cents
		}
		if a.LifetimeCents != b.LifetimeCents {
			return a.LifetimeCents > b.LifetimeCents
		}
		return a.TemplateName < b.TemplateName
	})

	// Walk every day in the window, including the empty ones, accumulating as
	// we go: a cumulative line must not jump over a payout-free stretch.
	var cash, credits int64
	var count int
	for d := windowStart; !d.After(today); d = d.AddDate(0, 0, 1) {
		key := d.Format(dayKeyLayout)
		cash += perDayCash[key]
		credits += perDayCredits[key]
		count += perDayCount[key]
		resp.Points = append(resp.Points, payoutPoint{
			Date: key, CashCents: cash, CreditsCents: credits, Count: count,
		})
	}
	return resp
}

// loadAccruals reads the kickbacks that went to the withdrawable balance
// instead of out as credit payouts. Railway writes no ledger row for those
// (it stopped when payouts switched to cash on 2026-09-11), so they come off
// the snapshots: each rise in a template's totalPayout with no credit payout
// in its billing window is one accrual, stamped with the snapshot that saw
// it. The window opens totalPayoutLag before the previous snapshot.
func loadAccruals(ctx context.Context, db *gorm.DB) ([]Payout, error) {
	rows := []struct {
		TemplateID string
		Name       string
		SampledAt  time.Time
		PreviousAt time.Time
		Cents      int64
	}{}
	err := db.WithContext(ctx).Raw(`
		WITH deltas AS (
			SELECT template_id, name, sampled_at,
			       LAG(sampled_at) OVER w AS previous_at,
			       CAST(ROUND((total_payout - LAG(total_payout) OVER w) * 100) AS BIGINT) AS cents
			FROM template_snapshots
			WINDOW w AS (PARTITION BY template_id ORDER BY sampled_at)
		)
		SELECT template_id, name, sampled_at, previous_at, cents FROM deltas d
		WHERE cents > 0 AND NOT EXISTS (
			SELECT 1 FROM payouts p
			WHERE p.kind = 'credits' AND p.created_at > d.previous_at - to_seconds(?) AND p.created_at <= d.sampled_at)`,
		totalPayoutLag.Seconds()).Scan(&rows).Error
	accruals := make([]Payout, 0, len(rows))
	for _, r := range rows {
		at := r.SampledAt.UTC()
		accruals = append(accruals, Payout{
			ID:           "accrual:" + r.TemplateID + ":" + at.Format(time.RFC3339),
			CreatedAt:    at,
			AmountCents:  r.Cents,
			Status:       "COMPLETED",
			Kind:         payoutKindAccrual,
			Destination:  "Available balance",
			TemplateID:   r.TemplateID,
			TemplateName: r.Name,
			billedAfter:  r.PreviousAt.UTC().Add(-totalPayoutLag),
		})
	}
	return accruals, err
}

// templatePublish is when a workspace template first existed as a published
// catalog item. Railway's Template type exposes createdAt, not publishedAt;
// we store that as PublishedAt, and fall back to the first snapshot that
// saw the template published for rows collected before the field existed.
// RetiredAt is the last sample that saw it published, set once a later run
// no longer does (unpublished or deleted), so the catalog stops counting it.
type templatePublish struct {
	TemplateID  string
	PublishedAt time.Time
	RetiredAt   *time.Time
	Services    int64
}

func loadTemplatePublishes(ctx context.Context, db *gorm.DB) ([]templatePublish, error) {
	var rows []templatePublish
	err := db.WithContext(ctx).Raw(`
		SELECT template_id,
		       COALESCE(MIN(published_at), MIN(sampled_at)) AS published_at,
		       NULLIF(MAX(sampled_at), (SELECT MAX(sampled_at) FROM template_snapshots)) AS retired_at,
		       MAX(services) AS services
		FROM template_snapshots
		WHERE status = 'PUBLISHED'
		GROUP BY template_id`).Scan(&rows).Error
	return rows, err
}

func catalogAsOf(publishes []templatePublish, at time.Time) (published, services int) {
	for _, p := range publishes {
		if !p.PublishedAt.After(at) && (p.RetiredAt == nil || !at.After(*p.RetiredAt)) {
			published++
			services += int(p.Services)
		}
	}
	return
}

// applyPublishedCounts writes catalog size onto each chart day: how many
// templates were published by then, and how many services those templates
// define. Services uses the latest known count from publish day onward.
func applyPublishedCounts(points []payoutPoint, publishes []templatePublish) {
	for i := range points {
		day, err := time.Parse(dayKeyLayout, points[i].Date)
		if err != nil {
			continue
		}
		points[i].Published, points[i].Services = catalogAsOf(publishes, day.Add(24*time.Hour-time.Nanosecond))
	}
}

func applyPublishedCountsToSeries(points []payoutSeriesPoint, publishes []templatePublish) {
	for i := range points {
		points[i].Published, points[i].Services = catalogAsOf(publishes, points[i].SampledAt)
	}
}

// onCycle reports whether `next` can fall `cycles` billing cycles after
// `prev`: exactly that many calendar months or thirty days later, within
// payerCycleTolerance. An accrual only bounds its billing time to a window
// (see invoice), so the cycle is checked across windows.
func onCycle(prev, next invoice, cycles int) bool {
	for _, cycle := range []func(time.Time) time.Time{
		func(t time.Time) time.Time { return t.AddDate(0, cycles, 0) },
		func(t time.Time) time.Time { return t.AddDate(0, 0, cycles*payerCycleDays) },
	} {
		dueFrom, dueTo := cycle(prev.Earliest).Add(-payerCycleTolerance), cycle(prev.Start).Add(payerCycleTolerance)
		if next.Start.After(dueFrom) && next.Earliest.Before(dueTo) {
			return true
		}
	}
	return false
}

// chainPayers links a template's invoices into payer chains (see payerChain)
// and grades each chain as of now. invs may be in any order.
func chainPayers(templateID, name string, invs []invoice, now time.Time) []payerChain {
	sorted := append([]invoice(nil), invs...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].Start.Before(sorted[j].Start) })
	chains := []*payerChain{}
	for _, inv := range sorted {
		var best *payerChain
		if inv.Earliest.IsZero() {
			inv.Earliest = inv.Start
		}
		for _, c := range chains {
			if onCycle(invoice{Start: c.LastAt, Earliest: c.lastEarliest}, inv, 1) && (best == nil || c.LastAt.After(best.LastAt)) {
				best = c
			}
		}
		if best == nil {
			chains = append(chains, &payerChain{TemplateID: templateID, TemplateName: name, FirstAt: inv.Start, LastAt: inv.Start, Invoices: 1, InvoiceCents: []int64{inv.Cents}, InvoiceAt: []time.Time{inv.Start}, TotalCents: inv.Cents, LastCents: inv.Cents, Gaps: []int{}, firstEarliest: inv.Earliest, lastEarliest: inv.Earliest})
			continue
		}
		if best.Invoices == 1 {
			best.SecondAt = &inv.Start
		}
		best.InvoiceCents = append(best.InvoiceCents, inv.Cents)
		best.InvoiceAt = append(best.InvoiceAt, inv.Start)
		best.LastAt, best.Invoices, best.TotalCents, best.LastCents, best.lastEarliest = inv.Start, best.Invoices+1, best.TotalCents+inv.Cents, inv.Cents, inv.Earliest
	}
	chains = joinSkipped(chains)
	out := make([]payerChain, 0, len(chains))
	for _, c := range chains {
		c.Name = payerName(templateID, c.FirstAt)
		c.NextDueAt = c.LastAt.AddDate(0, 1, 0)
		missed := now.After(c.NextDueAt.Add(payerLapseGrace))
		if missed {
			c.NextDueAt = c.LastAt.AddDate(0, 2, 0)
		}
		switch {
		case missed && now.After(c.NextDueAt.Add(payerLapseGrace)):
			c.Status = "lapsed"
		case missed:
			c.Status = "skipped"
		case c.Invoices > 1:
			c.Status = "returning"
		default:
			c.Status = "new"
		}
		out = append(out, *c)
	}
	return out
}

// joinSkipped joins a chain that missed one invoice to the one that starts
// where its next would have fallen, two cycles after its last. Accruals only
// bound their billing time to some ten hours, so on a busy template an
// unrelated new payer often lands there: the join needs that new payer to be
// the only one within payerReturnQuiet. On 2026-12-14 that matched 8 of the 40
// chains old enough, where shifted dates matched 3; two skipped cycles matched
// no more than chance, so those stay lapsed. chains are in order of FirstAt.
func joinSkipped(chains []*payerChain) []*payerChain {
	starts := make([]invoice, len(chains))
	for i, c := range chains {
		starts[i] = invoice{Start: c.FirstAt, Earliest: c.firstEarliest}
	}
	out := []*payerChain{}
	for i, c := range chains {
		var best *payerChain
		for _, o := range out {
			if onCycle(invoice{Start: o.LastAt, Earliest: o.lastEarliest}, starts[i], 2) && (best == nil || o.LastAt.After(best.LastAt)) {
				best = o
			}
		}
		for j, s := range starts {
			if j != i && s.Start.Sub(c.FirstAt).Abs() <= payerReturnQuiet {
				best = nil
			}
		}
		if best == nil {
			out = append(out, c)
			continue
		}
		// c's own gaps are still empty: it is joined before anything joins it.
		best.Gaps = append(best.Gaps, best.Invoices)
		if best.Invoices == 1 {
			best.SecondAt = &c.FirstAt
		}
		best.InvoiceCents = append(best.InvoiceCents, c.InvoiceCents...)
		best.InvoiceAt = append(best.InvoiceAt, c.InvoiceAt...)
		best.Invoices += c.Invoices
		best.TotalCents += c.TotalCents
		best.LastAt, best.LastCents, best.lastEarliest = c.LastAt, c.LastCents, c.lastEarliest
	}
	return out
}

// payoutRowID is the primary key a Railway record is stored under. Cash
// withdrawals have their own id; credit payouts expose none, so they get a
// deterministic key from the only fields they do carry — re-syncing the same
// credit then updates its row instead of inserting a duplicate.
func payoutRowID(rec payoutRecord) string {
	if rec.ID != "" {
		return rec.ID
	}
	return fmt.Sprintf("credit:%s:%d", rec.CreatedAt.UTC().Format(time.RFC3339Nano), rec.Amount)
}

// payoutFromRecord maps a Railway history entry onto the stored row.
func payoutFromRecord(rec payoutRecord, syncedAt time.Time) Payout {
	credits := rec.Typename == railwayCreditWithdrawalTypename
	// Credit payouts carry no status field; they are settled the moment they
	// exist, so normalize them onto the cash vocabulary.
	status := rec.Status
	if status == "" {
		status = "COMPLETED"
	}
	kind := "cash"
	if credits {
		kind = "credits"
	}
	return Payout{
		ID:          payoutRowID(rec),
		CreatedAt:   rec.CreatedAt.UTC(),
		AmountCents: rec.Amount,
		Status:      status,
		Kind:        kind,
		Destination: payoutDestination(rec, credits),
		AccountID:   rec.Account.ID,
		SyncedAt:    syncedAt,
	}
}

// payoutDestination labels where a payout landed: the last four of the bank
// account or card behind the Stripe Connect destination, falling back to the
// platform name when Railway exposes neither.
func payoutDestination(rec payoutRecord, credits bool) string {
	if credits {
		return "Railway credits"
	}
	switch {
	case rec.Account.StripeConnect.BankLast4 != "":
		return "Bank ••" + rec.Account.StripeConnect.BankLast4
	case rec.Account.StripeConnect.CardLast4 != "":
		return "Card ••" + rec.Account.StripeConnect.CardLast4
	case rec.Account.Platform != "":
		// STRIPE_CONNECT reads as "Stripe connect" — sentence case, like the
		// rest of the UI.
		label := strings.ToLower(strings.ReplaceAll(rec.Account.Platform, "_", " "))
		return strings.ToUpper(label[:1]) + label[1:]
	}
	return "Unknown account"
}

// diffPayouts splits freshly fetched rows into the ones missing locally and
// the ones whose mutable fields moved (a PENDING withdrawal settling, mainly).
// Rows that are byte-identical are left alone so a sync of unchanged history
// writes nothing.
func diffPayouts(fetched []Payout, existing map[string]Payout) (inserts, updates []Payout) {
	for _, p := range fetched {
		prev, ok := existing[p.ID]
		if !ok {
			inserts = append(inserts, p)
			continue
		}
		if prev.Status != p.Status || prev.AmountCents != p.AmountCents || prev.Destination != p.Destination {
			updates = append(updates, p)
		}
	}
	return inserts, updates
}

// syncPayouts mirrors Railway's payout history into DuckDB. It is an upsert
// rather than a replace: a truncated page walk must never delete history it
// simply did not read this time.
func syncPayouts(ctx context.Context, db *gorm.DB) (inserted, updated int, err error) {
	token, customerID, err := workspaceCustomer(ctx, db)
	if err != nil {
		return 0, 0, err
	}
	records, truncated, err := getPayoutHistory(ctx, token, customerID)
	if err != nil {
		return 0, 0, err
	}
	if truncated {
		log.Printf("payout sync: history longer than the page walk, oldest payouts not read")
	}

	syncedAt := time.Now().UTC()
	fetched := make([]Payout, 0, len(records))
	for _, rec := range records {
		fetched = append(fetched, payoutFromRecord(rec, syncedAt))
	}

	stored := []Payout{}
	if err := db.WithContext(ctx).Raw(
		`SELECT id, created_at, amount_cents, status, kind, destination FROM payouts`).
		Scan(&stored).Error; err != nil {
		return 0, 0, err
	}
	existing := make(map[string]Payout, len(stored))
	for _, p := range stored {
		existing[p.ID] = p
	}

	inserts, updates := diffPayouts(fetched, existing)
	if len(inserts) > 0 {
		if err := gorm.G[Payout](db).CreateInBatches(ctx, &inserts, 100); err != nil {
			return 0, 0, err
		}
	}
	for _, p := range updates {
		if _, err := gorm.G[Payout](db).Where("id = ?", p.ID).Updates(ctx, Payout{
			Status: p.Status, AmountCents: p.AmountCents, Destination: p.Destination, SyncedAt: syncedAt,
		}); err != nil {
			return len(inserts), 0, err
		}
	}
	return len(inserts), len(updates), nil
}
