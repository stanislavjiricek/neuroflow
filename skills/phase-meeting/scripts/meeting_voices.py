#!/usr/bin/env python3
"""neuroflow live: who spoke. Each transcribed utterance gets a voice label — a person's handle when their own voice
profile matches, else a speaker of this meeting (S1, S2, …) found by comparing voice embeddings as the meeting goes —
and the people heard appear as participants. Voice profiles are opt-in, per person, per hive.

A voice profile identifies a person: it is biometric data. It exists only with that person's own consent file in the
hive, `consents/voice-profile/{handle}.md`, written by that person (in their app or their Claude Code) or recorded from
their own spoken yes (`given: spoken`). The profile itself — averaged embeddings, never audio — stays on the machine
that recorded it (`~/.neuroflow/app/voices/{hive}/{handle}.json`), is never committed, and is deleted when the consent
is withdrawn. Without a profile, labels are the meeting's own (S1, S2) and mean nothing after it.

Files beside a recording (`~/.neuroflow/app/audio/{session}/`):

    speakers.jsonl    one line per utterance: chunk, start, label (S1 | a handle), score, profile (true when matched)

Subcommands (each takes --json):

    consent --hive-root DIR --handle H [--given written|spoken] [--withdraw]
                                  writes (or withdraws) the person's own consent file; withdrawing deletes their
                                  profile on this machine too
    profiles --hive KEY [--hive-root DIR]
                                  the profiles on this machine for that hive, and whether each consent still holds
    forget --hive KEY --handle H  deletes a profile on this machine
    label --session ID [--hive KEY --hive-root DIR]
                                  labels every utterance not labelled yet (needs the speaker model)
    learn --session ID --hive KEY --hive-root DIR --name S2=HANDLE …
                                  after the meeting: the voices it named add to those people's profiles, only for a
                                  person with a valid consent file (the rest are skipped)
    transcripts --session ID --out DIR [--name S2=HANDLE|NAME …] [--refused WHO …] [--roster a,b] [--title T]
                                  the transcript per person, at the close (a no leaves the person out; pii_scan.py
                                  removes a line with personal data)

Exit codes: 0 done; 1 a finding (no consent, no model, no session); 2 usage or runtime error.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import math
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
HANDLE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}$")
HIVE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$")  # the hive's folder under ~/.neuroflow/hives/
SAME_SPEAKER = 0.55  # cosine to a meeting speaker's centroid: the same voice (spike S0.5: same 0.67-0.93, others < 0.15)
PROFILE_MATCH = 0.62  # cosine to a profile: that person
PROFILE_MARGIN = 0.08  # ... and this far above the next profile
MAX_VECTORS = 40  # a profile keeps at most this many utterance embeddings (the newest)
MIN_SECONDS = 0.8  # shorter utterances carry too little voice to compare
SHORT_SECONDS = 2.5  # shorter ones are compared, but never start a voice of their own (#310: one person's "and then
#                     another thing" and "uh yeah" became three more voices)
SHORT_JOIN = 0.45  # ... it joins the nearest voice from this close (that test meeting's short lines: 0.51-0.59 to their
#                   speaker; another voice in the room: at most 0.41)


class UsageError(Exception):
    """Bad input: exit 2."""


class Finding(Exception):
    """No consent, no model, no session: exit 1."""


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


# ── vectors ─────────────────────────────────────────────────────────────────────────────────────

def norm(v: list[float]) -> list[float]:
    n = math.sqrt(sum(x * x for x in v)) or 1.0
    return [x / n for x in v]


def cosine(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b))


def mean(vectors: list[list[float]]) -> list[float]:
    if not vectors:
        return []
    return norm([sum(col) / len(vectors) for col in zip(*vectors)])


class Speakers:
    """The meeting's own speakers, found as it goes: an utterance joins the nearest speaker when close enough, else
    starts a new one (S1, S2, …). Centroids are running means."""

    def __init__(self, threshold: float = SAME_SPEAKER) -> None:
        self.threshold = threshold
        self.centroids: list[list[float]] = []
        self.counts: list[int] = []

    def assign(self, vec: list[float], short: bool = False) -> tuple[str, float]:
        """The voice an utterance is. A short one (`short`) joins the nearest voice known when it is at least
        SHORT_JOIN alike, without moving it: its embedding is too noisy to tell a new person from a known one."""
        vec = norm(vec)
        best, score = -1, -1.0
        for i, c in enumerate(self.centroids):
            s = cosine(vec, c)
            if s > score:
                best, score = i, s
        if short and best >= 0 and score >= SHORT_JOIN:
            return f"S{best + 1}", round(score, 3)
        if best < 0 or score < self.threshold:
            self.centroids.append(vec)
            self.counts.append(1)
            return f"S{len(self.centroids)}", 1.0
        n = self.counts[best]
        self.centroids[best] = norm([(c * n + v) / (n + 1) for c, v in zip(self.centroids[best], vec)])
        self.counts[best] = n + 1
        return f"S{best + 1}", round(score, 3)


# ── consent and profiles ────────────────────────────────────────────────────────────────────────

def consent_path(hive_root: Path, handle: str) -> Path:
    if not HANDLE_RE.match(handle or ""):
        raise UsageError(f"not a handle: {handle!r}")
    return hive_root / "consents" / "voice-profile" / f"{handle.lower()}.md"


def read_consent(hive_root: Path | None, handle: str) -> dict | None:
    """The consent file's fields, or None when there is none. `valid` is false once it is withdrawn."""
    if hive_root is None:
        return None
    path = consent_path(hive_root, handle)
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return None
    fields = dict(re.findall(r"^([a-z_]+):\s*(.*?)\s*$", text.split("\n---", 1)[0], re.M))
    withdrawn = fields.get("withdrawn", "").strip()
    return {**fields, "valid": fields.get("person", "").lower() == handle.lower() and withdrawn in ("", "null", "~")}


