"""Tests for skills/phase-app/scripts/app_area_team.py, the app's Team area: the lounge (append-only per person,
through the sync engine), the git-log feed, the lab pulse, the weekly review, health updates and named milestones,
saved views and the invite text. A real server on an ephemeral port, a temp home with local bare repositories;
never the real ~/.neuroflow, never a real remote, never a real claude."""

from __future__ import annotations

import importlib.util
import json
import shutil
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("app_fixtures", HERE / "app_fixtures.py")
fx = importlib.util.module_from_spec(_spec)
sys.modules["app_fixtures"] = fx
_spec.loader.exec_module(fx)

app_server = fx.load("app_server")
team = fx.load("app_area_team")

HIVE = "hive:example-lab-hive"


def no_claude(argv, cwd, on_line, stop):
    raise AssertionError("the Team area never runs claude")


def month() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m")


def today() -> str:
    return datetime.now().astimezone().date().isoformat()


class World:
    """A started app over a fresh world; `live` gives the person's and the team's live-sync consent."""

    def __init__(self, live: bool = False, handle: str = "ana") -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.base = Path(self._tmp.name)
        self.world = fx.make_world(self.base, handle=handle, live=live)
        self.home = self.world["home"]
        self.hive = self.world["hive"]
        project = self.world["project"]
        fx.git(project, "init", "-q", "-b", "main")
        fx.configure(project, "Ana Example")
        fx.git(project, "add", "-A")
        fx.git(project, "commit", "-q", "-m", "Add the ERP pipeline")
        self.app = app_server.App(self.home, root=project, runner=no_claude, agent=None, sync=False, sig_ttl=0.0)
        self.app.start(port=0)
        self.client = fx.Client(self.app.port, self.app.token, self.app.default_ctx.id)

    def close(self) -> None:
        self.app.close()
        self._tmp.cleanup()


