#!/usr/bin/env python3
"""tasks.py: the one implementation of neuroflow's task-board operations (commands/tasks.md).

`/tasks`, `/meeting`, the finished-task check (neuroflow-core -> Command lifecycle, At end) and the app all move
tasks through this file, so a move means the same everywhere.

    move    move a task to another column: `status` and `updated` set in the file, `git mv` where the level is
            a git repository, and at the flowie and hive levels a commit by path (`tasks: move {slug} -> {column}`).
            It never pushes: the result says whether the commit still has to be pushed (the flowie's sync; the
            hive's push only after the person's yes). The project level stays in the working tree, uncommitted.
    habits  where finished tasks went at a level, read from git: how many passed through `meeting` before `done`,
            and the column a finished task should go to next (`meeting` or `done`).
    take    put a hive task on the person's flowie board as a pointer task (`ref: hive:{org}/{repo}#{slug}`): a
            file with private notes and no status, title, due, owner or project of its own.
    realign move every pointer into the column its hive task is in now (a teammate moved it), one commit.
    board   a level's cards with every pointer read from its hive task: state ok, closed (done or archive in
            the hive), unresolved (the hive is not cloned here) or dangling (the hive task is gone).
    add     a new task file in a column (default inbox), its slug from the title (/tasks → Task file format), each
            field checked; committed by path at the flowie and hive levels, never pushed.
    edit    set or remove frontmatter fields (title, owner, due, phase, tags, blocked_by, project, meeting_item,
            meeting_note, agent) or replace the notes; `updated` is set, every other byte kept. A pointer takes notes
            only.

`owner: agent` is the reserved roster handle of Claude as an assignee (commands/tasks.md → The agent as an assignee):
such a project task carries an `agent:` block (mode session | background, allowed tools, limits in glia's limit model,
the data the run may read), checked here. `add --owner agent` writes the default block; an owner other than `agent`
drops it.

A pointer's move is its hive task's move: `move --level flowie` on a pointer moves the hive task (a hive commit,
pushed only after the person's yes) and then the pointer, so nothing can drift.

Levels: project = <project root>/.neuroflow (found by walking up from --root), flowie = ~/.neuroflow/flowie,
hive = ~/.neuroflow/hives/<name> (--hive; optional when exactly one hive is cached).

Usage:
    python tasks.py move --level flowie --slug rerun-ica --to review [--json]
    python tasks.py move --level hive --hive example-lab-hive --slug rerun-ica --to done
    python tasks.py move --level project --root . --slug rerun-ica --to meeting
    python tasks.py habits --level flowie [--json]
    python tasks.py take --hive example-lab-hive --slug rerun-ica [--json]
    python tasks.py realign [--json]
    python tasks.py board --level flowie [--json]
    python tasks.py add --level hive --hive example-lab-hive --title "Re-run ICA" [--owner jana] [--due 2026-12-01]
    python tasks.py edit --level flowie --slug rerun-ica --set due=2026-12-01 --unset owner [--notes TEXT]
    python tasks.py edit --level project --slug plot-erps --set owner=agent --set 'agent={"mode": "background"}'

Exit codes: 0 = done (or nothing to do); 1 = a finding (no such task or column, a legacy file, conflict markers,
a rebase in progress) - nothing was changed; 2 = usage or runtime error.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import shutil
import subprocess
import sys
from dataclasses import asdict, dataclass, field
from datetime import date, datetime
from pathlib import Path

DEFAULT_COLUMNS = ("inbox", "ready", "active", "review", "meeting", "done", "archive")
CLOSED = ("done", "archive")
CONFLICT_RE = re.compile(r"^(<{7}|>{7})( |$)", re.M)
NOT_TASKS = {"readme.md", "index.md", "flow.md"}
HABIT_WINDOW = 30  # the newest finished tasks a habit is read from
HABIT_DAYS = 180  # ... within this many days
HABIT_MIN = 5  # fewer samples than this: no habit, `done`


class Finding(Exception):
    """Something the person has to sort out first (exit 1); nothing was changed."""


class UsageError(Exception):
    """Bad arguments or a level that cannot be read (exit 2)."""


# ── levels ──────────────────────────────────────────────────────────────────────────────────────

def find_root(start: Path, home: Path) -> Path | None:
    """scaffold.py's walk-up (neuroflow-core -> Finding the project): stops at the git repository root, never at or
    above the home folder."""
    spec = importlib.util.spec_from_file_location("nf_scaffold_for_tasks", Path(__file__).with_name("scaffold.py"))
    scaffold = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(scaffold)
    return scaffold.find_project_root(start, home)


def level_root(level: str, home: Path, root: Path | None, hive: str | None) -> Path:
    if level == "project":
        found = find_root((root or Path.cwd()).resolve(), home)
        if found is None:
            raise UsageError("no .neuroflow/ here or above - the project level needs a project (run /neuroflow)")
        return found / ".neuroflow"
    if level == "flowie":
        flowie = home / ".neuroflow" / "flowie"
        if not flowie.is_dir():
            raise UsageError("no flowie on this machine (~/.neuroflow/flowie) - run /flowie first")
        return flowie
    if level == "hive":
        hives = home / ".neuroflow" / "hives"
        cached = sorted(p.name for p in hives.iterdir() if p.is_dir()) if hives.is_dir() else []
        if hive:
            if hive not in cached:
                raise UsageError(f"no hive {hive!r} under ~/.neuroflow/hives ({', '.join(cached) or 'none cached'})")
            return hives / hive
        if len(cached) == 1:
            return hives / cached[0]
        raise UsageError("name the hive with --hive " + (f"({', '.join(cached)})" if cached else "(none cached - /hive --init)"))
    raise UsageError(f"unknown level {level!r} (project, flowie or hive)")


def columns_of(tasks_dir: Path) -> list[str]:
    """Column ids from tasks/config.json, in board order, or the default set."""
    try:
        data = json.loads((tasks_dir / "config.json").read_text(encoding="utf-8-sig"))
        ids = [str(c["id"]).strip().lower() for c in data.get("columns", []) if isinstance(c, dict) and c.get("id")]
        return ids or list(DEFAULT_COLUMNS)
    except (OSError, ValueError, TypeError, AttributeError):
        return list(DEFAULT_COLUMNS)


# ── pointer tasks ─────────────────────────────────────────────────────────────────────────────────

REF_RE = re.compile(r"^hive:([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)#([a-z0-9][a-z0-9-]*)$")
FM_LINE_RE = re.compile(r"^([A-Za-z_][\w-]*)\s*:\s*(.*?)\s*$")


def frontmatter(text: str) -> dict[str, str]:
    """A task file's top-level frontmatter scalars, quotes and trailing comments dropped."""
    lines = text.lstrip("\ufeff").replace("\r\n", "\n").split("\n")
    if not lines or lines[0].strip() != "---":
        return {}
    out: dict[str, str] = {}
    for line in lines[1:]:
        if line.strip() == "---":
            break
        m = FM_LINE_RE.match(line)
        if m and not line.startswith((" ", "\t")):
            value = re.sub(r"\s+#.*$", "", m.group(2)).strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
                value = value[1:-1]
            out[m.group(1)] = value
    return out


