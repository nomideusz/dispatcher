package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"
)

func TestParseRawQuery(t *testing.T) {
	now := time.Date(2026, time.October, 5, 12, 0, 0, 0, time.UTC)

	q, err := parseRawQuery(url.Values{}, now)
	if err != nil || q.Limit != defaultRawLimit || q.Since != nil || q.Until != nil {
		t.Fatalf("defaults = %+v, %v", q, err)
	}

	q, err = parseRawQuery(url.Values{"days": {"7"}, "until": {"2026-10-04"}, "limit": {"50"}}, now)
	if err != nil {
		t.Fatal(err)
	}
	if !q.Since.Equal(now.AddDate(0, 0, -7)) || !q.Until.Equal(time.Date(2026, 10, 4, 0, 0, 0, 0, time.UTC)) || q.Limit != 50 {
		t.Fatalf("query = %+v", q)
	}

	q, err = parseRawQuery(url.Values{"since": {"2026-09-01T10:00:00-03:00"}}, now)
	if err != nil || !q.Since.Equal(time.Date(2026, 9, 1, 13, 0, 0, 0, time.UTC)) {
		t.Fatalf("RFC 3339 since = %+v, %v", q.Since, err)
	}

	for _, bad := range []url.Values{
		{"days": {"7"}, "since": {"2026-09-01"}},
		{"days": {"0"}},
		{"limit": {"0"}},
		{"limit": {"10001"}},
		{"since": {"yesterday"}},
		{"since": {"2026-10-02"}, "until": {"2026-10-01"}},
	} {
		if _, err := parseRawQuery(bad, now); err == nil {
			t.Errorf("parseRawQuery(%v) accepted invalid filters", bad)
		}
	}
}

func TestRawSnapshotsFiltersNewestFirstAndFlagsTruncation(t *testing.T) {
	db := rawTestDB(t)
	base := time.Date(2026, time.September, 1, 0, 0, 0, 0, time.UTC)
	rows := []TemplateSnapshot{}
	for i := range 5 {
		at := base.Add(time.Duration(i) * time.Hour)
		rows = append(rows,
			TemplateSnapshot{SampledAt: at, TemplateID: "tpl-a", Code: "alpha", TemplateHealth: pointerTo(float64(90 + i))},
			TemplateSnapshot{SampledAt: at, TemplateID: "tpl-b", Code: "beta"},
		)
	}
	if err := gorm.G[TemplateSnapshot](db).CreateInBatches(t.Context(), &rows, 100); err != nil {
		t.Fatal(err)
	}

	got := serveRaw[TemplateSnapshot](t, testRawHandler(db, "snapshots"), "template=alpha&limit=3")
	if got.Count != 3 || !got.Truncated {
		t.Fatalf("count = %d, truncated = %t", got.Count, got.Truncated)
	}
	for i, row := range got.Rows {
		if row.TemplateID != "tpl-a" || *row.TemplateHealth != float64(94-i) {
			t.Fatalf("row %d = %+v, want tpl-a newest first", i, row)
		}
	}

	got = serveRaw[TemplateSnapshot](t, testRawHandler(db, "snapshots"), "since=2026-09-01T03:00:00Z")
	if got.Count != 4 || got.Truncated {
		t.Fatalf("since filter: count = %d, truncated = %t", got.Count, got.Truncated)
	}

	res := httptest.NewRecorder()
	testRawHandler(db, "snapshots")(res, httptest.NewRequest(http.MethodGet, "/api/raw/snapshots?template=nope", nil))
	if res.Code != http.StatusNotFound {
		t.Fatalf("unknown template status = %d", res.Code)
	}
	res = httptest.NewRecorder()
	testRawHandler(db, "snapshots")(res, httptest.NewRequest(http.MethodGet, "/api/raw/snapshots?limit=abc", nil))
	if res.Code != http.StatusBadRequest || !strings.Contains(res.Body.String(), "limit") {
		t.Fatalf("bad limit: status = %d, body = %s", res.Code, res.Body)
	}
}

