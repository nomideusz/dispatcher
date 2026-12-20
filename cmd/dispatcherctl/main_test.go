package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRunLoginPromptsForURLAndReusesIt(t *testing.T) {
	expiresAt := time.Now().Add(time.Hour).UTC().Truncate(time.Second)
	loginCode, err := randomSecret()
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/auth/cli/start":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"authorizationUrl": "https://backboard.railway.com/oauth/auth?client_id=test&state=signed",
				"code":             loginCode,
				"expiresAt":        time.Now().Add(time.Minute),
			})
		case "/api/auth/cli/exchange":
			_ = json.NewEncoder(w).Encode(storedSession{Session: "saved-session", ExpiresAt: expiresAt})
		case "/api/auth/me":
			cookie, err := r.Cookie("railway_token")
			if err != nil || cookie.Value != "saved-session" {
				t.Errorf("session cookie = %v, %v", cookie, err)
			}
			_, _ = w.Write([]byte(`{"id":"user-1"}`))
		default:
			t.Errorf("request = %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	credentialsPath := t.TempDir() + "/credentials.json"
	getenv := func(string) string { return "" }
	var stdout, stderr bytes.Buffer
	code := runWithBrowser(
		[]string{"--config", credentialsPath, "login"},
		getenv,
		strings.NewReader(server.URL+"\n"),
		&stdout,
		&stderr,
		func(string) error { return nil },
	)
	if code != 0 {
		t.Fatalf("login exit code = %d, stderr = %s", code, stderr.String())
	}
	if !strings.Contains(stderr.String(), "Dispatcher URL: ") {
		t.Fatalf("login did not prompt for URL: %q", stderr.String())
	}
	storedURL, ok, err := loadStoredURL(credentialsPath)
	if err != nil {
		t.Fatal(err)
	}
	if !ok || storedURL != server.URL {
		t.Fatalf("stored URL = %q, %v", storedURL, ok)
	}

	stdout.Reset()
	stderr.Reset()
	code = runWithBrowser(
		[]string{"--config", credentialsPath, "whoami"},
		getenv,
		strings.NewReader(""),
		&stdout,
		&stderr,
		func(string) error { return nil },
	)
	if code != 0 {
		t.Fatalf("whoami exit code = %d, stderr = %s", code, stderr.String())
	}
	if strings.Contains(stderr.String(), "Dispatcher URL: ") {
		t.Fatalf("saved URL prompted again: %q", stderr.String())
	}
}

