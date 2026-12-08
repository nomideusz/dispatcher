#!/usr/bin/env python3
"""Run from ~/dev/railway-templates. Prints what the publish job has to do and exits 0, or
says why there is nothing to do and exits 3. No network and no Railway login: the approved
list, the drafts' template-meta.json and the publish log are synced files, so hp runs this
too before deciding whether to wake pop-os.

  --within N   count a slot that frees in the next N seconds as free (hp: don't skip a run
               that starts a few seconds before yesterday's publish time comes round)
  --wait N     the same, and sleep until that slot has freed (pop-os, before publishing)
  --next       one line for hp to schedule by, always exit 0: "now SUMMARY" (publishable
               within 15 minutes), "publish-at @EPOCH SUMMARY" (approved, waiting for the
               slot that frees then) or "none SUMMARY" (nothing approved)"""
import datetime, json, os, re, sys, time

LIST = "publish-approved.txt"
LOG = "publish-log.jsonl"
DAY = datetime.timedelta(hours=24)
# publish.py holds the limit (Railway's 3 new templates per 24 h); it isn't imported because
# it reads the Railway login at import time, and hp has none.
try:
    DAILY_NEW = int(re.search(r"^DAILY_NEW = (\d+)", open("publish.py").read(), re.M).group(1))
except Exception:
    DAILY_NEW = 3

args = sys.argv[1:]
within, wait, nxt = 0, False, False
if len(args) == 2 and args[0] in ("--within", "--wait"):
    within, wait = int(args[1]), args[0] == "--wait"
elif args == ["--next"]:
    within, nxt = 900, True
elif args:
    sys.exit(__doc__)

approved = [l.strip().rstrip("/") for l in open(LIST)] if os.path.exists(LIST) else []
approved = [d for d in approved if d and not d.startswith("#")]
ready, stale = [], []
for d in approved:
    try:
        m = json.load(open(f"{d}/template-meta.json"))
    except Exception:
        stale.append(f"{d} (no template-meta.json)"); continue
    if m.get("published"): stale.append(f"{d} (already published)")
    elif not m.get("id"): stale.append(f"{d} (never test-deployed)")
    else: ready.append(d)
if not ready:
    msg = "nothing approved is waiting" + (f"; stale entries: {', '.join(stale)}" if stale else "")
    if nxt: print("none", msg); sys.exit(0)
    print(msg); sys.exit(3)


def used(now):
    out = []
    if os.path.exists(LOG):
        for line in open(LOG):
            if line.strip():
                at = datetime.datetime.fromisoformat(json.loads(line)["at"])
                if now - at < DAY: out.append(at)
    return sorted(out)


now = datetime.datetime.now(datetime.timezone.utc)
recent = used(now)
if len(recent) >= DAILY_NEW:
    frees = recent[0] + DAY
    secs = (frees - now).total_seconds()
    if secs > within:
        msg = f"approved and waiting: {', '.join(ready)}; no slot until {frees:%m-%d %H:%M} UTC"
        if nxt: print(f"publish-at @{int(frees.timestamp()) + 30}", msg); sys.exit(0)
        print(msg); sys.exit(3)
    if not wait:
        print(("now " if nxt else "") + f"approved and waiting: {', '.join(ready)}; a slot frees in {secs:.0f} s"); sys.exit(0)
    time.sleep(secs + 15)
    now = datetime.datetime.now(datetime.timezone.utc)
    recent = used(now)
print(("now " if nxt else "") + f"approved and waiting: {', '.join(ready)}; {DAILY_NEW - len(recent)} slot(s) free")
