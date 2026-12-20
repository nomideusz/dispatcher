package main

import (
	"bufio"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"path"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"gorm.io/gorm"
)

// Research is where what we learn is kept and read: the research reports
// in docs/research (public, they ship with the repo), notes kept in the
// database (private: findings, experiments, observations and ideas), the
// creators we watch on the marketplace, and correlations computed from our
// own data.

//go:embed docs/research/*.md
var researchFS embed.FS

// researchKinds are what a note can be. A finding is settled knowledge, an
// experiment a change made to learn something, an observation something
// seen but not yet explained, an idea a question still to study.
var researchKinds = []string{"finding", "experiment", "observation", "idea"}

// researchStatuses track experiments and ideas; findings and observations
// leave it empty.
var researchStatuses = []string{"", "open", "running", "settled", "dropped"}

// ResearchNote is one note in the research notebook. The body is Markdown.
type ResearchNote struct {
	ID        uint      `gorm:"primaryKey" json:"id"`
	Kind      string    `json:"kind"`
	Topic     string    `json:"topic"`
	Status    string    `json:"status"`
	Title     string    `json:"title"`
	Body      string    `json:"body"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// WatchedCreator is a marketplace workspace we follow, with why.
type WatchedCreator struct {
	WorkspaceID string    `gorm:"primaryKey" json:"workspaceId"`
	Note        string    `json:"note"`
	CreatedAt   time.Time `json:"createdAt"`
}

// MarketDay is one template as the daily market read found it. Unlike
// market_templates, which holds only the last read, these rows stay, so a
// creator's renames, removals and health can be followed over time.
type MarketDay struct {
	Day            string   `gorm:"primaryKey" json:"day"` // UTC, YYYY-MM-DD
	TemplateID     string   `gorm:"primaryKey" json:"templateId"`
	WorkspaceID    string   `json:"workspaceId"`
	Name           string   `json:"name"`
	Code           string   `json:"code"`
	Category       string   `json:"category"`
	ActiveProjects int64    `json:"activeProjects"`
	RecentProjects int64    `json:"recentProjects"`
	Projects       int64    `json:"projects"`
	Health         *float64 `json:"health"`
}

// saveMarketDay keeps the day's copy of a market read, replacing an earlier
// read of the same day.
func saveMarketDay(tx *gorm.DB, rows []MarketTemplate) error {
	if len(rows) == 0 {
		return nil
	}
	day := rows[0].FetchedAt.UTC().Format(time.DateOnly)
	if err := tx.Exec("DELETE FROM market_days WHERE day = ?", day).Error; err != nil {
		return err
	}
	days := make([]MarketDay, len(rows))
	for i, t := range rows {
		days[i] = MarketDay{Day: day, TemplateID: t.ID, WorkspaceID: t.WorkspaceID, Name: t.Name, Code: t.Code, Category: t.Category,
			ActiveProjects: t.ActiveProjects, RecentProjects: t.RecentProjects, Projects: t.Projects, Health: t.Health}
	}
	return tx.CreateInBatches(&days, 500).Error
}

// ---- Reports (docs/research/*.md) ----

type researchDoc struct {
	Slug    string `json:"slug"`
	Title   string `json:"title"`
	Summary string `json:"summary"`
	// Sections are the report's second-level headings, for its contents.
	Sections []string `json:"sections"`
	Body     string   `json:"body,omitempty"`
}

// parseResearchDoc reads a report's title (its first "# " line), summary
// (the first paragraph after it) and sections ("## " lines).
func parseResearchDoc(slug, body string) researchDoc {
	d := researchDoc{Slug: slug, Title: slug, Sections: []string{}}
	var para []string
	inFence, seenTitle, summaryDone := false, false, false
	sc := bufio.NewScanner(strings.NewReader(body))
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for sc.Scan() {
		line := sc.Text()
		if strings.HasPrefix(line, "```") {
			inFence = !inFence
			continue
		}
		if inFence {
			continue
		}
		switch {
		case !seenTitle && strings.HasPrefix(line, "# "):
			d.Title = strings.TrimSpace(line[2:])
			seenTitle = true
		case strings.HasPrefix(line, "## "):
			d.Sections = append(d.Sections, strings.TrimSpace(line[3:]))
			if len(para) > 0 {
				summaryDone = true
			}
		case summaryDone || strings.HasPrefix(line, "#"):
		case strings.TrimSpace(line) == "":
			if len(para) > 0 {
				summaryDone = true
			}
		default:
			para = append(para, strings.TrimSpace(line))
		}
	}
	d.Summary = strings.Join(para, " ")
	return d
}