def pointer_of(text: str) -> tuple[str, str] | None:
    """(`org/repo`, slug) of a pointer task's `ref:`; None for an ordinary task."""
    m = REF_RE.match(frontmatter(text).get("ref", ""))
    return (m.group(1), m.group(2)) if m else None


def _projects():
    spec = importlib.util.spec_from_file_location("nf_projects_for_tasks", Path(__file__).with_name("projects.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def hive_for(home: Path, org_repo: str) -> Path | None:
    """The clone of the hive a pointer names: by its origin, else a folder named {org}-{repo} or {repo}."""
    pj = _projects()
    level = pj.hive_for_ref(pj.hive_levels(home), f"hive:{org_repo}")
    return level.root if level is not None else None


def hive_name_of(root: Path) -> str | None:
    """`org/repo` of a hive clone, from its origin."""
    pj = _projects()
    key = pj.repo_key(pj.origin_url(root) or "")
    return "/".join(key.split("/")[1:]) if key else None


def task_files(tasks_dir: Path) -> list[Path]:
    """Every {column}/{slug}.md of a board."""
    if not tasks_dir.is_dir():
        return []
    return sorted(p for p in tasks_dir.glob("*/*.md") if p.parent.is_dir() and p.name.lower() not in NOT_TASKS)


def read_utf8(path: Path) -> str | None:
    try:
        return path.read_bytes().decode("utf-8")
    except (OSError, UnicodeDecodeError):
        return None


# ── git ─────────────────────────────────────────────────────────────────────────────────────────

def git(cwd: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, text=True, encoding="utf-8",
                          errors="replace")


def is_repo(root: Path) -> bool:
    return shutil.which("git") is not None and git(root, "rev-parse", "--is-inside-work-tree").stdout.strip() == "true"


def repo_top(root: Path) -> Path:
    return Path(git(root, "rev-parse", "--show-toplevel").stdout.strip())


def busy(root: Path) -> str | None:
    """A rebase or merge in progress, or unmerged files: git cannot commit a move now."""
    git_dir = Path(git(root, "rev-parse", "--absolute-git-dir").stdout.strip())
    if any((git_dir / marker).exists() for marker in ("rebase-merge", "rebase-apply", "MERGE_HEAD")):
        return "a rebase or merge is in progress - finish or abort it first"
    if git(root, "diff", "--name-only", "--diff-filter=U").stdout.strip():
        return "unresolved conflicts - resolve them first"
    return None


# ── the task file ───────────────────────────────────────────────────────────────────────────────

def locate(tasks_dir: Path, slug: str) -> Path:
    """The one {column}/{slug}.md of a board; a legacy flat file or two copies are findings."""
    if not tasks_dir.is_dir():
        raise Finding(f"no task board at {tasks_dir}")
    found = [p for p in tasks_dir.glob(f"*/{slug}.md") if p.parent.is_dir()]
    if not found:
        flat = [p for p in tasks_dir.glob("*.md") if p.name.lower() not in NOT_TASKS
                and (p.stem == slug or p.stem.endswith(f"-{slug}"))]
        if flat:
            raise Finding(f"{flat[0].name} is a legacy flat task file - run /neuroflow:migrate first")
        raise Finding(f"no task {slug!r} on this board")
    if len(found) > 1:
        raise Finding(f"task {slug!r} is in {len(found)} columns ({', '.join(p.parent.name for p in found)}) - "
                      "keep one and run again")
    return found[0]


def set_keys(text: str, values: dict[str, str]) -> str:
    """The task text with each key's top-level frontmatter line set (`status`, `updated`), every other byte kept:
    the BOM, the line endings, comments on other lines. A missing key goes after `title` (status) or `created`
    (updated), else at the end of the frontmatter."""
    bom = "﻿" if text.startswith("﻿") else ""
    body = text[len(bom):]
    newline = "\r\n" if "\r\n" in body else "\n"
    lines = body.split(newline)
    if not lines or lines[0].strip() != "---":
        raise Finding("the task file has no frontmatter - fix it by hand")
    end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), None)
    if end is None:
        raise Finding("the task file's frontmatter is not closed - fix it by hand")
    for key, value in values.items():
        at = next((i for i in range(1, end) if re.match(rf"^{key}\s*:", lines[i])), None)
        if at is not None:
            lines[at] = f"{key}: {value}"
            continue
        after = {"status": "title", "updated": "created"}.get(key)
        anchor = next((i for i in range(1, end) if after and re.match(rf"^{after}\s*:", lines[i])), None)
        insert = anchor + 1 if anchor is not None else end
        lines.insert(insert, f"{key}: {value}")
        end += 1
    return bom + newline.join(lines)


