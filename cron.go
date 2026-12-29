package main

import (
	"context"
	"fmt"
	"log"
	"sync"
	"time"

	"github.com/robfig/cron/v3"
	"gorm.io/gorm"
)

// Railway refreshes template stats on the hour, so collect a few minutes
// after it, and send the weekly summary once that hour's snapshot is in.
const (
	templateSnapshotSpec = "7 * * * *"
	weeklySummarySpec    = "10 9 * * MON"
)

// defaultAutoWithdrawSpec runs the payout job once a day at 08:00 UTC. ACH
// batches clear on US business mornings, so submitting in the early US morning
// (~03:00–04:00 ET) queues the request before that day's window rather than
// missing the cutoff — while still leaving the workspace token time to refresh.
// Users can override it per-workspace via the settings API.
const defaultAutoWithdrawSpec = "0 8 * * *"

// autoWithdrawEntry tracks the live cron registration of the payout job so a
// settings change can swap the schedule without restarting the process.
var autoWithdrawEntry struct {
	sync.Mutex
	c  *cron.Cron
	id cron.EntryID
}

// scheduleAutoWithdraw (re)registers the auto-withdraw job under the given
// cron spec, replacing the previous registration. The spec is parsed with the
// same standard parser the API validates against, so an error here means the
// stored value predates validation.
func scheduleAutoWithdraw(db *gorm.DB, spec string) error {
	schedule, err := cron.ParseStandard(spec)
	if err != nil {
		return err
	}
	autoWithdrawEntry.Lock()
	defer autoWithdrawEntry.Unlock()
	if autoWithdrawEntry.id != 0 {
		autoWithdrawEntry.c.Remove(autoWithdrawEntry.id)
	}
	autoWithdrawEntry.id = autoWithdrawEntry.c.Schedule(schedule, cron.FuncJob(func() { runAutoWithdraw(db) }))
	return nil
}

// startCrons schedules the jobs and starts the first collection. warm runs after
// that, not beside it: both read the whole snapshot history, and together they
// need twice the memory.
func startCrons(db *gorm.DB, warm func()) *cron.Cron {
	// Fixed to UTC so withdrawal schedules fire at a predictable wall-clock
	// time regardless of the host's timezone.
	c := cron.New(
		cron.WithLocation(time.UTC),
		cron.WithChain(cron.SkipIfStillRunning(cron.DefaultLogger)),
	)
	if _, err := c.AddFunc(templateSnapshotSpec, func() { runTemplateSnapshots(db) }); err != nil {
		log.Fatalf("schedule template snapshots: %v", err)
	}
	if _, err := c.AddFunc(weeklySummarySpec, func() { runWeeklySummary(db) }); err != nil {
		log.Fatalf("schedule weekly summary: %v", err)
	}
	if _, err := c.AddFunc(upgradeCheckSpec, func() { runUpgradeCheck(db) }); err != nil {
		log.Fatalf("schedule upgrade check: %v", err)
	}
	if _, err := c.AddFunc(linkCheckSpec, func() { runLinkCheck(db) }); err != nil {
		log.Fatalf("schedule link check: %v", err)
	}
	if _, err := c.AddFunc(marketFetchSpec, func() { runMarketFetch(db) }); err != nil {
		log.Fatalf("schedule market fetch: %v", err)
	}
	if _, err := c.AddFunc(searchFetchSpec, func() { runSearchFetch(db) }); err != nil {
		log.Fatalf("schedule search fetch: %v", err)
	}
	autoWithdrawEntry.c = c

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	s, err := loadAutoWithdrawSettings(ctx, db)
	cancel()
	if err != nil {
		log.Fatalf("load auto-withdraw settings: %v", err)
	}
	if err := scheduleAutoWithdraw(db, s.Schedule); err != nil {
		log.Printf("auto-withdraw: stored schedule %q invalid (%v), using default", s.Schedule, err)
		if err := scheduleAutoWithdraw(db, defaultAutoWithdrawSpec); err != nil {
			log.Fatalf("schedule auto-withdraw: %v", err)
		}
	}

	c.Start()
	// Collect once at startup so the series has a point right away instead of
	// waiting for the first tick.
	go func() {
		runTemplateSnapshots(db)
		warm()
	}()
	go runUpgradeCheck(db)
	// Refresh pre-migration reads once for image tags and detected languages.
	var marketRows int64
	var searchRows int64
	db.Model(&SearchRank{}).Count(&searchRows)
	if db.Model(&MarketTemplate{}).Where("copy_evidence IS NOT NULL AND languages IS NOT NULL").Count(&marketRows); marketRows == 0 {
		// Search keywords come partly from the market, so search after it.
		go func() {
			runMarketFetch(db)
			if searchRows == 0 {
				runSearchFetch(db)
			}
		}()
	} else if searchRows == 0 {
		go runSearchFetch(db)
	}
	return c
}

