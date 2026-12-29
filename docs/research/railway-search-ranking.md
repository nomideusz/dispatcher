# How Railway ranks template search

Research of 8 November 2026. It covers what Railway's marketplace search matches, how it orders results, and what that means for naming new templates and repairing existing ones.

**Two corrections of 11 December.**

- **The third sort key is active projects.** Earlier versions of this doc called it "running deploys". It is the listing's active projects count: the search node's `deploymentCount` equals the public `activeProjects` (checked on "obsidian": 14 and 14, while the creator's metrics page showed 21 running instances). Deploys, running instances and active projects are three different counts. The single-template figures below were re-checked against the hourly samples on 12 December and now name their count: all but one were active projects, and every rival's figure is, because a rival's running instances aren't visible to us.
- **Health counts recent deploys, not running instances.** It covers the latest 25 deploys at most and reads each one's state now. Healthy deploys leave at 31 days old, failing ones don't. See "Health is a live score" under the health band.

## The short version

1. **Search matches the name, slug, description, category and detected languages.** A query can draw words from different fields. In the [29 December tests](#languages-and-categories-29-december-2026), only the last word of a two-word query accepted a prefix. A language can put a listing in the results even when its name and description never mention it.
2. **The order is a near-strict sort: text tier first, then health band, then active projects.** The text tiers are:
   1. name *is* the query, or the slug is and the name has the query's words;
   2. name starts with it;
   3. name contains the words;
   4. matches outside the name. The November model measured the slug and description. It did not estimate a separate weight for languages or categories.

   The health bands, best first:
   1. exactly 100;
   2. 75–99;
   3. unscored;
   4. under 75 (corrected 3 Dec from 70: see "The cliff is at 75, not 70").

   Within the top band, the template with more active projects ranks first. This rule names the real #1 for 74% of keywords and overlaps the real top four by 80%.
3. **Exact names win the money.** A name or slug equal to the query holds 55% of the top-four slots weighted by recent projects, and 53% of all #1 slots.
4. **Health has a cliff at 100, not a slope.** 99 ranks the same as 75. Below 75, a template falls under the unscored ones, and it can fall under scored templates a tier or two lower too: our exact-name "Claude Code" at 50 is #22 for "claude code" (see Experiments). A template with no deploy in the last 31 days has no score at all.
5. **Reputation and readme quality don't move rank.** Partner status, creator size and public profile show no effect. Readme length, icon and support health don't either. Verified templates sit higher, but only Railway can verify one.
6. **Most of our gaps are health, not names.** Renaming wins little and often loses keywords that the tagline was earning. The biggest single gains are three moves:
   - getting a score at all: 118 of our 183 listed templates have none;
   - getting from 96 to 100;
   - keeping templates at 75 or above.

The first four positions take 67% of a keyword's recent projects: #1 29.7%, #2 17.3%, #3 10.8%, #4 9.0%.

## Data

- **Results:** the top 60 for all 726 Dispatcher keywords, fetched on 8 Nov from `templateSearch`. That gives 12,276 result rows over 668 keywords that returned anything. railway.com/templates calls the same resolver (`templateSearch`, `first: 50`), so this is the order visitors see.
- **Templates:** all 7,776 published templates with every public field: readme, tags, verified and approved flags, maintainer partner profile, creator, health, project counts, support health and dates.
- **Rank history:** Dispatcher's `search_ranks` (28 Oct–7 Nov, up to 726 keywords a day, top 20). Joined with hourly `template_snapshots` health, this gives 84 (keyword, our template) series in which health changed.
- **Probes:** about 80 controlled queries, using words that appear in only one field of one template.

**Demand** is Dispatcher's figure: the recent projects (made in the last 90 days) of the templates a keyword returns. Railway publishes no search counts, so demand measures interest in what a keyword finds, not how often people type it. Keywords that return the same templates share a figure; "linux desktop *" is one example.

## What is matched

| Field | Matched? | Evidence |
|---|---|---|
| Name | yes | all of the first 20 results for `Python` included it in the name |
| Slug (code, split on `-`) | yes | 8 of 8 slug-only words found their template ("wonder" → `hopeful-wonder`) |
| Description | yes | 12 of 12 description-only words found their template |
| Readme | **no** | 0 of 12 readme-only words |
| Tags | **no** | 0 of 8 tag-only words (only 192 templates have tags) |
| Creator name | **no** | 0 of 12 |
| Category | yes | 34 results for `Dockerfile Bot` matched `bot` only through the Bots category |
| Detected languages | yes | 885 results for `Python` matched only through Railway’s `languages` field |

- **Matching rules.** A single word can match a word prefix, ignoring case. "postgre" finds PostgreSQL and "base" finds Baserow, but "base" does not find Supabase. "databases" does not match "database", and "pstgres" finds nothing. "the" is searched like any other word.
- **Multi-word queries.** Templates matching every word come first. After them Railway appends a looser fallback: plain "Redis" for "redis ha", every "Linux Desktop | …" for "linux desktop i3". The fallback rule isn't a simple OR, and it sits below the all-word matches (median relative position 0.63 against 0.42).

### Languages and categories, 29 December 2026

**[OpenWA](https://railway.com/deploy/openwa) ranked #2 for `Dockerfile Bots`.** Neither word appears in its name, slug, description or README. Railway lists Dockerfile under programming languages and Bots under category. Its [GitHub repository](https://api.github.com/repos/two-workspaces/openwa/languages) reports Dockerfile as its only language.

Between 01:01 and 01:04 UTC, I read Railway’s `templateSearch` in batches of 50 and joined the results by template ID to 8,679 public listings. For each query below, matching across all five fields recovered the exact set of returned IDs. The next two columns after Results count listings that lose a match when we exclude the indicated field. The last column counts listings common to both groups.

| Query | Results | Needed language | Needed category | Needed both |
| --- | ---: | ---: | ---: | ---: |
| `Python` | 975 | 885 | 0 | 0 |
| `Python Bot` | 72 | 53 | 12 | 12 |
| `Bot Python` | 51 | 33 | 0 | 0 |
| `Python Bots` | 58 | 41 | 51 | 34 |
| `Python Starters` | 112 | 91 | 112 | 91 |
| `Dockerfile Bot` | 123 | 123 | 34 | 34 |
| `Bot Dockerfile` | 73 | 73 | 0 | 0 |
| `Dockerfile Bots` | 102 | 102 | 86 | 86 |
| `JavaScript Bot` | 87 | 83 | 22 | 22 |

**Word order changes which listings qualify.** Split each field into lowercase alphanumeric words. For these two-word searches the first term had to match a whole word. The last term could be a prefix. So `Python Bot` included 21 more listings than `Bot Python`, 12 of them through the Bots category alone for the second word. `Bot Pytho` found the same 51 IDs as `Bot Python`. Both `Pytho Bot` and the typo `Docerfile Bot` returned zero. Longer queries can include partial matches. For example, only 49 of 739 results for `Python Dockerfile Bot` matched all three words.

**The singular and plural give us different competitors.** Our [Discord](https://railway.com/deploy/discord) and [Telegram](https://railway.com/deploy/telegram-bot-python) Python bots ranked #3 and #5 for `Python Bot`, then #1 and #2 for `Python Bots`. Both list Bots as their category. The [Python Telegram Bot](https://railway.com/deploy/python-telegram-bot) in Starters ranked #1 for `Python`, `Dockerfile Bot` and `Python Starters` and #4 for `Python Bot`. It was absent from `Python Bots` even though its README mentions “bots”.

**Matching and ranking are separate questions.** Of our 41 results for `Python`, 34 depended on the language field. Yet every top-20 result for `Python` had it in the name. For `Python Bot`, [Telegram S3 Uploader](https://railway.com/deploy/telegram-s3-uploader) reached #2 with Python only in the language field among the five fields tested. These observations establish that languages extend reach. They do not measure an independent rank bonus or search volume. The Railway search tool returned the same first 20 results as the 50-row query for `Python`, `Python Bot` and `Dockerfile Bot`. For `Dockerfile Bots` and `Python Starters` the two reads agreed on the top nine and differed further down.

Railway’s language lists matched GitHub’s repository languages for all seven checks, covering the three Python bots, OpenWA, Telegram S3 Uploader, [Discord.js Bot](https://railway.com/deploy/discord-js-bot) and [Evo CRM](https://railway.com/deploy/evo-crm). Check the languages shown on the published listing before proposing a rename. A wrapper repository can expose different languages from the upstream app.

### Category browsing and keyword search, 29 December 2026

**Check both ways people find a template.** In [Popular templates](/popular?q=n8n), compare the categories of the first ten matches by recent projects with the first ten positions in Railway search. Switch on **Ours only** to keep those comparisons while checking our listings. Category rank counts the listings with more projects in the last 90 days in that category, plus one. Ties share a rank.

In the 01:47 UTC catalog read, [Automation](https://railway.com/deploy/category/automation) held 140 of 179 catalog matches for `n8n`, including all ten with the most recent projects. All 20 results in the 28 December 06:40 UTC Railway search sample were in Automation too. Keep our [n8n](https://railway.com/deploy/n8n-queue) there.

The case for [Evolution API with n8n](https://railway.com/deploy/evolution-n8n) is different. Among the first ten `evolution api` listings, Automation led by recent projects (6 of 10) and [Bots](https://railway.com/deploy/category/bots) led in search (6 of 10). At 11 recent projects the combined template tied for #30 in Bots. The same count would tie for #77 in Automation. Keep it in Bots. These comparisons hold project counts fixed. They cannot measure visits from either route or predict extra deployments.

## How results are ordered

### Text tier comes first

Each result is classed by how its name and slug match the query. Only 8.5% of result pairs are out of tier order.

| Tier | Share of results | Median position | In top 4 | Share of top-4 slots, weighted by recent projects | Share of #1 |
|---|---|---|---|---|---|
| 0. Name or slug equals the query | 8% | 2 | 73% | **55.3%** | 53.3% |
| 1. Name starts with the query | 15% | 11 | 20% | 16.9% | 13.9% |
| 2. Name contains all the words | 21% | 15 | 19% | 13.0% | 20.2% |
| 3. Name has words starting with them | 7% | 15 | 17% | 1.3% | 5.4% |
| 4. Matched only via slug or description | 37% | 25 | 8% | 7.9% | 6.4% |
| 5. Partial match (multi-word fallback) | 12% | 20 | 11% | 5.6% | 0.7% |

- **"Equals" ignores case and punctuation.** "N8N", "n8n" and "n8n." are all exact for `n8n`.
- **A tagline is not part of an exact name.** "Ghost | Publishing Platform" is tier 1 for "ghost". Within tier 1 it ranks no better than "Ghost + MySQL" (coefficient −0.02 ± 0.06).
- **The slug counts like the name, but only when the name has the query's words.** A template whose slug equals the query, hyphens read as spaces, joins tier 0 if its name contains every word of the query. If the name lacks them, the slug is just another slug-only match (tier 3).
  - **Tested 9 Nov.** We moved LiteLLM to `router` and OpenWorker to `autonomous` with their names unchanged ("LiteLLM | AI Gateway for 100+ LLM APIs", "OpenWorker | Open-Source AI Coworker…"). "router" put LiteLLM at #9 and "autonomous" put OpenWorker at #4, below tier-2 names that contain the word even when unscored or at health 0. After the taglines took the word ("LLM Router and AI Gateway…", "Autonomous AI Coworker…"), both were #1 within two minutes, still unscored.
  - Every earlier slug win had the word in the name: `edge` is "Microsoft Edge", `mint` is "Linux Mint", `ssh` is "SSH Bastion".
  - Outside the exact-name tier it ranks #1 in 96% of cases for tier-2 names, and it beats 352 of 403 same-tier rivals in tier 1.
  - **It doesn't beat a tier-2 rival at exactly 100.** On 9 Nov our `ubuntu-terminal` (name "Linux Terminal | Ubuntu Web Shell…", health 96, 139 active projects) fell to #2 for "ubuntu terminal" under onepush's "Ubuntu Web Terminal" (published 29 Oct, tier 2, health 100, 8 active projects). The same day `linux-desktop-kde` at 50 still held #1 for "linux desktop kde" over two tier-2 rivals at 96. So an exact slug on a non-exact name sits between tier 0 and tier 2: above 70–99 and lower rivals, below a tier-2 listing at 100.
  - **Exactly 100 also lifts tier 2 over tier 1.** On 13 Nov Linux Terminal (name starts with "Linux Terminal", tier 1, health 92, 147 active projects) was #2 for "linux terminal" under "Kali Linux Web Terminal" (tier 2, health 100, 1 active projects). The exact-name tier still holds against 100: for "outline", three tier-0 listings at 84, unscored and 50 rank above a tier-1 "Outline Knowledge Base" at 100. So below tier 0, the 100 band can beat a better text match.
  - **On a two-word query, 100 can beat an exact name too.** On 14 Nov, for "cobalt tools", codestorm's "Cobalt Tools" (exact name and slug, health 80, 146 active projects) was #5 under four "Cobalt Tools …" listings that only start with the query, all at exactly 100 (60, 11, 4 and 3 active projects). For "new api", two unscored listings named exactly "New API" sat at #3 and #4 under "new-api-template" (tier 2, 100, 3 active projects) and our tagline listing (tier 1, 100, 2 active projects). The one-word cases still put the exact name first: "outline" as above, and "sillytavern", where exact names at 92, 88 and 75 rank above three tier-1 listings at 100. So an exact name is a safe gain only when the template is at exactly 100, or the query is one word.
  - **The category is searched too, as a low tier.** Checked on 15 Nov against the catalogue embedded in railway.com/deploy (name, description, slug and category for about 7,800 listings). "analytics" returns 578 results, and 377 of them have the word in none of name, description or slug: every one is in the Analytics category. The same holds for "bots" (199 of 245, all Bots), "automation" (466 of 600), "storage" (493 of 600), "queues", "blogs", "authentication", "starters" and "other", and it works on word starts like the other fields ("observ" brings 251 Observability listings, "ml" brings 656 from AI/ML). A control word that is no category, "ssh", returns nothing without the word. Category-only matches rank below every name match and then follow health and active deploys, so they show from #3 on "bots" (two name matches) and from #73 on "analytics".
  - **On a category word, name plus category beats name alone, and a generic slug gave no lift.** For "analytics" the first 40 results all have the word in the name and sit in the Analytics category; name matches from other categories follow at #41 to #47, including Metabase at 100 with 55 projects below unscored listings with none; Umami (100, 4,233 projects, word only in the slug) is #48. Our listing with the slug `analytics` is #36, between three other unscored listings of ours, and renaming it to exactly "Analytics" on 14 Nov did not bring it into the first 20 (its exact place was not read; the tools read 20 then). Every other generic slug of ours with the word in the name is #1. So the words that are category names (analytics, automation, bots, cms, storage, observability, authentication, blogs, queues, starters) are poor slug targets: hundreds of listings match them and the slug tier did not show.
  - Examples:
    - Rakit's `edge` (named "Microsoft Edge") is #1 for "edge".
    - Our `ubuntu-terminal` and `linux-desktop-kde` are #1 for those phrases at 96% and 33% health.
    - Firecrawl's `firecrawl` is #1 at 88% over an exact-name template at 96%.
- **Slugs are first-come, and they never change after publishing** (`rename.py`: "The code (URL) never changes"). There are 20 templates *named* "n8n" but only one *slug* `n8n`.

### Then the health band

Within tiers 0 and 1 the order is close to deterministic:

| Rule | Tier 0 | Tier 1 |
|---|---|---|
| Band order: 100 → 70–99 → unscored → under 70 (as fitted 8 Nov; the cliff is at 75, see below) | 99.5% of pairs | 99.1% |
| Inside the 100 band, more active projects first | 100% | 99.6% |
| Inside the middle band, scored before unscored | 96% | 93% |
| Inside the middle band, higher health first | 86% | 88% |

The band shape comes from a pairwise logit fitted within tiers, measured against health 0, with standard errors near 0.03:

| Health | Coefficient |
|---|---|
| exactly 100 | **2.71** |
| 95–99 | 2.05 |
| 90–94 | 1.93 |
| 80–89 | 2.08 |
| 70–79 | 1.71 |
| unscored | 1.90 |
| 60–69 | 0.93 |
| 40–59 | 0.84 |
| 1–39 | 0.61 |

- **75 to 99 is flat.** 80 isn't better than 75, and 99 isn't better than 90. The 70–79 bucket's 1.71 sits under unscored (1.90) because it mixes two bands: see below.
- **100 is a separate step.** It doubles the odds of ranking above a 75–99 rival.
- **Under 75 is a cliff.** It costs about seven times the odds against 100.

### The cliff is at 75, not 70

Corrected 3 Dec 2026, after the owner noticed templates at 70–74 ranking like the low band. Re-read from `search-ranking/probe-log.jsonl` (hourly samples, 8–24 Nov) at single-point resolution: same tier by name, each keyword and pair counted once by its majority order.

| Comparison, same tier | Ranks above |
|---|---|
| 70–74 vs an unscored listing with 0 active projects | 1 of 32 pairs |
| 75–78 vs an unscored listing with 0 active projects | 27 of 28 |
| 80–90 vs an unscored listing with 0 active projects | 121 of 147 (82%) |
| 70–74 vs a 75–99 rival | 3 of 19 |
| 70–74 vs an under-70 rival | 15 of 23 |

So 70–74 belongs to the low band: below unscored, though higher health still sorts higher inside it. The step falls between 74 and 75 (74 lost 5 of 5, 75 won 3 of 3), with few templates near the line (about 10 at 70–74), so read it as a cutoff at 75 give or take a point. Everything else in this doc that says 70 is the old line; the bands are 100, 75–99, unscored, under 75.

The 11-day panel agrees. Within the same keyword and template, +10 health moved a template 0.79 ± 0.17 positions up, and doubling active projects moved it about 1.1 positions.

**Health is a live score over recent deploys, not over running instances** (corrected 11 and 26 Dec). It counts the latest 25 deploys at most and reads each one's state now. A redeploy inside an existing project counts like a new one, and each service of a template on its own: Orca went 86, 88, 89, 90, 91, which is 6 of 7 up to 10 of 11 with the same one down. Measured on every hourly snapshot of our templates: score moves in hours with no new project pile up 744 and 745 hours after a project arrived (93 moves against about 30 in any other two hours, 50 at most) and not at 30 days, and one template's score rested on 1 deploy while 71 instances ran. A deploy that is deleted or asleep leaves the count, and a healthy one leaves at 31 days old. A failing one doesn't (26 Dec, 448,000 hourly readings of 188 templates; the 11 Dec note had it leaving too): at hour 744 falls jump about fivefold and rises don't, no way back to 100 ended at day 31, a failing deploy on Alpine KDE of 19 Oct still counted on 7 Dec, and 15 templates stayed under 100 with no new project for up to 93 days. It stays until it recovers, is deleted or about 25 newer deploys push it out. On a few templates (Invidious, Chrome, OpenCode, Twenty) healthy deploys mostly don't expire either, likely because redeploys renew them. Every one of the 3,815 templates with no active projects is unscored. Of templates with one active project, 43% sit at exactly 100. A template with no deploy in the last 31 days therefore ranks with the unscored ones, below every scored 75–99 rival in its tier.

### Tiers 2 to 5 are looser

Inside "name contains the words", the rule explains only 72–78% of pairs. That tier mixes different positions of the word in the name, and the description adds some weight: query words in it help a little, and a longer description hurts a little (0.78× odds per doubling). Inside tier 4, a slug match beats a description-only match 91% of the time.

## What doesn't move rank

All of these were measured within tiers, with health and active projects held constant.

| Factor | Within-tier effect | Note |
|---|---|---|
| Readme length or quality | none (0.96× per doubling) | not searched at all |
| Icon present | none (1.02×) | |
| Creator's number of templates | none (1.02× per doubling) | |
| Creator's total active projects | none (0.99×) | |
| Partner maintainer (29 templates) | slightly *lower* (0.65×) | the few partners are mostly in loose tiers |
| Public creator profile | can't be tested | `hasPublicProfile` is false for all 7,776 |
| Support health (csat, solved) | can't be tested | set on only 12 templates |
| Total projects ever, recent projects | none once active projects are in | active projects (`deploymentCount` in the search node) is what's used |
| Template age | slightly older first (1.10× per doubling) | small |
| Verified (31 templates in results) | higher (2.3×) | granted by Railway, not earnable |

## Where we stand

These figures cover keywords with demand where one of ours appears.

- **Positions.** We appear on 433 such keywords: #1 on 168 and top four on 280.
- **Health.**
  - 36 are at exactly 100.
  - 18 are at 70–99.
  - **118 are unscored**: no deploy of the last 31 days counts toward a score.
  - 11 are under 70.

We simulated each fix with the rule: tier, then band, then active projects, against the current rivals. Estimated extra recent projects (per 90 days) use the position curve. Rows from tiers 0–1 are reliable. Tier-2 rows are marked †.

| Keyword | Demand | Ours now | Health → 100 gives | Template, health, active projects |
|---|---|---|---|---|
| ssh † | 5,277 | #10 | #1, +1,360 | Linux Terminal, 96, 130 |
| hermes | 6,522 | #29 | #8, +386 | Hermes Agent Dashboard, 80, 3 |
| n8n | 3,851 | #21 | #8, +228 | n8n (`n8n-queue`), unscored, 0 |
| terminal † | 1,117 | #3 | #1, +212 | Linux Terminal |
| hermes agent | 5,180 | #25 | #18, +202 | Hermes Agent Dashboard |
| microsoft / microsoft edge | 732 / 652 | #6 / #3 | #1, +168 / +124 | Microsoft Edge, 96, 566 |
| evolution | 2,062 | #21 | #5, +156 | Evolution API with n8n, 96, 27 |
| wordpress pro / wordpress | 415 / 622 | #2 / #9 | #1 / #4 | WordPress, unscored, 0 |
| postiz | 241 | #4 | #1, +50 | Postiz, 92, 5 |
| paperclip, ollama, searxng search, typebot, metabase, open webui litellm | 120–200 each | #2–#7 | #1–#2, +15–48 each | all unscored, 0 active projects |
| minecraft java | 148 | #4 | #1, +31 | Minecraft Server, **0**, 2 |
| chromium | 140 | #3 | #1, +27 | Chromium, **55**, 36 |
| twenty crm | 265 | #5 | #2, +26 | Twenty CRM, 88, 4 |
| firefox | 81 | #4 | #1, +17 | Firefox, **38**, 11 |

Over all keywords, the tier 0–1 health fixes sum to about **1,800 projects per 90 days**, or about 3,700 with the tier-2 rows. Keywords that share results are counted once per template.

Size doesn't stop a template reaching exactly 100. The score covers at most the 25 most recent deploys: over 14 days Edge (578 running instances) and Linux Terminal (146) only took multiples of 4, while templates with fewer recent deploys take other fractions (Chromium 55, 58, 64). One broken deploy among the latest 25 costs 4 points until 25 newer ones replace it, so a busy template can return to 100 within days and lose it again just as fast (Linux Terminal: 60 for weeks before its 30 Oct switch to a prebuilt image, 100 on 7 Nov, 96 from a deploy burst on 8 Nov). For ours with no deploy in the last 31 days, the first healthy one from someone else is the whole gap.

### Renames mostly don't pay

We simulated cutting each tagline down to the app name ("Linux Terminal | Ubuntu Web Shell + SSH + tmux" → "Linux Terminal") across all of that template's keywords.

- **Gains are small.** The best is the Linux Desktop family, at +70 to +141 each for "linux desktop", but seven of them compete for the same #1, so the gains can't be added up.
- **Losses can be large.** The tagline is what wins the generic word:
  - Linux Terminal −591 ("ssh" #3 → #21);
  - Codewhale −409;
  - Obsidian −129 and Blender −75 ("desktop");
  - Pterodactyl −39 ("game server" #1 → #8).

This matches the 5 Nov Twenty rename, which was reverted after "twenty crm" fell from #5 to #10. A tagline costs the app-name keyword one tier, from exact to starts-with. It pays when the generic words in it have more demand than the app's own name.

## Playbook

### Before publishing a new template

1. **Pick the slug first; it's permanent.**
   - If the app's bare slug is free (`ghost`, `metabase`), take it. That is tier 0 for the app's name forever, as long as the name keeps the app's name.
   - Otherwise, use the slug for the highest-demand multi-word query, such as `ubuntu-terminal` or `linux-desktop-kde`. An exact slug ranks #1 for that phrase in almost every case.
   - Never accept `-1`, `-production` or random slugs if a meaningful one is free. Our `n8n-queue`, `postiz-production` and `metabase-production` match no query exactly.
   - A slug on a generic word needs that word in the name too ("SSH Bastion" on `ssh`), or it ranks as a slug-only match.
   - A slug can be moved later on the same template, keeping its ID and history: unpublish it, publish it under a temporary name equal to the target word (Railway mints the code again from the name), then rename it back and republish if the image was dropped. `~/dev/railway-templates/reslug.py DIR TEMPNAME` does this. Publishing after an unpublish under the old name collides with the template's own old code and gives `-1` (`terminal` became `terminal-1` on 9 Nov). An unpublished template keeps its code against everyone else.
2. **Name it exactly the app's name when the app is the search term**: "Ghost", not "Ghost CMS + MySQL". Each extra word drops the app-name keyword from tier 0 to tier 1.
3. **Add a tagline only to win a bigger generic word.** "| Web Shell + SSH" earns "ssh" (5,277) in tier 2. Check the generic word's demand on Dispatcher's Search page against the app name's before deciding.
4. **Put second keywords in the description, and keep it short.** It is matched, and short descriptions rank slightly better. Spend no effort on readme keywords; the readme isn't searched.
5. **Read tier 0 before building.** Count the exact-name and exact-slug templates at 100 for the keyword. If there are three or more with many active projects, we start at #(n+1) at best, and only overtake them when our active projects pass theirs. If tier 0 is empty or full of unscored and sub-70 templates, a healthy exact-name template takes #1.
6. **Get it running and scored quickly.** Unscored ranks below every scored 75–99 rival in the top tiers.

### For existing templates

1. **Move templates to exactly 100.** Start with the table above: Hermes Agent Dashboard, Evolution API, Postiz and Twenty CRM. 96 and 80 rank the same, so a partial fix earns nothing until it reaches 100.
2. **Rescue anything under 75 first** (70 until 3 Dec): Minecraft Server at 0, Firefox at 38, Chromium at 55, and since 9 Nov Claude Code at 50, Linux Desktop at 54 and Linux Desktop KDE at 50. Under 70, a template sits below unscored ones, and even an exact name doesn't save it.
3. **Give unscored templates a score, through other people's deploys.** 118 of ours rank as unscored. Our own deploy doesn't start one: tested 8–9 Nov (below), three held canaries left their templates unscored with 0 active projects for 29 hours. A score needs a deploy someone else made in the last 31 days, so an active project alone isn't enough (7 of ours had 1–3 active projects and no score). So the lever is getting the first outside deploy (name, slug, description, README), not holding a canary.
4. **Don't rename for search** unless the simulation for that template, across all its keywords, comes out positive. The slug can't change at all.

## Experiments, 8–9 November

We published four templates on free slugs and edited three descriptions to test the rule on live listings. `search-ranking/score_probe.py` re-runs the queries hourly into `probe-log.jsonl` (`python score_probe.py --show` prints them).

| Change | Query | Result | Rule it tests |
|---|---|---|---|
| "Linux" (`linux`), published 8 Nov ~14:05 UTC | linux | #1 while unscored with 0 active projects, above Linux Terminal and four Linux Desktops at 96 | tier 0 beats tier 1 whatever the health band |
| | linux ssh | #3, below `kali-linux-ssh` (25) and `arch-linux-ssh` (17) | tier beats health even under 70 |
| "Fedora" (`fedora-linux`), 8 Nov ~15:00 | fedora | #1 while unscored, above the exact-slug `fedora` at 33 | inside tier 0, unscored ranks above under 70 |
| "Linux Mint" (`linux-mint`), 9 Nov ~02:25 | linux mint, mint desktop | #1 | exact name is tier 0 |
| | mint | #3, below "thirdweb: NFT Minting Page" (56) and `vusd-mint` | tiers 2–5 are loose (see below) |
| Same template republished as `mint`, 9 Nov ~02:40 | mint | #1 within minutes, above thirdweb (56) | exact slug plus the word in the name is tier 0 |
| "SSH Bastion" (`ssh`), 9 Nov ~03:00, a new key-only jump host | ssh | #1 within minutes while unscored, above `termix-ssh` (100) and others; Linux Terminal had been #10 | exact slug is tier 0 on a 5,328-demand word nobody held |
| | ssh bastion, bastion, jump host | #1, the only result | |
| "Terminal" (`terminal`), 9 Nov ~12:10, a browser shell inside a project's private network | terminal | #1, above Linux Terminal (#4 that morning) | exact name is tier 0 |
| Zero-deploy templates moved in place: Open WebUI → `chat-gpt`, Magento → `magento`, 9 Nov ~13:05 | chat gpt; magento | #1 (rivals were tier 2 at health 0 and tier 3); #2 (was #4), below the exact-name "Magento" at 79 | slug with the word in the name joins tier 0, then the band decides |
| LiteLLM → `router`, OpenWorker → `autonomous`, names unchanged | router; autonomous | #9; #4, below unscored tier-2 names | slug without the word in the name is only tier 3 |
| Same two, taglines now "LLM Router and AI Gateway…", "Autonomous AI Coworker…" | router; autonomous | #1 and #1 within two minutes | the name must carry the word |
| "Kubuntu", "Xubuntu", "Lubuntu" added to the descriptions of `linux-desktop-kde`, `linux-desktop`, `linux-desktop-lxqt` | kubuntu, xubuntu, lubuntu | each the only result for its word | descriptions are searched |

What these add:

- **Indexing takes minutes.** "Linux" ranked within about 5 minutes of publishing, and edited descriptions were searchable by the next hourly probe.
- **Words of a multi-word query may come from different fields.** "linux server" returns "Linux" as its only result: "linux" is in the name and "server" only in the description.
- **An unscored template can hold #1 when its tier has no scored rival.** "Linux" and "Fedora" did, at 0 active projects. Playbook step 6 matters only when a 70–99 rival shares the tier.
- **The "mint" result doesn't move the 70 cutoff.** thirdweb's name has "Minting" and its description starts with "Mint", so this is a loose-tier comparison where the band rule explains only 72–78% of pairs.
- **We missed the playbook's first step once, then fixed it.** `mint` was free on 9 Nov, but we first published as `linux-mint`. Named "Linux Mint", a `mint` slug is tier 0 for both "mint" and "linux mint", so we republished it as `mint` and deleted `linux-mint` while it had 0 deploys.
- **Two of ours are under 70.** Linux Desktop (Ubuntu XFCE) is at 54 with 30 active projects, and Linux Desktop KDE moved from 33 to 50. Neither was on the rescue list above. Fedora KDE was OOM-killed four times while idle at 512 MB during testing, which is the likely cause for KDE.

- **Many generic slugs are free.** A scan of all 728 Dispatcher keywords on 9 Nov found a free exact slug for 76 of the top 221 by demand, including `ssh`, `terminal`, `shell`, `web-terminal`, `desktop`, `vps` and `file-browser` (a rescan of the top 300 that afternoon found 104). Claiming one only pays if the template's name can carry the word. Demand here is deploys of what a keyword returns, so `cursor` and `router` look big only because of templates further down their results.

- **Under 70 costs more than the tier.** Our "Claude Code" (exact name and slug `claude-code`, tier 0) sits at health 50 with 5 active projects. It ranks #22 for "claude code", below tier-1 and tier-2 templates at 80–100 and some unscored ones, and #13 for "claude". Debian at 0 sits at #18 for "linux terminal". The opposite case also holds: `kali-linux-ssh` (25, name has both words) beats our unscored "Linux" (only "ssh" in the description) for "linux ssh". So under 70 is a penalty of a tier or two, not a fixed floor below every healthy template.
- **An exact slug wins #1 only where the tier is empty or weak.** As of 9 Nov:
  - `router`, `claude` and `evolution` were free, with no exact-name template, so an unscored newcomer would be #1. We took `router` for LiteLLM the same day (see the experiments table).
  - `hermes` was taken, and its tier 0 already held three templates: "Hermes" at 100 (16 active projects), Hermes Agent at 88 (239) and "Hermes" at 76 (1,403).
  - "evolution api", the query people type, has six exact-name templates led by one at 100 with 5,426 active projects. `evolution` would win only the bare word.

- **Our own deploy doesn't start a score.** On 8 Nov 06:05–06:07 UTC we deployed `searxng-search`, `umami-web-analytics` and `wordpress-pro` from their published codes and held them, all passing. Through the last probe at 9 Nov 10:44 UTC (21 readings, 29 hours) all three stayed unscored with 0 active projects, and their ranks didn't move ("wordpress" #9, "wordpress pro" #2, "searxng" #2, "searxng search" #3, "umami" #7). Railway's project counts leave out the creator's own deploys, and a score doesn't start from them. On a template that already has a score they do count while they run (measured 11 Dec on two of our templates). The canaries were deleted on 9 Nov.

Still running:

- **"Linux" stays undeployed until ~10 Nov 14:00 UTC.** The own-deploy question it was meant to answer is settled above, so no owner deploy is needed.
- **14 days organic after that.** Compare Linux's new projects with Linux Terminal's previous 14 days to see whether it adds new projects or takes them from Linux Terminal.

## Limits

- **Ranking order** comes from one day's snapshot, so the rule describes the current ranker. It explains tiers 0–1 almost fully and tiers 2–5 only loosely.
- **Causal evidence** comes only from the 11-day panel (84 series), the Twenty rename and the LibreOffice rename. Everything else is cross-sectional.
- **Demand** counts the recent projects of what a keyword returns, not searches. Results for "word" were WordPress projects, for example.
- **Simulated gains** assume rivals stand still and that our active projects stay the same.
- **The fallback rule** for multi-word queries is still unknown.

## Reproducing

The scripts are in [`search-ranking/`](search-ranking/).

- `fetch_market.py` pulls all templates; `fetch_serp.py` pulls the top 60 per keyword. Stay under Railway's limit, roughly 1 request every 0.7 s; faster gets "You are querying the template marketplace too fast".
- `feat.py` builds the features; `final.py`, `final2.py` and `lex.py` fit the tiers and bands; `panel.py` runs the rank-history panel; `sim.py` and `rename_sim.py` run the what-ifs.
- The scripts need a copy of the prod DB with its WAL (see the Railway template health memory) and a Python environment with pandas, statsmodels and scikit-learn.
- They read their inputs from the working directory:
  - `market.json` and `serp.json` from the two fetchers;
  - `db/d.duckdb`, the prod DB copy;
  - `../search.json`, the `/api/search` response via `dispatcherctl --compact get search`.
- `lex.py`, `sim.py` and `rename_sim.py` read the pickles that `final.py` and `final2.py` write.
