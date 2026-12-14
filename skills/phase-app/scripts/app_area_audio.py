"""app_area_audio.py: neuroflow live in the app — the browser records, the server keeps the chunks and transcribes them.

The audio never leaves this machine: every chunk goes through meeting_audio.py (phase-meeting) into
`~/.neuroflow/app/audio/{session}/`, and the transcriber runs here, in a background thread, with the engine
`meeting_audio.py check` found. The routes:

    GET  /api/audio/check                  what is installed and what is missing (meeting_audio.check), for Settings
                                           and the live view; never a download
    POST /api/audio/session                {kind, level?, meeting?, title?} a new session: {id, ...}
    POST /api/audio/chunk                  {session, source: mic|device, start, wav: base64 of a 16 kHz mono WAV}
                                           one chunk (at most 20 s, so the JSON stays under the server's 1 MiB);
                                           the transcriber wakes
    GET  /api/audio/session?id=            the session, its chunks and its transcript so far, and the transcriber's
                                           state (`busy`, `behind`: chunks waiting, `error`)
    POST /api/audio/capture                {session, source: mic, on: true|false} this machine records its own
                                           microphone into the session (meeting_audio.record, in the server), so a
                                           browser that drops sound loses nothing (#313); 409 when it cannot here
    POST /api/audio/stop                   {session} the session is closed once its last chunk is transcribed
    POST /api/audio/consent                {session, who, how: tap|voice|recording-start, answer: yes|no} each person's
                                           own answer, kept in session.json (the person running this window answers
                                           for themselves; a voice answer is recorded with the name live heard)
    POST /api/audio/command                {wav | text, mode: command|wake|confirm, asked?} one spoken command, read by
                                           the warm command reader (meeting_live.CommandReader); `warm: true` starts
                                           the reader, the transcriber and the answering session
    POST /api/audio/answer                 {text, lang?, session?} a question asked aloud, answered by the warm
                                           answering session (meeting_live.Answerer: reads only), with the meeting's
                                           last lines when `session` is the recording it was asked in:
                                           {answer, say, ms, thread}
    POST /api/audio/say                    {key | text, lang} a sentence in a local voice (a WAV, base64)

Each transcribed chunk raises an `audio` event `{session, segments, behind}`. A shared screen (`--screen`) may read
a session but never start, feed or stop one.
"""

from __future__ import annotations

import base64
import binascii
import re
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import app_data  # noqa: E402
from app_data import DataError, script  # noqa: E402

MAX_CHUNK_S = 20.0
ENGINE = "auto"  # meeting_audio's engine name; the tests set "stub"
SPAWN = None  # meeting_live's process spawner (None: a real `claude -p`); the tests set a fake
MEETING_MODEL = "haiku"  # the extractor's model: small and fast (plan-live-audio, responsiveness)
CONTEXT_TTL = 10.0  # seconds a meeting's agenda and roster are reused between ticks
VOICES = "auto"  # who spoke in a meeting recording: "auto" when the speaker model is installed, "off"; tests set an embedder
PROFILES_TTL = 60.0  # seconds a hive's voice profiles (and their consents) are reused
IDLE_S = 30.0  # with nothing to transcribe, look again this often (a new chunk or a stop wakes it at once)
RETRY_FIRST_S = 0.5  # a chunk that failed is tried again after this, the wait doubling with each failure in a row ...
RETRY_MAX_S = 60.0  # ... to this
CONSENT_HOW = ("tap", "voice", "recording-start")
NAME_RE = re.compile(r"^[\w .'@-]{1,80}$", re.UNICODE)


def ma():
    return script("meeting_audio")


def ml():
    return script("meeting_live")


def mv():
    return script("meeting_voices")


def mt():
    import app_area_meetings  # noqa: PLC0415 — loaded by app_areas.Areas before any route runs
    return app_area_meetings


def private(ctx) -> None:
    if ctx.screen:
        raise DataError(403, "not on a shared screen: record from your own window")


class Transcriber:
    """One background thread per app: transcribes open sessions' new chunks, oldest first, and closes a session
    whose stop was asked once nothing is left. An engine error is kept on the session and retried a minute later."""

    def __init__(self, app) -> None:
        self.app = app
        self.wake = threading.Event()
        self.lock = threading.Lock()
        self.busy: str | None = None
        self.errors: dict[str, tuple[float, str, int]] = {}  # session -> (when, what, how many times in a row)
        self.stops: set[str] = set()
        self.engine = None
        self.embedder = None  # the speaker model, loaded at the first meeting chunk; False when it cannot be
        self.profiles: dict[str, tuple[float, dict]] = {}
        self.thread: threading.Thread | None = None

    def start(self) -> None:
        if self.thread is None or not self.thread.is_alive():
            self.thread = threading.Thread(target=self.loop, name="nf-app-audio", daemon=True)
            self.thread.start()

    def poke(self) -> None:
        self.start()
        self.wake.set()

    def warm(self) -> None:
        """Load the engine now (a second or two), so the first words of a new session show at once."""
        def load() -> None:
            m = ma()
            try:
                with self.lock:
                    if self.engine is None:
                        self.engine = m.engine_for(ENGINE, self.app.home)
                warm = getattr(self.engine, "recognizer", None)
                if callable(warm):
                    warm()
            except (m.Finding, m.UsageError, OSError, RuntimeError, ValueError):
                pass  # the first chunk reports it
        threading.Thread(target=load, name="nf-app-audio-warm", daemon=True).start()

    def pending(self) -> list[tuple[str, int]]:
        m = ma()
        out = []
        root = m.audio_dir(self.app.home)
        for path in sorted(root.iterdir()) if root.is_dir() else []:
            if not path.is_dir() or not m.ID_RE.match(path.name):
                continue
            info = m.read_json(path / "session.json", {})
            if info.get("closed"):
                continue
            done = set(m.read_json(path / "state.json", {"done": []}).get("done", []))
            left = [c for c in m.read_jsonl(path / "chunks.jsonl") if c.get("n") not in done]
            if left or path.name in self.stops:
                out.append((path.name, len(left)))
        return out

    def loop(self) -> None:
        """One chunk per session per pass, so two recordings share the engine fairly; a pass that did work is
        followed at once by the next, so a backlog drains at the engine's speed."""
        idle = 0.0
        while not self.app.stopping.is_set():
            if idle:
                self.wake.wait(idle)
            self.wake.clear()
            worked = False
            for sid, left in self.pending():
                if self.app.stopping.is_set():
                    return
                if self.retry_in(sid) > 0:
                    continue
                if left:
                    worked = self.run_one(sid) or worked
                if sid in self.stops and not self.behind(sid):
                    if sid in _meetings:
                        self.label(sid, final=True)  # the meeting's voices made whole once more, before the final pass
                        extracting(self.app).final(sid)
                    ma().close_session(sid, self.app.home)
                    self.stops.discard(sid)
                    self.app.hub.publish({"type": "audio", "session": sid, "closed": True, "behind": 0})
            idle = 0.0 if worked else min([IDLE_S, *[self.retry_in(sid) or IDLE_S for sid, _ in self.pending()]])

    def retry_in(self, sid: str) -> float:
        """Seconds until a session whose last chunk failed is tried again (0: now). A transient failure (a file another
        process holds a moment) is tried again within a second; each failure in a row doubles the wait, to a minute."""
        err = self.errors.get(sid)
        if err is None:
            return 0.0
        at, _, tries = err
        return max(0.0, at + min(RETRY_MAX_S, RETRY_FIRST_S * 2 ** (tries - 1)) - time.monotonic())

    def behind(self, sid: str) -> int:
        return next((n for s, n in self.pending() if s == sid), 0)

    def run_one(self, sid: str) -> bool:
        """Transcribe the session's oldest waiting chunk; False when the engine failed (kept, retried later)."""
        m = ma()
        with self.lock:
            self.busy = sid
        try:
            with self.lock:
                if self.engine is None:
                    self.engine = m.engine_for(ENGINE, self.app.home)
            result = m.transcribe(sid, home=self.app.home, engine=self.engine, limit=1)
            self.errors.pop(sid, None)
            # the words first (they show at once), then who said them (a second event redraws the names)
            self.app.hub.publish({"type": "audio", "session": sid, "segments": result["segments"],
                                  "behind": max(0, self.behind(sid))})
            labelled = self.label(sid)
            if labelled:
                self.app.hub.publish({"type": "audio", "session": sid, "speakers": labelled})
            if sid in _meetings:  # after the voices: a line the extractor reads already says who said it (#310)
                extracting(self.app).poke()
            return True
        except (m.Finding, m.UsageError, OSError, RuntimeError, ValueError) as exc:
            self.errors[sid] = (time.monotonic(), str(exc), (self.errors.get(sid) or (0.0, "", 0))[2] + 1)
            self.app.hub.publish({"type": "audio", "session": sid, "error": str(exc)})
            return False
        finally:
            with self.lock:
                self.busy = None


    def label(self, sid: str, final: bool = False) -> int:
        """Who spoke in what was just transcribed — a meeting recording, with the speaker model installed: a person's
        handle when their own voice profile (with their consent file in the hive) matches, else S1, S2. A person named
        by their profile is announced as heard. Never fails the transcription: without the model the transcript has no
        names."""
        if VOICES == "off" or sid not in _meetings:
            return 0
        voices = mv()
        if self.embedder is None:
            try:
                self.embedder = voices.Embedder(self.app.home) if isinstance(VOICES, str) else VOICES
            except (voices.Finding, OSError, RuntimeError, ValueError):
                self.embedder = False
        if self.embedder is False:
            return 0
        try:
            rows = voices.label_session(sid, self.app.home, embedder=self.embedder, profiles=self.profiles_for(sid),
                                        final=final)
        except (voices.Finding, voices.UsageError, ma().Finding, ma().UsageError, OSError, RuntimeError, ValueError):
            return 0
        for row in rows:
            if row.get("profile"):
                heard(self.app, sid, row["label"], "voice-profile")
        try:  # a voice whose lines together match a person's profile is that person (voices.json)
            for handle in {v for v in voices.merges_of(ma().audio_dir(self.app.home) / sid).values()
                           if isinstance(v, str) and not re.match(r"^S[0-9]{1,3}$", v)}:
                heard(self.app, sid, handle, "voice-profile")
        except (OSError, ValueError):
            pass
        return len(rows)

    def profiles_for(self, sid: str) -> dict:
        info = _meetings.get(sid) or {}
        hit = self.profiles.get(info.get("level", ""))
        if hit and time.monotonic() - hit[0] < PROFILES_TTL:
            return hit[1]
        voices = mv()
        try:
            lv = mt().level_of(self.app, info["ctx"], info["level"])
            got = voices.load_profiles(self.app.home, info["level"].split(":", 1)[1], lv.root)
        except (DataError, KeyError, IndexError, voices.UsageError, OSError):
            got = {}
        self.profiles[info.get("level", "")] = (time.monotonic(), got)
        return got


