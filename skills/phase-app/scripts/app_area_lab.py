"""app_area_lab.py: the app's lab operations (A8): run mode, session templates, the coded participant roster and
slot planner, resources and bookings, consent caps with their history, consumables, onboarding paths, the
competence matrix and the departure radar.

Where everything lives (neuroflow-core → The app's folders, phase-app → Lab operations):

  project  .neuroflow/experiment/session-templates/{slug}.md   a checklist per kind of session (team)
           .neuroflow/experiment/runs/{run}.jsonl               one run of one session, append-only (team)
           .neuroflow/experiment/roster/{handle}.jsonl          the coded roster: each person's own events (team)
           .neuroflow/ethics/status.md `participant_cap`        the approval's cap; its history is the file's git log
  hive     app/resources.json                                   resources, consumables, competences, onboarding
                                                                paths, leaving dates (team, waits for a push)
           app/bookings/{YYYY-MM}/{handle}.jsonl                bookings, each person's own file (merge=union)
           app/consumables/{handle}.jsonl, app/competence/{handle}.jsonl, app/onboarding/{handle}.jsonl
  local    ~/.neuroflow/private/participants/{project}.json     code → identity: outside every repository, never
                                                                committed, never on a shared screen, never to a model
                                                                unless ai_processing allows it (for_model)

Participants appear only by code. Steps that involve participants (starting a run; scheduling, consenting or
completing a code) need the ethics gate open (commands/ethics.md → The gate); a consent beyond the approval's cap is
refused. A hive write waits for the person's confirmed push (it is not a live-sync category); a project write stays
in the working tree. No route here computes a statistic per person.

Standard library only; Python 3.10+.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import secrets
import subprocess
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import app_data
from app_data import Context, DataError, Level, read_json, read_text, script

CODE_RE = re.compile(r"^[A-Za-z]{0,8}[-_]?[0-9]{1,6}[A-Za-z]?$")  # sub-07, P012, S3: never a name
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
HANDLE_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")
RUN_RE = re.compile(r"^\d{8}-[A-Za-z0-9_-]{1,16}-[a-z0-9-]{1,63}$")
BOOKING_RE = re.compile(r"^b-[a-z0-9]{10}$")
STAMP_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$")
EMAIL_RE = re.compile(r"[^\s@]+@[^\s@]+\.[^\s@]+")
PHONE_RE = re.compile(r"\+\d[\d ()/-]{6,}\d|(?<![\d-])\d{3}[ .]?\d{3}[ .]?\d{3,4}(?![\d-])")  # dates and times pass
MINUTES_RE = re.compile(r"\s*\((\d{1,3})\s*min\)\s*$")

STATUSES = ("scheduled", "consented", "completed", "no-show", "withdrawn", "excluded")
GATED = ("scheduled", "consented", "completed")  # data collection: only with the ethics gate open
COUNTED = ("consented", "completed")  # a code that ever reached one of these counts toward the cap
ENDED = ("withdrawn", "excluded")
RUN_KINDS = ("check", "uncheck", "note", "deviation", "timer", "end")
OUTCOMES = ("completed", "no-show", "withdrawn")
CONFIG_KEYS = ("resources", "consumables", "competences", "onboarding", "leaving")
MAX_TEMPLATE = 32 * 1024
MAX_TEXT = 500
MAX_LABEL = 80
LEAVING_DAYS = 90
WINDOW_BEFORE, WINDOW_AFTER = 7, 56
MAX_BOOKING = timedelta(days=14)


# ── small helpers ───────────────────────────────────────────────────────────────────────────────

def q(query: dict, name: str) -> str | None:
    values = query.get(name)
    return values[0] if values else None


def now_iso(app) -> str:
    return datetime.fromtimestamp(app.clock(), timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def one_line(value, name: str, limit: int = MAX_TEXT, required: bool = False) -> str | None:
    """A short single-line text a person typed: no control characters, no contact details."""
    if value is None or value == "":
        if required:
            raise DataError(400, f"{name} is required")
        return None
    if not isinstance(value, str):
        raise DataError(400, f"{name} must be text")
    text = value.strip()
    if len(text) > limit or any(ord(c) < 32 for c in text):
        raise DataError(400, f"{name} must be one line of at most {limit} characters")
    if EMAIL_RE.search(text) or PHONE_RE.search(text):
        raise DataError(400, f"{name} looks like contact details: neuroflow never stores them (participants appear by code)",
                        "contact-details")
    return text or None


def need(value, pattern: re.Pattern, name: str) -> str:
    if not isinstance(value, str) or not pattern.match(value):
        raise DataError(400, f"{name} is not valid")
    return value


def code_of(value) -> str:
    if not isinstance(value, str) or not CODE_RE.match(value) or len(value) > 16:
        raise DataError(400, "a participant code is letters then digits (sub-07, P012): never a name", "code")
    return value


def read_jsonl(path: Path) -> list[dict]:
    out = []
    for line in (read_text(path) or "").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except ValueError:
            continue  # a broken line (a bad merge) is skipped, never fatal
        if isinstance(row, dict):
            out.append(row)
    return out


def append_line(path: Path, row: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "ab") as fh:
        fh.write((json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8"))


def handle_of(app) -> str:
    handle = app.data.handle()
    if not handle or not HANDLE_RE.match(handle):
        raise DataError(409, "your handle is not set: /neuroflow:setup writes flowie_handle to ~/.neuroflow/user.yaml",
                        "handle")
    return handle


def stamp(value, name: str) -> datetime:
    if not isinstance(value, str) or not STAMP_RE.match(value):
        raise DataError(400, f"{name} must be a local time YYYY-MM-DDTHH:MM")
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        raise DataError(400, f"{name} must be a local time YYYY-MM-DDTHH:MM") from None


def day_of(value, name: str) -> date:
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        raise DataError(400, f"{name} must be a date YYYY-MM-DD") from None


# ── levels, writes and events ───────────────────────────────────────────────────────────────────

def project_level(app, ctx: Context) -> Level:
    if ctx.root is None:
        raise DataError(404, "no project here: /app was opened outside a project")
    return app.data.level(ctx, "project")


def hive_level(app, ctx: Context, key: str | None, required: bool = True) -> Level | None:
    if key:
        lv = app.data.level(ctx, key)
        if lv.kind != "hive":
            raise DataError(400, "resources and bookings live in a hive: name a level hive:{key}")
        return lv
    hives = [lv for lv in app.data.levels(ctx).values() if lv.kind == "hive"]
    if not hives and required:
        raise DataError(404, "no hive here: resources and bookings are shared through a team hive (/neuroflow:hive --init)")
    return hives[0] if hives else None


@contextmanager
def writing(app, lv: Level):
    """Hold the repository while writing, so a pull never lands in the middle of a write."""
    key = app.sync_key(lv)
    if key not in app.engine.repos:
        app.refresh_repos()
    with app.engine.locked(key):
        yield key


def record(app, lv: Level, rels: list[str], message: str) -> dict:
    """How the written files leave: a project write stays local, a hive write waits for a confirmed push."""
    key = app.sync_key(lv)
    if key not in app.engine.repos:
        app.refresh_repos()
    if key not in app.engine.repos:
        result = {"sync": "local", "needs_push": False}
    else:
        prefix = ".neuroflow/" if lv.kind == "project" else ""
        result = app.engine.record(key, [prefix + r for r in rels], message, None)
    app.data.invalidate(lv)
    app.hub.publish({"type": "lab", "level": key, "changed": rels})
    return {"sync": result.get("sync", "local"), "needs_push": bool(result.get("needs_push"))}


# ── the ethics gate and the consent cap ─────────────────────────────────────────────────────────

def ethics_fields(root: Path) -> tuple[dict, bool, bool]:
    """(the ethics status fields, whether a record exists, whether it is the legacy table format)."""
    text = read_text(root / ".neuroflow" / "ethics" / "status.md")
    if text is None:
        return {}, False, False
    nfc = script("nf_check")
    fm, _, _ = nfc.split_frontmatter(text)
    if isinstance(fm, dict):
        return fm, True, False
    return nfc._legacy_ethics(text), True, True


def gate(app, root: Path) -> dict:
    """commands/ethics.md → The gate: open only for `approved`, set by a person, not expired; or ethics: not-applicable."""
    if str(app.data.project_config(root).get("ethics") or "").strip() == "not-applicable":
        return {"open": True, "state": "not-applicable", "reason": "this project needs no approval (ethics: not-applicable)",
                "expires": None, "approval_id": None, "ai_processing": "not-applicable"}
    fm, present, legacy = ethics_fields(root)
    status = str(fm.get("status") or ("none" if present else "")).strip().lower() or "none"
    by_person = legacy or str(fm.get("set_by") or "").strip() == "person"
    expires = str(fm.get("expires") or "").strip()[:10] or None
    ai = str(fm.get("ai_processing") or "none").strip() if by_person else "none"
    out = {"open": False, "state": status, "expires": expires, "approval_id": fm.get("approval_id"), "ai_processing": ai}
    if not present:
        return {**out, "reason": "no ethics record yet: /neuroflow:ethics"}
    if status != "approved":
        return {**out, "reason": f"ethics status is {status}: /neuroflow:ethics"}
    if not by_person:
        return {**out, "state": "unconfirmed", "reason": "the approval was not confirmed by a person (set_by: model)"}
    if expires:
        try:
            if date.fromisoformat(expires) < app.data.today():
                return {**out, "state": "expired", "reason": f"the approval expired on {expires}"}
        except ValueError:
            pass
    return {**out, "open": True, "reason": "approved"}


def require_gate(app, root: Path, what: str) -> None:
    g = gate(app, root)
    if not g["open"]:
        raise DataError(409, f"{what} involves participants, and the ethics gate is closed: {g['reason']}", "ethics-gate")


def cap_of(fm: dict) -> int | None:
    value = fm.get("participant_cap")
    try:
        cap = int(str(value).strip())
    except (TypeError, ValueError):
        return None
    return cap if cap >= 0 else None


def cap_history(app, root: Path) -> list[dict]:
    """Each change of `participant_cap` in ethics/status.md, newest first, from the file's git log (read-only)."""
    def compute() -> list[dict]:
        rel = ".neuroflow/ethics/status.md"
        try:
            log = subprocess.run(["git", "-C", str(root), "log", "-n", "60", "--format=%H%x00%aI", "--", rel],
                                 capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=10)
        except (OSError, subprocess.SubprocessError):
            return []
        if log.returncode != 0:
            return []
        nfc = script("nf_check")
        versions = []
        for line in reversed(log.stdout.splitlines()):
            sha, _, at = line.partition("\x00")
            if not sha:
                continue
            shown = subprocess.run(["git", "-C", str(root), "show", f"{sha}:{rel}"], capture_output=True, text=True,
                                   encoding="utf-8", errors="replace", timeout=10)
            fm, _, _ = nfc.split_frontmatter(shown.stdout if shown.returncode == 0 else "")
            fm = fm if isinstance(fm, dict) else {}
            versions.append({"cap": cap_of(fm), "at": at[:10], "approval_id": fm.get("approval_id"), "commit": sha[:7]})
        current, _, _ = ethics_fields(root)
        if cap_of(current) is not None and (not versions or versions[-1]["cap"] != cap_of(current)):
            versions.append({"cap": cap_of(current), "at": None, "approval_id": current.get("approval_id"), "commit": None})
        out, last = [], None
        for v in versions:
            if v["cap"] != last:
                out.append({**v, "from": last})
                last = v["cap"]
        return [v for v in reversed(out) if v["cap"] is not None or v["from"] is not None]
    return app.data.ttl(f"lab-caps|{root}", 5.0, compute)


