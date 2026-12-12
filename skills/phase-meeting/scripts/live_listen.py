#!/usr/bin/env python3
"""neuroflow live in the terminal: one listener per machine that hears the person and prompts Claude Code.

The listener records the microphone, cuts it into utterances, and transcribes each one on this machine. An utterance
counts when it is spoken to neuroflow: the name ("neuroflow, rerun the ICA"), or anything said in the few seconds after
neuroflow answered or was called. With `wake context` (this machine's choice) no name is needed: every utterance goes
to the reader, which takes only what is plainly meant for Claude. A small model reads that utterance into the prompt the person would have typed, and
the listener hands it to one Claude Code session, where the neuroflow mod submits it as if typed. The session's answer
comes back and is read aloud in a few sentences, so the conversation goes on by voice.

Which session gets the words is the mode:

    focus     only while a Claude Code terminal has the focus, into that one. With no Claude terminal in front, the
              listener pauses and closes the microphone.
    global    always, into the session the person used last (the one in front, when one is).

Words that name another open session ("in the paper project, ...") go to that one. Nothing is kept: no audio, no
transcript. Only the utterances with the name in them, and those right after an answer, leave the machine, as a
prompt does — or, with `wake context`, every utterance, to the reader alone.

Files (this machine only, ~/.neuroflow/app/live/, never synced):

    config.json          this machine's settings: mode (focus|global), python, device, and the voice settings it
                         shares with meetings (meeting_live.py settings): speak (on|off), wake (name|context), …
    listen.json          the listener's state, four times a second while it runs: mode, state, level, target
    control.json         a mode switch asked while it runs
    stop                 asks it to stop
    ended.json           why it last stopped
    sessions/{id}.json   each Claude Code session's presence, written by the neuroflow mod: folder, focus, last use
    inbox/{id}/{n}.json  what the listener sends a session: a prompt, or stop
    replies/{n}.json     a session's answer to a spoken prompt, written by the mod, read aloud and removed
    listen.log           the listener's errors (never what was said)

Subcommands (each takes --json):

    check                            what live needs on this machine and what is missing (exit 1 when not ready)
    start [--mode focus|global]      starts the listener in the background, or switches the mode of the one running
    mode focus|global                switches the mode, and keeps it as this machine's default
    stop                             stops the listener
    status                           whether it runs, in which mode, and where the words go (exit 1 when it does not)
    voice on|off                     answers read aloud, or only on screen
    wake name|context                the name needed, or no name: the reader decides from the words
    setup [--python P] [--device D] [--speak on|off] [--wake name|context] [--mode M]   this machine's settings
    devices                          the microphones on this machine
    run [--mode M] [--wav FILE] [--seconds N]   the listener itself, in the foreground (start runs this)

Exit codes: 0 done; 1 a finding (not running, something missing); 2 usage or runtime error.
"""

from __future__ import annotations

import argparse
import importlib.util
import itertools
import json
import math
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
from datetime import date, datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parents[2]

RATE = 16000
BLOCK = RATE // 10  # 100 ms of audio per block
MODES = ("focus", "global")
FRESH_S = 6.0  # a session's presence older than this is a closed or frozen session
IDLE_EXIT_S = 120.0  # with no Claude Code session at all for this long, the listener stops: nobody to prompt
FOLLOW_S = 8.0  # after neuroflow answered or was called, the next words need no name
PAUSE_S = 1.2  # an utterance ends at a pause this long (a thought may pause; a command ends)
MIN_SPEECH_S = 0.3
MAX_UTTERANCE_S = 20.0
PAD_S = 0.25  # audio kept after an utterance, so its last sounds are heard
LEAD_S = 0.5  # audio kept before it: the VAD starts late on a soft first sound ("s", "f"), which would be lost
TICK_S = 0.25
ECHO_AFTER_S = 1.5  # an utterance this soon after the voice stopped may still be its echo
JOIN_WAIT_S = 2.5  # a piece held because the person spoke on is read alone after this long with nothing more said
CALL_WORDS = 3  # name mode: a piece this short without the name may be the name misheard, said apart
CALL_GAP_S = 3.5  # … when the request follows it within this long, both go to the reader to judge
TARGET_LOST_S = 2.0  # no session in front for this long before the listener pauses and drops the words in progress
RECENT = 3  # prompts sent by voice, given to the reader as context
START_WAIT_S = 20.0  # the models load before the listener says it listens
STOP_WAIT_S = 5.0
REPLY_MAX = 4000
FLOOR_START_DBFS = -60.0
FLOOR_RISE_DB_PER_S = 0.5
VOICE_MARGIN_DB = 9.0
SESSION_RE = re.compile(r"^[A-Za-z0-9_-]{1,100}$")
DEVICE_MAX = 120
SILENT_DBFS = -88.0  # a live microphone never goes this low: the system mutes or blocks it
SILENT_AFTER_S = 5.0


class UsageError(Exception):
    """Bad input: exit 2."""


class Finding(Exception):
    """Not running, or something missing: exit 1."""

    def __init__(self, message: str, data: dict | None = None) -> None:
        super().__init__(message)
        self.data = data or {}


def _load(name: str):
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, HERE / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


ma = _load("meeting_audio")
ml = _load("meeting_live")


# ── files ───────────────────────────────────────────────────────────────────────────────────────

def live_dir(home: Path | None = None) -> Path:
    return ma.neuroflow_home(home) / "app" / "live"


def now_ms() -> int:
    return int(time.time() * 1000)


def iso_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def write_json(path: Path, data, tries: int = 20) -> bool:
    """Written whole or not at all (a reader never sees half a file). On Windows a file another process holds open
    cannot be replaced for that moment (every session's mod reads listen.json): it is tried again for up to half a
    second, then left for the next write. False when it was not written."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    tmp.write_bytes(json.dumps(data, ensure_ascii=False).encode("utf-8"))
    for attempt in range(tries):
        try:
            os.replace(tmp, path)
            return True
        except PermissionError:
            if attempt == tries - 1:
                break
            time.sleep(0.025)
    tmp.unlink(missing_ok=True)
    return False


def read_json(path: Path, default=None):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default
    return data


DEFAULTS = {"mode": "focus", "python": None, "device": None, "speak": "on"}


def read_config(home: Path | None = None) -> dict:
    raw = read_json(live_dir(home) / "config.json", {})
    raw = raw if isinstance(raw, dict) else {}
    out = dict(DEFAULTS)
    if raw.get("mode") in MODES:
        out["mode"] = raw["mode"]
    if isinstance(raw.get("python"), str) and raw["python"].strip():
        out["python"] = raw["python"].strip()
    device = raw.get("device")
    if isinstance(device, (str, int)) and not isinstance(device, bool) and str(device).strip():
        out["device"] = device
    shared = ml.settings(home)
    out["speak"] = shared["speak"]
    out["wake"] = shared["wake"]
    return out


def write_config(home: Path | None = None, **changes) -> dict:
    """Merges the changes into this machine's settings (a value None removes the key). The voice settings shared with
    meetings (speak, wake, …) go through their one writer, meeting_live.py settings."""
    shared = {k: changes.pop(k) for k in list(changes) if k in ml.SETTINGS_DEFAULTS}
    if shared:
        try:
            ml.set_settings(home, **shared)
        except ml.UsageError as exc:
            raise UsageError(str(exc)) from exc
    path = live_dir(home) / "config.json"
    raw = read_json(path, {})
    raw = raw if isinstance(raw, dict) else {}
    for key, value in changes.items():
        if key not in DEFAULTS:
            raise UsageError(f"no setting {key}")
        if value is None:
            raw.pop(key, None)
        else:
            raw[key] = value
    write_json(path, raw)
    return read_config(home)


_SEQUENCE = itertools.count()


def new_id() -> str:
    """Sorts by time, and within one millisecond by the order made (a prompt, then the stop said right after it): the
    mod handles a session's inbox in this order."""
    t = time.time()
    stamp = datetime.fromtimestamp(t, timezone.utc).strftime("%Y%m%d%H%M%S")
    return f"{stamp}{int(t * 1000) % 1000:03d}-{next(_SEQUENCE) % 0x10000:04x}"


# ── the sessions, and where the words go ────────────────────────────────────────────────────────

def _ms(value) -> int:
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0 else 0


def read_sessions(home: Path | None = None, now: int | None = None, previous: list[dict] | None = None) -> list[dict]:
    """Every Claude Code session the mod announced, with whether it is alive (its presence fresh). A presence file
    read while it is being rewritten (empty, half written, or locked on Windows) keeps its last reading from
    `previous`: a session never vanishes for the moment its mod writes."""
    now = now if now is not None else now_ms()
    folder = live_dir(home) / "sessions"
    before = {s["session"]: s for s in previous or []}
    out = []
    for path in sorted(folder.glob("*.json")) if folder.is_dir() else []:
        raw = read_json(path)
        if not isinstance(raw, dict) or not SESSION_RE.match(str(raw.get("session") or "")) or raw["session"] != path.stem:
            last = before.get(path.stem)
            if last is not None:
                out.append({**last, "alive": 0 <= now - last["at"] <= FRESH_S * 1000})
            continue
        cwd = str(raw.get("cwd") or "")
        at = _ms(raw.get("at"))
        out.append({"session": raw["session"], "cwd": cwd,
                    "folder": str(raw.get("folder") or Path(cwd.replace("\\", "/")).name or cwd),
                    "focus": raw.get("focus") if raw.get("focus") in ("focused", "blurred") else "unknown",
                    "focused_at": _ms(raw.get("focusedAt")), "typed_at": _ms(raw.get("typedAt")), "at": at,
                    "busy": raw.get("busy") is True, "alive": 0 <= now - at <= FRESH_S * 1000})
    return out


