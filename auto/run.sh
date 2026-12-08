#!/bin/bash
# Unattended Dispatcher jobs on this machine. hp starts them over SSH with a key that can
# run nothing else (authorized_keys: command="…/auto/run.sh"), so the job name arrives in
# SSH_ORIGINAL_COMMAND; by hand: auto/run.sh JOB.
#   ping      answer "ok" (hp uses it to see whether the machine is up)
#   idle      "idle" when nobody is logged in at the desk and no Claude session runs
#   next      when publishing is next due (approved.py --next): hp asks after a build or
#             publish run and sets a one-off timer for the moment the next slot frees
#   doctor    which logins the jobs can use right now
#   status    the latest report of each job
#   scout     new apps from discovery sources → proposals    (scout.py, jobs/scout.md)
#   monitor   read-only routine check                        (jobs/monitor.md)
#   build     candidates → tested drafts, never published    (jobs/build.md)
#   publish   publish drafts the owner approved              (jobs/publish.md)
#   upgrades  read the upgrade queue, report only            (jobs/upgrades.md)
#   recheck   old skips whose reason may have changed        (jobs/recheck.md)
#   once-NAME a one-off job with the brief jobs/once/NAME.md (helpers in jobs/once/NAME/), 4 h limit;
#             hp starts it from a one-off timer, and the brief moves to jobs/once/done/ once it ends well
#   JOB-retry the run JOB owes after a usage limit; nothing happens if none is owed
# A job stopped by the Claude usage limit exits 76 and prints "retry-at @EPOCH"; hp then sets
# a one-off timer for JOB-retry, which wakes this machine and resumes the same session.
set -u
JOB="${SSH_ORIGINAL_COMMAND:-${1:-}}"
RETRY=0
case "$JOB" in *-retry) RETRY=1; JOB=${JOB%-retry} ;; esac
REPO="$HOME/dev/apps/dispatcher"
AUTO="$REPO/auto"
TEMPLATES="$HOME/dev/railway-templates"
STATE="$HOME/.local/state/dispatcher-auto"
mkdir -p "$STATE/logs" "$AUTO/reports"

export PATH="$HOME/.local/bin:$HOME/go/bin:$HOME/.local/share/fnm:$HOME/.bun/bin:/usr/local/bin:/usr/bin:/bin"
command -v fnm >/dev/null 2>&1 && eval "$(fnm env --shell bash 2>/dev/null)"
# Logins that work with nobody at the desk, if the owner keeps any (their file, mode 600):
# CLAUDE_CODE_OAUTH_TOKEN from `claude setup-token`, GH_TOKEN for gh and git.
# Read as NAME=VALUE lines, never run as a script: a malformed line must not end up in a log.
if [ -r "$HOME/.config/dispatcher-auto.env" ]; then
  while IFS='=' read -r k v || [ -n "$k" ]; do
    v=${v%$'\r'}; v=${v#[\"\']}; v=${v%[\"\']}
    case "$k" in CLAUDE_CODE_OAUTH_TOKEN | GH_TOKEN | DISPATCHER_AUTO_MODEL | LIMIT_PROBE_EVERY) [ -n "$v" ] && export "$k=$v" ;; esac
  done < "$HOME/.config/dispatcher-auto.env"
  unset k v
fi
# A session started over SSH has no desktop bus address; gh keeps its token in the keyring.
: "${XDG_RUNTIME_DIR:=/run/user/$(id -u)}"; export XDG_RUNTIME_DIR
[ -S "$XDG_RUNTIME_DIR/bus" ] && export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}"

# Jobs run on Opus: it has more usage than Fable and rarely meets its limit. A limit that names
# one model ("You've hit your Fable limit") holds up only jobs on that model.
MODEL="${DISPATCHER_AUTO_MODEL:-opus}"
# While a limit is on, look again this often (seconds): it may be reset by hand before the
# time Claude names, and then the owed runs go ahead at the next look.
PROBE_EVERY="${LIMIT_PROBE_EVERY:-10800}"