# ── session templates ───────────────────────────────────────────────────────────────────────────

def templates_dir(root: Path) -> Path:
    return root / ".neuroflow" / "experiment" / "session-templates"


def parse_template(slug: str, text: str) -> dict:
    """A session template: `## Section` headings and `- [ ] step` lines; a step ending in `(N min)` has a timer."""
    fm, body, _ = script("nf_check").split_frontmatter(text)
    fm = fm if isinstance(fm, dict) else {}
    title = str(fm.get("title") or "").strip()
    section, steps = None, []
    for line in body.splitlines():
        heading = re.match(r"^#{1,3}\s+(.+?)\s*$", line)
        if heading:
            if line.startswith("# ") and not title:
                title = heading.group(1)
            else:
                section = heading.group(1)
            continue
        item = re.match(r"^\s*[-*]\s+\[[ xX]\]\s+(.+?)\s*$", line)
        if item:
            words = item.group(1)
            minutes = MINUTES_RE.search(words)
            steps.append({"id": f"s{len(steps) + 1}", "text": MINUTES_RE.sub("", words) if minutes else words,
                          "section": section, "minutes": int(minutes.group(1)) if minutes else None})
    return {"slug": slug, "title": title or slug, "steps": steps,
            "minutes": sum(s["minutes"] or 0 for s in steps) or None}


