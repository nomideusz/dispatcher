package main

import (
	"context"
	"database/sql"
	"log"
	"net/http"
	"sort"
	"strconv"
	"time"

	"gorm.io/gorm"
)

// maxPayoutSeries caps how many templates get their own line in the payout
// chart; the rest are folded into a single "Other" series. Matches the five
// categorical chart colors on the frontend.
const maxPayoutSeries = 5

const otherSeriesKey = "other"

type payoutSeriesEntry struct {
	Key  string `json:"key"`
	Name string `json:"name"`
}

type payoutSeriesPoint struct {
	SampledAt time.Time          `json:"sampledAt"`
	Values    map[string]float64 `json:"values"`
	Published int                `json:"published"`
	Services  int                `json:"services"`
}

type payoutSeriesResponse struct {
	Series []payoutSeriesEntry `json:"series"`
	Points []payoutSeriesPoint `json:"points"`
}

type payoutSampleRow struct {
	SampledAt   time.Time
	TemplateID  string
	Name        string
	TotalPayout float64
}

// handlePayoutSeries returns per-template payout over time for a stacked
// chart: the top templates by payout as their own series plus an "Other"
// fold. ?days=N bounds the window (default 30).
func handlePayoutSeries(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		days := 30
		if v, err := strconv.Atoi(r.URL.Query().Get("days")); err == nil && v >= 1 && v <= 365 {
			days = v
		}
		since := time.Now().UTC().AddDate(0, 0, -days)

		rows := []payoutSampleRow{}
		err := db.WithContext(r.Context()).Raw(`
			SELECT sampled_at, template_id, name, total_earnings AS total_payout
			FROM template_snapshots
			WHERE sampled_at >= ? AND total_earnings IS NOT NULL
			ORDER BY sampled_at`, since).Scan(&rows).Error
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		resp := buildPayoutSeries(rows)
		publishes, err := loadTemplatePublishes(r.Context(), db)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		applyPublishedCountsToSeries(resp.Points, publishes)
		writeJSON(w, http.StatusOK, resp)
	}
}

// buildPayoutSeries pivots snapshot rows into chart series. Templates are
// ranked by their peak payout in the window (payouts are cumulative, so peak
// ≈ latest, but this also keeps templates that vanish mid-window ranked);
// ranking on the whole window keeps colors stable across 7d/30d/90d switches.
func buildPayoutSeries(rows []payoutSampleRow) payoutSeriesResponse {
	resp := payoutSeriesResponse{Series: []payoutSeriesEntry{}, Points: []payoutSeriesPoint{}}
	if len(rows) == 0 {
		return resp
	}

	peak := map[string]float64{}
	names := map[string]string{}
	ranked := []string{}
	for _, row := range rows {
		if _, seen := peak[row.TemplateID]; !seen {
			ranked = append(ranked, row.TemplateID)
			names[row.TemplateID] = row.Name
		}
		peak[row.TemplateID] = max(peak[row.TemplateID], row.TotalPayout)
	}
	sort.SliceStable(ranked, func(i, j int) bool { return peak[ranked[i]] > peak[ranked[j]] })

	// Biggest series first = bottom of the stack; everything past the cap
	// sums into "Other" so the chart never runs out of colors.
	topKeys := map[string]bool{}
	for i, id := range ranked {
		if i >= maxPayoutSeries {
			break
		}
		topKeys[id] = true
		resp.Series = append(resp.Series, payoutSeriesEntry{Key: id, Name: names[id]})
	}
	hasOther := len(ranked) > maxPayoutSeries
	if hasOther {
		resp.Series = append(resp.Series, payoutSeriesEntry{Key: otherSeriesKey, Name: "Other"})
	}

	for _, row := range rows {
		n := len(resp.Points)
		if n == 0 || !resp.Points[n-1].SampledAt.Equal(row.SampledAt) {
			// Zero-fill every series so stacking never sees a missing key.
			values := make(map[string]float64, len(resp.Series))
			for _, s := range resp.Series {
				values[s.Key] = 0
			}
			resp.Points = append(resp.Points, payoutSeriesPoint{SampledAt: row.SampledAt, Values: values})
			n++
		}
		point := resp.Points[n-1]
		if topKeys[row.TemplateID] {
			point.Values[row.TemplateID] += row.TotalPayout
		} else {
			point.Values[otherSeriesKey] += row.TotalPayout
		}
	}
	return resp
}

type metricChange struct {
	Current   float64  `json:"current"`
	Previous  *float64 `json:"previous"`
	ChangePct *float64 `json:"changePct"`
}

