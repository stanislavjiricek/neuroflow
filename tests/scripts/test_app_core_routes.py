"""Tests for what the app's core views read beyond contract v1 (skills/phase-app/scripts/app_server.py, app_data.py,
app_sync.py): GET /api/inbox, GET /api/task, the visited phases on /api/home, the task fields on board cards, the
card's other repositories as read-only `repo:` boards, commit subjects in /api/sync, sync messages without folder
paths, and the static files' types and caching. A temp home, local bare repositories, no network, no real claude."""

from __future__ import annotations

import importlib.util
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("app_fixtures", HERE / "app_fixtures.py")
fx = importlib.util.module_from_spec(_spec)
sys.modules["app_fixtures"] = fx
_spec.loader.exec_module(fx)

app_server = fx.load("app_server")
app_data = fx.load("app_data")
app_sync = fx.load("app_sync")
projects = app_data.script("projects")

STIMULI = "example.org/example-lab/oddball-stimuli"
ANALYSIS = "example.org/example-lab/oddball-analysis"


def no_claude(argv, cwd, on_line, stop):
    return 0


def world_with_repos(base: Path) -> dict:
    """make_world, plus: the card lists two more repositories — one checked out here (local-projects.json knows its
    remote), one only in the board cache — and the project's own entry names its remote, so it is not listed twice."""
    world = fx.make_world(base)
    home, hive = world["home"], world["hive"]
    card = {"id": "oddball-eeg", "description": "Oddball EEG", "status": "active", "current_phase": "data-analyze",
            "visited_phases": [{"phase": "ideation", "entered": "2026-01-10"}, "preregistration"],
            "repos": ["https://example.org/example-lab/oddball-eeg", f"https://{STIMULI}", f"git@example.org:example-lab/oddball-analysis.git"]}
    fx.write(hive / "projects" / "projects.json", json.dumps({"projects": [card]}))
    stimuli = base / "work" / "stimuli"
    fx.write(stimuli / ".neuroflow" / "tasks" / "ready" / "make-tones.md",
             fx.task_text("Make the tones", "ready", "ben"))
    fx.write(home / ".neuroflow" / "local-projects.json", json.dumps({"projects": [
        {"id": "oddball-eeg", "path": str(world["project"]), "remote": "https://example.org/example-lab/oddball-eeg"},
        {"id": "oddball-stimuli", "path": str(stimuli), "remote": f"https://{STIMULI}"}]}))
    cache = projects.cache_dir(home, ANALYSIS)
    fx.write(cache / projects.BOARD_MARK, "a cache\n")
    fx.write(cache / ".neuroflow-fetched", "2026-11-27T08:00:00Z\n")
    fx.write(cache / ".neuroflow" / "tasks" / "active" / "fit-glm.md", fx.task_text("Fit the GLM", "active", "ana"))
    world["stimuli"] = stimuli
    return world


