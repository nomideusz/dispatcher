#!/usr/bin/env python3
"""Routine check: live figures from dispatcherctl, compared with the last run.

Prints one report and saves the figures to last.json beside this file, so the
next run (days or weeks later) can say what moved. --dry-run skips the save.
--only SECTION prints one section in more detail and never saves.
"""
import json
import os
import re
import shutil
import subprocess
import sys
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from statistics import median
from urllib.parse import urlencode

HERE = os.path.dirname(os.path.abspath(__file__))
LAST = os.path.join(HERE, "last.json")
REVIEWED = os.path.join(HERE, "advisories-reviewed.txt")  # advisories that don't reach our templates, and why
CTL = os.environ.get("DISPATCHERCTL") or shutil.which("dispatcherctl") or os.path.expanduser("~/go/bin/dispatcherctl")
HEALTH_FLOOR = 75  # search sorts under 75 below unscored listings (probe log, 3 Dec)
FIX_TEST_PROJECTS = 5  # new projects a fix needs before it can be judged (Dispatcher's Health watch uses the same)
# Health's pace, as the Health page reads it (web/src/lib/health.ts): the score
# counts the latest 25 deploys at most, each service of a project on its own,
# and reads each one's state now; the instances running don't enter into it. A
# healthy deploy leaves at 31 days old; a failing one stays until it recovers,
# is deleted or newer ones push it out (measured 26 Dec over every template's
# hourly history). A template that collects 25 new deploys within those 31 days
# scores all 25, so new ones set it and a fix shows in days; a slower one
# scores fewer, each for more points.
SCORED_DEPLOYS = 25
SCORE_WINDOW_DAYS = 31
WATCH_DAYS = 14  # the stretch pace and falls are read over
SLOW_FILL_DAYS = SCORE_WINDOW_DAYS
HEALTH_FALL = 5  # points lost over the stretch that count as falling
FEW_PROJECTS = 2  # new projects in the stretch at or under which a fall is the deploys already in the score
# Short rises in quiet hours over the stretch from which a score reads as an
# instance asleep on the Free plan and waking when used (web/src/lib/health.ts).
SLEEP_WAKES = 3
FIX_FIRST = 10  # earning templates under the floor with no working fix before publishing pauses
PLUMBING = {"Storage", "Starters", "Queues"}  # databases, boilerplates and queues: not apps we build
SECTIONS = ("signals", "health", "catalog", "upgrades", "search", "candidates", "verdict", "payouts")
VOID = {"FAILED", "CANCELLED", "CANCELED", "REJECTED"}  # withdrawals where no money moved
UPGRADE_EVERY = 7  # days between upgrade pushes before the section is due
# Railway allows 3 first publishes per workspace per rolling 24 h (docs: templates/publish-and-share#publishing-limits).
# ~/dev/railway-templates/publish.py logs each one; the folder is synced between machines.
TEMPLATES_DIR = os.environ.get("RAILWAY_TEMPLATES") or os.path.expanduser("~/dev/railway-templates")
DAILY_NEW = 3
TIERS = ("exact name, or slug + words in name", "name starts with it", "name has the words", "incomplete name match")


def words(text):
    return re.findall(r"[^\W_]+", (text or "").lower())


def matched(terms, text):
    """Positions covered by this field. Only the final term can be a prefix."""
    tokens = words(text)
    return {i for i, term in enumerate(terms)
            if term in tokens or (i == len(terms) - 1 and any(w.startswith(term) for w in tokens))}


def listing_note(query, row):
    """Describe the listing and flag terms found only through category or languages."""
    category, languages = row.get("category"), row.get("languages")
    rank = row.get("categoryRank")
    label = (category or "?") + (f" #{rank} by recent projects" if rank else "")
    detected = "unknown" if languages is None else ", ".join(languages) or "none"
    label += f" · languages {detected}"
    terms = words(query)
    # Longer queries can return partial matches. Don't claim a field was
    # necessary when we lack data or cannot account for the whole query.
    if not 1 <= len(terms) <= 2 or languages is None or not category or row.get("description") is None:
        return label
    text = matched(terms, " ".join(row.get(k) or "" for k in ("name", "code", "description")))
    cat = matched(terms, category)
    lang = matched(terms, " ".join(languages))
    if len(text | cat | lang) == len(terms):
        for field, unique in (("category", cat - text - lang), ("language", lang - text - cat)):
            if unique:
                label += f" · {field} alone covers " + ", ".join(terms[i] for i in sorted(unique))
    return label


def tier(query, name, code):
    """Estimated name tier for a result. A match through other fields
    (slug, description, category, languages) alone doesn't establish a boost."""
    q = query.lower().strip()
    n = (name or "").lower()
    # A " | tagline" makes the name longer than the query: tier 1, not 0.
    terms = words(q)
    has_words = bool(terms) and len(matched(terms, n)) == len(terms)
    if n == q or ((code or "").lower() == "-".join(terms) and has_words):
        return 0
    if n.startswith(q) and has_words:
        return 1
    if has_words:
        return 2
    return 3


def band(t):
    """The health band search sorts by within a tier: exactly 100 > 75-99 >
    unscored > under 75. Dispatcher stores the marketplace's score, null
    while unscored (since 2026-11-08; before, it stored 100), and a template
    with no active projects has never had one."""
    h = t.get("health")
    if not t.get("activeProjects") or h is None:
        return "unscored"
    if h >= 100:
        return "100"
    return f"{h:.0f} (75-99 band)" if h >= HEALTH_FLOOR else f"{h:.0f} (under 75: below unscored)"


def get(*args):
    # utf-8, not the locale's: template names hold characters cp1252 can't read.
    out = subprocess.run([CTL, "--compact", *args], capture_output=True, text=True, encoding="utf-8", timeout=120)
    if out.returncode != 0:
        sys.exit(f"dispatcherctl {' '.join(args)} failed: {out.stderr.strip()}")
    return json.loads(out.stdout)


# Use complete UTC days. The scheduled report runs before the next search.
# These are review thresholds, not a classification of abuse or failed deploys.
SPIKE_MIN = 50
SPIKE_FACTOR = 5
DEPLOYS_PER_PROJECT = 10
RANK_LOSS = 3
SIGNAL_LIMIT = 6


def daily_signals(series, day):
    """Compare successive closes. A gap or a counter reset isn't a daily gain."""
    index = {d: i for i, d in enumerate(series["days"])}
    dates = [(day - timedelta(days=i)).isoformat() for i in range(16)]
    if not all(d in index for d in dates[:2]):
        raise ValueError("missing daily data for " + " or ".join(dates[:2]))
    lost, spikes = {}, []
    for row in series["templates"]:
        tid = row["templateId"]

        def value(field, i):
            col = index.get(dates[i])
            return row[field][col] if col is not None else None

        def gain(field, i):
            now, before = value(field, i), value(field, i + 1)
            if now is not None and before is not None and now >= before:
                return now - before

        current = value("health", 0)
        if value("health", 1) == 100 and current is not None and current < 100:
            lost[tid] = current
        deploys, projects = gain("deployments", 0), gain("projects", 0)
        if deploys is None or deploys < SPIKE_MIN or projects is None:
            continue
        if deploys < DEPLOYS_PER_PROJECT * max(1, projects):
            continue
        baseline = [n for i in range(1, 15) if (n := gain("deployments", i)) is not None]
        if len(baseline) < 7:
            continue
        typical = median(baseline)
        if deploys >= SPIKE_FACTOR * max(1, typical):
            spikes.append((deploys, projects, typical, tid))
    return lost, sorted(spikes, reverse=True)


def raw_window(dataset, start, end):
    """One fixed, exclusive end for all pages, including ties at the page boundary."""
    offset = 0
    while True:
        params = urlencode(dict(since=start.isoformat(), until=end.isoformat(), limit=10000, offset=offset))
        page = get("get", f"/api/raw/{dataset}?{params}")
        yield from page["rows"]
        if not page["truncated"]:
            break
        if not page["rows"]:
            raise ValueError(f"{dataset} page was empty and marked truncated")
        offset += len(page["rows"])


