package main

import (
	"encoding/json"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"gorm.io/gorm"
)

// AutoRun is one run of the unattended jobs (auto/run.sh on pop-os): scout,
// monitor, build, publish, upgrades, recheck, alpha, or a one-off (once-NAME). run.sh posts it through dispatcherctl
// when the job starts and again when it ends, so the Automation page shows
// what ran, what it reported and why it stopped, without a terminal.
type AutoRun struct {
	// ID is the run's stamp and job, as in its report name: 2026-12-07-0106-build.
	ID  string `gorm:"primaryKey" json:"id"`
	Job string `json:"job"`
	// Status: running, ok, failed, timeout, limit (stopped by the Claude usage
	// limit, resumes at RetryAt), deferred (put off until RetryAt without
	// starting), skipped (could not start: a login or the lock) or idle
	// (checked and found nothing to do; publish keeps only its latest, and
	// RetryAt is then when a slot frees for the approved drafts that wait).
	Status    string     `json:"status"`
	ExitCode  *int       `json:"exitCode"`
	StartedAt time.Time  `json:"startedAt"`
	EndedAt   *time.Time `json:"endedAt"`
	RetryAt   *time.Time `json:"retryAt"`
	Summary   string     `json:"summary"`
	Report    string     `json:"report,omitempty"`
	Log       string     `json:"log,omitempty"`
	UpdatedAt time.Time  `json:"updatedAt"`
	// Codex: Codex finished the run after Claude met its usage limit. Read
	// from the line run.sh ends such a report with, never stored.
	Codex bool `gorm:"->;-:migration" json:"codex,omitempty"`
}

// autoRunCodex is that line, as run.sh writes it.
const autoRunCodex = "_Codex completed this run"

// AutoNeed is what one run asks of the owner: the "Needs you" section its
// brief has it write.
type AutoNeed struct {
	ID        string    `json:"id"`
	Job       string    `json:"job"`
	StartedAt time.Time `json:"startedAt"`
	// Title is what the heading adds after "Needs you:", if anything.
	Title string `json:"title,omitempty"`
	Text  string `json:"text"`
}

var autoRunStatuses = map[string]bool{
	"running": true, "ok": true, "failed": true, "timeout": true,
	"limit": true, "deferred": true, "skipped": true, "idle": true,
}

var autoRunID = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{4}-[a-z][a-z0-9-]*$`)

// Runs older than this are dropped when a new one arrives.
const autoRunKeep = 90 * 24 * time.Hour

// Reports and logs are a few KB; this only stops a runaway log.
const autoRunTextCap = 256 << 10

// run.sh's own banners above Claude's report, which the status already says.
var autoRunBanner = regexp.MustCompile(`^\*\*(Stopped|The run ended)\b`)
var listNumber = regexp.MustCompile(`^\d+\.\s+`)
var markdownMarks = strings.NewReplacer("**", "", "__", "", "`", "")

// autoRunBody is the report proper. run.sh heads the file with "# job stamp";
// with --output-format text, the messages Claude printed while it worked come
// next, and the report itself opens with Claude's own "# " heading.
func autoRunBody(report string) string {
	lines := strings.Split(report, "\n")
	for i := 1; i < len(lines); i++ {
		if strings.HasPrefix(lines[i], "# ") {
			return strings.Join(lines[i:], "\n")
		}
	}
	return report
}

// autoRunSummary is the report's first line of prose: Claude opens each report
// with its verdict. A short line ("Nothing.") is read with its heading.
func autoRunSummary(report string) string {
	heading := ""
	for _, line := range strings.Split(autoRunBody(report), "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "#") {
			heading = strings.TrimSpace(strings.TrimLeft(line, "#"))
			if strings.HasPrefix(line, "# ") {
				heading = "" // the report's title, not a section
			}
			continue
		}
		if line == "" || autoRunBanner.MatchString(line) || strings.HasPrefix(line, "---") || strings.HasPrefix(line, "|") {
			continue
		}
		line = strings.TrimSpace(markdownMarks.Replace(listNumber.ReplaceAllString(strings.TrimLeft(line, "-*> "), "")))
		if heading != "" && len([]rune(line)) < 40 {
			line = heading + ": " + line
		}
		if r := []rune(line); len(r) > 280 {
			line = strings.TrimSpace(string(r[:279])) + "…"
		}
		return line
	}
	return ""
}

var autoRunNeedsHeading = regexp.MustCompile(`(?mi)^(#{1,3}) +needs (?:you|your decision|the owner)\b[ \t]*:?[ \t]*(.*)$`)

// autoRunNeeds is the report's "Needs you" section: what the heading adds,
// and the text up to the next heading of its level or above.
func autoRunNeeds(report string) (title, text string) {
	m := autoRunNeedsHeading.FindStringSubmatchIndex(report)
	if m == nil {
		return "", ""
	}
	level := m[3] - m[2]
	title = strings.TrimSpace(report[m[4]:m[5]])
	if r := []rune(title); len(r) > 0 {
		title = strings.ToUpper(string(r[:1])) + string(r[1:])
	}
	var lines []string
	fenced := false
	for _, line := range strings.Split(report[m[1]:], "\n") {
		if strings.HasPrefix(line, "```") {
			fenced = !fenced
		}
		marks := len(line) - len(strings.TrimLeft(line, "#"))
		if !fenced && marks > 0 && marks <= level && strings.HasPrefix(line[marks:], " ") {
			break
		}
		lines = append(lines, line)
	}
	return title, strings.TrimSpace(strings.Join(lines, "\n"))
}

