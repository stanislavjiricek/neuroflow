#!/usr/bin/env python3
"""app_area_ai.py: the app's AI area (commands/app.md → The AI area; commands/tasks.md → The agent as an assignee).

As an area (app_areas.py) it adds these routes:

    GET  /api/ai/threads                      the Claude threads in flowie/app/threads/ (one file per thread)
    GET  /api/ai/thread?id=                   one thread's rows
    POST /api/ai/session {prompt, context?, thread?}    ask the live Claude Code session through the bridge
    POST /api/ai/fix {kind, text, files?, level?}       "fix this": a finding or conflict handed to the live session
    POST /api/ai/triage {items}               suggestions for the inbox, from a background claude -p run
    GET  /api/ai/triage                       the latest suggestions
    POST /api/ai/health-draft {}              a drafted project health update (a background run, kept as a thread)
    GET  /api/ai/agent[?project=|?all=1]      the agent's queue for this project, one registered project, or all
    POST /api/ai/agent/assign {project?, slug | title, mode?, tools?, limits?, data?, notes?}
    POST /api/ai/agent/{accept|changes|reject|cancel|retry} {project?, slug, comments?}
    POST /api/ai/agent/settings {parallel?, agent_budget_usd_day?}
    GET  /api/ai/agent/diff?slug=[&project=]  the run's diff against where it started
    GET  /api/ai/agent/log?slug=[&project=]   the last run's stream lines
    GET  /api/ai/sessions                     the live Claude Code sessions (the mod's heartbeats), per project
    POST /api/ai/give {project?, slug | title+notes, object?, to?}   route a task: the live session or the background
    POST /api/ai/request {prompt, context?, thread?}    the Claude panel's one request: a read-only run answers and,
                                              when asked, its `## Actions` are applied (post_request)
    GET  /api/ai/centre                       the command centre: every queue item on this machine, the day's spend

`project` is always a card id that ~/.neuroflow/local-projects.json registers on this machine, never a folder; no
answer carries a folder path. A run ends in an outcome (review, meeting, followup, blocked, question: parse_report,
apply_outcome), written through tasks.py and never pushed; a question becomes a line of the machine-local inbox
(~/.neuroflow/app/inbox.jsonl).

A background answer streams on the server's own /api/jobs/{id}/stream (its Job objects, in app.jobs). Every question
for the live session goes through the bridge (requests.jsonl, app_server.append_request) as a slash command the
person starts there: `/neuroflow:app --ask {thread}` or `/neuroflow:tasks --agent {slug}`.

The agent as an assignee: a project task with `owner: agent` and its `agent:` block (tasks.py checks both) waits in a
machine-local queue (~/.neuroflow/app/ai/queue.json) and runs one at a time unless the person allows more. A run
works in a git worktree outside the project on the branch `agent/{slug}`, never on the person's branch; the model
never commits or pushes (glia's tool rules), the app commits the worktree to that branch after the run. Limits are
glia's limit model, counted in ~/.neuroflow/app/ai/runs.jsonl. `ai_processing` gates the block's `data` before a
run starts. The task moves to `active` while it runs and to `review` after, with a summary and open questions
appended to its notes; accept merges the branch into the person's current branch.

As a script, for the live session (the prose of /tasks --agent and /app --ask):

    python app_area_ai.py agent-start --root DIR --slug SLUG [--json]
    python app_area_ai.py agent-done --root DIR --slug SLUG --summary TEXT [--question TEXT ...]
        [--outcome review|meeting|followup|blocked|question] [--followup "TITLE — NOTE" ...]
        [--meeting-item update|tension|question --meeting-note TEXT] [--reason TEXT] [--json]
    python app_area_ai.py reply --thread ID (--text TEXT | --text-file FILE) [--json]

Exit codes: 0 done; 1 a finding (no such task, not the agent's, not a git repository, ai_processing refuses the data,
no such thread), nothing changed; 2 usage or runtime error. Standard library only; Python 3.10+.
"""

from __future__ import annotations

import argparse
import contextlib
import dataclasses
import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import app_data  # noqa: E402
from app_data import DataError, script  # noqa: E402

THREAD_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,80}$")
MAX_PROMPT = 20000
MAX_COMMENTS = 4000
PATCH_MAX = 200_000
MAX_PARALLEL = 3
TICK_SECONDS = 20.0
AGENT_NAME = "neuroflow agent"
AGENT_EMAIL = "neuroflow-agent@example.org"  # a reserved documentation domain: never a real mailbox
OPEN_STATES = ("queued", "running", "waiting", "sent", "review", "blocked")
OUTCOMES = ("review", "meeting", "followup", "blocked", "question")
MEETING_ITEMS = ("update", "tension", "question")
MAX_FOLLOWUPS = 10
ROUTES_TO = ("auto", "session", "background", "machine")
VIA_MACHINE = "machine"  # a queue item another machine gave (app.py machine give): only the worker runs it
OBJECT_KINDS = ("task", "stop", "page", "figure", "run", "decision", "person", "item", "finding")
PROJECT_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$")
SESSION_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,100}$")
SESSION_FRESH = 30.0  # seconds: a live session's heartbeat is fresh while it is younger than this
MAX_BUDGET = 10000.0
LOG_TAIL = 6
TRIAGE_ACTIONS = ("now", "snooze", "done", "board", "agent")
READ_ONLY = ["Read", "Glob", "Grep"]
NO_TOOLS_DENIED = ["Bash", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch"]
BOARD_LEVEL_RE = re.compile(r"^(flowie|hive:[A-Za-z0-9][A-Za-z0-9._-]{0,99})$")  # a task the board run changes
MAX_BOARD_ACTIONS = 10
BOARD_FIELDS = ("title", "owner", "due", "phase", "tags", "blocked_by", "meeting_item", "meeting_note")
_queue_lock = threading.RLock()


# ── small helpers ───────────────────────────────────────────────────────────────────────────────

def utc_iso(ts: float | None = None) -> str:
    return datetime.fromtimestamp(ts if ts is not None else time.time(), timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def ai_dir(home: Path) -> Path:
    return home / ".neuroflow" / "app" / "ai"


def root_id(root: Path) -> str:
    return hashlib.sha256(str(root).lower().encode("utf-8")).hexdigest()[:12]


def git(cwd: Path, *args: str, timeout: float = 120) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, text=True, encoding="utf-8",
                          errors="replace", stdin=subprocess.DEVNULL, timeout=timeout)


def one_line(value, name: str, limit: int) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise DataError(400, f"{name} must be 1-{limit} characters")
    return value.strip()


def checked_slug(value) -> str:
    if not isinstance(value, str) or not SLUG_RE.match(value):
        raise DataError(400, "slug must be a task slug (a-z, 0-9, -)")
    return value


def append_jsonl(path: Path, row: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "ab") as fh:
        fh.write((json.dumps(row, ensure_ascii=False) + "\n").encode("utf-8"))


def read_jsonl(path: Path) -> list[dict]:
    rows = []
    for line in (app_data.read_text(path) or "").splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict):
            rows.append(row)
    return rows


def machines_module():
    """app_area_machines, as the areas loaded it (the other machines over ssh)."""
    module = sys.modules.get("app_area_machines")
    if module is None:
        import app_area_machines as module  # noqa: PLC0415
    return module


def glias_module():
    """app_area_glias, as the areas loaded it (the person's glias, read from their viewer clones)."""
    module = sys.modules.get("app_area_glias")
    if module is None:
        import app_area_glias as module  # noqa: PLC0415
    return module


def meetings_module():
    """app_area_meetings, as the areas loaded it (a task from a meeting's agenda item, the hive's roster)."""
    module = sys.modules.get("app_area_meetings")
    if module is None:
        import app_area_meetings as module  # noqa: PLC0415
    return module


def server_module():
    """app_server, as the running server imported it (Job, append_request)."""
    module = sys.modules.get("app_server")
    if module is None:
        import app_server as module  # noqa: PLC0415
    return module


# ── threads: flowie/app/threads/{id}.jsonl ──────────────────────────────────────────────────────

def threads_dir(home: Path) -> Path:
    return home / ".neuroflow" / "flowie" / "app" / "threads"


def new_thread_id() -> str:
    return datetime.now().strftime("t-%Y%m%d-") + secrets.token_hex(3)


def thread_rows(home: Path, tid: str) -> list[dict]:
    return read_jsonl(threads_dir(home) / f"{tid}.jsonl")


def thread_text(row: dict) -> str:
    value = row.get("prompt") if row.get("role") == "user" else row.get("text")
    return value if isinstance(value, str) else ""


def list_threads(home: Path, limit: int = 200) -> list[dict]:
    folder = threads_dir(home)
    out = []
    if not folder.is_dir():
        return out
    for path in folder.glob("*.jsonl"):
        if not THREAD_RE.match(path.stem):
            continue
        rows = read_jsonl(path)
        if not rows:
            continue
        first = next((r for r in rows if r.get("role") == "user"), rows[0])
        last = rows[-1]
        out.append({"id": path.stem, "title": " ".join(thread_text(first).split())[:120] or path.stem,
                    "at": str(first.get("at") or ""), "updated": str(last.get("at") or ""), "turns": len(rows),
                    "kind": str(first.get("kind") or "ask"), "via": str(first.get("via") or "background"),
                    "waiting": last.get("role") == "user"})
    out.sort(key=lambda t: t["updated"], reverse=True)
    return out[:limit]


def public_row(row: dict) -> dict:
    out = {"at": str(row.get("at") or ""), "role": "user" if row.get("role") == "user" else "assistant",
           "text": thread_text(row), "via": str(row.get("via") or "background")}
    for key in ("job", "code", "kind", "request"):
        if row.get(key) is not None:
            out[key] = row[key]
    return out


# ── the queue: ~/.neuroflow/app/ai/queue.json (machine-local) ───────────────────────────────────

def load_queue(home: Path) -> dict:
    data = app_data.read_json(ai_dir(home) / "queue.json", {}) or {}
    items = data.get("items") if isinstance(data.get("items"), list) else []
    parallel = data.get("parallel") if isinstance(data.get("parallel"), int) else 1
    budget = data.get("agent_budget_usd_day")
    budget = float(budget) if isinstance(budget, (int, float)) and not isinstance(budget, bool) and budget > 0 else None
    return {"parallel": max(1, min(MAX_PARALLEL, parallel)), "agent_budget_usd_day": budget,
            "items": [i for i in items if isinstance(i, dict)]}


def save_queue(home: Path, queue: dict) -> None:
    app_data.write_json_atomic(ai_dir(home) / "queue.json", queue)


def item_key(root: Path, slug: str) -> str:
    return f"{root_id(root)}:{slug}"


def find_item(queue: dict, key: str) -> dict | None:
    return next((i for i in queue["items"] if i.get("key") == key), None)


def update_item(home: Path, key: str, **fields) -> dict | None:
    with _queue_lock:
        queue = load_queue(home)
        item = find_item(queue, key)
        if item is None:
            return None
        item.update(fields)
        item["updated"] = utc_iso()
        save_queue(home, queue)
        return dict(item)


def public_item(item: dict) -> dict:
    keep = ("slug", "title", "state", "mode", "run", "job", "branch", "created", "updated", "summary", "questions",
            "files", "error", "until", "reason", "request", "status", "from_column", "outcome", "followups", "meeting",
            "started", "finished", "via")
    return {k: item.get(k) for k in keep if k in item}


# ── projects across this machine: a card id → a folder local-projects.json registers ──────────

def registered(home: Path) -> dict[str, Path]:
    """This machine's project folders by card id (~/.neuroflow/local-projects.json, through projects.py)."""
    pj = script("projects")
    out: dict[str, Path] = {}
    for entry in pj.local_projects(home):
        pid, path = pj.entry_id(entry), str(entry.get("path") or "")
        if pid and path and pid not in out:
            out[pid] = Path(path).expanduser()
    return out


def project_of(home: Path, root: Path, known: dict[str, Path] | None = None) -> str | None:
    """The card id local-projects.json registers `root` under, or None."""
    for pid, path in (known if known is not None else registered(home)).items():
        if app_data.same_folder(path, root):
            return pid
    return None


def target_root(app, ctx, value) -> Path:
    """The project a call names: `project` (a card id) resolves only to a folder registered on this machine; without
    one, the window's project. The answer never carries the folder."""
    if value is None or value == "":
        return project_root(ctx)
    if not isinstance(value, str) or not PROJECT_RE.match(value):
        raise DataError(400, "project must be a project's card id")
    path = registered(app.home).get(value)
    if path is None or not (path / ".neuroflow" / "project_config.md").is_file():
        raise DataError(404, f"no project {value} on this machine (local-projects.json)", "unknown-project")
    if ctx.root is not None and app_data.same_folder(ctx.root, path):
        return ctx.root
    return path.resolve()


def query_project(query) -> str | None:
    value = (query.get("project") or [None])[0]
    return value or None


def item_view(home: Path, item: dict, known: dict[str, Path], names: dict[str, str]) -> dict:
    """A queue item as an answer shows it: its project's card id and name, never its folder."""
    view = public_item(item)
    root = Path(str(item.get("root") or ""))
    if str(item.get("root") or "") not in names:
        names[str(item.get("root") or "")] = project_name(root) if item.get("root") and root.is_dir() else ""
    view.update(key=item.get("key"), project=project_of(home, root, known) if item.get("root") else None,
                project_name=names[str(item.get("root") or "")] or None)
    return view


# ── the task, through tasks.py ──────────────────────────────────────────────────────────────────

def tasks_root(root: Path) -> Path:
    return root / ".neuroflow"


def read_task(root: Path, slug: str) -> tuple[Path, str]:
    tk = script("tasks")
    try:
        path = tk.locate(tasks_root(root) / "tasks", slug)
    except tk.Finding as exc:
        raise DataError(409, str(exc), str(exc)) from exc
    return path, app_data.read_text(path) or ""


def notes_of(text: str) -> str:
    lines = text.lstrip("﻿").replace("\r\n", "\n").split("\n")
    if lines and lines[0].strip() == "---":
        end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), None)
        lines = lines[end + 1:] if end is not None else []
    return "\n".join(lines).strip("\n")


def today_iso() -> str:
    return datetime.now().astimezone().date().isoformat()


def task_call(fn: Callable, *args, **kwargs):
    tk = script("tasks")
    try:
        return fn(*args, **kwargs)
    except tk.Finding as exc:
        raise DataError(409, str(exc), str(exc)) from exc
    except tk.UsageError as exc:
        raise DataError(400, str(exc)) from exc


def move_task(root: Path, slug: str, to: str) -> None:
    tk = script("tasks")
    path, _ = read_task(root, slug)
    if path.parent.name != to:
        task_call(tk.move, "project", tasks_root(root), slug, to, today_iso(), commit=False)


def append_notes(root: Path, slug: str, section: str) -> None:
    tk = script("tasks")
    _, text = read_task(root, slug)
    notes = notes_of(text).rstrip()
    task_call(tk.edit, "project", tasks_root(root), slug, {}, today_iso(), (notes + "\n\n" if notes else "") + section.strip(),
              commit=False)


def project_name(root: Path) -> str:
    fm, _, _ = script("nf_check").split_frontmatter(app_data.read_text(root / ".neuroflow" / "project_config.md") or "")
    return str((fm or {}).get("project_name") or root.name) if isinstance(fm, dict) else root.name


# ── the run's place: a worktree on agent/{slug} ─────────────────────────────────────────────────

def is_repo(root: Path) -> bool:
    return shutil.which("git") is not None and git(root, "rev-parse", "--is-inside-work-tree").stdout.strip() == "true"


def worktree_dir(home: Path, root: Path, slug: str, prefix: str = "agent") -> Path:
    """The run's folder; `prefix` is the branch family (`agent`, or `glia` for a glia's task: glia_agent.py)."""
    return ai_dir(home) / "worktrees" / root_id(root) / (slug if prefix == "agent" else f"{prefix}-{slug}")


