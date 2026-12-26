// Package scorefit works out which deploys a template's health score is made
// of. Railway shows the score and the project count each hour, never a
// deploy's own state, but the score is a share of few deploys: up / counted,
// over the latest 25 deployments at most, less the healthy ones past 31 days
// (a failing one stays until it recovers, goes or is pushed out). A redeploy
// inside an existing project counts like a new one, and each service of a
// template counts on its own (measured 26 Dec: 86, 88, 89, 90, 91 on Orca is
// 6 of 7 up to 10 of 11 with the same one down). So each reading rules most
// histories out. Fit keeps the likeliest ones, each a full list of counted
// deploys with their ages and states.
package scorefit

import (
	"encoding/binary"
	"math"
	"math/rand/v2"
	"slices"
	"sort"
)

const (
	// Window is how many hours a deploy stays in the score, Cap how many of
	// the latest count.
	Window = 744
	Cap    = 25

	fade     = 0.85 // what a new project's outcome still weighs after the next one
	keep     = 40   // deploys remembered: past Cap, the ones that move back in when a newer one is deleted
	beam     = 120  // histories kept after each reading
	picks    = 8    // tries at which deploys a move of several at once hit
	young    = 48   // hours in which a deploy is likelier to go down
	flap     = 24   // hours in which a downed deploy is likelier to come back
	settled  = 30   // hours after which a redeploy shows in Railway's count of deployments
	unseen   = -2.0 // log weight of a redeploy that count doesn't show: it also falls when projects are deleted
	dipHours = 48   // hours in which a project taken out of Railway's count can return to it
)

// Sample is one hourly reading.
type Sample struct {
	T        float64 // hours, any epoch
	Projects int64
	Health   *float64
	// Deploys is Railway's count of every deployment so far, redeploys
	// included. It is updated about once a day. Nil when it isn't known.
	Deploys *int64
}

// deploy is one counted deployment.
type deploy struct {
	born    float32 // hours since the fit's first sample
	downAt  float32
	down    bool
	project bool // came with a new project, so its hour is known
}

type history struct {
	q  []deploy // oldest first
	lw float64
	// left and stayed count the healthy deploys that reached Window: gone from
	// the score, or still in it because a redeploy since had renewed them.
	left, stayed float32
	// bad and good weigh the new projects that came up down or healthy, the
	// latest most: failures come in runs, a broken image or one person trying
	// four times.
	bad, good float32
	// why and whose are the latest reading's cause in this history: the last
	// thing that happened, and when the deploy it happened to was made.
	why   Cause
	whose float32
	// redone counts the redeploys supposed since the count of deployments was
	// last held against them.
	redone int
}

// Cause is what happened to a counted deploy.
type Cause uint8

const (
	None       Cause = iota
	ArrivedBad       // a new project's deploy came up down
	ArrivedOK        // a new project's deploy came up healthy, for one that left
	WentDown         // a deploy already counted went down
	CameBack         // a failing one came back up
	Expired          // a healthy one turned 31 days old
	Removed          // one was deleted or fell asleep
	Redeployed       // a redeploy inside an existing project
	Several          // more than one of these in the same hour
)

func (h *history) note(c Cause, born float32) { h.why, h.whose = c, born }

// leaves is how likely a healthy deploy reaching Window is to leave.
func (h history) leaves() float64 {
	return float64(h.left+2) / float64(h.left+h.stayed+3)
}

// Fit is the set of histories that explain the readings so far.
type Fit struct {
	hs        []history
	t0        float64
	now, prev float32
	// logL is how well the readings fit, for choosing between the two rules.
	logL     float64
	services int
	expire   bool // healthy deploys leave at Window
	projects int64
	started  bool
	// deploys and born are Railway's counts when they were last compared.
	deploys, born int64
	counted       bool
	countedAt     float32
	credit        int64
	creditAt      float32
	rng           *rand.Rand
	// Moves are the readings that changed the score, oldest first.
	Moves []Move
	// Missed counts readings no history could explain.
	Missed, Seen int
	last         float64
}