others() { pgrep -u "$(id -u)" -f '(^|/)claude( |$)' | wc -l; }
desk_session() { # someone using the machine: a desktop login (not the greeter) or an SSH terminal
  local s uid
  for s in $(loginctl list-sessions --no-legend 2>/dev/null | awk '{print $1}'); do
    [ "$(loginctl show-session "$s" -p Class --value 2>/dev/null)" = user ] || continue
    [ "$(loginctl show-session "$s" -p Remote --value 2>/dev/null)" = yes ] && continue # SSH: told below
    uid=$(loginctl show-session "$s" -p User --value 2>/dev/null)
    [ "${uid:-0}" -ge 1000 ] || continue # the greeter's own session
    case "$(loginctl show-session "$s" -p Type --value 2>/dev/null)" in wayland | x11) return 0 ;; esac
  done
  # logind calls every SSH session Type=tty, hp's terminal-less job runs and this very check
  # included, so that can't tell a person from a job. A real SSH terminal has a pty in utmp.
  who 2>/dev/null | awk '$2 ~ /^pts\// {found = 1} END {exit !found}'
}
# A real call, not `gh auth status`: with GH_TOKEN set and the keyring locked, status still
# fails on the keyring entry while every command works.
gh_ok() { timeout 20 gh api user -q .login >/dev/null 2>&1; }
# When the usage limit named in these files resets, as an epoch with a 3-minute margin; fails
# if no limit was hit. Claude prints e.g. "You've hit your 5-hour limit · resets 10:10am
# (Europe/Warsaw)" or "… weekly limit · resets Dec 9, 10am (Europe/Warsaw)". A message whose
# time can't be read means another try in an hour.
limit_reset() {
  local line when tz t now
  line=$(grep -h -i -m1 -E "hit your .*limit|usage limit|limit will reset" "$@" 2>/dev/null) || return 1
  now=$(date +%s)
  when=$(printf '%s' "$line" | sed -nE 's/.*resets? (at )?([^()]*[0-9][^()]*).*/\2/Ip' | tr -d ',' | sed 's/ *$//')
  tz=$(printf '%s' "$line" | sed -nE 's/.*\(([A-Za-z_]+\/[A-Za-z_\/+-]+|UTC)\).*/\1/p')
  if [ -n "$when" ]; then
    if [ -n "$tz" ]; then t=$(TZ="$tz" date -d "$when" +%s 2>/dev/null); else t=$(date -d "$when" +%s 2>/dev/null); fi
  fi
  if [ -z "${t:-}" ]; then t=$((now + 3600))
  elif [ "$t" -le "$now" ]; then t=$((t + 86400)) # a bare time of day that already passed: tomorrow
  fi
  [ "$t" -gt $((now + 8 * 86400)) ] && t=$((now + 3600))
  echo $((t + 180))
}
# Which model the limit in these files belongs to (fable, opus, …), or "all" for the account's
# 5-hour and weekly limits.
limit_scope() {
  local m
  m=$(grep -h -o -i -m1 -E "hit your (fable|opus|sonnet|haiku) limit" "$@" 2>/dev/null | head -1 | awk '{print tolower($3)}')
  echo "${m:-all}"
}
# Does a limit of this scope stop jobs on $MODEL?
limit_applies() { [ "$1" = all ] || [[ "${MODEL,,}" == *"$1"* ]]; }
# A one-line request on $MODEL: is the limit still on? Prints "EPOCH SCOPE" and fails if so.
# Anything else (it answered, or failed some other way) counts as off; the job then finds out.
limit_probe() {
  local f rc
  f=$(mktemp)
  (cd "$STATE" && timeout 120 claude -p "Reply with the single word ok." --model "$MODEL" --tools "" \
     --strict-mcp-config --no-session-persistence --output-format text) > "$f" 2>&1; rc=$?
  if [ $rc -ne 0 ] && grep -q -i -E "hit your .*limit|usage limit|limit will reset" "$f"; then
    echo "$(limit_reset "$f") $(limit_scope "$f")"; rm -f "$f"; return 1
  fi
  rm -f "$f"; return 0
}

