package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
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

func TestPopularPages(t *testing.T) {
	db := rawTestDB(t)
	handler := handlePopular(db)
	var rows []MarketTemplate
	for i := popularPageSize; i >= 0; i-- {
		id := fmt.Sprintf("%03d", i)
		rows = append(rows, MarketTemplate{ID: id, Code: id, Name: "Same", Category: "New category", RecentProjects: 2})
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
	rec := httptest.NewRecorder()
	handler(rec, httptest.NewRequest(http.MethodGet, "/api/popular?page=-1", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid page: %d", rec.Code)
	}
}
