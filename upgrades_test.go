package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	duckdb "github.com/vogo/duckdb/v2"
	"gorm.io/gorm"
)

func TestSplitImageTag(t *testing.T) {
	cases := []struct{ ref, image, tag string }{
		{"postgres:17", "postgres", "17"},
		{"ghcr.io/simstudioai/simstudio:v0.9.26", "ghcr.io/simstudioai/simstudio", "v0.9.26"},
		{"localhost:5000/app", "localhost:5000/app", "latest"},
		{"redis@sha256:abc", "redis", "@sha256:abc"},
	}
	for _, c := range cases {
		if image, tag := splitImageTag(c.ref); image != c.image || tag != c.tag {
			t.Errorf("splitImageTag(%q) = %q, %q", c.ref, image, tag)
		}
	}
}

func TestRegistryRepo(t *testing.T) {
	cases := []struct{ image, host, repo string }{
		{"postgres", "registry-1.docker.io", "library/postgres"},
		{"openproject/openproject", "registry-1.docker.io", "openproject/openproject"},
		{"ghcr.io/railwayapp-templates/postgres-ssl", "ghcr.io", "railwayapp-templates/postgres-ssl"},
		{"quay.io/minio/minio", "quay.io", "minio/minio"},
	}
	for _, c := range cases {
		if host, repo := registryRepo(c.image); host != c.host || repo != c.repo {
			t.Errorf("registryRepo(%q) = %q, %q", c.image, host, repo)
		}
	}
}

func TestNewestTags(t *testing.T) {
	tags := []string{"17.9.2-slim", "17.9.3-slim", "17.10.0-slim", "18.0.0-rc1-slim", "18.1.0-slim", "17.10.0", "latest",
		"v0.9.26", "v0.9.30", "v1.0.0-beta.1", "8-alpine3.20", "8-alpine3.21", "9-alpine3.21", "16", "17", "18",
		"0.8.6-pg17", "0.8.7-pg17", "0.8.7-pg18"}
	cases := []struct{ pinned, latest, behind, major string }{
		{"17.9.2-slim", "17.10.0-slim", "minor", "18.1.0-slim"},
		{"17.10.0-slim", "17.10.0-slim", "", "18.1.0-slim"},
		{"v0.9.26", "v0.9.30", "patch", ""},
		{"8-alpine3.20", "8-alpine3.21", "patch", "9-alpine3.21"},
		{"17", "17", "", "18"},
		{"0.8.6-pg17", "0.8.7-pg17", "patch", ""},
		{"latest", "", "floating", ""},
		{"@sha256:abc", "", "floating", ""},
	}
	for _, c := range cases {
		latest, behind, major := newestTags(c.pinned, tags)
		if latest != c.latest || behind != c.behind || major != c.major {
			t.Errorf("newestTags(%q) = %q, %q, %q; want %q, %q, %q", c.pinned, latest, behind, major, c.latest, c.behind, c.major)
		}
	}
}

func TestHashTagLatest(t *testing.T) {
	newest := map[string]string{"": "1aca5d17-ls61", "ubuntu-mate-": "ubuntu-mate-7cf71062-ls292"}
	cases := []struct{ pinned, latest, behind string }{
		// Build numbers restart: an old ls133 is still behind ls61.
		{"29463a90-ls133", "1aca5d17-ls61", "patch"},
		{"2dba585f-ls60", "1aca5d17-ls61", "patch"},
		{"1aca5d17-ls61", "1aca5d17-ls61", ""},
		// A flavour only moves within itself.
		{"ubuntu-mate-d03f9fc4-ls285", "ubuntu-mate-7cf71062-ls292", "patch"},
		{"ubuntu-i3-85811fa7-ls293", "ubuntu-i3-85811fa7-ls293", ""},
	}
	for _, c := range cases {
		if !hashTagRe.MatchString(c.pinned) {
			t.Errorf("hashTagRe does not match %q", c.pinned)
			continue
		}
		latest, behind := hashTagLatest(c.pinned, newest)
		if latest != c.latest || behind != c.behind {
			t.Errorf("hashTagLatest(%q) = %q, %q; want %q, %q", c.pinned, latest, behind, c.latest, c.behind)
		}
	}
	for _, tag := range []string{"137.0.6036.63-ls295", "v1.14.5-ls150", "arch-xfce-2025-07-12-ls254", "latest", "version-1aca5d17"} {
		if hashTagRe.MatchString(tag) {
			t.Errorf("hashTagRe matches %q", tag)
		}
	}
}