def templates(root: Path) -> list[dict]:
    out = []
    folder = templates_dir(root)
    for path in sorted(folder.glob("*.md")) if folder.is_dir() else []:
        if SLUG_RE.match(path.stem):
            t = parse_template(path.stem, read_text(path) or "")
            out.append({"slug": t["slug"], "title": t["title"], "steps": len(t["steps"]), "minutes": t["minutes"]})
    return out


def get_template(app, ctx, query, body) -> dict:
    lv = project_level(app, ctx)
    slug = need(q(query, "slug"), SLUG_RE, "slug")
    text = read_text(templates_dir(lv.repo) / f"{slug}.md")
    if text is None:
        raise DataError(404, f"no session template {slug}")
    return {**parse_template(slug, text), "text": text}


def save_template(app, ctx, query, body) -> dict:
    if ctx.screen:
        raise DataError(403, "not on a shared screen")
    lv = project_level(app, ctx)
    slug = need(body.get("slug"), SLUG_RE, "slug")
    text = body.get("text")
    if not isinstance(text, str) or not text.strip() or len(text.encode("utf-8")) > MAX_TEMPLATE:
        raise DataError(400, f"text must be the template's Markdown, at most {MAX_TEMPLATE // 1024} KB")
    parsed = parse_template(slug, text)
    if not parsed["steps"]:
        raise DataError(400, "a session template needs at least one checklist step (- [ ] …)")
    rel = f"experiment/session-templates/{slug}.md"
    with writing(app, lv):
        path = lv.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text.replace("\r\n", "\n").rstrip("\n") + "\n")
        sync = record(app, lv, [rel], f"lab: session template {slug}")
    return {**parsed, **sync}


# ── the coded roster ────────────────────────────────────────────────────────────────────────────

def roster_dir(root: Path) -> Path:
    return root / ".neuroflow" / "experiment" / "roster"


def roster_events(root: Path) -> list[dict]:
    events = []
    folder = roster_dir(root)
    for path in sorted(folder.glob("*.jsonl")) if folder.is_dir() else []:
        for i, row in enumerate(read_jsonl(path)):
            if isinstance(row.get("code"), str) and CODE_RE.match(row["code"]) and row.get("status") in STATUSES:
                events.append({**row, "by": path.stem, "_order": (str(row.get("at") or ""), path.stem, i)})
    events.sort(key=lambda e: e["_order"])
    return events


def roster(root: Path) -> dict[str, dict]:
    """code → {status, at, by, group, slot, counted, history}: the last event wins; `counted` once ever consented."""
    out: dict[str, dict] = {}
    for e in roster_events(root):
        row = out.setdefault(e["code"], {"code": e["code"], "group": None, "slot": None, "counted": False, "history": []})
        row.update({"status": e["status"], "at": e.get("at"), "by": e["by"]})
        if isinstance(e.get("group"), str):
            row["group"] = e["group"]
        row["slot"] = e.get("slot") if e["status"] == "scheduled" and isinstance(e.get("slot"), dict) else None
        row["counted"] = row["counted"] or e["status"] in COUNTED
        row["history"].append({"status": e["status"], "at": e.get("at"), "by": e["by"],
                               **({"note": e["note"]} if isinstance(e.get("note"), str) else {})})
    return out


def cap_state(app, root: Path, rows: dict[str, dict]) -> dict:
    fm, _, _ = ethics_fields(root)
    cap = cap_of(fm)
    counted = sum(1 for r in rows.values() if r["counted"])
    return {"cap": cap, "counted": counted, "left": None if cap is None else cap - counted,
            "history": cap_history(app, root)}


def add_roster_event(app, lv: Level, code: str, status: str, extra: dict) -> dict:
    root = lv.repo
    rows = roster(root)
    if status in GATED:
        require_gate(app, root, f"marking {code} {status}")
    if status in COUNTED and not rows.get(code, {}).get("counted"):
        fm, _, _ = ethics_fields(root)
        cap = cap_of(fm)
        counted = sum(1 for r in rows.values() if r["counted"])
        if cap is not None and counted >= cap:
            raise DataError(409, f"the approval allows {cap} participants and {counted} have consented: "
                                 "/neuroflow:ethics records an amendment first", "cap")
    handle = handle_of(app)
    row = {"at": now_iso(app), "code": code, "status": status, **{k: v for k, v in extra.items() if v is not None}}
    rel = f"experiment/roster/{handle}.jsonl"
    with writing(app, lv):
        append_line(lv.root / rel, row)
        sync = record(app, lv, [rel], f"lab: roster {code} {status}")
    return {"code": code, "status": status, **sync}


