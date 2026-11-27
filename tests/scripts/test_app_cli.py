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
        self.base = Path(self._tmp.name)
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