@unittest.skipUnless(shutil.which("git"), "needs git")
class TeamTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.w = World()
        cls.client = cls.w.client
        cls.app = cls.w.app
        cls.hive = cls.w.hive

    @classmethod
    def tearDownClass(cls) -> None:
        cls.w.close()

    def get(self, path, **kw):
        return self.client.get(path, **kw)

    def post(self, path, obj, **kw):
        return self.client.post(path, obj, **kw)

    # ── the lounge ──

    def test_the_lounge_lists_the_default_room_and_who_to_mention(self) -> None:
        status, body = self.get(f"/api/lounge?level={HIVE}")
        self.assertEqual(status, 200, body)
        self.assertEqual(body["rooms"][0]["room"], "general")
        self.assertIn("ben", body["people"])
        self.assertIn("ana", body["people"])
        self.assertEqual(body["handle"], "ana")
        status, body = self.get("/api/lounge")
        self.assertEqual((status, body["level"]), (200, HIVE), "without a level: the context's hive")

    def test_a_message_is_appended_to_the_persons_own_file_and_announced(self) -> None:
        status, body = self.post("/api/lounge/analysis", {"level": HIVE, "text": "Filters are in. @ben can you check?"})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["message"]["by"], "ana")
        self.assertEqual(body["message"]["mentions"], ["ben"])
        self.assertEqual((body["sync"], body["needs_push"]), ("pending", True), "no live consent: it waits for a push")
        path = self.hive / "app" / "lounge" / "analysis" / month() / "ana.jsonl"
        lines = path.read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(lines), 1)
        self.assertEqual(json.loads(lines[0])["text"], "Filters are in. @ben can you check?")
        self.assertNotIn("by", json.loads(lines[0]), "the file is the author: a line never names one")
        self.post("/api/lounge/analysis", {"level": HIVE, "text": "Second line"})
        self.assertEqual(len(path.read_text(encoding="utf-8").splitlines()), 2, "appended, never rewritten")
        status, room = self.get(f"/api/lounge/analysis?level={HIVE}")
        self.assertEqual([m["text"] for m in room["messages"]], ["Filters are in. @ben can you check?", "Second line"])
        chats = [e for e in self.app.hub.since(0) if e["type"] == "chat" and e.get("room") == "analysis"]
        self.assertTrue(chats, "the write is announced on the event stream at once")
        self.assertEqual(chats[0]["by"], "ana")
        self.assertEqual(chats[0]["lines"][0]["text"], "Filters are in. @ben can you check?")

    def test_another_persons_lines_are_theirs_whatever_a_line_claims(self) -> None:
        fx.write(self.hive / "app" / "lounge" / "methods" / month() / "ben.jsonl",
                 json.dumps({"id": "m-000000000001", "at": "2026-11-20T09:00:00Z", "text": "Hi @ana", "by": "ana"}) + "\n"
                 + "not json\n"
                 + json.dumps({"id": "m-000000000002", "at": "2026-11-20T09:01:00Z", "text": "<b>bold</b>"}) + "\n")
        fx.write(self.hive / "app" / "lounge" / "methods" / month() / "..evil.jsonl", json.dumps({"text": "x"}) + "\n")
        status, headers, raw = self.client.raw("GET", f"/api/lounge/methods?level={HIVE}")
        self.assertEqual(status, 200)
        self.assertNotIn(b"<b>", raw, "no markup in a response body")
        room = json.loads(raw)
        self.assertEqual([m["by"] for m in room["messages"]], ["ben", "ben"])
        self.assertEqual(room["messages"][0]["mentions"], ["ana"])
        self.assertEqual(room["messages"][1]["text"], "<b>bold</b>", "text arrives as text; the page never renders it")

    def test_bad_rooms_levels_and_texts_are_refused(self) -> None:
        for path in ("/api/lounge/..%2f..%2fx", "/api/lounge/Bad", "/api/lounge/a/b", "/api/lounge/" + "x" * 41):
            self.assertEqual(self.get(f"{path}?level={HIVE}")[0], 404, path)
        self.assertEqual(self.post("/api/lounge/general", {"level": HIVE, "text": "   "})[0], 400)
        self.assertEqual(self.post("/api/lounge/general", {"level": HIVE, "text": "x" * 4001})[0], 400)
        self.assertEqual(self.post("/api/lounge/general", {"level": HIVE, "text": 5})[0], 400)
        self.assertEqual(self.post("/api/lounge/general", {"level": "flowie", "text": "hi"})[0], 400)
        self.assertEqual(self.post("/api/lounge/general", {"level": "hive:../../x", "text": "hi"})[0], 404)
        self.assertEqual(self.post("/api/lounge/general", {"level": HIVE, "text": "hi", "reply_to": "../x"})[0], 400)
        self.assertEqual(self.get(f"/api/lounge/general?level={HIVE}&months=99")[0], 400)
        self.assertEqual(self.post("/api/lounge/general?screen=1", {"level": HIVE, "text": "hi"})[0], 403)
        self.assertEqual(self.post("/api/lounge/general", {"level": HIVE, "text": "hi"}, origin="http://evil.example")[0], 403)

    def test_control_characters_are_dropped(self) -> None:
        status, body = self.post("/api/lounge/clean", {"level": HIVE, "text": "a\x00b\x1bc\n\n\n\n\nd"})
        self.assertEqual(status, 200)
        self.assertEqual(body["message"]["text"], "abc\n\n\nd")

    # ── feed and pulse ──

    def test_the_feed_reads_git_log_of_the_hive_and_the_project_and_writes_nothing(self) -> None:
        before = fx.git(self.hive, "status", "--porcelain")
        status, body = self.get("/api/team/feed")
        self.assertEqual(status, 200, body)
        subjects = {e["subject"] for e in body["entries"]}
        self.assertIn("Add the ERP pipeline", subjects)
        self.assertIn("init", subjects)
        names = {s["name"] for s in body["sources"]}
        self.assertEqual(names, {"Oddball EEG", "Example Lab"}, "never the flowie")
        self.assertNotIn(str(self.w.world["project"]), json.dumps(body), "no folder path leaves")
        self.assertEqual(fx.git(self.hive, "status", "--porcelain"), before, "GET never writes")

    def test_the_feed_leaves_chat_out_and_the_pulse_counts_the_team_not_people(self) -> None:
        fx.write(self.hive / "app" / "lounge" / "general" / month() / "ana.jsonl", '{"text":"x"}\n')
        fx.git(self.hive, "add", "-A")
        fx.git(self.hive, "commit", "-q", "-m", "app: chat app/lounge/general\n\nNeuroflow-Live: chat")
        status, body = self.get("/api/team/feed")
        self.assertNotIn("app: chat app/lounge/general", {e["subject"] for e in body["entries"]})
        status, pulse = self.get("/api/team/pulse?days=28")
        self.assertEqual(status, 200)
        self.assertEqual(len(pulse["days"]), 28)
        self.assertEqual(pulse["to"], today())
        self.assertGreaterEqual(pulse["days"][-1]["count"], 3, "every commit of the day, chat included")
        self.assertEqual(pulse["days"][-1]["level"], 4)
        self.assertNotIn("author", json.dumps(pulse))
        self.assertNotIn("Ana Example", json.dumps(pulse), "no person in the pulse")
        self.assertEqual(self.get("/api/team/pulse?days=3")[0], 400)
        self.assertEqual(self.get("/api/team/feed?days=x")[0], 400)

    # ── health and milestones ──

    def test_a_health_update_waits_for_a_confirmed_push(self) -> None:
        status, body = self.post("/api/team/health", {"level": HIVE, "project": "oddball-eeg", "status": "at-risk",
                                                      "text": "Two caps are broken; recording slips a week."})
        self.assertEqual(status, 200, body)
        self.assertEqual((body["sync"], body["needs_push"]), ("pending", True))
        rows = [json.loads(line) for line in (self.hive / "app" / "health" / "oddball-eeg.jsonl").read_text(encoding="utf-8").splitlines()]
        self.assertEqual(rows[-1]["status"], "at-risk")
        self.assertEqual(rows[-1]["by"], "ana")
        status, health = self.get(f"/api/team/health?level={HIVE}")
        project = next(p for p in health["projects"] if p["project"] == "oddball-eeg")
        self.assertEqual(project["latest"]["status"], "at-risk")
        sync = self.get("/api/sync")[1]
        hive = next(r for r in sync["repos"] if r["level"] == HIVE)
        self.assertIn("app/health/oddball-eeg.jsonl", hive["pending"])

    def test_health_input_is_checked(self) -> None:
        good = {"level": HIVE, "project": "oddball-eeg", "status": "on-track", "text": "Fine"}
        for patch in ({"status": "great"}, {"project": "../x"}, {"project": "a/b"}, {"project": ".."}, {"text": ""},
                      {"level": "project"}):
            self.assertEqual(self.post("/api/team/health", {**good, **patch})[0], 400, patch)
        self.assertEqual(self.post("/api/team/health?screen=1", good)[0], 403)

    def test_a_named_milestone_is_planned_then_reached_and_celebrated(self) -> None:
        status, body = self.post("/api/team/milestone", {"level": HIVE, "project": "pilot", "name": "Pilot recorded",
                                                         "due": "2026-12-01", "state": "planned"})
        self.assertEqual(status, 200, body)
        self.assertFalse(body["celebrate"])
        mid = body["milestone"]["id"]
        status, body = self.post("/api/team/milestone", {"level": HIVE, "project": "pilot", "name": "Pilot recorded",
                                                         "id": mid, "state": "reached", "type": "milestone"})
        self.assertTrue(body["celebrate"])
        health = self.get(f"/api/team/health?level={HIVE}")[1]
        pilot = next(p for p in health["projects"] if p["project"] == "pilot")
        self.assertEqual([(m["id"], m["state"]) for m in pilot["milestones"]], [(mid, "reached")], "the last line wins")
        for patch in ({"due": "2026-13-40"}, {"state": "maybe"}, {"type": "grant"}, {"id": "../x"}, {"name": "a\nb"}):
            self.assertEqual(self.post("/api/team/milestone", {"level": HIVE, "project": "pilot", "name": "x", **patch})[0], 400, patch)

    def test_the_weekly_review_has_the_weeks_done_tasks_and_milestones(self) -> None:
        fx.write(self.hive / "tasks" / "done" / "book-room.md",
                 fx.task_text("Book the EEG room", "done", "ben").replace("updated: 2026-11-01", f"updated: {today()}"))
        self.post("/api/team/milestone", {"level": HIVE, "project": "oddball-eeg", "name": "Paper submitted",
                                          "state": "reached", "type": "paper"})
        status, body = self.get("/api/team/review")
        self.assertEqual(status, 200, body)
        self.assertIn("Book the EEG room", [d["title"] for d in body["done"]])
        self.assertIn("Paper submitted", [m["name"] for m in body["milestones"]])
        self.assertEqual(body["to"], today())
        self.assertIn("Abstract due", [n["what"] for n in body["next"]] + ["Abstract due"])  # 2099: not within 7 days
        self.assertNotIn("Abstract due", [n["what"] for n in body["next"]])
        self.assertGreaterEqual(body["activity"]["commits"], 1)
        self.assertNotIn("by_person", json.dumps(body))

    # ── saved views ──

    def test_a_view_is_saved_to_the_flowie_listed_and_removed(self) -> None:
        status, body = self.post("/api/views", {"level": "flowie", "name": "My overdue", "path": "/board?level=flowie"})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["sync"], "private")
        slug = body["view"]["slug"]
        self.assertTrue((self.w.world["flowie"] / "app" / "views" / f"{slug}.json").is_file())
        views = self.get("/api/views")[1]["views"]
        self.assertIn(("flowie", "My overdue", "/board?level=flowie"), [(v["level"], v["name"], v["path"]) for v in views])
        status, body = self.post("/api/views", {"level": "flowie", "name": "My overdue", "path": "/inbox"})
        self.assertNotEqual(body["view"]["slug"], slug, "a second view of the same name gets its own file")
        self.assertEqual(self.post("/api/views/delete", {"level": "flowie", "slug": slug})[0], 200)
        self.assertFalse((self.w.world["flowie"] / "app" / "views" / f"{slug}.json").exists())
        self.assertEqual(self.post("/api/views/delete", {"level": "flowie", "slug": slug})[0], 404)

    def test_a_team_view_waits_for_a_push_and_bad_paths_are_refused(self) -> None:
        status, body = self.post("/api/views", {"level": HIVE, "name": "Lab board", "path": "/board?level=hive:example-lab-hive"})
        self.assertEqual((status, body["sync"]), (200, "pending"))
        for path in ("https://evil.example/", "//evil.example", "/../x", "javascript:alert(1)", "/board?x=<b>"):
            self.assertEqual(self.post("/api/views", {"level": "flowie", "name": "x", "path": path})[0], 400, path)
        self.assertEqual(self.post("/api/views", {"level": "project", "name": "x", "path": "/"})[0], 400)
        self.assertEqual(self.post("/api/views/delete", {"level": "flowie", "slug": "../x"})[0], 400)
        status, views = self.get("/api/views?screen=1")
        self.assertNotIn("flowie", {v["level"] for v in views["views"]}, "the flowie stays private on a shared screen")

    # ── invite ──

    def test_the_invite_is_a_text_with_the_repository_and_no_link_service(self) -> None:
        status, body = self.get(f"/api/team/invite?level={HIVE}")
        self.assertEqual(status, 200)
        self.assertIn("example-lab/hive", body["text"])
        self.assertIn("/neuroflow:hive --init", body["text"])
        self.assertNotIn("http", body["text"])
        self.assertNotIn(self.app.token, json.dumps(body))


