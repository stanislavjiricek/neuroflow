#!/usr/bin/env python3
"""neuroflow live in a meeting: the extractor that turns transcript lines into what is happening (a digest per agenda
stop) and what to act on (proposals: tasks, decisions, tension outcomes, new tensions, updates, the next item, a
person's spoken consent; and actionable points), through one persistent Claude session per meeting.

It never writes to a meeting. A proposal becomes a live event only when a person accepts it (the app's
POST /api/audio/proposal, or the terminal pane), through the same code as a typed line — so Undo works as for any
line (0.2.37). Its own files live beside the recording, on this machine (`~/.neuroflow/app/audio/{session}/`):

    extract.jsonl     one line per tick: tick, at, upto (the segments it had read), stop, digest, proposals, points,
                      question, participants, ms (how long the model took)
    answers.jsonl     one line per person's answer on a proposal: id, action (accept | dismiss), by, at, event

Everything a tick sends is the meeting's own: the agenda, the roster's handles and names, the tensions, the new lines,
the digest so far and the open proposals — never the audio, never anything from another level.

Subcommands (each takes --json):

    state --session ID            the digest, the proposals with their status, the points, the last question
    run --session ID --context FILE [--model haiku]
                                  the extractor beside a terminal recording (`meeting_audio.py record`): a tick when
                                  one is due, until the recording is closed; prints each digest bullet (`· text`), each
                                  proposal (`[p-…] task: text → @owner due:…`) and an addressed question (`? text`)
    answer --session ID --id P --action accept|dismiss [--event E]
                                  records a person's answer on a proposal (the prose writes the accepted line itself)
    validate FILE                 checks one model answer (JSON) against the schema; prints what it kept and dropped
    prompt                        prints the system prompt the session runs with

Exit codes: 0 done; 1 a finding (no such session); 2 usage or runtime error.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import unicodedata
from datetime import date, datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent

KINDS = ("task", "decision", "outcome", "tension", "update", "next", "consent")
OUTCOMES = ("decision", "tasks", "info", "open")
POINT_ACTIONS = ("idea", "task", "wiki", "read", "timeline", "tension")
MAX_TEXT = 300
MAX_DIGEST = 3  # new digest bullets per tick
MAX_PROPOSALS = 6
MAX_POINTS = 2
TICK_MIN_LINES = 2  # a tick waits for this many new lines ...
TICK_MAX_WAIT_S = 6.0  # ... or this long after the first one
RESTART_EVERY = 24  # ticks: a fresh session keeps the context small (the state is re-sent from the files)
BUDGET_CHARS = 9000  # the tick's input, at most
HANDLE_RE = re.compile(r"^@?[A-Za-z0-9][A-Za-z0-9-]{0,38}$")
STOP_RE = re.compile(r"^[a-z][a-z0-9-]{0,40}$")

SYSTEM = """You are neuroflow live, listening to a team meeting. Each message gives you the meeting's context and the
newest transcript lines (any language, often mixed; a line may be misheard). Answer with ONE JSON object, nothing else:

{"stop": "<the agenda stop id being discussed, or null>",
 "digest": ["<a short bullet of what was just said or agreed, in the language it was said in>"],
 "proposals": [{"kind": "task|decision|outcome|tension|update|next|consent",
                "text": "<a task's title, a decision, a tension, an update; for consent: what the person agreed to>",
                "owner": "<@handle from the roster, or null>", "due": "<YYYY-MM-DD or null>",
                "of": "<the stop id it belongs to, or null>", "outcome": "<decision|tasks|info|open, kind outcome only>",
                "who": "<the speaker label or @handle, for consent>", "confidence": 0.0, "evidence": [<line numbers>]}],
 "points": [{"text": "<something worth acting on that connects to what you were given>", "action": "idea|task|wiki|read|timeline|tension"}],
 "question": {"addressed": false, "text": null, "lang": null},
 "participants": [{"label": "<speaker label>", "name": "<a name said>", "handle": "<@handle or null>", "how": "introduced|addressed"}]}

Rules:
- Propose only what the lines say. A task needs something someone will do; an owner only when the lines name or clearly
  imply them (a roster handle), else null — never guess. A due date only when said; resolve "Friday" from the date given.
- kind "outcome" settles a tension stop (of = its id) when the group agrees on how it ends. kind "next" when the group
  moves on to another stop (of = that stop). kind "consent" when a person says yes (or no) to the recording.