func TestImageTags(t *testing.T) {
	tags := []string{"137.0.6036.63-ls295", "137.0.6036.70-ls296", "139.0.6053.22-ls300", "17.9-slim", "18.1-slim"}
	cases := []struct{ image, pinned, latest, behind, major string }{
		// A browser's next major is its next release.
		{"linuxserver/opera", "137.0.6036.63-ls295", "139.0.6053.22-ls300", "minor", ""},
		{"linuxserver/opera", "139.0.6053.22-ls300", "139.0.6053.22-ls300", "", ""},
		// Anything else keeps its major apart, held back or not.
		{"linuxserver/blender", "137.0.6036.63-ls295", "137.0.6036.70-ls296", "patch", "139.0.6053.22-ls300"},
		{"postgres", "17.9-slim", "17.9-slim", "", "18.1-slim"},
	}
	for _, c := range cases {
		latest, behind, major := imageTags(c.image, c.pinned, tags)
		if latest != c.latest || behind != c.behind || major != c.major {
			t.Errorf("imageTags(%q, %q) = %q, %q, %q; want %q, %q, %q", c.image, c.pinned, latest, behind, major, c.latest, c.behind, c.major)
		}
	}
}

func TestHABlock(t *testing.T) {
	redis := []int{7, 8}
	cases := []struct {
		tag, major string
		supported  []int
		want       string
	}{
		{"8-alpine", "", redis, ""},
		{"7.4.11-alpine", "8.10.2-alpine", redis, ""},
		{"8-alpine", "9-alpine", redis, "major"},
		{"6-alpine", "8-alpine", redis, "pinned"},
		{"alpine", "", redis, "tag"},
		{"latest", "", nil, "tag"},
		{"8-alpine", "9-alpine", nil, ""},
	}
	for _, c := range cases {
		if got := haBlock(c.tag, c.major, c.supported); got != c.want {
			t.Errorf("haBlock(%q, %q, %v) = %q, want %q", c.tag, c.major, c.supported, got, c.want)
		}
	}
}

func TestNextPageURL(t *testing.T) {
	got := nextPageURL("https://ghcr.io/v2/o/r/tags/list?n=1000", `</v2/o/r/tags/list?last=v1&n=1000>; rel="next"`)
	if got != "https://ghcr.io/v2/o/r/tags/list?last=v1&n=1000" {
		t.Errorf("nextPageURL = %q", got)
	}
	if nextPageURL("https://x/v2/a/tags/list", "") != "" {
		t.Error("nextPageURL without Link should be empty")
	}
}

