package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const defaultDispatcherURL = "http://localhost:8090"

var version = "dev"

type command struct {
	method       string
	path         string
	requiresAuth bool
	body         string // JSON request body, if any
}

func main() {
	os.Exit(run(os.Args[1:], os.Getenv, os.Stdout, os.Stderr))
}

func run(args []string, getenv func(string) string, stdout, stderr io.Writer) int {
	return runWithBrowser(args, getenv, os.Stdin, stdout, stderr, openBrowser)
}

func runWithBrowser(args []string, getenv func(string) string, stdin io.Reader, stdout, stderr io.Writer, openURL func(string) error) int {
	flags := flag.NewFlagSet("dispatcherctl", flag.ContinueOnError)
	flags.SetOutput(stderr)
	baseURL := flags.String("url", strings.TrimSpace(getenv("DISPATCHER_URL")), "Dispatcher instance URL")
	configPath := flags.String("config", getenv("DISPATCHER_CONFIG"), "credentials file path")
	compact := flags.Bool("compact", false, "emit compact JSON")
	timeout := flags.Duration("timeout", 90*time.Second, "HTTP request timeout")
	flags.Usage = func() { printUsage(stderr) }
	if err := flags.Parse(args); err != nil {
		return 2
	}

	rest := flags.Args()
	if len(rest) == 0 {
		printUsage(stderr)
		return 2
	}
	if rest[0] == "help" {
		printUsage(stdout)
		return 0
	}
	if rest[0] == "version" {
		fmt.Fprintln(stdout, version)
		return 0
	}
	if *timeout <= 0 {
		fmt.Fprintln(stderr, "error: timeout must be greater than zero")
		return 2
	}
	if rest[0] == "login" && len(rest) != 1 {
		fmt.Fprintln(stderr, "error: login takes no arguments")
		return 2
	}
	if rest[0] == "logout" && len(rest) != 1 {
		fmt.Fprintln(stderr, "error: logout takes no arguments")
		return 2
	}

	credentialsPath, err := resolveCredentialsPath(*configPath)
	if err != nil {
		fmt.Fprintf(stderr, "error: %v\n", err)
		return 2
	}
	selectedURL, err := resolveDispatcherURL(*baseURL, credentialsPath, rest[0] == "login", stdin, stderr)
	if err != nil {
		fmt.Fprintf(stderr, "error: %v\n", err)
		return 2
	}
	client, err := newAPIClient(selectedURL, "", *timeout)
	if err != nil {
		fmt.Fprintf(stderr, "error: %v\n", err)
		return 2
	}
	if rest[0] == "login" {
		ctx, cancel := context.WithTimeout(context.Background(), loginTimeout)
		defer cancel()
		if err := login(ctx, client, credentialsPath, stdout, openURL); err != nil {
			fmt.Fprintf(stderr, "error: %v\n", err)
			return 1
		}
		return 0
	}
	if rest[0] == "logout" {
		if err := removeStoredSession(credentialsPath, client.baseURL); err != nil {
			fmt.Fprintf(stderr, "error: %v\n", err)
			return 1
		}
		fmt.Fprintf(stdout, "Logged out of %s.\n", client.baseURL)
		return 0
	}

	cmd, err := parseCommand(rest, stderr)
	if err != nil {
		fmt.Fprintf(stderr, "error: %v\n", err)
		return 2
	}
	if cmd.requiresAuth {
		session, ok, err := loadStoredSession(credentialsPath, client.baseURL, time.Now())
		if err != nil {
			fmt.Fprintf(stderr, "error: %v\n", err)
			return 1
		}
		if !ok {
			fmt.Fprintf(stderr, "error: not logged in to %s (run dispatcherctl --url %s login)\n", client.baseURL, client.baseURL)
			return 1
		}
		client.session = session.Session
		client.onSession = func(renewed storedSession) error {
			return saveStoredSession(credentialsPath, client.baseURL, renewed)
		}
	}
	var payload io.Reader
	contentType := ""
	if cmd.body != "" {
		payload, contentType = strings.NewReader(cmd.body), "application/json"
	}
	body, err := client.requestBody(context.Background(), cmd.method, cmd.path, payload, contentType)
	if err != nil {
		fmt.Fprintf(stderr, "error: %v\n", err)
		return 1
	}
	if err := writeOutput(stdout, body, *compact); err != nil {
		fmt.Fprintf(stderr, "error: write output: %v\n", err)
		return 1
	}
	return 0
}

