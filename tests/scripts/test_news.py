"""Tests for skills/neuroflow-core/scripts/news.py (stdlib unittest, temp folders, no network)."""

import importlib.util
import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("news", ROOT / "skills" / "neuroflow-core" / "scripts" / "news.py")
news = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(news)

CHANGELOG = """---
title: Changelog
---

# Changelog

Every neuroflow release, newest first.

## 0.2.10

**In short:** the news come to you.
**Try:** `/neuroflow:news --all`

- `/news` shows what changed, with [its page](commands/news.md#modes)
- A wrapped bullet that
  goes on here

## 0.2.9

From a live check:

- Old style, no In short line

```markdown
## 9.9.9 inside a code block is no entry
```

## Notes

Not a version.

## 0.2.8

- The oldest
"""


class Fixture:
    """A plugin folder (plugin.json, changelog, mkdocs.yml), a home folder and optionally a project."""

    def __init__(self, tmp: Path, version: str = "0.2.10", changelog: str = CHANGELOG):
        self.plugin = tmp / "plugin"
        self.home = tmp / "home"
        self.project = tmp / "proj"
        (self.plugin / ".claude-plugin").mkdir(parents=True)
        (self.plugin / "docs").mkdir()
        (self.plugin / ".claude-plugin" / "plugin.json").write_text(json.dumps({"name": "neuroflow", "version": version}), encoding="utf-8")
        (self.plugin / "docs" / "changelog.md").write_text(changelog, encoding="utf-8")
        (self.plugin / "mkdocs.yml").write_text('site_name: neuroflow\nsite_url: "https://example.org/neuroflow/"\n', encoding="utf-8")
        self.home.mkdir()

    def user(self, text: str) -> None:
        (self.home / ".neuroflow").mkdir(exist_ok=True)
        (self.home / ".neuroflow" / "user.yaml").write_bytes(text.encode("utf-8"))

    def user_text(self) -> str:
        return (self.home / ".neuroflow" / "user.yaml").read_bytes().decode("utf-8")

    def config(self, plugin_version: str | None) -> None:
        (self.project / ".neuroflow").mkdir(parents=True, exist_ok=True)
        line = f"plugin_version: {plugin_version}\n" if plugin_version else ""
        (self.project / ".neuroflow" / "project_config.md").write_text(f"---\nnf_schema: 1\n{line}---\n# p\n", encoding="utf-8")

    def run(self, *args: str, now: str = "2026-11-27T10:00", installed: str | None = "2026-11-26T09:00") -> tuple[int, str]:
        argv = [*args, "--plugin-root", str(self.plugin), "--home", str(self.home), "--now", now]
        if installed is not None:
            argv += ["--installed", installed]
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = news.main(argv)
        return code, out.getvalue() + err.getvalue()

    def state(self, *args: str, **kw) -> tuple[int, dict]:
        code, out = self.run("--state", "--json", *args, **kw)
        return code, json.loads(out)