SECOND = "hive:second-lab-hive"


@unittest.skipUnless(shutil.which("git"), "needs git")
class HiveTabsTest(unittest.TestCase):
    """Two hives, each with a project of its own: a Team view's hive tab (`?level=hive:{key}`) narrows the feed, the
    pulse, the weekly review and the saved views to that hive and its projects (issue #272)."""

    @classmethod
    def setUpClass(cls) -> None:
        cls._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        base = Path(cls._tmp.name)
        world = fx.make_world(base)
        home, nf = world["home"], world["home"] / ".neuroflow"
        project = world["project"]
        fx.git(project, "init", "-q", "-b", "main")
        fx.configure(project, "Ana Example")
        fx.git(project, "add", "-A")
        fx.git(project, "commit", "-q", "-m", "Add the ERP pipeline")
        second = nf / "hives" / "second-lab-hive"
        fx.bare_with_clone(base, "second", second, {
            "hive.md": "---\nname: Second Lab\n---\n# Second Lab\n",
            "tasks/done/order-coils.md": fx.task_text("Order the coils", "done", "ben").replace(
                "updated: 2026-11-01", f"updated: {today()}"),
            "projects/projects.json": json.dumps({"projects": [{"id": "memory-fmri", "description": "Memory fMRI",
                                                                "repos": [], "current_phase": "data",
                                                                "status": "active"}]}),
        }, url="https://example.org/second-lab/hive")
        fx.write(second / "notes.md", "plan\n")
        fx.git(second, "add", "-A")
        fx.git(second, "commit", "-q", "-m", "Plan the scanner slots")
        memory = base / "work" / "memory"
        fx.write(memory / ".neuroflow" / "project_config.md", "---\nnf_schema: 1\nproject_name: Memory fMRI\n"
                 "active_phase: data\n---\n\n# Memory\n")
        fx.git(memory, "init", "-q", "-b", "main")
        fx.configure(memory, "Ben Example")
        fx.git(memory, "add", "-A")
        fx.git(memory, "commit", "-q", "-m", "Scan the pilot")
        fx.write(nf / "local-projects.json", json.dumps({"projects": [{"id": "oddball-eeg", "path": str(project)},
                                                                       {"id": "memory-fmri", "path": str(memory)}]}))
        cls.app = app_server.App(home, root=None, runner=no_claude, agent=None, sync=False, sig_ttl=0.0)
        cls.app.start(port=0)
        cls.client = fx.Client(cls.app.port, cls.app.token, cls.app.default_ctx.id)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.app.close()
        cls._tmp.cleanup()

    def subjects(self, level: str | None) -> set[str]:
        status, body = self.client.get("/api/team/feed" + (f"?level={level}" if level else ""))
        self.assertEqual(status, 200, body)
        self.assertEqual(body["level"], level)
        return {e["subject"] for e in body["entries"]}

    def test_the_feed_follows_the_hive_tab(self) -> None:
        everything = self.subjects(None)
        self.assertTrue({"Add the ERP pipeline", "Plan the scanner slots", "Scan the pilot"} <= everything,
                        "without a level: every hive and project, as before")
        lab = self.subjects(HIVE)
        self.assertIn("Add the ERP pipeline", lab, "the project whose card lives in the hive")
        self.assertFalse({"Plan the scanner slots", "Scan the pilot"} & lab, "never the other hive or its projects")
        second = self.subjects(SECOND)
        self.assertTrue({"Plan the scanner slots", "Scan the pilot"} <= second)
        self.assertNotIn("Add the ERP pipeline", second)
        names = {s["name"] for s in self.client.get(f"/api/team/feed?level={SECOND}")[1]["sources"]}
        self.assertEqual(names, {"Second Lab", "Memory fMRI"})

    def test_the_pulse_follows_the_hive_tab(self) -> None:
        totals = {}
        for level in (None, HIVE, SECOND):
            status, body = self.client.get("/api/team/pulse" + (f"?level={level}" if level else ""))
            self.assertEqual(status, 200, body)
            self.assertEqual(body["level"], level)
            totals[level] = body["total"]
        self.assertEqual(totals[None], totals[HIVE] + totals[SECOND], "the two tabs split the whole")
        self.assertGreater(totals[SECOND], 0)

    def test_the_weekly_review_follows_the_hive_tab(self) -> None:
        def done(level: str | None) -> list[str]:
            status, body = self.client.get("/api/team/review" + (f"?level={level}" if level else ""))
            self.assertEqual(status, 200, body)
            self.assertEqual(body["level"], level)
            return [d["title"] for d in body["done"]]
        self.assertIn("Order the coils", done(None))
        self.assertIn("Order the coils", done(SECOND))
        self.assertNotIn("Order the coils", done(HIVE))

    def test_saved_views_are_the_flowies_and_the_selected_hives(self) -> None:
        for level, name in (("flowie", "Mine"), (HIVE, "Lab board"), (SECOND, "Scanner board")):
            status, body = self.client.post("/api/views", {"level": level, "name": name, "path": "/board"})
            self.assertEqual(status, 200, body)
        levels = lambda q: {v["level"] for v in self.client.get("/api/views" + q)[1]["views"]}  # noqa: E731
        self.assertEqual(levels(""), {"flowie", HIVE, SECOND})
        self.assertEqual(levels(f"?level={SECOND}"), {"flowie", SECOND})
        self.assertEqual(levels(f"?level={HIVE}"), {"flowie", HIVE})

    def test_an_unknown_or_wrong_level_is_refused(self) -> None:
        for route in ("/api/team/feed", "/api/team/pulse", "/api/team/review", "/api/views"):
            self.assertEqual(self.client.get(f"{route}?level=hive:nowhere")[0], 404, route)
            self.assertEqual(self.client.get(f"{route}?level=flowie")[0], 400, route)