@unittest.skipUnless(shutil.which("git"), "needs git")
class CoreRoutesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        cls.base = Path(cls._tmp.name)
        cls.world = world_with_repos(cls.base)
        cls.home = cls.world["home"]
        nf = cls.world["project"] / ".neuroflow"
        (nf / "data").mkdir()  # a phase folder: visited, as /phase reads it
        fx.write(nf / "sessions" / "2026-11-20.md", "## 10:00 — [experiment] piloted the paradigm\n")
        fx.write(nf / "tasks" / "review" / "check-epochs.md",
                 "---\ntitle: \"Check the epochs\"\nstatus: review\nowner: ana\nphase: data-preprocess\n"
                 "tags: [eeg, qc]\nblocked_by:\n  - clean-data\nmeeting_item: tension\n"
                 "meeting_note: \"two thresholds disagree\"\ncreated: 2026-11-01\nupdated: 2026-11-25\n---\n\n"
                 "Compare 100 and 150 µV.\n")
        fx.write(nf / "tasks" / "inbox" / "odd-item.md", "---\ntitle: Odd\nstatus: inbox\nmeeting_item: maybe\n---\n")
        flowie = cls.world["flowie"]
        fx.write(flowie / "tasks" / "ready" / "rerun-ica.md",
                 "---\nref: hive:example-lab/hive#rerun-ica\n---\n\nMy own notes.\n")
        cls.app = app_server.App(cls.home, root=cls.world["project"], runner=no_claude, agent=None, sync=False,
                                 sig_ttl=0.0)
        cls.app.start(port=0)
        cls.client = fx.Client(cls.app.port, cls.app.token, cls.app.default_ctx.id)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.app.close()
        cls._tmp.cleanup()

    def get(self, path, **kw):
        return self.client.get(path, **kw)

    def inbox_lines(self, *rows) -> None:
        fx.write(self.world["flowie"] / "app" / "inbox.jsonl",
                 "".join((r if isinstance(r, str) else json.dumps(r)) + "\n" for r in rows))

    # ── GET /api/inbox ──

    def test_inbox_reads_the_flowie_file_last_line_wins(self) -> None:
        self.inbox_lines(
            {"id": "m1", "kind": "mention", "title": "Alex mentioned you", "level": "hive:example-lab-hive",
             "at": "2026-11-27T08:12:00Z", "from": "alex", "detail": "Can @ana share the map?"},
            {"id": "m2", "kind": "job", "title": "A run finished", "at": "2026-11-27T09:00:00Z"},
            {"id": "m3", "kind": "nonsense", "title": "<b>odd kind</b>", "at": "2026-11-26T09:00:00Z", "priority": True},
            "not json",
            {"id": "m2", "status": "done"},
            {"id": "m1", "kind": "mention", "title": "Alex mentioned you again", "at": "2026-11-27T10:00:00Z"},
            {"kind": "mention", "at": "2026-11-20T10:00:00Z"},
        )
        status, headers, raw = self.client.raw("GET", "/api/inbox")
        self.assertEqual(status, 200)
        self.assertNotIn(b"<b>", raw, "no markup in the answer")
        items = json.loads(raw)["items"]
        self.assertEqual([i["id"] for i in items], ["m1", "m3"], "m2 is done; a line without a title is no item")
        self.assertEqual(items[0]["title"], "Alex mentioned you again")
        self.assertEqual(items[1]["kind"], "mention", "an unknown kind reads as a mention")
        self.assertTrue(items[1]["priority"])

    def test_inbox_is_private(self) -> None:
        screen = fx.Client(self.app.port, self.app.token, app_server.register_context(self.home, self.world["project"], True))
        self.assertEqual(screen.get("/api/inbox")[0], 403)
        self.assertEqual(self.get("/api/inbox?screen=1")[0], 403)
        data = app_data.AppData(self.base / "nobody")
        self.assertEqual(json.loads(data.inbox(app_data.Context("x", None, False))), {"items": []})

    # ── visited phases ──

    def test_home_and_project_show_the_visited_phases(self) -> None:
        status, home = self.get("/api/home")
        self.assertEqual(status, 200)
        visited = home["projects"][0]["visited"]
        self.assertEqual(visited, [p for p in self.app.data.phases()
                                   if p in {"ideation", "preregistration", "experiment", "data", "data-analyze"}],
                         "card entries (names and {phase, entered}), a phase folder and session lines, in order")
        states = {p["id"]: p["state"] for p in self.get("/api/project")[1]["phases"]}
        self.assertEqual((states["ideation"], states["data"], states["experiment"]), ("visited",) * 3)
        self.assertEqual(states["data-analyze"], "current")

    # ── board cards and the task drawer ──

    def test_board_cards_carry_the_task_fields(self) -> None:
        cards = {c["slug"]: c for c in self.get("/api/board?level=project")[1]["cards"]}
        card = cards["check-epochs"]
        self.assertEqual(card["tags"], ["eeg", "qc"])
        self.assertEqual(card["blocked_by"], ["clean-data"])
        self.assertEqual((card["phase"], card["meeting_item"], card["meeting_note"]),
                         ("data-preprocess", "tension", "two thresholds disagree"))
        self.assertEqual(card["updated"], "2026-11-25")
        self.assertNotIn("meeting_item", cards["odd-item"], "only update or tension")
        self.assertEqual(cards["plot-erps"]["tags"], [])

    def test_a_pointer_card_shows_its_hive_tasks_fields(self) -> None:
        cards = {c["slug"]: c for c in self.get("/api/board?level=flowie")[1]["cards"]}
        pointer = cards["rerun-ica"]
        self.assertEqual(pointer["pointer"]["state"], "ok")
        self.assertEqual((pointer["team_state"], pointer["updated"]), ("active", "2026-11-01"))

    def test_task_detail_has_card_notes_and_history(self) -> None:
        status, task = self.get("/api/task?level=project&slug=check-epochs")
        self.assertEqual(status, 200)
        self.assertEqual(task["card"]["title"], "Check the epochs")
        self.assertEqual(task["notes"], "Compare 100 and 150 µV.")
        self.assertEqual(task["history"], [], "the project here is no git repository")
        status, task = self.get("/api/task?level=hive:example-lab-hive&slug=rerun-ica")
        self.assertEqual(status, 200)
        self.assertEqual([h["subject"] for h in task["history"]], ["init"])
        self.assertEqual(set(task["history"][0]), {"sha", "at", "author", "subject"})
        status, task = self.get("/api/task?level=flowie&slug=rerun-ica")
        self.assertEqual((status, task["notes"]), (200, "My own notes."))

    def test_task_detail_refuses_bad_parameters(self) -> None:
        for slug in ("../project_config", "..%2F..%2Fuser", "UPPER", "a/b", "", "x" * 90):
            self.assertEqual(self.get(f"/api/task?level=project&slug={slug}")[0], 400, slug)
        self.assertEqual(self.get("/api/task?level=project&slug=nothing-here")[0], 404)
        self.assertEqual(self.get("/api/task?level=../../etc&slug=plot-erps")[0], 404)
        self.assertEqual(self.get("/api/task?level=repo:..%2F..%2Fx&slug=plot-erps")[0], 404)

    # ── the card's other repositories ──

    def test_the_cards_other_repositories_are_read_only_boards(self) -> None:
        repos = self.get("/api/project")[1]["repos"]
        self.assertEqual(sorted(r["key"] for r in repos), sorted([STIMULI, ANALYSIS]), "this project is not listed")
        self.assertEqual({r["name"] for r in repos}, {"example-lab/oddball-stimuli", "example-lab/oddball-analysis"})
        status, board = self.get(f"/api/board?level=repo:{STIMULI}")
        self.assertEqual(status, 200)
        self.assertEqual(([c["slug"] for c in board["cards"]], board["source"], board["read_only"]),
                         (["make-tones"], "local copy", True))
        status, board = self.get(f"/api/board?level=repo:{ANALYSIS}")
        self.assertEqual(([c["slug"] for c in board["cards"]], board["source"], board["fetched"]),
                         (["fit-glm"], "cache", "2026-11-27T08:00:00Z"))
        self.assertTrue(board["cards"][0]["own"])
        status, body = self.client.post("/api/tasks/move", {"level": f"repo:{STIMULI}", "slug": "make-tones", "to": "done"})
        self.assertEqual((status, body.get("finding")), (409, "read-only"))
        self.assertTrue((self.world["stimuli"] / ".neuroflow" / "tasks" / "ready" / "make-tones.md").is_file())
        self.assertEqual(self.get(f"/api/task?level=repo:{ANALYSIS}&slug=fit-glm")[0], 200)

    def test_refresh_boards_records_a_failure_on_the_board(self) -> None:
        original = projects.refresh_cache
        calls = []
        projects.refresh_cache = lambda home, url, key: (calls.append(key), (False, f"fatal: {self.home} unreachable"))[1]
        try:
            self.app.refresh_boards()
        finally:
            projects.refresh_cache = original
        self.assertEqual(calls, [ANALYSIS], "a local copy is never fetched")
        board = self.get(f"/api/board?level=repo:{ANALYSIS}")[1]
        self.assertIn("unreachable", board["error"])
        self.assertNotIn(str(self.home), board["error"])
        self.app.data.repo_errors.clear()

    # ── sync messages ──

    def test_sync_messages_name_the_repository_never_its_folder(self) -> None:
        self.app.refresh_repos()
        repo = self.app.engine.repo("hive:example-lab-hive")
        repo.state, repo.error = "needs-you", f"fatal: cannot lock {repo.path}{'/'}tasks/x.md in {self.home}"
        repo.conflict = {"files": ["tasks/x.md"], "reason": f"stopped in {repo.path}", "tier": "rules", "at": "x"}
        try:
            status, view = self.get("/api/project")
            text = [a["text"] for a in view["needs_attention"] if a["kind"] == "sync"]
            self.assertEqual(len(text), 1)
            self.assertTrue(text[0].startswith("Example Lab: "), text[0])
            _, _, raw = self.client.raw("GET", "/api/sync")
            for path in (str(repo.path), repo.path.as_posix(), str(self.home), str(self.base)):
                self.assertNotIn(path.encode("utf-8"), raw)
                self.assertNotIn(path.encode("utf-8"), json.dumps(view).encode("utf-8"))
            hive = next(r for r in json.loads(raw)["repos"] if r["level"] == "hive:example-lab-hive")
            self.assertIn("Example Lab", hive["conflict"]["reason"])
            self.assertEqual((hive["incoming"], hive["outgoing"]), ([], []))
        finally:
            repo.state, repo.error, repo.conflict = "synced", None, None

    # ── static files ──

    def test_static_types_and_caching(self) -> None:
        assets = self.base / "assets-app"
        files = {"index.html": "<!doctype html>", "assets/index-DTvSjDf_.js": "export {}",
                 "assets/index-bIOo0wi6.css": "a{}", "sw.js": "self", "manifest.webmanifest": "{}",
                 "brand/favicon.svg": "<svg/>", "fonts/x.woff2": "w"}
        for rel, text in files.items():
            fx.write(assets / rel, text)
        original = app_server.ASSETS
        app_server.ASSETS = assets
        try:
            expect = {
                "/assets/index-DTvSjDf_.js": ("text/javascript; charset=utf-8", "public, max-age=31536000, immutable"),
                "/assets/index-bIOo0wi6.css": ("text/css; charset=utf-8", "public, max-age=31536000, immutable"),
                "/sw.js": ("text/javascript; charset=utf-8", "no-cache"),
                "/manifest.webmanifest": ("application/manifest+json; charset=utf-8", "no-cache"),
                "/brand/favicon.svg": ("image/svg+xml", "no-cache"),
                "/fonts/x.woff2": ("font/woff2", "no-cache"),
                "/": ("text/html; charset=utf-8", "no-cache"),
            }
            for path, (ctype, cache) in expect.items():
                status, headers, _ = self.client.raw("GET", path)
                self.assertEqual((status, headers["content-type"], headers["cache-control"]), (200, ctype, cache), path)
            etag = self.client.raw("GET", "/sw.js")[1]["etag"]
            status, headers, _ = self.client.raw("GET", "/sw.js", headers={"If-None-Match": etag})
            self.assertEqual((status, headers["cache-control"]), (304, "no-cache"))
        finally:
            app_server.ASSETS = original
        self.assertEqual(app_server.static_type("x.unknown"), "application/octet-stream")