def search_day(day):
    """Keep only the latest complete run of the day. Zero represents a sampled empty query."""
    results = {}
    stamp = None
    for r in raw_window("search", day, day + timedelta(days=1)):
        stamp = stamp or r["sampledAt"]
        if r["sampledAt"] != stamp:
            break
        hits = results.setdefault(r["query"], {})
        if r["position"]:
            hits[r["templateId"]] = (r["position"], r["code"])
    if not stamp:
        raise ValueError(f"no search results collected on {day}")
    # Only use a recent, published reading from before this search run.
    at = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    health = {}
    for r in raw_window("snapshots", at - timedelta(minutes=150), at):
        if r["status"] == "PUBLISHED":
            health.setdefault(r["templateId"], r["templateHealth"])
    return results, health


def rank_losses(ours, previous, current, detail=False):
    """Compare each listing by ID, even when a sibling still leads the query."""
    before, h0 = previous
    after, h1 = current
    losses = []
    for query in before.keys() & after.keys():
        old, new = before[query], after[query]
        for tid in old.keys() & ours.keys():
            prior = old[tid][0]
            pos = new[tid][0] if tid in new else None
            if pos is not None and pos <= prior:
                continue
            start, end = h0.get(tid), h1.get(tid)
            crossed = (start is not None and end is not None
                       and ((start == 100 and end < 100) or end < HEALTH_FLOOR <= start))
            if not detail and pos is not None and pos - prior < RANK_LOSS and prior > 3 and not crossed:
                continue
            # A newly seen listing may have entered from outside the results.
            # Only claim a pass if its position on both sides proves it.
            passed, appeared = [], []
            for other, (rank, code) in sorted(new.items(), key=lambda item: item[1]):
                if other in ours or (pos is not None and rank >= pos):
                    continue
                if other not in old:
                    appeared.append(code)
                elif old[other][0] > prior:
                    passed.append(code)
            sibling = min((num for key, (num, _) in new.items() if key != tid and key in ours), default=None)
            outcome = f"#{pos}" if pos is not None else "outside results"
            text = f'{ours[tid]} on {query!r}: #{prior} → {outcome}'
            if sibling and (pos is None or sibling < pos):
                text += f" · another of ours #{sibling}"
            if crossed:
                text += f" · health at searches {start:g}% → {end:g}%"
            for label, codes in (("passed by", passed), ("newly ahead", appeared)):
                if codes:
                    text += f" · {label} {', '.join(codes[:3])}"
                    if len(codes) > 3:
                        text += f" (+{len(codes) - 3})"
            losses.append((not crossed, prior, -(pos or 21), text, tid))
    # A single health change can affect dozens of queries. Keep the highest
    # priority example per listing in the digest, and all queries in detail.
    grouped = defaultdict(list)
    for _, _, _, line, tid in sorted(losses):
        grouped[tid].append(line)
    return grouped


def show_signals(timeline, series, day, detail=False):
    ours = {t["templateId"]: t.get("code") or t["name"] for t in timeline["templates"]}
    print(f"DAILY WATCH · {day} UTC vs {day - timedelta(days=1)}")
    try:
        lost, spikes = daily_signals(series, day)
    except ValueError as exc:
        print(f"  Health and deployment checks unavailable: {exc}")
    else:
        changes = sorted(f"{ours.get(t, t)} 100% → {h:g}%" for t, h in lost.items())
        print("  Left 100% at the daily close: " + (", ".join(changes) or "none"))
        for deploys, projects, typical, tid in spikes:
            print(f"  Deployment spike: {ours.get(tid, tid)} +{deploys:,} deployments, "
                  f"+{projects:,} net projects, prior daily median {typical:g}")
        if not spikes:
            print("  Deployment spikes: none")
    try:
        previous = search_day(day - timedelta(days=1))
        current = search_day(day)
        losses = rank_losses(ours, previous, current, detail)
    except (SystemExit, subprocess.SubprocessError, OSError, ValueError, KeyError) as exc:
        # Keep the regular health, earnings and search report if raw data is unavailable.
        print(f"  Listing comparison unavailable: {exc}")
        return
    if not previous[1] or not current[1]:
        print("  Health near a search was unavailable. Rank changes can still be compared.")
    label = "Listings losing rank" if detail else "Listings with rank losses to review"
    print(f"  {label}: {len(losses)}")
    groups = list(losses.values())
    for lines in groups if detail else groups[:SIGNAL_LIMIT]:
        if detail:
            for line in lines:
                print("    " + line)
        else:
            more = f" · {len(lines)} queries affected" if len(lines) > 1 else ""
            print("    " + lines[0] + more)
    if not detail:
        print(f"    All losses in --only signals --on {day}")


def new_since_fix(health, template_id, fixed_on):
    """New projects since the day before a fix was pushed, or None when the
    series doesn't reach back that far. Health reads deploys already made,
    which a push doesn't redeploy, so a fix shows only in deploys made after
    it."""
    series = next((t for t in health["templates"] if t["templateId"] == template_id), None)
    before = [i for i, d in enumerate(health["days"]) if d < fixed_on]
    if not series or not before:
        return None
    then = next((v for v in reversed(series["projects"][: before[-1] + 1]) if v is not None), None)
    now = next((v for v in reversed(series["projects"]) if v is not None), None)
    return None if then is None or now is None else max(0, now - then)


def pace(health, template_id, now_health, services=1):
    """The stretch's figures for one template, as the Health page computes
    them: health change, new projects and the days to collect 25 deploys at
    that pace, one per service (inf with none), the stretch's hour-to-hour moves split by whether a
    new project arrived in the hour, and of the points lost in hours without
    one, the part lost as healthy deploys turned 31 days old. Nones when the series
    doesn't hold it."""
    series = next((t for t in health["templates"] if t["templateId"] == template_id), None) if health else None
    if not series:
        return {"change": None, "newProjects": None, "fill": None, "changeWithNew": 0, "changeWithout": 0,
                "quietLoss": 0, "windowLoss": 0, "wakes": 0, "dips": 0}
    cut = max(0, len(health["days"]) - 1 - WATCH_DAYS)

    def first(vs):
        return next((v for v in vs[cut:] if v is not None), None)

    def last(vs):
        return next((v for v in reversed(vs) if v is not None), None)

    then = first(series["health"])
    a, b = first(series["projects"]), last(series["projects"])
    new = None if a is None or b is None else max(0, b - a)
    fill = None if new is None else (float("inf") if new == 0 else SCORED_DEPLOYS * WATCH_DAYS / (new * max(1, services or 1)))

    def moved(key):
        # The days after the stretch's first, which the change starts from.
        return round(sum(v or 0 for v in (series.get(key) or [])[cut + 1:]))

    # Quiet losses day by day, and the part of each the server traced to a
    # healthy deploy turning 31 days old: no more than the day lost, and nothing on a
    # day those hours gained.
    quiet = window = 0
    aged = series.get("changeAged") or []
    for i, v in enumerate(series.get("changeWithout") or []):
        if i <= cut or v is None or v >= 0:
            continue
        quiet += v
        window += max(v, min(0, (aged[i] if i < len(aged) else None) or 0))

    return {
        "change": None if then is None or now_health is None else round(now_health - then),
        "newProjects": new,
        "fill": fill,
        "changeWithNew": moved("changeWithNew"),
        "changeWithout": moved("changeWithout"),
        "quietLoss": round(quiet),
        "windowLoss": round(window),
        "wakes": moved("wakes"),
        "dips": moved("dips"),
    }