def ensure_worktree(home: Path, root: Path, slug: str, prefix: str = "agent") -> tuple[Path, str, str]:
    """(worktree, branch, base): the run's own folder on `{prefix}/{slug}` (`agent/{slug}` for the app's agent),
    made from the person's HEAD the first time."""
    if not is_repo(root):
        raise DataError(409, "the project is not a git repository: the agent works on a branch of one", "not-a-repo")
    branch = f"{prefix}/{slug}"
    wt = worktree_dir(home, root, slug, prefix)
    git(root, "worktree", "prune")
    exists = git(root, "rev-parse", "--verify", "--quiet", f"refs/heads/{branch}").returncode == 0
    base = ""
    if exists:
        base = git(root, "merge-base", "HEAD", branch).stdout.strip()
    if not (wt / ".git").exists():
        wt.parent.mkdir(parents=True, exist_ok=True)
        if exists:
            done = git(root, "worktree", "add", "-q", str(wt), branch)
        else:
            head = git(root, "rev-parse", "--verify", "--quiet", "HEAD")
            if head.returncode != 0:
                raise DataError(409, "the project has no commit yet: commit once, then assign again", "no-commit")
            base = head.stdout.strip()
            done = git(root, "worktree", "add", "-q", "-b", branch, str(wt), base)
        if done.returncode != 0:
            raise DataError(409, f"could not make the agent's worktree: {done.stderr.strip()[:200]}", "worktree")
    current = git(wt, "symbolic-ref", "--short", "HEAD").stdout.strip()
    if current != branch:  # never anything but the agent's own branch
        raise DataError(409, f"the agent's worktree is on {current or 'no branch'}, not {branch}", "wrong-branch")
    return wt, branch, base


def remove_worktree(home: Path, root: Path, slug: str, delete_branch: str | None, prefix: str = "agent") -> None:
    wt = worktree_dir(home, root, slug, prefix)
    if wt.exists():
        git(root, "worktree", "remove", "--force", str(wt))
        shutil.rmtree(wt, ignore_errors=True)
    git(root, "worktree", "prune")
    if delete_branch:
        git(root, "branch", delete_branch, f"{prefix}/{slug}")


def commit_worktree(wt: Path, message: str) -> str | None:
    git(wt, "add", "-A")
    if not git(wt, "status", "--porcelain").stdout.strip():
        return None
    done = git(wt, "-c", f"user.name={AGENT_NAME}", "-c", f"user.email={AGENT_EMAIL}", "-c", "commit.gpgsign=false",
               "commit", "-q", "--no-verify", "-m", message)
    return git(wt, "rev-parse", "HEAD").stdout.strip() if done.returncode == 0 else None


def diff_files(root: Path, base: str, branch: str) -> list[dict]:
    if not base:
        return []
    out = []
    for line in git(root, "diff", "--numstat", base, branch).stdout.splitlines():
        parts = line.split("\t")
        if len(parts) == 3:
            added, removed, path = parts
            out.append({"path": path, "added": int(added) if added.isdigit() else None,
                        "removed": int(removed) if removed.isdigit() else None})
    return out


# ── what the agent is told ──────────────────────────────────────────────────────────────────────

def gate(root: Path, data: str) -> tuple[bool, str]:
    """ai_processing, the way glia gates a command rule (neuroflow-core → Participant data)."""
    return script("glia").ai_gate(root, {"run": {"command": "agent"}, "data": data})


def raw_denials(root: Path, data: str) -> list[str]:
    """Read rules that keep the run out of the project's raw data folders unless ai_processing allows it."""
    if gate(root, "participant")[0]:  # identifiable, or ethics: not-applicable
        return []
    fm, _, _ = script("nf_check").split_frontmatter(app_data.read_text(root / ".neuroflow" / "project_config.md") or "")
    raw = (fm or {}).get("raw_roots") if isinstance(fm, dict) else None
    raw = raw if isinstance(raw, list) else [raw] if isinstance(raw, str) and raw else []
    out = []
    for item in raw:
        rel = str(item).replace("\\", "/").strip("/")
        if rel and ".." not in rel.split("/"):
            out.append(f"Read(/{(root / rel).as_posix().lstrip('/')}/**)".replace("Read(/", "Read(//", 1))
    return out


# The closing sections every run ends with, in this order (parse_report reads them; glia_agent.py asks for them too).
REPORT_SECTIONS = (
    "End your answer with exactly these sections, in this order:",
    "## Outcome",
    "(one word: review — the work is ready for the person to review; meeting — it needs the team's next meeting; "
    "followup — done, and it found new tasks; blocked — you could not go on; question — you need the person's "
    "answer before it can be finished)",
    "## Summary",
    "(what you did, in a few lines)",
    "## Open questions",
    "- (one line per question the person must answer; `- none` when there is none)",
    "## Follow-up tasks",
    "- (one line per new task: its title, then ` — ` and a short note if it needs one; `- none` when there is none)",
    "## For the meeting",
    "(with the outcome meeting only: one line `update: …`, `tension: …` or `question: …`; else `none`)",
    "## Blocked because",
    "(with the outcome blocked only: one line, why you could not go on; else `none`)",
)


def agent_prompt(root: Path, wt: Path, slug: str, text: str, block: dict, run: int, comments: str | None,
                 previous: str | None) -> str:
    tk = script("tasks")
    fm = tk.frontmatter(text)
    phase = fm.get("phase") or ""
    lines = [
        f"You are the neuroflow agent, working on one task of the project {project_name(root)!r}.",
        f"Task: {fm.get('title') or slug} (slug {slug}{', phase ' + phase if phase else ''}).",
        "",
        "Rules:",
        f"- Work only in this folder: {wt.as_posix()}. It is a git worktree on the branch agent/{slug}.",
        "- Never commit, never push, never switch branches: the app commits your changes to agent/" + slug + " after the run.",
        "- Never write ~/.neuroflow (the person's flowie and team hives) or any shared place yourself. A change to a "
        "task on the flowie or a hive board is the app's: the person asks for it with the Claude button on that "
        "task, and the app applies it there.",
        f"- Data you may read: {block.get('data', 'none')}. Never read participant-level data beyond what the project's "
        "ai_processing allows (neuroflow-core → Participant data); write a script for the person instead.",
        f"- Follow the neuroflow command that fits the task{f' (/neuroflow:{phase})' if phase else ''}: its rules and "
        "file layout, as the neuroflow-core skill describes them.",
        "- Be honest about what you could not do.",
        "",
        *REPORT_SECTIONS,
        "You never create tasks, meeting items or messages yourself: the app writes them from these sections, and "
        "nothing it writes leaves this machine.",
    ]
    notes = notes_of(text).strip()
    if notes:
        lines += ["", "The task's notes (the person's instructions):", notes[:8000]]
    if run > 1:
        lines += ["", f"This is run {run}. Your previous summary:", (previous or "(none)")[:4000],
                  "", "The person asked for these changes:", (comments or "(no comments)")[:MAX_COMMENTS]]
    return "\n".join(lines)


SECTION_RE = re.compile(r"(?im)^#{1,6}[ \t]*(outcome|summary|open questions|follow[- ]?up tasks|for the meeting|"
                        r"blocked because)[ \t]*:?[ \t]*$")
NONE_WORDS = ("none", "no questions", "nothing", "n/a", "-")


def _section_name(raw: str) -> str:
    name = raw.lower()
    return "follow-up tasks" if name.startswith("follow") else name


def _bullets(text: str, limit: int) -> list[str]:
    out = []
    for line in text.splitlines():
        m = re.match(r"^\s*[-*]\s+(.*\S)\s*$", line)
        if m and m.group(1).strip("().`*").lower() not in NONE_WORDS:
            out.append(m.group(1)[:limit])
    return out


def _first_line(text: str) -> str:
    for line in text.splitlines():
        line = line.strip().lstrip("-* ").strip()
        if not line or (line.startswith("(") and line.endswith(")")):
            continue
        return "" if line.strip("().`*").lower() in NONE_WORDS else line
    return ""


def _followup(line: str) -> dict:
    """`Title — a note` (or `Title -- a note`) as {title, notes?}."""
    parts = re.split(r"\s+(?:—|--)\s+", line, maxsplit=1)
    out = {"title": " ".join(parts[0].split()).strip("`*")[:200]}
    if len(parts) == 2 and parts[1].strip():
        out["notes"] = parts[1].strip()[:2000]
    return out


def parse_report(text: str) -> dict:
    """The run's outcome from its final text (commands/tasks.md → The agent as an assignee, Outcomes):
    `{kind, summary, questions, followups, meeting?, reason?}`. A missing or unknown `## Outcome` word, a `meeting`
    without its line, a `followup` without a task and a `question` without a question all read as `review`."""
    text = (text or "").replace("\r\n", "\n")
    marks = list(SECTION_RE.finditer(text))
    sections: dict[str, str] = {}
    for i, m in enumerate(marks):
        end = marks[i + 1].start() if i + 1 < len(marks) else len(text)
        sections.setdefault(_section_name(m.group(1)), text[m.end():end].strip())
    head = (text[:marks[0].start()] if marks else text).strip()
    summary = "\n\n".join(p for p in (head, sections.get("summary", "")) if p)
    summary = re.sub(r"\n{3,}", "\n\n", summary).strip()[:6000]
    questions = _bullets(sections.get("open questions", ""), 500)[:20]
    followups = [f for f in (_followup(line) for line in _bullets(sections.get("follow-up tasks", ""), 2200)) if f["title"]]
    word = re.sub(r"[^a-z]", "", (_first_line(sections.get("outcome", "")).split() or [""])[0].lower())
    kind = {"followup": "followup", "followups": "followup", "followuptasks": "followup"}.get(word, word)
    out: dict = {"kind": kind if kind in OUTCOMES else "review", "summary": summary, "questions": questions,
                 "followups": followups[:MAX_FOLLOWUPS]}
    if out["kind"] == "meeting":
        line = _first_line(sections.get("for the meeting", ""))
        m = re.match(r"^(update|tension|question)\s*[:—-]\s*(.+)$", line, re.I)
        item, note = (m.group(1).lower(), m.group(2).strip()) if m else ("update", line)
        if note:
            out["meeting"] = {"item": item, "note": " ".join(note.split())[:300]}
        else:
            out["kind"] = "review"
    if out["kind"] == "followup" and not followups:
        out["kind"] = "review"
    if out["kind"] == "question" and not questions:
        out["kind"] = "review"
    if out["kind"] == "blocked":
        out["reason"] = " ".join(_first_line(sections.get("blocked because", "")).split())[:500] or "no reason given"
    return out


def result_of(lines: list[dict]) -> dict:
    """turns, tokens, usd, the final text and whether it ended well, from stream-json lines."""
    row = next((r for r in reversed(lines) if r.get("type") == "result"), None)
    if row is None:
        error = next((str(r.get("error")) for r in reversed(lines) if r.get("type") == "error"), "")
        return {"ok": False, "turns": 0, "tokens": 0, "usd": 0.0, "text": "", "subtype": "no-result", "error": error}
    usage = row.get("usage") if isinstance(row.get("usage"), dict) else {}
    tokens = sum(int(usage.get(k) or 0) for k in ("input_tokens", "output_tokens", "cache_creation_input_tokens",
                                                   "cache_read_input_tokens"))
    return {"ok": not row.get("is_error") and str(row.get("subtype") or "success") == "success",
            "turns": int(row.get("num_turns") or 0), "tokens": tokens, "usd": float(row.get("total_cost_usd") or 0.0),
            "text": str(row.get("result") or ""), "subtype": str(row.get("subtype") or ""), "error": ""}


def limits_of(block: dict, key: str) -> list:
    glia = script("glia")
    out = []
    for item in block.get("limits") or []:
        scope = item.get("scope", "rule")
        out.append(glia.Limit(item["metric"], float(item["max"]), item["per"], scope, item.get("on_hit", "wait"),
                              "agent block", key if scope == "rule" else None))
    return out


def ledgers(home: Path, root: Path) -> tuple[list[dict], list[dict]]:
    machine = read_jsonl(ai_dir(home) / "runs.jsonl")
    return [e for e in machine if e.get("project") == root_id(root)], machine


# ── the outcome of a run, written through tasks.py ──────────────────────────────────────────────

def local_inbox(home: Path) -> Path:
    """The machine-local inbox lines (~/.neuroflow/app/inbox.jsonl): what the agent asks never leaves this machine."""
    return home / ".neuroflow" / "app" / "inbox.jsonl"


def add_question(home: Path, root: Path, slug: str, title: str, run: int, questions: list[str]) -> str:
    """One inbox line `kind: question` for a run that needs the person's answer (GET /api/inbox shows it)."""
    qid = f"question:{root_id(root)}:{slug}:{run}"
    append_jsonl(local_inbox(home), {
        "id": qid, "at": utc_iso(), "kind": "question", "title": f"Claude asks about “{title}”"[:300],
        "detail": " · ".join(questions)[:1000], "level": "project", "ref": slug, "from": "agent",
        "project": project_of(home, root)})
    return qid


def apply_outcome(home: Path, root: Path, slug: str, title: str, run: int, outcome: dict) -> dict:
    """Writes a run's outcome (commands/tasks.md → Outcomes), every task write through tasks.py and nothing committed
    or pushed: review → `review`; meeting → `meeting_item` and `meeting_note`, then `review`; followup → draft tasks
    in `inbox`, then `review`; blocked → the reason in the notes, the task stays `active`; question → an inbox line,
    then `review`. Call it holding the project's lock. Returns the queue item's new fields."""
    tk = script("tasks")
    kind = outcome.get("kind") if outcome.get("kind") in OUTCOMES else "review"
    summary, questions = outcome.get("summary") or "", list(outcome.get("questions") or [])
    section = [f"## Agent run {run} — {today_iso()}", "", f"Outcome: {kind}", "", summary or "(no summary)"]
    if questions:
        section += ["", "Open questions:", *[f"- {q}" for q in questions]]
    created: list[dict] = []
    if kind == "followup":
        for follow in (outcome.get("followups") or [])[:MAX_FOLLOWUPS]:
            note = ((follow.get("notes") or "").strip() + "\n\n" if follow.get("notes") else "") + \
                f"From the agent's run on {slug} (run {run}): a draft, yours to keep or drop."
            change = task_call(tk.add, "project", tasks_root(root), {"title": follow["title"]}, today_iso(), "inbox",
                               note, commit=False)
            created.append({"slug": change.slug, "title": follow["title"]})
        section += ["", "Follow-up tasks (drafts in inbox):", *[f"- {c['title']} ({c['slug']})" for c in created]]
    elif outcome.get("followups"):
        section += ["", "Suggested follow-up tasks:", *[f"- {f['title']}" for f in outcome["followups"]]]
    meeting = outcome.get("meeting") if kind == "meeting" else None
    if meeting:
        section += ["", f"For the meeting ({meeting['item']}): {meeting['note']}"]
    reason = (outcome.get("reason") or "no reason given") if kind == "blocked" else None
    if reason:
        section += ["", f"Blocked because: {reason}"]
    move_task(root, slug, "active" if kind == "blocked" else "review")
    if meeting:  # a question for the meeting is a tension there (tasks.py: meeting_item is update or tension)
        task_call(tk.edit, "project", tasks_root(root), slug,
                  {"meeting_item": "update" if meeting["item"] == "update" else "tension", "meeting_note": meeting["note"]},
                  today_iso(), None, commit=False)
    append_notes(root, slug, "\n".join(section))
    inbox = add_question(home, root, slug, title, run, questions) if kind == "question" else None
    return {"state": "blocked" if kind == "blocked" else "review", "outcome": kind, "followups": created,
            "meeting": meeting, "reason": reason, "inbox": inbox, "finished": utc_iso()}


# ── the machine's daily budget ──────────────────────────────────────────────────────────────────

def local_day(ts: float) -> str:
    return datetime.fromtimestamp(ts).astimezone().date().isoformat()


def spent_today(home: Path, now: float) -> float:
    """USD the agent's runs on this machine cost today (local day), from runs.jsonl."""
    day = local_day(now)
    total = 0.0
    for row in read_jsonl(ai_dir(home) / "runs.jsonl"):
        ts = row.get("ts")
        if isinstance(ts, (int, float)) and local_day(float(ts)) == day:
            try:
                total += float(row.get("usd") or 0.0)
            except (TypeError, ValueError):
                continue
    return round(total, 4)


