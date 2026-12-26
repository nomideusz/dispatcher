#!/usr/bin/env python3
"""Is there a new release for the t3os template? t3os is an alpha with a release almost every day,
so the alpha job looks daily instead of waiting for the weekly upgrade queue. Prints what is new
and exits 0, or says why there is nothing to do and exits 3. Uses no model time.

Only a new t3os or T3 Code starts a run; Claude Code, Codex and OpenCode, which release daily, ride
along. A release the job decided against is a line "NAME VERSION reason" in t3os/.held and starts no
run again; the next release does."""
import json, os, re, sys, urllib.request

DIR = os.path.expanduser("~/dev/railway-templates/t3os")
WATCH = {"t3os": ("T3OS_VERSION", "pingdotgg/t3os"), "t3code": ("T3_VERSION", "pingdotgg/t3code")}


def nums(v): return [int(x) for x in re.findall(r"\d+", v)]


def newest(repo):
    head = {"Accept": "application/vnd.github+json", "User-Agent": "release-check"}
    url = f"https://api.github.com/repos/{repo}/releases/latest"  # leaves nightlies out
    return json.load(urllib.request.urlopen(urllib.request.Request(url, headers=head), timeout=30))["tag_name"].lstrip("v")


if not json.load(open(f"{DIR}/template-meta.json")).get("published"):
    print("t3os is not published yet"); sys.exit(3)
docker = open(f"{DIR}/Dockerfile", encoding="utf-8").read()
held = [l.split()[:2] for l in open(f"{DIR}/.held", encoding="utf-8")] if os.path.exists(f"{DIR}/.held") else []
new, same = [], []
for name, (arg, repo) in WATCH.items():
    ours = re.search(rf"^ARG {arg}=(\S+)", docker, re.M).group(1)
    latest = newest(repo)
    if nums(latest) > nums(ours) and [name, latest] not in held: new.append(f"{name} {ours} -> {latest}")
    else: same.append(f"{name} {ours}" + (f" ({latest} held)" if [name, latest] in held else ""))
if not new:
    print("no new release: " + ", ".join(same)); sys.exit(3)
print("new: " + ", ".join(new))
