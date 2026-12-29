#!/usr/bin/env python3
"""Where would a new template of ours rank for a keyword?

    python3 -I .claude/skills/candidates/opening.py "open webui" metabase ...

Reads Railway's public search and each result's listing, including languages
and category. Estimates position using the ranking observations from
docs/research/railway-search-ranking.md: text tier, then health band (100 >
75-99 > unscored > under 75), then active projects. A new template named
exactly for the keyword is tier 0. It starts unscored, since no deploy counts
toward a score yet, and once someone else's deploy comes up healthy it is a
tier-0 100 with few active projects. Our own deploys never start a score
(tested 8-9 Nov 2026).

It also checks who holds the keyword's exact slug. A slug is first-come, and
an unpublished template keeps its code. An exact slug lifts a template to tier 0
only if its name has the keyword's words ("router" and "autonomous", 9 Nov), and
even then a tier-2 rival at exactly 100 can beat it ("ubuntu terminal", 9 Nov).
"""
from collections import Counter
import importlib.util
import json
import os
import re
import sys
import time
import urllib.request
from urllib.parse import urlencode

G = "https://backboard.railway.com/graphql/v2"
HERE = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True  # importing check.py must not leave a __pycache__ in the skill
_spec = importlib.util.spec_from_file_location("check", os.path.join(HERE, "..", "routine", "check.py"))
check = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check)
tier = check.tier


def gql(query, variables):
    body = json.dumps({"query": query, "variables": variables}).encode()
    for attempt in range(4):
        try:
            req = urllib.request.Request(G, body, {"content-type": "application/json", "user-agent": "dispatcher-candidates"})
            d = json.load(urllib.request.urlopen(req, timeout=30))
            if "errors" in d:
                raise RuntimeError(d["errors"][0]["message"])
            return d["data"]
        except Exception as e:  # Railway rate-limits the marketplace: back off and retry
            if attempt == 3:
                sys.exit(f"Railway query failed for {variables}: {e}")
            time.sleep(3 * (attempt + 1))


def slug_owner(q):
    """Find a public owner. An old deploy route may still shadow a missing code."""
    slug = re.sub(r"[^a-z0-9]+", "-", q.lower()).strip("-")
    body = json.dumps({"query": "query($c:String!){template(code:$c){name creator{name}}}", "variables": {"c": slug}}).encode()
    req = urllib.request.Request(G, body, {"content-type": "application/json", "user-agent": "dispatcher-candidates"})
    d = json.load(urllib.request.urlopen(req, timeout=30))
    if d.get("errors"):
        if "not found" in d["errors"][0]["message"].lower():
            return slug, None
        raise RuntimeError(d["errors"][0]["message"])
    return slug, d["data"]["template"]


def band_rank(h):
    """Lower sorts first: exactly 100, 75-99, unscored, under 75."""
    if h is None:
        return 2
    return 0 if h >= 100 else 1 if h >= 75 else 3


def read(q, n=10):
    rows = [e["node"] for e in gql("query($q:String!){templateSearch(query:$q){edges{node{code name}}}}", {"q": q})["templateSearch"]["edges"]][:n]
    for r in rows:
        time.sleep(0.7)
        r.update(gql("""query($c:String!){template(code:$c){
            description category languages health activeProjects isVerified creator{name}
        }}""", {"c": r["code"]})["template"] or {})
        r["tier"] = tier(q, r["name"], r["code"])
    return rows


def where(rows, health, active):
    """1-based position a tier-0 template with this health and this many active
    projects would take. A verified listing in tier 0 counts as ahead whatever its band:
    Railway verifies vendors' own templates, and those sit high (the research
    could measure no more than that). So does an exact tie: on 2 Dec 2026 our new
    Vendure and Spree, unscored with 0 active projects, each landed behind A3A's older
    listing with the same numbers."""
    key = (0, band_rank(health), -active)
    return 1 + sum(1 for r in rows
                   if (r["tier"] == 0 and r.get("isVerified"))
                   or (r["tier"], band_rank(r.get("health")), -(r.get("activeProjects") or 0)) <= key)


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    for q in sys.argv[1:]:
        rows = read(q)
        print(f"{q}:")
        for i, r in enumerate(rows, 1):
            h = r.get("health")
            print(f"  #{i:<2} tier {r['tier']}  health {h if h is not None else '-':>4}  active projects {r.get('activeProjects') or 0:>6}"
                  f"  {r['name'][:50]}  ({r['code']}, {(r.get('creator') or {}).get('name') or '?'}"
                  + (", verified)" if r.get("isVerified") else ")"))
            print(f"      {check.listing_note(q, r)}")
        categories = Counter(r.get("category") or "Unknown" for r in rows)
        if categories:
            print("  Live search: " + ", ".join(f"{c} {n}/{len(rows)}" for c, n in categories.most_common()))
        print(f"  Compare by recent projects: https://dispatcher.zaur.app/popular?{urlencode({'q': q})}")
        t0 = [r for r in rows if r["tier"] == 0]
        at100 = [r for r in t0 if r.get("health") is not None and r["health"] >= 100]
        print(f"  tier 0: {len(t0)} listings, {len(at100)} at 100"
              + (f" (active projects {', '.join(str(r.get('activeProjects') or 0) for r in at100)})" if at100 else ""))
        print(f"  a new exact-name template: about #{where(rows, None, 0)} while unscored,"
              f" #{where(rows, 100, 1)} once someone else's deploy scores it 100,"
              f" #{where(rows, 100, 20)} at 100 with 20 active projects")
        try:
            slug, owner = slug_owner(q)
            print(f"  slug `{slug}`: " + (f"no public owner, require a 404 for /deploy/{slug}?x=1" if owner is None
                  else f"taken by {owner['name'][:40]} ({(owner.get('creator') or {}).get('name') or '?'})"))
        except Exception as e:  # the slug line is extra; never lose the ranking over it
            print(f"  slug: couldn't check ({e})")
        time.sleep(1)


if __name__ == "__main__":
    main()
