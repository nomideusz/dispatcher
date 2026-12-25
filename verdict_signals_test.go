package main

import (
	"testing"
	"time"
)

func TestAssessment(t *testing.T) {
	for _, tc := range []struct {
		a            assessment
		mature, paid bool
		want         string
	}{
		{assessment{}, false, false, "monitoring"},
		{assessment{}, true, false, "idle"},
		{assessment{Active: true}, true, false, "monitoring"},
		{assessment{Active: true, NewProjects: 2}, false, false, "emerging"},
		{assessment{Earned: 37}, false, true, "emerging"},
		{assessment{Active: true}, true, true, "stalled"},
		{assessment{Earned: 100, Previous: 200, Returning: 1}, true, true, "stalled"},
		{assessment{Earned: 200, Previous: 100, Returning: 1}, true, true, "growing"},
		{assessment{Earned: 103, Previous: 100, Payers: 2, PriorPayers: 1}, true, true, "growing"},
		{assessment{Earned: 190, Previous: 200, Returning: 1}, true, true, "proven"},
	} {
		if got := tc.a.classify(tc.mature, tc.paid); got != tc.want {
			t.Errorf("%+v => %s, want %s", tc, got, tc.want)
		}
	}
}

func TestVerdictAssessmentWithRealRows(t *testing.T) {
	db := verdictDB(t)
	now := time.Now().UTC()
	var snaps []TemplateSnapshot
	for i, n := range []int{70, 40, 20, 1} {
		snaps = append(snaps, TemplateSnapshot{TemplateID: "a", SampledAt: now.Add(-days(n)), Status: "PUBLISHED", TotalPayout: []float64{0, 2, 3, 7}[i], Projects: int64(i), ActiveProjects: 1})
	}
	if err := db.Create(&snaps).Error; err != nil {
		t.Fatal(err)
	}
	resp := getVerdicts(t, db)
	a := resp.Templates[0]
	if a.State != "pre-tracking" || a.Current == nil || a.Current.State != "growing" || a.Current.Earned != 500 || a.Current.Previous != 200 || a.Current.NewProjects != 2 || !a.Current.Active {
		t.Fatalf("recent earnings should remain independent of missing day 21: %+v, %+v", a, a.Current)
	}
}

func TestSignalDayCoverage(t *testing.T) {
	db := verdictDB(t)
	var rows []TemplateSnapshot
	for _, id := range []string{"burst", "gap", "zero"} {
		for i := 0; i <= 28; i++ {
			if id == "gap" && i >= 3 && i <= 5 {
				continue
			}
			var n int64
			if id != "zero" {
				if i >= 2 {
					n++
				}
				if i >= 3 {
					n += 12
				}
				if i >= 14 {
					n++
				}
				if i >= 28 {
					n++
				}
			}
			rows = append(rows, TemplateSnapshot{TemplateID: id, Status: "PUBLISHED", SampledAt: at(float64(i) / 2), TotalDeployments: &n})
		}
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	subjects, err := loadVerdictSubjects(db)
	if err != nil {
		t.Fatal(err)
	}
	if len(subjects) != 3 {
		t.Fatal(len(subjects))
	}
	for _, s := range subjects {
		n := s.DeploymentDays
		switch s.TemplateID {
		case "burst":
			if n == nil || *n != 2 {
				t.Error("count distinct days inside the first fortnight")
			}
		case "gap":
			if n != nil {
				t.Error("counted missing coverage")
			}
		case "zero":
			if n == nil || *n != 0 {
				t.Error("zero should be observed")
			}
		}
	}
}

func TestSignalCheckpointsAreProspectiveAndFrozen(t *testing.T) {
	db := verdictDB(t)
	now := signalStart.Add(days(46))
	var subjects []verdictSubject
	subjects = append(subjects, verdictSubject{FirstSeenAt: signalStart.Add(-time.Hour)})
	for i := 0; i < signalCohortSize+1; i++ {
		s := verdictSubject{FirstSeenAt: signalStart, Services: 2, DeploymentDays: pointerTo(0)}
		read := verdictRow{SampledAt: signalStart.Add(days(21))}
		end := verdictRow{SampledAt: signalStart.Add(days(45))}
		if i < 10 {
			read.ActiveProjects = 2
			end.TotalEarnings = 1
		}
		if i == 0 {
			read.TotalEarnings = 1
		} // already paid
		if i == 1 {
			s.DeploymentDays = nil
		}
		if i >= 2 && i < 7 {
			s.DeploymentDays = pointerTo(2)
		}
		if i == signalCohortSize {
			read.ActiveProjects = 2
		}
		s.rows = []verdictRow{read, end}
		subjects = append(subjects, s)
	}
	tests, err := signalTests(db, subjects, now)
	if err != nil {
		t.Fatal(err)
	}
	if tests[0].JudgedAt != nil || tests[0].Usage.TrueN != 9 || tests[0].Deployment.TrueN != 5 || tests[0].Deployment.FalseN != 243 {
		t.Fatalf("bad cohort %+v", tests)
	}
	resp := verdictsResponse{Templates: verdictStates(subjects, at(-1), now, nil), Validation: tests}
	applySignalTests(&resp)
	if resp.Templates[2].State != "no signal" {
		t.Fatal("unjudged scores changed a state")
	}
	if err := judgeSignals(db, subjects, now.Add(-time.Second)); err != nil {
		t.Fatal(err)
	}
	var count int64
	db.Model(&SignalCheckpoint{}).Count(&count)
	if count != 0 {
		t.Fatal("stored before the window closed")
	}
	if err := judgeSignals(db, subjects, now); err != nil {
		t.Fatal(err)
	}
	for i := 1; i < len(subjects); i++ {
		subjects[i].rows[1].TotalEarnings = 0
	}
	if err := judgeSignals(db, subjects, now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	resp.Validation, err = signalTests(db, subjects, now)
	if err != nil {
		t.Fatal(err)
	}
	applySignalTests(&resp)
	if resp.Validation[0].Usage.Result != "pass" || resp.Validation[0].Deployment.Result != "pass" || resp.Validation[1].JudgedAt != nil || resp.Templates[2].State != "watch" || resp.Templates[1].State == "watch" {
		t.Fatalf("storage or gating %+v", resp.Validation)
	}
	resp.Templates[2].P2 = pointerTo(false)
	*resp.Templates[3].P2 = false
	applySignalTests(&resp)
	if resp.Templates[2].State != "no signal" || resp.Templates[3].State != "watch" {
		t.Fatal("deployment signal needs measured deployment days")
	}
	if err := judgeSignals(db, subjects, signalStart.Add(days(91))); err != nil {
		t.Fatal(err)
	}
	resp.Validation, err = signalTests(db, subjects, signalStart.Add(days(91)))
	if err != nil {
		t.Fatal(err)
	}
	applySignalTests(&resp)
	if resp.Templates[3].State == "watch" {
		t.Fatal("day 90 supersedes day 45")
	}
}
