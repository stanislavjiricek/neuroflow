"""Tests for skills/phase-app/scripts/app_area_meetings.py: the meeting list and detail at every level, live hive
meetings (each person's own append-only file, through the sync engine), tasks from a meeting item, closing a meeting
through meeting_close.py (no push without confirm), presence without history, the shared screen and path traversal.
A real server on an ephemeral port, a temp home, local bare repositories; never the real ~/.neuroflow, never a real
remote, never a real claude."""

from __future__ import annotations

import importlib.util
import json
import shutil
import sys
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("app_fixtures", HERE / "app_fixtures.py")
fx = importlib.util.module_from_spec(_spec)
sys.modules["app_fixtures"] = fx
_spec.loader.exec_module(fx)

app_server = fx.load("app_server")
area = fx.load("app_area_meetings")

HIVE = "hive:example-lab-hive"
LAB = "2026-11-28-lab.md"
NOW = datetime(2026, 11, 28, 9, 55).timestamp()  # five minutes before the lab meeting, local time

LAB_TEXT = """---
title: Lab meeting
date: 2026-11-28T10:00:00
duration: 45
attendees:
  - name: Ana Example
    email: ana@example.org
  - ben@example.org
level: hive
---

## Agenda

### Project status
- Phase: data-analyze
- [flowie:write-intro] my own reminder

### Updates
- [hive:rerun-ica] Re-run ICA — @ana: done for all subjects
- [flowie:write-intro] Write the intro — @ana

### Tensions
- [hive:shared-pipeline] Who owns the pipeline? — @ben
- Average or mastoid reference? — @ana

## Notes

## Decisions

## Action Items

- [ ] Book the EEG room -> @ben due:2026-12-05 [hive]
"""


def fake_claude(argv, cwd, on_line, stop):
    on_line(json.dumps({"type": "result", "result": "ok"}))
    return 0