def budget_left(home: Path, queue: dict, now: float) -> float | None:
    """What is left of `agent_budget_usd_day` today; None without a budget."""
    budget = queue.get("agent_budget_usd_day")
    return None if not budget else round(budget - spent_today(home, now), 4)


# ── live sessions: the mod's heartbeat files ────────────────────────────────────────────────────

def sessions_dir(home: Path) -> Path:
    return home / ".neuroflow" / "app" / "sessions"


def stamp_of(value) -> float | None:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value) / 1000.0 if value > 1e11 else float(value)
    if isinstance(value, str) and value:
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
        except ValueError:
            return None
    return None


def live_sessions(home: Path, now: float, known: dict[str, Path] | None = None) -> list[dict]:
    """The fresh heartbeats (`at` under SESSION_FRESH old), one per project, newest first:
    `[{project, root_key, at}]` — the card id, the queue's key of the folder, the time; never a folder."""
    folder = sessions_dir(home)
    if not folder.is_dir():
        return []
    known = registered(home) if known is None else known
    found: dict[str, dict] = {}
    for path in folder.glob("*.json"):
        if not SESSION_ID_RE.match(path.stem):
            continue
        data = app_data.read_json(path, {}) or {}
        at = stamp_of(data.get("at")) if isinstance(data, dict) else None
        cwd = data.get("cwd") if isinstance(data, dict) else None
        if at is None or not isinstance(cwd, str) or not cwd or abs(now - at) >= SESSION_FRESH:
            continue
        root = app_data.find_project(Path(cwd), home)
        if root is None or not (root / ".neuroflow" / "project_config.md").is_file():
            continue
        key = root_id(root)
        if key not in found or found[key]["ts"] < at:
            found[key] = {"project": project_of(home, root, known), "root_key": key, "at": utc_iso(at), "ts": at}
    rows = sorted(found.values(), key=lambda r: r["ts"], reverse=True)
    return [{k: r[k] for k in ("project", "root_key", "at")} for r in rows]


def session_fresh(home: Path, root: Path, now: float) -> bool:
    return any(s["root_key"] == root_id(root) for s in live_sessions(home, now, {}))


# ── a run's last steps, for the command centre ──────────────────────────────────────────────────

def step_of(row: dict) -> str:
    """One short line for a stream-json row: the tools a step used, its text, or an error ('' for none)."""
    if row.get("type") == "error":
        return f"error: {row.get('error') or ''}"[:200]
    if row.get("type") != "assistant":
        return ""
    content = (row.get("message") or {}).get("content") if isinstance(row.get("message"), dict) else None
    parts = []
    for part in content if isinstance(content, list) else []:
        if not isinstance(part, dict):
            continue
        if part.get("type") == "tool_use":
            given = part.get("input") if isinstance(part.get("input"), dict) else {}
            arg = given.get("file_path") or given.get("pattern") or given.get("command") or ""
            parts.append(f"{part.get('name') or 'tool'}{' ' + str(arg)[:80] if arg else ''}")
        elif part.get("type") == "text" and str(part.get("text") or "").strip():
            parts.append(" ".join(str(part["text"]).split())[:160])
    return " · ".join(parts)[:200]


def log_tail(rows: list[dict], n: int = LOG_TAIL) -> list[str]:
    return [s for s in (step_of(r) for r in rows[-200:]) if s][-n:]


# ── the agent, in the app: a queue served by one runner per App ─────────────────────────────────

_agents: dict[int, "Agents"] = {}
_agents_lock = threading.Lock()


def agents(app) -> "Agents":
    with _agents_lock:
        found = _agents.get(id(app))
        if found is None or found.app is not app:
            found = _agents[id(app)] = Agents(app)
        return found