// runTemplateSnapshots is the cron/startup entrypoint: collect and just log
// failures. The manual refresh endpoint calls collectTemplateSnapshots
// directly to report the error to the client instead.
func runTemplateSnapshots(db *gorm.DB) {
	if err := collectTemplateSnapshots(db); err != nil {
		log.Printf("template snapshots: %v", err)
	}
	runPayoutSync(db)
	runEarningsSnapshot(db)
	runAttribution(db)
	if err := judgeVerdictCheckpoints(db); err != nil {
		log.Printf("verdict checkpoints: %v", err)
	}
}

// runPayoutSync mirrors Railway's payout history into DuckDB. It rides the
// same schedule as the template collector, and failures are logged rather
// than surfaced: a stale payout table degrades the dashboard, it doesn't
// break it.
func runPayoutSync(db *gorm.DB) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	inserted, updated, err := syncPayouts(ctx, db)
	if err != nil {
		log.Printf("payout sync: %v", err)
		return
	}
	if inserted > 0 || updated > 0 {
		log.Printf("payout sync: %d new, %d updated", inserted, updated)
	}
}

func runWeeklySummary(db *gorm.DB) {
	ev, ok, err := loadWeeklySummary(db, time.Now().UTC())
	if err != nil {
		log.Printf("weekly summary: %v", err)
		return
	}
	if ok {
		go notifyAll(db, ev)
	}
}

// All snapshot entrypoints share this collector. Serializing it prevents a
// startup/manual run from observing the same previous health as the cron and
// emitting a duplicate threshold crossing.
var templateSnapshotMu sync.Mutex

