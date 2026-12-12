"""app_data.py: what the neuroflow app reads, at every level, through the scripts that already read it.

The app never parses a neuroflow file a second way: boards come from tasks.py, cards and the registry from projects.py,
news from news.py, search from recall.py, glia from glia.py, meetings through meeting_close.py's parsers and
nf_check.py's frontmatter reader. This module adds only what the app needs on top: levels per context, change
signatures, the warm cache (memory and ~/.neuroflow/app/cache/) and JSON that never carries markup a browser runs.

Levels: `project` (<project>/.neuroflow), `flowie` (~/.neuroflow/flowie), `hive:{folder}` (~/.neuroflow/hives/{folder}),
and, read-only, `repo:{host/owner/repo}` for each other repository on the project's card (its local copy, else the
board cache projects.py keeps in ~/.neuroflow/boards/). A context is the folder the app was opened in (neuroflow-core →
Finding the project), and whether it is a shared screen: a shared screen never reads the flowie, sessions or settings.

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
    "meeting_series": PLUGIN / "skills" / "phase-meeting" / "scripts" / "meeting_series.py",
    "meeting_tensions": PLUGIN / "skills" / "phase-meeting" / "scripts" / "meeting_tensions.py",
    "meeting_audio": PLUGIN / "skills" / "phase-meeting" / "scripts" / "meeting_audio.py",
    "meeting_live": PLUGIN / "skills" / "phase-meeting" / "scripts" / "meeting_live.py",
    "meeting_voices": PLUGIN / "skills" / "phase-meeting" / "scripts" / "meeting_voices.py",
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
    "inbox": ("app/inbox.jsonl",),  # the flowie's inbox lines (GET /api/inbox)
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
    "app_live_all": "list",  # the hives where everything this person changes leaves on its own (Live sync)
    "app_hives": ("project", "all"),  # inside a project: only the project's hives (default), or every joined hive
    # neuroflow-core → Personal layer: start /neuroflow:migrate when a project is behind (absent = off), and ask GitHub
    # which neuroflow is published at a session's first command (absent = on); Settings → Updates writes both
    "auto_migrate": ("on", "off"),
    "update_check": ("on", "off"),
    "glias": "read-only",  # the person's glias ([{name, repo}]): shown, never written by the app (/neuroflow:glia --new)
}
# `glias:` in user.yaml (neuroflow-core → glia): a glia's name, and its repository as org/repo or a git URL
GLIA_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
GLIA_URL_RE = re.compile(r"^(?:(?:https?|ssh)://[A-Za-z0-9][^\s\\]{0,300}|[A-Za-z0-9_.-]{1,64}@[A-Za-z0-9.-]{1,253}:"
                         r"[A-Za-z0-9_.~-][^\s\\:]{0,300})$")
ORG_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
# `machines:` in user.yaml (neuroflow-core → Personal layer): a label the app shows and names in its routes, and a host
# alias from ~/.ssh/config — plain names only, so neither can ever be read as an ssh option
MACHINE_LABEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$")
SSH_ALIAS_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
FILE_RE = re.compile(r"^[A-Za-z0-9][\w.-]{0,150}\.md$")
LINK_RE = re.compile(r"\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]")
SESSION_RE = re.compile(r"^##\s+(\d{1,2}:\d{2})\s+[—-]\s+\[([^\]]+)\]\s+(.*)$")
SESSION_PHASE_RE = re.compile(r"^##\s+\d{1,2}:\d{2}\s+[—-]\s+\[([a-z][a-z-]*)\]", re.M)
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,80}$")
MAX_SETTINGS = 64 * 1024
REPO_PREFIX = "repo:"
INBOX_KINDS = ("assignment", "mention", "job", "conflict", "question")
INBOX_CLOSED = ("done", "dismissed", "archived")
HISTORY_LIMIT = 20
TASK_SCALARS = ("phase", "meeting_item", "meeting_note", "created", "updated")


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


def _yaml_scalar(value: str) -> str:
    value = re.sub(r"\s+#.*$", "", value.strip()).strip()
    return value[1:-1] if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"" else value


def _yaml_map(text: str) -> dict[str, str]:
    """`{a: 1, b: 2}` or `a: 1` (one pair) as a dict of strings."""
    text = text.strip()
    if text.startswith("{") and text.endswith("}"):
        text = text[1:-1]
    out: dict[str, str] = {}
    for part in text.split(","):
        key, sep, value = part.partition(":")
        if sep and key.strip():
            out[key.strip().strip("'\"")] = _yaml_scalar(value)
    return out


def user_maps(text: str, key: str) -> list[dict[str, str]]:
    """A user.yaml list of maps in either form: inline `key: [{a: 1}, {a: 2}]`, or a block of `- a: 1` items whose
    further keys follow indented (an item may also be an inline `- {a: 1}`). Values are strings."""
    lines = text.replace("\r\n", "\n").split("\n")
    for i, line in enumerate(lines):
        match = re.match(rf"^{re.escape(key)}:\s*(.*?)\s*$", line)
        if not match:
            continue
        value = re.sub(r"\s+#.*$", "", match.group(1)).strip()
        if value.startswith("["):
            return [_yaml_map(m) for m in re.findall(r"\{[^{}]*\}", value)]
        out: list[dict[str, str]] = []
        for item in lines[i + 1:]:
            if not item.strip() or item.lstrip().startswith("#"):
                continue
            if not item[:1].isspace():
                break
            dash = re.match(r"^\s+-\s*(.*)$", item)
            if dash:
                out.append(_yaml_map(dash.group(1)) if dash.group(1).strip() else {})
            elif out:
                out[-1].update(_yaml_map(item))
        return out
    return []


def user_machines(home: Path) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    """`machines:` from ~/.neuroflow/user.yaml: the usable `{label, ssh}` entries, and each entry it ignores with why
    (a label or an alias that is not a plain name, a label used twice)."""
    text = read_text(home / ".neuroflow" / "user.yaml") or ""
    good: list[dict[str, str]] = []
    ignored: list[dict[str, str]] = []
    for entry in user_maps(text, "machines"):
        label, alias = entry.get("label", ""), entry.get("ssh", "")
        why = ("the label must be a plain name (letters, digits, . _ -, at most 40)" if not MACHINE_LABEL_RE.match(label)
               else "ssh must be a host alias from ~/.ssh/config (letters, digits, . _ -), never an option or a user@host"
               if not SSH_ALIAS_RE.match(alias)
               else "the label is used twice" if any(m["label"].lower() == label.lower() for m in good) else None)
        if why:
            ignored.append({"label": label[:40], "ssh": alias[:64], "why": why})
        else:
            good.append({"label": label, "ssh": alias})
    return good, ignored


def glia_repo_name(repo: str) -> str:
    """A glia's repository as the app shows it: `org/repo`, the last two parts of a URL without `.git` — never a
    host's path."""
    if ORG_REPO_RE.match(repo):
        return repo
    tail = re.split(r"[/:]", repo.rstrip("/"))
    tail = [p for p in tail if p][-2:]
    return "/".join(tail)[:-4] if "/".join(tail).endswith(".git") else "/".join(tail)


