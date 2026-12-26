package scorefit

import (
	"math"
	"testing"
)

type step struct {
	hours    float64 // since the last one
	projects int64   // new ones
	health   float64 // -1: unscored
}

func read(services int, steps ...step) *Fit {
	t := New(services, 1)
	at, projects := 0.0, int64(10)
	t.Add(Sample{T: 0, Projects: projects})
	for _, s := range steps {
		// Hourly samples between, as Railway's are.
		for h := 1.0; h < s.hours; h++ {
			t.Add(Sample{T: at + h, Projects: projects, Health: t.renew.lastHealth()})
		}
		at += s.hours
		projects += s.projects
		sample := Sample{T: at, Projects: projects}
		if s.health >= 0 {
			sample.Health = &s.health
		}
		t.Add(sample)
	}
	return t.Best()
}

func (f *Fit) lastHealth() *float64 {
	if f.last < 0 {
		return nil
	}
	v := f.last
	return &v
}

func repeat(n int, s step) (out []step) {
	for range n {
		out = append(out, s)
	}
	return
}

// The 25th newer project pushes a failing deploy out, so five in, 20 to go.
func TestFailingDeployIsPushedOutByNewerOnes(t *testing.T) {
	steps := repeat(30, step{10, 1, 100})
	steps = append(steps, step{10, 1, 96})
	steps = append(steps, repeat(5, step{10, 1, 96})...)
	f := read(1, steps...)
	if n, down, _ := f.Counted(); n != 25 || down != 1 {
		t.Fatalf("counted %d, %d down", n, down)
	}
	if s := f.Slots(); s[5].Down < 0.8 || !s[5].Project {
		t.Errorf("slots = %+v, want the sixth newest down", s[:8])
	}
	if need := f.Needs(100, 2.4); need.Projects != 20 {
		t.Errorf("need %+v, want 20 projects", need)
	}
	if need := f.Needs(75, 2.4); need.Projects != 0 {
		t.Errorf("need %+v for 75 at 96", need)
	}
	m := f.Moves[len(f.Moves)-1]
	if m.Causes[0].Cause != ArrivedBad || m.Causes[0].Chance < 0.8 {
		t.Errorf("last move %+v, want the new project failing", m)
	}
}

// Orca, December: one failing deploy while healthy ones came in, redeploys
// among them, read 86, 88, 89, 90, 91.
func TestScoreGivesTheCount(t *testing.T) {
	f := read(1, append(append(repeat(5, step{20, 1, 100}), step{20, 1, 83}),
		step{20, 1, 86}, step{20, 1, 88}, step{20, 0, 89}, step{20, 0, 90}, step{20, 1, 91})...)
	if n, down, sure := f.Counted(); n != 11 || down != 1 || sure < 0.9 {
		t.Fatalf("counted %d, %d down (%.2f), want 11 and 1", n, down, sure)
	}
}

// Alpine KDE, November: the healthy ones left at 31 days one by one, the
// failing one stayed.
func TestHealthyDeploysExpireAndFailingOnesStay(t *testing.T) {
	steps := append(repeat(1, step{1, 1, 0}), step{24, 1, 50}, step{24, 1, 67}, step{24, 1, 75}, step{24, 1, 80})
	// The first healthy one turns 31 days old 744 hours after hour 25.
	steps = append(steps, step{745 - 72, 0, 75}, step{24, 0, 67}, step{24, 0, 50}, step{24, 0, 0})
	f := read(1, steps...)
	if n, down, _ := f.Counted(); n != 1 || down != 1 {
		t.Fatalf("counted %d, %d down, want the failing one alone", n, down)
	}
	if !f.expire {
		t.Error("read as healthy deploys that never expire")
	}
	if c := f.Moves[len(f.Moves)-1].Causes[0]; c.Cause != Expired {
		t.Errorf("last fall %+v, want a healthy deploy expiring", c)
	}
	// Three of four up is 75.
	if need := f.Needs(75, 1); need.Projects != 3 {
		t.Errorf("need %+v, want 3", need)
	}
	if need := f.Needs(100, 1); need.Projects != 25 {
		t.Errorf("need %+v, want 25", need)
	}
}

// Each service of a project counts: one of four down in one of three projects
// is 11 of 12.
func TestServicesCountOneByOne(t *testing.T) {
	f := read(4, step{5, 1, 100}, step{30, 1, 100}, step{30, 1, 92})
	if n, down, _ := f.Counted(); n != 12 || down != 1 {
		t.Fatalf("counted %d, %d down, want 12 and 1", n, down)
	}
	if need := f.Needs(100, 1); need.Projects < 6 || need.Projects > 7 {
		t.Errorf("need %+v, want about 25 services' worth", need)
	}
}

func TestExpectAndChance(t *testing.T) {
	steps := repeat(30, step{10, 1, 100})
	steps = append(steps, step{10, 1, 96}, step{10, 1, 92})
	f := read(1, steps...)
	if now := f.Expect(nil, 0, 0); math.Abs(now-92) > 0.5 {
		t.Errorf("now reads %.1f", now)
	}
	arrive := make([]float64, 25)
	for i := range arrive {
		arrive[i] = float64(i+1) * 10
	}
	if v := f.Expect(arrive, 250, 0); v < 99.9 {
		t.Errorf("after 25 healthy ones %.1f", v)
	}
	c := f.Chance(100, 2.4, 25)
	if c <= 0.02 || c > 0.4 {
		t.Errorf("chance %.2f at a %.0f%% failure rate", c, 100*f.FailRate())
	}
	if again := f.Chance(100, 2.4, 25); again != c {
		t.Error("the same question gave two answers")
	}
}

// A redeploy that failed is a likely reading of a fall with no new project,
// until Railway's count of deployments shows there was none.
func TestCountOfDeploymentsRulesOutARedeploy(t *testing.T) {
	redeployed := func(known bool) (sum float64) {
		f := New(1, 1)
		var n int64
		for h := 0; h < 400; h++ {
			if h%12 == 0 && h < 336 {
				n++
			}
			health, deploys := 100.0, n
			if h >= 340 {
				health = 96
			}
			s := Sample{T: float64(h), Projects: n, Health: &health}
			if known {
				s.Deploys = &deploys
			}
			f.Add(s)
		}
		for _, h := range f.Best().hs {
			for _, d := range h.q {
				if d.down && !d.project {
					sum += math.Exp(h.lw)
				}
			}
		}
		return sum
	}
	without, with := redeployed(false), redeployed(true)
	if without < 0.1 || with > without/3 {
		t.Errorf("a failed redeploy at %.2f without the count, %.2f with it", without, with)
	}
}

// Four projects in one hour and three deploys fewer up: the new ones, not ones
// already counted.
func TestBurstOfNewProjectsFails(t *testing.T) {
	f := read(1, append(repeat(30, step{10, 1, 100}), step{10, 4, 88})...)
	c := f.Moves[len(f.Moves)-1].Causes[0]
	if c.Cause != ArrivedBad || c.Chance < 0.6 {
		t.Errorf("burst read as %+v", c)
	}
}

// A project Railway takes out of its count and puts back isn't an arrival.
func TestReturningProjectIsNotNew(t *testing.T) {
	f := read(1, step{5, 1, 100}, step{5, 1, 100}, step{5, 1, 67}, step{5, -1, 67}, step{5, 1, 67})
	if n, _, _ := f.Counted(); n != 3 {
		t.Fatalf("counted %d, want 3", n)
	}
}
