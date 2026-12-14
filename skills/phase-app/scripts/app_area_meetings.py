"""app_area_meetings.py: the app's meetings and presence (area A4 of /app, plan item 10).

Routes (app_areas.py loads them; the server's own /api/meetings and /api/meeting stay as they are):

    GET  /api/meetings/all                 every meeting this window may see (project, flowie, hives), each with its
                                           state (now, next, upcoming, not-closed, closed) and the time it starts, and
                                           the dates of every recurring series (meeting_series.py; 14 days back, 60
                                           ahead) as rows without a file (`file: null`, `series`, `occurrence`; state
                                           upcoming, next, now, cancelled or past). A date with a meeting file is that
                                           file's row, which carries `series` and `occurrence`. `series` lists them.
    POST /api/meetings/occurrence          one date of a series: {level, series, date, action: open|cancel|restore|set,
                                           reason?, location?, time?}, through meeting_series.py; open writes the
                                           date's meeting file from the template (once)
    POST /api/meetings/series              a series added or updated in meetings/config.json (meeting_series.py define)
    GET  /api/meetings/detail?level=&file= one meeting: its agenda as stops (Updates and Tensions, the `[level:slug]`
                                           lines with each task's column now; the level's tensions for this meeting
                                           from meetings/tensions.md; the action items), notes, decisions, the
                                           parked tensions, the roster (`people`), and `rounds`: every agenda round in
                                           order with all its content as blocks (the projector's slides), Updates also
                                           by person (names from members.md), Tensions with this meeting's tensions
    GET  /api/meetings/live?level=&file=   a live hive meeting: everyone's events merged, who is in it now, the
                                           presenter and the position the others may follow, what each tension came
                                           to (`outcomes`) and the tasks named (`task_info`)
    POST /api/meetings/live                one event, appended to the person's own app/live/{meeting}/{handle}.jsonl
                                           through app.engine.append (the live-sync category `live`); a tension is a
                                           line in meetings/tensions.md for this meeting instead (meeting_tensions.py),
                                           and an action with an owner (`→ @handle`) is a hive inbox task at once
    POST /api/meetings/tension             a tension at a level (`text`, for this meeting `file`, a `series`, or
                                           parked `draft`), or `action: park|bring` with its `id` (meeting_tensions.py)
    POST /api/meetings/task                a task from a meeting item, through tasks.py (meeting_item, meeting_note); a
                                           hive meeting's go to that hive's inbox, nowhere else
    POST /api/meetings/close               dry run by default; with `write: true` the live events go into the meeting
                                           file, meeting_close.py writes the action items as tasks, tasks.py moves the
                                           reported tasks, each tension of this meeting gets its outcome (`tensions`:
                                           decision, tasks, information only, or still open for the next meeting) and
                                           is ticked in meetings/tensions.md, and (with `decisions: true`) the
                                           decisions are appended to reasoning/general.jsonl. Nothing is pushed here:
                                           what waits for a shared repository is named in `push`, and leaves only
                                           through POST /api/push with `confirm: true` (EGRESS-CONFIRM).
    GET  /api/presence                     who is online in each hive: refs/presence/{handle} as the sync engine last
                                           fetched them, newest per person; no history, no statistics

Every write follows the sync rules (app_sync.py record): a project's stays in its working tree, the flowie's leaves
on its own, a hive's waits for a confirmed push unless everything-live is on (live-meeting events and the person's
own task moves leave under live sync).

Live meetings are team meetings: the events live in the hive (neuroflow-core -> The app's folders), one append-only
file per person, and only the person's own file is ever written. A shared screen (`--screen`) never sees the flowie,
and a meeting line that names a flowie task is left out of every answer it gets.

Standard library only; Python 3.10+.
"""

from __future__ import annotations

import dataclasses
import json
import re
import sys
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import app_data  # noqa: E402
import app_sync  # noqa: E402
from app_data import DataError, script  # noqa: E402

KINDS = ("join", "leave", "note", "action", "decision", "tension", "goto", "present", "start", "end", "task",
         "outcome", "undo", "digest", "recording", "consent", "heard", "minutes")
# neuroflow live by voice: `digest` (what is happening, from the person recording), `recording` (on/off: REC on every
# screen), `consent` (yes/no: a person's own answer to the recording; a spoken yes heard by the recording window carries
# `who` and `how: voice`), `heard` (a person the recording heard: `who`, a handle or a name, and `how` — their own voice
# profile, or a name they introduced themselves with or were addressed by), `minutes` (the final pass's short summary per
# agenda stop, `items: [{stop, summary: [lines]}]`: the close writes it into Notes instead of the digest, #313)
TEXT_KINDS = ("note", "action", "decision", "tension", "digest", "consent")
HANDLE_RE = re.compile(r"^[A-Za-z0-9-]{1,39}$")
HEARD_HOW = ("voice-profile", "introduced", "addressed")
NAME_HEARD_RE = re.compile(r"^@?[\w .'-]{1,80}$", re.UNICODE)  # a handle or a person's name, one line
STOP_RE = re.compile(r"^(?:[uta]\d{1,5}|t-[0-9a-f]{8})$")  # an agenda line, or a tension of tensions.md
ROUND_RE = re.compile(r"^r\d{1,5}$")  # an agenda round (Check-in, Updates…): what a digest or a note is about (#310)
TENSION_RE = re.compile(r"^t-[0-9a-f]{8}$")
OUTCOMES = ("decision", "tasks", "info", "open")
# a projector slide (Projector.tsx slides.ts): a round r{line}, its later parts, a person or tension in it, the actions
SLIDE_RE = re.compile(r"^(?:r\d{1,5}(?:-[a-z0-9][a-z0-9-]{0,60})?|actions(?:-\d{1,3})?)$")
REF_RE = re.compile(r"^(project|flowie|hive):[a-z0-9][a-z0-9-]{0,80}$")
EVENT_ID_RE = re.compile(r"^[A-Za-z0-9-]{1,39}:\d{1,6}$")
TEXT_MAX = 1000
DEFAULT_MINUTES = 60
PRESENCE_FRESH = 180.0  # seconds: a presence older than this reads as offline
SKIP_FILES = ("tensions.md", "flow.md", "readme.md")
SERIES_BACK, SERIES_AHEAD = 14, 60  # days of a series' dates around today in the list
PACE_BEFORE, PACE_AFTER = 10 * 60, 30 * 60  # a meeting counts as running from 10 min before its start to 30 after its end
OCCURRENCE_ACTIONS = ("open", "cancel", "restore", "set")
SERIES_FIELDS = ("slug", "name", "weekday", "time", "interval", "starts", "until", "duration", "location",
                 "agenda_template", "tags")


# ── small helpers ───────────────────────────────────────────────────────────────────────────────

def q(query: dict, name: str) -> str | None:
    values = query.get(name)
    return values[0] if values else None


def now_local(app) -> datetime:
    """The app's clock as local wall time without a zone: meeting dates have no zone (phase-meeting → --list)."""
    return datetime.fromtimestamp(app.clock())


