#!/usr/bin/env python3
"""zam.py <base> <email> <password> seed|check"""
import json, sys, base64, urllib.request, urllib.parse
base, email, pw, mode = sys.argv[1].rstrip("/"), sys.argv[2], sys.argv[3], sys.argv[4]
AUTH = "Basic " + base64.b64encode(f"{email}:{pw}".encode()).decode()
def req(method, path, body=None):
    r = urllib.request.urlopen(urllib.request.Request(base + path, json.dumps(body).encode() if body is not None else None,
        {"Authorization": AUTH, "Content-Type": "application/json"}, method=method), timeout=90)
    return json.load(r)
print("version", req("GET", "/api/v1/version"))
if mode == "seed":
    t = req("POST", "/api/v1/tickets", {"title": "Upgrade canary marker", "group": "Users", "customer": email,
            "article": {"subject": "canary", "body": "zebracanary body text", "type": "note", "internal": False}})
    print("ticket", t["id"], t["number"])
else:
    s = req("GET", "/api/v1/tickets/search?query=" + urllib.parse.quote("zebracanary") + "&expand=true")
    print("ticket search", [(x["id"], x["title"]) for x in (s if isinstance(s, list) else s.get("assets", {}).get("Ticket", {}).values())])
    for x in req("GET", "/api/v1/tickets?expand=true"):
        print("ticket", x["id"], x["title"], x.get("state"))
    kb = req("POST", "/api/v1/knowledge_bases/search", {"query": "quokkacanary", "flavor": "agent", "include_locale": True})
    print("kb search", json.dumps(kb)[:600])
