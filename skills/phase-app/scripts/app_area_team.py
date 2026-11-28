"""app_area_team.py: the app's Team area (plan item 10, A6) — the lounge, the git-log feed, the lab pulse, the weekly
review, health updates and named milestones, saved views and the invite text.

Every file it touches is one neuroflow-core → **The app's folders** names:

  hive   app/lounge/{room}/{YYYY-MM}/{handle}.jsonl   chat: one append-only file per person and month, written only
                                                      through the sync engine's `append` (live-sync category `chat`)
  hive   app/health/{project}.jsonl                   health updates and named milestones, one JSON line each; the
                                                      state of a milestone is its id's last line
  hive   app/views/{slug}.json, flowie app/views/     saved views
  flowie app/settings.json                            notification switches (through POST /api/settings, not here)

The feed, the pulse and the weekly review only read: `git log` of the hives and the person's projects, the boards
through projects.py, the meetings through app_data. Nothing here counts, ranks or compares people (neuroflow-core →
What neuroflow never does): the pulse is the whole team's activity per day, never anyone's share of it.

Writes: chat may leave on its own under the live-sync consent; a health update, a milestone or a team view waits in
the hive's pending list until the person confirms the push; the flowie's views sync privately.

Standard library only; Python 3.10+.
"""

from __future__ import annotations

import json
import re
import secrets
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import app_data
from app_data import Context, DataError, Level, script

ROOM_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
MONTH_RE = re.compile(r"^\d{4}-\d{2}$")
HANDLE_RE = re.compile(r"^[A-Za-z0-9-]{1,39}$")  # what app_sync.APP_PATH_RE accepts as a file's handle
MENTION_RE = re.compile(r"(?<![\w@])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))")
MESSAGE_ID_RE = re.compile(r"^m-[0-9a-f]{12}$")
MILESTONE_ID_RE = re.compile(r"^ms-[0-9a-f]{8,12}$")
PROJECT_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,80}(?:\.[A-Za-z0-9_-]{1,40})*$")
VIEW_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
VIEW_PATH_RE = re.compile(r"^/[a-z0-9/_-]{0,80}(?:\?[A-Za-z0-9=&:%._~+-]{0,200})?$")
STATUSES = ("on-track", "at-risk", "blocked", "done")
MILESTONE_STATES = ("planned", "reached")
MILESTONE_TYPES = ("milestone", "paper")
DEFAULT_ROOM = "general"
MAX_TEXT = 4000
MAX_MESSAGES = 500
FEED_LIMIT = 120
SKIP_LIVE = ("chat", "live", "presence")  # live commits that are conversation, not work: never in the feed
SKIP_SUBJECTS = ("app: chat", "app: live", "app: settings", "app: thread", "app: views", "presence")
LOG_FORMAT = "%H%x1f%aN%x1f%aI%x1f%s%x1f%b%x1e"
TRAILER_RE = re.compile(r"^Neuroflow-Live:\s*(\w+)\s*$", re.M)


# ── small helpers ───────────────────────────────────────────────────────────────────────────────

def first(query: dict, name: str) -> str | None:
    values = query.get(name) if isinstance(query, dict) else None
    return values[0] if values else None


def utc_iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def today(app) -> date:
    return app.data.today()


def int_param(value: str | None, default: int, low: int, high: int, name: str) -> int:
    if value is None or value == "":
        return default
    try:
        number = int(value)
    except ValueError:
        raise DataError(400, f"{name} must be a whole number") from None
    if not low <= number <= high:
        raise DataError(400, f"{name} must be between {low} and {high}")
    return number


def clean_text(value, limit: int, name: str = "text") -> str:
    """One message or note: no control characters but newlines and tabs, at most three newlines in a row."""
    if not isinstance(value, str):
        raise DataError(400, f"{name} must be text")
    text = "".join(ch for ch in value if ch in "\n\t" or ord(ch) >= 32 and ord(ch) != 127).strip()
    text = re.sub(r"\n{4,}", "\n\n\n", text)
    if not text or len(text) > limit:
        raise DataError(400, f"{name} must be 1-{limit} characters")
    return text


def one_line(value, limit: int, name: str) -> str:
    text = clean_text(value, limit, name)
    if "\n" in text:
        raise DataError(400, f"{name} must be one line")
    return text


