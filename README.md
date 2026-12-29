# Dispatcher

Go API + React Router SPA, shipped as a single binary.

- `main.go` — wiring: env, database, routes, server.
- `handlers.go` — `/api/*` handlers.
- `db.go` — GORM models and connection.
- `spa.go` — serves the built frontend (embedded via `go:embed`), with an `index.html` fallback for client-side routes.
- `web/` — React Router v7 app in SPA mode (Vite is its build tool; it outputs static files to `web/build/client`).

## Development

Two terminals:

```sh
make dev-api   # Go API on http://localhost:8090
make dev-web   # frontend on http://localhost:5173, proxies /api to the Go server
```

Work against http://localhost:5173 — you get Vite HMR, and API calls hit Go.

## Production

```sh
make build     # npm run build, then go build (frontend embedded)
./dispatcher   # serves everything on :8090 (override with PORT)
```

Note: `go build` embeds `web/build/client`, so the frontend must be built first — `make build` handles the order.

On Railway, Dispatcher reports on the workspace that owns its project (`RAILWAY_PROJECT_ID`, injected by Railway). Hosted anywhere else, set `RAILWAY_WORKSPACE_ID` to the workspace id instead.

Dispatcher registers its own Railway OAuth client on first login. If Railway refuses dynamic registration, create a Web OAuth app under workspace settings → Developer with `CALLBACK_URL` as its redirect URI, and set `RAILWAY_OAUTH_CLIENT_ID` and `RAILWAY_OAUTH_CLIENT_SECRET`. A revoked client is deleted automatically, and the next login sets up a new one.

## Database

GORM with DuckDB (via `github.com/vogo/duckdb/v2`). Data lives in `dispatcher.duckdb` next to the binary (override with `DB_PATH`), using at most 350 MB of memory (override with `DB_MEMORY_LIMIT`); `db.go` holds the models and connection, and `AutoMigrate` runs on startup. Building needs CGO (DuckDB links a C library) — already the Go default.

## Sessions

The auth cookie carries the whole Railway OAuth grant — access token, refresh
token, expiry — sealed with AES-GCM under the OAuth client secret. There is no
session table: Railway stays the only authority on who you are.

A Railway access token lasts about an hour, which is how long a login used to
last. `requireAuth` now refreshes the grant when the access token is spent,
re-seals the cookie, and carries on, so a login lives for as long as Railway
honours the refresh token. Parallel requests that arrive on an expired token
share a single refresh. Every request is still validated against Railway, so
losing workspace access ends the session at once, and the refreshed token is
also written to the stored workspace credentials that background jobs use.

The cookie is encrypted rather than signed so a leaked cookie cannot be
replayed against Railway's own API, and it is `HttpOnly`, `SameSite=Lax`, and
`Secure` whenever `CALLBACK_URL` is HTTPS. Its lifetime is 400 days, the
ceiling browsers accept; `dispatcherctl` stores the same value and adopts the
renewed session whenever Dispatcher rotates it. Logging out drops the cookie,
and re-registering the OAuth client invalidates every session, since the client
secret is the encryption key.

## Notifications

Notification targets send payout requests, template health drops, and weekly template summaries to Discord, Slack, ntfy, or a custom HTTP webhook. Targets use editable Go text/templates and can be tested before they are enabled.

### Which template earned each payout

Railway's payout ledger says how much each kickback credit was worth but not
which template earned it. Dispatcher works it out: every hour it snapshots
each template's lifetime earnings, and the credit payouts that arrive between
two snapshots must sum, per template, to that template's earnings delta. The
collector matches new payouts to templates by finding the partition of the
window's payouts that reproduces those deltas, and stores the result on the
payout row (`templateId`, `templateName` in `/api/payouts` and
`dispatcherctl payouts`, a Template column in the payouts table). Payouts
older than the first snapshot can never be matched and are marked
`untracked` ("before tracking"); a payout the snapshots cannot explain yet
stays `pending` and is retried after each snapshot, and is marked `unknown`
after two days. Cash withdrawals are lump sums of the balance and are never
attributed.

### What Railway's counts mean

Railway reuses "active" and "deploys" for different things, so Dispatcher
gives each count one name and uses it everywhere: the pages, the API, the
skills and these docs. The funnel card on Patterns explains them in place.
Checked against live data:

