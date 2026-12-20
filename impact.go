package main

import (
	"net/http"
	"sort"
	"strings"
	"time"

	"gorm.io/gorm"
)

// The watch uses complete UTC days. Project gains follow Timeline's positive
// hourly deltas. Railway deployments include redeploys and update more slowly.
type impactDay struct {
	Date        string   `json:"date"`
	Projects    *int64   `json:"newProjects"`
	Deployments *int64   `json:"deployments"`
	Health      *float64 `json:"health"`
	Complete    bool     `json:"complete"`
	ShortGap    bool     `json:"shortGap,omitempty"`
	// The position range keeps ties honest on days without a recorded sort order.
	Catalog *rankRange `json:"catalog"`
	Popular *rankRange `json:"popular"`
	Search  *int       `json:"search"` // 0 outside returned results, nil if not sampled
}
type rankRange struct {
	First int `json:"first"`
	Last  int `json:"last"`
}
type impactTotals struct {
	ShortGap    bool   `json:"shortGap,omitempty"`
	Projects    int64  `json:"newProjects"`
	Deployments *int64 `json:"deployments"`
}
type impactChange struct {
	Date    string        `json:"date"`
	Change  string        `json:"change"`
	Query   string        `json:"query,omitempty"`
	NoteID  uint          `json:"noteId,omitempty"`
	Before  *impactTotals `json:"before"`
	After   *impactTotals `json:"after"`
	Overlap bool          `json:"overlap"`
}
type quietPeriod struct {
	Days       int     `json:"days"`
	Previous28 int64   `json:"previous28"`
	Expected   float64 `json:"expected"`
}
type impactTemplate struct {
	TemplateID       string         `json:"templateId"`
	Name             string         `json:"name"`
	Code             string         `json:"code"`
	Health           *float64       `json:"health"`
	Quiet            *quietPeriod   `json:"quiet"`
	QuietDeployments *quietPeriod   `json:"quietDeployments"`
	Changes          []impactChange `json:"changes"`
	Days             []impactDay    `json:"days,omitempty"`
	SearchQuery      string         `json:"searchQuery,omitempty"`
	Keywords         []string       `json:"keywords,omitempty"`
}
type impactResponse struct {
	SampledAt time.Time         `json:"sampledAt"`
	Stale     bool              `json:"stale"`
	Window    int               `json:"window"`
	Templates []*impactTemplate `json:"templates"`
}

func handleImpact(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		n := 14
		switch q.Get("window") {
		case "7":
			n = 7
		case "14", "":
		default:
			writeJSON(w, 400, map[string]string{"error": "window must be 7 or 14 days"})
			return
		}
		on := q.Get("on")
		now := time.Now().UTC()
		if on != "" {
			day, err := time.Parse(time.DateOnly, on)
			if err != nil || day.After(now) || day.Before(now.Truncate(24*time.Hour).AddDate(0, 0, -89)) || q.Get("template") == "" {
				writeJSON(w, 400, map[string]string{"error": "choose a template and a UTC date in the last 90 days"})
				return
			}
		}
		data, err := loadImpact(db.WithContext(r.Context()), now, n, q.Get("template"), strings.TrimSpace(q.Get("query")), on)
		if err != nil {
			writeJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, 200, data)
	}
}

func impactSum(days []impactDay, start, n int) *impactTotals {
	if start < 0 || start+n > len(days) {
		return nil
	}
	total := &impactTotals{Deployments: pointerTo(int64(0))}
	for _, day := range days[start : start+n] {
		if !day.Complete || day.Projects == nil {
			return nil
		}
		total.Projects += *day.Projects
		total.ShortGap = total.ShortGap || day.ShortGap
		if day.Deployments == nil {
			total.Deployments = nil
		} else if total.Deployments != nil {
			*total.Deployments += *day.Deployments
		}
	}
	return total
}

// Test each counter independently. Require activity on five separate
// days to rule out one launch spike. Today's partial reading can dismiss
// a pause but can never count as a full quiet day.
func quietWatch(days []impactDay, count func(impactDay) *int64) *quietPeriod {
	if len(days) < 31 {
		return nil
	}
	end := len(days) - 1
	if today := count(days[end]); today == nil || *today > 0 {
		return nil
	}
	start := end
	for start > 0 && days[start-1].Complete {
		v := count(days[start-1])
		if v == nil || *v != 0 {
			break
		}
		start--
	}
	n := end - start
	if n < 2 || start < 28 {
		return nil
	}
	active := 0
	var prior int64
	for _, d := range days[start-28 : start] {
		v := count(d)
		if !d.Complete || v == nil {
			return nil
		}
		if *v > 0 {
			active++
		}
		prior += *v
	}
	expected := float64(prior) * float64(n) / 28
	if active < 5 || expected < 3 {
		return nil
	}
	return &quietPeriod{n, prior, expected}
}

