package main

import (
	"encoding/json"
	"time"

	"gorm.io/gorm"
)

// The first 250 published launches from this date, including missing readings.
// Keep the two original checkpoints and their pass rule intact.
const signalCohortSize = 250

var signalStart = time.Date(2026, 12, 26, 0, 0, 0, 0, time.UTC)

type SignalCheckpoint struct {
	Horizon  int `gorm:"primaryKey"`
	JudgedAt time.Time
	Result   string
}

type signalTest struct {
	Horizon    int             `json:"horizon"`
	Since      time.Time       `json:"since"`
	Target     int             `json:"target"`
	Mature     int             `json:"mature"`
	JudgedAt   *time.Time      `json:"judgedAt"`
	Usage      predictorResult `json:"usage"`
	Deployment predictorResult `json:"deployment"`
}

// Only real counters, on the first 14 UTC dates including publication.
// Missing coverage is unknown. A burst of redeploys counts once per day.
func loadDeploymentDays(db *gorm.DB, byID map[string]*verdictSubject) error {
	var counts []struct {
		TemplateID string
		N          int
	}
	err := db.Raw(`
		WITH launches AS (
			SELECT template_id, MIN(sampled_at) AS start_at
			FROM template_snapshots WHERE status = 'PUBLISHED' GROUP BY template_id
		), readings AS (
			SELECT template_id, start_at, sampled_at, total_deployments,
			       LAG(total_deployments) OVER w AS prior, LAG(sampled_at) OVER w AS previous_at
			FROM template_snapshots JOIN launches USING(template_id)
			WHERE status = 'PUBLISHED' AND total_deployments IS NOT NULL
			  AND sampled_at < date_trunc('day', start_at) + INTERVAL 14 DAY
			WINDOW w AS (PARTITION BY template_id ORDER BY sampled_at)
		)
		SELECT template_id, COUNT(DISTINCT CAST(sampled_at AS DATE)) FILTER (WHERE total_deployments > prior) AS n
		FROM readings GROUP BY template_id, start_at
		HAVING MIN(sampled_at) < start_at + INTERVAL 1 DAY
		   AND MAX(sampled_at) >= date_trunc('day', start_at) + INTERVAL 13 DAY
		   AND MAX(sampled_at - previous_at) <= INTERVAL 1 DAY`).Scan(&counts).Error
	if err != nil {
		return err
	}
	for _, r := range counts {
		if s := byID[r.TemplateID]; s != nil {
			s.DeploymentDays = pointerTo(r.N)
		}
	}
	return nil
}

// Loaded in first-published order, with template ID breaking ties. Neither
// outcomes nor missing samples can affect which launches make the cohort.
func testSignals(subjects []verdictSubject, now time.Time, horizon int) signalTest {
	t := signalTest{Horizon: horizon, Since: signalStart, Target: signalCohortSize}
	var usage, deploy [2][2]int
	add := func(groups *[2][2]int, signal, positive bool) {
		i := 0
		if signal {
			i = 1
		}
		groups[i][0]++
		if positive {
			groups[i][1]++
		}
	}
	for _, s := range subjects {
		if s.FirstSeenAt.Before(t.Since) {
			continue
		}
		if t.Mature == t.Target || now.Before(s.FirstSeenAt.Add(days(horizon)+verdictTolerance)) {
			break
		}
		t.Mature++
		read, end := s.reading(verdictReadDay, now), s.reading(horizon, now)
		if read == nil || end == nil || p1(s, read) {
			continue
		}
		positive := end.Earnings >= read.Earnings+minOutcomeRise
		if s.Services > 0 {
			add(&usage, p2(s, read), positive)
		}
		if s.DeploymentDays != nil {
			add(&deploy, *s.DeploymentDays >= 2, positive)
		}
	}
	judge := func(groups [2][2]int) predictorResult {
		return judgePredictor(groups, t.Mature == t.Target && groups[0][0]+groups[1][0] >= verdictMinN && groups[0][1]+groups[1][1] >= verdictMinPositives)
	}
	t.Usage, t.Deployment = judge(usage), judge(deploy)
	return t
}

func signalTests(db *gorm.DB, subjects []verdictSubject, now time.Time) ([]signalTest, error) {
	var stored []SignalCheckpoint
	if err := db.Find(&stored).Error; err != nil {
		return nil, err
	}
	saved := map[int]signalTest{}
	for _, c := range stored {
		var t signalTest
		if err := json.Unmarshal([]byte(c.Result), &t); err != nil {
			return nil, err
		}
		t.JudgedAt = &c.JudgedAt
		saved[c.Horizon] = t
	}
	var tests []signalTest
	for _, h := range verdictHorizons {
		t, ok := saved[h]
		if !ok {
			t = testSignals(subjects, now, h)
		}
		tests = append(tests, t)
	}
	return tests, nil
}

func judgeSignals(db *gorm.DB, subjects []verdictSubject, now time.Time) error {
	tests, err := signalTests(db, subjects, now)
	if err != nil {
		return err
	}
	for _, t := range tests {
		if t.JudgedAt != nil || t.Mature < t.Target {
			continue
		}
		result, err := json.Marshal(t)
		if err != nil {
			return err
		}
		if err := db.Exec("INSERT INTO signal_checkpoints (horizon,judged_at,result) VALUES (?,?,?) ON CONFLICT DO NOTHING", t.Horizon, now, string(result)).Error; err != nil {
			return err
		}
	}
	return nil
}

func applySignalTests(resp *verdictsResponse) {
	var latest *signalTest
	for i, t := range resp.Validation {
		if t.JudgedAt != nil {
			latest = &resp.Validation[i]
		}
	}
	for i := range resp.Templates {
		v := &resp.Templates[i]
		if v.State == "watch" {
			v.State = "no signal"
		}
		if latest == nil || v.P1 == nil || *v.P1 {
			continue
		}
		if (latest.Usage.Result == "pass" && v.P2 != nil && *v.P2) ||
			(latest.Deployment.Result == "pass" && v.DeploymentDays != nil && *v.DeploymentDays >= 2) {
			v.State = "watch"
		}
	}
}
