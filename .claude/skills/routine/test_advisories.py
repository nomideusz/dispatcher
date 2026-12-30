"""Run with python3 -I .claude/skills/routine/test_advisories.py."""
import importlib.util
import io
import unittest
from contextlib import redirect_stdout
from datetime import date
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("check", Path(__file__).with_name("check.py"))
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)
TODAY = date(2026, 12, 30)


def row(name="App", image="acme/app", tag="1.2.0", **kw):
    return {**dict(templateId=name.lower(), name=name, service="web", image=image, tag=tag, latest="1.4.0", major="",
                   status="PUBLISHED", repos="acme/app", urgent="", runningInstances=0), **kw}


def advisory(id="GHSA-aaaa-bbbb-cccc", severity="high", r="< 1.3.0", f="1.3.0", on="2026-12-01T00:00:00Z"):
    return dict(id=id, severity=severity, on=on, summary="a hole", v=[{"r": r, "f": f}])


class Exposed(unittest.TestCase):
    # (our version, [(vulnerable range, fixed versions)], still exposed), as real advisories write them.
    CASES = [
        ("2.19.5", [("<= 2.20.0", "2.20.1")], True),
        ("2.19.5", [("<= 2.19.5", "2.19.6, 2.20.2")], True),
        ("2.19.6", [("<= 2.19.5", "2.19.6, 2.20.2")], False),
        ("7.3.1", [("< 7.2.4", "7.2.4;7.3.1")], False),
        # A line the fix never reached, between two that have it.
        ("3.6.2", [("", "3.5.6;3.7.5")], True),
        # The range names what the reporter tried; the fixed version decides.
        ("1.25.3", [("<= 1.25.0", "1.26.0")], True),
        # Came in after our version.
        ("1.9.0", [(">= 2.0.0, < 2.5.0", "2.5.0")], False),
        ("0.64.15", [("", "x.58.42, x64.8, x.65.6")], False),
        ("0.64.3.4", [("", "x.58.42, x64.8, x.65.6")], True),
        ("2.1.1", [("", "2.1.3-beta; 2.1.0-stable")], False),
        ("1.2.0", [("< 1.3.0", None)], True),
        ("1.2.0", [("<= 1.2.0", None)], None),
        ("1.2.0", [("", "not yet")], None),
        # A tracker package's 11.x says nothing about an app on 1.x.
        ("1.28.2", [("", ">=11.0.21")], None),
        ("1.2", [("", ">= 1.2.0")], False),
    ]

    def test_cases(self):
        for ours, affected, want in self.CASES:
            with self.subTest(ours=ours, affected=affected):
                self.assertIs(check.exposed(check.version(ours), [{"r": r, "f": f} for r, f in affected]), want)

    def test_newer_major(self):
        self.assertIs(check.exposed((8, 9, 3), [{"r": "", "f": ">=9.0.0"}], (9, 0, 1)), True)
        # PeerTube ended its -bookworm tags at 7.3, so no later major shows; the advisory names the app.
        self.assertIs(check.exposed((7, 3, 0), [{"p": "PeerTube", "r": "< 8.2.4", "f": "8.2.4"}], None, "peertube"), True)
        self.assertIs(check.exposed((7, 3, 0), [{"p": None, "r": "< 8.3.1", "f": ""}], None, "peertube"), True)
        self.assertIs(check.exposed((1, 28, 2), [{"p": "openreplay-ee-assist", "r": "<11.0.21", "f": ">=11.0.21"}], None, "openreplay"), None)


