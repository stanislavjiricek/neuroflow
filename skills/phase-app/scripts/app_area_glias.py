#!/usr/bin/env python3
"""app_area_glias.py: the person's glias, the always-on agents they deployed on their machines (neuroflow-core → glia).

A glia has its own git repository (`glia.md`, `schedule.json`, `inbox/{id}.md`, `done/{id}.md`, `journal/`,
`memory.md`) and a heartbeat in the ref `refs/glia/heartbeat` (one parentless commit holding `heartbeat.json`,
force-pushed). The person registers theirs as `glias: [{name, repo}]` in ~/.neuroflow/user.yaml, with `repo` as
org/repo or a git URL. The app talks to a glia only through git — no ssh, no open port:

- a viewer clone per glia in the machine-local ~/.neuroflow/glias/{name}/, cloned on first need;
- while a window is open, every 30 s: a fetch of the branch and of `refs/glia/heartbeat`, and a fast-forward (a task
  whose push failed before is put on top and pushed then). A GET never fetches: it reads the clones;
- a task is one new file `inbox/{id}.md` (id `YYYYMMDD-HHMMSS-{slug}`), committed and pushed at once without a dialog:
  the glia's repository is the person's own private repository, set up explicitly, so it has the flowie's
  EGRESS-CONFIRM exception. Nothing else is ever written there.

As an area (app_areas.py) it adds these routes, all private (403 on a shared screen):

    GET  /api/glias                         every registered glia: alive, machine, state, task, inbox, results
    POST /api/glias/{name}/send {title, body?, project?, object?, reply_to?}   a task into its inbox
    POST /api/glias/{name}/reply {id, text}                                   an answer: a task with reply_to

and `GET /api/ai/centre` adds each glia's running task, its inbox and the results that need the person, as items with
`glia: name` (centre_items). No answer carries a folder path. Standard library only; Python 3.10+.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import threading
import time
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import app_data  # noqa: E402
from app_data import DataError, script  # noqa: E402
from app_sync import git_env  # noqa: E402

if "app_area_ai" in sys.modules:  # as the server's areas (or a test) loaded it
    ai = sys.modules["app_area_ai"]
else:
    import app_area_ai as ai  # noqa: E402

REFRESH_EVERY = 30.0  # seconds between fetches while a window is open
ALIVE_SECONDS = 180.0  # a heartbeat younger than this: the glia is alive
SKEW_SECONDS = 600.0  # a heartbeat at most this far in the future (the other machine's clock) still counts
NEEDS_DAYS = 7  # a result without a question waits for the person this many days
DONE_SHOWN = 20  # results per glia in GET /api/glias
DONE_READ = 500  # results read at most per glia (the newest)
PUSH_TRIES = 3
HEARTBEAT_REF = "refs/glia/heartbeat"
NAME_RE = app_data.GLIA_NAME_RE
ID_RE = re.compile(r"^[0-9]{8}-[0-9]{6}-[a-z0-9][a-z0-9-]{0,63}$")
MACHINE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$")
STATES = ("idle", "working", "paused", "stopped", "error")
OUTCOMES = ai.OUTCOMES
MAX_TITLE, MAX_BODY, MAX_REPLY = 200, 20000, 8000
DEFAULT_HOST = "https://github.com"  # where org/repo lives, as for the flowie (neuroflow-core → Personal layer)


# ── small helpers ───────────────────────────────────────────────────────────────────────────────

def glias_dir(home: Path) -> Path:
    return home / ".neuroflow" / "glias"


def clone_dir(home: Path, name: str) -> Path:
    return glias_dir(home) / name


def repo_url(repo: str) -> str:
    """org/repo as a git URL; a URL as it is."""
    return f"{DEFAULT_HOST}/{repo}.git" if app_data.ORG_REPO_RE.match(repo) else repo


def git(cwd: Path, *args: str, timeout: float = 60) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(["git", "-C", str(cwd), "-c", "core.quotepath=off", *args], capture_output=True,
                              text=True, encoding="utf-8", errors="replace", stdin=subprocess.DEVNULL,
                              timeout=timeout, env=git_env())
    except subprocess.TimeoutExpired:
        return subprocess.CompletedProcess(args, 124, "", f"git {args[0]} timed out after {timeout:g} s")


# an absolute path anywhere in a line: /a/b, C:\a, C:/a, \\server — never a URL's // or its path
PATH_RE = re.compile(r"(?<![\w:/.~-])(?:[A-Za-z]:[\\/]|\\\\|/)[^\s'\"]*")


def scrub(text: str, home: Path) -> str:
    """One line of git's words for an answer: the home folder as ~, every other path dropped."""
    text = " ".join((text or "").split())[:400]
    for raw in sorted({str(home), home.as_posix(), str(home).replace("/", "\\")}, key=len, reverse=True):
        text = re.sub(re.escape(raw) + r"[^\s'\"]*", "~", text, flags=re.I)
    return PATH_RE.sub("…", text)


