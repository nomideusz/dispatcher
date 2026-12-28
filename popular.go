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
	ID             string `json:"id"`
	Name           string `json:"name"`
	Code           string `json:"code"`
	Description    string `json:"description"`
	Creator        string `json:"creator"`
	Category       string `json:"category"`
	RecentProjects int64  `json:"recentProjects"`
	Rank           int    `json:"rank"`
}

type popularCategory struct {
	Category  string    `json:"category"`
	Count     int       `json:"count"`
	FetchedAt time.Time `json:"-"`
}

type popularResponse struct {
	FetchedAt  *time.Time        `json:"fetchedAt"`
	Categories []popularCategory `json:"categories"`
	Total      int               `json:"total"`
	Page       int               `json:"page"`
	PageSize   int               `json:"pageSize"`
	Templates  []popularTemplate `json:"templates"`
}

// Keep every listing, including built-ins and same-name templates. Like
// Research, file a missing Railway category under Other.
const popularListingsSQL = `WITH listings AS (
	SELECT id, name, code, description, creator, recent_projects, fetched_at,
		coalesce(nullif(trim(category), ''), 'Other') AS category,
		contains(lower(concat_ws(' ', name, code, creator)), lower(?)) AS matches
	FROM market_templates
)`

func handlePopular(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		params := r.URL.Query()
		category, search := params.Get("category"), strings.TrimSpace(params.Get("q"))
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
			return tx.Raw(popularListingsSQL+`
				SELECT id, name, code, description, creator, category, recent_projects, rank
				FROM (
					SELECT *, rank() OVER (ORDER BY recent_projects DESC) AS rank
					FROM listings WHERE ? = '' OR category = ?
				) ranked
				WHERE matches ORDER BY rank, lower(name), code, id LIMIT ? OFFSET ?`,
				search, category, category, popularPageSize, (resp.Page-1)*popularPageSize).Scan(&resp.Templates).Error
		})
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, resp)
	}
}