class AppVersions(unittest.TestCase):
    def pick(self, rows, repos):
        return [(v[0], v[2]) for v in check.app_versions(rows, repos)]

    def test_matching(self):
        app, db = row(), row(image="postgres", tag="17.12-alpine")
        self.assertEqual(self.pick([db, app], ["acme/app", "acme-sdk/other"]), [("acme/app", "1.2.0")])
        # Named after the owner only; a marked release; an image that shares no name.
        self.assertEqual(self.pick([row(image="penpotapp/backend", tag="2.19.6")], ["penpot/penpot"]), [("penpot/penpot", "2.19.6")])
        self.assertEqual(self.pick([row(image="github:acme/app", tag="v1.2.0")], ["acme/app"]), [("acme/app", "v1.2.0")])
        self.assertEqual(self.pick([db, row(image="vendor/thing", tag="3.0")], ["acme/app"]), [("acme/app", "3.0")])
        # The exact name wins over a longer one; a database is the app of its own template only.
        self.assertEqual(self.pick([row(image="x/app-control-center", tag="1.0.0"), app], ["acme/app"]), [("acme/app", "1.2.0")])
        self.assertEqual(self.pick([row(image="redis", tag="8.2.3")], ["redis/redis"]), [("redis/redis", "8.2.3")])
        self.assertEqual(self.pick([db], ["acme/app"]), [])
        # A tag behind a digest is still the version, and an owner's other project isn't this app.
        self.assertEqual(self.pick([row(image="github:frappe/helpdesk", tag="v16.4.0"), row(image="frappe/erpnext:v16.64.1", tag="@sha256:c5b0")],
                                   ["frappe/erpnext"]), [("frappe/erpnext", "v16.64.1")])
        self.assertEqual(self.pick([row(tag="latest")], ["acme/app"]), [])


class Holes(unittest.TestCase):
    def holes(self, rows, advisories, reviewed=()):
        with patch.object(check, "reviewed_advisories", lambda: set(reviewed)):
            return check.open_holes(rows, read=advisories.get, today=TODAY)

    def test_order_and_filters(self):
        rows = [row("Idle", image="a/idle", repos="a/idle"), row("Busy", image="b/busy", repos="b/busy", runningInstances=3),
                row("Draft", image="c/draft", repos="c/draft", status="UNPUBLISHED"), row("Bare", repos="")]
        found = self.holes(rows, {"a/idle": [advisory(severity="critical")], "b/busy": [advisory(severity="medium"), advisory("GHSA-old", f="1.1.0")]})
        self.assertEqual([(u["name"], [a["id"] for a in l]) for u, l in found["holes"]],
                         [("Busy", ["GHSA-aaaa-bbbb-cccc"]), ("Idle", ["GHSA-aaaa-bbbb-cccc"])])
        self.assertEqual((found["repos"], found["unread"], found["uncompared"]), (2, [], ["Bare"]))

    def test_reviewed_unfixed_unread(self):
        a = advisory()
        self.assertEqual(self.holes([row()], {"acme/app": [a]}, reviewed=[a["id"]])["holes"], [])
        old, new = advisory("GHSA-old", r="", f="", on="2026-01-01T00:00:00Z"), advisory("GHSA-new", r="", f="")
        (_, found), = self.holes([row()], {"acme/app": [old, new]})["holes"]
        self.assertEqual([(x["id"], x["open"]) for x in found], [("GHSA-new", True)])
        self.assertEqual(self.holes([row()], {})["unread"], ["acme/app"])

    def test_named_image_decides(self):
        rows = [row(image="x/app-auth", tag="0.27.0"), row(image="x/app-ui", tag="0.3831.0")]
        a = {**advisory(), "v": [{"p": "ghcr.io/x/app-ui", "r": "< 0.1449.0", "f": ">= 0.1449.0"}]}
        self.assertEqual(self.holes(rows, {"acme/app": [a]})["holes"], [])

    def show(self, rows, advisories):
        out = io.StringIO()
        read = check.open_holes
        with patch.object(check, "open_holes", lambda u: read(u, read=advisories.get, today=TODAY)), redirect_stdout(out):
            check.show_holes(rows, detail=True)
        return out.getvalue()

    def test_report(self):
        # A run that read nothing must not look like a clean one.
        self.assertIn("NOT CHECKED", self.show([row(repos="")], {}))
        self.assertIn("NOT CHECKED", self.show([row()], {}))
        text = self.show([row(), row("Flagged", image="b/b", repos="b/b", urgent="known"), row("Unsure", image="c/c", repos="c/c")],
                         {"acme/app": [advisory()], "b/b": [advisory()], "c/c": [advisory(severity="critical", r="", f="")]})
        self.assertIn("1 templates pin a version", text)
        self.assertIn("1 more to read by hand, 0 milder, 1 flagged already", text)
        self.assertIn("App (app)  0 running, on 1.2.0: 1 high", text)

    def test_reviewed_file(self):
        for line in Path(check.REVIEWED).read_text(encoding="utf-8").splitlines():
            if line and not line.startswith("#"):
                self.assertRegex(line, r"^GHSA(-[a-z0-9]{4}){3} .{15,}")


if __name__ == "__main__":
    unittest.main()
