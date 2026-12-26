"""Run with python3 -I .claude/skills/routine/test_signals.py."""
import importlib.util
import io
import unittest
from contextlib import redirect_stdout
from datetime import date, timedelta
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

spec = importlib.util.spec_from_file_location("check", Path(__file__).with_name("check.py"))
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)
DAY = date(2026, 12, 12)


def series():
    return {
        "days": [(DAY - timedelta(days=i)).isoformat() for i in reversed(range(16))],
        "templates": [dict(templateId="a", health=[100] * 15 + [96],
                           deployments=[2 * i for i in range(15)] + [5970], projects=[35] * 16)],
    }


class HealthFit(unittest.TestCase):
    NOW = check.datetime(2026, 12, 26, 22, tzinfo=check.timezone.utc)

    def fit(self, **kw):
        return {"counted": 25, "down": 3, "certain": 1, "failRate": 0.2,
                "toFloor": {"projects": 2, "low": 2, "high": 4, "days": 6.2, "chance": 0.004},
                "toFull": {"projects": 9, "low": 9, "high": 9, "days": None, "chance": None},
                "deploys": [{"madeAt": "2026-12-23T10:00:00Z", "down": 0.9}, {"madeAt": "2026-12-23T09:00:00Z", "down": 0.6},
                            {"madeAt": "2026-12-01T09:00:00Z", "down": 0.8}, {"madeAt": "2026-12-20T09:00:00Z", "down": 0.2}],
                "moves": [
                    {"at": "2026-12-23T10:00:00Z", "from": 92, "to": 80, "cause": "newDown", "chance": 0.6},
                    {"at": "2026-12-22T10:00:00Z", "from": 96, "to": 92, "cause": "redeploy", "chance": 0.4},
                    {"at": "2026-12-21T10:00:00Z", "from": 92, "to": 96, "cause": "cameBack", "chance": 0.9},
                    {"at": "2026-12-01T10:00:00Z", "from": 100, "to": 96, "cause": "wentDown", "chance": 0.9}], **kw}

    def test_summary_counts_recent_falls_and_likely_days(self):
        s = check.fit_summary(self.fit(), self.NOW)
        self.assertEqual(s["lost"], {"newDown": 12, "unknown": 4})
        self.assertEqual(s["made"], [("2026-12-23", 2), ("2026-12-01", 1)])

    def test_note(self):
        t = {"fit": check.fit_summary(self.fit(), self.NOW), "fixedOn": "2026-12-10"}
        note = check.fit_note(t)
        for piece in ["3 of 25 counted", "12-23 (2), 12-01", "2 of those after the fix day",
                      "75%: 2-4 healthy new (~6d), under 1% likely", "100%: 9 healthy new (too slow at this pace)",
                      "12 new projects failing, 4 can't tell"]:
            self.assertIn(piece, note)
        self.assertNotIn("lost in", check.fit_note({**t, "wakes": 8, "dips": 1}))
        self.assertIn("a guess", check.fit_note({"fit": check.fit_summary(self.fit(certain=0.3), self.NOW)}))
        self.assertEqual(check.fit_note({"fit": check.fit_summary(self.fit(down=0), self.NOW)}), "")
        self.assertEqual(check.fit_note({"fit": None}), "")

    def test_way_back_lists_the_nearest_first(self):
        a, b, c = (check.fit_summary(self.fit(toFloor={"projects": 5, "low": 5, "high": 5, "days": d, "chance": None}), self.NOW)
                   for d in (30, 6, None))
        out = io.StringIO()
        with redirect_stdout(out):
            check.show_way_back([{"name": "A", "fit": a}, {"name": "B", "fit": b}, {"name": "C", "fit": c}, {"name": "D", "fit": None}])
        self.assertLess(out.getvalue().index("B 5"), out.getvalue().index("A 5"))
        self.assertIn("1 get too few", out.getvalue())