@dataclass
class Move:
    level: str
    slug: str
    source: str  # the column it was in
    to: str
    path_from: str
    path_to: str
    moved: bool = False
    committed: str | None = None  # the commit's sha, flowie and hive
    needs_push: bool = False
    notes: list[str] = field(default_factory=list)
    pointer: dict | None = None  # a pointer's move: its ref and the hive task's own move


def move(level: str, root: Path, slug: str, to: str, today: str, commit: bool = True,
         home: Path | None = None) -> Move:
    tasks_dir = root / "tasks"
    to = to.strip().lower()
    path = locate(tasks_dir, slug)
    if level == "flowie":
        ref = pointer_of(read_utf8(path) or "")
        if ref is not None:
            return move_pointer(root, path, ref, to, today, commit, home or Path.home())
    columns = columns_of(tasks_dir)
    if to not in columns:
        raise Finding(f"no column {to!r} on this board ({', '.join(columns)})")
    source = path.parent.name
    dest = tasks_dir / to / f"{slug}.md"
    result = Move(level, slug, source, to, path.relative_to(root).as_posix(), dest.relative_to(root).as_posix())
    if source == to:
        result.notes.append(f"already in {to}")
        return result
    if dest.exists():
        raise Finding(f"{dest.relative_to(root).as_posix()} already exists")
    raw = path.read_bytes()
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise Finding("the task file is not UTF-8 - fix it by hand") from exc
    if CONFLICT_RE.search(text):
        raise Finding("the task file holds conflict markers - resolve them first")
    repo = is_repo(root)
    if repo:
        problem = busy(root)
        if problem:
            raise Finding(problem)
    new = set_keys(text, {"status": to, "updated": today})
    dest.parent.mkdir(parents=True, exist_ok=True)
    tracked = repo and git(root, "ls-files", "--error-unmatch", "--", str(path)).returncode == 0
    path.write_bytes(new.encode("utf-8"))
    if tracked:
        moved = git(root, "mv", "--", str(path), str(dest))
        if moved.returncode != 0:
            path.write_bytes(raw)  # leave the file as it was
            raise UsageError(f"git mv failed: {moved.stderr.strip()[:200]}")
        git(root, "add", "--", str(dest))  # the new status and date go with the rename, staged as one change
    else:
        path.rename(dest)
    result.moved = True
    if level == "project" or not repo or not commit:
        if level != "project" and not repo:
            result.notes.append("not a git repository: moved in place, nothing to commit")
        return result
    top = repo_top(root)
    paths = [path.resolve().relative_to(top.resolve()).as_posix(), dest.resolve().relative_to(top.resolve()).as_posix()]
    if not tracked:
        git(root, "add", "--", str(dest))
    done = git(top, "commit", "-q", "-m", f"tasks: move {slug} → {to}", "--", *(paths if tracked else paths[1:]))
    if done.returncode != 0:
        result.notes.append(f"moved, but the commit failed: {(done.stderr or done.stdout).strip()[:200]}")
        return result
    result.committed = git(top, "rev-parse", "HEAD").stdout.strip()
    result.needs_push = True
    return result


def commit_paths(root: Path, message: str, paths: list[Path]) -> str | None:
    """Commit exactly these paths (staged first; a removed path counts too); the new commit's sha, or None."""
    top = repo_top(root).resolve()
    rels = [p.resolve().relative_to(top).as_posix() for p in paths]
    git(top, "add", "-A", "--", *rels)
    done = git(top, "commit", "-q", "-m", message, "--", *rels)
    return git(top, "rev-parse", "HEAD").stdout.strip() if done.returncode == 0 else None


def move_pointer(flowie: Path, path: Path, ref: tuple[str, str], to: str, today: str, commit: bool,
                 home: Path) -> Move:
    """A pointer's move: its hive task moves (committed in the hive, never pushed), then the pointer follows."""
    org_repo, hive_slug = ref
    hive = hive_for(home, org_repo)
    if hive is None:
        raise Finding(f"the pointer leads to hive {org_repo}, which is not cloned here - /hive --init, then move it")
    try:
        hive_move = move("hive", hive, hive_slug, to, today, commit)
    except Finding as exc:
        raise Finding(f"the hive task {hive_slug} in {org_repo}: {exc}") from exc
    result = Move("flowie", path.stem, path.parent.name, to, path.relative_to(flowie).as_posix(),
                  path.relative_to(flowie).as_posix(), moved=hive_move.moved, notes=list(hive_move.notes))
    result.pointer = {"ref": f"hive:{org_repo}#{hive_slug}", "hive": asdict(hive_move)}
    if to not in columns_of(flowie / "tasks"):
        result.notes.append(f"your flowie has no column {to}: the pointer stays in {path.parent.name}")
        return result
    if path.parent.name == to:
        return result
    dest = flowie / "tasks" / to / path.name
    if dest.exists():
        result.notes.append(f"tasks/{to}/{path.name} already exists: the pointer stays in {path.parent.name}")
        return result
    dest.parent.mkdir(parents=True, exist_ok=True)
    repo = is_repo(flowie)
    tracked = repo and git(flowie, "ls-files", "--error-unmatch", "--", str(path)).returncode == 0
    if tracked:
        git(flowie, "mv", "--", str(path), str(dest))
    else:
        path.rename(dest)
    result.path_to = dest.relative_to(flowie).as_posix()
    if repo and commit:
        result.committed = commit_paths(flowie, f"tasks: move pointer {path.stem} → {to}", [path, dest])
        result.needs_push = result.committed is not None
    return result


@dataclass
class Take:
    ref: str
    path: str  # the pointer, under the flowie
    column: str  # the hive task's column
    committed: str | None = None
    needs_push: bool = False
    notes: list[str] = field(default_factory=list)