def health_floor_at(health, template_id, day):
    """The lowest health on `day` and the sampled day before it, or None.
    A fix is recorded by day, not hour, and a score that swings (one
    instance crash-looping) has a last reading that may be a high: Laya read
    67 the day before its 15 Nov fix and 50 hours before the push. Only a
    reading under this floor is a fall since the fix."""
    series = next((t for t in health["templates"] if t["templateId"] == template_id), None) if health else None
    if not series:
        return None
    days = health["days"]
    before = [i for i, d in enumerate(days) if d < day]
    picks = ([before[-1]] if before else []) + [i for i, d in enumerate(days) if d == day]
    lows = [v for i in picks for v in [(series.get("low") or series["health"])[i]] if v is not None]
    return min(lows) if lows else None


def js_round(x):
    """Half up, as the Health page rounds: Python's round() goes to even."""
    return int(x + 0.5)


def fmt_fill(fill):
    if fill is None:
        return "?"
    return "> 1 yr" if fill > 365 else "< 1d" if fill < 1 else f"{js_round(fill)}d"


# How the health fit names what took points (healthfit.go), in the order shown.
CAUSES = {
    "newDown": "new projects failing",
    "redeploy": "redeploys failing",
    "wentDown": "counted deploys going down",
    "removed": "healthy deploys deleted or asleep",
    "expired": "healthy deploys turning 31 days old",
}
LIKELY = 0.5  # a cause or a deploy's state under this is unknown


def fit_summary(fit, now):
    """One template's health fit, cut to what a line needs: how many counted
    deploys are down and when those were likely made, the new projects each
    target takes, and the points lost over the stretch by likely cause."""
    if not fit:
        return None
    made = defaultdict(int)
    for d in fit["deploys"]:
        if d["down"] >= LIKELY:
            made[d["madeAt"][:10]] += 1
    since = (now - timedelta(days=WATCH_DAYS)).isoformat()[:19]
    lost = defaultdict(int)
    for m in fit["moves"]:
        if m["to"] < m["from"] and m["at"] >= since:
            known = m["cause"] in CAUSES and m["chance"] >= LIKELY
            lost[m["cause"] if known else "unknown"] += js_round(m["from"] - m["to"])
    return {
        "counted": fit["counted"],
        "down": fit["down"],
        "certain": fit["certain"],
        "failRate": fit["failRate"],
        "toFloor": fit["toFloor"],
        "toFull": fit["toFull"],
        "made": sorted(made.items(), key=lambda x: (-x[1], x[0])),
        "lost": dict(lost),
    }


def need(n):
    """New healthy projects a target takes, and how long at today's pace."""
    count = f"{n['low']}-{n['high']}" if n["high"] > n["low"] else str(n["projects"])
    return f"{count} healthy new" + (f" (~{fmt_fill(n['days'])})" if n["days"] is not None else " (too slow at this pace)")


def fit_note(t):
    """What the score is made of and the way back, as on the Health page. All of
    it is worked out from hourly readings, since Railway shows no state per
    deploy."""
    f = t.get("fit")
    if not f or not f["down"]:
        return ""
    note = f"\n        {f['down']} of {f['counted']} counted deploys down"
    if f["certain"] < LIKELY:
        note += " (a guess, other counts read the same)"
    if f["made"]:
        days = [d[5:] + (f" ({n})" if n > 1 else "") for d, n in f["made"][:3]]
        note += f", likely made {', '.join(days)}" + (" and other days" if len(f["made"]) > 3 else "")
    # Days, not hours: one made on the fix day may be from before it.
    if t.get("fixedOn") and f["made"]:
        after = sum(n for d, n in f["made"] if d > t["fixedOn"])
        note += f"; {after or 'none'} of those after the fix day"
    floor = f["toFloor"]
    if floor:
        note += f"; {HEALTH_FLOOR}%: {need(floor)}"
        if floor["days"] is not None and floor["chance"] is not None:
            chance = "under 1%" if floor["chance"] < 0.01 else f"{floor['chance']:.0%}"
            note += f", {chance} likely if new deploys keep failing at {f['failRate']:.0%}"
    if f["toFull"]:
        note += f"; 100%: {need(f['toFull'])}"
    # A sleeping instance's swings would count as points lost every time.
    if f["lost"] and not sleep_note(t):
        parts = [f"{f['lost'][c]} {words}" for c, words in CAUSES.items() if c in f["lost"]]
        if "unknown" in f["lost"]:
            parts.append(f"{f['lost']['unknown']} can't tell")
        note += f"\n        lost in {WATCH_DAYS}d: {', '.join(parts)}"
    return note


def show_way_back(low):
    """Which under-floor templates new projects can still bring back, nearest first."""
    fits = [(t, t["fit"]["toFloor"]) for t in low if t.get("fit") and t["fit"]["toFloor"]]
    near = sorted((x for x in fits if x[1]["days"] is not None), key=lambda x: x[1]["days"])
    if near:
        print(f"  nearest to {HEALTH_FLOOR}%: " + "; ".join(f"{t['name']} {need(n)}" for t, n in near[:5]))
    if len(near) < len(fits):
        print(f"  {len(fits) - len(near)} get too few new projects to reach {HEALTH_FLOOR}% that way: "
              f"only their failing deploys recovering or being deleted helps, or more projects")


def fast_reading(t):
    """Why a fast template is short of 100 and what to do, as on the Health page."""
    f = t.get("fit")
    bad = f["down"] if f else js_round((100 - t["health"]) * SCORED_DEPLOYS / 100)
    of = f["counted"] if f else SCORED_DEPLOYS
    new = t["newProjects"] or 0
    if new >= SCORED_DEPLOYS:
        return (f"{new} new replaced all {SCORED_DEPLOYS} and {bad} of the newest are down: "
                f"about 1 new deploy in {js_round(SCORED_DEPLOYS / max(bad, 1))} fails, read the failed ones")
    # A fall is the new deploys only when it came in the hours they arrived:
    # Pterodactyl lost 12 in one hour with none (15 Nov) while 21 came up
    # healthy around it.
    if t.get("changeWithNew", 0) < 0:
        return (f"lost {-t['changeWithNew']} in the hours new projects landed ({new} new in {WATCH_DAYS}d): "
                f"new deploys failing, canary a fresh deploy now")
    if t["change"] is not None and t["change"] < 0 and t.get("changeWithout", 0) < 0:
        return (f"lost {-t['changeWithout']} in hours with no new project: deploys already in the score went down or left it, "
                f"not new deploys; {bad} of {of} down, pushed out within ~{fmt_fill(t['fill'])} if new deploys stay healthy")
    return f"{bad} of {of} down, pushed out within ~{fmt_fill(t['fill'])} if new deploys come up healthy"


def behind_templates(upgrades):
    """Templates behind, each counted once at its furthest level."""
    worst = {}
    for u in upgrades:
        b = u.get("behind")
        if b in ("patch", "minor", "floating"):
            rank = {"floating": 0, "patch": 1, "minor": 2}
            if rank[b] > rank.get(worst.get(u["templateId"]), -1):
                worst[u["templateId"]] = b
    return {b: sum(1 for w in worst.values() if w == b) for b in ("patch", "minor", "floating")}


