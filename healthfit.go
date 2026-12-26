package main

import (
	"context"
	"log"
	"math"
	"net/http"
	"runtime"
	"slices"
	"sync"
	"time"

	"dispatcher/internal/scorefit"

	"gorm.io/gorm"
)

// The Health page's reading of what each score is made of: which counted
// deploys are down, what each move most likely was, and how many new projects
// bring the score back. Railway shows none of it, so scorefit infers it from
// the hourly readings. Backtested 26 Dec on every template's history: the
// projects it took to get back to 75 were off by about 2, against 8 for
// spreading the failing deploys evenly over the latest 25.

const (
	// fitHistory is how far back the first read goes: the score's window
	// three times over, so what it started from no longer matters.
	fitHistory = 100 * 24 * time.Hour
	// fitCheck is where the second reading of each template starts: from less
	// history and its own seed, so where both agree the answer is not luck.
	fitCheck = 75 * 24 * time.Hour
	// fitBatch is how many templates the first read takes from the database at once.
	fitBatch = 10
	// fitMoves is how far back the moves are served.
	fitMoves = 45 * 24 * time.Hour
	// fitPace is the stretch the pace of new projects is read over, the same
	// as the page's.
	fitPace = 14 * 24 * time.Hour
	// fitFar is the days past which a forecast at the current pace says only
	// that the pace won't do it.
	fitFar = 90
	// fitPath is how many new projects ahead the forecast line runs.
	fitPath = 30
)

type fitNeed struct {
	Projects int `json:"projects"`
	Low      int `json:"low"`
	High     int `json:"high"`
	// Days at the current pace; nil when it won't get there within fitFar.
	Days *float64 `json:"days"`
	// Chance that it gets there with that many projects when they fail as
	// often as this template's do. Nil where the backtest showed it reads far
	// too high: reaching 100 on a template too slow to fill the score.
	Chance *float64 `json:"chance"`
}

type fitDeploy struct {
	MadeAt  time.Time `json:"madeAt"`
	Down    float64   `json:"down"`
	Project bool      `json:"project"`
}

type fitMove struct {
	At     time.Time `json:"at"`
	From   float64   `json:"from"`
	To     float64   `json:"to"`
	Cause  string    `json:"cause"`
	Chance float64   `json:"chance"`
	// MadeAt is when the deploy behind the move was made, when one time is
	// likelier than all others together.
	MadeAt *time.Time `json:"madeAt"`
}

type templateFit struct {
	TemplateID string `json:"templateId"`
	// Counted and Down are the deploys in the score and those of them down;
	// Certain is how likely that pair is, half that when a second reading of
	// the same hours comes to another one.
	Counted  int     `json:"counted"`
	Down     int     `json:"down"`
	Certain  float64 `json:"certain"`
	PerDay   float64 `json:"perDay"`
	FailRate float64 `json:"failRate"`
	// ToFloor and ToFull are nil once the score is there.
	ToFloor *fitNeed    `json:"toFloor"`
	ToFull  *fitNeed    `json:"toFull"`
	Deploys []fitDeploy `json:"deploys"` // newest first
	Moves   []fitMove   `json:"moves"`   // oldest first
	// Path is the score after 0, 1, 2 ... new projects that all come up
	// healthy, and PathFails when they fail as often as this template's do.
	Path      []float64 `json:"path"`
	PathFails []float64 `json:"pathFails"`
}

type healthFitResponse struct {
	SampledAt time.Time     `json:"sampledAt"`
	Floor     float64       `json:"floor"`
	Templates []templateFit `json:"templates"`
}

var causeNames = map[scorefit.Cause]string{
	scorefit.None:       "unclear",
	scorefit.ArrivedBad: "newDown",
	scorefit.ArrivedOK:  "newUp",
	scorefit.WentDown:   "wentDown",
	scorefit.CameBack:   "cameBack",
	scorefit.Expired:    "expired",
	scorefit.Removed:    "removed",
	scorefit.Redeployed: "redeploy",
	scorefit.Several:    "several",
}

type fitTemplate struct {
	main, check *scorefit.Tracker
	arrivals    []time.Time
	projects    int64
	started     bool
	health      *float64
}

// healthFitter keeps every template's tracker between requests: reading the
// whole history takes tens of seconds, the next hour's samples next to none.
type healthFitter struct {
	mu        sync.Mutex
	last      time.Time
	templates map[string]*fitTemplate
	resp      healthFitResponse
}

