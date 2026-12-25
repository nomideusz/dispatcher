package main

import (
	"context"
	"net/http"
	"sort"
	"time"

	"gorm.io/gorm"
)

// timelineEvent records increases in kickback, projects or deployments.
// SampledAt is the snapshot that saw it and PreviousAt the one before,
// so the change happened in between — after a collection gap that spans days.
// Ledger rows are credit payouts from Railway's history, at their exact time;
// they cover the money earned before the first snapshot.
type timelineEvent struct {
	TemplateID     string
	SampledAt      time.Time
	PreviousAt     time.Time
	EarnedCents    int64
	NewProjects    int64
	NewDeployments int64
	Ledger         bool
}

// usageSample is the workspace's project counts at one collector sample,
// and how many published templates had projects at all (Deployed), something
// in use (Active: a running instance where the sample has them, else an active
// project) and kickback in Railway's trailing 30 days (Earning).
// Running is nil on samples taken before templateMetrics was collected,
// Earning on those before earningsLast30Days was. LifetimeCents is what the
// published templates had earned by then.
type usageSample struct {
	SampledAt         time.Time
	Projects          int64
	ActiveProjects    int64
	Running           *int64
	DeployedTemplates int64
	ActiveTemplates   int64
	EarningTemplates  *int64
	LifetimeCents     int64
}

// timelinePoint is one UTC day. EarnedCents and NewProjects are what the
// day's snapshots saw arrive; the counts are the day's last sample, nil on a
// day without one (before tracking, or during a collection gap). Published
// and Services are the catalog as of the end of the day.
type timelinePoint struct {
	Date              string `json:"date"`
	EarnedCents       int64  `json:"earnedCents"`
	NewProjects       int64  `json:"newProjects"`
	Projects          *int64 `json:"projects"`
	ActiveProjects    *int64 `json:"activeProjects"`
	Running           *int64 `json:"running"`
	DeployedTemplates *int64 `json:"deployedTemplates"`
	ActiveTemplates   *int64 `json:"activeTemplates"`
	EarningTemplates  *int64 `json:"earningTemplates"`
	LifetimeCents     *int64 `json:"lifetimeCents"`
	Published         int    `json:"published"`
	Services          int    `json:"services"`
}

type timelineActivity struct {
	Date           string `json:"date"`
	EarnedCents    int64  `json:"earnedCents"`
	NewProjects    int64  `json:"newProjects"`
	NewDeployments int64  `json:"newDeployments,omitempty"`
}

// timelineTemplate is a template's latest snapshot plus what the timeline
// knows about it: the window's projects and kickback, day by day in Activity,
// and the dates of its latest new project and first/last payment (all time).
type timelineTemplate struct {
	TemplateID string     `json:"templateId"`
	Name       string     `json:"name"`
	Code       string     `json:"code"`
	Kind       string     `json:"kind"`
	Origin     string     `json:"origin"`
	FixedOn    string     `json:"fixedOn"`
	FixedAt    *time.Time `json:"fixedAt"`
	// FixNewProjects and FixHealthThen judge the recorded fix: projects made
	// since it went out (since the end of FixedOn when the time isn't known),
	// and health on the last sample before it. Null when no sample predates it.
	FixNewProjects   *int64     `json:"fixNewProjects"`
	FixHealthThen    *float64   `json:"fixHealthThen"`
	PublishedAt      *time.Time `json:"publishedAt"`
	FirstSeenAt      time.Time  `json:"firstSeenAt"`
	DeploymentsSince *time.Time `json:"deploymentsSince"`
	Services         int64      `json:"services"`
	Projects         int64      `json:"projects"`
	ActiveProjects   int64      `json:"activeProjects"`
	Running          *int64     `json:"running"`
	Deployments      *int64     `json:"deployments"`
	Health           *float64   `json:"health"`
	SupportHealth    *float64   `json:"supportHealth"`
	Earned30d        *float64   `json:"earned30d"`
	LifetimeCents    int64      `json:"lifetimeCents"`

	// Patterns compares publication batches against Money's prior 30 days,
	// including only the elapsed part of the final day.
	Previous30Cents int64 `json:"previous30Cents" gorm:"-"`

	EarnedCents int64              `json:"earnedCents" gorm:"-"`
	NewProjects int64              `json:"newProjects" gorm:"-"`
	Activity    []timelineActivity `json:"activity" gorm:"-"`
	// LastDeployAt is the snapshot that saw the latest new project and
	// LastDeployAfter the one before it: the project arrived in between.
	LastDeployAt    *time.Time `json:"lastDeployAt" gorm:"-"`
	LastDeployAfter *time.Time `json:"lastDeployAfter" gorm:"-"`
	FirstPaidAt     *time.Time `json:"firstPaidAt" gorm:"-"`
	LastPaidAt      *time.Time `json:"lastPaidAt" gorm:"-"`
}

