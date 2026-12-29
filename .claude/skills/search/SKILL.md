---
name: search
description: Check how our Railway templates appear in marketplace search and category browsing. Use for /search, keyword positions, drops, search gaps, detected GitHub languages, category fit and listing changes. Not for searching code or the web.
---

# Search

1. Run `python3 -I .claude/skills/routine/check.py --only search`. If dispatcherctl says the session expired, ask the owner to run `! ~/go/bin/dispatcherctl login`. Start with drops and missing listings. Use `~/go/bin/dispatcherctl get /api/search` for full tracked results. A missing top-20 result can still match farther down.
2. Check the actual words and the competing listings. Run `python3 -I .claude/skills/candidates/opening.py "Python Bot" "Bot Python" "Python Bots"` with the relevant variants. It reads live results and each listing's detail. For a draft or an existing template, run `./publish.py --check DIR "KEYWORD" --compare CATEGORY` from `~/dev/railway-templates`. This is read-only. Add quoted queries before the options and repeat `--compare` for other plausible categories. For one- and two-word queries look for matches a move might add or lose.
3. Compare search and browsing below before recommending a listing change. Give one recommendation, including “keep it” when the evidence is weak. Cite the queries, positions, snapshot dates and trade-offs that matter. See `docs/research/railway-search-ranking.md` for the probes.

## Which words qualify

Railway matches across **name, code (slug), short description, category and detected languages**. In the one- and two-word tests, fields split into lowercase alphanumeric words. Only the last term can be a prefix. `Python Bot` can use Python from languages and Bots from category. `Bot Python` needs a whole word “bot”. `Docerfile Bot` missed Dockerfile. Test order, singular and plural. Longer searches can include partial matches, so check live results. Don't rely on README, topics, tags or creator.

Use the languages on the Railway listing. The preview estimates them from GitHub for each service's `source.repo`. A wrapper can differ from upstream. Image-only services commonly have none. Distinguish missing data from an empty list. Never add filler files, alter language detection, or introduce a wrapper or service to rank for a term. These fields can qualify a listing. An independent ranking bonus is unproven.

### Reviewing image-only listings

For each candidate, identify the service users customize and check the published source. A registry image and its build repository can have different names. Compare the app name, a language plus a use case and the reverse order. For example, `./publish.py --check vendure "TypeScript starter" "TypeScript ecommerce" --compare-repo two-workspaces/vendure` estimates only the extra coverage from the public repo. It leaves the image in place. Check the real code before recommending a term. Languages in bootstrap scripts alone can mislead.

Prefer a proven source build for editable bots, starters and developer tools. Check multi-image builds, private sources, pinned dependencies and the cost of building before proposing a switch. For an existing prebuilt app, first check whether an accurate language term fits the short description without losing a current match. Compare positions across all our listings for each affected query, including listings that could be displaced at #20.

## Search position

- Estimate the name tier first. Exact name or exact slug with the words in the name usually leads. Next come a name starting with the query, then all words in the name, then an incomplete name match. A slug alone is weak. Verified listings and perfect scores can upset this order.
- Compare health within tiers. Exactly 100 leads, then 75–99 as one band, unscored, then under 75. Under 75 can lose to weaker name matches. Our own deploys never start a score. A new listing needs someone else's qualifying deploy. Compare active projects within a band. Flag exceptions instead of assigning a cause from a snapshot.
- Size an opening by counting exact matches at 100 with substantial active projects. Plan for the unscored starting position. Demand sums projects created in 90 days on returned templates. Overlapping result sets can share demand. The historical shares for positions 1–4 were 29.7%, 17.3%, 10.8% and 9.0%. These figures measure projects. They cannot establish query volume or predict gains.

## Category browsing

**Choose by primary purpose first.** Read the listing and the actual service setup. If one [Railway category](https://docs.railway.com/cli/templates#valid-categories) clearly describes what people deploy, use it even when the browse rank is lower. Reserve Other for a template with no clear home. A database dependency, a language or an optional integration alone cannot justify a move. When two categories describe the product equally well, use the comparisons below to decide. Report any search losses separately.

For example, database servers, database managers and hosted file libraries fit Storage. A forum or team wiki can fit CMS. An office suite built around AI editing fits AI/ML. Keep a general-purpose business app in Other when its only connection to a database is where it saves its own data.

Open [Popular templates](https://dispatcher.zaur.app/popular?q=n8n) for the app and each main use case. Compare the category mix of up to ten leaders by recent projects with the first ten positions in Railway search. Report both denominators. A small or split sample is weak evidence.

- `~/go/bin/dispatcherctl get '/api/popular?q=n8n&ours=1'` shows ours alongside the market comparisons. The default table matches literal text in name, slug or creator. It misses language-only and category-only matches.
- `~/go/bin/dispatcherctl get '/api/popular?source=railway&q=Python+Bot&language=Python'` filters the sampled search cohort by detected language. Use `language=none` for an explicitly empty list. Read `search[].position` for the measured order. The table defaults to recent projects. The language filter changes the recent-project comparison. The saved search stays unfiltered. For an unsampled keyword use live search.
- Compare only categories a deployer would reasonably browse. Identify terms gained or lost and estimate browse rank in each at the same 90-day project count. Exclude our listing and count those strictly ahead, plus one. Ties share rank. For new drafts use the top-ten threshold. Never move a listing solely to spread the catalog across categories.
- On 29 Dec 2026 both groups of ten for `n8n` were entirely Automation. Our n8n belongs there. Evolution API with n8n had 11 recent projects, tied at #30 in Bots against an estimated #77 in Automation. Keep it in Bots. Recheck current data before acting. These comparisons cannot attribute visits or forecast extra deployments.

## Changes

Prefer a useful missing term in the 25–75 character description. Check all current positions before changing a name. A tagline can cost the exact app name and removing one can lose a valuable generic term. Verify the slug against both GraphQL and the deploy route as in `~/dev/railway-templates/PUBLISHING.md`.

Get the owner's OK before tracking keywords or changing listings. For an approved category change use `./recategorize.py DIR OLD NEW --dry-run` then the guarded command without `--dry-run`. Avoid republishing stale local metadata. A slug change with `./reslug.py DIR TEMPNAME` briefly unpublishes the listing. Only consider it with zero running instances and explicit approval. Use `~/go/bin/dispatcherctl track "KEYWORD"` or `untrack` when requested. Record the baseline, verify the live category and languages, and compare the same searches and new projects after the change.
