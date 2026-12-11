package main

import (
	"context"
	"net/http"
	"sort"
	"time"

	"gorm.io/gorm"
)

// A recovery is a template that fell under 100 and came back to exactly 100,
// read from the hourly snapshots across their whole history. Health scores the
// deploys made in the last 31 days, the latest 25 at most, so a way back to
// 100 says what cleared the failures: a fix or upgrade, new deploys replacing
// the failing ones, or with no new deploys at all the failing ones coming
// back, being deleted or turning 31 days old. The Health page lists them so
// what worked on one template can be tried on another.

// A dip counts when it went at least this low (two of 25 deploys down); a
// single deploy's flap in and out of 96 is noise.
const recoveryDepth = 92.0

// A return to 100 counts when it held this long, or holds still.
const recoveryHold = 6 * time.Hour

// And when the dip lasted this long: a few hours under 100 and back is one
// instance flapping, not failures something had to clear.
const recoveryDip = 6 * time.Hour

// Health is a live score, so a deploy that cleared the failures comes within
// hours of the return: a push counts as taken only when the deploy count
// rose from this long before the return (or the push, if later) ...
const deployNear = 6 * time.Hour

// ... to this long after it: Railway reports the count in a daily batch, so a
// deploy just before the return shows up to a day later.
const deployLag = 26 * time.Hour

// healthPoint is one hourly reading.
type healthPoint struct {
	TemplateID     string
	SampledAt      time.Time
	Health         float64
	Projects       int64
	ActiveProjects int64
	// Deployments is Railway's running total of deploys; nil on snapshots
	// taken before it was collected.
	Deployments *int64
}

type Recovery struct {
	TemplateID string `json:"templateId"`
	Name       string `json:"name"`
	// FellAt is the first reading under 100; FellBeforeRecords marks a dip
	// already under way when the snapshots begin.
	FellAt            time.Time `json:"fellAt"`
	FellBeforeRecords bool      `json:"fellBeforeRecords"`
	Low               float64   `json:"low"`
	LowAt             time.Time `json:"lowAt"`
	RecoveredAt       time.Time `json:"recoveredAt"`
	// HeldUntil is the first reading under 100 after the return; nil while
	// the template is still at 100.
	HeldUntil *time.Time `json:"heldUntil"`
	// NewProjects counts projects created from the low to the return: about
	// 25 means new deploys replaced the failing ones, none means the failing
	// ones came back, were deleted or turned 31 days old and left the score.
	NewProjects int64 `json:"newProjects"`
	// ActiveProjects is how many projects ran it at the return. With one or
	// two, the score is a few people's services and the way back is mostly
	// what they did, so it says little about what fixes a template.
	ActiveProjects int64 `json:"activeProjects"`
	// FixedOn and UpgradedOn are the template's recorded fix and upgrade
	// days, when they fall between the day before the dip and the return.
	// A push is only credited when it was taken: FixTaken and UpgradeTaken
	// say the deploy count rose close to the return and after the push (see
	// pushTaken). A push nobody deployed can't have cleared anything,
	// whatever its timing.
	FixedOn      string   `json:"fixedOn,omitempty"`
	FixTaken     bool     `json:"fixTaken"`
	UpgradedOn   string   `json:"upgradedOn,omitempty"`
	UpgradeTaken bool     `json:"upgradeTaken"`
	HealthNow    *float64 `json:"healthNow"`

	lowProjects int64 // projects at the low, to count new ones at the return
}

// findRecoveries walks each template's readings in time order. Points must be
// sorted by template, then time.
func findRecoveries(points []healthPoint) []Recovery {
	var out []Recovery
	for start := 0; start < len(points); {
		end := start
		for end < len(points) && points[end].TemplateID == points[start].TemplateID {
			end++
		}
		out = append(out, templateRecoveries(points[start:end])...)
		start = end
	}
	return out
}

// templateRecoveries walks one template's readings. A dip counts when it
// reached recoveryDepth and lasted recoveryDip; a return to 100 that falls
// back under within recoveryHold is a blip inside the dip. Once a counted
// return holds, only the next dip that counts ends it: a flap too shallow or
// too short to be a dip of its own doesn't, as it doesn't make a row either.
func templateRecoveries(ps []healthPoint) []Recovery {
	var out []Recovery
	var dip *Recovery     // the stretch under 100 in progress
	var pending *Recovery // the latest return to 100, until a counted dip ends it
	counts := func(r *Recovery, until time.Time) bool {
		return r.Low <= recoveryDepth && until.Sub(r.FellAt) >= recoveryDip
	}
	for i, p := range ps {
		if p.Health >= 99.95 {
			if dip == nil {
				continue
			}
			if pending != nil {
				if !counts(dip, p.SampledAt) {
					dip = nil // a flap while it held: the hold goes on
					continue
				}
				if counts(pending, pending.RecoveredAt) {
					t := dip.FellAt
					pending.HeldUntil = &t
					out = append(out, *pending)
				}
			}
			dip.RecoveredAt = p.SampledAt
			dip.NewProjects = max(0, p.Projects-dip.lowProjects)
			dip.ActiveProjects = p.ActiveProjects
			pending, dip = dip, nil
			continue
		}
		if dip == nil && pending != nil {
			switch {
			case p.SampledAt.Sub(pending.RecoveredAt) < recoveryHold:
				// A blip of 100 in a flapping score: the dip goes on.
				pending.RecoveredAt, pending.NewProjects, pending.ActiveProjects = time.Time{}, 0, 0
				dip, pending = pending, nil
			case !counts(pending, pending.RecoveredAt):
				pending = nil // its dip didn't count, so there is no hold to keep
			}
		}
		if dip == nil {
			dip = &Recovery{TemplateID: p.TemplateID, FellAt: p.SampledAt, FellBeforeRecords: i == 0, Low: p.Health, LowAt: p.SampledAt, lowProjects: p.Projects}
		} else if p.Health < dip.Low {
			dip.Low, dip.LowAt, dip.lowProjects = p.Health, p.SampledAt, p.Projects
		}
	}
	if pending != nil && counts(pending, pending.RecoveredAt) {
		// A dip under way ends the hold once it counts so far; a shorter one
		// may yet be a flap.
		if dip != nil && counts(dip, ps[len(ps)-1].SampledAt) {
			t := dip.FellAt
			pending.HeldUntil = &t
		}
		out = append(out, *pending)
	}
	return out
}