def post_roster(app, ctx, query, body) -> dict:
    if ctx.screen:
        raise DataError(403, "not on a shared screen")
    lv = project_level(app, ctx)
    code = code_of(body.get("code"))
    status = body.get("status")
    if status not in STATUSES:
        raise DataError(400, f"status is one of {', '.join(STATUSES)}")
    group = body.get("group")
    if group is not None and not (isinstance(group, str) and ID_RE.match(group)):
        raise DataError(400, "group is a short id (a-z, 0-9, -)")
    slot = None
    if body.get("start") or body.get("end"):
        if status != "scheduled":
            raise DataError(400, "a slot goes with status scheduled")
        start, end = stamp(body.get("start"), "start"), stamp(body.get("end"), "end")
        if not start < end <= start + MAX_BOOKING:
            raise DataError(400, "end must be after start, within 14 days")
        slot = {"start": body["start"], "end": body["end"]}
    return add_roster_event(app, lv, code, status, {"group": group, "note": one_line(body.get("note"), "note", 200),
                                                    "slot": slot})


# ── the identity key: local only, outside every repository ──────────────────────────────────────

def identity_path(app, root: Path) -> Path:
    key = hashlib.sha256(str(root.resolve()).lower().encode("utf-8")).hexdigest()[:16]
    return app.data.home / ".neuroflow" / "private" / "participants" / f"{key}.json"


def git_top(path: Path) -> Path | None:
    for parent in [path.parent, *path.parent.parents]:
        if (parent / ".git").exists():
            return parent
    return None


def ensure_untracked(path: Path) -> None:
    """The identity key never lands in a tracked path: inside a git work tree it must be ignored there, or no write."""
    top = git_top(path)
    if top is None:
        return
    try:
        ignored = subprocess.run(["git", "-C", str(top), "check-ignore", "-q", "--no-index", str(path)],
                                 capture_output=True, timeout=10).returncode == 0
    except (OSError, subprocess.SubprocessError):
        ignored = False
    if not ignored:
        raise DataError(409, "the identity key would land inside a git repository that does not ignore it: "
                             "nothing was written", "identity-tracked")


def read_identity(app, root: Path) -> dict[str, str]:
    data = read_json(identity_path(app, root), {}) or {}
    codes = data.get("codes") if isinstance(data, dict) else None
    return {k: v for k, v in (codes or {}).items() if isinstance(k, str) and isinstance(v, str)}


def get_identity(app, ctx, query, body) -> dict:
    if ctx.screen:
        raise DataError(403, "identities never show on a shared screen")
    lv = project_level(app, ctx)
    return {"codes": read_identity(app, lv.repo), "where": "~/.neuroflow/private/participants/ (this machine only)"}


def post_identity(app, ctx, query, body) -> dict:
    if ctx.screen:
        raise DataError(403, "identities never show on a shared screen")
    lv = project_level(app, ctx)
    code = code_of(body.get("code"))
    label = one_line(body.get("label"), "label", MAX_LABEL)
    path = identity_path(app, lv.repo)
    ensure_untracked(path)
    codes = read_identity(app, lv.repo)
    if label:
        codes[code] = label
    else:
        codes.pop(code, None)
    app_data.write_json_atomic(path, {"note": "code -> identity, local only: never commit, export or share this file",
                                      "codes": dict(sorted(codes.items()))})
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return {"code": code, "stored": bool(label), "sync": "local", "needs_push": False}


def for_model(app, ctx: Context) -> dict:
    """The lab state a prompt to a model may carry: the roster by code; the identity key only when the project's
    ai_processing is `identifiable`, set by a person (neuroflow-core → Participant data). Every lab prompt goes here."""
    lv = project_level(app, ctx)
    rows = roster(lv.repo)
    out = {"roster": [{"code": r["code"], "status": r["status"], "group": r["group"]} for r in rows.values()]}
    if gate(app, lv.repo).get("ai_processing") == "identifiable" and not ctx.screen:
        out["identities"] = read_identity(app, lv.repo)
    return out


# ── run mode ────────────────────────────────────────────────────────────────────────────────────

def runs_dir(root: Path) -> Path:
    return root / ".neuroflow" / "experiment" / "runs"


def run_state(run_id: str, rows: list[dict]) -> dict | None:
    start = next((r for r in rows if r.get("kind") == "start"), None)
    if start is None:
        return None
    steps = [s for s in start.get("steps") or [] if isinstance(s, dict) and isinstance(s.get("id"), str)]
    checked: dict[str, str] = {}
    timers: dict[str, dict] = {}
    notes, deviations, end = [], [], None
    for r in rows:
        kind = r.get("kind")
        if kind == "check":
            checked[str(r.get("step"))] = r.get("at")
        elif kind == "uncheck":
            checked.pop(str(r.get("step")), None)
        elif kind == "note":
            notes.append({"at": r.get("at"), "text": r.get("text"), "step": r.get("step")})
        elif kind == "deviation":
            deviations.append({"at": r.get("at"), "text": r.get("text"), "step": r.get("step")})
        elif kind == "timer":
            t = timers.setdefault(str(r.get("step")), {"started": None, "stopped": None})
            if r.get("action") == "start":
                t.update({"started": r.get("at"), "stopped": None})
            else:
                t["stopped"] = r.get("at")
        elif kind == "end":
            end = {"at": r.get("at"), "outcome": r.get("outcome")}
    return {"id": run_id, "code": start.get("code"), "template": start.get("template"), "title": start.get("title"),
            "by": start.get("by"), "started": start.get("at"), "ended": end, "steps": steps,
            "checked": checked, "timers": timers, "notes": notes, "deviations": deviations,
            "done": sum(1 for s in steps if s["id"] in checked), "total": len(steps)}


def runs(root: Path, limit: int = 30) -> list[dict]:
    folder = runs_dir(root)
    out = []
    for path in sorted(folder.glob("*.jsonl"), reverse=True)[:limit] if folder.is_dir() else []:
        state = run_state(path.stem, read_jsonl(path)) if RUN_RE.match(path.stem) else None
        if state:
            out.append({k: state[k] for k in ("id", "code", "template", "title", "by", "started", "ended", "done", "total")}
                       | {"deviations": len(state["deviations"])})
    return out


def get_run(app, ctx, query, body) -> dict:
    lv = project_level(app, ctx)
    run_id = need(q(query, "id"), RUN_RE, "id")
    state = run_state(run_id, read_jsonl(runs_dir(lv.repo) / f"{run_id}.jsonl"))
    if state is None:
        raise DataError(404, f"no run {run_id}")
    return state


