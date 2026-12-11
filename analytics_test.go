package main

import (
	"path/filepath"
	"testing"
	"time"

	duckdb "github.com/vogo/duckdb/v2"
	"gorm.io/gorm"
)

func TestBuildPayoutSeriesFoldsAndZeroFills(t *testing.T) {
	t0 := time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)
	t1 := t0.Add(time.Hour)

	// 7 templates: 5 should keep their own series, t6+t7 fold into "other".
	// t7 exists only in the first sample (deleted template) — later points
	// must still carry a zero for "other" rather than a missing key.
	// Rows arrive ordered by sampled_at, as the SQL guarantees.
	payouts := []float64{700, 600, 500, 400, 300, 200, 100}
	rows := []payoutSampleRow{}
	for i, payout := range payouts {
		id := string(rune('a' + i))
		rows = append(rows, payoutSampleRow{SampledAt: t0, TemplateID: id, Name: "tpl-" + id, TotalPayout: payout})
	}
	for i, payout := range payouts[:6] {
		id := string(rune('a' + i))
		rows = append(rows, payoutSampleRow{SampledAt: t1, TemplateID: id, Name: "tpl-" + id, TotalPayout: payout + 10})
	}

	got := buildPayoutSeries(rows)

	wantSeries := []payoutSeriesEntry{
		{Key: "a", Name: "tpl-a"}, {Key: "b", Name: "tpl-b"}, {Key: "c", Name: "tpl-c"},
		{Key: "d", Name: "tpl-d"}, {Key: "e", Name: "tpl-e"}, {Key: "other", Name: "Other"},
	}
	if len(got.Series) != len(wantSeries) {
		t.Fatalf("series count = %d, want %d (%v)", len(got.Series), len(wantSeries), got.Series)
	}
	for i, want := range wantSeries {
		if got.Series[i] != want {
			t.Errorf("series[%d] = %v, want %v", i, got.Series[i], want)
		}
	}

	if len(got.Points) != 2 {
		t.Fatalf("points count = %d, want 2", len(got.Points))
	}
	p0, p1 := got.Points[0], got.Points[1]
	if p0.Values["other"] != 300 { // 200 + 100
		t.Errorf("point0 other = %v, want 300", p0.Values["other"])
	}
	if p1.Values["other"] != 210 { // only t6 remains: 200+10
		t.Errorf("point1 other = %v, want 210", p1.Values["other"])
	}
	if p1.Values["a"] != 710 {
		t.Errorf("point1 a = %v, want 710", p1.Values["a"])
	}
	for _, s := range got.Series {
		if _, ok := p1.Values[s.Key]; !ok {
			t.Errorf("point1 missing key %q — stacking needs zero-fill", s.Key)
		}
	}
}

func TestBuildPayoutSeriesNoFoldUnderCap(t *testing.T) {
	t0 := time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)
	rows := []payoutSampleRow{
		{SampledAt: t0, TemplateID: "x", Name: "X", TotalPayout: 5},
		{SampledAt: t0, TemplateID: "y", Name: "Y", TotalPayout: 9},
	}
	got := buildPayoutSeries(rows)
	if len(got.Series) != 2 || got.Series[0].Key != "y" || got.Series[1].Key != "x" {
		t.Fatalf("series = %v, want [y x] ranked by payout with no other fold", got.Series)
	}
	if _, ok := got.Points[0].Values["other"]; ok {
		t.Errorf("unexpected other key when under the cap")
	}
}

func TestBuildPayoutSeriesEmpty(t *testing.T) {
	got := buildPayoutSeries(nil)
	if got.Series == nil || got.Points == nil {
		t.Fatalf("empty input must serialize as [] not null: %+v", got)
	}
	if len(got.Series) != 0 || len(got.Points) != 0 {
		t.Fatalf("want empty response, got %+v", got)
	}
}