func handleRecoveries(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		recs, err := loadRecoveries(r.Context(), db)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"recoveries": recs, "depth": recoveryDepth, "holdHours": recoveryHold.Hours(), "dipHours": recoveryDip.Hours()})
	}
}

func loadRecoveries(ctx context.Context, db *gorm.DB) ([]Recovery, error) {
	var points []healthPoint
	if err := db.WithContext(ctx).Raw(`
		SELECT template_id, sampled_at, template_health AS health, projects, active_projects, total_deployments AS deployments
		FROM template_snapshots
		WHERE status = 'PUBLISHED' AND template_health IS NOT NULL
		ORDER BY template_id, sampled_at`).Scan(&points).Error; err != nil {
		return nil, err
	}
	recs := findRecoveries(points)
	series := map[string][]healthPoint{}
	for start := 0; start < len(points); {
		end := start
		for end < len(points) && points[end].TemplateID == points[start].TemplateID {
			end++
		}
		series[points[start].TemplateID] = points[start:end]
		start = end
	}

	var latest []struct {
		TemplateID     string
		Name           string
		TemplateHealth *float64
	}
	if err := db.WithContext(ctx).Raw(`
		SELECT template_id, name, template_health FROM template_snapshots
		WHERE sampled_at = (SELECT MAX(sampled_at) FROM template_snapshots)`).Scan(&latest).Error; err != nil {
		return nil, err
	}
	var fixes []TemplateFix
	if err := db.WithContext(ctx).Find(&fixes).Error; err != nil {
		return nil, err
	}
	var upgrades []TemplateUpgrade
	if err := db.WithContext(ctx).Find(&upgrades).Error; err != nil {
		return nil, err
	}
	names, health := map[string]string{}, map[string]*float64{}
	for _, l := range latest {
		names[l.TemplateID], health[l.TemplateID] = l.Name, l.TemplateHealth
	}
	fixed, upgraded := map[string]string{}, map[string]string{}
	fixedAt := map[string]time.Time{}
	for _, f := range fixes {
		fixed[f.TemplateID] = f.FixedOn
		if f.FixedAt != nil {
			fixedAt[f.TemplateID] = *f.FixedAt
		}
	}
	for _, u := range upgrades {
		upgraded[u.TemplateID] = u.UpgradedOn
	}
	// A recorded day counts from the day before the dip (a push that set it
	// off) to the day of the return.
	within := func(day string, rec Recovery) bool {
		return day != "" && day >= rec.FellAt.AddDate(0, 0, -1).Format(time.DateOnly) && day <= rec.RecoveredAt.Format(time.DateOnly)
	}
	kept := recs[:0]
	for _, rec := range recs {
		name, live := names[rec.TemplateID]
		if !live {
			continue // unpublished since
		}
		rec.Name, rec.HealthNow = name, health[rec.TemplateID]
		ps := series[rec.TemplateID]
		if day := fixed[rec.TemplateID]; within(day, rec) {
			at, ok := fixedAt[rec.TemplateID]
			if !ok {
				at, _ = time.Parse(time.DateOnly, day)
			}
			rec.FixedOn, rec.FixTaken = day, pushTaken(ps, at, rec.RecoveredAt)
		}
		if day := upgraded[rec.TemplateID]; within(day, rec) {
			at, _ := time.Parse(time.DateOnly, day)
			rec.UpgradedOn, rec.UpgradeTaken = day, pushTaken(ps, at, rec.RecoveredAt)
		}
		kept = append(kept, rec)
	}
	sort.Slice(kept, func(i, j int) bool { return kept[i].RecoveredAt.After(kept[j].RecoveredAt) })
	return kept, nil
}

// pushTaken says whether a deploy after the push came close to the return:
// the count rose from deployNear before the return (or the push, if later)
// to deployLag after it. A deploy weeks earlier that left health down did
// not clear it, and a push after the return can't have. Unknown counts
// credit nothing.
func pushTaken(ps []healthPoint, pushedAt, recoveredAt time.Time) bool {
	if pushedAt.After(recoveredAt) {
		return false
	}
	from := recoveredAt.Add(-deployNear)
	if pushedAt.After(from) {
		from = pushedAt
	}
	before, after := deploysAt(ps, from), deploysAt(ps, recoveredAt.Add(deployLag))
	return before != nil && after != nil && *after > *before
}

// deploysAt is the deploy count at the first reading at or after t, or the
// last reading when t is past them all.
func deploysAt(ps []healthPoint, t time.Time) *int64 {
	i := sort.Search(len(ps), func(i int) bool { return !ps[i].SampledAt.Before(t) })
	if i == len(ps) {
		i = len(ps) - 1
	}
	if i < 0 {
		return nil
	}
	return ps[i].Deployments
}