def first_error(proc: subprocess.CompletedProcess, home: Path) -> str:
    for line in (proc.stderr or proc.stdout or "").splitlines():
        line = line.strip()
        if line and not line.lower().startswith(("hint:", "warning:")):
            return scrub(line.removeprefix("fatal: ").removeprefix("error: "), home)
    return f"git exit code {proc.returncode}"


def unquote(value):
    """A frontmatter string written with JSON escapes inside double quotes, unescaped; anything else as it is."""
    if isinstance(value, str) and "\\" in value:
        try:
            out = json.loads('"' + value + '"')
            return out if isinstance(out, str) else value
        except ValueError:
            return value
    return value


def text_of(value, limit: int) -> str | None:
    value = unquote(value)
    if not isinstance(value, str) or not value.strip():
        return None
    return " ".join(value.split())[:limit]


def number(value) -> float:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    try:
        return float(str(value))
    except (TypeError, ValueError):
        return 0.0


def id_stamp(task_id: str) -> float | None:
    try:
        return datetime.strptime(task_id[:15], "%Y%m%d-%H%M%S").replace(tzinfo=timezone.utc).timestamp()
    except ValueError:
        return None


def read_file(path: Path) -> tuple[dict, str]:
    """A glia file's frontmatter and body (nf_check's reader: one parser for every frontmatter)."""
    fm, body, _ = script("nf_check").split_frontmatter(app_data.read_text(path) or "")
    return (fm if isinstance(fm, dict) else {}), body or ""


def slug_of(title: str) -> str:
    """The `{slug}` of a task id: the title in a-z, 0-9 and -, at most 40 characters."""
    ascii_title = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode("ascii").lower()
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_title).strip("-")[:40].strip("-")
    return slug or "task"


def one_line(value, name: str, limit: int) -> str:
    if (not isinstance(value, str) or not value.strip() or len(value) > limit
            or any(ord(ch) < 32 or ord(ch) == 127 for ch in value)):
        raise DataError(400, f"{name} must be one line of 1-{limit} characters")
    return " ".join(value.split())


def free_text(value, name: str, limit: int, need: bool) -> str:
    if value is None and not need:
        return ""
    if (not isinstance(value, str) or (need and not value.strip()) or len(value) > limit
            or any((ord(ch) < 32 and ch not in "\n\t") or ord(ch) == 127 for ch in value)):
        raise DataError(400, f"{name} must be {'1' if need else '0'}-{limit} characters of text")
    return value.replace("\r\n", "\n").strip()


def checked_name(value) -> str:
    if not isinstance(value, str) or not NAME_RE.match(value):
        raise DataError(400, "the glia's name is a-z, 0-9 and -, at most 40 characters")
    return value


def checked_id(value, name: str = "id") -> str:
    if not isinstance(value, str) or not ID_RE.match(value):
        raise DataError(400, f"{name} must be a task id: YYYYMMDD-HHMMSS-slug")
    return value


