# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Two people: the repo owner and their co-author, who publish and maintain a catalog of Railway templates and earn Railway's template kickback from it. Dispatcher watches the one Railway workspace that owns its project. Nobody else deploys or logs into it.

## Product Purpose
Dispatcher runs the template catalog as a business. A session does one or more of three jobs:

- **Check earnings:** what kickback did, whether payouts landed, which template earned each one, whether anything broke.
- **Decide what to build:** Candidates (what people deploy on Railway against what we already publish) and Patterns pick the next move: Patterns opens with what the catalog shows in a few sentences, each with its numbers, then the evidence: which templates pay (by kind, others' new projects on the same app, origin, size and new projects in the first two weeks), the trend since tracking began and the running totals since publishing began (kickback in all, templates, projects, kickback per template), how new batches and sizes come to pay, a young template against the biggest earners at the same age, and what day 21 says about day 45, whether payers stay, use against money, and every template by outcome with how much rides on the top few, with the ones nobody took up by name.
- **Maintain the catalog:** the upgrade queue, template-health drops and broken deploys flag templates that fell behind or failed.

Success means more kickback for less maintenance: the next template gets picked on evidence, a regression gets caught before it costs deploys, and money never goes unnoticed.

## Positioning
It answers questions Railway's own template metrics cannot. It attributes each kickback payout to the template that earned it (hourly earnings snapshots, partition matching), keeps history Railway does not, explains Railway's overloaded counts ("Deployments", "Projects", "Recent projects", "Active projects", "Running"), and ties earnings to decisions about what to build and what to fix.

## Operating Context
- Mostly desktop sessions working through tables and charts. Quick phone checks matter too, usually after a notification (payout request, health drop, weekly summary via Discord, Slack, ntfy or webhook), so the key numbers have to read on a phone.
- `dispatcherctl` gives agents and scripts the same data as JSON over the same Railway OAuth session. The web UI is the main surface for people; the CLI is a peer, not an afterthought.
- Hosted on Railway behind its CDN, as a single Go binary with an embedded React Router SPA and DuckDB. Single process.
- Login is Railway OAuth only. Railway stays the authority on who you are.

## Capabilities and Constraints
- The main links are Money, Templates, Impact (`/impact`), Health, Search, Upgrades and Automation. Impact opens with what followed each kind of change (rename, description, icon, upgrade, health fix) in search, new projects, deployments and health, against templates left alone over the same days. Changes has one row per template, with the before and after of its latest matching change; a row opens all of that template's changes, their wording, every keyword and the daily charts. The catalog day by day and Unusually quiet follow. On phones, Health and Search move into More under Monitor. Upgrades and Automation remain direct links. More lists Patterns, Popular templates, Candidates, Research and Race under Analysis.
- Pages under one navy bar, each named with a noun: `/` Money (docket of today, the range, balance and catalog; the Held tray with its Next line; Earnings; what changed the month, step by step; Forecast; Payouts with withdrawals and every payer), `/templates` (the catalog table, where a row opens its health, use and kickback over time; reach vs money and the funnel; copies of our templates by others), `/health` (templates short of 100 that are still fixable because 25 new projects arrive within the 31 days the score counts; the health watch of templates under 75% or falling, with the new projects since any fix, the days to collect 25 new projects and whether a fall was only deploys turning 31 days old; a grid of templates by day that shows which falls came together; one template hour by hour beside its new projects, every move and its search positions; broken links in the marketplace readmes), `/upgrades` (the image and Dockerfile upgrade queue), `/patterns` (what the templates that pay have in common, and whether publishing more pays; whole-life, no range), `/automation` (what the unattended jobs need from the owner, each job's last and next run, and every run with its report, including scheduled ones that left no record), `/candidates` (the shortlist and the market) and `/research` (the notebook: the repo's research reports plus private findings, experiments, observations and ideas; the creators we watch, from the daily market read, which is now kept day by day; and correlation studies across health, search and new projects). `/payouts` redirects to `/#payouts` and `/decide` to `/patterns`. The range rides in `?days`. Dialogs for auto-withdraw and notification targets live in the bar.
- Popular templates (`/popular`) ranks individual marketplace listings by projects created in the last 90 days. Compare the categories of leading listings by recent projects and by Railway search position. Filtering by detected language or our workspace preserves the full category rank, so we can judge where people browsing a category would find each listing.
- Data comes from Railway's GraphQL API, sampled hourly. Payouts from before tracking began are `untracked`, unexplained ones are `pending` and then `unknown`, and cash withdrawals are never attributed. Those states are facts the UI must show, not hide.
- Range is selectable in days. Metrics depend on Railway's definitions, which the UI explains where they appear.
- Daily auto-withdraw and notification delivery are real money and messaging actions.

## Brand Commitments
Name: **Dispatcher**. Voice: concise, technical, plain. Copy explains what a number means and what to do about it (see the dashboard's section descriptions). Must not use Railway's train logo or wordmark.

## Evidence on Hand
Live workspace data via Railway (earnings, payouts, templates, deploys). No users, testimonials or public claims exist or are needed. It is a private tool.

## Product Principles
1. **Decisions over decoration.** Every view should end in "build this", "fix this" or "nothing to do".
2. **Explain Railway's numbers in place.** Never show an ambiguous count without saying which one it is.
3. **Show uncertainty honestly.** Pending, unknown, untracked and missing samples stay visible as such.
4. **Glanceable first, deep on demand.** The phone check answers "is money flowing, is anything broken" in one screen; desktop holds the detail.
5. **UI and CLI see the same truth.** Anything the dashboard concludes, an agent can fetch.