// researchDocs lists the embedded reports, by file name.
func researchDocs() ([]researchDoc, map[string]string) {
	docs := []researchDoc{}
	bodies := map[string]string{}
	matches, _ := fs.Glob(researchFS, "docs/research/*.md")
	sort.Strings(matches)
	for _, m := range matches {
		b, err := researchFS.ReadFile(m)
		if err != nil {
			continue
		}
		slug := strings.TrimSuffix(path.Base(m), ".md")
		bodies[slug] = string(b)
		docs = append(docs, parseResearchDoc(slug, string(b)))
	}
	return docs, bodies
}

type researchResponse struct {
	Docs     []researchDoc  `json:"docs"`
	Notes    []ResearchNote `json:"notes"`
	Kinds    []string       `json:"kinds"`
	Statuses []string       `json:"statuses"`
}

func handleResearch(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		docs, _ := researchDocs()
		var notes []ResearchNote
		if err := db.WithContext(r.Context()).Order("updated_at DESC").Find(&notes).Error; err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		if notes == nil {
			notes = []ResearchNote{}
		}
		writeJSON(w, http.StatusOK, researchResponse{Docs: docs, Notes: notes, Kinds: researchKinds, Statuses: researchStatuses[1:]})
	}
}

func handleResearchDoc() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		docs, bodies := researchDocs()
		slug := r.PathValue("slug")
		for _, d := range docs {
			if d.Slug == slug {
				d.Body = bodies[slug]
				writeJSON(w, http.StatusOK, d)
				return
			}
		}
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such report"})
	}
}

// ---- Notes ----

const researchBodyCap = 256 << 10

type researchNoteInput struct {
	Kind   string `json:"kind"`
	Topic  string `json:"topic"`
	Status string `json:"status"`
	Title  string `json:"title"`
	Body   string `json:"body"`
	// KeepDate leaves an edited note's date alone. For a wording fix: the
	// notebook lists notes by their last edit, and renaming a count in a
	// month-old finding doesn't make the finding new.
	KeepDate bool `json:"keepDate"`
}

func (in *researchNoteInput) clean() error {
	in.Kind = strings.TrimSpace(in.Kind)
	in.Topic = strings.TrimSpace(in.Topic)
	in.Status = strings.TrimSpace(in.Status)
	in.Title = strings.TrimSpace(in.Title)
	in.Body = strings.TrimSpace(in.Body)
	switch {
	case in.Title == "":
		return errors.New("a note needs a title")
	case len(in.Title) > 200:
		return errors.New("keep the title under 200 characters")
	case len(in.Topic) > 40:
		return errors.New("keep the topic under 40 characters")
	case !slices.Contains(researchKinds, in.Kind):
		return errors.New("kind is one of " + strings.Join(researchKinds, ", "))
	case !slices.Contains(researchStatuses, in.Status):
		return errors.New("status is empty or one of " + strings.Join(researchStatuses[1:], ", "))
	case len(in.Body) > researchBodyCap:
		return errors.New("the note is too long")
	}
	return nil
}

func readNoteInput(w http.ResponseWriter, r *http.Request) (researchNoteInput, bool) {
	var in researchNoteInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2*researchBodyCap)).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "send kind, topic, status, title and body as JSON"})
		return in, false
	}
	if err := in.clean(); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return in, false
	}
	return in, true
}

func handleAddResearchNote(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		in, ok := readNoteInput(w, r)
		if !ok {
			return
		}
		now := time.Now().UTC()
		note := ResearchNote{Kind: in.Kind, Topic: in.Topic, Status: in.Status, Title: in.Title, Body: in.Body, CreatedAt: now, UpdatedAt: now}
		if err := db.WithContext(r.Context()).Create(&note).Error; err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, note)
	}
}