def write_consent(hive_root: Path, handle: str, given: str = "written", withdraw: bool = False) -> dict:
    """The person's own consent file: what it allows, how it was given, how to withdraw. Only that person writes it:
    the app writes it for the person at the window, after their own yes."""
    if given not in ("written", "spoken"):
        raise UsageError("given is written or spoken")
    path = consent_path(hive_root, handle)
    if withdraw:
        if not path.is_file():
            raise Finding(f"no consent of @{handle} to withdraw")
        text = path.read_text(encoding="utf-8")
        text = re.sub(r"^withdrawn:.*$", f"withdrawn: {now_iso()}", text, count=1, flags=re.M)
        path.write_text(text, encoding="utf-8", newline="\n")
        return {"handle": handle, "withdrawn": True, "file": str(path)}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "---\n"
        f"person: {handle.lower()}\n"
        "scope: a voice profile, so neuroflow live names my voice in this team's meeting transcripts\n"
        f"given: {given}\n"
        f"at: {now_iso()}\n"
        "withdrawn: null\n"
        "---\n\n"
        f"@{handle.lower()} agrees that neuroflow live keeps a voice profile of them — averaged voice embeddings, never "
        "audio — on the machines that record this team's meetings, and uses it only to name their voice in meeting "
        "transcripts of this hive. No one else may give or withdraw this consent for them.\n\n"
        "To withdraw: set `withdrawn:` to the date (the app's Settings, or `meeting_voices.py consent --withdraw`). Every "
        "machine deletes the profile the next time it records.\n",
        encoding="utf-8", newline="\n")
    return {"handle": handle, "given": given, "file": str(path)}


def voices_dir(home: Path | None, hive: str) -> Path:
    if not HIVE_RE.match(hive or ""):
        raise UsageError(f"not a hive key: {hive!r}")
    return _meeting_audio().neuroflow_home(home) / "app" / "voices" / hive


def load_profiles(home: Path | None, hive: str, hive_root: Path | None = None) -> dict[str, dict]:
    """The profiles on this machine whose consent still holds; a profile whose consent is gone is deleted here."""
    folder = voices_dir(home, hive)
    out: dict[str, dict] = {}
    for path in sorted(folder.glob("*.json")) if folder.is_dir() else []:
        handle = path.stem
        if hive_root is not None:
            consent = read_consent(hive_root, handle)
            if consent is None or not consent["valid"]:
                path.unlink(missing_ok=True)
                continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        vectors = [v for v in data.get("vectors", []) if isinstance(v, list) and v]
        if vectors:
            out[handle] = {"handle": handle, "name": data.get("name"), "centroid": mean(vectors), "count": len(vectors)}
    return out


