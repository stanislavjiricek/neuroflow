"""app_data.py: what the neuroflow app reads, at every level, through the scripts that already read it.

The app never parses a neuroflow file a second way: boards come from tasks.py, cards and the registry from projects.py,
news from news.py, search from recall.py, glia from glia.py, meetings through meeting_close.py's parsers and
nf_check.py's frontmatter reader. This module adds only what the app needs on top: levels per context, change
signatures, the warm cache (memory and ~/.neuroflow/app/cache/) and JSON that never carries markup a browser runs.

Levels: `project` (<project>/.neuroflow), `flowie` (~/.neuroflow/flowie), `hive:{folder}` (~/.neuroflow/hives/{folder}).
A context is the folder the app was opened in (neuroflow-core → Finding the project), and whether it is a shared screen:
a shared screen never reads the flowie, sessions or settings.

Standard library only; Python 3.10+.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import re
import sys
import threading
import time
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parents[2]
CORE = PLUGIN / "skills" / "neuroflow-core" / "scripts"
SCRIPTS = {
    "tasks": CORE / "tasks.py",
    "projects": CORE / "projects.py",
    "news": CORE / "news.py",
    "recall": CORE / "recall.py",
    "nf_check": CORE / "nf_check.py",
    "scaffold": CORE / "scaffold.py",
    "merge_task": CORE / "merge_task.py",
    "glia": PLUGIN / "skills" / "phase-glia" / "scripts" / "glia.py",
    "meeting_close": PLUGIN / "skills" / "phase-meeting" / "scripts" / "meeting_close.py",
}

# What each change category watches, relative to a level's root; a project also has its memory and glia.
CATEGORIES = {
    "board": ("tasks",),
    "meeting": ("meetings", "app/live"),
    "wiki": ("wiki",),
    "chat": ("app/lounge",),
    "settings": ("app/settings.json",),
    "project": ("project_config.md", "timeline.md", "reasoning", "ethics/status.md", "preregistration/status.md",
                "sessions"),
    "glia": ("glia/rules.json", "glia/local/status.json"),
    # Read by the home view only, never turned into events:
    "registry": ("projects/projects.json",),  # a flowie's or hive's project cards
    "local": ("local-projects.json",),  # ~/.neuroflow: this machine's project folders
}
EVENT_CATEGORIES = ("board", "meeting", "wiki", "chat", "settings", "project", "glia")
PROJECT_ONLY = ("project", "glia")
SKIP_DIRS = {".git", "__pycache__", "node_modules", ".pending", "raw", "rawdata", "sourcedata"}
USER_KEYS = {
    "default_mode": ("teacher", "executor", "critic"),
    "task_finish": ("learn", "meeting", "done", "ask"),
    "wiki_auto": ("ask", "off"),
    "app_presence": ("on", "off"),
    "app_live": "list",  # the hives (org/repo) this person allows live sync for (neuroflow-core → Live sync)
}
ORG_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
FILE_RE = re.compile(r"^[A-Za-z0-9][\w.-]{0,150}\.md$")
LINK_RE = re.compile(r"\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]")
SESSION_RE = re.compile(r"^##\s+(\d{1,2}:\d{2})\s+[—-]\s+\[([^\]]+)\]\s+(.*)$")
MAX_SETTINGS = 64 * 1024


class DataError(Exception):
    """An answer the API gives as {error, finding?} with an HTTP status."""

    def __init__(self, status: int, message: str, finding: str | None = None) -> None:
        super().__init__(message)
        self.status, self.message, self.finding = status, message, finding


_modules: dict[str, object] = {}
_modules_lock = threading.Lock()


def script(name: str):
    """One of neuroflow's scripts, loaded by path once (the one executable home of what it does)."""
    with _modules_lock:
        if name not in _modules:
            spec = importlib.util.spec_from_file_location(f"nf_app_{name}", SCRIPTS[name])
            module = importlib.util.module_from_spec(spec)
            sys.modules[spec.name] = module  # dataclasses look their module up while the file runs
            spec.loader.exec_module(module)
            _modules[name] = module
        return _modules[name]


# ── JSON that a browser never runs ──────────────────────────────────────────────────────────────

def encode(obj) -> bytes:
    """JSON with <, > and & escaped (\\u003c …): the text is unchanged once parsed, and no response body can be
    read as markup, even opened directly in a browser."""
    text = json.dumps(obj, ensure_ascii=False, separators=(",", ":"), default=str)
    return text.replace("&", "\\u0026").replace("<", "\\u003c").replace(">", "\\u003e").encode("utf-8")