class Case(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.fx = Fixture(Path(self._tmp.name))

    def tearDown(self):
        self._tmp.cleanup()


class VersionTests(unittest.TestCase):
    def test_versions_compare_number_by_number(self):
        self.assertEqual(news.compare("0.2.10", "0.2.9"), 1)
        self.assertEqual(news.compare("0.2.9", "0.2.10"), -1)
        self.assertEqual(news.compare("0.2", "0.2.0"), 0)
        self.assertEqual(news.compare("v1.0.0", "0.99.99"), 1)
        self.assertTrue(news.is_version("0.2.31"))
        self.assertFalse(news.is_version("latest"))


class ChangelogTests(unittest.TestCase):
    def test_entries_in_short_try_and_bullets(self):
        entries = news.parse_changelog(CHANGELOG)
        self.assertEqual([entry["version"] for entry in entries], ["0.2.10", "0.2.9", "0.2.8"])
        newest = entries[0]
        self.assertEqual(newest["in_short"], "the news come to you.")
        self.assertEqual(newest["try"], "`/neuroflow:news --all`")
        self.assertEqual(newest["bullets"][1], "A wrapped bullet that goes on here")
        self.assertIsNone(news.in_short_problem(newest))
        old = entries[1]
        self.assertIsNone(old["in_short"])
        self.assertEqual(old["intro"], "From a live check:")
        self.assertIn("first line", news.in_short_problem(old))
        # A `## Notes` heading ends the entry before it; a heading in a code block is no entry.
        self.assertNotIn("Not a version", old["body"])

    def test_crlf_and_an_empty_in_short(self):
        entries = news.parse_changelog("## 1.0.0\r\n\r\n**In short:**\r\n\r\n- x\r\n")
        self.assertEqual(news.in_short_problem(entries[0]), "its `**In short:**` line is empty")
        late_try = news.parse_changelog("## 1.0.0\n\n**In short:** x\n\n- a\n\n**Try:** y\n")
        self.assertIn("Try", news.in_short_problem(late_try[0]))

    def test_every_entry_of_the_real_changelog_parses(self):
        text = (ROOT / "docs" / "changelog.md").read_text(encoding="utf-8")
        entries = news.parse_changelog(text)
        headings = [line for line in text.splitlines() if line.startswith("## ")]
        self.assertEqual(len(entries), len(headings))
        self.assertEqual(len({entry["version"] for entry in entries}), len(entries))
        for entry in entries:
            self.assertTrue(entry["bullets"] or entry["intro"], entry["version"])
        # Newest first, as the release workflow writes them.
        versions = [entry["version"] for entry in entries]
        self.assertEqual(versions, sorted(versions, key=news.version_key, reverse=True))
        # Every entry renders, links included, through the command's whole path.
        site = news.site_url(ROOT)
        for entry in entries:
            self.assertIn(f"neuroflow {entry['version']}", news.entry_text(entry, site))
            json.dumps(news.entry_json(entry, site))

    def test_links_become_site_addresses(self):
        site = "https://example.org/neuroflow/"
        self.assertEqual(news.absolute_links("[a](commands/news.md#modes) [b](index.md) [c](https://x.org/y.md) [d](#top)", site),
                         "[a](https://example.org/neuroflow/commands/news/#modes) [b](https://example.org/neuroflow/) [c](https://x.org/y.md) [d](#top)")
        self.assertEqual(news.anchor("0.2.31"), "0231")


class ListingTests(Case):
    def test_default_shows_the_running_version_without_news_seen(self):
        code, out = self.fx.run()
        self.assertEqual(code, 0)
        self.assertIn("## neuroflow 0.2.10", out)
        self.assertIn("In short: the news come to you.", out)
        self.assertIn("https://example.org/neuroflow/commands/news/#modes", out)
        self.assertIn("https://example.org/neuroflow/changelog/#0210", out)
        self.assertNotIn("0.2.9", out)

    def test_a_release_with_a_video_links_to_it(self):
        code, out = self.fx.run("--json")
        self.assertIsNone(json.loads(out)["entries"][0]["video"])
        video = self.fx.plugin / "docs" / "assets" / "video"
        video.mkdir(parents=True)
        (video / "whats-new-0.2.10.json").write_text('{"version": "0.2.10"}', encoding="utf-8")
        code, out = self.fx.run("--json")
        self.assertEqual(json.loads(out)["entries"][0]["video"], "https://example.org/neuroflow/changelog/#whats-new-0.2.10")
        code, out = self.fx.run()
        self.assertIn("Watch: https://example.org/neuroflow/changelog/#whats-new-0.2.10", out)

    def test_default_shows_what_is_newer_than_news_seen(self):
        self.fx.user("name: Alice Example\nnews_seen: 0.2.8\n")
        code, out = self.fx.run("--json")
        self.assertEqual(code, 0)
        self.assertEqual([entry["version"] for entry in json.loads(out)["entries"]], ["0.2.10", "0.2.9"])
        self.fx.user("news_seen: 0.2.10\n")
        code, out = self.fx.run()
        self.assertEqual(code, 1)
        self.assertIn("nothing new", out)

    def test_version_since_and_all(self):
        code, out = self.fx.run("--version", "0.2.9", "--json")
        self.assertEqual((code, [entry["version"] for entry in json.loads(out)["entries"]]), (0, ["0.2.9"]))
        code, out = self.fx.run("--version", "0.1.0")
        self.assertEqual(code, 1)
        self.assertIn("no entry for 0.1.0", out)
        code, out = self.fx.run("--since", "0.2.8", "--json")
        self.assertEqual([entry["version"] for entry in json.loads(out)["entries"]], ["0.2.10", "0.2.9"])
        code, out = self.fx.run("--all", "--json")
        self.assertEqual(len(json.loads(out)["entries"]), 3)

    def test_usage_errors_exit_2(self):
        self.assertEqual(self.fx.run("--version", "latest")[0], 2)
        with redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as raised:
                news.main(["--all", "--since", "0.2.8"])
        self.assertEqual(raised.exception.code, 2)
        (self.fx.plugin / "docs" / "changelog.md").unlink()
        self.assertEqual(self.fx.run("--all")[0], 2)

    def test_mark_seen_merges_and_keeps_every_other_line(self):
        self.fx.user("# my settings\r\nname: Alice Example\r\nhives:\r\n  - example-lab/hive\r\nnews_seen: 0.2.8\r\n")
        code, out = self.fx.run("--mark-seen", "--json")
        self.assertEqual(code, 0)
        self.assertTrue(json.loads(out)["marked_seen"])
        self.assertEqual(self.fx.user_text(), "# my settings\r\nname: Alice Example\r\nhives:\r\n  - example-lab/hive\r\nnews_seen: 0.2.10\r\n")

    def test_a_byte_order_mark_before_the_first_key_is_read_past(self):
        self.fx.user("﻿news_seen: 0.2.8\r\nname: Alice Example\r\n")
        self.assertEqual(news.read_user(self.fx.home), {"news_seen": "0.2.8", "name": "Alice Example"})
        code, out = self.fx.run("--mark-seen", "--json")
        self.assertEqual((code, json.loads(out)["news_seen"]), (0, "0.2.8"))
        self.assertEqual(self.fx.user_text(), "news_seen: 0.2.10\r\nname: Alice Example\r\n")  # in place; the mark dropped


class StateTests(Case):
    """The what's-new notice: one test per state."""

    def test_a_new_person_is_silent_and_news_seen_is_recorded(self):
        code, state = self.fx.state("--write")
        self.assertEqual((code, state["state"], state["due"]), (0, "new", False))
        self.assertTrue(state["written"])
        self.assertEqual(self.fx.user_text(), "news_seen: 0.2.10\n")
        # The next update shows.
        (self.fx.plugin / ".claude-plugin" / "plugin.json").write_text('{"version": "0.2.11"}', encoding="utf-8")
        self.assertEqual(self.fx.state()[1]["state"], "due")

    def test_an_upgrading_person_without_news_seen_sees_it(self):
        self.fx.user("name: Alice Example\n")
        code, state = self.fx.state("--write")
        self.assertEqual((code, state["state"]), (1, "due"))
        self.assertEqual(state["line"], "neuroflow 0.2.10 · what's new — /news")
        self.assertEqual(state["sentence"], "What's new in neuroflow 0.2.10: the news come to you — /neuroflow:news shows the rest.")
        self.assertEqual(state["window"]["source"], "installed")
        self.assertEqual(state["writes"], {})
        self.assertEqual(self.fx.user_text(), "name: Alice Example\n")
        code, out = self.fx.run("--state")
        self.assertEqual(out.strip(), state["sentence"])

    def test_other_signs_of_earlier_use(self):
        (self.fx.home / ".neuroflow" / "flowie").mkdir(parents=True)
        self.assertEqual(self.fx.state()[1]["state"], "due")
        (self.fx.home / ".neuroflow" / "flowie").rmdir()
        self.fx.config("0.2.9")
        self.assertEqual(self.fx.state("--project", str(self.fx.project))[1]["state"], "due")
        self.fx.config(None)
        self.assertEqual(self.fx.state("--project", str(self.fx.project))[1]["state"], "due")
        # A project made with this version says nothing about the person.
        self.fx.config("0.2.10")
        self.assertEqual(self.fx.state("--project", str(self.fx.project))[1]["state"], "new")

    def test_an_older_news_seen_sees_it_and_the_same_or_newer_does_not(self):
        self.fx.user("news_seen: 0.2.9\n")
        self.assertEqual(self.fx.state()[1]["state"], "due")
        self.fx.user("news_seen: 0.2.10\n")
        self.assertEqual(self.fx.state(), (0, self.fx.state()[1]))
        self.assertEqual(self.fx.state()[1]["state"], "seen")

    def test_three_days_from_the_installation(self):
        self.fx.user("news_seen: 0.2.9\n")
        self.assertEqual(self.fx.state(now="2026-11-29T08:59")[1]["state"], "due")
        code, state = self.fx.state(now="2026-11-29T09:00")
        self.assertEqual((code, state["state"]), (0, "over"))

    def test_without_an_installation_time_news_since_starts_the_window(self):
        self.fx.user("news_seen: 0.2.9\n")
        code, state = self.fx.state("--write", installed="none")
        self.assertEqual((code, state["window"]["source"]), (1, "today"))
        self.assertEqual(self.fx.user_text(), "news_seen: 0.2.9\nnews_since: 0.2.10 2026-11-27\n")
        later = self.fx.state("--write", installed="none", now="2026-11-29T23:00")[1]
        self.assertEqual((later["state"], later["window"]["source"]), ("due", "news_since"))
        self.assertEqual(self.fx.state(installed="none", now="2026-11-30T00:00")[1]["state"], "over")
        # A news_since for another version does not count: the window starts again.
        self.fx.user("news_seen: 0.2.9\nnews_since: 0.2.9 2026-01-01\n")
        self.assertEqual(self.fx.state(installed="none")[1]["window"]["source"], "today")

    def test_a_plugin_json_from_the_future_counts_as_now_or_as_unknown(self):
        # A little ahead (another clock): now. Far ahead: no usable installation time.
        self.fx.user("news_seen: 0.2.9\n")
        self.assertEqual(self.fx.state(installed="2026-11-27T12:00")[1]["window"]["source"], "installed")
        self.assertEqual(self.fx.state(installed="2027-01-01T00:00")[1]["window"]["source"], "today")

    def test_the_real_mtime_is_read(self):
        version, mtime = news.running_version(self.fx.plugin)
        self.assertEqual(version, "0.2.10")
        self.assertIsNotNone(mtime)
        self.fx.user("news_seen: 0.2.9\n")
        now = datetime.fromtimestamp(mtime).isoformat(timespec="minutes")
        argv = ["--state", "--json", "--plugin-root", str(self.fx.plugin), "--home", str(self.fx.home), "--now", now]
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(news.main(argv), 1)
        self.assertEqual(json.loads(out.getvalue())["window"]["source"], "installed")

    def test_without_an_in_short_line_the_sentence_still_points_to_news(self):
        self.assertEqual(news.notice_sentence("0.2.9", news.parse_changelog(CHANGELOG)[1]),
                         "neuroflow 0.2.9 is new here — /neuroflow:news shows what changed.")


if __name__ == "__main__":
    unittest.main()