def activity(s: dict) -> int:
    return max(s["focused_at"], s["typed_at"], 0)


def pick_target(sessions: list[dict], mode: str, prefer: str | None = None) -> dict | None:
    """The session the words go to. A session named in the words wins; then the one in front (the terminal with the
    focus); then, in global mode, the one used last. In focus mode with no Claude terminal in front there is none,
    except where a terminal does not report its focus: then the one used last among those."""
    alive = [s for s in sessions if s["alive"]]
    if prefer:
        for s in alive:
            if s["session"] == prefer:
                return s
    focused = [s for s in alive if s["focus"] == "focused"]
    if focused:
        return max(focused, key=lambda s: (s["focused_at"], activity(s)))
    if mode == "focus":
        unknown = [s for s in alive if s["focus"] == "unknown"]
        return max(unknown, key=activity) if unknown else None
    return max(alive, key=activity) if alive else None


def numbered(sessions: list[dict], target: dict | None) -> list[dict]:
    """The open sessions as the reader sees them: a number, the folder, which has the focus, which is the default."""
    alive = sorted((s for s in sessions if s["alive"]), key=activity, reverse=True)
    return [{"n": i, "session": s["session"], "folder": s["folder"], "focused": s["focus"] == "focused",
             "default": target is not None and s["session"] == target["session"]} for i, s in enumerate(alive, 1)]


def says_folder(words: list[str], folder: str) -> bool:
    """Whether the words name the folder, within a few letters (the recogniser splits or mishears a folder's name:
    "paper pro jec" for paper-project)."""
    name = ml.fold(folder).replace(" ", "")
    if len(name) < 4:
        return False
    slack = 1 if len(name) < 10 else 2
    grams = ("".join(words[i:i + n]) for n in range(1, 5) for i in range(len(words) - n + 1))
    return any(abs(len(g) - len(name)) <= slack and ml._distance(g, name) <= slack for g in grams)


def named_first(said: str, prompt: str, sessions: list[dict]) -> dict | None:
    """The one other session whose folder the words begin with ("in the paper project, rebuild the figures") and the
    reader left out of the prompt: the words are meant for that session. None when not exactly one."""
    head = ml.fold(said).split()[:6]
    told = ml.fold(prompt).replace(" ", "")
    found = [s for s in sessions if not s["default"] and ml.fold(s["folder"]).replace(" ", "") not in told
             and says_folder(head, s["folder"])]
    return found[0] if len(found) == 1 else None


def send(home: Path | None, session: str, kind: str, text: str | None = None, lang: str | None = None) -> dict:
    """One item into a session's inbox; the neuroflow mod in that session submits it (or stops the turn)."""
    if not SESSION_RE.match(session or ""):
        raise UsageError(f"not a session id: {session!r}")
    if kind not in ("prompt", "stop"):
        raise UsageError("kind is prompt or stop")
    item = {"id": new_id(), "kind": kind, "text": text, "lang": lang, "at": now_ms(), "via": "voice"}
    write_json(live_dir(home) / "inbox" / session / f"{item['id']}.json", item)
    return item


def take_replies(home: Path | None, now: int | None = None) -> list[dict]:
    """The answers the sessions gave to spoken prompts (written by the mod), oldest first; each file is removed as it
    is read. One older than a minute is dropped unread: it is no longer what was asked."""
    now = now if now is not None else now_ms()
    folder = live_dir(home) / "replies"
    out = []
    for path in sorted(folder.glob("*.json")) if folder.is_dir() else []:
        raw = read_json(path)
        try:
            path.unlink()
        except OSError:
            continue
        if isinstance(raw, dict) and isinstance(raw.get("id"), str) and isinstance(raw.get("text"), str) \
                and now - _ms(raw.get("at")) <= 60_000:
            out.append({"id": raw["id"], "text": raw["text"][:REPLY_MAX], "session": raw.get("session"),
                        "reason": raw.get("reason")})
    return out


# ── hearing the name ────────────────────────────────────────────────────────────────────────────

def name_alone(text: str) -> bool:
    """The name and nothing else ("neuroflow?"): read here, without the model, so the listener answers at once. A
    word beside it ("hey neuroflow", "neuroflow, stop") goes to the model, which knows a greeting from a command in
    any language."""
    words = ml.fold(text).split()
    if not 0 < len(words) <= 3:
        return False
    joined = "".join(words)
    if len(words) == 1:
        return ml._sounds_like_name(joined)
    # said apart ("neuro flow"): the whole of it close to the name, so a word beside it ("hey") is not taken in
    return abs(len(joined) - len(ml.WAKE)) <= 2 and ml._distance(joined, ml.WAKE) <= 2


def is_echo(heard: str, spoken: str) -> bool:
    """Whether the words are the voice's own answer, heard back through the microphone."""
    h = set(ml.fold(heard).split())
    s = set(ml.fold(spoken).split())
    if not h or not s:
        return False
    return len(h & s) / len(h) >= 0.6


def commands() -> list[str]:
    folder = PLUGIN / "commands"
    return sorted(p.stem for p in folder.glob("*.md")) if folder.is_dir() else []


# ── cutting the stream into utterances ──────────────────────────────────────────────────────────

def level_dbfs(block) -> float:
    n = len(block)
    if not n:
        return -120.0
    try:
        import numpy as np
        if isinstance(block, np.ndarray):
            return round(float(20 * math.log10(math.sqrt(float(np.mean(np.square(block)))) + 1e-9)), 1)
    except ImportError:
        pass
    return round(20 * math.log10(math.sqrt(sum(float(x) * float(x) for x in block) / n) + 1e-9), 1)


class EnergySegmenter:
    """Utterances by loudness against a noise floor that follows the room (no fixed level): one starts at a block
    above the floor, and ends after PAUSE_S below it, or at MAX_UTTERANCE_S. Used where the VAD model is missing, and
    in tests."""

    def __init__(self, rate: int = RATE, pause_s: float = PAUSE_S, min_speech_s: float = MIN_SPEECH_S,
                 max_s: float = MAX_UTTERANCE_S) -> None:
        self.rate, self.pause_s, self.min_speech_s, self.max_s = rate, pause_s, min_speech_s, max_s
        self.floor = FLOOR_START_DBFS
        self.reset()

    def reset(self) -> None:
        self.buf: list[float] = []
        self.before: list[float] = []
        self.quiet = 0.0
        self.voiced = 0.0

    @property
    def in_speech(self) -> bool:
        return bool(self.buf)

    def feed(self, block) -> list[list[float]]:
        frames = [float(x) for x in block]
        if not frames:
            return []
        dur = len(frames) / self.rate
        level = level_dbfs(frames)
        loud = level > self.floor + VOICE_MARGIN_DB and level > ma.DIGITAL_SILENCE_DBFS
        if level < self.floor:
            self.floor = max(level, ma.DIGITAL_SILENCE_DBFS)
        elif not loud:
            self.floor = min(self.floor + FLOOR_RISE_DB_PER_S * dur, -20.0)
        out: list[list[float]] = []
        if not self.buf:
            if loud:
                self.buf = self.before + frames
                self.voiced, self.quiet = dur, 0.0
            else:
                self.before = (self.before + frames)[-int(PAD_S * self.rate):]
            return out
        self.buf.extend(frames)
        if loud:
            self.voiced += dur
            self.quiet = 0.0
        else:
            self.quiet += dur
        length = len(self.buf) / self.rate
        if self.quiet >= self.pause_s - 1e-6 or length >= self.max_s - 1e-6:
            if self.voiced >= self.min_speech_s - 1e-6:
                keep = len(self.buf) - max(0, int((self.quiet - PAD_S) * self.rate))
                out.append(self.buf[:keep])
            self.buf, self.before, self.quiet, self.voiced = [], [], 0.0, 0.0
        return out