# ── this machine records its own microphone (the app's `capture: machine`) ───────────────────────

_captures: dict[str, dict] = {}  # session id -> {thread, source, result, started}
CAPTURE_START_S = 1.5  # a capture that fails at once (no device, no permission) is reported to the window that asked
RECORD = None  # meeting_audio.record, or a fake in the tests


def capture_start(app, sid: str, source: str = "mic") -> dict:
    """Record this machine's `source` into the session in a thread of the server (meeting_audio.record): each chunk
    wakes the transcriber, a stalled device never shifts the times. Raises DataError 409 when it cannot record here."""
    m = ma()
    if sid in _captures and _captures[sid]["thread"].is_alive():
        return {"session": sid, "capture": "machine", "source": _captures[sid]["source"], "running": True}
    box: dict = {"result": None, "error": None}

    def work() -> None:
        try:
            box["result"] = (RECORD or m.record)(sid, [source], None, app.home, out=_Null(),
                                                 on_chunk=lambda _s, _row: transcriber(app).poke())
        except Exception as exc:  # noqa: BLE001 — reported to the window, which records in the browser instead
            box["error"] = str(exc)
    thread = threading.Thread(target=work, name=f"nf-app-capture-{sid[-8:]}", daemon=True)
    _captures[sid] = {"thread": thread, "source": source, "box": box, "started": time.monotonic()}
    thread.start()
    thread.join(CAPTURE_START_S)
    if not thread.is_alive():
        _captures.pop(sid, None)
        errors = box["error"] or "; ".join((box["result"] or {}).get("errors") or []) or "the recording ended at once"
        raise DataError(409, f"this machine cannot record its {source} here: {errors}", "no-capture")
    return {"session": sid, "capture": "machine", "source": source, "running": True}


def capture_stop(app, sid: str, wait: float = 8.0) -> dict | None:
    """Stop this machine's recording of the session and wait for its last chunk; None when none runs."""
    cap = _captures.pop(sid, None)
    if cap is None:
        return None
    try:
        ma().stop_session(sid, app.home)
    except (ma().UsageError, ma().Finding, OSError):
        pass
    cap["thread"].join(wait)
    result = cap["box"].get("result") or {}
    return {"source": cap["source"], "lost": (result.get("lost") or {}).get(cap["source"], 0.0),
            "errors": result.get("errors") or ([cap["box"]["error"]] if cap["box"].get("error") else [])}


class _Null:
    def write(self, _text) -> int:
        return 0

    def flush(self) -> None:
        pass


def heard(app, sid: str, who: str, how: str) -> None:
    """A person the recording heard becomes one of the meeting's participants (a live `heard` line of the person
    recording), once per recording."""
    info = _meetings.get(sid)
    who = (who or "").strip().lstrip("@")
    if info is None or not who or who.lower() in info.setdefault("heard", set()):
        return
    meetings = mt()
    if not meetings.NAME_HEARD_RE.match(who) or re.match(r"^S[0-9]{1,3}$", who):
        return
    try:
        lv = meetings.level_of(app, info["ctx"], info["level"])
        path = meetings.meeting_path(lv, info["file"])
        meetings.append_live(app, lv, path, {"v": 1, "at": meetings.utc_iso(app), "kind": "heard", "who": who, "how": how})
        info["heard"].add(who.lower())
    except DataError:
        pass  # no handle or no clone: the participant stays in the recording's own files


# ── a meeting by voice: the extractor ───────────────────────────────────────────────────────────

_meetings: dict[str, dict] = {}  # session id -> {ctx, level, file}: the window that started it, the meeting it is for


