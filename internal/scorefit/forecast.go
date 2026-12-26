package scorefit

import (
	"math"
	"math/rand/v2"
	"slices"
	"sort"
)

// maxHours is how far ahead a forecast looks.
const maxHours = 180 * 24

// settle is the hours after a deploy is made in which it going down reads as
// the new deploy failing.
const settle = 6

// weights are the histories' shares, summing to 1.
func (f *Fit) weights() []float64 {
	w := make([]float64, len(f.hs))
	sum := 0.0
	for i, h := range f.hs {
		w[i] = math.Exp(h.lw)
		sum += w[i]
	}
	for i := range w {
		w[i] /= sum
	}
	return w
}

// ahead is the score hours from now once new deploys arrive at the given hours
// from now, a share fail of them down, with every other one staying as it is.
func (h history) ahead(now float32, arrive []float64, services int, hours, fail, stay float64) (up, n float64) {
	slots := 0.0
	// Healthy deploys past Window count by the share that a redeploy renews.
	add := func(good, bad float64, aged bool) {
		if aged {
			good *= stay
		}
		if slots+good+bad > Cap {
			k := (Cap - slots) / (good + bad)
			good, bad = good*k, bad*k
		}
		slots += good + bad
		up, n = up+good, n+good+bad
	}
	for i := len(arrive) - 1; i >= 0 && slots < Cap; i-- {
		if arrive[i] <= hours {
			s := float64(services)
			add(s*(1-fail), s*fail, hours-arrive[i] > Window)
		}
	}
	for i := len(h.q) - 1; i >= 0 && slots < Cap; i-- {
		d := h.q[i]
		switch {
		case d.down:
			add(0, 1, false)
		default:
			add(1, 0, float64(now-d.born)+hours > Window)
		}
	}
	return
}

// stays is the share of healthy deploys that outlive Window.
func (f *Fit) stays(h history) float64 {
	if !f.expire {
		return 1
	}
	return 1 - h.leaves()
}

// Expect is the likeliest score hours from now if projects arrive at these
// hours and come up healthy; -1 when nothing would count.
func (f *Fit) Expect(arrive []float64, hours, fail float64) float64 {
	sum, w := 0.0, 0.0
	for i, p := range f.weights() {
		if up, n := f.hs[i].ahead(f.now, arrive, f.services, hours, fail, f.stays(f.hs[i])); n > 0 {
			sum += p * 100 * up / n
			w += p
		}
	}
	if w == 0 {
		return -1
	}
	return sum / w
}

// Need is how many new healthy projects a target takes, and how many days at
// the pace they come: the likeliest figure with the range 8 in 10 histories
// fall in. Projects is 0 when waiting is enough: the failing deploys leave the
// score by age first.
type Need struct {
	Projects, ProjectsLow, ProjectsHigh int
	Days, DaysLow, DaysHigh             float64
}

// Needs forecasts reaching at least target with perDay new projects a day.
func (f *Fit) Needs(target, perDay float64) Need {
	type res struct {
		x int
		d float64
		w float64
	}
	var rs []res
	ws := f.weights()
	for i, h := range f.hs {
		// Everything counted now is gone after the window, so it ends there.
		var arrive []float64
		next := math.Inf(1)
		if perDay > 0 {
			next = 24 / perDay
		}
		r := res{0, maxHours / 24, ws[i]}
		for hours := 0.0; hours <= maxHours; hours += 3 {
			for next <= hours {
				arrive = append(arrive, next)
				next += 24 / perDay
			}
			up, n := h.ahead(f.now, arrive, f.services, hours, 0, f.stays(h))
			if reached(up, n, target) {
				r.d = hours / 24
				break
			}
		}
		r.x = len(arrive)
		rs = append(rs, r)
	}
	q := func(less func(a, b res) bool, p float64) res {
		sort.SliceStable(rs, func(i, j int) bool { return less(rs[i], rs[j]) })
		c := 0.0
		for _, r := range rs {
			if c += r.w; c >= p {
				return r
			}
		}
		return rs[len(rs)-1]
	}
	byX := func(a, b res) bool { return a.x < b.x }
	byD := func(a, b res) bool { return a.d < b.d }
	return Need{
		Projects: q(byX, .5).x, ProjectsLow: q(byX, .1).x, ProjectsHigh: q(byX, .9).x,
		Days: q(byD, .5).d, DaysLow: q(byD, .1).d, DaysHigh: q(byD, .9).d,
	}
}

// FailRate is the share of this template's counted deploys that are down,
// pulled toward the 8% a template with few of them would expect.
func (f *Fit) FailRate() float64 {
	down, n := 0.0, 0.0
	ws := f.weights()
	for i, h := range f.hs {
		up, c := score(h.q)
		down += ws[i] * float64(c-up)
		n += ws[i] * float64(c)
	}
	return (down + 0.8) / (n + 10)
}