func parseCommand(args []string, stderr io.Writer) (command, error) {
	simple := map[string]command{
		"health":            {method: http.MethodGet, path: "/api/health"},
		"whoami":            {method: http.MethodGet, path: "/api/auth/me", requiresAuth: true},
		"summary":           {method: http.MethodGet, path: "/api/analytics/summary", requiresAuth: true},
		"templates":         {method: http.MethodGet, path: "/api/analytics/templates", requiresAuth: true},
		"notifications":     {method: http.MethodGet, path: "/api/notify/targets", requiresAuth: true},
		"withdraw-settings": {method: http.MethodGet, path: "/api/withdraw/settings", requiresAuth: true},
		"withdraw-accounts": {method: http.MethodGet, path: "/api/withdraw/accounts", requiresAuth: true},
		"refresh":           {method: http.MethodPost, path: "/api/analytics/refresh", requiresAuth: true},
		"upgrades":          {method: http.MethodGet, path: "/api/upgrades", requiresAuth: true},
		"refresh-upgrades":  {method: http.MethodPost, path: "/api/upgrades/refresh", requiresAuth: true},
		"links":             {method: http.MethodGet, path: "/api/links", requiresAuth: true},
		"refresh-links":     {method: http.MethodPost, path: "/api/links/refresh", requiresAuth: true},
		"proposals":         {method: http.MethodGet, path: "/api/proposals", requiresAuth: true},
		"research":          {method: http.MethodGet, path: "/api/research", requiresAuth: true},
		"creators":          {method: http.MethodGet, path: "/api/research/creators", requiresAuth: true},
		"correlations":      {method: http.MethodGet, path: "/api/research/correlations", requiresAuth: true},
	}
	if cmd, ok := simple[args[0]]; ok {
		if len(args) != 1 {
			return command{}, fmt.Errorf("%s takes no arguments", args[0])
		}
		return cmd, nil
	}

	switch args[0] {
	case "raw":
		return parseRawCommand(args[1:], stderr)
	case "payouts":
		payoutFlags := flag.NewFlagSet("payouts", flag.ContinueOnError)
		payoutFlags.SetOutput(stderr)
		days := payoutFlags.Int("days", 30, "history window in days (1-365)")
		if err := payoutFlags.Parse(args[1:]); err != nil {
			return command{}, err
		}
		if payoutFlags.NArg() != 0 {
			return command{}, fmt.Errorf("payouts takes no positional arguments")
		}
		if *days < 1 || *days > 365 {
			return command{}, fmt.Errorf("days must be between 1 and 365")
		}
		return command{
			method:       http.MethodGet,
			path:         "/api/analytics/payout?days=" + strconv.Itoa(*days),
			requiresAuth: true,
		}, nil
	case "kind", "origin", "fixed", "upgraded", "urgent":
		if len(args) != 3 {
			if args[0] == "urgent" {
				return command{}, fmt.Errorf("urgent requires a template id and why its upgrade is urgent (\"\" to clear)")
			}
			if args[0] == "upgraded" {
				return command{}, fmt.Errorf("upgraded requires a template id and the date an upgrade was pushed (YYYY-MM-DD, or \"\" to clear)")
			}
			if args[0] == "fixed" {
				return command{}, fmt.Errorf("fixed requires a template id and when a fix was pushed (YYYY-MM-DD, an RFC 3339 time, or \"\" to clear)")
			}
			if args[0] == "origin" {
				return command{}, fmt.Errorf("origin requires a template id and an origin (original, competitive, or \"\" to unmark)")
			}
			return command{}, fmt.Errorf("kind requires a template id and a kind (business, ai, media, desktop, agent, devtools, or \"\" to unsort)")
		}
		body, _ := json.Marshal(map[string]string{args[0]: args[2]})
		return command{
			method:       http.MethodPut,
			path:         "/api/templates/" + url.PathEscape(args[1]) + "/" + args[0],
			requiresAuth: true,
			body:         string(body),
		}, nil
	case "track", "untrack":
		if len(args) != 2 {
			return command{}, fmt.Errorf("%s requires one search keyword", args[0])
		}
		if args[0] == "untrack" {
			return command{method: http.MethodDelete, path: "/api/search/keywords/" + url.PathEscape(args[1]), requiresAuth: true}, nil
		}
		body, _ := json.Marshal(map[string]string{"query": args[1]})
		return command{method: http.MethodPost, path: "/api/search/keywords", requiresAuth: true, body: string(body)}, nil
	case "candidate":
		if len(args) != 3 && len(args) != 4 {
			return command{}, fmt.Errorf("candidate requires a group key (as the Candidates page shows it), a status (shortlist, skip, or \"\" to clear) and an optional note")
		}
		note := ""
		if len(args) == 4 {
			note = args[3]
		}
		body, _ := json.Marshal(map[string]string{"status": args[2], "note": note})
		return command{method: http.MethodPut, path: "/api/candidates/" + url.PathEscape(args[1]), requiresAuth: true, body: string(body)}, nil
	case "proposal":
		if len(args) != 3 && len(args) != 4 {
			return command{}, fmt.Errorf("proposal requires a URL, a status (building, published, skipped, or \"\" for new) and an optional reply")
		}
		reply := ""
		if len(args) == 4 {
			reply = args[3]
		}
		body, _ := json.Marshal(map[string]string{"url": args[1], "status": args[2], "reply": reply})
		return command{method: http.MethodPut, path: "/api/proposals", requiresAuth: true, body: string(body)}, nil
	case "propose":
		if len(args) != 2 && len(args) != 3 {
			return command{}, fmt.Errorf("propose requires a URL and an optional note")
		}
		if !strings.HasPrefix(args[1], "https://") && !strings.HasPrefix(args[1], "http://") {
			return command{}, fmt.Errorf("propose requires a URL starting with https://")
		}
		note := ""
		if len(args) == 3 {
			note = args[2]
		}
		body, _ := json.Marshal(map[string]string{"text": args[1], "note": note})
		return command{method: http.MethodPost, path: "/api/proposals", requiresAuth: true, body: string(body)}, nil
	case "auto-run":
		return parseAutoRun(args[1:], stderr)
	case "note":
		return parseNote(args[1:], stderr)
	case "creator":
		if len(args) != 2 {
			return command{}, fmt.Errorf("creator requires a workspace id (as creators lists it)")
		}
		return command{method: http.MethodGet, path: "/api/research/creators/" + url.PathEscape(args[1]), requiresAuth: true}, nil
	case "watch", "unwatch":
		if (args[0] == "watch" && len(args) != 2 && len(args) != 3) || (args[0] == "unwatch" && len(args) != 2) {
			if args[0] == "unwatch" {
				return command{}, fmt.Errorf("unwatch requires a workspace id")
			}
			return command{}, fmt.Errorf("watch requires a workspace id and an optional note on why")
		}
		path := "/api/research/creators/" + url.PathEscape(args[1]) + "/watch"
		if args[0] == "unwatch" {
			return command{method: http.MethodDelete, path: path, requiresAuth: true}, nil
		}
		note := ""
		if len(args) == 3 {
			note = args[2]
		}
		body, _ := json.Marshal(map[string]string{"note": note})
		return command{method: http.MethodPut, path: path, requiresAuth: true, body: string(body)}, nil
	case "get":
		if len(args) != 2 {
			return command{}, fmt.Errorf("get requires exactly one API path")
		}
		path := args[1]
		if strings.ContainsAny(path, "\r\n") || strings.Contains(path, "://") {
			return command{}, fmt.Errorf("get expects a path, not a URL")
		}
		if !strings.HasPrefix(path, "/") {
			path = "/api/" + path
		}
		return command{method: http.MethodGet, path: path, requiresAuth: true}, nil
	default:
		return command{}, fmt.Errorf("unknown command %q (run dispatcherctl help)", args[0])
	}
}