case "$JOB" in
  ping) echo ok; exit 0 ;;
  next) cd "$TEMPLATES" && python3 -I "$AUTO/approved.py" --next; exit 0 ;;
  idle)
    if desk_session; then echo "busy: someone is logged in"
    elif [ "$(others)" -gt 0 ]; then echo "busy: a Claude session is running"
    elif [ -e "$STATE/lock" ] && ! flock -n "$STATE/lock" true; then echo "busy: a job is running"
    else echo idle; fi
    exit 0 ;;
  doctor)
    command -v claude >/dev/null && echo "claude: $(claude --version 2>&1 | head -1)" || echo "claude: MISSING"
    gh_ok && echo "github: ok" || echo "github: LOCKED (the token is in the desktop keyring; log in at the desk, or store it in a file)"
    timeout 30 "$HOME/go/bin/dispatcherctl" templates >/dev/null 2>&1 && echo "dispatcher: ok" || echo "dispatcher: NOT LOGGED IN (dispatcherctl login)"
    timeout 30 railway whoami >/dev/null 2>&1 && echo "railway: ok" || echo "railway: NOT LOGGED IN"
    (cd "$TEMPLATES" && python3 publish.py --slots 2>&1 | head -1)
    exit 0 ;;
  status)
    for j in scout monitor build publish upgrades recheck; do
      f=$(ls -t "$AUTO/reports/"*"-$j.md" 2>/dev/null | head -1)
      [ -n "$f" ] && { echo "== $j: $(basename "$f")"; head -12 "$f"; echo; } || echo "== $j: no report yet"
    done
    exit 0 ;;
  scout) LIMIT=90m; WAIT=7200; NEEDS_GH=0 ;;
  monitor) LIMIT=45m; WAIT=7200; NEEDS_GH=0 ;;
  build) LIMIT=5h; WAIT=7200; NEEDS_GH=1 ;;
  publish) LIMIT=3h; WAIT=0; NEEDS_GH=1 ;;
  upgrades) LIMIT=90m; WAIT=7200; NEEDS_GH=0 ;;
  recheck) LIMIT=90m; WAIT=7200; NEEDS_GH=0 ;;
  once-*)
    case "${JOB#once-}" in *[!a-z0-9-]* | "") echo "bad one-off name: '$JOB'"; exit 2 ;; esac
    BRIEF="$AUTO/jobs/once/${JOB#once-}.md"
    [ -f "$BRIEF" ] || { echo "no brief for $JOB: $BRIEF (already done?)"; exit 0; }
    LIMIT=4h; WAIT=7200; NEEDS_GH=1 ;;
  *) echo "unknown job: '$JOB' (ping idle doctor status scout monitor build publish upgrades recheck)"; exit 2 ;;
esac

: "${BRIEF:=$AUTO/jobs/$JOB.md}"
stamp=$(date +%F-%H%M)
report="$AUTO/reports/$stamp-$JOB.md"
log="$STATE/logs/$stamp-$JOB.log"
say() { echo "$(date '+%F %T') $*" | tee -a "$log"; }
started=$(date -Is)
# Post this run to Dispatcher's Automation page, with its report and log. A failed post
# never stops the job; it is only logged.
record() { # STATUS [EXIT_CODE] [RETRY_EPOCH] [SUMMARY]
  local a=(--started "$started")
  [ "$1" != running ] && a+=(--ended "$(date -Is)")
  [ -n "${2:-}" ] && a+=(--rc "$2")
  [ -n "${3:-}" ] && a+=(--retry-at "$(date -d "@$3" -Is)")
  [ -n "${4:-}" ] && a+=(--summary "$4")
  [ -s "$report" ] && a+=(--report "$report")
  [ -s "$log" ] && a+=(--log "$log")
  timeout 60 "$HOME/go/bin/dispatcherctl" --compact auto-run "${a[@]}" "$stamp-$JOB" "$1" >/dev/null 2>>"$log" ||
    echo "$(date '+%F %T') could not post the run to Dispatcher" >> "$log"
}

