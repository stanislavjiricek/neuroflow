#!/usr/bin/env python3
"""The dates of neuroflow's recurring meetings: one series per recurring template with a schedule.

A recurring template in `meetings/config.json` (at the project, the flowie or a hive) becomes a series when it
carries a schedule:

    "schedule": {"every": "week", "interval": 1, "weekday": "mon", "time": "10:00",
                 "starts": "2026-11-30", "until": "2027-06-29"}

`interval` is 1 (every week) to 4; `until` is optional. Dates are local wall time without a zone, as meeting files
are. The template's other keys (`location`, `duration`, `agenda_template`, `default_tags`, `default_attendees`,
`report_from`, ...) stay as they are.

One date's changes live in a small file of their own, `meetings/series/{slug}/{YYYY-MM-DD}.json`
(`{"cancelled": true, "reason": "...", "location": "...", "time": "HH:MM"}`, every key optional), so two people
changing two dates never edit the same file.

Subcommands (every one takes --root, the level root that holds meetings/: `.neuroflow`, `~/.neuroflow/flowie`
or a hive clone):

    occurrences [--from D] [--to D]       the dates of every series in the range (default: 14 days back, 60 ahead),
                                          each with its time, room, whether it is cancelled, and its meeting file
    open --series S --date D              writes meetings/{D}-{S}.md from the template (title, the date with the
                                          time, duration, the date's room, level, tags, template, the agenda
                                          template under ## Agenda); a second run finds the file and writes nothing;
                                          a cancelled date refuses
    cancel --series S --date D [--reason] the date is cancelled; its meeting file, when it exists, gets
                                          `cancelled: "{reason}"`
    restore --series S --date D           the cancel undone
    set --series S --date D [--location L] [--time HH:MM]
                                          another room or time for that date (an empty value goes back to the
                                          series'), and the meeting file's frontmatter when the file exists
    new --title T --date D [--time HH:MM] [--level L] [--duration N] [--location R]
                                          a one-off meeting file, meetings/{D}-{slug}.md, with an empty agenda;
                                          one already there is found, never overwritten
    define --slug S [--name ...] [--weekday ...] [--time ...] ...
                                          adds a series to config.json or updates one, keeping every other key

It writes only under {root}/meetings/, never commits, pushes or sends anything.

Exit codes: 0 = done (or nothing to do); 1 = a finding (a cancelled date to open, a date that is not one of the
series', no such series); 2 = usage or runtime error (bad input).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import unicodedata
from datetime import date, datetime, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
LEVELS = ("project", "flowie", "hive")
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,80}$")
TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
HEADING_RE = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
FM_KEY_RE = re.compile(r"^([A-Za-z_][\w-]*):\s*(.*?)\s*$")
PLAIN_RE = re.compile(r"^[A-Za-z0-9][\w .,()/+-]*$")
TEXT_MAX = 200
AGENDA_MAX = 20000
DAYS_BACK = 14
DAYS_AHEAD = 60
SKIP_FILES = ("tensions.md", "flow.md", "readme.md")
OWN_SECTIONS = ("notes", "decisions", "action items")


class UsageError(Exception):
    """Bad input: exit 2 (the app answers 400)."""


class Finding(Exception):
    """Something the person decides: exit 1 (the app answers 409)."""


class NotFound(Finding):
    """No such series: exit 1 (the app answers 404)."""


# ── small helpers ───────────────────────────────────────────────────────────────────────────────

def parse_day(value, name: str = "date") -> date:
    if not isinstance(value, str) or not DATE_RE.match(value):
        raise UsageError(f"{name} must be YYYY-MM-DD")
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise UsageError(f"{name} {value!r} is not a date") from exc


def parse_time(value, name: str = "time") -> str:
    if not isinstance(value, str) or not TIME_RE.match(value.strip()):
        raise UsageError(f"{name} must be HH:MM (24 h)")
    return value.strip()


def one_line(value, name: str, limit: int = TEXT_MAX) -> str:
    if not isinstance(value, str):
        raise UsageError(f"{name} must be text")
    text = value.strip()
    if len(text) > limit or any(ord(ch) < 32 for ch in text):
        raise UsageError(f"{name} must be one line of at most {limit} characters")
    return text


def check_slug(value, name: str = "series") -> str:
    if not isinstance(value, str) or not SLUG_RE.match(value):
        raise UsageError(f"{name} must be a slug (a-z, 0-9 and -)")
    return value


def slugify(text: str) -> str:
    norm = unicodedata.normalize("NFKD", text)
    norm = "".join(ch for ch in norm if not unicodedata.combining(ch)).lower()
    slug = re.sub(r"[^a-z0-9]+", "-", norm).strip("-")[:60].strip("-")
    return slug or "meeting"


def scalar(value: str) -> str:
    """A YAML scalar: plain when it is safe, a double-quoted (JSON) string otherwise."""
    return value if PLAIN_RE.match(value) and not value.endswith((" ", ":")) and ": " not in value else json.dumps(value, ensure_ascii=False)


def unquote(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] == '"':
        try:
            return str(json.loads(value))
        except json.JSONDecodeError:
            return value[1:-1]
    if len(value) >= 2 and value[0] == value[-1] == "'":
        return value[1:-1].replace("''", "'")
    return value


def read_lines(path: Path) -> tuple[list[str], str]:
    raw = path.read_bytes()
    newline = "\r\n" if b"\r\n" in raw else "\n"
    return raw.decode("utf-8-sig", errors="replace").splitlines(), newline


def write_text(path: Path, text: str) -> None:
    """Atomic. On Windows the mod's meeting pane reading the file blocks the replace for a moment: it is tried again
    for half a second, then the refusal is raised."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    tmp.write_bytes(text.encode("utf-8"))
    for attempt in range(25):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == 24:
                tmp.unlink(missing_ok=True)
                raise
            time.sleep(0.02)