class Agents:
    def __init__(self, app) -> None:
        self.app = app
        self.home: Path = app.home
        self.lock = threading.RLock()
        self.running: dict[str, str] = {}  # queue key → job id
        self.timer: threading.Thread | None = None
        with _queue_lock:  # a run the last server left behind did not finish (a machine worker's run is its own)
            queue = load_queue(self.home)
            for item in queue["items"]:
                if item.get("state") == "running" and item.get("mode") == "background" and not remote_run(self.home, item):
                    item.update(state="waiting", until=None, reason="the app stopped during the run: retry it")
            save_queue(self.home, queue)

    # ── the clock ──

    def ensure_timer(self) -> None:
        if self.timer is not None and self.timer.is_alive():
            return

        def loop() -> None:
            while not self.app.stopping.wait(TICK_SECONDS):
                try:
                    self.pump()
                except Exception:  # noqa: BLE001 - one failed tick must not stop the queue
                    pass

        self.timer = threading.Thread(target=loop, name="nf-app-agent", daemon=True)
        self.timer.start()

    def pump(self) -> None:
        """Start what may run now: queued background tasks in assignment order, up to `parallel` at a time, and none
        while the machine's daily budget (`agent_budget_usd_day`) is spent."""
        starts = []
        with self.lock, _queue_lock:
            queue = load_queue(self.home)
            now = self.app.clock()
            busy = len(self.running)
            left = budget_left(self.home, queue, now)
            for item in sorted(queue["items"], key=lambda i: str(i.get("created") or "")):
                if item.get("state") == "waiting" and isinstance(item.get("until"), (int, float)) and item["until"] <= now:
                    item.update(state="queued", until=None, reason=None)
                if busy >= queue["parallel"] or (left is not None and left <= 0):
                    continue
                if item.get("via") == VIA_MACHINE:  # given from another machine: only its worker runs it
                    continue
                if item.get("state") == "queued" and item.get("mode") == "background" and item["key"] not in self.running:
                    jid = "j-" + secrets.token_hex(6)
                    item.update(state="running", job=jid, error=None, reason=None, updated=utc_iso(), started=utc_iso(),
                                finished=None)
                    self.running[item["key"]] = jid
                    starts.append(dict(item))
                    busy += 1
            save_queue(self.home, queue)
        for item in starts:
            threading.Thread(target=self.run, args=(item,), name=f"nf-app-agent-{item['slug']}", daemon=True).start()
        if any(i.get("state") in ("queued", "waiting") for i in load_queue(self.home)["items"]):
            self.ensure_timer()

    def publish(self, item: dict, state: str, **extra) -> None:
        self.app.hub.publish({"type": "job", "job": item.get("job"), "state": state, "agent": item["slug"],
                              "agent_state": extra.pop("agent_state", None), **extra})

    def refresh(self, root: Path) -> None:
        lv = app_data.Level(f"project:{root}", "project", root / ".neuroflow", root, root.name)
        self.app.data.invalidate(lv)
        try:
            self.app.poll([lv])
        except Exception:  # noqa: BLE001
            pass

    def locked(self, root: Path):
        return self.app.engine.locked(f"project:{root}")

    # ── one background run ──

    def run(self, item: dict) -> None:
        key, slug, root = item["key"], item["slug"], Path(item["root"])
        jid = item["job"]
        server = server_module()
        job = server.Job(jid, None)
        self.app.jobs[jid] = job
        try:
            self._run(item, root, slug, job)
        except DataError as exc:
            update_item(self.home, key, state="waiting", until=None, reason=exc.message)
            job.add(json.dumps({"type": "error", "error": exc.message}))
            job.finish(1)
        except Exception as exc:  # noqa: BLE001 - a run never takes the server down
            update_item(self.home, key, state="waiting", until=None, reason=f"the run failed to start: {exc}")
            job.add(json.dumps({"type": "error", "error": str(exc)}))
            job.finish(1)
        finally:
            with self.lock:
                self.running.pop(key, None)
            self.publish(item, "done", code=job.code, agent_state=(find_item(load_queue(self.home), key) or {}).get("state"))
            self.pump()

    def _run(self, item: dict, root: Path, slug: str, job) -> None:
        tk = script("tasks")
        key = item["key"]
        _, text = read_task(root, slug)
        if tk.frontmatter(text).get("owner") != tk.AGENT:
            update_item(self.home, key, state="cancelled", reason="the task is no longer the agent's")
            job.finish(0)
            return
        block = task_call(tk.agent_block, tk.agent_of(text))
        ok, why = gate(root, block["data"])
        if not ok:
            raise DataError(409, why, "ai-processing")
        glia = script("glia")
        limits = limits_of(block, key)
        project_runs, machine_runs = ledgers(self.home, root)
        verdict = glia.check_limits(limits, project_runs, machine_runs, key, 1, self.app.clock())
        if not verdict.go:
            limit, until = verdict.hits[0]
            reason = f"limit {limit.metric} {limit.max:g} per {limit.per} reached"
            update_item(self.home, key, state="waiting", until=until if limit.on_hit == "wait" else None,
                        reason=reason + (" — waiting" if limit.on_hit == "wait" else " — paused: retry when ready"))
            job.finish(0)
            return
        with self.locked(root):
            wt, branch, base = ensure_worktree(self.home, root, slug)
            move_task(root, slug, "active")
        self.refresh(root)
        if item.get("base"):
            base = str(item["base"])
        elif base:
            update_item(self.home, key, base=base)
        run = int(item.get("run") or 1)
        prompt = agent_prompt(root, wt, slug, text, block, run, item.get("comments"), item.get("summary"))
        claude = self.app.claude or shutil.which("claude") or "claude"
        usd = verdict.caps.get("usd")
        left = budget_left(self.home, load_queue(self.home), self.app.clock())
        if left is not None:  # the run may spend at most what is left of the machine's day
            usd = max(0.01, min(usd, left) if usd else left)
        update_item(self.home, key, limits=block["limits"])
        argv = glia.claude_argv(claude, prompt, block["tools"], verdict.caps.get("turns"), usd, False)
        at = argv.index("--output-format")
        argv[at + 1:at + 2] = ["stream-json", "--verbose"]
        denied = raw_denials(root, block["data"])
        if denied:
            argv += ["--disallowedTools", *denied]
        self.publish({**item, "job": job.id}, "running", agent_state="running")
        stopper = None
        if verdict.caps.get("minutes"):
            stopper = threading.Timer(float(verdict.caps["minutes"]) * 60, job.stop.set)
            stopper.daemon = True
            stopper.start()
        started = time.monotonic()
        try:
            code = self.app.runner(argv, wt, job.add, job.stop)
        except Exception as exc:  # noqa: BLE001
            job.add(json.dumps({"type": "error", "error": str(exc)}))
            code = 1
        finally:
            if stopper is not None:
                stopper.cancel()
        job.finish(code)
        minutes = round((time.monotonic() - started) / 60, 3)
        logs = ai_dir(self.home) / "logs" / f"{root_id(root)}-{slug}.jsonl"
        logs.parent.mkdir(parents=True, exist_ok=True)
        logs.write_bytes("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in job.lines[-2000:]).encode("utf-8"))
        result = result_of(job.lines)
        stopped = job.stop.is_set()
        cancelled = (find_item(load_queue(self.home), key) or {}).get("state") == "cancelled"
        status = "done" if result["ok"] and code == 0 else "limit" if stopped or result["subtype"].startswith("error_max") else "failed"
        reset = glia.usage_limit_reset(result["text"] + "\n" + result["error"], self.app.clock()) if status == "failed" else None
        append_jsonl(ai_dir(self.home) / "runs.jsonl", {
            "ts": self.app.clock(), "at": utc_iso(), "project": root_id(root), "rule": key, "turns": result["turns"],
            "tokens": result["tokens"], "usd": round(result["usd"], 4), "minutes": minutes, "files": 1, "status": status})
        if cancelled:  # the person took the task back while it ran: nothing of the run stays
            with self.locked(root):
                remove_worktree(self.home, root, slug, "-D")
            return
        if reset is not None:
            with self.locked(root):
                move_task(root, slug, item.get("from_column") or "ready")
            update_item(self.home, key, state="waiting", until=reset, reason="the plan's usage limit: waiting for its reset")
            self.refresh(root)
            return
        sha = commit_worktree(wt, f"agent: {item.get('title') or slug} ({slug}, run {run})")
        outcome = parse_report(result["text"])
        if status != "done":  # an unfinished run is only ever reviewed (or blocked, when it said so)
            why = result["error"] or ("stopped at its limit" if status == "limit" else f"exit code {code}")
            outcome["summary"] = (outcome["summary"] + "\n\n" if outcome["summary"] else "") + f"The run did not finish: {why}."
            if outcome["kind"] != "blocked":
                outcome.update(kind="review", followups=[])
                outcome.pop("meeting", None)
        files = diff_files(root, base, branch)
        with self.locked(root):
            fields = apply_outcome(self.home, root, slug, item.get("title") or slug, run, outcome)
            if not files:  # no file changed: no worktree or branch stays behind for the person to clean up
                remove_worktree(self.home, root, slug, "-D")
                fields.update(base=None, cleaned=True)
        summary = outcome["summary"]
        update_item(self.home, key, summary=summary, questions=outcome["questions"], files=files, status=status,
                    commit=sha, error=None if status == "done" else summary.rsplit("\n", 1)[-1], **fields)
        self.refresh(root)


# ── route helpers ───────────────────────────────────────────────────────────────────────────────

def private(ctx) -> None:
    if ctx.screen:
        raise DataError(403, "not on a shared screen")


def project_root(ctx) -> Path:
    if ctx.root is None:
        raise DataError(404, "no project here: the agent works on project tasks; open the app in the project")
    return ctx.root


def bridge(app, ctx, command: str, root: Path | None = None) -> str:
    """A pending request in requests.jsonl for the live session of `root` (default: the window's project)."""
    rid = "r-" + secrets.token_hex(6)
    root = root or ctx.root
    server_module().append_request(app.home, {"id": rid, "at": utc_iso(), "command": command, "context": ctx.id,
                                              "project": str(root) if root else None, "status": "pending"})
    return rid


def thread_append(app, tid: str, row: dict) -> None:
    flowie = app.data.flowie_root()
    if not flowie.is_dir():
        raise DataError(409, "no flowie on this machine: threads are kept there (/neuroflow:flowie)")
    path = threads_dir(app.home) / f"{tid}.jsonl"
    append_jsonl(path, row)
    if "flowie" in app.engine.repos:
        try:
            app.engine.record("flowie", [path.relative_to(flowie).as_posix()], f"app: thread {tid}", None)
        except Exception:  # noqa: BLE001 - the thread is written; the sync catches up
            pass


# ── the object a question is about (Claude on any object) ───────────────────────────────────────

ASK_KINDS = ("task", "stop", "page", "figure", "run", "decision", "person", "item", "finding")
ASK_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:@+#=/ -]{0,199}$")
ASK_LEVEL_RE = re.compile(r"^(project|flowie|hive:[A-Za-z0-9][A-Za-z0-9._-]{0,99}|repo:[A-Za-z0-9][A-Za-z0-9._/-]{0,199})$")
ASK_PROJECT_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")
ASK_TITLE_MAX = 300
# an absolute or home path anywhere in a title: /a/b, ~/x, C:\x, C:/x, \\server
ABS_PATH_RE = re.compile(r"(^|[\s\"'(=,;])(~[/\\]|/[^/\s]+/|[A-Za-z]:[/\\])|\\\\")


def ask_object(value) -> dict:
    """`context.object`, checked: `{kind, id, title, level?, project?}` with a known kind, bounded one-line strings and
    no file path (no absolute or home path, no `..` step, no backslash). Unknown keys are dropped; 400 otherwise."""
    if not isinstance(value, dict):
        raise DataError(400, "context.object must be {kind, id, title, level?, project?}")
    kind = value.get("kind")
    if kind not in ASK_KINDS:
        raise DataError(400, "context.object.kind is one of " + ", ".join(ASK_KINDS))
    oid = value.get("id")
    if (not isinstance(oid, str) or not ASK_ID_RE.match(oid) or re.match(r"^[A-Za-z]:", oid)
            or ".." in re.split(r"[/:]", oid)):
        raise DataError(400, "context.object.id must be an id of 1-200 characters, never a file path")
    title = value.get("title")
    if (not isinstance(title, str) or not title.strip() or len(title) > ASK_TITLE_MAX
            or any(ord(ch) < 32 or ord(ch) == 127 for ch in title) or ABS_PATH_RE.search(title)):
        raise DataError(400, f"context.object.title must be one line of 1-{ASK_TITLE_MAX} characters, no file path")
    out = {"kind": kind, "id": oid, "title": title.strip()}
    level = value.get("level")
    if level is not None:
        if not isinstance(level, str) or not ASK_LEVEL_RE.match(level) or ".." in level.split("/"):
            raise DataError(400, "context.object.level must be project, flowie, hive:{name} or repo:{host/owner/repo}")
        out["level"] = level
    project = value.get("project")
    if project is not None:
        if not isinstance(project, str) or not ASK_PROJECT_RE.match(project) or project.strip(".") == "":
            raise DataError(400, "context.object.project must be a project's card id, never a path")
        out["project"] = project
    return out


def checked_context(context):
    """An ask's `context` with its `object` checked (ask_object); any other context passes as before."""
    if isinstance(context, dict) and "object" in context:
        return {**context, "object": ask_object(context["object"])}
    return context


def object_line(context) -> str:
    """The line a prompt gets for the object the person asked about ('' without one)."""
    obj = context.get("object") if isinstance(context, dict) else None
    if not isinstance(obj, dict):
        return ""
    where = ", ".join(f"{key} {obj[key]}" for key in ("level", "project") if obj.get(key))
    return (f"The person asks about this {obj['kind']} in the app: {json.dumps(obj['title'], ensure_ascii=False)} "
            f"(id {json.dumps(obj['id'], ensure_ascii=False)}{', ' + where if where else ''}). Look it up before "
            "answering.")


def context_text(context) -> str | None:
    if isinstance(context, dict) and context:
        return json.dumps(context, ensure_ascii=False)[:4000]
    if isinstance(context, str) and context.strip():
        return context.strip()[:4000]
    return None


def start_job(app, ctx, prompt: str, on_done: Callable[[object], None] | None = None, thread: str | None = None,
              jid: str | None = None, max_turns: int = 4, resume: str | None = None) -> dict:
    """A read-only background claude -p run whose lines stream on /api/jobs/{id}/stream; `resume` continues the
    Claude session of an earlier run of the same thread."""
    server = server_module()
    jid = jid or "j-" + secrets.token_hex(6)
    job = server.Job(jid, thread)
    app.jobs[jid] = job
    claude = app.claude or shutil.which("claude") or "claude"
    argv = [claude, "-p", prompt, "--output-format", "stream-json", "--verbose", "--max-turns", str(max_turns),
            "--allowedTools", *READ_ONLY, "--disallowedTools", *NO_TOOLS_DENIED]
    if resume and SESSION_ID_RE.match(resume):
        argv += ["--resume", resume]
    cwd = ctx.root or (app.data.flowie_root() if app.data.flowie_root().is_dir() else app.home)

    def work() -> None:
        app.hub.publish({"type": "job", "job": jid, "state": "running", "thread": thread})
        try:
            code = app.runner(argv, Path(cwd), job.add, job.stop)
        except Exception as exc:  # noqa: BLE001
            job.add(json.dumps({"type": "error", "error": str(exc)}))
            code = 1
        job.finish(code)
        if on_done is not None:
            try:
                on_done(job)
            except Exception:  # noqa: BLE001
                pass
        app.hub.publish({"type": "job", "job": jid, "state": "done", "code": code, "thread": thread})

    threading.Thread(target=work, name=f"nf-app-{jid}", daemon=True).start()
    return {"job": jid, "stream": f"/api/jobs/{jid}/stream", "thread": thread}


# ── routes: threads, the live session, fix this ─────────────────────────────────────────────────

def get_threads(app, ctx, query, body) -> dict:
    private(ctx)
    return {"threads": list_threads(app.home)}


def get_thread(app, ctx, query, body) -> dict:
    private(ctx)
    tid = (query.get("id") or [""])[0]
    if not THREAD_RE.match(tid):
        raise DataError(400, "id must be a thread id (a-z, 0-9, -)")
    rows = thread_rows(app.home, tid)
    if not rows:
        raise DataError(404, "no such thread")
    return {"id": tid, "rows": [public_row(r) for r in rows]}


def ask_session(app, ctx, prompt: str, context, thread: str | None, kind: str = "ask") -> dict:
    tid = thread or new_thread_id()
    rid = bridge(app, ctx, f"/neuroflow:app --ask {tid}")
    thread_append(app, tid, {"at": utc_iso(), "role": "user", "prompt": prompt, "context": context, "via": "session",
                             "kind": kind, "request": rid})
    return {"thread": tid, "request": rid, "queued": True}


def post_session(app, ctx, query, body) -> dict:
    private(ctx)
    prompt = one_line(body.get("prompt"), "prompt", MAX_PROMPT)
    thread = body.get("thread")
    if thread is not None and (not isinstance(thread, str) or not THREAD_RE.match(thread)):
        raise DataError(400, "thread must be a thread id (a-z, 0-9, -)")
    # the object stays in the context, where the session reads it (commands/app.md → The AI area); the thread keeps
    # the question as typed
    return ask_session(app, ctx, prompt, context_text(checked_context(body.get("context"))), thread)


def post_fix(app, ctx, query, body) -> dict:
    private(ctx)
    kind = body.get("kind")
    if kind not in ("finding", "conflict", "attention", "sync", "glia"):
        raise DataError(400, "kind is finding, conflict, attention, sync or glia")
    text = one_line(body.get("text"), "text", 2000)
    files = body.get("files") or []
    if not isinstance(files, list) or len(files) > 50 or any(not isinstance(f, str) or len(f) > 300 for f in files):
        raise DataError(400, "files must list at most 50 paths")
    level = body.get("level") if isinstance(body.get("level"), str) else None
    lines = [f"Fix this ({kind}{', ' + level if level else ''}): {text}"]
    if files:
        lines.append("Files: " + ", ".join(files))
    lines.append("Find the cause, fix it the way neuroflow's rules say, and tell me what you changed. Anything that "
                 "leaves this machine (a push, an upload) waits for my yes.")
    return ask_session(app, ctx, "\n".join(lines), json.dumps({"kind": kind, "level": level, "files": files}), None, "fix")


# ── routes: triage suggestions and health drafts ────────────────────────────────────────────────

def triage_path(home: Path) -> Path:
    return ai_dir(home) / "triage.json"


def parse_triage(text: str, ids: set[str]) -> list[dict]:
    out = []
    match = re.search(r"\[.*\]", text or "", re.S)
    try:
        data = json.loads(match.group(0)) if match else []
    except ValueError:
        data = []
    for row in data if isinstance(data, list) else []:
        if not isinstance(row, dict) or row.get("id") not in ids or row.get("action") not in TRIAGE_ACTIONS:
            continue
        out.append({"id": row["id"], "action": row["action"], "why": " ".join(str(row.get("why") or "").split())[:300]})
    return out


def post_triage(app, ctx, query, body) -> dict:
    private(ctx)
    items = body.get("items")
    if not isinstance(items, list) or not items or len(items) > 100:
        raise DataError(400, "items must list 1-100 inbox items")
    clean = []
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not isinstance(item.get("title"), str):
            raise DataError(400, "each item needs an id and a title")
        clean.append({k: str(item[k])[:300] for k in ("id", "kind", "title", "detail", "due", "level") if item.get(k)})
    ids = {i["id"] for i in clean}
    prompt = ("Suggest how to triage this inbox. For each item choose one action: now (start it today), snooze (not "
              "today), done (nothing left to do), board (it is a task: plan it on a board), agent (Claude can do it "
              "alone as a project task). Answer with only a JSON array of {\"id\", \"action\", \"why\"}, `why` one short "
              "line. Today is " + today_iso() + ".\n\nItems:\n" + json.dumps(clean, ensure_ascii=False))

    def done(job) -> None:
        rows = parse_triage(job.result or "", ids)
        app_data.write_json_atomic(triage_path(app.home), {"at": utc_iso(), "job": job.id, "suggestions": rows})

    jid = "j-" + secrets.token_hex(6)
    app_data.write_json_atomic(triage_path(app.home), {**(app_data.read_json(triage_path(app.home), {}) or {}), "running": jid})
    return start_job(app, ctx, prompt, done, jid=jid)


def get_triage(app, ctx, query, body) -> dict:
    private(ctx)
    data = app_data.read_json(triage_path(app.home), {}) or {}
    running = data.get("running")
    job = app.jobs.get(running) if isinstance(running, str) else None
    return {"at": data.get("at"), "suggestions": data.get("suggestions") or [],
            "running": running if job is not None and not job.done else None}


def post_health_draft(app, ctx, query, body) -> dict:
    private(ctx)
    root = project_root(ctx)
    view = app.data.project_view(ctx)
    board = script("tasks").board("project", root / ".neuroflow", app.home)
    counts: dict[str, int] = {}
    for card in board["cards"]:
        counts[card["column"]] = counts.get(card["column"], 0) + 1
    facts = {"project": view.get("name"), "phase": view.get("phase"), "deadlines": view.get("deadlines", [])[:5],
             "needs_attention": [a.get("text") for a in view.get("needs_attention", [])][:10],
             "recent_sessions": [f"{s.get('date')} {s.get('text')}" for s in view.get("sessions", [])][:8],
             "tasks_by_column": counts}
    prompt = ("Draft a short health update for this research project, for the team: first line `Status: on track`, "
              "`Status: at risk` or `Status: blocked`, then at most four lines on progress, what is next and what "
              "blocks it. Use only these facts; say what you do not know. No names of participants.\n\n"
              + json.dumps(facts, ensure_ascii=False, default=str))
    tid = new_thread_id()
    thread_append(app, tid, {"at": utc_iso(), "role": "user", "prompt": "Draft a health update for " + str(view.get("name")),
                             "kind": "health", "via": "background"})

    def done(job) -> None:
        thread_append(app, tid, {"at": utc_iso(), "role": "assistant", "text": job.result, "job": job.id,
                                 "code": job.code, "kind": "health", "via": "background"})

    return start_job(app, ctx, prompt, done, thread=tid)


# ── routes: the agent ───────────────────────────────────────────────────────────────────────────

def live_keys(app) -> set[str]:
    """The queue keys running now: this process's runs, and the run of a machine worker that holds its lock."""
    runner = _agents.get(id(app))
    keys = set(runner.running) if runner is not None and runner.app is app else set()
    worker = worker_state(app.home)
    if worker and worker.get("key"):
        keys.add(str(worker["key"]))
    return keys


def queue_and_live(app) -> tuple[dict, set[str]]:
    """The queue and the keys running now, read as one moment: under the runner's lock and the queue lock, in the
    order pump() takes them. Read apart, a run that ends between the two reads looked like one the app left behind."""
    runner = _agents.get(id(app))
    held = runner.lock if runner is not None and runner.app is app else contextlib.nullcontext()
    with held, _queue_lock:
        return load_queue(app.home), live_keys(app)


def shown_state(item: dict, live: set[str]) -> dict:
    """A run the last server left behind reads as waiting (read only: a GET writes nothing)."""
    if item.get("state") == "running" and item.get("mode") == "background" and item.get("key") not in live:
        return {"state": "waiting", "reason": "the app stopped during the run: retry it"}
    return {}


def budget_view(app, queue: dict) -> dict:
    left = budget_left(app.home, queue, app.clock())
    return {"spent_today": spent_today(app.home, app.clock()), "budget_today": queue["agent_budget_usd_day"],
            "held": "budget" if left is not None and left <= 0 else None}


def get_agent(app, ctx, query, body) -> dict:
    """The queue: this window's project, `?project=` one registered project, `?all=1` every project on this machine."""
    private(ctx)
    queue, live = queue_and_live(app)
    every = (query.get("all") or ["0"])[0] in ("1", "true")
    root = None if every else (target_root(app, ctx, query_project(query)) if query_project(query) else ctx.root)
    base = {"parallel": queue["parallel"], "all": every, **budget_view(app, queue)}
    if root is None and not every:
        return {"project": False, **base, "items": []}
    known, names = registered(app.home), {}
    rid = root_id(root) if root is not None else None
    items = []
    for item in queue["items"]:
        if rid is not None and not str(item.get("key", "")).startswith(rid + ":"):
            continue
        view = item_view(app.home, item, known, names)
        view.update(shown_state(item, live))
        items.append(view)
    out = {"project": root is not None or ctx.root is not None, **base, "items": items}
    if root is not None:
        out["live_session"] = session_fresh(app.home, root, app.clock())
    return out


def assign(app, ctx, query, body) -> dict:
    private(ctx)
    return assign_to(app, ctx, target_root(app, ctx, body.get("project")), body)


def assign_to(app, ctx, root: Path, body: dict, extra: dict | None = None) -> dict:
    """Gives a task to the agent in `root`: through tasks.py, then into the machine's queue (or the bridge). `extra`
    adds fields to the queue item (`via: machine` for a task another machine gave, which only the worker runs)."""
    tk = script("tasks")
    given = {k: body[k] for k in ("mode", "tools", "limits", "data") if k in body}
    block = task_call(tk.agent_block, given)
    ok, why = gate(root, block["data"])
    if not ok:
        raise DataError(409, why, "ai-processing")
    runner = agents(app)
    if body.get("slug") is not None:
        earlier = find_item(load_queue(app.home), item_key(root, checked_slug(body.get("slug"))))
        if earlier is not None and earlier.get("state") in OPEN_STATES:
            raise DataError(409, f"{earlier['slug']} is the agent's already ({earlier.get('state')})", "queued")
    with runner.locked(root):
        if body.get("slug") is not None:
            slug = checked_slug(body.get("slug"))
            path, _ = read_task(root, slug)
            from_column = path.parent.name if path.parent.name not in ("active", "review", "done", "archive") else "ready"
            notes = body.get("notes")
            change = task_call(tk.edit, "project", tasks_root(root), slug, {"owner": tk.AGENT, "agent": block}, today_iso(),
                               None, commit=False)
            if isinstance(notes, str) and notes.strip():
                append_notes(root, slug, notes.strip()[:MAX_PROMPT])
            title = tk.frontmatter(read_task(root, slug)[1]).get("title") or slug
        else:
            title = one_line(body.get("title"), "title", 200)
            notes = body.get("notes") if isinstance(body.get("notes"), str) else ""
            fields = {"title": title, "owner": tk.AGENT, "agent": block}
            for key in ("due", "tags", "phase"):
                if body.get(key):
                    fields[key] = body[key]
            change = task_call(tk.add, "project", tasks_root(root), fields, today_iso(), body.get("column") or "inbox",
                               notes[:MAX_PROMPT], commit=False)
            slug, from_column = change.slug, change.column
    runner.refresh(root)
    key = item_key(root, slug)
    with _queue_lock:
        queue = load_queue(app.home)
        item = find_item(queue, key)
        if item is not None and item.get("state") in OPEN_STATES:
            raise DataError(409, f"{slug} is the agent's already ({item.get('state')})", "queued")
        if item is not None:
            queue["items"].remove(item)
        item = {"key": key, "root": str(root), "slug": slug, "title": title, "mode": block["mode"], "run": 1,
                "state": "queued", "from_column": from_column, "branch": f"agent/{slug}", "created": utc_iso(),
                "updated": utc_iso(), "limits": block["limits"], **(extra or {})}
        if block["mode"] == "session":
            item.update(state="sent", request=bridge(app, ctx, f"/neuroflow:tasks --agent {slug}", root))
        queue["items"].append(item)
        save_queue(app.home, queue)
    runner.pump()
    app.hub.publish({"type": "job", "job": None, "state": "queued", "agent": slug, "agent_state": item["state"]})
    return {"slug": slug, "key": key, "state": item["state"], "mode": block["mode"], "request": item.get("request"),
            "sync": "local", "needs_push": False}


def agent_item(app, ctx, body) -> tuple[Path, dict]:
    """The queue item a call names: `slug` in the window's project, or in `project` (a registered card id)."""
    root = target_root(app, ctx, body.get("project"))
    slug = checked_slug(body.get("slug"))
    item = find_item(load_queue(app.home), item_key(root, slug))
    if item is None:
        raise DataError(404, f"{slug} is not in the agent's queue here")
    return root, item


def unassign(root: Path, slug: str, to: str) -> None:
    tk = script("tasks")
    try:
        _, text = read_task(root, slug)
    except DataError:
        return
    if tk.frontmatter(text).get("owner") == tk.AGENT:
        task_call(tk.edit, "project", tasks_root(root), slug, {"owner": None}, today_iso(), None, commit=False)
    move_task(root, slug, to)


def merge_branch(root: Path, branch: str, target: str, message: str) -> str:
    """Merge `branch` into the checked-out branch without touching the person's other changes: the merge commit is
    built from trees (git merge-tree), then the working tree and index move from HEAD to it with a two-way read-tree,
    which keeps every staged or unstaged change to a file the merge does not touch (the board's own moves are staged
    in the project). Anything in the way, or a conflict, changes nothing."""
    def refuse(why: str) -> DataError:
        return DataError(409, f"the merge into {target} did not go through, so nothing changed: {why} — merge it by hand "
                              f"with git merge {branch}", "merge")

    old = git(root, "rev-parse", "HEAD").stdout.strip()
    tree = git(root, "merge-tree", "--write-tree", "HEAD", branch)
    if tree.returncode == 1:
        raise refuse("the branch conflicts with your branch")
    if tree.returncode != 0:  # a git older than 2.38: the plain merge, which needs a clean index
        merged = git(root, "-c", "commit.gpgsign=false", "merge", "--no-ff", "--no-edit", "-m", message, branch)
        if merged.returncode != 0:
            git(root, "merge", "--abort")
            raise refuse((merged.stdout + merged.stderr).strip()[-200:])
        return git(root, "rev-parse", "HEAD").stdout.strip()
    made = git(root, "-c", "commit.gpgsign=false", "commit-tree", tree.stdout.split()[0], "-p", old, "-p", branch, "-m", message)
    if made.returncode != 0:
        raise refuse(made.stderr.strip()[-200:] or "git could not write the merge commit")
    commit = made.stdout.strip()
    moved = git(root, "read-tree", "-m", "-u", old, commit)
    if moved.returncode != 0:
        raise refuse("you changed a file the agent changed too: commit or undo that change first "
                     f"({moved.stderr.strip()[-160:]})")
    git(root, "update-ref", "-m", f"agent: merge {branch}", "HEAD", commit, old)
    return commit


def accept(app, ctx, query, body) -> dict:
    private(ctx)
    root, item = agent_item(app, ctx, body)
    if item.get("state") != "review":
        raise DataError(409, f"{item['slug']} is not waiting for review", "state")
    runner = agents(app)
    branch = f"agent/{item['slug']}"
    with runner.locked(root):
        if git(root, "rev-parse", "--verify", "--quiet", f"refs/heads/{branch}").returncode != 0:
            if not item.get("cleaned"):
                raise DataError(409, f"the branch {branch} is gone", "no-branch")
            move_task(root, item["slug"], "done")  # the run changed no file: its branch went with it, nothing to merge
            update_item(app.home, item["key"], state="accepted", merged_into=None)
            runner.refresh(root)
            return {"slug": item["slug"], "state": "accepted", "merged_into": None, "sync": "local", "needs_push": False}
        target = git(root, "symbolic-ref", "--short", "HEAD").stdout.strip()
        if not target:
            raise DataError(409, "your checkout is on no branch: check one out, then accept", "detached")
        merge_branch(root, branch, target, f"agent: merge {branch} ({item.get('title') or item['slug']})")
        remove_worktree(app.home, root, item["slug"], "-d")
        move_task(root, item["slug"], "done")
    update_item(app.home, item["key"], state="accepted", merged_into=target)
    runner.refresh(root)
    return {"slug": item["slug"], "state": "accepted", "merged_into": target, "sync": "local", "needs_push": False}


def changes(app, ctx, query, body) -> dict:
    private(ctx)
    root, item = agent_item(app, ctx, body)
    if item.get("state") not in ("review", "blocked"):
        raise DataError(409, f"{item['slug']} is not waiting for review", "state")
    comments = one_line(body.get("comments"), "comments", MAX_COMMENTS)
    runner = agents(app)
    with runner.locked(root):
        append_notes(root, item["slug"], f"## Changes asked — {today_iso()}\n\n{comments}")
    run = int(item.get("run") or 1) + 1
    if item.get("mode") == "session":
        update_item(app.home, item["key"], state="sent", run=run, comments=comments, reason=None,
                    request=bridge(app, ctx, f"/neuroflow:tasks --agent {item['slug']}", root))
    else:
        update_item(app.home, item["key"], state="queued", run=run, comments=comments, reason=None)
    runner.refresh(root)
    runner.pump()
    return {"slug": item["slug"], "state": "queued" if item.get("mode") != "session" else "sent", "run": run}


def reject(app, ctx, query, body) -> dict:
    private(ctx)
    root, item = agent_item(app, ctx, body)
    if item.get("state") not in ("review", "waiting", "blocked"):
        raise DataError(409, f"{item['slug']} is not waiting for review", "state")
    runner = agents(app)
    with runner.locked(root):
        remove_worktree(app.home, root, item["slug"], "-D")
        unassign(root, item["slug"], item.get("from_column") or "ready")
    update_item(app.home, item["key"], state="rejected")
    runner.refresh(root)
    return {"slug": item["slug"], "state": "rejected"}


def cancel(app, ctx, query, body) -> dict:
    private(ctx)
    root, item = agent_item(app, ctx, body)
    if item.get("state") not in ("queued", "running", "waiting", "sent", "blocked"):
        raise DataError(409, f"{item['slug']} is not waiting or running", "state")
    runner = agents(app)
    update_item(app.home, item["key"], state="cancelled")
    job = app.jobs.get(item.get("job") or "")
    running = job is not None and not job.done and item.get("state") == "running"
    if running:
        job.stop.set()  # the run's thread removes its worktree when it ends
    with runner.locked(root):
        if not running:
            remove_worktree(app.home, root, item["slug"], "-D")
        unassign(root, item["slug"], item.get("from_column") or "ready")
    runner.refresh(root)
    return {"slug": item["slug"], "state": "cancelled"}


def retry(app, ctx, query, body) -> dict:
    """A waiting task waits again; a blocked one runs again (a new run, after the person removed the block)."""
    private(ctx)
    root, item = agent_item(app, ctx, body)
    runner = agents(app)  # a run a stopped server left behind shows as waiting from here on
    item = find_item(load_queue(app.home), item["key"]) or item
    if item.get("state") not in ("waiting", "queued", "blocked"):
        raise DataError(409, f"{item['slug']} is not waiting", "state")
    if item.get("state") == "blocked":
        run = int(item.get("run") or 1) + 1
        if item.get("mode") == "session":
            update_item(app.home, item["key"], state="sent", run=run, reason=None,
                        request=bridge(app, ctx, f"/neuroflow:tasks --agent {item['slug']}", root))
            return {"slug": item["slug"], "state": "sent", "run": run}
        update_item(app.home, item["key"], state="queued", run=run, until=None, reason=None)
    else:
        update_item(app.home, item["key"], state="queued", until=None, reason=None)
    runner.pump()
    return {"slug": item["slug"], "state": "queued"}


def settings(app, ctx, query, body) -> dict:
    """The machine's agent settings: `parallel` (1-3 runs at a time) and `agent_budget_usd_day` (USD a day for every
    background run on this machine; null or 0: none)."""
    private(ctx)
    if "parallel" not in body and "agent_budget_usd_day" not in body:
        raise DataError(400, "send parallel or agent_budget_usd_day")
    parallel = body.get("parallel")
    if "parallel" in body and (isinstance(parallel, bool) or not isinstance(parallel, int) or not 1 <= parallel <= MAX_PARALLEL):
        raise DataError(400, f"parallel is 1-{MAX_PARALLEL}")
    budget = body.get("agent_budget_usd_day")
    if "agent_budget_usd_day" in body and budget is not None and (
            isinstance(budget, bool) or not isinstance(budget, (int, float)) or not 0 <= budget <= MAX_BUDGET):
        raise DataError(400, f"agent_budget_usd_day is 0-{MAX_BUDGET:g} USD, or null for none")
    with _queue_lock:
        queue = load_queue(app.home)
        if "parallel" in body:
            queue["parallel"] = parallel
        if "agent_budget_usd_day" in body:
            queue["agent_budget_usd_day"] = round(float(budget), 2) if budget else None
        save_queue(app.home, queue)
    agents(app).pump()
    return {"parallel": queue["parallel"], "agent_budget_usd_day": queue["agent_budget_usd_day"]}


def get_diff(app, ctx, query, body) -> dict:
    private(ctx)
    root, item = agent_item(app, ctx, {"slug": (query.get("slug") or [""])[0], "project": query_project(query)})
    base, branch = str(item.get("base") or ""), f"agent/{item['slug']}"
    if not base or git(root, "rev-parse", "--verify", "--quiet", f"refs/heads/{branch}").returncode != 0:
        return {"slug": item["slug"], "branch": branch, "files": [], "patch": "", "truncated": False}
    patch = git(root, "diff", base, branch).stdout
    return {"slug": item["slug"], "branch": branch, "base": base[:12], "files": diff_files(root, base, branch),
            "patch": patch[:PATCH_MAX], "truncated": len(patch) > PATCH_MAX}


def get_log(app, ctx, query, body) -> dict:
    private(ctx)
    root, item = agent_item(app, ctx, {"slug": (query.get("slug") or [""])[0], "project": query_project(query)})
    job = app.jobs.get(item.get("job") or "")
    rows = list(job.lines) if job is not None else read_jsonl(ai_dir(app.home) / "logs" / f"{root_id(root)}-{item['slug']}.jsonl")
    return {"slug": item["slug"], "job": item.get("job"), "running": job is not None and not job.done, "lines": rows[-500:]}


# ── routes: the command centre ──────────────────────────────────────────────────────────────────

def get_sessions(app, ctx, query, body) -> list:
    """The live Claude Code sessions on this machine (the mod's heartbeats under 30 s old), one per project:
    `[{project, root_key, at}]`, never a folder."""
    private(ctx)
    return live_sessions(app.home, app.clock())


def checked_object(value) -> dict | None:
    """The object a task or a question is about (`{kind, id, level?, project?, title}`, the app's `data-ask`), checked:
    a known kind, short one-line strings. None when there is none."""
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) - {"kind", "id", "level", "project", "title"}:
        raise DataError(400, "object is {kind, id, level?, project?, title}")
    if value.get("kind") not in OBJECT_KINDS:
        raise DataError(400, f"object kind is one of {', '.join(OBJECT_KINDS)}")
    out = {"kind": value["kind"]}
    for name, limit, need in (("id", 200, True), ("title", 200, True), ("level", 120, False), ("project", 120, False)):
        given = value.get(name)
        if given is None and not need:
            continue
        if not isinstance(given, str) or not given.strip() or len(given) > limit or any(ord(ch) < 32 for ch in given):
            raise DataError(400, f"object {name} must be one line of 1-{limit} characters")
        out[name] = given.strip()
    return out


