package main

import (
	"math"
	"slices"
	"sort"
	"strings"
	"time"

	"gorm.io/gorm"
)

// What moved around a change. A mark has one meaning in every column: the
// move is bigger than about 19 in 20 of the moves seen around days when
// nothing changed. The limits below were measured that way on this catalog's
// own history (November and December 2026). A textbook test marks a third
// of the busier templates on days like that, because projects and
// deployments arrive in bursts.
const (
	// The extra variance of a log ratio, on top of counting noise.
	impactBurst = 0.7
	// Below six events across both sides, every difference is ordinary.
	impactFewest = 6
	// One score in 20 moves 25 points in a week without a change.
	impactHealthStep = 25
	// Search settles within minutes of an edit, and rivals move it later,
	// so it compares the readings nearest the change, not the full window.
	impactReads    = 3
	impactReadSpan = 5
	// Railway returns 20 results. Being outside them ranks just below.
	outsideResults = 21
	// Rivals keep arriving: on ordinary days 2% of keywords move up and 3.3%
	// move down.
	impactSlip = 0.013
)

// 1 rose, -1 fell, 0 stayed within ordinary swings or cannot be compared.
type impactMoved struct {
	Search      int `json:"search"`
	Projects    int `json:"newProjects"`
	Deployments int `json:"deployments"`
	Health      int `json:"health"`
}
type impactScores struct {
	Before float64 `json:"before"`
	After  float64 `json:"after"`
}

// Positions are the median of up to three daily readings. 0 is outside the
// returned results.
type searchMove struct {
	Query  string `json:"query"`
	Before int    `json:"before"`
	After  int    `json:"after"`
	Moved  int    `json:"moved"` // 1 closer to the top, -1 further down
}
type impactSearch struct {
	Up    int          `json:"up"`
	Down  int          `json:"down"`
	Total int          `json:"total"` // keywords read on both sides
	Moves []searchMove `json:"moves"` // biggest first; the catalog keeps the first three
	// Keywords it ranked for that we stopped searching after the change.
	Unread []string `json:"unread,omitempty"`
}
type impactNear struct {
	Date   string `json:"date"`
	Change string `json:"change"`
}

func swing(before, after int64) int {
	if before+after < impactFewest {
		return 0
	}
	b, a := float64(before)+.5, float64(after)+.5
	z := math.Log(a/b) / math.Sqrt(1/a+1/b+impactBurst)
	switch {
	case z >= 1.96:
		return 1
	case z <= -1.96:
		return -1
	}
	return 0
}

// searchHistory holds one position per keyword and day for our templates.
// A day without a reading is absent from read; a template missing from a
// day that was read stood outside the results.
type searchHistory struct {
	read      map[string][]bool
	positions map[string]map[string][]int // template, keyword, day
}

func loadSearchHistory(db *gorm.DB, byID map[string]*impactTemplate, dates map[string]int, first time.Time) (*searchHistory, error) {
	h := &searchHistory{read: map[string][]bool{}, positions: map[string]map[string][]int{}}
	var reads []struct{ Query, Day string }
	if err := db.Raw(`SELECT DISTINCT query,strftime(timezone('UTC',sampled_at),'%Y-%m-%d') AS day
 FROM search_ranks WHERE sampled_at>=?`, first).Scan(&reads).Error; err != nil {
		return nil, err
	}
	for _, r := range reads {
		i, ok := dates[r.Day]
		if !ok {
			continue
		}
		if h.read[r.Query] == nil {
			h.read[r.Query] = make([]bool, len(dates))
		}
		h.read[r.Query][i] = true
	}
	ids := make([]string, 0, len(byID))
	for id := range byID {
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return h, nil
	}
	// The day's last run, as in the daily charts.
	var ranks []struct {
		TemplateID, Query, Day string
		Position               int
	}
	if err := db.Raw(`WITH runs AS (
 SELECT query,strftime(timezone('UTC',sampled_at),'%Y-%m-%d') AS day,max(sampled_at) AS at
 FROM search_ranks WHERE sampled_at>=? GROUP BY 1,2
 ) SELECT s.template_id,s.query,runs.day,min(s.position) AS position
 FROM search_ranks s JOIN runs ON runs.query=s.query AND runs.at=s.sampled_at
 WHERE s.template_id IN ? GROUP BY 1,2,3`, first, ids).Scan(&ranks).Error; err != nil {
		return nil, err
	}
	for _, r := range ranks {
		i, ok := dates[r.Day]
		if !ok {
			continue
		}
		words := h.positions[r.TemplateID]
		if words == nil {
			words = map[string][]int{}
			h.positions[r.TemplateID] = words
		}
		if words[r.Query] == nil {
			words[r.Query] = make([]int, len(dates))
		}
		words[r.Query][i] = r.Position
	}
	return h, nil
}

