package main

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// Railway publishes template stats around the hour; the marketplace is read
// once a day, after the upgrade check.
const marketFetchSpec = "20 6 * * *"

// MarketTemplate is one marketplace template as of the last daily read of
// Railway's public catalog. Each run replaces the table.
type MarketTemplate struct {
	ID        string `gorm:"primaryKey"`
	FetchedAt time.Time
	Name      string
	Code      string
	Category  string
	Creator   string
	// WorkspaceID tells creators apart: many share a name ("My Projects").
	WorkspaceID    string
	Description    string
	ActiveProjects int64
	RecentProjects int64
	// Projects is every project ever deployed from the template.
	Projects  int64
	Health    *float64
	Verified  bool
	CreatedAt time.Time
	// OurRepo is a repo of ours that one of the template's services builds
	// from, when there is one.
	OurRepo string
}

// CandidateMark is a verdict on a marketplace group: shortlist or skip,
// with a note. Keyed by the group's normalized name.
type CandidateMark struct {
	Key       string    `gorm:"primaryKey" json:"key"`
	Status    string    `json:"status"`
	Note      string    `json:"note"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// seedCandidates is the 2026-10-25 shortlist: team and business apps with
// demand on Railway, where the leading template is old or unhealthy.
var seedCandidates = map[string]string{
	"ghost":               "Publishing and newsletters; the leading template is unhealthy",
	"typebot":             "Chatbot builder for businesses; big demand on a 2023 template",
	"discourse":           "Community forum; few templates, the leader is unhealthy",
	"metabase":            "Team BI; steady demand, one 2022 leader",
	"mattermost":          "Team chat; the same buyers as Rocket.Chat",
	"nextcloud":           "Team files and office",
	"docmost":             "Team wiki, Confluence alternative",
	"keycloak":            "SSO for business stacks",
	"listmonk":            "Newsletters; one 2022 leader",
	"baserow":             "Airtable alternative, like Teable",
	"nocodb":              "Airtable alternative, like Teable",
	"plausible analytics": "Privacy analytics for business sites",
	"umami":               "Web analytics; one 2022 leader holds it",
	"payload cms":         "Headless CMS for agencies",
}

// seedSkips clears the top of the market as of 2026-10-25: Linux boxes,
// proxies and relays (ToS-gray), databases and tests, none an app to build.
var seedSkips = []string{
	"9router", "omniroute", "buzz relay", "buzz", "telegram mtproxy", "telegram proxy", "teleproxy",
	"ubuntu", "ubuntu-linux", "ubuntu lts", "ubuntu sshd", "ubuntu ssh + claude",
	"debian", "debian-linux", "debian linux", "debian linux web terminal", "kali linux",
	"postgres ha", "vc / selfbot", "masterxtest", "设备事件记录 device event logger",
}

const marketQuery = `query($after: String) {
	templates(first: 500, after: $after) {
		pageInfo { hasNextPage endCursor }
		edges { node { id name code category description workspaceId isVerified projects activeProjects recentProjects health createdAt creator { name } serializedConfig } }
	}
}`

func fetchMarket(ctx context.Context) ([]MarketTemplate, error) {
	fetchedAt := time.Now().UTC()
	var rows []MarketTemplate
	var after any
	for {
		var data struct {
			Templates struct {
				PageInfo struct {
					HasNextPage bool   `json:"hasNextPage"`
					EndCursor   string `json:"endCursor"`
				} `json:"pageInfo"`
				Edges []struct {
					Node struct {
						ID             string    `json:"id"`
						Name           string    `json:"name"`
						Code           string    `json:"code"`
						Category       *string   `json:"category"`
						Description    *string   `json:"description"`
						WorkspaceID    *string   `json:"workspaceId"`
						Verified       bool      `json:"isVerified"`
						Projects       int64     `json:"projects"`
						ActiveProjects int64     `json:"activeProjects"`
						RecentProjects int64     `json:"recentProjects"`
						Health         *float64  `json:"health"`
						CreatedAt      time.Time `json:"createdAt"`
						Creator        *struct {
							Name string `json:"name"`
						} `json:"creator"`
						Config json.RawMessage `json:"serializedConfig"`
					} `json:"node"`
				} `json:"edges"`
			} `json:"templates"`
		}
		// The catalog is public: no token.
		if err := graphqlRequest(ctx, railwayGraphQLURL, "", marketQuery, map[string]any{"after": after}, &data); err != nil {
			return nil, err
		}
		for _, e := range data.Templates.Edges {
			n := e.Node
			t := MarketTemplate{ID: n.ID, FetchedAt: fetchedAt, Name: n.Name, Code: n.Code, ActiveProjects: n.ActiveProjects, RecentProjects: n.RecentProjects,
				Projects: n.Projects, Health: n.Health, Verified: n.Verified, CreatedAt: n.CreatedAt, OurRepo: ourRepo(n.Config)}
			if n.Category != nil {
				t.Category = *n.Category
			}
			if n.Description != nil {
				t.Description = *n.Description
			}
			if n.WorkspaceID != nil {
				t.WorkspaceID = *n.WorkspaceID
			}
			if n.Creator != nil {
				t.Creator = n.Creator.Name
			}
			rows = append(rows, t)
		}
		if !data.Templates.PageInfo.HasNextPage {
			return rows, nil
		}
		after = data.Templates.PageInfo.EndCursor
	}
}

// ourRepoRe matches GitHub repos of the accounts our templates build from.
var ourRepoRe = regexp.MustCompile(`(?i)github\.com/(two-workspaces|nomideusz)/[\w.-]+`)

// bareRepoRe matches a repo source written as "owner/repo", the form a
// template gets when its creator picks the repo in Railway's GitHub picker
// rather than pasting a URL.
var bareRepoRe = regexp.MustCompile(`^[\w.-]+/[\w.-]+$`)

// ourRepo returns the first repo of ours a template's services build from.
// A config that doesn't parse has none: one odd template must not fail the
// whole read.
func ourRepo(config json.RawMessage) string {
	var c struct {
		Services map[string]struct {
			Source struct {
				Repo  string `json:"repo"`
				Image string `json:"image"`
			} `json:"source"`
		} `json:"services"`
	}
	if json.Unmarshal(config, &c) != nil {
		return ""
	}
	for _, s := range c.Services {
		repo := strings.TrimSpace(s.Source.Repo)
		if bareRepoRe.MatchString(repo) {
			repo = "github.com/" + repo
		}
		if m := ourRepoRe.FindString(repo + " " + ourImageRepo(s.Source.Image)); m != "" {
			return m
		}
	}
	return ""
}

func runMarketFetch(db *gorm.DB) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	rows, err := fetchMarket(ctx)
	if err != nil {
		log.Printf("market fetch: %v", err)
		return
	}
	err = db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("DELETE FROM market_templates").Error; err != nil {
			return err
		}
		// Silent: each 500-row batch takes ~600 ms and GORM logs the whole
		// statement as a slow query.
		quiet := tx.Session(&gorm.Session{SkipDefaultTransaction: true, Logger: logger.Discard})
		if err := quiet.CreateInBatches(&rows, 500).Error; err != nil {
			return err
		}
		// The table above only ever holds the last read; the day's copy
		// stays, so Research can see what other creators change over time.
		return saveMarketDay(quiet, rows)
	})
	if err != nil {
		log.Printf("market fetch: save: %v", err)
	}
}

var (
	marketCut   = regexp.MustCompile(`[(\[–—:|]| - | by `)
	marketNoise = regexp.MustCompile(`\b(production|prod|self[- ]?hosted|template|railway|latest|official|community|edition|v?\d+(\.\d+)*)\b`)
	marketSpace = regexp.MustCompile(`\s+`)
	marketPunct = regexp.MustCompile(`[^a-z0-9]`)
)

// marketKey groups templates of the same app: "Ghost (Production)",
// "ghost v5", "Ghost - blog" and "Ghost by Acme" all read "ghost". Stacks keep their extras
// ("ghost + mysql"), which is what sets them apart.
func marketKey(name string) string {
	n := strings.ToLower(name)
	n = marketCut.Split(n, 2)[0]
	n = marketNoise.ReplaceAllString(n, "")
	return strings.TrimSpace(marketSpace.ReplaceAllString(n, " "))
}

// squash drops everything but letters and digits, for alike.
func squash(key string) string { return marketPunct.ReplaceAllString(key, "") }

// alike says whether two squashed group keys look like the same app, one
// name opening or closing the other: "postiz" and "postiz app", "edge" and
// "microsoft edge". A name in the middle doesn't count, so "kan" isn't
// "hermes kanban web" and "crm" isn't "duskcodes crm meta tech provider".
// ponytail: still pairs "kan" with "kaneo" and "coder" with "lowcoder",
// fine for a hint; misses renames (python telegram bot).
func alike(a, b string) bool {
	if len(a) < 3 || len(b) < 3 {
		return false
	}
	if len(a) > len(b) {
		a, b = b, a
	}
	return strings.HasPrefix(b, a) || strings.HasSuffix(b, a)
}

type candidateLeader struct {
	Name      string    `json:"name"`
	Code      string    `json:"code"`
	Creator   string    `json:"creator"`
	Active    int64     `json:"active"`
	Health    *float64  `json:"health"`
	CreatedAt time.Time `json:"createdAt"`
}

type candidateGroup struct {
	Key       string          `json:"key"`
	Category  string          `json:"category"`
	Templates int             `json:"templates"`
	Active    int64           `json:"active"`
	Recent    int64           `json:"recent"`
	Newest    time.Time       `json:"newest"`
	Leader    candidateLeader `json:"leader"`
	// Ours lists our template ids in the group; Similar names one of ours
	// that looks like the same app, for groups we have none in.
	Ours    []string `json:"ours"`
	Similar string   `json:"similar,omitempty"`
	// OurRecent is the group's 90-day projects that went to our templates:
	// against Recent, how much of an app we publish others take.
	OurRecent int64 `json:"ourRecent"`
	// SimilarRecent is the 90-day projects of groups whose Similar names this
	// one, so an app we publish carries its look-alikes' deploys in one row.
	SimilarRecent int64 `json:"similarRecent"`
	// Rivals counts other creators' templates of the same or a similar app.
	Rivals int    `json:"rivals"`
	Status string `json:"status"`
	Note   string `json:"note"`
	// MarkedAt is when the status or note last changed; the weekly recheck job
	// reconsiders skips that have sat for a month.
	MarkedAt *time.Time `json:"markedAt,omitempty"`
}

// groupMarket folds the catalog into one row per app.
func groupMarket(rows []MarketTemplate, ours map[string]bool) []*candidateGroup {
	by := map[string]*candidateGroup{}
	var keys []string
	for _, t := range rows {
		k := marketKey(t.Name)
		if k == "" {
			continue
		}
		g := by[k]
		if g == nil {
			g = &candidateGroup{Key: k, Ours: []string{}}
			by[k] = g
			keys = append(keys, k)
		}
		g.Templates++
		g.Active += t.ActiveProjects
		g.Recent += t.RecentProjects
		if t.CreatedAt.After(g.Newest) {
			g.Newest = t.CreatedAt
		}
		if ours[t.ID] {
			g.Ours = append(g.Ours, t.ID)
			g.OurRecent += t.RecentProjects
		} else if g.Leader.Name == "" || t.ActiveProjects > g.Leader.Active {
			g.Leader = candidateLeader{Name: t.Name, Code: t.Code, Creator: t.Creator, Active: t.ActiveProjects, Health: t.Health, CreatedAt: t.CreatedAt}
			g.Category = t.Category
		}
	}
	groups := make([]*candidateGroup, 0, len(keys))
	for _, k := range keys {
		groups = append(groups, by[k])
	}
	squashed := make(map[*candidateGroup]string, len(groups))
	for _, g := range groups {
		g.Rivals = g.Templates - len(g.Ours)
		squashed[g] = squash(g.Key)
	}
	// Similar apps across groups count the other side as rivals ("instatic cms"
	// and "instatic"); groups we have none in learn we already have one.
	for _, o := range groups {
		for _, g := range groups {
			if g == o || !alike(squashed[o], squashed[g]) {
				continue
			}
			o.Rivals += g.Templates - len(g.Ours)
			if len(o.Ours) > 0 && len(g.Ours) == 0 && g.Similar == "" {
				g.Similar = o.Key
				o.SimilarRecent += g.Recent
			}
		}
	}
	sort.Slice(groups, func(i, j int) bool { return groups[i].Recent > groups[j].Recent })
	return groups
}

// addCatalog adds our published templates the market read has not seen
// yet to the group of the same name.
func addCatalog(groups []*candidateGroup, catalog []struct{ TemplateID, Name string }) []*candidateGroup {
	by := make(map[string]*candidateGroup, len(groups))
	for _, g := range groups {
		by[g.Key] = g
	}
	for _, t := range catalog {
		g := by[marketKey(t.Name)]
		if g == nil || slices.Contains(g.Ours, t.TemplateID) {
			continue
		}
		g.Ours = append(g.Ours, t.TemplateID)
	}
	return groups
}

// marketCopy is another creator's template that builds from our code:
// its deploys pay its creator, not us.
type marketCopy struct {
	ID             string    `json:"id"`
	Name           string    `json:"name"`
	Code           string    `json:"code"`
	Creator        string    `json:"creator"`
	Repo           string    `json:"repo"`
	ActiveProjects int64     `json:"activeProjects"`
	RecentProjects int64     `json:"recentProjects"`
	CreatedAt      time.Time `json:"createdAt"`
}

type candidatesResponse struct {
	FetchedAt *time.Time        `json:"fetchedAt"`
	Groups    []*candidateGroup `json:"groups"`
	Copies    []marketCopy      `json:"copies"`
	Rivals    []marketRival     `json:"rivals"`
}

// rivalWindow is how far back Rivals looks for new templates.
const rivalWindow = 14 * 24 * time.Hour

// rivalListing is one of a rival's new templates of an app we publish.
type rivalListing struct {
	Name      string    `json:"name"`
	Code      string    `json:"code"`
	Ours      string    `json:"ours"` // the key of our group it competes in
	Active    int64     `json:"active"`
	Health    *float64  `json:"health"`
	CreatedAt time.Time `json:"createdAt"`
}

// marketRival is a creator who published templates of apps we publish within
// rivalWindow: someone working our keywords, often in bursts.
type marketRival struct {
	Creator string `json:"creator"`
	// New counts all their templates created in the window, ours or not.
	New int `json:"new"`
	// Busiest is the most they created on one UTC day in the window.
	Busiest    int            `json:"busiest"`
	BusiestDay string         `json:"busiestDay"`
	Listings   []rivalListing `json:"listings"`
}

// maxRivals bounds the list; past it, creators have one or two listings on our apps.
const maxRivals = 12

// marketRivals lists the creators with at least two new templates, within
// rivalWindow of the market read, in groups we publish in (or that look like one of ours).
func marketRivals(rows []MarketTemplate, groups []*candidateGroup, ours map[string]bool, at time.Time) []marketRival {
	ourKey := map[string]string{}
	for _, g := range groups {
		switch {
		case len(g.Ours) > 0:
			ourKey[g.Key] = g.Key
		case g.Similar != "":
			ourKey[g.Key] = g.Similar
		}
	}
	since := at.Add(-rivalWindow)
	by := map[string]*marketRival{}
	days := map[string]map[string]int{}
	for _, t := range rows {
		if ours[t.ID] || t.Creator == "" || t.CreatedAt.Before(since) {
			continue
		}
		r := by[t.Creator]
		if r == nil {
			r = &marketRival{Creator: t.Creator, Listings: []rivalListing{}}
			by[t.Creator] = r
			days[t.Creator] = map[string]int{}
		}
		r.New++
		day := t.CreatedAt.UTC().Format("2006-01-02")
		days[t.Creator][day]++
		if n := days[t.Creator][day]; n > r.Busiest || (n == r.Busiest && day > r.BusiestDay) {
			r.Busiest, r.BusiestDay = n, day
		}
		if k, ok := ourKey[marketKey(t.Name)]; ok {
			r.Listings = append(r.Listings, rivalListing{Name: t.Name, Code: t.Code, Ours: k, Active: t.ActiveProjects, Health: t.Health, CreatedAt: t.CreatedAt})
		}
	}
	out := []marketRival{}
	for _, r := range by {
		if len(r.Listings) < 2 {
			continue
		}
		sort.Slice(r.Listings, func(i, j int) bool { return r.Listings[i].CreatedAt.After(r.Listings[j].CreatedAt) })
		out = append(out, *r)
	}
	sort.Slice(out, func(i, j int) bool {
		if len(out[i].Listings) != len(out[j].Listings) {
			return len(out[i].Listings) > len(out[j].Listings)
		}
		return out[i].New > out[j].New
	})
	if len(out) > maxRivals {
		out = out[:maxRivals]
	}
	return out
}

// maxCandidates bounds the market list: past it, groups have a handful of
// recent projects between them.
const maxCandidates = 400

func handleCandidates(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		fail := func(err error) {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		}
		ctx := r.Context()
		var rows []MarketTemplate
		if err := db.WithContext(ctx).Find(&rows).Error; err != nil {
			fail(err)
			return
		}
		var ids []string
		if err := db.WithContext(ctx).Raw("SELECT DISTINCT template_id FROM template_snapshots").Scan(&ids).Error; err != nil {
			fail(err)
			return
		}
		// The market is read once a day, so a template published since is
		// matched to its group by name instead.
		var catalog []struct{ TemplateID, Name string }
		if err := db.WithContext(ctx).Raw(`SELECT template_id, name FROM template_snapshots
			WHERE sampled_at = (SELECT MAX(sampled_at) FROM template_snapshots) AND status = 'PUBLISHED'`).Scan(&catalog).Error; err != nil {
			fail(err)
			return
		}
		var marks []CandidateMark
		if err := db.WithContext(ctx).Find(&marks).Error; err != nil {
			fail(err)
			return
		}
		ours := make(map[string]bool, len(ids))
		for _, id := range ids {
			ours[id] = true
		}
		marked := make(map[string]CandidateMark, len(marks))
		for _, m := range marks {
			marked[m.Key] = m
		}

		resp := candidatesResponse{Groups: []*candidateGroup{}, Copies: []marketCopy{}, Rivals: []marketRival{}}
		if len(rows) > 0 {
			resp.FetchedAt = &rows[0].FetchedAt
		}
		for _, t := range rows {
			if t.OurRepo != "" && !ours[t.ID] {
				resp.Copies = append(resp.Copies, marketCopy{ID: t.ID, Name: t.Name, Code: t.Code, Creator: t.Creator, Repo: t.OurRepo,
					ActiveProjects: t.ActiveProjects, RecentProjects: t.RecentProjects, CreatedAt: t.CreatedAt})
			}
		}
		sort.Slice(resp.Copies, func(i, j int) bool { return resp.Copies[i].CreatedAt.After(resp.Copies[j].CreatedAt) })
		groups := addCatalog(groupMarket(rows, ours), catalog)
		if resp.FetchedAt != nil {
			resp.Rivals = marketRivals(rows, groups, ours, *resp.FetchedAt)
		}
		for i, g := range groups {
			m, ok := marked[g.Key]
			if i >= maxCandidates && !ok && len(g.Ours) == 0 {
				continue
			}
			g.Status, g.Note = m.Status, m.Note
			if ok {
				at := m.UpdatedAt
				g.MarkedAt = &at
			}
			// Built: off the shortlist, like the rest of ours.
			if g.Status == "shortlist" && len(g.Ours) > 0 {
				g.Status = ""
			}
			resp.Groups = append(resp.Groups, g)
		}
		writeJSON(w, http.StatusOK, resp)
	}
}

func handleMarkCandidate(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Status string `json:"status"`
			Note   string `json:"note"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || (body.Status != "" && body.Status != "shortlist" && body.Status != "skip") {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "status must be shortlist, skip, or empty"})
			return
		}
		m := CandidateMark{Key: r.PathValue("key"), Status: body.Status, Note: strings.TrimSpace(body.Note), UpdatedAt: time.Now().UTC()}
		// Raw SQL: the DuckDB dialect drops GORM's OnConflict clause.
		err := db.WithContext(r.Context()).Exec(`INSERT OR REPLACE INTO candidate_marks ("key", status, note, updated_at) VALUES (?, ?, ?, ?)`,
			m.Key, m.Status, m.Note, m.UpdatedAt).Error
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, m)
	}
}

func seedCandidateMarks(db *gorm.DB) error {
	for k, note := range seedCandidates {
		err := db.Exec(`INSERT OR IGNORE INTO candidate_marks ("key", status, note, updated_at) VALUES (?, 'shortlist', ?, ?)`,
			k, note, time.Now().UTC()).Error
		if err != nil {
			return err
		}
	}
	for _, k := range seedSkips {
		err := db.Exec(`INSERT OR IGNORE INTO candidate_marks ("key", status, note, updated_at) VALUES (?, 'skip', 'Linux box, relay, database or test', ?)`,
			k, time.Now().UTC()).Error
		if err != nil {
			return err
		}
	}
	return nil
}