def iso_mtime(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def read_text(path: Path) -> str | None:
    try:
        return path.read_bytes().decode("utf-8-sig", errors="replace")
    except OSError:
        return None


def read_json(path: Path, default=None):
    text = read_text(path)
    if text is None:
        return default
    try:
        return json.loads(text)
    except ValueError:
        return default


def write_json_atomic(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_bytes((json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
    os.replace(tmp, path)


# ── contexts and levels ─────────────────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class Context:
    id: str
    root: Path | None  # the project root, or None outside a project
    screen: bool = False


@dataclass
class Level:
    key: str  # project | flowie | hive:{folder}
    kind: str  # project | flowie | hive
    root: Path  # where tasks/, meetings/, wiki/ live
    repo: Path  # the git work tree
    name: str
    org_repo: str | None = None


def context_id(root: Path | None, screen: bool) -> str:
    """A stable id for a folder (the same folder always gets the same id, so a bookmark keeps working)."""
    base = "none" if root is None else hashlib.sha256(str(root).lower().encode("utf-8")).hexdigest()[:12]
    return base + ("-s" if screen else "")


def find_project(start: Path, home: Path) -> Path | None:
    """neuroflow-core → Finding the project, through scaffold.py's walk-up."""
    try:
        return script("scaffold").find_project_root(start.resolve(), home)
    except OSError:
        return None


class AppData:
    def __init__(self, home: Path, plugin: Path = PLUGIN, cache_dir: Path | None = None, sig_ttl: float = 1.0,
                 clock=time.time, today=None) -> None:
        self.home = home
        self.plugin = plugin
        self.cache_dir = cache_dir if cache_dir is not None else home / ".neuroflow" / "app" / "cache"
        self.sig_ttl = sig_ttl
        self.clock = clock
        self._today = today
        self._lock = threading.RLock()
        self._sigs: dict[tuple[str, str], tuple[float, str, dict]] = {}
        self._cache: dict[str, tuple[tuple, bytes]] = {}
        self._ttl_cache: dict[str, tuple[float, object]] = {}
        self.stats = {"hits": 0, "disk_hits": 0, "misses": 0}

    # ── basics ──

    def today(self) -> date:
        return self._today() if callable(self._today) else (self._today or datetime.now().astimezone().date())

    def user(self) -> dict[str, str]:
        return script("news").read_user(self.home)

    def user_list(self, key: str) -> list[str]:
        """A user.yaml list in either form (inline [a, b] or one `- a` per line)."""
        text = read_text(self.home / ".neuroflow" / "user.yaml") or ""
        lines = text.replace("\r\n", "\n").split("\n")
        for i, line in enumerate(lines):
            match = re.match(rf"^{re.escape(key)}:\s*(.*?)\s*(?:#.*)?$", line)
            if not match:
                continue
            value = match.group(1)
            if value.startswith("["):
                return [item.strip().strip("'\"") for item in value.strip("[]").split(",") if item.strip()]
            if value:
                return [value.strip("'\"")]
            out = []
            for item in lines[i + 1:]:
                m = re.match(r"^\s+-\s+(.*?)\s*$", item)
                if not m:
                    break
                out.append(m.group(1).strip("'\""))
            return out
        return []

    def handle(self) -> str | None:
        return self.user().get("flowie_handle") or None

    def version(self) -> str | None:
        data = read_json(self.plugin / ".claude-plugin" / "plugin.json", {}) or {}
        return data.get("version")

    def flowie_root(self) -> Path:
        return self.home / ".neuroflow" / "flowie"

    def hive_levels(self) -> list[Level]:
        out = []
        for lv in script("projects").hive_levels(self.home):
            out.append(Level(f"hive:{lv.name}", "hive", lv.root, lv.root, self.hive_name(lv.root, lv.name), lv.repo))
        return out

    def hive_name(self, root: Path, fallback: str) -> str:
        text = read_text(root / "hive.md") or ""
        fm, body, _ = script("nf_check").split_frontmatter(text)
        if isinstance(fm, dict) and isinstance(fm.get("name"), str) and fm["name"].strip():
            return fm["name"].strip()
        match = re.search(r"^#\s+(.+?)\s*$", body or "", re.M)
        return match.group(1) if match else fallback

    def project_config(self, root: Path) -> dict:
        fm, _, _ = script("nf_check").split_frontmatter(read_text(root / ".neuroflow" / "project_config.md") or "")
        return fm if isinstance(fm, dict) else {}

    def card_of(self, root: Path) -> tuple[str | None, object, dict | None]:
        """(card id, the level holding the card, the card) of a project folder (projects.py linked_id, find_card)."""
        pj = script("projects")
        levels = pj.all_levels(self.home)
        card_id = pj.linked_id(self.home, levels, root)
        if not card_id:
            return None, None, None
        level, card, _ = pj.find_card(levels, card_id)
        return card_id, level, card

    def levels(self, ctx: Context) -> dict[str, Level]:
        out: dict[str, Level] = {}
        hives = self.hive_levels()
        if ctx.root is not None:
            out["project"] = Level("project", "project", ctx.root / ".neuroflow", ctx.root,
                                   str(self.project_config(ctx.root).get("project_name") or ctx.root.name))
        flowie = self.flowie_root()
        if flowie.is_dir() and not ctx.screen:
            out["flowie"] = Level("flowie", "flowie", flowie, flowie, "flowie")
        if ctx.root is None:
            out.update({lv.key: lv for lv in hives})
            return out
        wanted: set[str] = set()
        _, card_level, _ = self.card_of(ctx.root)
        if card_level is not None and getattr(card_level, "kind", "") == "hive":
            wanted.add(f"hive:{card_level.name}")
        hive_repo = str(self.project_config(ctx.root).get("hive_repo") or "").strip()
        if hive_repo:
            pj = script("projects")
            named = pj.hive_for_ref(pj.hive_levels(self.home), f"hive:{hive_repo}")
            if named is not None:
                wanted.add(f"hive:{named.name}")
        for lv in hives:
            if lv.key in wanted:
                out[lv.key] = lv
        return out

    def level(self, ctx: Context, key: str | None) -> Level:
        if not key:
            raise DataError(400, "name the level: project, flowie or hive:{key}")
        if key == "flowie" and ctx.screen:
            raise DataError(403, "the flowie is private: not on a shared screen")
        lv = self.levels(ctx).get(key)
        if lv is None:
            raise DataError(404, f"no level {key!r} here")
        return lv

    # ── signatures and the cache ──

    def scan(self, lv: Level, category: str) -> dict[str, tuple[int, int]]:
        """Every file a category watches at a level: relative path → (mtime_ns, size)."""
        entries: dict[str, tuple[int, int]] = {}
        parts = CATEGORIES[category] if lv.kind == "project" or category not in PROJECT_ONLY else ()

        def walk(folder: Path, rel: str) -> None:
            try:
                with os.scandir(folder) as it:
                    for entry in it:
                        name = entry.name
                        if entry.is_dir(follow_symlinks=False):
                            if name not in SKIP_DIRS:
                                walk(Path(entry.path), f"{rel}{name}/")
                        elif entry.is_file(follow_symlinks=False):
                            st = entry.stat(follow_symlinks=False)
                            entries[f"{rel}{name}"] = (st.st_mtime_ns, st.st_size)
            except OSError:
                return

        for part in parts:
            path = lv.root / part
            if path.is_dir():
                walk(path, f"{part}/")
            elif path.is_file():
                try:
                    st = path.stat()
                    entries[part] = (st.st_mtime_ns, st.st_size)
                except OSError:
                    pass
        return entries

    def signature(self, lv: Level, category: str, force: bool = False) -> tuple[str, dict]:
        key = (str(lv.root), category)
        now = self.clock()
        with self._lock:
            hit = self._sigs.get(key)
            if hit and not force and now - hit[0] < self.sig_ttl:
                return hit[1], hit[2]
        entries = self.scan(lv, category)
        digest = hashlib.sha1(repr(sorted(entries.items())).encode("utf-8")).hexdigest()
        with self._lock:
            self._sigs[key] = (now, digest, entries)
        return digest, entries

    def invalidate(self, lv: Level | None = None) -> None:
        with self._lock:
            if lv is None:
                self._sigs.clear()
            else:
                for key in [k for k in self._sigs if k[0] == str(lv.root)]:
                    del self._sigs[key]

    def cached(self, name: str, deps: list[tuple[Level, str]], compute) -> bytes:
        """The encoded answer for `name`, recomputed only when a file it depends on changed. Kept in memory and in
        ~/.neuroflow/app/cache/, so a fresh server answers at once while nothing changed (the warm cache)."""
        digests = tuple(self.signature(lv, cat)[0] for lv, cat in deps)
        with self._lock:
            hit = self._cache.get(name)
        if hit and hit[0] == digests:
            self.stats["hits"] += 1
            return hit[1]
        disk = self.cache_dir / (hashlib.sha1(name.encode("utf-8")).hexdigest() + ".json")
        stored = read_json(disk)
        if isinstance(stored, dict) and stored.get("name") == name and tuple(stored.get("digests") or ()) == digests \
                and isinstance(stored.get("body"), str):
            body = stored["body"].encode("utf-8")
            with self._lock:
                self._cache[name] = (digests, body)
            self.stats["disk_hits"] += 1
            return body
        self.stats["misses"] += 1
        body = encode(compute())
        with self._lock:
            self._cache[name] = (digests, body)
        try:
            write_json_atomic(disk, {"name": name, "digests": list(digests), "body": body.decode("utf-8")})
        except OSError:
            pass  # the cache is an optimisation: a read-only home still serves
        return body

    def ttl(self, name: str, seconds: float, compute):
        now = self.clock()
        with self._lock:
            hit = self._ttl_cache.get(name)
            if hit and now - hit[0] < seconds:
                return hit[1]
        value = compute()
        with self._lock:
            self._ttl_cache[name] = (now, value)
        return value

    # ── the routes' data ──

    def context(self, ctx: Context) -> dict:
        project = None
        if ctx.root is not None:
            config = self.project_config(ctx.root)
            card_id, _, _ = self.card_of(ctx.root)
            project = {"name": str(config.get("project_name") or ctx.root.name), "card": card_id,
                       "phase": config.get("active_phase"),
                       "glia": (ctx.root / ".neuroflow" / "glia" / "rules.json").is_file()}
        levels = self.levels(ctx)
        return {
            "version": self.version(),
            "context": ctx.id,
            "project": project,
            "flowie": "flowie" in levels,
            "hives": [{"key": lv.key, "name": lv.name, "repo": lv.org_repo} for lv in levels.values() if lv.kind == "hive"],
            "handle": self.handle(),
            "screen": ctx.screen,
            "start": "glia" if project and project["glia"] else ("project" if project else "home"),
        }

    def phases(self) -> list[str]:
        """The 19 phases in the order of neuroflow-core's taxonomy (nf_check reads it), `notes` last, outside the chain."""
        def compute():
            core = read_text(self.plugin / "skills" / "neuroflow-core" / "SKILL.md") or ""
            match = script("nf_check")._PHASES_RE.search(core)
            ids = re.findall(r"`([a-z][\w-]*)`", match.group(1)) if match else []
            ids = [i for i in ids if i not in ("utility", "notes")]
            return ids + ["notes"]
        return self.ttl("phases", 3600, compute)

    def timeline(self, root: Path) -> list[dict]:
        """Rows of timeline.md (`| YYYY-MM-DD | what | phase it gates |`) from today on, soonest first."""
        out, today = [], self.today()
        for line in (read_text(root / ".neuroflow" / "timeline.md") or "").splitlines():
            cells = [c.strip() for c in line.split("|")]
            if len(cells) < 3 or not re.match(r"^\d{4}-\d{2}-\d{2}$", cells[1]):
                continue
            try:
                when = date.fromisoformat(cells[1])
            except ValueError:
                continue
            days = (when - today).days
            if days >= 0:
                out.append({"date": cells[1], "what": cells[2] or "(no description)",
                            "gates": cells[3] if len(cells) > 3 and cells[3] else None, "days_left": days})
        return sorted(out, key=lambda row: row["days_left"])

    def glia_brief(self, root: Path) -> dict:
        rules = (root / ".neuroflow" / "glia" / "rules.json").is_file()
        status = read_json(root / ".neuroflow" / "glia" / "local" / "status.json", {}) or {}
        if not rules:
            return {"set_up": False}
        return {"set_up": True, "on": status.get("machine_on"), "running": bool(status.get("running")),
                "queued": status.get("queued"), "failed_since_seen": (status.get("since_seen") or {}).get("failed"),
                "written_at": status.get("written_at")}

    def home_view(self, ctx: Context) -> bytes:
        plan = self.home_projects(ctx)
        return self.cached(plan["name"], plan["deps"], plan["compute"])

    def home_projects(self, ctx: Context) -> dict:
        pj = script("projects")
        seen: dict[str, dict] = {}
        for entry in pj.local_projects(self.home):
            path = str(entry.get("path") or "")
            if path:
                seen[str(Path(path).expanduser())] = {"id": pj.entry_id(entry)}
        if ctx.root is not None:
            seen.setdefault(str(ctx.root), {"id": None})
        levels = []
        for raw in seen:
            root = Path(raw)
            if (root / ".neuroflow" / "project_config.md").is_file():
                lv = Level("project", "project", root / ".neuroflow", root, root.name)
                levels += [(lv, "board"), (lv, "project"), (lv, "glia")]
        name = f"home|{ctx.id}|" + "|".join(sorted(seen))
        all_levels = pj.all_levels(self.home)
        reg_deps = [(Level(f"reg:{lv.name}", lv.kind, lv.root, lv.root, lv.name), "registry") for lv in all_levels]
        nf_home = self.home / ".neuroflow"
        reg_deps.append((Level("local", "local", nf_home, nf_home, "local"), "local"))

        def compute() -> dict:
            out = []
            for raw, info in seen.items():
                root = Path(raw)
                if not (root / ".neuroflow" / "project_config.md").is_file():
                    continue
                config = self.project_config(root)
                card_id = info.get("id") or pj.linked_id(self.home, all_levels, root)
                level, card, _ = pj.find_card(all_levels, card_id) if card_id else (None, None, [])
                where = None if level is None else ("flowie" if level.kind == "flowie" else f"hive:{level.name}")
                if ctx.screen and where in (None, "flowie"):
                    continue
                tasks = pj.read_board(root / ".neuroflow" / "tasks")
                due = self.timeline(root)
                out.append({
                    "name": str(config.get("project_name") or root.name),
                    "card": card_id,
                    "card_level": where,
                    "status": (card or {}).get("status"),
                    "phase": config.get("active_phase") or (card or {}).get("current_phase"),
                    "next_deadline": due[0] if due else None,
                    "open_tasks": sum(1 for t in tasks if t.get("open")),
                    "glia": self.glia_brief(root),
                    "current": ctx.root is not None and root == ctx.root,
                    **({} if ctx.screen else {"path": str(root)}),
                })
            return {"projects": out}

        return {"deps": levels + reg_deps, "name": name, "compute": compute}

    def project_view(self, ctx: Context) -> dict:
        if ctx.root is None:
            raise DataError(404, "no project here: /app was opened outside a project")
        root, nf = ctx.root, ctx.root / ".neuroflow"
        config = self.project_config(root)
        _, _, card = self.card_of(root)
        current = config.get("active_phase")
        visited = set(card.get("visited_phases") or []) if isinstance(card, dict) and isinstance(card.get("visited_phases"), list) else set()
        visited |= {p for p in self.phases() if (nf / p).is_dir()}
        recommended = config.get("recommended_phases") if isinstance(config.get("recommended_phases"), list) else []
        phases = []
        for pid in self.phases():
            state = "current" if pid == current else "visited" if pid in visited else "recommended" if pid in recommended else "other"
            phases.append({"id": pid, "state": state})
        nfc = script("nf_check")
        integrity = {}
        for name in ("ethics", "preregistration"):
            fm, _, _ = nfc.split_frontmatter(read_text(nf / name / "status.md") or "")
            fm = fm if isinstance(fm, dict) else {}
            keep = ("status", "set_by", "expires", "ai_processing", "frozen_at", "approval_id")
            entry = {k: (str(fm[k]) if fm.get(k) is not None else None) for k in keep if k in fm}
            confirmed = entry.get("set_by") == "person"
            entry["effective"] = entry.get("status") if confirmed or entry.get("status") not in ("approved", "frozen") else "unconfirmed"
            integrity[name] = entry if fm else {"status": None, "effective": None}
        if str(config.get("ethics") or "") == "not-applicable":
            integrity["ethics"]["effective"] = "not-applicable"
        deadlines = self.timeline(root)
        attention = []
        expires = integrity["ethics"].get("expires")
        if expires:
            try:
                left = (date.fromisoformat(expires[:10]) - self.today()).days
                if left < 30:
                    attention.append({"kind": "ethics", "text": f"ethics approval expires {expires[:10]}" if left >= 0
                                      else f"ethics approval expired {expires[:10]}"})
            except ValueError:
                pass
        for row in deadlines:
            if row["days_left"] <= 3:
                attention.append({"kind": "deadline", "text": f"{row['what']} — {row['date']}"})
        for task in script("projects").read_board(nf / "tasks"):
            if task.get("open") and task.get("due"):
                try:
                    if date.fromisoformat(str(task["due"])[:10]) < self.today():
                        attention.append({"kind": "overdue", "text": f"{task['title']} — due {task['due']}",
                                          "slug": task["slug"], "level": "project"})
                except ValueError:
                    pass
        status = read_json(nf / "glia" / "local" / "status.json", {}) or {}
        for line in status.get("attention") or []:
            attention.append({"kind": "glia", "text": str(line)})
        decisions = self.decisions(root, None, 10)
        sessions = [] if ctx.screen else self.sessions(root, 10)
        return {"name": str(config.get("project_name") or root.name), "phase": current, "phases": phases,
                "integrity": integrity, "deadlines": deadlines, "needs_attention": attention,
                "decisions": decisions, "sessions": sessions}

    def decisions(self, root: Path, phase: str | None, limit: int) -> list[dict]:
        folder = root / ".neuroflow" / "reasoning"
        files = [folder / f"{phase}.jsonl", folder / f"{phase}.json"] if phase else \
            sorted(list(folder.glob("*.jsonl")) + list(folder.glob("*.json")))
        out = []
        for path in files:
            text = read_text(path)
            if text is None:
                continue
            rows: list = []
            if path.suffix == ".jsonl":
                for line in text.splitlines():
                    try:
                        rows.append(json.loads(line))
                    except ValueError:
                        continue
            else:
                data = read_json(path, [])
                rows = data if isinstance(data, list) else []
            for row in rows:
                if isinstance(row, dict):
                    out.append({"phase": path.stem, **{k: row.get(k) for k in ("statement", "source", "reasoning", "date", "at") if k in row}})
        return out[-limit:][::-1]

    def sessions(self, root: Path, limit: int) -> list[dict]:
        out = []
        for path in sorted((root / ".neuroflow" / "sessions").glob("*.md"))[-7:]:
            for line in (read_text(path) or "").splitlines():
                match = SESSION_RE.match(line)
                if match:
                    out.append({"date": path.stem, "time": match.group(1), "phase": match.group(2), "text": match.group(3)})
        return out[-limit:][::-1]

    def board(self, ctx: Context, key: str) -> bytes:
        lv = self.level(ctx, key)
        handle = self.handle()

        def compute() -> dict:
            result = script("tasks").board(lv.kind, lv.root, self.home)
            config = read_json(lv.root / "tasks" / "config.json", {}) or {}
            labels = {str(c.get("id", "")).lower(): c for c in config.get("columns", []) if isinstance(c, dict)}
            result["columns"] = [{"id": cid, "label": (labels.get(cid) or {}).get("label") or cid,
                                  "closed": cid in ("done", "archive") or bool((labels.get(cid) or {}).get("archive")),
                                  "archive": cid == "archive" or bool((labels.get(cid) or {}).get("archive"))}
                                 for cid in result["columns"]]
            for card in result["cards"]:
                card["own"] = bool(handle) and card.get("owner") == handle
            result["level"] = lv.key
            return result

        deps = [(lv, "board")]
        if lv.kind == "flowie":
            deps += [(h, "board") for h in self.hive_levels()]
        return self.cached(f"board|{lv.root}|{handle}", deps, compute)

    def meetings(self, ctx: Context, key: str) -> bytes:
        lv = self.level(ctx, key)

        def compute() -> dict:
            out = []
            folder = lv.root / "meetings"
            for path in sorted(folder.glob("*.md")) if folder.is_dir() else []:
                if path.name.lower() in ("tensions.md", "flow.md", "readme.md"):
                    continue
                out.append(self.meeting_facts(lv, path))
            out.sort(key=lambda m: str(m.get("date") or ""), reverse=True)
            return {"level": lv.key, "meetings": out}

        return self.cached(f"meetings|{lv.root}", [(lv, "meeting")], compute)

    def meeting_facts(self, lv: Level, path: Path) -> dict:
        fm, _, _ = script("nf_check").split_frontmatter(read_text(path) or "")
        fm = fm if isinstance(fm, dict) else {}
        attendees = fm.get("attendees") if isinstance(fm.get("attendees"), list) else []
        names = [str(a.get("name")) for a in attendees if isinstance(a, dict) and a.get("name")]
        names += [str(a) for a in attendees if isinstance(a, str) and "@" not in a]
        live = lv.root / "app" / "live" / path.stem
        return {"file": path.name, "title": str(fm.get("title") or path.stem),
                "date": str(fm["date"]) if fm.get("date") else None,
                "duration": fm.get("duration"), "location": fm.get("location") or None,
                "tags": fm.get("tags") if isinstance(fm.get("tags"), list) else [],
                "closed": str(fm.get("closed") or "") or None, "template": fm.get("template"),
                "attendees": names, "live": live.is_dir()}

    def meeting(self, ctx: Context, key: str, file: str | None) -> dict:
        lv = self.level(ctx, key)
        if not file or not FILE_RE.match(file):
            raise DataError(400, "file must be a meeting file name (name.md)")
        path = lv.root / "meetings" / file
        if not path.is_file():
            raise DataError(404, f"no meeting {file} at {lv.key}")
        mc = script("meeting_close")
        text = read_text(path) or ""
        _, body, _ = script("nf_check").split_frontmatter(text)
        lines = text.splitlines()
        items = []
        section = mc.find_section(lines, "Action Items")
        if section:
            for idx in range(*section):
                match = mc.CHECKBOX_RE.match(lines[idx])
                if match:
                    items.append({"line": idx + 1, "done": match.group(1) != " ", "text": match.group(2)})
        events = []
        live = lv.root / "app" / "live" / path.stem
        for log in sorted(live.glob("*.jsonl")) if live.is_dir() else []:
            for line in (read_text(log) or "").splitlines():
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if isinstance(row, dict):
                    events.append({**row, "by": log.stem})
        events.sort(key=lambda e: str(e.get("at") or ""))
        return {"level": lv.key, **self.meeting_facts(lv, path), "body": body, "action_items": items,
                "live_events": events}

    def wiki_root(self, lv: Level) -> Path:
        return lv.root / "wiki"

    def wiki(self, ctx: Context, key: str) -> bytes:
        lv = self.level(ctx, key)

        def compute() -> dict:
            root, pages = self.wiki_root(lv), []
            nfc = script("nf_check")
            for path in sorted(root.rglob("*.md")) if root.is_dir() else []:
                rel = path.relative_to(root).as_posix()
                if any(part in SKIP_DIRS for part in rel.split("/")[:-1]):
                    continue
                text = read_text(path) or ""
                fm, body, _ = nfc.split_frontmatter(text)
                title = (fm or {}).get("title") if isinstance(fm, dict) else None
                heading = re.search(r"^#\s+(.+?)\s*$", body or "", re.M)
                try:
                    mtime = path.stat().st_mtime
                except OSError:
                    mtime = 0
                pages.append({"path": rel, "title": str(title or (heading.group(1) if heading else path.stem)),
                              "links": sorted({m.group(1).strip() for m in LINK_RE.finditer(body or "")}),
                              "updated": iso_mtime(mtime), "bytes": len(text.encode("utf-8"))})
            return {"level": lv.key, "pages": pages}

        return self.cached(f"wiki|{lv.root}", [(lv, "wiki")], compute)

    def safe_rel(self, base: Path, rel: str | None, suffix: str = ".md") -> Path:
        """A path parameter inside `base`, or a 400: no absolute path, drive, backslash, `..`, NUL or hidden part."""
        if not rel or len(rel) > 300 or "\x00" in rel or "\\" in rel or rel.startswith("/") or re.match(r"^[A-Za-z]:", rel):
            raise DataError(400, "path must be a relative path inside the level")
        parts = rel.split("/")
        if any(p in ("", ".", "..") or p.startswith(".") or p in SKIP_DIRS for p in parts):
            raise DataError(400, "path must be a relative path inside the level")
        if not rel.endswith(suffix):
            raise DataError(400, f"path must name a {suffix} file")
        path = (base / rel).resolve()
        try:
            path.relative_to(base.resolve())
        except ValueError:
            raise DataError(400, "path must be a relative path inside the level") from None
        return path

    def wiki_page(self, ctx: Context, key: str, rel: str | None) -> dict:
        lv = self.level(ctx, key)
        path = self.safe_rel(self.wiki_root(lv), rel)
        text = read_text(path)
        if text is None:
            raise DataError(404, f"no wiki page {rel}")
        fm, body, _ = script("nf_check").split_frontmatter(text)
        return {"level": lv.key, "path": rel, "frontmatter": fm if isinstance(fm, dict) else {}, "body": body,
                "links": sorted({m.group(1).strip() for m in LINK_RE.finditer(body or "")})}

    def search(self, ctx: Context, q: str | None, scope: str | None, k: int = 12) -> dict:
        q = (q or "").strip()
        if not q or len(q) > 200:
            raise DataError(400, "q must be 1-200 characters")
        scope = scope or ("project" if ctx.root is not None else "all")
        allowed = ("project", "hive") if ctx.screen else ("project", "hive", "flowie", "all")
        if scope not in allowed:
            raise DataError(403 if ctx.screen else 400, f"scope must be one of {', '.join(allowed)}")
        rc = script("recall")
        if not rc.fts5_available():
            raise DataError(503, "this Python's SQLite has no FTS5: search cannot run here", "fts5-missing")
        index = self.home / ".neuroflow" / "index" / "recall.sqlite"
        started = time.perf_counter()
        try:
            con = rc.connect(index, 0.1)
            try:
                try:
                    rc.refresh(con, ctx.root, self.home, started + 0.25)
                    con.commit()
                except rc.sqlite3.OperationalError:
                    con.rollback()
                hits = rc.search(con, q, scope, ctx.root, k, None, 0.0, 1)
            finally:
                con.close()
        except rc.sqlite3.Error as exc:
            raise DataError(503, f"the recall index could not be read: {exc}") from exc
        return {"query": q, "scope": scope, "hits": hits, "ms": round((time.perf_counter() - started) * 1000)}

    def glia(self, ctx: Context) -> dict:
        if ctx.root is None:
            raise DataError(404, "glia runs in a project: /app was opened outside one")
        root = ctx.root
        if not (root / ".neuroflow" / "glia" / "rules.json").is_file():
            return {"set_up": False, "attention": ["glia is not set up in this project — /neuroflow:glia --add"]}

        def compute():
            gl = script("glia")
            status = gl.build_status(gl.Ctx(home=self.home), root)
            return {"set_up": True, **status, "attention": gl.attention(status)}
        return self.ttl(f"glia|{root}", 3.0, compute)

    def reasoning(self, ctx: Context, phase: str | None) -> dict:
        if ctx.root is None:
            raise DataError(404, "no project here")
        if phase is not None and phase not in (*self.phases(), "general"):
            raise DataError(400, f"unknown phase {phase!r}")
        return {"phase": phase, "entries": self.decisions(ctx.root, phase, 200)}

    def commands(self) -> dict:
        def compute():
            nfc, out = script("nf_check"), []
            for path in sorted((self.plugin / "commands").glob("*.md")):
                fm, _, _ = nfc.split_frontmatter(read_text(path) or "")
                if isinstance(fm, dict) and fm.get("name"):
                    out.append({"name": str(fm["name"]), "description": str(fm.get("description") or ""),
                                "phase": fm.get("phase"), "argument_hint": fm.get("argument-hint")})
            return {"commands": out}
        return self.ttl("commands", 3600, compute)

    def news(self) -> dict:
        def compute():
            nw = script("news")
            running, _ = nw.running_version(self.plugin)
            entries = nw.parse_changelog(read_text(self.plugin / "docs" / "changelog.md") or "")
            site = nw.site_url(self.plugin)
            seen = self.user().get("news_seen")
            seen = seen if seen and nw.is_version(seen) else None
            unseen = [e for e in entries if running and (seen is None and nw.compare(e["version"], running) == 0
                      or seen is not None and nw.compare(e["version"], seen) > 0 and nw.compare(e["version"], running) <= 0)]
            return {"running": running, "news_seen": seen, "unseen": [nw.entry_json(e, site) for e in unseen],
                    "recent": [nw.entry_json(e, site) for e in entries[:5]]}
        return self.ttl("news", 30, compute)

    # ── settings ──

    def settings(self, ctx: Context) -> dict:
        if ctx.screen:
            raise DataError(403, "settings are private: not on a shared screen")
        user = self.user()
        values = {}
        for key, allowed in USER_KEYS.items():
            if allowed == "list":
                values[key] = self.user_list(key)
            else:
                values[key] = user.get(key) or None
        flowie = self.flowie_root()
        return {"settings": read_json(flowie / "app" / "settings.json", {}) or {}, "user": values,
                "flowie": flowie.is_dir(), "user_keys": {k: (list(v) if v != "list" else "list") for k, v in USER_KEYS.items()}}

    def set_settings(self, ctx: Context, body: dict) -> dict:
        if ctx.screen:
            raise DataError(403, "settings are private: not on a shared screen")
        written: dict = {"settings": False, "user": []}
        if "settings" in body:
            settings = body["settings"]
            if not isinstance(settings, dict):
                raise DataError(400, "settings must be a JSON object")
            if len(json.dumps(settings)) > MAX_SETTINGS:
                raise DataError(413, "settings are larger than 64 KB")
            flowie = self.flowie_root()
            if not flowie.is_dir():
                raise DataError(409, "no flowie on this machine: settings live in flowie/app/settings.json — run /flowie")
            write_json_atomic(flowie / "app" / "settings.json", settings)
            written["settings"] = True
        user = body.get("user") or {}
        if not isinstance(user, dict):
            raise DataError(400, "user must be a JSON object")
        rendered = {}
        for key, value in user.items():
            allowed = USER_KEYS.get(key)
            if allowed is None:
                raise DataError(400, f"{key!r} is not a user.yaml key the app may write ({', '.join(USER_KEYS)})")
            if allowed == "list":
                items = value if isinstance(value, list) else []
                if not isinstance(value, list) or any(not isinstance(i, str) or not ORG_REPO_RE.match(i) for i in items):
                    raise DataError(400, f"{key} is a list of org/repo")
                rendered[key] = "[" + ", ".join(items) + "]"
            elif value not in allowed:
                raise DataError(400, f"{key} is one of {', '.join(allowed)}")
            else:
                rendered[key] = value
        if rendered:
            script("news").set_user_keys(self.home, rendered)
            written["user"] = sorted(rendered)
        return written


# ── change events ───────────────────────────────────────────────────────────────────────────────

@dataclass
class Watched:
    entries: dict = field(default_factory=dict)
    offsets: dict = field(default_factory=dict)


class Watcher:
    """Polls the watched folders of the given levels and turns each difference into typed, incremental events."""

    def __init__(self, data: AppData) -> None:
        self.data = data
        self.state: dict[tuple[str, str], Watched] = {}
        self.lock = threading.Lock()

    def poll(self, levels: list[Level]) -> list[dict]:
        events = []
        with self.lock:
            for lv in levels:
                for category in EVENT_CATEGORIES:
                    if lv.kind != "project" and category in PROJECT_ONLY:
                        continue
                    _, entries = self.data.signature(lv, category, force=True)
                    key = (str(lv.root), category)
                    first = key not in self.state
                    watched = self.state.setdefault(key, Watched())
                    old = watched.entries
                    changed = sorted(p for p, sig in entries.items() if old.get(p) != sig)
                    removed = sorted(p for p in old if p not in entries)
                    watched.entries = entries
                    if first:
                        for path, (_, size) in entries.items():
                            if path.endswith(".jsonl"):
                                watched.offsets[path] = size
                        continue
                    if changed or removed:
                        events += self.events_for(lv, category, changed, removed, watched)
        return events

    def appended(self, lv: Level, rel: str, watched: Watched) -> tuple[list[dict], bool]:
        """New complete JSON lines of an append-only file since the last poll; (lines, reset) — reset when it shrank."""
        path = lv.root / rel
        start = watched.offsets.get(rel, 0)
        try:
            size = path.stat().st_size
            if size < start:
                watched.offsets[rel] = size
                return [], True
            with open(path, "rb") as fh:
                fh.seek(start)
                data = fh.read(size - start)
        except OSError:
            return [], False
        end = data.rfind(b"\n")
        if end < 0:
            return [], False
        watched.offsets[rel] = start + end + 1
        rows = []
        for line in data[: end + 1].decode("utf-8", "replace").splitlines():
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if isinstance(row, dict):
                rows.append(row)
        return rows, False

    def events_for(self, lv: Level, category: str, changed: list[str], removed: list[str], watched: Watched) -> list[dict]:
        if category == "board":
            slug = lambda p: Path(p).stem  # noqa: E731
            return [{"type": "board", "level": lv.key, "changed": sorted({slug(p) for p in changed}),
                     "removed": sorted({slug(p) for p in removed} - {slug(p) for p in changed})}]
        if category in ("chat", "meeting"):
            out, plain = [], []
            for rel in changed:
                if rel.endswith(".jsonl"):
                    rows, reset = self.appended(lv, rel, watched)
                    parts = rel.split("/")
                    who = Path(rel).stem
                    if category == "chat":  # app/lounge/{room}/{YYYY-MM}/{handle}.jsonl
                        out.append({"type": "chat", "level": lv.key, "room": parts[2] if len(parts) > 2 else None,
                                    "by": who, "lines": rows, "reset": reset})
                    else:  # app/live/{meeting}/{handle}.jsonl
                        out.append({"type": "meeting", "level": lv.key, "live": parts[2] if len(parts) > 2 else None,
                                    "by": who, "events": rows, "reset": reset})
                else:
                    plain.append(rel)
            if plain or removed:
                out.append({"type": "meeting" if category == "meeting" else "chat", "level": lv.key,
                            "changed": plain, "removed": removed})
            for rel in removed:
                watched.offsets.pop(rel, None)
            return out
        if category == "wiki":
            strip = lambda p: p[len("wiki/"):] if p.startswith("wiki/") else p  # noqa: E731
            return [{"type": "wiki", "level": lv.key, "changed": [strip(p) for p in changed],
                     "removed": [strip(p) for p in removed]}]
        if category == "settings":
            return [{"type": "settings", "level": lv.key}]
        return [{"type": category, "level": lv.key, "changed": changed, "removed": removed}]
