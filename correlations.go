package main

import (
	"fmt"
	"math"
	"net/http"
	"regexp"
	"sort"
	"sync"
	"time"

	"gorm.io/gorm"
)

// Correlations cut the data Health, Patterns and Search already hold in
// ways those pages don't. Each study is a function that returns one table
// and a sentence saying what it shows; a new study is a new function in
// correlationStudies.

// versionInName matches a version in a name ("Typebot 3.19", "Moodle v5").
var versionInName = regexp.MustCompile(`(?i)\bv\d+(\.\d+)*\b|\b\d+\.\d+`)

type corrColumn struct {
	Key     string `json:"key"`
	Label   string `json:"label"`
	Numeric bool   `json:"numeric,omitempty"`
	Hint    string `json:"hint,omitempty"`
	// Format is how the frontend shows a figure: count, decimal, pct
	// (a 0–1 share), signed (a change in percent) or rho.
	Format string `json:"format,omitempty"`
}

type correlation struct {
	ID       string           `json:"id"`
	Title    string           `json:"title"`
	Source   string           `json:"source"` // ours | market
	Question string           `json:"question"`
	Takeaway string           `json:"takeaway"`
	Caveat   string           `json:"caveat"`
	Columns  []corrColumn     `json:"columns"`
	Rows     []map[string]any `json:"rows"`
	Error    string           `json:"error,omitempty"`
}

type correlationsResponse struct {
	ComputedAt time.Time     `json:"computedAt"`
	Studies    []correlation `json:"studies"`
}

type correlationInput struct {
	market []MarketTemplate
	ours   map[string]bool
	// projects is each of our templates' lifetime project count by UTC day.
	projects map[string]map[string]int64
	// health is each of our templates' mean templateHealth by UTC day; a
	// day with no score is absent.
	health map[string]map[string]float64
	at     time.Time
}

var correlationStudies = []func(*gorm.DB, *correlationInput) correlation{
	studySearchMoves,
	studyHealthMoves,
	studyCreatorTraits,
	studyAgePull,
	studyNamingInApp,
}

// The studies read a few hundred thousand rows; they change once a day.
var correlationCache struct {
	sync.Mutex
	at   time.Time
	resp correlationsResponse
}

const correlationTTL = 30 * time.Minute

func handleCorrelations(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		correlationCache.Lock()
		defer correlationCache.Unlock()
		if r.URL.Query().Get("fresh") == "" && time.Since(correlationCache.at) < correlationTTL {
			writeJSON(w, http.StatusOK, correlationCache.resp)
			return
		}
		tx := db.WithContext(r.Context())
		in, err := loadCorrelationInput(tx)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		resp := correlationsResponse{ComputedAt: time.Now().UTC(), Studies: []correlation{}}
		for _, study := range correlationStudies {
			resp.Studies = append(resp.Studies, study(tx, in))
		}
		correlationCache.at, correlationCache.resp = time.Now(), resp
		writeJSON(w, http.StatusOK, resp)
	}
}

func loadCorrelationInput(db *gorm.DB) (*correlationInput, error) {
	in := &correlationInput{projects: map[string]map[string]int64{}, health: map[string]map[string]float64{}, at: time.Now().UTC()}
	if err := db.Find(&in.market).Error; err != nil {
		return nil, err
	}
	if len(in.market) > 0 {
		in.at = in.market[0].FetchedAt.UTC()
	}
	ours, err := ourTemplateIDs(db)
	if err != nil {
		return nil, err
	}
	in.ours = ours
	var daily []struct {
		TemplateID string
		Day        time.Time
		Projects   int64
		Health     *float64
	}
	if err := db.Raw(`SELECT template_id, CAST(timezone('UTC', sampled_at) AS DATE) AS day, MAX(projects) AS projects, AVG(template_health) AS health
		FROM template_snapshots WHERE status = 'PUBLISHED' GROUP BY 1, 2`).Scan(&daily).Error; err != nil {
		return nil, err
	}
	for _, d := range daily {
		day := d.Day.Format(time.DateOnly)
		if in.projects[d.TemplateID] == nil {
			in.projects[d.TemplateID] = map[string]int64{}
			in.health[d.TemplateID] = map[string]float64{}
		}
		in.projects[d.TemplateID][day] = d.Projects
		if d.Health != nil {
			in.health[d.TemplateID][day] = *d.Health
		}
	}
	return in, nil
}