func resolveCredentialsPath(configured string) (string, error) {
	if strings.TrimSpace(configured) != "" {
		return configured, nil
	}
	return defaultCredentialsPath()
}

func resolveDispatcherURL(configured, credentialsPath string, prompt bool, input io.Reader, output io.Writer) (string, error) {
	if configured = strings.TrimSpace(configured); configured != "" {
		return configured, nil
	}
	stored, ok, err := loadStoredURL(credentialsPath)
	if err != nil {
		return "", err
	}
	if ok {
		return stored, nil
	}
	if !prompt {
		return defaultDispatcherURL, nil
	}

	fmt.Fprint(output, "Dispatcher URL: ")
	value, err := bufio.NewReader(input).ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return "", fmt.Errorf("read Dispatcher URL: %w", err)
	}
	value = strings.TrimSpace(value)
	if value == "" {
		return "", errors.New("Dispatcher URL is required (or pass --url or set DISPATCHER_URL)")
	}
	return value, nil
}

func printUsage(w io.Writer) {
	fmt.Fprint(w, `Usage:
  dispatcherctl [flags] <command>

Flags:
  --url URL          Dispatcher instance (env: DISPATCHER_URL; defaults to saved login)
  --config PATH      Credentials file (env: DISPATCHER_CONFIG)
  --compact          Emit compact JSON
  --timeout DURATION HTTP timeout (default: 1m30s)

Query commands:
  health                   Check whether the instance and database are up
  whoami                   Show the authenticated Railway user
  summary                  Show the latest analytics totals
  templates                List current template analytics
  payouts [--days N]       Show payout history (default: 30 days)
  upgrades                 List pinned images and newer upstream tags
  links                    List broken or unverified links in template readmes
  notifications            List notification targets
  withdraw-settings        Show auto-withdraw settings
  withdraw-accounts        List payout destinations and balance
  proposals                List apps the owner proposed, new ones first
  research                 List the research reports and notebook notes
  creators                 List marketplace creators (top 150, watched, ours)
  creator WORKSPACE_ID     One creator's listings, months and changes
  correlations             Compute the Research page's correlation studies
  get PATH                 GET any authenticated API path

Raw data (newest first):
  raw snapshots            Hourly projects, deployments, earnings and health
  raw payouts              Mirrored withdrawals and credit payouts
  raw search               Search results and positions by keyword
  raw market               Daily marketplace metrics and rank ranges
  raw changes              Observed name, code, description and icon edits
  raw experiments          Dated changes from Research experiment tables
    --template ID|CODE     Filter all except payouts
    --query KEYWORD        Exact keyword (search and experiments)
    --workspace ID         Creator workspace (market)
    --days N               Last N days (instead of --since)
    --since T, --until T   Inclusive start and exclusive end (UTC date or RFC 3339)
    --limit N, --offset N  Page size (default 1000, max 10000) and rows to skip

Other commands:
  login                    Authenticate through Dispatcher and Railway OAuth
  logout                   Remove the saved session for this instance
  refresh                  Collect a fresh analytics snapshot
  refresh-upgrades         Re-check every template image against its registry
  refresh-links            Re-check every link in every template readme
  kind TEMPLATE_ID KIND    Set a template's kind: business, ai, media, desktop,
                           agent or devtools ("" leaves it unsorted)
  origin TEMPLATE_ID ORIGIN
                           Set a template's origin: original or competitive
                           ("" leaves it unmarked)
  fixed TEMPLATE_ID DATE   Record when a health fix was pushed: YYYY-MM-DD (today
                           records the time too), or the moment it went out as
                           RFC 3339 (2026-11-17T07:40:00Z); "" clears it
  upgraded TEMPLATE_ID DATE
                           Record the day an upgrade was pushed (YYYY-MM-DD,
                           "" clears it; the daily check also sets it when a
                           pinned version changes)
  urgent TEMPLATE_ID REASON
                           Put a template's upgrade first: a security fix or a
                           fix for what we break on ("" clears; the daily
                           check clears it once the template is current)
  propose URL [NOTE]       Add an app to the proposals inbox, with a note saying
                           where it was found (one already there is left as is)
  proposal URL STATUS [REPLY]
                           Answer a proposal: building, published or skipped
                           ("" puts it back to new), with a reply the owner reads
  track KEYWORD            Track a search keyword (its rank is read daily)
  untrack KEYWORD          Stop tracking a keyword added by hand
  candidate KEY STATUS [NOTE]
                           Mark a Candidates group: shortlist or skip ("" clears),
                           with a one-line note the page shows
  auto-run [flags] ID STATUS
                           Record a run of the unattended jobs for the
                           Automation page; ID is STAMP-JOB (2026-12-07-0106-build),
                           STATUS running, ok, failed, timeout, limit, deferred,
                           skipped or idle. Flags: --started, --ended, --retry-at
                           (RFC 3339), --rc N, --summary TEXT, --report FILE,
                           --log FILE
  note [flags] KIND TITLE  Add a research note: finding, experiment,
                           observation or idea. Flags: --topic TEXT,
                           --status open|running|settled|dropped,
                           --body FILE (markdown), --id N edits note N instead,
                           --keep-date with --id leaves its edited date alone
                           (for a wording fix)
  watch WORKSPACE_ID [NOTE]
                           Watch a creator on the Research page, with why
  unwatch WORKSPACE_ID     Stop watching a creator
  version                  Print the CLI version
  help                     Show this help
`)
}