// timelineWindow sums the selected range against the one before it.
// PreviousNewProjects is nil when that range began before tracking did, since
// projects before the first snapshot were never observed arriving.
type timelineWindow struct {
	Days                int    `json:"days"`
	EarnedCents         int64  `json:"earnedCents"`
	PreviousEarnedCents int64  `json:"previousEarnedCents"`
	NewProjects         int64  `json:"newProjects"`
	PreviousNewProjects *int64 `json:"previousNewProjects"`
}

// timelineGap is a stretch of more than a day without a usage sample. Counts
// are missing inside it, and whatever arrived during it lands on To.
type timelineGap struct {
	From time.Time `json:"from"`
	To   time.Time `json:"to"`
}

type timelineResponse struct {
	Previous30Cents int64 `json:"previous30Cents"`

	SampledAt    time.Time          `json:"sampledAt"`
	TrackedSince time.Time          `json:"trackedSince"`
	Window       timelineWindow     `json:"window"`
	Gaps         []timelineGap      `json:"gaps"`
	Points       []timelinePoint    `json:"points"`
	Templates    []timelineTemplate `json:"templates"`
}

const timelineGapThreshold = 24 * time.Hour

func loadTimelineEvents(ctx context.Context, db *gorm.DB) ([]timelineEvent, error) {
	// Money rises read every snapshot, the backfilled ones included;
	// project and deployment rises only published ones, whose counts are real.
	events := []timelineEvent{}
	err := db.WithContext(ctx).Raw(`
		WITH money AS (
			SELECT template_id, sampled_at, LAG(sampled_at) OVER w AS previous_at,
			       CAST(ROUND((total_payout - LAG(total_payout) OVER w) * 100) AS BIGINT) AS earned_cents
			FROM template_snapshots
			WINDOW w AS (PARTITION BY template_id ORDER BY sampled_at)
		), usage AS (
			SELECT template_id, sampled_at, LAG(sampled_at) OVER w AS previous_at,
			       projects - LAG(projects) OVER w AS new_projects,
			       total_deployments - LAG(total_deployments IGNORE NULLS) OVER w AS new_deployments
			FROM template_snapshots WHERE status = 'PUBLISHED'
			WINDOW w AS (PARTITION BY template_id ORDER BY sampled_at)
		)
		SELECT template_id, sampled_at, previous_at, earned_cents, 0 AS new_projects, 0 AS new_deployments, false AS ledger
		FROM money WHERE earned_cents > 0
		UNION ALL
		SELECT template_id, sampled_at, previous_at, 0, GREATEST(0, new_projects), GREATEST(0, new_deployments), false
		FROM usage WHERE new_projects > 0 OR new_deployments > 0
		UNION ALL
		SELECT template_id, created_at, created_at, amount_cents, 0, 0, true
		FROM payouts WHERE kind = 'credits'`).Scan(&events).Error
	return events, err
}