# ── the task file (the contract: inbox/{id}.md) ─────────────────────────────────────────────────

def yaml_str(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)  # a JSON string is a YAML double-quoted scalar


def task_text(task_id: str, title: str, sender: str, at: str, body: str, project: str | None = None,
              reply_to: str | None = None, obj: dict | None = None) -> str:
    lines = ["---", f"id: {task_id}", f"title: {yaml_str(title)}", f"from: {yaml_str(sender)}", f"at: {at}"]
    if project:
        lines.append(f"project: {project}")
    if reply_to:
        lines.append(f"reply_to: {reply_to}")
    if obj:
        lines.append("object:")
        lines += [f"  {key}: {yaml_str(obj[key])}" for key in ("kind", "id", "level", "project", "title") if obj.get(key)]
    lines += ["---", "", body.strip() or title, ""]
    return "\n".join(lines)


def write_task(clone: Path, title: str, body: str, sender: str, now: float, project: str | None = None,
               reply_to: str | None = None, obj: dict | None = None) -> str:
    """Writes inbox/{id}.md in a clone of the glia's repository (not committed): the id is `YYYYMMDD-HHMMSS-{slug}`
    of now in UTC and the title, made unique within the clone's inbox and done folders. Answers the id.

    It does what `glia.py agent send --dir` does (G1); the two follow one contract (neuroflow-core → glia)."""
    stamp = datetime.fromtimestamp(now, timezone.utc)
    base = f"{stamp:%Y%m%d-%H%M%S}-{slug_of(title)}"
    task_id, n = base, 2
    while (clone / "inbox" / f"{task_id}.md").exists() or (clone / "done" / f"{task_id}.md").exists():
        task_id, n = f"{base}-{n}", n + 1
    at = stamp.isoformat(timespec="seconds").replace("+00:00", "Z")
    path = clone / "inbox" / f"{task_id}.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "xb") as fh:  # bytes: LF on every system
        fh.write(task_text(task_id, title, sender, at, body, project, reply_to, obj).encode("utf-8"))
    return task_id


# ── reading a viewer clone ──────────────────────────────────────────────────────────────────────

def read_heartbeat(clone: Path) -> dict | None:
    proc = git(clone, "cat-file", "-p", f"{HEARTBEAT_REF}:heartbeat.json", timeout=20)
    if proc.returncode != 0:
        return None
    try:
        data = json.loads(proc.stdout)
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def heartbeat_view(hb: dict | None, now: float, home: Path) -> dict:
    """What the heartbeat says, checked and bounded: alive (under 3 minutes old), the machine's label (never a
    path), the state, the running task, the inbox count."""
    if not hb:
        return {"alive": False, "machine": None, "state": None, "task": None, "last_seen": None, "warning": None,
                "version": None, "beat_inbox": None}
    at = hb.get("at") if isinstance(hb.get("at"), str) else None
    stamp = ai.stamp_of(at) if at else None
    machine = hb.get("machine") if isinstance(hb.get("machine"), str) and MACHINE_RE.match(hb["machine"]) else None
    task = hb.get("task") if isinstance(hb.get("task"), dict) else None
    if task is not None:
        tid = task.get("id") if isinstance(task.get("id"), str) and ID_RE.match(task["id"]) else None
        task = {"id": tid, "title": text_of(task.get("title"), 300) or tid or "a task",
                "started": task.get("started") if isinstance(task.get("started"), str) else None} if tid else None
    warning = text_of(hb.get("warning"), 300)
    inbox = hb.get("inbox")
    # alive: under 3 minutes old; a clock a few minutes ahead on the glia's machine still counts
    return {"alive": stamp is not None and -SKEW_SECONDS < now - stamp < ALIVE_SECONDS,
            "machine": machine, "state": hb.get("state") if hb.get("state") in STATES else None, "task": task,
            "last_seen": at if stamp is not None else None, "warning": scrub(warning, home) if warning else None,
            "version": text_of(hb.get("version"), 40),
            "beat_inbox": inbox if isinstance(inbox, int) and not isinstance(inbox, bool) else None}