// newProjects is how many projects a template gained in the n days after
// day (after > 0) or the n days up to and including it (after = false).
// ok is false when either end has no sample.
func (in *correlationInput) newProjects(id string, day time.Time, n int, after bool) (int64, bool) {
	from, to := day.AddDate(0, 0, -n), day
	if after {
		from, to = day, day.AddDate(0, 0, n)
	}
	p := in.projects[id]
	a, ok1 := p[from.Format(time.DateOnly)]
	b, ok2 := p[to.Format(time.DateOnly)]
	if !ok1 || !ok2 {
		return 0, false
	}
	return b - a, true
}

// moveStat collects before/after windows for one kind of event.
type moveStat struct {
	label         string
	events        int
	templates     map[string]bool
	before, after int64
	// from and to are the bands of a health move.
	from, to string
}

func (m *moveStat) add(in *correlationInput, id string, day time.Time) {
	b, ok1 := in.newProjects(id, day, 7, false)
	a, ok2 := in.newProjects(id, day, 7, true)
	if !ok1 || !ok2 {
		return
	}
	m.events++
	m.templates[id] = true
	m.before += b
	m.after += a
}

func (m *moveStat) row() map[string]any {
	row := map[string]any{"move": m.label, "events": m.events, "templates": len(m.templates)}
	if m.events == 0 {
		return row
	}
	b, a := float64(m.before)/float64(m.events), float64(m.after)/float64(m.events)
	row["before"], row["after"] = b, a
	if b > 0 {
		row["change"] = (a - b) / b * 100
	}
	return row
}

func (m *moveStat) change() (float64, bool) {
	if m.events == 0 || m.before == 0 {
		return 0, false
	}
	return float64(m.after-m.before) / float64(m.before) * 100, true
}

var moveColumns = []corrColumn{
	{Key: "move", Label: "What happened"},
	{Key: "events", Label: "Events", Numeric: true, Format: "count", Hint: "Each template once per day it happened"},
	{Key: "templates", Label: "Templates", Numeric: true, Format: "count"},
	{Key: "before", Label: "New projects, week before", Numeric: true, Format: "decimal", Hint: "Mean per event, the 7 days up to the day"},
	{Key: "after", Label: "Week after", Numeric: true, Format: "decimal", Hint: "Mean per event, the 7 days after the day"},
	{Key: "change", Label: "Change", Numeric: true, Format: "signed"},
}

func newMove(label string) *moveStat { return &moveStat{label: label, templates: map[string]bool{}} }

