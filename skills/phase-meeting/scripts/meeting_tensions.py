#!/usr/bin/env python3
"""A level's tensions: one list, `meetings/tensions.md`, and which meeting each one is for.

A tension is something to talk through at a meeting. Every way of raising one writes this one file at the level
(the project's `.neuroflow/`, the flowie, a hive clone): `/meeting --tension`, a `t:` line in `/meeting --live`
or in the app's live meeting, and the app's Add a tension. One line per tension:

    - [ ] Average or mastoid reference for the ERP? — @jana 2026-11-27 [project:oddball] [meeting:2026-12-03-lab]

The text, the author's roster handle and the date, then optional tags: `[project:{card id}]`, the meeting it is
for, `[meeting:{file stem}]` or `[series:{slug}]`, and `[draft]` for a parked tension that goes to no meeting yet.
`--close` ticks it with its outcome: `- [x] {the same line} → {outcome} ({meeting date})`.

Which meeting a tension is for: `[meeting:…]` names it; `[series:…]` is the series' first meeting that is not
closed or cancelled, dated on or after the tension; a tension with neither goes to the level's first such meeting
(any). A meeting is a meeting file in `meetings/` or a series date without a file yet (`meeting_series.py`). A
parked or ticked tension is in no meeting.

Subcommands (each takes --root, the level root that holds meetings/):

    list [--meeting FILE] [--all]          the open tensions for that meeting (default: every open one, each with
                                           the meeting it is for), and the parked ones
    add --text T --by HANDLE [--date D] [--project ID] [--meeting STEM | --series SLUG] [--draft]
                                           one new line, the file made with a `# Tensions` heading when missing
    park --id ID                           the tension waits: [draft], at no meeting
    bring --id ID [--meeting STEM]         a parked tension back, for that meeting (else the next one)
    outcome --id ID --outcome TEXT [--date D]
                                           ticks it: `→ {outcome} ({date})`
    carry --id ID [--series SLUG]          a tension a meeting left open goes on: to the series' next meeting
                                           (else the level's next one)

A tension whose meeting closed (or was cancelled) without an outcome for it goes on by itself, to the next
meeting of that meeting's series, else the level's next one.

Each tension has an id, `t-` and 8 hex digits from its text, author and date; it stays while those do.

It writes only {root}/meetings/tensions.md, never commits, pushes or sends anything. Exit codes: 0 = done;
1 = a finding (no tension with that id, a ticked one to change); 2 = usage or runtime error.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import re
import sys
from dataclasses import asdict, dataclass, field
from datetime import date, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
FILE = Path("meetings") / "tensions.md"
SKIP_FILES = ("tensions.md", "flow.md", "readme.md")
LINE_RE = re.compile(r"^(\s*[-*+]\s+)\[([ xX])\]\s*(.*?)\s*$")
TAG_RE = re.compile(r"\s*\[(draft|(?:project|meeting|series):[^\]\s]{1,120})\]\s*$")
AUTHOR_RE = re.compile(r"\s+[—–-]\s*@([A-Za-z0-9][\w.-]*)(?:\s+(\d{4}-\d{2}-\d{2}))?\s*$")
OUTCOME_RE = re.compile(r"\s+(?:→|->)\s+(.*?)\s*$")
ID_RE = re.compile(r"^t-[0-9a-f]{8}$")
STEM_RE = re.compile(r"^[A-Za-z0-9][\w.-]{0,120}$")
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,80}$")
HANDLE_RE = re.compile(r"^[A-Za-z0-9][\w.-]{0,38}$")
TEXT_MAX = 300
DAYS_AHEAD = 60


class UsageError(Exception):
    """Bad input or an unreadable file: exit 2 (the app answers 400)."""


class Finding(Exception):
    """Something the person decides: exit 1 (the app answers 404 or 409)."""


@dataclass
class Tension:
    id: str
    line: int
    text: str
    by: str | None
    date: str | None
    done: bool
    draft: bool = False
    project: str | None = None
    meeting: str | None = None
    series: str | None = None
    outcome: str | None = None
    # filled by assign(): the meeting it is for, a file name or `{series}@{date}` for a date without a file yet
    target: str | None = None
    tags: list[str] = field(default_factory=list)


# ── reading ─────────────────────────────────────────────────────────────────────────────────────

def tension_id(text: str, by: str | None, day: str | None) -> str:
    return "t-" + hashlib.sha1(f"{text.strip()}|{by or ''}|{day or ''}".encode("utf-8")).hexdigest()[:8]


def parse_line(raw: str, number: int) -> Tension | None:
    m = LINE_RE.match(raw)
    if not m:
        return None
    done = m.group(2) != " "
    body = m.group(3)
    outcome = None
    if done:
        o = OUTCOME_RE.search(body)
        if o:
            outcome, body = o.group(1), body[:o.start()]
    tags: list[str] = []
    while True:
        t = TAG_RE.search(body)
        if not t:
            break
        tags.insert(0, t.group(1))
        body = body[:t.start()]
    by = day = None
    a = AUTHOR_RE.search(body)
    if a:
        by, day, body = a.group(1), a.group(2), body[:a.start()]
    text = body.strip()
    if not text:
        return None
    entry = Tension(tension_id(text, by, day), number, text, by, day, done, outcome=outcome, tags=tags)
    for tag in tags:
        if tag == "draft":
            entry.draft = True
        else:
            key, _, value = tag.partition(":")
            setattr(entry, key, value)
    return entry


def read(root: Path) -> tuple[list[str], str, list[Tension]]:
    path = root / FILE
    try:
        raw = path.read_bytes() if path.is_file() else b""
    except OSError as exc:
        raise UsageError(f"cannot read {path}: {exc.strerror or exc}") from exc
    newline = "\r\n" if b"\r\n" in raw else "\n"
    lines = raw.decode("utf-8-sig", errors="replace").splitlines()
    entries = [e for i, line in enumerate(lines) if (e := parse_line(line, i + 1))]
    return lines, newline, entries


def write(root: Path, lines: list[str], newline: str) -> str:
    path = root / FILE
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        path.write_bytes((newline.join(lines) + newline).encode("utf-8"))
    except OSError as exc:
        raise UsageError(f"cannot write {path}: {exc.strerror or exc}") from exc
    return FILE.as_posix()


# ── which meeting a tension is for ─────────────────────────────────────────────────────────────

def _series_module():
    spec = importlib.util.spec_from_file_location("nf_series_for_tensions", HERE / "meeting_series.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def meetings_of(root: Path, since: date, today: date) -> list[dict]:
    """The level's meetings a tension can go to, earliest first: every meeting file not closed or cancelled (its
    stem, date and template), and every series date from `since` without a file, not cancelled."""
    ms = _series_module()
    out = []
    folder = root / "meetings"
    for path in sorted(folder.glob("*.md")) if folder.is_dir() else []:
        if path.name.lower() in SKIP_FILES:
            continue
        try:
            fm = ms.fm_scalars(ms.read_lines(path)[0])
        except OSError:
            continue
        if fm.get("closed") or fm.get("cancelled") not in (None, "", "false"):
            continue
        out.append({"key": path.name, "stem": path.stem, "day": str(fm.get("date") or "")[:10],
                    "start": str(fm.get("date") or ""), "series": fm.get("template") or None})
    try:
        found = ms.occurrences(root, since, today + timedelta(days=DAYS_AHEAD))
    except ms.UsageError:
        found = {"occurrences": []}
    for occ in found["occurrences"]:
        if occ["file"] is None and not occ["cancelled"]:
            out.append({"key": f"{occ['series']}@{occ['date']}", "stem": None, "day": occ["date"],
                        "start": occ["start"], "series": occ["series"]})
    out.sort(key=lambda m: (m["start"] or "9999", m["key"]))
    return out


def _left(root: Path, stem: str) -> tuple[str, str | None] | None:
    """A meeting file that is closed or cancelled: its start and its series; None when it is open or not there."""
    ms = _series_module()
    try:
        fm = ms.fm_scalars(ms.read_lines(root / "meetings" / f"{stem}.md")[0])
    except OSError:
        return None
    if not (fm.get("closed") or fm.get("cancelled") not in (None, "", "false")):
        return None
    return str(fm.get("date") or ""), fm.get("template") or None


def assign(root: Path, entries: list[Tension], today: date) -> None:
    """Sets `target` on each open, unparked tension: the meeting it is for, or None while there is none."""
    open_ = [e for e in entries if not e.done and not e.draft]
    if not open_:
        return
    days = [date.fromisoformat(e.date) for e in open_ if e.date]
    since = min(days + [today]) - timedelta(days=1)
    meetings = meetings_of(root, since, today)
    for e in open_:
        if e.meeting:
            hit = next((m["key"] for m in meetings if m["stem"] == e.meeting), None)
            left = None if hit else _left(root, e.meeting)
            if left is None:  # its meeting, or a file not made yet: the tension waits for it
                e.target = hit or f"{e.meeting}.md"
                continue
            # its meeting closed (or was cancelled) without an outcome for it: on to the next one, of the same series
            start, series = left
            series = e.series or series
            after = [m for m in meetings if (m["start"] or "") > start and (not series or m["series"] == series)]
            e.target = after[0]["key"] if after else None
            continue
        after = [m for m in meetings if m["day"] and m["day"] >= (e.date or "")]
        if e.series:
            after = [m for m in after if m["series"] == e.series]
        e.target = after[0]["key"] if after else None


def for_meeting(root: Path, meeting: str, today: date) -> tuple[list[Tension], list[Tension]]:
    """The open tensions for one meeting file (`name.md`), and the level's parked ones."""
    _, _, entries = read(root)
    assign(root, entries, today)
    return [e for e in entries if e.target == meeting], [e for e in entries if e.draft and not e.done]


