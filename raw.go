package main

import (
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"dispatcher/internal/rawdata"

	"gorm.io/gorm"
)

// Window parsing and the response envelope follow ThallesP/dispatcher #12.

const (
	defaultRawLimit = 1000
	maxRawLimit     = 10000
	// maxRawDays bounds ?days= at roughly ten years.
	maxRawDays = 3650
)

type rawQuery struct {
	Since  *time.Time
	Until  *time.Time
	Limit  int
	Offset int
}

type rawResponse[T any] struct {
	Rows  []T `json:"rows"`
	Count int `json:"count"`
	// Truncated means more rows matched than limit allowed. The newest are
	// kept, so narrow the window or raise limit to reach older ones.
	Truncated bool `json:"truncated"`
}

// parseRawQuery reads the filters every raw endpoint shares: ?days=N or
// ?since= (mutually exclusive), ?until=, and ?limit=. Times take RFC 3339 or
// a plain YYYY-MM-DD date (UTC midnight).
func parseRawQuery(values url.Values, now time.Time) (rawQuery, error) {
	q := rawQuery{Limit: defaultRawLimit}
	if v := values.Get("limit"); v != "" {
		limit, err := strconv.Atoi(v)
		if err != nil || limit < 1 || limit > maxRawLimit {
			return q, fmt.Errorf("limit must be between 1 and %d", maxRawLimit)
		}
		q.Limit = limit
	}
	if v := values.Get("offset"); v != "" {
		offset, err := strconv.ParseInt(v, 10, 32)
		if err != nil || offset < 0 {
			return q, errors.New("offset must be a non-negative integer")
		}
		q.Offset = int(offset)
	}
	if v := values.Get("days"); v != "" {
		if values.Get("since") != "" {
			return q, errors.New("pass days or since, not both")
		}
		days, err := strconv.Atoi(v)
		if err != nil || days < 1 || days > maxRawDays {
			return q, fmt.Errorf("days must be between 1 and %d", maxRawDays)
		}
		since := now.AddDate(0, 0, -days)
		q.Since = &since
	}
	for name, dst := range map[string]**time.Time{"since": &q.Since, "until": &q.Until} {
		v := values.Get(name)
		if v == "" {
			continue
		}
		t, err := parseRawTime(v)
		if err != nil {
			return q, fmt.Errorf("%s must be an RFC 3339 time or a YYYY-MM-DD date", name)
		}
		*dst = &t
	}
	if q.Since != nil && q.Until != nil && !q.Since.Before(*q.Until) {
		return q, errors.New("since must be before until")
	}
	return q, nil
}

func parseRawTime(v string) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339, v); err == nil {
		return t.UTC(), nil
	}
	return time.Parse(time.DateOnly, v)
}

// apply scopes tx to the window on column and fetches one row past the limit,
// which is how newRawResponse tells a full page from a truncated one.
func (q rawQuery) apply(tx *gorm.DB, column string) *gorm.DB {
	if q.Since != nil {
		tx = tx.Where(column+" >= ?", *q.Since)
	}
	if q.Until != nil {
		tx = tx.Where(column+" < ?", *q.Until)
	}
	return tx.Order(column + " DESC").Limit(q.Limit + 1).Offset(q.Offset)
}

func newRawResponse[T any](rows []T, limit int) rawResponse[T] {
	truncated := len(rows) > limit
	if truncated {
		rows = rows[:limit]
	}
	return rawResponse[T]{Rows: rows, Count: len(rows), Truncated: truncated}
}

// Daily observations have only a UTC date. Compare them as midnight UTC.
// --days includes the current (possibly incomplete) day.
func (q rawQuery) dates(days bool) (string, string) {
	start, end := "0001-01-01", "9999-12-31"
	ceil := func(t time.Time) string {
		if !t.Equal(t.Truncate(24 * time.Hour)) {
			t = t.AddDate(0, 0, 1)
		}
		return t.Format(time.DateOnly)
	}
	if q.Since != nil {
		start = ceil(*q.Since)
		if days {
			start = q.Since.AddDate(0, 0, 1).Format(time.DateOnly)
		}
	}
	if q.Until != nil {
		end = ceil(*q.Until)
	}
	return start, end
}

// Resolve a code once, before filtering the history, to follow renames.
// The data source determines which templates (including competitors) exist.
func rawTemplateID(db *gorm.DB, dataset, ref string) (string, error) {
	if ref == "" {
		return "", nil
	}
	table, at := "template_snapshots", "sampled_at"
	switch dataset {
	case "search":
		table = "search_ranks"
	case "market":
		table, at = "market_days", "day"
	}
	var ids []string
	err := db.Table(table).Where("(template_id = ? OR code = ?) AND template_id <> ''", ref, ref).
		Order(at+" DESC, template_id").Limit(1).Pluck("template_id", &ids).Error
	if err != nil {
		return "", err
	}
	if len(ids) == 0 {
		return "", gorm.ErrRecordNotFound
	}
	return ids[0], nil
}

func rawRows[T any](tx *gorm.DB, limit int) (any, error) {
	rows := []T{}
	if err := tx.Scan(&rows).Error; err != nil {
		return nil, err
	}
	return newRawResponse(rows, limit), nil
}

