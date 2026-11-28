"""app_areas.py: the app's areas (meetings, team, knowledge, lab, AI) add API routes without touching the server.

Each `app_area_<name>.py` beside this file is an area. It declares

    ROUTES = {
        ("GET", "/api/meetings/live"): live_state,       # fn(app, ctx, query, body) -> dict (JSON)
        ("POST", "/api/meetings/live"): live_append,
    }

and may declare `PATTERNS = [("GET", r"^/api/lounge/(?P<room>[a-z0-9-]+)$", fn)]` for paths with parameters (the
match's groups come as keyword arguments), and may declare `start(app)`, which the server calls once it listens (a
background loop of its own: it must return at once and stop when `app.stopping` is set). A handler raises
app_data.DataError(status, message) for an error and returns the JSON body otherwise; `app.hub.publish({"type": ..., ...})` sends an SSE event, `app.engine.append(...)`
writes a live-sync line, `app.data` reads levels, and every write goes through the existing scripts. The same rules
as the core routes hold: GET reads only, POST checks nothing itself that the server already checked (token, Host,
Origin, body size), and a handler never echoes markup it made.

Areas load once, in name order; two areas claiming one route is a startup error, never a silent override.
"""

from __future__ import annotations

import importlib.util
import re
import sys
from pathlib import Path
from typing import Callable

HERE = Path(__file__).resolve().parent

Handler = Callable[..., dict]


class AreaError(Exception):
    """Two areas claim the same route, or an area is malformed."""


class Areas:
    def __init__(self, folder: Path = HERE) -> None:
        self.routes: dict[tuple[str, str], tuple[str, Handler]] = {}
        self.patterns: list[tuple[str, re.Pattern, str, Handler]] = []
        self.names: list[str] = []
        self.modules: list = []
        for path in sorted(folder.glob("app_area_*.py")):
            name = path.stem
            spec = importlib.util.spec_from_file_location(name, path)
            if spec is None or spec.loader is None:
                raise AreaError(f"cannot load {path.name}")
            module = importlib.util.module_from_spec(spec)
            sys.modules[name] = module
            spec.loader.exec_module(module)
            self.names.append(name)
            self.modules.append(module)
            for key, handler in dict(getattr(module, "ROUTES", {})).items():
                method, route = key
                if method not in ("GET", "POST") or not route.startswith("/api/"):
                    raise AreaError(f"{name}: route {key!r} is not GET/POST under /api/")
                if key in self.routes:
                    raise AreaError(f"{name}: {method} {route} is already {self.routes[key][0]}'s")
                self.routes[key] = (name, handler)
            for method, pattern, handler in list(getattr(module, "PATTERNS", [])):
                self.patterns.append((method, re.compile(pattern), name, handler))

    def start(self, app) -> None:
        """Each area's `start(app)`, once the server listens; one that fails never stops the server."""
        for module in self.modules:
            begin = getattr(module, "start", None)
            if callable(begin):
                try:
                    begin(app)
                except Exception as exc:  # noqa: BLE001
                    print(f"app: {module.__name__}.start failed: {exc}", file=sys.stderr)

    def find(self, method: str, path: str) -> tuple[Handler, dict] | None:
        """The handler for a request, and the keyword arguments a pattern route captured."""
        found = self.routes.get((method, path))
        if found is not None:
            return found[1], {}
        for m, pattern, _name, handler in self.patterns:
            if m == method:
                match = pattern.match(path)
                if match:
                    return handler, match.groupdict()
        return None