// handleTimeline serves the daily workspace timeline and per-template
// activity for ?days=N (default 30). Responds null until the first snapshot.
func handleTimeline(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		days := windowDays(r, db, time.Now())
		fail := func(err error) {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		}
		ctx := r.Context()
		trackedSince, err := scanTime(ctx, db, "SELECT MIN(sampled_at) FROM template_snapshots")
		if err != nil {
			fail(err)
			return
		}
		sampledAt, err := scanTime(ctx, db, "SELECT MAX(sampled_at) FROM template_snapshots WHERE status = 'PUBLISHED'")
		if err != nil {
			fail(err)
			return
		}
		if trackedSince == nil || sampledAt == nil {
			writeJSON(w, http.StatusOK, nil)
			return
		}

		templates := []timelineTemplate{}
		err = db.WithContext(ctx).Raw(`
			WITH seen AS (
				SELECT template_id, MIN(sampled_at) AS first_seen_at,
				       MIN(sampled_at) FILTER (WHERE total_deployments IS NOT NULL) AS deployments_since
				FROM template_snapshots WHERE status = 'PUBLISHED' GROUP BY template_id
			)
			SELECT s.template_id, s.name, s.code, COALESCE(k.kind, '') AS kind, COALESCE(o.origin, '') AS origin, COALESCE(f.fixed_on, '') AS fixed_on, f.fixed_at, s.published_at, seen.first_seen_at,
			       seen.deployments_since, s.services, s.projects, s.active_projects,
			       s.active_deployments AS running, s.total_deployments AS deployments,
			       s.template_health AS health, s.support_health,
			       s.earnings_last30_days AS earned30d,
			       CAST(ROUND(s.total_payout * 100) AS BIGINT) AS lifetime_cents
			FROM template_snapshots s JOIN seen USING (template_id)
			LEFT JOIN template_kinds k USING (template_id)
			LEFT JOIN template_origins o USING (template_id)
			LEFT JOIN template_fixes f USING (template_id)
			WHERE s.sampled_at = ? AND s.status = 'PUBLISHED'
			ORDER BY s.total_payout DESC, s.name`, *sampledAt).Scan(&templates).Error
		if err != nil {
			fail(err)
			return
		}
		if err := applyFixBaselines(ctx, db, templates); err != nil {
			fail(err)
			return
		}

		events, err := loadTimelineEvents(ctx, db)
		if err != nil {
			fail(err)
			return
		}

		now := time.Now().UTC()
		samples := []usageSample{}
		err = db.WithContext(ctx).Raw(`
			SELECT sampled_at,
			       CAST(SUM(projects) AS BIGINT) AS projects,
			       CAST(SUM(active_projects) AS BIGINT) AS active_projects,
			       CAST(SUM(active_deployments) AS BIGINT) AS running,
			       COUNT(*) FILTER (WHERE projects > 0) AS deployed_templates,
			       -- Running instances where the sample has them: a project can stay
			       -- "active" with every service down, and a live service earns.
			       COUNT(*) FILTER (WHERE COALESCE(active_deployments, active_projects) > 0) AS active_templates,
			       CASE WHEN COUNT(earnings_last30_days) > 0
			            THEN COUNT(*) FILTER (WHERE earnings_last30_days > 0) END AS earning_templates,
			       CAST(ROUND(SUM(total_payout) * 100) AS BIGINT) AS lifetime_cents
			FROM template_snapshots
			WHERE status = 'PUBLISHED' AND sampled_at >= ?
			GROUP BY sampled_at ORDER BY sampled_at`, timelineStart(now, days).AddDate(0, 0, -days)).Scan(&samples).Error
		if err != nil {
			fail(err)
			return
		}
		publishes, err := loadTemplatePublishes(ctx, db)
		if err != nil {
			fail(err)
			return
		}

		resp := buildTimeline(days, now, trackedSince.UTC(), events, samples, templates, publishes)
		resp.SampledAt = sampledAt.UTC()
		writeJSON(w, http.StatusOK, resp)
	}
}

// timelineStart is the first day of a days-long window ending today (UTC),
// the same whole-day window the payout chart uses.
func timelineStart(now time.Time, days int) time.Time {
	return now.UTC().Truncate(24*time.Hour).AddDate(0, 0, -(days - 1))
}

