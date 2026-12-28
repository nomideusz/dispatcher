package main

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"gorm.io/gorm"
)

const popularPageSize = 50

type popularTemplate struct {
	ID                     string   `json:"id"`
	Name                   string   `json:"name"`
	Code                   string   `json:"code"`
	Description            string   `json:"description"`
	Creator                string   `json:"creator"`
	Ours                   bool     `json:"ours"`
	Category               string   `json:"category"`
	Health                 *float64 `json:"health"`
	RecentProjects         int64    `json:"recentProjects"`
	PreviousRecentProjects *int64   `json:"previousRecentProjects"`
	RecentProjectsChange   *int64   `json:"recentProjectsChange"`
	Rank                   int      `json:"rank"`
	PreviousRank           *int     `json:"previousRank"`
}

type popularCategory struct {
	Category  string    `json:"category"`
	Count     int       `json:"count"`
	FetchedAt time.Time `json:"-"`
}

type popularResponse struct {
	FetchedAt   *time.Time        `json:"fetchedAt"`
	PreviousDay *string           `json:"previousDay"`
	Categories  []popularCategory `json:"categories"`
	Total       int               `json:"total"`
	Page        int               `json:"page"`
	PageSize    int               `json:"pageSize"`
	Templates   []popularTemplate `json:"templates"`
}

// Keep every listing, including built-ins and same-name templates. Like
// Research, file a missing Railway category under Other.
const popularListingsSQL = `WITH listings AS (
	SELECT id, name, code, description, creator, workspace_id, health, recent_projects, fetched_at,
		coalesce(nullif(trim(category), ''), 'Other') AS category,
		contains(lower(concat_ws(' ', name, code, creator)), lower(?)) AS matches
	FROM market_templates
)`

// Only these expressions can enter ORDER BY. A leading minus reverses the
// order, as on the Templates page. Missing scores and creators stay last.
var popularSortColumns = map[string]string{
	"rank":                   "rank",
	"previousRank":           "previous_rank",
	"name":                   "lower(coalesce(nullif(name, ''), code))",
	"creator":                "lower(nullif(creator, ''))",
	"category":               "lower(category)",
	"health":                 "health",
	"recentProjects":         "recent_projects",
	"previousRecentProjects": "previous_recent_projects",
	"recentProjectsChange":   "recent_projects_change",
}

func handlePopular(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		params := r.URL.Query()
		category, search := params.Get("category"), strings.TrimSpace(params.Get("q"))
		sort := params.Get("sort")
		if sort == "" {
			sort = "-recentProjects"
		}
		order, ok := popularSortColumns[strings.TrimPrefix(sort, "-")]
		if !ok {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unknown sort column"})
			return
		}
		if strings.HasPrefix(sort, "-") {
			order += " DESC"
		}
		page := 1
		if v := params.Get("page"); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil || n < 1 {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "page must be a positive integer"})
				return
			}
			page = n
		}

		resp := popularResponse{PageSize: popularPageSize, Categories: []popularCategory{}, Templates: []popularTemplate{}}
		// Read counts and rows from the same snapshot, even during the daily replacement.
		err := db.WithContext(r.Context()).Transaction(func(tx *gorm.DB) error {
			// A search changes the counts but leaves every category available.
			if err := tx.Raw(popularListingsSQL+`
				SELECT category, count(*) FILTER (WHERE matches) AS count, max(fetched_at) AS fetched_at
				FROM listings GROUP BY category ORDER BY category`, search).Scan(&resp.Categories).Error; err != nil {
				return err
			}
			if len(resp.Categories) > 0 {
				resp.FetchedAt = &resp.Categories[0].FetchedAt
				// Compare against the last saved UTC day before this snapshot.
				// A missed day or a second fetch today must not change the baseline.
				if err := tx.Raw("SELECT max(day) FROM market_days WHERE day < ?",
					resp.FetchedAt.UTC().Format(time.DateOnly)).Scan(&resp.PreviousDay).Error; err != nil {
					return err
				}
			}
			for _, c := range resp.Categories {
				if category == "" || category == c.Category {
					resp.Total += c.Count
				}
			}
			resp.Page = min(page, max(1, (resp.Total+popularPageSize-1)/popularPageSize))
			if resp.Total == 0 {
				return nil
			}
			// Search within the ranking so finding a template preserves its
			// position. Ties share a rank and have a stable order across pages.
			// As in ourMarketWorkspaces, use the whole marketplace to identify
			// new listings from our workspace before their first hourly sample.
			// A category move keeps the listing's previous project count,
			// but only listings already in this tab had a rank here.
			return tx.Raw(popularListingsSQL+`,
				prior AS (
					SELECT template_id, recent_projects AS previous_recent_projects,
						(? = '' OR coalesce(nullif(trim(category), ''), 'Other') = ?) AS in_tab
					FROM market_days WHERE day = ?
				),
				prior_ranked AS (
					SELECT template_id, previous_recent_projects,
						CASE WHEN in_tab THEN rank() OVER (PARTITION BY in_tab ORDER BY previous_recent_projects DESC) END AS previous_rank
					FROM prior
				),
				sampled AS (SELECT DISTINCT template_id FROM template_snapshots),
				our_workspaces AS (
					SELECT workspace_id FROM listings
					WHERE workspace_id <> '' AND id IN (SELECT template_id FROM sampled)
				)
				SELECT id, name, code, description, creator, category, health, recent_projects, rank, previous_rank,
					previous_recent_projects, recent_projects - previous_recent_projects AS recent_projects_change,
					id IN (SELECT template_id FROM sampled) OR workspace_id IN (SELECT workspace_id FROM our_workspaces) AS ours
				FROM (
					SELECT *, rank() OVER (ORDER BY recent_projects DESC) AS rank
					FROM listings WHERE ? = '' OR category = ?
				) ranked
				LEFT JOIN prior_ranked ON prior_ranked.template_id = ranked.id
				WHERE matches
				ORDER BY `+order+` NULLS LAST, rank, lower(name), code, id LIMIT ? OFFSET ?`,
				search, category, category, resp.PreviousDay, category, category,
				popularPageSize, (resp.Page-1)*popularPageSize).Scan(&resp.Templates).Error
		})
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, resp)
	}
}
