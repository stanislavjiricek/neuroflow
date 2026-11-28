#!/usr/bin/env python3
"""merge_task.py: the `neuroflow-task` git merge driver for task files (neuroflow-core → Merge safety).

Two people change one task file at the same time: one moves it, the other sets its `due`. A line-based merge sees
two edits of one frontmatter block and stops. This driver merges the frontmatter field by field instead:

  - a field only one side changed takes that side's value;
  - a field both sides changed to different values takes the value of the side whose `updated` is later
    (a tie keeps the current branch's value);
  - the body below the frontmatter merges with `git merge-file`; a conflict left there is written with the usual
    markers and the driver exits 1, so git stops and names the file.

The current branch's line endings and BOM are kept; its key order first, then the keys only the other side has.

As a merge driver (git fills in the paths):

    python merge_task.py %O %A %B [%P]       ancestor, current (the result is written here), other, the path

Set it up in a clone (git keeps merge drivers in .git/config, per clone, never in the repository):

    python merge_task.py --install --repo DIR [--json]

The `.gitattributes` line that routes task files here (`tasks/**/*.md merge=neuroflow-task`, a project's
`.neuroflow/tasks/**/*.md`) is written by scaffold.py and migrate.py. A clone without the driver set up merges task
files with git's ordinary text merge, which is safe, only less often clean.

Exit codes: merge: 0 clean, 1 a conflict is left in the file, 2 usage or runtime error.
--install: 0 set (or already set), 2 not a git repository or git failed.
Standard library only; Python 3.10+.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

DRIVER = "neuroflow-task"
DRIVER_NAME = "neuroflow task files: field-level frontmatter merge"
KEY_RE = re.compile(r"^([A-Za-z_][\w-]*)\s*:")
DATE_RE = re.compile(r"^\s*['\"]?(\d{4}-\d{2}-\d{2}(?:[T ][0-9:.]+(?:Z|[+-]\d{2}:?\d{2})?)?)")


class Parsed:
    """A task file: BOM, newline, frontmatter fields (key -> its raw lines, in order) and the body."""

    def __init__(self, data: bytes) -> None:
        text = data.decode("utf-8")
        self.bom = text.startswith("﻿")
        if self.bom:
            text = text[1:]
        self.newline = "\r\n" if "\r\n" in text else "\n"
        lines = text.replace("\r\n", "\n").split("\n")
        self.fields: dict[str, list[str]] = {}
        self.order: list[str] = []
        self.has_frontmatter = False
        self.prefix: list[str] = []  # lines inside the frontmatter before the first key (comments)
        self.body = text.replace("\r\n", "\n")
        if not lines or lines[0].strip() != "---":
            return
        end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), None)
        if end is None:
            return
        self.has_frontmatter = True
        key = None
        for line in lines[1:end]:
            match = KEY_RE.match(line)
            if match and not line.startswith((" ", "\t")):
                key = match.group(1)
                if key in self.fields:  # a repeated key: keep the first, fold the repeat into it
                    self.fields[key].append(line)
                    continue
                self.fields[key] = [line]
                self.order.append(key)
            elif key is None:
                self.prefix.append(line)
            else:
                self.fields[key].append(line)  # a block list item or a continuation line
        self.body = "\n".join(lines[end + 1:])

    def value(self, key: str) -> str | None:
        lines = self.fields.get(key)
        return None if lines is None else "\n".join(lines)

    def updated(self) -> str:
        raw = self.value("updated") or ""
        _, _, value = raw.partition(":")
        match = DATE_RE.match(value)
        return match.group(1) if match else ""


def merge_body(base: str, ours: str, theirs: str) -> tuple[str, bool]:
    """git merge-file on the three bodies: (the merged text, whether a conflict is left)."""
    if ours == theirs or theirs == base:
        return ours, False
    if ours == base:
        return theirs, False
    git = shutil.which("git")
    if git is None:
        return ours, True
    with tempfile.TemporaryDirectory(prefix="nf-merge-") as tmp:
        paths = []
        for name, text in (("ours", ours), ("base", base), ("theirs", theirs)):
            path = Path(tmp) / name
            path.write_bytes(text.encode("utf-8"))
            paths.append(str(path))
        proc = subprocess.run([git, "merge-file", "-p", "-L", "current", "-L", "ancestor", "-L", "other", *paths],
                              capture_output=True)
    if proc.returncode < 0 or proc.returncode > 127:
        raise RuntimeError(f"git merge-file failed: {proc.stderr.decode('utf-8', 'replace').strip()[:200]}")
    return proc.stdout.decode("utf-8", "replace"), proc.returncode > 0


def merge(base_data: bytes, ours_data: bytes, theirs_data: bytes) -> tuple[bytes, bool, list[str]]:
    """The merged file, whether a conflict is left, and the fields both sides changed (decided by `updated`)."""
    base, ours, theirs = Parsed(base_data), Parsed(ours_data), Parsed(theirs_data)
    if not (ours.has_frontmatter and theirs.has_frontmatter):
        text, conflict = merge_body(base.body, ours.body, theirs.body)
        out = ("﻿" if ours.bom else "") + text.replace("\n", ours.newline)
        return out.encode("utf-8"), conflict, []
    keys = list(ours.order) + [key for key in theirs.order if key not in ours.fields]
    keys += [key for key in base.order if key not in keys]
    later_is_theirs = theirs.updated() > ours.updated()
    decided: list[str] = []
    merged: list[str] = []
    for key in keys:
        o, a, b = base.value(key), ours.value(key), theirs.value(key)
        if a == b:
            pick = a
        elif a == o:
            pick = b
        elif b == o:
            pick = a
        else:
            decided.append(key)
            pick = b if later_is_theirs else a
        if pick is not None:
            merged.append(pick)
    body, conflict = merge_body(base.body, ours.body, theirs.body)
    prefix = ours.prefix if ours.prefix or not theirs.prefix else theirs.prefix
    text = "\n".join(["---", *prefix, *merged, "---"]) + "\n" + body
    out = ("﻿" if ours.bom else "") + text.replace("\n", ours.newline)
    return out.encode("utf-8"), conflict, decided


# ── setup ───────────────────────────────────────────────────────────────────────────────────────

def python_for_git() -> str:
    """The interpreter git should run the driver with: this one, the console variant of pythonw."""
    exe = Path(sys.executable)
    if exe.name.lower().startswith("pythonw"):
        console = exe.with_name(exe.name.lower().replace("pythonw", "python"))
        if console.exists():
            exe = console
    return exe.as_posix()


def driver_command(script: Path | None = None) -> str:
    """The `merge.neuroflow-task.driver` value: git runs it through a shell, so both paths are quoted."""
    script = (script or Path(__file__)).resolve()
    return f'"{python_for_git()}" "{script.as_posix()}" %O %A %B %P'


def install(repo: Path) -> dict:
    """Set the driver in a clone's .git/config (idempotent). Raises OSError when repo is no git repository."""
    git = shutil.which("git")
    if git is None:
        raise OSError("git is not installed")
    run = lambda *args: subprocess.run([git, "-C", str(repo), *args], capture_output=True, text=True,  # noqa: E731
                                       encoding="utf-8", errors="replace")
    if run("rev-parse", "--git-dir").returncode != 0:
        raise OSError(f"{repo} is not a git repository")
    wanted = {f"merge.{DRIVER}.name": DRIVER_NAME, f"merge.{DRIVER}.driver": driver_command()}
    changed = []
    for key, value in wanted.items():
        if run("config", "--local", "--get", key).stdout.strip() != value:
            done = run("config", "--local", key, value)
            if done.returncode != 0:
                raise OSError(f"git config {key} failed: {done.stderr.strip()[:200]}")
            changed.append(key)
    return {"repo": str(repo), "driver": wanted[f"merge.{DRIVER}.driver"], "changed": changed}