@unittest.skipUnless(shutil.which("git"), "needs git")
class LiveChatTest(unittest.TestCase):
    def test_with_both_consents_chat_is_committed_with_the_live_trailer(self) -> None:
        w = World(live=True)
        try:
            status, body = w.client.post("/api/lounge/general", {"level": HIVE, "text": "Coffee at three?"})
            self.assertEqual(status, 200, body)
            self.assertEqual((body["sync"], body["needs_push"]), ("live", False))
            self.assertTrue(body["committed"])
            message = fx.git(w.hive, "log", "-1", "--format=%B")
            self.assertIn("Neuroflow-Live: chat", message)
            status, body = w.client.post("/api/team/health", {"level": HIVE, "project": "oddball-eeg",
                                                              "status": "on-track", "text": "Fine"})
            self.assertEqual(body["sync"], "pending", "a health update is not live sync, even with the consent")
        finally:
            w.close()

    def test_without_a_handle_nothing_is_written(self) -> None:
        w = World()
        try:
            fx.write(w.home / ".neuroflow" / "user.yaml", "hives: [example-lab/hive]\n")
            status, body = w.client.post("/api/lounge/general", {"level": HIVE, "text": "hello"})
            self.assertEqual((status, body.get("finding")), (409, "no-handle"))
            self.assertFalse((w.hive / "app" / "lounge" / "general").exists())
        finally:
            w.close()


if __name__ == "__main__":
    unittest.main()