def handle_of(app) -> str:
    handle = app.data.handle()
    if not handle or not HANDLE_RE.match(handle):
        raise DataError(409, "no flowie handle on this machine: set flowie_handle with /neuroflow:setup", "no-handle")
    return handle


def hive_level(app, ctx: Context, key) -> Level:
    """The hive a request names (`level=hive:{folder}`), or the context's first hive when it names none."""
    if key is not None and not isinstance(key, str):
        raise DataError(400, "level must be hive:{key}")
    if not key:
        hives = [lv for lv in app.data.levels(ctx).values() if lv.kind == "hive"]
        if not hives:
            raise DataError(404, "no hive here: join one with /neuroflow:hive --init")
        return hives[0]
    lv = app.data.level(ctx, key)
    if lv.kind != "hive":
        raise DataError(400, "this is a hive's: level must be hive:{key}")
    return lv


def hive_scope(app, ctx: Context, query: dict) -> Level | None:
    """The hive a read names in `?level=hive:{key}` (a Team view's hive tab), or None for the whole context."""
    key = first(query, "level")
    return hive_level(app, ctx, key) if key else None


def in_hive(app, root: Path, hive: Level) -> bool:
    """Whether a project folder belongs to the hive: its card lives there, or its hive_repo names it."""
    return hive.key in app.data.project_hive_keys(root, cache=5.0)


def sync_key(app, lv: Level) -> str:
    return app.sync_key(lv)


def record(app, key: str, paths: list[str], message: str, category: str | None = None, own: bool = False) -> dict:
    """How an app write leaves (app_sync.SyncEngine.record); `local` where the app syncs no repository."""
    if key not in app.engine.repos:
        app.refresh_repos()
    if key not in app.engine.repos:
        return {"sync": "local", "needs_push": False, "committed": None}
    return app.engine.record(key, paths, message, category, own)


