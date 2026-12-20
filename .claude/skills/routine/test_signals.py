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