def object_note(obj: dict) -> str:
    """The note line a given task gets for the object it is about (F3's object_line words a prompt instead)."""
    where = " · ".join(p for p in (obj.get("level"), obj.get("project")) if p)
    return f"About: {obj['kind']} “{obj['title']}” ({obj['id']}{', ' + where if where else ''})"



# ── board runs: Claude changes one task on its own board (flowie or hive) ───────────────────────

BOARD_SECTIONS = (
    "End your answer with exactly these sections, in this order:",
    "## Summary",
    "(what you did or why you could not, in a few lines, in the person's language)",
    "## Board actions",
    "(one line per change, in the order the app applies them; `- none` when nothing changes)",
    "- move <column>       (one of the board's columns)",
    "- archive",
    "- set <field>=<value> (field one of " + ", ".join(BOARD_FIELDS) + ")",
    "- unset <field>",
    "- note <one line added to the task's notes>",
    "- add <title>         (a new task on the same board: to split the task into subtasks)",
)
BOARD_SECTION_RE = re.compile(r"(?im)^#{1,6}[ \t]*(summary|board actions)[ \t]*:?[ \t]*$")
COLUMN_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,40}$")


def board_object(obj: dict | None) -> bool:
    """Whether a give about `obj` is a board run: a task on the flowie or a hive board (never a project's)."""
    return bool(obj) and obj.get("kind") == "task" and bool(BOARD_LEVEL_RE.match(str(obj.get("level") or ""))) \
        and bool(SLUG_RE.match(str(obj.get("id") or "")))


def _board_sections(text: str) -> dict[str, str]:
    text = (text or "").replace("\r\n", "\n")
    marks = list(BOARD_SECTION_RE.finditer(text))
    out = {"head": (text[:marks[0].start()] if marks else text).strip()}
    for i, m in enumerate(marks):
        end = marks[i + 1].start() if i + 1 < len(marks) else len(text)
        out.setdefault(m.group(1).lower(), text[m.end():end].strip())
    return out


def _action_lines(section: str):
    """`(op, rest)` for each line of an actions section: the bullet, backticks and `none` lines gone."""
    for raw in section.splitlines():
        line = re.sub(r"^\s*(?:[-*]|\d+[.)])\s+", "", raw).strip().strip("`").strip()
        if not line or line.strip("().").lower() in NONE_WORDS:
            continue
        op, _, rest = line.partition(" ")
        yield op.lower(), " ".join(rest.split())


def _task_op(op: str, rest: str) -> dict | None:
    """A change to the one task a request is about (`move`, `archive`, `set`, `unset`, `note`), checked; None for
    anything else."""
    target = rest[3:].strip() if rest.lower().startswith("to ") else rest
    if op == "archive" and not rest:
        return {"op": "move", "value": "archive"}
    if op == "move" and COLUMN_RE.match(target):
        return {"op": "move", "value": target}
    if op == "set" and "=" in rest:
        field, _, value = rest.partition("=")
        if field.strip() in BOARD_FIELDS and value.strip():
            return {"op": "set", "field": field.strip(), "value": value.strip().strip("\"'")[:300]}
    if op == "unset" and rest in BOARD_FIELDS and rest != "title":
        return {"op": "unset", "field": rest}
    if op == "note" and rest:
        return {"op": "note", "value": rest[:1000]}
    return None


def parse_board_actions(text: str) -> list[dict]:
    """The `## Board actions` lines of a board run's answer, checked: `{op, field?, value?}`, at most
    MAX_BOARD_ACTIONS. A line the grammar does not know is dropped (the summary still says what Claude meant)."""
    out: list[dict] = []
    for op, rest in _action_lines(_board_sections(text).get("board actions", "")):
        action = {"op": "add", "value": rest[:200]} if op == "add" and rest else _task_op(op, rest)
        if action is not None:
            out.append(action)
        if len(out) >= MAX_BOARD_ACTIONS:
            break
    return out


def board_summary(text: str) -> str:
    sections = _board_sections(text)
    return (sections.get("summary") or sections["head"])[:4000]


def change_task(app, ctx, lv, slug: str, action: dict) -> None:
    """One change to one task on its own board (`move`, `set`, `unset`, `note`), through the board's write path
    (app_server.task_write: tasks.py, the commit, the sync and its push rules)."""
    server = server_module()
    op = action.get("op")
    if op == "move":
        server.task_write(app, ctx, "move", {"level": lv.key, "slug": slug, "to": action["value"]})
    elif op in ("set", "unset"):
        value = action.get("value") if op == "set" else None
        server.task_write(app, ctx, "edit", {"level": lv.key, "slug": slug, "fields": {action["field"]: value}})
    elif op == "note":
        path = script("tasks").locate(lv.root / "tasks", slug)
        notes = notes_of(app_data.read_text(path) or "").rstrip()
        line = f"{action['value']} (Claude, {today_iso()})"
        server.task_write(app, ctx, "edit", {"level": lv.key, "slug": slug,
                                             "notes": (notes + "\n\n" if notes else "") + line})
    else:
        raise DataError(400, f"{op!r} is not a change to a task")