class Extracting:
    """One background thread per app: after each transcribed chunk of a meeting recording, meeting_live's Extractor
    runs a tick when one is due (a persistent claude session per recording). Each tick's digest bullets become live
    events of the person recording (synced like every live line); its proposals wait for a yes (POST
    /api/audio/proposal)."""

    def __init__(self, app) -> None:
        self.app = app
        self.wake = threading.Event()
        self.items: dict[str, object] = {}
        self.cache: dict[str, tuple[float, dict]] = {}
        self.finals: set[str] = set()
        self.finalizing: set[str] = set()  # recordings whose final pass runs now
        self.thread: threading.Thread | None = None

    def poke(self) -> None:
        if self.thread is None or not self.thread.is_alive():
            self.thread = threading.Thread(target=self.loop, name="nf-app-extract", daemon=True)
            self.thread.start()
        self.wake.set()

    def final(self, sid: str) -> None:
        """The recording stopped: one last tick over whatever is left, then the session ends."""
        self.finals.add(sid)
        self.poke()

    def extractor(self, sid: str):
        if sid not in self.items:
            lib = ml()
            folder = ma().audio_dir(self.app.home) / sid
            model = lib.settings(self.app.home)["model"] if MEETING_MODEL == "haiku" else MEETING_MODEL
            session = lib.ClaudeSession(lib.claude_argv(model, getattr(self.app, "claude", None)),
                                        SPAWN or lib.default_spawn, cwd=self.app.home,
                                        restart_every=lib.TICK_RESTART_EVERY)
            self.items[sid] = lib.Extractor(folder, lambda: self.context(sid), session,
                                            on_tick=lambda row: self.ticked(sid, row))
        return self.items[sid]

    def warm(self, sid: str) -> None:
        """The recording just started: its model session boots now, while the first words are said, and the
        meeting's context is read once — so the first tick is as quick as the tenth."""
        def boot() -> None:
            try:
                self.extractor(sid).session.warm()
                self.context(sid)
            except Exception:  # noqa: BLE001 — the first tick starts it then
                pass
        threading.Thread(target=boot, name="nf-app-extract-warm", daemon=True).start()

    def context(self, sid: str) -> dict:
        """The meeting as the tick sends it: title, date, today, the roster (handle and name), the agenda stops, the
        item the room is on, and how neuroflow is addressed (this machine's `wake` setting, read each tick)."""
        conf = ml().settings(self.app.home)
        return {**self.meeting_context(sid), "addressing": conf["wake"], "lang": conf["lang"]}

    def meeting_context(self, sid: str, info: dict | None = None) -> dict:
        hit = self.cache.get(sid)
        if hit and time.monotonic() - hit[0] < CONTEXT_TTL:
            return hit[1]
        info = info or _meetings[sid]
        meetings = mt()
        query = {"level": [info["level"]], "file": [info["file"]]}
        try:
            detail = meetings.detail(self.app, info["ctx"], query, {})
            live = meetings.live_state(self.app, info["ctx"], query, {})
        except DataError:
            return hit[1] if hit else {}
        position = live.get("position") or {}
        ctx = {"title": detail.get("title"), "date": detail.get("date"), "today": meetings.now_local(self.app).date().isoformat(),
               "roster": [{"handle": p["handle"], "name": p.get("name")} for p in detail.get("people") or [] if p.get("handle")],
               "stops": agenda_stops(detail),
               "current": position.get("item")}
        me = self.app.data.handle()
        if me:
            name = next((p.get("name") for p in detail.get("people") or [] if p.get("handle") == me), None)
            ctx["recorded_by"] = f"@{me}" + (f" ({name})" if name and name != me else "")
        self.cache[sid] = (time.monotonic(), ctx)
        return ctx

    def ticked(self, sid: str, row: dict) -> None:
        info = _meetings.get(sid)
        if info is None or info.get("closed"):
            return  # a closed meeting takes nothing more from its recording (#310)
        # the panel redraws at once (proposals, the question); the digest's live lines and their commits follow
        self.app.hub.publish({"type": "audio", "session": sid, "extract": row.get("tick"),
                              "proposals": len(row.get("proposals") or []),
                              **({"question": row["question"]["text"]} if (row.get("question") or {}).get("addressed") else {})})
        meetings = mt()
        try:
            lv = meetings.level_of(self.app, info["ctx"], info["level"])
            path = meetings.meeting_path(lv, info["file"])
            for text in row.get("digest") or []:
                event = {"v": 1, "at": meetings.utc_iso(self.app), "kind": "digest", "text": meetings.one_line(text, "digest")}
                if row.get("stop") and (meetings.STOP_RE.match(row["stop"]) or meetings.ROUND_RE.match(row["stop"])):
                    event["of"] = row["stop"]
                meetings.append_live(self.app, lv, path, event)
        except DataError:
            pass  # no handle or no clone: the digest stays in the recording's own files
        for person in row.get("participants") or []:  # a name said: someone introduced, answering or addressed
            if person.get("how") in ("introduced", "answered", "addressed"):  # "not" takes a voice back, adds nobody
                heard(self.app, sid, person.get("handle") or person.get("name") or "",
                      "introduced" if person["how"] == "introduced" else "addressed")
        if row.get("digest"):
            self.app.hub.publish({"type": "audio", "session": sid, "digest": len(row["digest"])})

    def loop(self) -> None:
        while not self.app.stopping.is_set():
            self.wake.wait(1.0 if _meetings else 2.0)
            self.wake.clear()
            for sid in list(_meetings):
                if self.app.stopping.is_set():
                    return
                force = sid in self.finals
                if (_meetings.get(sid) or {}).get("closed"):  # the meeting closed while it recorded: no tick, no final pass
                    if force:
                        self.finals.discard(sid)
                        ex = self.items.pop(sid, None)
                        if ex is not None:
                            ex.session.close()
                        _meetings.pop(sid, None)
                    continue
                try:
                    self.extractor(sid).maybe_tick(sid, self.app.home, force=force)
                except Exception as exc:  # noqa: BLE001 — a tick never stops the app; the error is shown
                    self.extractor(sid).error = str(exc)
                if force:
                    self.finals.discard(sid)
                    ex = self.items.pop(sid, None)
                    if ex is not None:
                        ex.session.close()
                    if ml().settings(self.app.home)["final"] == "on":
                        self.final_pass(sid)
                    _meetings.pop(sid, None)
            # a tick waits a few seconds for more lines: the wait above looks again within a second


    def final_pass(self, sid: str, force: bool = False, ctx=None) -> bool:
        """The whole transcript once more, for what the ticks missed (meeting_live.final_pass), in its own thread and
        its own session (this machine's `final_model`): its proposals wait in Actionable like any other, marked as
        found after the meeting, and the close shows every one still waiting. False when one runs already."""
        if sid in self.finalizing:
            return False
        lib, m = ml(), ma()
        folder = m.audio_dir(self.app.home) / sid
        try:
            if sid in _meetings:
                context = self.context(sid)
            else:
                # after the recording: the meeting it was for, read again from the session, through the window that
                # asked, so the pass knows the roster and the agenda (owners and outcomes are checked against them)
                info = m.read_json(folder / "session.json", {})
                context = ({**self.meeting_context(sid, {"ctx": ctx, "level": info["level"], "file": info["meeting"]}),
                            "addressing": lib.settings(self.app.home)["wake"], "lang": lib.settings(self.app.home)["lang"]}
                           if ctx is not None and info.get("kind") == "meeting" and info.get("level") and info.get("meeting") else {})
        except Exception:  # noqa: BLE001 — without the meeting's context the pass still reads the lines
            context = {}
        window = (_meetings.get(sid) or {}).get("ctx") or ctx  # the window that recorded it, or the one that asked
        self.finalizing.add(sid)
        self.app.hub.publish({"type": "audio", "session": sid, "finalizing": True})

        def work() -> None:
            conf = lib.settings(self.app.home)
            session = lib.ClaudeSession(lib.claude_argv(conf["final_model"], getattr(self.app, "claude", None),
                                                        system=lib.FINAL_SYSTEM), SPAWN or lib.default_spawn,
                                        cwd=self.app.home)
            row, error = None, None
            try:
                lines = lib.Extractor(folder, lambda: context, session).lines(sid, self.app.home)
                row = lib.final_pass(folder, lines, context, session, force=force)
            except Exception as exc:  # noqa: BLE001 — shown in the panel; the meeting closes without it
                error = str(exc)
            finally:
                session.close()
                self.finalizing.discard(sid)
            if row and row.get("minutes"):
                self.minutes(sid, row["minutes"], window)
            self.app.hub.publish({"type": "audio", "session": sid, "final": len((row or {}).get("proposals") or []),
                                  **({"minutes": len(row["minutes"])} if row and row.get("minutes") else {}),
                                  **({"error": f"final pass: {error}"} if error else {}),
                                  **({"warning": "final pass: " + "; ".join(row["errors"])} if row and row.get("errors") else {})})
        threading.Thread(target=work, name="nf-app-final", daemon=True).start()
        return True


    def minutes(self, sid: str, items: list[dict], ctx) -> None:
        """The final pass's minutes as one live event of the person recording, so the meeting's close writes them
        into Notes on any machine (#313); nothing when the meeting was closed meanwhile."""
        m, meetings = ma(), mt()
        info = m.read_json(m.audio_dir(self.app.home) / sid / "session.json", {})
        if info.get("kind") != "meeting" or not info.get("level") or not info.get("meeting") or ctx is None:
            return
        try:
            lv = meetings.level_of(self.app, ctx, info["level"])
            path = meetings.meeting_path(lv, info["meeting"])
            if meetings.frontmatter(app_data.read_text(path) or "").get("closed"):
                return
            meetings.append_live(self.app, lv, path, {"v": 1, "at": meetings.utc_iso(self.app), "kind": "minutes",
                                                      "items": meetings.minutes_items(items)})
        except (DataError, KeyError, OSError):
            pass  # no handle or no clone: the minutes stay in the recording's own files


