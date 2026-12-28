package main

import (
	"log"
	"net/http"
	"os"
	"time"

	"github.com/joho/godotenv"
)

func main() {
	godotenv.Load()

	dsn := os.Getenv("DB_PATH")
	if dsn == "" {
		dsn = "dispatcher.duckdb"
	}
	db := openDB(dsn)
	fitter := &healthFitter{}
	startCrons(db, func() { fitter.warm(db) })

	mux := http.NewServeMux()
	auth := requireAuth(db)

	mux.HandleFunc("GET /api/health", handleHealth(db))
	mux.HandleFunc("GET /api/catalog", handleCatalog(db))
	mux.HandleFunc("GET /api/auth/redirect", handleAuthRedirect(db))
	mux.HandleFunc("GET /api/auth/callback", handleAuthCallback(db))
	mux.HandleFunc("POST /api/auth/cli/start", handleCLIAuthStart(db))
	mux.HandleFunc("POST /api/auth/cli/exchange", handleCLIAuthExchange)
	mux.Handle("GET /api/auth/me", auth(http.HandlerFunc(handleAuthMe)))
	mux.HandleFunc("POST /api/auth/logout", handleAuthLogout)
	mux.Handle("GET /api/raw/{dataset}", auth(handleRaw(db)))
	mux.Handle("GET /api/analytics/payout", auth(handlePayoutSeries(db)))
	mux.Handle("GET /api/analytics/summary", auth(handleAnalyticsSummary(db)))
	mux.Handle("GET /api/analytics/templates", auth(handleTemplateAnalytics(db)))
	mux.Handle("GET /api/analytics/templates/{template}/projects", auth(handleTemplateProjects(db)))
	mux.Handle("GET /api/analytics/timeline", auth(handleTimeline(db)))
	mux.Handle("GET /api/analytics/impact", auth(handleImpact(db)))
	mux.Handle("GET /api/analytics/template-health", auth(handleTemplateHealth(db)))
	mux.Handle("GET /api/analytics/health-fit", auth(handleHealthFit(db, fitter)))
	mux.Handle("GET /api/analytics/verdicts", auth(handleVerdicts(db)))
	mux.Handle("GET /api/analytics/recoveries", auth(handleRecoveries(db)))
	mux.Handle("POST /api/analytics/refresh", auth(handleRefreshAnalytics(db)))
	mux.Handle("GET /api/upgrades", auth(handleUpgrades(db)))
	mux.Handle("GET /api/links", auth(handleLinks(db)))
	mux.Handle("POST /api/links/refresh", auth(handleRefreshLinks(db)))
	mux.Handle("POST /api/upgrades/refresh", auth(handleRefreshUpgrades(db)))
	mux.Handle("PUT /api/templates/{id}/kind", auth(handleSetTemplateKind(db)))
	mux.Handle("PUT /api/templates/{id}/origin", auth(handleSetTemplateOrigin(db)))
	mux.Handle("PUT /api/templates/{id}/fixed", auth(handleSetTemplateFix(db)))
	mux.Handle("PUT /api/templates/{id}/upgraded", auth(handleSetTemplateUpgraded(db)))
	mux.Handle("PUT /api/templates/{id}/urgent", auth(handleSetTemplateUrgent(db)))
	mux.Handle("GET /api/popular", auth(handlePopular(db)))
	mux.Handle("GET /api/candidates", auth(handleCandidates(db)))
	mux.Handle("PUT /api/candidates/{key}", auth(handleMarkCandidate(db)))
	mux.Handle("GET /api/proposals", auth(handleProposals(db)))
	mux.Handle("POST /api/proposals", auth(handleAddProposals(db)))
	mux.Handle("PUT /api/proposals", auth(handleAnswerProposal(db)))
	mux.Handle("DELETE /api/proposals", auth(handleRemoveProposal(db)))
	mux.Handle("GET /api/auto/runs", auth(handleAutoRuns(db)))
	mux.Handle("GET /api/auto/runs/{id}", auth(handleAutoRun(db)))
	mux.Handle("PUT /api/auto/runs", auth(handleRecordAutoRun(db)))
	mux.Handle("GET /api/search", auth(handleSearch(db)))
	mux.Handle("POST /api/search/keywords", auth(handleAddSearchKeyword(db)))
	mux.Handle("DELETE /api/search/keywords/{query}", auth(handleRemoveSearchKeyword(db)))
	mux.Handle("GET /api/research", auth(handleResearch(db)))
	mux.Handle("GET /api/research/docs/{slug}", auth(handleResearchDoc()))
	mux.Handle("POST /api/research/notes", auth(handleAddResearchNote(db)))
	mux.Handle("PUT /api/research/notes/{id}", auth(handleUpdateResearchNote(db)))
	mux.Handle("DELETE /api/research/notes/{id}", auth(handleDeleteResearchNote(db)))
	mux.Handle("GET /api/research/creators", auth(handleCreators(db)))
	mux.Handle("GET /api/research/creators/{workspace}", auth(handleCreator(db)))
	mux.Handle("PUT /api/research/creators/{workspace}/watch", auth(handleWatchCreator(db)))
	mux.Handle("DELETE /api/research/creators/{workspace}/watch", auth(handleUnwatchCreator(db)))
	mux.Handle("GET /api/research/correlations", auth(handleCorrelations(db)))
	mux.Handle("GET /api/payouts", auth(handlePayoutHistory(db)))
	mux.Handle("GET /api/referrals", auth(handleReferrals(db)))
	mux.Handle("GET /api/withdraw/settings", auth(handleWithdrawSettings(db)))
	mux.Handle("POST /api/withdraw/settings", auth(handleUpdateWithdrawSettings(db)))
	mux.Handle("GET /api/withdraw/accounts", auth(handleWithdrawAccounts(db)))
	mux.Handle("GET /api/withdraw/next", auth(handleWithdrawNext()))
	mux.Handle("GET /api/notify/targets", auth(handleNotificationTargets(db)))
	mux.Handle("POST /api/notify/targets", auth(handleCreateNotificationTarget(db)))
	mux.Handle("PUT /api/notify/targets/{id}", auth(handleUpdateNotificationTarget(db)))
	mux.Handle("DELETE /api/notify/targets/{id}", auth(handleDeleteNotificationTarget(db)))
	mux.Handle("POST /api/notify/targets/{id}/test", auth(handleTestNotificationTarget(db)))
	mux.Handle("POST /api/notify/test", auth(http.HandlerFunc(handleTestNotificationDraft)))
	mux.Handle("GET /api/notify/presets", auth(http.HandlerFunc(handleNotificationPresets)))
	mux.Handle("/", spaHandler())

	port := os.Getenv("PORT")
	if port == "" {
		port = "8090"
	}
	server := &http.Server{
		Addr:              ":" + port,
		Handler:           noStoreAPI(mux),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       time.Minute,
	}
	log.Printf("listening on http://localhost:%s", port)
	log.Fatal(server.ListenAndServe())
}