// Railway reports two families of deploy counts and both are shown under
// their own names. Projects / RecentProjects / ActiveProjects come from the
// template list (the templates page). RunningInstances is templateMetrics'
// activeDeployments, which Railway's metrics page defines as "currently
// running instances of this template"; it runs well above active projects
// (a template with 9 active projects showed 28 running instances) and agrees
// far better with the invoice counts, so it is the better read of live use.
type analyticsSummary struct {
	SampledAt        time.Time    `json:"sampledAt"`
	ComparedTo       *time.Time   `json:"comparedTo"`
	TotalPayout      metricChange `json:"totalPayout"`
	Projects         metricChange `json:"projects"`
	RecentProjects   metricChange `json:"recentProjects"`
	ActiveProjects   metricChange `json:"activeProjects"`
	RunningInstances metricChange `json:"runningInstances"`
}

type snapshotTotals struct {
	TotalPayout      float64
	Projects         float64
	RecentProjects   float64
	ActiveProjects   float64
	RunningInstances float64
}

// handleAnalyticsSummary returns workspace totals from the latest sample next
// to the sample closest to a week earlier, as "+10% vs last week" material.
// Responds null until the first snapshot lands.
func handleAnalyticsSummary(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		latest, previous, err := comparisonTimestamps(r.Context(), db)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		if latest == nil {
			writeJSON(w, http.StatusOK, nil)
			return
		}

		current, err := totalsAt(r.Context(), db, *latest)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		var prev *snapshotTotals
		if previous != nil {
			prev, err = totalsAtPtr(r.Context(), db, *previous)
			if err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
				return
			}
		}

		writeJSON(w, http.StatusOK, analyticsSummary{
			SampledAt:      *latest,
			ComparedTo:     previous,
			TotalPayout:    changeOf(current.TotalPayout, prev, func(t snapshotTotals) float64 { return t.TotalPayout }),
			Projects:       changeOf(current.Projects, prev, func(t snapshotTotals) float64 { return t.Projects }),
			RecentProjects: changeOf(current.RecentProjects, prev, func(t snapshotTotals) float64 { return t.RecentProjects }),
			ActiveProjects: changeOf(current.ActiveProjects, prev, func(t snapshotTotals) float64 { return t.ActiveProjects }),
			// Metrics columns only exist on snapshots taken since templateMetrics
			// was collected; an older comparison sample sums to 0 and reads as
			// "no comparison yet" rather than as a drop.
			RunningInstances: changeOf(current.RunningInstances, prev, func(t snapshotTotals) float64 { return t.RunningInstances }),
		})
	}
}

type templateAnalytics struct {
	TemplateID     string   `json:"templateId"`
	Name           string   `json:"name"`
	Code           string   `json:"code"`
	Status         string   `json:"status"`
	Health         *float64 `json:"health"`
	SupportSolved  *float64 `json:"supportSolved"`
	SupportCsat    *float64 `json:"supportCsat"`
	SupportHealth  *float64 `json:"supportHealth"`
	Projects       int64    `json:"projects"`
	RecentProjects int64    `json:"recentProjects"`
	// RunningInstances is templateMetrics.activeDeployments and Deployments
	// templateMetrics.totalDeployments ("total number of times your template
	// has been deployed"); nil on snapshots taken before metrics were
	// collected. Services is the template's service count, so the reader can
	// test whether running instances count services rather than projects.
	RunningInstances *int64   `json:"runningInstances"`
	Deployments      *int64   `json:"deployments"`
	Services         int64    `json:"services"`
	ActiveProjects   int64    `json:"activeProjects"`
	TotalPayout      float64  `json:"totalPayout"`
	PayoutPrevious   *float64 `json:"payoutPrevious"`
	PayoutChangePct  *float64 `json:"payoutChangePct"`
}

type templateAnalyticsResponse struct {
	SampledAt  time.Time           `json:"sampledAt"`
	ComparedTo *time.Time          `json:"comparedTo"`
	Templates  []templateAnalytics `json:"templates"`
}

// handleTemplateAnalytics returns the latest snapshot of every template with
// its payout change versus ~a week ago.
func handleTemplateAnalytics(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		latest, previous, err := comparisonTimestamps(r.Context(), db)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		if latest == nil {
			writeJSON(w, http.StatusOK, nil)
			return
		}

		// LEFT JOIN against a zero timestamp matches nothing, keeping the
		// query shape identical when there is no comparison sample yet.
		joinAt := time.Time{}
		if previous != nil {
			joinAt = *previous
		}
		templates := []templateAnalytics{}
		err = db.WithContext(r.Context()).Raw(`
			SELECT cur.template_id, cur.name, cur.code, cur.status, cur.template_health AS health,
			       cur.support_solved, cur.support_csat, cur.support_health,
			       cur.projects,
			       cur.recent_projects,
			       cur.active_projects,
			       cur.active_deployments AS running_instances,
			       cur.total_deployments AS deployments,
			       cur.services,
			       cur.total_earnings AS total_payout,
			       prev.total_earnings AS payout_previous
			FROM template_snapshots cur
			LEFT JOIN template_snapshots prev
			  ON prev.template_id = cur.template_id AND prev.sampled_at = ?
			WHERE cur.sampled_at = ?
			ORDER BY cur.total_earnings DESC NULLS LAST, cur.name`, joinAt, *latest).Scan(&templates).Error
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}

		for i := range templates {
			t := &templates[i]
			t.PayoutChangePct = pctChange(t.TotalPayout, t.PayoutPrevious)
		}
		writeJSON(w, http.StatusOK, templateAnalyticsResponse{
			SampledAt:  *latest,
			ComparedTo: previous,
			Templates:  templates,
		})
	}
}