def append_line(path: Path, row: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "ab") as fh:
        fh.write((json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8"))


def jsonl(path: Path) -> list[dict]:
    rows = []
    for line in (app_data.read_text(path) or "").splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict):
            rows.append(row)
    return rows


def mentions_in(text: str, author: str | None = None) -> list[str]:
    found = []
    for name in MENTION_RE.findall(text):
        if author and name.lower() == author.lower():
            continue
        if name.lower() not in {f.lower() for f in found}:
            found.append(name)
    return found[:20]


# ── the lounge ──────────────────────────────────────────────────────────────────────────────────

def check_room(room: str) -> str:
    if not isinstance(room, str) or not ROOM_RE.match(room):
        raise DataError(400, "room must be a room name (a-z, 0-9, -; at most 40)")
    return room


def message_of(row: dict, by: str, month: str) -> dict:
    """A chat line as the app shows it. The author is the file's owner, never what a line claims."""
    text = row.get("text") if isinstance(row.get("text"), str) else ""
    mentions = row.get("mentions") if isinstance(row.get("mentions"), list) else mentions_in(text, by)
    out = {"id": str(row.get("id") or "")[:40], "at": str(row.get("at") or "")[:40], "by": by,
           "text": text[:MAX_TEXT], "mentions": [str(m)[:40] for m in mentions if isinstance(m, str)][:20],
           "month": month}
    if isinstance(row.get("reply_to"), str) and MESSAGE_ID_RE.match(row["reply_to"]):
        out["reply_to"] = row["reply_to"]
    return out


def lounge_root(lv: Level) -> Path:
    return lv.root / "app" / "lounge"


def room_months(lv: Level, room: str) -> list[str]:
    folder = lounge_root(lv) / room
    if not folder.is_dir():
        return []
    return sorted(p.name for p in folder.iterdir() if p.is_dir() and MONTH_RE.match(p.name))


def room_messages(lv: Level, room: str, months: list[str]) -> list[dict]:
    keyed = []
    for month in months:
        folder = lounge_root(lv) / room / month
        for path in sorted(folder.glob("*.jsonl")) if folder.is_dir() else []:
            if not HANDLE_RE.match(path.stem):
                continue
            for line, row in enumerate(jsonl(path)):
                if isinstance(row.get("text"), str) and row["text"].strip():
                    message = message_of(row, path.stem, month)
                    keyed.append(((message["at"], message["by"], line), message))
    # Times have whole seconds: within one second a person's messages keep the order of their own file.
    keyed.sort(key=lambda pair: pair[0])
    return [message for _, message in keyed]


def people_of(app, lv: Level) -> list[str]:
    """Handles to offer after `@`: who wrote in this hive's lounge, the owners on its board, and the person."""
    seen: dict[str, str] = {}
    root = lounge_root(lv)
    if root.is_dir():
        for path in root.glob("*/*/*.jsonl"):
            if HANDLE_RE.match(path.stem):
                seen.setdefault(path.stem.lower(), path.stem)
    for task in script("projects").read_board(lv.root / "tasks"):
        owner = task.get("owner")
        if isinstance(owner, str) and HANDLE_RE.match(owner):
            seen.setdefault(owner.lower(), owner)
    handle = app.data.handle()
    if handle and HANDLE_RE.match(handle):
        seen.setdefault(handle.lower(), handle)
    return sorted(seen.values(), key=str.lower)


def lounge(app, ctx: Context, query: dict, body: dict) -> dict:
    """GET /api/lounge?level=hive:{key}: the rooms of a hive's lounge, newest activity first, and who to mention."""
    lv = hive_level(app, ctx, first(query, "level"))
    rooms = []
    root = lounge_root(lv)
    names = sorted(p.name for p in root.iterdir() if p.is_dir() and ROOM_RE.match(p.name)) if root.is_dir() else []
    if DEFAULT_ROOM not in names:
        names.insert(0, DEFAULT_ROOM)
    for name in names:
        months = room_months(lv, name)
        last = None
        if months:
            recent = room_messages(lv, name, months[-1:])
            last = recent[-1]["at"] if recent else None
        rooms.append({"room": name, "last": last, "months": len(months)})
    rooms.sort(key=lambda r: (r["room"] != DEFAULT_ROOM, -stamp(r["last"] or ""), r["room"]))
    return {"level": lv.key, "name": lv.name, "rooms": rooms, "people": people_of(app, lv), "handle": app.data.handle()}


def room_view(app, ctx: Context, query: dict, body: dict, room: str) -> dict:
    """GET /api/lounge/{room}?level=&months=: the room's messages of its last `months` months (default 2), oldest
    first, at most 500."""
    check_room(room)
    lv = hive_level(app, ctx, first(query, "level"))
    count = int_param(first(query, "months"), 2, 1, 24, "months")
    months = room_months(lv, room)
    shown = months[-count:]
    messages = room_messages(lv, room, shown)
    return {"level": lv.key, "room": room, "messages": messages[-MAX_MESSAGES:],
            "older": len(months) > len(shown) or len(messages) > MAX_MESSAGES, "handle": app.data.handle()}


def post_message(app, ctx: Context, query: dict, body: dict, room: str) -> dict:
    """POST /api/lounge/{room} {level, text, reply_to?}: one line appended to the person's own file of this month,
    through the sync engine (live-sync category `chat`)."""
    if ctx.screen:
        raise DataError(403, "not on a shared screen")
    check_room(room)
    lv = hive_level(app, ctx, body.get("level"))
    handle = handle_of(app)
    text = clean_text(body.get("text"), MAX_TEXT)
    row: dict = {"id": "m-" + secrets.token_hex(6), "at": utc_iso(app.clock()), "text": text}
    mentions = mentions_in(text, handle)
    if mentions:
        row["mentions"] = mentions
    reply = body.get("reply_to")
    if reply is not None:
        if not isinstance(reply, str) or not MESSAGE_ID_RE.match(reply):
            raise DataError(400, "reply_to must be a message id")
        row["reply_to"] = reply
    month = datetime.fromtimestamp(app.clock(), timezone.utc).strftime("%Y-%m")
    rel = f"app/lounge/{room}/{month}/{handle}.jsonl"
    key = sync_key(app, lv)
    if key not in app.engine.repos:
        app.refresh_repos()
    if key not in app.engine.repos:
        raise DataError(409, f"{lv.key} is not a git repository the app syncs")
    if (str(lv.root), "chat") not in app.watcher.state:
        app.poll([lv])  # the watcher's first look only sets its baseline: take it before the line, so the line is news
    try:
        sync = app.engine.append(key, rel, row, "chat")
    except ValueError as exc:
        raise DataError(400, str(exc)) from exc
    app.data.invalidate(lv)
    app.poll([lv])
    return {"level": lv.key, "room": room, "message": message_of(row, handle, month), **sync}


# ── git log: the feed and the pulse ─────────────────────────────────────────────────────────────

def scope_levels(app, ctx: Context, hive: Level | None) -> list[Level]:
    """The context's hives and project; with a hive, that hive and the project only when it belongs to the hive."""
    out = []
    for lv in app.data.levels(ctx).values():
        if lv.kind == "flowie":
            continue
        if hive is not None and lv.key != hive.key and not (lv.kind == "project" and in_hive(app, lv.repo, hive)):
            continue
        out.append(lv)
    return out


def sources(app, ctx: Context, hive: Level | None = None) -> list[dict]:
    """The repositories the feed reads: the context's hives and project, and (not on a shared screen) the person's
    other projects on this machine. With a hive, only that hive and the projects that belong to it. Never the
    flowie, never a folder path in what is returned."""
    out, seen = [], set()
    for lv in scope_levels(app, ctx, hive):
        out.append({"name": lv.name, "level": lv.key, "kind": lv.kind, "repo": lv.repo})
        seen.add(str(lv.repo.resolve()) if lv.repo.exists() else str(lv.repo))
    if not ctx.screen:
        for entry in script("projects").local_projects(app.data.home):
            raw = str(entry.get("path") or "")
            if not raw:
                continue
            path = Path(raw).expanduser()
            if not (path / ".neuroflow" / "project_config.md").is_file():
                continue
            resolved = str(path.resolve())
            if resolved in seen or (hive is not None and not in_hive(app, path, hive)):
                continue
            seen.add(resolved)
            name = str(app.data.project_config(path).get("project_name") or path.name)
            out.append({"name": name, "level": None, "kind": "project", "repo": path})
    return out


def kind_of(subject: str, live: str | None) -> str | None:
    """What a commit is in the feed; None for a commit that is conversation or the app's own bookkeeping."""
    if live in SKIP_LIVE or subject.startswith(SKIP_SUBJECTS):
        return None
    if subject.startswith("tasks:") or live == "task":
        return "task"
    if subject.startswith("app: health"):
        return "health"
    if subject.startswith("app: milestone"):
        return "milestone"
    return "commit"


def git_log(app, repo: Path, since: date, limit: int) -> list[dict]:
    if not (repo / ".git").exists():
        return []
    proc = app.engine.git(repo, "log", "--no-merges", f"--since={since.isoformat()}T00:00:00",
                          f"--max-count={limit}", f"--format={LOG_FORMAT}", timeout=15)
    if proc.returncode != 0:
        return []
    out = []
    for chunk in proc.stdout.split("\x1e"):
        parts = chunk.strip("\n").split("\x1f")
        if len(parts) < 5 or not parts[0].strip():
            continue
        sha, author, at, subject, body = parts[0].strip(), parts[1], parts[2], parts[3], parts[4]
        live = TRAILER_RE.search(body)
        out.append({"sha": sha, "author": author.strip()[:80], "at": at.strip(), "subject": subject.strip()[:200],
                    "live": live.group(1) if live else None})
    return out


def activity(app, ctx: Context, days: int, limit: int = 400,
             hive: Level | None = None) -> tuple[list[dict], list[dict]]:
    """Every commit of the sources in the last `days` days, newest first: (commits, the sources read)."""
    since = today(app) - timedelta(days=days - 1)
    commits, read = [], []
    for src in sources(app, ctx, hive):
        rows = git_log(app, src["repo"], since, limit)
        read.append({"name": src["name"], "level": src["level"], "kind": src["kind"]})
        for row in rows:
            commits.append({**row, "source": {"name": src["name"], "level": src["level"], "kind": src["kind"]}})
    commits.sort(key=lambda c: stamp(c["at"]), reverse=True)
    return commits, read


def stamp(iso: str) -> float:
    try:
        return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def feed(app, ctx: Context, query: dict, body: dict) -> dict:
    """GET /api/team/feed?days=&level=: what happened in the hives and the person's projects, newest first (git log,
    read only); with `level=hive:{key}` only that hive and its projects. Chat and the app's own bookkeeping commits
    are left out."""
    days = int_param(first(query, "days"), 14, 1, 90, "days")
    hive = hive_scope(app, ctx, query)
    commits, read = activity(app, ctx, days, hive=hive)
    entries = []
    for c in commits:
        kind = kind_of(c["subject"], c["live"])
        if kind is None:
            continue
        entries.append({"sha": c["sha"][:10], "at": c["at"], "author": c["author"], "subject": c["subject"],
                        "kind": kind, "source": c["source"]})
        if len(entries) >= FEED_LIMIT:
            break
    return {"days": days, "level": hive.key if hive else None, "entries": entries, "sources": read}


def pulse(app, ctx: Context, query: dict, body: dict) -> dict:
    """GET /api/team/pulse?days=&level=: the whole team's activity per day (commits of every source, chat included;
    with `level=hive:{key}` that hive's and its projects'), as a count and a level 0-4. Never per person."""
    days = int_param(first(query, "days"), 28, 7, 84, "days")
    hive = hive_scope(app, ctx, query)
    commits, _ = activity(app, ctx, days, limit=2000, hive=hive)
    end = today(app)
    counts = {(end - timedelta(days=i)).isoformat(): 0 for i in range(days)}
    for c in commits:
        day = c["at"][:10]
        if day in counts:
            counts[day] += 1
    top = max(counts.values()) if counts else 0
    rows = []
    for day in sorted(counts):
        n = counts[day]
        rows.append({"date": day, "count": n, "level": 0 if n == 0 else min(4, 1 + (3 * n) // max(top, 1))})
    return {"from": rows[0]["date"], "to": rows[-1]["date"], "level": hive.key if hive else None, "days": rows,
            "total": sum(counts.values())}


# ── health updates and named milestones ─────────────────────────────────────────────────────────

def health_root(lv: Level) -> Path:
    return lv.root / "app" / "health"


def check_project(value) -> str:
    if not isinstance(value, str) or not PROJECT_RE.match(value) or ".." in value:
        raise DataError(400, "project must be a project's card id (a-z, 0-9, ., _, -)")
    return value


def health_of(lv: Level, project: str) -> dict:
    updates, milestones = [], {}
    for row in jsonl(health_root(lv) / f"{project}.jsonl"):
        by = str(row.get("by") or "")[:40] or None
        at = str(row.get("at") or "")[:40]
        if row.get("kind") == "milestone":
            mid = str(row.get("id") or "")
            if not MILESTONE_ID_RE.match(mid):
                continue
            milestones[mid] = {"id": mid, "name": str(row.get("name") or "")[:200], "at": at, "by": by,
                               "due": str(row["due"])[:10] if row.get("due") else None,
                               "state": row.get("state") if row.get("state") in MILESTONE_STATES else "planned",
                               "type": row.get("type") if row.get("type") in MILESTONE_TYPES else "milestone",
                               "reached_at": at if row.get("state") == "reached" else None}
        elif row.get("status") in STATUSES:
            updates.append({"at": at, "by": by, "status": row["status"], "text": str(row.get("text") or "")[:MAX_TEXT]})
    updates.sort(key=lambda u: u["at"], reverse=True)
    ms = sorted(milestones.values(), key=lambda m: (m["state"] == "reached", m["due"] or "9999", m["name"]))
    return {"project": project, "latest": updates[0] if updates else None, "updates": updates[:20], "milestones": ms}


def registry_ids(lv: Level) -> list[str]:
    entries, _ = script("projects").registry_entries(lv.root / "projects" / "projects.json")
    pj = script("projects")
    return [pj.entry_id(e) for e in entries if PROJECT_RE.match(pj.entry_id(e))]


def health(app, ctx: Context, query: dict, body: dict) -> dict:
    """GET /api/team/health?level=hive:{key}: each project's latest health update, its recent updates and its named
    milestones; the hive's registered projects without an update yet are listed too."""
    lv = hive_level(app, ctx, first(query, "level"))
    names = set(registry_ids(lv))
    folder = health_root(lv)
    if folder.is_dir():
        names |= {p.stem for p in folder.glob("*.jsonl") if PROJECT_RE.match(p.stem)}
    projects = [health_of(lv, name) for name in sorted(names, key=str.lower)]
    projects.sort(key=lambda p: (p["latest"] is None, -(stamp(p["latest"]["at"]) if p["latest"] else 0), p["project"]))
    return {"level": lv.key, "name": lv.name, "projects": projects}


def write_health(app, lv: Level, project: str, row: dict, message: str) -> dict:
    rel = f"app/health/{project}.jsonl"
    key = sync_key(app, lv)
    with app.engine.locked(key):
        append_line(lv.root / rel, row)
        sync = record(app, key, [rel], message)
    app.data.invalidate(lv)
    return sync


def post_health(app, ctx: Context, query: dict, body: dict) -> dict:
    """POST /api/team/health {level, project, status, text}: a health update, appended to app/health/{project}.jsonl;
    it waits for the person's confirmed push like every hive change outside live sync."""
    if ctx.screen:
        raise DataError(403, "not on a shared screen")
    lv = hive_level(app, ctx, body.get("level"))
    project = check_project(body.get("project"))
    status = body.get("status")
    if status not in STATUSES:
        raise DataError(400, f"status is one of {', '.join(STATUSES)}")
    text = clean_text(body.get("text"), 2000)
    row = {"at": utc_iso(app.clock()), "by": handle_of(app), "kind": "update", "status": status, "text": text}
    sync = write_health(app, lv, project, row, f"app: health {project} ({status})")
    return {"level": lv.key, "project": project, "update": {k: row[k] for k in ("at", "by", "status", "text")}, **sync}


def post_milestone(app, ctx: Context, query: dict, body: dict) -> dict:
    """POST /api/team/milestone {level, project, name, due?, state, type, id?}: a named milestone, or a new state of
    one (its id). `reached` is what the app celebrates; type `paper` is a paper submitted."""
    if ctx.screen:
        raise DataError(403, "not on a shared screen")
    lv = hive_level(app, ctx, body.get("level"))
    project = check_project(body.get("project"))
    name = one_line(body.get("name"), 200, "name")
    state = body.get("state", "planned")
    kind = body.get("type", "milestone")
    if state not in MILESTONE_STATES:
        raise DataError(400, f"state is one of {', '.join(MILESTONE_STATES)}")
    if kind not in MILESTONE_TYPES:
        raise DataError(400, f"type is one of {', '.join(MILESTONE_TYPES)}")
    due = body.get("due")
    if due is not None:
        if not isinstance(due, str) or not re.match(r"^\d{4}-\d{2}-\d{2}$", due):
            raise DataError(400, "due must be a date (YYYY-MM-DD)")
        try:
            date.fromisoformat(due)
        except ValueError:
            raise DataError(400, "due must be a date (YYYY-MM-DD)") from None
    mid = body.get("id")
    if mid is None:
        mid = "ms-" + secrets.token_hex(4)
    elif not isinstance(mid, str) or not MILESTONE_ID_RE.match(mid):
        raise DataError(400, "id must be a milestone id")
    row = {"id": mid, "at": utc_iso(app.clock()), "by": handle_of(app), "kind": "milestone", "name": name,
           "due": due, "state": state, "type": kind}
    sync = write_health(app, lv, project, row, f"app: milestone {project}: {name[:60]} ({state})")
    milestone = next(m for m in health_of(lv, project)["milestones"] if m["id"] == mid)
    return {"level": lv.key, "project": project, "milestone": milestone, "celebrate": state == "reached", **sync}


# ── the weekly review ───────────────────────────────────────────────────────────────────────────

def review(app, ctx: Context, query: dict, body: dict) -> dict:
    """GET /api/team/review?days=7&level=: the week of the context's hives and project (with `level=hive:{key}`, that
    hive and the project when it belongs to it) — tasks finished, milestones reached, health updates, meetings held —
    and what comes in the next seven days. Team totals only."""
    days = int_param(first(query, "days"), 7, 1, 31, "days")
    hive = hive_scope(app, ctx, query)
    end = today(app)
    start = end - timedelta(days=days - 1)
    soon = end + timedelta(days=7)
    levels = [lv for lv in scope_levels(app, ctx, hive) if lv.kind in ("hive", "project")]

    def within(value, lo: date, hi: date) -> bool:
        try:
            return lo <= date.fromisoformat(str(value)[:10]) <= hi
        except ValueError:
            return False

    done, due, milestones, updates, meetings, upcoming = [], [], [], [], [], []
    for lv in levels:
        tasks_dir = lv.root / "tasks"
        for task in script("projects").read_board(tasks_dir, details=True):
            entry = {"title": task["title"], "slug": task["slug"], "level": lv.key, "source": lv.name}
            if task["column"].lower() == "done" and within(task.get("updated"), start, end):
                done.append(entry)
            elif task.get("open") and task.get("due") and within(task["due"], end, soon):
                due.append({**entry, "due": str(task["due"])[:10]})
        meeting_list = json.loads(app.data.meetings(ctx, lv.key)).get("meetings", [])
        for m in meeting_list:
            if within(m.get("date"), start, end):
                meetings.append({"title": m.get("title"), "date": str(m.get("date"))[:16], "level": lv.key, "source": lv.name})
            elif within(m.get("date"), end + timedelta(days=1), soon):
                upcoming.append({"what": m.get("title"), "date": str(m.get("date"))[:16], "kind": "meeting", "source": lv.name})
        if lv.kind == "project":
            for row in app.data.timeline(lv.repo):
                if row["days_left"] <= 7:
                    upcoming.append({"what": row["what"], "date": row["date"], "kind": "deadline", "source": lv.name})
        if lv.kind == "hive":
            for project in health(app, ctx, {"level": [lv.key]}, {})["projects"]:
                for m in project["milestones"]:
                    if m["state"] == "reached" and within(m["reached_at"], start, end):
                        milestones.append({**m, "project": project["project"], "source": lv.name})
                    elif m["state"] == "planned" and m["due"] and within(m["due"], end, soon):
                        upcoming.append({"what": f"{project['project']}: {m['name']}", "date": m["due"],
                                         "kind": "milestone", "source": lv.name})
                for u in project["updates"]:
                    if within(u["at"], start, end):
                        updates.append({**u, "project": project["project"], "source": lv.name})
    commits, _ = activity(app, ctx, days, limit=2000, hive=hive)
    active_days = {c["at"][:10] for c in commits}
    upcoming.sort(key=lambda u: u["date"])
    due.sort(key=lambda d: d["due"])
    return {"from": start.isoformat(), "to": end.isoformat(), "level": hive.key if hive else None, "done": done, "milestones": milestones,
            "health": sorted(updates, key=lambda u: u["at"], reverse=True), "meetings": meetings,
            "next": upcoming, "due": due, "activity": {"commits": len(commits), "active_days": len(active_days)}}


# ── saved views ─────────────────────────────────────────────────────────────────────────────────

def view_levels(app, ctx: Context, hive: Level | None = None) -> list[Level]:
    return [lv for lv in app.data.levels(ctx).values()
            if lv.kind == "flowie" or lv.kind == "hive" and (hive is None or lv.key == hive.key)]


def views(app, ctx: Context, query: dict, body: dict) -> dict:
    """GET /api/views?level=: the saved views of the flowie (not on a shared screen) and the context's hives; with
    `level=hive:{key}` the flowie's and that hive's. Each view says where it is saved (`level`)."""
    out = []
    for lv in view_levels(app, ctx, hive_scope(app, ctx, query)):
        folder = lv.root / "app" / "views"
        for path in sorted(folder.glob("*.json")) if folder.is_dir() else []:
            if not VIEW_SLUG_RE.match(path.stem):
                continue
            data = app_data.read_json(path, {})
            if not isinstance(data, dict) or not isinstance(data.get("path"), str) or not VIEW_PATH_RE.match(data["path"]):
                continue
            out.append({"level": lv.key, "slug": path.stem, "name": str(data.get("name") or path.stem)[:80],
                        "path": data["path"], "by": str(data.get("by") or "")[:40] or None,
                        "at": str(data.get("at") or "")[:40] or None})
    return {"views": out}


def view_level(app, ctx: Context, key) -> Level:
    if not isinstance(key, str) or not key:
        raise DataError(400, "level must be flowie or hive:{key}")
    lv = app.data.level(ctx, key)
    if lv.kind not in ("flowie", "hive"):
        raise DataError(400, "a view is saved to the flowie or a hive")
    return lv


def save_view(app, ctx: Context, query: dict, body: dict) -> dict:
    """POST /api/views {level, name, path}: app/views/{slug}.json in the flowie (synced privately) or a hive
    (waits for a confirmed push)."""
    if ctx.screen:
        raise DataError(403, "not on a shared screen")
    lv = view_level(app, ctx, body.get("level"))
    name = one_line(body.get("name"), 80, "name")
    path = body.get("path")
    if not isinstance(path, str) or not VIEW_PATH_RE.match(path) or "//" in path or ".." in path:
        raise DataError(400, "path must be a path inside the app, such as /board?level=flowie")
    slug = script("tasks").slugify(name)[:64].strip("-") or "view"
    folder = lv.root / "app" / "views"
    base, n = slug, 2
    while (folder / f"{slug}.json").exists():
        slug, n = f"{base}-{n}", n + 1
    rel = f"app/views/{slug}.json"
    row = {"name": name, "path": path, "by": app.data.handle(), "at": utc_iso(app.clock())}
    key = sync_key(app, lv)
    with app.engine.locked(key):
        app_data.write_json_atomic(lv.root / rel, row)
        sync = record(app, key, [rel], f"app: views {slug}")
    return {"view": {"level": lv.key, "slug": slug, **row}, **sync}


def delete_view(app, ctx: Context, query: dict, body: dict) -> dict:
    """POST /api/views/delete {level, slug}."""
    if ctx.screen:
        raise DataError(403, "not on a shared screen")
    lv = view_level(app, ctx, body.get("level"))
    slug = body.get("slug")
    if not isinstance(slug, str) or not VIEW_SLUG_RE.match(slug):
        raise DataError(400, "slug must be a view's slug")
    rel = f"app/views/{slug}.json"
    path = lv.root / rel
    if not path.is_file():
        raise DataError(404, f"no view {slug} at {lv.key}")
    key = sync_key(app, lv)
    with app.engine.locked(key):
        path.unlink()
        sync = record(app, key, [rel], f"app: views remove {slug}")
    return {"removed": slug, "level": lv.key, **sync}


# ── the invite ──────────────────────────────────────────────────────────────────────────────────

def invite(app, ctx: Context, query: dict, body: dict) -> dict:
    """GET /api/team/invite?level=hive:{key}: a text the person copies and sends a colleague. No link service, no
    token: joining still takes the repository's own access, given by the people who run it."""
    lv = hive_level(app, ctx, first(query, "level"))
    if not lv.org_repo:
        raise DataError(409, f"{lv.name} has no remote repository to invite to")
    text = (f"Join {lv.name} in neuroflow.\n\n"
            f"1. Ask someone who runs {lv.org_repo} to give you access to the repository.\n"
            "2. Install the neuroflow plugin in Claude Code.\n"
            f"3. Run /neuroflow:hive --init and connect to {lv.org_repo}.\n\n"
            "Then /neuroflow:app shows the team's board, lounge and meetings.")
    return {"level": lv.key, "name": lv.name, "repo": lv.org_repo, "text": text}


ROUTES = {
    ("GET", "/api/lounge"): lounge,
    ("GET", "/api/team/feed"): feed,
    ("GET", "/api/team/pulse"): pulse,
    ("GET", "/api/team/review"): review,
    ("GET", "/api/team/health"): health,
    ("POST", "/api/team/health"): post_health,
    ("POST", "/api/team/milestone"): post_milestone,
    ("GET", "/api/team/invite"): invite,
    ("GET", "/api/views"): views,
    ("POST", "/api/views"): save_view,
    ("POST", "/api/views/delete"): delete_view,
}

PATTERNS = [
    ("GET", r"^/api/lounge/(?P<room>[a-z0-9][a-z0-9-]{0,39})$", room_view),
    ("POST", r"^/api/lounge/(?P<room>[a-z0-9][a-z0-9-]{0,39})$", post_message),
]