func newFit(services int, expire bool, seed uint64) *Fit {
	return &Fit{hs: []history{{}}, services: max(1, services), expire: expire, rng: rand.New(rand.NewPCG(seed, 2)), last: -1}
}

// Tracker follows one template's readings as they come. On some templates the
// healthy deploys leave the score at 31 days, on others next to none do (their
// owners redeploy, which renews them), so both rules are followed.
type Tracker struct{ expire, renew *Fit }

// New starts an empty tracker for a template with this many services. The seed
// sets which of several equal deploys a move is tried on first: two trackers
// that agree on different seeds don't owe their answer to luck.
func New(services int, seed uint64) *Tracker {
	return &Tracker{newFit(services, true, seed), newFit(services, false, seed)}
}

// Add reads the next sample; samples go oldest first.
func (t *Tracker) Add(s Sample) {
	t.expire.Add(s)
	t.renew.Add(s)
}

// Best is the fit under the rule that explains the readings better.
func (t *Tracker) Best() *Fit {
	if t.renew.logL > t.expire.logL {
		return t.renew
	}
	return t.expire
}

func score(q []deploy) (up, n int) {
	slots := 0
	for i := len(q) - 1; i >= 0 && slots < Cap; i-- {
		slots++
		n++
		if !q[i].down {
			up++
		}
	}
	return
}

func pct(up, n int) int {
	if n == 0 {
		return -1
	}
	return int(100*float64(up)/float64(n) + 0.5)
}

// Add reads the next sample.
func (f *Fit) Add(s Sample) {
	if !f.started {
		f.started, f.t0, f.projects = true, s.T, s.Projects
	}
	f.now = float32(s.T - f.t0)
	born := s.Projects - f.projects
	f.projects = s.Projects
	if born < 0 {
		f.credit, f.creditAt, born = f.credit-born, f.now, 0
	} else if born > 0 && f.credit > 0 && f.now-f.creditAt <= dipHours {
		back := min(born, f.credit)
		born, f.credit = born-back, f.credit-back
	} else if f.now-f.creditAt > dipHours {
		f.credit = 0
	}
	for i := range f.hs {
		f.hs[i].note(None, 0)
	}
	moved := born > 0
	f.born += born
	if s.Deploys != nil {
		f.recount(*s.Deploys)
	}
	if f.age() {
		moved = true
	}
	f.prev = f.now
	for n := int64(0); n < min(born, keep); n++ {
		f.arrive()
	}
	if s.Health == nil {
		if moved {
			f.trim()
		}
		return
	}
	if !moved && *s.Health == f.last {
		return
	}
	was := f.last
	f.last = *s.Health
	f.observe(int(math.Round(*s.Health)))
	if was >= 0 && was != f.last {
		f.Moves = append(f.Moves, f.move(s.T, was, f.last))
	}
}

// recount holds the redeploys each history supposes against Railway's count of
// deployments, when that count is updated or has stood still for long enough:
// what it rose by past the new projects' own is all there was room for.
func (f *Fit) recount(deploys int64) {
	if f.counted && deploys == f.deploys && f.now-f.countedAt < settled {
		return
	}
	if f.counted {
		room := int(max(0, deploys-f.deploys-int64(f.services)*f.born))
		for i := range f.hs {
			f.hs[i].lw += unseen * float64(max(0, f.hs[i].redone-room))
			f.hs[i].redone = 0
		}
		f.trim()
	}
	f.counted, f.countedAt, f.deploys, f.born = true, f.now, deploys, 0
}

// age retires the healthy deploys that reached Window since the last sample,
// keeping both outcomes for each: out, or renewed by a redeploy.
func (f *Fit) age() bool {
	if !f.expire {
		return false
	}
	moved := false
	for again := true; again; {
		again = false
		var out []history
		for _, h := range f.hs {
			j := slices.IndexFunc(h.q, func(d deploy) bool { return !d.down && f.now-d.born > Window })
			if j < 0 {
				out = append(out, h)
				continue
			}
			again, moved = true, true
			p := h.leaves()
			gone, kept := h, h
			gone.lw += math.Log(p)
			gone.left++
			gone.q = slices.Delete(slices.Clone(h.q), j, j+1)
			gone.note(Expired, h.q[j].born)
			kept.lw += math.Log(1 - p)
			kept.stayed++
			d := h.q[j]
			d.born, d.project = f.now-Window/2, false
			kept.q = slices.Delete(slices.Clone(h.q), j, j+1)
			k := len(kept.q)
			for k > 0 && kept.q[k-1].born > d.born {
				k--
			}
			kept.q = slices.Insert(kept.q, k, d)
			out = append(out, gone, kept)
		}
		f.hs = out
		if len(out) > 4*beam {
			f.trim()
		}
	}
	return moved
}