func projectsOn(d impactDay) *int64    { return d.Projects }
func deploymentsOn(d impactDay) *int64 { return d.Deployments }

func (t *impactTemplate) compare(n int) {
	sort.SliceStable(t.Changes, func(i, j int) bool { return t.Changes[i].Date > t.Changes[j].Date })
	for i := range t.Changes {
		c := &t.Changes[i]
		pos := sort.Search(len(t.Days), func(k int) bool { return t.Days[k].Date >= c.Date })
		if pos == len(t.Days) || t.Days[pos].Date != c.Date {
			continue
		}
		c.Before = impactSum(t.Days, pos-n, n)
		c.After = impactSum(t.Days, pos+1, n)
		for j, other := range t.Changes {
			if i == j || other.Change == "Selected date" {
				continue
			}
			if c.Date == other.Date && c.Change == other.Change && c.NoteID == other.NoteID {
				continue
			}
			if other.Date >= t.Days[max(0, pos-n)].Date && other.Date <= t.Days[min(len(t.Days)-1, pos+n)].Date {
				c.Overlap = true
				break
			}
		}
	}
}

// Explicit experiment tables give the notebook a way to date past edits
// without guessing a deployment date from the note's creation timestamp.
type experimentEdit struct {
	Date   string `json:"date"`
	Code   string `json:"code"`
	Change string `json:"change"`
	Query  string `json:"query"`
	NoteID uint   `json:"noteId"`
	Title  string `json:"title"`
	Status string `json:"status"`
}

func experimentEdits(notes []ResearchNote) []experimentEdit {
	var edits []experimentEdit
	for _, note := range notes {
		table := false
		for _, line := range strings.Split(note.Body, "\n") {
			line = strings.TrimSpace(line)
			if !strings.HasPrefix(line, "|") {
				table = false
				continue
			}
			cols := strings.Split(strings.TrimSuffix(strings.TrimPrefix(line, "|"), "|"), "|")
			if len(cols) < 4 {
				continue
			}
			for i := range cols {
				cols[i] = strings.TrimSpace(cols[i])
			}
			if cols[0] == "Changed (UTC)" && cols[1] == "Template code" && cols[2] == "Change" && cols[3] == "Search" {
				table = true
				continue
			}
			if !table {
				continue
			}

			if _, err := time.Parse(time.DateOnly, cols[0]); err != nil || cols[1] == "" || cols[2] == "" {
				continue
			}
			edits = append(edits, experimentEdit{cols[0], cols[1], cols[2], cols[3], note.ID, note.Title, note.Status})
		}
	}
	return edits
}

func addExperimentRows(notes []ResearchNote, byCode map[string]*impactTemplate, first, last string) {
	for _, edit := range experimentEdits(notes) {
		t := byCode[edit.Code]
		if t == nil || edit.Date < first || edit.Date > last {
			continue
		}
		// Enrich a matching observation instead of counting the edit twice.
		change := impactChange{Date: edit.Date, Change: edit.Change, Query: edit.Query, NoteID: edit.NoteID}
		matched := false
		for i, c := range t.Changes {
			if c.Date == change.Date && strings.EqualFold(c.Change, change.Change) && c.NoteID == 0 {
				t.Changes[i] = change
				matched = true
				break
			}
		}
		if !matched {
			t.Changes = append(t.Changes, change)
		}
	}
}

// Use one daily row per listing. Restrict detail reads by ID so the
// listing keeps its history across changes to its public code.
type impactReading struct {
	TemplateID, Date, Name, Code                   string
	LastAt                                         time.Time
	Projects, Deployments                          *int64
	Health                                         *float64
	Covered, ShortGap, Renamed, Reworded, Reimaged bool
}