def utc_iso(app) -> str:
    return datetime.fromtimestamp(app.clock(), timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def parse_start(value) -> datetime | None:
    text = str(value or "").strip().strip("'\"")
    if not text:
        return None
    try:
        when = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if when.tzinfo is not None:
        when = when.astimezone().replace(tzinfo=None)
    return when


def minutes_of(value) -> int:
    try:
        minutes = int(str(value).strip())
    except (TypeError, ValueError):
        return DEFAULT_MINUTES
    return minutes if 0 < minutes <= 24 * 60 else DEFAULT_MINUTES


def one_line(value, name: str, limit: int = TEXT_MAX) -> str:
    if not isinstance(value, str):
        raise DataError(400, f"{name} must be text")
    text = value.strip()
    if not text or len(text) > limit or any(ord(ch) < 32 for ch in text):
        raise DataError(400, f"{name} must be one line of 1-{limit} characters")
    return text


def level_of(app, ctx, key) -> app_data.Level:
    return app.data.level(ctx, key if isinstance(key, str) else None)


def meeting_path(lv: app_data.Level, file) -> Path:
    """A meeting file at a level: a plain `name.md` inside its meetings/ folder, never another file."""
    if not isinstance(file, str) or not app_data.FILE_RE.match(file) or file.lower() in SKIP_FILES:
        raise DataError(400, "file must be a meeting file name (name.md)")
    path = lv.root / "meetings" / file
    if not path.is_file():
        raise DataError(404, f"no meeting {file} at {lv.key}")
    return path


def lines_of(path: Path) -> tuple[list[str], str]:
    raw = path.read_bytes()
    newline = "\r\n" if b"\r\n" in raw else "\n"
    return raw.decode("utf-8-sig", errors="replace").splitlines(), newline


def frontmatter(text: str) -> dict:
    fm, _, _ = script("nf_check").split_frontmatter(text)
    return fm if isinstance(fm, dict) else {}


def hive_root_for(app, ctx, lv: app_data.Level) -> Path | None:
    """The hive whose tasks `[hive:slug]` lines name: the meeting's own hive, else the first hive of this window."""
    if lv.kind == "hive":
        return lv.root
    for other in app.data.levels(ctx).values():
        if other.kind == "hive":
            return other.root
    return None


def roots_for(app, ctx, lv: app_data.Level) -> dict:
    flowie = app.data.flowie_root()
    return {
        "project": ctx.root / ".neuroflow" if ctx.root is not None else None,
        "flowie": flowie if flowie.is_dir() and not ctx.screen else None,
        "hive": hive_root_for(app, ctx, lv),
    }


def private(level: str | None, lv: app_data.Level) -> bool:
    """A line naming the flowie is the person's own, unless the meeting itself is a flowie meeting."""
    return level == "flowie" and lv.kind != "flowie"


# ── GET /api/meetings/all ───────────────────────────────────────────────────────────────────────

def series_of(app, lv: app_data.Level) -> dict:
    """The level's series and their dates around today (meeting_series.py), recomputed when meetings/ changes."""
    ms = script("meeting_series")
    today = now_local(app).date()

    def compute() -> dict:
        try:
            return ms.occurrences(lv.root, today - timedelta(days=SERIES_BACK), today + timedelta(days=SERIES_AHEAD))
        except ms.UsageError as exc:  # a config.json that cannot be read: the files still list
            return {"series": [], "occurrences": [], "problems": [str(exc)]}

    return json.loads(app.data.cached(f"series|{lv.root}|{today}", [(lv, "meeting")], compute).decode("utf-8"))


def date_row(occ: dict, series: dict, key: str, lv: app_data.Level, now: datetime) -> dict:
    """A series' date without a meeting file, in the list's row shape."""
    start = parse_start(occ["start"])
    end = start + timedelta(minutes=occ["duration"])
    state = "cancelled" if occ["cancelled"] else "now" if start <= now < end else "upcoming" if start > now else "past"
    return {"file": None, "title": occ["name"], "date": f"{occ['start']}:00", "duration": occ["duration"],
            "location": occ["location"], "tags": [str(t) for t in series.get("default_tags") or []], "closed": None,
            "template": occ["series"], "attendees": [], "live": False, "level": key, "level_kind": lv.kind,
            "level_name": lv.name, "private": lv.kind == "flowie", "start": start.isoformat(timespec="minutes"),
            "minutes": occ["duration"], "starts_in": int((start - now).total_seconds()) if state == "upcoming" else None,
            "state": state, "series": occ["series"], "occurrence": occ["date"], "cancelled": occ["cancelled"],
            "reason": occ["reason"]}


def list_all(app, ctx, query, body) -> dict:
    now = now_local(app)
    levels = app.data.levels(ctx)
    out, level_list, series_list = [], [], []
    for key, lv in levels.items():
        level_list.append({"key": key, "kind": lv.kind, "name": lv.name})
        listed = json.loads(app.data.meetings(ctx, key).decode("utf-8"))
        files: dict[str, dict] = {}
        for row in listed.get("meetings", []):
            start = parse_start(row.get("date"))
            minutes = minutes_of(row.get("duration"))
            end = start + timedelta(minutes=minutes) if start else None
            if row.get("closed"):
                state = "closed"
            elif start is None:
                state = "undated"
            elif start <= now < end:
                state = "now"
            elif start > now:
                state = "upcoming"
            else:
                state = "not-closed"
            files[row["file"]] = {**row, "level": key, "level_kind": lv.kind, "level_name": lv.name,
                                  "private": lv.kind == "flowie",
                                  "start": start.isoformat(timespec="minutes") if start else None, "minutes": minutes,
                                  "starts_in": int((start - now).total_seconds()) if start and state == "upcoming" else None,
                                  "state": state, "series": None, "occurrence": None, "cancelled": False, "reason": None}
        out += files.values()
        found = series_of(app, lv)
        by_slug = {s["slug"]: s for s in found["series"]}
        for occ in found["occurrences"]:
            row = files.get(occ["file"]) if occ["file"] else None
            if row is None:
                out.append(date_row(occ, by_slug.get(occ["series"], {}), key, lv, now))
                continue
            row.update(series=occ["series"], occurrence=occ["date"])  # the file wins and names its series
            if occ["cancelled"]:
                row.update(state="cancelled", cancelled=True, reason=occ["reason"], starts_in=None)
        for s in found["series"]:
            series_list.append({"level": key, "level_kind": lv.kind, "level_name": lv.name, "private": lv.kind == "flowie",
                                "slug": s["slug"], "name": s["name"], "duration": s["duration"],
                                "location": s.get("location"), "agenda_template": s.get("agenda_template") or "",
                                "tags": [str(t) for t in s.get("default_tags") or []], "schedule": s["schedule"]})
    upcoming = sorted((m for m in out if m["state"] in ("now", "upcoming")), key=lambda m: m["start"])
    nxt = upcoming[0] if upcoming else None
    if nxt is not None and nxt["state"] == "upcoming":
        nxt["state"] = "next"
    # as /meeting --list: what runs now and the next one first, then the past ones not closed, then the coming dates
    # (soonest first), then the rest by date (newest first)
    order = {"now": 0, "next": 1, "not-closed": 2}
    head = sorted((m for m in out if m["state"] in order), key=lambda m: (order[m["state"]], m["start"] or ""))
    stamp = now.isoformat(timespec="minutes")
    ahead = sorted((m for m in out if m["state"] not in order and (m["start"] or "") > stamp), key=lambda m: m["start"])
    rest = sorted((m for m in out if m["state"] not in order and (m["start"] or "") <= stamp),
                  key=lambda m: m["start"] or "", reverse=True)
    keys = ("level", "file", "title", "start", "minutes", "state", "series", "occurrence")
    return {"now": now.isoformat(timespec="seconds"), "levels": level_list, "meetings": head + ahead + rest,
            "series": series_list, "next": {k: nxt[k] for k in keys} if nxt else None}


def running(app, lv: app_data.Level) -> bool:
    """Whether a meeting of this level runs now (from PACE_BEFORE before its start to PACE_AFTER after its end): a
    meeting file not closed, or a series' date not cancelled. The sync engine then checks the level faster."""
    now = now_local(app)
    ctx = app_data.Context("pace", None, False)
    spans = []
    for row in json.loads(app.data.meetings(ctx, lv.key).decode("utf-8")).get("meetings", []):
        start = parse_start(row.get("date"))
        if start is not None and not row.get("closed"):
            spans.append((start, minutes_of(row.get("duration"))))
    for occ in series_of(app, lv)["occurrences"]:
        if not occ["cancelled"]:
            spans.append((parse_start(occ["start"]), occ["duration"]))
    return any(start - timedelta(seconds=PACE_BEFORE) <= now <= start + timedelta(minutes=minutes, seconds=PACE_AFTER)
               for start, minutes in spans if start is not None)


# ── POST /api/meetings/occurrence and /api/meetings/series ─────────────────────────────────────

def writable_level(app, ctx, key) -> app_data.Level:
    lv = level_of(app, ctx, key)
    if lv.kind not in ("project", "flowie", "hive"):
        raise DataError(400, "a series lives at the project, the flowie or a hive")
    return lv


def series_call(app, lv: app_data.Level, message: str, call) -> dict:
    """One meeting_series.py write under the level's lock, then its files through the sync rules."""
    ms = script("meeting_series")
    with app.engine.locked(app.sync_key(lv)):
        try:
            result = call(ms)
        except ms.NotFound as exc:
            raise DataError(404, str(exc)) from exc
        except ms.Finding as exc:
            raise DataError(409, str(exc), str(exc)) from exc
        except ms.UsageError as exc:
            raise DataError(400, str(exc)) from exc
        sync = record(app, lv, result["written"], message, None) if result["written"] else {"sync": "none", "needs_push": False}
    app.data.invalidate(lv)
    app.poll([lv])
    return {"level": lv.key, **result, **sync}


def occurrence_write(app, ctx, query, body) -> dict:
    action = body.get("action")
    if action not in OCCURRENCE_ACTIONS:
        raise DataError(400, f"action is one of {', '.join(OCCURRENCE_ACTIONS)}")
    if ctx.screen and action != "open":
        raise DataError(403, "not on a shared screen: change a date from your own window")
    lv = writable_level(app, ctx, body.get("level"))
    series, day = body.get("series"), body.get("date")
    for name in ("reason", "location", "time"):
        if body.get(name) is not None and not isinstance(body.get(name), str):
            raise DataError(400, f"{name} must be text")

    def call(ms):
        if action == "open":
            return ms.open_date(lv.root, series, day, lv.kind)
        if action == "cancel":
            return ms.cancel(lv.root, series, day, body.get("reason"))
        if action == "restore":
            return ms.restore(lv.root, series, day)
        return ms.set_date(lv.root, series, day, body.get("location"), body.get("time"))

    return series_call(app, lv, f"meeting: {action} {str(series)[:80]} {str(day)[:10]}", call)


def new_write(app, ctx, query, body) -> dict:
    """A one-off meeting at a level (meeting_series.py new): `meetings/{date}-{slug}.md` with an empty agenda; one of
    that name already there is opened, never overwritten. neuroflow live's "start the meeting X" when X is new."""
    if ctx.screen:
        raise DataError(403, "not on a shared screen: start a meeting from your own window")
    lv = writable_level(app, ctx, body.get("level"))
    for name in ("title", "date", "time", "location"):
        if body.get(name) is not None and not isinstance(body.get(name), str):
            raise DataError(400, f"{name} must be text")
    day = body.get("date") or now_local(app).date().isoformat()
    title = body.get("title")
    return series_call(app, lv, f"meeting: new {str(title)[:80]}",
                       lambda ms: ms.new_meeting(lv.root, title, day, body.get("time"), lv.kind,
                                                 location=body.get("location")))


def series_write(app, ctx, query, body) -> dict:
    if ctx.screen:
        raise DataError(403, "not on a shared screen: define a series from your own window")
    lv = writable_level(app, ctx, body.get("level"))
    fields = {name: body.get(name) for name in SERIES_FIELDS}
    fields["level"] = lv.kind
    today = now_local(app).date()
    return series_call(app, lv, f"meeting: series {str(body.get('slug') or body.get('name') or '')[:80]}",
                       lambda ms: ms.define(lv.root, fields, today))


# ── GET /api/meetings/detail ────────────────────────────────────────────────────────────────────

def section_lines(lines: list[str], heading: str) -> list[tuple[int, str]]:
    bounds = script("meeting_close").find_section(lines, heading)
    return [(i + 1, lines[i]) for i in range(*bounds)] if bounds else []


def bullet_text(line: str) -> str | None:
    match = re.match(r"^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?(.*?)\s*$", line)
    return match.group(1) if match and match.group(1) else None


# ── the agenda as rounds (the projector's slides) ─────────────────────────────────────────────

BOLD_LINE_RE = re.compile(r"^\s*(?:\*\*|__)(.+?)(?:\*\*|__)\s*:?\s*$")
HANDLE_IN_RE = re.compile(r"@([A-Za-z0-9][\w.-]*)")
OWNER_TAIL_RE = re.compile(r"\s[—-]\s*@([A-Za-z0-9][\w.-]*)\s*$")
BLOCK_BULLET_RE = re.compile(r"^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s*)?(.*?)\s*$")
SKIP_SECTIONS = {"notes", "decisions", "action items"}


def roster(root: Path | None) -> dict[str, str]:
    """handle -> name from a hive's members.md (its `handle` or `github` column, and its `name` column)."""
    out: dict[str, str] = {}
    if root is None:
        return out
    columns = None
    for line in (app_data.read_text(root / "members.md") or "").splitlines():
        if not line.strip().startswith("|"):
            continue
        cells = [c.strip().strip("`") for c in line.strip().strip("|").split("|")]
        if columns is None:
            lowered = [c.lower() for c in cells]
            handle = next((lowered.index(k) for k in ("handle", "github") if k in lowered), None)
            columns = (handle, lowered.index("name") if "name" in lowered else None)
            continue
        handle, name = columns
        if handle is None or handle >= len(cells) or set(cells[handle]) <= {"-", ":", ""}:
            continue
        key = cells[handle].lstrip("@")
        if re.match(r"^[A-Za-z0-9][\w.-]*$", key):
            out[key.lower()] = cells[name] if name is not None and name < len(cells) and cells[name] else key
    return out


def blocks_of(rows: list[tuple[int, str]], lv: app_data.Level, columns: dict, mc) -> list[dict]:
    """A round's lines as blocks, in order: headings, bold lines, bullets (with depth), plain text and tables."""
    blocks: list[dict] = []
    table: dict | None = None
    for number, line in rows:
        stripped = line.strip()
        if stripped.startswith("|"):
            cells = [c.strip() for c in stripped.strip("|").split("|")]
            if all(re.match(r"^:?-{2,}:?$", c) for c in cells if c):
                continue  # the separator row
            if table is None:
                table = {"type": "table", "line": number, "text": "", "rows": [], "private": False}
                blocks.append(table)
            table["rows"].append(cells)
            continue
        table = None
        if not stripped:
            continue
        heading = mc.HEADING_RE.match(line)
        bold = BOLD_LINE_RE.match(line)
        bullet = BLOCK_BULLET_RE.match(line)
        if heading:
            block = {"type": "heading", "text": heading.group(2)}
        elif bold:
            block = {"type": "bold", "text": bold.group(1).strip()}
        elif bullet and bullet.group(3):
            block = {"type": "bullet", "text": bullet.group(3),
                     "depth": min(len(bullet.group(1).replace("\t", "  ")) // 2, 4)}
            if bullet.group(2) is not None:
                block["done"] = bullet.group(2) != " "
            match = mc.REPORTED_RE.match(line)
            if match:
                entry = columns.get(number) or {}
                block.update({"ref": f"{match.group(1)}:{match.group(2)}", "task_level": match.group(1),
                              "text": match.group(3), "column": entry.get("column")})
            owner = OWNER_TAIL_RE.search(block["text"])
            block["owner"] = owner.group(1) if owner else None
        else:
            block = {"type": "text", "text": stripped}
        block["line"] = number
        block["private"] = private(block.get("task_level"), lv) or (
            bool(re.match(r"^\[flowie:", block["text"])) and lv.kind != "flowie")
        blocks.append(block)
    return blocks


def people_of(blocks: list[dict], names: dict[str, str]) -> list[dict]:
    """The Updates round by person: a bold line or a sub-heading naming someone (`**@ana**`, `**Ana Example**`,
    `#### @ana`) opens that person's block; a bullet ending in `— @handle` before any such line is that person's;
    the rest, before any name, is one block with no person."""
    by_name = {v.lower(): k for k, v in names.items()}
    people: list[dict] = []
    current: dict | None = None

    def person(handle: str | None, label: str) -> dict:
        for p in people:
            if (handle and p["handle"] == handle) or (not handle and not p["handle"] and p["name"] == label):
                return p
        found = {"handle": handle, "name": names.get((handle or "").lower()) or label, "blocks": []}
        people.append(found)
        return found

    for block in blocks:
        if block["type"] in ("bold", "heading"):
            label = block["text"].strip()
            m = HANDLE_IN_RE.search(label)
            handle = m.group(1) if m else by_name.get(label.lower())
            current = person(handle, label.lstrip("@") if handle else label)
            continue
        if current is None:
            owner = block.get("owner")
            target = person(owner, f"@{owner}") if owner else person(None, "")
            target["blocks"].append(block)
            continue
        current["blocks"].append(block)
    return people


def rounds_of(lines: list[str], lv: app_data.Level, columns: dict, names: dict[str, str], mc) -> list[dict]:
    """Every agenda round in order: the top headings under `## Agenda` (or, in a file without one, each `##`
    section but Notes, Decisions and Action Items), each with all its content as blocks, its kind (update, tension
    or round) and the minutes its heading states (`### Check-in (5 min)`). A numbered or prefixed heading
    (`### 4. Updates`, `### Updates:`) is still that round."""
    agenda = mc.find_section(lines, "Agenda")
    start, end = agenda if agenda else (0, len(lines))
    depth = None
    for i in range(start, end):
        h = mc.HEADING_RE.match(lines[i])
        if h and (agenda or len(h.group(1)) >= 2):
            depth = len(h.group(1)) if depth is None else min(depth, len(h.group(1)))
    rounds: list[dict] = []
    if depth is None:
        return rounds
    current = None
    for i in range(start, end):
        line = lines[i]
        h = mc.HEADING_RE.match(line)
        if h and len(h.group(1)) < depth:
            current = None
            continue
        if h and len(h.group(1)) == depth:
            name, minutes = mc.round_parts(h.group(2))
            key = name.lower()
            if not agenda and key in SKIP_SECTIONS:
                current = None
                continue
            kind = "update" if key == "updates" else "tension" if key == "tensions" else "round"
            current = {"id": f"r{i + 1}", "line": i + 1, "heading": name or h.group(2), "kind": kind,
                       "minutes": minutes, "rows": []}
            rounds.append(current)
            continue
        if current is not None:
            current["rows"].append((i + 1, line))
    for r in rounds:
        r["blocks"] = blocks_of(r.pop("rows"), lv, columns, mc)
        r["people"] = people_of(r["blocks"], names) if r["kind"] == "update" else []
    return rounds


def detail(app, ctx, query, body) -> dict:
    key = q(query, "level")
    lv = level_of(app, ctx, key)
    file = q(query, "file")
    path = meeting_path(lv, file)
    base = app.data.meeting(ctx, lv.key, file)
    mc = script("meeting_close")
    lines, _ = lines_of(path)
    roots = roots_for(app, ctx, lv)
    meeting = mc.Meeting(path, lines, "\n", False, lv.kind, roots, ctx.root or path.parent, app.home)
    columns = {entry["line"]: entry for entry in mc.reported_tasks(meeting)}

    stops: list[dict] = []
    for heading, kind in (("Updates", "update"), ("Tensions", "tension")):
        for number, line in section_lines(lines, heading):
            match = mc.REPORTED_RE.match(line)
            text = bullet_text(line)
            if text is None:
                continue
            stop = {"id": f"{kind[0]}{number}", "kind": kind, "line": number, "text": text}
            if match:
                entry = columns.get(number) or {}
                stop.update({"ref": f"{match.group(1)}:{match.group(2)}", "task_level": match.group(1),
                             "slug": match.group(2), "text": match.group(3), "column": entry.get("column"),
                             "note": entry.get("message") or None})
            owner = re.search(r"\s[—-]\s*@([A-Za-z0-9][\w.-]*)", stop["text"])
            stop["owner"] = owner.group(1) if owner else None
            stop["private"] = private(stop.get("task_level"), lv)
            stops.append(stop)

    columns_cache: dict[str, tuple] = {}

    def columns_of(level: str) -> tuple:
        if level not in columns_cache:
            root = roots.get(level)
            columns_cache[level] = mc.read_columns(root) if root is not None and root.is_dir() else mc.DEFAULT_COLUMNS
        return columns_cache[level]

    items = []
    for number, line in section_lines(lines, "Action Items"):
        match = mc.CHECKBOX_RE.match(line)
        if not match:
            continue
        item = mc.Item(line=number, text=match.group(2))
        mc.parse_item(item, columns_of)
        row = {"id": f"a{number}", "kind": "action", "line": number, "done": match.group(1) != " ",
               "text": match.group(2), "title": item.title or match.group(2), "owner": item.owner, "due": item.due,
               "task_level": item.level or None, "column": item.column or None,
               "problem": item.message if item.action == "error" else None}
        row["private"] = private(row["task_level"], lv)
        items.append(row)

    agenda = []
    current = None
    for number, line in section_lines(lines, "Agenda"):
        heading = mc.HEADING_RE.match(line)
        if heading:
            current = {"heading": heading.group(2), "lines": []}
            if mc.round_name(heading.group(2)) not in ("updates", "tensions"):
                agenda.append(current)
            continue
        text = bullet_text(line)
        if current is not None and text and current in agenda:
            hidden = bool(re.match(r"^\[flowie:", text)) and lv.kind != "flowie"
            current["lines"].append({"text": text, "private": hidden})

    notes = [line.strip() for _, line in section_lines(lines, "Notes") if line.strip()]
    decisions = [t for _, line in section_lines(lines, "Decisions") if (t := bullet_text(line))]
    # the one list of tensions (#286): this meeting's open entries of meetings/tensions.md, after the agenda's own
    # Tensions lines; an agenda line that only copies an entry (an older --prepare) is that entry
    entries, parked = tensions_here(app, lv, path)
    copies = tension_copies(entries)
    stops = [s for s in stops if not (s["kind"] == "tension" and not s.get("ref") and s["text"].lower() in copies)]
    stops += [tension_stop(e) for e in entries]

    fm = frontmatter(app_data.read_text(path) or "")
    linked = fm.get("linked_tasks") if isinstance(fm.get("linked_tasks"), list) else []
    hive_root = lv.root if lv.kind == "hive" else roots.get("hive")
    names = roster(hive_root)
    rounds = rounds_of(lines, lv, columns, names, mc)
    if entries:
        blocks = [tension_block(e) for e in entries]
        round_ = next((r for r in rounds if r["kind"] == "tension"), None)
        if round_ is None:  # no Tensions round on the agenda: the meeting's tensions still have one
            rounds.append({"id": "r0", "line": 0, "heading": "Tensions", "kind": "tension", "minutes": None,
                           "blocks": blocks, "people": []})
        else:
            round_["blocks"] = [b for b in round_["blocks"] if not (b["type"] == "bullet" and not b.get("ref")
                                                                    and b["text"].lower() in copies)] + blocks
    if ctx.screen:  # a shared screen: nothing private, ever
        for r in rounds:
            r["blocks"] = [b for b in r["blocks"] if not b["private"]]
            for person in r["people"]:
                person["blocks"] = [b for b in person["blocks"] if not b["private"]]
            r["people"] = [p for p in r["people"] if p["blocks"] or p["handle"]]
        stops = [s for s in stops if not s["private"]]
        items = [i for i in items if not i["private"]]
        for block in agenda:
            block["lines"] = [x for x in block["lines"] if not x["private"]]
        linked = [ref for ref in linked if not str(ref).startswith("flowie:")]
    start = parse_start(base.get("date"))
    series = occurrence = reason = None
    cancelled = fm.get("cancelled") not in (None, "", False)
    if cancelled and isinstance(fm.get("cancelled"), str) and fm["cancelled"] != "true":
        reason = fm["cancelled"]
    ms = script("meeting_series")
    template = base.get("template")
    if isinstance(template, str) and start is not None:
        try:  # a meeting of a series on one of its dates: the room and the time are that date's to change
            found = ms.find_series(lv.root, template)
            if ms.is_date_of(found["schedule"], start.date()):
                series, occurrence = template, start.date().isoformat()
        except (ms.Finding, ms.UsageError):
            pass
    return {
        "series": series, "occurrence": occurrence, "cancelled": cancelled, "reason": reason,
        "level": lv.key, "level_kind": lv.kind, "level_name": lv.name, "file": base["file"], "title": base["title"],
        "date": base.get("date"), "start": start.isoformat(timespec="minutes") if start else None,
        "minutes": minutes_of(base.get("duration")), "location": base.get("location"),
        "attendees": base.get("attendees") or [], "tags": base.get("tags") or [], "closed": base.get("closed"),
        "template": base.get("template"), "live": base.get("live"), "private": lv.kind == "flowie",
        "stops": stops + [i for i in items if not i["done"]],
        "agenda": agenda, "rounds": rounds, "items": items, "notes": notes, "decisions": decisions,
        "parked": [] if base.get("closed") else [{k: e[k] for k in ("id", "text", "by", "date")} for e in parked],
        "people": [{"handle": h, "name": n} for h, n in sorted(names.items(), key=lambda kv: kv[1].lower())],
        "linked_tasks": [str(ref) for ref in linked], "can_live": lv.kind == "hive", "screen": ctx.screen,
    }


# ── the level's tensions (meetings/tensions.md, meeting_tensions.py) ──────────────────────────────

def tensions_here(app, lv: app_data.Level, path: Path) -> tuple[list[dict], list[dict]]:
    """This meeting's open tensions and the level's parked ones."""
    mt = script("meeting_tensions")
    try:
        here, parked = mt.for_meeting(lv.root, path.name, app.data.today())
    except (mt.UsageError, ValueError):
        return [], []
    return [asdict(e) for e in here], [asdict(e) for e in parked]


def tension_copies(entries: list[dict]) -> set[str]:
    """How an agenda line that copies an entry reads (`{text} — @handle`, or the text alone), lower case."""
    out = set()
    for e in entries:
        out.add(e["text"].lower())
        if e["by"]:
            out.add(f"{e['text']} — @{e['by']}".lower())
            out.add(f"{e['text']} - @{e['by']}".lower())
    return out


def tension_stop(e: dict) -> dict:
    return {"id": e["id"], "kind": "tension", "line": 0, "text": e["text"], "by": e["by"], "date": e["date"],
            "owner": None, "entry": True, "private": False}


def tension_block(e: dict) -> dict:
    return {"type": "bullet", "text": e["text"], "depth": 0, "line": 0, "key": e["id"], "tension": e["id"],
            "by": e["by"], "owner": None, "private": False}


def tension_write(app, ctx, query, body) -> dict:
    """A tension at a level, through meeting_tensions.py: `text` (for the meeting `file`, a `series`, or parked with
    `draft: true`), or `action: park|bring` with the tension's `id` (bring: for the meeting `file`)."""
    lv = level_of(app, ctx, body.get("level"))
    if lv.kind not in ("project", "flowie", "hive"):
        raise DataError(400, "tensions live at the project, the flowie or a hive")
    action = body.get("action") or "add"
    if action not in ("add", "park", "bring"):
        raise DataError(400, "action is add, park or bring")
    if ctx.screen and action != "add":
        raise DataError(403, "not on a shared screen: park a tension from your own window")
    file = body.get("file")
    stem = meeting_path(lv, file).stem if file is not None else None
    mt = script("meeting_tensions")
    with app.engine.locked(app.sync_key(lv)):
        try:
            if action == "add":
                if body.get("draft") is not None and not isinstance(body.get("draft"), bool):
                    raise DataError(400, "draft is true or false")
                series = body.get("series")
                if series is not None and not isinstance(series, str):
                    raise DataError(400, "series must be a series slug")
                # a tension for a meeting belongs to that meeting, not to the project this window happens to be in
                # (#310: a team meeting's tension got the open project's card)
                card = (app.data.card_of(ctx.root)[0]
                        if ctx.root is not None and lv.kind != "project" and stem is None else None)
                result = mt.add(lv.root, one_line(body.get("text"), "text", mt.TEXT_MAX), app.data.handle(),
                                app.data.today().isoformat(), card, None if body.get("draft") else stem,
                                None if body.get("draft") or stem else series, body.get("draft") is True)
            elif action == "park":
                result = mt.park(lv.root, body.get("id"))
            else:
                result = mt.bring(lv.root, body.get("id"), stem)
        except mt.Finding as exc:
            raise DataError(404 if "no tension" in str(exc) else 409, str(exc), str(exc)) from exc
        except (mt.UsageError, ValueError) as exc:
            raise DataError(400, str(exc)) from exc
        sync = record(app, lv, result["written"], f"meeting: tension {action}", "live" if lv.kind == "hive" else None) \
            if result["written"] else {"sync": "none", "needs_push": False}
    app.data.invalidate(lv)
    app.poll([lv])
    return {"level": lv.key, "action": action, "tension": result["tension"], **sync}


# ── live meetings ───────────────────────────────────────────────────────────────────────────────

def live_folder(lv: app_data.Level, path: Path) -> Path:
    return lv.root / "app" / "live" / path.stem


def read_live(lv: app_data.Level, path: Path) -> list[dict]:
    """Every person's events, merged in time order; each with its `by` (the file's handle) and a stable `id`."""
    folder = live_folder(lv, path)
    events = []
    for log in sorted(folder.glob("*.jsonl")) if folder.is_dir() else []:
        if not HANDLE_RE.match(log.stem):
            continue
        for n, line in enumerate((app_data.read_text(log) or "").splitlines(), start=1):
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if not isinstance(row, dict) or row.get("kind") not in KINDS:
                continue
            text = row.get("text")
            event = {"id": f"{log.stem}:{n}", "by": log.stem, "at": str(row.get("at") or ""), "kind": row["kind"]}
            if isinstance(text, str):
                event["text"] = text[:TEXT_MAX]
            for name in ("item", "of", "ref", "outcome", "who", "how", "owner"):
                if isinstance(row.get(name), str):
                    event[name] = row[name]
            if row["kind"] == "minutes":
                event["items"] = minutes_items(row.get("items"))
            if isinstance(row.get("on"), bool):
                event["on"] = row["on"]
            if row.get("update") is True:  # a note that is an update said in the room (#310)
                event["update"] = True
            events.append(event)
    events.sort(key=lambda e: (e["at"], e["by"], int(e["id"].rsplit(":", 1)[1])))
    return events


def minutes_items(raw) -> list[dict]:
    """A minutes event's items cut to their shape: an agenda stop or round id and at most four short lines each."""
    out = []
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict) or not isinstance(item.get("stop"), str):
            continue
        stop = item["stop"]
        if not (STOP_RE.match(stop) or ROUND_RE.match(stop)):
            continue
        lines = [" ".join(t.split())[:300] for t in item.get("summary") or [] if isinstance(t, str) and t.strip()]
        if lines:
            out.append({"stop": stop, "summary": lines[:4]})
    return out[:80]


def consent(app, lv: app_data.Level) -> dict:
    if lv.kind != "hive":
        return {"person": False, "live": False, "everything": False, "presence": False}
    person = app_sync.person_allows(app.home, lv.org_repo)
    return {"person": person, "live": person, "everything": app_sync.person_allows_all(app.home, lv.org_repo),
            "presence": app_sync.person_presence(app.home)}


def undone_ids(events: list[dict]) -> set[str]:
    """The events their own author took back (#297): an `undo` names one of that person's own lines by its id; the
    `task` event that recorded a task made from such a line goes with it."""
    undone = {e["of"] for e in events if e["kind"] == "undo" and e.get("of") and e["of"].split(":")[0] == e["by"]}
    undone |= {e["id"] for e in events if e["kind"] == "task" and e.get("of") in undone}
    return undone


def merge_live(events: list[dict]) -> dict:
    undone = undone_ids(events)
    events = [e for e in events if e["id"] not in undone and e["kind"] != "undo"]
    here: dict[str, bool] = {}
    settled: dict[str, dict] = {}
    presenting: dict[str, bool] = {}
    positions: dict[str, dict] = {}
    tasks: dict[str, str] = {}
    made: dict[str, list[str]] = {}
    started = ended = None
    recording = None
    heard: dict[str, dict] = {}
    minutes: list[dict] = []
    lists: dict[str, list] = {kind: [] for kind in TEXT_KINDS}
    for e in events:
        kind = e["kind"]
        if kind == "recording":
            if e.get("on", True):
                recording = {"by": e["by"], "since": e["at"]}
            elif recording is not None and recording["by"] == e["by"]:
                recording = None
        elif kind == "heard" and e.get("who"):
            key = e["who"].lower()
            first = heard.get(key, {}).get("since", e["at"])
            if key not in heard or e.get("how") == "voice-profile" or heard[key]["how"] != "voice-profile":
                heard[key] = {"who": e["who"], "how": e.get("how") or "introduced", "by": e["by"], "since": first}
        elif kind == "join":
            here[e["by"]] = True
        elif kind == "leave":
            here[e["by"]] = False
            presenting[e["by"]] = False
        elif kind == "present":
            presenting[e["by"]] = bool(e.get("on", True))
        elif kind == "goto" and e.get("item"):
            positions[e["by"]] = {"item": e["item"], "at": e["at"]}
        elif kind == "start":
            started, ended = started or e["at"], None
        elif kind == "end":
            ended = e["at"]
        elif kind == "outcome" and e.get("of") and e.get("outcome") in OUTCOMES:
            # a tension settled live (#297): the newest word on it counts; --close confirms it
            settled[e["of"]] = {k: e[k] for k in ("id", "by", "at", "outcome", "text") if k in e}
        elif kind == "task" and e.get("of") and e.get("ref"):
            tasks[e["of"]] = e["ref"]  # the newest; a tension can have several, all in made[]
            made.setdefault(e["of"], []).append(e["ref"])
        elif kind == "minutes" and e.get("items"):
            minutes = e["items"]  # the newest pass counts
        elif kind in lists and e.get("text"):
            lists[kind].append({k: e[k] for k in ("id", "by", "at", "text", "of", "update", "owner", "who") if k in e})
    on = [h for h, v in presenting.items() if v]
    presenter = None
    if on:  # the one who started presenting last
        presenter = max(on, key=lambda h: max(e["at"] for e in events if e["by"] == h and e["kind"] == "present"))
    consents = []
    for e in events:
        if e["kind"] == "consent" and e.get("text") in ("yes", "no"):
            who = e.get("who") or e["by"]
            consents.append({"who": who, "by": e["by"], "answer": e["text"], "at": e["at"],
                             "how": "tap" if who == e["by"] else "voice"})
    task_events = {e["of"]: e["id"] for e in events if e["kind"] == "task" and e.get("of")}
    for row in lists["action"]:  # an action item is one task
        row["task"] = tasks.get(row["id"])
        if row["task"]:
            row["task_event"] = task_events.get(row["id"])
    for row in lists["tension"]:  # a tension talked through can end in several (an older app's live `t:` line)
        row["tasks"] = made.get(row["id"], [])
        row["task"] = tasks.get(row["id"])
    # what each tension came to (#288): the tasks made from it, and the decisions and actions said while it was the
    # one talked about (`of`), so the view lists them under it
    outcomes: dict[str, dict] = {}
    legacy = {t["id"] for t in lists["tension"]}
    for of, refs in made.items():
        if (of.startswith("t") and STOP_RE.match(of)) or of in legacy:
            outcomes.setdefault(of, {"tasks": [], "decisions": [], "actions": []})["tasks"] = list(dict.fromkeys(refs))
    for kind, key in (("decision", "decisions"), ("action", "actions")):
        for row in lists[kind]:
            if row.get("of"):
                got = outcomes.setdefault(row["of"], {"tasks": [], "decisions": [], "actions": []})
                got[key].append(row)
                if row.get("task") and row["task"] not in got["tasks"]:  # an action said about it became a task
                    got["tasks"].append(row["task"])
    return {"here": sorted(h for h, v in here.items() if v), "presenter": presenter,
            "position": positions.get(presenter) if presenter else None, "positions": positions,
            "state": "ended" if ended else "running" if started else "idle", "started": started, "ended": ended,
            "notes": lists["note"], "actions": lists["action"], "decisions": lists["decision"],
            "tensions": lists["tension"], "tasks": tasks, "made": made, "outcomes": outcomes, "settled": settled,
            "made_by": {e["ref"]: {"event": e["id"], "by": e["by"]} for e in events if e["kind"] == "task" and e.get("ref")},
            "undone": len(undone), "digest": lists["digest"], "recording": recording, "consents": consents,
            "heard": sorted(heard.values(), key=lambda h: h["since"]), "minutes": minutes}


def live_state(app, ctx, query, body) -> dict:
    lv = level_of(app, ctx, q(query, "level"))
    path = meeting_path(lv, q(query, "file"))
    if lv.kind != "hive":
        return {"level": lv.key, "file": path.name, "available": False, "me": app.data.handle(),
                "consent": consent(app, lv), "events": [], **merge_live([]), "task_info": {}}
    events = read_live(lv, path)
    merged = merge_live(events)
    refs = [ref for refs in merged["made"].values() for ref in refs]
    return {"level": lv.key, "file": path.name, "meeting": path.stem, "available": True, "me": app.data.handle(),
            "consent": consent(app, lv), "events": events[-500:], **merged,
            "task_info": task_info(app, ctx, lv, refs)}


def task_info(app, ctx, lv: app_data.Level, refs: list[str]) -> dict:
    """Each task a meeting names, as its board has it now: level, title, owner and column, or `missing` when no file
    has that slug (#286). A flowie task is the person's own: never on a shared screen."""
    tk = script("tasks")
    roots = roots_for(app, ctx, lv)
    out: dict[str, dict] = {}
    for ref in dict.fromkeys(refs):
        level, _, slug = ref.partition(":")
        root = roots.get(level)
        if root is None or not REF_RE.match(ref):
            continue
        try:
            path = tk.locate(root / "tasks", slug)
        except (tk.Finding, OSError):
            out[ref] = {"level": level, "missing": True}
            continue
        fm = tk.frontmatter(app_data.read_text(path) or "")
        out[ref] = {"level": level, "title": str(fm.get("title") or slug), "owner": fm.get("owner") or None,
                    "column": path.parent.name, "missing": False}
    return out


def append_live(app, lv: app_data.Level, path: Path, row: dict) -> dict:
    """One line in the person's own live file, through the sync engine (category `live`)."""
    handle = app.data.handle()
    if not handle or not HANDLE_RE.match(handle):
        raise DataError(409, "no roster handle: set flowie_handle in ~/.neuroflow/user.yaml (/flowie) to take part live")
    key = app.sync_key(lv)
    if key not in app.engine.repos:
        app.refresh_repos()
    if key not in app.engine.repos:
        raise DataError(409, f"{lv.key} is not a git repository the app syncs: live meetings need the hive's clone")
    rel = f"app/live/{path.stem}/{handle}.jsonl"
    try:
        sync = app.engine.append(key, rel, row, "live")
    except ValueError as exc:
        raise DataError(400, str(exc)) from exc
    count = len((app_data.read_text(lv.repo / rel) or "").splitlines())
    app.data.invalidate(lv)
    app.poll([lv])
    return {"event": {"id": f"{handle}:{count}", "by": handle, **row}, "sync": sync.get("sync"),
            "needs_push": bool(sync.get("needs_push"))}


def live_append(app, ctx, query, body) -> dict:
    lv = level_of(app, ctx, body.get("level"))
    path = meeting_path(lv, body.get("file"))
    if lv.kind != "hive":
        raise DataError(400, "live meetings are team meetings: a hive meeting (/meeting --live works at every level)")
    if frontmatter(app_data.read_text(path) or "").get("closed"):
        raise DataError(409, "this meeting is closed")
    kind = body.get("kind")
    if kind not in KINDS or kind in ("task", "minutes"):
        raise DataError(400, f"kind is one of {', '.join(k for k in KINDS if k not in ('task', 'minutes'))}")
    if kind == "tension":  # one list of tensions (#286): a line in meetings/tensions.md, for this meeting
        return tension_write(app, ctx, query, {"level": lv.key, "file": path.name, "text": body.get("text")})
    row: dict = {"v": 1, "at": utc_iso(app), "kind": kind}
    if kind in TEXT_KINDS:
        row["text"] = one_line(body.get("text"), "text")
        if kind == "consent":
            if row["text"] not in ("yes", "no"):
                raise DataError(400, "a consent is yes or no")
            who = body.get("who")
            if who is not None:  # a spoken answer the recording window heard, for that person
                if not isinstance(who, str) or not who.strip() or len(who) > 80:
                    raise DataError(400, "who is the name or handle heard")
                row.update({"who": who.strip().lstrip("@"), "how": "voice"})
        of = body.get("of")
        if of is not None:  # the tension (or agenda item, or round) it was said about: listed under it (#288)
            if not isinstance(of, str) or not (STOP_RE.match(of) or ROUND_RE.match(of) or EVENT_ID_RE.match(of)):
                raise DataError(400, "of must be an agenda stop, a round or a live event id")
            row["of"] = of
        if kind == "note" and body.get("update") is True:  # an update said in the room: it joins the Updates (#310)
            row["update"] = True
            # whose update it is: their handle, or a guest's name — it goes under that person's block (#313)
            owner, who = body.get("owner"), body.get("who")
            if owner is not None:
                if not isinstance(owner, str) or not HANDLE_RE.match(owner.strip().lstrip("@")):
                    raise DataError(400, "owner is a handle")
                row["owner"] = owner.strip().lstrip("@").lower()
            elif who is not None:
                if not isinstance(who, str) or not who.strip() or len(who) > 80 or not NAME_HEARD_RE.match(who.strip()):
                    raise DataError(400, "who is the name of the person whose update it is")
                row["who"] = who.strip().lstrip("@")
    elif kind == "goto":
        item = body.get("item")
        if not isinstance(item, str) or not (STOP_RE.match(item) or SLIDE_RE.match(item)):
            raise DataError(400, "item must be an agenda stop id (u12, t14, a20) or a projector slide (r12, r12-ana)")
        row["item"] = item
    elif kind == "present":
        row["on"] = body.get("on") is not False
    elif kind == "outcome":  # a tension settled while the team talks it through (#297); --close confirms it
        of, outcome = body.get("of"), body.get("outcome")
        if not isinstance(of, str) or not ((STOP_RE.match(of) and of.startswith("t")) or EVENT_ID_RE.match(of)):
            raise DataError(400, "of must be the tension an outcome is for")
        if outcome not in OUTCOMES:
            raise DataError(400, f"outcome is one of {', '.join(OUTCOMES)}")
        row.update({"of": of, "outcome": outcome})
        if outcome == "decision" and isinstance(body.get("text"), str) and body["text"].strip():
            row["text"] = one_line(body["text"], "decision", 500)
    elif kind == "recording":
        row["on"] = body.get("on") is not False
    elif kind == "heard":  # a participant the recording heard: shown with the people, never a presence
        who, how = body.get("who"), body.get("how")
        if not isinstance(who, str) or not who.strip().lstrip("@") or len(who) > 80 or not NAME_HEARD_RE.match(who.strip()):
            raise DataError(400, "who is the handle or the name heard")
        if how not in HEARD_HOW:
            raise DataError(400, f"how is one of {', '.join(HEARD_HOW)}")
        row.update({"who": who.strip().lstrip("@"), "how": how})
    elif kind == "undo":  # take back one of your own lines (#297); a task made from it goes to the archive
        return undo_live(app, ctx, lv, path, body.get("of"))
    answer = append_live(app, lv, path, row)
    if kind == "action":  # an action is a task at once, in the hive inbox, its owner's when it has one (#285, #312)
        mc = script("meeting_close")
        item = mc.Item(line=0, text=row["text"])
        mc.parse_item(item, lambda _level: mc.DEFAULT_COLUMNS, "hive")
        if item.action != "error":
            fields = {"title": item.title, **({"owner": item.owner} if item.owner else {}),
                      **({"due": item.due} if item.due else {})}
            note = item_note(app, lv, path, row.get("of"))
            if note:
                fields["meeting_note"] = note
            try:
                answer["task"] = make_task(app, ctx, lv, path, lv, fields, answer["event"]["id"], None)
            except DataError as exc:
                answer["task_error"] = exc.message if hasattr(exc, "message") else str(exc)
        elif item.action == "error":
            answer["task_error"] = item.message
    return answer


def undo_live(app, ctx, lv: app_data.Level, path: Path, of) -> dict:
    """An `undo` of one of the person's own live lines (a note, an action, a decision, an outcome, or the record of a
    task made at the meeting). A task the line made is moved to the archive through tasks.py — never deleted — so a
    wrong line leaves nothing open on the board; the board's history keeps it."""
    me = app.data.handle()
    if not isinstance(of, str) or not EVENT_ID_RE.match(of):
        raise DataError(400, "of must be a live line's id (handle:number)")
    if of.split(":")[0] != me:
        raise DataError(403, "you can take back only your own lines")
    events = read_live(lv, path)
    target = next((e for e in events if e["id"] == of), None)
    if target is None or target["kind"] not in ("note", "action", "decision", "outcome", "task", "digest"):
        raise DataError(404, "no such line of yours in this meeting")
    if of in undone_ids(events):
        raise DataError(409, "that line was taken back already")
    refs = [target["ref"]] if target["kind"] == "task" and target.get("ref") else         [e["ref"] for e in events if e["kind"] == "task" and e.get("of") == of and e.get("ref")]
    answer = append_live(app, lv, path, {"v": 1, "at": utc_iso(app), "kind": "undo", "of": of})
    answer["archived"] = []
    tk = script("tasks")
    for ref in refs:
        level, _, slug = ref.partition(":")
        if level != "hive":
            continue
        with app.engine.locked(app.sync_key(lv)):
            try:
                move = tk.move("hive", lv.root, slug, "archive", app.data.today().isoformat(), commit=False,
                               home=app.home)
            except (tk.Finding, tk.UsageError):
                continue
            if move.moved:
                row = asdict(move)
                record(app, lv, [row["path_from"], row["path_to"]], f"tasks: move {slug} → archive (taken back)", "task")
                answer["archived"].append(ref)
        app.data.invalidate(lv)
    return answer


def item_note(app, lv: app_data.Level, path: Path, of: str | None) -> str | None:
    """The meeting note of a task said about an agenda stop: which tension or update it came from (#313: a task from an
    update read "from the tension"); none for a round."""
    if not of or ROUND_RE.match(of):
        return None
    lines, _ = lines_of(path)
    if TENSION_RE.match(of) or (STOP_RE.match(of) and of.startswith("t")) or EVENT_ID_RE.match(of):
        return f"from the tension: {tension_text(app, lv, path, of)}"[:300]
    if STOP_RE.match(of) and of.startswith("u"):
        return f"from the update: {tension_text(app, lv, path, of)}"[:300]
    return None


def tension_text(app, lv: app_data.Level, path: Path, of: str) -> str:
    """The words of the tension an id names: an entry of tensions.md, an agenda line or a live line."""
    if TENSION_RE.match(of):
        entries, _ = tensions_here(app, lv, path)
        return next((e["text"] for e in entries if e["id"] == of), of)
    if STOP_RE.match(of):
        lines, _ = lines_of(path)
        number = int(of[1:])
        return bullet_text(lines[number - 1]) if 0 < number <= len(lines) else of
    return next((e.get("text") or of for e in read_live(lv, path) if e["id"] == of), of)


# ── POST /api/meetings/task ─────────────────────────────────────────────────────────────────────

def record(app, lv: app_data.Level, paths: list[str], message: str, category: str | None, own: bool = False) -> dict:
    key = app.sync_key(lv)
    if key not in app.engine.repos:
        app.refresh_repos()
    if key not in app.engine.repos:
        return {"sync": "local", "needs_push": False}
    prefix = ".neuroflow/" if lv.kind == "project" else ""
    result = app.engine.record(key, [prefix + p for p in paths], message, category, own)
    return {"sync": result.get("sync"), "needs_push": bool(result.get("needs_push"))}


def task_from_item(app, ctx, query, body) -> dict:
    """A task from a meeting item, written by tasks.py add with the meeting keys; it waits like any new task. A hive
    meeting's task goes to that hive's inbox and nowhere else (#289): the board and column asked for do not count."""
    meeting_lv = level_of(app, ctx, body.get("level"))
    path = meeting_path(meeting_lv, body.get("file"))
    target = meeting_lv if meeting_lv.kind == "hive" else level_of(app, ctx, body.get("task_level") or meeting_lv.key)
    fields: dict = {"title": one_line(body.get("title"), "title", 200)}
    for name in ("owner", "due", "meeting_item", "meeting_note"):
        value = body.get(name)
        if value not in (None, ""):
            fields[name] = value
    item = body.get("item")
    if item is not None and (not isinstance(item, str) or not (STOP_RE.match(item) or EVENT_ID_RE.match(item))):
        raise DataError(400, "item must be an agenda stop or a live event id")
    column = body.get("column")
    return make_task(app, ctx, meeting_lv, path, target, fields, item, column if isinstance(column, str) else None)


def make_task(app, ctx, meeting_lv: app_data.Level, path: Path, target: app_data.Level, fields: dict,
              item: str | None, column: str | None) -> dict:
    """One task out of a meeting, through tasks.py add: its `source` is the meeting file, so --close finds it as
    `exists`; in a hive meeting it goes to the hive inbox; elsewhere into `ready` when it has an owner (the meeting
    decided who does it, #282), else `inbox`. A live meeting's item gets a `task` event naming it."""
    tk = script("tasks")
    if meeting_lv.kind == "hive":
        target, column = meeting_lv, "inbox"
    elif column is None and fields.get("owner") and "ready" in tk.columns_of(target.root / "tasks"):
        column = "ready"
    fields = dict(fields)
    if target.kind != "project" and ctx.root is not None:
        card, _, _ = app.data.card_of(ctx.root)
        if card:
            fields["project"] = card
    fm = frontmatter(app_data.read_text(path) or "")
    title = str(fm.get("title") or path.stem)
    when = str(fm.get("date") or "")[:10]
    notes = f"From meeting {json.dumps(title, ensure_ascii=False)}" + (f" ({when})." if when else ".")
    key = app.sync_key(target)
    today = app.data.today().isoformat()
    with app.engine.locked(key):
        try:
            change = tk.add(target.kind, target.root, fields, today, column, notes, commit=False,
                            source=f"{meeting_lv.kind}:meetings/{path.name}")
        except tk.Finding as exc:
            raise DataError(409, str(exc), str(exc)) from exc
        except tk.UsageError as exc:
            raise DataError(400, str(exc)) from exc
        result = asdict(change)
        sync = record(app, target, [result["path"]], f"tasks: add {result['slug']} (meeting {path.stem})", "task")
    ref = f"{target.kind}:{result['slug']}"
    app.data.invalidate(target)
    app.poll([target])
    if item and meeting_lv.kind == "hive" and live_folder(meeting_lv, path).is_dir() and target.kind != "flowie":
        try:  # the others see that this item has its task (a flowie task stays the person's own)
            append_live(app, meeting_lv, path, {"v": 1, "at": utc_iso(app), "kind": "task", "of": item, "ref": ref})
        except DataError:
            pass
    return {**result, **sync, "ref": ref, "task_level": target.key}


# ── POST /api/meetings/close ────────────────────────────────────────────────────────────────────

def hhmm(at: str) -> str:
    try:
        return datetime.fromisoformat(at.replace("Z", "+00:00")).astimezone().strftime("%H:%M")
    except ValueError:
        return "--:--"


def insert_lines(lines: list[str], heading: str, new: list[str], level: int = 2, parent: str | None = None) -> list[str]:
    """`new` at the end of the section `heading` (made at the end of `parent`, or of the file, when missing); a line
    already there is not added twice, so closing twice merges once."""
    mc = script("meeting_close")
    lines = list(lines)
    bounds = mc.find_section(lines, heading)
    if bounds is None:
        if parent is not None and mc.find_section(lines, parent) is None:
            lines += ["", f"## {parent}", ""]
        at = mc.find_section(lines, parent)[1] if parent is not None else len(lines)
        while at > 0 and not lines[at - 1].strip():
            at -= 1
        lines[at:at] = ["", f"{'#' * level} {heading}", ""]
        bounds = mc.find_section(lines, heading)
    start, end = bounds
    have = {line.strip() for line in lines[start:end]}
    todo = [line for line in new if line.strip() not in have]
    if not todo:
        return lines
    at = end
    while at > start and not lines[at - 1].strip():
        at -= 1
    blank = [""] if at == start else []
    lines[at:at] = blank + todo + ([""] if at < len(lines) and lines[at].strip() else [])
    return lines


def update_blocks(lines: list[str], updates: list[dict], names: dict[str, str] | None = None) -> list[str]:
    """Updates said in the room, each under the block of the person whose update it is (#313): after the last line
    of their `**@handle**` (or `**Name**`) block in the agenda's Updates round, or in a new block for them at its end.
    An update nobody owns keeps the older form, at the end with who recorded it. A line already there is not added
    again, so closing twice merges once."""
    mc = script("meeting_close")
    lines = list(lines)
    order: list[str] = []
    by_person: dict[str, list[str]] = {}
    loose: list[str] = []
    for n in sorted(updates, key=lambda n: n["at"]):
        key = f"@{n['owner']}" if n.get("owner") else (n.get("who") or "")
        if key:
            if key not in by_person:
                order.append(key)
            by_person.setdefault(key, []).append(f"- {n['text']}")
        else:
            loose.append(f"- {n['text']} — @{n['by']}")
    if by_person and mc.find_section(lines, "Updates") is None:
        lines = insert_lines(lines, "Updates", ["_"], 3, "Agenda")  # the round, made where it belongs
        at = next(i for i, line in enumerate(lines) if line.strip() == "_")
        del lines[at]
    for key in order:
        start, end = mc.find_section(lines, "Updates")
        # a member's block is headed by their handle or by their name on the roster
        labels = [key] + ([names[key[1:].lower()]] if key.startswith("@") and names and key[1:].lower() in names else [])
        head = re.compile(r"^\s*(?:\*\*|__)\s*(?:" + "|".join(re.escape(x) for x in labels) + r")\s*(?:\*\*|__)\s*:?\s*$",
                          re.IGNORECASE)
        at = next((i for i in range(start, end) if head.match(lines[i])), None)
        have = {line.strip() for line in lines[start:end]}
        todo = [line for line in by_person[key] if line.strip() not in have]
        if not todo:
            continue
        if at is None:  # a new block for this person (a guest, or a member with no prepared updates)
            tail = end
            while tail > start and not lines[tail - 1].strip():
                tail -= 1
            label = key if key.startswith("@") else names.get(key.lower(), key) if names else key
            lines[tail:tail] = ["", f"**{label}**"] + todo + ([""] if tail < len(lines) and lines[tail].strip() else [])
            continue
        last = at  # the block ends at the next bold line, heading or the round's end
        i = at + 1
        while i < end and not BOLD_LINE_RE.match(lines[i]) and not lines[i].startswith("#"):
            if lines[i].strip():
                last = i
            i += 1
        lines[last + 1:last + 1] = todo
    if loose:
        found = mc.find_section(lines, "Updates")
        first = next((i for i in range(*found) if BOLD_LINE_RE.match(lines[i])), None) if found else None
        if first is None:
            lines = insert_lines(lines, "Updates", loose, 3, "Agenda")
        else:  # before the first person's block, so it never reads as theirs
            at = first
            while at > found[0] and not lines[at - 1].strip():
                at -= 1
            lines[at:at] = ([] if re.match(r"^\s*[-*+]\s", lines[at - 1]) else [""]) + loose
    return lines


def minutes_lines(minutes: list[dict], stops: dict[str, str]) -> list[str]:
    """The final pass's minutes as Notes: each agenda stop talked about, in bold, and its few lines (#313)."""
    out: list[str] = []
    for item in minutes:
        title = " ".join((stops.get(item["stop"]) or item["stop"]).split())
        title = re.sub(r"^\d+[.)]\s*", "", title)[:90]
        out += ([""] if out else []) + [f"**{title}**"] + [f"- {line}" for line in item["summary"]]
    return out


def merged_lines(lines: list[str], live: dict, records: list[str] | None = None,
                 more_decisions: list[str] | None = None, legacy: dict[str, str] | None = None,
                 stops: dict[str, str] | None = None, names: dict[str, str] | None = None) -> tuple[list[str], dict]:
    """The meeting file with the live events in place: updates under their person, notes, decisions, action items
    (done when a task exists) and the tensions with what they came to (`records`, and an older app's live tensions
    with their `legacy` outcome). With the final pass's minutes, Notes get a short summary per agenda stop instead of
    the running digest, which stays in the live files (#313); `stops` names each stop for them."""
    legacy = legacy or {}
    updates = [n for n in live["notes"] if n.get("update")]
    minutes = minutes_lines(live.get("minutes") or [], stops or {})
    digest = [] if minutes else [(d["at"], f"[{hhmm(d['at'])}] {d['text']} — live") for d in live.get("digest", [])]
    # in the order they were said, to the second (#310: a sort by the line's text put one minute's lines in A-Z order)
    notes = [line for _, line in sorted([(n["at"], f"[{hhmm(n['at'])}] {n['text']} — @{n['by']}")
                                         for n in live["notes"] if not n.get("update")] + digest,
                                        key=lambda pair: pair[0])]
    if minutes:
        notes = minutes + ([""] + notes if notes else [])
    decisions = [f"- {d['text']}" for d in live["decisions"]] + [f"- {d}" for d in more_decisions or []]
    actions = [f"- [x] {a['text']} ({a['task']})" if a.get("task") else f"- [ ] {a['text']}" for a in live["actions"]]
    tensions = [f"- {t['text']} — @{t['by']}" + (f" ({', '.join(t['tasks'])})" if t.get("tasks") else "")
                + (f" → {legacy[t['id']]}" if t["id"] in legacy else "") for t in live["tensions"]]
    tensions += records or []
    out = lines
    if updates:  # beside the prepared ones, under the person whose update it is (#310, #313)
        out = update_blocks(out, updates, names)
    if tensions:
        out = insert_lines(out, "Tensions", tensions, 3, "Agenda")
    if notes:
        out = insert_lines(out, "Notes", notes)
    if decisions:
        out = insert_lines(out, "Decisions", decisions)
    if actions:
        out = insert_lines(out, "Action Items", actions)
    return out, {"notes": len([n for n in notes if n.startswith("[")]), "updates": len(updates),
                 "minutes": len(live.get("minutes") or []), "decisions": len(live["decisions"]),
                 "actions": len(actions), "tensions": len(live["tensions"])}


def with_attendees(lines: list[str], heard: list[dict], names: dict[str, str]) -> list[str]:
    """`attendees:` of a meeting closed with an empty list gets the people the recording heard (#313): a member by
    name and handle, a guest by the name heard. A list someone wrote stays as it is."""
    if not heard or not lines or lines[0].strip() != "---":
        return lines
    end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), None)
    if end is None:
        return lines
    at = next((i for i in range(1, end) if re.match(r"^attendees:\s*(\[\s*\])?\s*$", lines[i])), None)
    if at is None or (not lines[at].rstrip().endswith("[]") and at + 1 < end and lines[at + 1].startswith((" ", "-"))):
        return lines
    rows, seen = [], set()
    for h in heard:
        who = h["who"].strip().lstrip("@")
        handle = who.lower() if who.lower() in names else None
        key = (handle or who).lower()
        if key in seen:
            continue
        seen.add(key)
        name = names.get(handle, handle) if handle else who
        rows.append(f"  - name: {json.dumps(name, ensure_ascii=False)}")
        if handle:
            rows.append(f"    handle: {handle}")
    return lines[:at] + ["attendees:"] + rows + lines[at + 1:]