def fm_bounds(lines: list[str]) -> tuple[int, int] | None:
    if not lines or lines[0].strip() != "---":
        return None
    for idx in range(1, len(lines)):
        if lines[idx].strip() == "---":
            return 0, idx
    return None


def fm_scalars(lines: list[str]) -> dict[str, str]:
    bounds = fm_bounds(lines)
    out: dict[str, str] = {}
    if bounds:
        for line in lines[bounds[0] + 1: bounds[1]]:
            m = FM_KEY_RE.match(line)
            if m and not line.startswith((" ", "\t")):
                out[m.group(1)] = unquote(m.group(2)) if m.group(2) else ""
    return out


def fm_set(lines: list[str], key: str, value: str | None) -> list[str]:
    """One top-level frontmatter key set to `value` (already a YAML scalar), or removed with None."""
    lines = list(lines)
    bounds = fm_bounds(lines)
    if not bounds:
        return lines if value is None else ["---", f"{key}: {value}", "---", *lines]
    start, end = bounds
    for idx in range(start + 1, end):
        m = FM_KEY_RE.match(lines[idx])
        if m and m.group(1) == key and not lines[idx].startswith((" ", "\t")):
            stop = idx + 1
            while stop < end and lines[stop].startswith((" ", "\t")):
                stop += 1  # a block value under the key goes with it
            lines[idx:stop] = [] if value is None else [f"{key}: {value}"]
            return lines
    if value is not None:
        lines.insert(end, f"{key}: {value}")
    return lines


# ── the config and the schedule ─────────────────────────────────────────────────────────────────

def config_path(root: Path) -> Path:
    return root / "meetings" / "config.json"


def load_config(root: Path) -> dict:
    path = config_path(root)
    if not path.is_file():
        return {"recurring": []}
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as exc:
        raise UsageError(f"meetings/config.json is not JSON: {exc}") from exc
    if not isinstance(data, dict):
        raise UsageError("meetings/config.json must be a JSON object")
    if not isinstance(data.get("recurring", []), list):
        raise UsageError("meetings/config.json: recurring must be a list")
    data.setdefault("recurring", [])
    return data