- Never repeat a proposal already open (their ids are listed); never re-propose something dismissed.
- question.addressed is true only when a line speaks TO neuroflow and asks something ("neuroflow, when is ...?"); a line
  that merely mentions neuroflow is not addressed. The name may be misheard (neuralflow, euroflow, your flow).
- Keep every text in the language it was said in. Never describe anyone's tone, mood or emotion.
- digest: at most 3 new bullets, only what is new. Empty lists are fine: most ticks propose nothing."""


class UsageError(Exception):
    """Bad input: exit 2."""


class Finding(Exception):
    """No such session: exit 1."""


# ── the audio session's files (meeting_audio.py owns the folder) ────────────────────────────────

def _meeting_audio():
    name = "meeting_audio"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, HERE / "meeting_audio.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


# ── ids and the schema ──────────────────────────────────────────────────────────────────────────

def fold(text: str) -> str:
    text = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def stable_id(kind: str, text: str, of: str | None) -> str:
    """The same proposal said again gets the same id, so it is never shown twice."""
    digest = hashlib.sha1(f"{kind}|{fold(text)}|{of or ''}".encode("utf-8")).hexdigest()[:10]
    return f"p-{digest}"


def _clean_text(value) -> str | None:
    if not isinstance(value, str):
        return None
    text = " ".join(value.split())
    return text[:MAX_TEXT] if text else None


def _handle(value, roster: set[str]) -> tuple[str | None, bool]:
    """(the handle, whether a name was given that is not in the roster: then the owner is asked, never guessed)."""
    if not isinstance(value, str) or not value.strip() or value.strip().lower() in ("null", "none"):
        return None, False
    h = value.strip().lstrip("@").lower()
    if HANDLE_RE.match(h) and h in roster:
        return h, False
    return None, True


def _date(value) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        return date.fromisoformat(value.strip()).isoformat()
    except ValueError:
        return None


def parse_answer(text: str) -> dict | None:
    """The one JSON object of a model answer (fences and words around it are tolerated)."""
    if not isinstance(text, str):
        return None
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        value = json.loads(text[start:end + 1])
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


def validate(answer: dict, stops: set[str], roster: set[str], known: set[str] | None = None) -> tuple[dict, list[str]]:
    """The answer cut to the schema: what is kept, and why anything was dropped. Never raises."""
    known = known or set()
    dropped: list[str] = []
    stop = answer.get("stop")
    stop = stop if isinstance(stop, str) and stop in stops else None
    digest = [t for t in (_clean_text(x) for x in answer.get("digest") or [] if isinstance(answer.get("digest"), list)) if t][:MAX_DIGEST]
    proposals = []
    raw_props = answer.get("proposals") if isinstance(answer.get("proposals"), list) else []
    for item in raw_props:
        if not isinstance(item, dict):
            dropped.append("a proposal that is not an object")
            continue
        kind = item.get("kind")
        text = _clean_text(item.get("text"))
        if kind not in KINDS:
            dropped.append(f"unknown kind {kind!r}")
            continue
        if text is None and kind != "next":
            dropped.append(f"a {kind} without text")
            continue
        of = item.get("of") if isinstance(item.get("of"), str) and item.get("of") in stops else None
        if kind in ("outcome", "next") and of is None:
            dropped.append(f"a {kind} without a known stop")
            continue
        outcome = item.get("outcome") if kind == "outcome" else None
        if kind == "outcome" and outcome not in OUTCOMES:
            dropped.append("an outcome without decision|tasks|info|open")
            continue
        owner, ask_owner = _handle(item.get("owner"), roster) if kind == "task" else (None, False)
        pid = stable_id(kind, text or of or "", of)
        if pid in known or any(p["id"] == pid for p in proposals):
            continue
        try:
            confidence = max(0.0, min(1.0, float(item.get("confidence", 0.5))))
        except (TypeError, ValueError):
            confidence = 0.5
        evidence = [int(n) for n in item.get("evidence") or [] if isinstance(n, (int, float)) and not isinstance(n, bool)][:8] \
            if isinstance(item.get("evidence"), list) else []
        row = {"id": pid, "kind": kind, "text": text or "", "owner": owner, "due": _date(item.get("due")) if kind == "task" else None,
               "of": of, "confidence": round(confidence, 2), "evidence": evidence}
        if kind == "outcome":
            row["outcome"] = outcome
        if kind == "task" and ask_owner:
            row["ask_owner"] = True
        if kind == "consent":
            who = item.get("who")
            row["who"] = who.strip()[:80] if isinstance(who, str) and who.strip() else None
            row["answer"] = "no" if re.search(r"\b(no|ne|nein|non)\b", fold(text or "")) else "yes"
        proposals.append(row)
        if len(proposals) == MAX_PROPOSALS:
            break
    points = []
    for item in answer.get("points") or [] if isinstance(answer.get("points"), list) else []:
        text = _clean_text(item.get("text")) if isinstance(item, dict) else None
        if text is None:
            continue
        action = item.get("action") if item.get("action") in POINT_ACTIONS else "idea"
        points.append({"id": stable_id("point", text, None), "text": text, "action": action})
        if len(points) == MAX_POINTS:
            break
    q = answer.get("question") if isinstance(answer.get("question"), dict) else {}
    question = {"addressed": q.get("addressed") is True and bool(_clean_text(q.get("text"))),
                "text": _clean_text(q.get("text")), "lang": q.get("lang") if isinstance(q.get("lang"), str) else None}
    participants = []
    for item in answer.get("participants") or [] if isinstance(answer.get("participants"), list) else []:
        if not isinstance(item, dict):
            continue
        name = _clean_text(item.get("name"))
        label = _clean_text(item.get("label"))
        if not name:
            continue
        handle, _ = _handle(item.get("handle"), roster)
        participants.append({"label": (label or "")[:40], "name": name[:80], "handle": handle,
                             "how": item.get("how") if item.get("how") in ("introduced", "addressed") else "introduced"})
    return {"stop": stop, "digest": digest, "proposals": proposals, "points": points, "question": question,
            "participants": participants[:8]}, dropped


# ── the tick's input ────────────────────────────────────────────────────────────────────────────

def tick_input(context: dict, lines: list[dict], state: dict, budget: int = BUDGET_CHARS) -> str:
    """What one tick sends: the meeting (title, date, roster, agenda stops, the current stop), the digest so far, the
    open and dismissed proposals' ids, and the new lines numbered by their place in the session."""
    roster = context.get("roster") or []
    stops = context.get("stops") or []
    head = [f"Meeting: {context.get('title') or '?'} · {context.get('date') or ''} · today is {context.get('today') or date.today().isoformat()}",
            "Roster: " + (", ".join(f"@{p['handle']} ({p.get('name') or p['handle']})" for p in roster) or "(none)"),
            "Agenda stops:"]
    head += [f"  {s['id']}: {s.get('kind', '')} {s.get('text', '')}"[:200] for s in stops[:40]]
    if context.get("current"):
        head.append(f"Current stop (the app): {context['current']}")
    digest = [d for d in state.get("digest", [])][-8:]
    if digest:
        head.append("Digest so far: " + " | ".join(d["text"] for d in digest))
    open_ids = [f"{p['id']} {p['kind']} \"{p['text'][:60]}\"" for p in state.get("proposals", []) if p.get("status") == "pending"][:20]
    if open_ids:
        head.append("Open proposals (do not repeat): " + "; ".join(open_ids))
    gone = [p["id"] for p in state.get("proposals", []) if p.get("status") in ("accepted", "dismissed")][-30:]
    if gone:
        head.append("Already answered (never again): " + ", ".join(gone))
    text = "\n".join(head) + "\nNew lines:\n"
    body = [f"[{ln['n']}] {ln.get('at', '')} {ln.get('speaker') or ln.get('source') or '?'}: {ln['text']}" for ln in lines]
    while body and len(text) + sum(len(b) + 1 for b in body) > budget:
        body.pop(0)  # the newest lines matter most
    return text + "\n".join(body)