_extracting: dict[int, Extracting] = {}


def extracting(app) -> Extracting:
    key = id(app)
    if key not in _extracting:
        _extracting[key] = Extracting(app)
    return _extracting[key]


_transcribers: dict[int, Transcriber] = {}


def transcriber(app) -> Transcriber:
    key = id(app)
    if key not in _transcribers:
        _transcribers[key] = Transcriber(app)
    return _transcribers[key]


def start(app) -> None:
    """The server calls this once it listens: the transcriber picks up sessions a crash left half done."""
    transcriber(app).poke()


# ── the routes ──────────────────────────────────────────────────────────────────────────────────

def get_check(app, ctx, query, body) -> dict:
    return ma().check(app.home)


def post_session(app, ctx, query, body) -> dict:
    private(ctx)
    m = ma()
    kind = body.get("kind")
    for name in ("level", "meeting", "title"):
        value = body.get(name)
        if value is not None and (not isinstance(value, str) or len(value) > 200):
            raise DataError(400, f"{name} must be text")
    meeting = None
    if kind == "meeting":  # a team meeting: its hive and file must be there, as for a typed live line
        if not body.get("level") or not body.get("meeting"):
            raise DataError(400, "a meeting recording names its level and its meeting file")
        meetings = mt()
        lv = meetings.level_of(app, ctx, body["level"])
        path = meetings.meeting_path(lv, body["meeting"])
        if lv.kind != "hive":
            raise DataError(400, "a meeting by voice is a team (hive) meeting")
        meeting = {"ctx": ctx, "level": lv.key, "file": path.name}
    try:
        info = m.new_session(kind, body.get("level"), body.get("meeting"), body.get("title"), app.home)
    except m.UsageError as exc:
        raise DataError(400, str(exc)) from exc
    if meeting is not None:
        _meetings[info["id"]] = meeting
        extracting(app).warm(info["id"])
    transcriber(app).warm()
    return info


def post_chunk(app, ctx, query, body) -> dict:
    private(ctx)
    m = ma()
    sid, source, start_s, data = body.get("session"), body.get("source"), body.get("start"), body.get("wav")
    if not isinstance(data, str):
        raise DataError(400, "wav is the base64 of a 16 kHz mono WAV")
    try:
        raw = base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise DataError(400, "wav is not base64") from exc
    if len(raw) > int(MAX_CHUNK_S * m.RATE * 2) + 1024:
        raise DataError(413, f"a chunk is at most {MAX_CHUNK_S:g} s")
    if isinstance(start_s, bool) or not isinstance(start_s, (int, float)):
        raise DataError(400, "start is seconds from the session's start")
    try:
        row = m.add_chunk(sid, source, float(start_s), raw, app.home)
    except m.UsageError as exc:
        raise DataError(400, str(exc)) from exc
    except m.Finding as exc:
        raise DataError(409 if "closed" in str(exc) else 404, str(exc)) from exc
    transcriber(app).poke()
    return {"chunk": row}


def get_session(app, ctx, query, body) -> dict:
    m = ma()
    sid = (query.get("id") or [""])[0]
    try:
        path, info = m.load_session(sid, app.home)
    except m.UsageError as exc:
        raise DataError(400, str(exc)) from exc
    except m.Finding as exc:
        raise DataError(404, str(exc)) from exc
    t = transcriber(app)
    chunks = m.read_jsonl(path / "chunks.jsonl")
    done = set(m.read_json(path / "state.json", {"done": []}).get("done", []))
    err = t.errors.get(sid)
    cap = _captures.get(sid)
    live = m.read_json(m.live_path(app.home), {}) if cap else {}
    capture = ({"source": cap["source"], "running": cap["thread"].is_alive(),
                "level": (live.get("levels") or {}).get(cap["source"]), "lost": (live.get("lost") or {}).get(cap["source"], 0)}
               if cap and live.get("session") == sid else {"source": cap["source"], "running": cap["thread"].is_alive()}
               if cap else None)
    return {"session": info, "chunks": len(chunks), "behind": len([c for c in chunks if c.get("n") not in done]),
            "busy": t.busy == sid, "error": err[1] if err else None, "stopping": sid in t.stops, "capture": capture,
            "segments": m.segments(sid, app.home)[-500:]}


def agenda_stops(detail: dict) -> list[dict]:
    """The stops a tick sends, in agenda order: each round (Check-in, Updates, Tensions, Closing…) and then its
    items, so talk about a round with no item of its own still has a place (#310); the open action items last."""
    items = [{"id": s["id"], "kind": s.get("kind"), "text": s.get("text", ""), "line": s.get("line")}
             for s in detail.get("stops") or []]
    rounds = sorted((r for r in detail.get("rounds") or [] if r.get("line")), key=lambda r: r["line"])
    out: list[dict] = []
    placed: set[str] = set()
    for i, r in enumerate(rounds):
        out.append({"id": r["id"], "kind": "round", "text": r.get("heading") or ""})
        end = rounds[i + 1]["line"] if i + 1 < len(rounds) else None
        for s in items:
            line = s.get("line")
            inside = isinstance(line, int) and line > r["line"] and (end is None or line < end)
            entry = r.get("kind") == "tension" and not isinstance(line, int) and s.get("kind") == "tension"
            if s["id"] not in placed and s.get("kind") != "action" and (inside or entry):
                out.append(s)
                placed.add(s["id"])
    out += [s for s in items if s["id"] not in placed]
    return [{k: s[k] for k in ("id", "kind", "text")} for s in out]