def schedule_of(entry: dict) -> dict | None:
    """The template's schedule, normalised; None when it has none. A malformed one raises UsageError."""
    sched = entry.get("schedule")
    if sched is None:
        return None
    if not isinstance(sched, dict):
        raise UsageError("schedule must be an object")
    every = sched.get("every", "week")
    if every != "week":
        raise UsageError('schedule.every must be "week"')
    interval = sched.get("interval", 1)
    if isinstance(interval, bool) or not isinstance(interval, int) or not 1 <= interval <= 4:
        raise UsageError("schedule.interval must be 1 (every week) to 4")
    weekday = str(sched.get("weekday", "")).strip().lower()[:3]
    if weekday not in WEEKDAYS:
        raise UsageError(f"schedule.weekday must be one of {', '.join(WEEKDAYS)}")
    out = {"every": "week", "interval": interval, "weekday": weekday,
           "time": parse_time(sched.get("time"), "schedule.time"),
           "starts": parse_day(sched.get("starts"), "schedule.starts").isoformat()}
    if sched.get("until") not in (None, ""):
        until = parse_day(sched.get("until"), "schedule.until")
        if until < date.fromisoformat(out["starts"]):
            raise UsageError("schedule.until is before schedule.starts")
        out["until"] = until.isoformat()
    return out


def all_series(root: Path) -> tuple[list[dict], list[str]]:
    """Every template with a schedule, and the problems of those whose schedule cannot be read."""
    out, problems = [], []
    for entry in load_config(root)["recurring"]:
        if not isinstance(entry, dict) or "schedule" not in entry:
            continue
        slug = entry.get("slug")
        if not isinstance(slug, str) or not SLUG_RE.match(slug):
            problems.append(f"a template with a schedule has no valid slug ({str(slug)[:40]!r})")
            continue
        try:
            sched = schedule_of(entry)
        except UsageError as exc:
            problems.append(f"{slug}: {exc}")
            continue
        out.append({**entry, "schedule": sched})
    return out, problems


def find_series(root: Path, slug: str) -> dict:
    check_slug(slug)
    for entry in load_config(root)["recurring"]:
        if isinstance(entry, dict) and entry.get("slug") == slug:
            sched = schedule_of(entry)
            if sched is None:
                raise NotFound(f"the template {slug} has no schedule (/meeting --init adds one)")
            return {**entry, "schedule": sched}
    raise NotFound(f"no series {slug} in meetings/config.json")


def first_date(sched: dict) -> date:
    starts = date.fromisoformat(sched["starts"])
    return starts + timedelta(days=(WEEKDAYS.index(sched["weekday"]) - starts.weekday()) % 7)


def dates_of(sched: dict, start: date, end: date) -> list[date]:
    """The series' dates from `start` to `end`, both included."""
    first = first_date(sched)
    step = 7 * sched["interval"]
    last = min(end, date.fromisoformat(sched["until"])) if sched.get("until") else end
    if last < first or last < start:
        return []
    skip = max(0, (start - first).days + step - 1) // step if start > first else 0
    day = first + timedelta(days=skip * step)
    out = []
    while day <= last:
        if day >= start:
            out.append(day)
        day += timedelta(days=step)
    return out


def is_date_of(sched: dict, day: date) -> bool:
    return day in dates_of(sched, day, day)


# ── one date ────────────────────────────────────────────────────────────────────────────────────

def override_path(root: Path, slug: str, day: date) -> Path:
    return root / "meetings" / "series" / slug / f"{day.isoformat()}.json"


def read_override(root: Path, slug: str, day: date) -> dict:
    path = override_path(root, slug, day)
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}
    out: dict = {}
    if isinstance(data, dict):
        if data.get("cancelled") is True:
            out["cancelled"] = True
        for key in ("reason", "location"):
            if isinstance(data.get(key), str) and data[key].strip():
                out[key] = data[key].strip()[:TEXT_MAX]
        if isinstance(data.get("time"), str) and TIME_RE.match(data["time"]):
            out["time"] = data["time"]
    return out