// openAutoNeeds is what the jobs ask for now, newest first. The monitor goes
// over everything each morning and repeats what is still open, so its latest
// list replaces every one before it; only later runs add to it.
func openAutoNeeds(db *gorm.DB) ([]AutoNeed, error) {
	needs := []AutoNeed{}
	var runs []AutoRun
	err := db.Select("id", "job", "started_at", "report").
		Where("report <> '' AND started_at >= ?", time.Now().UTC().AddDate(0, 0, -7)).
		Order("started_at DESC").Find(&runs).Error
	if err != nil {
		return nil, err
	}
	for _, run := range runs {
		title, text := autoRunNeeds(run.Report)
		if text == "" {
			continue
		}
		needs = append(needs, AutoNeed{ID: run.ID, Job: run.Job, StartedAt: run.StartedAt, Title: title, Text: text})
		if run.Job == "monitor" {
			break
		}
	}
	return needs, nil
}

func capText(s string) string {
	if len(s) <= autoRunTextCap {
		return s
	}
	return s[:autoRunTextCap] + "\n\n[cut at 256 KB]"
}

// handleAutoRuns lists the runs of the last `days` (default 14, at most 90),
// newest first, without their report and log bodies, and what they need from
// the owner.
func handleAutoRuns(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		days, _ := strconv.Atoi(r.URL.Query().Get("days"))
		if days < 1 || days > 90 {
			days = 14
		}
		var runs []AutoRun
		err := db.WithContext(r.Context()).
			Select("id, job, status, exit_code, started_at, ended_at, retry_at, summary, updated_at, coalesce(contains(report, ?), false) AS codex", autoRunCodex).
			Where("started_at >= ?", time.Now().UTC().AddDate(0, 0, -days)).
			Order("started_at DESC").Find(&runs).Error
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		needs, err := openAutoNeeds(db.WithContext(r.Context()))
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"runs": runs, "needs": needs})
	}
}

func handleAutoRun(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var run AutoRun
		err := db.WithContext(r.Context()).Where("id = ?", r.PathValue("id")).Take(&run).Error
		if err == gorm.ErrRecordNotFound {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such run"})
			return
		}
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		run.Codex = strings.Contains(run.Report, autoRunCodex)
		writeJSON(w, http.StatusOK, run)
	}
}

// handleRecordAutoRun stores a run whole, replacing what an earlier post of the
// same run said (the start, then the end).
func handleRecordAutoRun(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var run AutoRun
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4*autoRunTextCap)).Decode(&run); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "body must be a JSON run"})
			return
		}
		if !autoRunID.MatchString(run.ID) || !strings.HasSuffix(run.ID, "-"+run.Job) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "id must be STAMP-JOB, as 2026-12-07-0106-build"})
			return
		}
		if !autoRunStatuses[run.Status] {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "status must be running, ok, failed, timeout, limit, deferred, skipped or idle"})
			return
		}
		if run.StartedAt.IsZero() {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "startedAt is required"})
			return
		}
		run.Report, run.Log = capText(run.Report), capText(run.Log)
		run.Summary = strings.TrimSpace(run.Summary)
		if run.Summary == "" {
			run.Summary = autoRunSummary(run.Report)
		}
		run.StartedAt = run.StartedAt.UTC()
		run.UpdatedAt = time.Now().UTC()
		err := db.WithContext(r.Context()).Transaction(func(tx *gorm.DB) error {
			// Raw SQL: the DuckDB dialect drops GORM's OnConflict clause.
			if err := tx.Exec(`INSERT OR REPLACE INTO auto_runs
				(id, job, status, exit_code, started_at, ended_at, retry_at, summary, report, log, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				run.ID, run.Job, run.Status, run.ExitCode, run.StartedAt, run.EndedAt, run.RetryAt,
				run.Summary, run.Report, run.Log, run.UpdatedAt).Error; err != nil {
				return err
			}
			// Publishing is checked every few hours, and a check that found
			// nothing to do only says the job is alive: the last is all that's
			// worth keeping. A check posted late drops older ones, never newer.
			// The other jobs have a time to run, and a day without a run reads
			// as missing, so their idle runs stay.
			if run.Status == "idle" && run.Job == "publish" {
				if err := tx.Where("job = ? AND status = 'idle' AND id < ?", run.Job, run.ID).Delete(&AutoRun{}).Error; err != nil {
					return err
				}
			}
			return tx.Where("started_at < ?", time.Now().UTC().Add(-autoRunKeep)).Delete(&AutoRun{}).Error
		})
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"id": run.ID, "status": run.Status})
	}
}