- **Deployments** (`templateMetrics.totalDeployments`, the metrics page's
  "Deployments"): every deploy, the author's own tests and redeploys into
  existing projects included. Only goes up, and Railway refreshes it about
  once a day. `deployments90` is the part made in the last 90 days.
  **Redeploys** are the deployments of a period beyond its new projects.
- **Projects** (`Template.projects`, the public page's "Total Projects"):
  projects other users created from the template. Close to all time: a
  stopped project stays in it, but Railway now and then takes one out, so
  the count can dip. **New projects** are its rise over a period.
- **Recent projects** (`Template.recentProjects`, the public page's "Recent
  Projects"): projects created in the last 90 days. Popular templates,
  Search demand, Candidates and Research count these.
- **Active projects** (`Template.activeProjects`, the public page's "Active
  Projects"): those projects still up. Search sorts by it inside a health
  band.
- **Running** (`templateMetrics.activeDeployments`, the metrics page's
  "Active"): running service instances, not projects, so a four-service
  project counts up to four. "Running" as a column, "running instances" in
  a sentence.
- **Services**: the services a template defines, from its config.
- **Health** (`Template.health`, the public page's "Deployment Success
  Rate", "% success on recent deploys"): of the
  latest 25 deploys at most, the share that is up now. A redeploy counts like
  a new deploy and each service on its own. A healthy one leaves at 31 days
  old; a failing one stays until it recovers, is deleted or newer ones push
  it out. It counts none of the figures above: a template can have 71 running instances and a score
  built on one deploy.

A **deploy** is one deploy event. It is never used for a project, a running
instance or the Deployments total, and "active" never stands alone: it is
either Active projects or Running.

Running is the headline wherever Dispatcher judges live use (the docket, the
scatter, $/running, the held tray): a running service is what earns, it agrees
with the invoice counts far better than active projects, and a project can stay
"active" with every service down.

`/api/analytics/timeline?days=N` buckets all of it by UTC day: kickback and
new projects from snapshot deltas (plus credit payouts from before tracking
began), the latest counts per day (null where the collector has no sample),
and per template the latest new project (`lastDeployAt`), first and last paid
dates, and a day-by-day activity list.

Background collection, auto-withdraw, weekly summaries, and notification delivery assume the app runs as a single process. Running multiple replicas can duplicate cron work and notifications.

## Impact and quiet templates

The authenticated impact endpoint reads the last 104 UTC days. With no
template it returns the published catalog, with unexpected pauses first.
With a template code it includes the daily observations. For example,

```sh
dispatcherctl get 'analytics/impact?window=14'
dispatcherctl get 'analytics/impact?template=my-template&query=example&window=7'
```

Add `on=YYYY-MM-DD` to a template request to compare any day in the last
90 days. A template's changes on one day share an entry, and that day is
left out. `before` and `after` count positive hourly changes in projects
and deployments over `days` full days on each side, up to the window of 7
or 14. When `days` is shorter than the window, `short` says why: the days
after are still `running`, the `baseline` is too young, or a `gap` cuts
it. With no full day the totals are null. Gaps over 150 minutes break a
day unless both readings fall within it. Then the total uses the counter
change across the gap and carries a `shortGap` flag. `overlap` means
another change falls inside the window, listed in `nearby`.

`search` compares every keyword the template ranked for, using the median
of up to three daily readings within five days on each side. Position 0 is
outside the 20 returned results. A keyword moved when all readings after
lie on one side of all readings before, and the median differs by two
places or touches the top three. `health` is the last score on each side.

`moved` is 1, -1 or 0 for search, new projects, deployments and health.
Its limits come from this catalog's own quiet days in November and December
2026, where about one comparison in 20 passes them. A textbook test marked
a third of the busier templates on such days, because activity comes in bursts.

The catalog request adds two summaries:

- `kinds` totals each kind of change. Projects and deployments leave out
  changes with another one nearby, and `expected` is the pace of templates
  with no change over the same days. Search leaves out changes with another
  listing edit within five days.
- `days` holds the whole catalog per day: new projects, deployments, the
  changes made, templates scoring 75 or more (`green` of `scored`) and
  keywords with one of ours in the first three (`top` of `searched`). `top`
  is null on days when the search run stopped early.

The watch evaluates new projects and deployments separately. It flags at
least two complete days with no increase in a counter if the
previous 28 days had activity on five or more days and that pace would
predict at least three during the pause. An increase today,
a stale collector or an incomplete baseline suppresses the flag. The watch
does not send notifications.

The hourly collector detects changes to names, descriptions and icon URLs
on first observation. Each daily change can include an `edits` list in
observation order. Each item gives the UTC sample time and the exact
`before` and `after` text for the changed `name` or `description`. An empty
string means the field was blank. Missing readings do not count as edits.
The report also includes the last recorded fix and upgrade of each template.
Earlier ones are not kept. To date an earlier edit, add a table to a Research experiment.
Use the first four headings below. Extra columns are fine.

| Changed (UTC) | Template code | Change | Search |
| --- | --- | --- | --- |
| 2026-12-01 | my-template | Description | example |

For description experiments before snapshot tracking, Impact also reads
a unique pair of `- Before — …` and `- Kept — …` or `- Live — …` lines
under a level-three listing heading in the experiment or a linked experiment
note that starts with the edit date (for example, `20 December 2026,`).
Identify the listing with a Railway deploy link in the heading or
a matching link label in the same note. These entries cite the source
`noteId` in place of a sample time. Snapshot readings take precedence.

For the chosen keyword, zero means absent from that day's returned results
and null means no reading. Marketplace ranks are estimates from daily
snapshots. The [full catalog](https://railway.com/deploy) sorts by recent
projects. The Popular tab shows only the first eight by lifetime projects
after excluding four built-ins. The API reports rank ranges across ties
for both sorts, including positions below the eight visible slots.
A rise in projects can itself improve rank. These comparisons cannot
attribute any particular deployment to a search or listing edit.

## Popular templates

Open **More → Popular templates** (`/popular`) to rank individual listings by
recent projects across the full marketplace or within a Railway category.
The daily snapshot includes built-in databases. Equal counts share a rank.
In **All**, Category rank estimates where someone browsing that category
would find the listing. In a category tab, Rank already shows that position.
Click a sortable column header to sort all matches. Click again to reverse
the order. Sorting and filtering preserve both ranks.

Choose a detected language to see templates where Railway reports it, even
when the name omits it. The menu counts listings across the whole marketplace.
A listing can appear under several languages. **None reported** includes
listings with an empty language list. **Ours only** limits the table and
tab counts to our listings.

Try `n8n` in the search box. **Catalog matches** looks for that text in a
name, code or creator. If the latest daily search has results for the exact
keyword, **Railway results** shows those listings, including matches through
other fields. The position under each name comes from that search. The table
still sorts by recent projects unless you choose another sort.

**Top categories** counts the first ten matches by recent projects across
all categories and creators, using the selected source and language. It also
shows the first ten Railway search positions before any filters. Each line
uses the number available if fewer than ten qualify. Compare those groups
with our own category ranks before moving a listing. They cannot tell us
which route brought in a project.

Prev. rank shows the rank in that tab on the last saved day before the current
snapshot. Arrows show the direction of movement. A dash means the listing had
no rank in that tab on the comparison day.

Previous count shows the same listing's recent projects on that day, even
if it changed categories. Net change subtracts that count from today's
90-day count. Older projects can leave the window as new ones enter.
Both columns show a dash when the earlier snapshot lacks the listing.

Health shows Railway's deploy score. Unscored listings show a dash and sort last
in either direction when sorting by health.

`dispatcherctl get '/api/popular?category=AI%2FML&page=2'` reads the same
ranking, 50 listings per page. Omit `category` for all categories and use
`q` to search. Add `source=railway` to select the saved results for `q`,
`language=Python` or `language=none` for the language filter, and `ours=1`
for our workspace. Category counts reflect these filters across all tabs.
Use `sort` with `rank`, `previousRank`, `name`, `creator`, `category`, `categoryRank`, `health`,
`recentProjects`, `previousRecentProjects` or `recentProjectsChange`.
Prefix the field with `-` for descending order. For example,
`sort=-recentProjectsChange` puts the largest net increases first.
The default is `-recentProjects`.

## Copies

The daily marketplace read at 06:20 UTC checks public listings outside our
workspace. Templates and the Money page use the same two lists from
`dispatcherctl get /api/candidates`.

- `copies` lists direct GitHub or GHCR references to two-workspaces or
  nomideusz. `sources` preserves image tags and digests. The package page
  can show a newer version than the one the template requests.
- `suspectedCopies` lists newer templates for manual review. A match needs
  identical README text of at least 100 words after whitespace normalization,
  or an exact set of at least six service variable names seen at most three
  times in the market, with at least two identical nonempty defaults. The
  settings check also requires the same normalized app name or a README
  reference to one of our accounts. It skips third-party services in our
  stacks when we have our own source.

These are signals of reuse. They cannot establish who wrote the code or
whether a creator had permission. A fork that rewrites both its settings
and its README can go undetected. The database keeps the evidence counts
and source references, without saving variable defaults or README bodies.

## Public catalog and readme links

`GET /api/catalog` needs no login. It lists the latest sample's published
templates with their kind, published date and Railway's public project
counts, and nothing that is not already on the marketplace. zaur.app builds
its templates table from it.

Daily at 06:38 UTC every published template's marketplace readme is read and
each distinct link checked once (`links.go`). A deploy button on a code with
no published template, a 404 or 410 and a domain that no longer resolves are
broken (a 404 or a missing domain must fail twice, five seconds apart); a
relative link is flagged too, since it leads nowhere on Railway's page. A bot
wall, rate limit, timeout or 5xx is "unverified", not broken. Code blocks and
placeholder hosts (`*.up.railway.app`, localhost, example.com) are skipped.
The Health page lists the result; `GET /api/links` and `dispatcherctl links`
return it, and `POST /api/links/refresh` (`dispatcherctl refresh-links`)
re-runs it.

## CLI

`dispatcherctl` is a small, standalone HTTP client intended for agents and
scripts. It queries a running Dispatcher instance, never its DuckDB file or
Railway directly. Authenticated commands use the same Railway OAuth flow and
session as the browser app; there are no separate API tokens. The health check
remains public just like `/api/health`.

Install the latest CLI release on Linux or macOS:

```sh
curl -fsSL https://raw.githubusercontent.com/ThallesP/dispatcher/main/install.sh | sh
```

The installer verifies the release checksum and installs to `/usr/local/bin`
when it is writable, otherwise to `~/.local/bin`. Set
`DISPATCHER_INSTALL_DIR` to choose another directory, or
`DISPATCHER_VERSION=v0.1.0` to install a specific release.

You can also build or install from source:

```sh
make build-cli
# Or: make install-cli

./dispatcherctl login       # asks for the Dispatcher URL, then opens Railway OAuth
./dispatcherctl whoami

./dispatcherctl summary
./dispatcherctl templates
./dispatcherctl payouts --days 90
./dispatcherctl notifications
./dispatcherctl withdraw-settings
./dispatcherctl withdraw-accounts
```

The first `login` asks for the Dispatcher instance URL and saves it after OAuth
succeeds. Later commands and logins reuse that URL automatically. `--url` and
`DISPATCHER_URL` override the saved instance; a successful login through an
override makes it the new default.

During login Dispatcher creates a short-lived pending login and returns a
Railway authorization URL. The CLI opens that URL (or prints it in a headless
environment) and polls Dispatcher while the browser completes the existing
OAuth callback. Browser and CLI login share the same Railway authorization URL
builder, code exchange, workspace-access check, saved credentials, and
`requireAuth` cookie middleware. The only CLI-specific part is how the completed
session reaches the terminal. Sessions renew themselves, so a CLI login lasts
until Railway revokes the grant. That result is bound to a verifier held only by
the CLI, so the browser never receives the Railway session itself. This also
works when the CLI and browser are on different machines. Sessions are stored
with owner-only permissions in the operating system's user config directory.
Use `dispatcherctl logout` to remove the session for an instance.

Responses are JSON and are pretty-printed by default. Pass `--compact` before
the command for machine-friendly JSONL output. `get` makes it possible to query
new read endpoints without waiting for a CLI release:

```sh
./dispatcherctl --compact get analytics/templates
```

Run `dispatcherctl help` for the full command list. A remote Dispatcher URL must
use HTTPS for login; plain HTTP is accepted only for loopback development. Set
`DISPATCHER_CONFIG` or pass `--config` to override the credentials-file path.

#### Export history

`dispatcherctl raw DATASET` reads the authenticated `GET /api/raw/{dataset}`
endpoint. The response has `rows`, `count` and `truncated`. Rows are newest
first. Page through a fixed window by advancing `--offset` by `count` while
`truncated` is true. Use a fixed `--until` so new samples don't shift the
next page. The default limit is 1,000 rows and the maximum is 10,000.
Reduce `--limit` if a response exceeds the CLI's 16 MiB limit.

```sh
dispatcherctl raw snapshots --template brave-browser --days 14
dispatcherctl raw changes --template brave-browser --since 2026-12-01
dispatcherctl raw experiments --since 2026-12-01
dispatcherctl raw search --query "brave" --days 30
dispatcherctl raw market --template brave-browser --days 30
dispatcherctl raw market --workspace "$WORKSPACE_ID" --since 2026-12-01 --until 2026-12-08 --offset 0
dispatcherctl raw payouts --limit 50
```

Use a template ID or code for `--template` on any dataset except payouts.
IDs follow renames. A code resolves to its latest match in the dataset.
`--since` is inclusive and `--until` exclusive. Both accept YYYY-MM-DD or
RFC 3339. `--days N` counts back from now in place of `--since`. For market
and experiment rows, dates represent midnight UTC and the current day counts
towards N. Use explicit dates to export a past week.

| Dataset | Interpretation |
| --- | --- |
| `snapshots` | Hourly project and deployment counters, earnings and health. Filter to `PUBLISHED` when calculating gains. Imported rows may contain zeroes. A missing metric is null. |
| `changes` | Previous and current name, code, description and icon whenever a published listing changed. The two sample times bound the edit. Unknown fields are null and removals are empty strings. |
| `experiments` | Dated edits from the Research experiment tables, including the note ID, status and search term. The date comes from the table. Dropped experiments are included. Use `dispatcherctl research` for full notes, including experiments without dated rows. |
| `search` | Recorded results for each query. Position 0 marks a search with no results. To check for a template outside the returned results, request the whole keyword with `--query` and compare the IDs. The keyword filter is case-insensitive and also works on experiments. |
| `market` | Daily project counters, health, workspace and estimated catalog and Popular positions for our templates and competitors. First and last give the range for ties. Only eight Popular slots are visible. Built-ins excluded from Popular have null positions. Filtering by workspace keeps the global ranks. |
| `payouts` | Mirrored cash and credit transactions in cents, without internal account IDs. |

The snapshot and payout exports adapt [upstream #12](https://github.com/ThallesP/dispatcher/pull/12).

To stamp a release version into the binary:

```sh
make build-cli CLI_VERSION=v0.1.0
./dispatcherctl version
```

Pushing a `v*` tag runs the CLI release workflow and publishes the archives
used by the installer.

## CDN and caching

Railway's CDN sits in front of the service, and it caches from the origin's own
headers — the cache rules live in `spa.go`, not in a dashboard:

| Response | `Cache-Control` | Why |
| --- | --- | --- |
| `/assets/*` | `public, max-age=31536000, immutable` | Vite fingerprints the filename, so a URL's content never changes; a deploy publishes new URLs |
| `index.html` (incl. the client-route fallback) | `no-cache` | The shell keeps its URL across deploys, so it must be revalidated or it would keep pointing at deleted assets |
| `favicon.*` and other unhashed files | `public, max-age=3600, stale-while-revalidate=86400` | Same URL across deploys, but stale for an hour is harmless |
| `/api/*` | `no-store` | Per-user data behind the session cookie, plus OAuth redirects |
| Missing files | `no-store` | A 404 from a bad deploy should not be pinned at the edge |

Every static response also carries an ETag hashed from its bytes at startup, so
a revalidation costs a 304 instead of a re-download.

Two rules the SPA fallback depends on: `/analytics` and friends answer with the
shell or a 404 depending on `Accept`, so those responses send `Vary: Accept`;
and the shell is only ever `no-cache`, which is what keeps a deploy from
serving an old `index.html` that references assets the new build removed. A
purge is not needed on deploy — asset URLs change and the shell revalidates.

## Adding things

- **API route**: register another `mux.HandleFunc("GET /api/...")` in `main.go`, implement it in `handlers.go`.
- **Model**: add a struct in `db.go` and list it in `AutoMigrate`.
- **Page**: add a file under `web/src/routes/` and register it in `web/src/routes.ts`.