func noteID(w http.ResponseWriter, r *http.Request) (uint, bool) {
	id, err := strconv.ParseUint(r.PathValue("id"), 10, 32)
	if err != nil || id == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad note id"})
		return 0, false
	}
	return uint(id), true
}

func handleUpdateResearchNote(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := noteID(w, r)
		if !ok {
			return
		}
		in, ok := readNoteInput(w, r)
		if !ok {
			return
		}
		ctx := r.Context()
		var note ResearchNote
		if err := db.WithContext(ctx).First(&note, id).Error; err != nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such note"})
			return
		}
		note.Kind, note.Topic, note.Status, note.Title, note.Body = in.Kind, in.Topic, in.Status, in.Title, in.Body
		var err error
		if in.KeepDate {
			// UpdateColumns writes only these columns; Save would set updated_at.
			err = db.WithContext(ctx).Model(&note).UpdateColumns(map[string]any{
				"kind": note.Kind, "topic": note.Topic, "status": note.Status, "title": note.Title, "body": note.Body,
			}).Error
		} else {
			note.UpdatedAt = time.Now().UTC()
			err = db.WithContext(ctx).Save(&note).Error
		}
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, note)
	}
}

func handleDeleteResearchNote(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := noteID(w, r)
		if !ok {
			return
		}
		if err := db.WithContext(r.Context()).Delete(&ResearchNote{}, id).Error; err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]uint{"deleted": id})
	}
}

// ---- Creators ----

// healthBand is Railway's search band for a health score: exactly 100,
// 75 to 99, unscored, under 75 (docs/research/railway-search-ranking.md).
func healthBand(h *float64) string {
	switch {
	case h == nil:
		return "unscored"
	case *h >= 99.5:
		return "100"
	case *h >= healthFloor:
		return "75-99"
	default:
		return "low"
	}
}

// healthFloor is where Railway's search cliff sits.
const healthFloor = 75

// plainName says whether a listing is named for the app alone, with no
// tagline, version or "by" after it: the names that can rank as exact.
func plainName(name string) bool {
	return !marketCut.MatchString(name) && !versionInName.MatchString(name)
}

type catCount struct {
	Category string `json:"category"`
	Listings int    `json:"listings"`
}

type creatorRow struct {
	WorkspaceID string    `json:"workspaceId"`
	Name        string    `json:"name"`
	Ours        bool      `json:"ours"`
	Watched     bool      `json:"watched"`
	Note        string    `json:"note"`
	Listings    int       `json:"listings"`
	Active      int64     `json:"active"`
	Recent      int64     `json:"recent"`
	Projects    int64     `json:"projects"`
	FirstAt     time.Time `json:"firstAt"`
	LastAt      time.Time `json:"lastAt"`
	New30       int       `json:"new30"`
	New90       int       `json:"new90"`
	// Health bands, as search ranks them.
	At100    int `json:"at100"`
	At75     int `json:"at75"`
	Unscored int `json:"unscored"`
	Low      int `json:"low"`
	// Plain counts listings named for the app alone (see plainName).
	Plain int `json:"plain"`
	// Pulling counts listings with any project in the last 90 days.
	Pulling  int `json:"pulling"`
	Verified int `json:"verified"`
	// Ones and Top4 count the tracked keywords where one of the creator's
	// listings is #1, or in the first four, in the latest search run.
	Ones       int        `json:"ones"`
	Top4       int        `json:"top4"`
	Categories []catCount `json:"categories"`
}

type creatorsResponse struct {
	FetchedAt *time.Time `json:"fetchedAt"`
	// HistorySince is the first day a market read was kept, nil before any.
	HistorySince *string      `json:"historySince"`
	SearchedAt   *time.Time   `json:"searchedAt"`
	Creators     []creatorRow `json:"creators"`
}

// maxCreators bounds the list, by recent projects; watched creators and
// ours are always in it.
const maxCreators = 150

