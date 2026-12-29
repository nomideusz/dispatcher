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
	CategoryRank           int      `json:"categoryRank"`
	Languages              []string `json:"languages" gorm:"serializer:json"`
	Health                 *float64 `json:"health"`
	RecentProjects         int64    `json:"recentProjects"`
	PreviousRecentProjects *int64   `json:"previousRecentProjects"`
	RecentProjectsChange   *int64   `json:"recentProjectsChange"`
	Rank                   int      `json:"rank"`
	PreviousRank           *int     `json:"previousRank"`
}

type popularCategory struct {
	Category    string    `json:"category"`
	Count       int       `json:"count"`
	TopByRecent int       `json:"topByRecent"`
	FetchedAt   time.Time `json:"-"`
}

type popularLanguage struct {
	Language string `json:"language"`
	Count    int    `json:"count"`
}

type popularSearchMatch struct {
	SampledAt  time.Time `json:"sampledAt"`
	Position   int       `json:"position"`
	TemplateID string    `json:"templateId"`
	Category   string    `json:"category"`
}

type popularResponse struct {
	FetchedAt   *time.Time           `json:"fetchedAt"`
	PreviousDay *string              `json:"previousDay"`
	Categories  []popularCategory    `json:"categories"`
	Languages   []popularLanguage    `json:"languages"`
	Search      []popularSearchMatch `json:"search"`
	Total       int                  `json:"total"`
	Page        int                  `json:"page"`
	PageSize    int                  `json:"pageSize"`
	Templates   []popularTemplate    `json:"templates"`
}

// Keep every listing, including built-ins and same-name templates. Like
// Research, file a missing Railway category under Other. Identify ours from
// the whole marketplace so filters can't hide a sampled workspace member.
const popularListingsSQL = `WITH
sampled AS (SELECT DISTINCT template_id FROM template_snapshots),
our_workspaces AS (
	SELECT workspace_id FROM market_templates
	WHERE workspace_id <> '' AND id IN (SELECT template_id FROM sampled)
),
listings AS (
	SELECT id, name, code, description, creator, languages, health, recent_projects, fetched_at,
		id IN (SELECT template_id FROM sampled) OR workspace_id IN (SELECT workspace_id FROM our_workspaces) AS ours,
		coalesce(nullif(trim(category), ''), 'Other') AS category,
		CASE WHEN @railway THEN id IN @ids
			ELSE contains(lower(concat_ws(' ', name, code, creator)), lower(@search)) END
		AND CASE WHEN @language = '' THEN true WHEN @language = 'none' THEN languages = '[]'
			ELSE list_contains(json_extract_string(lower(languages), '$[*]'), lower(@language)) END AS matches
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
	"categoryRank":           "category_rank",
	"health":                 "health",
	"recentProjects":         "recent_projects",
	"previousRecentProjects": "previous_recent_projects",
	"recentProjectsChange":   "recent_projects_change",
}

func handlePopular(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		params := r.URL.Query()
		category, search := params.Get("category"), strings.TrimSpace(params.Get("q"))
		language, ours := strings.TrimSpace(params.Get("language")), params.Get("ours") == "1"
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

		resp := popularResponse{
			PageSize: popularPageSize, Categories: []popularCategory{}, Templates: []popularTemplate{},
			Languages: []popularLanguage{}, Search: []popularSearchMatch{},
		}
		// Read counts and rows from the same snapshot, even during the daily replacement.
		err := db.WithContext(r.Context()).Transaction(func(tx *gorm.DB) error {
			// Railway search matches fields beyond our local text filter.
			// Keep its measured positions independent of every table filter.
			if keyword := normalizeKeyword(search); keyword != "" {
				if err := tx.Raw(`
					SELECT s.sampled_at, s.position, s.template_id,
						CASE WHEN m.id IS NULL THEN 'Unknown' ELSE coalesce(nullif(trim(m.category), ''), 'Other') END AS category
					FROM search_ranks s LEFT JOIN market_templates m ON m.id = s.template_id
					WHERE s.sampled_at = (SELECT max(sampled_at) FROM search_ranks)
						AND s.query = ? AND s.position > 0 ORDER BY s.position`, keyword).Scan(&resp.Search).Error; err != nil {
					return err
				}
			}
			ids := make([]string, len(resp.Search))
			for i, match := range resp.Search {
				ids[i] = match.TemplateID
			}
			args := map[string]any{
				"search": search, "language": language, "category": category, "ours": ours,
				"railway": params.Get("source") == "railway", "ids": ids,
			}
			// Keep the comparison across all categories and creators even
			// while inspecting one tab, our own listings or a later page.
			if err := tx.Raw(popularListingsSQL+`,
				leaders AS (
					SELECT id FROM listings WHERE matches
					ORDER BY recent_projects DESC, lower(name), code, id LIMIT 10
				)
				SELECT category, count(*) FILTER (WHERE matches AND (NOT @ours OR ours)) AS count,
					count(leaders.id) AS top_by_recent, max(fetched_at) AS fetched_at
				FROM listings LEFT JOIN leaders USING (id) GROUP BY category ORDER BY category`, args).Scan(&resp.Categories).Error; err != nil {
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
			// The language menu covers the whole snapshot. Count each
			// template once per language, including multi-service listings.
			if err := tx.Raw(`
				SELECT language, count(DISTINCT id) AS count FROM (
					SELECT id, unnest(json_extract_string(languages, '$[*]')) AS language FROM market_templates
				) GROUP BY language ORDER BY lower(language)`).Scan(&resp.Languages).Error; err != nil {
				return err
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
			// A category move keeps the listing's previous project count,
			// but only listings already in this tab had a rank here.
			args["day"] = resp.PreviousDay
			args["limit"] = popularPageSize
			args["offset"] = (resp.Page - 1) * popularPageSize
			return tx.Raw(popularListingsSQL+`,
				prior AS (
					SELECT template_id, recent_projects AS previous_recent_projects,
						(@category = '' OR coalesce(nullif(trim(category), ''), 'Other') = @category) AS in_tab
					FROM market_days WHERE day = @day
				),
				prior_ranked AS (
					SELECT template_id, previous_recent_projects,
						CASE WHEN in_tab THEN rank() OVER (PARTITION BY in_tab ORDER BY previous_recent_projects DESC) END AS previous_rank
					FROM prior
				)
				SELECT id, name, code, description, creator, category, category_rank, languages, ours,
					health, recent_projects, rank, previous_rank, previous_recent_projects,
					recent_projects - previous_recent_projects AS recent_projects_change
				FROM (
					SELECT *, rank() OVER (ORDER BY recent_projects DESC) AS rank,
						rank() OVER (PARTITION BY category ORDER BY recent_projects DESC) AS category_rank
					FROM listings WHERE @category = '' OR category = @category
				) ranked
				LEFT JOIN prior_ranked ON prior_ranked.template_id = ranked.id
				WHERE matches AND (NOT @ours OR ours)
				ORDER BY `+order+` NULLS LAST, rank, lower(name), code, id LIMIT @limit OFFSET @offset`, args).Scan(&resp.Templates).Error
		})
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, resp)
	}
}
