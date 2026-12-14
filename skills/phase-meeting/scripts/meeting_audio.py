#!/usr/bin/env python3
"""neuroflow live: audio for notes and meetings — what is installed, the models, a recording session's chunks,
speech-to-text, the terminal recorder and retention. `/notes --record`, `/meeting --record`, `/setup`, `/doctor`
and the app all run this one file.

The audio never leaves the machine: a session lives in `~/.neuroflow/app/audio/{session}/` —

    session.json        kind (notes | meeting), level, meeting, title, created, closed, sources, consent, engine
    chunks/{source}/NNNNNN.wav   16 kHz mono PCM chunks, cut at pauses, written atomically
    chunks.jsonl        one line per chunk: n, source, start, end (seconds from the session's start), rms, file
    segments.jsonl      one line per transcribed utterance: chunk, source, start, end, text, lang, speaker
    speakers.jsonl      who spoke: one label per utterance, written by meeting_voices.py (a meeting recording)
    state.json          the chunks already transcribed (a crash never transcribes one twice or skips one)
    stop                written by `stop`: the running recorder ends after the last words

and `~/.neuroflow/app/audio/live.json` is the recording in progress (session, elapsed, levels, the last line), written
every half second by `record` and removed at its end, so the neuroflow mod can show it above the prompt.

Models live in `~/.neuroflow/app/models/` and are downloaded only with `models --get NAME --yes`, which the prose
asks for first (exact file and size). The speech engines need `sherpa-onnx` (and numpy); everything else here is
stdlib, so `check` always answers.

Subcommands:

    check                         Python, the machine, sherpa-onnx, the capture backends, the models; the engine to use
    models [--get NAME --yes]     the model catalog with sizes and what is installed; --get downloads one
    new --kind notes|meeting [--level L] [--meeting STEM] [--title T]
                                  a new session; prints its id
    add --session ID --source mic|device --start SECONDS WAV
                                  a chunk into the session (the app's server calls add_chunk() directly)
    transcribe --session ID [--engine auto|parakeet|whisper|stub]
                                  every chunk not yet transcribed, in order; idempotent
    record --session ID [--source mic|device|both] [--seconds N] [--transcribe]
                                  the terminal recorder: chunks cut at pauses, until --seconds, `stop` or Ctrl+C;
                                  --transcribe prints each line as it is heard (`[m:ss] source  text`)
    stop --session ID             asks a running `record` to stop (it finishes the last words first)
    transcript --session ID [--format md|json] [--by-person]
                                  the session's transcript
    close --session ID            stamps `closed`; purge counts its days from here
    purge [--days N] [--dry-run]  deletes the audio of sessions closed more than N days ago (default: the person's
                                  meeting_audio_keep_days, else 7)

Exit codes: 0 = done (check: everything for live is there); 1 = a finding (check: something is missing, with how to
install it; a session or model that is not there); 2 = usage or runtime error. Every subcommand takes --json.
"""

from __future__ import annotations

import argparse
import io
import json
import math
import os
import platform
import re
import shutil
import struct
import sys
import sysconfig
import tarfile
import threading
import time
import urllib.request
import wave
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

RATE = 16000
CHUNK_MIN_S = 1.5  # a chunk ends at the first pause after this much: short chunks keep live responsive
CHUNK_MAX_S = 20.0  # and never runs longer (the app's JSON body stays under 1 MiB)
PAUSE_S = 0.3  # a pause this long ends a chunk (0.2 s already splits sentences; 0.5 s let chunks run to 17 s)
# No fixed silence level: a laptop microphone's speech can sit only a few dB above any fixed threshold. The chunker
# follows the noise floor instead (it drops at once to a quieter frame, rises slowly) and calls a frame speech when
# it is VOICE_MARGIN_DB above the floor.
FLOOR_START_DBFS = -60.0
FLOOR_RISE_DB_PER_S = 0.5
VOICE_MARGIN_DB = 8.0
DIGITAL_SILENCE_DBFS = -90.0
# Utterances inside a chunk (silero VAD): short ones transcribe better, and 0.3 s of padding keeps word onsets.
UTTERANCE_PAUSE_S = 0.25
UTTERANCE_MAX_S = 8.0
UTTERANCE_PAD_S = 0.3
SHERPA_VERSION = "1.13.8"  # runs every engine live uses (speech-to-text, VAD, spotter, voices, TTS); 2.0 lost Piper's text front end
KEEP_DAYS = 7
SOURCES = ("mic", "device")
KINDS = ("notes", "meeting", "lecture")
ID_RE = re.compile(r"^[0-9]{8}-[0-9]{6}-[a-z]+(?:-[a-z0-9-]{1,60})?$")
RELEASES = "https://github.com/k2-fsa/sherpa-onnx/releases/download"

# The model catalog: what each model is for, where it comes from and how large it is (MB, the download). A model is
# installed when its `check` path exists under the models folder.
CATALOG = {
    "vad": {"for": "speech and pauses (cuts utterances)", "url": f"{RELEASES}/asr-models/silero_vad.onnx",
            "mb": 0.6, "check": "silero_vad.onnx", "required": True},
    "parakeet": {"for": "speech-to-text, 25 European languages, fast on a CPU",
                 "url": f"{RELEASES}/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2", "mb": 487,
                 "check": "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/tokens.txt", "required": True},
    "whisper": {"for": "speech-to-text, about 99 languages, slower; detects the language",
                "url": f"{RELEASES}/asr-models/sherpa-onnx-whisper-turbo.tar.bz2", "mb": 563,
                "check": "sherpa-onnx-whisper-turbo", "required": False},
    "segmentation": {"for": "who spoke when (diarization)",
                     "url": f"{RELEASES}/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2",
                     "mb": 6.9, "check": "sherpa-onnx-pyannote-segmentation-3-0/model.onnx", "required": False},
    "speaker": {"for": "voice embeddings (naming voices, opt-in voice profiles)",
                "url": f"{RELEASES}/speaker-recongition-models/3dspeaker_speech_eres2net_sv_en_voxceleb_16k.onnx",
                "mb": 26.4, "check": "3dspeaker_speech_eres2net_sv_en_voxceleb_16k.onnx", "required": False},
    "wake": {"for": "the wake word \"neuroflow\" (keyword spotting)",
             "url": f"{RELEASES}/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2", "mb": 17,
             "check": "sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01", "required": False},
}


class UsageError(Exception):
    """Bad input: exit 2."""


class Finding(Exception):
    """Something the person should know (missing session, model, dependency): exit 1."""


# ── places ──────────────────────────────────────────────────────────────────────────────────────

def neuroflow_home(home: Path | None = None) -> Path:
    return (home or Path.home()) / ".neuroflow"