func TestRunPayoutsSendsSessionCookieAndQuery(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("method = %s, want GET", r.Method)
		}
		if r.URL.Path != "/api/analytics/payout" || r.URL.Query().Get("days") != "7" {
			t.Errorf("URL = %s, want /api/analytics/payout?days=7", r.URL.String())
		}
		cookie, err := r.Cookie("railway_token")
		if err != nil || cookie.Value != "test-session" {
			t.Errorf("session cookie = %v, %v", cookie, err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"series":[],"points":[]}`))
	}))
	defer server.Close()
	credentialsPath := t.TempDir() + "/credentials.json"
	if err := saveStoredSession(credentialsPath, server.URL, storedSession{
		Session: "test-session", ExpiresAt: time.Now().Add(time.Hour),
	}); err != nil {
		t.Fatal(err)
	}

	var stdout, stderr bytes.Buffer
	code := run(
		[]string{"--url", server.URL, "--config", credentialsPath, "payouts", "--days", "7"},
		func(string) string { return "" },
		&stdout,
		&stderr,
	)

	if code != 0 {
		t.Fatalf("exit code = %d, stderr = %s", code, stderr.String())
	}
	if got := stdout.String(); got != "{\n  \"series\": [],\n  \"points\": []\n}\n" {
		t.Fatalf("stdout = %q", got)
	}
}

func TestRunUsesEnvironmentAndCompactOutput(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/analytics/templates" {
			t.Errorf("path = %s", r.URL.Path)
		}
		cookie, err := r.Cookie("railway_token")
		if err != nil || cookie.Value != "from-env" {
			t.Errorf("session cookie = %v, %v", cookie, err)
		}
		_, _ = w.Write([]byte(`{ "templates": [ ] }`))
	}))
	defer server.Close()

	env := map[string]string{
		"DISPATCHER_URL": server.URL,
	}
	credentialsPath := t.TempDir() + "/credentials.json"
	env["DISPATCHER_CONFIG"] = credentialsPath
	if err := saveStoredSession(credentialsPath, server.URL, storedSession{
		Session: "from-env", ExpiresAt: time.Now().Add(time.Hour),
	}); err != nil {
		t.Fatal(err)
	}
	var stdout, stderr bytes.Buffer
	code := run(
		[]string{"--compact", "templates"},
		func(key string) string { return env[key] },
		&stdout,
		&stderr,
	)

	if code != 0 {
		t.Fatalf("exit code = %d, stderr = %s", code, stderr.String())
	}
	if got := stdout.String(); got != "{\"templates\":[]}\n" {
		t.Fatalf("stdout = %q", got)
	}
}

func TestRunHealthDoesNotRequireLogin(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "" {
			t.Errorf("unexpected Authorization header %q", got)
		}
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	}))
	defer server.Close()

	var stdout, stderr bytes.Buffer
	code := run(
		[]string{"--url", server.URL, "health"},
		func(string) string { return "" },
		&stdout,
		&stderr,
	)

	if code != 0 {
		t.Fatalf("exit code = %d, stderr = %s", code, stderr.String())
	}
}

func TestRunRequiresLoginBeforeProtectedRequest(t *testing.T) {
	var stdout, stderr bytes.Buffer
	credentialsPath := t.TempDir() + "/credentials.json"
	code := run(
		[]string{"--url", "https://dispatcher.example", "--config", credentialsPath, "summary"},
		func(string) string { return "" },
		&stdout,
		&stderr,
	)

	if code != 1 {
		t.Fatalf("exit code = %d, want 1", code)
	}
	if !strings.Contains(stderr.String(), "not logged in") {
		t.Fatalf("stderr = %q", stderr.String())
	}
}

func TestRunSurfacesDispatcherError(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":"not authenticated"}`))
	}))
	defer server.Close()
	credentialsPath := t.TempDir() + "/credentials.json"
	if err := saveStoredSession(credentialsPath, server.URL, storedSession{
		Session: "expired-server-side", ExpiresAt: time.Now().Add(time.Hour),
	}); err != nil {
		t.Fatal(err)
	}

	var stdout, stderr bytes.Buffer
	code := run(
		[]string{"--url", server.URL, "--config", credentialsPath, "summary"},
		func(string) string { return "" },
		&stdout,
		&stderr,
	)

	if code != 1 {
		t.Fatalf("exit code = %d, want 1", code)
	}
	if !strings.Contains(stderr.String(), "401 Unauthorized: not authenticated") {
		t.Fatalf("stderr = %q", stderr.String())
	}
}

func TestParseCommandRejectsInvalidPayoutWindow(t *testing.T) {
	_, err := parseCommand([]string{"payouts", "--days", "0"}, &bytes.Buffer{})
	if err == nil || !strings.Contains(err.Error(), "between 1 and 365") {
		t.Fatalf("error = %v", err)
	}
}

func TestRunSavesSessionRotatedByDispatcher(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cookie, err := r.Cookie("railway_token")
		if err != nil || cookie.Value != "old-session" {
			t.Errorf("session cookie = %v, %v", cookie, err)
		}
		// Dispatcher refreshed the Railway grant behind the session.
		http.SetCookie(w, &http.Cookie{
			Name:   "railway_token",
			Value:  "renewed-session",
			Path:   "/",
			MaxAge: int((48 * time.Hour) / time.Second),
		})
		_, _ = w.Write([]byte(`{"templates":[]}`))
	}))
	defer server.Close()
	credentialsPath := t.TempDir() + "/credentials.json"
	if err := saveStoredSession(credentialsPath, server.URL, storedSession{
		Session: "old-session", ExpiresAt: time.Now().Add(time.Hour),
	}); err != nil {
		t.Fatal(err)
	}

	var stdout, stderr bytes.Buffer
	code := run(
		[]string{"--url", server.URL, "--config", credentialsPath, "templates"},
		func(string) string { return "" },
		&stdout,
		&stderr,
	)

	if code != 0 {
		t.Fatalf("exit code = %d, stderr = %s", code, stderr.String())
	}
	session, ok, err := loadStoredSession(credentialsPath, server.URL, time.Now())
	if err != nil || !ok {
		t.Fatalf("load session: ok = %t, err = %v", ok, err)
	}
	if session.Session != "renewed-session" {
		t.Fatalf("stored session = %+v", session)
	}
	if session.ExpiresAt.Before(time.Now().Add(24 * time.Hour)) {
		t.Fatalf("stored session expires at %s", session.ExpiresAt)
	}
}