def take(home: Path, hive_name: str | None, slug: str, today: str, commit: bool = True) -> Take:
    """A pointer to a hive task on the person's flowie board, in the hive task's column."""
    hive = level_root("hive", home, None, hive_name)
    task = locate(hive / "tasks", slug)
    org_repo = hive_name_of(hive)
    if org_repo is None:
        raise Finding(f"the hive clone {hive.name} has no origin to name it by - a pointer needs org/repo")
    flowie = level_root("flowie", home, None, None)
    ref = f"hive:{org_repo}#{slug}"
    for existing in task_files(flowie / "tasks"):
        if frontmatter(read_utf8(existing) or "").get("ref") == ref:
            raise Finding(f"already on your board: {existing.relative_to(flowie).as_posix()}")
    taken = {p.stem for p in task_files(flowie / "tasks")}
    name, n = slug, 2
    while name in taken:
        name, n = f"{slug}-{n}", n + 1
    columns = columns_of(flowie / "tasks")
    column = task.parent.name
    folder = column if column in columns else columns[0]
    path = flowie / "tasks" / folder / f"{name}.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "x", encoding="utf-8", newline="\n") as fh:
        fh.write(f"---\nref: {ref}\ncreated: {today}\n---\n\n")
    result = Take(ref, path.relative_to(flowie).as_posix(), column)
    if folder != column:
        result.notes.append(f"your flowie has no column {column}: the pointer sits in {folder}")
    if is_repo(flowie) and commit:
        result.committed = commit_paths(flowie, f"tasks: take {slug} from {org_repo}", [path])
        result.needs_push = result.committed is not None
    return result


def resolve(home: Path, text: str, cache: dict) -> dict:
    """A pointer read from its hive task: state, column and the task's fields."""
    org_repo, slug = pointer_of(text) or ("", "")
    if org_repo not in cache:
        cache[org_repo] = hive_for(home, org_repo)
    hive = cache[org_repo]
    out = {"ref": f"hive:{org_repo}#{slug}", "hive": org_repo, "hive_slug": slug}
    if hive is None:
        return {**out, "state": "unresolved", "column": None}
    found = list((hive / "tasks").glob(f"*/{slug}.md")) if (hive / "tasks").is_dir() else []
    if not found:
        return {**out, "state": "dangling", "column": None}
    fm = frontmatter(read_utf8(found[0]) or "")
    column = found[0].parent.name
    return {**out, "state": "closed" if column in CLOSED else "ok", "column": column, "title": fm.get("title") or slug,
            "owner": fm.get("owner") or None, "due": fm.get("due") or None, "project": fm.get("project") or None}


def board(level: str, root: Path, home: Path) -> dict:
    """Every card of a board, pointers read from their hive tasks (their column is the hive task's)."""
    tasks_dir = root / "tasks"
    cards, cache = [], {}
    for path in task_files(tasks_dir):
        text = read_utf8(path) or ""
        card = {"slug": path.stem, "folder": path.parent.name, "column": path.parent.name}
        if level == "flowie" and pointer_of(text) is not None:
            hive = resolve(home, text, cache)
            card.update({"pointer": hive, "column": hive.get("column") or path.parent.name,
                         "title": hive.get("title") or path.stem, "owner": hive.get("owner"), "due": hive.get("due"),
                         "project": hive.get("project")})
        else:
            fm = frontmatter(text)
            card.update({"title": fm.get("title") or path.stem, "owner": fm.get("owner") or None,
                         "due": fm.get("due") or None, "project": fm.get("project") or None})
            agent = agent_of(text)
            if agent is not None:
                card["agent"] = agent
        cards.append(card)
    return {"level": level, "columns": columns_of(tasks_dir), "cards": cards}


def realign(home: Path, commit: bool = True) -> dict:
    """Every pointer into its hive task's column (a teammate moved it), in one commit; the rest reported."""
    flowie = level_root("flowie", home, None, None)
    columns, cache = columns_of(flowie / "tasks"), {}
    moved, problems, paths = [], [], []
    repo = is_repo(flowie)
    for path in task_files(flowie / "tasks"):
        text = read_utf8(path) or ""
        if pointer_of(text) is None:
            continue
        hive = resolve(home, text, cache)
        if hive["state"] in ("unresolved", "dangling"):
            problems.append({"path": path.relative_to(flowie).as_posix(), "state": hive["state"], "ref": hive["ref"]})
            continue
        column = hive["column"]
        dest = flowie / "tasks" / column / path.name
        if column == path.parent.name or column not in columns or dest.exists():
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        if repo and git(flowie, "ls-files", "--error-unmatch", "--", str(path)).returncode == 0:
            git(flowie, "mv", "--", str(path), str(dest))
        else:
            path.rename(dest)
        moved.append({"path": dest.relative_to(flowie).as_posix(), "from": path.parent.name, "to": column})
        paths += [path, dest]
    committed = commit_paths(flowie, "tasks: realign pointers with their hive tasks", paths) if (moved and repo and commit) else None
    return {"moved": moved, "problems": problems, "committed": committed, "needs_push": committed is not None}


# ── add and edit ────────────────────────────────────────────────────────────────────────────────

SLUG_MAX = 40
HANDLE_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")
WORD_RE = re.compile(r"^[A-Za-z0-9][\w.+-]{0,63}$")
PHASE_RE = re.compile(r"^[a-z][a-z-]{1,30}$")
EDITABLE = ("title", "owner", "due", "phase", "tags", "blocked_by", "project", "meeting_item", "meeting_note", "agent")

# ── the agent as an assignee ────────────────────────────────────────────────────────────────────