def tension_list(entries: list[dict], live: dict) -> list[dict]:
    """The tensions a close gives an outcome: this meeting's entries of tensions.md and an older app's live `t:`
    lines, each with the tasks made from it and the decisions said about it."""
    out = []
    for e in entries:
        got = live["outcomes"].get(e["id"], {})
        out.append({"id": e["id"], "text": e["text"], "by": e["by"], "legacy": False, "tasks": got.get("tasks", []),
                    "decisions": [d["text"] for d in got.get("decisions", [])], "settled": live["settled"].get(e["id"])})
    for t in live["tensions"]:
        got = live["outcomes"].get(t["id"], {})
        out.append({"id": t["id"], "text": t["text"], "by": t["by"], "legacy": True, "tasks": t.get("tasks", []),
                    "decisions": [d["text"] for d in got.get("decisions", [])], "at": t.get("at", ""),
                    "settled": live["settled"].get(t["id"])})
    return out


def settled_choices(tensions: list[dict], choices: dict[str, dict]) -> dict[str, dict]:
    """The outcomes settled live (#297) for the tensions the close was not given one for: the close confirms them. A
    decision settled without its words counts only when decisions were said about the tension."""
    out = dict(choices)
    for t in tensions:
        got = t.get("settled")
        if t["id"] in out or not got:
            continue
        text = got.get("text") or None
        if got["outcome"] == "decision" and not text and not t["decisions"]:
            continue
        if got["outcome"] == "tasks" and not t["tasks"]:
            continue
        out[t["id"]] = {"outcome": got["outcome"], "text": text}
    return out