def enroll(home: Path | None, hive: str, hive_root: Path, handle: str, vectors: list[list[float]], name: str | None = None) -> dict:
    """Adds utterance embeddings to a person's profile — only with their consent file in the hive."""
    consent = read_consent(hive_root, handle)
    if consent is None or not consent["valid"]:
        raise Finding(f"@{handle} has no voice-profile consent in this hive: no profile is kept")
    folder = voices_dir(home, hive)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{handle.lower()}.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {"handle": handle.lower(), "vectors": []}
    data["vectors"] = (data.get("vectors", []) + [norm(v) for v in vectors])[-MAX_VECTORS:]
    data["name"] = name or data.get("name")
    data["updated"] = now_iso()
    _meeting_audio().write_json(path, data)
    return {"handle": handle.lower(), "vectors": len(data["vectors"])}


def forget(home: Path | None, hive: str, handle: str) -> dict:
    path = voices_dir(home, hive) / f"{handle.lower()}.json"
    existed = path.is_file()
    path.unlink(missing_ok=True)
    return {"handle": handle.lower(), "deleted": existed}


def match_profile(vec: list[float], profiles: dict[str, dict]) -> tuple[str | None, float]:
    """The person whose profile this voice is, when it is clearly theirs (above PROFILE_MATCH and PROFILE_MARGIN above
    the next); else None."""
    scored = sorted(((cosine(norm(vec), p["centroid"]), h) for h, p in profiles.items()), reverse=True)
    if not scored or scored[0][0] < PROFILE_MATCH:
        return None, scored[0][0] if scored else 0.0
    if len(scored) > 1 and scored[0][0] - scored[1][0] < PROFILE_MARGIN:
        return None, scored[0][0]
    return scored[0][1], round(scored[0][0], 3)


def nearest_present(vec: list[float], profiles: dict[str, dict], present: set[str], speakers: Speakers) -> tuple[str | None, float]:
    """A short line: the handle of the person named by their profile in this meeting whose voice is nearest, when no
    voice of the meeting's own is nearer; (None, score) otherwise, and the line is left to the meeting's voices."""
    v = norm(vec)
    best, score = None, -1.0
    for handle in present:
        s = cosine(v, profiles[handle]["centroid"])
        if s > score:
            best, score = handle, s
    if best is None or score < SHORT_JOIN or any(cosine(v, c) > score for c in speakers.centroids):
        return None, score
    return best, round(score, 3)


# ── labelling a recording ───────────────────────────────────────────────────────────────────────

class Embedder:
    """3D-Speaker ERes2Net through sherpa-onnx (the `speaker` model)."""

    def __init__(self, home: Path | None = None) -> None:
        ma = _meeting_audio()
        model = ma.models_dir(home) / ma.CATALOG["speaker"]["check"]
        if not model.exists():
            raise Finding("the speaker model is not installed: meeting_audio.py models --get speaker --yes")
        try:
            import numpy  # noqa: F401
            import sherpa_onnx
        except ImportError as exc:
            raise Finding(f"the speech engine is not installed ({exc.name})") from exc
        self.ext = sherpa_onnx.SpeakerEmbeddingExtractor(sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(model), num_threads=2))

    def embed(self, samples, rate: int) -> list[float]:
        stream = self.ext.create_stream()
        stream.accept_waveform(rate, samples)
        stream.input_finished()
        return norm(list(self.ext.compute(stream)))


_CLUSTERS: dict[str, tuple] = {}  # a session folder → (its Speakers, the utterances already assigned)