def end_meeting(app, level: str, file: str) -> list[str]:
    """The meeting is being closed: each recording of it on this machine stops at once (its last chunks are still
    transcribed), and its extractor takes nothing more — no tick, no digest, no final pass — so what is said after the
    close never reaches the meeting or the team (#310). The ids of the sessions it stopped."""
    out = []
    for sid, info in list(_meetings.items()):
        if info.get("level") == level and info.get("file") == file:
            info["closed"] = True
            capture_stop(app, sid)  # this machine's own recording of it ends too
            transcriber(app).stops.add(sid)
            out.append(sid)
    if out:
        transcriber(app).poke()
    return out


def post_stop(app, ctx, query, body) -> dict:
    private(ctx)
    m = ma()
    sid = body.get("session")
    try:
        m.load_session(sid, app.home)
    except m.UsageError as exc:
        raise DataError(400, str(exc)) from exc
    except m.Finding as exc:
        raise DataError(404, str(exc)) from exc
    captured = capture_stop(app, sid)  # this machine's recording first: its last chunk is still transcribed
    t = transcriber(app)
    t.stops.add(sid)
    t.poke()
    return {"session": sid, "stopping": True, **({"capture": captured} if captured else {})}


def post_capture(app, ctx, query, body) -> dict:
    """This machine records its own microphone into a session (`on`), or stops (`on: false`)."""
    private(ctx)
    m = ma()
    sid, source = body.get("session"), body.get("source") or "mic"
    if source != "mic":
        raise DataError(400, "this machine records its microphone (source mic); a call's sound comes from the browser")
    try:
        _, info = m.load_session(sid, app.home)
    except m.UsageError as exc:
        raise DataError(400, str(exc)) from exc
    except m.Finding as exc:
        raise DataError(404, str(exc)) from exc
    if info.get("closed"):
        raise DataError(409, "that recording is closed")
    if body.get("on") is False:
        return {"session": sid, "capture": capture_stop(app, sid)}
    return capture_start(app, sid, source)


def post_consent(app, ctx, query, body) -> dict:
    """One person's own answer to the recording and its transcript (plan-live-audio §7)."""
    private(ctx)
    m = ma()
    sid, who, how, answer = body.get("session"), body.get("who"), body.get("how"), body.get("answer")
    if how not in CONSENT_HOW or answer not in ("yes", "no"):
        raise DataError(400, f"how is one of {', '.join(CONSENT_HOW)} and answer is yes or no")
    me = app.data.handle()
    if how == "tap":
        who = me  # a tap is always the person at this window, whatever the body says
    if not isinstance(who, str) or not NAME_RE.match(who):
        raise DataError(400, "who is the person's handle or the name live heard")
    try:
        path, info = m.load_session(sid, app.home)
    except m.UsageError as exc:
        raise DataError(400, str(exc)) from exc
    except m.Finding as exc:
        raise DataError(404, str(exc)) from exc
    entry = {"who": who, "how": how, "answer": answer, "at": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
             "recorded_by": me}
    info.setdefault("consent", []).append(entry)
    m.write_json(path / "session.json", info)
    app.hub.publish({"type": "audio", "session": sid, "consent": entry})
    return {"session": sid, "consent": entry}


def get_live(app, ctx, query, body) -> dict:
    """A meeting recording's digest, proposals (with their status), points and the last question."""
    m = ma()
    sid = (query.get("id") or [""])[0]
    try:
        path, info = m.load_session(sid, app.home)
    except m.UsageError as exc:
        raise DataError(400, str(exc)) from exc
    except m.Finding as exc:
        raise DataError(404, str(exc)) from exc
    ex = extracting(app).items.get(sid)
    conf = ml().settings(app.home)
    return {"state": ml().state(path), "busy": bool(ex is not None and ex.busy.locked()),
            "error": getattr(ex, "error", None), "meeting": {"level": info.get("level"), "file": info.get("meeting")},
            "finalizing": sid in extracting(app).finalizing, "recording": sid in _meetings,
            "settings": {k: conf[k] for k in ("speak", "wake", "final", "follow")}}


PROPOSAL_LIVE = {"decision": "decision", "update": "note", "tension": "tension"}


def post_proposal(app, ctx, query, body) -> dict:
    """A person's answer on a proposal. A yes writes exactly what a typed line writes (POST /api/meetings/live) as
    this person, so Undo works as for any line; a no writes nothing. Answered once: 409 after that."""
    private(ctx)
    m, lib, meetings = ma(), ml(), mt()
    sid, pid, action = body.get("session"), body.get("id"), body.get("action")
    if action not in ("accept", "dismiss"):
        raise DataError(400, "action is accept or dismiss")
    try:
        path, info = m.load_session(sid, app.home)
    except m.UsageError as exc:
        raise DataError(400, str(exc)) from exc
    except m.Finding as exc:
        raise DataError(404, str(exc)) from exc
    state = lib.state(path)
    p = next((x for x in state["proposals"] if x["id"] == pid), None)
    if p is None:
        raise DataError(404, "no such proposal in this recording")
    if p["status"] != "pending":
        raise DataError(409, "that proposal was answered already")
    me = app.data.handle() or "me"
    if action == "dismiss":
        lib.answer(path, pid, "dismiss", me)
        return {"proposal": pid}
    if info.get("kind") != "meeting" or not info.get("level") or not info.get("meeting"):
        raise DataError(409, "only a meeting recording writes to a meeting")
    text = body.get("text") if isinstance(body.get("text"), str) and body["text"].strip() else p["text"]
    if not (text or "").strip() and p["kind"] != "next":
        raise DataError(400, "say what it should be first: the proposal has no text yet", "missing-text")
    if isinstance(text, str) and len(text) > 300:
        raise DataError(400, "the text is one line of at most 300 characters")
    base = {"level": info["level"], "file": info["meeting"]}
    kind = p["kind"]
    if kind == "task":
        owner = body.get("owner", p.get("owner"))
        due = body.get("due", p.get("due"))
        if owner is not None and (not isinstance(owner, str) or not meetings.HANDLE_RE.match(owner.lstrip("@"))):
            raise DataError(400, "owner is a handle")
        if due is not None and (not isinstance(due, str) or not re.match(r"^\d{4}-\d{2}-\d{2}$", due)):
            raise DataError(400, "due is YYYY-MM-DD")
        line = " ".join(text.split()) + (f" → @{owner.lstrip('@')}" if owner else "") + (f" due:{due}" if due else "")
        req = {**base, "kind": "action", "text": line, **({"of": p["of"]} if p.get("of") else {})}
    elif kind == "outcome":
        req = {**base, "kind": "outcome", "of": p["of"], "outcome": p.get("outcome") or "decision", "text": text}
    elif kind == "next":
        req = {**base, "kind": "goto", "item": p["of"]}
    elif kind == "consent":
        req = {**base, "kind": "consent", "text": p.get("answer") or "yes", "who": p.get("who") or "someone"}
    else:
        req = {**base, "kind": PROPOSAL_LIVE[kind], "text": text, **({"of": p["of"]} if p.get("of") and kind != "tension" else {}),
               **({"update": True} if kind == "update" else {})}
        if kind == "update":  # someone's update, under their block: never the recorder's by default (#313)
            owner = body.get("owner", p.get("owner"))
            who = body.get("who", p.get("who"))
            if isinstance(owner, str) and owner.strip():
                req["owner"] = owner.strip().lstrip("@")
            elif isinstance(who, str) and who.strip():
                req["who"] = who.strip()
            else:
                raise DataError(400, "whose update is it? pick the person (or type a guest's name) first", "missing-owner")
    answer = meetings.live_append(app, ctx, {}, req)
    event = (answer.get("event") or {}).get("id") or (answer.get("tension") or {}).get("id")
    lib.answer(path, pid, "accept", me, event)
    skipped = None
    if kind == "decision" and p.get("series") == "skip-next":  # the group skips the next meeting: its date is cancelled
        skipped = skip_next(app, ctx, info, text)
    if kind == "consent":
        info.setdefault("consent", []).append({"who": req["who"], "how": "voice", "answer": req["text"],
                                               "at": datetime.now(timezone.utc).replace(microsecond=0).isoformat(), "recorded_by": me})
        m.write_json(path / "session.json", info)
    app.hub.publish({"type": "audio", "session": sid, "answered": pid})
    out = {"proposal": pid, "event": event, **({"skipped": skipped} if skipped else {})}
    for name in ("task", "task_error", "tension"):
        if name in answer:
            out[name] = answer[name]
    return out