AGENT = "agent"  # the reserved roster handle: Claude works on the task (commands/tasks.md → The agent as an assignee)
AGENT_MODES = ("session", "background")
AGENT_DATA = ("none", "pseudonymised", "participant")
AGENT_KEYS = ("mode", "tools", "limits", "data")
AGENT_TOOLS = ["Read", "Glob", "Grep", "Edit", "Write"]
AGENT_LIMITS = [{"metric": "turns", "max": 40, "per": "run"}, {"metric": "minutes", "max": 30, "per": "run"}]
_glia_module = None


def _glia():
    """glia.py (phase-glia) is the one home of the limit model and of the allowed-tools check."""
    global _glia_module
    if _glia_module is None:
        path = Path(__file__).resolve().parents[2] / "phase-glia" / "scripts" / "glia.py"
        spec = importlib.util.spec_from_file_location("nf_glia_for_tasks", path)
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
        _glia_module = module
    return _glia_module


def agent_block(value=None) -> dict:
    """The checked, complete `agent:` block from a dict or its JSON text (None: the defaults). A Finding for a mode,
    tool, limit or data value the agent may not have, and for any other key."""
    if value is None or value == "":
        value = {}
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError as exc:
            raise Finding('agent must be a JSON object, e.g. {"mode": "background"}') from exc
    if not isinstance(value, dict):
        raise Finding("agent must be an object {mode, tools, limits, data}")
    unknown = sorted(set(value) - set(AGENT_KEYS))
    if unknown:
        raise Finding(f"agent: unknown key {unknown[0]!r} ({', '.join(AGENT_KEYS)})")
    mode = value.get("mode") or "background"
    if mode not in AGENT_MODES:
        raise Finding(f"agent mode {mode!r} is session or background")
    data = value.get("data") or "none"
    if data not in AGENT_DATA:
        raise Finding(f"agent data {data!r} is one of {', '.join(AGENT_DATA)}")
    tools = value.get("tools", AGENT_TOOLS)
    if not isinstance(tools, list) or not tools or len(tools) > 30 \
            or any(not isinstance(t, str) or not t.strip() or len(t) > 200 or "#" in t or "\n" in t for t in tools):
        raise Finding("agent tools must be a list of 1-30 tool names (Bash only with a pattern)")
    tools = [t.strip() for t in tools]
    glia = _glia()
    errors = glia.validate_tools(tools, False, "agent tools")
    limits = value.get("limits", AGENT_LIMITS)
    if not isinstance(limits, list) or len(limits) > 10:
        raise Finding("agent limits must be a list of at most 10 {metric, max, per, scope, on_hit}")
    for i, item in enumerate(limits):
        errors += glia.validate_limit(item, f"agent limits[{i}]")
    if errors:
        raise Finding(errors[0].replace("glia never does", "the agent never does").replace("glia allows", "the agent allows"))
    clean = []
    for item in limits:
        item = {k: item[k] for k in ("metric", "max", "per", "scope", "on_hit") if k in item}
        if isinstance(item["max"], float) and item["max"].is_integer():
            item["max"] = int(item["max"])
        clean.append(item)
    return {"mode": mode, "tools": tools, "limits": clean, "data": data}


def agent_lines(block: dict) -> list[str]:
    """The block as frontmatter lines: one key per line, the lists in JSON (valid YAML flow style)."""
    return ["agent:", f"  mode: {block['mode']}", f"  tools: {json.dumps(block['tools'], ensure_ascii=False)}",
            f"  limits: {json.dumps(block['limits'], ensure_ascii=False)}", f"  data: {block['data']}"]


def agent_of(text: str) -> dict | None:
    """A task's `agent:` block as written (None without one); a value that is not JSON is kept as text."""
    lines = text.lstrip("﻿").replace("\r\n", "\n").split("\n")
    if not lines or lines[0].strip() != "---":
        return None
    block: dict | None = None
    for line in lines[1:]:
        if line.strip() == "---":
            break
        if block is None:
            if re.match(r"^agent\s*:\s*$", line):
                block = {}
            continue
        if not line.startswith((" ", "\t")):
            break
        m = re.match(r"^\s+([a-z_]+)\s*:\s*(.*?)\s*$", line)
        if not m:
            continue
        raw = m.group(2)
        try:
            block[m.group(1)] = json.loads(raw) if raw[:1] in ("[", "{", '"') else raw
        except ValueError:
            block[m.group(1)] = raw
    return block


def set_agent(text: str, block: dict | None) -> str:
    """The task text with its `agent:` block replaced (None removes it), every other byte kept."""
    text = edit_keys(text, {"agent": None})
    if block is None:
        return text
    bom = "﻿" if text.startswith("﻿") else ""
    body = text[len(bom):]
    newline = "\r\n" if "\r\n" in body else "\n"
    lines = body.split(newline)
    end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), None)
    if end is None:
        raise Finding("the task file's frontmatter is not closed - fix it by hand")
    lines[end:end] = agent_lines(block)
    return bom + newline.join(lines)


def agent_for(level: str, owner: str | None, given, current: dict | None) -> dict | None:
    """The block a task ends up with: owner `agent` keeps (or gets) one, any other owner has none."""
    if owner == AGENT:
        if level != "project":
            raise Finding("the agent works on project tasks only - assign it on the project's board")
        if given is not None:
            return agent_block(given)
        return agent_block(current) if current else agent_block()
    if given is not None:
        raise Finding("an agent block goes with owner: agent")
    return None