// latestSearchSlots maps a template id to the keywords where it held a
// position of four or better in the latest search run.
func latestSearchSlots(db *gorm.DB) (map[string][]SearchRank, *time.Time, error) {
	var at *time.Time
	if err := db.Raw("SELECT MAX(sampled_at) FROM search_ranks").Scan(&at).Error; err != nil || at == nil {
		return map[string][]SearchRank{}, nil, err
	}
	var rows []SearchRank
	if err := db.Where("sampled_at = ? AND position BETWEEN 1 AND 4", *at).Find(&rows).Error; err != nil {
		return nil, nil, err
	}
	out := map[string][]SearchRank{}
	for _, r := range rows {
		out[r.TemplateID] = append(out[r.TemplateID], r)
	}
	return out, at, nil
}

// ourTemplateIDs is every template Dispatcher has sampled from our workspace.
func ourTemplateIDs(db *gorm.DB) (map[string]bool, error) {
	var ids []string
	if err := db.Raw("SELECT DISTINCT template_id FROM template_snapshots").Scan(&ids).Error; err != nil {
		return nil, err
	}
	ours := make(map[string]bool, len(ids))
	for _, id := range ids {
		ours[id] = true
	}
	return ours, nil
}

// buildCreators folds the market into one row per workspace.
func buildCreators(rows []MarketTemplate, ours map[string]bool, slots map[string][]SearchRank, watched map[string]WatchedCreator, at time.Time) []creatorRow {
	by := map[string]*creatorRow{}
	cats := map[string]map[string]int{}
	for _, t := range rows {
		if t.WorkspaceID == "" {
			continue
		}
		c := by[t.WorkspaceID]
		if c == nil {
			c = &creatorRow{WorkspaceID: t.WorkspaceID, Name: t.Creator, FirstAt: t.CreatedAt, LastAt: t.CreatedAt, Categories: []catCount{}}
			by[t.WorkspaceID] = c
			cats[t.WorkspaceID] = map[string]int{}
		}
		if c.Name == "" {
			c.Name = t.Creator
		}
		c.Ours = c.Ours || ours[t.ID]
		c.Listings++
		c.Active += t.ActiveProjects
		c.Recent += t.RecentProjects
		c.Projects += t.Projects
		if t.CreatedAt.Before(c.FirstAt) {
			c.FirstAt = t.CreatedAt
		}
		if t.CreatedAt.After(c.LastAt) {
			c.LastAt = t.CreatedAt
		}
		age := at.Sub(t.CreatedAt)
		if age <= 30*24*time.Hour {
			c.New30++
		}
		if age <= 90*24*time.Hour {
			c.New90++
		}
		switch healthBand(t.Health) {
		case "100":
			c.At100++
		case "75-99":
			c.At75++
		case "unscored":
			c.Unscored++
		default:
			c.Low++
		}
		if plainName(t.Name) {
			c.Plain++
		}
		if t.RecentProjects > 0 {
			c.Pulling++
		}
		if t.Verified {
			c.Verified++
		}
		for _, s := range slots[t.ID] {
			c.Top4++
			if s.Position == 1 {
				c.Ones++
			}
		}
		cat := t.Category
		if cat == "" {
			cat = "Other"
		}
		cats[t.WorkspaceID][cat]++
	}
	out := make([]creatorRow, 0, len(by))
	for id, c := range by {
		for cat, n := range cats[id] {
			c.Categories = append(c.Categories, catCount{cat, n})
		}
		sort.Slice(c.Categories, func(i, j int) bool {
			if c.Categories[i].Listings != c.Categories[j].Listings {
				return c.Categories[i].Listings > c.Categories[j].Listings
			}
			return c.Categories[i].Category < c.Categories[j].Category
		})
		if len(c.Categories) > 3 {
			c.Categories = c.Categories[:3]
		}
		if w, ok := watched[id]; ok {
			c.Watched, c.Note = true, w.Note
		}
		out = append(out, *c)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Recent != out[j].Recent {
			return out[i].Recent > out[j].Recent
		}
		return out[i].WorkspaceID < out[j].WorkspaceID
	})
	return out
}

func loadWatched(db *gorm.DB) (map[string]WatchedCreator, error) {
	var ws []WatchedCreator
	if err := db.Find(&ws).Error; err != nil {
		return nil, err
	}
	out := make(map[string]WatchedCreator, len(ws))
	for _, w := range ws {
		out[w.WorkspaceID] = w
	}
	return out, nil
}

