"""Performance budgets of the app server on a large fixture (1,000 tasks, 50 meetings, 500 wiki pages): the p95 of
/api/board and /api/home under 100 ms, and the first data of a fresh server from the warm cache under 300 ms."""

from __future__ import annotations

import importlib.util
import shutil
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

app_server = fx.load("app_server")

COLUMNS = ("inbox", "ready", "active", "review", "meeting", "done", "archive")


def p95(samples: list[float]) -> float:
    ordered = sorted(samples)
    return ordered[max(0, int(round(0.95 * len(ordered))) - 1)]


@unittest.skipUnless(shutil.which("git"), "needs git")
class PerformanceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        cls.world = fx.make_world(Path(cls._tmp.name))
        nf = cls.world["project"] / ".neuroflow"
        for i in range(1000):
            column = COLUMNS[i % len(COLUMNS)]
            fx.write(nf / "tasks" / column / f"task-{i:04d}.md",
                     fx.task_text(f"Task number {i}", column, "ana" if i % 3 else "ben", f"2026-12-{1 + i % 28:02d}"))
        for i in range(50):
            fx.write(nf / "meetings" / f"2026-{1 + i % 12:02d}-{1 + i % 28:02d}-m{i}.md",
                     f"---\ntitle: Meeting {i}\ndate: 2026-{1 + i % 12:02d}-{1 + i % 28:02d}T10:00:00\n---\n\n## Notes\n")
        for i in range(500):
            fx.write(nf / "wiki" / "concepts" / f"page-{i:03d}.md",
                     f"# Page {i}\n\nSee [[concepts/page-{(i + 1) % 500:03d}]] and [[concepts/page-{(i + 7) % 500:03d}]].\n")

    @classmethod
    def tearDownClass(cls) -> None:
        cls._tmp.cleanup()

    def server(self):
        app = app_server.App(self.world["home"], root=self.world["project"], sync=False, agent=None)
        app.start(port=0)
        return app, fx.Client(app.port, app.token, app.default_ctx.id)

    def timed(self, client, path: str, n: int) -> list[float]:
        out = []
        for _ in range(n):
            started = time.perf_counter()
            status, _, data = client.raw("GET", path)
            out.append((time.perf_counter() - started) * 1000)
            self.assertEqual(status, 200, data[:200])
        return out

    def test_board_and_home_p95_under_100_ms(self) -> None:
        app, client = self.server()
        try:
            status, board = client.get("/api/board?level=project")
            self.assertEqual(len(board["cards"]), 1002)
            client.get("/api/home")
            client.get("/api/wiki?level=project")
            client.get("/api/meetings?level=project")
            results = {}
            for path in ("/api/board?level=project", "/api/home", "/api/wiki?level=project", "/api/meetings?level=project"):
                samples = self.timed(client, path, 60)
                results[path] = (p95(samples), sum(samples) / len(samples))
            report = ", ".join(f"{p} p95 {v[0]:.1f} ms (mean {v[1]:.1f})" for p, v in results.items())
            print(f"\n[perf] {report}", file=sys.stderr)
            self.assertLess(results["/api/board?level=project"][0], 100)
            self.assertLess(results["/api/home"][0], 100)
        finally:
            app.close()

    def test_a_fresh_server_serves_its_first_data_from_the_warm_cache(self) -> None:
        app, client = self.server()
        try:
            client.get("/api/board?level=project")  # fills the disk cache
        finally:
            app.close()
        app, client = self.server()
        try:
            started = time.perf_counter()
            status, _, _ = client.raw("GET", "/api/board?level=project")
            first = (time.perf_counter() - started) * 1000
            self.assertEqual(status, 200)
            self.assertEqual(app.data.stats["disk_hits"], 1)
            print(f"\n[perf] first board from the warm cache: {first:.1f} ms", file=sys.stderr)
            self.assertLess(first, 300)
        finally:
            app.close()


if __name__ == "__main__":
    unittest.main()
