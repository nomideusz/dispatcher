package main

import (
	"context"
	"fmt"
	"io"
	"log"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"

	"golang.org/x/sync/errgroup"
	"gorm.io/gorm"
)

// The archived check: whether a template's upstream repository is archived
// on GitHub. The registries can't tell: a dead project never releases
// anything newer, so its pins read as current for good. Flowise (archived
// 2026-08-13) and Airweave (2026-08-29) were both published after that and
// sat in the list as up to date until 2026-12-14.

// ArchivedRepo is one archived repository a published template is built on
// or links to, as of the last daily upgrade check.
type ArchivedRepo struct {
	ID         uint `gorm:"primaryKey"`
	TemplateID string
	Repo       string // owner/name
}

// TemplateRepo is one upstream repository of a published template, as of the
// last daily upgrade check. The routine check reads their security advisories
// (check.py: GitHub's API needs a token for that many, and gh has one).
type TemplateRepo struct {
	ID         uint `gorm:"primaryKey"`
	TemplateID string
	Repo       string // owner/name
}

// upstreamRepos names the upstream of published templates whose readme links
// no GitHub repository, by template code. Readmes written since December
// 2026 link it in their first sentence and need no entry.
var upstreamRepos = map[string]string{
	"analytics":                "rybbit-io/rybbit",
	"audiobookshelf":           "advplyr/audiobookshelf",
	"azuracast":                "AzuraCast/AzuraCast",
	"baserow-database":         "baserow/baserow",
	"brave-browser":            "brave/brave-browser",
	"chat":                     "lobehub/lobehub",
	"chevereto":                "chevereto/chevereto",
	"classicpress-cms":         "ClassicPress/ClassicPress",
	"cockpit":                  "Cockpit-HQ/Cockpit",
	"crm":                      "espocrm/espocrm",
	"d8a":                      "d8a-tech/d8a",
	"dependency-track":         "DependencyTrack/dependency-track",
	"dify-production":          "langgenius/dify",
	"discord":                  "Rapptz/discord.py",
	"discord-js-bot":           "discordjs/discord.js",
	"dittofeed-2":              "dittofeed/dittofeed",
	"drupal":                   "drupal/drupal",
	"erpnext-16":               "frappe/erpnext",
	"evolution-n8n":            "evolution-foundation/evolution-api",
	"fastapi-starter":          "fastapi/fastapi",
	"goalert":                  "target/goalert",
	"helpdesk":                 "frappe/helpdesk",
	"horizon-minecraft-server": "horizon-rust/horizon",
	"hrms":                     "frappe/hrms",
	"infisical-secrets":        "Infisical/infisical",
	"invoice-ninja-5":          "invoiceninja/invoiceninja",
	"langfuse-4":               "langfuse/langfuse",
	"lnbits":                   "lnbits/lnbits",
	"moodle-5":                 "moodle/moodle",
	"n8n-queue":                "n8n-io/n8n",
	"navidrome-1":              "navidrome/navidrome",
	"odoo-19":                  "odoo/odoo",
	"openemr":                  "openemr/openemr",
	"owncast":                  "owncast/owncast",
	"peertube":                 "Chocobozzz/PeerTube",
	"pixelfed":                 "pixelfed/pixelfed",
	"plane-community":          "makeplane/plane",
	"rocketchat-workspace":     "RocketChat/Rocket.Chat",
	"seo-panel":                "seopanel/Seo-Panel",
	"telegram-bot-python":      "python-telegram-bot/python-telegram-bot",
	"twenty-crm-production":    "twentyhq/twenty",
	"voicestudio":              "debpalash/VoiceStudio",
	"vscodium":                 "VSCodium/vscodium",
	"windmill-dev":             "windmill-labs/windmill",
	"woo-commerce":             "woocommerce/woocommerce",
	"wordpress-pro":            "WordPress/WordPress",
	"zammad-7":                 "zammad/zammad",
}

// movedRepos are archived because the project left GitHub, not because it
// ended, so they don't count.
var movedRepos = map[string]bool{
	"pocketbase/pocketbase": true, // ganigeorgiev.com/pocketbase since 2026-10-26
	"pocketbase/js-sdk":     true,
	"pocketbase/dart-sdk":   true,
}

var readmeRepoRe = regexp.MustCompile(`https?://(?:www\.)?github\.com/([\w-]+)/([\w.-]+)`)

