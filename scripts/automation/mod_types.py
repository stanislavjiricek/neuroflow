#!/usr/bin/env python3
"""mod_types.py: fail when the neuroflow mod does not type-check against the running Claude Code.

`claude plugin validate .` type-checks the hooks module and its tests against the declarations of the
Claude Code release that runs it, and prints each problem as a warning (`line L, column C: error TSxxxx`)
under the file it belongs to, with exit 0. A newer release can tighten those declarations; this script turns
every such error into a failure, grouped by file, so CI sees the break on the day it appears.

`--strict` is not used for this: it also fails on the validator's other warnings, such as the contributor
guide `CLAUDE.md` at the repository root, which is there on purpose.

Usage:
    python scripts/automation/mod_types.py                # run the validator, report type errors
    python scripts/automation/mod_types.py --report v.txt # read a saved `claude plugin validate .` output
    python scripts/automation/mod_types.py --json         # machine-readable result

Exit codes: 0 = no type errors (or the claude CLI is not installed: skipped); 1 = type errors;
2 = the validator could not run or its output could not be read.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

HEADER = re.compile(r"^\s*Validating [\w ]+:\s*(?P<path>.+?)\s*$")
ERROR = re.compile(r"line (?P<line>\d+), column (?P<column>\d+): error (?P<code>TS\d+): (?P<message>.*)$")


def relative(path: str) -> str:
    """The path below the repository root, with forward slashes (the validator prints absolute paths)."""
    norm = path.replace("\\", "/")
    root = str(ROOT).replace("\\", "/").rstrip("/") + "/"
    if norm.lower().startswith(root.lower()):
        return norm[len(root):]
    marker = "/hooks/"
    return norm[norm.find(marker) + 1:] if marker in norm else norm


def parse(text: str) -> list[dict]:
    """Every `error TSxxxx` line, with the file of the section it appears in."""
    found: list[dict] = []
    current: str | None = None
    for line in text.splitlines():
        header = HEADER.match(line)
        if header:
            current = relative(header.group("path"))
            continue
        error = ERROR.search(line)
        if error:
            found.append({
                "file": current or "(unknown file)",
                "line": int(error.group("line")),
                "column": int(error.group("column")),
                "code": error.group("code"),
                "message": error.group("message").strip(),
            })
    return found


def run_validator() -> tuple[str | None, str]:
    claude = shutil.which("claude")
    if claude is None:
        return None, "the claude CLI is not installed"
    proc = subprocess.run([claude, "plugin", "validate", str(ROOT)], capture_output=True, text=True,
                          encoding="utf-8", errors="replace")
    if proc.returncode not in (0, 1):
        return None, f"claude plugin validate exited {proc.returncode}: {proc.stderr.strip()[:300]}"
    return proc.stdout + proc.stderr, ""


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Fail on TypeScript errors in the neuroflow mod.")
    parser.add_argument("--report", type=Path, help="read a saved `claude plugin validate .` output instead of running it")
    parser.add_argument("--json", action="store_true", help="print the result as JSON")
    args = parser.parse_args(argv)

    if args.report is not None:
        try:
            text = args.report.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            print(f"mod_types: cannot read {args.report}: {exc}", file=sys.stderr)
            return 2
    else:
        text, reason = run_validator()
        if text is None:
            if reason == "the claude CLI is not installed":
                print("mod_types: skipped — the claude CLI is not installed")
                return 0
            print(f"mod_types: {reason}", file=sys.stderr)
            return 2

    errors = parse(text)
    if args.json:
        print(json.dumps({"errors": errors, "count": len(errors)}, indent=2))
    elif not errors:
        print("mod_types: OK - the mod type-checks against this Claude Code")
    else:
        by_file: dict[str, list[dict]] = {}
        for error in errors:
            by_file.setdefault(error["file"], []).append(error)
        print(f"mod_types: {len(errors)} type error(s) in {len(by_file)} file(s)")
        for file, items in by_file.items():
            print(f"  {file}")
            for item in items:
                print(f"    {item['line']}:{item['column']} {item['code']} {item['message']}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