type projectPoint struct {
	SampledAt      time.Time `json:"sampledAt"`
	Projects       int64     `json:"projects"`
	RecentProjects int64     `json:"recentProjects"`
	ActiveProjects int64     `json:"activeProjects"`
	// Running is templateMetrics.activeDeployments, nil on samples taken
	// before metrics were collected.
	Running *int64 `json:"running"`
	// Health is templateMetrics.templateHealth, the figure the catalog table
	// shows; nil on samples without metrics.
	Health *float64 `json:"health"`
	// Kickback is the lifetime payout in dollars as the template list
	// reported it at the sample.
	Kickback float64 `json:"kickback"`
	// Deployments is templateMetrics.totalDeployments: every deploy, redeploys
	// into existing projects included, so a rise without new projects is
	// deployers redeploying (a push to the template's repo does that). Nil on
	// samples without metrics.
	Deployments *int64 `json:"deployments"`
	// Deployments90 is templateMetrics.deploymentsLast90Days, Railway's own
	// count of deploys made in the 90 days before the sample. Total minus this
	// is how many deploys have aged past 90 days. Nil on samples without
	// metrics.
	Deployments90 *int64 `json:"deployments90"`
	// Aged marks a sample taken a score window after one a project arrived
	// in (see agedSQL): that project's deploy turns 31 days old and leaves
	// the score in this hour, so a health move here with no new project is
	// most likely the count losing it.
	Aged bool `json:"aged"`
}

// projectChanges compares the newest sample in the window with the oldest,
// so the change reads "since the start of the selected range".
type projectChanges struct {
	Projects       metricChange `json:"projects"`
	RecentProjects metricChange `json:"recentProjects"`
	ActiveProjects metricChange `json:"activeProjects"`
	// Running compares the newest and oldest samples that have it; nil when
	// none do.
	Running *metricChange `json:"running"`
}

type templateProjectsResponse struct {
	Days int `json:"days"`
	// Change is null while the window holds no samples.
	Change *projectChanges `json:"change"`
	Points []projectPoint  `json:"points"`
}

// handleTemplateProjects returns one template's total, recent (last 90 days)
// and active project counts over time, with its running instances, health
// and lifetime kickback at each sample; ?days=N bounds the window (default 30).
func handleTemplateProjects(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		days := windowDays(r, db, time.Now())
		points, err := templateProjectPoints(r.Context(), db, r.PathValue("template"), time.Now().UTC().AddDate(0, 0, -days))
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, templateProjectsResponse{Days: days, Change: buildProjectChanges(points), Points: points})
	}
}

// templateProjectPoints reads the template-list project counts, which hold
// Railway's real figures across the whole history (the templateMetrics
// deployment counts run 1.5–3× higher). Only PUBLISHED rows count: IMPORTED
// backfill rows carry zeros that would chart as a crash to nothing. The
// samples are read from a score window before `since`, for agedSQL; the
// points start at `since`.
func templateProjectPoints(ctx context.Context, db *gorm.DB, templateID string, since time.Time) ([]projectPoint, error) {
	points := []projectPoint{}
	err := db.WithContext(ctx).Raw(`
		WITH a AS (
			SELECT template_id, sampled_at, projects, recent_projects, active_projects, active_deployments,
			       template_health, total_payout, total_deployments, deployments_last90_days,
			       projects > LAG(projects) OVER (ORDER BY sampled_at) AS arrived
			FROM template_snapshots
			WHERE template_id = ? AND sampled_at >= ? AND status = 'PUBLISHED'
		), p AS (
			SELECT sampled_at, projects, recent_projects, active_projects, active_deployments AS running,
			       template_health AS health, COALESCE(total_payout, 0) AS kickback,
			       total_deployments AS deployments, deployments_last90_days AS deployments90,
			       `+agedSQL+` AS aged
			FROM a
		)
		SELECT * FROM p WHERE sampled_at >= ? ORDER BY sampled_at`, templateID, agedSince(since), since).Scan(&points).Error
	return points, err
}