func TestAnalyticsTotalsUseTemplateListProjectCounts(t *testing.T) {
	db, err := gorm.Open(duckdb.Open(filepath.Join(t.TempDir(), "analytics.duckdb")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&TemplateSnapshot{}); err != nil {
		t.Fatal(err)
	}
	at := time.Date(2026, time.August, 30, 12, 0, 0, 0, time.UTC)
	rows := []TemplateSnapshot{
		// Project counts come from the template list; the metrics' deployment
		// counts (a different, larger measure) must not leak into "projects".
		{
			SampledAt: at, TemplateID: "current", Projects: 20, ActiveProjects: 8, RecentProjects: 5,
			TotalDeployments: pointerTo(int64(42)), ActiveDeployments: pointerTo(int64(28)), DeploymentsLast90Days: pointerTo(int64(42)),
			TotalEarnings: pointerTo(125.50),
		},
		// A row with no earnings figure is not part of a graded sample.
		{SampledAt: at, TemplateID: "ungraded", Projects: 999, ActiveProjects: 999, RecentProjects: 999, TotalPayout: 999},
	}
	if err := gorm.G[TemplateSnapshot](db).CreateInBatches(t.Context(), &rows, 100); err != nil {
		t.Fatal(err)
	}

	got, err := totalsAt(t.Context(), db, at)
	if err != nil {
		t.Fatal(err)
	}
	if got.Projects != 20 || got.ActiveProjects != 8 || got.RecentProjects != 5 || got.TotalPayout != 125.50 {
		t.Fatalf("totals = %+v", got)
	}
}

func TestTemplateProjectPointsSkipsImportedRowsAndOtherTemplates(t *testing.T) {
	db, err := gorm.Open(duckdb.Open(filepath.Join(t.TempDir(), "projects.duckdb")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&TemplateSnapshot{}); err != nil {
		t.Fatal(err)
	}
	t0 := time.Date(2026, time.September, 10, 12, 0, 0, 0, time.UTC)
	at := func(h int) time.Time { return t0.Add(time.Duration(h) * time.Hour) }
	rows := []TemplateSnapshot{
		{SampledAt: at(-48), TemplateID: "a", Status: "PUBLISHED", Projects: 1}, // before the window
		{SampledAt: at(0), TemplateID: "a", Status: "PUBLISHED", Projects: 10, RecentProjects: 6, ActiveProjects: 4},
		{SampledAt: at(1), TemplateID: "a", Status: "IMPORTED"}, // backfill zeros
		{SampledAt: at(1), TemplateID: "b", Status: "PUBLISHED", Projects: 99},
		{SampledAt: at(2), TemplateID: "a", Status: "PUBLISHED", Projects: 15, RecentProjects: 9, ActiveProjects: 4,
			TotalDeployments: pointerTo(int64(40)), ActiveDeployments: pointerTo(int64(7)),
			TemplateHealth: pointerTo(82.5), TotalPayout: 3.25},
	}
	if err := gorm.G[TemplateSnapshot](db).CreateInBatches(t.Context(), &rows, 100); err != nil {
		t.Fatal(err)
	}

	points, err := templateProjectPoints(t.Context(), db, "a", at(-1))
	if err != nil {
		t.Fatal(err)
	}
	if len(points) != 2 || points[0].Projects != 10 || points[1].Projects != 15 {
		t.Fatalf("points = %+v", points)
	}
	c := buildProjectChanges(points)
	if c.Projects.Current != 15 || *c.Projects.Previous != 10 || c.ActiveProjects.Current != 4 || *c.RecentProjects.Previous != 6 {
		t.Fatalf("change = %+v", c)
	}
	// Only the last sample has running instances: a current value, nothing
	// to compare it with.
	if points[0].Running != nil || c.Running == nil || c.Running.Current != 7 || c.Running.Previous != nil {
		t.Fatalf("running = %+v", c.Running)
	}
	if points[0].Deployments != nil || points[1].Deployments == nil || *points[1].Deployments != 40 {
		t.Fatalf("deployments = %+v", points)
	}
	if points[0].Health != nil || points[1].Health == nil || *points[1].Health != 82.5 || points[1].Kickback != 3.25 {
		t.Fatalf("health and kickback = %+v", points)
	}
	if buildProjectChanges(nil) != nil {
		t.Fatal("empty window should have no change")
	}
}

func TestTemplateProjectPointsMarkSamplesAScoreWindowAfterAProject(t *testing.T) {
	db, err := gorm.Open(duckdb.Open(filepath.Join(t.TempDir(), "projects.duckdb")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&TemplateSnapshot{}); err != nil {
		t.Fatal(err)
	}
	t0 := time.Date(2026, time.December, 2, 12, 0, 0, 0, time.UTC)
	at := func(h int) time.Time { return t0.Add(time.Duration(h) * time.Hour) }
	rows := []TemplateSnapshot{
		{SampledAt: at(-745), TemplateID: "a", Status: "PUBLISHED", Projects: 1},
		{SampledAt: at(-744), TemplateID: "a", Status: "PUBLISHED", Projects: 2}, // a project arrives
		{SampledAt: at(-1), TemplateID: "a", Status: "PUBLISHED", Projects: 2},   // 743 hours on
		{SampledAt: at(0), TemplateID: "a", Status: "PUBLISHED", Projects: 2},    // 744: its deploy is 31 days old
		{SampledAt: at(1), TemplateID: "a", Status: "PUBLISHED", Projects: 2},    // 745: or the score refreshed an hour later
		{SampledAt: at(2), TemplateID: "a", Status: "PUBLISHED", Projects: 2},    // 746
	}
	if err := gorm.G[TemplateSnapshot](db).CreateInBatches(t.Context(), &rows, 100); err != nil {
		t.Fatal(err)
	}
	points, err := templateProjectPoints(t.Context(), db, "a", at(-4))
	if err != nil {
		t.Fatal(err)
	}
	if len(points) != 4 || points[0].Aged || !points[1].Aged || !points[2].Aged || points[3].Aged {
		t.Fatalf("points = %+v", points)
	}
}