def write_override(root: Path, slug: str, day: date, data: dict) -> str:
    """The date's file, or none when nothing is left in it; returns its path relative to the root."""
    path = override_path(root, slug, day)
    clean = {k: data[k] for k in ("cancelled", "reason", "location", "time") if data.get(k) not in (None, "", False)}
    if clean.get("reason") and not clean.get("cancelled"):
        clean.pop("reason")
    if clean:
        write_text(path, json.dumps(clean, indent=2, ensure_ascii=False) + "\n")
    elif path.is_file():
        path.unlink()
        try:
            path.parent.rmdir()
        except OSError:
            pass
    return path.relative_to(root).as_posix()


def meeting_file(root: Path, slug: str, day: date) -> Path | None:
    """The date's meeting file: {date}-{slug}.md, else a meeting file of this template on that date."""
    folder = root / "meetings"
    named = folder / f"{day.isoformat()}-{slug}.md"
    if named.is_file():
        return named
    for path in sorted(folder.glob(f"{day.isoformat()}*.md")) if folder.is_dir() else []:
        if path.name.lower() in SKIP_FILES:
            continue
        try:
            fm = fm_scalars(read_lines(path)[0])
        except OSError:
            continue
        if fm.get("template") == slug and fm.get("date", "").startswith(day.isoformat()):
            return path
    return None


def occurrence(root: Path, series: dict, day: date) -> dict:
    sched = series["schedule"]
    over = read_override(root, series["slug"], day)
    time = over.get("time") or sched["time"]
    location = over.get("location") or (str(series["location"]) if series.get("location") else None)
    path = meeting_file(root, series["slug"], day)
    return {
        "series": series["slug"], "name": str(series.get("name") or series["slug"]), "date": day.isoformat(),
        "time": time, "start": f"{day.isoformat()}T{time}", "duration": minutes_of(series.get("duration")),
        "location": location, "cancelled": bool(over.get("cancelled")), "reason": over.get("reason"),
        "moved": "time" in over, "room_changed": "location" in over,
        "file": path.name if path else None,
    }


def minutes_of(value) -> int:
    try:
        minutes = int(str(value).strip())
    except (TypeError, ValueError):
        return 60
    return minutes if 0 < minutes <= 24 * 60 else 60


def occurrences(root: Path, start: date, end: date) -> dict:
    series, problems = all_series(root)
    rows = []
    for entry in series:
        for day in dates_of(entry["schedule"], start, end):
            rows.append(occurrence(root, entry, day))
    rows.sort(key=lambda r: (r["start"], r["series"]))
    return {"from": start.isoformat(), "to": end.isoformat(), "series": [summary(s) for s in series],
            "occurrences": rows, "problems": problems}


def summary(series: dict) -> dict:
    keep = ("name", "slug", "level", "duration", "location", "agenda_template", "default_tags", "schedule")
    out = {k: series[k] for k in keep if k in series}
    out["name"] = str(series.get("name") or series["slug"])
    out["duration"] = minutes_of(series.get("duration"))
    return out


def the_date(root: Path, slug: str, value) -> tuple[dict, date]:
    series = find_series(root, slug)
    day = parse_day(value)
    if not is_date_of(series["schedule"], day):
        raise Finding(f"{day.isoformat()} is not a date of {slug} (every {series['schedule']['interval']} week(s) on "
                      f"{series['schedule']['weekday']} from {series['schedule']['starts']})")
    return series, day


def update_file(path: Path, changes: dict[str, str | None]) -> bool:
    lines, newline = read_lines(path)
    new = lines
    for key, value in changes.items():
        new = fm_set(new, key, value)
    if new == lines:
        return False
    write_text(path, newline.join(new) + newline)
    return True


def rel(root: Path, path: Path) -> str:
    return path.relative_to(root).as_posix()


def cancel(root: Path, slug: str, value, reason: str | None = None) -> dict:
    series, day = the_date(root, slug, value)
    text = one_line(reason, "reason") if reason not in (None, "") else ""
    over = read_override(root, slug, day)
    over.update({"cancelled": True, "reason": text or None})
    written = [write_override(root, slug, day, over)]
    path = meeting_file(root, slug, day)
    if path and update_file(path, {"cancelled": json.dumps(text, ensure_ascii=False) if text else "true"}):
        written.append(rel(root, path))
    return {"action": "cancel", "written": written, "occurrence": occurrence(root, series, day)}