# ── state: the files beside the recording ───────────────────────────────────────────────────────

def _read_jsonl(path: Path) -> list[dict]:
    return _meeting_audio().read_jsonl(path)


def _append(path: Path, row: dict) -> None:
    _meeting_audio().append_jsonl(path, row)


def state(folder: Path) -> dict:
    """The digest (oldest first, each with its stop), the proposals with their status (pending, accepted,
    dismissed), the points, the last question, the participants heard, and how far the extractor has read."""
    ticks = _read_jsonl(folder / "extract.jsonl")
    answers = {}
    for row in _read_jsonl(folder / "answers.jsonl"):
        if isinstance(row.get("id"), str):
            answers[row["id"]] = row
    digest, proposals, points, participants = [], {}, {}, {}
    question, upto, last_stop = None, 0, None
    for t in ticks:
        upto = max(upto, int(t.get("upto") or 0))
        last_stop = t.get("stop") or last_stop
        for text in t.get("digest") or []:
            digest.append({"text": text, "stop": t.get("stop"), "tick": t.get("tick")})
        for p in t.get("proposals") or []:
            if p.get("id") not in proposals:
                proposals[p["id"]] = {**p, "tick": t.get("tick"), "at": t.get("at")}
        for p in t.get("points") or []:
            points.setdefault(p["id"], {**p, "tick": t.get("tick")})
        for person in t.get("participants") or []:
            participants[(person.get("handle") or person.get("name") or "").lower()] = person
        if (t.get("question") or {}).get("addressed"):
            question = {**t["question"], "tick": t.get("tick")}
    out = []
    for p in proposals.values():
        answer = answers.get(p["id"])
        status = "pending" if answer is None else ("accepted" if answer.get("action") == "accept" else "dismissed")
        out.append({**p, "status": status, **({"event": answer.get("event"), "by": answer.get("by")} if answer else {})})
    return {"digest": digest, "proposals": out, "points": list(points.values()), "question": question,
            "participants": list(participants.values()), "upto": upto, "stop": last_stop, "ticks": len(ticks)}