def apply_board_actions(app, ctx, level: str, slug: str, actions: list[dict]) -> list[dict]:
    """Applies a board run's actions to the one task it was about, on its own board and nowhere else, through the
    board's own write path (app_server.task_write: tasks.py, the commit, the sync and its push rules). Each action
    answers `{action, ok, why?}`; one that fails does not stop the rest."""
    server = server_module()
    tk = script("tasks")
    lv = app.data.level(ctx, level)
    out = []
    for action in actions[:MAX_BOARD_ACTIONS]:
        op = action.get("op")
        words = " ".join(str(action[k]) for k in ("op", "field", "value") if action.get(k))
        try:
            if op in ("move", "set", "unset", "note"):
                change_task(app, ctx, lv, slug, action)
            elif op == "add":
                server.task_write(app, ctx, "add", {"level": level, "title": action["value"],
                                                    "notes": f"Split from {slug} by Claude, on the person's request."})
            else:
                raise DataError(400, f"{op!r} is not a board action")
            out.append({"action": words, "ok": True})
        except (DataError, tk.Finding, tk.UsageError) as exc:
            out.append({"action": words, "ok": False, "why": getattr(exc, "message", None) or str(exc)})
    return out


def board_prompt(lv, slug: str, text: str, instruction: str) -> str:
    tk = script("tasks")
    where = "the person's flowie (their own board)" if lv.kind == "flowie" else f"the team hive {lv.name!r}"
    return "\n".join([
        "You are Claude in the neuroflow app. The person pressed the Claude button on one task and asked you to do "
        "something with it.",
        f"The task {slug!r} is on {where}. Its file:",
        "```",
        (text or "").strip()[:8000],
        "```",
        "The board's columns: " + ", ".join(tk.columns_of(lv.root / "tasks")) + ".",
        "",
        "The person's request:",
        instruction.strip()[:MAX_PROMPT],
        "",
        "Rules:",
        "- You never write any file. The app applies the board actions you list, to this task on this board only.",
        "- Ask for only what the person asked for. When the request needs work outside the board (code, data, a "
        "draft), say so in the summary: they give that to Claude as a project task.",
        "",
        *BOARD_SECTIONS,
    ])


def board_run(app, ctx, obj: dict, instruction: str) -> dict:
    """A request about a task on the flowie or a hive board: a short read-only run (no worktree, no project task, no
    queue item) whose `## Board actions` the app applies to that task on its own board. The request and the answer,
    with what was applied, are kept as a thread."""
    instruction = " ".join(str(instruction or "").split())
    if not instruction or len(instruction) > MAX_PROMPT:
        raise DataError(400, f"say what Claude should do with the task (1-{MAX_PROMPT} characters)")
    lv = app.data.level(ctx, obj["level"])
    slug = obj["id"]
    tk = script("tasks")
    try:
        path = tk.locate(lv.root / "tasks", slug)
    except tk.Finding as exc:
        raise DataError(404, f"no task {slug} on {lv.name}: {exc}") from exc
    prompt = board_prompt(lv, slug, app_data.read_text(path) or "", instruction)
    jid = "j-" + secrets.token_hex(6)
    tid = new_thread_id() if app.data.flowie_root().is_dir() else None
    if tid:
        thread_append(app, tid, {"at": utc_iso(), "role": "user", "prompt": instruction, "job": jid, "kind": "board",
                                 "context": {"view": "board", "object": obj}})

    def done(job) -> None:
        text = str(job.result or "")
        actions = parse_board_actions(text) if job.code == 0 else []
        applied = apply_board_actions(app, ctx, obj["level"], slug, actions) if actions else []
        lines = [board_summary(text) or ("The run did not finish." if job.code else "No answer text.")]
        if applied:
            lines += ["", "On the board:", *[f"- {a['action']}: " + ("done" if a["ok"] else f"not done ({a['why']})")
                                             for a in applied]]
        elif job.code == 0:
            lines += ["", "Nothing changed on the board."]
        if tid:
            thread_append(app, tid, {"at": utc_iso(), "role": "assistant", "text": "\n".join(lines), "job": job.id,
                                     "code": job.code, "kind": "board", "applied": applied})
        app.hub.publish({"type": "board-run", "job": job.id, "thread": tid, "level": obj["level"], "slug": slug,
                         "applied": applied})

    started = start_job(app, ctx, prompt, done, tid, jid)
    return {**started, "route": "board", "slug": slug, "level": obj["level"], "project": None, "item": None}


def give(app, ctx, query, body) -> dict:
    """Routes a task to Claude: `to: auto` (the default) gives it to the project's live Claude Code session when its
    heartbeat is fresh (through the bridge), else to the background queue; `session` or `background` choose. A
    `title` (with `notes`) makes a new project task first, through tasks.py; `object` adds what it is about to the
    notes, except a task on the flowie or a hive board: that is a board run (board_run), which changes the task there; `tools`, `limits` and `data` (optional) set the agent block as assign does, else a task keeps the block it
    has. Answers `{route, slug, project, item}`."""
    private(ctx)
    to = body.get("to") or "auto"
    if to not in ROUTES_TO:
        raise DataError(400, f"to is one of {', '.join(ROUTES_TO)}")
    if to == "machine":  # a project on another machine: app.py machine give there, over ssh (app_area_machines.py)
        return machines_module().give_remote(app, ctx, body)
    obj = checked_object(body.get("object"))
    if board_object(obj):  # a task on the flowie or a hive board: changed there, never a project task
        return board_run(app, ctx, obj, body.get("title") or body.get("notes") or "")
    root = target_root(app, ctx, body.get("project"))
    if body.get("slug") is None and body.get("title") is None:
        raise DataError(400, "send a task's slug, or a title for a new task")
    route = to if to != "auto" else ("session" if session_fresh(app.home, root, app.clock()) else "background")
    tk = script("tasks")
    given: dict = {"mode": route}
    notes = body.get("notes") if isinstance(body.get("notes"), str) else ""
    if body.get("slug") is not None:
        slug = checked_slug(body.get("slug"))
        _, text = read_task(root, slug)
        if tk.frontmatter(text).get("owner") == tk.AGENT:  # keep what the person chose before; only the route changes
            current = tk.agent_of(text) or {}
            given.update({k: current[k] for k in ("tools", "limits", "data") if k in current})
        given["slug"] = slug
    else:
        given["title"] = body.get("title")
    given.update({k: body[k] for k in ("tools", "limits", "data") if k in body})  # what the give dialog chose
    if obj:
        notes = (notes.strip() + "\n\n" if notes.strip() else "") + object_note(obj)
    if notes.strip():
        given["notes"] = notes[:MAX_PROMPT]
    result = assign_to(app, ctx, root, given)
    known = registered(app.home)
    item = find_item(load_queue(app.home), result["key"])
    return {"route": route, "slug": result["slug"], "project": project_of(app.home, root, known),
            "item": item_view(app.home, item, known, {}) if item else None}


# ── one request: Claude answers and, when the request asks for it, acts (POST /api/ai/request) ──

MAX_ACTIONS = 10
MAX_GIVES = 2
REQUEST_TURNS = 12
ROSTER_MAX = 60
ACTIONS_RE = re.compile(r"(?im)^#{1,6}[ \t]*(?:board[ \t]+)?actions[ \t]*:?[ \t]*$")
HEADING_RE = re.compile(r"(?m)^#{1,6}[ \t]+\S")
ADD_LEVEL_RE = re.compile(r"^(project|flowie|hive(?::[A-Za-z0-9][A-Za-z0-9._-]{0,99})?)$")
OWNER_TOKEN_RE = re.compile(r"^@([A-Za-z0-9][\w.-]{0,38})$")
DUE_TOKEN_RE = re.compile(r"^due:(\d{4}-\d{2}-\d{2})$")
TASK_OPS = ("move", "set", "unset", "note")


def split_answer(text: str) -> tuple[str, str]:
    """(the answer, the lines of its `## Actions` section): the last `## Actions` (or `## Board actions`) heading
    starts the section and the next heading ends it; the answer is the text without it."""
    text = (text or "").replace("\r\n", "\n")
    marks = list(ACTIONS_RE.finditer(text))
    if not marks:
        return text.strip(), ""
    mark = marks[-1]
    after = HEADING_RE.search(text, mark.end())
    end = after.start() if after else len(text)
    rest = text[end:].strip()
    return (text[:mark.start()].rstrip() + ("\n\n" + rest if rest else "")).strip(), text[mark.end():end]


def _add_op(rest: str) -> dict | None:
    """`add [level] <title> [@owner] [due:YYYY-MM-DD]`: the level first, the owner and the due date last."""
    words = rest.split()
    out: dict = {"op": "add"}
    if words and ADD_LEVEL_RE.match(words[0]):
        out["level"] = words.pop(0)
    while words:
        owner, due = OWNER_TOKEN_RE.match(words[-1]), DUE_TOKEN_RE.match(words[-1])
        if owner and "owner" not in out:
            out["owner"] = owner.group(1)
        elif due and "due" not in out:
            out["due"] = due.group(1)
        else:
            break
        words.pop()
    title = " ".join(words).strip(" -—:")[:200]
    return {**out, "title": title} if title else None


def parse_actions(text: str) -> list[dict]:
    """The `## Actions` lines of a request's answer, checked, at most MAX_ACTIONS: the changes to the task it is
    about (`move`, `archive`, `set`, `unset`, `note`: _task_op), `add [level] <title> [@owner] [due:YYYY-MM-DD]` (a new
    task) and `give <title>` (work for Claude in the project). A line the grammar does not know is dropped."""
    out: list[dict] = []
    for op, rest in _action_lines(split_answer(text)[1]):
        if op == "add":
            action = _add_op(rest)
        elif op == "give":
            action = {"op": "give", "title": rest.strip(" -—:")[:200]} if rest.strip(" -—:") else None
        else:
            action = _task_op(op, rest)
        if action is not None:
            out.append(action)
        if len(out) >= MAX_ACTIONS:
            break
    return out


def action_words(action: dict) -> str:
    """An action as one line again, for the thread: `add hive:lab Book the room @ben due:2026-12-05`."""
    op = action["op"]
    if op == "add":
        parts = ["add", action.get("level"), action["title"], action.get("owner") and "@" + action["owner"],
                 action.get("due") and "due:" + action["due"]]
        return " ".join(p for p in parts if p)
    if op == "give":
        return f"give {action['title']}"
    return " ".join(str(action[k]) for k in ("op", "field", "value") if action.get(k))


def meeting_of(context: dict, obj: dict) -> tuple[str | None, str | None]:
    """(the meeting file, the agenda item) an object of kind `stop` names: the file from `context.meeting` (the
    meeting view's) or from a projector slide's id `{file}#{slide}`; the item when the id is an agenda stop (u12, t14,
    a20) or a live line (handle:n)."""
    mt = meetings_module()
    file = context.get("meeting") if isinstance(context.get("meeting"), str) else None
    oid, item = obj["id"], None
    if "#" in oid:
        file = file or oid.partition("#")[0]
    elif mt.STOP_RE.match(oid) or mt.EVENT_ID_RE.match(oid):
        item = oid
    if file is not None and (not app_data.FILE_RE.match(file) or file.lower() in mt.SKIP_FILES):
        file = None
    return file, item


def request_scope(app, ctx, context: dict) -> dict:
    """What a request may act on, from the object it is about: a flowie or hive task (`task`: changed on its own
    board), a project task (`project_task`: a give hands that very task over), a meeting's agenda item (`meeting`: a
    new task goes to the meeting's own board, linked to it); `default` is the board an `add` without a level goes to."""
    obj = context.get("object") if isinstance(context.get("object"), dict) else None
    levels = app.data.levels(ctx)
    scope: dict = {"object": obj, "levels": levels, "task": None, "project_task": None, "meeting": None,
                   "default": "project" if "project" in levels else None}
    if obj is None:
        return scope
    if board_object(obj):
        lv = app.data.level(ctx, obj["level"])
        tk = script("tasks")
        try:
            path = tk.locate(lv.root / "tasks", obj["id"])
        except tk.Finding as exc:
            raise DataError(404, f"no task {obj['id']} on {lv.name}: {exc}") from exc
        scope.update(task={"lv": lv, "slug": obj["id"], "text": app_data.read_text(path) or ""}, default=lv.key)
    elif obj["kind"] == "task" and obj.get("level", "project") == "project" and SLUG_RE.match(obj["id"]):
        scope["project_task"] = obj["id"]
    elif obj["kind"] == "stop" and obj.get("level"):
        lv = app.data.level(ctx, obj["level"])  # 404 for a meeting this window does not have: never another board
        file, item = meeting_of(context, obj)
        path = lv.root / "meetings" / file if file else None
        scope.update(meeting={"lv": lv, "path": path if path is not None and path.is_file() else None, "item": item},
                     default=lv.key)
    return scope


def roster_handle(lv, names: dict[str, str], owner: str) -> str:
    """The roster handle an `@owner` of a hive task means: a handle of members.md, or the one person whose name (or
    first name) it is. Without a roster the handle passes as written (tasks.py checks its form)."""
    if not names:
        return owner
    key = owner.lstrip("@").lower()
    if key in names:
        return key
    found = [h for h, name in names.items() if name.lower() == key or (name.split() or [""])[0].lower() == key]
    if len(found) == 1:
        return found[0]
    raise DataError(409, f"@{owner} is not on the roster of {lv.name} (members.md)")


def request_add(app, ctx, scope: dict, action: dict) -> str:
    """`add`: a new task in the inbox of a board this window has. From a hive meeting's agenda item it goes to that
    hive only, through the meeting's own path (app_area_meetings.task_from_item), linked to the meeting."""
    tk, mt = script("tasks"), meetings_module()
    meeting, task = scope["meeting"], scope["task"]
    level = action.get("level") or scope["default"]
    if level == "hive":  # the hive the request is about, or the window's only one
        hives = [k for k in scope["levels"] if k.startswith("hive:")]
        near = (meeting or task or {}).get("lv")
        level = near.key if near is not None and near.kind == "hive" else (hives[0] if len(hives) == 1 else None)
    if not level:
        raise DataError(409, "no board named for the new task")
    if meeting is not None and meeting["lv"].kind == "hive" and level != meeting["lv"].key:
        raise DataError(409, f"a task from this meeting goes to the board of {meeting['lv'].name}, never to {level}")
    lv = scope["levels"].get(level)
    if lv is None:
        raise DataError(404, f"no board {level} in this window")
    fields: dict = {"title": action["title"]}
    owner = action.get("owner")
    if owner:
        if owner.lower() == tk.AGENT:
            raise DataError(409, "work for Claude is a give, not an add")
        fields["owner"] = roster_handle(lv, mt.roster(lv.root), owner) if lv.kind == "hive" else owner
    if action.get("due"):
        fields["due"] = action["due"]
    if meeting is not None and meeting["path"] is not None and lv.key == meeting["lv"].key:
        # The meeting's own path picks the column: a hive meeting's inbox; elsewhere ready with an owner (#282).
        body = {"level": lv.key, "file": meeting["path"].name, "task_level": lv.key, **fields}
        if meeting["item"]:
            body["item"] = meeting["item"]
            if mt.STOP_RE.match(meeting["item"]) and meeting["item"][0] == "t":  # an outcome of a tension (Meeting.tsx)
                body["meeting_note"] = f"from the tension: {scope['object']['title']}"[:300]
        made = mt.task_from_item(app, ctx, {}, body)
        # A live meeting links it at its close, through the `task` event make_task wrote, so nobody writes the shared
        # meeting file while it runs; otherwise it is linked now.
        if not (meeting["item"] and lv.kind == "hive" and mt.live_folder(lv, meeting["path"]).is_dir()):
            mt.link_task(app, lv, meeting["path"], made["ref"])
        return f"{made['ref']} in {made.get('column')} on {lv.name}, linked to the meeting"
    column = "inbox" if "inbox" in tk.columns_of(lv.root / "tasks") else None
    notes = (f"Split from {task['slug']} by Claude, on the person's request." if task is not None and task["lv"].key == lv.key
             else "Made by Claude in the neuroflow app, on the person's request.")
    made = server_module().task_write(app, ctx, "add", {"level": lv.key, "column": column, "notes": notes, **fields})
    return f"{lv.kind}:{made['slug']} in {made.get('column')} on {lv.name}"