func historySince(db *gorm.DB) *string {
	var day *string
	if db.Raw("SELECT MIN(day) FROM market_days").Scan(&day).Error != nil {
		return nil
	}
	return day
}

func handleCreators(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		fail := func(err error) {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		}
		tx := db.WithContext(r.Context())
		var rows []MarketTemplate
		if err := tx.Find(&rows).Error; err != nil {
			fail(err)
			return
		}
		ours, err := ourTemplateIDs(tx)
		if err != nil {
			fail(err)
			return
		}
		slots, searchedAt, err := latestSearchSlots(tx)
		if err != nil {
			fail(err)
			return
		}
		watched, err := loadWatched(tx)
		if err != nil {
			fail(err)
			return
		}
		resp := creatorsResponse{Creators: []creatorRow{}, HistorySince: historySince(tx), SearchedAt: searchedAt}
		at := time.Now().UTC()
		if len(rows) > 0 {
			resp.FetchedAt = &rows[0].FetchedAt
			at = rows[0].FetchedAt
		}
		for i, c := range buildCreators(rows, ours, slots, watched, at) {
			if i < maxCreators || c.Watched || c.Ours {
				resp.Creators = append(resp.Creators, c)
			}
		}
		writeJSON(w, http.StatusOK, resp)
	}
}

type creatorListing struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Code        string    `json:"code"`
	Category    string    `json:"category"`
	Description string    `json:"description"`
	Active      int64     `json:"active"`
	Recent      int64     `json:"recent"`
	Projects    int64     `json:"projects"`
	Health      *float64  `json:"health"`
	Verified    bool      `json:"verified"`
	Plain       bool      `json:"plain"`
	CreatedAt   time.Time `json:"createdAt"`
	// Slots are the tracked keywords where it is in the first four.
	Slots []searchSlot `json:"slots"`
}

type searchSlot struct {
	Query    string `json:"query"`
	Position int    `json:"position"`
}

// creatorChange is something the daily market reads saw a creator do.
type creatorChange struct {
	Day        string `json:"day"`
	Kind       string `json:"kind"` // new | gone | renamed | reslugged | health
	TemplateID string `json:"templateId"`
	Name       string `json:"name"`
	From       string `json:"from,omitempty"`
	To         string `json:"to,omitempty"`
}

type creatorMonth struct {
	Month    string `json:"month"`
	Listings int    `json:"listings"`
}

type creatorDetail struct {
	Creator      creatorRow       `json:"creator"`
	Listings     []creatorListing `json:"listings"`
	Months       []creatorMonth   `json:"months"`
	Changes      []creatorChange  `json:"changes"`
	HistorySince *string          `json:"historySince"`
}

