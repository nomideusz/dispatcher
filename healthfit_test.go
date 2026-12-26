package main

import (
	"path/filepath"
	"reflect"
	"testing"
	"time"

	duckdb "github.com/vogo/duckdb/v2"
	"gorm.io/gorm"
)

func TestHealthFitReadsEachHourOnce(t *testing.T) {
	db, err := gorm.Open(duckdb.Open(filepath.Join(t.TempDir(), "fit.duckdb")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if raw, err := db.DB(); err == nil {
		t.Cleanup(func() { raw.Close() })
	}
	if err := db.AutoMigrate(&TemplateSnapshot{}); err != nil {
		t.Fatal(err)
	}
	start := time.Now().UTC().Truncate(time.Hour).Add(-20 * 24 * time.Hour)
	var rows []TemplateSnapshot
	for h := range 400 {
		at := start.Add(time.Duration(h) * time.Hour)
		busy := TemplateSnapshot{SampledAt: at, TemplateID: "busy", Status: "PUBLISHED", Services: 1, Projects: int64(h / 8), TemplateHealth: pointerTo(100.0)}
		if h < 8 {
			busy.TemplateHealth = nil
		}
		if h >= 320 { // the project of hour 320 came up down, ten arrived since
			busy.TemplateHealth = pointerTo(96.0)
		}
		rows = append(rows, busy)
		if h%200 == 0 {
			rows = append(rows, TemplateSnapshot{SampledAt: at, TemplateID: "unscored", Status: "PUBLISHED", Services: 1},
				TemplateSnapshot{SampledAt: at, TemplateID: "gone", Status: "UNPUBLISHED", Services: 1, TemplateHealth: pointerTo(50.0)})
		}
	}
	insert := func(rows []TemplateSnapshot) {
		if err := gorm.G[TemplateSnapshot](db).CreateInBatches(t.Context(), &rows, 500); err != nil {
			t.Fatal(err)
		}
	}
	insert(rows[:300])
	split := &healthFitter{}
	if _, err := split.healthFit(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	insert(rows[300:])
	got, err := split.healthFit(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Templates) != 1 || got.Templates[0].TemplateID != "busy" {
		t.Fatalf("templates = %+v", got.Templates)
	}
	b := got.Templates[0]
	if b.Counted != 25 || b.Down != 1 || len(b.Deploys) != 25 || b.ToFloor != nil {
		t.Fatalf("busy = %+v", b)
	}
	if b.ToFull == nil || b.ToFull.Projects != 16 || b.ToFull.Days == nil || b.ToFull.Chance == nil {
		t.Fatalf("to 100 = %+v", b.ToFull)
	}
	if len(b.Path) != fitPath+1 || b.Path[0] != 96 || b.Path[16] < 99.5 || b.PathFails[16] >= b.Path[16] {
		t.Fatalf("path = %v, %v", b.Path, b.PathFails)
	}
	m := b.Moves[len(b.Moves)-1]
	if m.Cause != "newDown" || m.MadeAt == nil || !m.MadeAt.Equal(m.At) || !m.At.Equal(start.Add(320*time.Hour)) {
		t.Fatalf("move = %+v", m)
	}
	// Reading it in one go says the same, and asking again with nothing new.
	whole, err := (&healthFitter{}).healthFit(t.Context(), db)
	if err != nil || !reflect.DeepEqual(whole, got) {
		t.Fatalf("in one go: %+v, want %+v (%v)", whole, got, err)
	}
	if again, _ := split.healthFit(t.Context(), db); !reflect.DeepEqual(again, got) {
		t.Fatal("changed with no new sample")
	}
}