def answer(folder: Path, pid: str, action: str, by: str, event: str | None = None) -> dict:
    if action not in ("accept", "dismiss"):
        raise UsageError("action is accept or dismiss")
    row = {"id": pid, "action": action, "by": by, "at": now_iso(), "event": event}
    _append(folder / "answers.jsonl", row)
    return row


# ── the model: one persistent session ───────────────────────────────────────────────────────────

def claude_argv(model: str = "haiku", claude: str | None = None) -> list[str]:
    """A session that only reads what it is sent: no tools, no MCP servers, no slash commands, not saved."""
    return [claude or shutil.which("claude") or "claude", "-p", "--input-format", "stream-json", "--output-format",
            "stream-json", "--verbose", "--model", model, "--append-system-prompt", SYSTEM, "--tools", "",
            "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--max-turns", "1"]


def default_spawn(argv: list[str], cwd: Path | None = None):
    return subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
                            encoding="utf-8", errors="replace", bufsize=1, cwd=str(cwd) if cwd else None)


class ClaudeSession:
    """One `claude -p` process fed stream-json messages; each `ask` waits for its `result`. A dead process is started
    again on the next ask; `RESTART_EVERY` asks start a fresh one, so the context never grows without bound."""

    def __init__(self, argv: list[str], spawn=default_spawn, cwd: Path | None = None) -> None:
        self.argv, self.spawn, self.cwd = argv, spawn, cwd
        self.proc = None
        self.asked = 0
        self.results: list[dict] = []
        self.ready = threading.Event()
        self.lock = threading.Lock()

    def _start(self) -> None:
        self.close()
        self.proc = self.spawn(self.argv, self.cwd)
        self.results = []
        self.asked = 0
        proc = self.proc

        def read() -> None:
            for raw in proc.stdout:
                try:
                    event = json.loads(raw)
                except ValueError:
                    continue
                if isinstance(event, dict) and event.get("type") == "result":
                    self.results.append(event)
                    self.ready.set()
        threading.Thread(target=read, name="nf-live-claude", daemon=True).start()

    def alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def ask(self, text: str, timeout: float = 90.0) -> tuple[str | None, float, str | None]:
        """(the answer's text, seconds, an error)."""
        with self.lock:
            if not self.alive() or self.asked >= RESTART_EVERY:
                self._start()
            self.ready.clear()
            before = len(self.results)
            message = {"type": "user", "message": {"role": "user", "content": text}}
            t0 = time.perf_counter()
            try:
                self.proc.stdin.write(json.dumps(message, ensure_ascii=False) + "\n")
                self.proc.stdin.flush()
            except (OSError, ValueError) as exc:
                self.close()
                return None, 0.0, f"the model session ended: {exc}"
            self.asked += 1
            deadline = t0 + timeout
            while len(self.results) <= before:
                if not self.ready.wait(max(0.0, deadline - time.perf_counter())) and time.perf_counter() >= deadline:
                    self.close()
                    return None, timeout, f"no answer in {timeout:.0f} s"
                self.ready.clear()
                if not self.alive() and len(self.results) <= before:
                    return None, time.perf_counter() - t0, "the model session ended"
            result = self.results[-1]
            took = time.perf_counter() - t0
            if result.get("is_error"):
                return None, took, str(result.get("result") or result.get("subtype") or "the model answered with an error")[:300]
            return str(result.get("result") or ""), took, None

    def close(self) -> None:
        proc, self.proc = self.proc, None
        if proc is None:
            return
        try:
            proc.stdin.close()
        except (OSError, ValueError, AttributeError):
            pass
        try:
            proc.wait(3)
        except Exception:  # noqa: BLE001
            try:
                proc.kill()
            except Exception:  # noqa: BLE001
                pass