def label_session(session: str, home: Path | None = None, embedder=None, profiles: dict | None = None,
                  speakers: Speakers | None = None) -> list[dict]:
    """Labels every utterance not labelled yet, in order; returns the new labels. `embedder.embed(samples, rate)` and
    `profiles` are injectable (tests)."""
    ma = _meeting_audio()
    folder, _ = ma.load_session(session, home)
    rows = ma.read_jsonl(folder / "speakers.jsonl")
    done = {(r.get("chunk"), r.get("start")) for r in rows}
    if speakers is None:
        # the meeting's voices, kept from the last call: only vectors not seen yet are assigned, so labelling stays as
        # quick in the second hour as in the first (rebuilt from the file when this process has not seen it)
        cached = _CLUSTERS.get(str(folder))
        if cached and not cached[1] <= done:
            cached = None  # the file was rewritten: build the voices again from what it holds
        speakers, assigned = cached if cached else (Speakers(), set())
        _CLUSTERS[str(folder)] = (speakers, assigned)
    else:
        assigned = set()
    for row in rows:  # rebuild the meeting's speakers from what is labelled
        key = (row.get("chunk"), row.get("start"))
        if key not in assigned and isinstance(row.get("vec"), list) and str(row.get("label", "")).startswith("S") \
                and not row.get("short"):  # a short utterance never shaped a voice
            speakers.assign(row["vec"])
            assigned.add(key)
    profiles = profiles or {}
    present = {r["label"] for r in rows if r.get("profile") and r.get("label") in profiles}  # named by their profile here
    emb = embedder or Embedder(home)
    chunks = {c["n"]: c for c in ma.read_jsonl(folder / "chunks.jsonl")}
    new = []
    for seg in ma.segments(session, home):
        key = (seg.get("chunk"), seg.get("start"))
        if key in done or seg.get("end", 0) - seg.get("start", 0) < MIN_SECONDS:
            continue
        chunk = chunks.get(seg.get("chunk"))
        if chunk is None:
            continue
        pcm, rate = ma.read_wav((folder / chunk["file"]).read_bytes())
        a = max(0, int((seg["start"] - chunk["start"]) * rate))
        b = min(len(pcm) // 2, int((seg["end"] - chunk["start"]) * rate))
        try:
            import numpy as np
            samples = np.frombuffer(pcm[a * 2:b * 2], dtype="<i2").astype(np.float32) / 32768.0
        except ImportError:
            import struct
            samples = [v / 32768.0 for (v,) in struct.iter_unpack("<h", pcm[a * 2:b * 2])]
        vec = emb.embed(samples, rate)
        handle, score = match_profile(vec, profiles)
        short = seg["end"] - seg["start"] < SHORT_SECONDS
        if handle is None and short:
            # a short line too noisy for its profile still joins the nearest voice of this meeting, a person named by
            # their profile here included, rather than becoming a voice of its own (#310)
            handle, score = nearest_present(vec, profiles, present, speakers)
        if handle:
            row = {"chunk": seg["chunk"], "start": seg["start"], "label": handle, "score": score, "profile": True,
                   **({"short": True} if short else {})}
            present.add(handle)
        else:
            label, score = speakers.assign(vec, short=short)
            row = {"chunk": seg["chunk"], "start": seg["start"], "label": label, "score": score, "profile": False,
                   "vec": [round(x, 5) for x in vec], **({"short": True} if short else {})}
        ma.append_jsonl(folder / "speakers.jsonl", row)
        done.add(key)
        if not row["profile"]:
            assigned.add(key)  # assigned above, as the row was made
        new.append(row)
    return new


def learn(session: str, hive: str, hive_root: Path, names: dict[str, str], home: Path | None = None,
          per_person: int = 20) -> dict[str, int]:
    """After a meeting: the voices the meeting named (`names`: S2 → a handle) add their embeddings to that person's
    profile — only for a person whose own consent file is in the hive (enroll refuses the rest). Returns handle → the
    embeddings added."""
    ma = _meeting_audio()
    folder, _ = ma.load_session(session, home)
    by_label: dict[str, list[list[float]]] = {}
    for row in ma.read_jsonl(folder / "speakers.jsonl"):
        if isinstance(row.get("vec"), list) and row.get("label") in names:
            by_label.setdefault(row["label"], []).append(row["vec"])
    added: dict[str, int] = {}
    for label, vectors in by_label.items():
        handle = names[label].strip().lstrip("@").lower()
        consent = read_consent(hive_root, handle) if HANDLE_RE.match(handle) else None
        if consent is None or not consent["valid"]:
            continue
        enroll(home, hive, hive_root, handle, vectors[-per_person:])
        added[handle] = added.get(handle, 0) + len(vectors[-per_person:])
    return added


def labels(session: str, home: Path | None = None) -> dict[tuple, dict]:
    """(chunk, start) → the label row, for the transcript and the participants."""
    ma = _meeting_audio()
    folder, _ = ma.load_session(session, home)
    return {(r.get("chunk"), r.get("start")): r for r in ma.read_jsonl(folder / "speakers.jsonl")}


# ── the transcript per person ───────────────────────────────────────────────────────────────────

UNMAPPED = "_unmapped.md"
LABEL_RE = re.compile(r"^S[0-9]{1,3}$")


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:60] or "guest"