def restore(root: Path, slug: str, value) -> dict:
    series, day = the_date(root, slug, value)
    over = read_override(root, slug, day)
    over.pop("cancelled", None)
    over.pop("reason", None)
    written = [write_override(root, slug, day, over)]
    path = meeting_file(root, slug, day)
    if path and update_file(path, {"cancelled": None}):
        written.append(rel(root, path))
    return {"action": "restore", "written": written, "occurrence": occurrence(root, series, day)}


def set_date(root: Path, slug: str, value, location: str | None = None, time: str | None = None) -> dict:
    """Another room or time for one date; an empty value goes back to the series' own."""
    series, day = the_date(root, slug, value)
    if location is None and time is None:
        raise UsageError("set needs --location or --time")
    over = read_override(root, slug, day)
    changes: dict[str, str | None] = {}
    if location is not None:
        room = one_line(location, "location")
        own = str(series.get("location") or "")
        over["location"] = room if room and room != own else None
        effective = room or own
        changes["location"] = scalar(effective) if effective else None
    if time is not None:
        at = parse_time(time) if time.strip() else ""
        over["time"] = at if at and at != series["schedule"]["time"] else None
        changes["date"] = f"{day.isoformat()}T{at or series['schedule']['time']}:00"
    written = [write_override(root, slug, day, over)]
    path = meeting_file(root, slug, day)
    if path and update_file(path, changes):
        written.append(rel(root, path))
    return {"action": "set", "written": written, "occurrence": occurrence(root, series, day)}


def level_of(root: Path, series: dict, wanted: str | None) -> str:
    if wanted in LEVELS:
        return wanted
    if series.get("level") in LEVELS:
        return str(series["level"])
    if root.name == ".neuroflow":
        return "project"
    if root.name == "flowie" and root.parent.name == ".neuroflow":
        return "flowie"
    return "hive"


def agenda_lines(template: str) -> list[str]:
    """The agenda template under ## Agenda: its top headings become ###, and the file's own sections (Notes,
    Decisions, Action Items) are left to the file."""
    lines = str(template or "").replace("\r\n", "\n").split("\n")
    depths = [len(m.group(1)) for line in lines if (m := HEADING_RE.match(line))]
    shift = 3 - min(depths) if depths else 0
    out: list[str] = []
    skip = False
    for line in lines:
        m = HEADING_RE.match(line)
        if m:
            name = m.group(2).strip().rstrip(":").lower()
            skip = name in OWN_SECTIONS
            if skip or name == "agenda":
                continue
            out.append("#" * min(6, len(m.group(1)) + shift) + " " + m.group(2).strip())
            continue
        if not skip:
            out.append(line.rstrip())
    text = re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip("\n")
    return text.split("\n") if text else []


def open_date(root: Path, slug: str, value, level: str | None = None) -> dict:
    """The date's meeting file, written from the template once; a second run finds it."""
    series, day = the_date(root, slug, value)
    occ = occurrence(root, series, day)
    if occ["cancelled"]:
        raise Finding(f"{day.isoformat()} of {slug} is cancelled" + (f" ({occ['reason']})" if occ["reason"] else "")
                      + ": restore it first")
    existing = meeting_file(root, slug, day)
    if existing is not None:
        return {"action": "open", "created": False, "written": [], "file": existing.name, "occurrence": occ}
    path = root / "meetings" / f"{day.isoformat()}-{slug}.md"
    tags = series.get("default_tags") if isinstance(series.get("default_tags"), list) else []
    tags = [str(t) for t in tags if isinstance(t, (str, int)) and str(t).strip()]
    head = ["---", f"title: {scalar(occ['name'])}", f"date: {occ['start']}:00", f"duration: {occ['duration']}"]
    if occ["location"]:
        head.append(f"location: {scalar(occ['location'])}")
    head += ["attendees: []", f"level: {level_of(root, series, level)}",
             f"tags: [{', '.join(scalar(t) for t in tags)}]", "linked_tasks: []", 'closed: ""',
             'calendar_event_id: ""', f"template: {slug}", "---", ""]
    agenda = agenda_lines(str(series.get("agenda_template") or ""))
    body = ["## Agenda", "", *agenda, *([""] if agenda else []), "## Notes", "", "## Decisions", "", "## Action Items", ""]
    write_text(path, "\n".join(head + body))
    occ["file"] = path.name
    return {"action": "open", "created": True, "written": [rel(root, path)], "file": path.name, "occurrence": occ}