class VadSegmenter:
    """Utterances by silero VAD (sherpa-onnx): it tells speech from noise, so a fan or typing does not start one.
    The audio of the last seconds is kept here, so an utterance is cut out with a little room before and after."""

    def __init__(self, model: Path, rate: int = RATE, pause_s: float = PAUSE_S, max_s: float = MAX_UTTERANCE_S) -> None:
        import numpy as np
        import sherpa_onnx
        self.np = np
        cfg = sherpa_onnx.VadModelConfig()
        cfg.silero_vad.model = str(model)
        cfg.silero_vad.min_silence_duration = pause_s
        cfg.silero_vad.min_speech_duration = MIN_SPEECH_S
        cfg.silero_vad.max_speech_duration = max_s
        cfg.sample_rate = rate
        self.rate = rate
        self.win = cfg.silero_vad.window_size
        self.vad = sherpa_onnx.VoiceActivityDetector(cfg, buffer_size_in_seconds=max_s + 10)
        self.keep = int((max_s + 3) * rate)
        self.reset()

    def reset(self) -> None:
        self.vad.reset()
        self.pending = self.np.zeros(0, dtype=self.np.float32)
        self.audio = self.np.zeros(0, dtype=self.np.float32)
        self.base = 0  # the stream position of self.audio[0]

    @property
    def in_speech(self) -> bool:
        return bool(self.vad.is_speech_detected())

    def feed(self, block) -> list:
        np = self.np
        block = np.asarray(block, dtype=np.float32)
        self.audio = np.concatenate([self.audio, block])
        if len(self.audio) > self.keep:
            cut = len(self.audio) - self.keep
            self.audio, self.base = self.audio[cut:], self.base + cut
        self.pending = np.concatenate([self.pending, block])
        out = []
        while len(self.pending) >= self.win:
            self.vad.accept_waveform(self.pending[:self.win])
            self.pending = self.pending[self.win:]
            while not self.vad.empty():
                start, n = self.vad.front.start, len(self.vad.front.samples)
                samples = self.vad.front.samples
                self.vad.pop()
                lead, pad = int(LEAD_S * self.rate), int(PAD_S * self.rate)
                a, b = max(start - lead, self.base), min(start + n + pad, self.base + len(self.audio))
                out.append(self.audio[a - self.base:b - self.base].copy() if b > a else np.asarray(samples))
        return out


# ── the engines: speech to text, the reader, the voice ──────────────────────────────────────────

class SherpaRecognizer:
    """Speech to text on this machine (Parakeet, or Whisper), for one utterance at a time: (text, language)."""

    def __init__(self, home: Path | None = None) -> None:
        self.engine = ma.engine_for("auto", home)
        self.engine.recognizer()  # loaded now, so the first utterance is not slow

    def __call__(self, samples, rate: int = RATE) -> tuple[str, str]:
        import numpy as np
        rec = self.engine.recognizer()
        stream = rec.create_stream()
        stream.accept_waveform(rate, np.asarray(samples, dtype=np.float32))
        rec.decode_stream(stream)
        text = (stream.result.text or "").strip()
        lang = (getattr(stream.result, "lang", "") or "").strip("<|>")
        return text, lang


class Voice:
    """Answers read aloud with a local Piper voice in the person's language (none installed for it: silent), and a
    short tone when neuroflow is called. Playback never blocks listening; `stop` cuts it off (the person spoke)."""

    def __init__(self, home: Path | None = None, enabled: bool = True) -> None:
        self.home, self.enabled = home, enabled
        self.speaker = ma.Speaker(home)
        self.until = 0.0
        self.text = ""
        self.lock = threading.Lock()
        self.turn = 0  # each say() and stop() starts a new turn: a sentence of an older one is never played

    def preload(self, lang: str | None = None) -> None:
        """Loads the voice now (a second or more), in the background, so the first answer is not the slow one."""
        name = ma.voice_for(lang, self.home) or next((v["voice"] for v in ma.voices(self.home)), None)
        if name:
            threading.Thread(target=lambda: self._load(name), name="nf-live-voice", daemon=True).start()

    def _load(self, name: str) -> None:
        try:
            self.speaker.engine(name)
        except Exception:  # noqa: BLE001 — no engine or no voice: answers stay on screen
            pass

    @property
    def speaking(self) -> bool:
        return time.monotonic() < self.until

    def _play(self, samples, rate: int) -> None:
        import sounddevice as sd
        sd.play(samples, rate)
        self.until = time.monotonic() + len(samples) / rate

    def say(self, text: str, lang: str | None) -> bool:
        """Reads the text aloud sentence by sentence: the first one plays as soon as it is made, and each next one is
        made while the one before plays, so the answer starts in a fraction of the time the whole text takes."""
        if not self.enabled or not text.strip():
            return False
        name = ma.voice_for(lang, self.home)
        if name is None:
            return False
        import numpy as np
        sentences = [x for x in re.split(r"(?<=[.!?…])\s+", " ".join(text.split())) if x.strip()]
        with self.lock:
            self.turn += 1
            turn = self.turn
            self.text = text
            pcm, rate = ma.read_wav(self.speaker.say(sentences[0], name))
            self._play(np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0, rate)

        def rest() -> None:
            for sentence in sentences[1:]:
                try:
                    pcm, rate = ma.read_wav(self.speaker.say(sentence, name))
                except Exception:  # noqa: BLE001 — the rest stays on screen
                    return
                while time.monotonic() < self.until - 0.02:
                    if self.turn != turn:
                        return
                    time.sleep(0.02)
                with self.lock:
                    if self.turn != turn:
                        return
                    self._play(np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0, rate)
        if len(sentences) > 1:
            threading.Thread(target=rest, name="nf-live-say", daemon=True).start()
        return True

    def tone(self) -> None:
        """Two short rising notes: neuroflow heard its name and listens (no words, so no language)."""
        if not self.enabled:
            return
        import numpy as np
        rate = 22050
        parts = []
        for freq in (660.0, 880.0):
            t = np.arange(int(0.09 * rate)) / rate
            env = np.minimum(1.0, np.minimum(t, t[::-1]) / 0.01)
            parts.append(0.18 * np.sin(2 * np.pi * freq * t) * env)
        with self.lock:
            self.text = ""
            self._play(np.concatenate(parts).astype(np.float32), rate)

    def stop(self) -> None:
        self.turn += 1  # the sentences still to come are dropped too
        if self.until and time.monotonic() < self.until:
            try:
                import sounddevice as sd
                sd.stop()
            except Exception:  # noqa: BLE001 — nothing playing, or no device left
                pass
        self.until = 0.0


def make_reader(model: str = "haiku"):
    # every utterance is read alone: earlier ones in the model's context made it drop a request said again
    session = ml.ClaudeSession(ml.claude_argv(model, system=ml.PROMPT_SYSTEM), restart_every=ml.FRESH)
    session.warm()  # the process boots now, while nothing is said yet
    return ml.PromptReader(session), session


# ── the listener ────────────────────────────────────────────────────────────────────────────────