@unittest.skipUnless(shutil.which("git"), "needs git")
class CommitSubjectsTest(unittest.TestCase):
    def test_sync_lists_incoming_and_outgoing_subjects(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            base = Path(tmp)
            world = fx.make_world(base)
            other = fx.add_clone(base, world["hive_bare"], base / "ben" / "hive", None, "Ben")
            fx.write(other / "notes.md", "x\n")
            fx.git(other, "add", "-A")
            fx.git(other, "commit", "-q", "-m", "ben: add notes")
            fx.git(other, "push", "-q", "origin", "main")
            hive = world["hive"]
            fx.write(hive / "mine.md", "y\n")
            fx.git(hive, "add", "-A")
            fx.git(hive, "commit", "-q", "-m", "ana: add mine")
            fx.git(hive, "fetch", "-q")
            engine = app_sync.SyncEngine(world["home"], agent=None)
            engine.set_repos([("hive:example-lab-hive", "hive", hive, "example-lab/hive")])
            repo = engine.repo("hive:example-lab-hive")
            engine.counts(repo)
            view = repo.view()
            self.assertEqual((view["behind"], view["ahead"]), (1, 1))
            self.assertEqual([c["subject"] for c in view["incoming"]], ["ben: add notes"])
            self.assertEqual(view["incoming"][0]["author"], "Ben")
            self.assertEqual([c["subject"] for c in view["outgoing"]], ["ana: add mine"])
            self.assertEqual(set(view["outgoing"][0]), {"sha", "subject", "author", "at"})
            fx.git(hive, "pull", "-q", "--rebase")
            fx.git(hive, "push", "-q", "origin", "HEAD:main")
            fx.git(hive, "fetch", "-q")
            engine.counts(repo)
            self.assertEqual((repo.view()["incoming"], repo.view()["outgoing"]), ([], []))


if __name__ == "__main__":
    unittest.main()
