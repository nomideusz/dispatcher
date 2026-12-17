# One-off: Twenty v2.71.0 → v2.73.0 (or the newest aged 2.73.x)

The owner approved this on 2026-12-17 ("ok, go ahead with all"). It runs on 2026-12-18 so the release has had over a day.

## Why
Seven advisories published after the 12-14 read are fixed only in v2.73.0 (image pushed 2026-12-16 22:06Z); 2.72.0 is not enough. GHSA-gww5-8x39-v3mr (medium): private-channel visibility bypass and missing permission checks in timeline resolvers. GHSA-wgjw-p57w-p632 (medium): SSRF guard bypass through NAT64/6to4 addresses. Low ones include GHSA-9m54-4gch-vgjv (OAuth code theft through an open redirect), GHSA-q23v-p87j-387x (email change without re-auth) and GHSA-7h4p-6546-mvmg. The urgent flag is recorded. The template is ~/dev/railway-templates/twenty (server + worker, both `twentycrm/twenty`, repo-sourced Dockerfiles with our heap wrapper; 17 running, ~$51/30d).

## What to do
1. **Choose the version.** Read the release notes and open issues for v2.72 → v2.73.x. Take the newest 2.73.x patch that is at least a day old and has no open regression report about upgrading, workspace commands or data loss. Known: 2.72's worker stall #33491 (check whether it is fixed in 2.73.0). If 2.73.x has an open upgrade or data-loss regression, hold and report; don't take 2.72 (it lacks the fixes).
2. **Test old → new on a held canary.** The procedure and the Twenty traps are in /home/nom/.claude/projects/-home-nom-dev-apps-dispatcher/memory/upgrade-push-workflow.md (search "Twenty", especially the 11-26 and 12-10 entries) and twenty-rename-health-tiers.md. In order:
   - `HOLD=1 canary.py twenty` (it deploys published v2.71.0).
   - Seed over HTTP as the 11-26 note describes (save the login first: single-workspace mode refuses a second signUpInNewWorkspace), then REST companies, people and notes, a workflow through `createCoreWorkflow` and a custom view.
   - Upload the new server and worker with `railway up -p <pid> -e production -s <svc> --detach` from the repo root.
   - The upgrade must log `[upgrade] event=summary totalFailures=0`, and `core."upgradeMigration"` must have 0 rows not 'completed' (12-10 note).
   - The seeded records, workflow and view must survive, and logging in must work.
   - Check memory under a 1 GB cap and count restarts (canary.py passes crash loops). Check the worker keeps processing jobs (#33491).
3. **Push.** If the test passed: commit both Dockerfiles in one commit (message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`), bump the README's version table, push main. If deployers need to do anything, add a short README note and republish with `./publish.py twenty` (diff the live `template(id)` against the local template-meta first; the live name is exactly "Twenty"). Then run a fresh `canary.py twenty`.
4. **Record.** `~/go/bin/dispatcherctl upgraded 387e1172-7620-4700-806a-fa92d03b16f4 <today's date>`. Clear the urgent flag with `~/go/bin/dispatcherctl urgent 387e1172-7620-4700-806a-fa92d03b16f4 ""` once pushed.
5. **Clean up.** Delete every canary project you created.

If any test fails and the fix isn't small and obvious, don't push. Report what failed and what it would take.

## Report
Which version was pushed and why, the commit sha, the test results (upgrade summary line, upgradeMigration rows, data survived, memory at 1 GB, worker processing), the fresh canary result, whether the README changed, and whether `upgraded` was recorded. Name any trap worth adding to the memory note.