def read_inbox(clone: Path) -> list[dict]:
    out = []
    for path in sorted((clone / "inbox").glob("*.md")):
        if not ID_RE.match(path.stem):
            continue
        fm, _ = read_file(path)
        project = fm.get("project") if isinstance(fm.get("project"), str) and ai.PROJECT_RE.match(fm["project"]) else None
        reply = fm.get("reply_to") if isinstance(fm.get("reply_to"), str) and ID_RE.match(fm["reply_to"]) else None
        out.append({"id": path.stem, "title": text_of(fm.get("title"), 300) or path.stem,
                    "at": fm.get("at") if isinstance(fm.get("at"), str) else None,
                    "from": text_of(fm.get("from"), 80), "project": project, "reply_to": reply})
    return out


def done_item(path: Path, fm: dict, body: str) -> dict:
    """One result: its frontmatter, and its sections read as F1's parse_report reads a run's report — the outcome the
    frontmatter names first, so the same rules hold (a question without a question reads as review)."""
    outcome = fm.get("outcome") if fm.get("outcome") in OUTCOMES else "review"
    report = ai.parse_report(f"## Outcome\n{outcome}\n\n{body}")
    project = fm.get("project") if isinstance(fm.get("project"), str) and ai.PROJECT_RE.match(fm["project"]) else None
    branch = fm.get("branch") if isinstance(fm.get("branch"), str) and fm["branch"] == f"glia/{path.stem}" else None
    reply = fm.get("reply_to") if isinstance(fm.get("reply_to"), str) and ID_RE.match(fm["reply_to"]) else None
    out = {"id": path.stem, "title": text_of(fm.get("title"), 300) or path.stem, "outcome": report["kind"],
           "started": fm.get("started") if isinstance(fm.get("started"), str) else None,
           "finished": fm.get("finished") if isinstance(fm.get("finished"), str) else None,
           "turns": int(number(fm.get("turns"))), "usd": round(number(fm.get("usd")), 4), "project": project,
           "branch": branch, "reply_to": reply, "summary": report["summary"], "questions": report["questions"],
           "followups": [{"title": f["title"]} for f in report["followups"]], "meeting": report.get("meeting"),
           "reason": report.get("reason")}
    return out


def read_done(clone: Path) -> list[dict]:
    """The newest results first (ids sort by time), at most DONE_READ."""
    paths = sorted((p for p in (clone / "done").glob("*.md") if ID_RE.match(p.stem)), key=lambda p: p.stem,
                   reverse=True)[:DONE_READ]
    out = []
    for path in paths:
        fm, body = read_file(path)
        out.append(done_item(path, fm, body))
    return out


def description_of(clone: Path) -> str | None:
    fm, _ = read_file(clone / "glia.md")
    return text_of(fm.get("description"), 300)


def needs_you(item: dict, replied: set[str], now: float) -> bool:
    """A result needs the person until they answer it (a later task with `reply_to` its id): a question or a blocked
    task for as long as it takes, any other result for NEEDS_DAYS days after it finished."""
    if item["id"] in replied:
        return False
    if item["outcome"] in ("question", "blocked"):
        return True
    stamp = ai.stamp_of(item.get("finished")) or id_stamp(item["id"])
    return stamp is not None and now - stamp < NEEDS_DAYS * 86400