// buildTimeline buckets events and samples into UTC days over the window and
// fills in each template's window figures and all-time dates. Ledger events
// count toward sums only before trackedSince: after it the snapshots see the
// same money arrive. For first/last paid they count throughout, since their
// times are exact.
func buildTimeline(days int, now, trackedSince time.Time, events []timelineEvent, samples []usageSample, templates []timelineTemplate, publishes []templatePublish) timelineResponse {
	today := now.UTC().Truncate(24 * time.Hour)
	windowStart := timelineStart(now, days)
	previousStart := windowStart.AddDate(0, 0, -days)
	// The window ends now, partway through today, so the range it is compared
	// with ends as far into its own last day: whole days against whole days
	// read every morning as a drop.
	previousEnd := previousStart.Add(now.Sub(windowStart))
	resp := timelineResponse{
		TrackedSince: trackedSince,
		Window:       timelineWindow{Days: days},
		Gaps:         []timelineGap{},
		Points:       []timelinePoint{},
		Templates:    templates,
	}

	byID := make(map[string]*timelineTemplate, len(templates))
	for i := range resp.Templates {
		t := &resp.Templates[i]
		t.Activity = []timelineActivity{}
		byID[t.TemplateID] = t
	}

	// Railway's earningsLast30Days lags the payouts the snapshots see (a
	// template's first cents can read $0 for a day), so Earned30d is
	// whichever is larger.
	monthAgo := now.Add(-30 * 24 * time.Hour)
	previous30Start := timelineStart(monthAgo, 30)
	own30 := map[*timelineTemplate]int64{}
	perDay := map[string]*timelinePoint{}
	perTemplateDay := map[string]map[string]*timelineActivity{}
	var previousNew int64
	for _, e := range events {
		at := e.SampledAt.UTC()
		t := byID[e.TemplateID]
		if t != nil && e.EarnedCents > 0 {
			if t.FirstPaidAt == nil || at.Before(*t.FirstPaidAt) {
				t.FirstPaidAt = &at
			}
			if t.LastPaidAt == nil || at.After(*t.LastPaidAt) {
				t.LastPaidAt = &at
			}
		}
		if t != nil && e.NewProjects > 0 && (t.LastDeployAt == nil || at.After(*t.LastDeployAt)) {
			after := e.PreviousAt.UTC()
			t.LastDeployAt, t.LastDeployAfter = &at, &after
		}
		if e.Ledger && !at.Before(trackedSince) {
			continue
		}
		if !at.Before(previous30Start) && at.Before(monthAgo) {
			resp.Previous30Cents += e.EarnedCents
			if t != nil {
				t.Previous30Cents += e.EarnedCents
			}
		}
		if t != nil && at.After(monthAgo) {
			own30[t] += e.EarnedCents
		}

		if at.Before(windowStart) {
			if !at.Before(previousStart) && at.Before(previousEnd) {
				resp.Window.PreviousEarnedCents += e.EarnedCents
				previousNew += e.NewProjects
			}
			continue
		}
		resp.Window.EarnedCents += e.EarnedCents
		resp.Window.NewProjects += e.NewProjects
		key := at.Format(dayKeyLayout)
		if perDay[key] == nil {
			perDay[key] = &timelinePoint{}
		}
		perDay[key].EarnedCents += e.EarnedCents
		perDay[key].NewProjects += e.NewProjects
		if t == nil {
			continue
		}
		t.EarnedCents += e.EarnedCents
		t.NewProjects += e.NewProjects
		if perTemplateDay[e.TemplateID] == nil {
			perTemplateDay[e.TemplateID] = map[string]*timelineActivity{}
		}
		a := perTemplateDay[e.TemplateID][key]
		if a == nil {
			a = &timelineActivity{Date: key}
			perTemplateDay[e.TemplateID][key] = a
		}
		a.EarnedCents += e.EarnedCents
		a.NewProjects += e.NewProjects
		a.NewDeployments += e.NewDeployments
	}
	for t, cents := range own30 {
		if own := float64(cents) / 100; t.Earned30d == nil || own > *t.Earned30d {
			t.Earned30d = &own
		}
	}
	// Projects are seen arriving only between snapshots, so a template's
	// first snapshot hides those it already had: all of them for templates
	// published before tracking began. A window that holds the whole life
	// of a template holds every project it has, so New is all of them.
	for i := range resp.Templates {
		t := &resp.Templates[i]
		born := t.PublishedAt
		if born == nil && t.FirstSeenAt.After(trackedSince) {
			born = &t.FirstSeenAt
		}
		if born != nil && !born.Before(windowStart) && t.Projects > t.NewProjects {
			resp.Window.NewProjects += t.Projects - t.NewProjects
			t.NewProjects = t.Projects
		}
	}
	if !trackedSince.After(previousStart) {
		resp.Window.PreviousNewProjects = &previousNew
	}
	for id, byDay := range perTemplateDay {
		t := byID[id]
		for _, a := range byDay {
			t.Activity = append(t.Activity, *a)
		}
		sort.Slice(t.Activity, func(i, j int) bool { return t.Activity[i].Date < t.Activity[j].Date })
	}

	// Samples arrive oldest first: the last one of a day overwrites the rest.
	lastOfDay := map[string]usageSample{}
	var previous *usageSample
	for i, s := range samples {
		lastOfDay[s.SampledAt.UTC().Format(dayKeyLayout)] = s
		if previous != nil && s.SampledAt.Sub(previous.SampledAt) > timelineGapThreshold && s.SampledAt.After(windowStart) {
			resp.Gaps = append(resp.Gaps, timelineGap{From: previous.SampledAt.UTC(), To: s.SampledAt.UTC()})
		}
		previous = &samples[i]
	}
	// A collector that has stopped is a gap still open at now.
	if previous != nil && now.Sub(previous.SampledAt) > timelineGapThreshold {
		resp.Gaps = append(resp.Gaps, timelineGap{From: previous.SampledAt.UTC(), To: now.UTC()})
	}

	for d := windowStart; !d.After(today); d = d.AddDate(0, 0, 1) {
		key := d.Format(dayKeyLayout)
		p := timelinePoint{Date: key}
		if sums := perDay[key]; sums != nil {
			p.EarnedCents, p.NewProjects = sums.EarnedCents, sums.NewProjects
		}
		if s, ok := lastOfDay[key]; ok {
			p.Projects, p.ActiveProjects, p.Running = &s.Projects, &s.ActiveProjects, s.Running
			p.DeployedTemplates, p.ActiveTemplates, p.EarningTemplates = &s.DeployedTemplates, &s.ActiveTemplates, s.EarningTemplates
			p.LifetimeCents = &s.LifetimeCents
		}
		p.Published, p.Services = catalogAsOf(publishes, d.Add(24*time.Hour-time.Nanosecond))
		resp.Points = append(resp.Points, p)
	}
	// Before the first snapshot, lifetime is rebuilt from the payout ledger:
	// each day is the next day's figure less what the next day earned.
	trackedDay := trackedSince.UTC().Format(dayKeyLayout)
	for i := len(resp.Points) - 2; i >= 0; i-- {
		p, next := &resp.Points[i], resp.Points[i+1]
		if p.LifetimeCents != nil || p.Date >= trackedDay || next.LifetimeCents == nil {
			continue
		}
		life := max(*next.LifetimeCents-next.EarnedCents, 0)
		p.LifetimeCents = &life
	}
	return resp
}