func (f *Fit) arrive() {
	var out []history
	for _, h := range f.hs {
		p := float64(h.bad+0.5) / float64(h.bad+h.good+5)
		for down := 0; down <= f.services; down++ {
			// All up, or one or every service down; the ones between are rare.
			w := 1 - p
			switch {
			case down == 0:
			case f.services == 1:
				w = p
			case down == 1:
				w = 0.55 * p
			case down == f.services:
				w = 0.35 * p
			default:
				w = 0.1 * p / float64(f.services-2)
			}
			q := make([]deploy, 0, len(h.q)+f.services)
			q = append(q, h.q...)
			for i := 0; i < f.services; i++ {
				q = append(q, deploy{born: f.now, downAt: f.now, down: i < down, project: true})
			}
			n := history{q: clip(q), lw: h.lw + math.Log(w), left: h.left, stayed: h.stayed, bad: fade * h.bad, good: fade * h.good, why: ArrivedOK, whose: f.now, redone: h.redone}
			if down > 0 {
				n.bad++
			} else {
				n.good++
			}
			if down > 0 || h.why == ArrivedBad {
				n.why = ArrivedBad
			}
			out = append(out, n)
		}
	}
	f.hs = out
	if len(out) > 6*beam {
		f.trim()
	}
}

func clip(q []deploy) []deploy {
	if len(q) > keep {
		return q[len(q)-keep:]
	}
	return q
}

// edit is a set of hidden events between two readings, by kind.
type edit struct{ fall, rise, dropUp, dropDown, addUp, addDown int }

var edits = func() []struct {
	e edit
	w float64
} {
	type row = struct {
		e edit
		w float64
	}
	cost := func(first, more float64) func(int) float64 {
		return func(k int) float64 {
			if k == 0 {
				return 0
			}
			return first + more*float64(k-1)
		}
	}
	// An hour with no new project has a fall in about 1 of 250 on a busy
	// template, against 1 new project in 20 that comes up down.
	fall, rise := cost(-5.5, -0.7), cost(-5.5, -0.7)
	dropUp, dropDown := cost(-6.5, -0.8), cost(-6, -0.8)
	addUp, addDown := cost(-4.5, -0.5), cost(-6.5, -0.8)
	var out []row
	add := func(e edit) {
		out = append(out, row{e, fall(e.fall) + rise(e.rise) + dropUp(e.dropUp) + dropDown(e.dropDown) + addUp(e.addUp) + addDown(e.addDown)})
	}
	for k := 1; k <= Cap; k++ {
		add(edit{fall: k})
		add(edit{rise: k})
		add(edit{dropUp: k})
		add(edit{dropDown: k})
		add(edit{addDown: k})
		for d := 0; d <= 3; d++ {
			add(edit{addUp: k, fall: d})
			if d > 0 {
				add(edit{addUp: k, addDown: d})
				add(edit{addUp: k, rise: d})
				add(edit{addUp: k, dropDown: d})
			}
		}
	}
	for a := 1; a <= 3; a++ {
		for b := 1; b <= 3; b++ {
			add(edit{fall: a, dropUp: b})
			add(edit{fall: a, dropDown: b})
			add(edit{rise: a, dropDown: b})
			add(edit{rise: a, dropUp: b})
			add(edit{fall: a, addDown: b})
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].w > out[j].w })
	return out
}()

func (e edit) kinds() (n int) {
	for _, k := range []int{e.fall, e.rise, e.dropUp, e.dropDown, e.addUp, e.addDown} {
		if k > 0 {
			n++
		}
	}
	return
}