def glia_view(home: Path, glia: dict, now: float, status: dict | None) -> dict:
    """One glia as GET /api/glias shows it, read from its viewer clone only."""
    clone = clone_dir(home, glia["name"])
    status = status or {}
    cloned = (clone / ".git").exists()
    beat = heartbeat_view(read_heartbeat(clone) if cloned else None, now, home)
    inbox = read_inbox(clone) if cloned else []
    done = read_done(clone) if cloned else []
    replied = {t["reply_to"] for t in inbox + done if t.get("reply_to")}
    for item in done:
        item["replied"] = item["id"] in replied
        item["needs_you"] = needs_you(item, replied, now)
    return {"name": glia["name"], "repo": app_data.glia_repo_name(glia["repo"]),
            "description": description_of(clone) if cloned else None, "cloned": cloned,
            "fetched": status.get("fetched"), "error": status.get("error"), "refreshing": bool(status.get("busy")),
            "alive": beat["alive"], "machine": beat["machine"], "state": beat["state"], "task": beat["task"],
            "last_seen": beat["last_seen"], "warning": beat["warning"], "version": beat["version"],
            "inbox": len(inbox), "queued": inbox, "needs_you": sum(1 for d in done if d["needs_you"]),
            "done": done[:DONE_SHOWN], "waiting": [d for d in done if d["needs_you"]][:50]}


# ── the glias of one server: refresh, send ──────────────────────────────────────────────────────

_glias: dict[int, "Glias"] = {}
_glias_lock = threading.Lock()


def glias(app) -> "Glias":
    with _glias_lock:
        found = _glias.get(id(app))
        if found is None or found.app is not app:
            found = _glias[id(app)] = Glias(app)
        return found


