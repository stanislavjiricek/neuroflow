"""Tests for skills/phase-app/scripts/app_areas.py: areas add routes; a clash is a startup error."""

from __future__ import annotations

import importlib.util
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("app_fixtures", HERE / "app_fixtures.py")
fx = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = fx
_spec.loader.exec_module(fx)
areas = fx.load("app_areas")


class AreasTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.folder = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def area(self, name: str, body: str) -> None:
        (self.folder / f"app_area_{name}.py").write_text(textwrap.dedent(body), encoding="utf-8")

    def test_routes_and_patterns_are_found(self) -> None:
        self.area("one", """
            def hello(app, ctx, query, body):
                return {"hello": True}
            def room(app, ctx, query, body, room):
                return {"room": room}
            ROUTES = {("GET", "/api/hello"): hello}
            PATTERNS = [("GET", r"^/api/rooms/(?P<room>[a-z0-9-]+)$", room)]
        """)
        found = areas.Areas(self.folder)
        handler, params = found.find("GET", "/api/hello")
        self.assertEqual(handler(None, None, {}, {}, **params), {"hello": True})
        handler, params = found.find("GET", "/api/rooms/eeg-lab")
        self.assertEqual(handler(None, None, {}, {}, **params), {"room": "eeg-lab"})
        self.assertIsNone(found.find("POST", "/api/hello"))
        self.assertIsNone(found.find("GET", "/api/rooms/../x"))

    def test_two_areas_claiming_one_route_fail_at_startup(self) -> None:
        for name in ("a", "b"):
            self.area(name, """
                ROUTES = {("GET", "/api/same"): lambda app, ctx, query, body: {}}
            """)
        with self.assertRaises(areas.AreaError):
            areas.Areas(self.folder)

    def test_a_route_outside_the_api_is_refused(self) -> None:
        self.area("bad", """
            ROUTES = {("GET", "/etc/passwd"): lambda app, ctx, query, body: {}}
        """)
        with self.assertRaises(areas.AreaError):
            areas.Areas(self.folder)

    def test_the_shipped_areas_load(self) -> None:
        areas.Areas()  # whatever app_area_*.py the plugin ships must load without a clash


if __name__ == "__main__":
    unittest.main()
