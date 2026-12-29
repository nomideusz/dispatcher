#!/bin/bash
# Integration tests, for Linux and Git Bash. Only the fake HOME and CLI stubs below see jobs.
set -euo pipefail
runner="$(cd "$(dirname "$0")" && pwd)/run.sh"
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
unset SSH_ORIGINAL_COMMAND DISPATCHER_AUTO_MODEL
export DISPATCHER_AUTO_SETTLE=0
export HOME="$root" CLAUDE_CODE_OAUTH_TOKEN=fake
auto="$HOME/dev/apps/dispatcher/auto"
state="$HOME/.local/state/dispatcher-auto"
bin="$HOME/.local/bin"
mkdir -p "$bin" "$HOME/go/bin" "$auto/jobs/once" "$state" "$HOME/dev/railway-templates"
cp -r "$(dirname "$runner")/win" "$auto/"
for job in monitor build publish scout once/demo; do echo "brief for $job" > "$auto/jobs/$job.md"; done
echo 'print("no approved drafts"); exit(1)' > "$auto/approved.py"
cat > "$HOME/go/bin/dispatcherctl" <<'STUB'
#!/bin/bash
[ ! -e "$HOME/offline" ] || exit 1
echo "$*" >> "$HOME/records"
STUB
cat > "$bin/gh" <<'STUB'
#!/bin/bash
exit 0
STUB
cat > "$bin/claude" <<'STUB'
#!/bin/bash
echo "$*" >> "$HOME/claude"
case "$CLAUDE" in
  ok) echo 'Claude succeeded' ;;
  failed) echo 'unrelated error' >&2; exit 1 ;;
  timeout) exit 124 ;;
  limited)
    echo 'Finished the first draft.'
    echo "You've hit your weekly limit · resets 10am (Europe/Warsaw)" >&2
    exit 1 ;;
esac
STUB
cat > "$bin/codex" <<'STUB'
#!/bin/bash
if [ "$1" = login ]; then [ "$CODEX" != logout ]; exit; fi
[ "$1" = exec ] && [ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] || exit 5
echo "$*" >> "$HOME/codex"
while [ "$1" != --output-last-message ]; do shift || exit 2; done
cat > "$HOME/prompt"
echo 'PRIVATE TOOL OUTPUT'
case "$CODEX" in
  expired) echo 'refresh token revoked'; exit 1 ;;
  timeout) exit 124 ;;
  empty) echo '  ' > "$2" ;;
  ok) echo 'Codex succeeded' > "$2" ;;