def tension_choices(body: dict, tensions: list[dict]) -> dict[str, dict]:
    """`tensions: [{id, outcome, text?}]` checked: an outcome of OUTCOMES for a tension of this meeting; a decision
    needs its words unless decisions were said about it live."""
    given = body.get("tensions") or []
    if not isinstance(given, list):
        raise DataError(400, "tensions is a list of {id, outcome, text?}")
    known = {t["id"]: t for t in tensions}
    out: dict[str, dict] = {}
    for row in given:
        if not isinstance(row, dict) or row.get("id") not in known or row.get("outcome") not in OUTCOMES:
            raise DataError(400, f"each tension is {{id, outcome: {'|'.join(OUTCOMES)}, text?}} for a tension of this meeting")
        text = row.get("text")
        text = one_line(text, "decision", 500) if isinstance(text, str) and text.strip() else None
        if row["outcome"] == "decision" and not text and not known[row["id"]]["decisions"]:
            raise DataError(400, f"say the decision on “{known[row['id']]['text']}”")
        out[row["id"]] = {"outcome": row["outcome"], "text": text}
    return out


def outcome_words(tension: dict, choice: dict) -> str | None:
    """How tensions.md and the meeting file record what a tension came to; None while it stays open."""
    kind = choice["outcome"]
    if kind == "decision":
        return "decision: " + (choice["text"] or "; ".join(tension["decisions"]))
    if kind == "tasks":
        return "tasks: " + ", ".join(tension["tasks"]) if tension["tasks"] else "tasks"
    if kind == "info":
        return "information only"
    return None