// reaches says from the counts alone whether the edit can give the reading,
// which rules nearly all of them out before any deploy is picked.
func (e edit) reaches(up, n, known, want int) bool {
	return e.reach(up, n, known, want) || e.dropUp+e.dropDown > 0 && known > n && e.reach(up, n, n, want)
}

func (e edit) reach(up, n, known, want int) bool {
	if e.fall+e.dropUp > up || e.rise+e.dropDown > n-up {
		return false
	}
	drops := e.dropUp + e.dropDown
	n1 := n - drops
	lo := up - e.fall - e.dropUp + e.rise
	hi := lo
	if back := min(drops, known-n); back > 0 { // older ones move back in
		n1, hi = n1+back, hi+back
	}
	lo, hi, n1 = lo+e.addUp, hi+e.addUp, n1+e.addUp+e.addDown
	if over := n1 - Cap; over > 0 { // the oldest are pushed out
		lo, n1 = lo-over, Cap
	}
	for u := max(0, lo); u <= min(hi, n1); u++ {
		if pct(u, n1) == want {
			return true
		}
	}
	return false
}

func (f *Fit) observe(want int) {
	f.Seen++
	f.trim()
	top := f.hs[0].lw
	var out []history
	for _, h := range f.hs {
		up, n := score(h.q)
		if pct(up, n) == want {
			out = append(out, h)
			continue
		}
		if h.lw < top-8 {
			continue
		}
		found := 0
		best := 0.0
		for _, r := range edits {
			if found > 0 && r.w < best-3 {
				break
			}
			if !r.e.reaches(up, n, len(h.q), want) {
				continue
			}
			got := f.apply(h, r.e, r.w, want)
			if len(got) > 0 {
				if found == 0 {
					best = r.w
				}
				found++
				out = append(out, got...)
			}
		}
	}
	if len(out) == 0 {
		f.Missed++
		f.logL -= 15
		return
	}
	f.hs = out
	f.trim()
}

// apply tries an edit on the deploys it could have hit and keeps the ones that
// give the reading.
func (f *Fit) apply(h history, e edit, w float64, want int) []history {
	var ups, downs []int
	for i := max(0, len(h.q)-Cap); i < len(h.q); i++ {
		if h.q[i].down {
			downs = append(downs, i)
		} else {
			ups = append(ups, i)
		}
	}
	upW := func(i int) float64 {
		if f.now-h.q[i].born < young {
			return 3
		}
		return 1
	}
	downW := func(i int) float64 {
		if f.now-h.q[i].downAt < flap {
			return 5
		}
		return 1
	}
	fromUp, fromDown := e.fall+e.dropUp, e.rise+e.dropDown
	tries := 1
	single := fromUp+fromDown == 1
	switch {
	case single && fromUp == 1:
		tries = len(ups)
	case single:
		tries = len(downs)
	case fromUp+fromDown > 1 && (fromUp < len(ups) || fromDown < len(downs)):
		tries = picks
	}
	var out []history
	for t := 0; t < tries; t++ {
		var a, b []int
		lw := h.lw + w
		switch {
		case single && fromUp == 1:
			a = []int{ups[t]}
			lw += math.Log(upW(ups[t]) / total(ups, upW))
		case single:
			b = []int{downs[t]}
			lw += math.Log(downW(downs[t]) / total(downs, downW))
		default:
			a, b = f.pick(ups, fromUp, upW), f.pick(downs, fromDown, downW)
			lw -= math.Log(float64(tries))
		}
		bad := false
		q := slices.Clone(h.q)
		var gone []int
		for i, j := range a {
			if i < e.fall {
				q[j].down, q[j].downAt = true, f.now
			} else {
				gone = append(gone, j)
			}
		}
		for i, j := range b {
			if i < e.rise {
				if f.now-q[j].born > Window {
					bad = true
				}
				q[j].down = false
			} else {
				gone = append(gone, j)
			}
		}
		if len(gone) > 0 {
			slices.Sort(gone)
			for i := len(gone) - 1; i >= 0; i-- {
				q = slices.Delete(q, gone[i], gone[i]+1)
			}
		}
		for i := 0; i < e.addUp+e.addDown; i++ {
			d := deploy{born: f.now, downAt: f.now, down: i >= e.addUp}
			// One extra deploy is a redeploy this hour. Several are ones that
			// went uncounted while everything was up and nothing showed them.
			if e.addUp > 1 && i < e.addUp {
				d.born = f.now - float32(min(Window, float64(f.now))*f.rng.Float64())
			}
			q = append(q, d)
		}
		if e.addUp > 1 {
			slices.SortStableFunc(q, func(a, b deploy) int { return cmp(a.born, b.born) })
		}
		q = clip(q)
		// The ones pushed out long ago may be gone rather than waiting to
		// move back in.
		if stale := len(h.q) - Cap; !bad && len(gone) > 0 && stale > 0 && pct(score(q)) != want {
			q, lw = q[min(stale, len(q)):], lw-1
		}
		if !bad && pct(score(q)) == want {
			n := history{q: q, lw: lw, left: h.left, stayed: h.stayed, bad: h.bad, good: h.good, why: h.why, whose: h.whose, redone: h.redone + e.addDown}
			if e.addUp == 1 {
				n.redone++
			}
			switch {
			case h.why == ArrivedBad && e.fall+e.dropUp+e.addDown > 0:
				// A new project failed and more went with it: still its hour.
			case e.kinds() > 1:
				n.note(Several, 0)
			case e.fall > 0:
				n.note(WentDown, h.q[a[0]].born)
			case e.rise > 0:
				n.note(CameBack, h.q[b[0]].born)
			case e.dropUp+e.dropDown > 0:
				n.note(Removed, h.q[append(a, b...)[0]].born)
			case e.addDown > 0 || e.addUp == 1:
				n.note(Redeployed, f.now)
			}
			out = append(out, n)
		}
	}
	return out
}