# ── command line ────────────────────────────────────────────────────────────────────────────────

def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="merge_task.py", description=__doc__.splitlines()[0])
    ap.add_argument("paths", nargs="*", help="%%O %%A %%B [%%P]: ancestor, current (written), other, the path")
    ap.add_argument("--install", action="store_true", help="set the driver in the clone --repo names")
    ap.add_argument("--repo", type=Path, help="with --install: the clone (default: the current folder)")
    ap.add_argument("--json", action="store_true", help="print the result as JSON")
    try:
        args = ap.parse_args(argv)
    except SystemExit as exc:
        return 0 if exc.code == 0 else 2
    if args.install:
        try:
            result = install((args.repo or Path.cwd()).resolve())
        except OSError as exc:
            print(json.dumps({"error": str(exc)}) if args.json else f"merge_task: {exc}", file=sys.stderr)
            return 2
        print(json.dumps(result, indent=2) if args.json
              else f"{DRIVER} driver {'set' if result['changed'] else 'already set'} in {result['repo']}")
        return 0
    if len(args.paths) not in (3, 4):
        print("merge_task: needs %O %A %B [%P] (or --install)", file=sys.stderr)
        return 2
    base, ours, theirs = (Path(p) for p in args.paths[:3])
    try:
        data, conflict, decided = merge(base.read_bytes(), ours.read_bytes(), theirs.read_bytes())
        ours.write_bytes(data)
    except (OSError, UnicodeDecodeError, RuntimeError) as exc:
        print(f"merge_task: {exc}", file=sys.stderr)
        return 2
    shown = args.paths[3] if len(args.paths) == 4 else ours.name
    if decided:
        print(f"merge_task: {shown}: {', '.join(decided)} changed on both sides; the later `updated` won",
              file=sys.stderr)
    if conflict:
        print(f"merge_task: {shown}: the notes conflict; resolve the markers", file=sys.stderr)
    return 1 if conflict else 0


if __name__ == "__main__":
    os.environ.setdefault("PYTHONIOENCODING", "utf-8")
    sys.exit(main())