def new_meeting(root: Path, title, day, time: str | None = None, level: str = "project", duration: int = 60,
                location: str | None = None) -> dict:
    """A one-off meeting file (no series): `meetings/{date}-{slug}.md` with an empty agenda, the same head as a series'
    date. A file of that name already there is found, never overwritten (neuroflow live: "start the meeting X" when X
    is new)."""
    title = one_line(title, "title", 120)
    if not title:
        raise UsageError("a meeting needs a title")
    day = parse_day(day)
    start = f"{day.isoformat()}T{parse_time(time) if time else '09:00'}"
    if level not in LEVELS:
        raise UsageError(f"level is one of {', '.join(LEVELS)}")
    if not isinstance(duration, int) or isinstance(duration, bool) or not 5 <= duration <= 600:
        raise UsageError("duration is 5-600 minutes")
    slug = slugify(title) or "meeting"
    path = root / "meetings" / f"{day.isoformat()}-{slug}.md"
    if path.exists():
        return {"action": "new", "created": False, "written": [], "file": path.name}
    head = ["---", f"title: {scalar(title)}", f"date: {start}:00", f"duration: {duration}"]
    if location:
        head.append(f"location: {scalar(one_line(location, 'location', 120))}")
    head += ["attendees: []", f"level: {level}", "tags: []", "linked_tasks: []", 'closed: ""', 'calendar_event_id: ""',
             "---", ""]
    body = ["## Agenda", "", "## Notes", "", "## Decisions", "", "## Action Items", ""]
    write_text(path, "\n".join(head + body))
    return {"action": "new", "created": True, "written": [rel(root, path)], "file": path.name}


# ── define ──────────────────────────────────────────────────────────────────────────────────────

def define(root: Path, fields: dict, today: date | None = None) -> dict:
    """A series added to config.json, or one updated: only the given keys change; every other key of it, every
    other template and every other top-level key stay."""
    if not isinstance(fields, dict):
        raise UsageError("fields must be an object")
    slug = fields.get("slug") or (slugify(str(fields["name"])) if isinstance(fields.get("name"), str) and fields["name"].strip() else None)
    slug = check_slug(slug, "slug")
    data = load_config(root)
    entries = data["recurring"]
    at = next((i for i, e in enumerate(entries) if isinstance(e, dict) and e.get("slug") == slug), None)
    entry = dict(entries[at]) if at is not None else {"name": slug, "slug": slug}
    created = at is None
    if fields.get("name") is not None:
        name = one_line(fields["name"], "name")
        if not name:
            raise UsageError("name must not be empty")
        entry["name"] = name
    if fields.get("duration") is not None:
        try:
            minutes = int(str(fields["duration"]).strip())
        except ValueError as exc:
            raise UsageError("duration must be minutes (1-480)") from exc
        if not 1 <= minutes <= 480:
            raise UsageError("duration must be minutes (1-480)")
        entry["duration"] = minutes
    if fields.get("location") is not None:
        room = one_line(fields["location"], "location")
        if room:
            entry["location"] = room
        else:
            entry.pop("location", None)
    if fields.get("level") is not None:
        if fields["level"] not in LEVELS:
            raise UsageError(f"level must be one of {', '.join(LEVELS)}")
        entry["level"] = fields["level"]
    if fields.get("agenda_template") is not None:
        agenda = fields["agenda_template"]
        if not isinstance(agenda, str) or len(agenda) > AGENDA_MAX or "\0" in agenda:
            raise UsageError(f"agenda_template must be text of at most {AGENDA_MAX} characters")
        entry["agenda_template"] = agenda.replace("\r\n", "\n").strip("\n")
    if fields.get("tags") is not None:
        tags = fields["tags"]
        if isinstance(tags, str):
            tags = [t.strip() for t in tags.split(",")]
        if not isinstance(tags, list) or any(not isinstance(t, str) for t in tags):
            raise UsageError("tags must be a list of words")
        entry["default_tags"] = [one_line(t, "tag", 40) for t in tags if t.strip()]
    sched = dict(entry.get("schedule") or {}) if isinstance(entry.get("schedule"), dict) else {}
    for key in ("weekday", "time", "interval", "starts", "until"):
        if fields.get(key) is not None:
            sched[key] = fields[key]
    if isinstance(sched.get("interval"), str) and sched["interval"].strip().isdigit():
        sched["interval"] = int(sched["interval"])
    if sched.get("until") == "":
        sched.pop("until")
    sched.setdefault("every", "week")
    sched.setdefault("interval", 1)
    sched.setdefault("starts", (today or datetime.now().astimezone().date()).isoformat())
    if "weekday" not in sched or "time" not in sched:
        raise UsageError("a new series needs --weekday and --time")
    entry["schedule"] = sched
    entry["schedule"] = schedule_of(entry)
    entry.setdefault("duration", 60)
    if created:
        entries.append(entry)
    else:
        entries[at] = entry
    path = config_path(root)
    newline = "\r\n" if path.is_file() and b"\r\n" in path.read_bytes() else "\n"
    write_text(path, json.dumps(data, indent=2, ensure_ascii=False).replace("\n", newline) + newline)
    return {"action": "define", "created": created, "written": [rel(root, path)], "series": summary(entry)}