func collectTemplateSnapshots(db *gorm.DB) error {
	templateSnapshotMu.Lock()
	defer templateSnapshotMu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()

	token, err := workspaceToken(ctx, db)
	if err != nil {
		return err
	}
	workspaceID, err := getWorkspaceID(ctx, token)
	if err != nil {
		return err
	}
	templates, err := getWorkspaceTemplates(ctx, token, workspaceID)
	if err != nil {
		return err
	}
	if len(templates) == 0 {
		log.Printf("template snapshots: workspace %s has no templates", workspaceID)
		return nil
	}
	publishedIDs := make([]string, 0, len(templates))
	for _, t := range templates {
		if t.Status == "PUBLISHED" {
			publishedIDs = append(publishedIDs, t.ID)
		}
	}
	metricsByTemplate, err := getTemplateMetrics(ctx, token, publishedIDs)
	if err != nil {
		return fmt.Errorf("load template metrics: %w", err)
	}

	// The Railway calls above can use most of their minute, so the database
	// work gets its own budget rather than whatever is left of it.
	cancel()
	ctx, cancel = context.WithTimeout(context.Background(), time.Minute)
	defer cancel()

	sampledAt := time.Now().UTC()
	// One pass over the table for every template's latest row: a query per
	// template scanned the whole table each time and, as it grew, ran the
	// collector past its deadline on every tick (2026-12-06). It picks the rows
	// by id first: sorting whole rows needed several hundred MB.
	var latest []TemplateSnapshot
	if err := db.WithContext(ctx).Raw(`
		SELECT * FROM template_snapshots WHERE id IN (
			SELECT id FROM template_snapshots
			QUALIFY ROW_NUMBER() OVER (PARTITION BY template_id ORDER BY sampled_at DESC, id DESC) = 1)`).
		Scan(&latest).Error; err != nil {
		return fmt.Errorf("load previous snapshots: %w", err)
	}
	previous := make(map[string]TemplateSnapshot, len(latest))
	for _, snapshot := range latest {
		previous[snapshot.TemplateID] = snapshot
	}
	snapshots := make([]TemplateSnapshot, 0, len(templates))
	for _, t := range templates {
		var metrics *templateMetrics
		if value, ok := metricsByTemplate[t.ID]; ok {
			metrics = &value
		}
		snapshots = append(snapshots, templateSnapshotAt(sampledAt, t, metrics))
	}
	if err := gorm.G[TemplateSnapshot](db).CreateInBatches(ctx, &snapshots, 100); err != nil {
		return err
	}
	for _, snapshot := range snapshots {
		prev, ok := previous[snapshot.TemplateID]
		if !ok || !crossedHealthThreshold(prev.TemplateHealth, snapshot.TemplateHealth) {
			continue
		}
		go notifyAll(db, healthDropEvent(snapshot, *prev.TemplateHealth))
	}
	log.Printf("template snapshots: stored %d templates", len(snapshots))
	return nil
}

func templateSnapshotAt(sampledAt time.Time, template workspaceTemplate, metrics *templateMetrics) TemplateSnapshot {
	snapshot := TemplateSnapshot{
		SampledAt:          sampledAt,
		TemplateID:         template.ID,
		Name:               template.Name,
		ListingDescription: &template.Description,
		ListingImage:       &template.Image,
		Code:               template.Code,
		Status:             template.Status,
		// From the template list, not templateMetrics: see workspaceTemplate.
		TotalPayout:    template.TotalPayout,
		Projects:       template.Projects,
		RecentProjects: template.RecentProjects,
		ActiveProjects: template.ActiveProjects,
		Services:       template.serviceCount(),
	}
	if !template.CreatedAt.IsZero() {
		at := template.CreatedAt.UTC()
		snapshot.PublishedAt = &at
	}
	if metrics == nil {
		return snapshot
	}

	snapshot.TotalDeployments = pointerTo(metrics.TotalDeployments)
	snapshot.ActiveDeployments = pointerTo(metrics.ActiveDeployments)
	snapshot.DeploymentsLast90Days = pointerTo(metrics.DeploymentsLast90Days)
	snapshot.TotalEarnings = pointerTo(metrics.TotalEarnings)
	snapshot.EarningsLast90Days = pointerTo(metrics.EarningsLast90Days)
	snapshot.EarningsLast30Days = pointerTo(metrics.EarningsLast30Days)
	// Unscored stays unknown: see workspaceTemplate.Health.
	if template.Health != nil {
		snapshot.TemplateHealth = pointerTo(metrics.TemplateHealth)
	}
	snapshot.SupportHealth = pointerTo(metrics.SupportHealth)
	snapshot.EligibleForSupportBonus = pointerTo(metrics.EligibleForSupportBonus)

	// Legacy health column mirrors the metrics value; the project columns are
	// set above from the template list and are not deployment counts.
	snapshot.Health = snapshot.TemplateHealth
	return snapshot
}

// autoWithdrawMu keeps runs from overlapping: the cron chain only serializes
// cron-triggered runs, not the immediate run kicked off when the user enables
// auto-withdraw, and overlapping runs could both pass the pending check and
// double-withdraw.
var autoWithdrawMu sync.Mutex