def figures(timeline, upgrades, search, candidates, verdicts, health=None, fit=None):
    ts = timeline["templates"]
    now = datetime.now(timezone.utc)
    fits = {t["templateId"]: fit_summary(t, now) for t in fit["templates"]} if fit else {}
    by_template = {}
    for u in upgrades:
        if u.get("behind") in ("patch", "minor") or u.get("major"):
            by_template.setdefault(u["templateId"], []).append(u)
    low = sorted(
        (t for t in ts if t.get("health") is not None and t["health"] < HEALTH_FLOOR and (t.get("running") or 0) > 0),
        key=lambda t: (-(t.get("earnedCents") or 0), t["health"]),
    )
    paces = {t["templateId"]: pace(health, t["templateId"], t.get("health"), t.get("services")) for t in ts}
    # Short of 100 while still fast: new deploys set the score, so a fix shows in
    # days. Let one slip and the lost rank slows new projects until it turns slow.
    fixable = sorted(
        (
            t
            for t in ts
            if t.get("health") is not None
            and t["health"] < 100
            and (t.get("activeProjects") or 0) > 0
            and paces[t["templateId"]]["fill"] is not None
            and paces[t["templateId"]]["fill"] <= SLOW_FILL_DAYS
        ),
        key=lambda t: (-(t.get("earned30d") or 0), t["health"]),
    )
    own = [k for k in search["keywords"] if k["source"] == "ours"]
    upgraded = sorted({u["templateId"]: u.get("upgradedOn") or "" for u in upgrades}.values(), reverse=True)
    week_ago = (datetime.now(timezone.utc) - timedelta(days=UPGRADE_EVERY)).date().isoformat()
    d45 = verdicts["provisional"][0]
    d90 = verdicts["provisional"][1] if len(verdicts["provisional"]) > 1 else {"n": 0}
    return {
        "at": datetime.now(timezone.utc).isoformat(timespec="minutes"),
        "templates": len(ts),
        "ids": sorted(t["templateId"] for t in ts),
        "earned30dCents": sum(t.get("earnedCents") or 0 for t in ts),
        "low": [
            {
                "name": t["name"],
                "health": round(t["health"]),
                "earnedCents": t.get("earnedCents") or 0,
                "fixedOn": t.get("fixedOn") or "",
                # The server counts from when the fix went out (the end of its day
                # when the time isn't known); the day series is the fallback.
                "newSinceFix": t["fixNewProjects"] if "fixNewProjects" in t else new_since_fix(health, t["templateId"], t["fixedOn"]) if health and t.get("fixedOn") else None,
                "floorAtFix": health_floor_at(health, t["templateId"], t["fixedOn"]) if t.get("fixedOn") else None,
                **paces[t["templateId"]],
                "fit": fits.get(t["templateId"]),
                "upgrades": sorted({u.get("behind") or "" for u in by_template.get(t["templateId"], [])} - {""})
                + (["major"] if any(u.get("major") for u in by_template.get(t["templateId"], [])) else []),
            }
            for t in low
        ],
        "lowEarning": sum(1 for t in low if (t.get("earnedCents") or 0) > 0),
        "fixable": [
            {
                "name": t["name"],
                "health": round(t["health"]),
                "earned30d": t.get("earned30d") or 0,
                "fixedOn": t.get("fixedOn") or "",
                "newSinceFix": t.get("fixNewProjects"),
                **paces[t["templateId"]],
                "fit": fits.get(t["templateId"]),
            }
            for t in fixable
        ],
        # Per template, not per service image: a template counts once, at the
        # furthest it is behind (minor over patch over a floating tag).
        "behind": behind_templates(upgrades),
        "majors": len({u["templateId"] for u in upgrades if u.get("major")}),
        "lastUpgradeOn": upgraded[0] if upgraded else "",
        "upgradedLastOn": sum(1 for d in upgraded if upgraded and d == upgraded[0] and d),
        "upgradedWeek": sum(1 for d in upgraded if d and d >= week_ago),
        "noKind": [t["name"] for t in ts if not t["kind"]],
        "noOrigin": [t["name"] for t in ts if not t.get("origin")],
        "ownKeywords": len(own),
        "ownTop": sum(1 for k in own if k["best"] == 1),
        "ownMissing": [k["query"] for k in own if k["best"] is None],
        "ownDropped": [
            f"{k['query']} #{k['prevBest'] or '-'}→#{k['best'] or 'out'}"
            for k in own
            if k["searchedBefore"] and (k["best"] or 21) > (k["prevBest"] or 21)
        ],
        "gaps": sum(1 for k in search["keywords"] if k["demand"] > 0 and (k["best"] is None or k["best"] > 3)),
        "shortlist": sum(1 for g in candidates["groups"] if g.get("status") == "shortlist"),
        "verdict": {
            "checkpoint": verdicts["checkpoint"] and {
                "horizon": verdicts["checkpoint"]["horizon"],
                "p1": verdicts["checkpoint"]["p1"]["result"],
                "p2": verdicts["checkpoint"]["p2"]["result"],
            },
            "d45n": d45["n"],
            "d45positives": d45["positives"],
            "d45p1True": d45["p1"]["trueN"],
            "d90n": d90["n"],
        },
    }


def sleep_note(t):
    """A score that keeps rising for an hour or a few and falling back in hours
    with no new project is one deployer's instance sleeping and waking, as on
    the Health page. Inferred from timing: no canary of ours sleeps."""
    wakes, dips = t.get("wakes") or 0, t.get("dips") or 0
    if wakes < SLEEP_WAKES or wakes < 2 * dips:
        return ""
    return (f"  rose and fell back {wakes}x in {WATCH_DAYS}d with no new project: likely an instance "
            f"asleep on the Free plan, not a defect, don't canary for it")


def window_note(t):
    """Most of what a score lost in hours with no new project came as deploys
    turned 31 days old, as on the Health page: healthy ones left the count
    while failing ones stayed, so nothing went down. The failing ones don't
    leave by age: they recover, are deleted or are pushed out."""
    quiet, window = t.get("quietLoss") or 0, t.get("windowLoss") or 0
    if quiet > -4 or window > quiet / 2:
        return ""
    return (f"  {-window} of the {-quiet} lost in hours with no new project came {SCORE_WINDOW_DAYS}d after a project arrived: "
            f"healthy deploys left the count while failing ones stayed, nothing new went down, don't hunt a defect for it")


def delta(now, before, key):
    if before is None or key not in before:
        return ""
    d = now[key] - before[key]
    return f" ({'+' if d > 0 else ''}{d})" if d else " (=)"


def needs_fix(t):
    """An under-floor line with no working fix: none pushed, or one that didn't hold.

    A pushed fix that is still waiting on its evidence (too few new projects, or a
    slow template's held canary) isn't open work, so it doesn't block publishing.
    """
    if not t.get("fixedOn"):
        return True
    slow = t.get("fill") is None or t["fill"] > SLOW_FILL_DAYS
    since = t.get("newSinceFix")
    if not slow and since is not None and since >= FIX_TEST_PROJECTS:
        return True
    floor = t.get("floorAtFix")
    return floor is not None and t["health"] < floor and not since


def low_note(t):
    """The pace and fix notes for one under-floor line."""
    slow = t.get("fill") is None or t["fill"] > SLOW_FILL_DAYS
    note = f"  to 25: {fmt_fill(t.get('fill'))}" + (" (slow)" if slow and t.get("fill") is not None else "")
    since = t.get("newSinceFix")
    if t.get("fixedOn"):
        note += f"  fix pushed {t['fixedOn']}"
        if since is not None:
            note += f", {since} new since"
            # Pace first: a slow template gets too few new deploys to judge a fix by,
            # and its score also moves as healthy deploys turn 31 days old and leave it.
            if slow:
                note += " (slow: verify with a held canary, not the score)"
            elif since >= FIX_TEST_PROJECTS:
                note += " (didn't hold)"
            else:
                note += " (too few to judge)"
        floor = t.get("floorAtFix")
        if floor is not None and t["health"] < floor and not since:
            note += (f"  fell under {floor:.0f}% (its low around the fix) with no new projects: "
                     f"deploys made before the fix went down or left the score, look again")
    elif t.get("change") is not None and t["change"] <= -HEALTH_FALL and (
        (t.get("newProjects") or 0) <= FEW_PROJECTS or t.get("changeWithout", 0) <= -HEALTH_FALL
    ):
        note += (f"  fell {-t['change']} ({-t.get('changeWithout', 0)} in hours with no new project): "
                 f"deploys already in the score went down or left it")
    return note


def fixable_fix_note(t):
    """A fast template's fix is judged by the projects that came after it."""
    if not t.get("fixedOn"):
        return ""
    since = t.get("newSinceFix")
    note = f"  [fix pushed {t['fixedOn']}"
    if since is not None:
        note += f", {since} new since: " + ("didn't hold, look again" if since >= FIX_TEST_PROJECTS and t["health"] < 100
                                             else "too few to judge, wait")
    return note + "]"