const impactSQL = `
WITH samples AS (
 SELECT template_id, name, code, sampled_at, template_health,
  strftime(timezone('UTC', sampled_at), '%Y-%m-%d') AS d,
  lag(sampled_at) OVER w AS prior_at,
  projects - lag(projects) OVER w AS gain,
  total_deployments - lag(total_deployments) OVER w AS deploys,
  name <> lag(name) OVER w AS renamed,
  listing_description <> lag(listing_description) OVER w AS reworded,
  listing_image <> lag(listing_image) OVER w AS reimaged
 FROM template_snapshots
 WHERE status='PUBLISHED' AND sampled_at >= ?
   AND (? = '' OR template_id IN (
     SELECT template_id FROM template_snapshots WHERE code = ? AND sampled_at = ?
   ))
 WINDOW w AS (PARTITION BY template_id ORDER BY sampled_at, id)
)
SELECT template_id,d AS date,last(name ORDER BY sampled_at) AS name,last(code ORDER BY sampled_at) AS code,
 max(sampled_at) AS last_at,last(template_health ORDER BY sampled_at) AS health,
 -- A short outage inside a day still has both counter readings in
 -- that same bucket. A gap across midnight could move gains between days.
 bool_and(coalesce(sampled_at - prior_at <= INTERVAL '150 minutes' OR
   (sampled_at - prior_at <= INTERVAL '6 hours' AND
    strftime(timezone('UTC',prior_at),'%Y-%m-%d')=d),false)) AS covered,
 bool_or(sampled_at - prior_at > INTERVAL '150 minutes') AS short_gap,
 cast(sum(CASE WHEN gain IS NOT NULL THEN greatest(0,gain) END) AS BIGINT) AS projects,
 CASE WHEN count(deploys)=count(*) THEN cast(sum(greatest(0,deploys)) AS BIGINT) END AS deployments,
 bool_or(renamed) AS renamed,bool_or(reworded) AS reworded,bool_or(reimaged) AS reimaged
FROM samples GROUP BY template_id,d ORDER BY d,template_id`

func loadImpact(db *gorm.DB, now time.Time, n int, code, query, on string) (*impactResponse, error) {
	today := now.UTC().Truncate(24 * time.Hour)
	first := today.AddDate(0, 0, -103) // 90 anchor dates plus 14 days of baseline
	var rows []impactReading
	latest, err := scanTime(db.Statement.Context, db, "SELECT max(sampled_at) FROM template_snapshots WHERE status='PUBLISHED'")
	if err != nil || latest == nil {
		return nil, err
	}
	if err := db.Raw(impactSQL, first.AddDate(0, 0, -1), code, code, *latest).Scan(&rows).Error; err != nil {
		return nil, err
	}
	out := &impactResponse{Window: n, SampledAt: *latest, Templates: []*impactTemplate{}}
	out.Stale = now.Sub(out.SampledAt) > 150*time.Minute
	byID := map[string]*impactTemplate{}
	byCode := map[string]*impactTemplate{}
	dates := map[string]int{}
	for i := 0; i < 104; i++ {
		dates[first.AddDate(0, 0, i).Format(time.DateOnly)] = i
	}
	for _, r := range rows {
		if !r.LastAt.Equal(out.SampledAt) || (code != "" && r.Code != code) {
			continue
		}
		t := &impactTemplate{TemplateID: r.TemplateID, Name: r.Name, Code: r.Code, Health: r.Health, Days: make([]impactDay, len(dates)), Changes: []impactChange{}}
		for date, i := range dates {
			t.Days[i].Date = date
		}
		byID[t.TemplateID] = t
		byCode[t.Code] = t
		out.Templates = append(out.Templates, t)
	}
	for _, r := range rows {
		t := byID[r.TemplateID]
		i, ok := dates[r.Date]
		if t == nil || !ok {
			continue
		}
		d := &t.Days[i]
		d.Health = r.Health
		if r.Covered {
			d.Projects, d.Deployments = r.Projects, r.Deployments
			d.ShortGap = r.ShortGap
			d.Complete = i < len(dates)-1 && first.AddDate(0, 0, i+1).Sub(r.LastAt) <= 150*time.Minute
		}
		var fields []string
		if r.Renamed {
			fields = append(fields, "Name")
		}
		if r.Reworded {
			fields = append(fields, "Description")
		}
		if r.Reimaged {
			fields = append(fields, "Icon")
		}
		if len(fields) > 0 {
			t.Changes = append(t.Changes, impactChange{Date: r.Date, Change: strings.Join(fields, ", ")})
		}
	}
	var records []struct{ TemplateID, Date, Label string }
	if err := db.Raw(`SELECT template_id,fixed_on AS date,'Health fix' AS label FROM template_fixes
 UNION ALL SELECT template_id,upgraded_on,'Upgrade' FROM template_upgrades`).Scan(&records).Error; err != nil {
		return nil, err
	}
	for _, r := range records {
		t := byID[r.TemplateID]
		if _, ok := dates[r.Date]; ok && t != nil {
			t.Changes = append(t.Changes, impactChange{Date: r.Date, Change: r.Label})
		}
	}
	var notes []ResearchNote
	if err := db.Where("kind = ? AND status <> ?", "experiment", "dropped").Order("id").Find(&notes).Error; err != nil {
		return nil, err
	}
	addExperimentRows(notes, byCode, first.Format(time.DateOnly), today.Format(time.DateOnly))
	for _, t := range out.Templates {
		if on != "" {
			t.Changes = append(t.Changes, impactChange{Date: on, Change: "Selected date", Query: query})
		}
		if !out.Stale {
			t.Quiet = quietWatch(t.Days, projectsOn)
			t.QuietDeployments = quietWatch(t.Days, deploymentsOn)
		}
		t.compare(n)
		if code == "" {
			t.Days = nil
			continue
		}
		if err := t.positions(db, dates, first, query); err != nil {
			return nil, err
		}
	}
	sort.SliceStable(out.Templates, func(i, j int) bool {
		a, b := out.Templates[i], out.Templates[j]
		if a.Quiet != nil && b.Quiet != nil {
			return a.Quiet.Expected > b.Quiet.Expected
		}
		if a.Quiet != nil || b.Quiet != nil {
			return a.Quiet != nil
		}
		if a.QuietDeployments != nil && b.QuietDeployments != nil {
			return a.QuietDeployments.Expected > b.QuietDeployments.Expected
		}
		if a.QuietDeployments != nil || b.QuietDeployments != nil {
			return a.QuietDeployments != nil
		}
		return a.Name < b.Name
	})
	return out, nil
}