type fitRow struct {
	TemplateID string
	SampledAt  time.Time
	Projects   int64
	Health     *float64
	Services   int
	Deploys    *int64
}

// healthFit reads the samples taken since the last call and serves the reading.
func (f *healthFitter) healthFit(ctx context.Context, db *gorm.DB) (healthFitResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	read := func(since, until time.Time, ids []string) (rows []fitRow, err error) {
		q, args := "", []any{since, until}
		if ids != nil {
			q, args = "AND template_id IN ?", append(args, ids)
		}
		err = db.WithContext(ctx).Raw(`
			SELECT template_id, sampled_at, projects, template_health AS health, services, total_deployments AS deploys
			FROM template_snapshots
			WHERE status = 'PUBLISHED' AND sampled_at > ? AND sampled_at <= ? `+q+`
			ORDER BY template_id, sampled_at`, args...).Scan(&rows).Error
		return rows, err
	}
	// Fixed for the whole read: a sample that lands while it runs is the next
	// call's, for every template.
	now := time.Now().UTC()
	if !f.last.IsZero() {
		rows, err := read(f.last, now, nil)
		if err != nil || len(rows) == 0 {
			return f.resp, err
		}
		f.add(rows)
		return f.resp, nil
	}

	// The first read is months of hours. A few templates at a time: all of it
	// at once took the app past its memory limit on Yoga.
	since := now.Add(-fitHistory)
	var ids []string
	if err := db.WithContext(ctx).Raw(`
		SELECT DISTINCT template_id FROM template_snapshots
		WHERE status = 'PUBLISHED' AND sampled_at > ? ORDER BY template_id`, since).Scan(&ids).Error; err != nil {
		return healthFitResponse{}, err
	}
	for part := range slices.Chunk(ids, fitBatch) {
		rows, err := read(since, now, part)
		if err != nil {
			f.templates, f.last = nil, time.Time{} // start over next time
			return healthFitResponse{}, err
		}
		f.read(rows, now.Add(-fitCheck))
	}
	f.build()
	return f.resp, nil
}

func (f *healthFitter) add(rows []fitRow) {
	last := f.last
	for _, r := range rows {
		if r.SampledAt.After(last) {
			last = r.SampledAt
		}
	}
	f.read(rows, last.Add(-fitCheck))
	f.build()
}

// each runs do for 0 to n-1 on half the processors the app may use: the first
// read runs beside the startup jobs and the first visitors.
func (f *healthFitter) each(n int, do func(int)) {
	var wg sync.WaitGroup
	next := make(chan int)
	for range max(1, runtime.GOMAXPROCS(0)/2) {
		wg.Go(func() {
			for i := range next {
				do(i)
			}
		})
	}
	for i := range n {
		next <- i
	}
	close(next)
	wg.Wait()
}

// read adds rows, sorted by template and hour, to each template's fit.
func (f *healthFitter) read(rows []fitRow, checkFrom time.Time) {
	if f.templates == nil {
		f.templates = map[string]*fitTemplate{}
	}
	type job struct {
		t    *fitTemplate
		rows []fitRow
	}
	var jobs []job
	for start := 0; start < len(rows); {
		end := start
		for end < len(rows) && rows[end].TemplateID == rows[start].TemplateID {
			if rows[end].SampledAt.After(f.last) {
				f.last = rows[end].SampledAt
			}
			end++
		}
		id := rows[start].TemplateID
		if f.templates[id] == nil {
			f.templates[id] = &fitTemplate{main: scorefit.New(rows[end-1].Services, 1), check: scorefit.New(rows[end-1].Services, 2)}
		}
		jobs = append(jobs, job{f.templates[id], rows[start:end]})
		start = end
	}
	f.each(len(jobs), func(i int) {
		for _, r := range jobs[i].rows {
			jobs[i].t.read(r, r.SampledAt.After(checkFrom))
		}
	})
}