def rel_to(path: str | Path, roots: list[Path]) -> str:
    target = Path(path).resolve()
    for root in roots:
        try:
            return target.relative_to(root.resolve()).as_posix()
        except ValueError:
            continue
    return Path(path).name


def waiting_at_close(app, lv: app_data.Level, path: Path) -> dict:
    """What the recordings of this meeting on this machine still propose (#305): every proposal nobody answered yet,
    the final pass's included, so the close shows them before it writes; whether a final pass still runs; and whether
    this machine recorded the meeting at all (the close then offers the person their own voice profile)."""
    ma, ml = script("meeting_audio"), script("meeting_live")
    root = ma.audio_dir(app.home)
    waiting, running, recorded = [], False, False
    try:
        import app_area_audio as audio  # noqa: PLC0415 — loaded by app_areas before any route runs
        finalizing = audio.extracting(app).finalizing
    except Exception:  # noqa: BLE001
        finalizing = set()
    for folder in sorted(root.iterdir()) if root.is_dir() else []:
        info = ma.read_json(folder / "session.json", {}) if ma.ID_RE.match(folder.name) else {}
        if info.get("kind") != "meeting" or info.get("level") != lv.key or info.get("meeting") != path.name:
            continue
        running = running or folder.name in finalizing
        recorded = True
        for prop in ml.state(folder)["proposals"]:
            if prop["status"] == "pending":
                waiting.append({**{k: prop.get(k) for k in ("id", "kind", "text", "owner", "due", "of", "final",
                                                              "request", "missing") if prop.get(k) is not None},
                                "session": folder.name})
    return {"waiting": waiting, "finalizing": running, "recorded": recorded}