def user_glias(home: Path) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    """`glias:` from ~/.neuroflow/user.yaml: the usable `{name, repo}` entries, and each entry it ignores with why (a
    name that is not a glia's name, a repository that is neither org/repo nor a git URL — a local folder never — a
    name used twice)."""
    text = read_text(home / ".neuroflow" / "user.yaml") or ""
    good: list[dict[str, str]] = []
    ignored: list[dict[str, str]] = []
    for entry in user_maps(text, "glias"):
        name, repo = entry.get("name", ""), entry.get("repo", "")
        why = ("the name must be a glia's name (a-z, 0-9, -, at most 40)" if not GLIA_NAME_RE.match(name)
               else "repo must be org/repo or a git URL (https or ssh), never a folder"
               if not (ORG_REPO_RE.match(repo) or GLIA_URL_RE.match(repo)) or ".." in repo.split("/")
               else "the name is used twice" if any(g["name"] == name for g in good) else None)
        if why:
            shown = repo if ORG_REPO_RE.match(repo) or GLIA_URL_RE.match(repo) else "(not shown)"
            ignored.append({"name": name[:40], "repo": shown[:120], "why": why})
        else:
            good.append({"name": name, "repo": repo})
    return good, ignored


def replace_file(tmp: Path, path: Path, tries: int = 25) -> None:
    """os.replace, tried again for half a second while another process holds the target open: on Windows a reader
    (the mod, a second window's request) blocks the replace for that moment. The last refusal is raised."""
    for attempt in range(tries):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == tries - 1:
                tmp.unlink(missing_ok=True)
                raise
            time.sleep(0.02)


