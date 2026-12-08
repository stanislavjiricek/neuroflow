"""app_server.py: the neuroflow app's local HTTP server — auth, the API of contract v1, server-sent events, jobs.

Bound to 127.0.0.1 only. A browser gets in with the token in ~/.neuroflow/app/token, exchanged once at
/auth?t=… for an HttpOnly, SameSite=Strict cookie; a local process may send `Authorization: Bearer <token>`.
Every request's Host must be 127.0.0.1:{port} or localhost:{port}; every write's Origin must be this server
(a browser always sends it); there are no CORS headers. Remote use goes through an SSH tunnel to the same port.

Reads go through app_data.py (which reads through neuroflow's scripts), task writes through tasks.py, and what
leaves the machine through app_sync.py. Errors are {error, finding?} with a 4xx or 5xx status.

Standard library only; Python 3.10+.
"""

from __future__ import annotations

import dataclasses
import hashlib
import hmac
import json
import os
import queue
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
from collections import deque
from dataclasses import asdict
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Callable
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
import app_areas  # noqa: E402
import app_data  # noqa: E402
import app_sync  # noqa: E402
from app_data import REPO_PREFIX, AppData, Context, DataError, encode, script  # noqa: E402

PLUGIN = app_data.PLUGIN
ASSETS = Path(__file__).resolve().parents[1] / "assets" / "app"
COOKIE = "nf_app"
MAX_BODY = 1024 * 1024
DRAIN_BODY = 8 * 1024 * 1024  # an oversized body up to this is read and dropped before the 413
IDLE_SECONDS = 2 * 3600
DEFAULT_PORT = 47820
EVENT_BUFFER = 500
HEARTBEAT = 15.0
BOARDS_EVERY = 600.0  # seconds between fetches of the card repositories' board caches, while a window is open
PACE_EVERY = 10.0  # seconds between looks at which hive has a meeting running (App.meeting_pace)
JOB_RE = re.compile(r"^j-[a-z0-9]{12}$")
THREAD_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
PLACEHOLDER = b"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>neuroflow</title><link rel="stylesheet" href="/nf.css">
<style>body{margin:0;font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;
background:var(--nf-bg,#0b0d10);color:var(--nf-text,#e6e6e6)}main{max-width:32rem;padding:2rem}</style></head>
<body><main><h1>neuroflow</h1><p>The app's server is running. Its interface is not built in this copy of
neuroflow yet; the API answers under <code>/api/</code>.</p></main></body></html>
"""
# Static types are fixed here, never read from the system's MIME table: on Windows `mimetypes` reads the registry,
# which can map .js to text/plain — and a module script served as text/plain does not run (X-Content-Type-Options).
STATIC_TYPES = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8", ".map": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8", ".txt": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
    ".gif": "image/gif", ".ico": "image/x-icon", ".avif": "image/avif",
    ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
}
HASHED_RE = re.compile(r"^assets/[^/]+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$")  # vite's content-hashed build files


def static_type(name: str) -> str:
    return STATIC_TYPES.get(Path(name).suffix.lower(), "application/octet-stream")


def cache_control(rel: str) -> str:
    """A content-hashed build file never changes: cached for a year. Everything else — index.html, sw.js, the
    manifest, the brand files, nf.css — is revalidated on every load (its ETag answers 304), so an update shows at
    once and the service worker is never stuck on an old copy."""
    return "public, max-age=31536000, immutable" if HASHED_RE.match(rel) else "no-cache"


CSP = ("default-src 'self'; script-src 'self';style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
       "font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; "
       "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'")


CREATE_NO_WINDOW = 0x08000000
NEW_CONSOLE_OR_DETACHED = 0x00000010 | 0x00000008  # CREATE_NEW_CONSOLE, DETACHED_PROCESS


def hide_child_windows(windows: bool = os.name == "nt") -> None:
    """On Windows, no child of this process opens a console window.

    The app server runs without a console (pythonw, or detached), and Windows gives every console program it then
    starts (git, taskkill, claude) a window of its own: a terminal flashing up every few seconds. From here on, each
    child gets CREATE_NO_WINDOW unless its caller asked for a console or a detached process on purpose. Idempotent.
    """
    if not windows or getattr(subprocess.Popen, "nf_quiet", False):
        return
    base = subprocess.Popen

    class QuietPopen(base):  # type: ignore[misc, valid-type]
        nf_quiet = True

        def __init__(self, *args, **kwargs):
            flags = kwargs.get("creationflags", 0) or 0
            if not flags & NEW_CONSOLE_OR_DETACHED:
                kwargs["creationflags"] = flags | CREATE_NO_WINDOW
            super().__init__(*args, **kwargs)

    subprocess.Popen = QuietPopen  # subprocess.run and check_output build their children through this name


def utc_iso(ts: float | None = None) -> str:
    return datetime.fromtimestamp(ts if ts is not None else time.time(), timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def app_dir(home: Path) -> Path:
    return home / ".neuroflow" / "app"


SESSION_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,100}$")  # a live session's heartbeat file name (app/sessions/)


# ── the bridge file: ~/.neuroflow/app/requests.jsonl ──────────────────────────────────────────────
# Append-only, a request's state is its last line. Every writer (the server's /api/bridge, `app.py mark` for the
# mod and the prose) appends under one lock file, so no line is ever lost to a concurrent rewrite; the occasional
# compaction rewrites under the same lock.

REQUESTS_KEEP_DAYS = 7  # handled requests older than this leave the file at the next compaction
REQUESTS_COMPACT_BYTES = 256 * 1024  # compaction runs when the file grows past this
LOCK_STALE_SECONDS = 10.0


class requests_lock:
    """An exclusive lock file beside requests.jsonl (O_CREAT | O_EXCL works the same on every platform)."""

    def __init__(self, home: Path, timeout: float = 3.0) -> None:
        self.path = app_dir(home) / "requests.lock"
        self.timeout = timeout
        self.fd: int | None = None

    def __enter__(self) -> "requests_lock":
        self.path.parent.mkdir(parents=True, exist_ok=True)
        deadline = time.monotonic() + self.timeout
        while True:
            try:
                self.fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                return self
            except (FileExistsError, PermissionError):
                # Windows answers PermissionError while the last holder's lock file is still being deleted.
                try:
                    if time.time() - self.path.stat().st_mtime > LOCK_STALE_SECONDS:
                        self.path.unlink()  # a writer that died holding it
                        continue
                except OSError:
                    pass
                if time.monotonic() > deadline:
                    raise OSError(f"{self.path} is held by another writer")
                time.sleep(0.02)

    def __exit__(self, *exc) -> None:
        if self.fd is not None:
            os.close(self.fd)
            try:
                self.path.unlink()
            except OSError:
                pass


def read_requests(home: Path) -> list[dict]:
    """Every JSON object line of requests.jsonl, in order; anything else is skipped."""
    try:
        text = (app_dir(home) / "requests.jsonl").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []
    rows = []
    for line in text.splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict) and isinstance(row.get("id"), str):
            rows.append(row)
    return rows


def compact_requests(home: Path, now: float | None = None) -> int:
    """Drops the lines of requests handled (last line not pending) more than REQUESTS_KEEP_DAYS ago; call it
    holding requests_lock. Returns how many lines it dropped."""
    rows = read_requests(home)
    cutoff = (now if now is not None else time.time()) - REQUESTS_KEEP_DAYS * 86400
    last: dict[str, dict] = {}
    for row in rows:
        last[row["id"]] = row

    def stamp(row: dict) -> float:
        try:
            return datetime.fromisoformat(str(row.get("at", "")).replace("Z", "+00:00")).timestamp()
        except ValueError:
            return 0.0

    gone = {rid for rid, row in last.items() if row.get("status") != "pending" and stamp(row) < cutoff}
    keep = [row for row in rows if row["id"] not in gone]
    if len(keep) == len(rows):
        return 0
    path = app_dir(home) / "requests.jsonl"
    tmp = path.with_suffix(".jsonl.tmp")
    tmp.write_bytes("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in keep).encode("utf-8"))
    os.replace(tmp, path)
    return len(rows) - len(keep)


def append_request(home: Path, row: dict) -> None:
    """Appends one line to requests.jsonl under the lock, compacting first when the file has grown large."""
    path = app_dir(home) / "requests.jsonl"
    with requests_lock(home):
        try:
            if path.stat().st_size > REQUESTS_COMPACT_BYTES:
                compact_requests(home)
        except OSError:
            pass
        with open(path, "ab") as fh:
            fh.write((json.dumps(row, ensure_ascii=False) + "\n").encode("utf-8"))


def claim_request(home: Path, rid: str, status: str, by: str, at: str) -> str:
    """Settles a request only while it is still pending, under the lock: 'written' (this caller settled it), 'settled'
    (another session or the app already did) or 'gone' (no such request). Two live sessions of one project both
    see a request the app sent; only the one that claims it runs it."""
    path = app_dir(home) / "requests.jsonl"
    with requests_lock(home):
        last = None
        for row in read_requests(home):
            if row["id"] == rid:
                last = row
        if last is None:
            return "gone"
        if last.get("status") != "pending":
            return "settled"
        with open(path, "ab") as fh:
            fh.write((json.dumps({"id": rid, "at": at, "status": status, "by": by}, ensure_ascii=False) + "\n").encode("utf-8"))
    return "written"


def read_token(home: Path, create: bool = True) -> str | None:
    """The app's token (~/.neuroflow/app/token, mode 0600 where the system has modes); made on first use."""
    path = app_dir(home) / "token"
    try:
        text = path.read_text(encoding="utf-8").strip()
        if len(text) >= 32:
            return text
    except OSError:
        pass
    if not create:
        return None
    path.parent.mkdir(parents=True, exist_ok=True)
    token = secrets.token_urlsafe(32)
    fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(token + "\n")
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return token


def session_of(token: str) -> str:
    return hmac.new(token.encode("utf-8"), b"neuroflow-app-session", hashlib.sha256).hexdigest()


# ── contexts ────────────────────────────────────────────────────────────────────────────────────

def register_context(home: Path, root: Path | None, screen: bool) -> str:
    """Record the folder a window was opened from (~/.neuroflow/app/contexts.json, local); its stable id."""
    cid = app_data.context_id(root, screen)
    path = app_dir(home) / "contexts.json"
    data = app_data.read_json(path, {}) or {}
    contexts = data.get("contexts") if isinstance(data.get("contexts"), dict) else {}
    contexts[cid] = {"root": str(root) if root else None, "screen": screen}
    app_data.write_json_atomic(path, {"contexts": contexts, "last": cid})
    return cid


# ── events ──────────────────────────────────────────────────────────────────────────────────────

class Subscriber:
    def __init__(self, sid: str, ctx: Context, visible: bool) -> None:
        self.id, self.ctx, self.visible = sid, ctx, visible
        self.queue: queue.Queue = queue.Queue(maxsize=1000)


class EventHub:
    def __init__(self, clock: Callable[[], float] = time.time) -> None:
        self.clock = clock
        self.lock = threading.Lock()
        self.buffer: deque = deque(maxlen=EVENT_BUFFER)
        self.next_id = 1
        self.subs: dict[str, Subscriber] = {}
        self.last_change = clock()
        self.closed = False

    def publish(self, event: dict) -> None:
        with self.lock:
            event = {**event, "id": self.next_id, "at": utc_iso(self.clock())}
            self.next_id += 1
            self.buffer.append(event)
            subs = list(self.subs.values())
        for sub in subs:
            try:
                sub.queue.put_nowait(event)
            except queue.Full:
                pass

    def subscribe(self, ctx: Context, visible: bool) -> Subscriber:
        sub = Subscriber("c-" + secrets.token_hex(6), ctx, visible)
        with self.lock:
            self.subs[sub.id] = sub
            self.last_change = self.clock()
        return sub

    def unsubscribe(self, sub: Subscriber) -> None:
        with self.lock:
            self.subs.pop(sub.id, None)
            self.last_change = self.clock()

    def since(self, last_id: int) -> list[dict]:
        with self.lock:
            return [e for e in self.buffer if e["id"] > last_id]

    def counts(self) -> tuple[int, bool]:
        with self.lock:
            subs = list(self.subs.values())
        return len(subs), any(s.visible for s in subs)

    def set_visible(self, sid: str, visible: bool) -> bool:
        with self.lock:
            sub = self.subs.get(sid)
            if sub:
                sub.visible = visible
            return sub is not None

    def close(self) -> None:
        with self.lock:
            self.closed = True
            subs = list(self.subs.values())
        for sub in subs:
            try:
                sub.queue.put_nowait(None)
            except queue.Full:
                pass


# ── jobs: claude -p runs ────────────────────────────────────────────────────────────────────────

def default_runner(argv: list[str], cwd: Path, on_line: Callable[[str], None], stop: threading.Event) -> int:
    """Runs a command and hands each stdout line to on_line; the real `claude -p` in production."""
    try:
        proc = subprocess.Popen(argv, cwd=str(cwd), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                encoding="utf-8", errors="replace", stdin=subprocess.DEVNULL)
    except OSError as exc:
        on_line(json.dumps({"type": "error", "error": f"could not start claude: {exc}"}))
        return 127
    assert proc.stdout is not None
    for line in proc.stdout:
        if stop.is_set():
            proc.kill()
            break
        on_line(line.rstrip("\n"))
    return proc.wait()


class Job:
    def __init__(self, jid: str, thread: str | None) -> None:
        self.id, self.thread = jid, thread
        self.lines: list[dict] = []
        self.done = False
        self.code: int | None = None
        self.result: str | None = None
        self.session: str | None = None
        self.cond = threading.Condition()
        self.stop = threading.Event()

    def add(self, line: str) -> None:
        try:
            row = json.loads(line)
        except ValueError:
            row = {"type": "text", "text": line}
        if not isinstance(row, dict):
            row = {"type": "text", "text": str(row)}
        if row.get("type") == "result" and isinstance(row.get("result"), str):
            self.result = row["result"]
        if row.get("session_id") and not self.session:
            self.session = str(row["session_id"])
        with self.cond:
            self.lines.append(row)
            self.cond.notify_all()

    def finish(self, code: int) -> None:
        with self.cond:
            self.done, self.code = True, code
            self.cond.notify_all()


# ── the server ──────────────────────────────────────────────────────────────────────────────────

class AppServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != "nt"  # on Windows SO_REUSEADDR would let a second server share the port

    def __init__(self, address, app: "App") -> None:
        self.app = app
        super().__init__(address, Handler)

    def server_bind(self) -> None:
        if os.name == "nt":
            import socket
            exclusive = getattr(socket, "SO_EXCLUSIVEADDRUSE", None)
            if exclusive is not None:
                self.socket.setsockopt(socket.SOL_SOCKET, exclusive, 1)
        # HTTPServer.server_bind would look up the host's name (socket.getfqdn), a reverse DNS query that can take
        # seconds on macOS: bind as a plain TCP server and name it by its address instead
        import socketserver
        socketserver.TCPServer.server_bind(self)
        host, port = self.server_address[:2]
        self.server_name, self.server_port = str(host), port


class App:
    def __init__(self, home: Path, plugin: Path = PLUGIN, root: Path | None = None, screen: bool = False,
                 runner: Callable = default_runner, agent: Callable | None = app_sync.default_agent,
                 git: Callable = app_sync.default_git, idle_seconds: float = IDLE_SECONDS, sync: bool = True,
                 clock: Callable[[], float] = time.time, sig_ttl: float = 1.0, claude: str | None = None,
                 offline: bool = False) -> None:
        self.home = home
        self.plugin = plugin
        self.token = read_token(home)
        self.session = session_of(self.token)
        self.clock = clock
        self.data = AppData(home, plugin, sig_ttl=sig_ttl, clock=clock)
        self.hub = EventHub(clock)
        self.areas = app_areas.Areas()  # the app_area_*.py modules: meetings, team, knowledge, lab, AI
        self.watcher = app_data.Watcher(self.data)
        self.runner = runner
        self.claude = claude
        self.jobs: dict[str, Job] = {}
        self.idle_seconds = idle_seconds
        self.sync_enabled = sync
        self.engine = app_sync.SyncEngine(home, emit=self.hub.publish, git=git, agent=agent, clock=clock,
                                          handle=self.data.handle, offline=offline)
        self.contexts: dict[str, Context] = {}
        self.default_ctx = self.context_for(register_context(home, root, screen))
        self.port = 0
        self.started = clock()
        self.stopping = threading.Event()
        self.server: AppServer | None = None
        self.threads: list[threading.Thread] = []

    # contexts and repositories

    def load_contexts(self) -> None:
        data = app_data.read_json(app_dir(self.home) / "contexts.json", {}) or {}
        for cid, entry in (data.get("contexts") or {}).items():
            if isinstance(entry, dict):
                root = Path(entry["root"]) if entry.get("root") else None
                self.contexts[cid] = Context(cid, root, bool(entry.get("screen")))

    def context_for(self, cid: str | None, screen: bool = False) -> Context:
        if cid and cid not in self.contexts:
            self.load_contexts()
        ctx = self.contexts.get(cid) if cid else None
        if ctx is None:
            ctx = getattr(self, "default_ctx", None)
            if ctx is None:
                self.load_contexts()
                ctx = self.contexts.get(cid) or Context("none", None, False)
        if screen and not ctx.screen:
            ctx = Context(ctx.id, ctx.root, True)
        return ctx

    def all_levels(self) -> list[app_data.Level]:
        """Every level of every context, a project's keyed by its folder (`project:{path}`), so an event or a
        repository of one project is never taken for another's."""
        seen: dict[str, app_data.Level] = {}
        for ctx in list(self.contexts.values()) + [self.default_ctx]:
            for lv in self.data.levels(Context(ctx.id, ctx.root, False)).values():
                if lv.kind == "project":
                    lv = dataclasses.replace(lv, key=f"project:{lv.repo}")
                seen.setdefault(lv.key, lv)
        return list(seen.values())

    def sync_key(self, lv: app_data.Level) -> str:
        return f"project:{lv.repo}" if lv.kind == "project" else lv.key

    def refresh_repos(self) -> None:
        repos = []
        pj = script("projects")
        for lv in self.all_levels():
            if (lv.repo / ".git").exists():
                org_repo = lv.org_repo
                if org_repo is None and lv.kind == "project":  # what Health shows for it: org/repo of its origin
                    key = pj.repo_key(pj.origin_url(lv.repo) or "")
                    org_repo = "/".join(key.split("/")[1:]) if key else None
                repos.append((self.sync_key(lv), lv.kind, lv.repo, org_repo))
        self.engine.set_repos(repos)

    def refresh_boards(self) -> None:
        """Fetches the board cache of each card repository without a local copy (projects.py refresh_cache: a
        shallow, sparse clone of its .neuroflow/tasks/ in ~/.neuroflow/boards/, local tier). Runs from the sync
        loop while a window is open, never from a GET; a failure shows on that board as its `error`."""
        pj = script("projects")
        done: set[str] = set()
        for ctx in list(self.contexts.values()):
            for key, lv in self.data.repo_levels(Context(ctx.id, ctx.root, False)).items():
                if self.stopping.is_set():
                    return
                if key in done:
                    continue
                done.add(key)
                if (lv.repo / ".neuroflow").is_dir() and not (lv.repo / pj.BOARD_MARK).is_file():
                    continue  # a local copy: read as it is
                url = next((u for k, u, _ in pj.remote_repos(self.home, self.data.card_of(ctx.root)[2], ctx.root)
                            if REPO_PREFIX + k == key), None)
                if url is None:
                    continue
                try:
                    ok, reason = pj.refresh_cache(self.home, url, key[len(REPO_PREFIX):])
                except (OSError, pj.UsageError) as exc:
                    ok, reason = False, str(exc)
                if ok:
                    self.data.repo_errors.pop(key, None)
                else:
                    self.data.repo_errors[key] = self.scrub(reason)[:200]

    def install_drivers(self) -> None:
        mt = script("merge_task")
        for repo in self.engine.repos.values():
            try:
                mt.install(repo.path)
            except OSError:
                pass

    # lifecycle

    def start(self, port: int = DEFAULT_PORT, background: bool = True) -> int:
        self.load_contexts()
        last_error = None
        candidates = [port] + [port + i for i in range(1, 21)] + [0] if port else [0]
        for candidate in candidates:
            try:
                self.server = AppServer(("127.0.0.1", candidate), self)
                break
            except OSError as exc:
                last_error = exc
        if self.server is None:
            raise OSError(f"no free port: {last_error}")
        self.port = self.server.server_address[1]
        self.refresh_repos()
        self.write_state()
        if background:
            self.spawn(self.server.serve_forever, "http")
        for target, name in ((self.watch_loop, "watch"), (self.idle_loop, "idle")):
            self.spawn(target, name)
        if self.sync_enabled:
            self.spawn(self.sync_loop, "sync")
            self.spawn(self.install_drivers, "drivers")
        self.areas.start(self)  # the areas' own loops (the machines' probes)
        return self.port

    def spawn(self, target, name: str) -> None:
        thread = threading.Thread(target=target, name=f"nf-app-{name}", daemon=True)
        thread.start()
        self.threads.append(thread)

    def write_state(self) -> None:
        app_data.write_json_atomic(app_dir(self.home) / "state.json", {
            "pid": os.getpid(), "port": self.port, "started": utc_iso(self.started),
            "version": self.data.version(), "plugin": str(self.plugin)})

    def stop(self) -> None:
        if self.stopping.is_set():
            return
        self.stopping.set()
        self.hub.close()
        for job in list(self.jobs.values()):
            job.stop.set()
        if self.server is not None:
            threading.Thread(target=self.server.shutdown, daemon=True).start()
        state = app_dir(self.home) / "state.json"
        data = app_data.read_json(state, {}) or {}
        if data.get("pid") == os.getpid() and data.get("port") == self.port:
            try:
                state.unlink()
            except OSError:
                pass

    def close(self) -> None:
        self.stop()
        if self.server is not None:
            self.server.server_close()

    def watch_loop(self) -> None:
        tick = 0
        while not self.stopping.wait(1.0):
            tick += 1
            try:
                if tick % 30 == 0:
                    self.refresh_repos()
                self.poll()
            except Exception:  # noqa: BLE001 - one failed poll must not stop the loop
                pass

    def poll(self, levels: list[app_data.Level] | None = None) -> list[dict]:
        events = self.watcher.poll(levels if levels is not None else self.all_levels())
        for event in events:
            self.hub.publish(event)
        return events

    def meeting_pace(self) -> set[str]:
        """The hives with a meeting running now are checked every 2 s instead of 5 (app_sync.MEETING_EVERY), so what
        someone adds during the meeting reaches the projector within seconds."""
        import app_area_meetings  # loaded by app_areas.Areas

        fast = {self.sync_key(lv) for lv in self.all_levels() if lv.kind == "hive" and app_area_meetings.running(self, lv)}
        self.engine.set_fast(fast)
        return fast

    def sync_loop(self) -> None:
        boards_due = pace_due = 0.0
        while not self.stopping.wait(0.5):
            clients, visible = self.hub.counts()
            if clients > 0 and time.monotonic() >= pace_due:
                pace_due = time.monotonic() + PACE_EVERY
                try:
                    self.meeting_pace()
                except Exception:  # noqa: BLE001 - the pace is an optimisation: the 5 s check goes on
                    pass
            try:
                self.engine.tick(clients, visible)
            except Exception:  # noqa: BLE001
                pass
            if clients > 0 and time.monotonic() >= boards_due:
                boards_due = time.monotonic() + BOARDS_EVERY
                threading.Thread(target=self.refresh_boards_quietly, name="nf-app-boards", daemon=True).start()

    def refresh_boards_quietly(self) -> None:
        try:
            self.refresh_boards()
        except Exception:  # noqa: BLE001 - a cache refresh never stops the server
            pass

    def idle_loop(self) -> None:
        while not self.stopping.wait(min(30.0, max(0.05, self.idle_seconds / 4))):
            clients, _ = self.hub.counts()
            if clients == 0 and self.clock() - self.hub.last_change >= self.idle_seconds:
                self.stop()
                return

    # what an event a context may see

    def visible_to(self, event: dict, ctx: Context) -> bool:
        level = event.get("level")
        if level is None or event.get("type") == "job":
            return True
        if isinstance(level, str) and level.startswith("project:"):
            return ctx.root is not None and level == f"project:{ctx.root}"
        if level == "project":
            return ctx.root is not None
        keys = self.data.ttl(f"levels|{ctx.id}|{ctx.screen}", 5.0, lambda: set(self.data.levels(ctx)))
        return level in keys

    def public_event(self, event: dict, ctx: Context) -> dict:
        """The event as the window sees it: a project is `project`, and no folder path travels — not as a level,
        and not inside a git message (an error, a conflict's reason), where a path becomes the repository's name."""
        event = {k: v for k, v in event.items() if k != "key"}
        level = event.get("level")
        if isinstance(level, str) and level.startswith("project:"):
            event["level"] = "project"
        if isinstance(event.get("error"), str):
            event["error"] = self.scrub(event["error"])
        if isinstance(event.get("conflict"), dict) and isinstance(event["conflict"].get("reason"), str):
            event["conflict"] = {**event["conflict"], "reason": self.scrub(event["conflict"]["reason"])}
        return event

    def public_repo(self, repo: dict, ctx: Context) -> dict:
        """One repository of the sync engine as GET /api/sync shows it (its `repo` is org/repo, never a folder)."""
        return self.public_event({**repo, "level": repo["key"]}, ctx)

    def level_name(self, key: str) -> str:
        """What a person calls a repository in a message: the project's name, `flowie`, the hive's name."""
        if key.startswith("project:"):
            root = Path(key[len("project:"):])
            return str(self.data.project_config(root).get("project_name") or root.name)
        if key == "flowie":
            return "flowie"
        found = next((lv for lv in self.data.hive_levels() if lv.key == key), None)
        return found.name if found else key

    def scrub(self, text: str) -> str:
        """A git message with every folder of this machine the app knows replaced by its name."""
        names: dict[str, str] = {}
        for repo in list(self.engine.repos.values()):
            names[str(repo.path)] = self.level_name(repo.key)
        for ctx in list(self.contexts.values()):
            if ctx.root is not None:
                names.setdefault(str(ctx.root), self.level_name(f"project:{ctx.root}"))
        names[str(self.home)] = "~"
        for raw in sorted(names, key=len, reverse=True):
            for form in {raw, raw.replace("\\", "/"), raw.replace("/", "\\")}:
                text = re.sub(re.escape(form), lambda _m, n=names[raw]: n, text, flags=re.I)
        return text


# ── board writes ───────────────────────────────────────────────────────────────────────────────

def task_write(app: "App", ctx: Context, action: str, body: dict) -> dict:
    """A board write (POST /api/tasks/{take|move|add|edit}) through tasks.py, committed and synced the way the board
    does it. Module-level, so the AI area applies a run's board actions through exactly this path."""
    data = app.data
    tk = script("tasks")
    today = data.today().isoformat()
    handle = data.handle()
    if action == "take":
        hive = str(body.get("hive") or "")
        hive_folder = hive[len("hive:"):] if hive.startswith("hive:") else hive
        data.level(ctx, "flowie")
        slug = task_slug(body.get("slug"))
        with app.engine.locked("flowie"):
            try:
                result = asdict(tk.take(data.home, hive_folder or None, slug, today, commit=False))
            except tk.Finding as exc:
                raise DataError(409, str(exc), str(exc)) from exc
            except tk.UsageError as exc:
                raise DataError(400, str(exc)) from exc
            sync = record(app, "flowie", [result["path"]], f"tasks: take {slug}", None)
        app.poll()
        return {**result, **sync}
    if action not in ("move", "add", "edit"):
        raise DataError(404, f"no route /api/tasks/{action}")
    lv = data.level(ctx, body.get("level") if isinstance(body.get("level"), str) else None)
    if lv.kind == "repo":
        raise DataError(409, f"the board of {lv.name} is read-only here: open that repository with /app to change it",
                        "read-only")
    key = app.sync_key(lv)
    with app.engine.locked(key):
        try:
            if action == "move":
                move = tk.move(lv.kind, lv.root, task_slug(body.get("slug")), str(body.get("to") or ""), today,
                               commit=False, home=data.home)
                result = asdict(move)
                paths = [result["path_from"], result["path_to"]]
                message = f"tasks: move {result['slug']} → {result['to']}"
                if move.pointer:
                    hive_move = move.pointer["hive"]
                    hive_root = tk.hive_for(data.home, move.pointer["ref"].split("#")[0][len("hive:"):])
                    if hive_root is not None and hive_move.get("moved"):
                        own = owner_of(hive_root / hive_move["path_to"]) == handle
                        result["hive_sync"] = record(app, f"hive:{hive_root.name}",
                                                          [hive_move["path_from"], hive_move["path_to"]],
                                                          f"tasks: move {hive_move['slug']} → {hive_move['to']}",
                                                          "task", own)
                    paths = sorted({result["path_from"], result["path_to"]})
                    message = f"tasks: move pointer {result['slug']} → {result['to']}"
                if not move.moved:
                    app.poll([lv])
                    return {**result, "sync": "none", "needs_push": False}
                own = owner_of(lv.root / result["path_to"]) == handle and handle is not None
            elif action == "add":
                fields = {k: body[k] for k in tk.EDITABLE if k in body}
                change = tk.add(lv.kind, lv.root, fields, today, body.get("column"), str(body.get("notes") or ""),
                                commit=False)
                result = asdict(change)
                paths, message, own = [result["path"]], f"tasks: add {result['slug']}", False
            else:
                fields = body.get("fields") or {}
                if not isinstance(fields, dict):
                    raise DataError(400, "fields must be an object")
                notes = body.get("notes")
                change = tk.edit(lv.kind, lv.root, task_slug(body.get("slug")), fields, today,
                                 notes if isinstance(notes, str) else None, commit=False)
                result = asdict(change)
                if "nothing changed" in result["notes"]:
                    return {**result, "sync": "none", "needs_push": False}
                paths, message = [result["path"]], f"tasks: edit {result['slug']}"
                own = handle is not None and change.owner == handle
        except tk.Finding as exc:
            raise DataError(409, str(exc), str(exc)) from exc
        except tk.UsageError as exc:
            raise DataError(400, str(exc)) from exc
        prefix = "" if lv.kind != "project" else ".neuroflow/"
        sync = record(app, key, [prefix + p for p in paths], message, "task", own)
    data.invalidate(lv)
    app.poll([lv])
    return {**result, **sync}

def record(app: "App", key: str, paths: list[str], message: str, category: str | None, own: bool = False) -> dict:
    engine = app.engine
    if key not in engine.repos:
        app.refresh_repos()
    if key not in engine.repos:
        return {"sync": "local", "needs_push": False}
    return engine.record(key, paths, message, category, own)

def owner_of(path: Path) -> str | None:
    return script("tasks").frontmatter(app_data.read_text(path) or "").get("owner") or None

def task_slug(value) -> str:
    if not isinstance(value, str) or not re.match(r"^[a-z0-9][a-z0-9-]{0,80}$", value):
        raise DataError(400, "slug must be a task slug (a-z, 0-9, -)")
    return value


class Handler(BaseHTTPRequestHandler):
    server_version = "neuroflow-app"
    sys_version = ""
    protocol_version = "HTTP/1.1"

    @property
    def app(self) -> App:
        return self.server.app  # type: ignore[attr-defined]

    def log_message(self, fmt: str, *args) -> None:  # quiet: the app is local
        return

    # ── responses ──

    def headers_common(self, content_type: str, length: int | None, extra: dict | None = None,
                       status: int = 200) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        if length is not None:
            self.send_header("Content-Length", str(length))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()

    def send_json(self, obj, status: int = 200, raw: bytes | None = None) -> None:
        body = raw if raw is not None else encode(obj)
        self.headers_common("application/json; charset=utf-8", len(body), {"Cache-Control": "no-store"}, status)
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_error_json(self, status: int, message: str, finding: str | None = None) -> None:
        body = {"error": message}
        if finding:
            body["finding"] = finding
        self.send_json(body, status)

    def send_text(self, status: int, text: str, content_type: str = "text/plain; charset=utf-8",
                  extra: dict | None = None) -> None:
        body = text.encode("utf-8")
        self.headers_common(content_type, len(body), {"Cache-Control": "no-store", **(extra or {})}, status)
        if self.command != "HEAD":
            self.wfile.write(body)

    # ── guards ──

    def allowed_hosts(self) -> set[str]:
        port = self.app.port
        return {f"127.0.0.1:{port}", f"localhost:{port}"}

    def host_ok(self) -> bool:
        return (self.headers.get("Host") or "").strip().lower() in self.allowed_hosts()

    def origin_ok(self, bearer: bool) -> bool:
        origin = self.headers.get("Origin")
        site = (self.headers.get("Sec-Fetch-Site") or "").lower()
        if site and site not in ("same-origin", "none"):
            return False
        if origin is None:
            return bearer  # a browser always sends Origin on a write; only a local process may leave it out
        return origin.strip().lower() in {f"http://{h}" for h in self.allowed_hosts()}

    def auth(self) -> tuple[bool, bool]:
        """(authenticated, by bearer token)."""
        header = self.headers.get("Authorization") or ""
        if header.startswith("Bearer ") and hmac.compare_digest(header[7:].strip(), self.app.token):
            return True, True
        for part in (self.headers.get("Cookie") or "").split(";"):
            name, _, value = part.strip().partition("=")
            if name == COOKIE and hmac.compare_digest(value.strip(), self.app.session):
                return True, False
        return False, False

    def guard(self, write: bool) -> tuple[bool, bool]:
        if not self.host_ok():
            self.send_error_json(403, "this server answers only on 127.0.0.1 or localhost (Host)")
            return False, False
        ok, bearer = self.auth()
        if not ok:
            if self.command in ("GET", "HEAD") and not urlsplit(self.path).path.startswith("/api/"):
                self.send_text(401, "<!doctype html><meta charset=utf-8><title>neuroflow</title><p>Not signed in: "
                               "open the app from Claude Code with /app (or run app.py open).</p>",
                               "text/html; charset=utf-8")
            else:
                self.send_error_json(401, "not signed in: open the app with /app (or app.py open)")
            return False, False
        if write and not self.origin_ok(bearer):
            self.send_error_json(403, "a write must come from this app (Origin)")
            return False, False
        return True, bearer

    def ctx(self, query: dict) -> Context:
        cid = self.headers.get("X-NF-Context") or (query.get("ctx") or [None])[0]
        screen = (query.get("screen") or ["0"])[0] in ("1", "true")
        return self.app.context_for(cid, screen)

    def body(self) -> dict | None:
        length = self.headers.get("Content-Length")
        if self.headers.get("Transfer-Encoding"):
            self.send_error_json(411, "send a Content-Length, not a chunked body")
            return None
        try:
            size = int(length or "0")
        except ValueError:
            self.send_error_json(400, "a bad Content-Length")
            return None
        if size > MAX_BODY:
            # Read and drop a body of up to DRAIN_BODY first: a client still sending when the connection closes sees a
            # reset (Windows: WSAECONNABORTED) instead of the 413. Anything larger is cut off unread.
            if size <= DRAIN_BODY:
                remaining = size
                while remaining > 0:
                    chunk = self.rfile.read(min(65536, remaining))
                    if not chunk:
                        break
                    remaining -= len(chunk)
            self.send_error_json(413, "the body is larger than 1 MiB")
            self.close_connection = True
            return None
        raw = self.rfile.read(size) if size else b""
        if not raw:
            return {}
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            self.send_error_json(400, "the body is not JSON")
            return None
        if not isinstance(data, dict):
            self.send_error_json(400, "the body must be a JSON object")
            return None
        return data

    # ── dispatch ──

    def do_HEAD(self) -> None:
        self.do_GET()

    def do_GET(self) -> None:
        url = urlsplit(self.path)
        query = parse_qs(url.query)
        path = url.path
        if path == "/api/health":
            if not self.host_ok():
                return self.send_error_json(403, "this server answers only on 127.0.0.1 or localhost (Host)")
            clients, _ = self.app.hub.counts()
            return self.send_json({"ok": True, "pid": os.getpid(), "port": self.app.port,
                                   "version": self.app.data.version(), "clients": clients})
        if path == "/auth":
            return self.handle_auth(query)
        ok, _ = self.guard(write=False)
        if not ok:
            return
        try:
            if path.startswith("/api/"):
                return self.api_get(path, query)
            if path == "/nf.css":
                return self.send_file(self.app.plugin / "docs" / "stylesheets" / "nf.css", "text/css; charset=utf-8")
            return self.static(path)
        except DataError as exc:
            return self.send_error_json(exc.status, exc.message, exc.finding)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return
        except Exception as exc:  # noqa: BLE001 - an answer, never a dropped connection
            return self.internal_error(exc)

    def internal_error(self, exc: Exception) -> None:
        try:
            print(f"app: {type(exc).__name__}: {exc}", file=sys.stderr)
            self.send_error_json(500, f"the app server failed: {type(exc).__name__}")
        except OSError:
            pass

    def do_POST(self) -> None:
        url = urlsplit(self.path)
        ok, bearer = self.guard(write=True)
        if not ok:
            return
        data = self.body()
        if data is None:
            return
        query = parse_qs(url.query)
        try:
            return self.api_post(url.path, query, data, bearer)
        except DataError as exc:
            return self.send_error_json(exc.status, exc.message, exc.finding)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return
        except Exception as exc:  # noqa: BLE001
            return self.internal_error(exc)

    def do_PUT(self) -> None:
        self.send_error_json(405, "not allowed")

    do_DELETE = do_PATCH = do_PUT

    def do_OPTIONS(self) -> None:  # no CORS: a preflight gets nothing that would allow it
        self.send_error_json(405, "not allowed")

    # ── auth ──

    def handle_auth(self, query: dict) -> None:
        if not self.host_ok():
            return self.send_error_json(403, "this server answers only on 127.0.0.1 or localhost (Host)")
        token = (query.get("t") or [""])[0]
        if not token or not hmac.compare_digest(token, self.app.token):
            return self.send_text(403, "This link is not valid: run /app (or app.py open) again.")
        cid = (query.get("ctx") or [None])[0]
        ctx = self.app.context_for(cid)
        target = f"/?ctx={ctx.id}" + ("&screen=1" if ctx.screen else "")
        cookie = f"{COOKIE}={self.app.session}; HttpOnly; SameSite=Strict; Path=/"
        self.send_response(302)
        self.send_header("Location", target)
        self.send_header("Set-Cookie", cookie)
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()

    # ── static files ──

    def send_file(self, path: Path, content_type: str | None = None, rel: str = "") -> None:
        try:
            st = path.stat()
        except OSError:
            return self.send_error_json(404, "not found")
        etag = '"' + hashlib.sha1(f"{path}|{st.st_mtime_ns}|{st.st_size}".encode()).hexdigest()[:20] + '"'
        cache = cache_control(rel)
        if self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", cache)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        ctype = content_type or static_type(path.name)
        self.headers_common(ctype, st.st_size, {"ETag": etag, "Cache-Control": cache})
        if self.command == "HEAD":
            return
        with open(path, "rb") as fh:
            shutil.copyfileobj(fh, self.wfile, 64 * 1024)

    def static(self, path: str) -> None:
        rel = path.lstrip("/")
        if rel in ("", "index.html") or "." not in rel.rsplit("/", 1)[-1]:
            index = ASSETS / "index.html"
            if index.is_file():
                return self.send_file(index, "text/html; charset=utf-8")
            etag = '"placeholder"'
            if self.headers.get("If-None-Match") == etag:
                self.send_response(304)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            self.headers_common("text/html; charset=utf-8", len(PLACEHOLDER), {"ETag": etag, "Cache-Control": "no-cache"})
            if self.command != "HEAD":
                self.wfile.write(PLACEHOLDER)
            return
        try:
            target = self.app.data.safe_rel(ASSETS, rel, suffix="")
        except DataError:
            return self.send_error_json(404, "not found")
        if not target.is_file():
            return self.send_error_json(404, "not found")
        return self.send_file(target, rel=rel)

    # ── GET routes ──

    def q(self, query: dict, name: str) -> str | None:
        values = query.get(name)
        return values[0] if values else None

    def api_get(self, path: str, query: dict) -> None:
        app, data, ctx = self.app, self.app.data, self.ctx(query)
        if path == "/api/context":
            return self.send_json(data.context(ctx))
        if path == "/api/home":
            return self.send_json(None, raw=data.home_view(ctx))
        if path == "/api/project":
            view = data.project_view(ctx)
            for repo in app.engine.snapshot():
                if repo["state"] == "needs-you" and app.visible_to({"level": repo["key"]}, ctx):
                    public = app.public_repo(repo, ctx)
                    view["needs_attention"].append({"kind": "sync", "level": public["level"],
                                                    "text": f"{app.level_name(repo['key'])}: {public['error'] or 'needs you'}"})
            return self.send_json(view)
        if path == "/api/board":
            return self.send_json(None, raw=data.board(ctx, self.q(query, "level") or "project"))
        if path == "/api/task":
            return self.send_json(data.task(ctx, self.q(query, "level") or "project", self.q(query, "slug")))
        if path == "/api/inbox":
            return self.send_json(None, raw=data.inbox(ctx))
        if path == "/api/meetings":
            return self.send_json(None, raw=data.meetings(ctx, self.q(query, "level") or "project"))
        if path == "/api/meeting":
            return self.send_json(data.meeting(ctx, self.q(query, "level") or "project", self.q(query, "file")))
        if path == "/api/wiki":
            return self.send_json(None, raw=data.wiki(ctx, self.q(query, "level") or "project"))
        if path == "/api/wiki/page":
            return self.send_json(data.wiki_page(ctx, self.q(query, "level") or "project", self.q(query, "path")))
        if path == "/api/search":
            return self.send_json(data.search(ctx, self.q(query, "q"), self.q(query, "scope")))
        if path == "/api/glia":
            return self.send_json(data.glia(ctx))
        if path == "/api/reasoning":
            return self.send_json(data.reasoning(ctx, self.q(query, "phase")))
        if path == "/api/commands":
            return self.send_json(data.commands())
        if path == "/api/news":
            return self.send_json(data.news())
        if path == "/api/settings":
            return self.send_json(data.settings(ctx))
        if path == "/api/sync":
            repos = [app.public_repo(r, ctx) for r in app.engine.snapshot() if app.visible_to({"level": r["key"]}, ctx)]
            return self.send_json({"repos": repos, "offline": app.engine.offline})
        if path == "/api/events":
            return self.events(ctx, query)
        match = re.match(r"^/api/jobs/([^/]+)/stream$", path)
        if match:
            return self.job_stream(match.group(1))
        return self.area_route("GET", path, ctx, query, {})

    # ── POST routes ──

    def api_post(self, path: str, query: dict, body: dict, bearer: bool) -> None:
        app, ctx = self.app, self.ctx(query)
        if isinstance(body.get("ctx"), str):
            ctx = app.context_for(body["ctx"], ctx.screen)
        if path.startswith("/api/tasks/"):
            return self.send_json(self.task_write(path.rsplit("/", 1)[-1], ctx, body))
        if path == "/api/push":
            return self.push(ctx, body)
        if path == "/api/settings":
            result = app.data.set_settings(ctx, body)
            if result["settings"] and "flowie" in app.engine.repos:
                app.engine.record("flowie", ["app/settings.json"], "app: settings", None)
            if "app_hives" in result["user"]:  # which hives a project shows changed: forget the cached level sets
                with app.data._lock:
                    app.data._ttl_cache.clear()
                app.refresh_repos()
            app.poll()
            return self.send_json(result)
        if path == "/api/claude/ask":
            return self.send_json(self.ask(ctx, body))
        if path == "/api/bridge":
            return self.send_json(self.bridge(ctx, body))
        if path == "/api/visibility":
            known = app.hub.set_visible(str(body.get("client") or ""), bool(body.get("visible")))
            return self.send_json({"ok": known})
        if path == "/api/sync/all":
            return self.send_json(self.sync_all(ctx, body))
        if path == "/api/sync/offline":
            if not isinstance(body.get("on"), bool):
                raise DataError(400, "on must be true or false")
            app.engine.set_offline(body["on"])
            return self.send_json({"offline": app.engine.offline})
        if path == "/api/sync/retry":
            key = self.sync_key(ctx, body.get("level"))
            threading.Thread(target=app.engine.clear_conflict, args=(key,), daemon=True).start()
            return self.send_json({"ok": True})
        if path == "/api/stop":
            self.send_json({"ok": True, "stopping": True})
            threading.Thread(target=app.stop, daemon=True).start()
            return
        return self.area_route("POST", path, ctx, query, body)

    def area_route(self, method: str, path: str, ctx: Context, query: dict, body: dict) -> None:
        """A route an app_area_*.py module declares (app_areas.py); 404 when none does."""
        found = self.app.areas.find(method, path)
        if found is None:
            raise DataError(404, f"no route {path}")
        handler, params = found
        return self.send_json(handler(self.app, ctx, query, body, **params))

    def sync_key(self, ctx: Context, level) -> str:
        lv = self.app.data.level(ctx, level if isinstance(level, str) else None)
        key = self.app.sync_key(lv)
        if key not in self.app.engine.repos:
            self.app.refresh_repos()
        if key not in self.app.engine.repos:
            raise DataError(409, f"{lv.key} is not a git repository the app syncs")
        return key

    def task_write(self, action: str, ctx: Context, body: dict) -> dict:
        return task_write(self.app, ctx, action, body)

    def record(self, key: str, paths: list[str], message: str, category: str | None, own: bool = False) -> dict:
        return record(self.app, key, paths, message, category, own)

    def push(self, ctx: Context, body: dict) -> None:
        if body.get("confirm") is not True:
            raise DataError(400, "a push needs confirm: true, after the person saw what leaves")
        files = body.get("files")
        if not isinstance(files, list) or any(not isinstance(f, str) for f in files):
            raise DataError(400, "files must list exactly what is pending (GET /api/sync)")
        key = self.sync_key(ctx, body.get("level"))
        try:
            result = self.app.engine.push(key, files, True)
        except ValueError as exc:
            raise DataError(409, str(exc), "pending-mismatch") from exc
        except (PermissionError, RuntimeError) as exc:
            raise DataError(400, str(exc)) from exc
        return self.send_json(result)

    def sync_all(self, ctx: Context, body: dict) -> dict:
        """The Sync button: every repository this window shows, at once. `files` maps each level to exactly what is
        pending there (GET /api/sync), as the button named it: the click is the confirmation (EGRESS-CONFIRM)."""
        app = self.app
        if ctx.screen:
            raise DataError(403, "not on a shared screen")
        if body.get("confirm") is not True:
            raise DataError(400, "sync needs confirm: true, after the person saw what leaves")
        if app.engine.offline:
            raise DataError(409, "the app is offline: switch it online first", "offline")
        given = body.get("files") if body.get("files") is not None else {}
        if not isinstance(given, dict) or any(not isinstance(v, list) or any(not isinstance(f, str) for f in v)
                                              for v in given.values()):
            raise DataError(400, "files maps each level to the list of its pending files (GET /api/sync)")
        app.refresh_repos()
        keys = [r["key"] for r in app.engine.snapshot() if app.visible_to({"level": r["key"]}, ctx)]
        public = {app.public_repo({"key": k}, ctx)["level"]: k for k in keys}
        files = {}
        for level, names in given.items():
            if level not in public:
                raise DataError(409, f"{level} is not a repository this window syncs")
            files[public[level]] = names
        try:
            results = app.engine.sync_all(files, True, keys)
        except ValueError as exc:  # "{key}: the files do not match …": name the level as the window knows it
            key, _, rest = str(exc).partition(": ")
            name = next((level for level, k in public.items() if k == key), key)
            raise DataError(409, f"{name}: {rest}", "pending-mismatch") from exc
        except PermissionError as exc:
            raise DataError(409, str(exc), "offline") from exc
        out = []
        for row in results:
            shown = app.public_event({**row, "level": row["level"]}, ctx)
            out.append(shown)
        sent = sum(len(r.get("files") or []) for r in out)
        return {"results": out, "sent": sent, "errors": [r for r in out if r.get("error")]}

    # ── Claude: jobs, threads, the bridge ──

    def ask(self, ctx: Context, body: dict) -> dict:
        app = self.app
        if ctx.screen:
            raise DataError(403, "not on a shared screen")
        prompt = body.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 20000:
            raise DataError(400, "prompt must be 1-20000 characters")
        thread = body.get("thread")
        if thread is not None and (not isinstance(thread, str) or not THREAD_RE.match(thread)):
            raise DataError(400, "thread must be a thread id (a-z, 0-9, -)")
        thread = thread or datetime.now().strftime("t-%Y%m%d-") + secrets.token_hex(3)
        import app_area_ai  # noqa: PLC0415 - the AI area checks the object a question is about

        context = app_area_ai.checked_context(body.get("context"))
        preface = ""
        if isinstance(context, dict) and context:
            preface = "Context from the neuroflow app: " + json.dumps(context, ensure_ascii=False)[:4000] + "\n\n"
            about = app_area_ai.object_line(context)
            if about:
                preface += about + "\n\n"
        elif isinstance(context, str) and context.strip():
            preface = "Context from the neuroflow app: " + context.strip()[:4000] + "\n\n"
        flowie = app.data.flowie_root()
        thread_file = flowie / "app" / "threads" / f"{thread}.jsonl" if flowie.is_dir() else None
        session = None
        if thread_file is not None and thread_file.is_file():
            for line in (app_data.read_text(thread_file) or "").splitlines():
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if isinstance(row, dict) and row.get("session"):
                    session = str(row["session"])
        claude = app.claude or shutil.which("claude") or "claude"
        argv = [claude, "-p", preface + prompt, "--output-format", "stream-json", "--verbose",
                "--allowedTools", "Read,Glob,Grep"]
        if session:
            argv += ["--resume", session]
        jid = "j-" + secrets.token_hex(6)
        job = Job(jid, thread)
        app.jobs[jid] = job
        cwd = ctx.root or (flowie if flowie.is_dir() else app.home)
        if thread_file is not None:
            self.append_thread(thread_file, {"at": utc_iso(), "role": "user", "prompt": prompt,
                                             "context": context if isinstance(context, (dict, str)) else None, "job": jid})

        def work() -> None:
            app.hub.publish({"type": "job", "job": jid, "state": "running", "thread": thread})
            try:
                code = app.runner(argv, Path(cwd), job.add, job.stop)
            except Exception as exc:  # noqa: BLE001
                job.add(json.dumps({"type": "error", "error": str(exc)}))
                code = 1
            job.finish(code)
            if thread_file is not None:
                self.append_thread(thread_file, {"at": utc_iso(), "role": "assistant", "text": job.result, "job": jid,
                                                 "code": code, "session": job.session})
                if "flowie" in app.engine.repos:
                    rel = thread_file.relative_to(flowie).as_posix()
                    try:
                        app.engine.record("flowie", [rel], f"app: thread {thread}", None)
                    except Exception:  # noqa: BLE001
                        pass
            app.hub.publish({"type": "job", "job": jid, "state": "done", "code": code, "thread": thread})

        threading.Thread(target=work, name=f"nf-app-{jid}", daemon=True).start()
        return {"job": jid, "thread": thread, "stream": f"/api/jobs/{jid}/stream"}

    def append_thread(self, path: Path, row: dict) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "ab") as fh:
            fh.write((json.dumps(row, ensure_ascii=False) + "\n").encode("utf-8"))

    def bridge(self, ctx: Context, body: dict) -> dict:
        """Appends a `pending` request to requests.jsonl for the live session (commands/app.md → The bridge).

        The file is append-only and a request's state is its last line: the neuroflow mod (or the prose) appends
        `{id, at, status: "taken" | "dismissed", by}` when the person takes or dismisses it. Nothing rewrites a line.
        """
        if ctx.screen:
            raise DataError(403, "not on a shared screen")
        command = body.get("command")
        if not isinstance(command, str) or not command.startswith("/") or len(command) > 500 \
                or any(ord(ch) < 32 for ch in command):
            raise DataError(400, "command must be one line starting with / (at most 500 characters)")
        rid = "r-" + secrets.token_hex(6)
        row = {"id": rid, "at": utc_iso(), "command": command, "context": ctx.id,
               "project": str(ctx.root) if ctx.root else None, "status": "pending"}
        append_request(self.app.home, row)
        return {"id": rid, "queued": True}

    # ── server-sent events ──

    def sse_start(self) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True

    def sse_send(self, event: str, data: dict, eid: int | None = None) -> None:
        text = (f"id: {eid}\n" if eid is not None else "") + f"event: {event}\n" + "data: " + encode(data).decode("utf-8") + "\n\n"
        self.wfile.write(text.encode("utf-8"))
        self.wfile.flush()

    def events(self, ctx: Context, query: dict) -> None:
        app = self.app
        visible = (self.q(query, "visible") or "1") not in ("0", "false")
        try:
            last = int(self.headers.get("Last-Event-ID") or self.q(query, "since") or 0)
        except ValueError:
            last = 0
        sub = app.hub.subscribe(ctx, visible)
        try:
            self.sse_start()
            self.wfile.write(b"retry: 3000\n\n")
            self.sse_send("ready", {"type": "ready", "client": sub.id, "context": ctx.id})
            for event in app.hub.since(last):
                if app.visible_to(event, ctx):
                    self.sse_send(event["type"], app.public_event(event, ctx), event["id"])
            while not app.stopping.is_set():
                try:
                    event = sub.queue.get(timeout=HEARTBEAT)
                except queue.Empty:
                    self.wfile.write(b": keep-alive\n\n")
                    self.wfile.flush()
                    continue
                if event is None:
                    break
                if app.visible_to(event, ctx):
                    self.sse_send(event["type"], app.public_event(event, ctx), event["id"])
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            app.hub.unsubscribe(sub)

    def job_stream(self, jid: str) -> None:
        if not JOB_RE.match(jid):
            raise DataError(400, "not a job id")
        job = self.app.jobs.get(jid)
        if job is None:
            raise DataError(404, "no such job")
        sent = 0
        try:
            self.sse_start()
            while True:
                with job.cond:
                    while sent >= len(job.lines) and not job.done:
                        job.cond.wait(HEARTBEAT)
                        if sent >= len(job.lines) and not job.done:
                            break
                    rows = job.lines[sent:]
                    done = job.done and sent + len(rows) >= len(job.lines)
                for row in rows:
                    self.sse_send("line", row, sent)
                    sent += 1
                if not rows and not done:
                    self.wfile.write(b": keep-alive\n\n")
                    self.wfile.flush()
                if done:
                    self.sse_send("end", {"type": "end", "job": jid, "code": job.code, "result": job.result,
                                          "thread": job.thread})
                    return
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            return


def run(home: Path, port: int = DEFAULT_PORT, root: Path | None = None, screen: bool = False,
        idle_seconds: float = IDLE_SECONDS, sync: bool = True, offline: bool = False) -> int:
    """Serve in the foreground until stopped (app.py serve)."""
    app = App(home, root=root, screen=screen, idle_seconds=idle_seconds, sync=sync, offline=offline)
    app.start(port, background=False)
    try:
        assert app.server is not None
        app.server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        app.stop()
        if app.server is not None:
            app.server.server_close()
    return 0