// More rows than one batch: GORM would wrap the batches in a SAVEPOINT,
// which DuckDB rejects.
func TestReplaceServiceImages(t *testing.T) {
	db, err := gorm.Open(duckdb.Open(filepath.Join(t.TempDir(), "upgrades.duckdb")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&ServiceImage{}, &TemplateUrgent{}, &TemplateUpgrade{}); err != nil {
		t.Fatal(err)
	}
	// A flag outlives a check that finds its template still behind, and no
	// more: "current" was upgraded since it was flagged.
	db.Create(&[]TemplateUrgent{{TemplateID: "t", Reason: "CVE"}, {TemplateID: "current", Reason: "CVE"}})
	for _, n := range []int{250, 3} {
		rows := make([]ServiceImage, n)
		for i := range rows {
			rows[i] = ServiceImage{TemplateID: "t", Service: fmt.Sprint(i), Image: "postgres", Tag: "17", Behind: "patch"}
		}
		rows = append(rows, ServiceImage{TemplateID: "current", Service: "app", Image: "redis", Tag: "8.2"})
		n++
		if err := replaceServiceImages(db, rows); err != nil {
			t.Fatal(err)
		}
		var count int64
		db.Model(&ServiceImage{}).Count(&count)
		if count != int64(n) {
			t.Fatalf("count = %d, want %d", count, n)
		}
	}
	var flagged []string
	db.Model(&TemplateUrgent{}).Pluck("template_id", &flagged)
	if fmt.Sprint(flagged) != "[t]" {
		t.Errorf("urgent after check = %v, want [t]", flagged)
	}
}

func TestRecordUpgrades(t *testing.T) {
	db, err := gorm.Open(duckdb.Open(filepath.Join(t.TempDir(), "upgrades.duckdb")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&ServiceImage{}, &TemplateUrgent{}, &TemplateUpgrade{}); err != nil {
		t.Fatal(err)
	}
	day := func(d int) time.Time { return time.Date(2026, 11, d, 6, 8, 0, 0, time.UTC) }
	check := func(at time.Time, rows ...ServiceImage) {
		t.Helper()
		for i := range rows {
			rows[i].CheckedAt = at
		}
		if err := replaceServiceImages(db, rows); err != nil {
			t.Fatal(err)
		}
	}
	dates := func() string {
		var ups []TemplateUpgrade
		db.Order("template_id").Find(&ups)
		return fmt.Sprint(ups)
	}
	pin := func(id, image, tag string) ServiceImage {
		return ServiceImage{TemplateID: id, Service: "app", Image: image, Tag: tag}
	}
	// The first check has nothing to compare with.
	check(day(5), pin("bumped", "redis", "8.0"), pin("still", "postgres", "17"), pin("unread", "kasm", "1.17"), pin("manual", "n8n", "1.0"))
	if got := dates(); got != "[]" {
		t.Fatalf("after first check = %s", got)
	}
	// A pushed date set by hand on the 6th outlives the check that sees it.
	db.Exec("INSERT INTO template_upgrades VALUES ('manual', '2026-11-06')")
	// Moved, unchanged, unreadable this time, and new.
	check(day(7), pin("bumped", "redis", "8.2"), pin("still", "postgres", "17"), pin("unread", "kasm", ""), pin("manual", "n8n", "1.1"), pin("new", "valkey", "9"))
	if got := dates(); got != "[{bumped 2026-11-07} {manual 2026-11-06}]" {
		t.Fatalf("after second check = %s", got)
	}
	// An older manual date gives way to a newer move.
	check(day(9), pin("bumped", "redis", "8.2"), pin("manual", "n8n", "1.2"))
	if got := dates(); got != "[{bumped 2026-11-07} {manual 2026-11-09}]" {
		t.Fatalf("after third check = %s", got)
	}
}

func TestDockerfilePins(t *testing.T) {
	dockerfile := `ARG NEKO_IMAGE=ghcr.io/m1k1o/neko/firefox:3.1.6
FROM --platform=linux/amd64 ${NEKO_IMAGE} AS base
# Bump here.
# upgrade: github pingdotgg/t3code
ARG T3_VERSION=0.1.0
ARG T3_SHA256=f770
# upgrade: pypi laya
ARG LAYA_VERSION=0.4.3
# upgrade: npm @anthropic-ai/claude-code

ARG CLAUDE_CODE_VERSION=2.1.302
RUN echo \
  # upgrade: npm not-an-arg
  && true
FROM base
FROM caddy:2.10.2 AS caddy
FROM ubuntu:24.04
FROM ubuntu:24.04
# Held back on purpose.
# upgrade: skip
FROM python:3.12-slim
FROM node:22-slim
# upgrade: npm n8n
FROM n8nio/n8n:2.45.4
# upgrade: bugstage ganigeorgiev.com/pocketbase/pocketbase
ARG PB_VERSION=0.41.1
`
	got := fmt.Sprint(dockerfilePins("svc", dockerfile))
	want := fmt.Sprint([]serviceImageRef{
		{Service: "svc", Image: "ghcr.io/m1k1o/neko/firefox", Tag: "3.1.6"},
		{Service: "svc", Image: "github:pingdotgg/t3code", Tag: "0.1.0"},
		{Service: "svc", Image: "pypi:laya", Tag: "0.4.3"},
		{Service: "svc", Image: "caddy", Tag: "2.10.2"},
		{Service: "svc", Image: "ubuntu", Tag: "24.04"},
		{Service: "svc", Image: "node", Tag: "22-slim"},
		{Service: "svc", Image: "npm:n8n", Tag: "2.45.4"},
		{Service: "svc", Image: "bugstage:ganigeorgiev.com/pocketbase/pocketbase", Tag: "0.41.1"},
	})
	if got != want {
		t.Errorf("dockerfilePins =\n%s\nwant\n%s", got, want)
	}
	// A release tagged v0.1.2 is offered as 0.1.2 too (see listTags).
	if latest, behind, _ := newestTags("0.1.0", []string{"v0.1.2", "0.1.2"}); latest != "0.1.2" || behind != "patch" {
		t.Errorf("newestTags(0.1.0) = %q, %q", latest, behind)
	}
}

// A repo-built service keeps its build.dockerfilePath, so DataLens'
// Dockerfile.ui or a monorepo's apps/web/Dockerfile is read instead of a
// missing root Dockerfile.
func TestTemplateImagesDockerfilePath(t *testing.T) {
	var tpl workspaceTemplate
	tpl.SerializedConfig.Services = map[string]json.RawMessage{
		"a": json.RawMessage(`{"name":"ui","source":{"repo":"https://github.com/o/datalens","rootDirectory":"/"},"build":{"dockerfilePath":"Dockerfile.ui"}}`),
		"b": json.RawMessage(`{"name":"db","source":{"image":"postgres:17"}}`),
		"c": json.RawMessage(`{"name":"laya","source":{"image":"ghcr.io/two-workspaces/laya:671e888"}}`),
	}
	got := fmt.Sprint(tpl.templateImages())
	want := fmt.Sprint([]serviceImageRef{
		{Service: "db", Image: "postgres", Tag: "17"},
		{Service: "laya", Repo: "https://github.com/two-workspaces/laya", Root: "/", Built: "ghcr.io/two-workspaces/laya:671e888"},
		{Service: "ui", Repo: "https://github.com/o/datalens", Root: "/", Dockerfile: "Dockerfile.ui"},
	})
	if got != want {
		t.Errorf("templateImages =\n%s\nwant\n%s", got, want)
	}
}

// Every template of the latest snapshot run is listed, the ones with
// nothing checked as a single "unchecked" row; a template gone from the
// catalog is not. Behind templates come most-earning first, however many
// instances run; running only orders those earning the same.
func TestUpgradeRows(t *testing.T) {
	db, err := gorm.Open(duckdb.Open(filepath.Join(t.TempDir(), "rows.duckdb")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&ServiceImage{}, &TemplateSnapshot{}, &TemplateUrgent{}, &TemplateUpgrade{}, &ArchivedRepo{}, &TemplateRepo{}); err != nil {
		t.Fatal(err)
	}
	old, now := time.Now().Add(-time.Hour), time.Now()
	db.Create(&[]TemplateSnapshot{
		{SampledAt: old, TemplateID: "gone", Name: "Gone"},
		{SampledAt: now, TemplateID: "pinned", Name: "Pinned", ActiveDeployments: new(int64(3)), EarningsLast30Days: new(9.0)},
		{SampledAt: now, TemplateID: "free", Name: "Free", ActiveDeployments: new(int64(500)), EarningsLast30Days: new(0.0)},
		{SampledAt: now, TemplateID: "busy", Name: "Busy", ActiveDeployments: new(int64(40)), EarningsLast30Days: new(1.0)},
		{SampledAt: now, TemplateID: "bare", Name: "Bare"},
	})
	db.Create(&[]ServiceImage{
		{CheckedAt: now, TemplateID: "free", Service: "app", Image: "kasm", Tag: "1.17", Behind: "patch", Latest: "1.17.1"},
		{CheckedAt: now, TemplateID: "busy", Service: "app", Image: "redis", Tag: "8.0", Behind: "minor", Latest: "8.2"},
		{CheckedAt: now, TemplateID: "pinned", Service: "app", Image: "ubuntu", Tag: "24.04", Behind: "patch", Latest: "24.04.1"},
		{CheckedAt: now, TemplateID: "pinned", Service: "db", Image: "postgres", Tag: "17"},
	})
	rows, err := upgradeRows(db)
	if err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for _, r := range rows {
		got = append(got, r.TemplateID+"/"+r.Service+"/"+r.Behind+"/"+r.Name)
	}
	want := "[pinned/app/patch/Pinned busy/app/minor/Busy free/app/patch/Free pinned/db//Pinned bare//unchecked/Bare]"
	if fmt.Sprint(got) != want {
		t.Errorf("upgradeRows = %v, want %v", got, want)
	}

	// Urgent templates lead by running instances, earning or not.
	db.Create(&[]TemplateUrgent{{TemplateID: "busy", Reason: "auth bypass"}, {TemplateID: "free", Reason: "CVE"}})
	// Two archived repositories must not double the template's rows.
	db.Create(&[]ArchivedRepo{{TemplateID: "bare", Repo: "x/sdk"}, {TemplateID: "bare", Repo: "x/app"}})
	db.Create(&[]TemplateRepo{{TemplateID: "bare", Repo: "x/main"}, {TemplateID: "bare", Repo: "x/app"}})
	if rows, err = upgradeRows(db); err != nil {
		t.Fatal(err)
	}
	got = []string{}
	for _, r := range rows {
		got = append(got, r.TemplateID+"/"+r.Service+"/"+r.Behind+"/"+r.Name)
	}
	want = "[free/app/patch/Free busy/app/minor/Busy pinned/app/patch/Pinned pinned/db//Pinned bare//unchecked/Bare]"
	if fmt.Sprint(got) != want || rows[0].Urgent != "CVE" || rows[2].Urgent != "" {
		t.Errorf("upgradeRows with urgent = %v, want %v", got, want)
	}
	if rows[0].Archived != "" || rows[4].Archived != "x/app, x/sdk" {
		t.Errorf("archived = %q and %q, want none and x/app, x/sdk", rows[0].Archived, rows[4].Archived)
	}
	if rows[0].Repos != "" || rows[4].Repos != "x/main, x/app" {
		t.Errorf("repos = %q and %q, want none and x/main, x/app", rows[0].Repos, rows[4].Repos)
	}
}

// Our images carry their Dockerfile in a label, read through a multi-platform
// index (amd64 picked over the attestation entry) behind an anonymous token.
func TestImageDockerfile(t *testing.T) {
	dockerfile := "FROM linuxserver/msedge:157.0.4341.60-1-ls217\n"
	var srv *httptest.Server
	srv = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/token" {
			fmt.Fprint(w, `{"token":"t"}`)
			return
		}
		if r.Header.Get("Authorization") != "Bearer t" {
			w.Header().Set("WWW-Authenticate", `Bearer realm="`+srv.URL+`/token",service="s",scope="repository:o/edge:pull"`)
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/v2/o/edge/manifests/abc1234":
			fmt.Fprint(w, `{"manifests":[{"digest":"sha256:att","platform":{"os":"unknown","architecture":"unknown"}},{"digest":"sha256:amd","platform":{"os":"linux","architecture":"amd64"}}]}`)
		case "/v2/o/edge/manifests/sha256:amd":
			fmt.Fprint(w, `{"config":{"digest":"sha256:cfg"}}`)
		case "/v2/o/edge/blobs/sha256:cfg":
			fmt.Fprintf(w, `{"config":{"Labels":{%q:%q}}}`, dockerfileLabel, base64.StdEncoding.EncodeToString([]byte(dockerfile)))
		case "/v2/o/plain/manifests/v1":
			fmt.Fprint(w, `{"config":{"digest":"sha256:none"}}`)
		case "/v2/o/plain/blobs/sha256:none":
			fmt.Fprint(w, `{"config":{"Labels":{}}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	old := registryClient
	registryClient = srv.Client()
	defer func() { registryClient = old }()
	host := strings.TrimPrefix(srv.URL, "https://")

	got, ok, err := imageDockerfile(context.Background(), host+"/o/edge:abc1234")
	if err != nil || !ok || got != dockerfile {
		t.Errorf("labelled image = %q, %v, %v", got, ok, err)
	}
	if _, ok, err := imageDockerfile(context.Background(), host+"/o/plain:v1"); err != nil || ok {
		t.Errorf("unlabelled image: ok=%v err=%v, want false, nil", ok, err)
	}
}
