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

Levels: project = <project root>/.neuroflow (found by walking up from --root), flowie = ~/.neuroflow/flowie,
hive = ~/.neuroflow/hives/<name> (--hive; optional when exactly one hive is cached).

Usage:
    python tasks.py move --level flowie --slug rerun-ica --to review [--json]
    python tasks.py move --level hive --hive example-lab-hive --slug rerun-ica --to done
    python tasks.py move --level project --root . --slug rerun-ica --to meeting
    python tasks.py habits --level flowie [--json]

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


def move(level: str, root: Path, slug: str, to: str, today: str, commit: bool = True) -> Move:
    tasks_dir = root / "tasks"
    to = to.strip().lower()
    columns = columns_of(tasks_dir)
    if to not in columns:
        raise Finding(f"no column {to!r} on this board ({', '.join(columns)})")
    path = locate(tasks_dir, slug)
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
    for name, text in (("move", "move a task to another column"), ("habits", "where finished tasks went")):
        p = sub.add_parser(name, help=text)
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
        root = level_root(args.level, home, args.root, args.hive)
        if args.command == "move":
            result = asdict(move(args.level, root, args.slug, args.to, today.isoformat(), commit=not args.no_commit))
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
