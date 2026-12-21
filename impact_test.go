package main

import (
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"
)

func TestImpactWatch(t *testing.T) {
	days := make([]impactDay, 34)
	for i := range days {
		days[i].Complete = i < 33
		days[i].Projects = pointerTo(int64(0))
		if i < 28 && i%4 == 3 {
			*days[i].Projects = 3
		}
	}
	if w := quietWatch(days, projectsOn); w == nil || w.Days != 5 || w.Previous28 != 21 || w.Expected != 3.75 {
		t.Fatalf("quiet: %+v", w)
	}
	for i := range days {
		days[i].Deployments = days[i].Projects
	}
	days[33].Projects = pointerTo(int64(1))
	if quietWatch(days, deploymentsOn) == nil {
		t.Fatal("the slower deployment count should be evaluated separately")
	}
	if quietWatch(days, projectsOn) != nil {
		t.Fatal("already recovered today")
	}
	days[33].Projects = pointerTo(int64(0))
	days[20].Complete = false
	if quietWatch(days, projectsOn) != nil {
		t.Fatal("incomplete baseline")
	}
	days[20].Complete = true
	for i := range days[:28] {
		*days[i].Projects = 0
	}
	*days[27].Projects = 33
	if quietWatch(days, projectsOn) != nil {
		t.Fatal("launch spike")
	}
}