def request_give(app, ctx, scope: dict, action: dict, request: str) -> str:
    """`give`: work in the project for Claude, through the give path (assign_to: the live session or the background
    queue). About a project task, that very task; anything else becomes a new project task. Never a meeting task."""
    obj = scope["object"]
    notes = f"Asked in the neuroflow app: {request}"[:MAX_PROMPT]
    body: dict = {"to": "auto", "notes": notes}
    if obj is not None and obj.get("project"):
        body["project"] = obj["project"]
    if scope["project_task"]:
        body["slug"] = scope["project_task"]
    else:
        body["title"] = action["title"]
        if obj is not None:
            body["notes"] = f"{notes}\n\n{object_note(obj)}"
    result = give(app, ctx, {}, body)
    where = "to your Claude Code session" if result["route"] == "session" else "queued in the background"
    return f"project task {result['slug']}, {where}"


def apply_actions(app, ctx, scope: dict, actions: list[dict], request: str) -> list[dict]:
    """Applies a request's actions in order, each through the app's own write path; each answers
    `{action, ok, where?, why?}` and one that fails does not stop the rest."""
    tk = script("tasks")
    out, gives = [], 0
    for action in actions[:MAX_ACTIONS]:
        words = action_words(action)
        try:
            where = None
            if action["op"] in TASK_OPS:
                if scope["task"] is None:
                    raise DataError(409, "this request is not about a task on the flowie or a hive board")
                change_task(app, ctx, scope["task"]["lv"], scope["task"]["slug"], action)
            elif action["op"] == "add":
                where = request_add(app, ctx, scope, action)
            elif action["op"] == "give":
                gives += 1
                if gives > MAX_GIVES:
                    raise DataError(409, f"at most {MAX_GIVES} tasks for Claude from one request")
                where = request_give(app, ctx, scope, action, request)
            else:
                raise DataError(400, f"{action['op']!r} is not an action")
            out.append({"action": words, "ok": True, **({"where": where} if where else {})})
        except (DataError, tk.Finding, tk.UsageError) as exc:
            out.append({"action": words, "ok": False, "why": getattr(exc, "message", None) or str(exc)})
    return out


def request_prompt(app, scope: dict, prompt: str, context) -> str:
    tk, mt = script("tasks"), meetings_module()
    lines = ["You are Claude in the neuroflow app, the local cockpit beside Claude Code. The person typed this request "
             "in the app's Claude panel. Read what you need (Read, Glob, Grep); you never write a file yourself."]
    if isinstance(context, dict) and context:
        lines.append("Context from the app: " + json.dumps(context, ensure_ascii=False)[:4000])
        about = object_line(context)
        if about:
            lines.append(about)
    elif isinstance(context, str) and context.strip():
        lines.append("Context from the app: " + context.strip()[:4000])
    levels = scope["levels"]
    lines += ["", "The boards of this window (the level an `add` names): "
              + ", ".join(f"`{key}` ({lv.name})" for key, lv in levels.items()) + "."]
    for key, lv in levels.items():
        names = mt.roster(lv.root) if lv.kind == "hive" else {}
        if names:
            people = [f"@{h}" + (f" ({n})" if n != h else "") for h, n in list(names.items())[:ROSTER_MAX]]
            lines.append(f"The roster of `{key}` (members.md): " + ", ".join(people) + ".")
    task, meeting = scope["task"], scope["meeting"]
    if task is not None:
        where = "the person's flowie (their own board)" if task["lv"].kind == "flowie" else f"the team hive {task['lv'].name!r}"
        lines += ["", f"The request is about the task {task['slug']!r} on {where}. Its file:", "```",
                  task["text"].strip()[:8000], "```",
                  "Its board's columns: " + ", ".join(tk.columns_of(task["lv"].root / "tasks")) + "."]
    if scope["project_task"]:
        lines += ["", f"The request is about the project task {scope['project_task']!r}: a `give` hands this very task "
                  "to Claude, with the request in its notes."]
    if meeting is not None:
        lv = meeting["lv"]
        title = ""
        if meeting["path"] is not None:
            fm = mt.frontmatter(app_data.read_text(meeting["path"]) or "")
            title = f" {str(fm.get('title') or meeting['path'].stem)!r} ({str(fm.get('date') or '')[:10]})"
        lines += ["", f"The request comes from the meeting{title} of `{lv.key}` ({lv.name}), about its agenda item "
                  f"{json.dumps(scope['object']['title'], ensure_ascii=False)}."]
    lines += ["", "The person's request:", prompt.strip()[:MAX_PROMPT], "",
              "Answer first, in the person's language. When the request asks you to change or make something, the app "
              "does it: end your answer with a section `## Actions`, one line per action, in the order the app applies "
              "them. Leave the section out when you only answer.",
              "- add <level> <title> [@owner] [due:YYYY-MM-DD]   a new task in the inbox of a board above; @owner a "
              "roster handle",
              "- give <title>   real work in the project (code, data, a draft) for Claude: the app hands it over as a "
              "project task, to the person's Claude Code session or the background queue"]
    if task is not None:
        lines += ["- move <column>, archive, set <field>=<value>, unset <field>, note <one line>   this task, on its "
                  "own board (field one of " + ", ".join(BOARD_FIELDS) + ")",
                  "- add <level> <title> on the task's own board splits it into a new task there"]
    lines += ["", "Rules:",
              f"- Only what the person asked for, at most {MAX_ACTIONS} actions. A question gets an answer and no "
              "actions.",
              "- A task for a person is an `add` with their handle as @owner; `give` is only for work Claude does in "
              "the project."]
    if meeting is not None and meeting["lv"].kind == "hive":
        lines.append(f"- This is a team meeting: a task it asks for goes to `{meeting['lv'].key}` (an `add` with that "
                     "level and the owner's roster handle), never to a project or a flowie board. A `give` only when "
                     "the request clearly is work in the project; it is not a meeting task.")
    lines.append("- The app tells the person what it did with each line: never say a change is made yourself.")
    return "\n".join(lines)


def thread_session(home: Path, tid: str) -> str | None:
    """The Claude session of a thread's last background run, to resume it."""
    for row in reversed(thread_rows(home, tid)):
        if isinstance(row.get("session"), str) and SESSION_ID_RE.match(row["session"]):
            return row["session"]
    return None


def post_request(app, ctx, query, body) -> dict:
    """The Claude panel's one request: a read-only background run (start_job) that answers and, when the request
    asks for it, ends with `## Actions` the app applies (apply_actions): a change to the flowie or hive task it is
    about, a new task on a board of this window (from a hive meeting's agenda item: in that hive, linked to the
    meeting), or work in the project for Claude (the give path). The request, the answer and what each action did
    are kept as a thread; `thread` continues one. Answers `{job, stream, thread}`."""
    private(ctx)
    prompt = body.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > MAX_PROMPT:
        raise DataError(400, f"prompt must be 1-{MAX_PROMPT} characters")
    thread = body.get("thread")
    if thread is not None and (not isinstance(thread, str) or not THREAD_RE.match(thread)):
        raise DataError(400, "thread must be a thread id (a-z, 0-9, -)")
    context = checked_context(body.get("context"))
    if not isinstance(context, (dict, str)):
        context = None
    scope = request_scope(app, ctx, context if isinstance(context, dict) else {})
    text = request_prompt(app, scope, prompt, context)
    kept = app.data.flowie_root().is_dir()
    tid = thread or new_thread_id()
    resume = thread_session(app.home, tid) if thread and kept else None
    jid = "j-" + secrets.token_hex(6)
    if kept:
        thread_append(app, tid, {"at": utc_iso(), "role": "user", "prompt": prompt, "context": context, "job": jid,
                                 "kind": "request", "via": "background"})

    def done(job) -> None:
        raw = str(job.result or "")
        try:
            applied = apply_actions(app, ctx, scope, parse_actions(raw), prompt) if job.code == 0 else []
        except Exception as exc:  # noqa: BLE001 - the answer is still kept
            applied = [{"action": "the actions", "ok": False, "why": str(exc)}]
        lines = [split_answer(raw)[0] or ("The run did not finish." if job.code else "No answer text.")]
        if applied:
            lines += ["", "Done in the app:", *[
                f"- {a['action']}: " + ((f"done ({a['where']})" if a.get("where") else "done") if a["ok"]
                                         else f"not done ({a['why']})") for a in applied]]
        if kept:
            thread_append(app, tid, {"at": utc_iso(), "role": "assistant", "text": "\n".join(lines), "job": job.id,
                                     "code": job.code, "kind": "request", "applied": applied, "session": job.session})

    started = start_job(app, ctx, text, done, tid, jid, REQUEST_TURNS, resume)
    return {"job": started["job"], "stream": started["stream"], "thread": tid}


def centre_item(app, item: dict, live: set[str], known: dict[str, Path], names: dict[str, str],
                runs: list[dict]) -> dict:
    view = item_view(app.home, item, known, names)
    view.update(shown_state(item, live))
    job = app.jobs.get(item.get("job") or "") if view.get("state") == "running" else None
    if job is not None:
        rows = list(job.lines)
        view.update(turns=sum(1 for r in rows if r.get("type") == "assistant"),
                    usd=round(sum(float(r.get("total_cost_usd") or 0.0) for r in rows if r.get("type") == "result"), 4),
                    log_tail=log_tail(rows))
    else:
        last = next((r for r in reversed(runs) if r.get("rule") == item.get("key")
                     and str(r.get("at") or "") >= str(item.get("created") or "")), None)
        view.update(turns=int((last or {}).get("turns") or 0), usd=float((last or {}).get("usd") or 0.0), log_tail=[])
    view["limits"] = item.get("limits") if isinstance(item.get("limits"), list) else []
    return view


def get_centre(app, ctx, query, body) -> dict:
    """The command centre: every queue item on this machine, open ones and those closed today, with its project's card
    id and name, its last run's turns and cost, its limits and a running run's last steps; the day's spending against
    the budget, how many run at a time, and the live sessions. Never a folder."""
    private(ctx)
    queue, live = queue_and_live(app)
    known, names = registered(app.home), {}
    runs = read_jsonl(ai_dir(app.home) / "runs.jsonl")
    today = local_day(app.clock())
    items = []
    for item in queue["items"]:
        if item.get("state") not in OPEN_STATES:
            stamp = stamp_of(item.get("updated"))
            if stamp is None or local_day(stamp) != today:
                continue
        items.append(centre_item(app, item, live, known, names, runs))
    items += machines_module().centre_items(app)  # every reachable machine's, from its last probe: never ssh here
    items += glias_module().centre_items(app)  # every glia's, from its viewer clone: never a fetch here
    return {"items": items, **budget_view(app, queue), "parallel": queue["parallel"],
            "sessions": live_sessions(app.home, app.clock(), known)}


ROUTES = {
    ("GET", "/api/ai/threads"): get_threads,
    ("GET", "/api/ai/thread"): get_thread,
    ("POST", "/api/ai/session"): post_session,
    ("POST", "/api/ai/fix"): post_fix,
    ("POST", "/api/ai/triage"): post_triage,
    ("GET", "/api/ai/triage"): get_triage,
    ("POST", "/api/ai/health-draft"): post_health_draft,
    ("GET", "/api/ai/agent"): get_agent,
    ("POST", "/api/ai/agent/assign"): assign,
    ("POST", "/api/ai/agent/accept"): accept,
    ("POST", "/api/ai/agent/changes"): changes,
    ("POST", "/api/ai/agent/reject"): reject,
    ("POST", "/api/ai/agent/cancel"): cancel,
    ("POST", "/api/ai/agent/retry"): retry,
    ("POST", "/api/ai/agent/settings"): settings,
    ("GET", "/api/ai/agent/diff"): get_diff,
    ("GET", "/api/ai/agent/log"): get_log,
    ("GET", "/api/ai/sessions"): get_sessions,
    ("POST", "/api/ai/give"): give,
    ("POST", "/api/ai/request"): post_request,
    ("GET", "/api/ai/centre"): get_centre,
}


# ── the machine worker: tasks another machine gave, run here without a server ───────────────────

WORKER_STALE = 5.0  # seconds: a lock file still being written is held, not stale
CANCEL_EVERY = 2.0  # seconds between the worker's looks at whether the person took the running task back


def worker_path(home: Path) -> Path:
    return ai_dir(home) / "worker.json"


def pid_alive(pid) -> bool:
    """app.py's check (it knows Windows and a reaped child), loaded by path."""
    cli = sys.modules.get("nf_app_cli")
    if cli is None:
        import importlib.util  # noqa: PLC0415

        spec = importlib.util.spec_from_file_location("nf_app_cli", HERE / "app.py")
        cli = importlib.util.module_from_spec(spec)
        sys.modules["nf_app_cli"] = cli
        spec.loader.exec_module(cli)
    return cli.pid_alive(pid)


def worker_state(home: Path) -> dict | None:
    """The worker holding the lock (`~/.neuroflow/app/ai/worker.json`: `{pid, project, key?, started}`), or None when
    none runs; a lock whose process is gone is stale."""
    data = app_data.read_json(worker_path(home))
    if not isinstance(data, dict) or isinstance(data.get("pid"), bool) or not isinstance(data.get("pid"), int):
        return None
    return data if pid_alive(data["pid"]) else None


def remote_run(home: Path, item: dict) -> bool:
    """A running item another machine gave, which a live worker runs now (the server leaves it alone)."""
    if item.get("via") != VIA_MACHINE:
        return False
    worker = worker_state(home)
    return bool(worker and worker.get("key") == item.get("key"))


class WorkerLock:
    """One worker at a time on this machine: the lock file is made with O_EXCL; a dead worker's is taken over."""

    def __init__(self, home: Path, project: str | None) -> None:
        self.home, self.project = home, project
        self.path = worker_path(home)
        self.held = False

    def acquire(self) -> bool:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        for _ in range(3):
            try:
                fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            except FileExistsError:
                if worker_state(self.home) is not None:
                    return False
                try:
                    if app_data.read_json(self.path) is None and time.time() - self.path.stat().st_mtime < WORKER_STALE:
                        return False  # another worker is writing its lock right now
                    self.path.unlink()
                except OSError:
                    pass
                continue
            with os.fdopen(fd, "wb") as fh:
                fh.write(json.dumps(self.state(None)).encode("utf-8"))
            self.held = True
            return True
        return False

    def state(self, key: str | None) -> dict:
        return {"pid": os.getpid(), "project": self.project, "key": key, "started": utc_iso()}

    def running(self, key: str | None) -> None:
        if self.held:
            app_data.write_json_atomic(self.path, self.state(key))

    def release(self) -> None:
        if self.held:
            data = app_data.read_json(self.path)
            if isinstance(data, dict) and data.get("pid") == os.getpid():
                try:
                    self.path.unlink()
                except OSError:
                    pass
            self.held = False


def find_claude(home: Path) -> str | None:
    """Claude Code on this machine: on PATH, or where its installers put it (an ssh session's PATH is often short)."""
    found = shutil.which("claude")
    if found:
        return found
    for rel in (".local/bin/claude", ".claude/local/claude", ".npm-global/bin/claude", "bin/claude"):
        if (home / rel).is_file():
            return str(home / rel)
    return None


class _Hub:
    def publish(self, event: dict) -> None:
        return None

    def counts(self) -> tuple[int, bool]:
        return 0, False


class _Engine:
    def __init__(self) -> None:
        self._locks: dict[str, threading.RLock] = {}
        self._guard = threading.Lock()

    def locked(self, key: str):
        with self._guard:
            return self._locks.setdefault(key, threading.RLock())


class _Data:
    def __init__(self, home: Path) -> None:
        self.home = home

    def invalidate(self, level) -> None:
        return None

    def flowie_root(self) -> Path:
        return self.home / ".neuroflow" / "flowie"