// around compares every keyword a template ranked for near day pos. It
// moved when all readings after lie on one side of all readings before, and
// the typical position differs by two places or touches the top three.
func (h *searchHistory) around(id string, pos, listed int) *impactSearch {
	out := &impactSearch{Moves: []searchMove{}}
	for query, days := range h.positions[id] {
		read := h.read[query]
		near := func(step int) []int {
			var found []int
			for k := 1; k <= impactReadSpan && len(found) < impactReads; k++ {
				i := pos + k*step
				if i < listed || i >= len(read) || !read[i] {
					continue
				}
				p := days[i]
				if p == 0 {
					p = outsideResults
				}
				found = append(found, p)
			}
			sort.Ints(found)
			return found
		}
		before, after := near(-1), near(1)
		if len(before) > 0 && before[0] < outsideResults && len(after) == 0 && pos+impactReadSpan < len(read) {
			out.Unread = append(out.Unread, query)
		}
		if len(before) == 0 || len(after) == 0 || min(before[0], after[0]) == outsideResults {
			continue
		}
		m := searchMove{Query: query, Before: before[len(before)/2], After: after[len(after)/2]}
		if m.Before != m.After && (max(m.Before, m.After)-min(m.Before, m.After) >= 2 || min(m.Before, m.After) <= 3) {
			if after[len(after)-1] < before[0] {
				m.Moved = 1
				out.Up++
			} else if after[0] > before[len(before)-1] {
				m.Moved = -1
				out.Down++
			}
		}
		out.Total++
		out.Moves = append(out.Moves, m)
	}
	if out.Total == 0 && len(out.Unread) == 0 {
		return nil
	}
	sort.Strings(out.Unread)
	// Near the top a place is worth more: #5 to #1 outranks #19 to #12.
	weight := func(m searchMove) float64 {
		w := math.Abs(1/float64(m.After) - 1/float64(m.Before))
		if m.Moved != 0 {
			w++
		}
		return w
	}
	sort.Slice(out.Moves, func(i, j int) bool {
		a, b := weight(out.Moves[i]), weight(out.Moves[j])
		if a != b {
			return a > b
		}
		return out.Moves[i].Query < out.Moves[j].Query
	})
	for i := range out.Moves {
		m := &out.Moves[i]
		if m.Before == outsideResults {
			m.Before = 0
		}
		if m.After == outsideResults {
			m.After = 0
		}
	}
	return out
}

// scores reads the last health score on each side of the change. Today's
// score counts: it is a reading, not a total that needs the full day.
func (t *impactTemplate) scores(pos, n int) *impactScores {
	last := func(from, to int) *float64 {
		for i := min(to, len(t.Days)-1); i >= max(from, 0); i-- {
			if t.Days[i].Health != nil {
				return t.Days[i].Health
			}
		}
		return nil
	}
	before, after := last(pos-n, pos-1), last(pos+1, pos+n)
	if before == nil || after == nil {
		return nil
	}
	return &impactScores{*before, *after}
}

// judge fills in what the projects and deployments don't say by themselves.
func (t *impactTemplate) judge(n int, search *searchHistory, dates map[string]int) {
	listed := slices.IndexFunc(t.Days, func(d impactDay) bool { return d.seen })
	for i := range t.Changes {
		c := &t.Changes[i]
		pos := dates[c.Date]
		c.Search = search.around(t.TemplateID, pos, listed)
		c.Health = t.scores(pos, n)
		if c.Search != nil && c.Search.Up != c.Search.Down {
			c.Moved.Search = 1
			if c.Search.Down > c.Search.Up {
				c.Moved.Search = -1
			}
		}
		if h := c.Health; h != nil && math.Abs(h.After-h.Before) >= impactHealthStep {
			c.Moved.Health = 1
			if h.After < h.Before {
				c.Moved.Health = -1
			}
		}
		if c.Before != nil && c.After != nil {
			c.Moved.Projects = swing(c.Before.Projects, c.After.Projects)
			if c.Before.Deployments != nil && c.After.Deployments != nil {
				c.Moved.Deployments = swing(*c.Before.Deployments, *c.After.Deployments)
			}
		}
	}
}