def slugify(title: str) -> str:
    """A task's slug from its title (/tasks → Task file format): lowercase ASCII, accents dropped, every other run of
    characters → `-`, at most 40 characters cut at a hyphen where one is near, `task` if nothing is left."""
    import unicodedata
    text = unicodedata.normalize("NFKD", title)
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).lower()
    slug = re.sub(r"[^a-z0-9]+", "-", text).strip("-")
    if len(slug) > SLUG_MAX:
        cut = slug[:SLUG_MAX]
        if "-" in cut[SLUG_MAX // 2:]:
            cut = cut[: cut.rfind("-")]
        slug = cut.strip("-")
    return slug or "task"


def one_line(value, name: str, limit: int) -> str:
    text = str(value).strip()
    if not text or "\n" in text or "\r" in text or len(text) > limit:
        raise Finding(f"{name} must be one line of 1-{limit} characters")
    return text


def word_list(value, name: str) -> list[str]:
    items = value if isinstance(value, list) else [item for item in str(value).split(",")]
    items = [str(item).strip() for item in items if str(item).strip()]
    for item in items:
        if not WORD_RE.match(item):
            raise Finding(f"{name}: {item!r} is not a plain word (letters, digits, - _ . +)")
    return items


def render_fields(fields: dict) -> dict[str, str | None]:
    """The frontmatter values to write, each checked and rendered as YAML; None removes the key."""
    out: dict[str, str | None] = {}
    for key, value in fields.items():
        if key not in EDITABLE:
            raise Finding(f"{key!r} cannot be set here ({', '.join(EDITABLE)})")
        if key == "agent":
            raise Finding("the agent block goes with the owner (agent_for), not through render_fields")
        if value is None or value == "" or value == []:
            if key == "title":
                raise Finding("a task needs a title")
            out[key] = None
        elif key == "title":
            out[key] = json.dumps(one_line(value, "title", 200), ensure_ascii=False)
        elif key == "owner":
            owner = str(value).strip().lstrip("@")
            if not HANDLE_RE.match(owner):
                raise Finding(f"owner {owner!r} is not a roster handle")
            out[key] = owner
        elif key == "due":
            try:
                out[key] = date.fromisoformat(str(value).strip()).isoformat()
            except ValueError as exc:
                raise Finding(f"due {value!r} is not YYYY-MM-DD") from exc
        elif key == "phase":
            if not PHASE_RE.match(str(value).strip()):
                raise Finding(f"phase {value!r} is not a phase id")
            out[key] = str(value).strip()
        elif key in ("tags", "blocked_by"):
            items = word_list(value, key)
            out[key] = "[" + ", ".join(items) + "]" if items else None
        elif key == "meeting_item":
            if str(value).strip() not in ("update", "tension"):
                raise Finding("meeting_item is update or tension")
            out[key] = str(value).strip()
        else:  # project, meeting_note
            out[key] = json.dumps(one_line(value, key, 300), ensure_ascii=False)
    return out


def edit_keys(text: str, values: dict[str, str | None]) -> str:
    """set_keys plus removal: a None value drops the key's line and its block-list lines; a set value replaces them."""
    bom = "﻿" if text.startswith("﻿") else ""
    body = text[len(bom):]
    newline = "\r\n" if "\r\n" in body else "\n"
    lines = body.split(newline)
    if not lines or lines[0].strip() != "---":
        raise Finding("the task file has no frontmatter - fix it by hand")
    end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), None)
    if end is None:
        raise Finding("the task file's frontmatter is not closed - fix it by hand")
    to_set = {}
    for key, value in values.items():
        at = next((i for i in range(1, end) if re.match(rf"^{key}\s*:", lines[i])), None)
        if at is None:
            if value is not None:
                to_set[key] = value
            continue
        stop = at + 1
        while stop < end and lines[stop][:1] in (" ", "\t"):
            stop += 1
        replacement = [] if value is None else [f"{key}: {value}"]
        lines[at:stop] = replacement
        end -= (stop - at) - len(replacement)
    text = bom + newline.join(lines)
    return set_keys(text, to_set) if to_set else text


def with_notes(text: str, notes: str) -> str:
    """The task text with its notes (everything below the frontmatter) replaced."""
    newline = "\r\n" if "\r\n" in text else "\n"
    lines = text.split(newline)
    end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), None)
    if end is None:
        raise Finding("the task file's frontmatter is not closed - fix it by hand")
    clean = notes.replace("\r\n", "\n").strip("\n")
    tail = ["", *clean.split("\n"), ""] if clean else [""]
    return newline.join(lines[: end + 1] + tail)


@dataclass
class Change:
    level: str
    action: str  # add | edit
    slug: str
    path: str
    column: str
    changed: list[str] = field(default_factory=list)
    committed: str | None = None
    needs_push: bool = False
    owner: str | None = None
    notes: list[str] = field(default_factory=list)


def commit_change(level: str, root: Path, result: Change, message: str, paths: list[Path], commit: bool) -> None:
    """Flowie and hive: commit by path (never pushed); the project stays in the working tree."""
    if level == "project" or not commit or not is_repo(root):
        return
    problem = busy(root)
    if problem:
        result.notes.append(f"written, not committed: {problem}")
        return
    result.committed = commit_paths(root, message, paths)
    result.needs_push = result.committed is not None


def add(level: str, root: Path, fields: dict, today: str, column: str | None = None, notes: str = "",
        commit: bool = True, source: str | None = None) -> Change:
    """A new task file in `column` (default: the board's first column, `inbox`), its slug from the title; `source`
    names where it came from (`hive:meetings/{file}` for a task out of a meeting), as meeting_close.py writes it."""
    if source is not None and not re.match(r"^(project|flowie|hive):[\w./-]{1,200}$", source):
        raise Finding(f"source {source!r} is level:path")
    tasks_dir = root / "tasks"
    columns = columns_of(tasks_dir)
    column = (column or columns[0]).strip().lower()
    if column not in columns:
        raise Finding(f"no column {column!r} on this board ({', '.join(columns)})")
    fields = dict(fields)
    given = fields.pop("agent", None)
    values = render_fields(fields)
    if values.get("title") is None:
        raise Finding("a task needs a title")
    agent = agent_for(level, values.get("owner"), given or None, None)
    taken = {p.stem for p in task_files(tasks_dir)} | {p.stem for p in tasks_dir.glob("*.md")} if tasks_dir.is_dir() else set()
    base = slugify(json.loads(values["title"]))
    slug, n = base, 2
    while slug in taken:
        slug, n = f"{base}-{n}", n + 1
    lines = ["---", f"title: {values['title']}", f"status: {column}"]
    lines += [f"{key}: {values[key]}" for key in ("owner", "due", "phase", "tags", "blocked_by") if values.get(key)]
    lines += [f"created: {today}", f"updated: {today}"]
    lines += [f"{key}: {values[key]}" for key in ("project", "meeting_item", "meeting_note") if values.get(key)]
    if source:
        lines.append(f"source: {source}")
    if agent is not None:
        lines += agent_lines(agent)
    lines.append("---")
    text = "\n".join(lines) + "\n" + ("\n" + notes.replace("\r\n", "\n").strip("\n") + "\n" if notes.strip() else "")
    path = tasks_dir / column / f"{slug}.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "x", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    owner = values.get("owner")
    result = Change(level, "add", slug, path.relative_to(root).as_posix(), column,
                    sorted([k for k, v in values.items() if v] + (["agent"] if agent is not None else [])), owner=owner)
    commit_change(level, root, result, f"tasks: add {slug}", [path], commit)
    return result