// build works out the response from what has been read.
func (f *healthFitter) build() {
	ids := make([]string, 0, len(f.templates))
	for id := range f.templates {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	fits := make([]*templateFit, len(ids))
	f.each(len(ids), func(i int) { fits[i] = f.templates[ids[i]].fit(ids[i], f.last) })
	f.resp = healthFitResponse{SampledAt: f.last, Floor: healthFloor, Templates: []templateFit{}}
	for _, t := range fits {
		if t != nil {
			f.resp.Templates = append(f.resp.Templates, *t)
		}
	}
}

func tenth(v float64) float64 { return math.Round(v*10) / 10 }

func fitHours(t time.Time) float64 { return float64(t.UnixMilli()) / 3_600_000 }
func fitTime(h float64) time.Time {
	return time.UnixMilli(int64(math.Round(h * 3_600_000))).UTC().Truncate(time.Second)
}

func (t *fitTemplate) read(r fitRow, check bool) {
	if t.started {
		for range r.Projects - t.projects {
			t.arrivals = append(t.arrivals, r.SampledAt)
		}
	}
	t.started, t.projects, t.health = true, r.Projects, r.Health
	s := scorefit.Sample{T: fitHours(r.SampledAt), Projects: r.Projects, Health: r.Health, Deploys: r.Deploys}
	t.main.Add(s)
	if check {
		t.check.Add(s)
	}
}

// fit is a template's reading, or nil when it has no score or its last
// readings fit no history: nothing is better than a wrong count.
func (t *fitTemplate) fit(id string, now time.Time) *templateFit {
	if t.health == nil {
		return nil
	}
	best, second := t.main.Best(), t.check.Best()
	fits := func(f *scorefit.Fit) bool {
		n, down, _ := f.Counted()
		return n > 0 && math.Abs(100*float64(n-down)/float64(n)-*t.health) <= 1
	}
	if !fits(best) {
		best, second = second, best
	}
	if !fits(best) {
		return nil
	}
	n, down, certain := best.Counted()
	if a, b, _ := second.Counted(); a != n || b != down {
		certain /= 2
	}
	recent := 0
	for _, a := range t.arrivals {
		if a.After(now.Add(-fitPace)) {
			recent++
		}
	}
	perDay := float64(recent) / fitPace.Hours() * 24
	out := &templateFit{TemplateID: id, Counted: n, Down: down, Certain: certain, PerDay: perDay, FailRate: best.FailRate(), Deploys: []fitDeploy{}, Moves: []fitMove{}}
	// The count is of projects that come close together; on a slow template
	// the healthy ones would expire while waiting, which Days says.
	pace := max(1, perDay)
	need := func(target float64, chance bool) *fitNeed {
		if *t.health >= target {
			return nil
		}
		at := best.Needs(target, pace)
		fn := &fitNeed{Projects: at.Projects, Low: at.ProjectsLow, High: at.ProjectsHigh}
		if fits(second) {
			also := second.Needs(target, pace)
			fn.Low, fn.High = min(fn.Low, also.ProjectsLow), max(fn.High, also.ProjectsHigh)
		}
		if d := best.Needs(target, perDay).Days; d <= fitFar {
			fn.Days = &d
		}
		if chance {
			c := best.Chance(target, pace, at.Projects)
			fn.Chance = &c
		}
		return fn
	}
	out.ToFloor = need(healthFloor, true)
	out.ToFull = need(100, perDay*scoreWindowHours/24*float64(best.Services()) >= scorefit.Cap)
	for _, s := range best.Slots() {
		out.Deploys = append(out.Deploys, fitDeploy{MadeAt: fitTime(s.Born), Down: s.Down, Project: s.Project})
	}
	for _, m := range best.Moves {
		at := fitTime(m.T)
		if at.Before(now.Add(-fitMoves)) || len(m.Causes) == 0 {
			continue
		}
		c := m.Causes[0]
		fm := fitMove{At: at, From: m.From, To: m.To, Cause: causeNames[c.Cause], Chance: c.Chance}
		if c.Cause != scorefit.None && c.Cause != scorefit.Several && c.BornChance > 0.5 {
			made := fitTime(c.Born)
			fm.MadeAt = &made
		}
		out.Moves = append(out.Moves, fm)
	}
	if down > 0 {
		var arrive []float64
		for k := 0; k <= fitPath; k++ {
			at := float64(k) * 24 / pace
			if k > 0 {
				arrive = append(arrive, at)
			}
			out.Path = append(out.Path, tenth(best.Expect(arrive, at, 0)))
			out.PathFails = append(out.PathFails, tenth(best.Expect(arrive, at, out.FailRate)))
		}
	}
	return out
}

func handleHealthFit(db *gorm.DB, f *healthFitter) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		resp, err := f.healthFit(r.Context(), db)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, resp)
	}
}

// warm does the first read at startup, so the first visitor doesn't wait.
func (f *healthFitter) warm(db *gorm.DB) {
	start := time.Now()
	if _, err := f.healthFit(context.Background(), db); err != nil {
		log.Printf("health fit: %v", err)
		return
	}
	log.Printf("health fit: read in %s", time.Since(start).Round(time.Millisecond))
}