class Headless:
    """What the agent's runner needs of the app, without a server: `app.py machine` and the worker use it. A run's
    stream lines also go to its log file as they come, so a probe shows the last steps of a run in progress."""

    def __init__(self, home: Path, runner: Callable | None = None, clock: Callable[[], float] = time.time,
                 claude: str | None = None) -> None:
        self.home, self.clock = home, clock
        self.jobs: dict = {}
        self.hub, self.engine, self.data = _Hub(), _Engine(), _Data(home)
        self.stopping = threading.Event()
        self.claude = claude or find_claude(home)
        self._runner = runner or server_module().default_runner
        self.live_log: Path | None = None

    def runner(self, argv, cwd, on_line, stop) -> int:
        path = self.live_log

        def line(text: str) -> None:
            on_line(text)
            if path is not None:
                try:
                    with open(path, "ab") as fh:
                        fh.write((text.rstrip("\n") + "\n").encode("utf-8"))
                except OSError:
                    pass

        return self._runner(argv, cwd, line, stop)

    def poll(self, levels=None) -> list:
        return []


class WorkerAgents(Agents):
    """The queue's runner in a process without a server: it never resets another process's run and never starts one
    on its own (the worker's drain starts each run)."""

    def __init__(self, app) -> None:  # noqa: D107 - no reset: a worker may be running one of the items
        self.app = app
        self.home = app.home
        self.lock = threading.RLock()
        self.running = {}
        self.timer = None

    def pump(self) -> None:
        return None

    def ensure_timer(self) -> None:
        return None


def headless_agents(app) -> WorkerAgents:
    with _agents_lock:
        found = _agents.get(id(app))
        if not isinstance(found, WorkerAgents) or found.app is not app:
            found = _agents[id(app)] = WorkerAgents(app)
        return found


def agent_remote_on(home: Path) -> bool:
    """This machine's consent to run the agent for a person who reaches it over ssh (neuroflow-core → Personal layer)."""
    return str(script("news").read_user(home).get("agent_remote") or "").lower() in ("on", "yes", "true")


def log_path(home: Path, item: dict) -> Path:
    return ai_dir(home) / "logs" / f"{str(item.get('key') or '').split(':')[0]}-{item.get('slug')}.jsonl"


def _next_machine_item(home: Path, queue: dict, now: float, first: str | None) -> dict | None:
    """The next task another machine gave that may start: `first`'s project before the others, in assignment order;
    a waiting one whose time has come is queued again."""
    found = []
    for item in queue["items"]:
        if item.get("via") != VIA_MACHINE or item.get("mode") != "background":
            continue
        if item.get("state") == "waiting" and isinstance(item.get("until"), (int, float)) and item["until"] <= now:
            item.update(state="queued", until=None, reason=None)
        if item.get("state") == "queued":
            found.append(item)
    found.sort(key=lambda i: (0 if first and str(i.get("key", "")).startswith(first + ":") else 1, str(i.get("created") or "")))
    return found[0] if found else None


def drain(home: Path, project: str | None = None, app=None) -> dict:
    """The worker: runs the tasks other machines gave, one at a time, within each task's limits and this machine's
    daily budget, while `agent_remote` stays on — `project` (a card id) first — then returns. Holds the worker lock
    the whole time; with the lock held elsewhere it returns at once (`busy`)."""
    app = app or Headless(home)
    runner = headless_agents(app)
    first = None
    if project:
        root = registered(home).get(project)
        first = root_id(root.resolve()) if root is not None else None
    lock = WorkerLock(home, project)
    ran: list[dict] = []
    held, busy = None, True
    while not app.stopping.is_set() and lock.acquire():
        busy = False
        try:
            held = _drain_held(app, home, runner, lock, first, ran)
        finally:
            lock.release()
        # a task given while the lock was being let go: its own worker found the lock held, so this one takes it
        if held or _next_machine_item(home, load_queue(home), app.clock(), first) is None:
            break
    return {"ran": ran, "held": held, "busy": busy}


def _drain_held(app, home: Path, runner: WorkerAgents, lock: WorkerLock, first: str | None, ran: list[dict]) -> str | None:
    """The worker's loop while it holds the lock: one task after the other until none may start. Returns what holds
    the rest back (`consent`, `budget`) or None."""
    while not app.stopping.is_set():
        if not agent_remote_on(home):
            return "consent"
        with _queue_lock:
            queue = load_queue(home)
            now = app.clock()
            item = _next_machine_item(home, queue, now, first)
            left = budget_left(home, queue, now)
            held = "budget" if item is not None and left is not None and left <= 0 else None
            if item is not None and held is None:
                jid = "j-" + secrets.token_hex(6)
                item.update(state="running", job=jid, error=None, reason=None, updated=utc_iso(), started=utc_iso(),
                            finished=None)
                item = dict(item)
            save_queue(home, queue)
        if item is None or held:
            return held
        lock.running(item["key"])
        runner.running[item["key"]] = item["job"]
        path = log_path(home, item)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"")
        app.live_log = path
        stop_watch = threading.Event()
        threading.Thread(target=_watch_cancel, args=(app, item, stop_watch), name="nf-worker-cancel", daemon=True).start()
        try:
            runner.run(item)
        finally:
            stop_watch.set()
            app.live_log = None
            lock.running(None)
        ran.append({"slug": item["slug"], "state": (find_item(load_queue(home), item["key"]) or {}).get("state")})
    return None


def _watch_cancel(app, item: dict, done: threading.Event) -> None:
    """Stops the running task once the person took it back (machine act cancel writes `cancelled`)."""
    while not done.wait(CANCEL_EVERY):
        job = app.jobs.get(item["job"])
        if (find_item(load_queue(app.home), item["key"]) or {}).get("state") == "cancelled" and job is not None:
            job.stop.set()
            return


def spawn_worker(home: Path, project: str | None, home_given: bool) -> None:
    """Starts the worker detached (a new session on Linux and macOS), its output in ~/.neuroflow/app/ai/worker.log."""
    argv = [sys.executable, str(HERE / "app_area_ai.py"), "worker", "--json"]
    if project:
        argv.append(f"--project={project}")
    if home_given:
        argv += ["--home", str(home)]
    folder = ai_dir(home)
    folder.mkdir(parents=True, exist_ok=True)
    log = open(folder / "worker.log", "ab")  # noqa: SIM115 - handed to the child
    kwargs: dict = {"stdin": subprocess.DEVNULL, "stdout": log, "stderr": log, "close_fds": True, "cwd": str(home)}
    if os.name == "nt":
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
    else:
        kwargs["start_new_session"] = True
    try:
        subprocess.Popen(argv, **kwargs)
    finally:
        log.close()


# ── the command line: the live session's side ───────────────────────────────────────────────────

class Finding(Exception):
    """Exit 1: nothing changed."""


def cli_root(args, home: Path) -> Path:
    root = app_data.find_project(Path(args.root or "."), home)
    if root is None:
        raise Finding("no .neuroflow/ here or above: run it in the project")
    return root


def cmd_agent_start(args, home: Path) -> dict:
    tk = script("tasks")
    root = cli_root(args, home)
    slug = checked_slug(args.slug)
    _, text = read_task(root, slug)
    if tk.frontmatter(text).get("owner") != tk.AGENT:
        raise Finding(f"{slug} is not assigned to the agent (owner: agent)")
    block = task_call(tk.agent_block, tk.agent_of(text))
    ok, why = gate(root, block["data"])
    if not ok:
        raise Finding(why)
    key = item_key(root, slug)
    item = find_item(load_queue(home), key) or {}
    if item.get("state") == "running" and item.get("mode") == "background":
        raise Finding(f"{slug} is running in the background already")
    path, _ = read_task(root, slug)
    from_column = item.get("from_column") or path.parent.name
    wt, branch, base = ensure_worktree(home, root, slug)
    move_task(root, slug, "active")
    run = int(item.get("run") or 1)
    with _queue_lock:
        queue = load_queue(home)
        found = find_item(queue, key)
        if found is None:
            found = {"key": key, "root": str(root), "slug": slug, "created": utc_iso(), "run": 1}
            queue["items"].append(found)
        found.update(title=tk.frontmatter(text).get("title") or slug, mode="session", state="running", run=run,
                     from_column=from_column, branch=branch, updated=utc_iso(), started=utc_iso(), finished=None,
                     limits=block["limits"], reason=None)
        if base:
            found["base"] = base
        save_queue(home, queue)
    prompt = agent_prompt(root, wt, slug, text, block, run, item.get("comments"), item.get("summary"))
    return {"slug": slug, "worktree": str(wt), "branch": branch, "base": (base or item.get("base") or "")[:12],
            "run": run, "prompt": prompt, "tools": block["tools"], "limits": block["limits"], "data": block["data"],
            "line": f"agent: {slug} runs here on {branch}, in {wt}"}


def cmd_agent_done(args, home: Path) -> dict:
    root = cli_root(args, home)
    slug = checked_slug(args.slug)
    key = item_key(root, slug)
    item = find_item(load_queue(home), key)
    if item is None or item.get("state") != "running":
        raise Finding(f"{slug} is not running in this session: start it with agent-start")
    wt = worktree_dir(home, root, slug)
    if not (wt / ".git").exists():
        raise Finding(f"the worktree of {slug} is gone: start it again with agent-start")
    outcome = cli_outcome(args)
    run = int(item.get("run") or 1)
    sha = commit_worktree(wt, f"agent: {item.get('title') or slug} ({slug}, run {run})")
    files = diff_files(root, str(item.get("base") or ""), f"agent/{slug}")
    fields = apply_outcome(home, root, slug, item.get("title") or slug, run, outcome)
    update_item(home, key, summary=outcome["summary"], questions=outcome["questions"], files=files, status="done",
                commit=sha, **fields)
    said = {"review": "is ready for review", "meeting": "is ready for review and goes to the next meeting",
            "followup": f"is ready for review, with {len(fields['followups'])} draft follow-up task(s) in inbox",
            "blocked": f"is blocked ({fields['reason']}) and stays active",
            "question": "is ready for review, with a question in your inbox"}[outcome["kind"]]
    return {"slug": slug, "state": fields["state"], "outcome": outcome["kind"], "commit": sha, "files": files,
            "followups": fields["followups"], "line": f"agent: {slug} {said} — {len(files)} file(s) changed on agent/{slug}"}


def cli_outcome(args) -> dict:
    """The outcome `agent-done`'s flags describe, checked like the report a background run writes; a Finding (exit 1,
    nothing changed) for a kind its flags do not support."""
    kind = args.outcome or "review"
    out: dict = {"kind": kind, "summary": (args.summary or "").strip()[:6000],
                 "questions": [q.strip()[:500] for q in args.question or [] if q.strip()][:20],
                 "followups": [f for f in (_followup(t.strip()) for t in args.followup or [] if t.strip()) if f["title"]]}
    if len(out["followups"]) > MAX_FOLLOWUPS:
        raise Finding(f"at most {MAX_FOLLOWUPS} follow-up tasks")
    if kind == "followup" and not out["followups"]:
        raise Finding("--outcome followup needs at least one --followup \"title — note\"")
    if kind == "question" and not out["questions"]:
        raise Finding("--outcome question needs at least one --question")
    if kind == "meeting":
        note = " ".join((args.meeting_note or "").split())
        if not note:
            raise Finding("--outcome meeting needs --meeting-note (and --meeting-item update, tension or question)")
        out["meeting"] = {"item": args.meeting_item or "update", "note": note[:300]}
    elif args.meeting_item or args.meeting_note:
        raise Finding("--meeting-item and --meeting-note go with --outcome meeting")
    if kind == "blocked":
        reason = " ".join((args.reason or "").split())
        if not reason:
            raise Finding("--outcome blocked needs --reason")
        out["reason"] = reason[:500]
    elif args.reason:
        raise Finding("--reason goes with --outcome blocked")
    return out


def cmd_worker(args, home: Path) -> dict:
    project = args.project
    if project is not None and not PROJECT_RE.match(project):
        raise Finding("--project must be a project's card id")
    if not agent_remote_on(home):
        raise Finding("agent_remote is not on in this machine's ~/.neuroflow/user.yaml: the worker runs nothing")
    result = drain(home, project)
    said = ("another worker runs already" if result["busy"]
            else f"ran {len(result['ran'])} task(s)" + (f", held by the {result['held']}" if result["held"] else ""))
    return {**result, "line": f"worker: {said}"}


def cmd_reply(args, home: Path) -> dict:
    tid = args.thread
    if not THREAD_RE.match(tid or ""):
        raise Finding("not a thread id")
    path = threads_dir(home) / f"{tid}.jsonl"
    if not path.is_file():
        raise Finding(f"no thread {tid}")
    text = Path(args.text_file).read_text(encoding="utf-8") if args.text_file else (args.text or "")
    if not text.strip():
        raise Finding("the reply is empty")
    append_jsonl(path, {"at": utc_iso(), "role": "assistant", "text": text.strip()[:MAX_PROMPT], "via": "session"})
    flowie = home / ".neuroflow" / "flowie"
    committed = None
    if is_repo(flowie):
        rel = path.relative_to(flowie).as_posix()
        git(flowie, "add", "--", rel)
        if git(flowie, "commit", "-q", "-m", f"app: thread {tid}", "--", rel).returncode == 0:
            committed = git(flowie, "rev-parse", "HEAD").stdout.strip()
    return {"thread": tid, "committed": committed, "line": f"reply kept in thread {tid}"}


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="app_area_ai.py", description="The app's AI area: the live session's side.")
    sub = ap.add_subparsers(dest="command", required=True)
    for name, text in (("agent-start", "start a session-mode agent task here"),
                       ("agent-done", "commit the agent's work and move the task to review"),
                       ("reply", "keep the live session's answer in the app thread"),
                       ("worker", "run the tasks other machines gave, then exit (app.py machine give starts it)")):
        p = sub.add_parser(name, help=text)
        p.add_argument("--home", type=Path, help=argparse.SUPPRESS)
        p.add_argument("--json", action="store_true", help="print the result as JSON")
    for name in ("agent-start", "agent-done"):
        sub.choices[name].add_argument("--root", help="the project folder (default: here)")
        sub.choices[name].add_argument("--slug", required=True, help="the task's slug")
    sub.choices["agent-done"].add_argument("--summary", required=True, help="what was done")
    sub.choices["agent-done"].add_argument("--question", action="append", help="one open question (repeat)")
    sub.choices["agent-done"].add_argument("--outcome", choices=OUTCOMES, help="how the run ends (default: review)")
    sub.choices["agent-done"].add_argument("--followup", action="append",
                                           help='one follow-up task, "title" or "title — note" (repeat; --outcome followup)')
    sub.choices["agent-done"].add_argument("--meeting-item", choices=MEETING_ITEMS,
                                           help="how the next meeting takes it (--outcome meeting; default update)")
    sub.choices["agent-done"].add_argument("--meeting-note", help="one line for the meeting (--outcome meeting)")
    sub.choices["agent-done"].add_argument("--reason", help="why the run could not go on (--outcome blocked)")
    sub.choices["worker"].add_argument("--project", help="the card id whose tasks run first")
    sub.choices["reply"].add_argument("--thread", required=True, help="the thread id (t-…)")
    sub.choices["reply"].add_argument("--text", help="the answer")
    sub.choices["reply"].add_argument("--text-file", help="a file holding the answer")
    return ap


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
    try:
        args = build_parser().parse_args(argv)
    except SystemExit as exc:
        return 0 if exc.code == 0 else 2
    home = (args.home or Path.home()).expanduser()
    command = {"agent-start": cmd_agent_start, "agent-done": cmd_agent_done, "reply": cmd_reply,
               "worker": cmd_worker}[args.command]
    try:
        result = command(args, home)
    except (Finding, DataError) as exc:
        message = exc.message if isinstance(exc, DataError) else str(exc)
        if isinstance(exc, DataError) and exc.status >= 500:
            print(f"app_area_ai: {message}", file=sys.stderr)
            return 2
        print(json.dumps({"finding": message}) if args.json else f"app_area_ai: {message}")
        return 1
    except (OSError, subprocess.SubprocessError) as exc:
        print(f"app_area_ai: {exc}", file=sys.stderr)
        return 2
    print(json.dumps(result, indent=2, ensure_ascii=False) if args.json else result["line"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