func handleRaw(db *gorm.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		dataset := r.PathValue("dataset")
		values, err := url.ParseQuery(r.URL.RawQuery)
		if err == nil {
			err = rawdata.Validate(dataset, values)
		}
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		q, err := parseRawQuery(values, time.Now().UTC())
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		result, err := q.read(db.WithContext(r.Context()), dataset, values)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "template not found"})
			return
		}
		if err != nil {
			log.Printf("raw %s: %v", dataset, err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not read history"})
			return
		}
		writeJSON(w, http.StatusOK, result)
	}
}

func (q rawQuery) read(db *gorm.DB, dataset string, v url.Values) (any, error) {
	start, end := q.dates(v.Has("days"))
	if dataset == "experiments" {
		return q.experiments(db, v, start, end)
	}
	id, err := rawTemplateID(db, dataset, v.Get("template"))
	if err != nil {
		return nil, err
	}
	tx := db
	if id != "" {
		tx = tx.Where("template_id = ?", id)
	}
	switch dataset {
	case "snapshots":
		return rawRows[TemplateSnapshot](q.apply(tx.Model(&TemplateSnapshot{}), "sampled_at").Order("id DESC"), q.Limit)
	case "payouts":
		return rawRows[Payout](q.apply(tx.Model(&Payout{}), "created_at").Order("id DESC"), q.Limit)
	case "search":
		if query := v.Get("query"); query != "" {
			tx = tx.Where("lower(query) = lower(?)", query)
		}
		return rawRows[SearchRank](q.apply(tx.Model(&SearchRank{}), "sampled_at").Order("query, position, id DESC"), q.Limit)
	case "market":
		// Apply workspace and template filters outside the rank windows.
		if workspace := v.Get("workspace"); workspace != "" {
			tx = tx.Where("workspace_id = ?", workspace)
		}
		tx = tx.Table("(?) AS ranked_market", db.Raw(marketRanksSQL, start, end)).
			Order("day DESC, template_id").Limit(q.Limit + 1).Offset(q.Offset)
		return rawRows[rawMarketDay](tx, q.Limit)
	case "changes":
		return q.changes(db, id)
	}
	return nil, errors.New("unsupported dataset")
}

type rawMarketDay struct {
	MarketDay
	CFirst int  `json:"catalogFirst"`
	CLast  int  `json:"catalogLast"`
	PFirst *int `json:"popularFirst"`
	PLast  *int `json:"popularLast"`
}

type rawChange struct {
	ID             uint      `json:"id"`
	SampledAt      time.Time `json:"sampledAt"`
	PreviousAt     time.Time `json:"previousAt"`
	TemplateID     string    `json:"templateId"`
	Code           string    `json:"code"`
	OldCode        string    `json:"oldCode"`
	Name           string    `json:"name"`
	OldName        string    `json:"oldName"`
	Description    *string   `json:"description"`
	OldDescription *string   `json:"oldDescription"`
	Image          *string   `json:"image"`
	OldImage       *string   `json:"oldImage"`
}

func (q rawQuery) changes(db *gorm.DB, id string) (any, error) {
	// LAG must see the preceding published reading even when it lies
	// outside the export window. A null value means we weren't tracking
	// the field yet, whereas an empty string is an observed removal.
	samples := db.Table("template_snapshots").Where("status = 'PUBLISHED'")
	if id != "" {
		samples = samples.Where("template_id = ?", id)
	}
	if q.Until != nil {
		samples = samples.Where("sampled_at < ?", *q.Until)
	}
	history := db.Raw(`
        SELECT id, sampled_at, template_id, code, name,
          listing_description AS description, listing_image AS image,
          lag(sampled_at) OVER w AS previous_at,
          lag(code) OVER w AS old_code, lag(name) OVER w AS old_name,
          lag(listing_description) OVER w AS old_description,
          lag(listing_image) OVER w AS old_image
        FROM (?) s WINDOW w AS (PARTITION BY template_id ORDER BY sampled_at, id)`, samples)
	changes := db.Table("(?) AS history", history).
		Where("name <> old_name OR code <> old_code OR description <> old_description OR image <> old_image")
	return rawRows[rawChange](q.apply(changes, "sampled_at").Order("id DESC"), q.Limit)
}

func (q rawQuery) experiments(db *gorm.DB, v url.Values, start, end string) (any, error) {
	var notes []ResearchNote
	if err := db.Where("kind = 'experiment'").Order("id DESC").Find(&notes).Error; err != nil {
		return nil, err
	}
	ref, query := v.Get("template"), v.Get("query")
	codes := map[string]bool{ref: true}
	if ref != "" {
		var aliases []string
		// Notebook rows can predate our first snapshot. An exact code
		// still works when no historical template ID is available.
		id, err := rawTemplateID(db, "snapshots", ref)
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}
		if id != "" {
			if err := db.Model(&TemplateSnapshot{}).Where("template_id = ?", id).Distinct("code").Pluck("code", &aliases).Error; err != nil {
				return nil, err
			}
		}
		for _, code := range aliases {
			codes[code] = true
		}
	}
	rows := []experimentEdit{}
	for _, e := range experimentEdits(notes) {
		if e.Date >= start && e.Date < end && (ref == "" || codes[e.Code]) && (query == "" || strings.EqualFold(query, e.Query)) {
			rows = append(rows, e)
		}
	}
	slices.SortStableFunc(rows, func(a, b experimentEdit) int { return strings.Compare(b.Date, a.Date) })
	return newRawResponse(rows[min(q.Offset, len(rows)):], q.Limit), nil
}