func cmp(a, b float32) int {
	if a < b {
		return -1
	} else if a > b {
		return 1
	}
	return 0
}

func total(idx []int, w func(int) float64) (sum float64) {
	for _, i := range idx {
		sum += w(i)
	}
	return
}

// pick draws k of idx without putting any back, by weight.
func (f *Fit) pick(idx []int, k int, w func(int) float64) []int {
	left := slices.Clone(idx)
	var out []int
	for ; k > 0 && len(left) > 0; k-- {
		r := f.rng.Float64() * total(left, w)
		j := 0
		for ; j < len(left)-1; j++ {
			if r -= w(left[j]); r <= 0 {
				break
			}
		}
		out = append(out, left[j])
		left = slices.Delete(left, j, j+1)
	}
	return out
}

// trim merges histories that agree on every deploy and keeps the likeliest.
func (f *Fit) trim() {
	if len(f.hs) > 1 {
		seen := make(map[string]int, len(f.hs))
		out := f.hs[:0:0]
		buf := make([]byte, 0, keep*5)
		for _, h := range f.hs {
			buf = buf[:0]
			for _, d := range h.q {
				buf = binary.LittleEndian.AppendUint32(buf, math.Float32bits(d.born))
				b := byte(0)
				if d.down {
					b = 1
				}
				buf = append(buf, b)
			}
			if i, ok := seen[string(buf)]; ok {
				a, b := out[i].lw, h.lw
				if b > a {
					out[i].q = h.q
					a, b = b, a
				}
				out[i].lw = a + math.Log1p(math.Exp(b-a))
				continue
			}
			seen[string(buf)] = len(out)
			out = append(out, h)
		}
		f.hs = out
	}
	sort.SliceStable(f.hs, func(i, j int) bool { return f.hs[i].lw > f.hs[j].lw })
	if len(f.hs) > beam {
		f.hs = f.hs[:beam]
	}
	top, sum := f.hs[0].lw, 0.0
	for _, h := range f.hs {
		sum += math.Exp(h.lw - top)
	}
	sum = top + math.Log(sum)
	f.logL += sum
	for i := range f.hs {
		f.hs[i].lw -= sum
	}
}