# ── writing ─────────────────────────────────────────────────────────────────────────────────────

def one_line(value, name: str, limit: int = TEXT_MAX) -> str:
    if not isinstance(value, str):
        raise UsageError(f"{name} must be text")
    text = " ".join(value.split())
    if not text or len(text) > limit:
        raise UsageError(f"{name} must be one line of 1-{limit} characters")
    if TAG_RE.search(text) or AUTHOR_RE.search(text):
        raise UsageError(f"{name} must not end with a [tag] or an @handle")
    return text


def render(e: Tension) -> str:
    head = f"- [{'x' if e.done else ' '}] {e.text}"
    if e.by:
        head += f" — @{e.by}" + (f" {e.date}" if e.date else "")
    tags = ([f"project:{e.project}"] if e.project else []) + ([f"meeting:{e.meeting}"] if e.meeting else []) \
        + ([f"series:{e.series}"] if e.series else []) + (["draft"] if e.draft else [])
    head += "".join(f" [{t}]" for t in tags)
    if e.done and e.outcome:
        head += f" → {e.outcome}"
    return head


def find(entries: list[Tension], tid: str) -> Tension:
    if not ID_RE.match(str(tid or "")):
        raise UsageError("id is t- and 8 hex digits (list shows them)")
    for e in entries:
        if e.id == tid:
            return e
    raise Finding(f"no tension {tid} here (changed or removed?)")