class Glias:
    """The viewer clones of one server's person: cloned on first need, fetched in the background, written to only
    with a task file."""

    def __init__(self, app) -> None:
        self.app = app
        self.locks: dict[str, threading.Lock] = {}
        self.lock = threading.Lock()
        self.status: dict[str, dict] = {}  # name → {fetched, error, busy, seen}
        self.thread: threading.Thread | None = None

    def configured(self) -> list[dict]:
        return app_data.user_glias(self.app.home)[0]

    def find(self, name) -> dict:
        checked_name(name)
        found = next((g for g in self.configured() if g["name"] == name), None)
        if found is None:
            raise DataError(404, f"no glia {name} in glias: of ~/.neuroflow/user.yaml", "unknown-glia")
        return found

    def lock_of(self, name: str) -> threading.Lock:
        with self.lock:
            return self.locks.setdefault(name, threading.Lock())

    def offline(self) -> bool:
        return bool(getattr(getattr(self.app, "engine", None), "offline", False))

    def note(self, name: str, **fields) -> None:
        with self.lock:
            self.status.setdefault(name, {}).update(fields)

    def status_of(self, name: str) -> dict:
        with self.lock:
            return dict(self.status.get(name) or {})

    # ── git ──

    def ensure_clone(self, glia: dict) -> Path:
        """The viewer clone, cloned now when it is missing; its origin follows user.yaml."""
        home, url = self.app.home, repo_url(glia["repo"])
        clone = clone_dir(home, glia["name"])
        if (clone / ".git").exists():
            current = git(clone, "remote", "get-url", "origin", timeout=20).stdout.strip()
            if current != url:
                git(clone, "remote", "set-url", "origin", url, timeout=20)
            return clone
        if self.offline():
            raise DataError(409, "the app is offline: a glia's repository is cloned once you go online", "offline")
        if clone.exists():
            shutil.rmtree(clone, ignore_errors=True)
        clone.parent.mkdir(parents=True, exist_ok=True)
        proc = git(clone.parent, "clone", "--quiet", "-c", "core.autocrlf=false", url, glia["name"], timeout=180)
        if proc.returncode != 0:
            shutil.rmtree(clone, ignore_errors=True)
            raise DataError(503, f"{glia['name']}: its repository could not be cloned: {first_error(proc, home)}",
                            "unreachable")
        return clone

    def upstream(self, clone: Path) -> tuple[int, int] | None:
        counted = git(clone, "rev-list", "--left-right", "--count", "HEAD...@{u}", timeout=20)
        parts = counted.stdout.split()
        if counted.returncode != 0 or len(parts) != 2 or not all(p.isdigit() for p in parts):
            return None
        return int(parts[0]), int(parts[1])

    def fetch(self, clone: Path) -> str | None:
        """The branch and the heartbeat ref, then a fast-forward; a task committed here before and not pushed yet
        goes on top and leaves. Answers an error, or None."""
        home = self.app.home
        proc = git(clone, "fetch", "--quiet", "--prune", "origin", timeout=120)
        if proc.returncode != 0:
            return f"could not fetch: {first_error(proc, home)}"
        git(clone, "fetch", "--quiet", "--force", "origin", f"+{HEARTBEAT_REF}:{HEARTBEAT_REF}", timeout=60)
        counts = self.upstream(clone)
        if counts is None:
            return None  # an empty repository: nothing to follow yet
        ahead, behind = counts
        if behind and not ahead:
            done = git(clone, "merge", "--ff-only", "--quiet", "@{u}", timeout=60)
            if done.returncode != 0:
                return f"could not fast-forward: {first_error(done, home)}"
        elif ahead:
            return self.push(clone)
        return None

    def push(self, clone: Path) -> str | None:
        """Pushes this clone's commits (task files only), putting them on top of what arrived and trying again when
        the glia pushed meanwhile. Answers an error, or None."""
        home = self.app.home
        branch = git(clone, "symbolic-ref", "--short", "-q", "HEAD", timeout=20).stdout.strip() or "main"
        error = None
        for _ in range(PUSH_TRIES):
            counts = self.upstream(clone)
            if counts is not None and counts[1]:
                rebased = git(clone, "rebase", "--quiet", "@{u}", timeout=120)
                if rebased.returncode != 0:
                    git(clone, "rebase", "--abort", timeout=60)
                    return f"could not put the task on top: {first_error(rebased, home)}"
            proc = git(clone, "push", "--quiet", "origin", f"HEAD:refs/heads/{branch}", timeout=120)
            if proc.returncode == 0:
                git(clone, "fetch", "--quiet", "origin", timeout=60)  # @{u} follows what was pushed
                if counts is None:
                    git(clone, "branch", "--quiet", f"--set-upstream-to=origin/{branch}", timeout=20)
                return None
            error = f"could not push: {first_error(proc, home)}"
            if not re.search(r"rejected|non-fast-forward|fetch first|stale info", proc.stderr or "", re.I):
                return error
            fetched = git(clone, "fetch", "--quiet", "origin", timeout=120)
            if fetched.returncode != 0:
                return f"could not fetch: {first_error(fetched, home)}"
        return error

    def signature(self, clone: Path) -> str:
        head = git(clone, "rev-parse", "-q", "--verify", "HEAD", timeout=20).stdout.strip()
        beat = git(clone, "rev-parse", "-q", "--verify", HEARTBEAT_REF, timeout=20).stdout.strip()
        return f"{head}:{beat}"

    def refresh(self, glia: dict) -> None:
        """One glia now: cloned when missing, fetched, fast-forwarded; a `glias` event when something changed."""
        name = glia["name"]
        if self.offline():
            return
        with self.lock_of(name):
            self.note(name, busy=True)
            before = self.status_of(name)
            error = None
            try:
                clone = self.ensure_clone(glia)
                error = self.fetch(clone)
                seen = self.signature(clone)
            except DataError as exc:
                error, seen = exc.message, before.get("seen")
            except Exception as exc:  # noqa: BLE001 - a refresh never takes the server down
                error, seen = scrub(str(exc), self.app.home), before.get("seen")
            self.note(name, busy=False, error=error, seen=seen, fetched=ai.utc_iso(self.app.clock()))
        if seen != before.get("seen") or error != before.get("error"):
            self.app.hub.publish({"type": "glias", "glia": name})

    def refresh_all(self, names: list[str] | None = None) -> None:
        targets = [g for g in self.configured() if names is None or g["name"] in names]
        threads = [threading.Thread(target=self.refresh, args=(g,), name=f"nf-app-glia-{g['name']}", daemon=True)
                   for g in targets]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(240)

    def start(self) -> None:
        if self.thread is not None and self.thread.is_alive():
            return
        self.thread = threading.Thread(target=self.loop, name="nf-app-glias", daemon=True)
        self.thread.start()

    def loop(self) -> None:
        """Every glia every 30 s while a window is open; nothing while none is, or while the app is offline."""
        due = 0.0
        while not self.app.stopping.wait(1.0):
            clients, _ = self.app.hub.counts()
            if clients <= 0 or time.monotonic() < due or self.offline() or not self.configured():
                continue
            due = time.monotonic() + REFRESH_EVERY
            try:
                self.refresh_all()
            except Exception:  # noqa: BLE001 - one failed round must not stop the loop
                pass

    # ── a task ──

    def send(self, glia: dict, title: str, body: str, project: str | None, reply_to: str | None,
             obj: dict | None) -> dict:
        """inbox/{id}.md written, committed and pushed (no dialog: the EGRESS-CONFIRM exception for a glia's own
        repository). A push that fails leaves the commit here; the next refresh sends it."""
        home, name = self.app.home, glia["name"]
        sender = self.app.data.handle() if hasattr(self.app, "data") else None
        sender = sender if isinstance(sender, str) and re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$", sender) else "app"
        with self.lock_of(name):
            clone = self.ensure_clone(glia)
            if not self.offline():
                self.fetch(clone)  # current first: fewer pushes that have to go on top
            task_id = write_task(clone, title, body, sender, self.app.clock(), project, reply_to, obj)
            rel = f"inbox/{task_id}.md"
            ident = [] if git(clone, "config", "user.email", timeout=20).stdout.strip() else \
                ["-c", f"user.name={sender}", "-c", f"user.email={sender}@users.noreply.invalid"]
            git(clone, "add", "--", rel, timeout=30)
            committed = git(clone, *ident, "commit", "--quiet", "--no-verify", "-m", f"glia: task {task_id}", "--",
                            rel, timeout=60)
            if committed.returncode != 0:
                git(clone, "rm", "--quiet", "--cached", "--ignore-unmatch", "--", rel, timeout=30)
                (clone / rel).unlink(missing_ok=True)
                raise DataError(500, f"{name}: the task could not be committed: {first_error(committed, home)}")
            why = "the app is offline: the task leaves once you go online" if self.offline() else self.push(clone)
            self.note(name, seen=self.signature(clone), error=why)
        self.app.hub.publish({"type": "glias", "glia": name})
        fm, _ = read_file(clone / rel)
        task = {"id": task_id, "title": title, "at": fm.get("at"), "project": project, "reply_to": reply_to}
        out = {"name": name, "id": task_id, "pushed": why is None, "task": task}
        if why:
            out["why"] = why
        return out