// studySearchMoves: what a template's new projects do the week after it
// wins or loses #1 on a keyword, against the weeks it simply held #1.
func studySearchMoves(db *gorm.DB, in *correlationInput) correlation {
	c := correlation{
		ID: "search-moves", Title: "Winning and losing #1", Source: "ours",
		Question: "When one of our templates takes or loses #1 on a tracked keyword, do its new projects follow the next week?",
		Caveat: "Search is read once a day and a template's new projects are counted over all of its keywords, so a #1 on a keyword nobody types moves nothing. " +
			"Before and after are not a controlled test: whatever moved the rank (a rival, a health drop) may also move new projects. Held #1 is the baseline.",
		Columns: moveColumns, Rows: []map[string]any{},
	}
	var rows []struct {
		Day        time.Time
		Query      string
		TemplateID string
		Position   int
	}
	if err := db.Raw(`SELECT CAST(timezone('UTC', sampled_at) AS DATE) AS day, query, template_id, MIN(position) AS position FROM search_ranks
		WHERE position > 0 AND template_id IN (SELECT DISTINCT template_id FROM template_snapshots) GROUP BY 1, 2, 3`).Scan(&rows).Error; err != nil {
		c.Error = err.Error()
		return c
	}
	var searched []struct {
		Day   time.Time
		Query string
	}
	if err := db.Raw(`SELECT DISTINCT CAST(timezone('UTC', sampled_at) AS DATE) AS day, query FROM search_ranks`).Scan(&searched).Error; err != nil {
		c.Error = err.Error()
		return c
	}
	type key struct{ day, query, id string }
	pos := map[key]int{}
	ids := map[[2]string]bool{} // (query, template) pairs ever seen
	for _, r := range rows {
		pos[key{r.Day.Format(time.DateOnly), r.Query, r.TemplateID}] = r.Position
		ids[[2]string{r.Query, r.TemplateID}] = true
	}
	was := map[[2]string]bool{} // (day, query) searched
	daySet := map[string]bool{}
	for _, s := range searched {
		d := s.Day.Format(time.DateOnly)
		was[[2]string{d, s.Query}] = true
		daySet[d] = true
	}
	days := make([]string, 0, len(daySet))
	for d := range daySet {
		days = append(days, d)
	}
	sort.Strings(days)
	won, lost, held := newMove("Took #1"), newMove("Lost #1"), newMove("Held #1 (baseline)")
	type ev struct{ id, day string }
	seen := map[*moveStat]map[ev]bool{won: {}, lost: {}, held: {}}
	for i := 1; i < len(days); i++ {
		d0, d1 := days[i-1], days[i]
		t0, _ := time.Parse(time.DateOnly, d0)
		t1, _ := time.Parse(time.DateOnly, d1)
		// Runs more than two days apart say nothing about when a move happened.
		if t1.Sub(t0) > 48*time.Hour || t1.After(in.at.AddDate(0, 0, -7)) {
			continue
		}
		for qi := range ids {
			q, id := qi[0], qi[1]
			if !was[[2]string{d0, q}] || !was[[2]string{d1, q}] {
				continue
			}
			p0, p1 := pos[key{d0, q, id}], pos[key{d1, q, id}]
			var m *moveStat
			switch {
			case p0 == 1 && p1 == 1:
				m = held
			case p0 == 1:
				m = lost
			case p1 == 1:
				m = won
			default:
				continue
			}
			e := ev{id, d1}
			if seen[m][e] {
				continue
			}
			seen[m][e] = true
			m.add(in, id, t1)
		}
	}
	for _, m := range []*moveStat{won, lost, held} {
		c.Rows = append(c.Rows, m.row())
	}
	w, okW := won.change()
	l, okL := lost.change()
	h, okH := held.change()
	if okW && okL && okH {
		c.Takeaway = fmt.Sprintf("Taking #1 came with %s new projects the next week and losing it with %s, against %s for templates that simply held it.",
			signedPct(w), signedPct(l), signedPct(h))
	} else {
		c.Takeaway = "Not enough moves yet to say."
	}
	return c
}

func signedPct(v float64) string {
	if math.Abs(v) < 0.5 {
		return "no change in"
	}
	if v > 0 {
		return fmt.Sprintf("%.0f%% more", v)
	}
	return fmt.Sprintf("%.0f%% fewer", -v)
}

func healthBandOf(v float64) string {
	h := v
	return healthBand(&h)
}

var bandLabel = map[string]string{"100": "100", "75-99": "75–99", "low": "under 75", "unscored": "unscored"}

// studyHealthMoves: what new projects do around a day a template's mean
// health crosses into another search band.
func studyHealthMoves(_ *gorm.DB, in *correlationInput) correlation {
	c := correlation{
		ID: "health-moves", Title: "Health band moves and new projects", Source: "ours",
		Question: "When a template's daily mean health crosses into another search band, do its new projects change the week after?",
		Caveat: "Health is a live score over the latest deploys, so a burst of new deploys that are still starting can itself pull health down: " +
			"a drop in both directions after any move points at that, or at chance, more than at search. Days with no move are the baseline.",
		Columns: moveColumns, Rows: []map[string]any{},
	}
	moves := map[string]*moveStat{}
	stay := newMove("No move (baseline)")
	cutoff := in.at.AddDate(0, 0, -7)
	for id, hs := range in.health {
		days := make([]string, 0, len(hs))
		for d := range hs {
			days = append(days, d)
		}
		sort.Strings(days)
		for i := 1; i < len(days); i++ {
			t0, _ := time.Parse(time.DateOnly, days[i-1])
			t1, _ := time.Parse(time.DateOnly, days[i])
			if t1.Sub(t0) > 24*time.Hour || t1.After(cutoff) {
				continue
			}
			b0, b1 := healthBandOf(hs[days[i-1]]), healthBandOf(hs[days[i]])
			if b0 == b1 {
				stay.add(in, id, t1)
				continue
			}
			k := bandLabel[b0] + " → " + bandLabel[b1]
			if moves[k] == nil {
				moves[k] = newMove(k)
				moves[k].from, moves[k].to = b0, b1
			}
			moves[k].add(in, id, t1)
		}
	}
	list := make([]*moveStat, 0, len(moves))
	for _, m := range moves {
		if m.events > 0 {
			list = append(list, m)
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].events > list[j].events })
	ups, downs := newMove(""), newMove("")
	rank := map[string]int{"low": 0, "unscored": 1, "75-99": 2, "100": 3}
	for _, m := range list {
		c.Rows = append(c.Rows, m.row())
		agg := downs
		if rank[m.to] > rank[m.from] {
			agg = ups
		}
		agg.events += m.events
		agg.before += m.before
		agg.after += m.after
	}
	c.Rows = append(c.Rows, stay.row())
	u, okU := ups.change()
	d, okD := downs.change()
	s, okS := stay.change()
	switch {
	case !okU || !okD || !okS:
		c.Takeaway = "Not enough moves yet to say."
	case u < s && d < s:
		c.Takeaway = fmt.Sprintf("New projects fell after moves both up (%s) and down (%s), against %s on days with no move: day-to-day band moves don't show in new projects.",
			signedPct(u), signedPct(d), signedPct(s))
	default:
		c.Takeaway = fmt.Sprintf("Moves up came with %s new projects the next week and moves down with %s, against %s on days with no move.",
			signedPct(u), signedPct(d), signedPct(s))
	}
	return c
}

