# One-off: Zammad 7.3.1-0013 → 7.3.1-0026

The owner approved this on 2026-12-07 ("OK, do it then"). The run is set for 2026-12-08, when -0026 is a day old.

## Why
On 2026-12-07 Zammad went from -0008 to 7.3.1-0013 (commit 5412a8d in ~/dev/railway-templates/zammad, with Redis 8.12.1). -0026 (image revision b1b2c4c, built 2026-12-07 12:16 UTC) is 13 commits ahead of -0013 (revision ef481d6). Those commits bring:
- websocket-driver 0.9.1 → 0.9.2, which fixes GHSA-xr87-hm5c-qpwp: memory exhaustion when a client keeps sending after the server's Close frame (Zammad's ActionCable websockets are exposed);
- a fix for #6478, where moving one overview scrambled the order of the others;
- @apollo/client ^4.3.7, the one change with some risk;
- spec fixes and a change to how Docker images are tagged. No migrations.

## What to do
1. **Choose the build.** If builds newer than -0026 exist, take the newest one that is at least a day old. Compare its revision label with b1b2c4c (`gh api repos/zammad/zammad/compare/b1b2c4c...SHA`) and read anything new. Look at issues opened since 2026-12-07 for a regression in these builds, especially around the Apollo client or websockets. If there is one, take an earlier build or hold, and say why.
2. **Test old → new on a held canary.** Follow the procedure and traps in /home/nom/.claude/projects/-home-nom-dev-apps-dispatcher/memory/upgrade-push-workflow.md (the 12-07 Zammad entries and the zammad notes). In order:
   - `HOLD=1 canary.py zammad` (it deploys the published -0013).
   - Seed a ticket: `python3 auto/jobs/once/zammad-0026/zam.py BASE EMAIL PASSWORD seed`.
   - Seed a knowledge-base answer by running `zm-kb.rb` with `rails r` over `railway ssh`. Prefix ssh with `setsid -w timeout`.
   - Swap the build: Zammad is a repo-sourced Dockerfile, so bump the `FROM` and use `railway up` from the repo root (the memory note has the form that works).
   - Run `zam.py … check`. The ticket must come back from search, the KB answer must come back from KB search, and a new ticket must be creatable.
   - `/api/v1/version` returns the source sha, not -00xx, so match it against the image's revision label.
   - Count restarts, FATAL and OOM lines in the deploy logs.
3. **Push.** If the test passed: commit the Dockerfile `FROM` change, plus the template-config pin if one exists, ending the commit message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`, and push main. Run `./publish.py zammad` only if the listing config changed, then check the live serializedConfig. Then run a fresh `canary.py zammad`.
4. **Record.** `~/go/bin/dispatcherctl upgraded <Zammad ID> <today's date>`; find the ID with `dispatcherctl upgrades`.
5. **Clean up.** Delete every canary project you created.

If any test fails and the fix isn't small and obvious, don't push. Report what failed.

## Report
Say which build was pushed, why that one, the commit sha, test results (versions read back, data survived, memory), the fresh canary result, and whether `upgraded` was recorded. Name any trap worth adding to the memory note.