def person_transcripts(session: str, home: Path | None = None, names: dict[str, str] | None = None,
                       consents: dict[str, str] | None = None, roster: set[str] | None = None,
                       scanner=None, title: str | None = None) -> dict:
    """The recording's transcript split by person, for `meetings/transcripts/{meeting}/` at the meeting's level:
    {"files": {name: text}, "left_out": [...], "removed": n}.

    - `names` maps a meeting speaker label (S2) to the person the meeting named for it (a handle, or a guest's name);
      a label that is a handle (their own voice profile) is that person.
    - `consents` is each person's newest answer to the recording (who → yes | no). Everyone in the room agreed when
      the recording started; a person who said no is left out (they still count as present: attendance is not the
      transcript).
    - Voices nobody named go to `_unmapped.md`, and only when nobody said no — one of them may be that person's.
    - Every line goes through `scanner.scan_text` (pii_scan.py): a line with a finding becomes `[removed: kind]`; the
      matched value is never kept."""
    ma = _meeting_audio()
    names = {k: v.strip().lstrip("@") for k, v in (names or {}).items() if isinstance(v, str) and v.strip()}
    refused = {who.lower() for who, answer in (consents or {}).items() if answer == "no"}
    roster = {h.lower() for h in roster or set()}
    groups: dict[str, list[dict]] = {}
    left_out: set[str] = set()
    for row in ma.segments(session, home):
        label = str(row.get("speaker") or "")
        who = names.get(label, label) if label else ""
        if not who or LABEL_RE.match(who):
            if refused:
                left_out.add("voices nobody named (someone said no)")
                continue
            key = UNMAPPED
        elif who.lower() in refused:
            left_out.add(who)
            continue
        elif who.lower() in roster or (HANDLE_RE.match(who) and who == who.lower()):  # a member, by their handle
            key = f"{who.lower()}.md"
        else:
            key = f"guest-{_slug(who)}.md"
        groups.setdefault(key, []).append({**row, "who": who or label or "?"})
    removed = 0
    files: dict[str, str] = {}
    for key, rows in sorted(groups.items()):
        who = "voices nobody named" if key == UNMAPPED else rows[0]["who"]
        shown = f"@{who}" if key != UNMAPPED and not key.startswith("guest-") else who
        lines = [f"# {shown} — {title or session}", "",
                 "Transcribed on the recording machine with everyone's consent at the start; the audio stayed there. "
                 "A person who said no is not in it.", ""]
        scrubbed = []
        for r in rows:  # each utterance is checked on its own, then one voice's utterances read as one turn
            text = str(r.get("text") or "").replace("\n", " ").strip()
            if scanner is not None and scanner.scan_text(text):
                kinds = sorted({kind for _, kind in scanner.scan_text(text)})
                text = f"[removed: {', '.join(kinds)}]"
                removed += 1
            scrubbed.append({**r, "text": text})
        for r in ma.turns(scrubbed):
            text = r["text"]
            s = int(r.get("start", 0))
            speaker = f" ({r['speaker']})" if key == UNMAPPED and r.get("speaker") else ""
            lines.append(f"- [{s // 3600:d}:{s % 3600 // 60:02d}:{s % 60:02d}]{speaker} {text}")
        files[key] = "\n".join(lines) + "\n"
    return {"files": files, "left_out": sorted(left_out), "removed": removed}


def default_scanner(home: Path | None = None):
    """pii_scan.py's scanner (phase-output) with this person's own config — `pii_config` in ~/.neuroflow/user.yaml: their
    ID patterns and participant roster — or its defaults (emails, phone numbers, secrets)."""
    name = "pii_scan"
    if name not in sys.modules:
        spec = importlib.util.spec_from_file_location(name, HERE.parent.parent / "phase-output" / "scripts" / "pii_scan.py")
        module = importlib.util.module_from_spec(spec)
        sys.modules[name] = module
        spec.loader.exec_module(module)
    ps = sys.modules[name]
    config: dict = {}
    try:
        user = (_meeting_audio().neuroflow_home(home) / "user.yaml").read_text(encoding="utf-8")
        m = re.search(r"^pii_config:[ ]*(.+?)[ ]*$", user, re.M)
        if m:
            config = ps.load_config(Path(m.group(1).strip("'\"")).expanduser())
    except (OSError, ps.ConfigError):
        config = {}
    return ps.scanner_from_args(config, None, [], None)


def write_transcripts(session: str, out: Path, home: Path | None = None, **kw) -> dict:
    """person_transcripts written into `out` (`meetings/transcripts/{meeting}/`); returns the file names."""
    got = person_transcripts(session, home, scanner=kw.pop("scanner", None) or default_scanner(home), **kw)
    out.mkdir(parents=True, exist_ok=True)
    for name, text in got["files"].items():
        (out / name).write_text(text, encoding="utf-8", newline="\n")
    return {"written": sorted(got["files"]), "left_out": got["left_out"], "removed": got["removed"], "folder": str(out)}


