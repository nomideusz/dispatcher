# One-off: Postiz v2.26.4 → v2.28.0 (or the newest 2.28.x)

The owner approved this on 2026-12-17 ("ok, go ahead with all"). On 2026-12-17 the owner dropped the one-day wait for new releases, so it runs as soon as it is started.

## Why
v2.27.0 (2026-12-17 06:14Z) and v2.28.0 (07:45Z) are both labelled "Security update: upgrade now". There is no GHSA yet. v2.27.0 (f8251805) refuses cross-site cookie writes (CSRF), accepts only server-issued multipart upload keys, and adds plan checks. v2.28.0 (7d7a83b9) adds ownership checks on webhooks and uploads, removes the unused save-media endpoint, limits the OAuth state-check skip to the mobile callback, and asks for confirmation when a channel connect finishes in a different browser. Postiz has 55 running instances and earns the most of any template (~$56/30d), so testing comes before speed. The urgent flag is recorded. The template is ~/dev/railway-templates/postiz.

## What to do
1. **Choose the version.** Read the releases after v2.28.0 and the issues opened since 12-17. Take the newest 2.28.x (or 2.29.x if it is a security patch) that has no open regression report about sign-in, posting, uploads, channel connects or migrations. If v2.28.0 itself has an open regression of that kind, take v2.27.0 if it is clean, else hold and report.
2. **Test old → new on a held canary.** The procedure and the Postiz traps are in /home/nom/.claude/projects/-home-nom-dev-apps-dispatcher/memory/upgrade-push-workflow.md (search "Postiz"). In order:
   - `HOLD=1 canary.py postiz` (deploys the published v2.26.4).
   - Seed: sign up the owner, then insert an `Integration` row (provider `mastodon`) with psql and create posts with `POST /api/posts` (`settings.__type`), including one dated 30 s ahead so the Temporal worker runs it. Upload a media file.
   - Move to the new image the way the note says for this template (image-sourced or repo-sourced: check template-config.json and the Dockerfile; `serviceInstanceUpdate` + `serviceInstanceDeployV2` for an image, `railway up` from the repo root for a repo).
   - Check: sign-in still works (sessions may be revoked; sign in again), the seeded posts and the media are still there, a new post with media can be created, the scheduled post runs, the webhook and upload ownership checks don't refuse the owner's own objects, and the CSRF change doesn't break the web UI's own requests (drive the UI with playwright-core: sign in, open the calendar, create a post).
   - Count restarts and OOM lines in `deploymentLogs` (canary.py passes crash loops).
3. **Push.** If the test passed: change every pin of this template in one commit (message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`), push main, and run `./publish.py postiz` if the listing config changed. The listing description ends with the version ("… Redis. v2.26.4"): bump it to the new version in the local template-meta.json and publish. Diff the live `template(id)` against the local template-meta first; copy live values for anything else that differs. Then run a fresh `canary.py postiz`.
4. **Record.** `~/go/bin/dispatcherctl upgraded a020a522-aacc-4d4f-8b98-8fde28c50535 <today's date>`. Clear the urgent flag with `~/go/bin/dispatcherctl urgent a020a522-aacc-4d4f-8b98-8fde28c50535 ""` only if the pushed version is the queue's latest or the flag's target.
5. **Clean up.** Delete every canary project you created.

If any test fails and the fix isn't small and obvious, don't push. Report what failed and what it would take.

## Report
Which version was pushed and why, the commit sha, the test results (data survived, sign-in, new post with media, scheduled post ran, restarts), the fresh canary result, whether the listing was republished, and whether `upgraded` was recorded. Name any trap worth adding to the memory note.