def transcripts_at_close(app, lv: app_data.Level, path: Path, live: dict, title: str) -> dict:
    """Every closed recording of this meeting made on this machine, written as one transcript file per person into
    `meetings/transcripts/{meeting}/` (meeting_voices.py person_transcripts): a person who said no is left out, the
    voices nobody named only while nobody said no, and every line through pii_scan.py. The audio stays here."""
    out: dict = {"written": [], "left_out": [], "removed": 0, "sessions": 0, "learned": []}
    ma, mv, ml = script("meeting_audio"), script("meeting_voices"), script("meeting_live")
    root = ma.audio_dir(app.home)
    consents: dict[str, str] = {}
    for c in live.get("consents") or []:  # in time order: each person's newest answer counts
        consents[c["who"]] = c["answer"]
    members = set(roster(lv.root))
    files: dict[str, str] = {}
    scanner = None
    for folder in sorted(root.iterdir()) if root.is_dir() else []:
        info = ma.read_json(folder / "session.json", {}) if ma.ID_RE.match(folder.name) else {}
        if info.get("kind") != "meeting" or info.get("level") != lv.key or info.get("meeting") != path.name:
            continue
        names = {}
        for person in ml.state(folder).get("participants") or []:  # the labels the meeting named (introduced, addressed)
            if person.get("label") and (person.get("handle") or person.get("name")):
                names[person["label"]] = person.get("handle") or person["name"]
        try:
            scanner = scanner or mv.default_scanner(app.home)
            got = mv.person_transcripts(folder.name, app.home, names=names, consents=consents, roster=members,
                                        scanner=scanner, title=title)
            # the voices the meeting named grow the profiles of the people who consented to one (the rest: nothing)
            learned = mv.learn(folder.name, lv.key.split(":", 1)[1], lv.root,
                               {k: v for k, v in names.items() if consents.get(v, "yes") != "no"}, app.home)
        except (mv.Finding, mv.UsageError, ma.Finding, ma.UsageError, OSError):
            continue
        out["sessions"] += 1
        out["learned"] = sorted(set(out["learned"]) | set(learned))
        for name, text in got["files"].items():  # a second recording of the meeting continues each person's file
            body = [line for line in text.splitlines() if line.startswith("- [")]
            files[name] = files[name] + "".join(line + "\n" for line in body) if name in files else text
        out["left_out"] = sorted(set(out["left_out"]) | set(got["left_out"]))
        out["removed"] += got["removed"]
        out["unmapped_share"] = max(out.get("unmapped_share", 0.0), got.get("unmapped_share", 0.0))
        out["unreliable"] = out.get("unreliable", False) or got.get("unreliable", False)
    folder = lv.root / "meetings" / "transcripts" / path.stem
    for name, text in files.items():
        folder.mkdir(parents=True, exist_ok=True)
        (folder / name).write_text(text, encoding="utf-8", newline="\n")
    out["written"] = sorted(files)
    return out