# ── the command line ────────────────────────────────────────────────────────────────────────────

def render(result: dict) -> str:
    if "occurrences" in result:
        lines = [f"{len(result['occurrences'])} dates from {result['from']} to {result['to']}"]
        for occ in result["occurrences"]:
            mark = "cancelled" if occ["cancelled"] else ("open" if occ["file"] else "")
            extra = f" — {occ['reason']}" if occ["cancelled"] and occ["reason"] else ""
            lines.append(f"  {mark:<10} {occ['date']} {occ['time']}  {occ['name']}  {occ['location'] or ''}{extra}".rstrip())
        lines += [f"  ! {p}" for p in result["problems"]]
        return "\n".join(lines)
    if result["action"] == "define":
        return f"Series {'added' if result['created'] else 'updated'}: {result['series']['slug']}"
    if result["action"] == "new":
        return f"{'Written' if result['created'] else 'Exists'}: meetings/{result['file']}"
    occ = result["occurrence"]
    if result["action"] == "open":
        return f"{'Written' if result['created'] else 'Exists'}: meetings/{result['file']}"
    state = "cancelled" if occ["cancelled"] else "on"
    return f"{occ['series']} {occ['date']} {occ['time']}: {state}, room {occ['location'] or '-'}" + \
        (f"\nwritten: {', '.join(result['written'])}" if result["written"] else "")


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="meeting_series.py",
                                 description="The dates of recurring meetings (meetings/config.json schedules) and "
                                             "one date's changes. Writes only under ROOT/meetings/; never pushes.")
    sub = ap.add_subparsers(dest="command", required=True)

    def common(p: argparse.ArgumentParser) -> None:
        p.add_argument("--root", required=True, help="the level root that holds meetings/ (.neuroflow, the flowie, a hive clone)")
        p.add_argument("--json", action="store_true", help="print the result as JSON")

    p = sub.add_parser("occurrences", help="the dates of every series in a range")
    common(p)
    p.add_argument("--from", dest="start", help=f"first day, YYYY-MM-DD (default: {DAYS_BACK} days ago)")
    p.add_argument("--to", dest="end", help=f"last day, YYYY-MM-DD (default: {DAYS_AHEAD} days ahead)")
    p.add_argument("--today", help=argparse.SUPPRESS)
    for name, text in (("open", "write the date's meeting file from the template"), ("cancel", "cancel one date"),
                       ("restore", "undo a cancel"), ("set", "another room or time for one date")):
        p = sub.add_parser(name, help=text)
        common(p)
        p.add_argument("--series", required=True, help="the series' slug")
        p.add_argument("--date", required=True, help="the date, YYYY-MM-DD")
        if name == "open":
            p.add_argument("--level", choices=LEVELS, help="the meeting's level (default: the template's, else the root's)")
        if name == "cancel":
            p.add_argument("--reason", help="why, in one line")
        if name == "set":
            p.add_argument("--location", help="the room for this date ('' = the series' room)")
            p.add_argument("--time", help="HH:MM for this date ('' = the series' time)")
    p = sub.add_parser("new", help="a one-off meeting file with an empty agenda (found, never overwritten)")
    common(p)
    p.add_argument("--title", required=True)
    p.add_argument("--date", required=True, help="YYYY-MM-DD")
    p.add_argument("--time", help="HH:MM (default 09:00)")
    p.add_argument("--level", choices=LEVELS, default="project")
    p.add_argument("--duration", type=int, default=60, help="minutes")
    p.add_argument("--location")
    p = sub.add_parser("define", help="add or update a series in meetings/config.json")
    common(p)
    p.add_argument("--slug", help="the series' slug (default: from --name)")
    p.add_argument("--name", help="its title")
    p.add_argument("--weekday", choices=WEEKDAYS)
    p.add_argument("--time", help="HH:MM")
    p.add_argument("--interval", type=int, choices=(1, 2, 3, 4), help="every N weeks (default 1)")
    p.add_argument("--starts", help="first possible date, YYYY-MM-DD (default: today)")
    p.add_argument("--until", help="last possible date, YYYY-MM-DD ('' = no end)")
    p.add_argument("--duration", type=int, help="minutes")
    p.add_argument("--location", help="the room")
    p.add_argument("--level", choices=LEVELS)
    p.add_argument("--agenda", help="the agenda template (Markdown headings)")
    p.add_argument("--tags", help="comma-separated default tags")
    return ap


