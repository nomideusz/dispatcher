package main

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"strings"
	"sync"
	"time"

	duckdb "github.com/vogo/duckdb/v2"
	"gorm.io/gorm"
)

type RailwayCredentials struct {
	ID             uint      `gorm:"primaryKey" json:"id"`
	ClientID       string    `json:"clientId"`
	ClientSecret   string    `json:"clientSecret"`
	AccessToken    string    `json:"accessToken"`
	RefreshToken   string    `json:"refreshToken"`
	TokenExpiresAt time.Time `json:"tokenExpiresAt"`
	CreatedAt      time.Time `json:"createdAt"`
}

// TemplateSnapshot is one point-in-time observation of a workspace template,
// appended on every poll so payout/usage can be charted over time.
type TemplateSnapshot struct {
	ID         uint      `gorm:"primaryKey" json:"id"`
	SampledAt  time.Time `json:"sampledAt"`
	TemplateID string    `json:"templateId"`
	Name       string    `json:"name"`
	Code       string    `json:"code"`
	Status     string    `json:"status"`
	// Nil before listing changes were collected. Empty strings are observed removals.
	ListingDescription *string `json:"-"`
	ListingImage       *string `json:"-"`
	// PublishedAt is Railway's Template.createdAt (the API has no separate
	// publishedAt). Nil on snapshots taken before the field was collected.
	PublishedAt *time.Time `json:"publishedAt"`

	// Complete response from Railway's templateMetrics query. Pointers keep
	// unpublished templates (for which Railway exposes no metrics) distinct
	// from genuine zero values, and distinguish new snapshots from legacy rows.
	TotalDeployments        *int64   `json:"totalDeployments"`
	ActiveDeployments       *int64   `json:"activeDeployments"`
	DeploymentsLast90Days   *int64   `json:"deploymentsLast90Days"`
	TotalEarnings           *float64 `json:"totalEarnings"`
	EarningsLast90Days      *float64 `json:"earningsLast90Days"`
	EarningsLast30Days      *float64 `json:"earningsLast30Days"`
	TemplateHealth          *float64 `json:"templateHealth"`
	SupportHealth           *float64 `json:"supportHealth"`
	EligibleForSupportBonus *bool    `json:"eligibleForSupportBonus"`

	// Services is how many services the template defines, from its
	// serializedConfig; 0 on snapshots taken before it was recorded.
	Services int64 `json:"services"`

	// Legacy columns retained for existing databases and external queries. New
	// snapshots mirror the authoritative templateMetrics values into them.
	Health         *float64 `json:"health"`
	SupportSolved  *float64 `json:"supportSolved"`
	SupportCsat    *float64 `json:"supportCsat"`
	Projects       int64    `json:"projects"`
	RecentProjects int64    `json:"recentProjects"`
	ActiveProjects int64    `json:"activeProjects"`
	TotalPayout    float64  `json:"totalPayout"`
}

func pointerTo[T any](value T) *T {
	return &value
}

// Payout is one withdrawal mirrored from Railway. Railway stays the source of
// truth, but its history is a paginated connection with no aggregate resolver,
// so it is synced into DuckDB and every read (chart, table, totals) is served
// from here.
type Payout struct {
	// ID is Railway's withdrawal id. Credit payouts carry no id of their own,
	// so they get a deterministic synthetic one (see payoutRowID) — re-syncing
	// the same credit updates its row instead of duplicating it.
	ID          string    `gorm:"primaryKey" json:"id"`
	CreatedAt   time.Time `json:"createdAt"`
	AmountCents int64     `json:"amountCents"`
	Status      string    `json:"status"`
	Kind        string    `json:"kind"`        // "cash" | "credits"; "accrual" rows are derived, never stored (see loadAccruals)
	Destination string    `json:"destination"` // "Bank ••8149", "Railway credits"
	// TemplateID/TemplateName are filled in by attributePayouts once a credit
	// payout has been matched to the template that earned it. Empty while the
	// match is pending; "unknown" when the matcher gave up (see attribute.go).
	TemplateID   string    `json:"templateId"`
	TemplateName string    `json:"templateName"`
	AccountID    string    `json:"-"`
	SyncedAt     time.Time `json:"-"`
	// billedAfter is when an accrual's billing window opens (see
	// loadAccruals); unexported, so neither stored nor served.
	billedAfter time.Time
}

// autoWithdrawSettingsID is the fixed primary key of the singleton settings
// row, seeded on startup so writes are plain updates.
const autoWithdrawSettingsID uint = 1