def edit(level: str, root: Path, slug: str, fields: dict, today: str, notes: str | None = None,
         commit: bool = True) -> Change:
    """Set or remove frontmatter fields of a task (and replace its notes); `updated` is set, every other byte kept."""
    tasks_dir = root / "tasks"
    path = locate(tasks_dir, slug)
    raw = path.read_bytes()
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise Finding("the task file is not UTF-8 - fix it by hand") from exc
    if CONFLICT_RE.search(text):
        raise Finding("the task file holds conflict markers - resolve them first")
    if level == "flowie" and pointer_of(text) is not None and fields:
        raise Finding("a pointer task has no fields of its own - edit the hive task; only its notes are yours")
    fields = dict(fields)
    agent_given = "agent" in fields
    given = fields.pop("agent", None)
    if given in ("", {}):
        given = None
    values = render_fields(fields)
    new = edit_keys(text, values) if values else text
    owner = frontmatter(new).get("owner") or None
    current = agent_of(new)
    if agent_given and given is None and owner == AGENT:
        raise Finding("a task the agent owns keeps its agent block - set another owner to take the task back")
    agent = agent_for(level, owner, given, current)
    if agent != current:
        new = set_agent(new, agent)
    if notes is not None:
        new = with_notes(new, notes)
    result = Change(level, "edit", slug, path.relative_to(root).as_posix(), path.parent.name,
                    sorted(list(values) + (["agent"] if agent != current else [])), owner=owner)
    if notes is not None:
        result.changed.append("notes")
    if new == text:
        result.notes.append("nothing changed")
        return result
    if pointer_of(new) is None:
        new = set_keys(new, {"updated": today})
    path.write_bytes(new.encode("utf-8"))
    commit_change(level, root, result, f"tasks: edit {slug}", [path], commit)
    return result


# ── habits ──────────────────────────────────────────────────────────────────────────────────────

@dataclass
class Habit:
    level: str
    finished: int  # finished tasks read
    via_meeting: int  # of those, how many were in `meeting` right before `done`
    share: float
    recommend: str  # `meeting` or `done`
    reason: str


def journeys(root: Path, days: int = HABIT_DAYS, today: date | None = None) -> dict[str, list[tuple[str, str]]]:
    """Per slug, its column changes from git history, oldest first: (from column, to column)."""
    since = ["--since", f"{days}.days.ago"] if today is None else ["--since", (date.fromordinal(today.toordinal() - days)).isoformat()]
    log = git(root, "log", "--reverse", "-M", "--name-status", "--format=@@%H", *since, "--", "tasks/")
    if log.returncode != 0:
        return {}
    out: dict[str, list[tuple[str, str]]] = {}
    for line in log.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) == 3 and parts[0].startswith("R"):
            old, new = parts[1], parts[2]
            a = re.match(r"^(?:.*/)?tasks/([^/]+)/([^/]+)\.md$", old)
            b = re.match(r"^(?:.*/)?tasks/([^/]+)/([^/]+)\.md$", new)
            if a and b and a.group(2) == b.group(2) and a.group(1) != b.group(1):
                out.setdefault(b.group(2), []).append((a.group(1).lower(), b.group(1).lower()))
    return out


def habit(level: str, root: Path, today: date | None = None) -> Habit:
    if not is_repo(root):
        return Habit(level, 0, 0, 0.0, "done", "not a git repository: no history to learn from")
    finished = []
    for slug, steps in journeys(root, today=today).items():
        into_done = [i for i, (_, to) in enumerate(steps) if to == "done"]
        if into_done:
            finished.append(steps[into_done[-1]][0] == "meeting")
    finished = finished[-HABIT_WINDOW:]
    n, via = len(finished), sum(finished)
    share = via / n if n else 0.0
    if n < HABIT_MIN:
        return Habit(level, n, via, share, "done", f"only {n} finished task(s) in the history - too few to learn from")
    if share >= 0.5:
        return Habit(level, n, via, share, "meeting", f"{via} of the last {n} finished tasks went through meeting first")
    return Habit(level, n, via, share, "done", f"{n - via} of the last {n} finished tasks went straight to done")


# ── command line ────────────────────────────────────────────────────────────────────────────────