def close(app, ctx, query, body) -> dict:
    if ctx.screen:
        raise DataError(403, "not on a shared screen: close the meeting from your own window")
    lv = level_of(app, ctx, body.get("level"))
    path = meeting_path(lv, body.get("file"))
    write = body.get("write") is True
    if write:  # a meeting closed while it records: the recording ends here, before the file is read (#310)
        import app_area_audio  # noqa: PLC0415 — loaded by app_areas.Areas before any route runs
        app_area_audio.end_meeting(app, lv.key, path.name)
    mc = script("meeting_close")
    lines, newline = lines_of(path)
    live = merge_live(read_live(lv, path)) if lv.kind == "hive" else merge_live([])
    entries, _ = tensions_here(app, lv, path)
    tensions = tension_list(entries, live)
    choices = settled_choices(tensions, tension_choices(body, tensions))
    records, more_decisions, legacy, ticks, carries, joins = [], [], {}, [], [], []
    for t in tensions:
        choice = choices.get(t["id"])
        words = outcome_words(t, choice) if choice is not None else None
        if t["legacy"]:  # an older app's live `t:` line joins the level's one list too (#298), ticked or carried
            joins.append((t, words, choice is not None))
        if choice is None:
            continue
        if choice["outcome"] == "decision" and choice["text"]:
            more_decisions.append(choice["text"])
        if t["legacy"]:
            if words:
                legacy[t["id"]] = words
        elif words:
            records.append(f"- {t['text']}" + (f" — @{t['by']}" if t["by"] else "") + f" → {words}")
            ticks.append((t["id"], words))
        else:
            carries.append(t["id"])
    stop_names: dict[str, str] = {e["id"]: e["text"] for e in entries}
    for i, line in enumerate(lines, start=1):
        if line.startswith("### "):
            stop_names[f"r{i}"] = line[4:].strip()
        elif (text := bullet_text(line)):
            for c in "uta":
                stop_names[f"{c}{i}"] = text
    merged, counts = merged_lines(lines, live, records, more_decisions, legacy, stop_names,
                                  roster(lv.root) if lv.kind == "hive" else None)
    if lv.kind == "hive":  # the people the recording heard, and those here in the app, are its attendees (#313)
        present = (live.get("heard") or []) + [{"who": h} for h in live.get("here") or []]
        merged = with_attendees(merged, present, roster(lv.root))
    roots = roots_for(app, ctx, lv)
    today = app.data.today().isoformat()
    argv = [str(path), "--home", str(app.home), "--today", today, "--json"]
    # Without a project the script must not guess one from the server's working folder: a folder that does not
    # exist makes a [project/…] item the finding "project level not set up".
    argv += ["--project-root", str(ctx.root if ctx.root is not None else app.home / ".neuroflow" / "app" / "no-project")]
    if roots["flowie"] is not None:
        argv += ["--flowie-root", str(roots["flowie"])]
    if roots["hive"] is not None:
        argv += ["--hive-root", str(roots["hive"])]
    project = body.get("project")
    if project is not None:
        if not isinstance(project, str) or not re.match(r"^[A-Za-z0-9][\w.-]{0,80}$", project):
            raise DataError(400, "project must be a card id")
        argv += ["--project", project]
    if write:
        argv.append("--write")
    args = mc.build_parser().parse_args(argv)
    try:
        meeting = dataclasses.replace(mc.load_meeting(args), lines=merged)
        plan = mc.build_plan(args, meeting)
    except mc.UsageError as exc:
        raise DataError(400, str(exc)) from exc
    level_roots = [r for r in (roots["project"], roots["flowie"], roots["hive"], lv.root) if r is not None]
    decisions = [t for _, line in section_lines(merged, "Decisions") if (t := bullet_text(line))]
    fm = frontmatter("\n".join(lines))
    answer = {"level": lv.key, "file": path.name, "merge": counts, "decisions": decisions, "written": False,
              "can_log_decisions": ctx.root is not None, "push": [], "moves": [], "logged": 0,
              "tensions": tensions, "task_info": task_info(app, ctx, lv, [r for t in tensions for r in t["tasks"]]),
              **(waiting_at_close(app, lv, path) if lv.kind == "hive" else {"waiting": [], "finalizing": False, "recorded": False})}
    if write and plan.errors == 0:
        for ref in [r for refs in live["made"].values() for r in refs]:  # the tasks made live link to the meeting too
            if ref not in plan.linked_tasks and not (ctx.screen and ref.startswith("flowie:")):
                plan.linked_tasks.append(ref)
        try:
            mc.write_plan(plan, meeting, today)
        except mc.UsageError as exc:
            raise DataError(409, str(exc)) from exc
        answer["written"] = True
        written: dict[str, list[str]] = {}
        if ticks or carries or joins:  # each tension's outcome in the one list (#286), or on to the next meeting
            mt = script("meeting_tensions")
            series = series_of_meeting(lv, fm)
            when = str(fm.get("date") or today)[:10]
            with app.engine.locked(app.sync_key(lv)):
                for t, words, chosen in joins:  # added as its author's, for this meeting, then like every other
                    try:
                        day = t.get("at", "")[:10] if re.match(r"^\d{4}-\d{2}-\d{2}", t.get("at", "")) else when
                        tid = mt.add(lv.root, t["text"][:mt.TEXT_MAX], t["by"], day, meeting=path.stem)["tension"]["id"]
                    except (mt.Finding, mt.UsageError, ValueError):
                        continue
                    if words:
                        ticks.append((tid, words))
                    elif chosen:
                        carries.append(tid)
                for tid, words in ticks:
                    try:
                        mt.outcome(lv.root, tid, words, when)
                    except (mt.Finding, mt.UsageError):
                        pass
                for tid in carries:
                    try:
                        mt.carry(lv.root, tid, series)
                    except (mt.Finding, mt.UsageError):
                        pass
            written.setdefault(lv.key, []).append("meetings/tensions.md")
        level_for = {"project": "project", "flowie": "flowie"}
        hive_key = next((k for k, other in app.data.levels(ctx).items() if roots["hive"] is not None
                         and other.kind == "hive" and other.root == roots["hive"]), None)
        for created in plan.created:
            item = next((i for i in plan.items if i.path == created), None)
            key = hive_key if item is not None and item.level == "hive" else level_for.get(item.level if item else "", lv.key)
            if key:
                written.setdefault(key, []).append(rel_to(created, level_roots))
        written.setdefault(lv.key, []).append(f"meetings/{path.name}")
        if lv.kind == "hive":  # the transcript per person of this meeting's recordings on this machine (live 2.8)
            made = transcripts_at_close(app, lv, path, live, str(fm.get("title") or path.stem))
            written[lv.key] += [f"meetings/transcripts/{path.stem}/{name}" for name in made["written"]]
            answer["transcripts"] = made
        answer["moves"] = move_reported(app, ctx, plan, body, hive_key, today)
        if body.get("decisions") is True and ctx.root is not None and decisions:
            answer["logged"] = log_decisions(app, ctx.root, decisions, str(fm.get("title") or path.stem),
                                             str(fm.get("date") or "")[:10], today)
            if answer["logged"]:
                written.setdefault("project", []).append("reasoning/general.jsonl")
        if lv.kind == "hive" and live_folder(lv, path).is_dir() and live["state"] != "ended":
            try:
                append_live(app, lv, path, {"v": 1, "at": utc_iso(app), "kind": "end"})
            except DataError:
                pass
        levels = app.data.levels(ctx)
        for key, paths in written.items():
            target = levels.get(key)
            if target is None:
                continue
            with app.engine.locked(app.sync_key(target)):
                sync = record(app, target, sorted(set(paths)), f"meeting: close {path.stem}", None)
            app.data.invalidate(target)
            if sync["needs_push"]:
                answer["push"].append(key)
        for move in answer["moves"]:
            if move.get("needs_push") and move["level"] not in answer["push"]:
                answer["push"].append(move["level"])
        app.poll(list(levels.values()))
    plan_json = asdict(plan)
    plan_json["errors"] = plan.errors
    plan_json["meeting"] = path.name
    for item in plan_json["items"]:
        item["path"] = rel_to(item["path"], level_roots) if item["path"] else ""
    plan_json["created"] = [rel_to(p, level_roots) for p in plan_json["created"]]
    if ctx.screen:
        plan_json["reported"] = [r for r in plan_json["reported"] if r["level"] != "flowie"]
    answer["plan"] = plan_json
    return answer