def speech_python(home: Path | None = None) -> str | None:
    """This machine's Python for speech, when it is another than the one running this: the one /neuroflow:live
    --setup installed the engine into (~/.neuroflow/app/live/config.json, live_listen.py install). None otherwise."""
    try:
        configured = json.loads((neuroflow_home(home) / "app" / "live" / "config.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    python = configured.get("python") if isinstance(configured, dict) else None
    if not isinstance(python, str) or not python or not Path(python).is_file():
        return None
    try:
        same = Path(python).resolve() == Path(sys.executable).resolve()
    except OSError:
        return None
    return None if same else python


def speech_env(python: str) -> dict:
    """The environment for another Python: without what ties a process to this one's install (a launcher such as
    uv's sets PYTHONHOME)."""
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", HANDOVER: "1"}
    for name in ("PYTHONHOME", "PYTHONPATH", "PYTHONEXECUTABLE", "__PYVENV_LAUNCHER__"):
        env.pop(name, None)
    return env


HANDOVER = "NEUROFLOW_SPEECH_HANDOVER"


def handover(argv: list[str]) -> int | None:
    """Run as a script in a Python without the speech engine, on a machine whose engine lives in its own Python: that
    Python runs this command instead (once: never handed on again). None when this Python goes on itself."""
    if os.environ.get(HANDOVER) or _has("sherpa_onnx"):
        return None
    home = None
    if "--home" in argv and argv.index("--home") + 1 < len(argv):
        home = Path(argv[argv.index("--home") + 1])
    python = speech_python(home)
    if python is None:
        return None
    import subprocess
    return subprocess.run([python, str(Path(__file__).resolve()), *argv], env=speech_env(python)).returncode


def models_dir(home: Path | None = None) -> Path:
    return neuroflow_home(home) / "app" / "models"


def audio_dir(home: Path | None = None) -> Path:
    return neuroflow_home(home) / "app" / "audio"


def session_dir(session: str, home: Path | None = None) -> Path:
    if not ID_RE.match(session or ""):
        raise UsageError(f"not a session id: {session!r}")
    path = audio_dir(home) / session
    if not path.is_dir():
        raise Finding(f"no session {session} on this machine")
    return path


def now_utc() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def iso(dt: datetime) -> str:
    return dt.isoformat().replace("+00:00", "Z")


def read_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


REPLACE_TRIES = 25  # 25 × 20 ms: how long a replace waits for a reader that holds the file


def replace_file(tmp: Path, path: Path, tries: int = REPLACE_TRIES) -> None:
    """os.replace, tried again while another process holds the target open (Windows refuses the replace for that
    moment with PermissionError; elsewhere it never does). The last refusal is raised."""
    for attempt in range(tries):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == tries - 1:
                raise
            time.sleep(0.02)


def write_json(path: Path, data, best_effort: bool = False) -> bool:
    """Atomic: a crash leaves the old file or the new one, never half of either. On Windows a file another process
    holds open for reading (the mod's band and panes, the app) cannot be replaced for that moment: the replace is
    tried again for half a second. A `best_effort` write — a status file written again every tick (live.json) — then
    gives up and returns False, so a reader never ends a recording (#304); any other write raises."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    try:
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
        replace_file(tmp, path)
        return True
    except OSError:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        if best_effort:
            return False
        raise


def append_jsonl(path: Path, row: dict) -> None:
    """One line, flushed to disk. A line a crash cut off (no newline at the end) is ended first, so the new line
    never runs into it."""
    path.parent.mkdir(parents=True, exist_ok=True)
    cut = False
    try:
        with path.open("rb") as f:
            f.seek(0, os.SEEK_END)
            if f.tell():
                f.seek(-1, os.SEEK_END)
                cut = f.read(1) != b"\n"
    except OSError:
        pass
    with path.open("a", encoding="utf-8", newline="\n") as out:
        out.write(("\n" if cut else "") + json.dumps(row, ensure_ascii=False) + "\n")
        out.flush()
        os.fsync(out.fileno())


_JSONL: dict[str, tuple] = {}  # path → (inode, mtime_ns, size, offset read to, the bytes before it, rows)
_JSONL_LOCK = threading.Lock()
_JSONL_MAX = 256


def _parse_lines(data: bytes) -> list[dict]:
    rows = []
    for line in data.decode("utf-8", errors="replace").splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict):
            rows.append(row)
    return rows


def read_jsonl(path: Path) -> list[dict]:
    """Every whole line; a line cut by a crash is skipped. Read once: these files only grow (append_jsonl), so a file
    read before is read on from where the last read ended — a meeting's tick, its labels and its state stay as quick
    in the second hour as in the first. A file that shrank, was replaced or changed before that point is read whole
    again. Each call gets its own copies of the rows."""
    key = str(path)
    try:
        st = path.stat()
    except OSError:
        with _JSONL_LOCK:
            _JSONL.pop(key, None)
        return []
    with _JSONL_LOCK:
        hit = _JSONL.get(key)
    if hit and hit[:3] == (st.st_ino, st.st_mtime_ns, st.st_size):
        return [dict(r) for r in hit[5]]
    start, rows, sig = 0, [], b""
    if hit and hit[0] == st.st_ino and st.st_size >= hit[3]:
        start, rows, sig = hit[3], hit[5], hit[4]
    try:
        with open(path, "rb") as fh:
            if start:
                fh.seek(start - len(sig))
                if fh.read(len(sig)) != sig:  # rewritten in place: read it whole
                    fh.seek(0)
                    start, rows = 0, []
            data = fh.read()
    except OSError:
        return []
    end = data.rfind(b"\n") + 1
    whole, rest = data[:end], data[end:]
    rows = rows + _parse_lines(whole)
    offset = start + len(whole)
    with _JSONL_LOCK:
        if len(_JSONL) >= _JSONL_MAX:
            _JSONL.pop(next(iter(_JSONL)))
        before = (data if start == 0 else sig + data)[:end + (len(sig) if start else 0)]
        _JSONL[key] = (st.st_ino, st.st_mtime_ns, st.st_size, offset, before[-32:], rows)
    out = [dict(r) for r in rows]
    if rest.strip():  # a last line without its newline yet: counted when whole, never kept half
        out += _parse_lines(rest)
    return out


def user_keep_days(home: Path | None = None) -> int:
    """`meeting_audio_keep_days` from ~/.neuroflow/user.yaml (a plain `key: value` line), else 7."""
    try:
        text = (neuroflow_home(home) / "user.yaml").read_text(encoding="utf-8")
    except OSError:
        return KEEP_DAYS
    m = re.search(r"^meeting_audio_keep_days:\s*(\d{1,4})\s*$", text, re.M)
    return int(m.group(1)) if m else KEEP_DAYS


# ── check ───────────────────────────────────────────────────────────────────────────────────────

def _has(module: str) -> bool:
    import importlib.util
    return importlib.util.find_spec(module) is not None


def python_arch() -> str:
    """The architecture the running Python was built for: AMD64, ARM64, x86_64, arm64, aarch64, …"""
    tag = sysconfig.get_platform()
    if tag in ("win-amd64", "win-arm64"):
        return tag[4:].upper()
    if tag == "win32":
        return "x86"
    if tag.startswith("macosx-") and not tag.endswith(("universal2", "intel", "fat", "fat3", "universal")):
        return tag.rsplit("-", 1)[-1]
    return platform.machine() or ""


def machine() -> dict:
    """The machine and the Python running this: an x64 Python on an ARM64 Windows machine runs emulated. The
    Python's own architecture comes from its build (sysconfig): on Windows, platform.machine() of Python 3.12 and later
    names the machine's, also in an emulated Python."""
    py_arch = python_arch()
    host = os.environ.get("PROCESSOR_ARCHITEW6432") or os.environ.get("PROCESSOR_ARCHITECTURE") or py_arch
    ident = os.environ.get("PROCESSOR_IDENTIFIER", "")
    arm_host = "ARM" in ident.upper() or host.upper() in ("ARM64", "AARCH64")
    bits = struct.calcsize("P") * 8
    emulated = sys.platform == "win32" and arm_host and py_arch.upper() in ("AMD64", "X86_64")
    return {"system": platform.system(), "python": platform.python_version(), "python_arch": py_arch,
            "arm_host": arm_host, "emulated": emulated, "bits": bits, "cpus": os.cpu_count() or 1}


def capture_backends(m: dict, has=None) -> dict:
    """Which terminal recorders can work here, on Windows, Linux and macOS. The microphone goes through PortAudio
    (sounddevice) everywhere, or soundcard. The device's sound needs a loopback: WASAPI on Windows and the
    PulseAudio/PipeWire monitor on Linux (both through soundcard, which crashes in a native Windows ARM64 Python);
    macOS has none built in. Where the terminal cannot record it, the app can (a shared tab), and `note` says how."""
    has = has or _has
    soundcard, sounddevice = has("soundcard"), has("sounddevice")
    system = m["system"]
    native_arm_win = system == "Windows" and m["arm_host"] and not m["emulated"]
    mic = sounddevice or (soundcard and not native_arm_win)
    device = soundcard and not native_arm_win and system in ("Windows", "Linux")
    pip = f"{sys.executable} -m pip install"
    if system == "Darwin":
        note = ("macOS has no built-in loopback: record the call's sound in the app (share the call's tab), or "
                "through a virtual audio device you install yourself")
    elif native_arm_win:
        note = ("the device's sound records in the app (share the call's tab or screen) on this machine, or from an "
                "x64 Python with soundcard")
    elif not soundcard:
        note = f"the device's sound needs soundcard: {pip} soundcard"
    else:
        note = ""
    how_mic = "" if mic else f"{pip} sounddevice" + (" (and the PortAudio library, e.g. libportaudio2)"
                                                    if system == "Linux" else "")
    return {"soundcard": soundcard, "sounddevice": sounddevice, "mic": bool(mic), "device": bool(device),
            "ffmpeg": shutil.which("ffmpeg") is not None, "note": note, "how_mic": how_mic}


def sherpa_version() -> str | None:
    try:
        from importlib.metadata import PackageNotFoundError, version
    except ImportError:  # pragma: no cover
        return None
    try:
        return version("sherpa-onnx")
    except PackageNotFoundError:
        return None


def installed_models(home: Path | None = None) -> dict:
    root = models_dir(home)
    return {name: (root / spec["check"]).exists() for name, spec in CATALOG.items()}


def check(home: Path | None = None) -> dict:
    """What live needs on this machine. `missing` blocks live (exit 1); `optional` only widens it (the terminal
    recorder, the other engines, voices); each item carries the exact command and its size."""
    m = machine()
    deps = {"sherpa_onnx": _has("sherpa_onnx"), "numpy": _has("numpy")}
    version = sherpa_version() if deps["sherpa_onnx"] else None
    models = installed_models(home)
    capture = capture_backends(m)
    pip = f"{sys.executable} -m pip install"
    missing, optional, advice = [], [], []
    if sys.version_info < (3, 10):
        missing.append({"what": "Python 3.10 or later", "how": "install a newer Python"})
    if not (deps["sherpa_onnx"] and deps["numpy"]):
        missing.append({"what": "the speech engine (sherpa-onnx, numpy)", "how": f"{pip} sherpa-onnx=={SHERPA_VERSION} numpy",
                        "mb": 30})
    elif version and version != SHERPA_VERSION:
        advice.append(f"sherpa-onnx {version} is installed; live is tested with {SHERPA_VERSION} "
                      f"({pip} sherpa-onnx=={SHERPA_VERSION})")
    for name, spec in CATALOG.items():
        item = {"what": f"model {name}: {spec['for']}", "how": f"meeting_audio.py models --get {name} --yes",
                "mb": spec["mb"]}
        if not models[name]:
            (missing if spec["required"] else optional).append(item)
    if not capture["mic"]:
        optional.append({"what": "the terminal recorder for the microphone (the app records without it)",
                         "how": capture["how_mic"], "mb": 1})
    if not capture["device"] and capture["note"]:
        optional.append({"what": "the device's sound from the terminal", "how": capture["note"]})
    if m["emulated"]:
        advice.append("an x64 Python runs emulated on this ARM64 machine; a native ARM64 Python transcribes about "
                      "five times faster")
    engine = "parakeet" if models["parakeet"] else "whisper" if models["whisper"] else None
    return {"ready": not missing, "machine": m, "dependencies": deps, "sherpa_onnx": version, "models": models,
            "capture": capture, "engine": engine, "missing": missing, "optional": optional,
            "models_dir": str(models_dir(home)), "audio_dir": str(audio_dir(home)), "advice": "; ".join(advice)}


# ── models ──────────────────────────────────────────────────────────────────────────────────────

def catalog(home: Path | None = None) -> list[dict]:
    have = installed_models(home)
    return [{"name": n, "for": s["for"], "mb": s["mb"], "required": s["required"], "installed": have[n], "url": s["url"]}
            for n, s in CATALOG.items()]


VOICE_RE = re.compile(r"^[a-z]{2,3}_[A-Z]{2}-[A-Za-z0-9_]{1,40}-(?:x_low|low|medium|high)(?:-int8)?$")
VOICE_MB = 64  # a Piper voice, roughly


def model_spec(name: str) -> dict:
    """A catalog model, or `voice:{name}` — a Piper voice from the sherpa-onnx TTS releases (`en_US-lessac-medium`,
    `de_DE-thorsten-medium`, …; the list: https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models)."""
    if name in CATALOG:
        return CATALOG[name]
    if name.startswith("voice:") and VOICE_RE.match(name[6:]):
        folder = f"vits-piper-{name[6:]}"
        return {"for": "a voice to speak in", "url": f"{RELEASES}/tts-models/{folder}.tar.bz2", "mb": VOICE_MB,
                "check": f"{folder}/tokens.txt", "required": False}
    raise UsageError(f"no model {name!r}: one of {', '.join(CATALOG)}, or voice:{{lang_REGION-name-quality}}")


def get_model(name: str, yes: bool, home: Path | None = None, opener=urllib.request.urlopen) -> dict:
    """Download one model into the models folder (a .tar.bz2 is unpacked and removed). Only with --yes: the prose
    names the file and its size first and asks."""
    spec = model_spec(name)
    root = models_dir(home)
    if (root / spec["check"]).exists():
        return {"model": name, "action": "present", "path": str(root / spec["check"])}
    if not yes:
        raise Finding(f"downloading {name} ({spec['mb']} MB from {spec['url']}) needs --yes, after the person agreed")
    root.mkdir(parents=True, exist_ok=True)
    fname = spec["url"].rsplit("/", 1)[1]
    part = root / (fname + ".part")
    with opener(spec["url"], timeout=60) as resp, part.open("wb") as out:
        shutil.copyfileobj(resp, out, length=1 << 20)
    if fname.endswith(".tar.bz2"):
        with tarfile.open(part, "r:bz2") as tar:
            for member in tar.getmembers():
                target = (root / member.name).resolve()
                if not str(target).startswith(str(root.resolve())) or member.issym() or member.islnk():
                    raise UsageError(f"unsafe path in the archive: {member.name}")
            tar.extractall(root)
        part.unlink()
    else:
        os.replace(part, root / fname)
    return {"model": name, "action": "downloaded", "path": str(root / spec["check"])}


# ── sessions and chunks ─────────────────────────────────────────────────────────────────────────

def slug(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")
    return s[:60].strip("-")


def new_session(kind: str, level: str | None = None, meeting: str | None = None, title: str | None = None,
                home: Path | None = None, now: datetime | None = None) -> dict:
    if kind not in KINDS:
        raise UsageError(f"kind is one of {', '.join(KINDS)}")
    when = now or now_utc()
    base = f"{when.strftime('%Y%m%d-%H%M%S')}-{kind}"
    tail = slug(meeting or title or "")
    sid = f"{base}-{tail}" if tail else base
    path = audio_dir(home) / sid
    n = 2
    while path.exists():
        sid = f"{base}-{tail}-{n}" if tail else f"{base}-{n}"
        path = audio_dir(home) / sid
        n += 1
    info = {"id": sid, "kind": kind, "level": level, "meeting": meeting, "title": title, "created": iso(when),
            "closed": None, "sources": [], "consent": [], "engine": None, "v": 1}
    write_json(path / "session.json", info)
    return info


READ_TRIES = 10  # 10 × 20 ms: how long a read waits out another thread's replace of the same file


def load_session(session: str, home: Path | None = None) -> tuple[Path, dict]:
    """The session's folder and its session.json. Windows refuses to open a file for the moment another thread or
    process replaces it (PermissionError): the read is tried again for a little while before the session counts as
    unreadable, so a window asking about a recording never gets an error while it is being written."""
    path = session_dir(session, home)
    info = None
    for _ in range(READ_TRIES):
        info = read_json(path / "session.json", None)
        if isinstance(info, dict) or not path.is_dir():  # no such session: nothing to wait for
            break
        time.sleep(0.02)
    if not isinstance(info, dict):
        raise Finding(f"session {session} has no readable session.json")
    return path, info


def pcm16(samples) -> bytes:
    """Float samples in [-1, 1] (a list or a numpy array) as little-endian 16-bit PCM."""
    out = bytearray()
    for x in samples:
        v = max(-1.0, min(1.0, float(x)))
        out += struct.pack("<h", int(round(v * 32767)))
    return bytes(out)


def wav_bytes(pcm: bytes, rate: int = RATE) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    return buf.getvalue()


def read_wav(data: bytes) -> tuple[bytes, int]:
    """The PCM frames and the rate of a 16-bit mono WAV; anything else is a usage error."""
    try:
        with wave.open(io.BytesIO(data), "rb") as w:
            if w.getsampwidth() != 2 or w.getnchannels() != 1:
                raise UsageError("a chunk is a 16-bit mono WAV")
            return w.readframes(w.getnframes()), w.getframerate()
    except (wave.Error, EOFError) as exc:
        raise UsageError(f"not a WAV: {exc}") from exc


def rms_dbfs(pcm: bytes) -> float:
    n = len(pcm) // 2
    if not n:
        return -120.0
    total = 0
    for (v,) in struct.iter_unpack("<h", pcm[: n * 2]):
        total += v * v
    rms = math.sqrt(total / n) / 32768
    return round(20 * math.log10(rms), 1) if rms > 0 else -120.0


def add_chunk(session: str, source: str, start: float, wav: bytes, home: Path | None = None) -> dict:
    """One chunk into the session: the WAV written atomically, then its line in chunks.jsonl. A chunk whose WAV is
    there without its line (a crash between the two) is indexed by the next add or transcribe (repair_index)."""
    if source not in SOURCES:
        raise UsageError(f"source is one of {', '.join(SOURCES)}")
    if not isinstance(start, (int, float)) or start < 0 or start > 24 * 3600:
        raise UsageError("start is seconds from the session's start")
    path, info = load_session(session, home)
    if info.get("closed"):
        raise Finding(f"session {session} is closed")
    pcm, rate = read_wav(wav)
    if rate != RATE:
        raise UsageError(f"a chunk is {RATE} Hz")
    repair_index(path)
    rows = read_jsonl(path / "chunks.jsonl")
    n = max((r.get("n", 0) for r in rows), default=0) + 1
    rel = f"chunks/{source}/{n:06d}.wav"
    target = path / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f".{target.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_bytes(wav)
    replace_file(tmp, target)
    row = {"n": n, "source": source, "start": round(float(start), 3), "end": round(float(start) + len(pcm) / 2 / RATE, 3),
           "rms": rms_dbfs(pcm), "file": rel}
    append_jsonl(path / "chunks.jsonl", row)
    if source not in info["sources"]:
        info["sources"].append(source)
        write_json(path / "session.json", info)
    return row


def repair_index(path: Path) -> list[dict]:
    """Index WAVs that a crash left without a line (their start is unknown: after the last indexed end)."""
    rows = read_jsonl(path / "chunks.jsonl")
    known = {r.get("file") for r in rows}
    added = []
    unknown = []
    try:  # one listing of the folders, names only: as quick with two thousand chunks as with ten
        for source in os.scandir(path / "chunks"):
            if source.is_dir():
                unknown += [f"chunks/{source.name}/{e.name}" for e in os.scandir(source.path)
                            if e.name.endswith(".wav") and f"chunks/{source.name}/{e.name}" not in known]
    except OSError:
        return added
    for rel in sorted(unknown):
        wav = path / rel
        if not re.match(r"^\d{6}$", wav.stem):
            continue
        try:
            pcm, rate = read_wav(wav.read_bytes())
        except UsageError:
            continue
        last = max((r.get("end", 0) for r in rows + added), default=0)
        row = {"n": int(wav.stem), "source": wav.parent.name, "start": last, "end": last + len(pcm) / 2 / max(rate, 1),
               "rms": rms_dbfs(pcm), "file": rel, "repaired": True}
        append_jsonl(path / "chunks.jsonl", row)
        added.append(row)
    return added


# ── speech-to-text ──────────────────────────────────────────────────────────────────────────────

@dataclass
class Segment:
    chunk: int
    source: str
    start: float
    end: float
    text: str
    lang: str = ""
    speaker: str | None = None


class StubEngine:
    """For tests and dry runs: a chunk's text comes from a `.txt` next to its WAV (one utterance per line, `start|end|
    lang|text`, or plain text for the whole chunk)."""
    name = "stub"
    heard: list[str] = []  # what transcribe_bytes hears next, one entry per call (tests)

    def transcribe_bytes(self, wav: bytes, chunk: dict | None = None) -> list[Segment]:
        read_wav(wav)
        text = StubEngine.heard.pop(0) if StubEngine.heard else ""
        return [Segment(0, "mic", 0.0, 1.0, text, "")] if text else []

    def transcribe(self, wav_path: Path, chunk: dict) -> list[Segment]:
        side = wav_path.with_suffix(".txt")
        if not side.is_file():
            return []
        out = []
        for line in side.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            parts = line.split("|", 3)
            if len(parts) == 4:
                s, e, lang, text = parts
                out.append(Segment(chunk["n"], chunk["source"], chunk["start"] + float(s), chunk["start"] + float(e), text.strip(), lang.strip()))
            else:
                out.append(Segment(chunk["n"], chunk["source"], chunk["start"], chunk["end"], line.strip()))
        return out


class SherpaEngine:
    """Parakeet v3 or Whisper turbo through sherpa-onnx; utterances cut by silero VAD inside each chunk."""

    def __init__(self, name: str, home: Path | None = None, threads: int | None = None):
        try:
            import numpy  # noqa: F401
            import sherpa_onnx  # noqa: F401
        except ImportError as exc:
            raise Finding(f"the speech engine is not installed ({exc.name}): {sys.executable} -m pip install sherpa-onnx numpy") from exc
        self.name = name
        self.root = models_dir(home)
        self.threads = threads or max(1, min(4, (os.cpu_count() or 2) // 2))
        self._rec = None
        self._load = threading.Lock()  # the app warms the engine while a chunk may already wait
        self._vad_model = self.root / CATALOG["vad"]["check"]

    def _file(self, folder: str, *patterns: str) -> str:
        for pattern in patterns:
            hits = sorted((self.root / folder).glob(pattern))
            if hits:
                return str(hits[0])
        raise Finding(f"model files missing in {self.root / folder} ({' or '.join(patterns)}): meeting_audio.py models --get {self.name} --yes")

    def recognizer(self):
        with self._load:
            return self._recognizer()

    def _recognizer(self):
        if self._rec is not None:
            return self._rec
        import sherpa_onnx
        if self.name == "parakeet":
            d = "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8"
            self._rec = sherpa_onnx.OfflineRecognizer.from_transducer(
                encoder=self._file(d, "encoder*.onnx"), decoder=self._file(d, "decoder*.onnx"),
                joiner=self._file(d, "joiner*.onnx"), tokens=self._file(d, "tokens.txt"), num_threads=self.threads,
                model_type="nemo_transducer", decoding_method="greedy_search")
        elif self.name == "whisper":
            d = "sherpa-onnx-whisper-turbo"
            self._rec = sherpa_onnx.OfflineRecognizer.from_whisper(
                encoder=self._file(d, "*encoder.int8.onnx", "*encoder.onnx"),
                decoder=self._file(d, "*decoder.int8.onnx", "*decoder.onnx"), tokens=self._file(d, "*tokens.txt"),
                num_threads=self.threads, language="", task="transcribe")
        else:
            raise UsageError(f"engine is parakeet or whisper, not {self.name}")
        return self._rec

    def utterances(self, samples, rate: int) -> list[tuple[int, int]]:
        """(first, end) sample of each utterance in a chunk; the whole chunk when no VAD model is there."""
        import sherpa_onnx
        if not self._vad_model.exists():
            return [(0, len(samples))]
        cfg = sherpa_onnx.VadModelConfig()
        cfg.silero_vad.model = str(self._vad_model)
        cfg.silero_vad.min_silence_duration = UTTERANCE_PAUSE_S
        cfg.silero_vad.min_speech_duration = 0.25
        cfg.silero_vad.max_speech_duration = UTTERANCE_MAX_S
        cfg.sample_rate = rate
        vad = sherpa_onnx.VoiceActivityDetector(cfg, buffer_size_in_seconds=60)
        win = cfg.silero_vad.window_size
        out = []

        def drain() -> None:
            while not vad.empty():
                out.append((vad.front.start, vad.front.start + len(vad.front.samples)))
                vad.pop()
        for i in range(0, len(samples), win):
            vad.accept_waveform(samples[i:i + win])
            drain()
        vad.flush()
        drain()
        return out

    def transcribe(self, wav_path: Path, chunk: dict) -> list[Segment]:
        return self.transcribe_bytes(wav_path.read_bytes(), chunk)

    def transcribe_bytes(self, wav: bytes, chunk: dict | None = None) -> list[Segment]:
        """The same from a WAV in memory (a spoken command: never written anywhere)."""
        import numpy as np
        chunk = chunk or {"n": 0, "source": "mic", "start": 0.0}
        pcm, rate = read_wav(wav)
        samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
        rec = self.recognizer()
        pad = int(UTTERANCE_PAD_S * rate)
        out = []
        for first, end in self.utterances(samples, rate):
            stream = rec.create_stream()
            stream.accept_waveform(rate, samples[max(0, first - pad):min(len(samples), end + pad)])
            rec.decode_stream(stream)
            text = (stream.result.text or "").strip()
            if text:
                lang = (getattr(stream.result, "lang", "") or "").strip("<|>")
                out.append(Segment(chunk["n"], chunk["source"], round(chunk["start"] + first / rate, 2),
                                   round(chunk["start"] + end / rate, 2), text, lang))
        return out


def engine_for(name: str, home: Path | None = None):
    if name == "stub":
        return StubEngine()
    if name == "auto":
        have = installed_models(home)
        name = "parakeet" if have["parakeet"] else "whisper" if have["whisper"] else None
        if name is None:
            raise Finding("no speech-to-text model installed: meeting_audio.py models --get parakeet --yes")
    return SherpaEngine(name, home)


def transcribe(session: str, engine_name: str = "auto", home: Path | None = None, engine=None, limit: int | None = None) -> dict:
    """Transcribe every chunk not yet transcribed, in order. Segments are appended first and the chunk is marked
    done after, so a crash at worst transcribes one chunk again — and its old segments are replaced on read."""
    path, info = load_session(session, home)
    repair_index(path)
    eng = engine or engine_for(engine_name, home)
    state = read_json(path / "state.json", {"done": []})
    done = set(state.get("done", []))
    todo = [c for c in sorted(read_jsonl(path / "chunks.jsonl"), key=lambda r: r.get("n", 0)) if c.get("n") not in done]
    if limit is not None:
        todo = todo[:limit]
    made, took = 0, 0.0
    for chunk in todo:
        t0 = time.perf_counter()
        segs = eng.transcribe(path / chunk["file"], chunk)
        took += time.perf_counter() - t0
        run_id = time.time_ns()  # a chunk transcribed again after a crash: its newest run counts (segments())
        for seg in segs:
            append_jsonl(path / "segments.jsonl", {**asdict(seg), "run": run_id})
        made += len(segs)
        done.add(chunk["n"])
        write_json(path / "state.json", {"done": sorted(done)})
    if info.get("engine") != eng.name:
        info["engine"] = eng.name
        write_json(path / "session.json", info)
    audio_s = sum(c["end"] - c["start"] for c in todo)
    return {"session": session, "engine": eng.name, "chunks": len(todo), "segments": made, "seconds": round(took, 2),
            "audio_seconds": round(audio_s, 1), "rtf": round(took / audio_s, 3) if audio_s else None}


def segments(session: str, home: Path | None = None) -> list[dict]:
    """The session's utterances in time order; a chunk transcribed twice (a crash) keeps its last transcription."""
    path, _ = load_session(session, home)
    return segments_in(path)


def segments_in(path: Path) -> list[dict]:
    """segments() of a session folder already found. Who spoke comes from speakers.jsonl, where the last row of an
    utterance wins: a person's correction of one line (`manual`, meeting_live.py line) beats the voice model."""
    rows = read_jsonl(path / "segments.jsonl")
    newest: dict = {}
    for row in rows:
        newest[row.get("chunk")] = max(newest.get(row.get("chunk"), 0), row.get("run", 0))
    out = [r for r in rows if r.get("run", 0) == newest.get(r.get("chunk"))]
    labels = {(r.get("chunk"), r.get("start")): r.get("label") for r in read_jsonl(path / "speakers.jsonl")}
    voices = read_json(path / "voices.json", {}) if (path / "voices.json").exists() else {}
    merges = voices.get("merges") if isinstance(voices, dict) else None
    merges = merges if isinstance(merges, dict) else {}
    for r in out:  # who spoke, when meeting_voices.py labelled it: a handle (their own voice profile) or S1, S2
        label = labels.get((r.get("chunk"), r.get("start")))
        if label in merges:  # the meeting's voices consolidated: S7 was S3 all along, S12 is @ana (voices.json)
            label = merges[label]
        if not r.get("speaker") and isinstance(label, str) and label:
            r["speaker"] = label
    out.sort(key=lambda r: (r.get("start", 0), r.get("source", "")))
    for i in range(1, len(out) - 1):  # a short line nobody could tell, between two of one voice's: that voice's
        prev, cur, nxt = out[i - 1], out[i], out[i + 1]
        if not cur.get("speaker") and prev.get("speaker") and prev["speaker"] == nxt.get("speaker") \
                and prev.get("source") == cur.get("source") == nxt.get("source") \
                and cur.get("start", 0) - prev.get("end", 0) <= SMOOTH_GAP_S and nxt.get("start", 0) - cur.get("end", 0) <= SMOOTH_GAP_S:
            cur["speaker"] = prev["speaker"]
    return out


SMOOTH_GAP_S = 2.5  # a line without a voice between two lines of one voice, this close on both sides, is that voice's


TURN_GAP_S = 2.0  # one voice's utterances this close together read as one turn
TURN_GAP_UNLABELLED_S = 0.8  # without voice labels only a sentence the recogniser split is joined
TURN_MAX_S = 90.0


def turns(rows: list[dict], gap: float = TURN_GAP_S, max_s: float = TURN_MAX_S) -> list[dict]:
    """Consecutive utterances of one voice, each starting within `gap` of the previous one's end, as one turn (the
    first one's start, the last one's end, the texts joined): a transcript reads as continuous speech, not as the
    recogniser's pieces. Utterances without a voice label are joined only across a short gap."""
    out: list[dict] = []
    for r in rows:
        text = str(r.get("text") or "").strip()
        if not text:
            continue
        last = out[-1] if out else None
        start = float(r.get("start") or 0)
        end = float(r.get("end") or start)
        limit = gap if r.get("speaker") else min(gap, TURN_GAP_UNLABELLED_S)
        if (last is not None and last.get("speaker") == r.get("speaker") and last.get("source") == r.get("source")
                and start - float(last.get("end") or last.get("start") or 0) <= limit
                and end - float(last.get("start") or 0) <= max_s):
            last["text"] = f"{last['text']} {text}"
            last["end"] = max(float(last.get("end") or 0), end)
        else:
            out.append({**r, "text": text})
    return out


def render_transcript(session: str, home: Path | None = None, by_person: bool = False) -> str:
    path, info = load_session(session, home)
    rows = turns(segments(session, home))
    title = info.get("title") or info.get("meeting") or session
    head = [f"# Transcript — {title}", "", f"Recorded {info.get('created', '')} · {info.get('kind')} · engine "
            f"{info.get('engine') or '—'}", ""]
    def stamp(s: float) -> str:
        s = int(s)
        return f"{s // 3600:d}:{s % 3600 // 60:02d}:{s % 60:02d}"
    if not by_person:
        return "\n".join(head + [f"- [{stamp(r['start'])}] **{r.get('speaker') or r.get('source')}** {r['text']}" for r in rows]) + "\n"
    groups: dict[str, list[dict]] = {}
    for r in rows:
        groups.setdefault(r.get("speaker") or r.get("source") or "unknown", []).append(r)
    out = list(head)
    for who, rs in groups.items():
        out += [f"## {who}", ""] + [f"- [{stamp(r['start'])}] {r['text']}" for r in rs] + [""]
    return "\n".join(out)


def close_session(session: str, home: Path | None = None, now: datetime | None = None) -> dict:
    path, info = load_session(session, home)
    if not info.get("closed"):
        info["closed"] = iso(now or now_utc())
        write_json(path / "session.json", info)
    return info


def purge(days: int | None = None, dry_run: bool = False, home: Path | None = None, now: datetime | None = None) -> dict:
    """Delete the audio (the whole session folder) of sessions closed more than `days` days ago. An open session is
    never deleted; a session left open for a week is reported, so a crashed recorder does not keep audio forever."""
    keep = user_keep_days(home) if days is None else days
    when = now or now_utc()
    gone, stale = [], []
    root = audio_dir(home)
    for path in sorted(root.iterdir()) if root.is_dir() else []:
        if not path.is_dir() or not ID_RE.match(path.name):
            continue
        info = read_json(path / "session.json", {})
        closed = info.get("closed")
        if not closed:
            created = info.get("created")
            try:
                if created and when - datetime.fromisoformat(created.replace("Z", "+00:00")) > timedelta(days=7):
                    stale.append(path.name)
            except ValueError:
                pass
            continue
        try:
            age = when - datetime.fromisoformat(closed.replace("Z", "+00:00"))
        except ValueError:
            continue
        if age > timedelta(days=keep):
            gone.append(path.name)
            if not dry_run:
                shutil.rmtree(path, ignore_errors=True)
    return {"keep_days": keep, "deleted": gone, "dry_run": dry_run, "open_for_a_week": stale}


# ── the terminal recorder ───────────────────────────────────────────────────────────────────────

class Chunker:
    """Cuts a stream of 16 kHz float frames into chunks at pauses: a chunk ends at the first pause of PAUSE_S after
    CHUNK_MIN_S, or at CHUNK_MAX_S. A pause is a frame within VOICE_MARGIN_DB of the noise floor, which follows the
    room (no fixed level). A chunk with no speech at all is dropped (nothing to transcribe)."""

    def __init__(self, emit, rate: int = RATE):
        self.emit, self.rate = emit, rate
        self.buf: list[float] = []
        self.start = 0.0
        self.t = 0.0
        self.quiet = 0.0
        self.voiced = False
        self.floor = FLOOR_START_DBFS

    def feed(self, frames) -> None:
        frames = [float(x) for x in frames]
        if not frames:
            return
        if not self.buf:
            self.start = self.t
        self.buf.extend(frames)
        dur = len(frames) / self.rate
        self.t += dur
        level = 20 * math.log10(math.sqrt(sum(x * x for x in frames) / len(frames)) + 1e-9)
        if level < self.floor:
            self.floor = max(level, DIGITAL_SILENCE_DBFS)
        else:
            self.floor = min(self.floor + FLOOR_RISE_DB_PER_S * dur, -20.0)
        if level <= DIGITAL_SILENCE_DBFS or level < self.floor + VOICE_MARGIN_DB:
            self.quiet += dur
        else:
            self.quiet, self.voiced = 0.0, True
        length = len(self.buf) / self.rate
        if (length >= CHUNK_MIN_S - 1e-6 and self.quiet >= PAUSE_S - 1e-6) or length >= CHUNK_MAX_S - 1e-6:
            self.flush()

    def flush(self) -> None:
        if self.buf and self.voiced:
            self.emit(self.start, self.buf)
        self.buf, self.quiet, self.voiced = [], 0.0, False


def live_path(home: Path | None = None) -> Path:
    """The recording in progress on this machine, for the terminal's band (the neuroflow mod): written every second
    by `record`, removed at its end. A file not updated for 10 s is a recorder that died."""
    return audio_dir(home) / "live.json"


def stop_session(session: str, home: Path | None = None) -> dict:
    """Ask a running `record` to stop (it looks every half second): a `stop` file in the session's folder."""
    path, _ = load_session(session, home)
    (path / "stop").write_text(iso(now_utc()) + "\n", encoding="utf-8", newline="\n")
    return {"session": session, "stop": True}


GAP_S = 1.0  # sound that arrives this much later than the clock says was lost (a device that stalled): the times
#             after it follow the clock again, so a recording never drifts behind the room (#313)


def record(session: str, sources: list[str], seconds: float | None, home: Path | None = None, out=sys.stdout,
           transcribe_live: bool = False, frames=None, engine=None, on_chunk=None, clock=None) -> dict:
    """Record from this machine's microphone and/or the device's sound into the session until `seconds`, a `stop`
    (stop_session), or Ctrl+C. With `transcribe_live`, each chunk is transcribed as it is written and its lines are
    printed at once (`[m:ss] source  text`), so the session that started this can show them; whatever is left is
    transcribed before it returns. `on_chunk(source, row)` is told of each chunk written (the app wakes its
    transcriber). The clock (`clock`, seconds) keeps the chunks' times true: when the sound falls behind it by more
    than GAP_S, the chunk so far ends, the time jumps to the clock and the gap is counted (`lost`, seconds) — never a
    shifted transcript. `frames` (source → iterator of frame lists) and `engine` replace the sound card and the speech
    engine in tests."""
    path, info = load_session(session, home)
    if frames is None:
        cap = capture_backends(machine())
        for s in sources:
            if not cap.get(s):
                how = cap["how_mic"] if s == "mic" else cap["note"]
                raise Finding(f"cannot record the {s} here: {how or 'install sounddevice or soundcard'}")
    (path / "stop").unlink(missing_ok=True)
    stop = threading.Event()
    counts = {s: 0 for s in sources}
    levels = {s: -120.0 for s in sources}
    lost = {s: 0.0 for s in sources}
    now = clock or time.monotonic
    errors: list[str] = []
    wrote = threading.Event()
    printed = {"segments": 0, "last": ""}
    lock = threading.Lock()

    def stamp(s: float) -> str:
        s = int(s)
        return f"{s // 3600}:{s % 3600 // 60:02d}:{s % 60:02d}" if s >= 3600 else f"{s // 60}:{s % 60:02d}"

    def run(source: str) -> None:
        def emit(start, chunk_frames):
            row = add_chunk(session, source, start, wav_bytes(pcm16(chunk_frames)), home)
            counts[source] += 1
            wrote.set()
            if on_chunk is not None:
                try:
                    on_chunk(source, row)
                except Exception:  # noqa: BLE001 — a listener never stops the recording
                    pass
        chunker = Chunker(emit)
        began = now()
        try:
            for block in (frames[source] if frames is not None else frames_of(source, stop)):
                if stop.is_set():
                    break
                behind = (now() - began) - (chunker.t + len(block) / RATE)
                if behind > GAP_S:  # the sound stalled: what is said next is stamped with the clock's time
                    chunker.flush()
                    chunker.t += behind
                    lost[source] = round(lost[source] + behind, 1)
                chunker.feed(block)
                levels[source] = round(20 * math.log10(math.sqrt(sum(x * x for x in block) / max(1, len(block))) + 1e-9), 1)
        except Exception as exc:  # noqa: BLE001 — a recorder error ends that source, reported below
            errors.append(f"{source}: {exc}")
        finally:
            chunker.flush()

    eng_box: dict = {"engine": engine}

    def transcribe_new() -> None:
        if eng_box["engine"] is None:
            eng_box["engine"] = engine_for("auto", home)
        transcribe(session, home=home, engine=eng_box["engine"])
        rows = segments(session, home)
        with lock:
            for r in rows[printed["segments"]:]:
                print(f"[{stamp(r['start'])}] {r.get('speaker') or r['source']:<6} {r['text']}", file=out, flush=True)
                printed["last"] = r["text"]
            printed["segments"] = len(rows)

    def transcriber() -> None:
        while not (stop.is_set() and not wrote.is_set()):
            if not wrote.wait(0.5):
                continue
            wrote.clear()
            try:
                transcribe_new()
            except OSError as exc:  # a file held elsewhere for a moment: the next chunk tries again
                if f"transcribe: {exc}" not in errors:
                    errors.append(f"transcribe: {exc}")
                wrote.set()
                time.sleep(0.5)
            except (Finding, UsageError, RuntimeError, ValueError) as exc:
                errors.append(f"transcribe: {exc}")
                return

    def heartbeat(state: str) -> None:
        """The status the band, the pane and the app read; a write they block is skipped (#304), never fatal."""
        write_json(live_path(home), best_effort=True, data={
            "session": session, "kind": info.get("kind"), "title": info.get("title"), "pid": os.getpid(),
            "started": info.get("created"), "elapsed": round(time.time() - t0, 1), "state": state,
            "sources": sources, "levels": levels, "lost": lost, "chunks": sum(counts.values()), "segments": printed["segments"],
            "last": printed["last"][-160:], "updated": iso(now_utc())})

    threads = [threading.Thread(target=run, args=(s,), daemon=True) for s in sources]
    worker = threading.Thread(target=transcriber, daemon=True) if transcribe_live else None
    t0 = time.time()
    for t in threads + ([worker] if worker else []):
        t.start()
    print(f"recording {', '.join(sources)} into {session}" + (" (transcribing as it goes)" if worker else ""), file=out, flush=True)
    try:
        while any(t.is_alive() for t in threads):
            heartbeat("recording")
            time.sleep(0.5)
            if (seconds is not None and time.time() - t0 >= seconds) or (path / "stop").exists():
                break
    except KeyboardInterrupt:
        pass
    stop.set()
    for t in threads:
        t.join(5)
    if worker:
        heartbeat("transcribing")
        wrote.set()
        worker.join()
        try:
            transcribe_new()  # what the last flush wrote
        except (Finding, UsageError, OSError, RuntimeError, ValueError) as exc:
            errors.append(f"transcribe: {exc}")
    live_path(home).unlink(missing_ok=True)
    (path / "stop").unlink(missing_ok=True)
    return {"session": session, "seconds": round(time.time() - t0, 1), "chunks": counts, "segments": printed["segments"],
            "lost": lost, "errors": errors}


def frames_of(source: str, stop):
    """Yields lists of float frames (100 ms) from the microphone (PortAudio through sounddevice on every platform,
    else soundcard) or the device's sound (soundcard's loopback: WASAPI on Windows, the monitor source on Linux)."""
    block = RATE // 10
    if source == "mic" and _has("sounddevice"):
        import sounddevice as sd
        with sd.InputStream(samplerate=RATE, channels=1, dtype="float32", blocksize=block) as stream:
            while not stop.is_set():
                data, _ = stream.read(block)
                yield [float(x) for x in data[:, 0]]
        return
    import soundcard as sc
    dev = sc.default_microphone() if source == "mic" else sc.get_microphone(id=str(sc.default_speaker().name), include_loopback=True)
    with dev.recorder(samplerate=RATE, channels=1, blocksize=block) as rec:
        while not stop.is_set():
            data = rec.record(numframes=block)
            yield [float(row[0]) if hasattr(row, "__len__") else float(row) for row in data]


# ── hearing a command, and the voice ────────────────────────────────────────────────────────────

def hear(wav: bytes, engine) -> dict:
    """A short clip transcribed in memory — a spoken command or the wake phrase: nothing is written, the clip is
    dropped."""
    pcm, rate = read_wav(wav)
    if rate != RATE:
        raise UsageError(f"a clip is {RATE} Hz")
    if len(pcm) > 2 * RATE * 15:
        raise UsageError("a clip is at most 15 s")
    segs = engine.transcribe_bytes(wav)
    return {"text": " ".join(s.text for s in segs).strip(), "lang": next((s.lang for s in segs if s.lang), ""),
            "seconds": round(len(pcm) / 2 / rate, 2)}


# What live says most, rendered ahead (`voice --prepare`) so it plays at once. English here; a bank in another
# language gets its sentences from a JSON file of the same keys (the prose writes it in the person's language).
PHRASES = {
    "listening": "Yes?",
    "meeting": "Meeting mode. I am listening.",
    "notes": "Notes mode. Recording.",
    "ended": "The meeting has ended. The minutes wait for your check.",
    "consent": "Someone new is speaking. Do you agree to the recording and its transcript?",
    "who": "Who takes it?",
    "write": "Shall I write it?",
    "written": "Written.",
    "undone": "Taken back.",
    "for_me": "Was that for me?",
    "again": "Sorry, I did not catch that.",
    "done": "Done.",
}

_FENCE_RE = re.compile(r"```.*?(```|$)", re.S)
_LINK_RE = re.compile(r"!?\[([^\]]*)\]\([^)]*\)")
_URL_RE = re.compile(r"\b(?:https?://|www\.)\S+")
_LINE_MARK_RE = re.compile(r"(?m)^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+•][ \t]+|\d{1,3}[.)][ \t]+)")
_RULE_RE = re.compile(r"(?m)^[ \t]*(?:[-*_=|:][ \t]*){3,}$")
_EMPH_RE = re.compile(r"(\*{1,3}|_{2,3}|~~|`+)")


def speakable(text: str) -> str:
    """What a voice reads aloud: the text without its markdown — no code blocks, links read as their words, no URLs,
    no heading, list or quote marks, no emphasis stars, underscores or backticks, table bars read as pauses."""
    text = _FENCE_RE.sub(" ", text or "")
    text = _LINK_RE.sub(r"\1", text)
    text = _URL_RE.sub(" ", text)
    text = _RULE_RE.sub(" ", text)
    text = _LINE_MARK_RE.sub("", text)
    text = _EMPH_RE.sub("", text)
    text = re.sub(r"[ \t]*\|[ \t]*", ", ", text)
    text = re.sub(r"(?m)^[, ]+|[, ]+$", "", text)
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    # a line that ends without a stop gets one, so the voice pauses between list items
    return " ".join(line if line[-1] in ".!?:;…" else line + "." for line in lines)


def first_sentences(text: str, count: int = 2, limit: int = 300) -> str:
    """The first `count` sentences of a spoken text, at most `limit` characters (cut at a word)."""
    parts = re.split(r"(?<=[.!?…])\s+", " ".join(text.split()))
    out = " ".join(parts[:count])
    return out if len(out) <= limit else out[:limit].rsplit(" ", 1)[0] + "…"


def voice_dir(home: Path | None = None) -> Path:
    return neuroflow_home(home) / "app" / "voice"


def voices(home: Path | None = None) -> list[dict]:
    """The Piper voices installed (models --get voice:{name}), each with its language."""
    root = models_dir(home)
    out = []
    for path in sorted(root.glob("vits-piper-*")) if root.is_dir() else []:
        name = path.name[len("vits-piper-"):]
        if VOICE_RE.match(name) and (path / "tokens.txt").exists():
            out.append({"voice": name, "lang": name.split("-", 1)[0].replace("_", "-"),
                        "bank": (voice_dir(home) / name / "phrases.json").exists()})
    return out


def voice_for(lang: str | None, home: Path | None = None) -> str | None:
    """An installed voice for a language (`en`, `en-US`, `de_DE`): the same language and region first."""
    want = (lang or "").replace("_", "-").lower()
    have = voices(home)
    for v in have:
        if v["lang"].lower() == want:
            return v["voice"]
    for v in have:
        if want and v["lang"].lower().split("-")[0] == want.split("-")[0]:
            return v["voice"]
    return None


class Speaker:
    """Piper voices through sherpa-onnx, loaded once each; `say` gives a WAV."""

    def __init__(self, home: Path | None = None) -> None:
        self.home = home
        self.loaded: dict[str, object] = {}
        self.lock = threading.Lock()

    def engine(self, name: str):
        with self.lock:
            if name not in self.loaded:
                try:
                    import sherpa_onnx
                except ImportError as exc:
                    raise Finding(f"the speech engine is not installed ({exc.name})") from exc
                d = models_dir(self.home) / f"vits-piper-{name}"
                onnx = next((p for p in sorted(d.glob("*.onnx"))), None)
                if onnx is None or not (d / "tokens.txt").exists():
                    raise Finding(f"the voice {name} is not installed: meeting_audio.py models --get voice:{name} --yes")
                cfg = sherpa_onnx.OfflineTtsConfig(model=sherpa_onnx.OfflineTtsModelConfig(
                    vits=sherpa_onnx.OfflineTtsVitsModelConfig(model=str(onnx), tokens=str(d / "tokens.txt"),
                                                               data_dir=str(d / "espeak-ng-data")),
                    num_threads=2), max_num_sentences=2)
                self.loaded[name] = sherpa_onnx.OfflineTts(cfg)
            return self.loaded[name]

    def say(self, text: str, name: str) -> bytes:
        text = speakable(text)[:400]
        if not text:
            raise UsageError("nothing to say")
        audio = self.engine(name).generate(text, sid=0, speed=1.0)
        import numpy as np
        pcm = (np.clip(np.asarray(audio.samples, dtype=np.float32), -1.0, 1.0) * 32767).astype("<i2").tobytes()
        return wav_bytes(pcm, audio.sample_rate)


def prepare_voice(name: str, phrases: dict | None = None, home: Path | None = None, speaker: Speaker | None = None) -> dict:
    """The phrase bank of one voice: each sentence rendered once into ~/.neuroflow/app/voice/{voice}/{key}.wav (this
    machine only). `phrases` (the same keys, in the voice's language) replaces the English catalog; a key it lacks is
    left out, never spoken in another language."""
    if not VOICE_RE.match(name or ""):
        raise UsageError(f"not a voice name: {name!r}")
    bank = {k: v for k, v in (phrases if phrases is not None else PHRASES).items()
            if k in PHRASES and isinstance(v, str) and v.strip()}
    speaker = speaker or Speaker(home)
    folder = voice_dir(home) / name
    folder.mkdir(parents=True, exist_ok=True)
    for key, text in bank.items():
        tmp = folder / f"{key}.wav.tmp"
        tmp.write_bytes(speaker.say(text, name))
        os.replace(tmp, folder / f"{key}.wav")
    write_json(folder / "phrases.json", bank)
    return {"voice": name, "phrases": sorted(bank), "folder": str(folder)}


def phrase_wav(key: str, lang: str | None, home: Path | None = None) -> bytes | None:
    """A prepared clip of the voice for that language, or None (the caller speaks the sentence another way)."""
    name = voice_for(lang, home)
    if name is None or key not in PHRASES:
        return None
    try:
        return (voice_dir(home) / name / f"{key}.wav").read_bytes()
    except OSError:
        return None


# ── command line ────────────────────────────────────────────────────────────────────────────────

def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="meeting_audio.py", description="neuroflow live: audio, speech-to-text, retention")
    p.add_argument("--json", action="store_true", help="print JSON")
    p.add_argument("--home", help=argparse.SUPPRESS)
    # --json and --home also after the command (`check --json`), as the prose writes them
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--json", action="store_true", default=argparse.SUPPRESS, help="print JSON")
    common.add_argument("--home", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    sub = p.add_subparsers(dest="cmd", required=True)

    def command(name: str, **kwargs) -> argparse.ArgumentParser:
        return sub.add_parser(name, parents=[common], **kwargs)

    command("check", help="what is installed and what is missing")
    m = command("models", help="the model catalog; --get NAME --yes downloads one")
    m.add_argument("--get")
    m.add_argument("--yes", action="store_true")
    n = command("new", help="a new session")
    n.add_argument("--kind", required=True, choices=KINDS)
    n.add_argument("--level")
    n.add_argument("--meeting")
    n.add_argument("--title")
    a = command("add", help="a chunk (16 kHz mono WAV) into a session")
    a.add_argument("--session", required=True)
    a.add_argument("--source", required=True, choices=SOURCES)
    a.add_argument("--start", required=True, type=float)
    a.add_argument("wav")
    t = command("transcribe", help="transcribe the chunks not yet transcribed")
    t.add_argument("--session", required=True)
    t.add_argument("--engine", default="auto", choices=("auto", "parakeet", "whisper", "stub"))
    r = command("record", help="the terminal recorder")
    r.add_argument("--session", required=True)
    r.add_argument("--source", default="mic", choices=("mic", "device", "both"))
    r.add_argument("--seconds", type=float)
    r.add_argument("--transcribe", action="store_true", help="transcribe and print each line as it is heard")
    st = command("stop", help="ask a running record to stop")
    st.add_argument("--session", required=True)
    tr = command("transcript", help="the session's transcript")
    tr.add_argument("--session", required=True)
    tr.add_argument("--format", default="md", choices=("md", "json"))
    tr.add_argument("--by-person", action="store_true")
    c = command("close", help="stamp a session closed")
    c.add_argument("--session", required=True)
    pu = command("purge", help="delete old sessions' audio")
    pu.add_argument("--days", type=int)
    pu.add_argument("--dry-run", action="store_true")
    vo = command("voice", help="the voices installed, a sentence spoken, the phrase bank")
    vo.add_argument("--say", metavar="TEXT", help="speak this sentence into --out (a WAV)")
    vo.add_argument("--lang", help="the language to speak in (the installed voice for it)")
    vo.add_argument("--voice", help="a voice name (lang_REGION-name-quality)")
    vo.add_argument("--out", help="the WAV to write (--say)")
    vo.add_argument("--prepare", action="store_true", help="render the phrase bank of --voice (or of --lang's voice)")
    vo.add_argument("--phrases", help="a JSON file: the bank's sentences in the voice's language, by key")
    return p


def run(args: argparse.Namespace) -> tuple[int, object]:
    home = Path(args.home) if args.home else None
    if args.cmd == "check":
        result = check(home)
        return (0 if result["ready"] else 1), result
    if args.cmd == "models":
        if args.get:
            return 0, get_model(args.get, args.yes, home)
        return 0, {"models": catalog(home), "models_dir": str(models_dir(home))}
    if args.cmd == "new":
        return 0, new_session(args.kind, args.level, args.meeting, args.title, home)
    if args.cmd == "add":
        return 0, add_chunk(args.session, args.source, args.start, Path(args.wav).read_bytes(), home)
    if args.cmd == "transcribe":
        return 0, transcribe(args.session, args.engine, home)
    if args.cmd == "record":
        sources = list(SOURCES) if args.source == "both" else [args.source]
        return 0, record(args.session, sources, args.seconds, home, transcribe_live=args.transcribe)
    if args.cmd == "stop":
        return 0, stop_session(args.session, home)
    if args.cmd == "transcript":
        if args.format == "json":
            return 0, segments(args.session, home)
        return 0, render_transcript(args.session, home, args.by_person)
    if args.cmd == "close":
        return 0, close_session(args.session, home)
    if args.cmd == "purge":
        return 0, purge(args.days, args.dry_run, home)
    if args.cmd == "voice":
        name = args.voice or (voice_for(args.lang, home) if args.lang else None)
        if (args.say or args.prepare) and name is None:
            raise Finding(f"no voice installed for {args.lang or 'that language'}: meeting_audio.py models --get "
                          "voice:{lang_REGION-name-quality} --yes (the list: sherpa-onnx's tts-models release)")
        if args.prepare:
            phrases = None
            if args.phrases:
                try:
                    phrases = json.loads(Path(args.phrases).read_text(encoding="utf-8"))
                except ValueError as exc:
                    raise UsageError(f"--phrases is not JSON: {exc}") from exc
                if not isinstance(phrases, dict):
                    raise UsageError("--phrases is a JSON object of key: sentence")
            return 0, prepare_voice(name, phrases, home)
        if args.say:
            if not args.out:
                raise UsageError("--say needs --out")
            Path(args.out).write_bytes(Speaker(home).say(args.say, name))
            return 0, {"voice": name, "out": args.out}
        return 0, {"voices": voices(home), "phrases": PHRASES}
    raise UsageError(f"unknown subcommand {args.cmd}")


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    try:
        args = parser.parse_args(argv)
    except SystemExit as exc:
        return 2 if exc.code else 0
    try:
        code, result = run(args)
    except UsageError as exc:
        print(json.dumps({"error": str(exc)}) if args.json else f"meeting_audio: {exc}", file=sys.stderr)
        return 2
    except Finding as exc:
        print(json.dumps({"finding": str(exc)}) if args.json else f"meeting_audio: {exc}")
        return 1
    except OSError as exc:
        print(json.dumps({"error": str(exc)}) if args.json else f"meeting_audio: {exc}", file=sys.stderr)
        return 2
    if args.json or not isinstance(result, str):
        print(json.dumps(result, ensure_ascii=False, indent=1))
    else:
        print(result, end="")
    return code


if __name__ == "__main__":
    handed = handover(sys.argv[1:])
    sys.exit(main() if handed is None else handed)