def start_run(app, ctx, query, body) -> dict:
    if ctx.screen:
        raise DataError(403, "not on a shared screen")
    lv = project_level(app, ctx)
    root = lv.repo
    slug = need(body.get("template"), SLUG_RE, "template")
    code = code_of(body.get("code"))
    require_gate(app, root, "a run")
    text = read_text(templates_dir(root) / f"{slug}.md")
    if text is None:
        raise DataError(404, f"no session template {slug}")
    row = roster(root).get(code)
    if row is None:
        raise DataError(409, f"{code} is not on the roster: add the code first", "roster")
    if row["status"] in ENDED:
        raise DataError(409, f"{code} is {row['status']}: no new run", "roster")
    template = parse_template(slug, text)
    handle = handle_of(app)
    base = f"{app.data.today():%Y%m%d}-{code}-{slug}"
    run_id, n = base, 2
    while (runs_dir(root) / f"{run_id}.jsonl").exists():
        run_id, n = f"{base}-{n}", n + 1
    if not RUN_RE.match(run_id):
        raise DataError(400, "the run id would be too long: use a shorter template slug")
    rel = f"experiment/runs/{run_id}.jsonl"
    with writing(app, lv):
        append_line(lv.root / rel, {"kind": "start", "at": now_iso(app), "by": handle, "template": slug,
                                    "title": template["title"], "code": code, "steps": template["steps"]})
        sync = record(app, lv, [rel], f"lab: run {run_id} started")
    return {**run_state(run_id, read_jsonl(lv.root / rel)), **sync}


def log_run(app, ctx, query, body) -> dict:
    if ctx.screen:
        raise DataError(403, "not on a shared screen")
    lv = project_level(app, ctx)
    run_id = need(body.get("id"), RUN_RE, "id")
    rel = f"experiment/runs/{run_id}.jsonl"
    path = lv.root / rel
    state = run_state(run_id, read_jsonl(path))
    if state is None:
        raise DataError(404, f"no run {run_id}")
    if state["ended"]:
        raise DataError(409, "this run has ended: its log is closed", "ended")
    kind = body.get("kind")
    if kind not in RUN_KINDS:
        raise DataError(400, f"kind is one of {', '.join(RUN_KINDS)}")
    row: dict = {"kind": kind, "at": now_iso(app), "by": handle_of(app)}
    step = body.get("step")
    if step is not None or kind in ("check", "uncheck", "timer"):
        if step not in {s["id"] for s in state["steps"]}:
            raise DataError(400, "step is not a step of this run")
        row["step"] = step
    if kind in ("note", "deviation"):
        row["text"] = one_line(body.get("text"), "text", required=True)
    if kind == "timer":
        if body.get("action") not in ("start", "stop"):
            raise DataError(400, "a timer action is start or stop")
        row["action"] = body["action"]
    outcome = None
    if kind == "end":
        outcome = body.get("outcome")
        if outcome is not None and outcome not in OUTCOMES:
            raise DataError(400, f"outcome is one of {', '.join(OUTCOMES)}")
        row["outcome"] = outcome
    with writing(app, lv):
        append_line(path, row)
        sync = record(app, lv, [rel], f"lab: run {run_id} {kind}")
    if outcome:
        add_roster_event(app, lv, state["code"], outcome, {"note": None, "run": run_id})
    return {**run_state(run_id, read_jsonl(path)), **sync}


# ── the hive: resources, bookings, consumables, competences, onboarding, departures ─────────────

def config_of(lv: Level) -> dict:
    data = read_json(lv.root / "app" / "resources.json", {}) or {}
    data = data if isinstance(data, dict) else {}
    return {k: [x for x in data.get(k) or [] if isinstance(x, dict)] if isinstance(data.get(k), list) else []
            for k in CONFIG_KEYS}


def own_rows(lv: Level, folder: str) -> list[dict]:
    """Every line of app/{folder}/**/{handle}.jsonl, each with `by` from its file name (a person writes only their own)."""
    base = lv.root / "app" / folder
    out = []
    for path in sorted(base.rglob("*.jsonl")) if base.is_dir() else []:
        if HANDLE_RE.match(path.stem):
            for i, row in enumerate(read_jsonl(path)):
                out.append({**row, "by": path.stem, "_order": (str(row.get("at") or ""), path.stem, i),
                            "_file": path.relative_to(lv.root).as_posix()})
    out.sort(key=lambda r: r["_order"])
    return out


def bookings(lv: Level) -> list[dict]:
    """Active bookings (a later cancel line by the same person removes one), oldest first."""
    found: dict[str, dict] = {}
    for row in own_rows(lv, "bookings"):
        bid = row.get("id")
        if not isinstance(bid, str) or not BOOKING_RE.match(bid):
            continue
        if row.get("cancel"):
            if bid in found and found[bid]["by"] == row["by"]:
                found.pop(bid)
            continue
        try:
            start, end = datetime.fromisoformat(str(row.get("start"))), datetime.fromisoformat(str(row.get("end")))
        except ValueError:
            continue
        if end <= start:
            continue
        found[bid] = {"id": bid, "resource": row.get("resource"), "start": row["start"], "end": row["end"], "by": row["by"],
                      "project": row.get("project"), "purpose": row.get("purpose"), "kind": row.get("kind") or "booking",
                      "_file": row["_file"]}
    return sorted(found.values(), key=lambda b: (b["start"], b["id"]))


def conflicts(items: list[dict]) -> list[dict]:
    """Double bookings: two active bookings of one resource whose times overlap."""
    out = []
    by_resource: dict[str, list[dict]] = {}
    for b in items:
        by_resource.setdefault(str(b["resource"]), []).append(b)
    for resource, rows in by_resource.items():
        rows.sort(key=lambda b: b["start"])
        for i, a in enumerate(rows):
            for b in rows[i + 1:]:
                if b["start"] >= a["end"]:
                    break
                out.append({"resource": resource, "ids": [a["id"], b["id"]], "start": max(a["start"], b["start"]),
                            "end": min(a["end"], b["end"])})
    return out