esac
STUB
chmod +x "$bin"/* "$HOME/go/bin/dispatcherctl"
cat > "$auto/scout.py" <<'STUB'
import sys
from pathlib import Path
if sys.argv[1] == '--commit':
    assert Path(sys.argv[2]).read_text() == 'collected'
    print('committed')
else:
    Path(sys.argv[1]).write_text('collected')
    print('scout: 2 new finds')
STUB

run() { # JOB CLAUDE CODEX EXPECTED_EXIT
  local rc=0
  SSH_ORIGINAL_COMMAND="$1" CLAUDE="$2" CODEX="$3" bash "$runner" > "$HOME/output" || rc=$?
  if [ "$rc" != "$4" ]; then cat "$HOME/output"; echo "$*: got $rc"; exit 1; fi
  if grep -rqs 'PRIVATE TOOL OUTPUT' "$auto/reports" "$state/logs"; then exit 1; fi
  echo "ok $*"
}

run monitor ok ok 0
grep -q 'Claude succeeded' "$auto"/reports/*-monitor.md
run monitor failed ok 1
run monitor timeout ok 124
run publish limited ok 0
grep -q 'no approved drafts' "$HOME/output"
test ! -e "$HOME/codex"

# No new release: the alpha job ends before it costs model time. A new one reaches the prompt.
echo "brief for alpha" > "$auto/jobs/alpha.md"
echo 'print("no new release: t3os 0.0.6"); exit(3)' > "$auto/alpha.py"
: > "$HOME/claude"; : > "$HOME/records"
run alpha ok ok 0
test ! -s "$HOME/claude"
grep -q -- '--summary no new release: t3os 0.0.6 .*-alpha idle$' "$HOME/records"
echo 'print("Traceback"); print("URLError"); exit(1)' > "$auto/alpha.py"
run alpha ok ok 1
grep -q 'release check failed: URLError' "$HOME/records"
echo 'print("new: t3os 0.0.6 -> 0.0.7")' > "$auto/alpha.py"
run alpha limited ok 0
grep -q 'What the release check found: new: t3os 0.0.6 -> 0.0.7' "$HOME/prompt"
rm -f "$HOME/codex" "$state/limit-until"

# The slot check tells the page what waits and until when, and prints only its own line.
cp "$auto/approved.py" "$HOME/approved.saved"
echo 'print("publish-at @1798215266 approved and waiting: one, two; no slot until 12-25 16:13 UTC")' > "$auto/approved.py"
: > "$HOME/records"
run next ok ok 0
test "$(wc -l < "$HOME/output")" = 1
grep -q '^publish-at @1798215266 approved' "$HOME/output"
grep -q -- "--retry-at $(date -d @1798215266 -Is) --summary Waiting for a slot: one, two\. .*-publish idle$" "$HOME/records"
echo 'print("none nothing approved is waiting")' > "$auto/approved.py"
run next ok ok 0
grep -q -- '--summary nothing approved is waiting .*-publish idle$' "$HOME/records"
: > "$HOME/records"
echo 'print("now approved and waiting: one; 1 slot(s) free")' > "$auto/approved.py"
run next ok ok 0
test ! -s "$HOME/records"
touch "$HOME/offline"
echo 'print("publish-at @1798215266 approved and waiting: one; no slot until x")' > "$auto/approved.py"
run next ok ok 0
grep -q '^publish-at' "$HOME/output"
rm -f "$HOME/offline"; mv "$HOME/approved.saved" "$auto/approved.py"

# A failed backup keeps the original session and the hp retry protocol.
run build limited expired 76
grep -q '^retry-at @[0-9]' "$HOME/output"
grep -q 'Codex login expired' "$auto"/reports/*-build.md
grep -q 'Finished the first draft' "$HOME/prompt"
sid=$(cat "$state/owed-build")
test -n "$sid"
run build-retry limited empty 76
test "$(cat "$state/owed-build")" = "$sid"
grep -q 'Previous report: .*build.md' "$HOME/prompt"
run build-retry limited timeout 76
grep -q 'Codex ran out of time' "$HOME/output"
test "$(cat "$state/owed-build")" = "$sid"
run build-retry limited ok 0
grep -q 'brief for build' "$HOME/prompt"
grep -q 'Codex is running' "$HOME/records"
grep -q 'Codex succeeded' "$auto"/reports/*-build.md
test ! -e "$state/owed-build"
test -s "$state/limit-until"
run build-retry limited ok 0
grep -q 'nothing to retry' "$HOME/output"

# A previously confirmed limit bypasses a full Claude session.
run scout limited ok 0
grep -q 'scout-finds.json' "$HOME/prompt"
grep -q 'committed' "$HOME/output"
grep -q 'single word ok' <(tail -1 "$HOME/claude")
run once-demo limited logout 76
test -f "$auto/jobs/once/demo.md"
run once-demo-retry limited ok 0
test -f "$auto"/jobs/once/done/*-demo.md

# A limit on a different model should not affect Opus.
echo "$(($(date +%s) + 3600)) fable" > "$state/limit-until"
run monitor ok ok 0
grep -q 'Claude succeeded' "$auto"/reports/*-monitor.md

# New limits can be recovered in the same run. Resetting early resumes Claude.
run monitor limited ok 0
grep -q 'Codex succeeded' "$auto"/reports/*-monitor.md
test ! -e "$state/owed-monitor"
echo "$sid" > "$state/owed-build"
run build-retry ok ok 0
grep -q -- "--resume $sid" "$HOME/claude"
test ! -e "$state/limit-until"
test ! -e "$state/owed-build"
grep -q 'build ok$' "$HOME/records"

# Our own "usage limit ... is off" log message cannot trigger another handoff.
echo "$(($(date +%s) + 3600)) all" > "$state/limit-until"
run monitor failed ok 1
test ! -e "$state/owed-monitor"

# A run Dispatcher never received is kept, with its report, and goes out with the next post.
rm -f "$state/limit-until"
touch "$HOME/offline"
run monitor ok ok 0
kept=$(ls "$state/unposted")
[[ "$kept" == *-monitor ]]
rm -f "$HOME/offline"; : > "$HOME/records"
run resend ok ok 0
grep -q '^0 run' "$HOME/output"
grep -q -- "--report .*-monitor.md .*$kept ok$" "$HOME/records"
touch "$HOME/offline"
run monitor ok ok 0
rm -f "$HOME/offline"; : > "$HOME/records"
sleep 1
run build ok ok 0
grep -q 'monitor ok$' "$HOME/records"
test -z "$(ls "$state/unposted")"

# Missed jobs all start at once: none is skipped, and the build lets the short ones go first.
: > "$HOME/records"
mkdir -p "$state/queue"; : > "$state/queue/monitor-99999999" # left by a power cut
if [ "$(uname -o)" = Msys ]; then
  coproc HOLD { exec python -X utf8 -I "$auto/win/lock.py" "$state/lock" 0; }
  read -r _ <&"${HOLD[0]}"
  release() { eval "exec ${HOLD[1]}>&-"; }
else
  exec 8>"$state/lock"; flock 8
  release() { exec 8>&-; }
fi
queued() { SSH_ORIGINAL_COMMAND="$1" DISPATCHER_AUTO_SETTLE=2 CLAUDE=ok CODEX=ok bash "$runner" >/dev/null; }
queued build 8>&- & b=$!
queued monitor 8>&- & m=$!
queued scout 8>&- & s=$!
sleep 4
test ! -s "$HOME/records"
release
wait $b; wait $m; wait $s
test "$(grep -c ' ok$' "$HOME/records")" = 3
if grep -q 'skipped' "$HOME/records"; then exit 1; fi
grep ' ok$' "$HOME/records" | tail -1 | grep -q 'build ok$'
test "$(ls "$state/queue")" = monitor-99999999
echo "ok missed jobs queue"
echo "all passed"