class Listener:
    """One per machine. Blocks of audio come in (`feed`), utterances go to a worker (speech to text, the name, the
    reader, the session's inbox), and every TICK_S `tick` reads the sessions, the mode, the stop and the answers, and
    writes the state for the band. The engines come in from outside, so tests run it with stubs."""

    def __init__(self, home: Path | None, mode: str, recognizer, reader, voice, segmenter, clock=time.monotonic,
                 pid: int | None = None, device: str | None = None) -> None:
        if mode not in MODES:
            raise UsageError(f"mode is one of {', '.join(MODES)}")
        self.home, self.mode = home, mode
        self.wake = ml.settings(home)["wake"]  # name | context: whether the name is needed
        self.recognize, self.reader, self.voice, self.segmenter = recognizer, reader, voice, segmenter
        self.clock = clock
        self.pid = pid or os.getpid()
        self.device = device
        self.started = iso_now()
        self.state = "listening"
        self.level = -120.0
        self.sound_at = clock()  # when the microphone last gave any sound
        self.speech_started = 0.0  # when the VAD last began hearing speech
        self.piece_at = 0.0  # when the last piece ended
        self.was_speech = False
        self.lost_at: float | None = None  # since when no session is in front
        self.said = ""
        self.sent = ""
        self.target: dict | None = None
        self.sessions: list[dict] = []
        self.follow_until = 0.0
        self.recent: list[str] = []
        self.waiting: dict[str, dict] = {}  # prompt id → {lang, session}: its answer is read aloud
        self.voice_ended = 0.0
        self.ended: str | None = None
        self.last_alive = clock()
        # a long prompt said with pauses arrives in pieces: while the person speaks on, a piece is held here and the
        # next one joins it, so the whole request is read and sent once
        self.held: dict | None = None
        # name mode: the last short piece heard without the name ("never of love"), which may be the name misheard,
        # said apart from the request that follows
        self.short: dict | None = None
        self.work: queue.Queue = queue.Queue()
        self.busy = False
        self.lock = threading.Lock()

    def snapshot(self) -> dict:
        """The state the band shows."""
        t = self.target
        return {"pid": self.pid, "mode": self.mode, "state": self.state, "level": self.level,
                "target": {"session": t["session"], "folder": t["folder"]} if t else None,
                "said": self.said[-160:], "sent": self.sent[-160:], "follow": self.clock() < self.follow_until,
                "device": self.device, "mic": "silent" if self.mic_silent else "ok",
                "speak": "on" if self.voice.enabled else "off", "wake": self.wake, "started": self.started,
                "updated": iso_now(), "at": now_ms()}

    @property
    def mic_silent(self) -> bool:
        """The microphone has given only digital silence for a while: muted, or blocked by the system's privacy
        setting (both give zeros, not an error). Said on the band, so nobody talks to a deaf listener."""
        return not self.paused and self.clock() - self.sound_at > SILENT_AFTER_S

    @property
    def paused(self) -> bool:
        return self.target is None

    def set_state(self, state: str) -> None:
        with self.lock:
            self.state = state

    def tick(self) -> None:
        """The control loop's step: stop, mode, sessions, answers to read aloud, and the state file."""
        folder = live_dir(self.home)
        if (folder / "stop").exists():
            self.ended = "stopped"
            return
        control = read_json(folder / "control.json")
        if isinstance(control, dict) and control.get("mode") in MODES and control["mode"] != self.mode:
            self.mode = control["mode"]
            self.follow_until = 0.0
        # the voice switch (config.json `speak`) and the name (`wake`), at once: /neuroflow:live --voice / --wake,
        # the app's Settings, or said aloud
        config = read_config(self.home)
        self.wake = config["wake"]
        speak = config["speak"] == "on"
        if speak != self.voice.enabled:
            self.voice.enabled = speak
            if not speak:
                self.voice.stop()
        self.sessions = read_sessions(self.home, previous=self.sessions)
        before = self.target
        found = pick_target(self.sessions, self.mode)
        if found is None and before is not None:
            # gone for a moment (a window switch, a presence being written): words in progress are kept until it has
            # been gone for TARGET_LOST_S
            self.lost_at = self.lost_at if self.lost_at is not None else self.clock()
            if self.clock() - self.lost_at < TARGET_LOST_S:
                found = before
        else:
            self.lost_at = None
        self.target = found
        if any(s["alive"] for s in self.sessions):
            self.last_alive = self.clock()
        elif self.clock() - self.last_alive > IDLE_EXIT_S:
            self.ended = "no Claude Code session is open"
            return
        if self.target is None:
            if before is not None:
                self.segmenter.reset()
                self.follow_until = 0.0
            if self.state not in ("reading", "speaking"):
                self.set_state("paused")
        elif self.state == "paused":
            self.set_state("listening")
        for reply in take_replies(self.home):
            ask = self.waiting.pop(reply["id"], None)
            if ask is not None and reply.get("reason") in (None, "answer"):
                self.work.put(("reply", reply["text"], ask.get("lang")))
        held = self.held
        if held is not None and not held["flushing"] and not self.continuing() and self.clock() - max(held["at"], self.speech_started) > JOIN_WAIT_S:
            held["flushing"] = True  # nothing more came: the held piece is read on its own
            self.work.put(("flush", None, None))
        if self.voice.speaking:
            self.set_state("speaking")
        elif self.state == "speaking":
            self.voice_ended = self.clock()
            self.follow_until = self.clock() + FOLLOW_S
            self.set_state("listening" if self.target else "paused")
        write_json(folder / "listen.json", self.snapshot())

    def feed(self, block) -> None:
        """One block from the microphone: its level, and any utterance it ends goes to the worker."""
        self.level = level_dbfs(block)
        if self.level > SILENT_DBFS:
            self.sound_at = self.clock()
        if self.paused:
            return
        cut = False
        for utterance in self.segmenter.feed(block):
            self.piece_at = self.clock()
            # a piece of the longest length was cut while the person spoke: they are still speaking
            cut = len(utterance) >= 0.95 * MAX_UTTERANCE_S * RATE
            self.work.put(("utterance", utterance, self.target))  # where it was heard, should that session blink
        speech = bool(getattr(self.segmenter, "in_speech", False))
        if speech and (not self.was_speech or cut):
            self.speech_started = self.clock()
        self.was_speech = speech
        if self.state == "listening" and getattr(self.segmenter, "in_speech", False):
            self.set_state("hearing")
        elif self.state == "hearing" and not getattr(self.segmenter, "in_speech", False):
            self.set_state("listening")

    def continuing(self) -> bool:
        """Whether the person speaks on: words begun after the last piece ended (the VAD still reports speech during
        the silence that ends a piece, so that does not count), or a piece already waiting to be read."""
        if getattr(self.segmenter, "in_speech", False) and self.speech_started >= self.piece_at:
            return True
        with self.work.mutex:
            return any(item is not None and item[0] == "utterance" for item in self.work.queue)

    def hold(self, text: str, named: bool, follow: bool) -> dict:
        self.held = {"text": text, "named": named, "follow": follow, "at": self.clock(), "flushing": False}
        self.said = text
        self.set_state("hearing")
        return {"intent": "held", "said": text}

    def context(self, target: dict | None) -> dict:
        sessions = [{k: s[k] for k in ("n", "folder", "focused", "default")} for s in numbered(self.sessions, target)]
        return {"sessions": sessions, "recent": self.recent[-RECENT:], "commands": commands(),
                "today": date.today().isoformat()}

    def handle(self, utterance, heard_for: dict | None = None) -> dict | None:
        """One utterance, start to end: what it said, whether it was for neuroflow, and what was sent. Returns what
        happened (tests read it), or None when nothing did. `None` reads the piece held so far on its own."""
        held, self.held = self.held, None
        if utterance is None:
            if held is None:
                return None
            text, lang, began, now, speaking = "", None, held["at"], self.clock(), False
        else:
            text, lang = self.recognize(utterance)
            text = (text or "").strip()
            now = self.clock()
            began = now - len(utterance) / RATE - PAUSE_S  # when the person started saying it
            speaking = self.voice.speaking
            if text and (speaking or now - self.voice_ended < ECHO_AFTER_S) and self.voice.text and is_echo(text, self.voice.text):
                text = ""
        if held is not None:
            # the rest of a request said with a pause: one prompt, as it was meant
            text = f"{held['text']} {text}".strip()
        if not text:
            return None
        named = ml.wake_match(text) or (held is not None and held["named"])
        context = self.wake == "context"
        if speaking and (named or not context or len(ml.fold(text).split()) >= 3):
            self.voice.stop()  # the person speaks over the voice: it stops at once (a short "mhm" does not, in context)
            self.voice_ended = now
        elif speaking:
            return None  # a backchannel over the voice: neither for neuroflow nor a stop
        follow = began < self.follow_until or (held is not None and held["follow"])
        maybe = False
        if not named and not follow and not context:
            short, self.short = self.short, None
            if short is not None and 0 <= began - short["at"] <= CALL_GAP_S:
                # a few words, a pause, then this: perhaps the name said apart and misheard; the reader judges both
                text, maybe = f"{short['text']} {text}", True
            else:
                if utterance is not None and len(ml.fold(text).split()) <= CALL_WORDS:
                    self.short = {"text": text, "at": now}
                return None  # not for neuroflow: never shown, never sent
        # the session in front now; else the one the words were heard for (its presence may blink while a mod
        # rewrites it, or while the machine is busy): a request heard is never dropped for that
        target = pick_target(self.sessions, self.mode) or self.target or heard_for
        if target is None:
            return None
        if utterance is not None and self.continuing():
            return self.hold(text, named, follow)  # the person speaks on: read it whole when they stop
        self.said = text
        if named and name_alone(text):
            self.follow_until = self.clock() + FOLLOW_S
            self.voice.tone()
            self.set_state("listening")
            return {"intent": "summon", "said": text}
        self.set_state("reading")
        how = "follow" if follow else "wake" if named else "maybe" if maybe else "context"
        read = self.reader.read(text, how, self.context(target))
        intent = read.get("intent")
        result = {"intent": intent, "said": text}
        if read.get("error"):
            result["error"] = read["error"]
            # never what was said: only that the reader failed, so a request that did nothing is explained
            log(self.home, f"reader: {str(read['error'])[:200]}")
        if intent in ("prompt", "none") and self.continuing():
            return self.hold(text, named, follow)  # more came while it was read: read the whole request once
        if intent == "prompt":
            to = read.get("to")
            listed = numbered(self.sessions, target)
            chosen = next((s for s in listed if s["n"] == to), None) if to else None
            if chosen is not None and not chosen["default"] and not says_folder(ml.fold(text).split(), chosen["folder"]):
                chosen = None  # the reader chose by the topic, but the words name no other session: the default
            if chosen is None or chosen["default"]:
                # the reader named no session, or the default, yet the words begin with another one's folder
                chosen = named_first(text, read["prompt"], listed) or chosen
            session = chosen["session"] if chosen else target["session"]
            item = send(self.home, session, "prompt", read["prompt"], read.get("lang"))
            self.waiting[item["id"]] = {"lang": read.get("lang") or lang or None, "session": session}
            self.recent = (self.recent + [read["prompt"]])[-RECENT:]
            self.sent = read["prompt"]
            # what is said right after needs no name: the rest of the request, or a correction of it
            self.follow_until = self.clock() + FOLLOW_S
            result.update(prompt=read["prompt"], session=session, id=item["id"])
        elif intent == "stop":
            self.voice.stop()
            # the session still answering a spoken prompt is the one to stop; else the one the words go to
            answering = [ask["session"] for ask in self.waiting.values()]
            stopped = answering[-1] if answering else target["session"]
            send(self.home, stopped, "stop")
            self.follow_until = 0.0
            result["session"] = stopped
        elif intent == "summon":
            self.follow_until = self.clock() + FOLLOW_S
            self.voice.tone()
        elif intent == "mode" and read.get("mode") in MODES:
            self.mode = read["mode"]
            write_config(self.home, mode=self.mode)
            write_json(live_dir(self.home) / "control.json", {"mode": self.mode, "at": now_ms()})
            self.voice.tone()
            result["mode"] = self.mode
        elif intent == "voice" and read.get("speak") in ("on", "off"):
            write_config(self.home, speak=read["speak"])
            self.voice.enabled = read["speak"] == "on"
            if not self.voice.enabled:
                self.voice.stop()
            self.follow_until = 0.0
            result["speak"] = read["speak"]
        elif intent == "off":
            self.ended = "turned off by voice"
        else:
            result["intent"] = "none"
        self.set_state("listening" if self.target else "paused")
        return result

    def speak_reply(self, text: str, lang: str | None) -> None:
        spoken = ma.first_sentences(ma.speakable(text), 2, 300)
        if spoken and self.voice.say(spoken, lang):
            self.set_state("speaking")
        else:
            self.follow_until = self.clock() + FOLLOW_S  # nothing read aloud: a follow-up still needs no name

    def worker(self) -> None:
        while True:
            item = self.work.get()
            if item is None:
                return
            kind, payload, lang = item
            self.busy = True
            try:
                if kind == "utterance":
                    self.handle(payload, lang)  # the third slot of an utterance is the target it was heard for
                elif kind == "flush":
                    if self.held is not None and self.held["flushing"]:
                        self.handle(None)
                else:
                    self.speak_reply(payload, lang)
            except Exception as exc:  # noqa: BLE001 — one bad utterance never ends the listener
                log(self.home, f"{kind}: {type(exc).__name__}: {exc}")
                self.set_state("listening" if self.target else "paused")
            finally:
                self.busy = False

    def drain(self, timeout: float = 30.0) -> None:
        """Waits until every queued utterance was handled (the end of a WAV in tests and runs)."""
        deadline = time.monotonic() + timeout
        while (not self.work.empty() or self.busy) and time.monotonic() < deadline:
            time.sleep(0.05)