def latest(rows: list[dict], key) -> dict:
    out: dict = {}
    for row in rows:
        out[key(row)] = row
    return out


def members(lv: Level) -> list[str]:
    """The handles in members.md's handle column."""
    handles, column = [], None
    for line in (read_text(lv.root / "members.md") or "").splitlines():
        cells = [c.strip().strip("`@") for c in line.strip().strip("|").split("|")] if line.strip().startswith("|") else []
        if not cells:
            continue
        if column is None:
            lowered = [c.lower() for c in cells]
            column = lowered.index("handle") if "handle" in lowered else None
            continue
        if column < len(cells) and HANDLE_RE.match(cells[column]) and not set(cells[column]) <= {"-"}:
            handles.append(cells[column])
    return handles


def matrix(lv: Level, config: dict) -> dict[str, dict[str, dict]]:
    """who → competence → the latest sign-off {granted, by, at}."""
    known = {c.get("id") for c in config["competences"]}
    grants = latest([r for r in own_rows(lv, "competence") if r.get("competence") in known and isinstance(r.get("who"), str)
                     and r["who"] != r["by"]], lambda r: (r["who"], r["competence"]))
    out: dict[str, dict[str, dict]] = {}
    for (who, comp), r in grants.items():
        out.setdefault(who, {})[comp] = {"granted": bool(r.get("granted")), "by": r["by"], "at": r.get("at")}
    return out


def stock(lv: Level, config: dict) -> list[dict]:
    used: dict[str, int] = {}
    for r in own_rows(lv, "consumables"):
        if isinstance(r.get("delta"), int) and not isinstance(r.get("delta"), bool):
            used[str(r.get("item"))] = used.get(str(r.get("item")), 0) + r["delta"]
    out = []
    for c in config["consumables"]:
        start = c.get("start") if isinstance(c.get("start"), int) else 0
        level = start + used.get(str(c.get("id")), 0)
        low = c.get("low") if isinstance(c.get("low"), int) else None
        out.append({"id": c.get("id"), "name": c.get("name") or c.get("id"), "unit": c.get("unit"), "stock": level,
                    "low": low, "is_low": low is not None and level <= low})
    return out


def onboarding(lv: Level, config: dict, handle: str | None) -> list[dict]:
    mine = latest([r for r in own_rows(lv, "onboarding") if r["by"] == handle], lambda r: (r.get("path"), r.get("step")))
    out = []
    for p in config["onboarding"]:
        steps = [s for s in p.get("steps") or [] if isinstance(s, dict)]
        out.append({"id": p.get("id"), "title": p.get("title") or p.get("id"),
                    "steps": [{"id": s.get("id"), "title": s.get("title") or s.get("id"), "competence": s.get("competence"),
                               "done": bool(mine.get((p.get("id"), s.get("id")), {}).get("done"))} for s in steps]})
    return out


def departures(app, ctx: Context, lv: Level, config: dict, grid: dict[str, dict[str, dict]]) -> list[dict]:
    """People leaving within LEAVING_DAYS: their open tasks, the competences only they hold, what they keep."""
    today = app.data.today()
    pj = script("projects")
    boards = [(lv.key, pj.read_board(lv.root / "tasks"))]
    if ctx.root is not None:
        boards.append(("project", pj.read_board(ctx.root / ".neuroflow" / "tasks")))
    labels = {c.get("id"): c.get("label") or c.get("id") for c in config["competences"]}
    out = []
    for entry in config["leaving"]:
        who, when = entry.get("handle"), entry.get("date")
        try:
            days = (date.fromisoformat(str(when)[:10]) - today).days
        except ValueError:
            continue
        if not isinstance(who, str) or days < 0 or days > LEAVING_DAYS:
            continue
        tasks = [{"level": key, "slug": t["slug"], "title": t["title"], "due": t["due"]}
                 for key, board in boards for t in board if t.get("open") and t.get("owner") == who]
        holders = {comp: [p for p, comps in grid.items() if comps.get(comp, {}).get("granted")] for comp in labels}
        sole = [labels[c] for c, people in holders.items() if people == [who]]
        keeps = [r.get("name") or r.get("id") for r in config["resources"] if r.get("keeper") == who]
        out.append({"handle": who, "date": str(when)[:10], "days": days, "tasks": tasks, "sole": sole, "keeps": keeps})
    return sorted(out, key=lambda d: d["days"])


def get_hive(app, ctx, query, body) -> dict:
    lv = hive_level(app, ctx, q(query, "level"))
    today = app.data.today()
    start = day_of(q(query, "from"), "from") if q(query, "from") else today - timedelta(days=WINDOW_BEFORE)
    end = day_of(q(query, "to"), "to") if q(query, "to") else today + timedelta(days=WINDOW_AFTER)
    if not start <= end <= start + timedelta(days=366):
        raise DataError(400, "the window is from ≤ to, at most a year")
    config = config_of(lv)
    handle = app.data.handle()
    active = bookings(lv)
    lo, hi = start.isoformat(), (end + timedelta(days=1)).isoformat()
    shown = [b for b in active if b["end"] > lo and b["start"] < hi]
    clash = conflicts(active)
    flagged = {i for c in clash for i in c["ids"]}
    grid = matrix(lv, config)
    people = sorted(set(members(lv)) | set(grid) | {e.get("handle") for e in config["leaving"] if isinstance(e.get("handle"), str)})
    return {
        "level": lv.key, "name": lv.name, "handle": handle, "from": start.isoformat(), "to": end.isoformat(),
        "resources": [{"id": r.get("id"), "name": r.get("name") or r.get("id"), "kind": r.get("kind"),
                       "needs": r.get("needs") if isinstance(r.get("needs"), list) else [], "keeper": r.get("keeper")}
                      for r in config["resources"]],
        "bookings": [{k: v for k, v in b.items() if k != "_file"} | {"conflict": b["id"] in flagged, "mine": b["by"] == handle}
                     for b in shown],
        "conflicts": [c for c in clash if c["end"] > lo and c["start"] < hi],
        "consumables": stock(lv, config),
        "competences": [{"id": c.get("id"), "label": c.get("label") or c.get("id")} for c in config["competences"]],
        "people": people,
        "matrix": grid,
        "onboarding": onboarding(lv, config, handle),
        "departures": departures(app, ctx, lv, config, grid),
    }