// impactSumOf adds up one counter across a kind's comparisons. Expected
// moves each Before by how the templates left alone did over the same days.
type impactSumOf struct {
	Compared int     `json:"compared"` // changes with no other one nearby
	Before   int64   `json:"before"`
	After    int64   `json:"after"`
	Expected float64 `json:"expected"`
	Moved    int     `json:"moved"`
}
type impactKeywords struct {
	Compared int `json:"compared"` // changes with no other listing edit nearby
	Keywords int `json:"keywords"`
	Up       int `json:"up"`
	Down     int `json:"down"`
	Moved    int `json:"moved"`
}

// How many templates score green, before and after.
type impactGreens struct {
	Compared int `json:"compared"`
	Before   int `json:"before"`
	After    int `json:"after"`
}

// impactKind is the record of one kind of change across the catalog.
type impactKind struct {
	Kind        string         `json:"kind"`
	Changes     int            `json:"changes"`
	Search      impactKeywords `json:"search"`
	Projects    impactSumOf    `json:"newProjects"`
	Deployments impactSumOf    `json:"deployments"`
	Health      impactGreens   `json:"health"`
}

var impactKinds = []string{"Name", "Description", "Icon", "Upgrade", "Health fix"}

// listingEdit reports whether a change touched what search reads. Upgrades
// and fixes leave the listing alone, and on their own they don't move it.
func listingEdit(change string) bool {
	return slices.ContainsFunc(strings.Split(change, ", "), func(kind string) bool {
		return kind != "Upgrade" && kind != "Health fix"
	})
}

// Railway shows a score of 75 and up in green and ranks it a band higher.
const impactGreen = 75

type trendKey struct{ pos, days int }

// trend is how far the templates left alone moved over the same two
// windows, and how much they disagree about it.
type trend struct {
	ratio    float64
	variance float64
	ok       bool
}

// drift measures that trend. A template that burst or collapsed by itself
// says nothing about the rest, so it doesn't count.
func drift(templates []*impactTemplate, k trendKey, dates map[string]int, count func(*impactTotals) *int64) trend {
	var pairs [][2]float64
	var b, a float64
	for _, t := range templates {
		if slices.ContainsFunc(t.Changes, func(c impactChange) bool {
			d := dates[c.Date] - k.pos
			return max(d, -d) <= k.days
		}) {
			continue
		}
		before, after := impactSum(t.Days, k.pos-k.days, k.days), impactSum(t.Days, k.pos+1, k.days)
		if before == nil || after == nil {
			continue
		}
		x, y := count(before), count(after)
		if x == nil || y == nil || swing(*x, *y) != 0 {
			continue
		}
		b, a = b+float64(*x), a+float64(*y)
		pairs = append(pairs, [2]float64{float64(*x), float64(*y)})
	}
	if b < 20 {
		return trend{}
	}
	out := trend{ratio: a / b, ok: true}
	for _, p := range pairs {
		d := (p[1] - out.ratio*p[0]) / b
		out.variance += d * d
	}
	return out
}

// beyond says which way a sum over many changes points, or 0 when the
// changes disagree too much for it to say anything. One busy template can
// carry a total, so the spread between changes decides.
func beyond(sum, variance float64) int {
	switch limit := 1.96 * math.Sqrt(variance); {
	case sum > 0 && sum >= limit:
		return 1
	case sum < 0 && -sum >= limit:
		return -1
	}
	return 0
}