def skip_next(app, ctx, info: dict, reason: str) -> dict | None:
    """A decision to skip the next meeting of this meeting's series: that date is cancelled (meeting_series.py cancel,
    the same as the meeting's Cancel), with the decision as the reason. None when the meeting is no series' date or
    no next date is found; the decision stays written either way."""
    meetings = mt()
    try:
        lv = meetings.level_of(app, ctx, info["level"])
        path = meetings.meeting_path(lv, info["meeting"])
        fm = meetings.frontmatter(app_data.read_text(path) or "")
        series = meetings.series_of_meeting(lv, fm)
        if not series:
            return None
        msr = script("meeting_series")
        after = (datetime.fromisoformat(str(fm.get("date"))[:10]) + timedelta(days=1)).date()
        dates = [o for o in msr.occurrences(lv.root, after, after + timedelta(days=62)).get("occurrences", [])
                 if o.get("series") == series and not o.get("cancelled")]
        if not dates:
            return None
        nxt = min(dates, key=lambda o: o["date"])
        return meetings.occurrence_write(app, ctx, {}, {"level": lv.key, "series": series, "date": nxt["date"],
                                                         "action": "cancel", "reason": reason[:200]}) | {"date": nxt["date"]}
    except (DataError, KeyError, ValueError, TypeError, OSError):
        return None


def post_people(app, ctx, query, body) -> dict:
    """Who is who in a recording, in the person's own word, which beats the model's: `kind` voice (the voice `label`
    is `name` / `handle`: every line of it follows, before and after; neither unnames it), not (the voice is NOT
    `name`: never suggested again), skip (stop asking who `label` is), line (the line at `chunk` and `start` was said
    by `speaker`, a voice or a handle)."""
    private(ctx)
    m, lib = ma(), ml()
    sid, kind = body.get("session"), body.get("kind")
    if kind not in ("voice", "not", "skip", "line"):
        raise DataError(400, "kind is voice, not, skip or line")
    for name in ("label", "name", "handle", "speaker"):
        value = body.get(name)
        if value is not None and (not isinstance(value, str) or len(value) > 80):
            raise DataError(400, f"{name} is one short line")
    try:
        path, _ = m.load_session(sid, app.home)
    except m.UsageError as exc:
        raise DataError(400, str(exc)) from exc
    except m.Finding as exc:
        raise DataError(404, str(exc)) from exc
    me = app.data.handle() or "me"
    try:
        if kind == "line":
            chunk, start = body.get("chunk"), body.get("start")
            if isinstance(chunk, bool) or not isinstance(chunk, int) or isinstance(start, bool) \
                    or not isinstance(start, (int, float)):
                raise DataError(400, "a line is its chunk (a number) and its start (seconds)")
            row = lib.set_line(path, chunk, float(start), body.get("speaker") or "", me)
        else:
            row = lib.name_voice(path, body.get("label") or "", body.get("name"), body.get("handle"), me,
                                 refuse=kind == "not", skip=kind == "skip")
    except lib.UsageError as exc:
        raise DataError(400, str(exc)) from exc
    except lib.Finding as exc:
        raise DataError(404, str(exc)) from exc
    if kind == "voice" and (row.get("handle") or row.get("name")):
        heard(app, sid, row.get("handle") or row.get("name"), "introduced")
    app.hub.publish({"type": "audio", "session": sid, "people": kind})
    return {"session": sid, "row": row, "voices": lib.state(path)["voices"]}


def post_final(app, ctx, query, body) -> dict:
    """The final pass again (or for the first time, when it was off): its proposals come as an event."""
    private(ctx)
    m = ma()
    sid = body.get("session")
    try:
        m.load_session(sid, app.home)
    except m.UsageError as exc:
        raise DataError(400, str(exc)) from exc
    except m.Finding as exc:
        raise DataError(404, str(exc)) from exc
    started = extracting(app).final_pass(sid, force=body.get("force") is True, ctx=ctx)
    return {"session": sid, "started": started}


def get_voice_settings(app, ctx, query, body) -> dict:
    """This machine's voice settings (meeting_live.py settings): shared by the app, meetings and /neuroflow:live."""
    lib = ml()
    return {"settings": lib.settings(app.home), "choices": {k: list(v) for k, v in lib.SETTINGS_CHOICES.items()}}


def post_voice_settings(app, ctx, query, body) -> dict:
    """Changes some of this machine's voice settings: `{speak: "off"}`, `{wake: "context"}` …; a value null takes
    a key back to its default."""
    private(ctx)
    lib = ml()
    changes = {k: v for k, v in body.items() if k in lib.SETTINGS_DEFAULTS}
    if not changes or len(changes) != len(body):
        raise DataError(400, f"send one or more of {', '.join(lib.SETTINGS_DEFAULTS)}")
    try:
        got = lib.set_settings(app.home, **changes)
    except lib.UsageError as exc:
        raise DataError(400, str(exc)) from exc
    app.hub.publish({"type": "voice", "settings": got})
    return {"settings": got}


def get_voice_profiles(app, ctx, query, body) -> dict:
    """For each team this window shows: whether the person at it lets neuroflow live recognise their voice in that
    team's meetings (their own consent file in the hive), and whether a profile is kept on this machine."""
    private(ctx)
    mv_, me = mv(), app.data.handle()
    out = []
    for key, lv in app.data.levels(ctx).items():
        if lv.kind != "hive":
            continue
        consent = mv_.read_consent(lv.root, me) if me else None
        try:
            kept = me in mv_.load_profiles(app.home, key.split(":", 1)[1], lv.root) if me else False
        except Exception:  # noqa: BLE001
            kept = False
        out.append({"level": key, "name": lv.name, "on": bool(consent and consent["valid"]), "profile": bool(kept),
                    "at": (consent or {}).get("at")})
    return {"handle": me, "hives": out}