def write_json_atomic(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_bytes((json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
    replace_file(tmp, path)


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


def same_folder(a: Path, b: Path) -> bool:
    try:
        return a.resolve() == b.resolve()
    except OSError:
        return False


def find_project(start: Path, home: Path) -> Path | None:
    """neuroflow-core → Finding the project, through scaffold.py's walk-up."""
    try:
        return script("scaffold").find_project_root(start.resolve(), home)
    except OSError:
        return None


class AppData:
    def __init__(self, home: Path, plugin: Path = PLUGIN, cache_dir: Path | None = None, sig_ttl: float = 1.0,
                 clock=time.time, today=None, git=None) -> None:
        self.home = home
        self._git = git  # (repo, *args) -> CompletedProcess; app_sync.default_git when None
        self.repo_errors: dict[str, str] = {}  # a card repository's last failed cache refresh (App.refresh_boards)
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

    def hive_refs(self, root: Path) -> list[str]:
        """The project's `hive_repo`: one org/repo, a list of them, or a comma-separated line (neuroflow-core)."""
        value = self.project_config(root).get("hive_repo")
        items = value if isinstance(value, list) else str(value or "").strip().strip("[]").split(",")
        return [str(item).strip().strip("'\"") for item in items if str(item).strip().strip("'\"")]

    def linked_hives(self, root: Path) -> set[str]:
        """The keys of a project's own hives: the hive holding its card and every hive its `hive_repo` names."""
        return self.project_hive_keys(root)

    def project_hive_keys(self, root: Path, cache: float = 0.0) -> set[str]:
        """The hives a project folder belongs to, as level keys `hive:{folder}`: the hive holding its card, and every
        hive its project_config.md names in `hive_repo`. One rule for levels() and the Team area's hive scope, which
        asks for many projects at once and keeps each answer `cache` seconds."""
        if cache > 0:
            return set(self.ttl(f"project-hives|{root}", cache, lambda: self._project_hive_keys(root)))
        return self._project_hive_keys(root)

    def _project_hive_keys(self, root: Path) -> set[str]:
        wanted: set[str] = set()
        _, card_level, _ = self.card_of(root)
        if card_level is not None and getattr(card_level, "kind", "") == "hive":
            wanted.add(f"hive:{card_level.name}")
        refs = self.hive_refs(root)
        if refs:
            pj = script("projects")
            joined = pj.hive_levels(self.home)
            for ref in refs:
                named = pj.hive_for_ref(joined, f"hive:{ref}")
                if named is not None:
                    wanted.add(f"hive:{named.name}")
        return wanted

    def all_hives_wanted(self) -> bool:
        """The person's `app_hives: all`: inside a project too, the app shows every hive they joined."""
        return str(self.user().get("app_hives") or "").strip().lower() == "all"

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
        # the project's own hives first; every other joined hive too when the person asked for all of them
        # (`app_hives: all`), never on a shared screen: a projector shows the project's team only
        wanted = self.linked_hives(ctx.root)
        everything = not ctx.screen and self.all_hives_wanted()
        for lv in sorted(hives, key=lambda h: h.key not in wanted):
            if lv.key in wanted or everything:
                out[lv.key] = lv
        return out

    def level(self, ctx: Context, key: str | None) -> Level:
        if not key:
            raise DataError(400, "name the level: project, flowie or hive:{key}")
        if key == "flowie" and ctx.screen:
            raise DataError(403, "the flowie is private: not on a shared screen")
        lv = self.repo_levels(ctx).get(key) if key.startswith(REPO_PREFIX) else self.levels(ctx).get(key)
        if lv is None:
            raise DataError(404, f"no level {key[:100]!r} here")
        return lv

    def repo_levels(self, ctx: Context) -> dict[str, Level]:
        """The card's other repositories as read-only board levels `repo:{host/owner/repo}`: their local copy when
        local-projects.json knows one, else the board cache projects.py fills (projects.py remote_repos). Never the
        sync engine's: the app does not sync them. On a shared screen only a team card's (a hive's) repositories."""
        if ctx.root is None:
            return {}
        root = ctx.root

        def compute() -> dict[str, Level]:
            pj = script("projects")
            _, where, card = self.card_of(root)
            if card is None or (ctx.screen and getattr(where, "kind", "") != "hive"):
                return {}
            out: dict[str, Level] = {}
            for key, _url, local in pj.remote_repos(self.home, card, root):
                if local is not None and same_folder(local, root):
                    continue  # this project itself, known by the remote in its local-projects.json entry
                if local is not None and (local / ".neuroflow").is_dir():
                    folder = local
                else:
                    try:
                        folder = pj.cache_dir(self.home, key)
                    except pj.UsageError:
                        continue
                name = "/".join(key.split("/")[1:])
                out[REPO_PREFIX + key] = Level(REPO_PREFIX + key, "repo", folder / ".neuroflow", folder, name, name)
            return out
        return self.ttl(f"repos|{ctx.id}|{ctx.screen}", 5.0, compute)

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
        linked = self.linked_hives(ctx.root) if ctx.root is not None else None
        shown = [lv for lv in levels.values() if lv.kind == "hive"]
        # inside a project: how the hives were chosen, and the joined hives not shown (never named on a shared screen)
        scope = None
        if ctx.root is not None:
            scope = {"mode": "all" if self.all_hives_wanted() else "project", "linked": len(linked),
                     "hidden": 0 if ctx.screen else sum(1 for lv in self.hive_levels() if lv.key not in levels),
                     "joined": 0 if ctx.screen else len(self.hive_levels())}
        return {
            "version": self.version(),
            "context": ctx.id,
            "project": project,
            "flowie": "flowie" in levels,
            "hives": [{"key": lv.key, "name": lv.name, "repo": lv.org_repo,
                       "linked": linked is None or lv.key in linked} for lv in shown],
            "hive_scope": scope,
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

    def visited_phases(self, root: Path, card: dict | None) -> list[str]:
        """The phases worked on, in pipeline order — the ring's `●`: a `.neuroflow/{phase}/` folder (as /phase
        reads it), the card's `visited_phases` (names or `{phase, entered}` entries, written by /phase), and a phase
        a session line names (`## HH:MM — [phase] …`)."""
        phases = self.phases()
        seen: set[str] = set()
        listed = card.get("visited_phases") if isinstance(card, dict) else None
        for item in listed if isinstance(listed, list) else []:
            name = item.get("phase") if isinstance(item, dict) else item
            if isinstance(name, str):
                seen.add(name.strip())
        nf = root / ".neuroflow"
        seen.update(p for p in phases if (nf / p).is_dir())
        sessions = nf / "sessions"
        for path in sessions.glob("*.md") if sessions.is_dir() else []:
            seen.update(SESSION_PHASE_RE.findall(read_text(path) or ""))
        return [p for p in phases if p in seen]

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
                    "visited": self.visited_phases(root, card),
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
        visited = set(self.visited_phases(root, card))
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
                "decisions": decisions, "sessions": sessions,
                "repos": [{"key": key[len(REPO_PREFIX):], "name": lv.name} for key, lv in self.repo_levels(ctx).items()]}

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
            kind = "project" if lv.kind == "repo" else lv.kind
            result = script("tasks").board(kind, lv.root, self.home)
            self.task_fields(lv, result["cards"])
            config = read_json(lv.root / "tasks" / "config.json", {}) or {}
            labels = {str(c.get("id", "")).lower(): c for c in config.get("columns", []) if isinstance(c, dict)}
            result["columns"] = [{"id": cid, "label": (labels.get(cid) or {}).get("label") or cid,
                                  "closed": cid in ("done", "archive") or bool((labels.get(cid) or {}).get("archive")),
                                  "archive": cid == "archive" or bool((labels.get(cid) or {}).get("archive"))}
                                 for cid in result["columns"]]
            for card in result["cards"]:
                card["own"] = bool(handle) and card.get("owner") == handle
            result["level"] = lv.key
            if lv.kind == "repo":
                result.update(self.repo_source(lv))
            return result

        deps = [(lv, "board")]
        if lv.kind == "flowie":
            deps += [(h, "board") for h in self.hive_levels()]
        name = f"board|{lv.root}|{handle}"
        if lv.kind == "repo":  # the fetch stamp and the last refresh error are part of the answer
            name += f"|{read_text(lv.repo / '.neuroflow-fetched') or ''}|{self.repo_errors.get(lv.key, '')}"
        return self.cached(name, deps, compute)

    def repo_source(self, lv: Level) -> dict:
        """Where a `repo:` board was read: a local copy, or the cache with the time it was fetched (or why not)."""
        if not (lv.repo / script("projects").BOARD_MARK).is_file():
            return {"read_only": True, "source": "local copy", "fetched": None}
        stamp = (read_text(lv.repo / ".neuroflow-fetched") or "").strip() or None
        out = {"read_only": True, "source": "cache", "fetched": stamp}
        error = self.repo_errors.get(lv.key)
        if error:
            out["error"] = error
        elif stamp is None:
            out["error"] = "not fetched yet: the app fetches it while a window is open"
        return out

    def task_fields(self, lv: Level, cards: list[dict]) -> None:
        """Adds the task frontmatter the board and the drawer show (commands/tasks.md → task files): `tags`,
        `blocked_by`, `phase`, `meeting_item`, `meeting_note`, `created`, `updated`, read with projects.py's
        frontmatter reader. A pointer card shows its hive task's fields, plus `team_state` (the hive column)."""
        pj, tk = script("projects"), script("tasks")
        hives: dict[str, Path | None] = {}
        for card in cards:
            path = lv.root / "tasks" / card["folder"] / f"{card['slug']}.md"
            pointer = card.get("pointer")
            if isinstance(pointer, dict):
                card["team_state"] = pointer.get("column")
                hive = pointer.get("hive")
                if pointer.get("state") in ("ok", "closed") and isinstance(hive, str) and pointer.get("column"):
                    if hive not in hives:
                        hives[hive] = tk.hive_for(self.home, hive)
                    if hives[hive] is not None:
                        path = hives[hive] / "tasks" / str(pointer["column"]) / f"{pointer['hive_slug']}.md"
            fm = pj.frontmatter(read_text(path) or "")
            card["tags"] = pj.as_list(fm.get("tags"))
            card["blocked_by"] = pj.as_list(fm.get("blocked_by"))
            for key in TASK_SCALARS:
                value = fm.get(key)
                if isinstance(value, str) and value.strip():
                    card[key] = value.strip()
            if card.get("meeting_item") not in (None, "update", "tension"):
                del card["meeting_item"]

    def task(self, ctx: Context, key: str | None, slug: str | None) -> dict:
        """One task for the drawer: its card (as on the board), its notes and its git history."""
        if not isinstance(slug, str) or not SLUG_RE.match(slug):
            raise DataError(400, "slug must be a task slug (a-z, 0-9, -)")
        lv = self.level(ctx, key)
        board = json.loads(self.board(ctx, lv.key))
        card = next((c for c in board["cards"] if c.get("slug") == slug), None)
        if card is None:
            raise DataError(404, f"no task {slug} on the {lv.key} board")
        path = lv.root / "tasks" / card["folder"] / f"{slug}.md"  # the folder came from the board: no path parameter
        notes = script("projects").task_notes(read_text(path) or "")
        return {"level": lv.key, "card": card, "notes": notes, "history": self.task_history(lv, slug)}

    def task_history(self, lv: Level, slug: str) -> list[dict]:
        """The commits that touched the task file in any column, newest first (`git log`; empty without git)."""
        try:
            rel = lv.root.relative_to(lv.repo).as_posix()
        except ValueError:
            return []
        prefix = "" if rel in ("", ".") else rel + "/"

        def compute() -> list[dict]:
            if not (lv.repo / ".git").exists():
                return []
            git = self._git
            if git is None:
                import app_sync  # noqa: PLC0415 - the one git runner (no window, no prompt)
                git = app_sync.default_git
            proc = git(lv.repo, "log", f"-n{HISTORY_LIMIT}", "--format=%H%x1f%cI%x1f%an%x1f%s",
                       "--", f":(glob){prefix}tasks/*/{slug}.md", timeout=10)
            if proc.returncode != 0:
                return []
            out = []
            for line in proc.stdout.splitlines():
                parts = line.split("\x1f")
                if len(parts) == 4:
                    out.append({"sha": parts[0], "at": parts[1], "author": parts[2], "subject": parts[3]})
            return out
        return self.ttl(f"history|{lv.repo}|{prefix}|{slug}", 2.0, compute)

    def inbox(self, ctx: Context) -> bytes:
        """The flowie's app/inbox.jsonl and this machine's ~/.neuroflow/app/inbox.jsonl (the agent's questions,
        which never leave the machine), one item per id (its last line wins; a line with `status: done`,
        `dismissed` or `archived` closes it), newest first. The views add what they derive themselves —
        assignments from the boards, conflicts from /api/sync, finished jobs from the events — and keep done and
        snoozed in flowie/app/settings.json."""
        if ctx.screen:
            raise DataError(403, "the inbox is private: not on a shared screen")
        flowie = self.flowie_root()
        nf_home = self.home / ".neuroflow"
        deps = [(Level("local-inbox", "local", nf_home, nf_home, "local"), "inbox")]
        files = [nf_home / "app" / "inbox.jsonl"]
        if flowie.is_dir():
            deps.insert(0, (Level("flowie", "flowie", flowie, flowie, "flowie"), "inbox"))
            files.insert(0, flowie / "app" / "inbox.jsonl")

        def compute() -> dict:
            items: dict[str, dict | None] = {}
            lines = [line for path in files for line in (read_text(path) or "").splitlines()]
            for line in lines:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(row, dict):
                    continue
                rid = row.get("id") if isinstance(row.get("id"), str) and 0 < len(row["id"]) <= 120 else \
                    "line-" + hashlib.sha1(line.encode("utf-8")).hexdigest()[:12]
                if str(row.get("status") or "").lower() in INBOX_CLOSED:
                    items[rid] = None
                    continue
                title = row.get("title") or row.get("text")
                if not isinstance(title, str) or not title.strip():
                    continue
                item = {"id": rid, "kind": row.get("kind") if row.get("kind") in INBOX_KINDS else "mention",
                        "title": title.strip()[:300], "at": str(row.get("at") or "")[:40]}
                for name, limit in (("detail", 1000), ("level", 200), ("ref", 200), ("from", 80), ("due", 10)):
                    if isinstance(row.get(name), str) and row[name].strip():
                        item[name] = row[name].strip()[:limit]
                if row.get("priority") is True:
                    item["priority"] = True
                items.pop(rid, None)  # a later line moves the item to its new place
                items[rid] = item
            ordered = [item for item in items.values() if item is not None]
            ordered.sort(key=lambda item: item["at"], reverse=True)
            return {"items": ordered}
        return self.cached(f"inbox|{flowie}|{nf_home}", deps, compute)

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
        if ctx.root is None:  # Health asks on every machine: outside a project there is simply no glia to show
            return {"set_up": False, "project": None, "attention": []}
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
        glias, glias_ignored = user_glias(self.home)
        for key, allowed in USER_KEYS.items():
            if allowed == "list":
                values[key] = self.user_list(key)
            elif key == "glias":
                values[key] = [g["name"] for g in glias]
            else:
                values[key] = user.get(key) or None
        flowie = self.flowie_root()
        machines, ignored = user_machines(self.home)
        return {"settings": read_json(flowie / "app" / "settings.json", {}) or {}, "user": values,
                "flowie": flowie.is_dir(),
                "user_keys": {k: (list(v) if isinstance(v, tuple) else v) for k, v in USER_KEYS.items()},
                # read-only here: the machines this person reaches over SSH, and this machine's own consent to run the
                # agent for a person who reaches it (neuroflow-core → Personal layer)
                "machines": machines, "machines_ignored": ignored, "agent_remote": user.get("agent_remote") or None,
                # read-only too: the person's glias, each {name, repo} (repo as org/repo, never a folder)
                "glias": [{"name": g["name"], "repo": glia_repo_name(g["repo"])} for g in glias],
                "glias_ignored": glias_ignored}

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
                raise DataError(400, f"{key!r} is not a user.yaml key the app may write "
                                     f"({', '.join(k for k, v in USER_KEYS.items() if v != 'read-only')})")
            if allowed == "read-only":
                raise DataError(400, f"{key} is read-only in the app: edit {key}: in ~/.neuroflow/user.yaml "
                                     "(/neuroflow:glia --new adds a glia)")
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