// AutoWithdrawSettings is the single-row config for the auto-withdraw job,
// serialized as-is to the settings API. Enabled drives the cron, with
// WithdrawalAccountID naming where the payout goes and Schedule (a standard
// cron spec, UTC) saying when it runs.
type AutoWithdrawSettings struct {
	ID                  uint      `gorm:"primaryKey" json:"-"`
	Enabled             bool      `json:"enabled"`
	WithdrawalAccountID string    `json:"withdrawalAccountId"`
	Schedule            string    `json:"schedule"`
	UpdatedAt           time.Time `json:"-"`
}

type NotificationTarget struct {
	ID   uint   `gorm:"primaryKey" json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"`
	URL  string `json:"url"`
	// HeadersJSON stores a JSON-encoded map[string]string for DuckDB/GORM.
	// The notification API exposes it as a "headers" object.
	HeadersJSON  string `json:"-"`
	BodyTemplate string `json:"bodyTemplate"`
	Enabled      bool   `json:"enabled"`

	OnPayout        bool      `json:"onPayout"`
	OnHealthDrop    bool      `json:"onHealthDrop"`
	OnWeeklySummary bool      `json:"onWeeklySummary"`
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

// dbMemory caps DuckDB's own memory. Left alone it takes 80% of the
// container's limit, which beside the Go heap's GOMEMLIMIT was more than the
// container had: the kernel killed the app on Yoga on 26 Dec 2026.
// DB_MEMORY_LIMIT overrides it.
const dbMemory = "350MB"

// dbQueries is how many queries run at once; the rest wait. Any one of them
// fits in dbMemory, but a page load beside the startup jobs didn't, and
// DuckDB then fails the query. Two made the health check wait 13 seconds.
// Code inside a transaction must use its tx: another query on db from there
// can wait for the connection the transaction holds.
const dbQueries = 3

func openDB(dsn string) *gorm.DB {
	db, err := gorm.Open(duckdb.Open(dsn), &gorm.Config{})
	if err != nil {
		log.Fatalf("open database %s: %v", dsn, err)
	}
	pool, err := db.DB()
	if err != nil {
		log.Fatalf("open database %s: %v", dsn, err)
	}
	pool.SetMaxOpenConns(dbQueries)
	limit := cmp.Or(os.Getenv("DB_MEMORY_LIMIT"), dbMemory)
	if err := db.Exec("SET memory_limit = '" + strings.ReplaceAll(limit, "'", "''") + "'").Error; err != nil {
		log.Fatalf("limit database memory to %s: %v", limit, err)
	}
	// Hands freed memory back to the system. Without it the app sat at some
	// 250 MB more than Go and DuckDB used.
	if err := db.Exec("SET allocator_background_threads = true").Error; err != nil {
		log.Fatalf("release database memory: %v", err)
	}
	if err := db.AutoMigrate(&RailwayCredentials{}, &TemplateSnapshot{}, &AutoWithdrawSettings{}, &NotificationTarget{}, &Payout{}, &ServiceImage{}, &ArchivedRepo{}, &TemplateRepo{}, &TemplateKind{}, &TemplateOrigin{}, &TemplateFix{}, &TemplateUrgent{}, &TemplateUpgrade{}, &VerdictCheckpoint{}, &SignalCheckpoint{}, &MarketTemplate{}, &CandidateMark{}, &Proposal{}, &SearchRank{}, &SearchKeyword{}, &EarningSnapshot{}, &ReadmeLink{}, &AutoRun{}, &ResearchNote{}, &WatchedCreator{}, &MarketDay{}); err != nil {
		log.Fatalf("migrate database: %v", err)
	}
	// Snapshots taken before templateMetrics was collected recorded the same
	// lifetime figure as workspaceTemplates.totalPayout. Carry it into
	// total_earnings so charts and payout attribution reach back through them.
	if err := db.Exec(`UPDATE template_snapshots SET total_earnings = total_payout
		WHERE total_earnings IS NULL AND status = 'PUBLISHED'`).Error; err != nil {
		log.Fatalf("backfill legacy earnings: %v", err)
	}
	// Snapshots before 2026-11-08 took templateMetrics' 100 for templates
	// nobody ran, which the marketplace leaves unscored. A template with no
	// active projects has never had a public score, so clear those.
	if err := db.Exec(`UPDATE template_snapshots SET template_health = NULL, health = NULL
		WHERE active_projects = 0 AND (template_health IS NOT NULL OR health IS NOT NULL)`).Error; err != nil {
		log.Fatalf("clear unscored health: %v", err)
	}
	// Seed the singleton settings row so later saves are plain updates (GORM's
	// Save does not insert a missing primary key).
	if err := db.Where(AutoWithdrawSettings{ID: autoWithdrawSettingsID}).
		FirstOrCreate(&AutoWithdrawSettings{ID: autoWithdrawSettingsID}).Error; err != nil {
		log.Fatalf("seed auto-withdraw settings: %v", err)
	}
	// AutoMigrate re-alters columns on every startup, and DuckDB cannot
	// replay ALTER TABLE entries from the WAL (internal GetDefaultDatabase
	// error). Checkpoint so they never survive an unclean shutdown.
	if err := db.Exec("CHECKPOINT").Error; err != nil {
		log.Fatalf("checkpoint database: %v", err)
	}
	// After the checkpoint: a failed seed must not leave ALTERs in the WAL,
	// and it only loses the defaults.
	if err := seedTemplateKinds(db); err != nil {
		log.Printf("seed template kinds: %v", err)
	}
	if err := seedCandidateMarks(db); err != nil {
		log.Printf("seed candidates: %v", err)
	}
	return db
}

// loadAutoWithdrawSettings returns the singleton settings row (always present
// after openDB seeds it). Rows written before the schedule existed have an
// empty spec, so normalize to the default here rather than migrating.
func loadAutoWithdrawSettings(ctx context.Context, db *gorm.DB) (AutoWithdrawSettings, error) {
	s, err := gorm.G[AutoWithdrawSettings](db).Where("id = ?", autoWithdrawSettingsID).First(ctx)
	if err == nil && s.Schedule == "" {
		s.Schedule = defaultAutoWithdrawSpec
	}
	return s, err
}

// saveAutoWithdrawSettings writes every field (including false booleans, which
// Updates would skip) to the singleton row.
func saveAutoWithdrawSettings(ctx context.Context, db *gorm.DB, s AutoWithdrawSettings) error {
	s.ID = autoWithdrawSettingsID
	s.UpdatedAt = time.Now().UTC()
	return db.WithContext(ctx).Save(&s).Error
}

func saveToken(ctx context.Context, db *gorm.DB, id uint, tok tokenResponse) error {
	// Updates skips zero-value fields, so a refresh response without a
	// rotated refresh_token keeps the stored one.
	_, err := gorm.G[RailwayCredentials](db).Where("id = ?", id).Updates(ctx, RailwayCredentials{
		AccessToken:    tok.AccessToken,
		RefreshToken:   tok.RefreshToken,
		TokenExpiresAt: time.Now().Add(time.Duration(tok.ExpiresIn) * time.Second),
	})
	return err
}

// workspaceToken returns a valid access token for background work,
// refreshing and persisting it when the stored one is near expiry.
// workspaceTokenMu serializes background jobs that start on the same tick
// (hourly snapshots, auto-withdraw, the upgrade check) so only one of them
// spends the refresh token and the rest read the saved result.
var workspaceTokenMu sync.Mutex

func workspaceToken(ctx context.Context, db *gorm.DB) (string, error) {
	workspaceTokenMu.Lock()
	defer workspaceTokenMu.Unlock()
	creds, err := gorm.G[RailwayCredentials](db).First(ctx)
	if err != nil {
		return "", fmt.Errorf("load railway credentials: %w", err)
	}
	if creds.AccessToken != "" && time.Now().Before(creds.TokenExpiresAt.Add(-time.Minute)) {
		return creds.AccessToken, nil
	}
	if creds.RefreshToken == "" {
		return "", fmt.Errorf("no token stored, complete login at /api/auth/redirect")
	}
	tok, err := refreshAccessToken(ctx, creds)
	if err != nil {
		forgetRevokedClient(ctx, db, creds.ID, err)
		return "", err
	}
	if err := saveToken(ctx, db, creds.ID, tok); err != nil {
		return "", err
	}
	return tok.AccessToken, nil
}

// forgetRevokedClient deletes the stored OAuth client once Railway has
// revoked it, so the next login at /api/auth/redirect registers a new one
// instead of retrying dead credentials forever.
func forgetRevokedClient(ctx context.Context, db *gorm.DB, id uint, err error) {
	if !errors.Is(err, errClientRevoked) {
		return
	}
	if _, err := gorm.G[RailwayCredentials](db).Where("id = ?", id).Delete(ctx); err != nil {
		log.Printf("forget revoked Railway client: %v", err)
		return
	}
	log.Printf("Railway revoked the OAuth client; log in again at /api/auth/redirect to register a new one")
}