def run(args: argparse.Namespace) -> dict:
    root = Path(args.root).expanduser()
    if not root.is_dir():
        raise UsageError(f"--root {args.root} is not a folder")
    if args.command == "occurrences":
        today = parse_day(args.today, "--today") if args.today else datetime.now().astimezone().date()
        start = parse_day(args.start, "--from") if args.start else today - timedelta(days=DAYS_BACK)
        end = parse_day(args.end, "--to") if args.end else today + timedelta(days=DAYS_AHEAD)
        if end < start:
            raise UsageError("--to is before --from")
        if (end - start).days > 3 * 366:
            raise UsageError("the range is at most three years")
        return occurrences(root, start, end)
    if args.command == "open":
        return open_date(root, args.series, args.date, args.level)
    if args.command == "cancel":
        return cancel(root, args.series, args.date, args.reason)
    if args.command == "restore":
        return restore(root, args.series, args.date)
    if args.command == "set":
        return set_date(root, args.series, args.date, args.location, args.time)
    if args.command == "new":
        return new_meeting(root, args.title, args.date, args.time, args.level, args.duration, args.location)
    fields = {"slug": args.slug, "name": args.name, "weekday": args.weekday, "time": args.time,
              "interval": args.interval, "starts": args.starts, "until": args.until, "duration": args.duration,
              "location": args.location, "level": args.level, "agenda_template": args.agenda, "tags": args.tags}
    if fields["agenda_template"] is not None:
        fields["agenda_template"] = fields["agenda_template"].replace("\\n", "\n")
    return define(root, fields)


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except (ValueError, OSError):
            pass
    try:
        args = build_parser().parse_args(argv)
    except SystemExit as exc:
        return 0 if exc.code == 0 else 2
    try:
        result = run(args)
    except UsageError as exc:
        print(f"meeting_series: {exc}", file=sys.stderr)
        return 2
    except Finding as exc:
        if getattr(args, "json", False):
            print(json.dumps({"finding": str(exc)}, ensure_ascii=False))
        else:
            print(f"meeting_series: {exc}", file=sys.stderr)
        return 1
    except OSError as exc:
        print(f"meeting_series: {exc}", file=sys.stderr)
        return 2
    print(json.dumps(result, indent=2, ensure_ascii=False) if args.json else render(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