func buildProjectChanges(points []projectPoint) *projectChanges {
	if len(points) == 0 {
		return nil
	}
	totals := func(p projectPoint) snapshotTotals {
		return snapshotTotals{
			Projects:       float64(p.Projects),
			RecentProjects: float64(p.RecentProjects),
			ActiveProjects: float64(p.ActiveProjects),
		}
	}
	current := totals(points[len(points)-1])
	var first *snapshotTotals
	if len(points) > 1 {
		t := totals(points[0])
		first = &t
	}
	c := &projectChanges{
		Projects:       changeOf(current.Projects, first, func(t snapshotTotals) float64 { return t.Projects }),
		RecentProjects: changeOf(current.RecentProjects, first, func(t snapshotTotals) float64 { return t.RecentProjects }),
		ActiveProjects: changeOf(current.ActiveProjects, first, func(t snapshotTotals) float64 { return t.ActiveProjects }),
	}
	var running []float64
	for _, p := range points {
		if p.Running != nil {
			running = append(running, float64(*p.Running))
		}
	}
	if len(running) > 0 {
		var prev *snapshotTotals
		if len(running) > 1 {
			prev = &snapshotTotals{RunningInstances: running[0]}
		}
		r := changeOf(running[len(running)-1], prev, func(t snapshotTotals) float64 { return t.RunningInstances })
		c.Running = &r
	}
	return c
}

// comparisonTimestamps picks the latest sample and the sample to compare it
// against: the newest one at least 7 days older, falling back to the oldest
// available so young deployments still get a delta. latest is nil while the
// snapshots table is empty; previous is nil when latest is the only sample.
func comparisonTimestamps(ctx context.Context, db *gorm.DB) (latest, previous *time.Time, err error) {
	latest, err = scanTime(ctx, db, "SELECT max(sampled_at) FROM template_snapshots WHERE total_earnings IS NOT NULL")
	if err != nil || latest == nil {
		return nil, nil, err
	}
	previous, err = scanTime(ctx, db,
		"SELECT max(sampled_at) FROM template_snapshots WHERE total_earnings IS NOT NULL AND sampled_at <= ? - INTERVAL 7 DAY", *latest)
	if err != nil {
		return nil, nil, err
	}
	if previous == nil {
		previous, err = scanTime(ctx, db,
			"SELECT min(sampled_at) FROM template_snapshots WHERE total_earnings IS NOT NULL AND sampled_at < ?", *latest)
		if err != nil {
			return nil, nil, err
		}
	}
	return latest, previous, nil
}

func scanTime(ctx context.Context, db *gorm.DB, query string, args ...any) (*time.Time, error) {
	var t sql.NullTime
	if err := db.WithContext(ctx).Raw(query, args...).Row().Scan(&t); err != nil {
		return nil, err
	}
	if !t.Valid {
		return nil, nil
	}
	utc := t.Time.UTC()
	return &utc, nil
}

func totalsAt(ctx context.Context, db *gorm.DB, at time.Time) (snapshotTotals, error) {
	var totals snapshotTotals
	err := db.WithContext(ctx).Raw(`
		SELECT COALESCE(SUM(total_earnings), 0) AS total_payout,
		       COALESCE(SUM(projects), 0) AS projects,
		       COALESCE(SUM(recent_projects), 0) AS recent_projects,
		       COALESCE(SUM(active_projects), 0) AS active_projects,
		       COALESCE(SUM(active_deployments), 0) AS running_instances
		FROM template_snapshots
		WHERE sampled_at = ? AND total_earnings IS NOT NULL`, at).Scan(&totals).Error
	return totals, err
}

func totalsAtPtr(ctx context.Context, db *gorm.DB, at time.Time) (*snapshotTotals, error) {
	totals, err := totalsAt(ctx, db, at)
	if err != nil {
		return nil, err
	}
	return &totals, nil
}

func changeOf(current float64, prev *snapshotTotals, pick func(snapshotTotals) float64) metricChange {
	if prev == nil {
		return metricChange{Current: current}
	}
	value := pick(*prev)
	return metricChange{Current: current, Previous: &value, ChangePct: pctChange(current, &value)}
}

func pctChange(current float64, previous *float64) *float64 {
	if previous == nil || *previous == 0 {
		return nil
	}
	pct := (current - *previous) / *previous * 100
	return &pct
}

// handleRefreshAnalytics collects a fresh template snapshot and payout sync on
// demand, so a first-time user doesn't sit in an empty dashboard waiting for
// the hourly cron.
func handleRefreshAnalytics(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := collectTemplateSnapshots(db); err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		if _, _, err := syncPayouts(r.Context(), db); err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		if err := collectEarnings(r.Context(), db); err != nil {
			log.Printf("earnings snapshot: %v", err)
		}
		if _, err := attributePayouts(r.Context(), db); err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	}
}