class DailySignals(unittest.TestCase):
    def test_linux_spike_and_small_health_drop(self):
        lost, spikes = check.daily_signals(series(), DAY)
        self.assertEqual(lost, {"a": 96})
        self.assertEqual(spikes, [(5942, 0, 2, "a")])

    def test_skip_missing_and_reset_counters_and_normal_usage(self):
        for key, i, value in [
            ("deployments", -2, None), ("projects", -1, 34), ("deployments", -1, 1),
            ("projects", -1, 700), ("deployments", -1, 77),
        ]:
            with self.subTest(key=key, i=i, value=value):
                data = series()
                data["templates"][0][key][i] = value
                self.assertFalse(check.daily_signals(data, DAY)[1])
        data = series()
        data["templates"][0]["deployments"][:9] = [None] * 9
        self.assertFalse(check.daily_signals(data, DAY)[1])
        data = series()
        data["templates"][0]["deployments"] = [20 * i for i in range(15)] + [379]
        self.assertFalse(check.daily_signals(data, DAY)[1])

    def test_unknown_health_and_missing_days(self):
        data = series()
        data["templates"][0]["health"][-1] = None
        self.assertFalse(check.daily_signals(data, DAY)[0])
        data["days"].pop(-2)
        with self.assertRaises(ValueError):
            check.daily_signals(data, DAY)

    def test_identity_across_rename_and_sibling_at_one(self):
        old = {"linux": {"a": (1, "old"), "r": (3, "rival"), "b": (2, "ours")}}
        new = {"linux": {"a": (7, "linux"), "r": (2, "rival"), "b": (1, "ours"), "x": (3, "entrant")}}
        out = check.rank_losses({"a": "linux", "b": "ours"}, (old, {"a": 96}), (new, {"a": 0}))
        self.assertEqual(list(out), ["a"])
        for piece in ["#1 → #7", "another of ours #1", "passed by rival", "newly ahead entrant", "96% → 0%"]:
            self.assertIn(piece, out["a"][0])

    def test_missing_query_and_empty_results_are_different(self):
        old = {"tracked": {"a": (1, "one")}, "missing": {"a": (1, "one")}}
        out = check.rank_losses({"a": "one"}, (old, {}), ({"tracked": {}}, {}))
        self.assertEqual(len(out["a"]), 1)
        self.assertIn("outside results", out["a"][0])
        self.assertNotIn("health", out["a"][0])

    def test_from_100_even_a_one_place_loss_counts(self):
        old = {q: {"a": (5, "one")} for q in ["telegram", "bot"]}
        new = {q: {"a": (6, "one")} for q in old}
        self.assertFalse(check.rank_losses({"a": "one"}, (old, {}), (new, {})))
        detail = check.rank_losses({"a": "one"}, (old, {}), (new, {}), detail=True)
        self.assertEqual(len(detail["a"]), 2)
        rows = check.rank_losses({"a": "one"}, (old, {"a": 100}), (new, {"a": 96}))
        self.assertEqual(len(rows["a"]), 2)
        self.assertIn("100% → 96%", rows["a"][0])

    def test_pages_and_health_before_search(self):
        calls = []

        def get(method, path):
            q = parse_qs(urlsplit(path).query)
            calls.append(q)
            if "snapshots" in path:
                self.assertEqual(q["until"], ["2026-12-12T06:40:00+00:00"])
                self.assertEqual(q["since"], ["2026-12-12T04:10:00+00:00"])
                return dict(rows=[dict(templateId="a", status=state, templateHealth=h)
                                  for state, h in [("IMPORTED", 0), ("PUBLISHED", 96), ("PUBLISHED", 100)]],
                            truncated=False)
            first = q["offset"] == ["0"]
            return dict(rows=[dict(sampledAt="2026-12-12T06:40:00Z", query="term", position=1 if first else 2,
                                   templateId="a" if first else "b", code="code")], truncated=first)

        with patch.object(check, "get", get):
            ranks, health = check.search_day(DAY)
        self.assertEqual(calls[1]["offset"], ["1"])
        self.assertEqual(ranks["term"]["b"][0], 2)
        self.assertEqual(health, {"a": 96})

    def test_failed_raw_read_keeps_spike_and_reports_gap(self):
        out = io.StringIO()
        with patch.object(check, "get", side_effect=SystemExit("read failed")), redirect_stdout(out):
            check.show_signals({"templates": []}, series(), DAY)
        self.assertIn("+5,942", out.getvalue())
        self.assertIn("unavailable", out.getvalue())


if __name__ == "__main__":
    unittest.main()