def post_voice_profile(app, ctx, query, body) -> dict:
    """The person's own yes or no to a voice profile in one team (`level`, `on`): their consent file in that hive,
    written or withdrawn for the person at this window only, and recorded like any change to the hive (it leaves with
    the next sync). With a no, this machine deletes the profile at once."""
    private(ctx)
    mv_, me = mv(), app.data.handle()
    if not me:
        raise DataError(409, "set up your flowie first: a voice profile is yours, by your handle")
    on, level = body.get("on"), body.get("level")
    if not isinstance(on, bool) or not isinstance(level, str):
        raise DataError(400, "level is a hive and on is true or false")
    meetings = mt()
    lv = meetings.level_of(app, ctx, level)
    if lv.kind != "hive":
        raise DataError(400, "a voice profile belongs to a team (hive)")
    try:
        if on:
            result = mv_.write_consent(lv.root, me, "written")
        else:
            result = mv_.write_consent(lv.root, me, withdraw=True)
            try:
                mv_.forget(app.home, level.split(":", 1)[1], me)
            except Exception:  # noqa: BLE001 — no profile here: nothing to delete
                pass
    except mv_.Finding as exc:
        raise DataError(404, str(exc)) from exc
    except mv_.UsageError as exc:
        raise DataError(400, str(exc)) from exc
    rel = Path(result["file"]).relative_to(lv.root).as_posix()
    sync = meetings.record(app, lv, [rel], f"voice profile: @{me} {'agrees' if on else 'withdraws'}", None, own=True)
    return {"level": level, "on": on, **sync}


# ── neuroflow live: spoken commands and the voice ───────────────────────────────────────────────

_readers: dict[tuple, object] = {}
_speakers: dict[int, object] = {}
_answerers: dict[tuple[int, str], object] = {}
MAX_CLIP_S = 15.0
ANSWER_LINES = 40  # a question asked in a meeting: the last lines said go with it
NEAR_DAYS = 14  # a series' dates this far ahead are offered to "start the meeting …"


def reader(app):
    """One command-reading session per app (meeting_live.CommandReader): each command read alone by a process
    booted while the one before answered (FRESH), so an earlier command never colours the next."""
    lib = ml()
    model = lib.settings(app.home)["reader"] if MEETING_MODEL == "haiku" else MEETING_MODEL
    key = (id(app), model)  # a changed setting takes a reader of its own
    if key not in _readers:
        argv = lib.claude_argv(model, getattr(app, "claude", None), system=lib.COMMAND_SYSTEM)
        _readers[key] = lib.CommandReader(lib.ClaudeSession(argv, SPAWN or lib.default_spawn, cwd=app.home,
                                                            restart_every=lib.FRESH))
    return _readers[key]


def answer_places(app, ctx) -> tuple[Path, dict, list[str]]:
    """Where a spoken question is answered from: the folder the answering session runs in (the project, else the
    flowie, else home), what the message tells it about the levels of this window, and the other folders it may
    read."""
    levels = app.data.levels(ctx)
    places = [{"level": key, "kind": lv.kind, "name": lv.name, "folder": str(lv.repo)} for key, lv in levels.items()]
    cwd = ctx.root or (app.data.flowie_root() if "flowie" in levels else app.home)
    dirs = sorted({str(lv.repo) for lv in levels.values() if ctx.root is None or lv.repo != ctx.root})
    return Path(cwd), {"places": places}, [d for d in dirs if d != str(cwd)]


def answerer(app, ctx):
    """One persistent answering session per app and window folder (meeting_live.Answerer): warm after the first
    question, so a spoken question is answered in seconds."""
    cwd, _, dirs = answer_places(app, ctx)
    key = (id(app), str(cwd).lower())
    if key not in _answerers:
        lib = ml()
        argv = lib.claude_argv(MEETING_MODEL, getattr(app, "claude", None), system=lib.ANSWER_SYSTEM, read=True, dirs=dirs)
        _answerers[key] = lib.Answerer(lib.ClaudeSession(argv, SPAWN or lib.default_spawn, cwd=cwd))
    return _answerers[key]


def speaker(app):
    key = id(app)
    if key not in _speakers:
        _speakers[key] = ma().Speaker(app.home)
    return _speakers[key]


def command_context(app, ctx, asked: str | None) -> dict:
    """What a command is read against: the levels, the meetings that can be started (running, next, not closed,
    coming), the series' dates of the next two weeks, whether a project is open, what is recorded now, and the
    question live asked last. The person's own meetings, read by their own model; never shown on a shared screen."""
    meetings = mt()
    listing = meetings.list_all(app, ctx, {}, {})
    today = meetings.now_local(app).date()
    horizon = (today + timedelta(days=NEAR_DAYS)).isoformat()
    rows, dates = [], {}
    for m in listing["meetings"]:
        if m.get("cancelled") or m.get("state") == "closed":
            continue
        if m.get("file"):
            if m.get("state") in ("now", "next", "upcoming", "not-closed", "undated") and len(rows) < 30:
                rows.append({k: m.get(k) for k in ("level", "file", "title", "start", "state")})
        elif m.get("series") and m.get("occurrence") and m["occurrence"] <= horizon and m.get("state") in ("now", "upcoming"):
            dates.setdefault((m["level"], m["series"]), {"level": m["level"], "series": m["series"], "name": m.get("title"),
                                                         "dates": []})["dates"].append(m["occurrence"])
    recording = next(({"level": v["level"], "file": v["file"]} for v in _meetings.values() if v.get("ctx") is ctx), None)
    return {"today": today.isoformat(), "now": listing.get("now"),
            "levels": [{"key": lv["key"], "kind": lv["kind"], "name": lv["name"]} for lv in listing.get("levels") or []],
            "meetings": rows, "series": list(dates.values()), "project": ctx.root is not None,
            "recording": recording, "asked": asked}


def post_command(app, ctx, query, body) -> dict:
    """One spoken command: `wav` (a clip, transcribed in memory and dropped) or `text`, and the `mode` — `wake` (the
    words must hold a name that sounds like neuroflow, and the model decides whether it was spoken to it), `command`
    (the ring was pressed), `confirm` (an answer to `asked`). Answers the reading (intent, meeting, say, lang) and what
    was heard; nothing is written anywhere. `warm` starts the reader so the first command is quick."""
    private(ctx)
    lib = ml()
    if body.get("warm") is True:
        session = reader(app).session
        with session.lock:
            if not session.alive():
                session._start()  # noqa: SLF001 — the process only, no question asked
        transcriber(app).warm()
        if not ctx.screen:
            ask = answerer(app, ctx).session
            with ask.lock:
                if not ask.alive():
                    ask._start()  # noqa: SLF001 — the answering session too, so the first question is quick
        lang = body.get("lang") if isinstance(body.get("lang"), str) and len(body["lang"]) <= 20 else None

        def voice() -> None:  # the voice loads now (a second or more), not at the first answer
            m = ma()
            try:
                name = m.voice_for(lang, app.home) or next((v["voice"] for v in m.voices(app.home)), None)
                if name:
                    speaker(app).engine(name)
            except Exception:  # noqa: BLE001 — no voice: the browser's own speaks
                pass
        threading.Thread(target=voice, name="nf-app-voice-warm", daemon=True).start()
        return {"warm": True}
    mode = body.get("mode", "command")
    if mode not in lib.MODES:
        raise DataError(400, f"mode is one of {', '.join(lib.MODES)}")
    wake = lib.settings(app.home)["wake"]
    if mode == "wake" and wake == "context":
        mode = "context"  # this machine needs no name: the reader decides from the words
    asked = body.get("asked")
    if asked is not None and (not isinstance(asked, str) or len(asked) > 300):
        raise DataError(400, "asked is the question live asked, one line")
    heard = None
    if body.get("wav") is not None:
        m = ma()
        if not isinstance(body["wav"], str):
            raise DataError(400, "wav is the base64 of a 16 kHz mono WAV")
        try:
            raw = base64.b64decode(body["wav"], validate=True)
        except (binascii.Error, ValueError) as exc:
            raise DataError(400, "wav is not base64") from exc
        if len(raw) > int(MAX_CLIP_S * m.RATE * 2) + 1024:
            raise DataError(413, f"a clip is at most {MAX_CLIP_S:g} s")
        tr = transcriber(app)
        try:
            with tr.lock:
                if tr.engine is None:
                    tr.engine = m.engine_for(ENGINE, app.home)
            heard = m.hear(raw, tr.engine)
        except m.UsageError as exc:
            raise DataError(400, str(exc)) from exc
        except (m.Finding, OSError, RuntimeError) as exc:
            raise DataError(409, str(exc), "engine") from exc
        text = heard["text"]
    else:
        text = body.get("text")
        if not isinstance(text, str) or len(text) > 600:
            raise DataError(400, "text is what was said (at most 600 characters), or send wav")
    quiet = {"said": text, "heard": heard, "addressed": False, "intent": "none", "meeting": None, "series": None, "consent": "",
             "new": None, "text": None, "answer": None, "say": "", "lang": None, "ms": 0, "error": None, "wake": wake}
    candidate = bool(text.strip()) and (mode != "wake" or lib.wake_match(text))
    if not candidate:
        return {**quiet, "candidate": False}
    try:
        out = reader(app).read(text, mode, command_context(app, ctx, asked))
    except lib.UsageError as exc:
        raise DataError(400, str(exc)) from exc
    # candidate and not addressed: the name was said, but not to neuroflow (the app shows a quiet "was that for me?")
    return {**out, "said": text, "heard": heard, "candidate": True, "wake": wake}


