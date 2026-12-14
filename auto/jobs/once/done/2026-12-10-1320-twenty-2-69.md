# One-off: Twenty v2.65.1 → v2.69.0 (or the newest aged 2.69.x)

The owner approved this on 2026-12-07 ("yes, schedule Twenty too"). It runs on 2026-12-10 so the release has had three days.

## Why
Every version from v2.65.1 (ours) to v2.68.1 has a data-loss bug: reconnecting a Gmail "Some folders" channel hard-deletes archived emails (#32117; the fix, PR #32497, is in v2.69.0, released 2026-12-07 07:19 UTC). The template is ~/dev/railway-templates/twenty (server + worker, both `twentycrm/twenty`, repo-sourced Dockerfiles with our heap wrapper from d06c335; Postgres 16, Redis 7). It earns the most of any template (about $55/30d, 17 running), so testing comes before speed.

## What to do
1. **Choose the version.** Read the release notes and the open issues for v2.66 → v2.69.x. Take the newest 2.69.x patch that is at least a day old and has no open regression report about upgrading, workspace commands or data loss. Known so far:
   - 2.66.2 failed the upgrade for about 1 workspace in 60 (fixed in 2.66.3+).
   - 2.67 runs slow data-migration commands: INBOX views become LIST, an enum swap, backfills.
   - #32486 (open): about 75 s boot on every restart.
   If 2.69.x has an open upgrade or data-loss regression, hold and report. Don't fall back to 2.68.x, which still has the Gmail bug.
2. **Test old → new on a held canary.** The procedure and the Twenty traps are in /home/nom/.claude/projects/-home-nom-dev-apps-dispatcher/memory/upgrade-push-workflow.md (search "Twenty") and twenty-rename-health-tiers.md. In order:
   - `HOLD=1 canary.py twenty` (it deploys published v2.65.1).
   - Seed over HTTP as the 11-26 note describes: signUp → signUpInNewWorkspace → getAuthTokensFromLoginToken → activateWorkspace, then REST companies, people and notes, plus a workflow through `createCoreWorkflow` and a custom view.
   - Upload the new server and worker with `railway up` from the repo root (the form in the note).
   - The upgrade must log `[upgrade] event=summary totalFailures=0`. Read `deploymentLogs` with a filter: the plain log is capped, and "Up to date" can hide skipped workspace commands (#29367).
   - The seeded records, workflow and view must survive, and logging in must work.
   - Check memory under a 1 GB cap: the heap wrapper must still apply, with no heap crashes or restart loops. canary.py passes crash loops, so count restarts.
   - Time how long the server takes to boot after a restart (#32486).
3. **Push.** If the test passed: commit both Dockerfiles in one commit, ending the message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`, and push main. If the upgrade needs anything from deployers (a slow first boot, steps to take), add a short README note and republish with `./publish.py twenty`. Diff the live `template(id)` against the local template-meta first: the local file is gitignored and can differ. Then run a fresh `canary.py twenty`.
4. **Record.** `~/go/bin/dispatcherctl upgraded <Twenty ID> <today's date>`. Twenty's urgent flag clears itself at the next daily check.
5. **Clean up.** Delete every canary project you created.

If any test fails and the fix isn't small and obvious, don't push. Report what failed and what it would take.

## Report
Say which version was pushed, why that one, the commit sha, and test results: the upgrade summary line, data survived, memory at 1 GB, boot time after a restart. Add the fresh canary result, whether the README changed, and whether `upgraded` was recorded. Name any trap worth adding to the memory note.