// runAutoWithdraw requests a cash payout of the available balance when the user
// has opted in. It mirrors the guardrails of the reference script: skip unless
// the balance clears the $100 minimum, skip while a withdrawal is still
// pending (idempotency), and round down to a $5 multiple before requesting.
// Safe to call directly for a one-off run; every invocation re-checks the
// guardrails. The result says what happened, for the save that triggered it.
func runAutoWithdraw(db *gorm.DB) (res withdrawAttempt) {
	if !autoWithdrawMu.TryLock() {
		log.Printf("auto-withdraw: run already in progress, skipping")
		return withdrawAttempt{Skipped: "another run was already in progress"}
	}
	defer autoWithdrawMu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()

	unreachable := withdrawAttempt{Skipped: "Railway couldn't be reached; the next run tries again"}
	s, err := loadAutoWithdrawSettings(ctx, db)
	if err != nil {
		log.Printf("auto-withdraw: load settings: %v", err)
		return withdrawAttempt{Skipped: "the settings couldn't be read"}
	}
	if !s.Enabled || s.WithdrawalAccountID == "" {
		return withdrawAttempt{Skipped: "auto-withdraw is off"}
	}

	token, customerID, err := workspaceCustomer(ctx, db)
	if err != nil {
		log.Printf("auto-withdraw: %v", err)
		return unreachable
	}

	balance, err := getAvailableBalance(ctx, token, customerID)
	if err != nil {
		log.Printf("auto-withdraw: balance: %v", err)
		return unreachable
	}
	if balance <= withdrawMinimumCents {
		log.Printf("auto-withdraw: balance $%.2f not above $%.2f minimum, skipping",
			float64(balance)/100, float64(withdrawMinimumCents)/100)
		return withdrawAttempt{Skipped: fmt.Sprintf("the balance ($%.2f) isn't over the $%.2f minimum",
			float64(balance)/100, float64(withdrawMinimumCents)/100)}
	}

	pending, err := getPendingWithdrawalCount(ctx, token, customerID)
	if err != nil {
		log.Printf("auto-withdraw: pending check: %v", err)
		return unreachable
	}
	if pending > 0 {
		log.Printf("auto-withdraw: %d pending withdrawal(s), skipping", pending)
		return withdrawAttempt{Skipped: "a withdrawal is already pending"}
	}

	// Railway rounds cash withdrawals to $5 increments — floor to a whole $5
	// multiple. Anything above the $100 minimum still floors to at least $100.
	amount := balance / 500 * 500

	if err := createCashWithdrawal(ctx, token, customerID, s.WithdrawalAccountID, amount); err != nil {
		log.Printf("auto-withdraw: create: %v", err)
		return withdrawAttempt{Skipped: "Railway refused the withdrawal: " + err.Error()}
	}
	log.Printf("auto-withdraw: requested $%.2f withdrawal", float64(amount)/100)
	// Pull the new PENDING row in now so the dashboard reflects the request
	// immediately rather than at the next collector tick.
	runPayoutSync(db)
	formattedAmount := fmt.Sprintf("$%.2f", float64(amount)/100)
	go notifyAll(db, NotificationEvent{
		Event:      "payout",
		Title:      "Withdrawal requested",
		Message:    fmt.Sprintf("Requested a %s withdrawal from your Railway balance.", formattedAmount),
		OccurredAt: time.Now().UTC(),
		Data: PayoutNotificationData{
			AmountCents: amount,
			Amount:      formattedAmount,
			AccountID:   s.WithdrawalAccountID,
		},
	})
	return withdrawAttempt{SentCents: amount}
}

// withdrawAttempt is the outcome of one runAutoWithdraw: the amount requested,
// or why nothing was.
type withdrawAttempt struct {
	SentCents int64  `json:"sentCents,omitempty"`
	Skipped   string `json:"skipped,omitempty"`
}
