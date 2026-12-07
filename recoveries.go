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
// latest 25 deploys, so a way back to 100 says what cleared the failures: a
// fix or upgrade, new deploys replacing the failing ones, or failing
// instances going away with no new deploys at all. The Health page lists them
// so what worked on one template can be tried on another.

// A dip counts when it went at least this low (two of 25 deploys down); a
// single deploy's flap in and out of 96 is noise.
const recoveryDepth = 92.0

// A return to 100 counts when it held this long, or holds still.
const recoveryHold = 6 * time.Hour

// And when the dip lasted this long: a few hours under 100 and back is one
// instance flapping, not failures something had to clear.
const recoveryDip = 6 * time.Hour

// healthPoint is one hourly reading.
type healthPoint struct {
	TemplateID string
	SampledAt  time.Time
	Health     float64
	Projects   int64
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
	// 25 means new deploys replaced the failing ones, none means running
	// instances came back or went away by themselves.
	NewProjects int64 `json:"newProjects"`
	// FixedOn and UpgradedOn are the template's recorded fix and upgrade
	// days, when they fall between the day before the dip and the return.
	FixedOn    string   `json:"fixedOn,omitempty"`
	UpgradedOn string   `json:"upgradedOn,omitempty"`
	HealthNow  *float64 `json:"healthNow"`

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

func templateRecoveries(ps []healthPoint) []Recovery {
	var out []Recovery
	var dip *Recovery     // the stretch under 100 in progress
	var pending *Recovery // a return to 100 not yet judged: it must hold first
	counts := func(r *Recovery) bool {
		return r.Low <= recoveryDepth && r.RecoveredAt.Sub(r.FellAt) >= recoveryDip
	}
	for i, p := range ps {
		if p.Health >= 99.95 {
			if dip != nil {
				dip.RecoveredAt = p.SampledAt
				dip.NewProjects = max(0, p.Projects-dip.lowProjects)
				pending, dip = dip, nil
			}
			continue
		}
		if pending != nil {
			if p.SampledAt.Sub(pending.RecoveredAt) < recoveryHold {
				// A blip of 100 in a flapping score: the dip goes on.
				pending.RecoveredAt, pending.NewProjects = time.Time{}, 0
				dip = pending
			} else if counts(pending) {
				t := p.SampledAt
				pending.HeldUntil = &t
				out = append(out, *pending)
			}
			pending = nil
		}
		if dip == nil {
			dip = &Recovery{TemplateID: p.TemplateID, FellAt: p.SampledAt, FellBeforeRecords: i == 0, Low: p.Health, LowAt: p.SampledAt, lowProjects: p.Projects}
		} else if p.Health < dip.Low {
			dip.Low, dip.LowAt, dip.lowProjects = p.Health, p.SampledAt, p.Projects
		}
	}
	if pending != nil && counts(pending) {
		out = append(out, *pending) // back at 100 and still there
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
		SELECT template_id, sampled_at, template_health AS health, projects
		FROM template_snapshots
		WHERE status = 'PUBLISHED' AND template_health IS NOT NULL
		ORDER BY template_id, sampled_at`).Scan(&points).Error; err != nil {
		return nil, err
	}
	recs := findRecoveries(points)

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
	for _, f := range fixes {
		fixed[f.TemplateID] = f.FixedOn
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
		if within(fixed[rec.TemplateID], rec) {
			rec.FixedOn = fixed[rec.TemplateID]
		}
		if within(upgraded[rec.TemplateID], rec) {
			rec.UpgradedOn = upgraded[rec.TemplateID]
		}
		kept = append(kept, rec)
	}
	sort.Slice(kept, func(i, j int) bool { return kept[i].RecoveredAt.After(kept[j].RecoveredAt) })
	return kept, nil
}
