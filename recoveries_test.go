package main

import (
	"testing"
	"time"
)

func TestFindRecoveries(t *testing.T) {
	t0 := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	var ps []healthPoint
	add := func(id string, hours int, health float64, projects int64) {
		ps = append(ps, healthPoint{TemplateID: id, SampledAt: t0.Add(time.Duration(hours) * time.Hour), Health: health, Projects: projects})
	}
	// a: 100, dips to 80, back at 100 after 30 new projects and holds.
	add("a", 0, 100, 10)
	add("a", 1, 96, 10)
	add("a", 2, 80, 12)
	add("a", 30, 92, 30)
	add("a", 40, 100, 42)
	add("a", 60, 100, 45)
	// b: 96, an hour at 100, a deep dip, another hour at 100 (blips), then a
	// deeper dip back to 100 that held 10 h, then fell into a dip that
	// counts so far (7 h, down to 80) and is still under way.
	add("b", 0, 96, 5)
	add("b", 1, 100, 5)
	add("b", 2, 88, 5)
	add("b", 3, 100, 5)
	add("b", 4, 88, 5)
	add("b", 5, 76, 5)
	add("b", 20, 100, 5)
	add("b", 30, 80, 6)
	add("b", 37, 85, 6)
	// d: deep but only 3 hours under 100: a flap, not a recovery.
	add("d", 0, 100, 1)
	add("d", 1, 60, 1)
	add("d", 4, 100, 1)
	add("d", 30, 100, 1)
	// c: under 100 from the first reading, never back.
	add("c", 0, 50, 1)
	add("c", 9, 60, 1)
	// e: back at 100 from a 10 h dip, then flaps that don't count as dips (94
	// for an hour, 60 for two, 70 for an hour a day later, still under way):
	// it still holds.
	add("e", 0, 100, 1)
	add("e", 1, 80, 1)
	add("e", 11, 100, 1)
	add("e", 30, 94, 1)
	add("e", 31, 100, 1)
	add("e", 50, 60, 1)
	add("e", 52, 100, 1)
	add("e", 80, 70, 1)

	got := findRecoveries(ps)
	if len(got) != 3 {
		t.Fatalf("want 3 recoveries, got %+v", got)
	}
	a, b, e := got[0], got[1], got[2]
	if a.TemplateID != "a" || a.Low != 80 || !a.LowAt.Equal(t0.Add(2*time.Hour)) || !a.FellAt.Equal(t0.Add(time.Hour)) ||
		!a.RecoveredAt.Equal(t0.Add(40*time.Hour)) || a.HeldUntil != nil || a.NewProjects != 30 || a.FellBeforeRecords {
		t.Errorf("a: %+v", a)
	}
	// Each 100 between hour 0 and hour 20 lasted an hour, so it is one dip
	// from the first reading: the low is 76.
	if b.TemplateID != "b" || b.Low != 76 || !b.FellAt.Equal(t0) || !b.FellBeforeRecords || !b.RecoveredAt.Equal(t0.Add(20*time.Hour)) ||
		b.HeldUntil == nil || !b.HeldUntil.Equal(t0.Add(30*time.Hour)) || b.NewProjects != 0 {
		t.Errorf("b: %+v", b)
	}
	if e.TemplateID != "e" || !e.RecoveredAt.Equal(t0.Add(11*time.Hour)) || e.HeldUntil != nil || e.Low != 80 {
		t.Errorf("e: %+v", e)
	}
}

func TestPushTaken(t *testing.T) {
	t0 := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	n := func(v int64) *int64 { return &v }
	ps := []healthPoint{
		{SampledAt: t0, Deployments: n(10)},
		{SampledAt: t0.Add(24 * time.Hour), Deployments: n(10)},
		{SampledAt: t0.Add(48 * time.Hour), Deployments: n(11)}, // the daily batch
		{SampledAt: t0.Add(72 * time.Hour), Deployments: n(11)},
	}
	// Pushed at hour 1, back at 100 at hour 30: the deploy shows at hour 48,
	// inside the day after the return.
	if !pushTaken(ps, t0.Add(time.Hour), t0.Add(30*time.Hour)) {
		t.Error("a deploy in the next batch should count")
	}
	// Pushed after that deploy: nobody took it.
	if pushTaken(ps, t0.Add(49*time.Hour), t0.Add(60*time.Hour)) {
		t.Error("no deploy after the push")
	}
	// Pushed at hour 1, back at hour 60: the deploy at hour 48 came long
	// before the return and left health down, so it didn't clear it.
	if pushTaken(ps, t0.Add(time.Hour), t0.Add(60*time.Hour)) {
		t.Error("a deploy well before the return should not count")
	}
	if pushTaken(ps, t0.Add(50*time.Hour), t0.Add(30*time.Hour)) {
		t.Error("a push after the return can't count")
	}
	if pushTaken([]healthPoint{{SampledAt: t0}, {SampledAt: t0.Add(time.Hour), Deployments: n(3)}}, t0, t0) {
		t.Error("an unknown count credits nothing")
	}
}