# ── command line ────────────────────────────────────────────────────────────────────────────────

def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="meeting_voices.py", description="neuroflow live: who spoke, voice profiles")
    p.add_argument("--json", action="store_true")
    p.add_argument("--home", help=argparse.SUPPRESS)
    sub = p.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("consent", help="write or withdraw the person's own voice-profile consent")
    c.add_argument("--hive-root", required=True)
    c.add_argument("--handle", required=True)
    c.add_argument("--given", default="written", choices=("written", "spoken"))
    c.add_argument("--withdraw", action="store_true")
    pr = sub.add_parser("profiles", help="the profiles on this machine for a hive")
    pr.add_argument("--hive", required=True)
    pr.add_argument("--hive-root")
    f = sub.add_parser("forget", help="delete a profile on this machine")
    f.add_argument("--hive", required=True)
    f.add_argument("--handle", required=True)
    lb = sub.add_parser("label", help="label the utterances of a recording")
    lb.add_argument("--session", required=True)
    lb.add_argument("--hive")
    lb.add_argument("--hive-root")
    tr = sub.add_parser("transcripts", help="the transcript per person, at the meeting's close")
    tr.add_argument("--session", required=True)
    tr.add_argument("--out", required=True, help="meetings/transcripts/{meeting}/ at the meeting's level")
    tr.add_argument("--name", action="append", default=[], metavar="S2=HANDLE|NAME", help="a speaker label the meeting named")
    tr.add_argument("--refused", action="append", default=[], metavar="WHO", help="a person who said no to the transcript")
    tr.add_argument("--roster", default="", help="the members' handles, comma-separated")
    tr.add_argument("--title")
    le = sub.add_parser("learn", help="the voices the meeting named add to their consented profiles")
    le.add_argument("--session", required=True)
    le.add_argument("--hive", required=True)
    le.add_argument("--hive-root", required=True)
    le.add_argument("--name", action="append", default=[], metavar="S2=HANDLE")
    try:
        args = p.parse_args(argv)
    except SystemExit as exc:
        return 2 if exc.code else 0
    home = Path(args.home) if args.home else None
    try:
        if args.cmd == "consent":
            result = write_consent(Path(args.hive_root), args.handle, args.given, args.withdraw)
            if args.withdraw:
                hive = Path(args.hive_root).name
                if HIVE_RE.match(hive):
                    result["profile"] = forget(home, hive, args.handle)
        elif args.cmd == "profiles":
            root = Path(args.hive_root) if args.hive_root else None
            result = [{"handle": h, "name": v["name"], "count": v["count"]} for h, v in load_profiles(home, args.hive, root).items()]
        elif args.cmd == "forget":
            result = forget(home, args.hive, args.handle)
        elif args.cmd == "learn":
            ma = _meeting_audio()
            try:
                result = learn(args.session, args.hive, Path(args.hive_root),
                               dict(item.split("=", 1) for item in args.name if "=" in item), home)
            except ma.UsageError as exc:
                raise UsageError(str(exc)) from exc
            except ma.Finding as exc:
                raise Finding(str(exc)) from exc
        elif args.cmd == "transcripts":
            ma = _meeting_audio()
            names = dict(item.split("=", 1) for item in args.name if "=" in item)
            try:
                result = write_transcripts(args.session, Path(args.out), home, names=names,
                                           consents={who.lstrip("@"): "no" for who in args.refused},
                                           roster={h.strip().lstrip("@") for h in args.roster.split(",") if h.strip()},
                                           title=args.title)
            except ma.UsageError as exc:
                raise UsageError(str(exc)) from exc
            except ma.Finding as exc:
                raise Finding(str(exc)) from exc
        else:
            profiles = load_profiles(home, args.hive, Path(args.hive_root) if args.hive_root else None) if args.hive else {}
            ma = _meeting_audio()
            try:
                result = label_session(args.session, home, profiles=profiles)
            except ma.UsageError as exc:
                raise UsageError(str(exc)) from exc
            except ma.Finding as exc:
                raise Finding(str(exc)) from exc
            result = [{k: v for k, v in r.items() if k != "vec"} for r in result]
    except UsageError as exc:
        print(json.dumps({"error": str(exc)}) if args.json else f"meeting_voices: {exc}", file=sys.stderr)
        return 2
    except Finding as exc:
        print(json.dumps({"finding": str(exc)}) if args.json else f"meeting_voices: {exc}")
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
