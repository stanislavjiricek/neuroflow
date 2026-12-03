#!/usr/bin/env python3
"""The flowie auto-sync hook: commit, pull and push what Claude changed in ~/.neuroflow/flowie/ (phase-flowie → Flowie auto-sync hook).

hooks/hooks.json pipes each PostToolUse event of Write, Edit and Bash whose JSON mentions "flowie" into this script;
any other event never starts it. It never blocks and never asks: what it could not sync is one line
`{UTC time} {what}: {path}` in ~/.neuroflow/flowie-sync.log, which /flowie reports and /flowie --sync resolves.

- Write or Edit (tool_input.file_path under a `.neuroflow/flowie/` folder): that one file is committed by path,
  then the flowie is pulled with rebase (--autostash) and pushed.
- Bash (tool_input.command names the flowie: `.neuroflow/flowie`, or a path that starts with `flowie/`): every file
  of the flowie that git sees changed (modified, new, deleted, moved) is committed by path, then pulled and pushed; with
  no change but commits not yet pushed (a `git commit` run by hand), only the pull and the push. The flowie is the
  absolute `…/.neuroflow/flowie` the command names, else ~/.neuroflow/flowie ($HOME).

The same guards for both: never `integrations.json` or a gitignored file, never `git add -A`; a file local_paths.py
finds a machine-local path in stays uncommitted (`skipped (machine-local path; /flowie --sync)`); nothing at all
while a rebase or merge is in progress or git marks a file as conflicted; a pull that stops is aborted at once. After a
Bash command a line already in the log is not written again (a held file stays held until /flowie --sync).

usage:
  printf '%s' "$event" | python flowie_autosync.py          run on one PostToolUse event (the hook)
  python flowie_autosync.py --json < event.json             the same, and print what it did as JSON

exit codes: 0 synced or nothing to do · 1 something was held back or failed (logged) · 2 unreadable event or usage
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
# No credential prompt can hold the hook: a missing login fails the push, which is logged.
GIT_ENV = {"GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never"}
LOCAL_TIMEOUT = 10
NETWORK_TIMEOUT = 12  # a pull and a push stay inside the hook's 30 s
FILE_TOOLS = {"Write", "Edit", "MultiEdit"}
SKIP_NAMES = {"integrations.json"}
BASH_LABEL = "changes made through Bash"

# A Bash command names the flowie: `.neuroflow/flowie` (not `flowie-sync.log`), or a path starting with `flowie/`
# (not `phase-flowie/`). Backslashes are read as slashes first.
MENTION = re.compile(r"\.neuroflow/flowie(?![\w.-])|(?<![\w.-])flowie/")
# An absolute flowie in the command: C:/…/.neuroflow/flowie, /home/…/.neuroflow/flowie, /c/Users/… (Git Bash).
ABSOLUTE = re.compile(r"((?:[A-Za-z]:)?/[^\s'\"`;|&<>()$]*?)/\.neuroflow/flowie(?![\w.-])")


class Run:
    def __init__(self) -> None:
        self.mode = "none"
        self.flowies: list[str] = []
        self.committed: list[str] = []
        self.logged: list[str] = []


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def native(path: str) -> str:
    """A Git Bash path (/c/Users/…) as Windows reads it (C:/Users/…); any other path as it is."""
    if os.name == "nt" and re.match(r"^/[A-Za-z]/", path):
        return f"{path[1]}:{path[2:]}"
    return path


def home_dir() -> Path:
    # $HOME first: Python on Windows reads only USERPROFILE, and the hook's shell (and a test) set HOME.
    raw = os.environ.get("HOME") or os.environ.get("USERPROFILE")
    return Path(native(raw.replace("\\", "/"))) if raw else Path.home()


def git(flowie: Path, *args: str, timeout: int = LOCAL_TIMEOUT) -> subprocess.CompletedProcess[str] | None:
    try:
        return subprocess.run(["git", "-C", str(flowie), *args], capture_output=True, text=True, encoding="utf-8",
                              errors="replace", timeout=timeout, stdin=subprocess.DEVNULL, env={**os.environ, **GIT_ENV})
    except (OSError, subprocess.SubprocessError):
        return None


def ok(run: subprocess.CompletedProcess[str] | None) -> bool:
    return run is not None and run.returncode == 0


def in_middle(flowie: Path) -> bool:
    g = flowie / ".git"
    return (g / "rebase-merge").is_dir() or (g / "rebase-apply").is_dir() or (g / "MERGE_HEAD").is_file()


def rebasing(flowie: Path) -> bool:
    return (flowie / ".git" / "rebase-merge").is_dir() or (flowie / ".git" / "rebase-apply").is_dir()


def unmerged(flowie: Path) -> list[str]:
    run = git(flowie, "diff", "--name-only", "-z", "--diff-filter=U")
    return [p for p in run.stdout.split("\0") if p] if ok(run) else []


def skipped_name(rel: str) -> bool:
    return rel.rsplit("/", 1)[-1] in SKIP_NAMES or rel == ".git" or rel.startswith(".git/")


def changed(flowie: Path) -> list[str] | None:
    """Every path git sees changed, staged or not (new, modified, deleted, both sides of a move), relative to the
    flowie; gitignored files are not listed. None when git could not answer."""
    run = git(flowie, "status", "--porcelain=v1", "-z", "--untracked-files=all")
    if not ok(run):
        return None
    entries = run.stdout.split("\0")
    out: list[str] = []
    i = 0
    while i < len(entries):
        entry = entries[i]
        i += 1
        if len(entry) < 4:
            continue
        xy, path = entry[:2], entry[3:]
        if xy[0] in "RC" and i < len(entries):  # a move or copy: the source follows
            source = entries[i]
            i += 1
            if xy[0] == "R":
                out.append(source)
        out.append(path)
    return [p for p in dict.fromkeys(out) if not skipped_name(p)]


def ahead(flowie: Path) -> bool:
    run = git(flowie, "rev-list", "--count", "@{u}..HEAD")
    return ok(run) and run.stdout.strip() not in ("", "0")


_local_paths = None


def machine_local(flowie: Path, rels: list[str]) -> set[str]:
    """The files local_paths.py (next to this script) finds a machine-local path in; none when it cannot load."""
    global _local_paths
    if _local_paths is None:
        try:
            spec = importlib.util.spec_from_file_location("nf_flowie_local_paths", HERE / "local_paths.py")
            module = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
            spec.loader.exec_module(module)  # type: ignore[union-attr]
            _local_paths = module
        except Exception:  # noqa: BLE001 - the hook carries on without the check, as it did before
            _local_paths = False
    if not _local_paths:
        return set()
    try:
        results, _ = _local_paths.check([flowie / rel for rel in rels], flowie)
    except Exception:  # noqa: BLE001
        return set()
    return {hit["file"] for hit in results}


def log(run: Run, flowie: Path, what: str, paths: str, once: bool = False) -> None:
    """One line in ~/.neuroflow/flowie-sync.log (the folder above the flowie). `once`: not when the same line is
    there already."""
    path = flowie.parent / "flowie-sync.log"
    tail = f" {what}: {paths}"
    if once and path.is_file():
        try:
            if any(line.endswith(tail) for line in path.read_text(encoding="utf-8", errors="replace").splitlines()):
                return
        except OSError:
            pass
    try:
        with path.open("a", encoding="utf-8", newline="\n") as handle:
            handle.write(f"{utc_now()}{tail}\n")
        run.logged.append(f"{what}: {paths}")
    except OSError:
        pass


def commit(flowie: Path, rels: list[str], message: str) -> tuple[str | None, bool]:
    """Stages exactly `rels` (a deleted one as a removal) and commits them by path: (`commit failed` or None,
    whether a commit was made)."""
    present = [r for r in rels if (flowie / r).exists()]
    gone = [r for r in rels if r not in present]
    if present and not ok(git(flowie, "add", "--", *present)):
        return "commit failed", False
    if gone and not ok(git(flowie, "rm", "-q", "--cached", "--ignore-unmatch", "--", *gone)):
        return "commit failed", False
    if ok(git(flowie, "diff", "--cached", "--quiet", "--", *rels)):
        return None, False  # nothing new: the Sync step or an earlier run committed it already
    if ok(git(flowie, "commit", "-q", "-m", message, "--", *rels)):
        return None, True
    return "commit failed", False


def pull_push(flowie: Path, error: str | None) -> str | None:
    """Pull with rebase (--autostash: a held file never stops it), then push; a pull that stops is aborted."""
    if ok(git(flowie, "pull", "--rebase", "--autostash", "-q", timeout=NETWORK_TIMEOUT)):
        if not ok(git(flowie, "push", "-q", timeout=NETWORK_TIMEOUT)):
            error = error or "push failed"
        left = unmerged(flowie)
        if left:
            error = error or f"autostash conflict in {' '.join(left)} (/flowie --sync)"
    else:
        if rebasing(flowie):
            git(flowie, "rebase", "--abort")
        error = error or "pull failed"
    return error


def sync_file(run: Run, flowie: Path, rel: str) -> None:
    """After Write or Edit: the one file."""
    if skipped_name(rel) or not (flowie / ".git").is_dir():
        return
    run.flowies.append(str(flowie))
    if in_middle(flowie):
        log(run, flowie, "skipped (rebase or merge in progress)", rel)
    elif ok(git(flowie, "check-ignore", "-q", "--", rel)):
        return
    elif unmerged(flowie):
        log(run, flowie, "skipped (unresolved conflict; /flowie --sync)", rel)
    elif rel in machine_local(flowie, [rel]):
        log(run, flowie, "skipped (machine-local path; /flowie --sync)", rel)
    else:
        error, made = commit(flowie, [rel], f"sync: auto {rel}")
        if made:
            run.committed.append(rel)
        error = pull_push(flowie, error)
        if error:
            log(run, flowie, error, rel)


def sync_changes(run: Run, flowie: Path) -> None:
    """After a Bash command that names the flowie: everything it changed there."""
    run.flowies.append(str(flowie))
    changes = changed(flowie)
    if changes is None:
        return
    if in_middle(flowie) or unmerged(flowie):
        if changes:
            what = "skipped (rebase or merge in progress)" if in_middle(flowie) else "skipped (unresolved conflict; /flowie --sync)"
            log(run, flowie, what, BASH_LABEL, once=True)
        return
    held = machine_local(flowie, changes)
    for rel in changes:
        if rel in held:
            log(run, flowie, "skipped (machine-local path; /flowie --sync)", rel, once=True)
    todo = [rel for rel in changes if rel not in held]
    error, made = None, False
    if todo:
        message = f"sync: auto {todo[0]}" + (f" and {len(todo) - 1} more" if len(todo) > 1 else "")
        error, made = commit(flowie, todo, message)
        if made:
            run.committed.extend(todo)
    if error is None and not made and not ahead(flowie):
        return  # nothing to send: no network for a command that only read the flowie
    error = pull_push(flowie, error)
    if error:
        log(run, flowie, error, " ".join(todo) or "unpushed commits")


def flowie_of_file(file_path: str) -> tuple[Path, str] | None:
    path = native(file_path.replace("\\", "/"))
    marker = "/.neuroflow/flowie/"
    at = path.find(marker)
    if at < 0 or not path[at + len(marker):]:
        return None
    return Path(path[: at + len(marker) - 1]), path[at + len(marker):]


def flowies_named(command: str, home: Path) -> list[Path]:
    """The flowie repositories a Bash command names: each absolute `…/.neuroflow/flowie` in it, and ~/.neuroflow/flowie
    for any other mention (`~/…`, `$HOME/…`, a relative `flowie/…`). Only those that are git repositories."""
    text = command.replace("\\", "/")
    if not MENTION.search(text):
        return []
    found: list[Path] = []
    spans: list[tuple[int, int]] = []
    for match in ABSOLUTE.finditer(text):
        found.append(Path(native(match.group(1))) / ".neuroflow" / "flowie")
        spans.append(match.span())
    if any(not any(start <= m.start() < end for start, end in spans) for m in MENTION.finditer(text)):
        found.append(home / ".neuroflow" / "flowie")
    unique: dict[str, Path] = {}
    for path in found:
        try:
            key = os.path.normcase(os.path.realpath(path))
        except OSError:
            continue
        unique.setdefault(key, path)
    return [path for path in unique.values() if (path / ".git").is_dir()]


def handle(event: dict) -> Run:
    run = Run()
    tool = str(event.get("tool_name") or "")
    tool_input = event.get("tool_input") if isinstance(event.get("tool_input"), dict) else {}
    if tool == "Bash" or (not tool and isinstance(tool_input.get("command"), str)):
        command = tool_input.get("command")
        if isinstance(command, str):
            run.mode = "bash"
            for flowie in flowies_named(command, home_dir()):
                sync_changes(run, flowie)
    elif tool in FILE_TOOLS or (not tool and isinstance(tool_input.get("file_path"), str)):
        file_path = tool_input.get("file_path")
        target = flowie_of_file(file_path) if isinstance(file_path, str) else None
        if target is not None:
            run.mode = "file"
            sync_file(run, *target)
    return run


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0], formatter_class=argparse.RawDescriptionHelpFormatter,
                                     epilog="The event is read from stdin.")
    parser.add_argument("--json", action="store_true", help="print what was done as JSON")
    args = parser.parse_args(argv)
    try:
        event = json.loads(sys.stdin.buffer.read().decode("utf-8", errors="replace"))
    except (OSError, ValueError):
        print("flowie_autosync: stdin holds no hook event (JSON)", file=sys.stderr)
        return 2
    if not isinstance(event, dict):
        print("flowie_autosync: the hook event must be a JSON object", file=sys.stderr)
        return 2
    run = handle(event)
    if args.json:
        print(json.dumps({"mode": run.mode, "flowies": run.flowies, "committed": run.committed, "logged": run.logged},
                         ensure_ascii=False, indent=2))
    return 1 if run.logged else 0


if __name__ == "__main__":
    sys.exit(main())