def show_health(f, last, detail=False):
    fixable = f.get("fixable", [])
    print(f"STILL FIXABLE: {len(fixable)} short of 100 that still get {SCORED_DEPLOYS} new projects "
          f"within {SLOW_FILL_DAYS} days (a fix shows in days)")
    for t in fixable:
        print(f"  {t['health']:>3}%  ${t['earned30d']:>7.2f}/30d  {t['name']}  "
              f"{t['newProjects']} new in {WATCH_DAYS}d, to 25: {fmt_fill(t['fill'])}  -> {fast_reading(t)}"
              + fixable_fix_note(t) + window_note(t) + sleep_note(t) + fit_note(t))
    if last and "fixable" in last:
        was = {t["name"] for t in last["fixable"]}
        gone = sorted(was - {t["name"] for t in fixable})
        new = [t["name"] for t in fixable if t["name"] not in was]
        if new:
            print(f"  new since last: {', '.join(new)}")
        if gone:
            print(f"  gone since last (back at 100, or slowed past {SLOW_FILL_DAYS} days): {', '.join(gone)}")
    print(f"HEALTH: {len(f['low'])} templates with running instances are under {HEALTH_FLOOR}%, {f['lowEarning']} of them earning" + delta(
        {"n": f["lowEarning"]}, last and {"n": last["lowEarning"]}, "n"))
    open_ = [t for t in f["low"] if (t.get("earnedCents") or 0) > 0 and needs_fix(t)]
    # Each name says why, so a fix that went out but didn't hold isn't read as "no fix".
    names = [f"{t['name']} (" + (f"fix of {t['fixedOn']} didn't hold" if t.get("fixedOn") else "no fix pushed") + ")"
             for t in open_]
    print(f"  {len(open_)} earning with no working fix (none pushed, or it didn't hold)"
          + (f": {'; '.join(names)}" if names else ""))
    if len(open_) > FIX_FIRST:
        print(f"  over {FIX_FIRST}: fix before you publish")
    else:
        print(f"  publishing open: the rest have a fix pushed and are waiting on new deploys or a held canary")
    show_way_back(f["low"])
    # Those also under Still fixable have their make-up printed there.
    shown = {t["name"] for t in fixable}
    for t in f["low"] if detail else f["low"][:10]:
        up = f"  upgrades pending: {', '.join(t['upgrades'])}" if t["upgrades"] else ""
        print(f"  {t['health']:>3}%  ${t['earnedCents'] / 100:>7.2f}/30d  {t['name']}{low_note(t)}{window_note(t)}{sleep_note(t)}{up}{fit_note(t) if detail and t['name'] not in shown else ''}")
    if not detail and len(f["low"]) > 10:
        print(f"  … {len(f['low']) - 10} more (--only health lists all)")
    if last:
        was = {t["name"] for t in last["low"]}
        fixed = sorted(was - {t["name"] for t in f["low"]})
        new = [t["name"] for t in f["low"] if t["name"] not in was]
        if fixed:
            print(f"  recovered since last: {', '.join(fixed)}")
        if new:
            print(f"  new since last: {', '.join(new)}")