# A run owed after a usage limit: the file's first line is the session to resume, empty when
# the job never started. Older than 8 days, it is dropped and the job starts afresh.
owe="$STATE/owed-$JOB"
until_file="$STATE/limit-until" # epoch when the account's usage limit resets
resume_sid=""
if [ -f "$owe" ] && [ $(($(date +%s) - $(stat -c %Y "$owe"))) -gt 691200 ]; then rm -f "$owe"; fi
if [ -f "$owe" ]; then read -r resume_sid < "$owe" || true
elif [ "$RETRY" = 1 ]; then echo "$(date '+%F %T') $JOB: no run is owed, nothing to retry"; exit 0
fi
put_off() { # EPOCH_OF_RESET STATUS: limit (this run was stopped) or deferred (never started)
  local at=$1 now
  now=$(date +%s)
  # Come back at the reset, or sooner to see whether it was reset early.
  [ "$at" -gt $((now + PROBE_EVERY)) ] && at=$((now + PROBE_EVERY))
  say "$JOB put off: the Claude usage limit resets $(date -d "@$1" '+%F %H:%M'); next look $(date -d "@$at" '+%F %H:%M')"
  if [ "$2" = deferred ]; then record deferred 76 "$at" "Put off: the Claude usage limit on $MODEL resets $(date -d "@$1" '+%a %H:%M'); looking again $(date -d "@$at" '+%a %H:%M') in case it was reset early."
  else record limit 76 "$at"; fi
  echo "retry-at @$at"; exit 76
}

# Cheap checks first, so a run with nothing to do costs no model time.
if [ "$JOB" = publish ] && [ -z "$resume_sid" ]; then
  # hp starts this run when a slot frees (or is about to): a slot that frees within 15
  # minutes is waited for.
  todo=$(cd "$TEMPLATES" && python3 -I "$AUTO/approved.py" --wait 900 2>&1); rc=$?
  if [ $rc -ne 0 ]; then say "publish: $todo"; record idle 0 "" "$todo"; exit 0; fi
  say "publish: $todo"
fi
if [ "$NEEDS_GH" = 1 ] && ! gh_ok; then
  msg="$JOB skipped: the GitHub login is locked. It lives in the desktop keyring, which opens when you log in at the desk."
  say "$msg"; printf '# %s %s\n\n%s\n' "$JOB" "$stamp" "$msg" > "$report"; record skipped 3 "" "$msg"; exit 3
fi
# Another job already hit a limit that holds up this model: ask Claude once (a one-line
# request) whether it is still on, since it may have been reset early. Still on: don't spend
# a start, come back later. The file holds "EPOCH SCOPE"; a bare epoch is the account's limit.
read -r limit_until limit_for < "$until_file" 2>/dev/null; limit_until=${limit_until:-0}; limit_for=${limit_for:-all}
if [ "$limit_until" -gt "$(date +%s)" ] && limit_applies "$limit_for"; then
  if probe=$(limit_probe); then
    say "the $limit_for usage limit (due to reset $(date -d "@$limit_until" '+%F %H:%M')) is off already; going ahead"
    rm -f "$until_file"
  else
    read -r p_at p_for <<< "$probe"
    echo "$probe" > "$until_file"
    [ -f "$owe" ] || : > "$owe"; put_off "$p_at" deferred
  fi
fi

exec 9>"$STATE/lock"
if ! flock -w "$WAIT" 9; then
  say "$JOB skipped: another job holds the lock"; record skipped 75 "" "Skipped: another job held the lock for $((WAIT / 60)) minutes."; exit 75
fi