// parseAutoRun builds the PUT for one run of auto/run.sh. Files are read here,
// so a report or log that can't be read fails the command, not the server.
func parseAutoRun(args []string, stderr io.Writer) (command, error) {
	fs := flag.NewFlagSet("auto-run", flag.ContinueOnError)
	fs.SetOutput(stderr)
	started := fs.String("started", "", "when the run started (RFC 3339)")
	ended := fs.String("ended", "", "when it ended (RFC 3339)")
	retryAt := fs.String("retry-at", "", "when it runs again after a usage limit (RFC 3339)")
	rc := fs.Int("rc", -1, "exit code (-1: none)")
	summary := fs.String("summary", "", "one line; defaults to the report's first line")
	reportPath := fs.String("report", "", "report file (markdown)")
	logPath := fs.String("log", "", "log file")
	if err := fs.Parse(args); err != nil {
		return command{}, err
	}
	if fs.NArg() != 2 {
		return command{}, fmt.Errorf("auto-run requires a run id (STAMP-JOB) and a status, after any flags")
	}
	id := fs.Arg(0)
	// The stamp (2026-12-07-0106) has four dashes; the job is the rest, dashes
	// and all for a one-off such as once-zammad-0026.
	parts := strings.SplitN(id, "-", 5)
	if len(parts) < 5 || parts[4] == "" {
		return command{}, fmt.Errorf("run id must be STAMP-JOB, as 2026-12-07-0106-build")
	}
	body := map[string]any{"id": id, "job": parts[4], "status": fs.Arg(1), "summary": *summary}
	if *started == "" {
		return command{}, fmt.Errorf("auto-run requires --started")
	}
	for key, value := range map[string]string{"startedAt": *started, "endedAt": *ended, "retryAt": *retryAt} {
		if value == "" {
			continue
		}
		t, err := time.Parse(time.RFC3339, value)
		if err != nil {
			return command{}, fmt.Errorf("%s: %q is not an RFC 3339 time", key, value)
		}
		body[key] = t
	}
	if *rc >= 0 {
		body["exitCode"] = *rc
	}
	for key, path := range map[string]string{"report": *reportPath, "log": *logPath} {
		if path == "" {
			continue
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return command{}, err
		}
		body[key] = string(data)
	}
	data, _ := json.Marshal(body)
	return command{method: http.MethodPut, path: "/api/auto/runs", requiresAuth: true, body: string(data)}, nil
}

