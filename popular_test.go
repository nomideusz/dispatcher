package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"
)

func readPopular(t *testing.T, handler http.HandlerFunc, query string) popularResponse {
	t.Helper()
	rec := httptest.NewRecorder()
	handler(rec, httptest.NewRequest(http.MethodGet, "/api/popular"+query, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("%s: %d %s", query, rec.Code, rec.Body.String())
	}
	var result popularResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	return result
}

func TestPopularTemplates(t *testing.T) {
	db := rawTestDB(t)
	handler := handlePopular(db)
	empty := readPopular(t, handler, "")
	if empty.FetchedAt != nil || empty.Templates == nil || empty.Categories == nil || empty.Total != 0 {
		t.Fatalf("before the first snapshot: %+v", empty)
	}

	at := time.Date(2026, 12, 27, 6, 20, 0, 0, time.UTC)
	rows := []MarketTemplate{
		{ID: "a", Name: "Agent", Code: "agent", Category: "AI/ML", Projects: 500, RecentProjects: 8},
		{ID: "b", Name: "Agent", Code: "agent-2", Category: "AI/ML", Creator: "Alex", RecentProjects: 25},
		{ID: "c", Name: "Redis", Code: "redis", Category: "Storage", RecentProjects: 30},
		{ID: "d", Name: "Blog", Code: "blog", Category: "Other", RecentProjects: 8},
		{ID: "e", Name: "Site", Code: "site", ActiveProjects: 99},
	}
	for i := range rows {
		rows[i].FetchedAt = at
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	all := readPopular(t, handler, "")
	if all.FetchedAt == nil || !all.FetchedAt.Equal(at) || all.Total != 5 || len(all.Templates) != 5 ||
		len(all.Categories) != 3 || all.Categories[1].Category != "Other" || all.Categories[1].Count != 2 {
		t.Fatalf("snapshot: %+v", all)
	}
	for i, id := range []string{"c", "b", "a", "d", "e"} {
		if got := all.Templates[i]; got.ID != id || got.Rank != []int{1, 2, 3, 3, 5}[i] {
			t.Fatalf("order and ties: %+v", all.Templates)
		}
	}
	other := readPopular(t, handler, "?category=Other")
	if other.Total != 2 || other.Templates[1].Category != "Other" || other.Templates[1].RecentProjects != 0 {
		t.Fatalf("missing category: %+v", other)
	}
	ai := readPopular(t, handler, "?category=AI%2FML")
	if ai.Total != 2 || ai.Templates[0].Rank != 1 || ai.Templates[0].ID != "b" || ai.Templates[1].Rank != 2 {
		t.Fatalf("within a category: %+v", ai)
	}
	search := readPopular(t, handler, "?q=ALEX")
	if search.Total != 1 || search.Templates[0].Rank != 2 || len(search.Categories) != 3 || search.Categories[2].Count != 0 {
		t.Fatalf("search within ranking: %+v", search)
	}
	none := readPopular(t, handler, "?category=Storage&q=agent")
	if none.Total != 0 || len(none.Templates) != 0 || none.Categories[0].Count != 2 || none.FetchedAt == nil {
		t.Fatalf("no matches in this category: %+v", none)
	}
}

func TestPopularPreviousRank(t *testing.T) {
	db := rawTestDB(t)
	handler := handlePopular(db)
	at := time.Date(2026, 12, 27, 6, 20, 0, 0, time.UTC)
	rows := []MarketTemplate{
		{ID: "a", Name: "Renamed", Category: "AI", RecentProjects: 30, FetchedAt: at},
		{ID: "b", Name: "Moved", Category: "AI", RecentProjects: 20, FetchedAt: at},
		{ID: "c", Name: "New", Category: "AI", RecentProjects: 10, FetchedAt: at},
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if err := saveMarketDay(db, rows); err != nil {
		t.Fatal(err)
	}
	if first := readPopular(t, handler, ""); first.PreviousDay != nil || first.Templates[0].PreviousRank != nil ||
		first.Templates[0].PreviousRecentProjects != nil || first.Templates[0].RecentProjectsChange != nil {
		t.Fatalf("same day is not a comparison: %+v", first)
	}
	const day = "2026-12-25"
	if err := db.Create(&[]MarketDay{
		{Day: "2026-12-24", TemplateID: "c", Category: "AI", RecentProjects: 100},
		{Day: day, TemplateID: "gone", Category: "AI", RecentProjects: 50},
		{Day: day, TemplateID: "b", Category: "Tools", RecentProjects: 40},
		{Day: day, TemplateID: "a", Name: "Original", Category: "AI", RecentProjects: 10},
		{Day: day, TemplateID: "tie", Category: "AI", RecentProjects: 10},
	}).Error; err != nil {
		t.Fatal(err)
	}
	for query, want := range map[string]int{"?q=Renamed": 3, "?category=AI&q=Renamed": 2} {
		got := readPopular(t, handler, query)
		row := got.Templates[0]
		if got.PreviousDay == nil || *got.PreviousDay != day || row.Rank != 1 || row.PreviousRank == nil || *row.PreviousRank != want {
			t.Errorf("%s: expected previous rank %d on %s, got %+v", query, want, day, got)
		}
	}
	got := readPopular(t, handler, "?category=AI")
	if got.Templates[1].PreviousRank != nil || got.Templates[2].PreviousRank != nil {
		t.Errorf("no prior position in AI: %+v", got)
	}
	for i, previous := range []int64{10, 40} {
		row := got.Templates[i]
		if row.PreviousRecentProjects == nil || *row.PreviousRecentProjects != previous ||
			row.RecentProjectsChange == nil || *row.RecentProjectsChange != row.RecentProjects-previous {
			t.Errorf("wrong project comparison for %s", row.ID)
		}
	}
	if row := got.Templates[2]; row.PreviousRecentProjects != nil || row.RecentProjectsChange != nil {
		t.Error("new listing should have no comparison")
	}
	for sort, first := range map[string]string{
		"previousRank": "b", "-previousRank": "a",
		"previousRecentProjects": "a", "-previousRecentProjects": "b",
		"recentProjectsChange": "b", "-recentProjectsChange": "a",
	} {
		got := readPopular(t, handler, "?sort="+sort)
		if got.Templates[0].ID != first || got.Templates[2].ID != "c" || got.Templates[2].PreviousRank != nil {
			t.Errorf("sort %s: %+v", sort, got)
		}
	}
	if err := db.Create(&MarketDay{Day: day, TemplateID: "c", Category: "AI", RecentProjects: 0}).Error; err != nil {
		t.Fatal(err)
	}
	row := readPopular(t, handler, "?q=New").Templates[0]
	if row.PreviousRecentProjects == nil || *row.PreviousRecentProjects != 0 || row.RecentProjectsChange == nil || *row.RecentProjectsChange != 10 {
		t.Error("a previous count of zero should still yield a change")
	}
}

func TestPopularOwnership(t *testing.T) {
	db := rawTestDB(t)
	handler := handlePopular(db)
	if err := db.Create(&[]TemplateSnapshot{
		{TemplateID: "known"}, {TemplateID: "legacy"},
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&[]MarketTemplate{
		{ID: "known", WorkspaceID: "ours", Creator: "Two Workspaces", Category: "Storage"},
		{ID: "new", Name: "Fresh", WorkspaceID: "ours", Creator: "Two Workspaces", Category: "AI"},
		{ID: "other", WorkspaceID: "theirs", Creator: "Two Workspaces", Category: "AI"},
		{ID: "legacy"}, {ID: "unknown"},
	}).Error; err != nil {
		t.Fatal(err)
	}
	all := readPopular(t, handler, "")
	want := map[string]bool{"known": true, "new": true, "legacy": true}
	if all.Total != 5 {
		t.Fatalf("unexpected total: %d", all.Total)
	}
	for _, row := range all.Templates {
		if row.Ours != want[row.ID] {
			t.Errorf("%s: ours = %t", row.ID, row.Ours)
		}
	}
	// The sampled listing is outside both the category and search results.
	if got := readPopular(t, handler, "?category=AI&q=fresh"); got.Total != 1 || !got.Templates[0].Ours {
		t.Fatalf("filtered ownership: %+v", got)
	}
}

func TestPopularLanguagesAndCategoryRanks(t *testing.T) {
	db := rawTestDB(t)
	handler := handlePopular(db)
	if err := db.Create(&TemplateSnapshot{TemplateID: "a"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&[]MarketTemplate{
		{ID: "a", Name: "Other", Category: "Bots", WorkspaceID: "ours", RecentProjects: 50},
		{ID: "b", Name: "Bot", Category: "Starters", Languages: []string{"Go Template"}, RecentProjects: 40},
		{ID: "c", Name: "Bot", Category: "Bots", Languages: []string{"Python", "Dockerfile"}, RecentProjects: 30},
		{ID: "d", Name: "Bot", Category: "Bots", WorkspaceID: "ours", Languages: []string{"Go", "Python"}, RecentProjects: 30},
		{ID: "e", Name: "Bot", Category: "Starters", Languages: []string{}, RecentProjects: 20},
		{ID: "f", Name: "Bot", Category: "Bots", Languages: []string{"C++"}, RecentProjects: 10},
	}).Error; err != nil {
		t.Fatal(err)
	}
	got := readPopular(t, handler, "?q=bot&language=PYTHON&ours=1&page=2")
	if got.Total != 1 || got.Page != 1 || got.Categories[0].Count != 1 || got.Categories[0].TopByRecent != 2 || got.Categories[1].Count != 0 {
		t.Fatalf("filters should leave the peer comparison intact: %+v", got)
	}
	if row := got.Templates[0]; row.ID != "d" || row.Rank != 3 || row.CategoryRank != 2 || !slices.Equal(row.Languages, []string{"Go", "Python"}) {
		t.Fatalf("filtered listing: %+v", row)
	}
	if !slices.Equal(got.Languages, []popularLanguage{{"C++", 1}, {"Dockerfile", 1}, {"Go", 1}, {"Go Template", 1}, {"Python", 2}}) {
		t.Errorf("language menu: %+v", got.Languages)
	}
	for filter, want := range map[string]string{"Go": "d", "C%2B%2B": "f", "none": "e", "dockerfile": "c"} {
		got := readPopular(t, handler, "?language="+filter)
		if got.Total != 1 || got.Templates[0].ID != want || got.Templates[0].Languages == nil {
			t.Errorf("exact language %s: %+v", filter, got)
		}
	}
	got = readPopular(t, handler, "?category=Bots&language=Python")
	if got.Total != 2 || got.Templates[0].Rank != 2 || got.Templates[1].CategoryRank != 2 {
		t.Errorf("category tie: %+v", got)
	}
	got = readPopular(t, handler, "?sort=categoryRank")
	if got.Templates[0].Languages != nil || got.Templates[1].CategoryRank != 1 || got.Templates[5].CategoryRank != 4 {
		t.Errorf("missing language data or wrong rank: %+v", got.Templates)
	}
}

func TestPopularLeaders(t *testing.T) {
	db := rawTestDB(t)
	handler := handlePopular(db)
	rows := []MarketTemplate{{ID: "other", Name: "Unrelated", RecentProjects: 100}}
	for i := 1; i <= 12; i++ {
		category := "Automation"
		if i > 10 {
			category = "Bots"
		}
		rows = append(rows, MarketTemplate{ID: fmt.Sprint(i), Name: "n8n", RecentProjects: int64(20 - i), Category: category})
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(time.Second)
	if err := db.Create(&[]SearchRank{
		{Query: "n8n", TemplateID: "1", Position: 1, SampledAt: now.Add(-time.Hour)},
		{Query: "n8n", TemplateID: "11", Position: 2, SampledAt: now},
		{Query: "n8n", TemplateID: "other", Position: 1, SampledAt: now},
		{Query: "n8n", TemplateID: "gone", Position: 3, SampledAt: now},
		{Query: "n8n bot", Position: 0, SampledAt: now},
	}).Error; err != nil {
		t.Fatal(err)
	}
	got := readPopular(t, handler, "?q=N8N&category=Bots&sort=recentProjects")
	if got.Total != 2 || got.Templates[0].ID != "12" || got.Categories[0].TopByRecent != 10 || got.Categories[1].TopByRecent != 0 {
		t.Fatalf("top 10 must span all categories and ignore the table sort: %+v", got)
	}
	if len(got.Search) != 3 || !got.Search[0].SampledAt.Equal(now) || got.Search[0].Category != "Other" ||
		got.Search[1].TemplateID != "11" || got.Search[1].Category != "Bots" || got.Search[2].Category != "Unknown" {
		t.Fatalf("expected independent Railway results in position order: %+v", got.Search)
	}
	got = readPopular(t, handler, "?q=n8n&source=railway")
	if got.Total != 2 || got.Templates[0].ID != "other" || got.Templates[1].Rank != 12 || got.Templates[1].CategoryRank != 1 ||
		got.Categories[0].TopByRecent != 0 || got.Categories[1].TopByRecent != 1 || len(got.Search) != 3 {
		t.Fatalf("Railway matches should include listings without the keyword and preserve ranks: %+v", got)
	}
	if got := readPopular(t, handler, "?q=untracked&source=railway"); got.Total != 0 {
		t.Errorf("missing search sample must not return catalog matches: %+v", got)
	}
	for _, query := range []string{"?q=n8", "?q=n8n+bot", ""} {
		if got := readPopular(t, handler, query); len(got.Search) != 0 {
			t.Errorf("unexpected Railway results for %q: %+v", query, got.Search)
		}
	}
}

func TestPopularSorting(t *testing.T) {
	db := rawTestDB(t)
	handler := handlePopular(db)
	if err := db.Create(&[]MarketTemplate{
		{ID: "a", Name: "Zebra", Creator: "alice", Category: "Storage", RecentProjects: 30},
		{ID: "b", Name: "apple", Creator: "Bob", Category: "Web", RecentProjects: 20, Health: pointerTo(0.0)},
		{ID: "c", Name: "Cherry", Category: "AI", RecentProjects: 10, Health: pointerTo(98.5)},
	}).Error; err != nil {
		t.Fatal(err)
	}
	for sort, want := range map[string]string{
		"rank": "abc", "-rank": "cba", "recentProjects": "cba", "-recentProjects": "abc",
		"name": "bca", "-name": "acb", "creator": "abc", "-creator": "bac",
		"category": "cab", "-category": "bac", "health": "bca", "-health": "cba",
	} {
		rows := readPopular(t, handler, "?sort="+sort).Templates
		got := ""
		for _, row := range rows {
			got += row.ID
			if row.Rank != int(row.ID[0]-'a')+1 {
				t.Errorf("sort %s changed rank: %+v", sort, row)
			}
		}
		if got != want {
			t.Errorf("sort %s: got %s, want %s", sort, got, want)
		}
	}
	rows := readPopular(t, handler, "?sort=health").Templates
	if rows[0].Health == nil || *rows[0].Health != 0 || rows[1].Health == nil || *rows[1].Health != 98.5 || rows[2].Health != nil {
		t.Errorf("expected 0, 98.5 and unscored health: %+v", rows)
	}
	rec := httptest.NewRecorder()
	handler(rec, httptest.NewRequest(http.MethodGet, "/api/popular?sort=unknown", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid sort: %d", rec.Code)
	}
}

func TestPopularPages(t *testing.T) {
	db := rawTestDB(t)
	handler := handlePopular(db)
	var rows []MarketTemplate
	for i := popularPageSize; i >= 0; i-- {
		id := fmt.Sprintf("%03d", i)
		rows = append(rows, MarketTemplate{ID: id, Code: id, Name: "Same", Category: "New category", RecentProjects: 2, Health: pointerTo(float64(i))})
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	first := readPopular(t, handler, "")
	last := readPopular(t, handler, "?category=New+category&page=2")
	if len(first.Templates) != popularPageSize || first.Total != len(rows) || last.Page != 2 ||
		len(last.Templates) != 1 || last.Templates[0].ID != rows[0].ID || last.Templates[0].Rank != 1 {
		t.Fatalf("page boundary: %+v, %+v", first, last)
	}
	if got := readPopular(t, handler, "?page=999"); got.Page != 2 {
		t.Fatalf("page past the end: %+v", got)
	}
	if got := readPopular(t, handler, "?sort=-health&page=2"); len(got.Templates) != 1 || got.Templates[0].ID != "000" {
		t.Fatalf("sort before pagination: %+v", got)
	}
	rec := httptest.NewRecorder()
	handler(rec, httptest.NewRequest(http.MethodGet, "/api/popular?page=-1", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid page: %d", rec.Code)
	}
}
