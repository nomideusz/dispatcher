package main

import (
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestParseResearchDoc(t *testing.T) {
	d := parseResearchDoc("x", "# Title here\n\nFirst line\nsecond line.\n\nNot summary.\n\n## One\n\n```\n## not a heading\n```\n\n## Two\n")
	if d.Title != "Title here" || d.Summary != "First line second line." {
		t.Errorf("title, summary = %q, %q", d.Title, d.Summary)
	}
	if strings.Join(d.Sections, "|") != "One|Two" {
		t.Errorf("sections = %v", d.Sections)
	}
}

func TestResearchDocsEmbedded(t *testing.T) {
	docs, bodies := researchDocs()
	for _, d := range docs {
		if d.Slug == "railway-search-ranking" {
			if d.Title == "" || len(d.Sections) < 3 || bodies[d.Slug] == "" {
				t.Errorf("search report parsed badly: %+v", d)
			}
			return
		}
	}
	t.Fatal("the search ranking report isn't embedded")
}

func TestPlainName(t *testing.T) {
	for name, want := range map[string]bool{
		"n8n":                          true,
		"9Router":                      true,
		"Ghost | Publishing Platform":  false,
		"Typebot 3.19 Chatbot Builder": false,
		"Moodle v5":                    false,
		"Hermes Agent by Nous":         false,
		"Postgres (HA)":                false,
		"Twenty":                       true,
	} {
		if got := plainName(name); got != want {
			t.Errorf("plainName(%q) = %v, want %v", name, got, want)
		}
	}
}

func TestHealthBand(t *testing.T) {
	for _, c := range []struct {
		h    *float64
		want string
	}{{nil, "unscored"}, {pointerTo(100.0), "100"}, {pointerTo(99.0), "75-99"}, {pointerTo(75.0), "75-99"}, {pointerTo(74.9), "low"}} {
		if got := healthBand(c.h); got != c.want {
			t.Errorf("healthBand(%v) = %q, want %q", c.h, got, c.want)
		}
	}
}

func TestCreatorChanges(t *testing.T) {
	days := []MarketDay{
		{Day: "2026-12-01", TemplateID: "a", Name: "Ghost", Code: "ghost", Health: pointerTo(100.0)},
		{Day: "2026-12-01", TemplateID: "b", Name: "Old"},
		{Day: "2026-12-02", TemplateID: "a", Name: "Ghost CMS", Code: "ghost-cms", Health: pointerTo(80.0)},
		{Day: "2026-12-02", TemplateID: "c", Name: "New One"},
	}
	got := map[string]creatorChange{}
	for _, c := range creatorChanges(days) {
		got[c.Kind] = c
		if c.Day != "2026-12-02" {
			t.Errorf("change on the first kept day: %+v", c)
		}
	}
	if len(got) != 5 {
		t.Fatalf("changes = %+v", got)
	}
	if got["renamed"].From != "Ghost" || got["renamed"].To != "Ghost CMS" {
		t.Errorf("renamed = %+v", got["renamed"])
	}
	if got["reslugged"].To != "ghost-cms" || got["health"].From != "100" || got["health"].To != "75-99" {
		t.Errorf("reslug, health = %+v, %+v", got["reslugged"], got["health"])
	}
	if got["gone"].TemplateID != "b" || got["new"].TemplateID != "c" {
		t.Errorf("gone, new = %+v, %+v", got["gone"], got["new"])
	}
}

func TestSpearman(t *testing.T) {
	if r := spearman([]float64{1, 2, 3, 4}, []float64{10, 20, 30, 40}); math.Abs(r-1) > 1e-9 {
		t.Errorf("perfect rho = %v", r)
	}
	if r := spearman([]float64{1, 2, 3, 4}, []float64{4, 3, 2, 1}); math.Abs(r+1) > 1e-9 {
		t.Errorf("inverse rho = %v", r)
	}
	if r := spearman([]float64{1, 1, 1}, []float64{1, 2, 3}); r != 0 {
		t.Errorf("constant rho = %v", r)
	}
}

func TestBuildCreators(t *testing.T) {
	at := time.Date(2026, 12, 7, 0, 0, 0, 0, time.UTC)
	rows := []MarketTemplate{
		{ID: "a", WorkspaceID: "w1", Creator: "Xav", Name: "Ghost", RecentProjects: 10, Health: pointerTo(100.0), CreatedAt: at.AddDate(-2, 0, 0), Category: "CMS"},
		{ID: "b", WorkspaceID: "w1", Creator: "Xav", Name: "Ghost | Blog", RecentProjects: 0, CreatedAt: at.AddDate(0, 0, -10)},
		{ID: "ours", WorkspaceID: "w2", Creator: "Two Workspaces", Name: "n8n", RecentProjects: 3, Health: pointerTo(60.0), CreatedAt: at},
	}
	slots := map[string][]SearchRank{"a": {{Query: "ghost", Position: 1}, {Query: "blog", Position: 3}}}
	got := buildCreators(rows, map[string]bool{"ours": true}, slots, map[string]WatchedCreator{"w1": {Note: "old hand"}}, at)
	if len(got) != 2 || got[0].WorkspaceID != "w1" {
		t.Fatalf("creators = %+v", got)
	}
	x := got[0]
	if x.Listings != 2 || x.Recent != 10 || x.At100 != 1 || x.Unscored != 1 || x.Plain != 1 || x.Pulling != 1 || x.Ones != 1 || x.Top4 != 2 || x.New30 != 1 {
		t.Errorf("xav = %+v", x)
	}
	if !x.Watched || x.Note != "old hand" || x.Ours {
		t.Errorf("xav watch = %+v", x)
	}
	if !got[1].Ours || got[1].Low != 1 {
		t.Errorf("ours = %+v", got[1])
	}
}

func TestResearchNotesAndWatchAPI(t *testing.T) {
	db := openDB(filepath.Join(t.TempDir(), "research.duckdb"))
	mux := http.NewServeMux()
	mux.Handle("GET /api/research", handleResearch(db))
	mux.Handle("POST /api/research/notes", handleAddResearchNote(db))
	mux.Handle("PUT /api/research/notes/{id}", handleUpdateResearchNote(db))
	mux.Handle("DELETE /api/research/notes/{id}", handleDeleteResearchNote(db))
	mux.Handle("PUT /api/research/creators/{workspace}/watch", handleWatchCreator(db))
	mux.Handle("DELETE /api/research/creators/{workspace}/watch", handleUnwatchCreator(db))
	do := func(method, path, body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
		return rec
	}

	if rec := do("POST", "/api/research/notes", `{"kind":"guess","title":"x"}`); rec.Code != http.StatusBadRequest {
		t.Errorf("bad kind = %d", rec.Code)
	}
	if rec := do("POST", "/api/research/notes", `{"kind":"idea","title":"  "}`); rec.Code != http.StatusBadRequest {
		t.Errorf("blank title = %d", rec.Code)
	}
	rec := do("POST", "/api/research/notes", `{"kind":"experiment","topic":"Search","status":"running","title":" Slug test ","body":"text"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("add = %d %s", rec.Code, rec.Body)
	}
	var note ResearchNote
	json.Unmarshal(rec.Body.Bytes(), &note)
	if note.ID == 0 || note.Title != "Slug test" {
		t.Fatalf("note = %+v", note)
	}
	id := "/api/research/notes/" + strconv.FormatUint(uint64(note.ID), 10)
	if rec := do("PUT", id, `{"kind":"experiment","topic":"Search","status":"settled","title":"Slug test","body":"done"}`); rec.Code != http.StatusOK {
		t.Fatalf("update = %d %s", rec.Code, rec.Body)
	}
	var list researchResponse
	json.Unmarshal(do("GET", "/api/research", "").Body.Bytes(), &list)
	if len(list.Notes) != 1 || list.Notes[0].Status != "settled" || list.Notes[0].Body != "done" || len(list.Docs) == 0 {
		t.Errorf("list = %+v", list)
	}
	// A wording fix keeps the note's date; any other edit moves it.
	edited := list.Notes[0].UpdatedAt
	if rec := do("PUT", id, `{"kind":"finding","topic":"Health","status":"open","title":"Slug check","body":"reworded","keepDate":true}`); rec.Code != http.StatusOK {
		t.Fatalf("update keeping the date = %d %s", rec.Code, rec.Body)
	}
	json.Unmarshal(do("GET", "/api/research", "").Body.Bytes(), &list)
	if n := list.Notes[0]; !n.UpdatedAt.Equal(edited) || n.Kind != "finding" || n.Topic != "Health" || n.Status != "open" || n.Title != "Slug check" || n.Body != "reworded" {
		t.Errorf("after an edit keeping the date = %+v, want every field changed and updatedAt still %v", n, edited)
	}
	time.Sleep(2 * time.Millisecond)
	if rec := do("PUT", id, `{"kind":"finding","topic":"Health","status":"open","title":"Slug check","body":"more"}`); rec.Code != http.StatusOK {
		t.Fatalf("update = %d %s", rec.Code, rec.Body)
	}
	json.Unmarshal(do("GET", "/api/research", "").Body.Bytes(), &list)
	if n := list.Notes[0]; !n.UpdatedAt.After(edited) || n.Body != "more" {
		t.Errorf("after a plain edit = %+v, want updatedAt after %v", n, edited)
	}
	if rec := do("DELETE", id, ""); rec.Code != http.StatusOK {
		t.Errorf("delete = %d", rec.Code)
	}
	json.Unmarshal(do("GET", "/api/research", "").Body.Bytes(), &list)
	if len(list.Notes) != 0 {
		t.Errorf("after delete = %+v", list.Notes)
	}

	if rec := do("PUT", "/api/research/creators/w1/watch", `{"note":"first"}`); rec.Code != http.StatusOK {
		t.Fatalf("watch = %d %s", rec.Code, rec.Body)
	}
	if rec := do("PUT", "/api/research/creators/w1/watch", `{"note":"second"}`); rec.Code != http.StatusOK {
		t.Fatalf("watch again = %d %s", rec.Code, rec.Body)
	}
	w, err := loadWatched(db)
	if err != nil || len(w) != 1 || w["w1"].Note != "second" {
		t.Errorf("watched = %+v, %v", w, err)
	}
	do("DELETE", "/api/research/creators/w1/watch", "")
	if w, _ := loadWatched(db); len(w) != 0 {
		t.Errorf("after unwatch = %+v", w)
	}
}

func TestSaveMarketDayReplacesTheDay(t *testing.T) {
	db := openDB(filepath.Join(t.TempDir(), "market.duckdb"))
	at := time.Date(2026, 12, 7, 6, 20, 0, 0, time.UTC)
	rows := []MarketTemplate{{ID: "a", FetchedAt: at, WorkspaceID: "w", Name: "A"}, {ID: "b", FetchedAt: at, WorkspaceID: "w", Name: "B"}}
	if err := saveMarketDay(db, rows); err != nil {
		t.Fatal(err)
	}
	if err := saveMarketDay(db, rows[:1]); err != nil {
		t.Fatal(err)
	}
	var n int64
	db.Model(&MarketDay{}).Count(&n)
	if n != 1 {
		t.Errorf("rows for the day = %d, want 1", n)
	}
}
