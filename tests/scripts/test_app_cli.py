"""Tests for skills/phase-app/scripts/app.py: open, status and stop with a real detached server on a free port, a
stale state file, a port in use, the shared screen, and the warm-start budget (open under 1 s). Temp home only."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import socket
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("app_fixtures", HERE / "app_fixtures.py")
fx = importlib.util.module_from_spec(_spec)
sys.modules["app_fixtures"] = fx
_spec.loader.exec_module(fx)

app = fx.load("app")


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class LifecycleTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.base = Path(self._tmp.name).resolve()  # app.py reports the real path
        self.home = self.base / "home"
        self.home.mkdir()
        self.project = self.base / "work" / "study"
        fx.write(self.project / ".neuroflow" / "project_config.md",
                 "---\nnf_schema: 1\nproject_name: Study\nactive_phase: ideation\n---\n")

    def tearDown(self) -> None:
        self.cli("stop")
        self._tmp.cleanup()

    def cli(self, *args: str) -> tuple[int, dict]:
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            code = app.main([args[0], "--home", str(self.home), "--json", *args[1:]])
        text = out.getvalue()
        return code, json.loads(text) if text.strip() else {}

    def open(self, *extra: str) -> tuple[int, dict]:
        return self.cli("open", "--root", str(self.project), "--no-browser", *extra)

    def test_open_status_stop(self) -> None:
        self.assertEqual(self.cli("status"), (1, {"running": False}))
        port = free_port()
        code, opened = self.open("--port", str(port))
        self.assertEqual(code, 0, opened)
        self.assertTrue(opened["started"])
        self.assertEqual(opened["port"], port)
        self.assertIn(f"http://127.0.0.1:{port}/auth?t=", opened["url"])
        self.assertTrue(opened["url"].endswith(f"&ctx={opened['context']}"))
        self.assertEqual(opened["project"], str(self.project))
        token = (self.home / ".neuroflow" / "app" / "token").read_text(encoding="utf-8").strip()
        self.assertIn(token, opened["url"])
        code, status = self.cli("status")
        self.assertEqual((code, status["pid"], status["port"]), (0, opened["pid"], port))
        client = fx.Client(port, token, opened["context"])
        ctx = client.get("/api/context")[1]
        self.assertEqual(ctx["project"]["name"], "Study")
        code, stopped = self.cli("stop")
        self.assertEqual((code, stopped["stopped"]), (0, True))
        self.assertFalse(app.pid_alive(opened["pid"]))
        self.assertFalse((self.home / ".neuroflow" / "app" / "state.json").exists())
        self.assertEqual(self.cli("stop")[0], 1, "nothing left to stop")

    def test_a_warm_open_reuses_the_server_within_a_second(self) -> None:
        code, first = self.open("--port", str(free_port()))
        self.assertEqual(code, 0, first)
        started = time.perf_counter()
        code, second = self.open()
        elapsed = time.perf_counter() - started
        self.assertEqual(code, 0)
        self.assertFalse(second["started"])
        self.assertEqual(second["pid"], first["pid"])
        self.assertLess(elapsed, 1.0, f"warm open took {elapsed:.3f} s")
        print(f"\n[perf] app.py open, warm: {elapsed * 1000:.0f} ms (in process); cold: {first['ms']} ms", file=sys.stderr)

    def test_a_stale_state_file_is_cleared(self) -> None:
        state = self.home / ".neuroflow" / "app" / "state.json"
        fx.write(state, json.dumps({"pid": 2 ** 22 + 12345, "port": free_port()}))
        self.assertEqual(self.cli("status")[0], 1)
        self.assertFalse(state.exists(), "a state file whose process is gone is removed")
        code, opened = self.open("--port", str(free_port()))
        self.assertEqual(code, 0, opened)
        self.assertTrue(opened["started"])

    def test_a_port_in_use_moves_to_the_next(self) -> None:
        with socket.socket() as busy:
            busy.bind(("127.0.0.1", 0))
            busy.listen(1)
            taken = busy.getsockname()[1]
            code, opened = self.open("--port", str(taken))
            self.assertEqual(code, 0, opened)
            self.assertNotEqual(opened["port"], taken)

    def test_offline_starts_a_server_that_sends_nothing_and_turns_a_running_one_offline(self) -> None:
        code, opened = self.open("--port", str(free_port()), "--offline")
        self.assertEqual(code, 0, opened)
        self.assertTrue(opened["offline"])
        token = (self.home / ".neuroflow" / "app" / "token").read_text(encoding="utf-8").strip()
        client = fx.Client(opened["port"], token, opened["context"])
        self.assertTrue(client.get("/api/sync")[1]["offline"], "started offline")
        self.assertEqual(client.post("/api/sync/offline", {"on": False})[1], {"offline": False})
        code, again = self.open("--offline")
        self.assertFalse(again["started"])
        self.assertTrue(client.get("/api/sync")[1]["offline"], "a running server goes offline too")
        code, plain = self.open()
        self.assertFalse(plain["offline"])
        self.assertTrue(client.get("/api/sync")[1]["offline"], "a plain open never switches it back online")

    def test_the_shared_screen_has_its_own_context(self) -> None:
        code, normal = self.open("--port", str(free_port()))
        code, screen = self.open("--screen")
        self.assertEqual(code, 0)
        self.assertEqual(screen["context"], normal["context"] + "-s")
        token = (self.home / ".neuroflow" / "app" / "token").read_text(encoding="utf-8").strip()
        status, headers, _ = fx.Client(screen["port"]).raw("GET", f"/auth?t={token}&ctx={screen['context']}")
        self.assertEqual(headers["location"], f"/?ctx={screen['context']}&screen=1")

    def test_open_outside_a_project_and_usage_errors(self) -> None:
        elsewhere = self.base / "elsewhere"
        elsewhere.mkdir()
        fx.git(elsewhere, "init", "-q")  # the walk-up stops at a repository's root: nothing above the temp folder counts
        code, opened = self.cli("open", "--root", str(elsewhere), "--no-browser", "--port", str(free_port()))
        self.assertEqual(code, 0, opened)
        self.assertIsNone(opened["project"])
        self.assertTrue(opened["context"].startswith("none"))
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(app.main(["nonsense"]), 2)


class IdleTest(unittest.TestCase):
    def test_the_server_stops_after_the_idle_time_without_a_window(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            server = fx.load("app_server").App(Path(tmp) / "home", idle_seconds=0.3, sync=False)
            server.start(port=0)
            try:
                deadline = time.monotonic() + 5
                while not server.stopping.is_set() and time.monotonic() < deadline:
                    time.sleep(0.05)
                self.assertTrue(server.stopping.is_set(), "stopped on its own")
            finally:
                server.close()


if __name__ == "__main__":
    unittest.main()


class BridgeFileTest(unittest.TestCase):
    """requests.jsonl: every writer appends under one lock; `app.py mark` records a take or a dismissal."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.home = Path(self._tmp.name)
        self.server = fx.load("app_server")
        self.path = self.server.app_dir(self.home) / "requests.jsonl"

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def run_app(self, *args: str) -> tuple[int, dict]:
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            code = app.main([*args, "--home", str(self.home), "--json"])
        return code, json.loads(out.getvalue())

    def lines(self) -> list[dict]:
        return [json.loads(line) for line in self.path.read_text(encoding="utf-8").splitlines()]

    def test_mark_appends_the_status_line(self) -> None:
        self.server.append_request(self.home, {"id": "r-1", "at": self.server.utc_iso(), "command": "/neuroflow:tasks",
                                               "context": "c", "project": None, "status": "pending"})
        code, result = self.run_app("mark", "--id", "r-1", "--status", "taken", "--by", "mod")
        self.assertEqual((code, result["marked"]), (0, True))
        rows = self.lines()
        self.assertEqual([(r["id"], r["status"]) for r in rows], [("r-1", "pending"), ("r-1", "taken")])
        self.assertEqual(rows[-1]["by"], "mod")
        self.assertFalse((self.server.app_dir(self.home) / "requests.lock").exists(), "the lock is released")

    def test_mark_of_an_unknown_request(self) -> None:
        code, result = self.run_app("mark", "--id", "r-nope", "--status", "dismissed")
        self.assertEqual((code, result["marked"]), (1, False))
        code, result = self.run_app("mark", "--id", "r-nope", "--status", "taken", "--if-pending")
        self.assertEqual((code, result["why"]), (1, "gone"))

    def test_only_one_session_claims_a_request(self) -> None:
        self.server.append_request(self.home, {"id": "r-2", "at": self.server.utc_iso(), "command": "/neuroflow:app --ask t-1",
                                               "context": "c", "project": None, "status": "pending"})
        code, result = self.run_app("mark", "--id", "r-2", "--status", "taken", "--by", "mod", "--if-pending")
        self.assertEqual((code, result["marked"], result["status"]), (0, True, "taken"))
        code, result = self.run_app("mark", "--id", "r-2", "--status", "taken", "--by", "mod", "--if-pending")
        self.assertEqual((code, result["marked"], result["why"]), (1, False, "settled"), "the second session runs nothing")
        self.assertEqual([r["status"] for r in self.lines()], ["pending", "taken"])
        self.assertFalse((self.server.app_dir(self.home) / "requests.lock").exists(), "the lock is released")

    def test_concurrent_writers_lose_no_line(self) -> None:
        import threading
        def write(n: int) -> None:
            for i in range(25):
                self.server.append_request(self.home, {"id": f"r-{n}-{i}", "at": self.server.utc_iso(), "status": "pending"})
        threads = [threading.Thread(target=write, args=(n,)) for n in range(6)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(len(self.lines()), 150)

    def test_compaction_drops_only_old_handled_requests(self) -> None:
        old = "2020-01-01T00:00:00Z"
        rows = [
            {"id": "r-old", "at": old, "status": "pending"}, {"id": "r-old", "at": old, "status": "taken"},
            {"id": "r-waiting", "at": old, "status": "pending"},
            {"id": "r-new", "at": self.server.utc_iso(), "status": "pending"},
            {"id": "r-new", "at": self.server.utc_iso(), "status": "dismissed"},
        ]
        self.path.parent.mkdir(parents=True)
        self.path.write_text("".join(json.dumps(r) + "\n" for r in rows) + "not json\n", encoding="utf-8")
        with self.server.requests_lock(self.home):
            dropped = self.server.compact_requests(self.home)
        self.assertEqual(dropped, 2)
        self.assertEqual([(r["id"], r["status"]) for r in self.lines()],
                         [("r-waiting", "pending"), ("r-new", "pending"), ("r-new", "dismissed")])

    def test_a_stale_lock_is_taken_over(self) -> None:
        lock = self.server.app_dir(self.home) / "requests.lock"
        lock.parent.mkdir(parents=True)
        lock.write_text("", encoding="utf-8")
        past = time.time() - 60
        import os
        os.utime(lock, (past, past))
        self.server.append_request(self.home, {"id": "r-1", "at": self.server.utc_iso(), "status": "pending"})
        self.assertEqual(len(self.lines()), 1)