// spearman is the rank correlation of x and y, ties ranked by their mean.
func spearman(x, y []float64) float64 {
	rank := func(v []float64) []float64 {
		idx := make([]int, len(v))
		for i := range idx {
			idx[i] = i
		}
		sort.Slice(idx, func(a, b int) bool { return v[idx[a]] < v[idx[b]] })
		r := make([]float64, len(v))
		for i := 0; i < len(idx); {
			j := i
			for j+1 < len(idx) && v[idx[j+1]] == v[idx[i]] {
				j++
			}
			mean := float64(i+j)/2 + 1
			for k := i; k <= j; k++ {
				r[idx[k]] = mean
			}
			i = j + 1
		}
		return r
	}
	rx, ry := rank(x), rank(y)
	n := float64(len(x))
	var mx, my float64
	for i := range rx {
		mx += rx[i]
		my += ry[i]
	}
	mx, my = mx/n, my/n
	var sxy, sxx, syy float64
	for i := range rx {
		dx, dy := rx[i]-mx, ry[i]-my
		sxy += dx * dy
		sxx += dx * dx
		syy += dy * dy
	}
	if sxx == 0 || syy == 0 {
		return 0
	}
	return sxy / math.Sqrt(sxx*syy)
}

func median(v []float64) float64 {
	if len(v) == 0 {
		return 0
	}
	s := append([]float64(nil), v...)
	sort.Float64s(s)
	if len(s)%2 == 1 {
		return s[len(s)/2]
	}
	return (s[len(s)/2-1] + s[len(s)/2]) / 2
}

// rhoReading says in words what a rank correlation means here.
func rhoReading(rho float64, more, less string) string {
	switch {
	case rho >= 0.3:
		return more + ", clearly"
	case rho >= 0.1:
		return more + ", weakly"
	case rho <= -0.3:
		return less + ", clearly"
	case rho <= -0.1:
		return less + ", weakly"
	default:
		return "No link"
	}
}

