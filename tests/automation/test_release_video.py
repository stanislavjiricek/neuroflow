"""Tests for scripts/automation/release_video.py: the What's new video covers every bullet of its release (V18)."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from .helpers import load

rv = load("release_video")

ENTRY = """# Changelog

## {version}

**In short:** the app, glia and pointer tasks.
**Try:** /neuroflow:app

{player}

- The neuroflow app: `/app` opens a local window onto every level ([app](commands/app.md))
- glia watches folders and runs fixed recipes
- Fixes #268

## 0.2.31

- An older change
"""

CHAPTERS = {
    "version": "0.2.32", "duration": "4:10", "size_mb": 18.5,
    "chapters": [
        {"at": "0:00", "title": "What's new"},
        {"at": "0:20", "title": "The app", "covers": "The neuroflow app: /app opens a local"},
        {"at": "1:40", "title": "glia", "covers": "glia watches folders and runs"},
        {"at": "3:05", "title": "Fixes", "covers": "Fixes #268"},
    ],
}


class ReleaseVideoTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.video = self.root / "docs" / "assets" / "video"
        self.video.mkdir(parents=True)
        (self.root / ".claude-plugin").mkdir()
        self.version("0.2.32")
        (self.root / "mkdocs.yml").write_text('repo_url: "https://github.com/example-lab/neuroflow"\n', encoding="utf-8")
        self.chapters(CHAPTERS)
        (self.video / "whats-new-0.2.32.jpg").write_bytes(b"\xff\xd8\xff")
        self.changelog(rv.markup(self.root, "0.2.32"))

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def version(self, version: str) -> None:
        (self.root / ".claude-plugin" / "plugin.json").write_text(json.dumps({"version": version}), encoding="utf-8")

    def chapters(self, data: dict) -> None:
        (self.video / "whats-new-0.2.32.json").write_text(json.dumps(data), encoding="utf-8")

    def changelog(self, player: str, version: str = "0.2.32") -> None:
        (self.root / "docs" / "changelog.md").write_text(ENTRY.format(version=version, player=player), encoding="utf-8")

    def test_every_bullet_covered_passes(self) -> None:
        self.assertEqual(rv.check(self.root), [])

    def test_the_player_markup(self) -> None:
        html = rv.markup(self.root, "0.2.32")
        self.assertIn('id="whats-new-0.2.32" data-chapters="../assets/video/whats-new-0.2.32.json"', html)
        self.assertIn('poster="../assets/video/whats-new-0.2.32.jpg"', html)
        self.assertIn('<source src="../assets/video/whats-new-0.2.32.mp4" type="video/mp4">', html)
        self.assertIn("https://github.com/example-lab/neuroflow/releases/download/whats-new-0.2.32/whats-new-0.2.32.mp4", html)
        self.assertIn("4 minutes 10 seconds", html)
        self.assertIn("(MP4, 18.5 MB)", html)

    def test_a_bullet_without_a_chapter_fails(self) -> None:
        data = json.loads(json.dumps(CHAPTERS))
        data["chapters"] = [c for c in data["chapters"] if c["title"] != "glia"]
        self.chapters(data)
        problems = rv.check(self.root)
        self.assertEqual(len(problems), 1)
        self.assertIn("glia watches folders", problems[0])

    def test_covers_must_start_a_bullet_and_be_long_enough(self) -> None:
        data = json.loads(json.dumps(CHAPTERS))
        data["chapters"][2]["covers"] = "glia"  # too short to mean one bullet
        data["chapters"].append({"at": "3:50", "title": "Stray", "covers": "Something that is no bullet at all"})
        self.chapters(data)
        problems = " ".join(rv.check(self.root))
        self.assertIn("no chapter covers the bullet \"glia watches", problems)
        self.assertIn("starts no bullet", problems)

    def test_times_must_increase_and_stay_inside_the_video(self) -> None:
        data = json.loads(json.dumps(CHAPTERS))
        data["chapters"][2]["at"] = "0:10"
        data["chapters"][3]["at"] = "4:30"
        self.chapters(data)
        problems = " ".join(rv.check(self.root))
        self.assertIn("chapter 3 (0:10) does not come after", problems)
        self.assertIn("past the end", problems)

    def test_missing_poster_player_or_chapters(self) -> None:
        (self.video / "whats-new-0.2.32.jpg").unlink()
        self.changelog("(no player)")
        problems = " ".join(rv.check(self.root))
        self.assertIn("whats-new-0.2.32.jpg is missing", problems)
        self.assertIn("has no player", problems)
        self.changelog(rv.markup(self.root, "0.2.32"))
        (self.video / "whats-new-0.2.32.json").unlink()
        self.assertIn("whats-new-0.2.32.json is missing", " ".join(rv.check(self.root)))

    def test_a_release_without_a_video_passes(self) -> None:
        # a video is offered, not required: no chapters file, no poster and no player is a release without one
        (self.video / "whats-new-0.2.32.json").unlink()
        (self.video / "whats-new-0.2.32.jpg").unlink()
        self.changelog("(no player)")
        self.assertEqual(rv.check(self.root), [])

    def test_releases_before_the_rule_need_no_video(self) -> None:
        self.version("0.2.31")
        (self.video / "whats-new-0.2.32.json").unlink()
        self.assertEqual(rv.check(self.root), [])

    def test_cli_exit_codes(self) -> None:
        self.assertEqual(rv.main(["check", "--version", "0.2.31", "--json"]), 0)
        self.assertEqual(rv.main(["markup"]), 2)


if __name__ == "__main__":
    unittest.main()