func TestImpactHistory(t *testing.T) {
	db := openDB(filepath.Join(t.TempDir(), "impact.duckdb"))
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	today := time.Date(2026, 12, 20, 0, 0, 0, 0, time.UTC)
	day := func(i int) time.Time { return today.AddDate(0, 0, i) }
	var rows []TemplateSnapshot
	for i := -32; i <= 0; i++ {
		for h := 0; h < 24; h++ {
			if i == 0 && h > 2 {
				break
			}
			desc := "old"
			if i >= -15 {
				desc = "new"
			}
			p := int64(100 + i)
			if i >= -15 {
				p += 50
			}
			if i > -15 {
				p += int64(i + 15)
			}
			r := TemplateSnapshot{SampledAt: day(i).Add(time.Duration(h) * time.Hour), TemplateID: "a", Code: "test", Name: "A", Status: "PUBLISHED", Projects: p, TotalDeployments: pointerTo(p * 3), TemplateHealth: pointerTo(100.0), ListingDescription: &desc}
			if i == 0 {
				r.TemplateHealth = nil
			}
			rows = append(rows, r)
		}
	}
	if err := db.CreateInBatches(rows, 100).Error; err != nil {
		t.Fatal(err)
	}
	market := []MarketDay{
		{Day: "2026-12-19", TemplateID: "a", Code: "test", Projects: 100, RecentProjects: 4},
		{Day: "2026-12-19", TemplateID: "b", Code: "redis", Projects: 500, RecentProjects: 4},
		{Day: "2026-12-19", TemplateID: "c", Code: "other", Projects: 99, RecentProjects: 5},
	}
	if err := db.Create(&market).Error; err != nil {
		t.Fatal(err)
	}
	searches := []SearchRank{
		{Query: "app", TemplateID: "a", SampledAt: day(-2), Position: 4},
		{Query: "app", TemplateID: "b", SampledAt: day(-1), Position: 1},
	}
	if err := db.Create(&searches).Error; err != nil {
		t.Fatal(err)
	}
	note := ResearchNote{Kind: "experiment", Status: "running", Body: "| Changed (UTC) | Template code | Change | Search |\n|---|---|---|---|\n| 2026-12-06 | test | Icon | app |\n| 2026-12-05 | test | Description | app |"}
	if err := db.Create(&note).Error; err != nil {
		t.Fatal(err)
	}
	now := today.Add(3 * time.Hour)
	data, err := loadImpact(db, now, 14, "test", "app", "")
	if err != nil {
		t.Fatal(err)
	}
	if data.Stale || len(data.Templates) != 1 {
		t.Fatalf("response: %+v", data)
	}
	a := data.Templates[0]
	if len(a.Changes) != 2 || a.Changes[0].NoteID != note.ID || a.Changes[0].After != nil {
		t.Fatalf("changes: %+v", a.Changes)
	}
	c := a.Changes[1]
	if len(c.Edits) != 1 || c.Edits[0].Name != nil || *c.Edits[0].Description != (impactText{"old", "new"}) {
		t.Fatalf("note replaced observed text: %+v", c.Edits)
	}
	if c.NoteID != note.ID || c.Change != "Description" || !c.Overlap || c.Before == nil || c.After == nil || c.Before.Projects != 14 || c.After.Projects != 28 || *c.After.Deployments != 84 {
		t.Fatalf("window: %+v", c)
	}
	d := a.Days[len(a.Days)-4:]
	if d[0].Search != nil || *d[1].Search != 4 || *d[2].Search != 0 || d[3].Health != nil || d[3].Complete || len(a.Keywords) != 1 {
		t.Fatalf("daily: %+v", d)
	}
	if d[1].Catalog != nil || *d[2].Catalog != (rankRange{2, 3}) || *d[2].Popular != (rankRange{1, 1}) {
		t.Fatalf("market: %+v %+v", d[2].Catalog, d[2].Popular)
	}
	picked, err := loadImpact(db, now, 7, "test", "", "2026-12-05")
	if err != nil {
		t.Fatal(err)
	}
	detail := picked.Templates[0]
	if detail.SearchQuery != "app" || len(detail.Changes) != 3 {
		t.Fatalf("default query or selected date: %+v", detail.Changes)
	}
	chosen := detail.Changes[2]
	if chosen.Change != "Selected date" || chosen.Before.Projects != 7 || chosen.After.Projects != 14 {
		t.Fatalf("manual comparison: %+v", chosen)
	}
	missing, err := loadImpact(db, now, 14, "not-published", "", "")
	if err != nil || len(missing.Templates) != 0 {
		t.Fatalf("other template leaked into detail: %v", err)
	}
	// A four-hour pause inside a UTC day retains the counter delta.
	if err := db.Where("sampled_at > ? AND sampled_at < ?", day(-20).Add(15*time.Hour), day(-20).Add(19*time.Hour)).Delete(&TemplateSnapshot{}).Error; err != nil {
		t.Fatal(err)
	}
	gapped, err := loadImpact(db, now, 14, "test", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if before := gapped.Templates[0].Changes[1].Before; before == nil || !before.ShortGap || before.Projects != 14 {
		t.Fatalf("short gap suppressed the baseline: %+v", before)
	}
	if err := db.Where("sampled_at >= ? AND sampled_at < ?", day(-3), day(-2)).Delete(&TemplateSnapshot{}).Error; err != nil {
		t.Fatal(err)
	}
	data, err = loadImpact(db, now.Add(6*time.Hour), 7, "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if !data.Stale || data.Templates[0].Days != nil || data.Templates[0].Changes[1].After == nil {
		t.Fatal("stale or valid 7-day window")
	}
	data, err = loadImpact(db, now, 14, "test", "app", "")
	if err != nil {
		t.Fatal(err)
	}
	if data.Templates[0].Changes[1].After != nil {
		t.Fatal("gap counted as zero")
	}
	rec := httptest.NewRecorder()
	handleImpact(db)(rec, httptest.NewRequest("GET", "/api/analytics/impact?window=6", nil))
	if rec.Code != 400 || !json.Valid(rec.Body.Bytes()) {
		t.Fatal(rec.Body.String())
	}
}

func TestImpactListingEdits(t *testing.T) {
	db := openDB(filepath.Join(t.TempDir(), "edits.duckdb"))
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	now := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	snapshot := func(offset int, name string, desc *string) TemplateSnapshot {
		return TemplateSnapshot{SampledAt: now.Add(time.Duration(offset) * time.Hour), TemplateID: "a", Code: "app", Name: name, ListingDescription: desc, Status: "PUBLISHED"}
	}
	rows := []TemplateSnapshot{
		snapshot(-25, "Original", nil),
		snapshot(-24, "Original", pointerTo("First")),
		snapshot(-2, "Draft", pointerTo("")),
		snapshot(-1, "Original", pointerTo("Final")),
		snapshot(0, "Original", pointerTo("Final")),
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	for _, code := range []string{"", "app"} {
		data, err := loadImpact(db, now, 7, code, "", "")
		if err != nil {
			t.Fatal(err)
		}
		c := data.Templates[0].Changes
		if len(c) != 1 || c[0].Change != "Name, Description" || len(c[0].Edits) != 2 {
			t.Fatalf("expected one comparison with both edits and no change for initial tracking: %+v", c)
		}
		first, last := c[0].Edits[0], c[0].Edits[1]
		if first.Time != "10:00" || *first.Name != (impactText{"Original", "Draft"}) || *first.Description != (impactText{"First", ""}) ||
			last.Time != "11:00" || *last.Name != (impactText{"Draft", "Original"}) || *last.Description != (impactText{"", "Final"}) {
			t.Fatalf("wrong transitions: %+v", c[0].Edits)
		}
	}
}

func TestImpactDescriptionEvidence(t *testing.T) {
	summary := ResearchNote{ID: 8, Body: "[Prior edits](/research?open=note:5) and [First edits](/research?open=note:6) and [more](/research?open=note:7)\n" +
		"| Changed (UTC) | Template code | Change | Search |\n" +
		"| 2026-12-20 | a | Description | one |\n| 2026-12-20 | b | Description | two |\n| 2026-12-20 | c | Description | three |"}
	notes := []ResearchNote{
		{ID: 5, Body: "19 December 2026, 12:00 UTC.\n### [C](https://railway.com/deploy/c)\n- Before — unrelated\n- Live — other"},
		{ID: 6, Body: "20 December 2026, 12:00 UTC.\n### [A](https://railway.com/deploy/a)\r\n- Before — first\r\n- Draft — skip\r\n- Live — second"},
		{ID: 7, Body: "20 December 2026, 13:00 UTC.\n| [B](https://railway.com/deploy/b) |\n### B\n- Before — old\n- Kept — final\n### C\n- Before — incomplete"},
		summary,
	}
	byCode := map[string]*impactTemplate{"a": {}, "b": {}, "c": {}}
	addExperimentRows(notes, byCode, "2026-12-19", "2026-12-21")
	a, b, c := byCode["a"].Changes[0], byCode["b"].Changes[0], byCode["c"].Changes[0]
	if a.NoteID != 8 || len(a.Edits) != 1 || a.Edits[0].NoteID != 6 || *a.Edits[0].Description != (impactText{"first", "second"}) ||
		len(b.Edits) != 1 || b.Edits[0].NoteID != 7 || *b.Edits[0].Description != (impactText{"old", "final"}) || len(c.Edits) > 0 {
		t.Fatalf("incorrect source notes: %+v %+v %+v", a, b, c)
	}
}