// parseNote builds the POST (or, with --id, the PUT) for a research note.
// The body is read here, so a file that can't be read fails the command.
func parseNote(args []string, stderr io.Writer) (command, error) {
	fs := flag.NewFlagSet("note", flag.ContinueOnError)
	fs.SetOutput(stderr)
	topic := fs.String("topic", "", "topic, as Search, Health or Creators")
	status := fs.String("status", "", "open, running, settled or dropped")
	bodyPath := fs.String("body", "", "markdown file with the note's text")
	id := fs.Int("id", 0, "edit this note instead of adding one")
	keepDate := fs.Bool("keep-date", false, "with --id: leave the note's edited date alone (a wording fix)")
	if err := fs.Parse(args); err != nil {
		return command{}, err
	}
	if fs.NArg() != 2 {
		return command{}, fmt.Errorf("note requires a kind (finding, experiment, observation or idea) and a title, after any flags")
	}
	if *keepDate && *id <= 0 {
		return command{}, fmt.Errorf("--keep-date goes with --id: a new note has no date to keep")
	}
	body := map[string]any{"kind": fs.Arg(0), "title": fs.Arg(1), "topic": *topic, "status": *status}
	if *keepDate {
		body["keepDate"] = true
	}
	if *bodyPath != "" {
		data, err := os.ReadFile(*bodyPath)
		if err != nil {
			return command{}, err
		}
		body["body"] = string(data)
	}
	data, _ := json.Marshal(body)
	if *id > 0 {
		// An edit replaces the whole note, so it needs the text.
		if *bodyPath == "" {
			return command{}, fmt.Errorf("editing a note with --id needs --body with its full text")
		}
		return command{method: http.MethodPut, path: "/api/research/notes/" + strconv.Itoa(*id), requiresAuth: true, body: string(data)}, nil
	}
	return command{method: http.MethodPost, path: "/api/research/notes", requiresAuth: true, body: string(data)}, nil
}
