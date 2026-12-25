package main

import (
	"time"

	"gorm.io/gorm"
)

// A description of recent activity, never an input to the launch backtest.
type assessment struct {
	State       string `json:"state"`
	Earned      int64  `json:"earnedCents"`
	Previous    int64  `json:"previousCents"`
	NewProjects int64  `json:"newProjects"`
	Payers      int    `json:"payers"`
	PriorPayers int    `json:"priorPayers"`
	Returning   int    `json:"returning"`
	Active      bool   `json:"active"`
}

func (a assessment) classify(mature bool, everPaid bool) string {
	switch {
	case a.Earned == 0 && !a.Active && mature:
		return "idle"
	case a.Earned == 0 && everPaid:
		return "stalled"
	case a.Previous > 0 && a.Earned > 0:
		switch {
		case a.Previous-a.Earned >= 100 && a.Earned*2 <= a.Previous:
			return "stalled"
		case a.Earned-a.Previous >= 100 || a.Payers > a.PriorPayers:
			return "growing"
		case a.Returning > 0:
			return "proven"
		}
	case a.Earned > 0 || (a.Active && a.NewProjects >= 2):
		return "emerging"
	}
	return "monitoring"
}

func applyAssessments(db *gorm.DB, subjects []verdictSubject, resp *verdictsResponse, now time.Time) error {
	ctx := db.Statement.Context
	events, err := loadTimelineEvents(ctx, db)
	if err != nil {
		return err
	}
	payouts, err := loadPayoutRows(ctx, db)
	if err != nil {
		return err
	}
	totals := map[string]payoutTemplateTotal{}
	for _, p := range buildPayoutHistory(payouts, nil, 30, now).ByTemplate {
		totals[p.TemplateID] = p
	}
	byID := map[string]*assessment{}
	for _, s := range subjects {
		if !s.Published {
			continue
		}
		p := totals[s.TemplateID]
		byID[s.TemplateID] = &assessment{Payers: p.Payers, PriorPayers: p.PayersPrevious, Returning: p.Returning, Active: s.ActiveNow}
	}
	start := timelineStart(now, 30)
	priorEnd := now.Add(-days(30))
	priorStart := timelineStart(priorEnd, 30)
	for _, e := range events {
		a := byID[e.TemplateID]
		if a == nil || (e.Ledger && !e.SampledAt.Before(resp.TrackedSince)) {
			continue
		}
		if !e.SampledAt.Before(start) {
			a.Earned += e.EarnedCents
			a.NewProjects += e.NewProjects
		} else if !e.SampledAt.Before(priorStart) && e.SampledAt.Before(priorEnd) {
			a.Previous += e.EarnedCents
		}
	}
	for i, s := range subjects {
		if a := byID[s.TemplateID]; a != nil {
			a.State = a.classify(!now.Before(s.FirstSeenAt.Add(days(45))), s.Lifetime > 0 || s.FirstPaidAt != nil || a.Previous > 0)
			resp.Templates[i].Current = a
		}
	}
	return nil
}