// Chance is how likely the score is to reach target by the time this many new
// projects have arrived, when they fail at the template's own FailRate.
func (f *Fit) Chance(target, perDay float64, projects int) float64 {
	const runs = 400
	if projects == 0 || perDay <= 0 {
		return 0
	}
	fail := f.FailRate()
	ws := f.weights()
	rng := rand.New(rand.NewPCG(1, 2))
	hit := 0
	for range runs {
		r, i := rng.Float64(), 0
		for ; i < len(ws)-1; i++ {
			if r -= ws[i]; r <= 0 {
				break
			}
		}
		h := f.hs[i]
		stay := f.stays(h)
		q := make([]deploy, len(h.q), len(h.q)+projects*f.services)
		copy(q, h.q)
		for k := 1; k <= projects; k++ {
			at := f.now + float32(24*float64(k)/perDay)
			down := rng.Float64() < fail
			for range f.services {
				q = append(q, deploy{born: at, down: down})
			}
			up, n := 0.0, 0.0
			for j := len(q) - 1; j >= 0 && n < Cap; j-- {
				switch {
				case q[j].down:
					n++
				case at-q[j].born > Window:
					up, n = up+stay, n+stay
				default:
					up, n = up+1, n+1
				}
			}
			if reached(up, n, target) {
				hit++
				break
			}
		}
	}
	return float64(hit) / runs
}

func reached(up, n, target float64) bool {
	if target >= 100 {
		return n > 0 && up > n-.01
	}
	return n > 0 && 100*up/n >= target-0.5
}

// Move is one change in the score and what most likely caused it.
type Move struct {
	T        float64
	From, To float64
	Causes   []Blame // likeliest first
}

// Blame is one possible cause, when the deploy it hit was made (the sample
// clock, 0 when unclear), and how likely each is.
type Blame struct {
	Cause      Cause
	Chance     float64
	Born       float64
	BornChance float64
}

func (f *Fit) move(t, from, to float64) Move {
	total := map[Cause]float64{}
	born := map[Cause]map[float32]float64{}
	ws := f.weights()
	for i, h := range f.hs {
		why := h.why
		if why == WentDown && f.now-h.whose <= settle {
			why = ArrivedBad // the score caught up an hour or a few late
			if !slices.ContainsFunc(h.q, func(d deploy) bool { return d.project && d.born == h.whose }) {
				why = Redeployed
			}
		}
		total[why] += ws[i]
		if born[why] == nil {
			born[why] = map[float32]float64{}
		}
		born[why][h.whose] += ws[i]
	}
	m := Move{T: t, From: from, To: to}
	for c, w := range total {
		b := Blame{Cause: c, Chance: w}
		var at float32
		for k, v := range born[c] {
			if v > b.BornChance || v == b.BornChance && k > at {
				b.BornChance, at = v, k
			}
		}
		b.Born, b.BornChance = f.t0+float64(at), b.BornChance/w
		m.Causes = append(m.Causes, b)
	}
	sort.Slice(m.Causes, func(i, j int) bool {
		a, b := m.Causes[i], m.Causes[j]
		return a.Chance > b.Chance || a.Chance == b.Chance && a.Cause < b.Cause
	})
	return m
}

// Counted is how many deploys the score counts and how many of those are down:
// the likeliest pair, and how likely.
func (f *Fit) Counted() (n, down int, chance float64) {
	sum := map[[2]int]float64{}
	ws := f.weights()
	for i, h := range f.hs {
		up, c := score(h.q)
		sum[[2]int{c, c - up}] += ws[i]
	}
	for k, v := range sum {
		if v > chance || v == chance && k[0] < n {
			n, down, chance = k[0], k[1], v
		}
	}
	return
}

// Slot is one place in the score, the newest first.
type Slot struct {
	Born    float64 // when its deploy was made, likeliest
	Down    float64 // chance that it is down
	Project bool    // came with a new project rather than a redeploy
}

// Slots lists the counted deploys, newest first, over the histories that agree
// with Counted.
func (f *Fit) Slots() []Slot {
	n, down, _ := f.Counted()
	out := make([]Slot, n)
	born := make([]map[deploy]float64, n)
	sum := 0.0
	ws := f.weights()
	for i, h := range f.hs {
		up, c := score(h.q)
		if c != n || c-up != down {
			continue
		}
		sum += ws[i]
		for k := range n {
			d := h.q[len(h.q)-1-k]
			if d.down {
				out[k].Down += ws[i]
			}
			if born[k] == nil {
				born[k] = map[deploy]float64{}
			}
			born[k][deploy{born: d.born, project: d.project}] += ws[i]
		}
	}
	for k := range out {
		out[k].Down /= sum
		best, at := 0.0, deploy{}
		for d, w := range born[k] {
			if w > best || w == best && d.born > at.born {
				best, at = w, d
			}
		}
		out[k].Born, out[k].Project = f.t0+float64(at.born), at.project
	}
	return out
}

// Services is how many deploys a new project adds.
func (f *Fit) Services() int { return f.services }