// applyFixBaselines fills in what judges each recorded fix: the projects
// made since it went out and the health it stood at just before. With no
// time recorded, projects count from the end of the fix day, so deploys made
// earlier that day are never credited to it, and health is read before the
// day began.
func applyFixBaselines(ctx context.Context, db *gorm.DB, templates []timelineTemplate) error {
	var rows []struct {
		TemplateID   string
		BaseProjects *int64
		HealthThen   *float64
	}
	err := db.WithContext(ctx).Raw(`
		WITH f AS (
			SELECT template_id,
			       COALESCE(fixed_at, CAST(CAST(fixed_on AS DATE) + INTERVAL 1 DAY AS TIMESTAMPTZ)) AS count_from,
			       COALESCE(fixed_at, CAST(CAST(fixed_on AS DATE) AS TIMESTAMPTZ)) AS health_before
			FROM template_fixes WHERE fixed_on <> ''
		)
		SELECT f.template_id,
		       (SELECT s.projects FROM template_snapshots s
		        WHERE s.template_id = f.template_id AND s.status = 'PUBLISHED' AND s.sampled_at <= f.count_from
		        ORDER BY s.sampled_at DESC LIMIT 1) AS base_projects,
		       (SELECT s.template_health FROM template_snapshots s
		        WHERE s.template_id = f.template_id AND s.status = 'PUBLISHED' AND s.sampled_at < f.health_before
		          AND s.template_health IS NOT NULL
		        ORDER BY s.sampled_at DESC LIMIT 1) AS health_then
		FROM f`).Scan(&rows).Error
	if err != nil {
		return err
	}
	byID := make(map[string]int, len(templates))
	for i, t := range templates {
		byID[t.TemplateID] = i
	}
	for _, r := range rows {
		i, ok := byID[r.TemplateID]
		if !ok {
			continue
		}
		t := &templates[i]
		t.FixHealthThen = r.HealthThen
		if r.BaseProjects != nil {
			n := max(0, t.Projects-*r.BaseProjects)
			t.FixNewProjects = &n
		}
	}
	return nil
}