// studyCreatorTraits: which habits of established creators go with more
// recent projects per listing.
func studyCreatorTraits(_ *gorm.DB, in *correlationInput) correlation {
	c := correlation{
		ID: "creator-traits", Title: "What established creators do differently", Source: "market",
		Question: "Across creators with five or more listings, which habits go with more recent projects per listing?",
		Caveat: "Rank correlation (Spearman's rho) over creators, not listings, from today's market read: 1 is a perfect match, 0 none. " +
			"It shows what goes together, not what causes what: a creator whose listings pull may keep them at 100 because people use them.",
		Columns: []corrColumn{
			{Key: "trait", Label: "Habit"},
			{Key: "rho", Label: "Rho", Numeric: true, Format: "rho", Hint: "Against recent projects (made in the last 90 days) per listing"},
			{Key: "reading", Label: "Reading"},
			{Key: "top", Label: "Top quarter", Numeric: true, Format: "decimal", Hint: "The habit's median among the quarter of creators with the most recent projects per listing"},
			{Key: "rest", Label: "The rest", Numeric: true, Format: "decimal"},
		},
		Rows: []map[string]any{},
	}
	creators := buildCreators(in.market, in.ours, nil, nil, in.at)
	type trait struct {
		name, more, less string
		val              func(creatorRow) float64
	}
	traits := []trait{
		{"Listings", "Bigger catalogs pull more each", "Bigger catalogs pull less each", func(r creatorRow) float64 { return float64(r.Listings) }},
		{"Share named for the app alone", "Plain names pull more", "Plain names pull less", func(r creatorRow) float64 { return float64(r.Plain) / float64(r.Listings) }},
		{"Share at health 100", "More at 100 pulls more", "More at 100 pulls less", func(r creatorRow) float64 { return float64(r.At100) / float64(r.Listings) }},
		{"Share under 75", "More under 75 pulls more", "More under 75 pulls less", func(r creatorRow) float64 { return float64(r.Low) / float64(r.Listings) }},
		{"Share published in the last 90 days", "Recent publishing pulls more", "Recent publishing pulls less", func(r creatorRow) float64 { return float64(r.New90) / float64(r.Listings) }},
		{"Years since the first listing", "Older creators pull more", "Older creators pull less", func(r creatorRow) float64 { return in.at.Sub(r.FirstAt).Hours() / 24 / 365 }},
		{"Categories covered", "Wider catalogs pull more", "Wider catalogs pull less", func(r creatorRow) float64 {
			return float64(len(r.Categories))
		}},
	}
	// Categories in creatorRow are cut to three; count them in full here.
	cats := map[string]map[string]bool{}
	for _, t := range in.market {
		if cats[t.WorkspaceID] == nil {
			cats[t.WorkspaceID] = map[string]bool{}
		}
		cats[t.WorkspaceID][t.Category] = true
	}
	var rows []creatorRow
	var y []float64
	for _, r := range creators {
		if r.Listings < 5 || r.Ours {
			continue
		}
		r.Categories = make([]catCount, len(cats[r.WorkspaceID]))
		rows = append(rows, r)
		y = append(y, float64(r.Recent)/float64(r.Listings))
	}
	if len(rows) < 20 {
		c.Takeaway = "Not enough creators with five or more listings yet."
		return c
	}
	// The top quarter by projects per listing.
	sorted := append([]float64(nil), y...)
	sort.Float64s(sorted)
	cut := sorted[len(sorted)*3/4]
	best, bestRho := "", 0.0
	for _, t := range traits {
		x := make([]float64, len(rows))
		var top, rest []float64
		for i, r := range rows {
			x[i] = t.val(r)
			if y[i] >= cut {
				top = append(top, x[i])
			} else {
				rest = append(rest, x[i])
			}
		}
		rho := spearman(x, y)
		c.Rows = append(c.Rows, map[string]any{"trait": t.name, "rho": rho, "reading": rhoReading(rho, t.more, t.less), "top": median(top), "rest": median(rest)})
		if math.Abs(rho) > math.Abs(bestRho) {
			best, bestRho = t.name, rho
		}
	}
	sort.SliceStable(c.Rows, func(i, j int) bool {
		return math.Abs(c.Rows[i]["rho"].(float64)) > math.Abs(c.Rows[j]["rho"].(float64))
	})
	c.Takeaway = fmt.Sprintf("Over %d creators, the habit most tied to recent projects per listing is %q (rho %.2f).", len(rows), lowerFirst(best), bestRho)
	return c
}

func lowerFirst(s string) string {
	if s == "" {
		return s
	}
	return string(s[0]|0x20) + s[1:]
}