def show_catalog(f, last):
    added = len(set(f["ids"]) - set(last["ids"])) if last else None
    print(f"CATALOG: {f['templates']} published" + (f", {added} new since last" if added is not None else "")
          + f"; earned 30d ${f['earned30dCents'] / 100:,.2f}" + delta(
        {"c": f["earned30dCents"] // 100}, last and {"c": last["earned30dCents"] // 100}, "c"))
    if f["noKind"]:
        print(f"  no kind: {', '.join(f['noKind'])}")
    if f["noOrigin"]:
        print(f"  no origin ({len(f['noOrigin'])}): {', '.join(f['noOrigin'][:12])}{' …' if len(f['noOrigin']) > 12 else ''}")


def show_upgrades(f):
    b = f["behind"]
    print(f"UPGRADES: {b['minor'] + b['patch'] + b['floating']} templates behind ({b['minor']} minor, {b['patch']} patch,"
          f" {b['floating']} floating tag only); {f['majors']} have a newer major")
    last = f.get("lastUpgradeOn")
    if not last:
        print("  no upgrade recorded: due (record pushes with dispatcherctl upgraded ID YYYY-MM-DD)")
        return
    age = (datetime.now(timezone.utc).date() - datetime.fromisoformat(last).date()).days
    print(f"  last upgrade {last} ({age} day{"s" if age != 1 else ""} ago, {f['upgradedLastOn']} templates); {f['upgradedWeek']} upgraded in {UPGRADE_EVERY} days; "
          + ("due" if age >= UPGRADE_EVERY else f"next due {(datetime.fromisoformat(last) + timedelta(days=UPGRADE_EVERY)).date()}"))


def show_search(f, last):
    print(f"SEARCH: #1 on {f['ownTop']} of {f['ownKeywords']} own keywords" + delta(f, last, "ownTop")
          + f"; {f['gaps']} gaps; shortlist {f['shortlist']}")
    if f["ownDropped"]:
        print(f"  dropped this week: {', '.join(f['ownDropped'])}")
    if f["ownMissing"]:
        print(f"  missing: {', '.join(f['ownMissing'])}")


def show_verdict(f):
    v = f["verdict"]
    cp = v["checkpoint"]
    print("VERDICT: " + (f"checkpoint day {cp['horizon']}: P1 {cp['p1']}, P2 {cp['p2']}" if cp else "no checkpoint yet")
          + f"; day 45 n={v['d45n']}, rose={v['d45positives']}, P1 true={v['d45p1True']} (needs 5); day 90 n={v['d90n']}")
    if cp and "pass" in (cp["p1"], cp["p2"]):
        print("  keep/watch follow this checkpoint in the Verdict column on Templates (built 2026-11-09)")
    if cp and "fail" in (cp["p1"], cp["p2"]):
        print("  a predictor failed: record it in docs/designs/day-14-template-verdict.md")


def show_proposals():
    # The owner's proposals inbox; live only, nothing to compare with last time.
    out = subprocess.run([CTL, "--compact", "proposals"], capture_output=True, text=True, timeout=120)
    if out.returncode == 0:
        new = [p for p in json.loads(out.stdout)["proposals"] if not p["status"]]
        print(f"PROPOSALS: {len(new)} waiting for an answer")
        for p in new:
            print(f"  {p['url']}" + (f"  ({p['note']})" if p["note"] else ""))


def upgrade_queue(upgrades, n=15):
    """The queue per template, in the server's order: urgent, then behind by earnings."""
    # A dead upstream never falls behind, so it would never show up below.
    for u in {u["templateId"]: u for u in upgrades if u.get("archived")}.values():
        print(f"  UPSTREAM ARCHIVED: {u['name']} ({u['archived']})  {u.get('runningInstances') or 0} running: "
              "check whether it moved or ended; if it ended, propose a successor or unpublishing")
    by = {}
    for u in upgrades:
        if u.get("urgent") or u.get("behind") in ("patch", "minor", "floating") or u.get("major"):
            by.setdefault(u["templateId"], []).append(u)
    # Same as the page: what earned nothing waits behind one line, unless urgent.
    lead = [g for g in by.values() if g[0].get("urgent") or (g[0].get("earningsLast30Days") or 0) > 0]
    print(f"  queue: {len(lead)} templates to work, {len(by) - len(lead)} more earned nothing")
    for g in lead[:n]:
        u = g[0]
        print(f"  {u['name']}  ${u.get('earningsLast30Days') or 0:.2f}/30d  {u.get('runningInstances') or 0} running"
              + (f"  URGENT: {u['urgent']}" if u.get("urgent") else ""))
        for x in g:
            to = x.get("latest") or "?"
            print(f"    {x['service']}: {x['image']}:{x['tag']} -> {to} ({x.get('behind') or 'current'})"
                  + (f", major {x['major']}" if x.get("major") else ""))
    if len(lead) > n:
        print(f"  … {len(lead) - n} more")


SEVERITIES = ("critical", "high", "medium", "low")
# Images beside the app, never the app itself: skipped unless the template is that database.
SIDE_IMAGES = re.compile(r"^(postgres|postgis|pgvector|paradedb|redis|valkey|mongo|mariadb|mysql|clickhouse|rabbitmq|nats|minio|"
                         r"elasticsearch|opensearch|meilisearch|node|php|python|alpine|debian|ubuntu|busybox|caddy|nginx|silo)")
UNFIXED_DAYS = 180  # how long an advisory naming no fixed version is worth showing


def version(text):
    """The first dotted version in the text as numbers, or None. Metabase writes x.64.8 for 0.64.8."""
    m = re.search(r"(?<![\w.])[vV]?((?:x\.?)?\d+(?:\.\d+)+)", str(text or ""))
    return tuple(int(n) for n in re.sub(r"^x\.?", "0.", m[1]).split(".")) if m else None


def squash(text):
    """A name without case, dots or dashes: Rocket.Chat and rocketchat are one."""
    return re.sub(r"[^a-z0-9]", "", text.lower())


def package_name(a):
    """The last part of the package an advisory entry names: kestra for io.kestra:kestra."""
    return squash(re.split(r"[/:]", (a.get("p") or "").strip())[-1])


def exposed(ours, affected, newest=None, name=None):
    """Whether our version still has the hole: True, False, or None when the versions can't tell (no
    fixed version named, or one of a later major than the app's newest: another package's numbering,
    unless the advisory names the app itself (name) or no package at all).

    affected is the advisory's list of {r: vulnerable range, f: fixed versions}. The fixed versions decide:
    a range often only says what the reporter tried ("<= 1.25.0"). A project fixing several release lines
    lists one version for each, so ours is measured against its own line first (same first two numbers).
    """
    pad = lambda v: v + (0,) * (4 - len(v))
    fixed, early = set(), set()
    for a in affected:
        low = re.search(r">=?\s*[vV]?(\d+(?:\.\d+)+)", a.get("r") or "")
        if low and pad(ours) < pad(version(low[1])):
            continue  # came in after our version
        named = [p for p in re.split(r"[;,|\s]+", a.get("f") or "") if version(p)]
        early |= {version(p) for p in named if re.search(r"alpha|beta|nightly|dev|\drc|-rc", p)}
        fixes = {version(p) for p in named}
        if not fixes:
            top = re.search(r"<(=?)\s*[vV]?(\d+(?:\.\d+)+)", a.get("r") or "")
            if top and not top[1]:
                fixes = {version(top[2])}  # "< 1.2.3" names the fix
        fixed |= fixes or {None}
    if not fixed:
        return False
    known = {f for f in fixed if f}
    # A project with a beta channel names both fixes; ours follows the stable one.
    known = known - early or known
    line = [f for f in known if f[:2] == ours[:2]]
    if line:
        return pad(ours) < pad(max(line))
    if known and pad(ours) >= pad(max(known)):
        return False
    if known and (min(known)[0] <= max(ours, newest or ours)[0] or name and any(package_name(a) in ("", name) for a in affected)):
        return True
    return None


def app_versions(rows, repos):
    """[(repo, our version, tag, latest, newest version)] for each upstream whose version a template pins.

    An image or marked release named after the repository or its owner belongs to it. When none is,
    the template's other app images stand in for its first repository. The rest (an SDK, a plugin)
    have versions of their own that ours can't be compared with.
    """
    # app:v1.2@sha256:… arrives as image "app:v1.2" and the digest as its tag.
    rows = [{**r, "image": r["image"].rsplit(":", 1)[0], "tag": r["image"].rsplit(":", 1)[1]}
            if r["tag"].startswith("@") and ":" in r["image"].split("/")[-1] else r for r in rows]
    pins = [(squash(r["image"]), r["image"].split("/")[-1].lower(), version(r["tag"]), r["tag"], r.get("latest") or "",
             max(filter(None, map(version, (r["tag"], r.get("latest"), r.get("major")))), default=None)) for r in rows]
    pins = [p for p in pins if p[2]]
    found = []
    for repo in repos:
        owner, name = (squash(x) for x in repo.split("/"))
        mine = ([p for p in pins if squash(p[1]) == name]
                or [p for p in pins if name in p[0]]
                # github:owner/other is another of the owner's projects.
                or [p for p in pins if owner in p[0] and not p[0].startswith("github") and not SIDE_IMAGES.match(p[1])])
        if mine:
            found.append((repo, *min(mine, key=lambda p: p[2])[2:]))
    if not found and repos:
        mine = [p for p in pins if not SIDE_IMAGES.match(p[1])]
        if mine:
            found.append((repos[0], *max(mine, key=lambda p: p[2])[2:]))
    return found


def read_advisories(repo):
    """A repository's published advisories, or None when GitHub can't be read."""
    fields = ("[.[]|{id:.ghsa_id,severity,on:.published_at,summary,"
              "v:[.vulnerabilities[]?|{p:.package.name,r:.vulnerable_version_range,f:.patched_versions}]}]")
    try:
        out = subprocess.run(["gh", "api", f"repos/{repo}/security-advisories?state=published&sort=published&per_page=100", "-q", fields],
                             capture_output=True, text=True, encoding="utf-8", timeout=30)
        return json.loads(out.stdout) if out.returncode == 0 else None
    except (OSError, subprocess.SubprocessError, ValueError):
        return None


def reviewed_advisories():
    """Advisory ids the owner or a run judged harmless for us: one "GHSA-… reason" a line."""
    try:
        with open(REVIEWED, encoding="utf-8") as fh:
            return {line.split()[0] for line in fh if line.startswith("GHSA-")}
    except OSError:
        return set()


def open_holes(upgrades, read=read_advisories, today=None):
    """Templates whose pinned version has a published hole, worst first, and what could not be compared."""
    today = today or datetime.now(timezone.utc).date()
    rows = defaultdict(list)
    for u in upgrades:
        if u.get("status") == "PUBLISHED":
            rows[u["templateId"]].append(u)
    versions = {t: app_versions(rs, [r for r in (rs[0].get("repos") or "").split(", ") if r]) for t, rs in rows.items()}
    repos = sorted({v[0] for vs in versions.values() for v in vs})
    with ThreadPoolExecutor(12) as pool:
        advisories = dict(zip(repos, pool.map(read, repos)))
    skip = reviewed_advisories()
    since = (today - timedelta(days=UNFIXED_DAYS)).isoformat()
    holes = []
    for t, vs in versions.items():
        hit = {}
        # A template of several images: the one an advisory names decides (datalens-ui, not datalens-auth).
        images = {squash(r["image"].split("/")[-1]): (version(r["tag"]), r["tag"], r.get("latest") or "") for r in rows[t] if version(r["tag"])}
        for repo, app, app_tag, app_latest, newest in vs:
            for a in advisories[repo] or []:
                ours, tag, latest = next((images[n] for n in map(package_name, a["v"]) if n in images), (app, app_tag, app_latest))
                state = exposed(ours, a["v"], newest, squash(repo.split("/")[1])) if a["v"] else None
                if a["id"] in skip or state is False or (state is None and (a["on"] or "") < since):
                    continue
                fixed = "; ".join(dict.fromkeys(x["f"] for x in a["v"] if x.get("f")))
                affects = "; ".join(dict.fromkeys(x["r"] for x in a["v"] if x.get("r")))
                hit[a["id"]] = {**a, "repo": repo, "tag": tag, "latest": latest, "fixed": fixed, "affects": affects, "open": state is None}
        if hit:
            worst = sorted(hit.values(), key=lambda a: (SEVERITIES.index(a["severity"]) if a["severity"] in SEVERITIES else 9, a["open"], a["id"]))
            holes.append((rows[t][0], worst))
    rank = lambda h: tuple(-sum(a["severity"] == s and not a["open"] for a in h[1]) for s in SEVERITIES)
    holes.sort(key=lambda h: (-(h[0].get("runningInstances") or 0), rank(h)))
    return {"holes": holes, "repos": len(repos), "unread": [r for r in repos if advisories[r] is None],
            "uncompared": sorted(rs[0]["name"] or t for t, rs in rows.items() if not versions[t])}


def show_holes(upgrades, detail=False):
    """Published security advisories our pinned versions still have. The queue sorts by earnings, so a
    template nobody runs yet would keep a serious hole unseen, and every new deploy starts with it."""
    if not any(u.get("repos") for u in upgrades):
        print("  SECURITY ADVISORIES NOT CHECKED: Dispatcher lists no upstream repositories yet (run dispatcherctl refresh-upgrades)")
        return
    h = open_holes(upgrades)
    if len(h["unread"]) == h["repos"]:
        print("  SECURITY ADVISORIES NOT CHECKED: gh can't read GitHub (gh auth status)")
        return
    bad = lambda a: a["severity"] in ("critical", "high")
    new = [x for x in h["holes"] if not x[0].get("urgent")]
    fresh = [x for x in new if any(bad(a) and not a["open"] for a in x[1])]
    # No comparable fixed version: only reading the advisory tells.
    unsure = [(u, [a for a in found if bad(a) and a["open"]]) for u, found in new]
    unsure = [x for x in unsure if x[1]]
    milder = [x for x in new if x not in fresh and not any(bad(a) for a in x[1])]
    print(f"  SECURITY ADVISORIES: {len(fresh)} templates pin a version with a critical or high hole and aren't flagged urgent; "
          f"{len(unsure)} more to read by hand, {len(milder)} milder, {len(h['holes']) - len(new)} flagged already ({h['repos']} repositories read)")
    for u, found in fresh:
        known = [a for a in found if not a["open"]]
        count = ", ".join(f"{n} {s}" for s in SEVERITIES if (n := sum(a["severity"] == s for a in known)))
        print(f"    {u['name']} ({u['templateId']})  {u.get('runningInstances') or 0} running, on {known[0]['tag']}: {count}")
        for a in known[:4 if detail else 1]:
            print(f"      {a['severity']} {a['id']} {a['summary'][:110]} | {'fixed in ' + a['fixed'] if a['fixed'] else 'affects ' + a['affects']}"
                  f"{', newest ' + a['latest'] if a['latest'] else ''} | {a['repo']}")
    if unsure:
        print("    To read by hand: critical or high, but the advisory names no fixed version, or one from another package's numbering."
              " If it doesn't reach us, add its id and why to advisories-reviewed.txt")
        for u, found in unsure:
            ids = found if detail else found[:1]
            print(f"      {u['name']}  {u.get('runningInstances') or 0} running, on {found[0]['tag']}: "
                  + "; ".join(f"{a['severity']} {a['id']} {a['summary'][:80]}" + f" (affects {a['affects'][:60] or '?'}{', fixed in ' + a['fixed'][:40] if a['fixed'] else ''}; {a['repo']})" for a in ids[:3])
                  + (f"; {len(found) - len(ids[:3])} more" if len(found) > len(ids[:3]) else ""))
    if detail:
        for u, found in milder:
            a = found[0]
            print(f"    milder: {u['name']}  {u.get('runningInstances') or 0} running, on {a['tag']}: {len(found)}, worst {a['severity']} {a['id']} "
                  f"{a['summary'][:80]} | " + (f"fixed in {a['fixed']}" if a["fixed"] else "no fixed version named"))
        if len(new) < len(h["holes"]):
            print(f"    flagged already: {', '.join(x[0]['name'] for x in h['holes'] if x[0].get('urgent'))}")
        print(f"    not compared, read their release notes by hand ({len(h['uncompared'])}, no version or repository to match): {', '.join(h['uncompared'])}")
    if h["unread"]:
        print(f"    could not read: {', '.join(h['unread'])}")


def our_listings():
    """Get category ranks and detected languages only for the detailed search report."""
    listings = {}
    page, stamp = 1, None
    try:
        while True:
            data = get("get", f"/api/popular?ours=1&page={page}")
            if data["page"] != page or (page > 1 and data["fetchedAt"] != stamp):
                raise ValueError("catalog changed during paging")
            stamp = data["fetchedAt"]
            listings.update((r["id"], r) for r in data["templates"])
            if page * data["pageSize"] >= data["total"]:
                return listings
            page += 1
    except (SystemExit, OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError):
        print("  Popular templates unavailable. Showing search positions without category or language data.")
        return {}


def search_why(search, timeline, n=12, listings=None):
    """Compare likely ranking factors and show discovery fields separately."""
    ts = {t["templateId"]: t for t in timeline["templates"]}
    rows = []
    for k in search["keywords"]:
        if k["source"] != "ours" or k["best"] == 1:
            continue
        mine = next((r for r in k["top"] if r["ours"]), None)
        if mine is None:
            rows.append((k["demand"], f"    {k['query']}: none of ours in the top {k['results']} (check all five fields and live search)"))
            continue
        t = ts.get(mine["templateId"], {})
        ours = tier(k["query"], mine["name"], mine["code"])
        above = [r for r in k["top"] if r["position"] < mine["position"]]
        better = [r for r in above if tier(k["query"], r["name"], r["code"]) < ours]
        if better:
            why = f"{len(better)} above have a better tier ({TIERS[tier(k['query'], better[0]['name'], better[0]['code'])]}: {better[0]['name']})"
        elif all(tier(k["query"], r["name"], r["code"]) == ours for r in above):
            why = f"same tier as the {len(above)} above: compare health bands and active projects"
        else:
            why = "tier alone doesn't explain the order, check live results"
        listing = (listings or {}).get(mine["templateId"])
        note = f"\n      {listing_note(k['query'], listing)}" if listing else ""
        rows.append((k["demand"], f"    {k['query']} #{mine['position']}  demand {k['demand']:,}: ours {TIERS[ours]}, health {band(t)},"
                     f" {t.get('activeProjects') or 0} active projects; {why}{note}"))
    rows.sort(key=lambda r: -r[0])
    print(f"  own keywords not at #1 ({len(rows)}), biggest first. Estimated order: tier > health band > active projects")
    for _, line in rows[:n]:
        print(line)
    if len(rows) > n:
        print(f"    … {len(rows) - n} more")
    unscored = [t for t in timeline["templates"] if not t.get("activeProjects") or t.get("health") is None]
    waiting = sum(1 for t in unscored if t.get("activeProjects"))
    print(f"  {len(unscored)} of our {len(timeline['templates'])} templates are unscored: they sort under every 75+ listing"
          f" in their tier. A score starts with a deploy someone else made in the last {SCORE_WINDOW_DAYS} days (ours never start one);"
          f" {waiting} have an active project and no score yet")


def search_detail(search, n=10):
    added = [k for k in search["keywords"] if k["source"] == "manual"]
    fell = [
        f"{k['query']} #{k['prevBest'] or '-'}→#{k['best'] or 'out'}"
        for k in added
        if k["searchedBefore"] and (k["best"] or 21) > (k["prevBest"] or 21)
    ]
    print(f"  added by hand: {len(added)}, {sum(1 for k in added if k['best'] == 1)} at #1")
    if fell:
        print(f"  added by hand, dropped this week: {', '.join(fell)}")
    gaps = sorted(
        (k for k in search["keywords"] if k["demand"] > 0 and (k["best"] is None or k["best"] > 3) and k["category"] not in PLUMBING),
        key=lambda k: -k["demand"],
    )
    print("  biggest gaps (not top 3, no databases or starters; demand counts big templates more than once):")
    for k in gaps[:n]:
        first = k["top"][0]["name"] if k["top"] else "-"
        print(f"    {k['query']}  demand {k['demand']:,}  we rank {'#' + str(k['best']) if k['best'] else 'none'}  first: {first}")


def candidates_detail(candidates, n=15):
    groups = candidates["groups"]
    short = [g for g in groups if g.get("status") == "shortlist"]
    print(f"CANDIDATES: {len(short)} on the shortlist, market read {candidates['fetchedAt'][:10]}"
          + ("; under 3, so fill it (candidates skill, steps 4-6)" if len(short) < 3 else ""))
    for g in short:
        print(f"  shortlist: {g['key']}  {g['recent']:,} recent projects" + (f"  ({g['note']})" if g.get("note") else ""))
    # Same as the page's Market view with its default filters on.
    market = sorted(
        (g for g in groups if not g.get("status") and g["category"] not in PLUMBING and not g["ours"] and not g.get("similar")),
        key=lambda g: -g["recent"],
    )
    print("  most recent projects (made in the last 90 days) among apps we don't publish:")
    for g in market[:n]:
        l = g.get("leader") or {}
        print(f"    {g['key']}  {g['category']}  {g['recent']:,} recent  {g['rivals']} rivals"
              f"  leader {l.get('name', '-')} by {l.get('creator') or 'unknown'}, health {l.get('health', '-')}")
    behind = sorted(
        (g for g in groups if g["ours"] and g["ourRecent"] * 2 < g["recent"] + g["similarRecent"]),
        key=lambda g: -(g["recent"] + g["similarRecent"]),
    )
    print("  ours, but others take most of the recent projects (a listing to fix is cheaper than a build):")
    for g in behind[:5]:
        print(f"    {g['key']}  we get {g['ourRecent']:,} of {g['recent'] + g['similarRecent']:,} recent projects")
    rivals = candidates.get("rivals") or []
    if rivals:
        print("  rivals publishing our apps in the last 14 days (Candidates page, Rivals):")
        for r in rivals[:5]:
            apps = ", ".join(dict.fromkeys(l["ours"] for l in r["listings"]))
            print(f"    {r['creator']}  {len(r['listings'])} of ours of {r['new']} new, most {r['busiest']} on {r['busiestDay']}: {apps[:110]}")


def show_publish_slots():
    """Free publish slots and the built drafts waiting for one, from publish.py's log."""
    log = os.path.join(TEMPLATES_DIR, "publish-log.jsonl")
    if not os.path.exists(log):
        print(f"PUBLISH SLOTS: no {log} on this machine (set RAILWAY_TEMPLATES); Railway allows {DAILY_NEW} new templates a day")
        return
    now = datetime.now(timezone.utc)
    used = []
    for line in open(log, encoding="utf-8"):
        if line.strip():
            e = json.loads(line)
            at = datetime.fromisoformat(e["at"])
            if now - at < timedelta(hours=24):
                used.append((at, e.get("code") or e.get("dir")))
    used.sort()
    free = max(0, DAILY_NEW - len(used))
    frees = f"; next frees {(used[0][0] + timedelta(hours=24)):%m-%d %H:%M} UTC" if used else ""
    print(f"PUBLISH SLOTS: {free} of {DAILY_NEW} free in the last 24 h"
          + (f" (used by {', '.join(c for _, c in used)}{frees})" if used else ""))
    waiting = []
    for d in sorted(os.listdir(TEMPLATES_DIR)):
        f = os.path.join(TEMPLATES_DIR, d, "template-meta.json")
        if os.path.exists(f):
            try:
                m = json.load(open(f, encoding="utf-8"))
            except ValueError:
                continue
            if m.get("id") and not m.get("published"):
                waiting.append(d)
    print(f"  built drafts waiting for a slot: {', '.join(waiting) or 'none'}"
          + ("; publish these before building more" if waiting else ""))


def show_payouts(days=14):
    """Real transfers only: the history's accruals are kickbacks reaching the balance."""
    settings = get("withdraw-settings")
    accounts = get("withdraw-accounts")
    hist = get("get", f"/api/payouts?days={days}")
    rows = [p for p in hist["payouts"] if p["kind"] != "accrual"]
    print(f"PAYOUTS: auto-withdraw {'on, ' + settings['schedule'] if settings['enabled'] else 'OFF'}"
          f"; balance ${accounts['availableBalance'] / 100:,.2f}, minimum ${accounts['minimumBalance'] / 100:,.2f}")
    t = hist["totals"]
    print(f"  last payout {(t.get('lastPayoutAt') or 'never')[:10]}; pending ${t['pendingCents'] / 100:,.2f} in {t['pendingCount']}")
    print(f"  transfers in {days} days: {len(rows)}")
    for p in rows:
        flag = "  FAILED, no money moved" if p["status"] in VOID else ""
        print(f"    {p['createdAt'][:10]}  ${p['amountCents'] / 100:,.2f}  {p['kind']}  {p['status']}  {p.get('destination') or ''}{flag}")


def only(section, f, last, data):
    if section == "health":
        show_health(f, last, detail=True)
    elif section == "catalog":
        show_catalog(f, last)
    elif section == "upgrades":
        show_upgrades(f)
        show_holes(data["upgrades"], detail=True)
        upgrade_queue(data["upgrades"])
    elif section == "search":
        show_search(f, last)
        search_why(data["search"], data["timeline"], listings=our_listings())
        search_detail(data["search"])
    elif section == "candidates":
        show_publish_slots()
        print()
        candidates_detail(data["candidates"])
        print()
        show_proposals()
    elif section == "verdict":
        show_verdict(f)
    elif section == "payouts":
        show_payouts()


def report(f, last, upgrades):
    print(f"Routine check {f['at']}" + (f", last check {last['at']}" if last else ", first check"))
    print()
    show_health(f, last)
    print()
    show_catalog(f, last)
    print()
    show_upgrades(f)
    show_holes(upgrades)
    print()
    show_search(f, last)
    if f["shortlist"] < 3:
        print(f"  shortlist has {f['shortlist']}: fill it (candidates skill, steps 4-6)")
    print()
    show_publish_slots()
    print()
    show_verdict(f)
    print()
    show_proposals()


def main():
    # A Windows console defaults to cp1252, which can't print the arrows and
    # ellipses in the report and stops the check before it saves.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    section = None
    if "--only" in sys.argv:
        at = sys.argv.index("--only") + 1
        section = sys.argv[at] if at < len(sys.argv) else ""
        if section not in SECTIONS:
            sys.exit(f"--only takes one of: {', '.join(SECTIONS)}")
    today = datetime.now(timezone.utc).date()
    day = today - timedelta(days=1)
    if "--on" in sys.argv:
        try:
            day = date.fromisoformat(sys.argv[sys.argv.index("--on") + 1])
        except (IndexError, ValueError):
            sys.exit("--on requires a UTC date (YYYY-MM-DD)")
        if section != "signals" or not today - timedelta(days=29) <= day < today:
            sys.exit("--on requires --only signals and one of the last 29 complete UTC days")
    if section == "signals":
        show_signals(get("get", "/api/analytics/timeline"),
                     get("get", "/api/analytics/template-health?days=45"), day, detail=True)
        return
    last = None
    try:
        with open(LAST) as fh:
            last = json.load(fh)
    except (OSError, ValueError):
        pass
    data = {
        "timeline": get("get", "/api/analytics/timeline"),
        "upgrades": get("upgrades"),
        "search": get("get", "/api/search"),
        "candidates": get("get", "/api/candidates"),
        "verdicts": get("get", "/api/analytics/verdicts"),
        "health": get("get", "/api/analytics/template-health?days=45"),
        "fit": get("get", "/api/analytics/health-fit"),
    }
    f = figures(data["timeline"], data["upgrades"], data["search"], data["candidates"], data["verdicts"], data["health"], data["fit"])
    if section:
        # One section compares with the last full check and leaves it in place,
        # so the next routine still reports everything that moved since then.
        only(section, f, last, data)
        return
    report(f, last, data["upgrades"])
    print()
    show_signals(data["timeline"], data["health"], day)
    if "--dry-run" not in sys.argv:
        with open(LAST, "w") as fh:
            json.dump(f, fh)


if __name__ == "__main__":
    main()