@unittest.skipUnless(shutil.which("git"), "needs git")
class MeetingsAreaTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.base = Path(self._tmp.name)
        self.world = fx.make_world(self.base, live=True)
        self.home = self.world["home"]
        hive = self.world["hive"]
        fx.write(hive / "meetings" / LAB, LAB_TEXT)
        fx.write(hive / "meetings" / "2026-12-12-journal.md", "---\ntitle: Journal club\ndate: 2026-12-12T15:00:00\n---\n")
        fx.write(hive / "meetings" / "tensions.md", "# Tensions\n\n- [ ] Average or mastoid reference? — @ana 2026-11-27\n")
        fx.write(self.world["flowie"] / "meetings" / "2026-11-29-one-to-one.md",
                 "---\ntitle: 1:1 with Ben\ndate: 2026-11-29T09:00:00\nlevel: flowie\n---\n\n## Notes\n")
        fx.git(hive, "add", "-A")
        fx.git(hive, "commit", "-q", "-m", "meetings")
        fx.git(hive, "push", "-q", "origin", "main")
        self.clock = [NOW]
        self.app = app_server.App(self.home, root=self.world["project"], runner=fake_claude, agent=None, sync=False,
                                  sig_ttl=0.0, clock=lambda: self.clock[0])
        self.app.start(port=0)
        self.client = fx.Client(self.app.port, self.app.token, self.app.default_ctx.id)

    def tearDown(self) -> None:
        self.app.close()
        self._tmp.cleanup()

    def get(self, path):
        return self.client.get(path)

    def post(self, path, obj):
        return self.client.post(path, obj)

    def live(self, **body):
        return self.post("/api/meetings/live", {"level": HIVE, "file": LAB, **body})

    # ── list and detail ──

    def test_the_list_spans_every_level_with_a_state_and_the_next_one(self) -> None:
        status, data = self.get("/api/meetings/all")
        self.assertEqual(status, 200, data)
        by_file = {m["file"]: m for m in data["meetings"]}
        self.assertEqual(by_file[LAB]["state"], "next")
        self.assertEqual(by_file[LAB]["starts_in"], 300)
        self.assertEqual(by_file[LAB]["minutes"], 45)
        self.assertEqual(by_file[LAB]["attendees"], ["Ana Example"], "names, never an email address")
        self.assertEqual(by_file["2026-11-20-lab.md"]["state"], "not-closed")
        self.assertTrue(by_file["2026-11-29-one-to-one.md"]["private"])
        self.assertEqual(data["next"]["file"], LAB)
        self.assertEqual(data["meetings"][0]["file"], LAB, "the next one first")
        self.assertEqual({lv["key"] for lv in data["levels"]}, {"project", "flowie", HIVE})
        self.clock[0] = NOW + 600
        self.assertEqual({m["file"]: m for m in self.get("/api/meetings/all")[1]["meetings"]}[LAB]["state"], "now")

    def test_detail_reads_updates_tensions_and_items_through_meeting_close(self) -> None:
        status, data = self.get(f"/api/meetings/detail?level={HIVE}&file={LAB}")
        self.assertEqual(status, 200, data)
        stops = {s["id"]: s for s in data["stops"]}
        update = next(s for s in data["stops"] if s.get("slug") == "rerun-ica")
        self.assertEqual((update["kind"], update["column"], update["owner"], update["private"]), ("update", "active", "ana", False))
        mine = next(s for s in data["stops"] if s.get("slug") == "write-intro")
        self.assertTrue(mine["private"], "a flowie task in a team meeting is the person's own")
        plain = [s for s in data["stops"] if s["text"].startswith("Average")]
        self.assertEqual(len(plain), 1, "the agenda's copy of a tensions.md entry is that entry: one tension, not two")
        self.assertEqual((plain[0]["kind"], plain[0]["by"], plain[0]["entry"]), ("tension", "ana", True))
        item = data["items"][0]
        self.assertEqual((item["title"], item["owner"], item["due"], item["task_level"]), ("Book the EEG room", "ben", "2026-12-05", "hive"))
        self.assertIn(item["id"], stops)
        self.assertNotIn("open_tensions", data, "no second list of tensions")
        self.assertEqual(data["parked"], [])
        self.assertEqual(data["people"], [{"handle": "ana", "name": "ana"}, {"handle": "ben", "name": "ben"}])
        tension_round = next(r for r in data["rounds"] if r["kind"] == "tension")
        self.assertEqual([b["text"] for b in tension_round["blocks"]],
                         ["Who owns the pipeline? — @ben", "Average or mastoid reference?"])
        self.assertEqual(data["agenda"][0]["heading"], "Project status")
        self.assertTrue(data["can_live"])

    def test_a_shared_screen_never_renders_anything_private(self) -> None:
        screen = fx.Client(self.app.port, self.app.token, app_server.register_context(self.home, self.world["project"], True))
        data = screen.get("/api/meetings/all")[1]
        self.assertNotIn("2026-11-29-one-to-one.md", {m["file"] for m in data["meetings"]})
        detail = screen.get(f"/api/meetings/detail?level={HIVE}&file={LAB}")[1]
        self.assertFalse([s for s in detail["stops"] if s.get("task_level") == "flowie"])
        self.assertFalse([x for block in detail["agenda"] for x in block["lines"] if x["text"].startswith("[flowie:")])
        self.assertEqual(screen.get("/api/meetings/detail?level=flowie&file=2026-11-29-one-to-one.md")[0], 403)
        self.assertEqual(screen.post("/api/meetings/close", {"level": HIVE, "file": LAB})[0], 403)

    def test_path_traversal_and_bad_input_are_refused(self) -> None:
        for bad in ("../x.md", "..%2Fx.md", "tensions.md", "x.txt", "<b>.md", "a/b.md"):
            self.assertIn(self.get(f"/api/meetings/detail?level={HIVE}&file={bad}")[0], (400, 404), bad)
            self.assertIn(self.get(f"/api/meetings/live?level={HIVE}&file={bad}")[0], (400, 404), bad)
        self.assertEqual(self.get(f"/api/meetings/detail?level=hive:nope&file={LAB}")[0], 404)
        self.assertEqual(self.live(kind="note", text="two\nlines")[0], 400)
        self.assertEqual(self.live(kind="goto", item="../../x")[0], 400)
        self.assertEqual(self.live(kind="task", of="ana:1", ref="hive:x")[0], 400, "a task event comes from the task route")
        self.assertEqual(self.live(kind="shout", text="x")[0], 400)
        self.assertEqual(self.post("/api/meetings/live", {"level": "project", "file": "2026-11-20-lab.md", "kind": "join"})[0], 400)

    # ── live ──

    def test_live_events_go_into_the_persons_own_file_and_merge(self) -> None:
        self.assertEqual(self.live(kind="join")[0], 200)
        status, note = self.live(kind="note", text="ICA looks <b>clean</b>")
        self.assertEqual(status, 200, note)
        self.assertEqual((note["sync"], note["event"]["id"]), ("live", "ana:2"))
        self.live(kind="action", text="Order caps -> @ben")
        self.live(kind="present", on=True)
        self.live(kind="goto", item="t17")
        # ben's own file arrives from the remote (written here by hand, as his clone would push it)
        ben = self.world["hive"] / "app" / "live" / "2026-11-28-lab" / "ben.jsonl"
        fx.write(ben, json.dumps({"v": 1, "at": "2026-11-28T09:59:00Z", "kind": "join"}) + "\n"
                 + json.dumps({"v": 1, "at": "2026-11-28T09:59:30Z", "kind": "decision", "text": "Average reference"}) + "\n")
        status, state = self.get(f"/api/meetings/live?level={HIVE}&file={LAB}")
        self.assertEqual(status, 200, state)
        self.assertEqual(state["here"], ["ana", "ben"])
        self.assertEqual((state["presenter"], state["position"]["item"]), ("ana", "t17"))
        self.assertEqual([d["text"] for d in state["decisions"]], ["Average reference"])
        self.assertEqual(state["notes"][0]["text"], "ICA looks <b>clean</b>")
        self.assertTrue(state["consent"]["live"])
        rel = "app/live/2026-11-28-lab/ana.jsonl"
        log = fx.git(self.world["hive"], "log", "-1", "--format=%B", "--", rel)
        self.assertIn("Neuroflow-Live: live", log)
        self.app.engine.flush(HIVE, force=True)
        self.assertIn(rel, fx.git(self.world["hive_bare"], "ls-tree", "-r", "--name-only", "main"), "live events leave")
        _, raw, _ = self.client.raw("GET", f"/api/meetings/live?level={HIVE}&file={LAB}")
        self.assertNotIn(b"<b>", raw, "no markup in any answer")
        events = [e for e in self.app.hub.since(0) if e.get("type") == "meeting" and e.get("live") == "2026-11-28-lab"]
        self.assertTrue(events, "an SSE meeting event names the live meeting")

    def test_without_the_persons_live_yes_events_wait_for_a_confirmed_push(self) -> None:
        user = self.home / ".neuroflow" / "user.yaml"
        user.write_text(user.read_text(encoding="utf-8").replace("app_live: [example-lab/hive]\n", ""), encoding="utf-8")
        status, note = self.live(kind="note", text="hello")
        self.assertEqual((status, note["sync"], note["needs_push"]), (200, "pending", True))

    def test_the_teams_old_live_switch_is_not_read(self) -> None:
        fx.write(self.world["hive"] / "app" / "app.json", json.dumps({"live": "off"}) + "\n")
        status, note = self.live(kind="note", text="hello")
        self.assertEqual((status, note["sync"]), (200, "live"), "the person's app_live alone sends it")

    def test_a_closed_meeting_takes_no_live_events(self) -> None:
        path = self.world["hive"] / "meetings" / LAB
        path.write_text(LAB_TEXT.replace("level: hive", "level: hive\nclosed: 2026-11-28"), encoding="utf-8")
        self.assertEqual(self.live(kind="join")[0], 409)

    # ── tasks from an item ──

    def test_a_task_from_a_meeting_item_goes_through_tasks_py_and_waits_for_a_push(self) -> None:
        self.live(kind="join")
        status, made = self.post("/api/meetings/task", {"level": HIVE, "file": LAB, "item": "ana:1",
                                                        "task_level": HIVE, "title": "Order caps", "owner": "ben",
                                                        "meeting_item": "update", "meeting_note": "two medium"})
        self.assertEqual(status, 200, made)
        self.assertEqual((made["sync"], made["needs_push"], made["ref"]), ("pending", True, "hive:order-caps"))
        text = (self.world["hive"] / "tasks" / "inbox" / "order-caps.md").read_text(encoding="utf-8")
        for line in ("owner: ben", "meeting_item: update", 'meeting_note: "two medium"', 'project: "oddball-eeg"'):
            self.assertIn(line, text)
        self.assertIn('From meeting "Lab meeting" (2026-11-28).', text)
        state = self.get(f"/api/meetings/live?level={HIVE}&file={LAB}")[1]
        self.assertEqual(state["tasks"], {"ana:1": "hive:order-caps"})
        bad = self.post("/api/meetings/task", {"level": HIVE, "file": LAB, "title": "x", "meeting_item": "maybe"})
        self.assertEqual(bad[0], 409)

    def test_a_tension_talked_through_ends_in_several_tasks(self) -> None:
        self.live(kind="join")
        status, said = self.live(kind="tension", text="Nobody owns the cap inventory")
        self.assertEqual(status, 200, said)
        tid = said["tension"]["id"]
        tensions = (self.world["hive"] / "meetings" / "tensions.md").read_text(encoding="utf-8")
        today = self.app.data.today().isoformat()
        # for this meeting, so not tagged with the project the window happens to be in (#310)
        self.assertIn(f"- [ ] Nobody owns the cap inventory — @ana {today} [meeting:2026-11-28-lab]", tensions)
        self.assertIn("[meeting:2026-11-28-lab]", tensions, "a live tension is for this meeting (#287)")
        state = self.get(f"/api/meetings/live?level={HIVE}&file={LAB}")[1]
        self.assertEqual(state["tensions"], [], "no live tension list beside tensions.md (#286)")
        stops = self.get(f"/api/meetings/detail?level={HIVE}&file={LAB}")[1]["stops"]
        self.assertIn(tid, [s["id"] for s in stops if s["kind"] == "tension"])
        refs = []
        for title, owner in (("Count the caps", "ben"), ("Order caps when under ten", "ana")):
            status, made = self.post("/api/meetings/task", {
                "level": HIVE, "file": LAB, "item": tid, "task_level": "project", "title": title, "owner": owner,
                "meeting_note": "from the tension: Nobody owns the cap inventory"})
            self.assertEqual(status, 200, made)
            refs.append(made["ref"])
        self.assertEqual(refs, ["hive:count-the-caps", "hive:order-caps-when-under-ten"],
                         "a hive meeting's tasks go to the hive whatever board was asked for (#289)")
        self.assertFalse((self.world["project"] / ".neuroflow" / "tasks" / "inbox" / "count-the-caps.md").exists())
        text = (self.world["hive"] / "tasks" / "inbox" / "count-the-caps.md").read_text(encoding="utf-8")
        self.assertIn('meeting_note: "from the tension: Nobody owns the cap inventory"', text)
        self.assertNotIn("meeting_item:", text, "an outcome of a tension is not another tension")
        self.live(kind="decision", text="Ben keeps the list", of=tid)
        state = self.get(f"/api/meetings/live?level={HIVE}&file={LAB}")[1]
        self.assertEqual(state["outcomes"][tid]["tasks"], refs, "every task made from the tension, under it (#288)")
        self.assertEqual([d["text"] for d in state["outcomes"][tid]["decisions"]], ["Ben keeps the list"])
        self.assertEqual({r: (i["owner"], i["column"]) for r, i in state["task_info"].items()},
                         {refs[0]: ("ben", "inbox"), refs[1]: ("ana", "inbox")})
        self.app.engine.flush(HIVE, force=True)
        status, dry = self.post("/api/meetings/close", {"level": HIVE, "file": LAB})
        listed = {t["id"]: t for t in dry["tensions"]}
        self.assertEqual(listed[tid]["tasks"], refs)
        self.assertEqual(self.post("/api/meetings/close", {"level": HIVE, "file": LAB, "write": True,
                                                           "tensions": [{"id": tid, "outcome": "maybe"}]})[0], 400)
        mastoid = next(t["id"] for t in dry["tensions"] if t["text"].startswith("Average"))
        self.assertEqual(self.post("/api/meetings/close", {"level": HIVE, "file": LAB, "write": True,
                                                           "tensions": [{"id": mastoid, "outcome": "decision"}]})[0],
                         400, "a decision needs its words")
        status, done = self.post("/api/meetings/close", {
            "level": HIVE, "file": LAB, "write": True,
            "tensions": [{"id": tid, "outcome": "tasks"}, {"id": mastoid, "outcome": "open"}]})
        self.assertEqual(status, 200, done)
        text = (self.world["hive"] / "meetings" / LAB).read_text(encoding="utf-8")
        self.assertIn(f"- Nobody owns the cap inventory — @ana → tasks: {refs[0]}, {refs[1]}", text)
        self.assertIn(refs[1], text.split("---")[1], "the tasks made live are linked to the meeting")
        tensions = (self.world["hive"] / "meetings" / "tensions.md").read_text(encoding="utf-8")
        self.assertIn(f"- [x] Nobody owns the cap inventory — @ana {today} [meeting:2026-11-28-lab]"
                      f" → tasks: {refs[0]}, {refs[1]} (2026-11-28)", tensions)
        self.assertIn("- [ ] Average or mastoid reference? — @ana 2026-11-27", tensions,
                      "left open: it goes on to the next meeting")
        self.assertIn("meetings/tensions.md", {r["level"]: r for r in self.get("/api/sync")[1]["repos"]}[HIVE]["pending"])
        journal = self.get(f"/api/meetings/detail?level={HIVE}&file=2026-12-12-journal.md")[1]
        self.assertEqual([s["text"] for s in journal["stops"] if s["kind"] == "tension"],
                         ["Average or mastoid reference?"], "the open tension is the next meeting's now")

    # ── close ──

    def test_close_merges_the_live_events_writes_tasks_and_never_pushes(self) -> None:
        self.live(kind="join")
        self.live(kind="note", text="Ben books the room")
        self.live(kind="decision", text="Use the average reference")
        status, action = self.live(kind="action", text="Write the methods -> @ana")
        self.assertEqual(action["task"]["ref"], "hive:write-the-methods", "an action with an owner is a task at once (#285)")
        status, ownerless = self.live(kind="action", text="Somebody tidies the lab")
        self.assertEqual(ownerless["task"]["ref"], "hive:somebody-tidies-the-lab",
                         "an action without an owner is a task at once too, in the hive inbox (#312)")
        self.app.engine.flush(HIVE, force=True)
        status, dry = self.post("/api/meetings/close", {"level": HIVE, "file": LAB})
        self.assertEqual(status, 200, dry)
        self.assertFalse(dry["written"])
        self.assertEqual(dry["merge"], {"notes": 1, "updates": 0, "minutes": 0, "decisions": 1, "actions": 2, "tensions": 0})
        self.assertEqual(sorted((i["title"], i["level"], i["column"]) for i in dry["plan"]["items"]),
                         [("Book the EEG room", "hive", "inbox")],
                         "the actions that are tasks already are not planned twice")
        self.assertEqual({r["slug"] for r in dry["plan"]["reported"]}, {"rerun-ica", "write-intro", "shared-pipeline"})
        self.assertNotIn("Use the average", (self.world["hive"] / "meetings" / LAB).read_text(encoding="utf-8"),
                         "a dry run writes nothing")
        before = fx.git(self.world["hive_bare"], "rev-parse", "main")
        status, done = self.post("/api/meetings/close", {"level": HIVE, "file": LAB, "write": True,
                                                         "done": ["hive:rerun-ica"], "back": ["hive:shared-pipeline"],
                                                         "decisions": True})
        self.assertEqual(status, 200, done)
        self.assertTrue(done["written"])
        text = (self.world["hive"] / "meetings" / LAB).read_text(encoding="utf-8")
        self.assertIn("- Use the average reference", text)
        self.assertIn("Ben books the room — @ana", text)
        self.assertIn("closed: 2026-", text)
        self.assertTrue((self.world["hive"] / "tasks" / "inbox" / "write-the-methods.md").is_file())
        self.assertTrue((self.world["hive"] / "tasks" / "done" / "rerun-ica.md").is_file())
        self.assertTrue((self.world["hive"] / "tasks" / "active" / "shared-pipeline.md").is_file())
        moves = {m["ref"]: m for m in done["moves"]}
        self.assertEqual(moves["hive:rerun-ica"]["sync"], "live", "the person's own task moves live")
        self.assertEqual(moves["hive:shared-pipeline"]["sync"], "pending", "another person's task waits")
        self.assertIn(HIVE, done["push"])
        reasoning = self.world["project"] / ".neuroflow" / "reasoning" / "general.jsonl"
        rows = [json.loads(line) for line in reasoning.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(rows[0]["statement"], "Use the average reference")
        self.assertTrue(rows[0]["source"].startswith("command:meeting | "))
        self.assertEqual(fx.git(self.world["hive_bare"], "rev-parse", "main"), before, "closing pushed nothing")
        pending = {r["level"]: r for r in self.get("/api/sync")[1]["repos"]}[HIVE]["pending"]
        self.assertIn(f"meetings/{LAB}", pending)
        self.assertIn("tasks/inbox/write-the-methods.md", pending)
        self.assertEqual(self.post("/api/push", {"level": HIVE, "files": pending})[0], 400, "no confirm, no push")
        status, pushed = self.post("/api/push", {"level": HIVE, "confirm": True, "files": pending})
        self.assertEqual(status, 200, pushed)
        self.assertIn(f"meetings/{LAB}", fx.git(self.world["hive_bare"], "ls-tree", "-r", "--name-only", "main"))
        # closing again changes nothing and logs no decision twice
        again = self.post("/api/meetings/close", {"level": HIVE, "file": LAB, "write": True, "decisions": True})[1]
        self.assertEqual(again["logged"], 0)
        self.assertEqual(text.count("Use the average reference"),
                         (self.world["hive"] / "meetings" / LAB).read_text(encoding="utf-8").count("Use the average reference"))

    def test_a_project_meeting_closes_locally(self) -> None:
        status, done = self.post("/api/meetings/close", {"level": "project", "file": "2026-11-20-lab.md", "write": True})
        self.assertEqual(status, 200, done)
        self.assertTrue(done["written"])
        self.assertEqual(done["push"], [])
        self.assertTrue((self.world["project"] / ".neuroflow" / "tasks" / "ready" / "re-run-ica.md").is_file(),
                        "an item with an owner was triaged at the meeting: ready (#282)")
        self.assertNotIn(str(self.world["project"]), json.dumps(done), "no folder path in the answer")

    # ── presence ──

    def test_presence_is_the_newest_per_person_with_no_history(self) -> None:
        self.assertFalse(self.get("/api/presence")[1]["opt_in"], "opt-in: off until the person says so")
        user = self.home / ".neuroflow" / "user.yaml"
        user.write_text(user.read_text(encoding="utf-8") + "app_presence: on\n", encoding="utf-8")
        self.clock[0] = time.time()  # before publishing: a presence is fresh against the same clock it was stamped with
        self.assertTrue(self.app.engine.publish_presence(HIVE, "online"))
        self.app.engine.read_presence(HIVE)
        self.app.hub.publish({"type": "presence", "level": HIVE, "handle": "ben", "status": "away",
                              "at": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")})
        self.app.hub.publish({"type": "presence", "level": HIVE, "handle": "ben", "status": "online",
                              "at": "2001-01-01T00:00:00Z"})
        status, data = self.get("/api/presence")
        self.assertEqual(status, 200, data)
        people = {p["handle"]: p for p in data["people"]}
        self.assertEqual(people["ana"]["state"], "online")
        self.assertEqual(people["ben"]["state"], "away", "the newest wins")
        self.assertTrue(data["opt_in"])
        log = fx.git(self.world["hive_bare"], "rev-list", "refs/presence/ana").split()
        self.assertEqual(len(log), 1, "one commit, replaced each time")
        self.assertEqual(set(people["ana"]), {"level", "handle", "state", "at"}, "no counts, no history")
        self.assertEqual(self.get("/api/presence?level=hive:nope")[0], 404)

    # ── recurring series ──

    def define_monday(self, level: str = HIVE, **extra):
        return self.post("/api/meetings/series", {
            "level": level, "name": "Monday meeting", "weekday": "mon", "time": "10:00", "interval": 1, "duration": 60,
            "location": "Room 301", "starts": "2026-11-28",
            "agenda_template": "## Round of updates\n\n## Programme\n- Paper of the week\n\n## Action Items", **extra})

    def date(self, action: str, day: str, level: str = HIVE, **extra):
        return self.post("/api/meetings/occurrence", {"level": level, "series": "monday-meeting", "date": day,
                                                      "action": action, **extra})

    def monday_rows(self, client=None) -> dict:
        data = (client or self.client).get("/api/meetings/all")[1]
        return {m["occurrence"]: m for m in data["meetings"] if m["series"] == "monday-meeting"}

    def pending(self) -> list[str]:
        return {r["level"]: r for r in self.get("/api/sync")[1]["repos"]}[HIVE]["pending"]

    def test_a_defined_series_shows_its_dates_on_its_own(self) -> None:
        status, made = self.define_monday()
        self.assertEqual(status, 200, made)
        self.assertEqual((made["created"], made["written"], made["sync"], made["needs_push"]),
                         (True, ["meetings/config.json"], "pending", True))
        self.assertIn("meetings/config.json", self.pending(), "a hive change waits for a confirmed push")
        status, data = self.get("/api/meetings/all")
        self.assertEqual(status, 200, data)
        rows = [m for m in data["meetings"] if m["series"] == "monday-meeting"]
        self.assertEqual([m["occurrence"] for m in rows],
                         ["2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28", "2027-01-04",
                          "2027-01-11", "2027-01-18", "2027-01-25"], "every Monday from the first one, 60 days ahead")
        first = rows[0]
        self.assertEqual((first["file"], first["state"], first["start"], first["location"], first["title"], first["level"]),
                         (None, "upcoming", "2026-11-30T10:00", "Room 301", "Monday meeting", HIVE))
        self.assertEqual(first["starts_in"], 2 * 86400 + 300)
        self.assertEqual((first["cancelled"], first["reason"], first["minutes"]), (False, None, 60))
        self.assertEqual(data["next"]["file"], LAB, "the lab meeting comes first")
        lab = next(m for m in data["meetings"] if m["file"] == LAB)
        self.assertEqual((lab["series"], lab["occurrence"], lab["cancelled"]), (None, None, False))
        coming = [m["start"] for m in data["meetings"][2:] if m["state"] == "upcoming"]
        self.assertEqual(coming, sorted(coming), "the coming dates soonest first")
        series = data["series"][0]
        self.assertEqual((series["slug"], series["level"], series["schedule"]["weekday"], series["schedule"]["time"]),
                         ("monday-meeting", HIVE, "mon", "10:00"))
        self.assertIn("## Programme", series["agenda_template"])
        config = json.loads((self.world["hive"] / "meetings" / "config.json").read_text(encoding="utf-8"))
        self.assertEqual(config["recurring"][0]["level"], "hive")
        again = self.define_monday(slug="monday-meeting", time="09:30")[1]
        self.assertFalse(again["created"])
        self.assertEqual(self.monday_rows()["2026-11-30"]["start"], "2026-11-30T09:30")

    def test_one_date_is_cancelled_restored_moved_and_given_another_room(self) -> None:
        self.define_monday()
        status, done = self.date("cancel", "2026-12-07", reason="Lab retreat")
        self.assertEqual(status, 200, done)
        self.assertEqual((done["written"], done["sync"]), (["meetings/series/monday-meeting/2026-12-07.json"], "pending"))
        row = self.monday_rows()["2026-12-07"]
        self.assertEqual((row["state"], row["cancelled"], row["reason"], row["starts_in"]), ("cancelled", True, "Lab retreat", None))
        self.assertEqual(self.monday_rows()["2026-12-14"]["state"], "upcoming", "one date only")
        self.assertEqual(self.date("restore", "2026-12-07")[0], 200)
        self.assertEqual(self.monday_rows()["2026-12-07"]["state"], "upcoming")
        status, done = self.date("set", "2026-12-14", location="Room 2.14", time="11:30")
        self.assertEqual(status, 200, done)
        rows = self.monday_rows()
        self.assertEqual((rows["2026-12-14"]["location"], rows["2026-12-14"]["start"]), ("Room 2.14", "2026-12-14T11:30"))
        self.assertEqual((rows["2026-12-21"]["location"], rows["2026-12-21"]["start"]), ("Room 301", "2026-12-21T10:00"))
        self.assertEqual(self.date("cancel", "2026-12-08")[0], 409, "not one of its dates")
        self.assertEqual(self.post("/api/meetings/occurrence", {"level": HIVE, "series": "nope", "date": "2026-12-07",
                                                                "action": "cancel"})[0], 404)
        self.assertEqual(self.date("explode", "2026-12-07")[0], 400)
        self.assertEqual(self.date("set", "2026-12-07", time="25:00")[0], 400)
        self.assertEqual(self.date("cancel", "2026-12-07", reason=5)[0], 400)
        self.assertEqual(self.date("cancel", "2026-12-07", reason="two\nlines")[0], 400)
        self.assertEqual(self.date("cancel", "../../x")[0], 400)
        self.assertEqual(self.post("/api/meetings/series", {"level": HIVE, "name": "x", "weekday": "someday", "time": "10:00"})[0], 400)
        self.assertEqual(self.post("/api/meetings/series", {"level": "hive:nope", "name": "x"})[0], 404)

    def test_opening_a_date_writes_the_meeting_with_the_series_programme(self) -> None:
        self.define_monday()
        self.date("set", "2026-11-30", location="Room 2.14")
        status, opened = self.date("open", "2026-11-30")
        self.assertEqual(status, 200, opened)
        self.assertEqual((opened["created"], opened["file"], opened["sync"]), (True, "2026-11-30-monday-meeting.md", "pending"))
        path = self.world["hive"] / "meetings" / "2026-11-30-monday-meeting.md"
        text = path.read_text(encoding="utf-8")
        for line in ("title: Monday meeting", "date: 2026-11-30T10:00:00", "location: Room 2.14", "level: hive",
                     "template: monday-meeting", "### Programme", "- Paper of the week", "## Action Items"):
            self.assertIn(line, text)
        again = self.date("open", "2026-11-30")[1]
        self.assertEqual((again["created"], again["written"], again["file"]), (False, [], "2026-11-30-monday-meeting.md"))
        data = self.get("/api/meetings/all")[1]
        same_day = [m for m in data["meetings"] if (m["start"] or "").startswith("2026-11-30")]
        self.assertEqual(len(same_day), 1, "the file is that date's row")
        self.assertEqual((same_day[0]["file"], same_day[0]["series"], same_day[0]["occurrence"]),
                         ("2026-11-30-monday-meeting.md", "monday-meeting", "2026-11-30"))
        status, detail = self.get(f"/api/meetings/detail?level={HIVE}&file=2026-11-30-monday-meeting.md")
        self.assertEqual(status, 200, detail)
        self.assertEqual((detail["series"], detail["occurrence"], detail["location"], detail["cancelled"]),
                         ("monday-meeting", "2026-11-30", "Room 2.14", False))
        blocks = {b["heading"]: [x["text"] for x in b["lines"]] for b in detail["agenda"]}
        self.assertEqual(blocks.get("Programme"), ["Paper of the week"])
        self.assertIn("Round of updates", blocks)
        # the room changed from the meeting itself reaches the file
        self.assertEqual(self.date("set", "2026-11-30", location="Room 9")[0], 200)
        self.assertIn("location: Room 9", path.read_text(encoding="utf-8"))
        self.assertEqual(self.get(f"/api/meetings/detail?level={HIVE}&file=2026-11-30-monday-meeting.md")[1]["location"], "Room 9")
        status, done = self.date("cancel", "2026-11-30", reason="Half the lab is ill")
        self.assertIn("meetings/2026-11-30-monday-meeting.md", done["written"])
        detail = self.get(f"/api/meetings/detail?level={HIVE}&file=2026-11-30-monday-meeting.md")[1]
        self.assertEqual((detail["cancelled"], detail["reason"]), (True, "Half the lab is ill"))
        self.assertEqual(self.monday_rows()["2026-11-30"]["state"], "cancelled")
        self.assertEqual(self.date("open", "2026-12-07")[0], 200)
        self.date("cancel", "2026-12-14")
        self.assertEqual(self.date("open", "2026-12-14")[0], 409, "a cancelled date is not opened")

    def test_series_writes_follow_the_sync_rules(self) -> None:
        self.define_monday()
        pending = self.pending()
        self.assertEqual(self.post("/api/push", {"level": HIVE, "files": pending})[0], 400, "no confirm, no push")
        self.assertEqual(self.post("/api/push", {"level": HIVE, "confirm": True, "files": pending})[0], 200)
        self.assertIn("meetings/config.json", fx.git(self.world["hive_bare"], "ls-tree", "-r", "--name-only", "main"))
        # everything live: the person's own yes
        user = self.home / ".neuroflow" / "user.yaml"
        user.write_text(user.read_text(encoding="utf-8") + "app_live_all: [example-lab/hive]\n", encoding="utf-8")
        status, done = self.date("cancel", "2026-12-07", reason="Lab retreat")
        self.assertEqual((status, done["sync"], done["needs_push"]), (200, "live", False))
        self.app.engine.flush(HIVE, force=True)
        self.assertIn("meetings/series/monday-meeting/2026-12-07.json",
                      fx.git(self.world["hive_bare"], "ls-tree", "-r", "--name-only", "main"))
        # a project's series stays in its working tree
        status, made = self.define_monday("project")
        self.assertEqual((status, made["sync"], made["needs_push"]), (200, "local", False))
        self.assertTrue((self.world["project"] / ".neuroflow" / "meetings" / "config.json").is_file())
        self.assertNotIn(str(self.world["project"]), json.dumps(made), "no folder path in the answer")

    def test_a_shared_screen_shows_no_flowie_series_and_changes_no_date(self) -> None:
        self.define_monday()
        self.define_monday("flowie", name="My Monday", slug="my-monday")
        own = self.get("/api/meetings/all")[1]
        self.assertIn("my-monday", {m["series"] for m in own["meetings"]})
        self.assertTrue(all(m["private"] for m in own["meetings"] if m["series"] == "my-monday"))
        screen = fx.Client(self.app.port, self.app.token, app_server.register_context(self.home, self.world["project"], True))
        data = screen.get("/api/meetings/all")[1]
        self.assertNotIn("my-monday", {m["series"] for m in data["meetings"]})
        self.assertEqual([s["slug"] for s in data["series"]], ["monday-meeting"])
        body = {"level": HIVE, "series": "monday-meeting", "date": "2026-12-07"}
        self.assertEqual(screen.post("/api/meetings/occurrence", {**body, "action": "cancel"})[0], 403)
        self.assertEqual(screen.post("/api/meetings/series", {"level": HIVE, "name": "x", "weekday": "mon", "time": "10:00"})[0], 403)
        self.assertEqual(screen.post("/api/meetings/occurrence", {**body, "level": "flowie", "action": "open"})[0], 403)
        self.assertEqual(screen.post("/api/meetings/occurrence", {**body, "action": "open"})[0], 200, "the room opens its meeting")

    def test_a_running_meeting_makes_its_hive_checked_every_two_seconds(self) -> None:
        self.assertEqual(self.app.meeting_pace(), {HIVE}, "the lab meeting starts in five minutes")
        self.assertEqual(self.app.engine.fast, {HIVE})
        self.clock[0] = datetime(2026, 11, 29, 12, 0).timestamp()
        self.assertEqual(self.app.meeting_pace(), set(), "nothing runs on Sunday noon")
        self.define_monday()
        self.clock[0] = datetime(2026, 11, 30, 10, 20).timestamp()
        self.assertEqual(self.app.meeting_pace(), {HIVE}, "a series' date runs without a file")
        self.date("cancel", "2026-11-30")
        self.assertEqual(self.app.meeting_pace(), set(), "a cancelled date does not run")

    def test_a_pulled_change_to_a_meeting_emits_a_meeting_event(self) -> None:
        ben = fx.add_clone(self.base, self.world["hive_bare"], self.base / "ben" / "hive", None, "Ben")
        path = ben / "meetings" / LAB
        path.write_text(path.read_text(encoding="utf-8").replace(
            "- Average or mastoid reference? — @ana\n", "- Average or mastoid reference? — @ana\n- Who books the room? — @ben\n"),
            encoding="utf-8")
        fx.git(ben, "commit", "-q", "-am", "a tension")
        fx.git(ben, "push", "-q", "origin", "main")
        self.app.poll()
        self.assertEqual(self.app.engine.check(HIVE), "synced", "pulled")
        self.app.poll()
        events = [e for e in self.app.hub.since(0) if e.get("type") == "meeting" and e.get("level") == HIVE]
        self.assertTrue(any(f"meetings/{LAB}" in e.get("changed", []) for e in events), events)
        detail = self.get(f"/api/meetings/detail?level={HIVE}&file={LAB}")[1]
        self.assertIn("Who books the room? — @ben", [s["text"] for s in detail["stops"]])


if __name__ == "__main__":
    unittest.main()


class CloseTextTest(unittest.TestCase):
    """#313: what the close writes into the meeting file from a recorded meeting."""

    AGENDA = ["### Updates", "", "**@ana**", "- Preprint out", "", "**Ben Example**", "- Poster done", "",
              "### Tensions", "", "- Room booking"]

    def test_an_update_goes_under_its_persons_block_or_a_new_one(self) -> None:
        said = [{"text": "Fish videos labelled", "owner": "ana"}, {"text": "Grant sent", "owner": "ben"},
                {"text": "Dataset arrived", "who": "Marcelo"}, {"text": "Preprint out", "owner": "ana"},
                {"text": "Somebody's news"}]
        out = area.update_blocks(list(self.AGENDA), [{**u, "by": "stan", "at": f"2026-12-03T09:0{i}:00Z"} for i, u in enumerate(said)],
                                 names={"ben": "Ben Example"})
        text = "\n".join(out)
        self.assertIn("**@ana**\n- Preprint out\n- Fish videos labelled", text)
        self.assertIn("**Ben Example**\n- Poster done\n- Grant sent", text, "a block named by the roster's name is theirs")
        self.assertIn("**Marcelo**\n- Dataset arrived", text)
        self.assertEqual(text.count("Preprint out"), 1, "a line already there is not added again")
        self.assertIn("### Updates\n\n- Somebody's news — @stan\n\n**@ana**", text, "nobody's update before the blocks, in none")
        self.assertLess(text.index("**Marcelo**"), text.index("### Tensions"), "inside the Updates round")

    def test_the_minutes_name_each_stop_and_keep_its_lines(self) -> None:
        out = area.minutes_lines([{"stop": "r3", "summary": ["Booked to the end of the year", "Book again in January"]},
                                  {"stop": "t-00000001", "summary": ["Information only"]}],
                                 {"r3": "Tensions", "t-00000001": "Room booking"})
        self.assertEqual(out, ["**Tensions**", "- Booked to the end of the year", "- Book again in January", "",
                               "**Room booking**", "- Information only"])

    def test_the_people_heard_fill_an_empty_attendee_list(self) -> None:
        lines = ["---", "title: Lab", "attendees: []", "level: hive", "---", "", "## Agenda"]
        heard = [{"who": "ana"}, {"who": "Marcelo"}, {"who": "@ANA"}]
        out = area.with_attendees(lines, heard, {"ana": "Ana Example"})
        self.assertEqual(out[2:7], ["attendees:", '  - name: "Ana Example"', "    handle: ana", '  - name: "Marcelo"', "level: hive"])
        written = ["---", "attendees:", "  - name: Ben", "---"]
        self.assertEqual(area.with_attendees(written, heard, {}), written, "a list someone wrote stays")