// studyAgePull: how a listing's pull changes with age, market-wide.
func studyAgePull(_ *gorm.DB, in *correlationInput) correlation {
	c := correlation{
		ID: "age-pull", Title: "Does a listing keep pulling as it ages?", Source: "market",
		Question: "By listing age, how many still have recent projects, and how many?",
		Caveat: "One market read, so old listings are the survivors: those removed or never used since are gone from the count. " +
			"Recent projects are those of the last 90 days, so a listing under 90 days old has had less time to collect them.",
		Columns: []corrColumn{
			{Key: "age", Label: "Age"},
			{Key: "listings", Label: "Listings", Numeric: true, Format: "count"},
			{Key: "pulling", Label: "Pulling", Numeric: true, Format: "pct", Hint: "Share with a recent project: one made in the last 90 days"},
			{Key: "median", Label: "Median, pulling ones", Numeric: true, Format: "decimal", Hint: "Recent projects of the median listing among those pulling"},
			{Key: "ours", Label: "Ours pulling", Numeric: true, Format: "pct", Hint: "The same share for our listings of that age"},
			{Key: "oursN", Label: "Ours", Numeric: true, Format: "count"},
		},
		Rows: []map[string]any{},
	}
	buckets := []struct {
		label string
		days  int
	}{{"Under 30 days", 30}, {"30–90 days", 90}, {"3–6 months", 182}, {"6–12 months", 365}, {"1–2 years", 730}, {"Over 2 years", math.MaxInt32}}
	type acc struct {
		n, pull, oursN, oursPull int
		pulling                  []float64
	}
	accs := make([]acc, len(buckets))
	for _, t := range in.market {
		age := int(in.at.Sub(t.CreatedAt).Hours() / 24)
		i := 0
		for i < len(buckets)-1 && age >= buckets[i].days {
			i++
		}
		a := &accs[i]
		a.n++
		if t.RecentProjects > 0 {
			a.pull++
			a.pulling = append(a.pulling, float64(t.RecentProjects))
		}
		if in.ours[t.ID] {
			a.oursN++
			if t.RecentProjects > 0 {
				a.oursPull++
			}
		}
	}
	bestI, bestShare := -1, -1.0
	for i, b := range buckets {
		a := accs[i]
		row := map[string]any{"age": b.label, "listings": a.n, "oursN": a.oursN}
		if a.n > 0 {
			share := float64(a.pull) / float64(a.n)
			row["pulling"], row["median"] = share, median(a.pulling)
			if share > bestShare {
				bestI, bestShare = i, share
			}
		}
		if a.oursN > 0 {
			row["ours"] = float64(a.oursPull) / float64(a.oursN)
		}
		c.Rows = append(c.Rows, row)
	}
	if bestI >= 0 {
		c.Takeaway = fmt.Sprintf("Listings %s old are the likeliest to still have recent projects: %.0f%% of them do.", lowerFirst(buckets[bestI].label), bestShare*100)
	}
	return c
}

// studyNamingInApp: inside apps with both kinds of name, which listings take
// the recent projects: the plain ones or the ones with a tagline.
func studyNamingInApp(_ *gorm.DB, in *correlationInput) correlation {
	c := correlation{
		ID: "naming-in-app", Title: "Plain names against taglines, same app", Source: "market",
		Question: "Among listings of the same app, do the ones named for the app alone get more recent projects than those with a tagline or version?",
		Caveat: "Apps are grouped the way Candidates groups them (the name before any tagline). Comparing inside an app takes out how popular the app is, " +
			"but not health, age or the creator, which differ between the listings.",
		Columns: []corrColumn{
			{Key: "style", Label: "Name"},
			{Key: "listings", Label: "Listings", Numeric: true, Format: "count"},
			{Key: "perListing", Label: "Recent projects per listing", Numeric: true, Format: "decimal", Hint: "Projects made in the last 90 days, mean per listing"},
			{Key: "leads", Label: "Leads its app", Numeric: true, Format: "count", Hint: "Apps where a listing named this way has the most recent projects"},
		},
		Rows: []map[string]any{},
	}
	groups := map[string][]MarketTemplate{}
	for _, t := range in.market {
		if k := marketKey(t.Name); k != "" {
			groups[k] = append(groups[k], t)
		}
	}
	var plainN, tagN, plainLead, tagLead, apps int
	var plainP, tagP int64
	for _, g := range groups {
		var hasPlain, hasTag bool
		for _, t := range g {
			if plainName(t.Name) {
				hasPlain = true
			} else {
				hasTag = true
			}
		}
		if !hasPlain || !hasTag {
			continue
		}
		var lead MarketTemplate
		for _, t := range g {
			if plainName(t.Name) {
				plainN++
				plainP += t.RecentProjects
			} else {
				tagN++
				tagP += t.RecentProjects
			}
			if t.RecentProjects > lead.RecentProjects {
				lead = t
			}
		}
		if lead.ID == "" {
			continue
		}
		apps++
		if plainName(lead.Name) {
			plainLead++
		} else {
			tagLead++
		}
	}
	if plainN == 0 || tagN == 0 {
		c.Takeaway = "No app has both kinds of name yet."
		return c
	}
	pp, tp := float64(plainP)/float64(plainN), float64(tagP)/float64(tagN)
	c.Rows = append(c.Rows,
		map[string]any{"style": "Named for the app alone", "listings": plainN, "perListing": pp, "leads": plainLead},
		map[string]any{"style": "Tagline or version", "listings": tagN, "perListing": tp, "leads": tagLead},
	)
	c.Takeaway = fmt.Sprintf("In %d apps with both, plain names lead %d and average %.1f recent projects per listing against %.1f for taglines.", apps, plainLead, pp, tp)
	return c
}
