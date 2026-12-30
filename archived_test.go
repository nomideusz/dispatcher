package main

import (
	"fmt"
	"path/filepath"
	"testing"
)

func TestTemplateRepos(t *testing.T) {
	readme := "[Flowise](https://github.com/FlowiseAI/Flowise) is a builder.\n" +
		"Built from [our repo](https://github.com/two-workspaces/flowise), " +
		"see [notes](https://github.com/flowiseai/flowise/releases/tag/3.1.4), " +
		"the [SDK](https://github.com/pocketbase/js-sdk) and " +
		"[docs](https://github.com/acme/docs.git).\n" +
		"```\ngit clone https://github.com/you/example\n```\n"
	for _, tc := range []struct{ code, readme, want string }{
		{"flowiseai-server", readme, "[FlowiseAI/Flowise acme/docs]"},
		{"dify-production", "[Dify](https://dify.ai/) is a platform.", "[langgenius/dify]"},
		{"unheard-of", "No links.", "[]"},
	} {
		if got := fmt.Sprint(templateRepos(tc.code, tc.readme)); got != tc.want {
			t.Errorf("templateRepos(%s) = %s, want %s", tc.code, got, tc.want)
		}
	}
}

// An unreadable repository keeps its last answer; a readable one is replaced.
func TestReplaceArchivedRepos(t *testing.T) {
	db := openDB(filepath.Join(t.TempDir(), "archived.duckdb"))
	by := map[string][]string{"a": {"x/dead", "x/live"}, "b": {"x/dead"}, "c": {"x/new"}}
	read := func() string {
		rows := []ArchivedRepo{}
		if err := db.Order("template_id, repo").Find(&rows).Error; err != nil {
			t.Fatal(err)
		}
		out := []string{}
		for _, r := range rows {
			out = append(out, r.TemplateID+":"+r.Repo)
		}
		return fmt.Sprint(out)
	}
	for i, tc := range []struct {
		archived, unread map[string]bool
		want             string
	}{
		{map[string]bool{"x/dead": true}, nil, "[a:x/dead b:x/dead]"},
		{nil, map[string]bool{"x/dead": true, "x/new": true}, "[a:x/dead b:x/dead]"},
		{nil, nil, "[]"},
	} {
		if err := replaceArchivedRepos(db, by, tc.archived, tc.unread); err != nil {
			t.Fatal(err)
		}
		if got := read(); got != tc.want {
			t.Errorf("run %d: archived_repos = %s, want %s", i, got, tc.want)
		}
		// Every repository is listed, archived or not, and never twice.
		var n int64
		if err := db.Model(&TemplateRepo{}).Count(&n).Error; err != nil || n != 4 {
			t.Errorf("run %d: %d template_repos (%v), want 4", i, n, err)
		}
	}
}