def start(app) -> None:
    """The server calls this once it listens (app_areas.Areas.start): the refresh loop."""
    glias(app).start()


# ── the routes ──────────────────────────────────────────────────────────────────────────────────

def get_glias(app, ctx, query, body) -> dict:
    """Every glia of `glias:` from its viewer clone (never a fetch in a request): `{glias, ignored, every, offline}`."""
    ai.private(ctx)
    gx = glias(app)
    configured, ignored = app_data.user_glias(app.home)
    now = app.clock()
    return {"glias": [glia_view(app.home, g, now, gx.status_of(g["name"])) for g in configured], "ignored": ignored,
            "every": REFRESH_EVERY, "alive_within": ALIVE_SECONDS, "offline": gx.offline()}


def post_send(app, ctx, query, body, name: str) -> dict:
    """POST /api/glias/{name}/send {title, body?, project?, object?, reply_to?}."""
    ai.private(ctx)
    gx = glias(app)
    glia = gx.find(name)
    title = one_line(body.get("title"), "title", MAX_TITLE)
    text = free_text(body.get("body"), "body", MAX_BODY, need=False)
    project = body.get("project")
    if project in (None, ""):
        project = None
    elif not isinstance(project, str) or not ai.PROJECT_RE.match(project):
        raise DataError(400, "project must be a project's card id")
    reply_to = checked_id(body.get("reply_to"), "reply_to") if body.get("reply_to") is not None else None
    obj = ai.checked_object(body.get("object"))
    return gx.send(glia, title, text, project, reply_to, obj)