def add(root: Path, text: str, by: str | None, day: str, project: str | None = None, meeting: str | None = None,
        series: str | None = None, draft: bool = False) -> dict:
    text = one_line(text, "text")
    if by is not None and not HANDLE_RE.match(by.lstrip("@")):
        raise UsageError(f"by {by!r} is not a roster handle")
    date.fromisoformat(day)
    if meeting is not None and not STEM_RE.match(meeting):
        raise UsageError("meeting is a meeting file's name without .md")
    if series is not None and not SLUG_RE.match(series):
        raise UsageError("series is a series slug")
    if meeting and series:
        raise UsageError("a tension is for one meeting or one series, not both")
    if project is not None and not re.match(r"^[A-Za-z0-9][\w.-]{0,80}$", project):
        raise UsageError("project is a card id")
    lines, newline, entries = read(root)
    entry = Tension(tension_id(text, by.lstrip("@") if by else None, day), 0, text, by.lstrip("@") if by else None,
                    day, False, draft=draft, project=project, meeting=meeting, series=series)
    if any(e.id == entry.id for e in entries):
        return {"action": "add", "written": [], "tension": asdict(next(e for e in entries if e.id == entry.id))}
    if not lines:
        lines = ["# Tensions", ""]
    while lines and not lines[-1].strip():
        lines.pop()
    if lines and not LINE_RE.match(lines[-1]):
        lines.append("")
    lines.append(render(entry))
    entry.line = len(lines)
    return {"action": "add", "written": [write(root, lines, newline)], "tension": asdict(entry)}


def change(root: Path, tid: str, how) -> dict:
    lines, newline, entries = read(root)
    entry = find(entries, tid)
    if entry.done:
        raise Finding(f"tension {tid} is ticked already: {entry.outcome or 'done'}")
    how(entry)
    lines[entry.line - 1] = LINE_RE.match(lines[entry.line - 1]).group(1) + render(entry)[2:]
    return {"written": [write(root, lines, newline)], "tension": asdict(entry)}


def park(root: Path, tid: str) -> dict:
    def how(e: Tension) -> None:
        e.draft, e.meeting, e.series = True, None, None
    return {"action": "park", **change(root, tid, how)}


def bring(root: Path, tid: str, meeting: str | None = None) -> dict:
    if meeting is not None and not STEM_RE.match(meeting):
        raise UsageError("meeting is a meeting file's name without .md")

    def how(e: Tension) -> None:
        e.draft = False
        if meeting:
            e.meeting, e.series = meeting, None
    return {"action": "bring", **change(root, tid, how)}