func TestRawPayoutsReturnsEveryStoredPayout(t *testing.T) {
	db := rawTestDB(t)
	base := time.Date(2026, time.June, 1, 0, 0, 0, 0, time.UTC)
	payouts := []Payout{}
	for i := range 24 {
		payouts = append(payouts, Payout{
			ID: "wd-" + string(rune('a'+i)), CreatedAt: base.AddDate(0, 0, i*7),
			AmountCents: int64(10000 + i), Status: "COMPLETED", Kind: "cash",
		})
	}
	if err := gorm.G[Payout](db).CreateInBatches(t.Context(), &payouts, 100); err != nil {
		t.Fatal(err)
	}

	got := serveRaw[Payout](t, testRawHandler(db, "payouts"), "")
	if got.Count != len(payouts) || got.Truncated {
		t.Fatalf("count = %d (want %d), truncated = %t", got.Count, len(payouts), got.Truncated)
	}
	if got.Rows[0].ID != payouts[len(payouts)-1].ID {
		t.Fatalf("first row = %s, want the newest payout", got.Rows[0].ID)
	}
}

func serveRaw[T any](t *testing.T, handler http.HandlerFunc, query string) rawResponse[T] {
	t.Helper()
	res := httptest.NewRecorder()
	handler(res, httptest.NewRequest(http.MethodGet, "/api/raw?"+query, nil))
	if res.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body)
	}
	var got rawResponse[T]
	if err := json.Unmarshal(res.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	return got
}

func rawTestDB(t *testing.T) *gorm.DB {
	db := openDB(filepath.Join(t.TempDir(), "raw.duckdb"))
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	return db
}
func testRawHandler(db *gorm.DB, dataset string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) { r.SetPathValue("dataset", dataset); handleRaw(db)(w, r) }
}