def post_reply(app, ctx, query, body, name: str) -> dict:
    """POST /api/glias/{name}/reply {id, text}: the answer to a result (a question, a blocked task) as a new task
    with `reply_to` its id, in the same project."""
    ai.private(ctx)
    gx = glias(app)
    glia = gx.find(name)
    task_id = checked_id(body.get("id"))
    text = free_text(body.get("text"), "text", MAX_REPLY, need=True)
    clone = clone_dir(app.home, glia["name"])
    path = clone / "done" / f"{task_id}.md"
    if not path.is_file():
        raise DataError(404, f"{glia['name']} has no result {task_id}", "unknown-result")
    fm, done_body = read_file(path)
    item = done_item(path, fm, done_body)
    title = " ".join(f"Re: {item['title']}".split())[:MAX_TITLE]
    return gx.send(glia, title, text, item.get("project"), task_id, None)


def centre_items(app) -> list[dict]:
    """The command centre's rows of every glia, from its viewer clone (never a fetch): its running task, the tasks in
    its inbox (waiting while it is not alive), and the results that need the person. Each has `glia` (its name) and
    `glia_machine` (where it runs), a key of its own and no folder."""
    home, now = app.home, app.clock()
    known = ai.registered(home)
    names: dict[str, str] = {}

    def project_name(card: str | None) -> str | None:
        if not card:
            return None
        if card not in names:
            root = known.get(card)
            names[card] = ai.project_name(root) if root is not None and root.is_dir() else card
        return names[card]

    out = []
    for glia in app_data.user_glias(home)[0]:
        name = glia["name"]
        clone = clone_dir(home, name)
        if not (clone / ".git").exists():
            continue
        view = glia_view(home, glia, now, None)
        base = {"glia": name, "glia_machine": view["machine"], "mode": "background", "usd": 0.0, "turns": 0,
                "limits": [], "log_tail": [], "files": []}
        running = view["task"]["id"] if view["alive"] and view["state"] == "working" and view["task"] else None
        for task in view["queued"]:
            item = {**base, "key": f"glia/{name}/{task['id']}", "slug": task["id"], "title": task["title"],
                    "project": task["project"], "project_name": project_name(task["project"]), "created": task["at"],
                    "updated": task["at"]}
            if task["id"] == running:
                item.update(state="running", started=view["task"]["started"])
            elif view["alive"]:
                item.update(state="queued")
            else:
                seen = "no heartbeat for over 3 minutes" if view["last_seen"] else "no heartbeat yet"
                item.update(state="waiting", reason=f"glia {name} is not running ({seen})")
            out.append(item)
        if running and running not in {t["id"] for t in view["queued"]}:
            out.append({**base, "key": f"glia/{name}/{running}", "slug": running, "title": view["task"]["title"],
                        "project": None, "project_name": None, "state": "running", "started": view["task"]["started"]})
        for done in view["waiting"]:
            item = {**base, "key": f"glia/{name}/{done['id']}", "slug": done["id"], "title": done["title"],
                    "state": "blocked" if done["outcome"] == "blocked" else "review", "outcome": done["outcome"],
                    "project": done["project"], "project_name": project_name(done["project"]),
                    "branch": done["branch"], "summary": done["summary"], "questions": done["questions"],
                    "followups": [{"slug": "", "title": f["title"]} for f in done["followups"]],
                    "meeting": done["meeting"], "reason": done["reason"], "started": done["started"],
                    "finished": done["finished"], "updated": done["finished"], "turns": done["turns"],
                    "usd": done["usd"]}
            out.append(item)
    return out


ROUTES = {
    ("GET", "/api/glias"): get_glias,
}

PATTERNS = [
    ("POST", r"^/api/glias/(?P<name>[^/]{1,120})/send$", post_send),
    ("POST", r"^/api/glias/(?P<name>[^/]{1,120})/reply$", post_reply),
]
