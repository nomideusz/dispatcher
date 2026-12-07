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
		"": "",
	}
	for in, want := range cases {
		if got := autoRunSummary(in); got != want {
			t.Errorf("autoRunSummary(%q) = %q, want %q", in, got, want)
		}
	}
}

// Start, end (same id replaces), idle checks keep only the latest per job,
// the list leaves out bodies and the detail has them.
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
	if len(list.Runs) != 2 {
		t.Fatalf("want build + latest idle publish, got %+v", list.Runs)
	}
	for _, r := range list.Runs {
		if r.Report != "" || r.Log != "" {
			t.Fatalf("list carries bodies: %+v", r)
		}
		if r.Job == "publish" && r.ID != "2026-12-07-0240-publish" {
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