# ── the extractor: ticks over a recording ───────────────────────────────────────────────────────

class Extractor:
    """Reads a meeting recording's new transcript lines and, after TICK_MIN_LINES lines or TICK_MAX_WAIT_S, runs one
    tick: the model's answer, checked against the schema, is appended to extract.jsonl and handed to `on_tick`.
    One tick at a time; a failed tick is retried with the next lines."""

    def __init__(self, folder: Path, context, session: ClaudeSession, on_tick=None, clock=time.monotonic) -> None:
        self.folder = folder
        self.context = context  # () -> dict: title, date, today, roster [{handle, name}], stops [{id, kind, text}], current
        self.session = session
        self.on_tick = on_tick or (lambda row: None)
        self.clock = clock
        self.busy = threading.Lock()
        self.first_waiting: float | None = None
        self.error: str | None = None

    def lines(self, session_id: str, home: Path | None) -> list[dict]:
        rows = _meeting_audio().segments(session_id, home)
        return [{"n": i + 1, "at": _clock(r.get("start", 0)), "speaker": r.get("speaker"), "source": r.get("source"),
                 "text": r.get("text", "")} for i, r in enumerate(rows)]

    def due(self, total: int, upto: int) -> bool:
        new = total - upto
        if new <= 0:
            self.first_waiting = None
            return False
        if self.first_waiting is None:
            self.first_waiting = self.clock()
        return new >= TICK_MIN_LINES or self.clock() - self.first_waiting >= TICK_MAX_WAIT_S

    def maybe_tick(self, session_id: str, home: Path | None = None, force: bool = False) -> dict | None:
        """Runs a tick when one is due and none runs; returns its row (None when nothing ran)."""
        if not self.busy.acquire(blocking=False):
            return None
        try:
            current = state(self.folder)
            all_lines = self.lines(session_id, home)
            if not (force and len(all_lines) > current["upto"]) and not self.due(len(all_lines), current["upto"]):
                return None
            new = all_lines[current["upto"]:]
            ctx = self.context() or {}
            stops = {s["id"] for s in ctx.get("stops") or [] if isinstance(s.get("id"), str)}
            roster = {p["handle"].lower() for p in ctx.get("roster") or [] if isinstance(p.get("handle"), str)}
            known = {p["id"] for p in current["proposals"]}
            text, took, error = self.session.ask(tick_input(ctx, new, current))
            parsed = parse_answer(text) if text is not None else None
            if parsed is None:
                self.error = error or "the model's answer was not JSON"
                return None
            kept, dropped = validate(parsed, stops, roster, known)
            row = {"tick": current["ticks"] + 1, "at": now_iso(), "upto": len(all_lines), **kept,
                   "ms": int(took * 1000), **({"dropped": dropped} if dropped else {})}
            _append(self.folder / "extract.jsonl", row)
            self.first_waiting = None
            self.error = None
            self.on_tick(row)
            return row
        finally:
            self.busy.release()


def proposal_line(p: dict) -> str:
    """One proposal as the terminal shows it."""
    words = {"task": "task", "decision": "decision", "outcome": "outcome", "tension": "tension", "update": "update",
             "next": "next item", "consent": "consent"}[p["kind"]]
    text = p.get("text") or p.get("of") or ""
    extra = ""
    if p["kind"] == "task":
        extra = (f" → @{p['owner']}" if p.get("owner") else " → owner?") + (f" due:{p['due']}" if p.get("due") else "")
    elif p["kind"] == "outcome":
        extra = f" ({p.get('outcome')}, {p.get('of')})"
    elif p["kind"] == "consent":
        extra = f" ({p.get('who') or '?'}: {p.get('answer')})"
    return f"[{p['id']}] {words}: {text}{extra}"