def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="tasks.py", description="neuroflow task-board operations (commands/tasks.md).")
    sub = ap.add_subparsers(dest="command", required=True)
    for name, text in (("move", "move a task to another column"), ("habits", "where finished tasks went"),
                       ("board", "a level's cards, pointers read from their hive tasks"),
                       ("take", "a hive task on your flowie board, as a pointer"),
                       ("realign", "pointers into their hive tasks' columns"),
                       ("add", "a new task, its slug from the title"),
                       ("edit", "set or remove a task's fields, or replace its notes")):
        p = sub.add_parser(name, help=text)
        if name in ("move", "habits", "board", "add", "edit"):
            p.add_argument("--level", required=True, choices=("project", "flowie", "hive"))
        p.add_argument("--hive", help="the hive's folder under ~/.neuroflow/hives (when several are cached)")
        p.add_argument("--root", type=Path, help="where to look for the project (default: the current folder)")
        p.add_argument("--home", type=Path, help=argparse.SUPPRESS)  # stands in for the home folder (tests)
        p.add_argument("--json", action="store_true", help="print the result as JSON")
    move_p = sub.choices["move"]
    move_p.add_argument("--slug", required=True, help="the task's slug (its file name without .md)")
    move_p.add_argument("--to", required=True, help="the column to move it to")
    move_p.add_argument("--today", help="the date to stamp as updated (YYYY-MM-DD, default: today)")
    move_p.add_argument("--no-commit", action="store_true", help="flowie/hive: move without committing")
    sub.choices["habits"].add_argument("--today", help=argparse.SUPPRESS)
    take_p = sub.choices["take"]
    take_p.add_argument("--slug", required=True, help="the hive task's slug")
    take_p.add_argument("--today", help="the date to stamp as created (YYYY-MM-DD, default: today)")
    take_p.add_argument("--no-commit", action="store_true", help="write the pointer without committing it")
    sub.choices["realign"].add_argument("--no-commit", action="store_true", help="move without committing")
    sub.choices["realign"].add_argument("--today", help=argparse.SUPPRESS)
    sub.choices["board"].add_argument("--today", help=argparse.SUPPRESS)
    add_p = sub.choices["add"]
    add_p.add_argument("--title", required=True)
    add_p.add_argument("--column", help="the column (default: the board's first, inbox)")
    for key in EDITABLE[1:]:
        add_p.add_argument(f"--{key.replace('_', '-')}", dest=key,
                           help='agent: a JSON object {"mode", "tools", "limits", "data"}' if key == "agent"
                           else "tags and blocked-by: comma-separated")
    edit_p = sub.choices["edit"]
    edit_p.add_argument("--slug", required=True)
    edit_p.add_argument("--set", action="append", default=[], metavar="KEY=VALUE", help=f"one of {', '.join(EDITABLE)}")
    edit_p.add_argument("--unset", action="append", default=[], metavar="KEY")
    for p in (add_p, edit_p):
        p.add_argument("--notes", help="the task's notes (edit: replaces them)")
        p.add_argument("--today", help="the date to stamp (YYYY-MM-DD, default: today)")
        p.add_argument("--no-commit", action="store_true", help="flowie/hive: write without committing")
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
    try:
        today = date.fromisoformat(args.today) if args.today else datetime.now().astimezone().date()
    except ValueError:
        print(f"tasks: --today {args.today!r} is not YYYY-MM-DD", file=sys.stderr)
        return 2
    try:
        if args.command == "take":
            result = asdict(take(home, args.hive, args.slug, today.isoformat(), commit=not args.no_commit))
            text = f"{result['ref']} -> {result['path']} (in {result['column']} in the hive)"
            print(json.dumps(result, indent=2, ensure_ascii=False) if args.json else text)
            return 0
        if args.command == "realign":
            result = realign(home, commit=not args.no_commit)
            text = (f"{len(result['moved'])} pointer(s) realigned, {len(result['problems'])} problem(s)"
                    + "".join(f"\n  {p['path']}: {p['state']} ({p['ref']})" for p in result["problems"]))
            print(json.dumps(result, indent=2, ensure_ascii=False) if args.json else text)
            return 1 if result["problems"] else 0
        root = level_root(args.level, home, args.root, args.hive)
        if args.command in ("add", "edit"):
            if args.command == "add":
                fields = {key: getattr(args, key) for key in EDITABLE if getattr(args, key, None)}
                result = asdict(add(args.level, root, fields, today.isoformat(), args.column, args.notes or "",
                                    commit=not args.no_commit))
            else:
                fields = {}
                for item in args.set:
                    key, sep, value = item.partition("=")
                    if not sep:
                        raise UsageError(f"--set {item!r} is not KEY=VALUE")
                    fields[key.strip()] = value
                fields.update({key.strip(): None for key in args.unset})
                result = asdict(edit(args.level, root, args.slug, fields, today.isoformat(), args.notes,
                                     commit=not args.no_commit))
            text = f"{result['action']} {result['slug']} ({result['path']})" + (" (committed)" if result["committed"] else "")
            print(json.dumps(result, indent=2, ensure_ascii=False) if args.json else text)
            return 0
        if args.command == "board":
            result = board(args.level, root, home)
            text = "\n".join(f"{c['column']:<10} {c['slug']:<32} {c['title']}" + ("  [team]" if c.get("pointer") else "")
                             for c in result["cards"]) or "(no cards)"
            print(json.dumps(result, indent=2, ensure_ascii=False) if args.json else text)
            return 0
        if args.command == "move":
            result = asdict(move(args.level, root, args.slug, args.to, today.isoformat(), commit=not args.no_commit,
                                 home=home))
            text = (f"{args.slug}: {result['source']} -> {result['to']}" + (" (committed)" if result["committed"] else "")
                    if result["moved"] else f"{args.slug}: {'; '.join(result['notes'])}")
            if result["moved"] and result["notes"]:
                text += " - " + "; ".join(result["notes"])
        else:
            result = asdict(habit(args.level, root, today if args.today else None))
            text = f"{args.level}: finish to {result['recommend']} - {result['reason']}"
    except Finding as exc:
        print(json.dumps({"finding": str(exc)}) if args.json else f"tasks: {exc}")
        return 1
    except (UsageError, OSError) as exc:
        print(f"tasks: {exc}", file=sys.stderr)
        return 2
    print(json.dumps(result, indent=2, ensure_ascii=False) if args.json else text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