// templateRepos lists the upstream repositories of a template: every GitHub
// repository its readme links, ours and moved ones left out, or its
// upstreamRepos entry. Side repositories (an SDK, a plugin) count too: the
// page names the repository, and one that died is worth knowing.
func templateRepos(code, readme string) []string {
	seen := map[string]bool{}
	repos := []string{}
	add := func(repo string) {
		key := strings.ToLower(repo)
		if !seen[key] && !movedRepos[key] {
			seen[key] = true
			repos = append(repos, repo)
		}
	}
	for _, link := range readmeLinks(readme) {
		m := readmeRepoRe.FindStringSubmatch(link)
		if m == nil {
			continue
		}
		switch strings.ToLower(m[1]) {
		case "two-workspaces", "nomideusz", "orgs", "sponsors", "marketplace", "features", "apps", "topics", "user-attachments":
			continue
		}
		add(m[1] + "/" + strings.TrimSuffix(m[2], ".git"))
	}
	if repo := upstreamRepos[code]; repo != "" {
		add(repo)
	}
	return repos
}

var isArchivedRe = regexp.MustCompile(`"isArchived":(true|false)`)

// repoArchived reads a repository's page on github.com. The API would be
// cleaner, but without a token it allows 60 requests an hour and the
// templates link over 200 repositories.
func repoArchived(ctx context.Context, repo string) (bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://github.com/"+repo, nil)
	if err != nil {
		return false, err
	}
	req.Header.Set("User-Agent", linkUserAgent)
	resp, err := linkClient.Do(req)
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false, fmt.Errorf("github.com/%s: %s", repo, resp.Status)
	}
	page, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return false, err
	}
	m := isArchivedRe.FindSubmatch(page)
	if m == nil {
		return false, fmt.Errorf("github.com/%s: the page does not say whether it is archived", repo)
	}
	return string(m[1]) == "true", nil
}

// checkArchivedRepos reads the published templates' readmes and replaces the
// template_repos and archived_repos tables.
func checkArchivedRepos(ctx context.Context, db *gorm.DB, token, workspaceID string) error {
	var data struct {
		WorkspaceTemplates struct {
			Edges []struct {
				Node templateReadme `json:"node"`
			} `json:"edges"`
		} `json:"workspaceTemplates"`
	}
	if err := graphqlRequest(ctx, railwayGraphQLURL, token, workspaceReadmesQuery, map[string]any{"workspaceId": workspaceID}, &data); err != nil {
		return err
	}
	byTemplate := map[string][]string{}
	repos := map[string]bool{}
	unknown := 0
	for _, e := range data.WorkspaceTemplates.Edges {
		if e.Node.Status != "PUBLISHED" {
			continue
		}
		list := templateRepos(e.Node.Code, e.Node.Readme)
		if len(list) == 0 {
			unknown++
		}
		byTemplate[e.Node.ID] = list
		for _, r := range list {
			repos[r] = true
		}
	}

	archived := map[string]bool{}
	unread := map[string]bool{}
	var mu sync.Mutex
	var g errgroup.Group
	g.SetLimit(8)
	for repo := range repos {
		g.Go(func() error {
			is, err := repoArchived(ctx, repo)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				unread[repo] = true
				log.Printf("archived check: %v", err)
			}
			archived[repo] = is
			return nil
		})
	}
	g.Wait()

	if err := replaceArchivedRepos(db, byTemplate, archived, unread); err != nil {
		return err
	}
	log.Printf("archived check: %d repositories, %d unreadable; %d templates name no repository", len(repos), len(unread), unknown)
	return nil
}

// replaceArchivedRepos swaps in a run's rows. A repository that could not be
// read keeps what the last run said, so a bad morning on GitHub's side does
// not clear a flag.
func replaceArchivedRepos(db *gorm.DB, byTemplate map[string][]string, archived, unread map[string]bool) error {
	return db.Transaction(func(tx *gorm.DB) error {
		var old []ArchivedRepo
		if err := tx.Find(&old).Error; err != nil {
			return err
		}
		was := map[string]bool{}
		for _, o := range old {
			was[o.Repo] = true
		}
		rows := []ArchivedRepo{}
		all := []TemplateRepo{}
		for id, repos := range byTemplate {
			for _, r := range repos {
				all = append(all, TemplateRepo{TemplateID: id, Repo: r})
				if archived[r] || (unread[r] && was[r]) {
					rows = append(rows, ArchivedRepo{TemplateID: id, Repo: r})
				}
			}
		}
		sort.Slice(rows, func(i, j int) bool {
			return rows[i].TemplateID+rows[i].Repo < rows[j].TemplateID+rows[j].Repo
		})
		if err := tx.Exec("DELETE FROM template_repos").Error; err != nil {
			return err
		}
		if err := tx.Exec("DELETE FROM archived_repos").Error; err != nil {
			return err
		}
		plain := tx.Session(&gorm.Session{SkipDefaultTransaction: true})
		if len(all) > 0 {
			if err := plain.CreateInBatches(&all, 100).Error; err != nil {
				return err
			}
		}
		if len(rows) == 0 {
			return nil
		}
		return plain.CreateInBatches(&rows, 100).Error
	})
}