func TestRawMarketplace(t *testing.T) {
	db := rawTestDB(t)
	rows := []MarketDay{
		{Day: "2026-12-10", TemplateID: "a", Code: "alpha", WorkspaceID: "w", Projects: 20, RecentProjects: 4},
		{Day: "2026-12-10", TemplateID: "b", Code: "bravo", WorkspaceID: "x", Projects: 20, RecentProjects: 1},
		{Day: "2026-12-10", TemplateID: "c", Code: "redis", WorkspaceID: "x", Projects: 90, RecentProjects: 5},
		{Day: "2026-12-11", TemplateID: "a", Code: "renamed", WorkspaceID: "w", Projects: 22, RecentProjects: 6},
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	market := testRawHandler(db, "market")
	got := serveRaw[rawMarketDay](t, market, "template=renamed&workspace=w&until=2026-12-11")
	if got.Count != 1 {
		t.Fatalf("market %+v", got)
	}
	a := got.Rows[0]
	if a.Code != "alpha" || a.CFirst != 2 || a.CLast != 2 || a.PFirst == nil || *a.PFirst != 1 || *a.PLast != 2 || a.Projects != 20 {
		t.Fatalf("ranks %+v", a)
	}
	page := serveRaw[rawMarketDay](t, market, "limit=1&offset=2")
	if page.Count != 1 || page.Rows[0].TemplateID != "b" || !page.Truncated {
		t.Fatalf("page %+v", page)
	}
	builtin := serveRaw[rawMarketDay](t, market, "template=redis")
	if builtin.Count != 1 || builtin.Rows[0].PFirst != nil || builtin.Rows[0].PLast != nil {
		t.Fatalf("builtin %+v", builtin)
	}
	at := time.Date(2026, 12, 10, 1, 0, 0, 0, time.UTC)
	results := []SearchRank{
		{SampledAt: at, Query: "test & query", TemplateID: "c", Code: "redis", Position: 1},
		{SampledAt: at, Query: "test & query", TemplateID: "a", Code: "alpha", Position: 2},
		{SampledAt: at, Query: "empty", Position: 0},
	}
	if err := db.Create(&results).Error; err != nil {
		t.Fatal(err)
	}
	search := testRawHandler(db, "search")
	ranks := serveRaw[SearchRank](t, search, "query=Test+%26+Query&template=alpha")
	if ranks.Count != 1 || ranks.Rows[0].Position != 2 || ranks.Rows[0].TemplateID != "a" {
		t.Fatalf("search %+v", ranks)
	}
	if empty := serveRaw[SearchRank](t, search, "query=empty"); empty.Count != 1 || empty.Rows[0].Position != 0 {
		t.Fatalf("empty search %+v", empty)
	}
}

func TestRawEdits(t *testing.T) {
	db := rawTestDB(t)
	at := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	snapshots := []TemplateSnapshot{}
	for i := range 5 {
		s := TemplateSnapshot{SampledAt: at.Add(time.Duration(i-2) * time.Hour), TemplateID: "a", Code: "alpha", Status: "PUBLISHED", Name: "Alpha"}
		if i >= 1 {
			s.ListingDescription = pointerTo("first")
		}
		if i >= 2 {
			s.Code = "beta"
			s.ListingDescription = pointerTo("")
			s.Name = "Beta"
		}
		if i == 3 {
			s.Status = "IMPORTED"
			s.Name = "ignore"
		}
		snapshots = append(snapshots, s)
	}
	if err := db.Create(&snapshots).Error; err != nil {
		t.Fatal(err)
	}
	for _, filter := range []string{"", "since=2026-12-10&template=beta", "template=a"} {
		got := serveRaw[rawChange](t, testRawHandler(db, "changes"), filter)
		if got.Count != 1 || !got.Rows[0].SampledAt.Equal(at) || got.Rows[0].OldCode != "alpha" || got.Rows[0].Code != "beta" || *got.Rows[0].OldDescription != "first" || *got.Rows[0].Description != "" {
			t.Fatalf("changes %+v", got)
		}
	}
	body := "| Changed (UTC) | Template code | Change | Search |\n|---|---|---|---|\n| 2026-12-10 | alpha | Icon | Alpha |\n| 2026-12-09 | other | Name | Beta |"
	note := ResearchNote{Title: "test", Kind: "experiment", Body: body, Status: "running"}
	if err := db.Create(&note).Error; err != nil {
		t.Fatal(err)
	}
	experiments := testRawHandler(db, "experiments")
	edits := serveRaw[experimentEdit](t, experiments, "template=a&query=alpha&since=2026-12-10&until=2026-12-11")
	if edits.Count != 1 || edits.Rows[0].NoteID != note.ID || edits.Rows[0].Change != "Icon" {
		t.Fatalf("experiment %+v", edits)
	}
	if renamed := serveRaw[experimentEdit](t, experiments, "template=beta"); renamed.Count != 1 || renamed.Rows[0].Code != "alpha" {
		t.Fatalf("alias %+v", renamed)
	}
	if none := serveRaw[experimentEdit](t, experiments, "offset=99"); none.Count != 0 || none.Rows == nil {
		t.Fatalf("empty %+v", none)
	}
}

func TestRawRejectsInvalidReads(t *testing.T) {
	for _, path := range []string{"credentials", "snapshots?offset=-1", "search?days=3&days=4", "payouts?template=a", "experiments?workspace=w", "snapshots?limit=1;template=a"} {
		w := httptest.NewRecorder()
		mux := http.NewServeMux()
		mux.Handle("GET /api/raw/{dataset}", handleRaw(nil))
		mux.ServeHTTP(w, httptest.NewRequest("GET", "/api/raw/"+path, nil))
		if w.Code != 400 {
			t.Fatalf("%s returned %d", path, w.Code)
		}
	}
}