def run(session_id: str, context: dict, home: Path | None = None, out=sys.stdout, model: str = "haiku", spawn=None,
        poll: float = 1.0, idle_exit: float | None = None) -> dict:
    """The extractor beside a terminal recording, until the recording is closed (or `idle_exit` seconds with no
    session change, for tests)."""
    ma = _meeting_audio()
    folder, _ = ma.load_session(session_id, home)
    session = ClaudeSession(claude_argv(model), spawn or default_spawn)

    def show(row: dict) -> None:
        for text in row.get("digest") or []:
            print(f"· {text}", file=out, flush=True)
        for p in row.get("proposals") or []:
            print(proposal_line(p), file=out, flush=True)
        if (row.get("question") or {}).get("addressed"):
            print(f"? {row['question']['text']}", file=out, flush=True)
    ex = Extractor(folder, lambda: context, session, on_tick=show)
    ticks, quiet = 0, 0.0
    try:
        while True:
            closed = bool(ma.read_json(folder / "session.json", {}).get("closed"))
            row = ex.maybe_tick(session_id, home, force=closed)
            if row is not None:
                ticks, quiet = ticks + 1, 0.0
            elif ex.error:
                print(f"! {ex.error}", file=out, flush=True)
                ex.error = None
            if closed and row is None:
                break
            if idle_exit is not None and quiet >= idle_exit:
                break
            time.sleep(poll)
            quiet += poll
    except KeyboardInterrupt:
        pass
    finally:
        session.close()
    return {"session": session_id, "ticks": ticks, **{k: v for k, v in state(folder).items() if k in ("upto", "ticks")}}


def _clock(seconds: float) -> str:
    s = int(seconds or 0)
    return f"{s // 60}:{s % 60:02d}" if s < 3600 else f"{s // 3600}:{s % 3600 // 60:02d}:{s % 60:02d}"


# ── command line ────────────────────────────────────────────────────────────────────────────────

def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="meeting_live.py", description="neuroflow live in a meeting: the extractor")
    p.add_argument("--json", action="store_true")
    p.add_argument("--home", help=argparse.SUPPRESS)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("state", help="the digest, proposals and points of a recording")
    s.add_argument("--session", required=True)
    v = sub.add_parser("validate", help="check one model answer against the schema")
    v.add_argument("file")
    v.add_argument("--stops", default="", help="comma-separated stop ids")
    v.add_argument("--roster", default="", help="comma-separated handles")
    sub.add_parser("prompt", help="the system prompt")
    r = sub.add_parser("run", help="the extractor beside a terminal recording")
    r.add_argument("--session", required=True)
    r.add_argument("--context", required=True, help="a JSON file: title, date, today, roster [{handle, name}], stops [{id, kind, text}]")
    r.add_argument("--model", default="haiku")
    an = sub.add_parser("answer", help="record a person's answer on a proposal")
    an.add_argument("--session", required=True)
    an.add_argument("--id", required=True)
    an.add_argument("--action", required=True, choices=("accept", "dismiss"))
    an.add_argument("--event")
    an.add_argument("--by", default="me")
    try:
        args = p.parse_args(argv)
    except SystemExit as exc:
        return 2 if exc.code else 0
    home = Path(args.home) if args.home else None
    try:
        if args.cmd in ("state", "run", "answer"):
            ma = _meeting_audio()
            try:
                folder, _ = ma.load_session(args.session, home)
            except ma.UsageError as exc:
                raise UsageError(str(exc)) from exc
            except ma.Finding as exc:
                raise Finding(str(exc)) from exc
            if args.cmd == "state":
                result = state(folder)
            elif args.cmd == "answer":
                result = answer(folder, args.id, args.action, args.by, args.event)
            else:
                try:
                    context = json.loads(Path(args.context).read_text(encoding="utf-8"))
                except ValueError as exc:
                    raise UsageError(f"the context file is not JSON: {exc}") from exc
                result = run(args.session, context if isinstance(context, dict) else {}, home, model=args.model)
        elif args.cmd == "validate":
            raw = parse_answer(Path(args.file).read_text(encoding="utf-8"))
            if raw is None:
                raise UsageError("no JSON object in the file")
            kept, dropped = validate(raw, {x for x in args.stops.split(",") if x}, {x.lower() for x in args.roster.split(",") if x})
            result = {"kept": kept, "dropped": dropped}
        else:
            result = SYSTEM
    except UsageError as exc:
        print(json.dumps({"error": str(exc)}) if args.json else f"meeting_live: {exc}", file=sys.stderr)
        return 2
    except Finding as exc:
        print(json.dumps({"finding": str(exc)}) if args.json else f"meeting_live: {exc}")
        return 1
    except OSError as exc:
        print(json.dumps({"error": str(exc)}) if args.json else f"meeting_live: {exc}", file=sys.stderr)
        return 2
    print(json.dumps(result, ensure_ascii=False, indent=1) if (args.json or not isinstance(result, str)) else result)
    return 0


if __name__ == "__main__":
    sys.exit(main())
