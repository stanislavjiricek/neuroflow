"""The projector's whole agenda (issues #278, #279): every agenda round in order with all its content, numbered and
timed round headings, Updates by person with the roster's names, and nothing private on a shared screen."""

from __future__ import annotations

import importlib.util
import shutil
import tempfile
import unittest
from pathlib import Path

import app_fixtures as fx

app_server = fx.load("app_server")
_spec = importlib.util.spec_from_file_location(
    "meeting_close_rounds", Path(__file__).resolve().parents[2] / "skills" / "phase-meeting" / "scripts" / "meeting_close.py")
mc = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mc)

HIVE = "hive:example-lab-hive"
FILE = "2026-11-30-tactical.md"
TACTICAL = """---
title: Tactical meeting
date: 2026-11-30T10:00:00
duration: 60
level: hive
template: tactical
---

# Tactical meeting

## Agenda

### 1. Check-in (5 min)

Round of how everyone arrives.

### 2. Checklist

| item | done |
|---|---|
| Lab notebook | yes |
| Backups | no |

### 4. Updates (10 min)

**@ana**
- Pilot data collected (12 subjects)
- Preprocessing pipeline merged

**Ben Example**
- Grant draft sent to PI
- [flowie:write-intro] my own note

### 5. Tensions:

### 6. Closing - 5 min

- One word each

## Notes

## Decisions

## Action Items

- [ ] Book the EEG room -> @ben due:2026-12-05 [hive]
"""
MEMBERS = "# Team Members\n\n| name | email | github | role |\n|---|---|---|---|\n" \
          "| Ana Example | ana@example.org | ana | researcher |\n| Ben Example | ben@example.org | ben | student |\n"


def no_claude(*_args, **_kwargs):
    raise AssertionError("no claude run here")


class RoundPartsTest(unittest.TestCase):
    def test_a_numbered_prefixed_or_timed_heading_is_still_its_round(self) -> None:
        self.assertEqual(mc.round_parts("4. Updates"), ("Updates", None))
        self.assertEqual(mc.round_parts("Updates:"), ("Updates", None))
        self.assertEqual(mc.round_parts("1) Check-in (5 min)"), ("Check-in", 5))
        self.assertEqual(mc.round_parts("Closing - 5 min"), ("Closing", 5))
        self.assertEqual(mc.round_parts("Tensions [25 min]"), ("Tensions", 25))
        self.assertEqual(mc.round_parts("Plan 2026"), ("Plan 2026", None), "a number that is no time stays")
        lines = ["## Agenda", "### 4. Updates", "- one", "### 5. Tensions:", "- two"]
        self.assertEqual(mc.find_section(lines, "Updates"), (2, 3))
        self.assertEqual(mc.find_section(lines, "Tensions"), (4, 5))


@unittest.skipUnless(shutil.which("git"), "needs git")
class RoundsTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.base = Path(self._tmp.name).resolve()
        self.world = fx.make_world(self.base)
        self.home = self.world["home"]
        hive = self.world["hive"]
        fx.write(hive / "meetings" / FILE, TACTICAL)
        fx.write(hive / "members.md", MEMBERS)
        self.app = app_server.App(self.home, root=self.world["project"], runner=no_claude, agent=None, sync=False,
                                  sig_ttl=0.0)
        self.app.start(port=0)
        self.client = fx.Client(self.app.port, self.app.token, self.app.default_ctx.id)

    def tearDown(self) -> None:
        self.app.close()
        self._tmp.cleanup()

    def detail(self, client=None) -> dict:
        status, data = (client or self.client).get(f"/api/meetings/detail?level={HIVE}&file={FILE}")
        self.assertEqual(status, 200, data)
        return data

    def test_every_round_in_order_with_its_content_and_minutes(self) -> None:
        rounds = self.detail()["rounds"]
        self.assertEqual([(r["heading"], r["kind"], r["minutes"]) for r in rounds],
                         [("Check-in", "round", 5), ("Checklist", "round", None), ("Updates", "update", 10),
                          ("Tensions", "tension", None), ("Closing", "round", 5)])
        self.assertEqual(rounds[0]["blocks"][0]["type"], "text")
        table = rounds[1]["blocks"][0]
        self.assertEqual((table["type"], table["rows"]), ("table", [["item", "done"], ["Lab notebook", "yes"], ["Backups", "no"]]))
        self.assertEqual(rounds[3]["blocks"], [], "an empty round is still a round")

    def test_updates_by_person_with_the_rosters_names(self) -> None:
        updates = self.detail()["rounds"][2]
        people = [(p["handle"], p["name"], [b["text"] for b in p["blocks"]]) for p in updates["people"]]
        self.assertEqual(people[0], ("ana", "Ana Example", ["Pilot data collected (12 subjects)", "Preprocessing pipeline merged"]))
        self.assertEqual(people[1][:2], ("ben", "Ben Example"), "a name on the bold line finds the handle")
        self.assertTrue(next(b for b in updates["people"][1]["blocks"] if "write-intro" in b.get("ref", "") or b["text"].startswith("my own"))["private"])

    def test_numbered_rounds_still_give_stops(self) -> None:
        stops = self.detail()["stops"]
        self.assertIn("Pilot data collected (12 subjects)", [s["text"] for s in stops if s["kind"] == "update"])
        self.assertIn("action", {s["kind"] for s in stops})

    def test_a_shared_screen_gets_nothing_private(self) -> None:
        screen = fx.Client(self.app.port, self.app.token, app_server.register_context(self.home, self.world["project"], True))
        updates = self.detail(screen)["rounds"][2]
        texts = [b["text"] for p in updates["people"] for b in p["blocks"]]
        self.assertNotIn("my own note", " ".join(texts))
        self.assertFalse(any(b["private"] for p in updates["people"] for b in p["blocks"]))


if __name__ == "__main__":
    unittest.main()