def hive_write(app, lv: Level, folder: str, row: dict, message: str, month: str | None = None) -> dict:
    handle = handle_of(app)
    rel = f"app/{folder}/{month + '/' if month else ''}{handle}.jsonl"
    with writing(app, lv):
        append_line(lv.root / rel, {"at": now_iso(app), **row})
        sync = record(app, lv, [rel], message)
    return {**sync, "file": rel}


def may_run(lv: Level, config: dict, handle: str, resource: dict) -> list[str]:
    """The competences a resource needs that this person has no sign-off for."""
    needs = [n for n in resource.get("needs") or [] if isinstance(n, str)]
    mine = matrix(lv, config).get(handle, {})
    return [n for n in needs if not mine.get(n, {}).get("granted")]


def post_book(app, ctx, query, body) -> dict:
    if ctx.screen:
        raise DataError(403, "not on a shared screen")
    lv = hive_level(app, ctx, body.get("level") if isinstance(body.get("level"), str) else None)
    config = config_of(lv)
    rid = need(body.get("resource"), ID_RE, "resource")
    resource = next((r for r in config["resources"] if r.get("id") == rid), None)
    if resource is None:
        raise DataError(404, f"no resource {rid} in {lv.name}'s app/resources.json")
    start, end = stamp(body.get("start"), "start"), stamp(body.get("end"), "end")
    if not start < end <= start + MAX_BOOKING:
        raise DataError(400, "end must be after start, within 14 days")
    handle = handle_of(app)
    missing = may_run(lv, config, handle, resource)
    if missing:
        raise DataError(409, f"{rid} needs a sign-off you do not have yet: {', '.join(missing)}", "competence")
    overlap = [b for b in bookings(lv) if b["resource"] == rid and b["start"] < body["end"] and b["end"] > body["start"]]
    if overlap:
        b = overlap[0]
        raise DataError(409, f"{rid} is booked {b['start']}–{b['end'][11:]} by {b['by']}", "double-booking")
    code = body.get("code")
    project = None
    if code is not None:
        code = code_of(code)
        plv = project_level(app, ctx)
        require_gate(app, plv.repo, f"scheduling {code}")
        if roster(plv.repo).get(code, {}).get("status") in ENDED:
            raise DataError(409, f"{code} is {roster(plv.repo)[code]['status']}: no new slot", "roster")
        project = plv.name
    bid = "b-" + secrets.token_hex(5)
    row = {"id": bid, "resource": rid, "start": body["start"], "end": body["end"],
           "kind": "session" if code else "booking", "project": project or one_line(body.get("project"), "project", 80),
           "purpose": one_line(body.get("purpose"), "purpose", 120)}
    result = hive_write(app, lv, "bookings", {k: v for k, v in row.items() if v is not None},
                        f"lab: book {rid} {body['start']}", month=body["start"][:7])
    out = {"id": bid, "level": lv.key, **result}
    if code:
        out["roster"] = add_roster_event(app, plv, code, "scheduled",
                                         {"slot": {"booking": bid, "hive": lv.key, "resource": rid,
                                                   "start": body["start"], "end": body["end"]}, "note": None})
    return out


def post_cancel(app, ctx, query, body) -> dict:
    if ctx.screen:
        raise DataError(403, "not on a shared screen")
    lv = hive_level(app, ctx, body.get("level") if isinstance(body.get("level"), str) else None)
    bid = need(body.get("id"), BOOKING_RE, "id")
    handle = handle_of(app)
    found = next((b for b in bookings(lv) if b["id"] == bid), None)
    if found is None:
        raise DataError(404, f"no active booking {bid}")
    if found["by"] != handle:
        raise DataError(403, f"{bid} is {found['by']}'s booking: only they cancel it", "not-yours")
    return {"id": bid, **hive_write(app, lv, "bookings", {"id": bid, "cancel": True}, f"lab: cancel {bid}",
                                    month=Path(found["_file"]).parent.name)}


def post_consumable(app, ctx, query, body) -> dict:
    if ctx.screen:
        raise DataError(403, "not on a shared screen")
    lv = hive_level(app, ctx, body.get("level") if isinstance(body.get("level"), str) else None)
    item = need(body.get("item"), ID_RE, "item")
    if item not in {c.get("id") for c in config_of(lv)["consumables"]}:
        raise DataError(404, f"no consumable {item}")
    delta = body.get("delta")
    if not isinstance(delta, int) or isinstance(delta, bool) or delta == 0 or abs(delta) > 10000:
        raise DataError(400, "delta is a whole number, not 0: negative for use, positive for a restock")
    return hive_write(app, lv, "consumables", {"item": item, "delta": delta, "note": one_line(body.get("note"), "note", 200)},
                      f"lab: {item} {delta:+d}")


def post_competence(app, ctx, query, body) -> dict:
    if ctx.screen:
        raise DataError(403, "not on a shared screen")
    lv = hive_level(app, ctx, body.get("level") if isinstance(body.get("level"), str) else None)
    who = need(body.get("who"), HANDLE_RE, "who")
    comp = need(body.get("competence"), ID_RE, "competence")
    if comp not in {c.get("id") for c in config_of(lv)["competences"]}:
        raise DataError(404, f"no competence {comp}")
    if who == handle_of(app):
        raise DataError(409, "a sign-off comes from someone else: nobody signs themselves off", "self")
    if not isinstance(body.get("granted"), bool):
        raise DataError(400, "granted is true or false")
    return hive_write(app, lv, "competence", {"who": who, "competence": comp, "granted": body["granted"]},
                      f"lab: {'sign off' if body['granted'] else 'withdraw'} {comp} for {who}")