func summarizeKinds(templates []*impactTemplate, dates map[string]int) []impactKind {
	counters := []func(*impactTotals) *int64{
		func(t *impactTotals) *int64 { return &t.Projects },
		func(t *impactTotals) *int64 { return t.Deployments },
	}
	trends := [2]map[trendKey]trend{{}, {}}
	out := []impactKind{}
	for _, name := range impactKinds {
		kind := impactKind{Kind: name}
		var spread [2]float64
		// Changes made on one day share a trend, so its error adds up.
		shared := [2]map[trendKey]float64{{}, {}}
		var net, netSpread float64
		for _, t := range templates {
			for i := range t.Changes {
				c := &t.Changes[i]
				if !slices.Contains(strings.Split(c.Change, ", "), name) {
					continue
				}
				kind.Changes++
				if c.Change != name {
					continue
				}
				if s := c.Search; s != nil && s.Total > 0 && !slices.ContainsFunc(t.Changes, func(o impactChange) bool {
					d := dates[o.Date] - dates[c.Date]
					return d != 0 && max(d, -d) <= impactReadSpan && listingEdit(o.Change)
				}) {
					kind.Search.Compared++
					kind.Search.Keywords += s.Total
					kind.Search.Up += s.Up
					kind.Search.Down += s.Down
					// One edit can move all of a template's keywords together,
					// so the edit is the unit, not the keyword.
					n := float64(s.Up-s.Down) + impactSlip*float64(s.Total)
					net, netSpread = net+n, netSpread+n*n
				}
				if c.Overlap {
					continue
				}
				if h := c.Health; h != nil {
					kind.Health.Compared++
					if h.Before >= impactGreen {
						kind.Health.Before++
					}
					if h.After >= impactGreen {
						kind.Health.After++
					}
				}
				if c.Before == nil || c.After == nil {
					continue
				}
				key := trendKey{dates[c.Date], c.Days}
				for m, sum := range []*impactSumOf{&kind.Projects, &kind.Deployments} {
					b, a := counters[m](c.Before), counters[m](c.After)
					if b == nil || a == nil {
						continue
					}
					rest, known := trends[m][key]
					if !known {
						rest = drift(templates, key, dates, counters[m])
						trends[m][key] = rest
					}
					if !rest.ok {
						continue
					}
					expected := float64(*b) * rest.ratio
					sum.Compared++
					sum.Before, sum.After, sum.Expected = sum.Before+*b, sum.After+*a, sum.Expected+expected
					spread[m] += (float64(*a) - expected) * (float64(*a) - expected)
					shared[m][key] += float64(*b)
				}
			}
		}
		for m, sum := range []*impactSumOf{&kind.Projects, &kind.Deployments} {
			for key, before := range shared[m] {
				spread[m] += before * before * trends[m][key].variance
			}
			if sum.Before+sum.After >= impactFewest {
				sum.Moved = beyond(float64(sum.After)-sum.Expected, spread[m])
			}
		}
		if kind.Search.Up+kind.Search.Down >= impactFewest {
			kind.Search.Moved = beyond(net, netSpread)
		}
		if kind.Changes > 0 {
			out = append(out, kind)
		}
	}
	return out
}

// catalogDay is the whole published catalog on one UTC day.
type catalogDay struct {
	Date        string         `json:"date"`
	Projects    *int64         `json:"newProjects"`
	Deployments *int64         `json:"deployments"`
	Complete    bool           `json:"complete"`
	Green       *int           `json:"green"` // templates scored 75 or more
	Scored      int            `json:"scored"`
	Top         *int           `json:"top"` // keywords with one of ours in the first three
	Searched    int            `json:"searched"`
	Changes     map[string]int `json:"changes,omitempty"`
}

func catalogDays(templates []*impactTemplate, search *searchHistory, dates map[string]int) []catalogDay {
	days := make([]catalogDay, len(dates))
	for date, i := range dates {
		days[i] = catalogDay{Date: date, Changes: map[string]int{}}
	}
	for _, t := range templates {
		for i, d := range t.Days {
			day := &days[i]
			add := func(sum **int64, n *int64) {
				if n == nil {
					return
				}
				if *sum == nil {
					*sum = pointerTo(int64(0))
				}
				**sum += *n
			}
			add(&day.Projects, d.Projects)
			add(&day.Deployments, d.Deployments)
			day.Complete = day.Complete || d.Complete
			if d.Health != nil {
				day.Scored++
				if day.Green == nil {
					day.Green = pointerTo(0)
				}
				if *d.Health >= impactGreen {
					*day.Green++
				}
			}
		}
		if listed := slices.IndexFunc(t.Days, func(d impactDay) bool { return d.seen }); t.published != "" && listed >= 0 {
			if i, ok := dates[t.published]; ok {
				days[i].Changes["New template"]++
			}
		}
		for _, c := range t.Changes {
			for _, kind := range strings.Split(c.Change, ", ") {
				if slices.Contains(impactKinds, kind) {
					days[dates[c.Date]].Changes[kind]++
				}
			}
		}
	}
	for _, read := range search.read {
		for i, ok := range read {
			if ok {
				days[i].Searched++
			}
		}
	}
	best := map[string][]bool{}
	for _, words := range search.positions {
		for query, positions := range words {
			if best[query] == nil {
				best[query] = make([]bool, len(dates))
			}
			for i, p := range positions {
				best[query][i] = best[query][i] || p > 0 && p <= 3
			}
		}
	}
	most := 0
	for i := range days {
		// A run that stopped early would read as lost positions.
		if days[i].Searched*2 < most || days[i].Searched == 0 {
			continue
		}
		most = max(most, days[i].Searched)
		n := 0
		for _, top := range best {
			if top[i] {
				n++
			}
		}
		days[i].Top = &n
	}
	return days
}