func TestParseCommandKind(t *testing.T) {
	cmd, err := parseCommand([]string{"kind", "1c1b713d-16dc", "business"}, &bytes.Buffer{})
	if err != nil {
		t.Fatal(err)
	}
	if cmd.method != http.MethodPut || cmd.path != "/api/templates/1c1b713d-16dc/kind" || cmd.body != `{"kind":"business"}` || !cmd.requiresAuth {
		t.Fatalf("cmd = %+v", cmd)
	}
	if _, err := parseCommand([]string{"kind", "only-id"}, &bytes.Buffer{}); err == nil {
		t.Fatal("kind with one argument should fail")
	}
	cmd, err = parseCommand([]string{"origin", "1c1b713d-16dc", "original"}, &bytes.Buffer{})
	if err != nil || cmd.path != "/api/templates/1c1b713d-16dc/origin" || cmd.body != `{"origin":"original"}` {
		t.Fatalf("origin command = %+v, %v", cmd, err)
	}
	cmd, err = parseCommand([]string{"fixed", "1c1b713d-16dc", "2026-10-30"}, &bytes.Buffer{})
	if err != nil || cmd.path != "/api/templates/1c1b713d-16dc/fixed" || cmd.body != `{"fixed":"2026-10-30"}` {
		t.Fatalf("fixed command = %+v, %v", cmd, err)
	}
	cmd, err = parseCommand([]string{"track", "media downloader"}, &bytes.Buffer{})
	if err != nil || cmd.method != http.MethodPost || cmd.path != "/api/search/keywords" || cmd.body != `{"query":"media downloader"}` {
		t.Fatalf("track command = %+v, %v", cmd, err)
	}
	cmd, err = parseCommand([]string{"untrack", "media downloader"}, &bytes.Buffer{})
	if err != nil || cmd.method != http.MethodDelete || cmd.path != "/api/search/keywords/media%20downloader" {
		t.Fatalf("untrack command = %+v, %v", cmd, err)
	}
	cmd, err = parseCommand([]string{"propose", "https://github.com/example/app", "Scout: GitHub trending"}, &bytes.Buffer{})
	if err != nil || cmd.method != http.MethodPost || cmd.path != "/api/proposals" || cmd.body != `{"note":"Scout: GitHub trending","text":"https://github.com/example/app"}` {
		t.Fatalf("propose command = %+v, %v", cmd, err)
	}
	if _, err = parseCommand([]string{"propose", "example/app"}, &bytes.Buffer{}); err == nil {
		t.Fatal("propose accepted something that is not a URL")
	}
	cmd, err = parseCommand([]string{"candidate", "open webui", "shortlist", "Exact name free at 100"}, &bytes.Buffer{})
	if err != nil || cmd.method != http.MethodPut || cmd.path != "/api/candidates/open%20webui" || cmd.body != `{"note":"Exact name free at 100","status":"shortlist"}` {
		t.Fatalf("candidate command = %+v, %v", cmd, err)
	}
	cmd, err = parseCommand([]string{"note", "--topic", "Search", "finding", "Slug test"}, &bytes.Buffer{})
	if err != nil || cmd.method != http.MethodPost || cmd.path != "/api/research/notes" || cmd.body != `{"kind":"finding","status":"","title":"Slug test","topic":"Search"}` {
		t.Fatalf("note command = %+v, %v", cmd, err)
	}
	noteText := filepath.Join(t.TempDir(), "note.md")
	if err := os.WriteFile(noteText, []byte("text"), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd, err = parseCommand([]string{"note", "--id", "7", "--keep-date", "--status", "settled", "--body", noteText, "finding", "Slug test"}, &bytes.Buffer{})
	if err != nil || cmd.method != http.MethodPut || cmd.path != "/api/research/notes/7" || cmd.body != `{"body":"text","keepDate":true,"kind":"finding","status":"settled","title":"Slug test","topic":""}` {
		t.Fatalf("note edit keeping the date = %+v, %v", cmd, err)
	}
	if _, err = parseCommand([]string{"note", "--keep-date", "finding", "Slug test"}, &bytes.Buffer{}); err == nil {
		t.Fatal("note accepted --keep-date without --id")
	}
	cmd, err = parseCommand([]string{"upgraded", "1c1b713d-16dc", "2026-11-07"}, &bytes.Buffer{})
	if err != nil || cmd.path != "/api/templates/1c1b713d-16dc/upgraded" || cmd.body != `{"upgraded":"2026-11-07"}` {
		t.Fatalf("upgraded command = %+v, %v", cmd, err)
	}
	cmd, err = parseCommand([]string{"urgent", "1c1b713d-16dc", "CVE-2026-1"}, &bytes.Buffer{})
	if err != nil || cmd.path != "/api/templates/1c1b713d-16dc/urgent" || cmd.body != `{"urgent":"CVE-2026-1"}` {
		t.Fatalf("urgent command = %+v, %v", cmd, err)
	}
}

func TestParseAutoRun(t *testing.T) {
	report := filepath.Join(t.TempDir(), "r.md")
	if err := os.WriteFile(report, []byte("# build\n\nTwo drafts."), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd, err := parseCommand([]string{"auto-run", "--started", "2026-12-07T01:06:37+01:00", "--rc", "0", "--report", report, "2026-12-07-0106-build", "ok"}, &bytes.Buffer{})
	if err != nil {
		t.Fatal(err)
	}
	var body map[string]any
	if err := json.Unmarshal([]byte(cmd.body), &body); err != nil {
		t.Fatal(err)
	}
	if cmd.method != http.MethodPut || cmd.path != "/api/auto/runs" || body["job"] != "build" || body["status"] != "ok" ||
		body["exitCode"] != float64(0) || body["report"] != "# build\n\nTwo drafts." || body["startedAt"] != "2026-12-07T01:06:37+01:00" {
		t.Fatalf("got %s %s %v", cmd.method, cmd.path, body)
	}
	if _, err := parseCommand([]string{"auto-run", "--started", "yesterday", "2026-12-07-0106-build", "ok"}, &bytes.Buffer{}); err == nil {
		t.Fatal("accepted a bad time")
	}
	if _, err := parseCommand([]string{"auto-run", "2026-12-07-0106-build", "ok"}, &bytes.Buffer{}); err == nil {
		t.Fatal("accepted a run without --started")
	}
	cmd, err = parseCommand([]string{"auto-run", "--started", "2026-12-08T13:20:00+01:00", "2026-12-08-1320-once-zammad-0026", "running"}, &bytes.Buffer{})
	if err != nil {
		t.Fatal(err)
	}
	body = nil
	if err := json.Unmarshal([]byte(cmd.body), &body); err != nil {
		t.Fatal(err)
	}
	if body["job"] != "once-zammad-0026" {
		t.Fatalf("one-off job parsed as %v", body["job"])
	}
	if _, err := parseCommand([]string{"auto-run", "--started", "2026-12-08T13:20:00+01:00", "2026-12-08-1320", "ok"}, &bytes.Buffer{}); err == nil {
		t.Fatal("accepted an id without a job")
	}
}

func TestParseCommandRaw(t *testing.T) {
	cmd, err := parseCommand([]string{"raw", "snapshots", "--template", "dispatcher", "--since", "2026-09-01", "--limit", "50"}, &bytes.Buffer{})
	if err != nil {
		t.Fatal(err)
	}
	if want := "/api/raw/snapshots?limit=50&since=2026-09-01&template=dispatcher"; cmd.path != want || !cmd.requiresAuth {
		t.Fatalf("cmd = %+v, want path %s", cmd, want)
	}

	cmd, err = parseCommand([]string{"raw", "payouts"}, &bytes.Buffer{})
	if err != nil || cmd.path != "/api/raw/payouts" {
		t.Fatalf("cmd = %+v, err = %v", cmd, err)
	}

	for _, args := range [][]string{
		{"raw"},
		{"raw", "credentials"},
		{"raw", "payouts", "--template", "dispatcher"},
	} {
		if _, err := parseCommand(args, &bytes.Buffer{}); err == nil {
			t.Errorf("parseCommand(%q) accepted invalid arguments", args)
		}
	}
}
func TestRawMarketplaceFilters(t *testing.T) {
	c, err := parseCommand([]string{"raw", "--template", "a+b", "search", "--query", "A & B", "--offset", "10"}, &bytes.Buffer{})
	if err != nil || c.method != "GET" || c.path != "/api/raw/search?offset=10&query=A+%26+B&template=a%2Bb" || !c.requiresAuth {
		t.Fatalf("%+v %v", c, err)
	}
	for _, args := range [][]string{{"raw", "market", "--query", "x"}, {"raw", "snapshots", "--template", ""}, {"raw", "search", "--workspace", "w"}, {"raw", "search", "--days", "2", "--since", "2026-12-01"}} {
		if _, err := parseCommand(args, &bytes.Buffer{}); err == nil {
			t.Errorf("accepted %v", args)
		}
	}
}
