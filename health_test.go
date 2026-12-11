package main

import (
	"path/filepath"
	"testing"
	"time"

	duckdb "github.com/vogo/duckdb/v2"
	"gorm.io/gorm"
)

func TestHealthSeriesTakesEachDaysLastScoredReading(t *testing.T) {
	db, err := gorm.Open(duckdb.Open(filepath.Join(t.TempDir(), "health.duckdb")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&TemplateSnapshot{}); err != nil {
		t.Fatal(err)
	}
	day := time.Date(2026, time.November, 1, 0, 0, 0, 0, time.UTC)
	at := func(d, h int) time.Time { return day.AddDate(0, 0, d).Add(time.Duration(h) * time.Hour) }
	rows := []TemplateSnapshot{
		{SampledAt: at(-30, 7), TemplateID: "a", Status: "PUBLISHED", Projects: 1, TemplateHealth: pointerTo(99.0)}, // before the window
		{SampledAt: at(0, 1), TemplateID: "a", Status: "PUBLISHED", Projects: 5, TemplateHealth: pointerTo(80.0), TotalDeployments: pointerTo(int64(9))},
		{SampledAt: at(0, 23), TemplateID: "a", Status: "PUBLISHED", Projects: 6}, // metrics failed late in the day
		{SampledAt: at(1, 5), TemplateID: "a", Status: "PUBLISHED", Projects: 6, TemplateHealth: pointerTo(70.0), TotalDeployments: pointerTo(int64(10))},
		{SampledAt: at(1, 6), TemplateID: "a", Status: "IMPORTED"}, // backfill zeros
		{SampledAt: at(1, 7), TemplateID: "b", Status: "PUBLISHED"},
	}
	if err := gorm.G[TemplateSnapshot](db).CreateInBatches(t.Context(), &rows, 100); err != nil {
		t.Fatal(err)
	}

	got, err := healthDayRows(t.Context(), db, at(-10, 0))
	if err != nil {
		t.Fatal(err)
	}
	s := buildHealthSeries(got)
	if len(s.Days) != 2 || s.Days[0] != "2026-11-01" || s.Days[1] != "2026-11-02" || len(s.Templates) != 2 {
		t.Fatalf("series = %+v", s)
	}
	a, b := s.Templates[0], s.Templates[1]
	if a.TemplateID != "a" || *a.Health[0] != 80 || *a.Projects[0] != 6 || *a.Deployments[0] != 9 || *a.Health[1] != 70 || *a.Deployments[1] != 10 {
		t.Fatalf("a = %+v", a)
	}
	// b has no sample on the first day and no score on the second.
	if b.TemplateID != "b" || b.Projects[0] != nil || b.Health[1] != nil || *b.Projects[1] != 0 {
		t.Fatalf("b = %+v", b)
	}
}

func TestHealthSeriesSplitsMovesByWhetherAProjectArrived(t *testing.T) {
	db, err := gorm.Open(duckdb.Open(filepath.Join(t.TempDir(), "health.duckdb")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&TemplateSnapshot{}); err != nil {
		t.Fatal(err)
	}
	day := time.Date(2026, time.November, 1, 0, 0, 0, 0, time.UTC)
	at := func(h int) time.Time { return day.Add(time.Duration(h) * time.Hour) }
	sample := func(h, projects int, health float64) TemplateSnapshot {
		return TemplateSnapshot{SampledAt: at(h), TemplateID: "a", Status: "PUBLISHED", Projects: int64(projects), TemplateHealth: pointerTo(health)}
	}
	rows := []TemplateSnapshot{
		sample(1, 5, 100),
		sample(2, 6, 96),  // a new project and a fall: -4 with new
		sample(3, 6, 84),  // no new project: -12 without
		sample(4, 6, 88),  // +4 without
		sample(9, 7, 50),  // across a 5-hour gap: neither
		sample(10, 7, 50), // no move
	}
	if err := gorm.G[TemplateSnapshot](db).CreateInBatches(t.Context(), &rows, 100); err != nil {
		t.Fatal(err)
	}
	got, err := healthDayRows(t.Context(), db, day)
	if err != nil {
		t.Fatal(err)
	}
	a := buildHealthSeries(got).Templates[0]
	if *a.Low[0] != 50 || *a.ChangeWithNew[0] != -4 || *a.ChangeWithout[0] != -8 {
		t.Fatalf("low %v, with new %v, without %v", *a.Low[0], *a.ChangeWithNew[0], *a.ChangeWithout[0])
	}
}

func TestHealthSeriesCountsWakesAndDips(t *testing.T) {
	db, err := gorm.Open(duckdb.Open(filepath.Join(t.TempDir(), "health.duckdb")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&TemplateSnapshot{}); err != nil {
		t.Fatal(err)
	}
	day := time.Date(2026, time.November, 1, 0, 0, 0, 0, time.UTC)
	sample := func(id string, h, projects int, health float64) TemplateSnapshot {
		return TemplateSnapshot{SampledAt: day.Add(time.Duration(h) * time.Hour), TemplateID: id, Status: "PUBLISHED", Projects: int64(projects), TemplateHealth: pointerTo(health)}
	}
	rows := []TemplateSnapshot{
		// Asleep at 0, awake for an hour, then for three: two wakes.
		sample("sleeper", 0, 1, 0), sample("sleeper", 1, 1, 100), sample("sleeper", 2, 1, 0),
		sample("sleeper", 9, 1, 0), sample("sleeper", 10, 1, 100), sample("sleeper", 11, 1, 100), sample("sleeper", 12, 1, 100), sample("sleeper", 13, 1, 0),
		// Up at 100 and down for an hour: a dip, not a wake.
		sample("restarter", 0, 1, 100), sample("restarter", 1, 1, 50), sample("restarter", 2, 1, 100),
		// A rise that holds, and one in an hour a project arrived: neither.
		sample("fixed", 0, 1, 50), sample("fixed", 1, 1, 100), sample("fixed", 2, 1, 100), sample("fixed", 3, 1, 100),
		sample("fixed", 4, 1, 100), sample("fixed", 5, 1, 100), sample("fixed", 6, 1, 100), sample("fixed", 7, 1, 100), sample("fixed", 8, 1, 50),
		sample("arrival", 0, 1, 50), sample("arrival", 1, 2, 75), sample("arrival", 2, 2, 50),
	}
	if err := gorm.G[TemplateSnapshot](db).CreateInBatches(t.Context(), &rows, 100); err != nil {
		t.Fatal(err)
	}
	got, err := healthDayRows(t.Context(), db, day)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string][2]int64{"sleeper": {2, 0}, "restarter": {0, 1}, "fixed": {0, 0}, "arrival": {0, 0}}
	for _, s := range buildHealthSeries(got).Templates {
		if w := want[s.TemplateID]; *s.Wakes[0] != w[0] || *s.Dips[0] != w[1] {
			t.Errorf("%s: wakes %d, dips %d, want %v", s.TemplateID, *s.Wakes[0], *s.Dips[0], w)
		}
	}
}

func TestHealthSeriesMarksMovesAScoreWindowAfterAProject(t *testing.T) {
	db, err := gorm.Open(duckdb.Open(filepath.Join(t.TempDir(), "health.duckdb")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&TemplateSnapshot{}); err != nil {
		t.Fatal(err)
	}
	day := time.Date(2026, time.December, 2, 0, 0, 0, 0, time.UTC)
	sample := func(id string, h, projects int, health float64) TemplateSnapshot {
		return TemplateSnapshot{SampledAt: day.Add(time.Duration(h) * time.Hour), TemplateID: id, Status: "PUBLISHED", Projects: int64(projects), TemplateHealth: pointerTo(health)}
	}
	rows := []TemplateSnapshot{
		// A project arrived 744 hours before a fall: its deploy turned 31 days
		// old in that hour. The fall five hours later is something else.
		sample("slow", 5-745, 1, 100), sample("slow", 5-744, 2, 100),
		sample("slow", 4, 2, 100), sample("slow", 5, 2, 50),
		sample("slow", 9, 2, 50), sample("slow", 10, 2, 25),
		// The same fall 30 days after the arrival isn't one.
		sample("month", 5-721, 1, 100), sample("month", 5-720, 2, 100),
		sample("month", 4, 2, 100), sample("month", 5, 2, 50),
		// 25 projects since: that deploy was already out of the latest 25.
		sample("busy", 5-745, 1, 100), sample("busy", 5-744, 2, 100),
		sample("busy", 3, 2, 100), sample("busy", 4, 27, 100), sample("busy", 5, 27, 50),
	}
	if err := gorm.G[TemplateSnapshot](db).CreateInBatches(t.Context(), &rows, 100); err != nil {
		t.Fatal(err)
	}
	got, err := healthDayRows(t.Context(), db, day)
	if err != nil {
		t.Fatal(err)
	}
	s := buildHealthSeries(got)
	if len(s.Days) != 1 || s.Days[0] != "2026-12-02" {
		t.Fatalf("days = %v: the samples read for the window aren't rows", s.Days)
	}
	want := map[string][2]float64{"slow": {-75, -50}, "month": {-50, 0}, "busy": {-50, 0}}
	for _, a := range s.Templates {
		w := want[a.TemplateID]
		aged := 0.0
		if a.ChangeAged[0] != nil {
			aged = *a.ChangeAged[0]
		}
		if *a.ChangeWithout[0] != w[0] || aged != w[1] {
			t.Errorf("%s: without %v, aged %v, want %v", a.TemplateID, *a.ChangeWithout[0], aged, w)
		}
	}
}