def series_of_meeting(lv: app_data.Level, fm: dict) -> str | None:
    """The series a meeting file belongs to (its `template`, when that is a series at its level)."""
    template = fm.get("template")
    if not isinstance(template, str) or not template:
        return None
    ms = script("meeting_series")
    try:
        ms.find_series(lv.root, template)
    except (ms.Finding, ms.UsageError):
        return None
    return template


def move_reported(app, ctx, plan, body, hive_key: str | None, today: str) -> list[dict]:
    """The reported tasks the person picked: `done` to done, `back` to active, each through tasks.py move."""
    tk = script("tasks")
    reported = {f"{r['level']}:{r['slug']}": r for r in plan.reported if r["column"] is not None}
    wanted: list[tuple[str, str]] = []
    for field, column in (("done", "done"), ("back", "active")):
        refs = body.get(field) or []
        if not isinstance(refs, list) or any(not isinstance(r, str) or not REF_RE.match(r) for r in refs):
            raise DataError(400, f"{field} must list reported tasks as level:slug")
        wanted += [(ref, column) for ref in refs]
    handle = app.data.handle()
    levels = app.data.levels(ctx)
    out = []
    for ref, column in wanted:
        if ref not in reported:
            out.append({"ref": ref, "moved": False, "note": "not a reported task of this meeting"})
            continue
        kind, slug = ref.split(":", 1)
        key = hive_key if kind == "hive" else kind
        target = levels.get(key or "")
        if target is None:
            out.append({"ref": ref, "moved": False, "note": f"{kind} is not open in this window"})
            continue
        with app.engine.locked(app.sync_key(target)):
            try:
                move = tk.move(target.kind, target.root, slug, column, today, commit=False, home=app.home)
            except (tk.Finding, tk.UsageError) as exc:
                out.append({"ref": ref, "moved": False, "note": str(exc)})
                continue
            row = asdict(move)
            sync = {"sync": "none", "needs_push": False}
            if move.pointer:  # a flowie pointer: its hive task moved first (tasks.py), and leaves as that hive's
                hive_move = move.pointer["hive"]
                hive_root = tk.hive_for(app.home, move.pointer["ref"].split("#")[0][len("hive:"):])
                hive_lv = next((x for x in levels.values() if hive_root is not None and x.root == hive_root), None)
                if hive_lv is not None and hive_move.get("moved"):
                    owner = tk.frontmatter(app_data.read_text(hive_root / hive_move["path_to"]) or "").get("owner")
                    hive_sync = record(app, hive_lv, [hive_move["path_from"], hive_move["path_to"]],
                                       f"tasks: move {hive_move['slug']} → {column}", "task",
                                       own=bool(handle) and owner == handle)
                    out.append({"ref": f"hive:{hive_move['slug']}", "level": hive_lv.key, "to": column,
                                "moved": True, **hive_sync})
            if move.moved:
                owner = tk.frontmatter(app_data.read_text(target.root / row["path_to"]) or "").get("owner")
                sync = record(app, target, [row["path_from"], row["path_to"]], f"tasks: move {slug} → {column}",
                              "task", own=bool(handle) and owner == handle)
        app.data.invalidate(target)
        out.append({"ref": ref, "level": target.key, "to": column, "moved": move.moved, **sync})
    return out


def log_decisions(app, root: Path, decisions: list[str], title: str, when: str, today: str) -> int:
    """The meeting's decisions as reasoning entries (neuroflow-core → Reasoning log), each once: a new last line of
    reasoning/general.jsonl, after the person's one confirmation (`decisions: true`)."""
    path = root / ".neuroflow" / "reasoning" / "general.jsonl"
    source = f"command:meeting | {today}"
    have = set()
    for line in (app_data.read_text(path) or "").splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict):
            have.add(str(row.get("statement")))
    rows = []
    for text in decisions:
        if text in have:
            continue
        have.add(text)
        rows.append({"statement": text, "source": source,
                     "reasoning": f"Decided at the meeting {json.dumps(title, ensure_ascii=False)}"
                                  + (f" ({when})" if when else "") + "; the reasons are in its notes.",
                     "at": utc_iso(app)})
    if not rows:
        return 0
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = path.read_bytes() if path.is_file() else b""
    lead = b"\n" if raw and not raw.endswith(b"\n") else b""
    with open(path, "ab") as fh:
        fh.write(lead + "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows).encode("utf-8"))
    return len(rows)


# ── GET /api/presence ───────────────────────────────────────────────────────────────────────────

def presence(app, ctx, query, body) -> dict:
    """refs/presence/{handle} as last fetched (refs/nf-presence/*, local: a GET never fetches), and the presence
    events since; the newest per person, with no history kept."""
    wanted = q(query, "level")
    levels = [lv for lv in app.data.levels(ctx).values() if lv.kind == "hive" and (wanted is None or lv.key == wanted)]
    if wanted is not None and not levels:
        raise DataError(404, f"no hive {wanted!r} here")
    now = app.clock()
    people: dict[tuple[str, str], dict] = {}

    def seen(level: str, row: dict) -> None:
        handle = row.get("handle")
        if not isinstance(handle, str) or not HANDLE_RE.match(handle):
            return
        at = str(row.get("at") or "")
        old = people.get((level, handle))
        if old is None or at > old["at"]:
            people[(level, handle)] = {"level": level, "handle": handle, "status": str(row.get("status") or ""), "at": at}

    hives = []
    for lv in levels:
        repo = app.engine.repos.get(app.sync_key(lv))
        if repo is not None:
            refs = app.engine.run(repo, "for-each-ref", "--format=%(refname)", "refs/nf-presence/").stdout.splitlines()
            for ref in refs:
                text = app.engine.run(repo, "cat-file", "-p", f"{ref}:presence.json").stdout
                try:
                    row = json.loads(text)
                except ValueError:
                    continue
                if isinstance(row, dict):
                    seen(lv.key, row)
        for event in app.hub.since(0):
            if event.get("type") == "presence" and event.get("level") == lv.key:
                seen(lv.key, event)
        hives.append({"level": lv.key, "name": lv.name, **consent(app, lv)})
    out = []
    for row in people.values():
        try:
            age = now - datetime.fromisoformat(row["at"].replace("Z", "+00:00")).timestamp()
        except ValueError:
            age = PRESENCE_FRESH + 1
        state = row["status"] if row["status"] in ("online", "away") and age <= PRESENCE_FRESH else "offline"
        out.append({"level": row["level"], "handle": row["handle"], "state": state, "at": row["at"]})
    out.sort(key=lambda r: (r["level"], r["handle"]))
    return {"me": app.data.handle(), "opt_in": app_sync.person_presence(app.home), "hives": hives, "people": out}


# ── a task linked to its meeting (the AI area's requests from an agenda item) ───────────────────

def link_task(app, lv: app_data.Level, path: Path, ref: str) -> dict:
    """A task made from the meeting at `path` (task_from_item) linked to it the way meeting_close.py links the tasks
    it writes: `source: {level}:meetings/{file}` on the task when it is on the meeting's own board, and `ref`
    (`hive:slug`) in the meeting's `linked_tasks`. Idempotent; recorded like any other write at that level."""
    tk, mc = script("tasks"), script("meeting_close")
    kind, _, slug = ref.partition(":")
    source = f"{lv.kind}:meetings/{path.name}"
    changed: list[str] = []
    key = app.sync_key(lv)
    with app.engine.locked(key):
        if kind == lv.kind:
            task = tk.locate(lv.root / "tasks", slug)
            text = task.read_bytes().decode("utf-8")
            new = tk.set_keys(text, {"source": source})
            if new != text:
                task.write_bytes(new.encode("utf-8"))
                changed.append(task.relative_to(lv.root).as_posix())
        raw = path.read_bytes()
        lines, newline = lines_of(path)
        merged = mc.update_meeting(lines, [ref], app.data.today().isoformat(), stamp_closed=False)
        if merged != lines:
            bom = b"\xef\xbb\xbf" if raw.startswith(b"\xef\xbb\xbf") else b""
            path.write_bytes(bom + (newline.join(merged) + newline).encode("utf-8"))
            changed.append(f"meetings/{path.name}")
        sync = record(app, lv, changed, f"meeting: link {ref} to {path.stem}", None) if changed \
            else {"sync": "none", "needs_push": False}
    app.data.invalidate(lv)
    app.poll([lv])
    return {"source": source, "ref": ref, **sync}


ROUTES = {
    ("GET", "/api/meetings/all"): list_all,
    ("GET", "/api/meetings/detail"): detail,
    ("GET", "/api/meetings/live"): live_state,
    ("POST", "/api/meetings/live"): live_append,
    ("POST", "/api/meetings/task"): task_from_item,
    ("POST", "/api/meetings/tension"): tension_write,
    ("POST", "/api/meetings/close"): close,
    ("POST", "/api/meetings/occurrence"): occurrence_write,
    ("POST", "/api/meetings/series"): series_write,
    ("POST", "/api/meetings/new"): new_write,
    ("GET", "/api/presence"): presence,
}
