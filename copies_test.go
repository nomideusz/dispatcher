package main

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestDirectReuse(t *testing.T) {
	at := time.Date(2026, 11, 10, 0, 0, 0, 0, time.UTC)
	ours := map[string]bool{"desktop": true}
	rows := []MarketTemplate{
		{ID: "copy", CreatedAt: at.Add(time.Hour)},
		{ID: "server", Code: "windows-server", WorkspaceID: "us", CreatedAt: at.Add(2 * time.Hour)},
		{ID: "desktop", Code: "windows", WorkspaceID: "us", CreatedAt: at},
		{ID: "legacy", OurRepo: "github.com/two-workspaces/legacy"},
	}
	image := "ghcr.io/two-workspaces/windows:4b3529d"
	original := readCopySignals(json.RawMessage(`{"services":{"a":{"source":{"image":"`+image+`"}}}}`), "")
	copy := readCopySignals(json.RawMessage(`{"services":{
		"a":{"source":{"image":"ghcr.io/two-workspaces/windows:9e7807a"}},
		"b":{"source":{"image":"ghcr.io/two-workspaces/windows:9e7807a"}},
		"c":{"source":{"image":"ghcr.io/two-workspaces/windows@sha256:abc"}},
		"d":{"source":{"repo":"https://notgithub.com/two-workspaces/windows"}},
		"broken":42
	}}`), "")
	signals := map[string]copySignals{"copy": copy, "desktop": original, "server": original}
	for i := range rows[:3] {
		rows[i].OurRepo = signals[rows[i].ID].firstRepo()
	}
	matchCopies(rows, signals, ours)
	direct, suspected := marketCopies(rows, ours)
	if len(direct) != 2 || len(suspected) != 0 || direct[1].ID != "legacy" {
		t.Fatalf("got %+v and %+v", direct, suspected)
	}
	got := direct[0]
	if got.ID != "copy" || got.Original != "windows" || !slices.Equal(got.OurSources, []string{image}) ||
		!slices.Equal(got.Sources, []string{"ghcr.io/two-workspaces/windows:9e7807a", "ghcr.io/two-workspaces/windows@sha256:abc"}) {
		t.Fatalf("direct evidence: %+v", got)
	}
	// Both of ours now predate the external listing. Don't guess which.
	rows[0].CreatedAt = at.Add(3 * time.Hour)
	matchCopies(rows, signals, ours)
	direct, _ = marketCopies(rows, ours)
	if direct[0].Original != "" || len(direct[0].Sources) != 2 {
		t.Fatalf("ambiguous original: %+v", direct[0])
	}
}

func TestSuspectedCopies(t *testing.T) {
	at := time.Date(2026, 7, 22, 7, 30, 0, 0, time.UTC)
	ours := map[string]bool{"ours": true}
	config := `{"services":{"app":{"source":{"repo":"two-workspaces/video"},"variables":{
		"A":{"defaultValue":"private-default"},"B":{"defaultValue":"two"},"C":{},"D":{},"E":{},"F":{}
	}}}}`
	changed := strings.Replace(config, "two-workspaces/video", "other/video", 1)
	readme := strings.Repeat("How to deploy this service ", 24)
	ref := "Source: nomideusz/peertube-railway"
	for _, tc := range []struct {
		label, name, config, readme string
		age                         time.Duration
		want                        bool
	}{
		{"renamed with attribution", "YouTube Alternative", changed, ref, time.Hour, true},
		{"same app", "PeerTube (Production)", changed, "", time.Hour, true},
		{"different name", "Other", changed, "", time.Hour, false},
		{"older listing", "PeerTube", changed, ref, -time.Hour, false},
		{"one default", "PeerTube", strings.Replace(changed, "private-default", "changed", 1), ref, time.Hour, false},
		{"name alone", "PeerTube", "{}", ref, time.Hour, false},
		{"same long README", "Different", "{}", strings.ReplaceAll(readme, " ", "  "), time.Hour, true},
		{"common settings", "PeerTube", changed, ref, time.Hour, false},
	} {
		t.Run(tc.label, func(t *testing.T) {
			rows := []MarketTemplate{
				{ID: "other", Name: tc.name, CreatedAt: at.Add(tc.age)},
				{ID: "ours", Code: "peertube", Name: "PeerTube", CreatedAt: at},
			}
			signals := map[string]copySignals{"ours": readCopySignals(json.RawMessage(config), readme), "other": readCopySignals(json.RawMessage(tc.config), tc.readme)}
			if tc.label == "common settings" {
				for _, id := range []string{"x", "y"} {
					rows = append(rows, MarketTemplate{ID: id})
					signals[id] = signals["other"]
				}
			}
			matchCopies(rows, signals, ours)
			direct, suspected := marketCopies(rows, ours)
			if len(direct) != 0 || (len(suspected) == 1) != tc.want {
				t.Fatalf("got %+v and %+v", direct, suspected)
			}
			if !tc.want {
				return
			}
			got := suspected[0]
			if got.Original != "peertube" || strings.Contains(rows[0].CopyEvidence, "private-default") {
				t.Fatalf("bad evidence: %+v", got)
			}
			if tc.readme == ref && got.ReadmeRepo != "nomideusz/peertube-railway" {
				t.Fatal(got)
			}
			if tc.config == "{}" {
				if !got.SameReadme {
					t.Fatal(got)
				}
			} else if got.Variables != 6 || got.Defaults != 2 {
				t.Fatal(got)
			}
		})
	}
}
