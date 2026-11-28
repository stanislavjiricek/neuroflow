#!/usr/bin/env python3
"""glia_agent — glia's always-on agents: each glia has its own git repository and runs on the machine it is deployed on.

Loaded by glia.py (`glia.py agent …` and the service loop), never run on its own; glia.py sets `G` to itself on load.
The contract is neuroflow-core -> glia (the glia repository, agents.json, the heartbeat ref); the working detail is
the phase-glia skill. A glia's repository:

    glia.md               who it is (frontmatter: name, description, created, tools, limits, data, projects) and its
                          standing instructions (the body)
    schedule.json         {"jobs": [{id, every, at, weekday?, day?, prompt, project?}]}
    inbox/{id}.md         a task sent to it (written by the sender, removed by the glia when it is done)
    done/{id}.md          the result (the glia only)
    journal/{YYYY-MM}.md  "- YYYY-MM-DDTHH:MMZ {what it did}" lines (the glia only; merge=union)
    memory.md             its own long-lived notes (the glia only)
    refs/glia/heartbeat   one parentless commit holding heartbeat.json, force-pushed

On this machine: ~/.neuroflow/glia/agents.json (what is deployed here), the working clone agents/{name}/, the scratch
folder agents/{name}-work/ (no repository) and agent-local/{name}/ (state.json, runs.jsonl, logs/). A task with a
project runs in a worktree of that project on glia/{id} (app_area_ai's worktree code), never on the person's branch,
and the project is never pushed. The glia pushes only to its own repository.

    glia.py agent new --name N --dir D [--description TEXT] [--remote URL]
    glia.py agent deploy --name N --repo URL [--project CARD=FOLDER ...]
    glia.py agent undeploy --name N
    glia.py agent list
    glia.py agent send --dir CLONE --title T [--body B | --body-file F] [--project P] [--reply-to ID] [--from HANDLE]
                       [--object JSON]
    glia.py agent status --dir CLONE [--no-fetch] [--limit N]
    glia.py agent tick --name N

Every subcommand takes --json. Exit codes: 0 = done, 1 = a finding (not pushed, not alive-checkable, a glia.md
error, a task is running), 2 = usage or runtime error (a bad name or id, no such glia, not a glia repository).
Standard library only; Python 3.10+.
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

G = None  # glia.py, set by glia.agents_module() right after this file is loaded

NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
TASK_ID_RE = re.compile(r"^\d{8}-\d{6}-[a-z0-9][a-z0-9-]{0,62}$")
JOB_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
CARD_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$")
HANDLE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
SAFE_SCALAR = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/@+-]*$")
PROTOCOL = 1
PULL_EVERY = 30.0      # seconds between pulls of a glia's repository
BEAT_EVERY = 60.0      # seconds between heartbeats (and on every change)
ALIVE_SECONDS = 180.0  # a heartbeat younger than this: the glia is alive
PUSH_ATTEMPTS = 4
JOURNAL_LINES = 20
DONE_LIMIT = 20
MAX_TITLE = 300
MAX_BODY = 20000
MAX_MEMORY = 64000
DEFAULT_TOOLS = ["Read", "Glob", "Grep", "Edit", "Write"]
DEFAULT_LIMITS = [{"metric": "turns", "max": 30, "per": "run"}, {"metric": "usd", "max": 2, "per": "run"},
                  {"metric": "usd", "max": 10, "per": "week", "on_hit": "pause"}]
OUTCOMES = ("review", "meeting", "followup", "blocked", "question")
STATES = ("idle", "working", "paused", "stopped", "error")
HEARTBEAT_REF = "refs/glia/heartbeat"
SCHEDULE_KEYS = {"id", "every", "at", "weekday", "day", "prompt", "project"}
CONFIG_KEYS = ("name", "description", "created", "tools", "limits", "data", "projects")

_state_lock = threading.Lock()
_locks: dict[str, threading.RLock] = {}
_locks_guard = threading.Lock()
_project_locks: dict[str, threading.Lock] = {}
_workers: dict[str, threading.Thread] = {}
_ai = None


# ── small helpers ───────────────────────────────────────────────────────────────────────────────

def ai():
    """app_area_ai (F1's agent run): parse_report, the worktree and commit code, the gate, limits_of, REPORT_SECTIONS."""
    global _ai
    if _ai is None:
        _ai = sys.modules.get("app_area_ai")
        if _ai is None:
            path = Path(__file__).resolve().parents[2] / "phase-app" / "scripts" / "app_area_ai.py"
            spec = importlib.util.spec_from_file_location("app_area_ai", path)
            module = importlib.util.module_from_spec(spec)
            sys.modules[spec.name] = module
            spec.loader.exec_module(module)
            _ai = module
    return _ai


def lock_for(name: str) -> threading.RLock:
    with _locks_guard:
        return _locks.setdefault(name, threading.RLock())


def project_lock(root: Path) -> threading.Lock:
    with _locks_guard:
        return _project_locks.setdefault(str(root).lower(), threading.Lock())


def remove_tree(path: Path) -> None:
    """rmtree that also removes git's read-only object files (Windows)."""
    def retry(func, target, _info):
        try:
            os.chmod(target, 0o700)
            func(target)
        except OSError:
            pass
    if path.exists():
        if sys.version_info >= (3, 12):
            shutil.rmtree(path, onexc=retry)
        else:
            shutil.rmtree(path, onerror=retry)


def read_text(path: Path) -> str | None:
    try:
        return path.read_bytes().decode("utf-8", "replace")
    except OSError:
        return None


def write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.replace("\r\n", "\n").encode("utf-8"))


def one_line(value, limit: int = MAX_TITLE) -> str:
    return " ".join(str(value or "").split())[:limit]


def stamp(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y%m%d-%H%M%S")


def minute_iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%MZ")


def slug_of(title: str) -> str:
    ascii_ = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z0-9]+", "-", ascii_.lower()).strip("-")[:40].strip("-") or "task"