// Compute position ranges before filtering by template or workspace.
// Exclude the four built-ins from the eight Popular slots.
const marketRanksSQL = `WITH market AS (
 SELECT *,
 CASE WHEN code NOT IN ('postgres','mysql','mongo','redis') THEN projects END AS eligible
 FROM market_days WHERE day >= ? AND day < ?
 ), ranked AS (
 SELECT *,
 rank() OVER (PARTITION BY day ORDER BY recent_projects DESC) AS c_first,
 count(*) OVER (PARTITION BY day,recent_projects) AS c_size,
 CASE WHEN eligible IS NOT NULL THEN rank() OVER (PARTITION BY day ORDER BY eligible DESC NULLS LAST) END AS p_first,
 count(*) OVER (PARTITION BY day,eligible) AS p_size FROM market
 )
 SELECT *,c_first+c_size-1 AS c_last,p_first+p_size-1 AS p_last FROM ranked`

// Railway /deploy has two different sorts. The full catalog uses recent
// projects. The eight Popular slots use lifetime projects after excluding
// four built-ins. Compute ranks over the entire day BEFORE selecting ours.
func (t *impactTemplate) positions(db *gorm.DB, dates map[string]int, first time.Time, query string) error {
	var ranks []struct {
		Day           string
		CFirst, CLast int
		PFirst, PLast *int
	}
	if err := db.Raw("SELECT day,c_first,c_last,p_first,p_last FROM ("+marketRanksSQL+") r WHERE template_id=?",
		first.Format(time.DateOnly), "9999-12-31", t.TemplateID).Scan(&ranks).Error; err != nil {
		return err
	}
	for _, r := range ranks {
		i, ok := dates[r.Day]
		if !ok {
			continue
		}
		d := &t.Days[i]
		d.Catalog = &rankRange{r.CFirst, r.CLast}
		if r.PFirst != nil {
			d.Popular = &rankRange{*r.PFirst, *r.PLast}
		}
	}
	if err := db.Model(&SearchRank{}).Where("template_id = ? AND sampled_at >= ?", t.TemplateID, first).Distinct("query").Order("query").Pluck("query", &t.Keywords).Error; err != nil {
		return err
	}
	if query == "" {
		for _, c := range t.Changes {
			if c.Query != "" {
				query = c.Query
				break
			}
		}
	}
	if query == "" && len(t.Keywords) > 0 {
		query = t.Keywords[0]
		for _, k := range t.Keywords {
			if strings.EqualFold(t.Name, k) || strings.EqualFold(t.Code, k) {
				query = k
				break
			}
			if strings.HasPrefix(strings.ToLower(t.Name), k) && (!strings.HasPrefix(strings.ToLower(t.Name), query) || len(k) > len(query)) {
				query = k
			}
		}
	}
	if query == "" {
		return nil
	}
	t.SearchQuery = query
	var search []struct {
		Day      string
		Position int
	}
	if err := db.Raw(`WITH reads AS (
 SELECT strftime(timezone('UTC',sampled_at),'%Y-%m-%d') AS d,sampled_at,
 coalesce(min(position) FILTER (WHERE template_id=?),0) AS pos
 FROM search_ranks WHERE query=? AND sampled_at>=? GROUP BY 1,2
 ) SELECT d AS day,arg_max(pos,sampled_at) AS position FROM reads GROUP BY d`, t.TemplateID, query, first).Scan(&search).Error; err != nil {
		return err
	}
	for _, r := range search {
		if i, ok := dates[r.Day]; ok {
			t.Days[i].Search = pointerTo(r.Position)
		}
	}
	return nil
}
