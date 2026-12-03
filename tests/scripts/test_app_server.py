"""Tests for the app server (skills/phase-app/scripts/app_server.py): auth, every route of contract v1, path
traversal, escaping, body limits, pushes, server-sent events and the warm cache. A real server on an ephemeral port,
a temp home, local bare repositories; never the real ~/.neuroflow, never a real remote, never a real claude."""

from __future__ import annotations

import http.client
import importlib.util
import json
import shutil
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("app_fixtures", HERE / "app_fixtures.py")
fx = importlib.util.module_from_spec(_spec)
sys.modules["app_fixtures"] = fx
_spec.loader.exec_module(fx)

app_server = fx.load("app_server")
app_data = fx.load("app_data")


PROMPTS: list[str] = []


def fake_claude(argv, cwd, on_line, stop):
    """Stands in for `claude -p --output-format stream-json`: three lines, as the real one prints them."""
    PROMPTS.append(argv[2])
    on_line(json.dumps({"type": "system", "subtype": "init", "session_id": "s-123"}))
    on_line(json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "Thinking <b>hard</b>"}]}}))
    on_line(json.dumps({"type": "result", "result": "Done: " + argv[2][-20:], "session_id": "s-123"}))
    return 0


@unittest.skipUnless(shutil.which("git"), "needs git")
class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        cls.base = Path(cls._tmp.name)
        cls.world = fx.make_world(cls.base)
        cls.home = cls.world["home"]
        cls.app = app_server.App(cls.home, root=cls.world["project"], runner=fake_claude, agent=None, sync=False,
                                 sig_ttl=0.0)
        cls.app.start(port=0)
        cls.port = cls.app.port
        cls.token = cls.app.token
        cls.ctx = cls.app.default_ctx.id
        cls.client = fx.Client(cls.port, cls.token, cls.ctx)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.app.close()
        cls._tmp.cleanup()

    def get(self, path, **kw):
        return self.client.get(path, **kw)

    def post(self, path, obj, **kw):
        return self.client.post(path, obj, **kw)

    # ── auth ──

    def test_the_token_is_exchanged_for_an_httponly_strict_cookie(self) -> None:
        cookie = self.client.set_cookie
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=Strict", cookie)
        self.assertNotIn(self.token, cookie, "the cookie is not the token itself")
        status, headers, _ = fx.Client(self.port).raw("GET", f"/auth?t={self.token}&ctx={self.ctx}")
        self.assertEqual((status, headers["location"]), (302, f"/?ctx={self.ctx}"))

    def test_a_missing_or_wrong_token_is_refused(self) -> None:
        anon = fx.Client(self.port)
        self.assertEqual(anon.get("/api/context")[0], 401)
        self.assertEqual(anon.raw("GET", "/auth?t=wrong")[0], 403)
        self.assertEqual(anon.raw("GET", "/auth")[0], 403)
        self.assertEqual(anon.get("/api/context", headers={"Cookie": "nf_app=forged"})[0], 401)
        self.assertEqual(anon.get("/api/context", headers={"Authorization": "Bearer nope"})[0], 401)
        self.assertEqual(anon.raw("GET", "/")[0], 401, "even the page needs the cookie")
        self.assertEqual(anon.get("/api/context", headers={"Authorization": f"Bearer {self.token}"})[0], 200)

    def test_a_foreign_host_is_refused_even_signed_in(self) -> None:
        for host in ("evil.example:80", f"127.0.0.1.evil.example:{self.port}", "127.0.0.1", f"localhost:{self.port + 1}"):
            self.assertEqual(self.get("/api/context", host=host)[0], 403, host)
            self.assertEqual(self.client.raw("GET", f"/auth?t={self.token}", host=host, cookie=False)[0], 403)
            self.assertEqual(self.client.raw("GET", "/api/health", host=host, cookie=False)[0], 403)
        self.assertEqual(self.get("/api/context", host=f"localhost:{self.port}")[0], 200)

    def test_a_write_needs_this_origin(self) -> None:
        body = {"command": "/neuroflow:tasks"}
        self.assertEqual(self.post("/api/bridge", body, origin="http://evil.example")[0], 403)
        self.assertEqual(self.post("/api/bridge", body, origin=f"http://127.0.0.1:{self.port + 1}")[0], 403)
        self.assertEqual(self.post("/api/bridge", body, origin=None)[0], 403, "a cookie write without Origin")
        self.assertEqual(self.post("/api/bridge", body, headers={"Sec-Fetch-Site": "cross-site"})[0], 403)
        self.assertEqual(self.post("/api/bridge", body)[0], 200)
        bearer = fx.Client(self.port)
        status, _ = bearer.post("/api/bridge", body, origin=None, headers={"Authorization": f"Bearer {self.token}"})
        self.assertEqual(status, 200, "a local process with the token may write without Origin")

    def test_no_cors_and_security_headers(self) -> None:
        status, headers, _ = self.client.raw("GET", "/api/context", headers={"Origin": "http://evil.example"})
        self.assertEqual(status, 200)
        self.assertNotIn("access-control-allow-origin", headers)
        self.assertEqual(headers["x-content-type-options"], "nosniff")
        self.assertIn("frame-ancestors 'none'", headers["content-security-policy"])
        self.assertEqual(self.client.raw("OPTIONS", "/api/context")[0], 405)

    # ── reads ──

    def test_context_names_the_project_its_hive_and_the_flowie(self) -> None:
        status, ctx = self.get("/api/context")
        self.assertEqual(status, 200)
        self.assertEqual(ctx["project"]["name"], "Oddball EEG")
        self.assertEqual(ctx["project"]["card"], "oddball-eeg")
        self.assertTrue(ctx["flowie"])
        self.assertEqual(ctx["hives"], [{"key": "hive:example-lab-hive", "name": "Example Lab", "repo": "example-lab/hive",
                                         "linked": True}])
        self.assertEqual((ctx["handle"], ctx["screen"]), ("ana", False))

    def test_home_lists_the_machines_projects(self) -> None:
        status, home = self.get("/api/home")
        self.assertEqual(status, 200)
        project = home["projects"][0]
        self.assertEqual((project["name"], project["card"], project["card_level"]), ("Oddball EEG", "oddball-eeg", "hive:example-lab-hive"))
        open_tasks = sum(1 for p in (self.world["project"] / ".neuroflow" / "tasks").glob("*/*.md")
                         if p.parent.name not in ("done", "archive"))
        self.assertEqual(project["open_tasks"], open_tasks)  # the tests share one world
        self.assertEqual(project["next_deadline"]["what"], "Abstract due")
        self.assertEqual(project["glia"], {"set_up": False})

    def test_project_view(self) -> None:
        status, view = self.get("/api/project")
        self.assertEqual(status, 200)
        self.assertEqual(len(view["phases"]), 19)
        states = {p["id"]: p["state"] for p in view["phases"]}
        self.assertEqual(states["data-analyze"], "current")
        self.assertEqual(states["ideation"], "visited", "from the card's visited_phases")
        self.assertEqual(states["paper"], "recommended")
        self.assertEqual(view["phases"][-1]["id"], "notes")
        self.assertEqual(view["integrity"]["ethics"]["effective"], "approved")
        self.assertTrue(any(a["kind"] == "overdue" for a in view["needs_attention"]))
        self.assertEqual(view["decisions"][0]["statement"], "Use ICA")
        self.assertEqual(view["sessions"][0]["text"], "ran the ERP pipeline")

    def test_boards_at_every_level(self) -> None:
        status, board = self.get("/api/board?level=project")
        self.assertEqual(status, 200)
        self.assertEqual({c["slug"] for c in board["cards"]}, {"clean-data", "plot-erps"})
        self.assertEqual(board["columns"][0], {"id": "inbox", "label": "inbox", "closed": False, "archive": False})
        status, board = self.get("/api/board?level=hive:example-lab-hive")
        self.assertEqual(status, 200)
        own = {c["slug"]: c["own"] for c in board["cards"]}
        self.assertTrue(own["rerun-ica"])
        self.assertFalse(own["shared-pipeline"])
        self.assertEqual(self.get("/api/board?level=flowie")[0], 200)
        self.assertEqual(self.get("/api/board?level=hive:nowhere")[0], 404)

    def test_meetings_wiki_reasoning_commands_news(self) -> None:
        status, meetings = self.get("/api/meetings?level=project")
        self.assertEqual(status, 200)
        meeting = meetings["meetings"][0]
        self.assertEqual((meeting["title"], meeting["attendees"]), ("Lab meeting", ["Ana Example"]))
        status, detail = self.get("/api/meeting?level=project&file=2026-11-20-lab.md")
        self.assertEqual(status, 200)
        self.assertEqual([i["done"] for i in detail["action_items"]], [False, True])
        self.assertNotIn("ana@example.org", json.dumps(detail["attendees"]), "no email address leaves")
        status, wiki = self.get("/api/wiki?level=project")
        self.assertEqual(status, 200)
        page = next(p for p in wiki["pages"] if p["path"] == "concepts/ica.md")
        self.assertEqual((page["title"], page["links"]), ("ICA", ["methods/filtering"]))
        status, page = self.get("/api/wiki/page?level=project&path=methods/filtering.md")
        self.assertEqual((status, page["body"].strip()[:11]), (200, "# Filtering"))
        status, reasoning = self.get("/api/reasoning?phase=data-analyze")
        self.assertEqual((status, reasoning["entries"][0]["statement"]), (200, "Use ICA"))
        self.assertEqual(self.get("/api/reasoning?phase=nope")[0], 400)
        status, commands = self.get("/api/commands")
        self.assertEqual(status, 200)
        self.assertIn("tasks", {c["name"] for c in commands["commands"]})
        status, news = self.get("/api/news")
        self.assertEqual(status, 200)
        self.assertIn("recent", news)

    def test_glia_search_and_sync(self) -> None:
        status, glia = self.get("/api/glia")
        self.assertEqual((status, glia["set_up"]), (200, False))
        recall = app_data.script("recall")
        status, found = self.get("/api/search?q=filtering&scope=project")
        if recall.fts5_available():
            self.assertEqual(status, 200)
            # each search indexes for at most 0.25 s, so on a slow machine the file may need a few searches to arrive
            for _ in range(40):
                if any("filtering" in h["path"] for h in found["hits"]):
                    break
                status, found = self.get("/api/search?q=filtering&scope=project")
            self.assertTrue(any("filtering" in h["path"] for h in found["hits"]))
        else:
            self.assertEqual(status, 503)
        self.assertEqual(self.get("/api/search?q=")[0], 400)
        self.assertEqual(self.get("/api/search?q=x&scope=everything")[0], 400)
        status, sync = self.get("/api/sync")
        self.assertEqual(status, 200)
        levels = {r["level"] for r in sync["repos"]}
        self.assertEqual(levels, {"flowie", "hive:example-lab-hive"}, "the project is not a git repository here")
        self.assertTrue(all("key" not in r for r in sync["repos"]))
        self.assertTrue(all(r["remote"] in (None, True, False) for r in sync["repos"]))
        unchecked = [r for r in sync["repos"] if r["last"] is None and r["state"] == "synced"]
        self.assertTrue(all(r["remote"] is not True for r in unchecked), "no remote is claimed before a check found one")

    def test_settings_round_trip_and_known_keys_only(self) -> None:
        status, result = self.post("/api/settings", {"settings": {"theme": "dark", "notify": {"chat": True}},
                                                      "user": {"default_mode": "critic", "app_live": ["example-lab/hive"]}})
        self.assertEqual(status, 200, result)
        status, settings = self.get("/api/settings")
        self.assertEqual(settings["settings"]["theme"], "dark")
        self.assertEqual(settings["user"]["default_mode"], "critic")
        self.assertEqual(settings["user"]["app_live"], ["example-lab/hive"])
        user = (self.home / ".neuroflow" / "user.yaml").read_text(encoding="utf-8")
        self.assertIn("flowie_handle: ana", user, "merged, never replaced")
        self.assertEqual(self.post("/api/settings", {"user": {"flowie_handle": "mallory"}})[0], 400)
        self.assertEqual(self.post("/api/settings", {"user": {"default_mode": "boss"}})[0], 400)
        self.assertEqual(self.post("/api/settings", {"user": {"app_live": ["not a repo"]}})[0], 400)
        self.post("/api/settings", {"user": {"app_live": []}})

    def test_settings_write_auto_migrate_and_update_check_as_on_or_off(self) -> None:
        """The Updates section of Settings: absent reads as null (the app shows the default), on/off are merged into user.yaml as
        one line each, its line ends kept; any other value, and a shared screen, change nothing."""
        path = self.home / ".neuroflow" / "user.yaml"
        original = path.read_bytes()
        self.addCleanup(path.write_bytes, original)
        path.write_bytes(b"flowie_handle: ana\r\nhives: [example-lab/hive]\r\n# a comment the person wrote\r\n")
        status, settings = self.get("/api/settings")
        self.assertEqual(status, 200)
        self.assertEqual((settings["user"]["auto_migrate"], settings["user"]["update_check"]), (None, None))
        self.assertEqual(settings["user_keys"]["auto_migrate"], ["on", "off"])
        self.assertEqual(settings["user_keys"]["update_check"], ["on", "off"])

        status, written = self.post("/api/settings", {"user": {"update_check": "off", "auto_migrate": "on"}})
        self.assertEqual((status, written), (200, {"settings": False, "user": ["auto_migrate", "update_check"]}))
        user = self.get("/api/settings")[1]["user"]
        self.assertEqual((user["auto_migrate"], user["update_check"]), ("on", "off"))
        text = path.read_bytes()
        self.assertIn(b"flowie_handle: ana\r\n", text, "merged, never replaced")
        self.assertIn(b"# a comment the person wrote\r\n", text)
        self.assertIn(b"auto_migrate: on\r\n", text)
        self.assertIn(b"update_check: off\r\n", text)
        self.assertNotIn(b"\n", text.replace(b"\r\n", b""), "the file's CRLF line ends are kept")

        self.assertEqual(self.post("/api/settings", {"user": {"auto_migrate": "off", "update_check": "on"}})[0], 200)
        text = path.read_bytes().decode("utf-8")
        self.assertEqual((text.count("auto_migrate:"), text.count("update_check:")), (1, 1), "a key is rewritten in place")
        self.assertIn("auto_migrate: off", text)
        self.assertIn("update_check: on", text)

        before = path.read_bytes()
        for bad in ("yes", "true", "ON", "", None, True, ["on"], {"on": 1}):
            for key in ("auto_migrate", "update_check"):
                status, error = self.post("/api/settings", {"user": {key: bad}})
                self.assertEqual(status, 400, (key, bad))
                self.assertIn("on, off", error["error"])
        screen = fx.Client(self.port, self.token, app_server.register_context(self.home, self.world["project"], True))
        self.assertEqual(screen.post("/api/settings", {"user": {"auto_migrate": "on"}})[0], 403)
        self.assertEqual(screen.get("/api/settings")[0], 403)
        self.assertEqual(path.read_bytes(), before, "a refused write leaves user.yaml as it was")

        path.write_bytes(original.replace(b"hives:", b"auto_migrate: yes\nhives:"))
        self.assertEqual(self.get("/api/settings")[1]["user"]["auto_migrate"], "yes",
                         "a hand-written value comes back as written: the app reads yes as on, as the scripts do")

    # ── writes ──

    def test_task_add_edit_move_at_project_level_stay_local(self) -> None:
        status, added = self.post("/api/tasks/add", {"level": "project", "title": "Check <b>markers</b>", "owner": "ana"})
        self.assertEqual(status, 200, added)
        self.assertEqual((added["sync"], added["needs_push"]), ("local", False))
        slug = added["slug"]
        status, edited = self.post("/api/tasks/edit", {"level": "project", "slug": slug, "fields": {"due": "2099-01-01"}})
        self.assertEqual((status, edited["changed"]), (200, ["due"]))
        status, moved = self.post("/api/tasks/move", {"level": "project", "slug": slug, "to": "review"})
        self.assertEqual((status, moved["to"], moved["moved"]), (200, "review", True))
        board = self.get("/api/board?level=project")[1]
        self.assertEqual(next(c for c in board["cards"] if c["slug"] == slug)["column"], "review")
        self.assertEqual(self.post("/api/tasks/move", {"level": "project", "slug": slug, "to": "nowhere"})[0], 409)
        self.assertEqual(self.post("/api/tasks/move", {"level": "project", "slug": "no-such", "to": "done"})[1]["finding"],
                         "no task 'no-such' on this board")
        self.assertEqual(self.post("/api/tasks/edit", {"level": "project", "slug": slug, "fields": {"status": "x"}})[0], 409)

    def test_a_hive_move_without_live_consent_waits_for_a_confirmed_push(self) -> None:
        status, moved = self.post("/api/tasks/move", {"level": "hive:example-lab-hive", "slug": "shared-pipeline", "to": "ready"})
        self.assertEqual(status, 200, moved)
        self.assertEqual((moved["sync"], moved["needs_push"]), ("pending", True))
        sync = {r["level"]: r for r in self.get("/api/sync")[1]["repos"]}
        pending = sync["hive:example-lab-hive"]["pending"]
        self.assertEqual(sorted(pending), ["tasks/inbox/shared-pipeline.md", "tasks/ready/shared-pipeline.md"])
        status, refused = self.post("/api/push", {"level": "hive:example-lab-hive", "files": pending})
        self.assertEqual(status, 400, "no confirm, no push")
        status, refused = self.post("/api/push", {"level": "hive:example-lab-hive", "confirm": True, "files": pending[:1]})
        self.assertEqual((status, refused["finding"]), (409, "pending-mismatch"))
        self.assertEqual(self.post("/api/push", {"level": "hive:example-lab-hive", "confirm": "yes", "files": pending})[0], 400)
        status, pushed = self.post("/api/push", {"level": "hive:example-lab-hive", "confirm": True, "files": pending})
        self.assertEqual(status, 200, pushed)
        self.assertTrue(pushed["pushed"])
        remote = fx.git(self.world["hive_bare"], "ls-tree", "-r", "--name-only", "main")
        self.assertIn("tasks/ready/shared-pipeline.md", remote)

    def test_the_sync_button_sends_what_waits_everywhere_and_offline_stops_it(self) -> None:
        status, moved = self.post("/api/tasks/move", {"level": "hive:example-lab-hive", "slug": "shared-pipeline", "to": "review"})
        self.assertEqual((status, moved["sync"]), (200, "pending"), moved)
        status, sync = self.get("/api/sync")
        self.assertFalse(sync["offline"])
        repos = {r["level"]: r for r in sync["repos"]}
        files = {level: r["pending"] for level, r in repos.items() if r["pending"]}
        self.assertIn("hive:example-lab-hive", files)
        self.assertEqual(self.post("/api/sync/all", {"files": files})[0], 400, "no confirm, nothing leaves")
        wrong = {**files, "hive:example-lab-hive": files["hive:example-lab-hive"][:1]}
        status, refused = self.post("/api/sync/all", {"confirm": True, "files": wrong})
        self.assertEqual((status, refused["finding"]), (409, "pending-mismatch"))
        self.assertTrue(refused["error"].startswith("hive:example-lab-hive: "), "the level, never a folder")
        self.assertEqual(self.post("/api/sync/all", {"confirm": True, "files": {"hive:nowhere": []}})[0], 409)
        self.assertEqual(self.post("/api/sync/offline", {"on": "yes"})[0], 400)
        self.assertEqual(self.post("/api/sync/offline", {"on": True}), (200, {"offline": True}))
        try:
            status, sync = self.get("/api/sync")
            self.assertTrue(sync["offline"])
            self.assertTrue(all(r["paused"] for r in sync["repos"]))
            status, refused = self.post("/api/sync/all", {"confirm": True, "files": files})
            self.assertEqual((status, refused["finding"]), (409, "offline"))
        finally:
            self.post("/api/sync/offline", {"on": False})
        status, done = self.post("/api/sync/all", {"confirm": True, "files": files})
        self.assertEqual(status, 200, done)
        self.assertEqual(done["errors"], [])
        self.assertGreaterEqual(done["sent"], 2)
        self.assertTrue(all("/" not in r["level"] or r["level"].startswith("hive:") for r in done["results"]))
        remote = fx.git(self.world["hive_bare"], "ls-tree", "-r", "--name-only", "main")
        self.assertIn("tasks/review/shared-pipeline.md", remote)
        screen = fx.Client(self.port, self.token, app_server.register_context(self.home, self.world["project"], True))
        self.assertEqual(screen.post("/api/sync/all", {"confirm": True, "files": {}})[0], 403)

    def test_a_flowie_write_syncs_privately_and_take_makes_a_pointer(self) -> None:
        status, taken = self.post("/api/tasks/take", {"hive": "hive:example-lab-hive", "slug": "rerun-ica"})
        self.assertEqual(status, 200, taken)
        self.assertEqual(taken["sync"], "private")
        self.app.engine.flush("flowie", force=True)
        remote = fx.git(self.world["flowie_bare"], "ls-tree", "-r", "--name-only", "main")
        self.assertIn("tasks/active/rerun-ica.md", remote)

    # ── path traversal on every path parameter ──

    def test_path_traversal_is_refused_everywhere(self) -> None:
        secret = self.base / "secret.md"
        secret.write_text("TOP SECRET", encoding="utf-8")
        bad_paths = ["../../../secret.md", "..%2F..%2Fsecret.md", "/etc/passwd.md", "C:/Windows/win.ini.md",
                     "concepts\\..\\..\\x.md", "concepts/../../../../secret.md", ".pending/card.md", "%00.md",
                     "concepts/./ica.md"]
        for bad in bad_paths:
            status, body = self.get(f"/api/wiki/page?level=project&path={bad}")
            self.assertIn(status, (400, 404), bad)
            self.assertNotIn("TOP SECRET", json.dumps(body))
        for bad in ("../secret.md", "..%5Csecret.md", "/abs.md", "x/../../secret.md", "secret"):
            self.assertIn(self.get(f"/api/meeting?level=project&file={bad}")[0], (400, 404), bad)
        for level in ("hive:..", "hive:../../x", "../project", "hive:example-lab-hive/../x", "flowie/.."):
            self.assertIn(self.get(f"/api/board?level={level}")[0], (400, 404), level)
        for path in ("/../../secret.md", "/%2e%2e/%2e%2e/secret.md", "/assets/../../../secret.md", "/..%2f..%2fsecret.md"):
            status, _, data = self.client.raw("GET", path)
            self.assertNotIn(b"TOP SECRET", data, path)
        for jid in ("../x", "j-..", "j-0123456789ab/../x"):
            self.assertIn(self.get(f"/api/jobs/{jid}/stream")[0], (400, 404), jid)
        for slug in ("../x", "..", "a/b", "A B"):
            self.assertEqual(self.post("/api/tasks/move", {"level": "project", "slug": slug, "to": "done"})[0], 400, slug)
        self.assertEqual(self.post("/api/claude/ask", {"prompt": "hi", "thread": "../../x"})[0], 400)
        self.assertEqual(self.post("/api/tasks/take", {"hive": "hive:../..", "slug": "rerun-ica"})[0], 400)

    # ── escaping, limits ──

    def test_no_response_carries_markup_a_browser_would_run(self) -> None:
        page = self.world["project"] / ".neuroflow" / "wiki" / "concepts" / "xss.md"
        fx.write(page, "# <script>alert(1)</script>\n\n<img src=x onerror=alert(1)> & [[<b>x</b>]]\n")
        status, headers, data = self.client.raw("GET", "/api/wiki/page?level=project&path=concepts/xss.md")
        self.assertEqual(status, 200)
        self.assertTrue(headers["content-type"].startswith("application/json"))
        for raw in (b"<", b">", b"&"):
            self.assertNotIn(raw, data)
        self.assertIn("<script>alert(1)</script>", json.loads(data)["body"], "the text itself is unchanged")
        status, _, data = self.client.raw("GET", "/api/wiki?level=project")
        self.assertNotIn(b"<script", data)
        status, _, data = self.client.raw("GET", "/api/meeting?level=project&file=<script>.md")
        self.assertNotIn(b"<script", data, "an error message never echoes markup")

    def test_oversized_and_malformed_bodies(self) -> None:
        big = json.dumps({"command": "/x", "pad": "a" * (app_server.MAX_BODY + 10)}).encode()
        status, _, _ = self.client.raw("POST", "/api/bridge", big)
        self.assertEqual(status, 413)
        self.assertEqual(self.client.raw("POST", "/api/bridge", b"{not json")[0], 400)
        self.assertEqual(self.client.raw("POST", "/api/bridge", b"[1, 2]")[0], 400)
        self.assertEqual(self.post("/api/bridge", {"command": "rm -rf /"})[0], 400)
        self.assertEqual(self.post("/api/bridge", {"command": "/x\n/y"})[0], 400)

    # ── Claude, the bridge ──

    def test_ask_streams_a_job_and_keeps_the_thread_in_the_flowie(self) -> None:
        status, job = self.post("/api/claude/ask", {"prompt": "Summarise the board", "context": {"level": "project"}})
        self.assertEqual(status, 200, job)
        status, headers, data = self.client.raw("GET", job["stream"])
        self.assertEqual(status, 200)
        self.assertTrue(headers["content-type"].startswith("text/event-stream"))
        text = data.decode("utf-8")
        self.assertIn("event: line", text)
        self.assertIn("event: end", text)
        self.assertNotIn("<b>", text)
        thread = self.world["flowie"] / "app" / "threads" / f"{job['thread']}.jsonl"
        for _ in range(50):
            if thread.is_file() and len(thread.read_text(encoding="utf-8").splitlines()) == 2:
                break
            time.sleep(0.05)
        rows = [json.loads(line) for line in thread.read_text(encoding="utf-8").splitlines()]
        self.assertEqual([r["role"] for r in rows], ["user", "assistant"])
        self.assertEqual(rows[1]["session"], "s-123")

    def test_ask_about_one_object_checks_it_and_names_it_in_the_prompt(self) -> None:
        obj = {"kind": "decision", "id": "d-2026-11-20", "title": "Keep 20 ICA components", "level": "project"}
        status, job = self.post("/api/claude/ask", {"prompt": "Why this one?", "context": {"view": "records", "object": obj}})
        self.assertEqual(status, 200, job)
        self.client.raw("GET", job["stream"])
        prompt = next(p for p in PROMPTS if p.endswith("Why this one?"))
        self.assertIn('"object": {"kind": "decision"', prompt)
        self.assertIn('this decision in the app: "Keep 20 ICA components" (id "d-2026-11-20", level project)', prompt)
        jobs = len(self.app.jobs)
        for bad in ({"kind": "folder", "id": "x", "title": "x"}, {"kind": "page", "id": "../../.ssh/id_rsa", "title": "x"},
                    {"kind": "page", "id": "x", "title": "x" * 400}, {"kind": "page", "id": "x", "title": "/home/me/x"}):
            self.assertEqual(self.post("/api/claude/ask", {"prompt": "x", "context": {"object": bad}})[0], 400, bad)
        self.assertEqual(len(self.app.jobs), jobs, "a refused object starts no run")

    def test_bridge_appends_a_request_for_the_live_session(self) -> None:
        status, result = self.post("/api/bridge", {"command": "/neuroflow:tasks --level hive"})
        self.assertEqual(status, 200)
        lines = (self.home / ".neuroflow" / "app" / "requests.jsonl").read_text(encoding="utf-8").splitlines()
        row = json.loads(lines[-1])
        self.assertEqual((row["id"], row["command"], row["status"]), (result["id"], "/neuroflow:tasks --level hive", "pending"))

    # ── events ──

    def test_events_stream_a_board_change(self) -> None:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        conn.request("GET", "/api/events", headers={"Host": f"127.0.0.1:{self.port}", "Cookie": self.client.cookie,
                                                     "X-NF-Context": self.ctx})
        resp = conn.getresponse()
        self.assertEqual(resp.status, 200)
        got: list[str] = []
        ready = threading.Event()

        def read() -> None:
            buf = ""
            while True:
                line = resp.fp.readline()
                if not line:
                    return
                buf += line.decode("utf-8")
                if "event: ready" in buf:
                    ready.set()
                if "new-task" in buf:
                    got.append(buf)
                    return

        reader = threading.Thread(target=read, daemon=True)
        reader.start()
        self.assertTrue(ready.wait(5))
        self.app.poll()
        fx.write(self.world["project"] / ".neuroflow" / "tasks" / "inbox" / "new-task.md", fx.task_text("New", "inbox"))
        self.app.poll()
        reader.join(5)
        conn.close()
        self.assertTrue(got, "a board event arrived")
        self.assertIn("event: board", got[0])
        self.assertIn('"level":"project"', got[0])
        self.assertNotIn(str(self.world["project"]).replace("\\", "\\\\"), got[0], "no folder path in events")

    # ── shared screen ──

    def test_a_shared_screen_never_shows_the_flowie(self) -> None:
        screen = fx.Client(self.port, self.token, app_server.register_context(self.home, self.world["project"], True))
        ctx = screen.get("/api/context")[1]
        self.assertTrue(ctx["screen"])
        self.assertFalse(ctx["flowie"])
        self.assertEqual(screen.get("/api/board?level=flowie")[0], 403)
        self.assertEqual(screen.get("/api/settings")[0], 403)
        self.assertEqual(screen.get("/api/search?q=intro&scope=flowie")[0], 403)
        self.assertEqual(screen.get("/api/project")[1]["sessions"], [])
        self.assertEqual(screen.post("/api/claude/ask", {"prompt": "hi"})[0], 403)
        self.assertEqual(self.get("/api/board?level=flowie&screen=1")[0], 403, "screen=1 only ever narrows")

    # ── static files ──

    def test_static_placeholder_etag_and_nf_css(self) -> None:
        status, headers, data = self.client.raw("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn(b"neuroflow", data)
        etag = headers["etag"]
        self.assertEqual(self.client.raw("GET", "/", headers={"If-None-Match": etag})[0], 304)
        status, headers, data = self.client.raw("GET", "/nf.css")
        self.assertEqual(status, 200)
        self.assertTrue(headers["content-type"].startswith("text/css"))
        self.assertEqual(data, (fx.REPO / "docs" / "stylesheets" / "nf.css").read_bytes(), "served, never copied")
        self.assertEqual(self.client.raw("GET", "/nf.css", headers={"If-None-Match": headers["etag"]})[0], 304)
        self.assertEqual(self.client.raw("GET", "/assets/nothing.js")[0], 404)


@unittest.skipUnless(shutil.which("git"), "needs git")
class WarmCacheTest(unittest.TestCase):
    def test_a_fresh_server_answers_from_the_disk_cache_without_reading_the_board(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            world = fx.make_world(Path(tmp))
            ctx = app_data.Context("c", world["project"], False)
            first = app_data.AppData(world["home"], sig_ttl=0.0)
            body = first.board(ctx, "project")
            self.assertEqual(first.stats["misses"], 1)
            second = app_data.AppData(world["home"], sig_ttl=0.0)
            tasks = app_data.script("tasks")
            original = tasks.board
            tasks.board = lambda *a, **k: (_ for _ in ()).throw(AssertionError("the board was read again"))
            try:
                self.assertEqual(second.board(ctx, "project"), body)
            finally:
                tasks.board = original
            self.assertEqual(second.stats["disk_hits"], 1)
            fx.write(world["project"] / ".neuroflow" / "tasks" / "done" / "extra.md", fx.task_text("Extra", "done"))
            self.assertIn(b"extra", second.board(ctx, "project"), "a changed folder is read again")
            self.assertEqual(second.stats["misses"], 1)


if __name__ == "__main__":
    unittest.main()