def post_onboarding(app, ctx, query, body) -> dict:
    if ctx.screen:
        raise DataError(403, "not on a shared screen")
    lv = hive_level(app, ctx, body.get("level") if isinstance(body.get("level"), str) else None)
    pid, sid = need(body.get("path"), ID_RE, "path"), need(body.get("step"), ID_RE, "step")
    path = next((p for p in config_of(lv)["onboarding"] if p.get("id") == pid), None)
    if path is None or sid not in {s.get("id") for s in path.get("steps") or [] if isinstance(s, dict)}:
        raise DataError(404, f"no onboarding step {pid}/{sid}")
    if not isinstance(body.get("done"), bool):
        raise DataError(400, "done is true or false")
    return hive_write(app, lv, "onboarding", {"path": pid, "step": sid, "done": body["done"]}, f"lab: onboarding {pid}/{sid}")


def clean_config(key: str, items) -> list[dict]:
    """One list of app/resources.json, checked: ids, short texts, known shapes; never markup or contact details."""
    if not isinstance(items, list) or len(items) > 200:
        raise DataError(400, f"{key} must be a list of at most 200 entries")
    out, seen = [], set()
    for raw in items:
        if not isinstance(raw, dict):
            raise DataError(400, f"each of {key} is an object")
        if key == "leaving":
            entry = {"handle": need(raw.get("handle"), HANDLE_RE, "handle"), "date": day_of(raw.get("date"), "date").isoformat()}
            out.append(entry)
            continue
        rid = need(raw.get("id"), ID_RE, f"{key} id")
        if rid in seen:
            raise DataError(400, f"{key} id {rid} twice")
        seen.add(rid)
        if key == "resources":
            needs = raw.get("needs") or []
            if not isinstance(needs, list) or any(not isinstance(n, str) or not ID_RE.match(n) for n in needs):
                raise DataError(400, "needs lists competence ids")
            keeper = raw.get("keeper")
            entry = {"id": rid, "name": one_line(raw.get("name"), "name", 80) or rid,
                     "kind": one_line(raw.get("kind"), "kind", 30), "needs": needs,
                     "keeper": need(keeper, HANDLE_RE, "keeper") if keeper else None}
        elif key == "consumables":
            for n in ("start", "low"):
                if raw.get(n) is not None and (not isinstance(raw.get(n), int) or isinstance(raw.get(n), bool)):
                    raise DataError(400, f"{n} is a whole number")
            entry = {"id": rid, "name": one_line(raw.get("name"), "name", 80) or rid, "unit": one_line(raw.get("unit"), "unit", 20),
                     "start": raw.get("start") or 0, "low": raw.get("low")}
        elif key == "competences":
            entry = {"id": rid, "label": one_line(raw.get("label"), "label", 80) or rid}
        else:  # onboarding
            steps = raw.get("steps") or []
            if not isinstance(steps, list) or len(steps) > 50:
                raise DataError(400, "steps is a list of at most 50")
            entry = {"id": rid, "title": one_line(raw.get("title"), "title", 80) or rid,
                     "steps": [{"id": need(s.get("id") if isinstance(s, dict) else None, ID_RE, "step id"),
                                "title": one_line(s.get("title"), "title", 120) or s.get("id"),
                                **({"competence": need(s["competence"], ID_RE, "competence")} if s.get("competence") else {})}
                               for s in steps]}
        out.append({k: v for k, v in entry.items() if v is not None})
    return out


def post_resources(app, ctx, query, body) -> dict:
    if ctx.screen:
        raise DataError(403, "not on a shared screen")
    lv = hive_level(app, ctx, body.get("level") if isinstance(body.get("level"), str) else None)
    given = {k: clean_config(k, body[k]) for k in CONFIG_KEYS if k in body}
    if not given:
        raise DataError(400, f"name at least one of {', '.join(CONFIG_KEYS)}")
    rel = "app/resources.json"
    with writing(app, lv):
        current = read_json(lv.root / rel, {}) or {}
        current = current if isinstance(current, dict) else {}
        app_data.write_json_atomic(lv.root / rel, {**current, **given})
        sync = record(app, lv, [rel], f"lab: resources ({', '.join(given)})")
    return {"changed": sorted(given), **sync}


# ── the overview ────────────────────────────────────────────────────────────────────────────────

def overview(app, ctx, query, body) -> dict:
    levels = app.data.levels(ctx)
    out = {"handle": app.data.handle(), "screen": ctx.screen, "project": None,
           "hives": [{"key": lv.key, "name": lv.name} for lv in levels.values() if lv.kind == "hive"]}
    if "project" in levels:
        root = levels["project"].repo
        rows = roster(root)
        identity = None if ctx.screen else read_identity(app, root)
        out["project"] = {
            "name": levels["project"].name,
            "gate": gate(app, root),
            "cap": cap_state(app, root, rows),
            "templates": templates(root),
            "roster": [{**{k: v for k, v in r.items() if k != "history"}, "history": r["history"][-6:],
                        "identity": None if identity is None else r["code"] in identity}
                       for r in sorted(rows.values(), key=lambda r: r["code"])],
            "runs": runs(root),
        }
    return out


ROUTES = {
    ("GET", "/api/lab"): overview,
    ("GET", "/api/lab/template"): get_template,
    ("POST", "/api/lab/template"): save_template,
    ("GET", "/api/lab/run"): get_run,
    ("POST", "/api/lab/run/start"): start_run,
    ("POST", "/api/lab/run/log"): log_run,
    ("POST", "/api/lab/roster"): post_roster,
    ("GET", "/api/lab/identity"): get_identity,
    ("POST", "/api/lab/identity"): post_identity,
    ("GET", "/api/lab/hive"): get_hive,
    ("POST", "/api/lab/book"): post_book,
    ("POST", "/api/lab/book/cancel"): post_cancel,
    ("POST", "/api/lab/consumable"): post_consumable,
    ("POST", "/api/lab/competence"): post_competence,
    ("POST", "/api/lab/onboarding"): post_onboarding,
    ("POST", "/api/lab/resources"): post_resources,
}
