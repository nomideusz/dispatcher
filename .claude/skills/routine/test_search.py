"""Run with python3 -I -B .claude/skills/routine/test_search.py."""
import importlib.util
import io
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("check", Path(__file__).with_name("check.py"))
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)
ROW = dict(id="one", name="OpenWA", code="openwa", description="WhatsApp API",
           category="Bots", categoryRank=51, languages=["Dockerfile"])


class SearchTest(unittest.TestCase):
    def test_only_final_term_accepts_prefix(self):
        for query, name, code, expected in [
            ("Python Bot", "Python Bots", "python-bot", 0),
            ("Python Bot", "Python Bots", "example", 1),
            ("Python Bot", "Example | Python/Bots", "example", 2),
            ("Bot Python", "Python Bots", "bot-python", 3),
            ("Pytho Bot", "Python Bots", "pytho-bot", 3),
            ("Bot Pytho", "Python Bot", "example", 2),
            ("Dockerfile Bots", "OpenWA", "dockerfile-bots", 3),
        ]:
            with self.subTest(query=query, name=name):
                self.assertEqual(check.tier(query, name, code), expected)

    def test_note_requires_unique_evidence(self):
        note = check.listing_note("Dockerfile Bot", ROW)
        self.assertIn("Bots #51 by recent projects", note)
        self.assertIn("language alone covers dockerfile", note)
        self.assertIn("category alone covers bot", note)
        duplicate = check.listing_note("Dockerfile Bot", dict(ROW, description="A WhatsApp bot"))
        self.assertNotIn("category alone", duplicate)
        for query in ("Docerfile Bot", "Bot Dockerfile", "Python Dockerfile Bot"):
            self.assertNotIn("alone", check.listing_note(query, ROW))
        self.assertIn("languages unknown", check.listing_note("bot", dict(ROW, languages=None)))
        self.assertIn("languages none", check.listing_note("bot", dict(ROW, languages=[])))

    def test_popular_paging_and_fallback(self):
        one = dict(fetchedAt="day1", page=1, pageSize=1, total=2, templates=[ROW])
        two = dict(one, page=2, templates=[dict(ROW, id="two")])
        with patch.object(check, "get", side_effect=[one, two]) as get:
            self.assertEqual(set(check.our_listings()), {"one", "two"})
            self.assertEqual(get.call_args.args[1], "/api/popular?ours=1&page=2")
        for reads in ([one, dict(two, fetchedAt="day2")], [SystemExit("expired")]):
            with patch.object(check, "get", side_effect=reads), redirect_stdout(io.StringIO()):
                self.assertEqual(check.our_listings(), {})

    def test_search_position_distinct_from_browse_rank(self):
        mine = dict(ROW, templateId="one", position=2, ours=True)
        other = dict(mine, templateId="two", position=1, ours=False)
        keyword = dict(source="ours", best=2, query="Dockerfile Bots", top=[other, mine], demand=123)
        with redirect_stdout(io.StringIO()) as out:
            check.search_why({"keywords": [keyword]}, {"templates": []}, listings={"one": ROW})
        self.assertIn("Dockerfile Bots #2", out.getvalue())
        self.assertIn("Bots #51 by recent projects", out.getvalue())


if __name__ == "__main__":
    unittest.main()