def post_answer(app, ctx, query, body) -> dict:
    """A question asked aloud (`text`, in `lang`): answered by the warm answering session, which reads the project,
    the flowie and this window's hives and writes nothing. Answers `{answer, say, ms, thread}`: `answer` for the
    screen, `say` its first sentences as plain speech (no markdown). The question and the answer are kept as a thread
    in the flowie (`via: voice`), as a question typed in the Claude panel is."""
    private(ctx)
    text = body.get("text")
    if not isinstance(text, str) or not text.strip() or len(text) > 600:
        raise DataError(400, "text is the question (at most 600 characters)")
    lang = body.get("lang") if isinstance(body.get("lang"), str) and len(body["lang"]) <= 20 else None
    lib, m = ml(), ma()
    _, places, _ = answer_places(app, ctx)
    context = {"today": mt().now_local(app).date().isoformat(), "lang": lang, **places}
    sid = body.get("session")
    if sid is not None:
        # asked in a meeting being recorded here: what was said, by whom, and who records
        if not isinstance(sid, str):
            raise DataError(400, "session is a recording's id")
        try:
            path, info = m.load_session(sid, app.home)
            lines = m.segments(sid, app.home)[-ANSWER_LINES:]
        except m.UsageError as exc:
            raise DataError(400, str(exc)) from exc
        except m.Finding as exc:
            raise DataError(404, str(exc)) from exc
        st = lib.state(path)
        names = lib.speaker_names(st)
        me = app.data.handle()
        context["meeting"] = {
            "title": info.get("title"), "level": info.get("level"), "file": info.get("meeting"),
            "recorded_by": f"@{me}" if me else "the person at this window",
            "speakers": "a line names the person when known (Dana (S2)); S1, S2 … alone are voices nobody named yet; "
                        "a name with ? is a guess",
            "participants": st["participants"], "digest": [d["text"] for d in st["digest"][-12:]],
            "lines": [{"at": int(x.get("start") or 0), "text": x.get("text"),
                       "who": names.get(x.get("speaker") or "", x.get("speaker") or x.get("source"))} for x in lines]}
    try:
        out = answerer(app, ctx).answer(text, context)
    except lib.UsageError as exc:
        raise DataError(400, str(exc)) from exc
    if out["error"]:
        raise DataError(409, f"the model: {out['error']}", "model")
    answer = out["answer"] or ""
    say = m.first_sentences(m.speakable(answer), 3, 400)
    thread = None
    try:
        import app_area_ai as ai  # noqa: PLC0415 — loaded by app_areas.Areas before any route runs
        if app.data.flowie_root().is_dir():
            thread = ai.new_thread_id()
            ai.thread_append(app, thread, {"at": ai.utc_iso(), "role": "user", "prompt": text.strip(),
                                           "context": {"view": "live", "voice": True}, "via": "voice", "kind": "ask"})
            ai.thread_append(app, thread, {"at": ai.utc_iso(), "role": "assistant", "text": answer, "via": "voice",
                                           "kind": "ask", "ms": out["ms"]})
    except Exception:  # noqa: BLE001 — the answer stands; the thread is a record, not the answer
        thread = None
    return {"answer": answer, "say": say, "ms": out["ms"], "thread": thread}


def post_say(app, ctx, query, body) -> dict:
    """A sentence in a local voice: `key` (a phrase of the bank, prepared ahead: plays at once) or `text` (rendered
    now), in `lang`. Answers `{wav: base64, voice}`; 404 `no-voice` when no local voice speaks that language — the
    browser's own local voice speaks it then."""
    private(ctx)
    m = ma()
    lang = body.get("lang") if isinstance(body.get("lang"), str) and len(body["lang"]) <= 20 else None
    key, text = body.get("key"), body.get("text")
    if key is not None and key not in m.PHRASES:
        raise DataError(400, f"key is one of {', '.join(m.PHRASES)}")
    if text is not None and (not isinstance(text, str) or not text.strip() or len(text) > 400):
        raise DataError(400, "text is one sentence of at most 400 characters")
    if key:
        wav = m.phrase_wav(key, lang, app.home)
        if wav is not None:
            return {"wav": base64.b64encode(wav).decode("ascii"), "voice": m.voice_for(lang, app.home), "from": "bank"}
        if text is None and (lang or "en").lower().startswith("en"):
            text = m.PHRASES[key]
    name = m.voice_for(lang or "en", app.home) if text else None
    if name is None:
        raise DataError(404, "no local voice for that language: the browser's own voice speaks it", "no-voice")
    try:
        wav = speaker(app).say(text, name)
    except m.Finding as exc:
        raise DataError(404, str(exc), "no-voice") from exc
    except (OSError, RuntimeError, ValueError) as exc:
        raise DataError(409, str(exc), "voice") from exc
    return {"wav": base64.b64encode(wav).decode("ascii"), "voice": name, "from": "live"}


ROUTES = {
    ("GET", "/api/audio/check"): get_check,
    ("POST", "/api/audio/command"): post_command,
    ("POST", "/api/audio/say"): post_say,
    ("POST", "/api/audio/answer"): post_answer,
    ("POST", "/api/audio/session"): post_session,
    ("POST", "/api/audio/chunk"): post_chunk,
    ("GET", "/api/audio/session"): get_session,
    ("POST", "/api/audio/stop"): post_stop,
    ("POST", "/api/audio/capture"): post_capture,
    ("POST", "/api/audio/consent"): post_consent,
    ("GET", "/api/audio/live"): get_live,
    ("POST", "/api/audio/proposal"): post_proposal,
    ("POST", "/api/audio/people"): post_people,
    ("POST", "/api/audio/final"): post_final,
    ("GET", "/api/voice/settings"): get_voice_settings,
    ("POST", "/api/voice/settings"): post_voice_settings,
    ("GET", "/api/voice/profiles"): get_voice_profiles,
    ("POST", "/api/voice/profile"): post_voice_profile,
}
