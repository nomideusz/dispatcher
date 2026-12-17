# One-off: OpenCode 2.5.1 → newest aged 2.6.x (the Rust web UI)

The owner approved this on 2026-12-17 ("schedule the OpenCode one-off"). It runs on 2026-12-19 so 2.6.x has had two days to settle.

## Why
OpenCode 2.6.0 (2026-12-17 08:44Z) and 2.6.1 (12:59Z) replace the desktop app and the web UI that `opencode serve` embeds with a Rust UI ("Rune", the web build runs as WebAssembly). It's not a security release. The server and `@opencode/cli` stay the TypeScript core. What touches our template (the web UI behind nginx on the Railway domain):
- The web UI needs WebAssembly JSPI: Chrome/Edge 137+, Firefox 153+, Safari 27+ (all iPhone/iPad browsers need iOS 27+). Upstream PR anomalyco/opencode#72249 ("remove WebAssembly JSPI requirement from web client", opened 12-17) would drop that.
- `opencode_session` cookies are gone. `GET /auth/connect/:code` redirects to `/#pair=<code>`, and API clients send the token as `Authorization: Basic`, which now enforces `config.username`. Our nginx sends `Basic opencode:$OPENCODE_SERVER_PASSWORD` on /healthcheck only.
- Reverse proxies must keep the server's `Cache-Control: no-cache` and `ETag` on `app.js` and `app_bg.wasm` (our nginx doesn't touch them; check).
- SQLite migrations only go forward; the installer rejects x64 CPUs without SSE4.2+POPCNT.
- Desktop/web file previews (Office, inline PDF) are desktop-only in the embedded web UI now.
OpenCode has 25 running instances (~$4.28/30d). The template is ~/dev/railway-templates/opencode (templateId 84eaad68-4b82-4232-bb39-3f3d07b834e6, code opencode-cloud). It's image-sourced: `.github/workflows/image.yml` builds `ghcr.io/two-workspaces/opencode:<sha>` and template-config.json pins it. `ARG OPENCODE_VERSION` in the Dockerfile sets the npm version. The `no-sshd` change is already in main (checked 12-17). OpenCode canaries are allowed: sshd is off without ROOT_PASSWORD/AUTHORIZED_KEYS. Don't set either.

## What to do
1. **Choose the version.** Read the 2.6.x releases and the open issues since 12-17. Take the newest 2.6.x that is at least a day old and has no open regression about `opencode serve`, the web UI, sign-in/pairing, reverse proxies, or migrations. Note whether #72249 (or another JSPI removal) is in it.
   - If an aged release drops the JSPI requirement, take it.
   - If none does, still build and test it, but **don't push**. Leave the work on a branch `upg-2-6` (image built from the branch is fine) and report it. The owner decides whether to take the browser floor.
2. **Test old → new on a held canary.** The procedure is in /home/nom/.claude/projects/-home-nom-dev-apps-dispatcher/memory/upgrade-push-workflow.md (lines 1–110, then grep "OpenCode"). In order:
   - `HOLD=1 canary.py opencode` (deploys the published 2.5.1).
   - Seed over the API with basic auth (`opencode:<password>`): create a session in /root/workspace, send one message on a free Zen model so it has history, and leave a file in /root/workspace.
   - Switch the canary's service to the new image (`serviceInstanceUpdate` source.image + `serviceInstanceDeployV2`; Redeploy reuses the old image).
   - Check: `opencode --version` in the logs' "box ready" line, /healthcheck 200, the seeded session and its messages are still listed, the workspace file is there, a new message gets an answer. Drive the web UI with playwright-core (`~/node_modules/playwright-core`, `/opt/google/chrome/chrome` headless, Chrome 159 has JSPI): open the domain, sign in the way the README says (**Use password**), and confirm the sign-in holds after a reload and after a redeploy. Check the pairing flow too if the UI offers it. Read the response headers of `app.js`/`app_bg.wasm` through the Railway domain (no-cache + ETag must survive nginx and Railway's edge). Open a terminal tab and run a command.
   - Count restarts and OOM lines in `deploymentLogs` (canary.py passes crash loops), and check memory under a 1 GB cap (the entrypoint's notice page triggers below ~1 GB).
3. **Push** (only when step 1 allows it and the test passed). Bump `ARG OPENCODE_VERSION`, update the README in the same commit: say the web UI is OpenCode's new Rust UI, give the browser floor if one remains, rewrite **First use** and **Upgrading** for the new sign-in, and add a line that going back to 2.5 isn't supported (forward-only database). Commit (message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`), push main to every push URL, wait for the image workflow, set template-config.json's image to the new sha, commit and push that, then `./publish.py opencode`. Diff the live `template(id)` against the local template-meta first and copy the live values. The live name is "OpenCode". If it fits under the description limit, mention the Rust web UI in the description. Then run a fresh `canary.py opencode`.
4. **Record.** `~/go/bin/dispatcherctl upgraded 84eaad68-4b82-4232-bb39-3f3d07b834e6 <today's UTC date>`.
5. **Clean up.** Delete every canary project you created and list projects to confirm.

If any test fails and the fix isn't small and obvious, don't push. Report what failed and what it would take.

## Report
The version chosen and why (JSPI status), the commit shas or the branch, the test results (session and workspace survived, web sign-in after reload and redeploy, cache headers, terminal, memory at 1 GB, restarts), the fresh canary result, whether the listing was republished, and whether `upgraded` was recorded. Name any trap worth adding to the memory note.
