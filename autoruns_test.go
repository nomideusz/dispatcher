package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	duckdb "github.com/vogo/duckdb/v2"
	"gorm.io/gorm"
)

func TestAutoRunSummary(t *testing.T) {
	cases := map[string]string{
		"# build 2026-12-06-0715\n\n**The run ended with exit code 1; see x.log.**\n\nYou've hit your 5-hour limit · resets 10:10am": "You've hit your 5-hour limit · resets 10:10am",
		"# publish 2026-12-05-2240\n\nHyperswitch, agentmemory and **Windshift** are published.\n\n- more":                           "Hyperswitch, agentmemory and Windshift are published.",
		"# monitor x\n\n# Routine check\n\n- **Payouts:** fine":                                                                      "Payouts: fine",
		"# monitor x\n\n## Needs you\n\n1. **OK one Ubuntu canary on Railway.** It fell to 72%.":                                     "OK one Ubuntu canary on Railway. It fell to 72%.",
		"": "",
	}
	for in, want := range cases {
		if got := autoRunSummary(in); got != want {
			t.Errorf("autoRunSummary(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestAutoRunNeeds(t *testing.T) {
	for _, c := range []struct{ in, title, text string }{
		{"# monitor x\n\n## Needs you\n\nNothing.\n\n## Health\n\nFine.", "", "Nothing."},
		{"# build x\n\n# Build\n\n## Needs you: the login has expired\nSign in.\n\n### How\n```sh\n# not a heading\nlogin\n```\n## Rest\nno", "The login has expired", "Sign in.\n\n### How\n```sh\n# not a heading\nlogin\n```"},
		{"## Needs your decision\n1. Name it.", "", "1. Name it."},
		{"# scout x\n\nThis needs you to look.", "", ""},
	} {
		if title, text := autoRunNeeds(c.in); title != c.title || text != c.text {
			t.Errorf("autoRunNeeds(%q) = %q, %q", c.in, title, text)
		}
	}
}

// Start, end (same id replaces), publish checks keep only the latest, the
// list leaves out bodies and the detail has them.
func TestAutoRunsRoundTrip(t *testing.T) {
	db, err := gorm.Open(duckdb.Open(filepath.Join(t.TempDir(), "r.duckdb")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&AutoRun{}); err != nil {
		t.Fatal(err)
	}
	put := func(body string) int {
		rec := httptest.NewRecorder()
		handleRecordAutoRun(db)(rec, httptest.NewRequest("PUT", "/api/auto/runs", strings.NewReader(body)))
		return rec.Code
	}
	now := `"startedAt":"` + time.Now().UTC().Format(time.RFC3339) + `"`
	for _, b := range []string{
		`{"id":"2026-12-07-0106-build","job":"build","status":"running",` + now + `}`,
		`{"id":"2026-12-07-0106-build","job":"build","status":"ok","exitCode":0,` + now + `,"report":"# build x\n\nTwo drafts tested.","log":"started"}`,
		`{"id":"2026-12-07-0040-publish","job":"publish","status":"idle",` + now + `,"summary":"nothing approved is waiting"}`,
		`{"id":"2026-12-07-0240-publish","job":"publish","status":"idle",` + now + `,"summary":"nothing approved is waiting"}`,
		// Posted late, after a newer check: it must not drop the newer one.
		`{"id":"2026-12-07-0040-publish","job":"publish","status":"idle",` + now + `,"summary":"nothing approved is waiting"}`,
		`{"id":"2026-12-07-0440-publish","job":"publish","status":"idle",` + now + `,"summary":"nothing approved is waiting"}`,
		`{"id":"2026-12-06-0600-scout","job":"scout","status":"idle",` + now + `,"summary":"scout: 0 new finds"}`,
		`{"id":"2026-12-07-0600-scout","job":"scout","status":"idle",` + now + `,"summary":"scout: 0 new finds"}`,
	} {
		if code := put(b); code != 200 {
			t.Fatalf("put %s: %d", b, code)
		}
	}
	for _, b := range []string{
		`{"id":"2026-12-07-0106-build","job":"scout","status":"ok",` + now + `}`,    // id/job mismatch
		`{"id":"2026-12-07-0106-build","job":"build","status":"great",` + now + `}`, // bad status
		`{"id":"2026-12-07-0106-build","job":"build","status":"ok"}`,                // no start
	} {
		if code := put(b); code != 400 {
			t.Fatalf("put %s: want 400, got %d", b, code)
		}
	}

	rec := httptest.NewRecorder()
	handleAutoRuns(db)(rec, httptest.NewRequest("GET", "/api/auto/runs", nil))
	var list struct{ Runs []AutoRun }
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if len(list.Runs) != 4 {
		t.Fatalf("want build, latest idle publish and both idle scouts, got %+v", list.Runs)
	}
	for _, r := range list.Runs {
		if r.Report != "" || r.Log != "" {
			t.Fatalf("list carries bodies: %+v", r)
		}
		if r.Job == "publish" && r.ID != "2026-12-07-0440-publish" {
			t.Fatalf("kept the older idle check: %s", r.ID)
		}
		if r.Job == "build" && (r.Status != "ok" || r.Summary != "Two drafts tested.") {
			t.Fatalf("build: %+v", r)
		}
	}

	req := httptest.NewRequest("GET", "/api/auto/runs/2026-12-07-0106-build", nil)
	req.SetPathValue("id", "2026-12-07-0106-build")
	rec = httptest.NewRecorder()
	handleAutoRun(db)(rec, req)
	var one AutoRun
	if err := json.Unmarshal(rec.Body.Bytes(), &one); err != nil || one.Log != "started" || !strings.Contains(one.Report, "Two drafts") {
		t.Fatalf("detail: %v %+v", err, one)
	}
	req = httptest.NewRequest("GET", "/api/auto/runs/nope", nil)
	req.SetPathValue("id", "nope")
	rec = httptest.NewRecorder()
	handleAutoRun(db)(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing run: %d", rec.Code)
	}
}

// The latest monitor's list replaces everything asked before it; runs after
// it add theirs, and a Codex run says so without its report in the list.
func TestAutoRunsNeedsAndCodex(t *testing.T) {
	db, err := gorm.Open(duckdb.Open(filepath.Join(t.TempDir(), "n.duckdb")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&AutoRun{}); err != nil {
		t.Fatal(err)
	}
	for i, r := range []struct{ id, job, report string }{
		{"2026-12-06-0715-build", "build", "## Needs you\nAn old ask."},
		{"2026-12-07-0630-monitor", "monitor", "## Needs you\nOK one canary."},
		{"2026-12-07-0715-build", "build", "Two drafts.\n\n_Codex completed this run after Claude reached its usage limit._"},
		{"2026-12-07-0900-publish", "publish", "## Needs you: sign in\nThe login expired."},
	} {
		body, _ := json.Marshal(map[string]any{"id": r.id, "job": r.job, "status": "ok", "report": r.report,
			"startedAt": time.Now().UTC().Add(time.Duration(i-6) * time.Hour)})
		rec := httptest.NewRecorder()
		handleRecordAutoRun(db)(rec, httptest.NewRequest("PUT", "/api/auto/runs", strings.NewReader(string(body))))
		if rec.Code != 200 {
			t.Fatalf("put %s: %d %s", r.id, rec.Code, rec.Body)
		}
	}
	rec := httptest.NewRecorder()
	handleAutoRuns(db)(rec, httptest.NewRequest("GET", "/api/auto/runs", nil))
	var got struct {
		Runs  []AutoRun
		Needs []AutoNeed
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Needs) != 2 || got.Needs[0].Title != "Sign in" || got.Needs[1].Text != "OK one canary." {
		t.Fatalf("needs: %+v", got.Needs)
	}
	for _, r := range got.Runs {
		if r.Report != "" || r.Codex != (r.ID == "2026-12-07-0715-build") {
			t.Fatalf("codex: %+v", r)
		}
	}
}
