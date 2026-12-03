"""The app's meetings after the test meeting of issues #282-#289: one list of tensions (meetings/tensions.md) for
each meeting only, parked tensions, an action with an owner as a task at once, every task of a hive meeting in the
hive inbox, and a close that asks each tension's outcome. A real server, a temp home, local bare repositories; never
the real ~/.neuroflow, never a real claude."""

from __future__ import annotations

import importlib.util
import shutil
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("app_fixtures", HERE / "app_fixtures.py")
fx = importlib.util.module_from_spec(_spec)
sys.modules["app_fixtures"] = fx
_spec.loader.exec_module(fx)

app_server = fx.load("app_server")

HIVE = "hive:example-lab-hive"
TEST = "2026-12-03-test.md"
WEEKLY = "2026-12-04-weekly.md"
NOW = datetime(2026, 12, 3, 13, 55).timestamp()
MEETING = """---
title: {title}
date: {date}
level: hive
---

## Agenda

### Tensions

## Notes

## Decisions

## Action Items
"""
MEMBERS = "| name | handle |\n|---|---|\n| Ana Example | ana |\n| Vlasta Example | vlasta |\n"


def no_claude(*_args, **_kwargs):
    raise AssertionError("no claude run here")


@unittest.skipUnless(shutil.which("git"), "needs git")
class MeetingTensionsTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.world = fx.make_world(Path(self._tmp.name), live=True)
        self.hive = self.world["hive"]
        fx.write(self.hive / "meetings" / TEST, MEETING.format(title="Test", date="2026-12-03T14:00:00"))
        fx.write(self.hive / "meetings" / WEEKLY, MEETING.format(title="Weekly", date="2026-12-04T10:00:00"))
        fx.write(self.hive / "members.md", MEMBERS)
        fx.git(self.hive, "add", "-A")
        fx.git(self.hive, "commit", "-q", "-m", "meetings")
        fx.git(self.hive, "push", "-q", "origin", "main")
        self.home = self.world["home"]
        self.app = app_server.App(self.home, root=self.world["project"], runner=no_claude, agent=None, sync=False,
                                  sig_ttl=0.0, clock=lambda: NOW)
        self.app.start(port=0)
        self.client = fx.Client(self.app.port, self.app.token, self.app.default_ctx.id)

    def tearDown(self) -> None:
        self.app.close()
        self._tmp.cleanup()

    def post(self, path, body):
        return self.client.post(path, body)

    def detail(self, file: str = TEST, client=None) -> dict:
        status, data = (client or self.client).get(f"/api/meetings/detail?level={HIVE}&file={file}")
        self.assertEqual(status, 200, data)
        return data

    def tension_texts(self, file: str) -> list[str]:
        return [s["text"] for s in self.detail(file)["stops"] if s["kind"] == "tension"]

    def tension(self, **body) -> dict:
        status, data = self.post("/api/meetings/tension", {"level": HIVE, **body})
        self.assertEqual(status, 200, data)
        return data["tension"]

    def test_a_tension_for_one_meeting_shows_in_that_meeting_only(self) -> None:
        self.tension(text="Only for the test meeting", file=TEST)
        self.tension(text="For whichever meeting comes next")
        self.assertEqual(self.tension_texts(TEST), ["Only for the test meeting", "For whichever meeting comes next"])
        self.assertEqual(self.tension_texts(WEEKLY), [], "#287: not in every meeting of the level")
        rounds = self.detail()["rounds"]
        self.assertEqual([b["text"] for b in next(r for r in rounds if r["kind"] == "tension")["blocks"]],
                         ["Only for the test meeting", "For whichever meeting comes next"], "the projector shows them")

    def test_a_parked_tension_waits_and_comes_back(self) -> None:
        parked = self.tension(text="Later, maybe", draft=True)
        self.assertEqual(self.tension_texts(TEST), [])
        self.assertEqual([p["text"] for p in self.detail()["parked"]], ["Later, maybe"])
        screen = fx.Client(self.app.port, self.app.token, app_server.register_context(self.home, self.world["project"], True))
        self.assertEqual(screen.post("/api/meetings/tension", {"level": HIVE, "action": "bring", "id": parked["id"],
                                                               "file": TEST})[0], 403)
        self.tension(action="bring", id=parked["id"], file=WEEKLY)
        self.assertEqual(self.tension_texts(WEEKLY), ["Later, maybe"])
        self.assertEqual(self.tension_texts(TEST), [])
        self.tension(action="park", id=parked["id"])
        self.assertEqual(self.tension_texts(WEEKLY), [])
        self.assertEqual(self.post("/api/meetings/tension", {"level": HIVE, "action": "park", "id": "t-00000000"})[0], 404)
        self.assertEqual(self.post("/api/meetings/tension", {"level": HIVE, "text": "two\nlines"})[0], 400)

    def test_the_owner_comes_from_the_roster(self) -> None:
        self.assertEqual(self.detail()["people"], [{"handle": "ana", "name": "Ana Example"},
                                                   {"handle": "vlasta", "name": "Vlasta Example"}])

    def test_an_action_with_an_owner_is_a_hive_inbox_task_at_once(self) -> None:
        live = lambda **b: self.post("/api/meetings/live", {"level": HIVE, "file": TEST, **b})
        self.assertEqual(live(kind="join")[0], 200)
        status, said = live(kind="action", text="Check the coffee supply → @vlasta due:2026-12-05")
        self.assertEqual(status, 200, said)
        self.assertEqual(said["task"]["ref"], "hive:check-the-coffee-supply")
        text = (self.hive / "tasks" / "inbox" / "check-the-coffee-supply.md").read_text(encoding="utf-8")
        for line in ("owner: vlasta", "due: 2026-12-05", f"source: hive:meetings/{TEST}"):
            self.assertIn(line, text)
        status, said = live(kind="action", text="Somebody should tidy up")
        self.assertNotIn("task", said, "no owner: the person picks one (Make a task)")
        status, said = live(kind="action", text="Wrong date → @ana due:soon")
        self.assertIn("YYYY-MM-DD", said["task_error"])
        state = self.client.get(f"/api/meetings/live?level={HIVE}&file={TEST}")[1]
        self.assertEqual([a.get("task") for a in state["actions"]], ["hive:check-the-coffee-supply", None, None])
        self.assertFalse(any((self.world["project"] / ".neuroflow" / "tasks").rglob("check-the-coffee*")),
                         "#290: nothing from a hive meeting on the project board")

    def test_an_action_said_at_a_tension_is_listed_under_it(self) -> None:
        tid = self.tension(text="The coffee runs out", file=TEST)["id"]
        live = lambda **b: self.post("/api/meetings/live", {"level": HIVE, "file": TEST, **b})
        live(kind="join")
        status, said = live(kind="action", text="Check the coffee supply → @vlasta", of=tid)
        self.assertEqual(status, 200, said)
        ref = said["task"]["ref"]
        self.assertIn('meeting_note: "from the tension: The coffee runs out"',
                      (self.hive / "tasks" / "inbox" / "check-the-coffee-supply.md").read_text(encoding="utf-8"))
        live(kind="decision", text="We buy in bulk", of=tid)
        state = self.client.get(f"/api/meetings/live?level={HIVE}&file={TEST}")[1]
        self.assertEqual(state["outcomes"][tid]["tasks"], [ref], "#288: the task of an action said about it")
        self.assertEqual([d["text"] for d in state["outcomes"][tid]["decisions"]], ["We buy in bulk"])
        self.assertEqual(state["task_info"][ref]["owner"], "vlasta")
        status, dry = self.post("/api/meetings/close", {"level": HIVE, "file": TEST})
        self.assertEqual({t["id"]: (t["tasks"], t["decisions"]) for t in dry["tensions"]},
                         {tid: ([ref], ["We buy in bulk"])})
        self.assertEqual(self.post("/api/meetings/live", {"level": HIVE, "file": TEST, "kind": "note", "text": "x",
                                                          "of": "../x"})[0], 400)

    def test_a_hive_meetings_task_goes_to_the_hive_inbox_whatever_is_asked(self) -> None:
        status, made = self.post("/api/meetings/task", {"level": HIVE, "file": TEST, "task_level": "project",
                                                        "column": "ready", "title": "Clean the coffee machines",
                                                        "owner": "vlasta"})
        self.assertEqual(status, 200, made)
        self.assertEqual((made["ref"], made["column"]), ("hive:clean-the-coffee-machines", "inbox"))
        self.assertTrue((self.hive / "tasks" / "inbox" / "clean-the-coffee-machines.md").is_file())

    def test_a_project_meetings_task_with_an_owner_is_ready(self) -> None:
        status, made = self.post("/api/meetings/task", {"level": "project", "file": "2026-11-20-lab.md",
                                                        "title": "Re-run the epochs", "owner": "ana"})
        self.assertEqual((status, made["column"], made["ref"]), (200, "ready", "project:re-run-the-epochs"))
        status, made = self.post("/api/meetings/task", {"level": "project", "file": "2026-11-20-lab.md",
                                                        "title": "Nobody yet"})
        self.assertEqual(made["column"], "inbox")

    def test_a_close_records_a_decision_on_a_tension(self) -> None:
        t = self.tension(text="Which reference?", file=TEST)
        status, dry = self.post("/api/meetings/close", {"level": HIVE, "file": TEST})
        self.assertEqual([x["id"] for x in dry["tensions"]], [t["id"]])
        status, done = self.post("/api/meetings/close", {"level": HIVE, "file": TEST, "write": True, "tensions": [
            {"id": t["id"], "outcome": "decision", "text": "The average reference"}]})
        self.assertEqual(status, 200, done)
        text = (self.hive / "meetings" / TEST).read_text(encoding="utf-8")
        self.assertIn("- Which reference? — @ana → decision: The average reference", text)
        self.assertIn("## Decisions\n\n- The average reference", text)
        self.assertIn("→ decision: The average reference (2026-12-03)",
                      (self.hive / "meetings" / "tensions.md").read_text(encoding="utf-8"))
        self.assertEqual(self.tension_texts(WEEKLY), [], "a ticked tension is in no meeting")

    def test_a_task_that_is_not_there_says_so(self) -> None:
        live = self.client.get(f"/api/meetings/live?level={HIVE}&file={TEST}")[1]
        self.assertEqual(live["task_info"], {})
        area = fx.load("app_area_meetings")
        lv = self.app.data.level(self.app.default_ctx, HIVE)
        info = area.task_info(self.app, self.app.default_ctx, lv, ["hive:nothing-here", "hive:rerun-ica"])
        self.assertEqual(info["hive:nothing-here"], {"level": "hive", "missing": True})
        self.assertEqual((info["hive:rerun-ica"]["column"], info["hive:rerun-ica"]["missing"]), ("active", False))


if __name__ == "__main__":
    unittest.main()