def carry(root: Path, tid: str, series: str | None = None) -> dict:
    """A tension a meeting left open goes on: to the series' next meeting, else to the level's next one."""
    if series is not None and not SLUG_RE.match(series):
        raise UsageError("series is a series slug")

    def how(e: Tension) -> None:
        e.meeting = None
        e.series = series or e.series
    return {"action": "carry", **change(root, tid, how)}


def outcome(root: Path, tid: str, text: str, day: str | None = None) -> dict:
    text = " ".join(str(text or "").split())
    if not text or len(text) > 500:
        raise UsageError("outcome must be one line of 1-500 characters")
    if day:
        date.fromisoformat(day)

    def how(e: Tension) -> None:
        e.done, e.draft = True, False
        e.outcome = text + (f" ({day})" if day else "")
    return {"action": "outcome", **change(root, tid, how)}


# ── the command line ────────────────────────────────────────────────────────────────────────────

def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--json", action="store_true", help="print the result as JSON")
    sub = ap.add_subparsers(dest="cmd", required=True)

    def common(p):
        p.add_argument("--root", required=True, help="the level root that holds meetings/")
        p.add_argument("--today", help=argparse.SUPPRESS)
        p.add_argument("--json", action="store_true", help="print the result as JSON")
        return p

    p = common(sub.add_parser("list", help="the open tensions for a meeting, or all of them"))
    p.add_argument("--meeting", help="a meeting file name (name.md)")
    p.add_argument("--all", action="store_true", help="the ticked ones too")
    p = common(sub.add_parser("add", help="a new tension"))
    p.add_argument("--text", required=True)
    p.add_argument("--by", help="the author's roster handle")
    p.add_argument("--date", help="YYYY-MM-DD (default: today)")
    p.add_argument("--project", help="the project card id it is about")
    p.add_argument("--meeting", help="the meeting it is for: its file name without .md")
    p.add_argument("--series", help="the series it is for: the series' next meeting")
    p.add_argument("--draft", action="store_true", help="parked: at no meeting yet")
    p = common(sub.add_parser("park", help="park a tension: at no meeting yet"))
    p.add_argument("--id", required=True)
    p = common(sub.add_parser("bring", help="a parked tension back"))
    p.add_argument("--id", required=True)
    p.add_argument("--meeting", help="for this meeting (file name without .md)")
    p = common(sub.add_parser("outcome", help="tick a tension with its outcome"))
    p.add_argument("--id", required=True)
    p.add_argument("--outcome", required=True)
    p.add_argument("--date", help="the meeting's date (YYYY-MM-DD)")
    p = common(sub.add_parser("carry", help="a tension left open goes on to the next meeting"))
    p.add_argument("--id", required=True)
    p.add_argument("--series", help="the series of the meeting that left it open")
    return ap


def run(args: argparse.Namespace) -> dict:
    root = Path(args.root).expanduser().resolve()
    today = date.fromisoformat(args.today) if args.today else date.today()
    if args.cmd == "list":
        _, _, entries = read(root)
        assign(root, entries, today)
        if args.meeting:
            shown = [e for e in entries if e.target == args.meeting]
        else:
            shown = [e for e in entries if args.all or (not e.done and not e.draft)]
        return {"action": "list", "meeting": args.meeting, "tensions": [asdict(e) for e in shown],
                "parked": [asdict(e) for e in entries if e.draft and not e.done]}
    if args.cmd == "add":
        return add(root, args.text, args.by, args.date or today.isoformat(), args.project, args.meeting,
                   args.series, args.draft)
    if args.cmd == "park":
        return park(root, args.id)
    if args.cmd == "bring":
        return bring(root, args.id, args.meeting)
    if args.cmd == "carry":
        return carry(root, args.id, args.series)
    return outcome(root, args.id, args.outcome, args.date)


def render_text(result: dict) -> str:
    if result["action"] != "list":
        t = result["tension"]
        return f"{result['action']}: {t['id']} {t['text']}" + (" (written)" if result.get("written") else "")
    rows = [f"{t['id']}  {t['text']} — @{t['by'] or '?'} {t['date'] or ''}  → {t['target'] or 'no meeting yet'}"
            for t in result["tensions"]]
    rows += [f"{t['id']}  {t['text']} (parked)" for t in result["parked"]]
    return "\n".join(rows) or "No open tensions."


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except (OSError, ValueError):
                pass
    ap = build_parser()
    args = ap.parse_args(argv)
    try:
        result = run(args)
    except Finding as exc:
        print(json.dumps({"error": str(exc)}) if args.json else f"finding: {exc}")
        return 1
    except (UsageError, ValueError) as exc:
        print(json.dumps({"error": str(exc)}) if args.json else f"error: {exc}", file=sys.stderr)
        return 2
    print(json.dumps(result, ensure_ascii=False, indent=2) if args.json else render_text(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