def log(home: Path | None, line: str) -> None:
    try:
        path = live_dir(home) / "listen.log"
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("ab") as f:
            f.write(f"{iso_now()} {line[:400]}\n".encode("utf-8"))
    except OSError:
        pass


# ── sound in ────────────────────────────────────────────────────────────────────────────────────

def resample(samples, rate_in: int, rate_out: int = RATE):
    import numpy as np
    if rate_in == rate_out or len(samples) == 0:
        return np.asarray(samples, dtype=np.float32)
    n = int(round(len(samples) * rate_out / rate_in))
    return np.interp(np.linspace(0, len(samples) - 1, n), np.arange(len(samples)), samples).astype(np.float32)


class Mic:
    """The microphone through PortAudio (sounddevice), on every system: 16 kHz where the device gives it, else its
    own rate converted here. Opened only while the listener listens: in focus mode with no Claude terminal in front
    it is closed, so the system shows no microphone in use."""

    def __init__(self, device=None) -> None:
        self.device = device
        self.stream = None
        self.rate = RATE

    def open(self) -> None:
        if self.stream is not None:
            return
        import sounddevice as sd
        try:
            self.stream = sd.InputStream(samplerate=RATE, channels=1, dtype="float32", blocksize=BLOCK,
                                         device=self.device)
            self.rate = RATE
        except Exception:  # noqa: BLE001 — the device does not take 16 kHz: its own rate, converted
            info = sd.query_devices(self.device, "input")
            self.rate = int(info["default_samplerate"])
            self.stream = sd.InputStream(samplerate=self.rate, channels=1, dtype="float32",
                                         blocksize=self.rate // 10, device=self.device)
        self.stream.start()

    def read(self):
        data, _ = self.stream.read(self.rate // 10)
        return resample(data[:, 0], self.rate)

    def close(self) -> None:
        stream, self.stream = self.stream, None
        if stream is not None:
            try:
                stream.stop()
                stream.close()
            except Exception:  # noqa: BLE001
                pass


def wav_blocks(path: Path, tail_s: float = 2.5):
    """A WAV as the microphone would give it (tests and checks): 100 ms blocks, then silence for the last pause."""
    import array
    pcm, rate = ma.read_wav(path.read_bytes())
    samples = array.array("h")
    samples.frombytes(pcm)
    floats = [x / 32768.0 for x in samples]
    if rate != RATE:
        floats = list(resample(floats, rate))
    floats += [0.0] * int(tail_s * RATE)
    for i in range(0, len(floats), BLOCK):
        yield floats[i:i + BLOCK]


def clear_exchange(home: Path | None = None) -> None:
    """Every inbox item, answer and session presence: they belong to one run of the listener, so a prompt left from
    an earlier run is never submitted later, and nothing of what was said stays behind."""
    folder = live_dir(home)
    for sub in ("inbox", "replies", "sessions"):
        root = folder / sub
        if not root.is_dir():
            continue
        for path in sorted(root.rglob("*"), reverse=True):
            try:
                path.unlink() if path.is_file() else path.rmdir()
            except OSError:
                pass


def run(home: Path | None = None, mode: str | None = None, wav: Path | None = None, seconds: float | None = None,
        realtime: bool = False, listener: Listener | None = None) -> dict:
    """The listener in the foreground until stop, off by voice, no session for IDLE_EXIT_S, or `seconds`."""
    folder = live_dir(home)
    folder.mkdir(parents=True, exist_ok=True)
    config = read_config(home)
    mode = mode or config["mode"]
    (folder / "stop").unlink(missing_ok=True)
    (folder / "control.json").unlink(missing_ok=True)
    clear_exchange(home)
    session = None
    mic = None
    if listener is None:
        have = ma.installed_models(home)
        vad = ma.models_dir(home) / ma.CATALOG["vad"]["check"]
        segmenter = VadSegmenter(vad) if have["vad"] else EnergySegmenter()
        reader, session = make_reader(ml.settings(home)["reader"])
        mic = None if wav else Mic(config["device"])
        listener = Listener(home, mode, SherpaRecognizer(home), reader, Voice(home, config["speak"] == "on"),
                            segmenter, device=str(config["device"]) if config["device"] is not None else None)
    if isinstance(listener.voice, Voice) and listener.voice.enabled:
        listener.voice.preload()  # the voice loads while nothing is said yet
    worker = threading.Thread(target=listener.worker, name="nf-live-worker", daemon=True)
    worker.start()
    t0 = time.monotonic()
    blocks = wav_blocks(wav) if wav else None
    next_tick = 0.0
    try:
        while listener.ended is None:
            now = time.monotonic()
            if now >= next_tick:
                listener.tick()
                next_tick = now + TICK_S
                if listener.ended is not None:
                    break
            if seconds is not None and now - t0 >= seconds:
                listener.ended = "time"
                break
            if blocks is not None:
                block = next(blocks, None)
                if block is None:
                    listener.drain()
                    listener.ended = "end of the recording"
                    break
                listener.feed(block)
                if realtime:
                    time.sleep(BLOCK / RATE)
                continue
            if listener.paused:
                mic.close()
                time.sleep(TICK_S)
                continue
            mic.open()
            listener.feed(mic.read())
    except KeyboardInterrupt:
        listener.ended = "interrupted"
    finally:
        if mic is not None:
            mic.close()
        listener.work.put(None)
        worker.join(5)
        if session is not None:
            session.close()
        listener.voice.stop()
        (folder / "listen.json").unlink(missing_ok=True)
        (folder / "stop").unlink(missing_ok=True)
        clear_exchange(home)
        write_json(folder / "ended.json", {"at": now_ms(), "why": listener.ended})
    return {"ended": listener.ended, "seconds": round(time.monotonic() - t0, 1)}


# ── check, start, stop, status ──────────────────────────────────────────────────────────────────

def microphones() -> list[dict]:
    """The microphones of the system's default sound interface (each one once: the other interfaces list the same
    devices again), the system's default first."""
    import sounddevice as sd
    try:
        default = int(sd.default.device[0])
    except (TypeError, ValueError, IndexError):
        default = -1
    if default < 0:
        try:
            default = int(sd.query_devices(kind="input")["index"])
        except Exception:  # noqa: BLE001 — no input device at all
            default = -1
    devices = sd.query_devices()
    api = devices[default]["hostapi"] if 0 <= default < len(devices) else None
    out = []
    for i, d in enumerate(devices):
        if d.get("max_input_channels", 0) > 0 and (api is None or d["hostapi"] == api):
            out.append({"index": i, "name": str(d["name"])[:DEVICE_MAX], "default": i == default,
                        "rate": int(d.get("default_samplerate") or 0)})
    return sorted(out, key=lambda m: not m["default"])


def check(home: Path | None = None) -> dict:
    """What live in the terminal needs on this machine, with the exact command for each missing part: the speech
    engine and its models (meeting_audio.py check), the microphone recorder and a microphone, the claude command (the
    reader), and a voice to answer aloud (optional)."""
    base = ma.check(home)
    pip = f"{sys.executable} -m pip install"
    missing = list(base["missing"])
    optional = [o for o in base["optional"] if "terminal recorder" not in o["what"] and "device's sound" not in o["what"]
                and not o["what"].startswith(("model segmentation", "model speaker", "model wake", "model whisper"))]
    mic = {"ok": False, "device": None, "error": None}
    if importlib.util.find_spec("sounddevice") is None:
        how = f"{pip} sounddevice"
        if sys.platform.startswith("linux"):
            how += " (and the PortAudio library, e.g. libportaudio2)"
        missing.append({"what": "the microphone recorder (sounddevice)", "how": how, "mb": 1})
    else:
        try:
            mics = microphones()
            chosen = next((m for m in mics if m["default"]), mics[0] if mics else None)
            mic = {"ok": chosen is not None, "device": chosen["name"] if chosen else None, "error": None}
            if chosen is None:
                missing.append({"what": "a microphone", "how": "connect or switch on a microphone"})
        except Exception as exc:  # noqa: BLE001 — PortAudio missing (Linux) or no audio system
            mic["error"] = str(exc)[:200]
            how = "install the PortAudio library (e.g. libportaudio2)" if "PortAudio" in str(exc) else str(exc)[:200]
            missing.append({"what": "the microphone recorder (PortAudio)", "how": how})
    claude = shutil.which("claude")
    if claude is None:
        missing.append({"what": "the claude command (reads what you say)",
                        "how": "install Claude Code so `claude` is on the PATH"})
    voices = ma.voices(home)
    if not voices:
        optional.append({"what": "a voice to answer aloud in your language",
                         "how": "meeting_audio.py models --get voice:<name> --yes (e.g. voice:en_US-lessac-medium-int8)",
                         "mb": ma.VOICE_MB})
    advice = base.get("advice") or ""
    if sys.platform == "darwin":
        advice = "; ".join(x for x in (advice, "macOS asks once whether your terminal may use the microphone") if x)
    return {"ready": not missing, "python": sys.executable, "machine": base["machine"], "engine": base["engine"],
            "microphone": mic, "voices": [v["voice"] for v in voices], "claude": claude, "missing": missing,
            "optional": optional, "advice": advice}


def pid_alive(pid) -> bool:
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        return False
    if os.name == "nt":
        import ctypes
        kernel = ctypes.windll.kernel32
        handle = kernel.OpenProcess(0x1000, False, pid)
        if not handle:
            return False
        try:
            code = ctypes.c_ulong()
            return bool(kernel.GetExitCodeProcess(handle, ctypes.byref(code))) and code.value == 259
        finally:
            kernel.CloseHandle(handle)
    try:
        done, _ = os.waitpid(pid, os.WNOHANG)
        if done == pid:
            return False
    except (ChildProcessError, OSError):
        pass
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def status(home: Path | None = None) -> dict:
    folder = live_dir(home)
    state = read_json(folder / "listen.json")
    config = read_config(home)
    running = isinstance(state, dict) and pid_alive(state.get("pid")) and now_ms() - _ms(state.get("at")) <= 10_000
    out = {"running": bool(running), "mode": state.get("mode") if running else config["mode"], "config": config}
    if running:
        out.update(pid=state["pid"], state=state.get("state"), target=state.get("target"), started=state.get("started"))
    else:
        ended = read_json(folder / "ended.json")
        if isinstance(ended, dict):
            out["ended"] = ended
    return out


def interpreter(home: Path | None = None) -> str:
    """The Python the listener runs in: this machine's setting, else the one running this."""
    configured = read_config(home)["python"]
    return configured if configured and Path(configured).exists() else sys.executable


def child_env(python: str) -> dict:
    """The environment for another Python: without the variables that tie a process to this one's install (a
    launcher such as uv's sets PYTHONHOME, which breaks a virtual environment of another build or architecture)."""
    env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    if Path(python).resolve() != Path(sys.executable).resolve():
        for name in ("PYTHONHOME", "PYTHONPATH", "PYTHONEXECUTABLE", "__PYVENV_LAUNCHER__"):
            env.pop(name, None)
    return env


def devices_in(python: str) -> list[dict]:
    """The microphones, as the Python live runs in sees them (its own sounddevice)."""
    if Path(python).resolve() == Path(sys.executable).resolve():
        return microphones()
    proc = subprocess.run([python, str(Path(__file__)), "--json", "devices"], capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=60, env=child_env(python))
    try:
        return json.loads(proc.stdout)["microphones"]
    except (ValueError, KeyError, TypeError):
        raise Finding("the microphones could not be listed", {"log": (proc.stderr or proc.stdout)[-400:]}) from None


def check_in(python: str, home: Path | None) -> dict:
    """check, run in another Python (this machine's setting) when it is not the one running this."""
    if Path(python).resolve() == Path(sys.executable).resolve():
        return check(home)
    argv = [python, str(Path(__file__)), "--json", "check"] + (["--home", str(home)] if home else [])
    env = child_env(python)
    proc = subprocess.run(argv, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60, env=env)
    try:
        return json.loads(proc.stdout)
    except ValueError:
        return {"ready": False, "python": python, "missing": [{"what": f"a working Python at {python}",
                                                               "how": (proc.stderr or "").strip()[-200:]}]}


def spawn(python: str, mode: str, home: Path | None) -> None:
    folder = live_dir(home)
    folder.mkdir(parents=True, exist_ok=True)
    argv = [python, str(Path(__file__)), "run", "--mode", mode] + (["--home", str(home)] if home else [])
    logf = open(folder / "listen.log", "ab")  # noqa: SIM115 — handed to the child
    kwargs: dict = {"stdin": subprocess.DEVNULL, "stdout": logf, "stderr": logf, "close_fds": True,
                    "cwd": str(folder), "env": child_env(python)}
    if os.name == "nt":
        # a hidden console of its own (as the app's server): no window, and it outlives the session that started it
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
    else:
        kwargs["start_new_session"] = True
    try:
        subprocess.Popen(argv, **kwargs)
    finally:
        logf.close()


def start(home: Path | None = None, mode: str | None = None, wait: float = START_WAIT_S) -> dict:
    """Starts the listener in the background, or switches the mode of the one that runs. Raises Finding with the
    missing parts when this machine cannot run it yet."""
    if mode is not None and mode not in MODES:
        raise UsageError(f"mode is one of {', '.join(MODES)}")
    current = status(home)
    if current["running"]:
        if mode and mode != current["mode"]:
            set_mode(home, mode)
            return {**status(home), "mode": mode, "started": False, "switched": True}
        return {**current, "started": False}
    mode = mode or read_config(home)["mode"]
    python = interpreter(home)
    ready = check_in(python, home)
    if not ready.get("ready"):
        raise Finding("live cannot run on this machine yet", {"missing": ready.get("missing") or [], "python": python})
    (live_dir(home) / "ended.json").unlink(missing_ok=True)
    spawn(python, mode, home)
    deadline = time.monotonic() + wait
    while time.monotonic() < deadline:
        now = status(home)
        if now["running"]:
            return {**now, "started": True}
        ended = read_json(live_dir(home) / "ended.json")
        if isinstance(ended, dict):
            raise Finding(f"the listener stopped at once: {ended.get('why')} (see {live_dir(home) / 'listen.log'})")
        time.sleep(0.2)
    raise Finding(f"the listener did not start within {wait:.0f} s (see {live_dir(home) / 'listen.log'})")


def set_voice(home: Path | None, speak: str) -> dict:
    """Answers read aloud (on) or only shown in the session (off): this machine's setting, taken by a running listener
    at its next tick."""
    if speak not in ("on", "off"):
        raise UsageError("voice is on or off")
    write_config(home, speak=speak)
    return {**status(home), "speak": speak}


def set_wake(home: Path | None, wake: str) -> dict:
    """The name needed (name) or not (context): this machine's setting, shared with meetings and the app, taken by a
    running listener at its next tick."""
    if wake not in ("name", "context"):
        raise UsageError("wake is name or context")
    write_config(home, wake=wake)
    return {**status(home), "wake": wake, "changed": "wake"}


def set_mode(home: Path | None, mode: str) -> dict:
    if mode not in MODES:
        raise UsageError(f"mode is one of {', '.join(MODES)}")
    write_config(home, mode=mode)
    write_json(live_dir(home) / "control.json", {"mode": mode, "at": now_ms()})
    return status(home)


def stop(home: Path | None = None) -> dict:
    current = status(home)
    if not current["running"]:
        raise Finding("the listener is not running")
    folder = live_dir(home)
    (folder / "stop").write_bytes(iso_now().encode("ascii") + b"\n")
    deadline = time.monotonic() + STOP_WAIT_S
    while time.monotonic() < deadline and pid_alive(current["pid"]):
        time.sleep(0.1)
    if pid_alive(current["pid"]):
        try:
            if os.name == "nt":
                subprocess.run(["taskkill", "/PID", str(current["pid"]), "/T", "/F"], capture_output=True)
            else:
                import signal
                os.kill(current["pid"], signal.SIGTERM)
        except OSError:
            pass
        (folder / "listen.json").unlink(missing_ok=True)
        write_json(folder / "ended.json", {"at": now_ms(), "why": "stopped"})
    (folder / "stop").unlink(missing_ok=True)
    return {"stopped": True, "pid": current["pid"]}


def setup(home: Path | None = None, python: str | None = None, device=None, speak: str | None = None,
          mode: str | None = None, wake: str | None = None) -> dict:
    changes = {}
    if python is not None:
        if python and not Path(python).exists():
            raise UsageError(f"no Python at {python}")
        changes["python"] = python or None
    if device is not None:
        changes["device"] = None if device == "" else int(device) if str(device).isdigit() else device
    if speak is not None:
        if speak not in ("on", "off"):
            raise UsageError("speak is on or off")
        changes["speak"] = speak
    if wake is not None:
        if wake not in ("name", "context"):
            raise UsageError("wake is name or context")
        changes["wake"] = wake
    if mode is not None:
        if mode not in MODES:
            raise UsageError(f"mode is one of {', '.join(MODES)}")
        changes["mode"] = mode
    config = write_config(home, **changes)
    return {"config": config, "path": str(live_dir(home) / "config.json")}


# ── this machine, set up in one step ────────────────────────────────────────────────────────────
#
# Live needs a Python with the speech engine (sherpa-onnx, numpy) and the microphone recorder (sounddevice), the
# models, and a voice to answer in. `install` finds what is missing here and, with --yes, puts it in place. A Python
# that has the packages already is kept. Otherwise neuroflow makes an environment of its own
# (~/.neuroflow/app/live/env) from the best Python on this machine — its own architecture first, since an x64 Python
# emulated on an ARM64 machine transcribes about five times slower — so the person's own Python is never changed.
# The setting is this machine's (config.json): /notes --record and the app use the same Python (meeting_audio.py).

PACKAGES = {"sherpa_onnx": f"sherpa-onnx=={ma.SHERPA_VERSION}", "numpy": "numpy", "sounddevice": "sounddevice"}
PY_PREFERRED = ((3, 12), (3, 11), (3, 13), (3, 10))  # sherpa-onnx's wheels cover these on every platform
PACKAGES_MB = 60
ENV_MB = 20
PROBE = (
    "import importlib.util, json, platform, sys, sysconfig\n"
    "tag = sysconfig.get_platform()\n"
    "arch = tag.rsplit('-', 1)[-1] if tag.startswith(('win-', 'linux-')) or (tag.startswith('macosx-')\n"
    "    and not tag.endswith(('universal2', 'intel', 'fat', 'fat3', 'universal'))) else platform.machine()\n"
    "def state(name):\n"
    "    if importlib.util.find_spec(name) is None:\n"
    "        return False\n"
    "    try:\n"
    "        __import__(name)\n"
    "        return True\n"
    "    except Exception as exc:\n"
    "        return str(exc)[:200] or type(exc).__name__\n"
    "print(json.dumps({'exe': sys.executable, 'arch': arch, 'version': list(sys.version_info[:2]),\n"
    "    'ensurepip': importlib.util.find_spec('ensurepip') is not None,\n"
    f"    'packages': {{name: state(name) for name in {list(PACKAGES)!r}}}}}))\n"
)
PORTAUDIO_HOW = ("the system's package manager: sudo apt install libportaudio2 (Debian, Ubuntu), "
                 "sudo dnf install portaudio (Fedora), sudo pacman -S portaudio (Arch)")


def arch_of(name: str) -> str:
    low = (name or "").lower()
    if low in ("arm64", "aarch64", "armv8", "armv8l", "arm64e"):
        return "arm64"
    return "x64" if low in ("amd64", "x86_64", "x64") else low


def host_arch() -> str:
    """This machine's own architecture, also when the Python running this is emulated (x64 on ARM64 Windows, Rosetta
    on an Apple silicon Mac)."""
    import platform
    if ma.machine()["arm_host"]:
        return "arm64"
    if sys.platform == "darwin":
        try:
            out = subprocess.run(["sysctl", "-n", "hw.optional.arm64"], capture_output=True, text=True, timeout=5)
            if out.stdout.strip() == "1":
                return "arm64"
        except (OSError, subprocess.SubprocessError):
            pass
    return arch_of(platform.machine())


def env_python(home: Path | None = None) -> Path:
    env = live_dir(home) / "env"
    return env / "Scripts" / "python.exe" if os.name == "nt" else env / "bin" / "python"


def probe(python: str) -> dict | None:
    """What a Python is: its architecture, its version, whether it can make an environment, and which of the packages
    it has (True; False when missing; the error when one is there but does not load — a missing system library)."""
    try:
        proc = subprocess.run([python, "-c", PROBE], capture_output=True, text=True, encoding="utf-8",
                              errors="replace", timeout=90, env=child_env(python))
        data = json.loads(proc.stdout.strip().splitlines()[-1])
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return None
    if not isinstance(data, dict) or not isinstance(data.get("version"), list):
        return None
    data["arch"] = arch_of(str(data.get("arch", "")))
    data["version"] = tuple(data["version"][:2])
    data["python"] = str(python)
    return data


def python_candidates(home: Path | None = None) -> list[str]:
    """Every Python this machine has where it is usually kept: this machine's setting, neuroflow's environment, the
    one running this, the Windows launcher's list, uv's, Homebrew's and the PATH's."""
    found: list[str] = []

    def add(path) -> None:
        if path and Path(path).exists() and str(path) not in found:
            found.append(str(path))

    configured = read_config(home)["python"]
    add(configured)
    add(env_python(home))
    add(sys.executable)
    if os.name == "nt":
        try:
            out = subprocess.run(["py", "-0p"], capture_output=True, text=True, timeout=15).stdout
        except (OSError, subprocess.SubprocessError):
            out = ""
        for line in out.splitlines():
            match = re.match(r"^\s*-\S+\s+(?:\*\s+)?(.+?\.exe)\s*$", line, re.IGNORECASE)
            if match:
                add(match.group(1))
        for var, sub in (("APPDATA", ("uv", "python")), ("LOCALAPPDATA", ("Programs", "Python"))):
            if os.environ.get(var):
                root = Path(os.environ[var]).joinpath(*sub)
                if root.is_dir():
                    for exe in sorted(root.glob("*/python.exe")):
                        add(exe)
    else:
        for name in ("python3.12", "python3.11", "python3.13", "python3.10", "python3", "python"):
            add(shutil.which(name))
        uv = Path.home() / ".local" / "share" / "uv" / "python"
        if uv.is_dir():
            for exe in sorted(uv.glob("*/bin/python3")):
                add(exe)
        for exe in ("/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"):
            add(exe)
    return found


def _complete(info: dict) -> bool:
    return info["version"] >= (3, 10) and all(info["packages"].get(name) is True for name in PACKAGES)


def _version_rank(info: dict) -> int:
    return PY_PREFERRED.index(info["version"]) if info["version"] in PY_PREFERRED else len(PY_PREFERRED)


def choose_python(infos: list[dict], native: str, env: str) -> tuple[dict | None, dict | None]:
    """(the Python live runs in, the Python an environment is made from — None when none is made). A complete Python
    of this machine's architecture first, then neuroflow's environment, then a new environment from the best Python
    of this architecture; a complete Python of another architecture only when none of this one can make one."""
    usable = [info for info in infos if info["version"] >= (3, 10)]
    for info in usable:
        if info["arch"] == native and _complete(info):
            return info, None
    mine = next((info for info in usable if info["python"] == env), None)
    if mine is not None and (mine["arch"] == native or not any(i["arch"] == native for i in usable)):
        return mine, None
    makers = sorted((i for i in usable if i["ensurepip"] and i["version"] in PY_PREFERRED),
                    key=lambda i: (i["arch"] != native, _version_rank(i)))
    if makers and makers[0]["arch"] == native:
        return None, makers[0]
    complete = next((info for info in usable if _complete(info)), None)
    if complete is not None:
        return complete, None
    return None, (makers[0] if makers else None)


def install(home: Path | None = None, yes: bool = False, voice: str | None = None,
            candidates: list[str] | None = None) -> dict:
    """What this machine still needs for live, as a plan (and exit 1), or — with yes — put in place, then checked.
    Never installs into the person's own Python, never runs sudo: a system library is named for the person."""
    native = host_arch()
    env = str(env_python(home))
    infos = [info for info in (probe(path) for path in (candidates or python_candidates(home))) if info]
    target, base = choose_python(infos, native, env)
    if target is None and base is None:
        raise Finding("no Python 3.10 to 3.13 on this machine can make an environment for live", {
            "manual": [{"what": "Python 3.12", "how": "python.org/downloads (Windows, macOS), or the system's "
                        "package manager with its venv module (sudo apt install python3.12-venv)"}]})
    plan: list[dict] = []
    if base is not None:
        plan.append({"step": "env", "what": f"neuroflow's own Python environment, {live_dir(home) / 'env'} "
                     f"(Python {'.'.join(map(str, base['version']))}, {base['arch']}, from {base['python']})",
                     "mb": ENV_MB})
    have = target["packages"] if target else {}
    lacking = [name for name in PACKAGES if have.get(name) is not True and not isinstance(have.get(name), str)]
    if lacking:
        plan.append({"step": "packages", "what": "the speech engine and the microphone recorder ("
                     + ", ".join(PACKAGES[name] for name in lacking) + ")", "mb": PACKAGES_MB})
    models = ma.installed_models(home)
    for name, spec in ma.CATALOG.items():
        if spec["required"] and not models.get(name):
            plan.append({"step": "model", "name": name, "what": f"model {name}: {spec['for']}", "mb": spec["mb"]})
    if voice:
        ma.model_spec(f"voice:{voice}")  # a bad name is a usage error, before anything is downloaded
        if voice not in [v.get("voice") for v in ma.voices(home)]:
            plan.append({"step": "voice", "name": voice, "what": f"the voice {voice}", "mb": ma.VOICE_MB})
    result = {"native": native, "python": (target or {}).get("python") or env, "plan": plan,
              "mb": round(sum(item.get("mb", 0) for item in plan)), "manual": []}
    if not yes:
        if not plan and target is not None:
            write_config(home, python=target["python"])
            result.update(ready=True, check=check_in(target["python"], home))
            result["ready"] = bool(result["check"].get("ready"))
        else:
            result["ready"] = False
        return result
    done = []
    if base is not None:
        proc = subprocess.run([base["python"], "-m", "venv", str(live_dir(home) / "env")], capture_output=True,
                              text=True, encoding="utf-8", errors="replace", timeout=600, env=child_env(base["python"]))
        if proc.returncode != 0 or not Path(env).exists():
            raise Finding("the environment could not be made", {"log": (proc.stderr or proc.stdout)[-800:]})
        done.append("env")
    python = env if base is not None else target["python"]
    if base is not None or lacking:
        names = list(PACKAGES.values()) if base is not None else [PACKAGES[name] for name in lacking]
        argv = [python, "-m", "pip", "install", "--disable-pip-version-check", "--no-input", *names]
        proc = subprocess.run(argv, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=3600,
                              env=child_env(python))
        if proc.returncode != 0:
            raise Finding("pip could not install the packages", {"log": (proc.stderr or proc.stdout)[-800:],
                                                                   "python": python})
        done.append("packages")
    for item in plan:
        if item["step"] in ("model", "voice"):
            ma.get_model(item["name"] if item["step"] == "model" else f"voice:{item['name']}", True, home)
            done.append(f"{item['step']}:{item['name']}")
    write_config(home, python=python)
    after = probe(python) or {"packages": {}}
    sound = after["packages"].get("sounddevice")
    if isinstance(sound, str):
        result["manual"].append({"what": f"the PortAudio library, for the microphone ({sound})",
                                 "how": PORTAUDIO_HOW if sys.platform.startswith("linux") else "reinstall sounddevice"})
    result.update(python=python, done=done, check=check_in(python, home))
    result["ready"] = bool(result["check"].get("ready")) and not result["manual"]
    return result


# ── command line ────────────────────────────────────────────────────────────────────────────────

def summary(result: dict) -> str:
    if "plan" in result:
        if result.get("ready"):
            return f"ready: live runs in {result['python']}" + (f" (installed: {', '.join(result['done'])})"
                                                                if result.get("done") else "")
        lines = [f"live on this machine ({result['native']}) needs, about {result['mb']} MB:"]
        lines += [f"  - {item['what']}" for item in result["plan"]]
        lines += [f"  - by hand: {item['what']} — {item['how']}" for item in result.get("manual") or []]
        if result["plan"]:
            lines.append("install --yes puts it in place")
        return "\n".join(lines)
    if "missing" in result and not result.get("ready", True):
        lines = [f"live needs on this machine ({result.get('python')}):"]
        lines += [f"  - {m['what']}: {m.get('how', '')}" for m in result["missing"]]
        return "\n".join(lines)
    if result.get("ready") is True:
        mic = (result.get("microphone") or {}).get("device") or "the default microphone"
        voices = ", ".join(result.get("voices") or []) or "none (answers are not read aloud)"
        return f"ready: {result.get('engine')} on {result.get('python')}, microphone {mic}, voices {voices}"
    if result.get("changed") == "wake":
        return ("no name needed: neuroflow takes what is plainly meant for it" if result["wake"] == "context"
                else "the name needed: say neuroflow first") \
            + (", taken by the running listener" if result.get("running") else ", from the next start")
    if "speak" in result:
        return ("voice off: answers only on screen" if result["speak"] == "off" else "voice on: answers read aloud") \
            + (", taken by the running listener" if result.get("running") else ", from the next start")
    if "running" in result:
        if not result["running"]:
            return f"not running (mode {result['mode']})"
        target = result.get("target") or {}
        where = f"into {target.get('folder')}" if target else "paused: no Claude terminal in front"
        return f"listening, {result['mode']} mode, {where}"
    return json.dumps(result, ensure_ascii=False)


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):  # a console that cannot show a character never ends the script
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")
    p = argparse.ArgumentParser(prog="live_listen.py", description="neuroflow live in the terminal: the listener")
    p.add_argument("--json", action="store_true")
    p.add_argument("--home", help=argparse.SUPPRESS)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--json", action="store_true", default=argparse.SUPPRESS)
    common.add_argument("--home", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("check", parents=[common], help="what live needs on this machine")
    s = sub.add_parser("start", parents=[common], help="start the listener in the background")
    s.add_argument("--mode", choices=MODES)
    m = sub.add_parser("mode", parents=[common], help="switch the mode (and keep it as this machine's default)")
    m.add_argument("mode", choices=MODES)
    vo = sub.add_parser("voice", parents=[common], help="answers read aloud (on) or only on screen (off)")
    vo.add_argument("speak", choices=("on", "off"))
    wk = sub.add_parser("wake", parents=[common], help="the name needed (name) or not (context)")
    wk.add_argument("wake", choices=("name", "context"))
    sub.add_parser("stop", parents=[common], help="stop the listener")
    sub.add_parser("status", parents=[common], help="whether it runs, and where the words go")
    sub.add_parser("devices", parents=[common], help="the microphones on this machine")
    su = sub.add_parser("setup", parents=[common], help="this machine's settings")
    su.add_argument("--python")
    su.add_argument("--device")
    su.add_argument("--speak", choices=("on", "off"))
    su.add_argument("--wake", choices=("name", "context"))
    su.add_argument("--mode", choices=MODES)
    ins = sub.add_parser("install", parents=[common], help="what this machine needs for live; --yes puts it in place")
    ins.add_argument("--yes", action="store_true", help="install: neuroflow's own environment, the packages, the models")
    ins.add_argument("--voice", help="a Piper voice to answer in, e.g. en_US-lessac-medium-int8")
    ins.add_argument("--python", action="append", help="consider only this Python (repeatable)")
    r = sub.add_parser("run", parents=[common], help="the listener in the foreground")
    r.add_argument("--mode", choices=MODES)
    r.add_argument("--wav", help="listen to a WAV instead of the microphone")
    r.add_argument("--seconds", type=float)
    r.add_argument("--realtime", action="store_true", help="play the WAV at its own pace")
    try:
        args = p.parse_args(argv)
    except SystemExit as exc:
        return 2 if exc.code else 0
    home = Path(args.home) if args.home else None
    code = 0
    try:
        if args.cmd == "check":
            result = check_in(interpreter(home), home)
            code = 0 if result.get("ready") else 1
        elif args.cmd == "start":
            result = start(home, args.mode)
        elif args.cmd == "mode":
            result = set_mode(home, args.mode)
        elif args.cmd == "voice":
            result = set_voice(home, args.speak)
        elif args.cmd == "wake":
            result = set_wake(home, args.wake)
        elif args.cmd == "stop":
            result = stop(home)
        elif args.cmd == "status":
            result = status(home)
            code = 0 if result["running"] else 1
        elif args.cmd == "devices":
            result = {"microphones": devices_in(interpreter(home))}
        elif args.cmd == "setup":
            result = setup(home, args.python, args.device, args.speak, args.mode, args.wake)
        elif args.cmd == "install":
            result = install(home, args.yes, args.voice, args.python)
            code = 0 if result["ready"] else 1
        else:
            result = run(home, args.mode, Path(args.wav) if args.wav else None, args.seconds, args.realtime)
    except UsageError as exc:
        print(json.dumps({"error": str(exc)}) if args.json else f"live_listen: {exc}", file=sys.stderr)
        return 2
    except Finding as exc:
        if args.json:
            print(json.dumps({"finding": str(exc), **exc.data}))
        else:
            print("live_listen: " + (summary({"ready": False, **exc.data}) if exc.data.get("missing") else str(exc)))
        return 1
    except (ma.Finding, ml.Finding) as exc:
        print(json.dumps({"finding": str(exc)}) if args.json else f"live_listen: {exc}")
        return 1
    except ImportError as exc:  # sounddevice or the engine missing in this Python: what --setup installs
        finding = f"{exc.name or exc} is not installed in this Python — /neuroflow:live --setup installs it"
        print(json.dumps({"finding": finding}) if args.json else f"live_listen: {finding}")
        return 1
    except (OSError, subprocess.SubprocessError) as exc:
        print(json.dumps({"error": str(exc)}) if args.json else f"live_listen: {exc}", file=sys.stderr)
        return 2
    print(json.dumps(result, indent=1) if args.json else summary(result))
    return code


if __name__ == "__main__":
    sys.exit(main())