extra=""
finds="$STATE/scout-finds.json"
if [ "$JOB" = scout ] && [ -z "$resume_sid" ]; then
  if ! out=$(cd "$REPO" && python3 -I "$AUTO/scout.py" "$finds" 2>&1); then
    say "scout: collecting failed: $out"; printf '# scout %s\n\nCollecting failed:\n\n%s\n' "$stamp" "$out" > "$report"; record failed 1; exit 1
  fi
  say "$out"
  if printf '%s' "$out" | grep -q '^scout: 0 new finds'; then record idle 0 "" "$(printf '%s' "$out" | head -1)"; exit 0; fi
  extra="
The finds file is $finds."
fi

if ! gh_ok; then
  extra="$extra
\`gh\` can't be used in this run: its token sits in the desktop keyring, which stays locked until the owner logs in at the desk, and a timer started this machine. The token is not dead, so don't report it as invalid and don't tell the owner to run \`gh auth login\`. Read GitHub through public pages instead, and say in one line that gh was locked."
fi

when="Today is $(date +%F) ($(date +%A)), local time $(date +%H:%M) $(date +%Z). This is an unattended run started by a timer: nobody is reading along and nobody can answer a question. Your final message is saved as the report at $report, so make it the whole report. Background agents and commands are waited for, so starting them is fine, but your last turn must still be the whole report: write it after they finish, never \"I'll write the report once they are done\"."
if [ -n "$resume_sid" ]; then
  sid=$resume_sid
  prompt="The Claude usage limit stopped this run part-way; it has reset now. Carry on with the same job from where you stopped. Time has passed, so first check the state of anything you were in the middle of (scratch Railway projects, drafts, half-written records) before going on.$extra

$when The report must cover the whole job, including what you did before the stop."
  args=(--resume "$sid")
  say "resuming $JOB session $sid on $MODEL (limit $LIMIT)"
else
  sid=$(cat /proc/sys/kernel/random/uuid)
  prompt="$(cat "$BRIEF")$extra

$when"
  args=(--session-id "$sid" --name "auto-$JOB-$stamp")
  say "starting $JOB on $MODEL (limit $LIMIT)"
fi
rm -f "$owe"
record running
cd "$REPO" || exit 1
# claude -p stops background agents 10 minutes after its last turn unless this is 0;
# the build hands drafts to background agents, and four builds (12-01 to 12-07) lost
# theirs that way. The outer timeout still bounds the run.
export CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0
timeout --signal=TERM --kill-after=120 "$LIMIT" \
  claude -p "$prompt" "${args[@]}" --model "$MODEL" --permission-mode bypassPermissions --output-format text \
  > "$report.tmp" 2>> "$log"
rc=$?
reset=""
[ $rc -ne 0 ] && [ $rc -ne 124 ] && reset=$(limit_reset "$report.tmp" "$log")
{ printf '# %s %s\n\n' "$JOB" "$stamp"
  [ -n "$reset" ] && printf '**Stopped by the Claude usage limit; the same session resumes after it resets, at %s.**\n\n' "$(date -d "@$reset" '+%F %H:%M')"
  [ $rc -eq 124 ] && printf '**Stopped at the %s time limit; what follows may be incomplete.**\n\n' "$LIMIT"
  [ $rc -ne 0 ] && [ $rc -ne 124 ] && printf '**The run ended with exit code %s; see %s.**\n\n' "$rc" "$log"
  cat "$report.tmp"; } > "$report"
rm -f "$report.tmp"
if [ -n "$reset" ]; then
  echo "$reset $(limit_scope "$report" "$log")" > "$until_file"; echo "$sid" > "$owe"
  put_off "$reset" limit
fi
case "$JOB" in once-*) [ $rc -eq 0 ] && mkdir -p "$AUTO/jobs/once/done" && mv "$BRIEF" "$AUTO/jobs/once/done/$stamp-${JOB#once-}.md" ;; esac
[ "$JOB" = scout ] && [ $rc -eq 0 ] && say "$(python3 -I "$AUTO/scout.py" --commit "$finds" 2>&1)"
say "$JOB ended with $rc; report $report"
case $rc in 0) record ok 0 ;; 124) record timeout 124 ;; *) record failed "$rc" ;; esac
exit $rc