def plugin_version() -> str:
    try:
        data = json.loads((Path(__file__).resolve().parents[3] / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8"))
        return str(data.get("version") or "")
    except (OSError, ValueError):
        return ""


def machine_label(user: dict) -> str:
    """The glia_host label, else the host name (never a path)."""
    label = G.host_label(user)
    if label:
        return label
    try:
        return socket.gethostname().split(".")[0][:64] or "machine"
    except OSError:
        return "machine"


def repo_url(value: str) -> str:
    """`org/repo` (a GitHub shorthand, as user.yaml `glias:` allows) or any git URL or path, as given."""
    value = value.strip()
    if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9][A-Za-z0-9._-]*", value) and not Path(value).exists():
        return f"https://github.com/{value}.git"
    return value


# ── YAML frontmatter the nf_check reader reads back ─────────────────────────────────────────────

def _scalar(value) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return str(round(value, 4))
    text = one_line(value, 2000).replace('"', "'")  # the subset reader keeps quotes as they are: none inside
    return text if SAFE_SCALAR.match(text) else f'"{text}"'


def frontmatter_text(fields: dict) -> str:
    lines = ["---"]
    for key, value in fields.items():
        if value is None:
            continue
        if isinstance(value, dict):
            lines.append(f"{key}:")
            lines += [f"  {k}: {_scalar(v)}" for k, v in value.items() if v is not None]
        elif isinstance(value, (list, tuple)):
            if not value:
                lines.append(f"{key}: []")
                continue
            lines.append(f"{key}:")
            for item in value:
                if isinstance(item, dict):
                    for n, (k, v) in enumerate(item.items()):
                        lines.append(f"{'  - ' if n == 0 else '    '}{k}: {_scalar(v)}")
                else:
                    lines.append(f"  - {_scalar(item)}")
        else:
            lines.append(f"{key}: {_scalar(value)}")
    lines.append("---")
    return "\n".join(lines) + "\n"


def split(text: str) -> tuple[dict, str]:
    fm, body, _ = G.nfc.split_frontmatter(text or "")
    return (fm if isinstance(fm, dict) else {}), body


# ── git ─────────────────────────────────────────────────────────────────────────────────────────

class Git:
    def __init__(self, code: int, out: str, err: str):
        self.code, self.out, self.err = code, out, err

    @property
    def ok(self) -> bool:
        return self.code == 0


def git_env(extra: dict | None = None) -> dict:
    env = dict(os.environ)
    env.update({"GIT_TERMINAL_PROMPT": "0", "GIT_EDITOR": "true", "GIT_SEQUENCE_EDITOR": "true", "LC_ALL": "C",
                "LANG": "C", "GCM_INTERACTIVE": "never", "GIT_MERGE_AUTOEDIT": "no"})
    env.setdefault("GIT_SSH_COMMAND", "ssh -o BatchMode=yes -o ConnectTimeout=10")
    env.update(extra or {})
    return env


def git(cwd: Path, *args: str, data: bytes | None = None, env: dict | None = None, timeout: float = 120) -> Git:
    try:
        proc = subprocess.run(["git", "-C", str(cwd), "-c", "core.quotepath=off", *args], input=data,
                              capture_output=True, timeout=timeout, env=git_env(env),
                              stdin=None if data is not None else subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return Git(124, "", "timed out")
    except OSError as exc:
        return Git(127, "", str(exc))
    return Git(proc.returncode, proc.stdout.decode("utf-8", "replace"), proc.stderr.decode("utf-8", "replace"))


def last_line(text: str) -> str:
    lines = [line.strip() for line in (text or "").splitlines() if line.strip()]
    return lines[-1][:300] if lines else ""


def glia_identity(name: str) -> list[str]:
    return ["-c", f"user.name=glia {name}", "-c", f"user.email={name}@glia.invalid", "-c", "commit.gpgsign=false"]


def person_identity(cwd: Path) -> list[str]:
    """The person's own git identity when the clone has one, else a neutral one."""
    if git(cwd, "config", "user.email").out.strip() and git(cwd, "config", "user.name").out.strip():
        return ["-c", "commit.gpgsign=false"]
    return ["-c", "user.name=neuroflow", "-c", "user.email=neuroflow-app@example.org", "-c", "commit.gpgsign=false"]


def rebasing(clone: Path) -> bool:
    gdir = git(clone, "rev-parse", "--git-dir").out.strip()
    base = Path(gdir) if Path(gdir).is_absolute() else clone / gdir
    return (base / "rebase-merge").exists() or (base / "rebase-apply").exists()


def pull(clone: Path) -> str | None:
    """`pull --rebase`; a rebase that stops is aborted at once. The error, or None. A rebase rewrites commits, so it
    needs a committer: the clone's own identity, else a neutral one (a fresh server often has none configured)."""
    done = git(clone, *person_identity(clone), "pull", "--rebase", "--autostash", "--quiet")
    if done.ok:
        return None
    if rebasing(clone):
        git(clone, "rebase", "--abort")
    return "pull failed: " + (last_line(done.err) or f"exit code {done.code}")


def ahead(clone: Path) -> int:
    done = git(clone, "rev-list", "--count", "@{u}..HEAD")
    if done.ok:
        try:
            return int(done.out.strip() or 0)
        except ValueError:
            return 0
    return 1 if git(clone, "rev-parse", "--verify", "--quiet", "HEAD").ok else 0  # no upstream yet


def push(clone: Path, attempts: int = PUSH_ATTEMPTS) -> str | None:
    """Push the current branch; a rejected push pulls with rebase and tries again. The error, or None."""
    for _ in range(attempts):
        done = git(clone, "push", "--quiet", "-u", "origin", "HEAD")
        if done.ok:
            return None
        err = done.err.lower()
        if "rejected" not in err and "fetch first" not in err and "non-fast-forward" not in err:
            return "push failed: " + (last_line(done.err) or f"exit code {done.code}")
        failed = pull(clone)
        if failed:
            return failed
    return "push failed: the remote kept moving"


# ── where things live on this machine ───────────────────────────────────────────────────────────

def registry_path(ctx) -> Path:
    return ctx.gdir / "agents.json"


def clone_dir(ctx, name: str) -> Path:
    return ctx.gdir / "agents" / name


def work_dir(ctx, name: str) -> Path:
    return ctx.gdir / "agents" / f"{name}-work"


def local_dir(ctx, name: str) -> Path:
    return ctx.gdir / "agent-local" / name


def registry(ctx) -> list[dict]:
    data = G.read_json(registry_path(ctx), {})
    items = data.get("agents") if isinstance(data, dict) else None
    return [a for a in items or [] if isinstance(a, dict) and isinstance(a.get("name"), str) and NAME_RE.match(a["name"])]


def save_registry(ctx, agents: list[dict]) -> None:
    G.write_json(registry_path(ctx), {"agents": agents})


def deployed(ctx, name: str) -> dict | None:
    return next((a for a in registry(ctx) if a["name"] == name), None)


def load_state(ctx, name: str) -> dict:
    data = G.read_json(local_dir(ctx, name) / "state.json", {})
    data = data if isinstance(data, dict) else {}
    data.setdefault("slots", {})
    return data


def update_state(ctx, name: str, change) -> dict:
    with _state_lock:
        state = load_state(ctx, name)
        change(state)
        G.write_json(local_dir(ctx, name) / "state.json", state)
        return state


# ── reading a glia's repository ─────────────────────────────────────────────────────────────────

def read_config(clone: Path) -> tuple[dict, str, list[str]]:
    """glia.md: (the frontmatter, typed; the standing instructions; the errors)."""
    text = read_text(clone / "glia.md")
    if text is None:
        return {}, "", ["glia.md is missing"]
    fm, body, error = G.nfc.split_frontmatter(text)
    if error or not isinstance(fm, dict):
        return {}, body, [f"glia.md: {error or 'no frontmatter'}"]
    errors = []
    name = fm.get("name")
    if not isinstance(name, str) or not NAME_RE.match(name):
        errors.append("glia.md: name must be lower-case letters, digits and hyphens (at most 40)")
    tools = fm.get("tools")
    tools = list(DEFAULT_TOOLS) if tools in (None, "", []) else [tools] if isinstance(tools, str) else tools
    if not isinstance(tools, list) or not all(isinstance(t, str) for t in tools):
        errors.append("glia.md: tools must be a list of tool names")
        tools = []
    else:
        errors += G.validate_tools(tools, False, "glia.md tools")
    limits = fm.get("limits") or []
    if not isinstance(limits, list):
        errors.append("glia.md: limits must be a list of {metric, max, per, scope, on_hit}")
        limits = []
    typed = []
    for n, item in enumerate(limits):
        item = G._typed_limit(item) if isinstance(item, dict) else item
        problems = G.validate_limit(item, f"glia.md limits[{n}]")
        errors += problems
        if not problems:
            typed.append(item)
    data = str(fm.get("data") or "none").strip()
    if data not in G.DATA_KINDS:
        errors.append(f"glia.md: data must be one of {', '.join(G.DATA_KINDS)}")
    projects = fm.get("projects") or []
    projects = [projects] if isinstance(projects, str) else projects
    if not isinstance(projects, list) or not all(isinstance(p, str) and CARD_RE.match(p) for p in projects):
        errors.append("glia.md: projects must be a list of project card ids")
        projects = []
    cfg = {"name": name if isinstance(name, str) else "", "description": one_line(fm.get("description"), 500),
           "created": str(fm.get("created") or ""), "tools": tools, "limits": typed, "data": data, "projects": projects}
    return cfg, body, errors


def read_schedule(clone: Path) -> tuple[list[dict], list[str]]:
    path = clone / "schedule.json"
    if not path.exists():
        return [], []
    try:
        data = json.loads(read_text(path) or "")
    except ValueError as exc:
        return [], [f"schedule.json is not valid JSON: {exc}"]
    jobs = data.get("jobs") if isinstance(data, dict) else None
    if not isinstance(jobs, list):
        return [], ["schedule.json must hold {\"jobs\": [...]}"]
    good, errors, seen = [], [], set()
    for n, job in enumerate(jobs):
        where = f"schedule.json jobs[{n}]"
        if not isinstance(job, dict):
            errors.append(f"{where}: a job is an object")
            continue
        problems = [f"{where}: unknown key `{k}`" for k in job if k not in SCHEDULE_KEYS]
        jid = job.get("id")
        if not isinstance(jid, str) or not JOB_ID_RE.match(jid):
            problems.append(f"{where}: id must be lower-case letters, digits and hyphens")
        elif jid in seen:
            problems.append(f"{where}: the id {jid} is used twice")
        seen.add(jid)
        if job.get("every") not in ("hour", "day", "week", "month"):
            problems.append(f"{where}: every is hour, day, week or month")
        if "at" in job and not (isinstance(job["at"], str) and re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", job["at"])):
            problems.append(f"{where}: at is HH:MM")
        if "weekday" in job and job["weekday"] not in G.WEEKDAYS:
            problems.append(f"{where}: weekday is one of {', '.join(G.WEEKDAYS)}")
        if "day" in job and not (isinstance(job["day"], int) and not isinstance(job["day"], bool) and 1 <= job["day"] <= 28):
            problems.append(f"{where}: day is 1-28")
        if not isinstance(job.get("prompt"), str) or not job["prompt"].strip():
            problems.append(f"{where}: prompt says what the job does")
        if "project" in job and not (isinstance(job["project"], str) and CARD_RE.match(job["project"])):
            problems.append(f"{where}: project is a project card id")
        errors += problems
        if not problems:
            good.append(job)
    return good, errors


def task_of(path: Path) -> dict:
    """One inbox file as a task: {id, title, from, at, project?, reply_to?, object?, body, error?}."""
    fm, body = split(read_text(path) or "")
    tid = path.stem
    item = {"id": tid, "title": one_line(fm.get("title")) or tid, "from": one_line(fm.get("from"), 64) or None,
            "at": one_line(fm.get("at"), 40) or None, "body": body.strip(), "kind": "task"}
    for key in ("project", "reply_to"):
        if fm.get(key):
            item[key] = one_line(fm[key], 120)
    if isinstance(fm.get("object"), dict):
        item["object"] = {k: one_line(fm["object"].get(k), 300) for k in ("kind", "id", "title") if fm["object"].get(k)}
    error = None
    if not TASK_ID_RE.match(tid):
        error = "the file name is not a task id (YYYYMMDD-HHMMSS-slug)"
    elif fm.get("id") and str(fm["id"]) != tid:
        error = f"its id {fm['id']} differs from its file name"
    elif item.get("project") and not CARD_RE.match(item["project"]):
        error = "project is not a project card id"
    elif item.get("reply_to") and not TASK_ID_RE.match(item["reply_to"]):
        error = "reply_to is not a task id"
    elif not item["body"] and not fm.get("title"):
        error = "the task has neither a title nor an instruction"
    if error:
        item["error"] = error
    return item


def inbox(clone: Path) -> list[dict]:
    folder = clone / "inbox"
    items = [task_of(p) for p in folder.glob("*.md")] if folder.is_dir() else []
    return sorted(items, key=lambda i: (1 if i.get("error") else 0, i["id"]))  # ids start with the time sent (UTC)


def read_done(path: Path) -> dict:
    fm, body = split(read_text(path) or "")
    outcome = str(fm.get("outcome") or "review")
    report = ai().parse_report(f"## Outcome\n{outcome}\n\n{body}")
    out = {"id": str(fm.get("id") or path.stem), "title": one_line(fm.get("title")) or path.stem,
           "outcome": outcome if outcome in OUTCOMES else "review", "started": fm.get("started"), "finished": fm.get("finished")}
    for key, kind in (("turns", int), ("usd", float)):
        try:
            out[key] = kind(float(fm.get(key) or 0))
        except (TypeError, ValueError):
            out[key] = kind(0)
    for key in ("project", "branch"):
        if fm.get(key):
            out[key] = str(fm[key])
    out.update(summary=report["summary"], questions=report["questions"], followups=report["followups"])
    if report.get("meeting"):
        out["meeting"] = report["meeting"]
    if out["outcome"] == "blocked":
        out["reason"] = report.get("reason")
    return out


def done_list(clone: Path, limit: int = DONE_LIMIT) -> list[dict]:
    folder = clone / "done"
    items = [read_done(p) for p in folder.glob("*.md")] if folder.is_dir() else []
    items.sort(key=lambda d: (str(d.get("finished") or ""), d["id"]), reverse=True)
    return items[:limit] if limit else items


def journal_tail(clone: Path, n: int = JOURNAL_LINES) -> list[str]:
    files = sorted((clone / "journal").glob("*.md")) if (clone / "journal").is_dir() else []
    lines: list[str] = []
    for path in files[-2:]:
        lines += [line for line in (read_text(path) or "").splitlines() if line.startswith("- ")]
    return lines[-n:]


# ── the heartbeat: refs/glia/heartbeat, one parentless commit, force-pushed ─────────────────────

def publish_beat(clone: Path, name: str, beat: dict) -> bool:
    body = (json.dumps(beat, ensure_ascii=False, indent=1) + "\n").encode("utf-8")
    blob = git(clone, "hash-object", "-w", "--stdin", data=body)
    if not blob.ok:
        return False
    tree = git(clone, "mktree", data=f"100644 blob {blob.out.strip()}\theartbeat.json\n".encode("utf-8"))
    if not tree.ok:
        return False
    who = {"GIT_AUTHOR_NAME": f"glia {name}", "GIT_AUTHOR_EMAIL": f"{name}@glia.invalid",
           "GIT_COMMITTER_NAME": f"glia {name}", "GIT_COMMITTER_EMAIL": f"{name}@glia.invalid"}
    commit = git(clone, "commit-tree", tree.out.strip(), "-m", "heartbeat", env=who)
    if not commit.ok:
        return False
    sha = commit.out.strip()
    git(clone, "update-ref", HEARTBEAT_REF, sha)
    return git(clone, "push", "--quiet", "--force", "origin", f"{sha}:{HEARTBEAT_REF}").ok


def read_beat(clone: Path, fetch: bool = True) -> tuple[dict | None, str | None]:
    error = None
    if fetch:
        done = git(clone, "fetch", "--quiet", "--force", "origin", f"+{HEARTBEAT_REF}:{HEARTBEAT_REF}")
        if not done.ok and "couldn't find remote ref" not in done.err.lower():  # none yet: no error
            error = "fetch failed: " + (last_line(done.err) or f"exit code {done.code}")
    shown = git(clone, "cat-file", "-p", f"{HEARTBEAT_REF}:heartbeat.json")
    if not shown.ok:
        return None, error
    try:
        beat = json.loads(shown.out)
    except ValueError:
        return None, error or "the heartbeat is not valid JSON"
    return (beat if isinstance(beat, dict) else None), error


def alive(beat: dict | None, now: float) -> bool:
    at = G.parse_iso((beat or {}).get("at"))
    return at is not None and abs(now - at) < ALIVE_SECONDS


# ── states, gates and limits ────────────────────────────────────────────────────────────────────

def gate_state(ctx, user: dict, cfg_errors: list[str], st: dict, now: float) -> tuple[str, str | None, bool]:
    """(state, warning, may start a run): the kill switch, glia off, the pauses, a usage-limit wait, limit waits,
    the login — the same switches as the project rules."""
    m = G.machine_state(ctx)
    if G.stopped(ctx):
        return "stopped", "stopped by the kill switch — glia.py resume --machine", False
    if cfg_errors:
        return "error", cfg_errors[0], False
    if not G.glia_on(user):
        return "paused", "glia is off on this machine (glia: on in ~/.neuroflow/user.yaml)", False
    if m.get("paused"):
        return "paused", f"the machine is paused: {m['paused']} — glia.py resume --machine", False
    if st.get("paused"):
        return "paused", f"{st['paused']} — glia.py resume --machine", False
    usage = m.get("usage_wait_until") or 0
    if usage > now:
        return "paused", f"waiting for the plan's usage limit to reset ({G.iso(usage)})", False
    wait = st.get("wait") or {}
    if (wait.get("until") or 0) > now:
        return "idle", f"{wait.get('reason')} — waiting until {G.iso(wait['until'])}", False
    auth = m.get("auth") or {}
    if auth.get("checked_at") and auth.get("logged_in") is False:
        return "idle", "Claude Code is not logged in on this machine — claude auth login, or claude setup-token", True
    if auth.get("expiring"):
        return "idle", f"the Claude Code login expires {auth.get('expires_at')} — claude auth login, or claude setup-token", True
    if st.get("sync_error"):
        return "idle", st["sync_error"], True
    if st.get("warning"):
        return "idle", st["warning"], True
    return "idle", None, True


def limits_of(user: dict, cfg: dict) -> list:
    """This person's machine limits (glia_limits in user.yaml) and glia.md's own (F1's limits_of: scope rule by
    default, counted against this glia's runs)."""
    return G.limits_for(user, {}, {"id": cfg["name"]}) + ai().limits_of({"limits": cfg["limits"]}, cfg["name"])


def ledgers(ctx, name: str) -> tuple[list[dict], list[dict]]:
    return G.read_jsonl(local_dir(ctx, name) / "runs.jsonl"), G.read_jsonl(ctx.gdir / "usage.jsonl")


def check(ctx, name: str, user: dict, cfg: dict) -> object:
    own, machine = ledgers(ctx, name)
    return G.check_limits(limits_of(user, cfg), own, machine, name, 1, ctx.now(), ctx.tz)


def hold(ctx, name: str, verdict) -> dict:
    """A limit is hit: pause this glia (or the machine, for a machine-scope limit) or wait until it frees up."""
    limit, until = verdict.hits[0]
    reason = f"limit {limit.metric} {limit.max:g} per {limit.per} ({limit.scope}, {limit.source}) reached"
    if limit.on_hit == "pause":
        if limit.scope == "machine":
            G.pause(ctx, None, "machine", None, reason + " — paused")
        else:
            update_state(ctx, name, lambda s: s.update(paused=reason + " — paused", wait=None))
        return {"status": "paused", "reason": reason}
    update_state(ctx, name, lambda s: s.update(wait={"until": until, "reason": reason}))
    return {"status": "waiting", "until": until, "reason": reason}


# ── the heartbeat, sent every BEAT_EVERY seconds and on every change ────────────────────────────

def beat(ctx, agent: dict, user: dict, force: bool = False, cfg_errors: list[str] | None = None) -> bool:
    name = agent["name"]
    clone = clone_dir(ctx, name)
    with lock_for(name):
        now = ctx.now()
        st = load_state(ctx, name)
        if cfg_errors is None:
            _, _, cfg_errors = read_config(clone)
        state, warning, _ = gate_state(ctx, user, cfg_errors, st, now)
        running = st.get("running") if isinstance(st.get("running"), dict) else None
        if running and state not in ("stopped", "error"):
            state = "working"
        waiting = len(inbox(clone))
        sig = [state, (running or {}).get("id"), waiting, warning]
        if not force and st.get("beat_sig") == sig and now - (st.get("beat_ts") or 0) < BEAT_EVERY:
            return False
        body = {"name": name, "machine": machine_label(user), "at": G.iso(now), "state": state, "inbox": waiting,
                "version": plugin_version(), "protocol": PROTOCOL}
        if running:
            body["task"] = {k: running.get(k) for k in ("id", "title", "started")}
        if warning:
            body["warning"] = warning
        sent = publish_beat(clone, name, body)
        update_state(ctx, name, lambda s: s.update(beat_ts=now, beat_sig=sig if sent else None, beat=body))
        return sent


# ── one run ─────────────────────────────────────────────────────────────────────────────────────

def build_prompt(ctx, user: dict, cfg: dict, standing: str, item: dict, cwd: Path, memory: Path,
                 root_card: str | None, clone: Path) -> str:
    name = cfg["name"]
    lines = [f"You are the glia {name}, an always-on agent on the machine {machine_label(user)}."
             + (f" {cfg['description']}" if cfg.get("description") else ""),
             "", "Your standing instructions (glia.md):", standing.strip()[:6000] or "(none)",
             "", f"Your memory ({memory.as_posix()}): your own long-lived notes. Edit that file only to keep what later "
             "runs should know, and keep it short.", (read_text(memory) or "").strip()[:4000] or "(empty)",
             "", "Your last journal lines:", *(journal_tail(clone) or ["(none)"]), ""]
    if item["kind"] == "job":
        lines.append(f"Scheduled job {item['job']} (result id {item['id']}).")
    else:
        lines.append(f"Task {item['id']}: {item['title']}" + (f" — from {item['from']}" if item.get("from") else "")
                     + (f", sent {item['at']}" if item.get("at") else "") + ".")
    obj = item.get("object") or {}
    if obj:
        lines.append(f"It is about this {obj.get('kind', 'item')}: {obj.get('title', '')} ({obj.get('id', '')}).")
    if item.get("reply_to"):
        earlier = clone / "done" / f"{item['reply_to']}.md"
        if earlier.is_file():
            prev = read_done(earlier)
            lines += [f"It answers your earlier result {item['reply_to']} ({prev['title']}, outcome {prev['outcome']}). "
                      "What you wrote then:", prev["summary"][:2000] or "(no summary)"]
            if prev.get("questions"):
                lines += ["Your open questions then:", *[f"- {q}" for q in prev["questions"]]]
        else:
            lines.append(f"It answers your earlier result {item['reply_to']}.")
    lines += ["", "The instruction:", (item.get("body") or item["title"])[:8000], "", "Rules:"]
    if root_card:
        lines.append(f"- Work only in this folder: {cwd.as_posix()}. It is a git worktree of the project {root_card} on "
                     f"the branch glia/{item['id']}. Never commit, never push, never switch branches: the glia commits "
                     "your changes to that branch after the run, and the person reviews them there.")
    else:
        lines.append(f"- Work only in this folder: {cwd.as_posix()}. It is your scratch folder on this machine, not a "
                     "repository.")
    lines += ["- Never write ~/.neuroflow (the person's flowie, team hives, other glias) or any shared place. Your final "
              f"answer becomes done/{item['id']}.md in your own repository; nothing else you write leaves this machine.",
              f"- Data you may read: {cfg['data']}. Never read participant-level data beyond what the project's "
              "ai_processing allows (neuroflow-core -> Participant data); write a script for the person instead.",
              "- Never put participant data, secrets or contact details in your answer or your memory: both are pushed "
              "to your repository.",
              "- Be honest about what you could not do.", "", *ai().REPORT_SECTIONS,
              f"You never create tasks, meeting items or messages yourself: the glia writes done/{item['id']}.md from "
              "these sections."]
    return "\n".join(lines)[:28000]


def done_text(item: dict, outcome: dict, started: float, finished: float, turns: int, usd: float,
              project: str | None, branch: str | None) -> str:
    fields = {"id": item["id"], "title": item["title"], "outcome": outcome["kind"], "started": G.iso(started),
              "finished": G.iso(finished), "turns": int(turns), "usd": round(float(usd), 4), "project": project,
              "branch": branch}
    followups = [f"- {f['title']}" + (f" — {one_line(f['notes'], 500)}" if f.get("notes") else "") for f in outcome.get("followups") or []]
    meeting = outcome.get("meeting")
    parts = [frontmatter_text(fields), "## Summary", "", (outcome.get("summary") or "(no summary)").strip(), "",
             "## Open questions", "", *([f"- {q}" for q in outcome.get("questions") or []] or ["- none"]), "",
             "## Follow-up tasks", "", *(followups or ["- none"]), "",
             "## For the meeting", "", f"{meeting['item']}: {meeting['note']}" if meeting else "none", "",
             "## Blocked because", "", (outcome.get("reason") or "none") if outcome["kind"] == "blocked" else "none", ""]
    return "\n".join(parts)


def finish(ctx, agent: dict, item: dict, outcome: dict, started: float, turns: int, usd: float,
           project: str | None, branch: str | None, memory: str | None) -> str | None:
    """done/{id}.md, a journal line, the inbox file removed, `glia: done {id}`, pushed. The push error, or None."""
    name = agent["name"]
    clone = clone_dir(ctx, name)
    now = ctx.now()
    with lock_for(name):
        write_text(clone / "done" / f"{item['id']}.md", done_text(item, outcome, started, now, turns, usd, project, branch))
        what = f"done {item['id']}: {item['title']} — {outcome['kind']}"
        if outcome["kind"] == "blocked":
            what += f" ({one_line(outcome.get('reason'), 200)})"
        if branch:
            what += f"; {project} on {branch}"
        journal = clone / "journal" / f"{datetime.fromtimestamp(now, timezone.utc).strftime('%Y-%m')}.md"
        old = read_text(journal) or ""
        write_text(journal, old + ("" if not old or old.endswith("\n") else "\n") + f"- {minute_iso(now)} {one_line(what, 600)}\n")
        if memory is not None:
            write_text(clone / "memory.md", memory)
        task = clone / "inbox" / f"{item['id']}.md"
        for _ in range(2):  # the task file may arrive only with the pull a rejected push makes: remove it then
            if item["kind"] == "task" and task.exists():
                try:
                    task.unlink()
                except OSError:
                    pass
            git(clone, "add", "-A", "--", "done", "journal", "memory.md", "inbox")
            if git(clone, "diff", "--cached", "--quiet").code != 0:
                git(clone, *glia_identity(name), "commit", "-q", "--no-verify", "-m", f"glia: done {item['id']}")
            error = push(clone) if ahead(clone) else None
            if error or item["kind"] != "task" or not task.exists():
                break
        update_state(ctx, name, lambda s: s.update(sync_error=error))
        return error


def blocked(reason: str, summary: str = "") -> dict:
    return {"kind": "blocked", "summary": summary or reason, "questions": [], "followups": [], "reason": reason}


def run_item(ctx, agent: dict, cfg: dict, standing: str, item: dict, user: dict) -> dict:
    """One task or scheduled job, start to push. Returns {id, title, status, outcome?, reason?}."""
    name = agent["name"]
    clone = clone_dir(ctx, name)
    verdict = check(ctx, name, user, cfg)
    if not verdict.go:
        if item["kind"] == "job":  # the slot is not used: it may still run in this period once the limit frees
            update_state(ctx, name, lambda s: s["slots"].pop(item["job"], None))
        return {"id": item["id"], "title": item["title"], **hold(ctx, name, verdict)}
    started = ctx.now()
    running = {"id": item["id"], "title": item["title"], "started": G.iso(started), "pid": os.getpid(),
               "kind": item["kind"], "job": item.get("job"), "project": item.get("project")}
    update_state(ctx, name, lambda s: s.update(running=running, wait=None,
                                                  warning="; ".join(verdict.warnings) if verdict.warnings else None))
    beat(ctx, agent, user)
    try:
        return _run(ctx, agent, cfg, standing, item, user, verdict, started)
    finally:
        update_state(ctx, name, lambda s: s.pop("running", None))
        beat(ctx, agent, user)


def _run(ctx, agent: dict, cfg: dict, standing: str, item: dict, user: dict, verdict, started: float) -> dict:
    name = agent["name"]
    clone = clone_dir(ctx, name)
    card = item.get("project")
    head = {"id": item["id"], "title": item["title"]}

    def stop_here(reason: str) -> dict:
        error = finish(ctx, agent, item, blocked(reason), started, 0, 0.0, card, None, None)
        return {**head, "status": "blocked", "outcome": "blocked", "reason": reason, "push_error": error}

    if item.get("error"):
        return stop_here(f"the task file could not be read: {item['error']}")
    root = wt = None
    if card:
        if card not in cfg["projects"]:
            return stop_here(f"glia.md does not list the project {card} under projects")
        folder = (agent.get("projects") or {}).get(card)
        if not folder or not (Path(folder) / ".neuroflow" / "project_config.md").is_file():
            return stop_here(f"the project {card} is not deployed with this glia on this machine "
                             f"(glia.py agent deploy --name {name} --repo … --project {card}=FOLDER)")
        root = Path(folder)
        ok, why = ai().gate(root, cfg["data"])
        if not ok:
            return stop_here(why)
        try:
            with project_lock(root):
                wt, _, _ = ai().ensure_worktree(ctx.home, root, item["id"], prefix="glia")
        except ai().DataError as exc:
            return stop_here(exc.message)
    scratch = work_dir(ctx, name)
    scratch.mkdir(parents=True, exist_ok=True)
    memory_path = scratch / "memory.md"
    before = read_text(clone / "memory.md") or ""
    write_text(memory_path, before)
    cwd = wt or scratch
    env = ctx.environ()
    env["NEUROFLOW_GLIA"] = "1"
    env["NEUROFLOW_GLIA_AGENT"] = name
    claude = shutil.which("claude", path=env.get("PATH")) or "claude"
    prompt = build_prompt(ctx, user, cfg, standing, item, cwd, memory_path, card, clone)
    argv = G.claude_argv(claude, prompt, cfg["tools"], verdict.caps.get("turns"), verdict.caps.get("usd"), False)
    if wt is not None:
        argv += ["--add-dir", str(scratch)]  # the memory file
        denied = ai().raw_denials(root, cfg["data"])
        if denied:
            argv += ["--disallowedTools", *denied]
    timeout_min = min(float(G.DEFAULT_TIMEOUT_MIN), verdict.caps.get("minutes", float("inf")))
    log = local_dir(ctx, name) / "logs" / f"{item['id']}.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    write_text(log, f"# glia {name}: {item['kind']} {item['id']} ({item['title']}), started {G.iso(started)}\n")
    stop_check = lambda: G.stopped(ctx) or deployed(ctx, name) is None  # noqa: E731
    result = ctx.run(argv, cwd, timeout_min * 60, env, stop_check, log)
    parsed = G.parse_claude_json(result.stdout)
    try:
        with log.open("ab") as out:
            out.write((parsed["text"] + "\n").encode("utf-8"))
    except OSError:
        pass
    reset = G.usage_limit_reset(parsed["text"] + "\n" + result.stderr, ctx.now(), ctx.tz) if not parsed["ok"] or result.code else None
    if reset is not None:
        status = "usage-limit"
    elif result.timed_out or parsed["subtype"] in ("error_max_turns", "error_max_budget_usd", "error_max_budget"):
        status = "limit"
    elif result.stopped:
        status = "failed"
    else:
        status = "done" if parsed["ok"] and result.code == 0 else "failed"
    entry = {"ts": started, "at": G.iso(started), "rule": name, "agent": name, "task": item["id"], "files": 1,
             "turns": parsed["turns"], "tokens": parsed["tokens"], "usd": round(parsed["usd"], 4),
             "minutes": round(result.seconds / 60, 3), "status": status, "end": G.iso(ctx.now())}
    if status == "usage-limit":
        entry["counts"] = False
    G.append_jsonl(local_dir(ctx, name) / "runs.jsonl", entry)
    G.append_jsonl(ctx.gdir / "usage.jsonl", {k: entry[k] for k in ("ts", "rule", "agent", "turns", "tokens", "usd", "minutes", "files", "status")})
    for lim in G.after_run_hits(limits_of(user, cfg), entry):
        reason = f"limit {lim.metric} {lim.max:g} per run reached by {item['id']}"
        if lim.on_hit == "pause":
            if lim.scope == "machine":
                G.pause(ctx, None, "machine", None, reason + " — paused")
            else:
                update_state(ctx, name, lambda s: s.update(paused=reason + " — paused"))
        else:
            update_state(ctx, name, lambda s: s.update(warning=reason))
    if status == "usage-limit":  # not done: it runs again after the reset (the task stays in the inbox)
        m = G.machine_state(ctx)
        m["usage_wait_until"] = reset
        G.save_machine(ctx, m)
        if item["kind"] == "job":
            update_state(ctx, name, lambda s: s["slots"].pop(item["job"], None))
        if wt is not None:
            with project_lock(root):
                ai().remove_worktree(ctx.home, root, item["id"], "-D", prefix="glia")
        return {**head, "status": "usage-limit", "until": reset}
    outcome = ai().parse_report(parsed["text"])
    if status != "done":  # an unfinished run is only ever reviewed (or blocked, when it said so)
        why = ("stopped by the kill switch" if result.stopped else f"stopped after {timeout_min:g} minutes" if result.timed_out
               else "stopped at its limit" if status == "limit" else last_line(result.stderr) or f"exit code {result.code}")
        outcome["summary"] = (outcome["summary"] + "\n\n" if outcome["summary"] else "") + f"The run did not finish: {why}."
        if outcome["kind"] != "blocked":
            outcome.update(kind="review", followups=[])
            outcome.pop("meeting", None)
    branch = None
    if wt is not None:
        with project_lock(root):
            sha = ai().commit_worktree(wt, f"glia {name}: {item['title']} ({item['id']})")
            ai().remove_worktree(ctx.home, root, item["id"], None if sha else "-D", prefix="glia")
        branch = f"glia/{item['id']}" if sha else None
    after = read_text(memory_path)
    memory = after if after is not None and after != before and len(after) <= MAX_MEMORY else None
    error = finish(ctx, agent, item, outcome, started, parsed["turns"], parsed["usd"], card, branch, memory)
    return {**head, "status": status, "outcome": outcome["kind"], "branch": branch, "push_error": error}


def work(ctx, agent: dict, cfg: dict, standing: str, items: list[dict], user: dict) -> list[dict]:
    out = []
    for item in items:
        if G.stopped(ctx) or (G.machine_state(ctx).get("usage_wait_until") or 0) > ctx.now() or deployed(ctx, agent["name"]) is None:
            if item["kind"] == "job":
                update_state(ctx, agent["name"], lambda s: s["slots"].pop(item["job"], None))
            continue
        try:
            out.append(run_item(ctx, agent, cfg, standing, item, user))
        except Exception as exc:  # noqa: BLE001 — one run's surprise never takes the service down
            update_state(ctx, agent["name"], lambda s: s.update(warning=f"{type(exc).__name__}: {exc}"[:300]))
            out.append({"id": item["id"], "title": item["title"], "status": "error", "reason": str(exc)[:300]})
        if out[-1]["status"] in ("waiting", "paused", "usage-limit", "error"):
            break
    return out


def _worker(ctx, agent: dict, cfg: dict, standing: str, items: list[dict], user: dict) -> None:
    try:
        work(ctx, agent, cfg, standing, items, user)
    except Exception:  # noqa: BLE001
        pass


# ── one step of one glia: pull, heartbeat, due jobs, the oldest task ────────────────────────────

def due_jobs(ctx, clone: Path, st: dict, now: float) -> tuple[list[dict], list[str]]:
    jobs, errors = read_schedule(clone)
    items = []
    for job in jobs:
        key, due = G.schedule_slot({"schedule": job}, now, ctx.tz)
        if now >= due and st["slots"].get(job["id"]) != key:
            items.append({"kind": "job", "job": job["id"], "slot": key, "id": f"{stamp(now)}-{job['id']}",
                          "title": f"{job['id']} (scheduled)", "body": job["prompt"].strip(), "project": job.get("project"),
                          "from": "schedule"})
    return items, errors


def recover(ctx, agent: dict, st: dict) -> None:
    """A run this glia's process no longer runs (the service stopped mid-run) is recorded as blocked, never rerun:
    its side effects are unknown."""
    running = st.get("running")
    item = {"kind": running.get("kind") or "task", "id": running.get("id"), "title": running.get("title") or running.get("id"),
            "job": running.get("job")}
    if not item["id"] or not TASK_ID_RE.match(str(item["id"])):
        update_state(ctx, agent["name"], lambda s: s.pop("running", None))
        return
    started = G.parse_iso(running.get("started")) or ctx.now()
    finish(ctx, agent, item, blocked("interrupted: the glia stopped during the run, so its side effects are unknown — "
                                     "send the task again if it should run"), started, 0, 0.0, running.get("project"),
           None, None)
    update_state(ctx, agent["name"], lambda s: s.pop("running", None))


def step(ctx, agent: dict, user: dict, background: bool = False, force: bool = False) -> dict:
    """One pass for one deployed glia. With `background`, a run starts in a thread (one per glia, at most
    app_area_ai.MAX_PARALLEL at once) and the pass returns; else it runs here."""
    name = agent["name"]
    clone = clone_dir(ctx, name)
    out: dict = {"name": name, "ran": [], "pulled": False, "beat": False}
    if not (clone / ".git").exists():
        out.update(state="error", warning=f"the clone is missing: glia.py agent deploy --name {name} --repo …")
        return out
    lock = lock_for(name)
    if not lock.acquire(blocking=not background):
        return out  # this glia's run is writing its result right now
    try:
        st = load_state(ctx, name)
        now = ctx.now()
        worker = _workers.get(name)
        busy = worker is not None and worker.is_alive()
        running = st.get("running") if isinstance(st.get("running"), dict) else None
        if running and not busy:
            pid = running.get("pid")
            if pid != os.getpid() and isinstance(pid, int) and ai().pid_alive(pid):
                out.update(state="working", warning="another glia process runs this glia")
                return out
        if force or now - (st.get("pulled_ts") or 0) >= PULL_EVERY:
            error = pull(clone)
            if error is None and ahead(clone):
                error = push(clone)
            st = update_state(ctx, name, lambda s: s.update(pulled_ts=now, sync_error=error))
            out["pulled"] = error is None
        if running and not busy:
            recover(ctx, agent, st)
            st = load_state(ctx, name)
        cfg, standing, cfg_errors = read_config(clone)
        if not cfg_errors and cfg["name"] != name:
            cfg_errors = [f"glia.md names {cfg['name']}, but it is deployed here as {name}"]
        out["beat"] = beat(ctx, agent, user, force=force, cfg_errors=cfg_errors)
        state, warning, may_start = gate_state(ctx, user, cfg_errors, st, now)
        out.update(state="working" if busy else state, warning=warning)
        if busy or not may_start:
            return out
        items, sched_errors = due_jobs(ctx, clone, st, now)
        if sched_errors and not st.get("warning"):
            out["warning"] = sched_errors[0]
        tasks = inbox(clone)
        items += tasks[:1]
        if not items:
            return out
        verdict = check(ctx, name, user, cfg)
        if not verdict.go:
            out["held"] = hold(ctx, name, verdict)
            beat(ctx, agent, user)
            return out
        if background and sum(1 for t in _workers.values() if t.is_alive()) >= ai().MAX_PARALLEL:
            return out
        update_state(ctx, name, lambda s: s["slots"].update({i["job"]: i["slot"] for i in items if i["kind"] == "job"}))
        if background:
            thread = threading.Thread(target=_worker, args=(ctx, agent, cfg, standing, items, user),
                                      name=f"nf-glia-{name}", daemon=True)
            _workers[name] = thread
            thread.start()
            out["started"] = [i["id"] for i in items]
            out["state"] = "working"
        else:
            out["ran"] = work(ctx, agent, cfg, standing, items, user)
            out["state"], out["warning"], _ = gate_state(ctx, user, cfg_errors, load_state(ctx, name), ctx.now())
        return out
    finally:
        lock.release()


def service_step(ctx, user: dict, background: bool = True) -> list[dict]:
    """Every deployed glia, once (glia.py's service loop calls it each tick and between its sleeps)."""
    results = []
    for agent in registry(ctx):
        try:
            done = step(ctx, agent, user, background=background)
        except Exception as exc:  # noqa: BLE001 — one glia's surprise never stops the others
            done = {"name": agent["name"], "state": "error", "warning": f"{type(exc).__name__}: {exc}"[:300], "ran": []}
        results += [{"rule": f"agent {agent['name']}", "unit": r.get("id"), **r} for r in done.get("ran") or []]
    return results


def resume_all(ctx) -> list[str]:
    """`glia.py resume --machine`: every glia's own pause and limit wait end too."""
    names = []
    for agent in registry(ctx):
        update_state(ctx, agent["name"], lambda s: s.update(paused=None, wait=None, warning=None))
        names.append(agent["name"])
    return names


# ── command line ────────────────────────────────────────────────────────────────────────────────

class Usage(Exception):
    """A usage error: exit 2 with this message."""


def checked_name(value) -> str:
    if not isinstance(value, str) or not NAME_RE.match(value):
        raise Usage("a glia's name is lower-case letters, digits and hyphens, at most 40, starting with a letter or digit")
    return value


def glia_clone(path: str) -> Path:
    clone = Path(path).expanduser()
    if not (clone / "glia.md").is_file() or not (clone / ".git").exists():
        raise Usage(f"{clone} is not a clone of a glia repository (no glia.md, or not a git repository)")
    return clone


def cmd_new(args, ctx) -> tuple[int, dict, list[str]]:
    name = checked_name(args.name)
    folder = Path(args.dir).expanduser()
    if folder.exists() and (not folder.is_dir() or any(folder.iterdir())):
        raise Usage(f"{folder} is not an empty folder")
    folder.mkdir(parents=True, exist_ok=True)
    if not git(folder, "init", "-q").ok:
        raise Usage("git init failed (is git installed?)")
    git(folder, "symbolic-ref", "HEAD", "refs/heads/main")
    today = datetime.fromtimestamp(ctx.now(), timezone.utc).strftime("%Y-%m-%d")
    description = one_line(args.description, 500) or "An always-on glia."
    fields = {"name": name, "description": description, "created": today, "tools": DEFAULT_TOOLS,
              "limits": DEFAULT_LIMITS, "data": "none", "projects": []}
    write_text(folder / "glia.md", frontmatter_text(fields) + f"\n# {name}\n\n{description}\n\n## Standing instructions\n\n"
               "Write here, in plain English, what this glia does on its own, how it works and what it must never do. "
               "Every run reads this file.\n")
    write_text(folder / "schedule.json", json.dumps({"jobs": []}, indent=1) + "\n")
    write_text(folder / "memory.md", f"# Memory of {name}\n")
    write_text(folder / ".gitattributes", "journal/*.md merge=union\n")
    for sub in ("inbox", "done", "journal"):
        write_text(folder / sub / ".gitkeep", "")
    git(folder, "add", "-A")
    made = git(folder, *glia_identity(name), "commit", "-q", "--no-verify", "-m", f"glia: new {name}")
    if not made.ok:
        raise Usage("the first commit failed: " + last_line(made.err))
    data = {"name": name, "dir": str(folder), "remote": None, "pushed": False}
    lines = [f"✔ made the glia {name} in {folder}"]
    if args.remote:
        data["remote"] = repo_url(args.remote)
        git(folder, "remote", "add", "origin", data["remote"])
        done = git(folder, "push", "--quiet", "-u", "origin", "main")
        data["pushed"] = done.ok
        if not done.ok:
            data["error"] = "push failed: " + last_line(done.err)
            return 1, data, lines + [f"✖ {data['error']} — the repository is made; push it once the remote exists"]
        lines.append(f"✔ pushed to {data['remote']}")
    return 0, data, lines


def parse_projects(values: list[str] | None) -> dict[str, str]:
    out = {}
    for value in values or []:
        card, sep, folder = value.partition("=")
        if not sep or not CARD_RE.match(card.strip()) or not folder.strip():
            raise Usage(f"--project takes CARD=FOLDER, a project card id and its folder on this machine: {value}")
        path = Path(folder.strip()).expanduser().resolve()
        if not path.is_dir():
            raise Usage(f"--project {card}: {path} is not a folder")
        out[card.strip()] = str(path)
    return out


def cmd_deploy(args, ctx) -> tuple[int, dict, list[str]]:
    name = checked_name(args.name)
    projects = parse_projects(args.project)
    for other in registry(ctx):
        if other["name"] != name and (other["name"] == f"{name}-work" or name == f"{other['name']}-work"):
            raise Usage(f"{name} and {other['name']} would share a folder: pick another name")
    url = repo_url(args.repo)
    clone = clone_dir(ctx, name)
    fresh = not clone.exists()
    if fresh:
        clone.parent.mkdir(parents=True, exist_ok=True)
        done = git(clone.parent, "clone", "--quiet", url, str(clone), timeout=600)
        if not done.ok:
            remove_tree(clone)
            raise Usage("the clone failed: " + last_line(done.err))
    else:
        origin = git(clone, "remote", "get-url", "origin").out.strip()
        if not (clone / ".git").exists() or origin != url:
            raise Usage(f"{clone} exists and is not a clone of {url}: undeploy the glia there first")
        pull(clone)
    cfg, _, errors = read_config(clone)
    if not errors and cfg["name"] != name:
        if fresh:
            remove_tree(clone)
        return 1, {"name": name, "errors": [f"glia.md names {cfg['name']}, not {name}"]}, [f"✖ glia.md names {cfg['name']}, not {name}: nothing deployed"]
    agents = [a for a in registry(ctx) if a["name"] != name]
    old = deployed(ctx, name) or {}
    entry = {"name": name, "repo": url, "projects": {**(old.get("projects") or {}), **projects},
             "deployed": old.get("deployed") or G.iso(ctx.now())}
    save_registry(ctx, agents + [entry])
    update_state(ctx, name, lambda s: s.update(paused=None, wait=None, pulled_ts=0, beat_sig=None))
    user = G.user_yaml(ctx)
    notes = []
    if not G.glia_on(user):
        notes.append("glia is off on this machine: set glia: on in ~/.neuroflow/user.yaml")
    if not (ctx.gdir / "service.json").is_file():
        notes.append("the glia service is not installed here: glia.py install")
    unknown = [c for c in entry["projects"] if cfg.get("projects") is not None and c not in cfg.get("projects", [])]
    if unknown:
        notes.append(f"glia.md does not list {', '.join(unknown)} under projects: tasks there will be blocked")
    data = {"name": name, "repo": url, "clone": str(clone), "projects": sorted(entry["projects"]), "errors": errors, "notes": notes}
    lines = [f"✔ deployed {name} on this machine ({clone})"] + [f"✖ {e}" for e in errors] + [f"· {n}" for n in notes]
    return (1 if errors else 0), data, lines


def cmd_undeploy(args, ctx) -> tuple[int, dict, list[str]]:
    name = checked_name(args.name)
    agent = deployed(ctx, name)
    if agent is None:
        raise Usage(f"{name} is not deployed on this machine")
    st = load_state(ctx, name)
    running = st.get("running") if isinstance(st.get("running"), dict) else None
    if running and isinstance(running.get("pid"), int) and (running["pid"] == os.getpid() or ai().pid_alive(running["pid"])):
        return 1, {"name": name, "running": running}, [f"✖ {name} runs {running.get('id')} now: glia.py stop, or wait until it ends"]
    clone = clone_dir(ctx, name)
    user = G.user_yaml(ctx)
    kept = None
    if (clone / ".git").exists():
        body = {"name": name, "machine": machine_label(user), "at": G.iso(ctx.now()), "state": "stopped",
                "inbox": len(inbox(clone)), "version": plugin_version(), "protocol": PROTOCOL,
                "warning": f"undeployed from {machine_label(user)}"}
        publish_beat(clone, name, body)
        error = push(clone) if ahead(clone) else None
        if error:
            kept = f"{clone} kept: its results are not pushed ({error})"
    save_registry(ctx, [a for a in registry(ctx) if a["name"] != name])
    if kept is None:
        remove_tree(clone)
    data = {"name": name, "removed": kept is None, "kept": kept}
    return (1 if kept else 0), data, [f"✔ {name} is no longer deployed here"] + ([f"⚠ {kept}"] if kept else [])


def cmd_list(args, ctx) -> tuple[int, dict, list[str]]:
    user = G.user_yaml(ctx)
    rows, lines = [], []
    for agent in registry(ctx):
        clone = clone_dir(ctx, agent["name"])
        st = load_state(ctx, agent["name"])
        _, _, errors = read_config(clone) if clone.exists() else ({}, "", ["the clone is missing"])
        state, warning, _ = gate_state(ctx, user, errors, st, ctx.now())
        running = st.get("running") if isinstance(st.get("running"), dict) else None
        if running and state not in ("stopped", "error"):
            state = "working"
        row = {"name": agent["name"], "repo": agent.get("repo"), "projects": sorted((agent.get("projects") or {}).keys()),
               "state": state, "warning": warning, "task": {k: running.get(k) for k in ("id", "title", "started")} if running else None,
               "inbox": len(inbox(clone)) if clone.exists() else 0, "last_beat": (st.get("beat") or {}).get("at")}
        rows.append(row)
        lines.append(f"{row['name']}: {state}{' — ' + warning if warning else ''}; inbox {row['inbox']}"
                     + (f"; running {running.get('id')}" if running else ""))
    return 0, {"agents": rows}, lines or ["no glia is deployed on this machine — glia.py agent deploy"]


def cmd_send(args, ctx) -> tuple[int, dict, list[str]]:
    clone = glia_clone(args.dir)
    title = one_line(args.title)
    if not title or len(args.title.strip()) > MAX_TITLE:
        raise Usage(f"--title is one line of 1-{MAX_TITLE} characters")
    if args.body_file:
        body = read_text(Path(args.body_file))
        if body is None:
            raise Usage(f"cannot read {args.body_file}")
    else:
        body = args.body or ""
    if len(body) > MAX_BODY:
        raise Usage(f"the body is longer than {MAX_BODY} characters")
    if args.project and not CARD_RE.match(args.project):
        raise Usage("--project is a project card id")
    if args.reply_to and not TASK_ID_RE.match(args.reply_to):
        raise Usage("--reply-to is a task id (YYYYMMDD-HHMMSS-slug)")
    handle = args.sender or str(G.user_yaml(ctx).get("flowie_handle") or "person")
    if not HANDLE_RE.match(handle):
        raise Usage("--from is a handle (letters, digits, . _ -)")
    obj = None
    if args.object:
        try:
            obj = json.loads(args.object)
        except ValueError:
            raise Usage("--object is JSON: {\"kind\", \"id\", \"title\"}") from None
        if not isinstance(obj, dict) or not all(isinstance(obj.get(k), str) and obj[k].strip() for k in ("kind", "id")):
            raise Usage("--object is JSON with kind and id (and title)")
        obj = {k: one_line(obj.get(k), 300) for k in ("kind", "id", "title") if obj.get(k)}
    now = ctx.now()
    base = f"{stamp(now)}-{slug_of(title)}"
    tid, n = base, 2
    while (clone / "inbox" / f"{tid}.md").exists() or (clone / "done" / f"{tid}.md").exists():
        tid, n = f"{base}-{n}", n + 1
    fields = {"id": tid, "title": title, "from": handle, "at": G.iso(now), "project": args.project or None,
              "reply_to": args.reply_to or None, "object": obj}
    rel = f"inbox/{tid}.md"
    write_text(clone / rel, frontmatter_text(fields) + "\n" + body.strip() + ("\n" if body.strip() else ""))
    git(clone, "add", "--", rel)
    made = git(clone, *person_identity(clone), "commit", "-q", "--no-verify", "-m", f"glia: task {tid}", "--", rel)
    if not made.ok:
        raise Usage("the commit failed: " + last_line(made.err))
    error = push(clone)
    data = {"id": tid, "title": title, "path": rel, "pushed": error is None, "error": error}
    if error:
        return 1, data, [f"✖ {tid} is committed in the clone but not pushed: {error}"]
    return 0, data, [f"✔ sent {tid}"]


def cmd_status(args, ctx) -> tuple[int, dict, list[str]]:
    clone = glia_clone(args.dir)
    cfg, _, _ = read_config(clone)
    heartbeat, error = read_beat(clone, fetch=not args.no_fetch)
    now = ctx.now()
    tasks = [{k: v for k, v in t.items() if k not in ("body", "kind") and v is not None} for t in inbox(clone)]
    data = {"name": cfg.get("name") or clone.name, "alive": alive(heartbeat, now), "heartbeat": heartbeat,
            "inbox": tasks, "done": done_list(clone, args.limit)}
    if error:
        data["fetch_error"] = error
    hb = heartbeat or {}
    lines = [f"{data['name']}: {'alive' if data['alive'] else 'not alive'}"
             + (f", {hb.get('state')} on {hb.get('machine')} at {hb.get('at')}" if heartbeat else ", no heartbeat yet")]
    if hb.get("task"):
        lines.append(f"working on {hb['task'].get('id')}: {hb['task'].get('title')}")
    if hb.get("warning"):
        lines.append(f"⚠ {hb['warning']}")
    lines += [f"inbox {t['id']}: {t['title']}" for t in tasks]
    lines += [f"done {d['id']}: {d['outcome']} — {d['title']}" for d in data["done"]]
    if error:
        lines.append(f"⚠ {error}")
    return (1 if error else 0), data, lines


def cmd_tick(args, ctx) -> tuple[int, dict, list[str]]:
    name = checked_name(args.name)
    agent = deployed(ctx, name)
    if agent is None:
        raise Usage(f"{name} is not deployed on this machine")
    if G.loop_alive(ctx):
        return 1, {"name": name, "service": True}, ["the glia service runs on this machine and ticks this glia itself"]
    G.hide_child_windows()
    user = G.user_yaml(ctx)
    if G.glia_on(user):
        G.check_auth(ctx)
    out = step(ctx, agent, user, background=False, force=True)
    lines = [f"{name}: {out.get('state')}{' — ' + out['warning'] if out.get('warning') else ''}"]
    lines += [f"{r['status']}: {r['id']} {r.get('outcome') or r.get('reason') or ''}".rstrip() for r in out.get("ran") or []]
    return (1 if out.get("state") == "error" else 0), out, lines


def add_parser(parser, _glia_common=None) -> None:
    import argparse  # noqa: PLC0415
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--json", action="store_true", help="print JSON")
    common.add_argument("--home", help=argparse.SUPPRESS)  # tests: stands in for the home folder
    sub = parser.add_subparsers(dest="agent_cmd", required=True)
    p = sub.add_parser("new", parents=[common], help="make a glia repository in an empty folder")
    p.add_argument("--name", required=True)
    p.add_argument("--dir", required=True)
    p.add_argument("--description")
    p.add_argument("--remote", help="add this remote and push the first commit")
    p = sub.add_parser("deploy", parents=[common], help="clone a glia here and register it in agents.json")
    p.add_argument("--name", required=True)
    p.add_argument("--repo", required=True, help="a git URL, a path, or org/repo")
    p.add_argument("--project", action="append", help="CARD=FOLDER: a project this glia may work in on this machine")
    p = sub.add_parser("undeploy", parents=[common], help="stop running a glia here")
    p.add_argument("--name", required=True)
    sub.add_parser("list", parents=[common], help="the glias deployed on this machine")
    p = sub.add_parser("send", parents=[common], help="send a task: an inbox file, committed and pushed")
    p.add_argument("--dir", required=True, help="a clone of the glia's repository")
    p.add_argument("--title", required=True)
    p.add_argument("--body")
    p.add_argument("--body-file")
    p.add_argument("--project")
    p.add_argument("--reply-to")
    p.add_argument("--from", dest="sender")
    p.add_argument("--object", help='JSON {"kind", "id", "title"}: what in the app the task is about')
    p = sub.add_parser("status", parents=[common], help="heartbeat, inbox and results of a glia")
    p.add_argument("--dir", required=True, help="a clone of the glia's repository")
    p.add_argument("--no-fetch", action="store_true", help="read the clone as it is")
    p.add_argument("--limit", type=int, default=DONE_LIMIT, help="the newest N results (0: all)")
    p = sub.add_parser("tick", parents=[common], help="one pass for one deployed glia, here and now")
    p.add_argument("--name", required=True)


def dispatch(args, ctx) -> int:
    handlers = {"new": cmd_new, "deploy": cmd_deploy, "undeploy": cmd_undeploy, "list": cmd_list, "send": cmd_send,
                "status": cmd_status, "tick": cmd_tick}
    try:
        code, data, lines = handlers[args.agent_cmd](args, ctx)
    except Usage as exc:
        if args.json:
            print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        else:
            print(f"glia: {exc}", file=sys.stderr)
        return 2
    G.emit(args, data, lines)
    return code