// creatorChanges compares each kept market day with the one before it.
// Days come in order. A template first seen on the first kept day isn't new:
// there was nothing to compare it with.
func creatorChanges(days []MarketDay) []creatorChange {
	out := []creatorChange{}
	var prevDay string
	prev := map[string]MarketDay{}
	cur := map[string]MarketDay{}
	flush := func(day string) {
		if prevDay != "" {
			for id, t := range cur {
				p, ok := prev[id]
				switch {
				case !ok:
					out = append(out, creatorChange{Day: day, Kind: "new", TemplateID: id, Name: t.Name})
				case p.Name != t.Name:
					out = append(out, creatorChange{Day: day, Kind: "renamed", TemplateID: id, Name: t.Name, From: p.Name, To: t.Name})
				}
				if ok && p.Code != t.Code {
					out = append(out, creatorChange{Day: day, Kind: "reslugged", TemplateID: id, Name: t.Name, From: p.Code, To: t.Code})
				}
				if ok && healthBand(p.Health) != healthBand(t.Health) {
					out = append(out, creatorChange{Day: day, Kind: "health", TemplateID: id, Name: t.Name, From: healthBand(p.Health), To: healthBand(t.Health)})
				}
			}
			for id, p := range prev {
				if _, ok := cur[id]; !ok {
					out = append(out, creatorChange{Day: day, Kind: "gone", TemplateID: id, Name: p.Name})
				}
			}
		}
		prevDay, prev, cur = day, cur, map[string]MarketDay{}
	}
	day := ""
	for _, d := range days {
		if d.Day != day {
			if day != "" {
				flush(day)
			}
			day = d.Day
		}
		cur[d.TemplateID] = d
	}
	if day != "" {
		flush(day)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Day != out[j].Day {
			return out[i].Day > out[j].Day
		}
		if out[i].Kind != out[j].Kind {
			return out[i].Kind < out[j].Kind
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// maxChanges bounds a creator's change list.
const maxChanges = 300

func handleCreator(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		fail := func(err error) {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		}
		tx := db.WithContext(r.Context())
		id := r.PathValue("workspace")
		var rows []MarketTemplate
		if err := tx.Where("workspace_id = ?", id).Order("created_at DESC").Find(&rows).Error; err != nil {
			fail(err)
			return
		}
		if len(rows) == 0 {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no listings from that workspace in the last market read"})
			return
		}
		ours, err := ourTemplateIDs(tx)
		if err != nil {
			fail(err)
			return
		}
		slots, _, err := latestSearchSlots(tx)
		if err != nil {
			fail(err)
			return
		}
		watched, err := loadWatched(tx)
		if err != nil {
			fail(err)
			return
		}
		var days []MarketDay
		if err := tx.Where("workspace_id = ? AND day >= ?", id, time.Now().UTC().AddDate(0, 0, -90).Format(time.DateOnly)).
			Order("day").Find(&days).Error; err != nil {
			fail(err)
			return
		}
		resp := creatorDetail{Listings: []creatorListing{}, Months: []creatorMonth{}, HistorySince: historySince(tx)}
		resp.Creator = buildCreators(rows, ours, slots, watched, rows[0].FetchedAt)[0]
		months := map[string]int{}
		for _, t := range rows {
			l := creatorListing{ID: t.ID, Name: t.Name, Code: t.Code, Category: t.Category, Description: t.Description, Active: t.ActiveProjects,
				Recent: t.RecentProjects, Projects: t.Projects, Health: t.Health, Verified: t.Verified, Plain: plainName(t.Name), CreatedAt: t.CreatedAt, Slots: []searchSlot{}}
			for _, s := range slots[t.ID] {
				l.Slots = append(l.Slots, searchSlot{s.Query, s.Position})
			}
			sort.Slice(l.Slots, func(i, j int) bool {
				if l.Slots[i].Position != l.Slots[j].Position {
					return l.Slots[i].Position < l.Slots[j].Position
				}
				return l.Slots[i].Query < l.Slots[j].Query
			})
			resp.Listings = append(resp.Listings, l)
			months[t.CreatedAt.UTC().Format("2006-01")]++
		}
		// Every month from the first listing to the read, empty ones too, so
		// pauses show as gaps.
		first := rows[len(rows)-1].CreatedAt.UTC()
		last := rows[0].FetchedAt.UTC()
		for m := time.Date(first.Year(), first.Month(), 1, 0, 0, 0, 0, time.UTC); !m.After(last); m = m.AddDate(0, 1, 0) {
			k := m.Format("2006-01")
			resp.Months = append(resp.Months, creatorMonth{k, months[k]})
		}
		resp.Changes = creatorChanges(days)
		if len(resp.Changes) > maxChanges {
			resp.Changes = resp.Changes[:maxChanges]
		}
		writeJSON(w, http.StatusOK, resp)
	}
}

func handleWatchCreator(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Note string `json:"note"`
		}
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&body)
		id := strings.TrimSpace(r.PathValue("workspace"))
		if id == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "no workspace"})
			return
		}
		note := strings.TrimSpace(body.Note)
		if len(note) > 500 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "keep the note under 500 characters"})
			return
		}
		// Raw SQL: the DuckDB dialect drops GORM's OnConflict clause. A
		// creator watched again keeps when it was first watched.
		err := db.WithContext(r.Context()).Exec(`INSERT INTO watched_creators (workspace_id, note, created_at) VALUES (?, ?, ?)
			ON CONFLICT (workspace_id) DO UPDATE SET note = excluded.note`, id, note, time.Now().UTC()).Error
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"watched": id, "note": note})
	}
}

func handleUnwatchCreator(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("workspace")
		if err := db.WithContext(r.Context()).Delete(&WatchedCreator{}, "workspace_id = ?", id).Error; err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"unwatched": id})
	}
}
