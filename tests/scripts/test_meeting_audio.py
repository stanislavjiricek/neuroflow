"""meeting_audio.py: sessions, chunks written to survive a crash, idempotent transcription, retention, the chunker
and the check. A temp home, the stub engine; no model, no microphone, no network."""

from __future__ import annotations

import importlib.util
import io
import json
import os
import math
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("meeting_audio", ROOT / "skills" / "phase-meeting" / "scripts" / "meeting_audio.py")
ma = importlib.util.module_from_spec(_spec)
sys.modules["meeting_audio"] = ma
_spec.loader.exec_module(ma)

T0 = datetime(2026, 12, 8, 10, 0, 0, tzinfo=timezone.utc)


def tone(seconds: float, level: float = 0.2, freq: float = 220.0) -> list[float]:
    n = int(seconds * ma.RATE)
    return [level * math.sin(2 * math.pi * freq * i / ma.RATE) for i in range(n)]


def wav(seconds: float, level: float = 0.2) -> bytes:
    return ma.wav_bytes(ma.pcm16(tone(seconds, level)))


class Base(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.home = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def session(self, kind: str = "notes", **kw) -> str:
        return ma.new_session(kind, home=self.home, now=T0, **kw)["id"]

    def side(self, sid: str, n: int, source: str, text: str) -> None:
        (ma.audio_dir(self.home) / sid / "chunks" / source / f"{n:06d}.txt").write_text(text, encoding="utf-8")


class SessionTest(Base):
    def test_a_session_has_an_id_and_lives_on_this_machine(self) -> None:
        sid = self.session(meeting="2026-12-08-lab")
        self.assertEqual(sid, "20261208-100000-notes-2026-12-08-lab")
        info = json.loads((ma.audio_dir(self.home) / sid / "session.json").read_text(encoding="utf-8"))
        self.assertEqual((info["kind"], info["closed"], info["consent"]), ("notes", None, []))
        self.assertTrue(str(ma.audio_dir(self.home)).endswith(str(Path(".neuroflow") / "app" / "audio")))
        self.assertNotEqual(self.session(meeting="2026-12-08-lab"), sid, "a second session the same second gets its own id")

    def test_bad_input(self) -> None:
        with self.assertRaises(ma.UsageError):
            ma.new_session("party", home=self.home)
        with self.assertRaises(ma.UsageError):
            ma.session_dir("../etc", self.home)
        with self.assertRaises(ma.Finding):
            ma.session_dir("20261208-100000-notes", self.home)


class ChunkTest(Base):
    def test_chunks_are_indexed_in_order_with_their_level(self) -> None:
        sid = self.session()
        a = ma.add_chunk(sid, "mic", 0.0, wav(2.0), self.home)
        b = ma.add_chunk(sid, "device", 0.5, wav(1.0, 0.01), self.home)
        self.assertEqual((a["n"], a["file"], a["end"]), (1, "chunks/mic/000001.wav", 2.0))
        self.assertEqual((b["n"], b["source"]), (2, "device"))
        self.assertGreater(a["rms"], b["rms"])
        info = json.loads((ma.audio_dir(self.home) / sid / "session.json").read_text(encoding="utf-8"))
        self.assertEqual(info["sources"], ["mic", "device"])

    def test_wrong_audio_is_refused(self) -> None:
        sid = self.session()
        with self.assertRaises(ma.UsageError):
            ma.add_chunk(sid, "mic", 0, b"not a wav", self.home)
        with self.assertRaises(ma.UsageError):
            ma.add_chunk(sid, "mic", 0, ma.wav_bytes(ma.pcm16(tone(1)), rate=44100), self.home)
        with self.assertRaises(ma.UsageError):
            ma.add_chunk(sid, "speaker", 0, wav(1), self.home)

    def test_a_wav_a_crash_left_without_its_line_is_indexed(self) -> None:
        sid = self.session()
        ma.add_chunk(sid, "mic", 0.0, wav(1.0), self.home)
        folder = ma.audio_dir(self.home) / sid
        (folder / "chunks" / "mic" / "000002.wav").write_bytes(wav(1.5))  # written, then the crash
        with (folder / "chunks.jsonl").open("a", encoding="utf-8") as out:
            out.write('{"n": 3, "source": "mic", "sta')  # a line cut in half
        row = ma.add_chunk(sid, "mic", 2.5, wav(1.0), self.home)
        self.assertEqual(row["n"], 3)
        rows = ma.read_jsonl(folder / "chunks.jsonl")
        self.assertEqual(sorted(r["n"] for r in rows), [1, 2, 3])
        self.assertTrue(next(r for r in rows if r["n"] == 2)["repaired"])

    def test_a_closed_session_takes_no_chunk(self) -> None:
        sid = self.session()
        ma.close_session(sid, self.home, now=T0)
        with self.assertRaises(ma.Finding):
            ma.add_chunk(sid, "mic", 0, wav(1), self.home)


class TranscribeTest(Base):
    def test_each_chunk_once_in_order_and_again_only_what_is_new(self) -> None:
        sid = self.session()
        ma.add_chunk(sid, "mic", 0.0, wav(2), self.home)
        self.side(sid, 1, "mic", "0|1.2|cs|Dobře, začínáme.\n1.3|2|en|Let's start.")
        result = ma.transcribe(sid, "stub", self.home)
        self.assertEqual((result["chunks"], result["segments"], result["engine"]), (1, 2, "stub"))
        self.assertEqual(ma.transcribe(sid, "stub", self.home)["chunks"], 0, "nothing twice")
        ma.add_chunk(sid, "device", 2.0, wav(3), self.home)
        self.side(sid, 2, "device", "Welcome to the lecture.")
        self.assertEqual(ma.transcribe(sid, "stub", self.home)["chunks"], 1)
        segs = ma.segments(sid, self.home)
        self.assertEqual([(s["start"], s["lang"], s["text"]) for s in segs],
                         [(0.0, "cs", "Dobře, začínáme."), (1.3, "en", "Let's start."), (2.0, "", "Welcome to the lecture.")])

    def test_a_chunk_transcribed_again_after_a_crash_counts_once(self) -> None:
        sid = self.session()
        ma.add_chunk(sid, "mic", 0.0, wav(2), self.home)
        self.side(sid, 1, "mic", "first try")
        ma.transcribe(sid, "stub", self.home)
        (ma.audio_dir(self.home) / sid / "state.json").write_text('{"done": []}', encoding="utf-8")  # the mark was lost
        self.side(sid, 1, "mic", "second try")
        ma.transcribe(sid, "stub", self.home)
        self.assertEqual([s["text"] for s in ma.segments(sid, self.home)], ["second try"])

    def test_the_transcript_reads_by_time_or_by_person(self) -> None:
        sid = self.session(title="Lab meeting")
        ma.add_chunk(sid, "mic", 0.0, wav(2), self.home)
        self.side(sid, 1, "mic", "0|1|cs|Ahoj.")
        ma.transcribe(sid, "stub", self.home)
        text = ma.render_transcript(sid, self.home)
        self.assertIn("# Transcript — Lab meeting", text)
        self.assertIn("- [0:00:00] **mic** Ahoj.", text)
        self.assertIn("## mic", ma.render_transcript(sid, self.home, by_person=True))

    def test_auto_without_a_model_says_how_to_get_one(self) -> None:
        sid = self.session()
        with self.assertRaises(ma.Finding) as ctx:
            ma.transcribe(sid, "auto", self.home)
        self.assertIn("models --get parakeet", str(ctx.exception))


class PurgeTest(Base):
    def test_audio_goes_after_the_kept_days_and_an_open_session_stays(self) -> None:
        old = self.session(title="old")
        ma.close_session(old, self.home, now=T0)
        recent = self.session(title="recent")
        ma.close_session(recent, self.home, now=T0 + timedelta(days=6))
        left_open = self.session(title="open")
        now = T0 + timedelta(days=8)
        dry = ma.purge(dry_run=True, home=self.home, now=now)
        self.assertEqual((dry["deleted"], dry["keep_days"]), ([old], 7))
        self.assertTrue((ma.audio_dir(self.home) / old).exists(), "a dry run deletes nothing")
        done = ma.purge(home=self.home, now=now)
        self.assertEqual(done["deleted"], [old])
        self.assertFalse((ma.audio_dir(self.home) / old).exists())
        self.assertTrue((ma.audio_dir(self.home) / recent).exists())
        self.assertEqual(done["open_for_a_week"], [left_open])
        (self.home / ".neuroflow" / "user.yaml").write_text("meeting_audio_keep_days: 1\n", encoding="utf-8")
        self.assertEqual(ma.purge(dry_run=True, home=self.home, now=now)["deleted"], [recent])


class ChunkerTest(unittest.TestCase):
    def chunker(self):
        got = []
        return got, ma.Chunker(lambda start, frames: got.append((round(start, 1), round(len(frames) / ma.RATE, 1))))

    def test_cut_at_a_pause_after_the_minimum_and_at_the_maximum(self) -> None:
        got, c = self.chunker()
        speech, pause = tone(0.1), [0.0] * (ma.RATE // 10)
        for _ in range(90):  # 9 s of speech
            c.feed(speech)
        for _ in range(7):  # a pause of 0.3 s ends the chunk; the rest starts the next one
            c.feed(pause)
        self.assertEqual(got, [(0.0, 9.3)])
        for _ in range(310):  # 31 s with no pause: cut at 20
            c.feed(speech)
        self.assertEqual(got[1], (9.3, 20.0))
        for _ in range(50):  # the speech left ends at the next pause; silence only is never a chunk
            c.feed(pause)
        c.flush()
        self.assertEqual(got[2], (29.3, 11.7))
        self.assertEqual(len(got), 3)

    def test_a_short_utterance_is_its_own_chunk(self) -> None:
        got, c = self.chunker()
        for _ in range(15):  # 1.5 s, then a pause: live shows it at once
            c.feed(tone(0.1))
        for _ in range(5):
            c.feed([0.0] * (ma.RATE // 10))
        self.assertEqual(got, [(0.0, 1.8)])

    def test_a_quiet_microphone_still_cuts_at_its_pauses(self) -> None:
        # speech at about -50 dBFS over a room at about -80: under any fixed -45 dBFS threshold, yet clearly speech
        got, c = self.chunker()
        speech, room = tone(0.1, level=0.0045), tone(0.1, level=0.00014)
        for _ in range(10):
            c.feed(room)
        for _ in range(30):
            c.feed(speech)
        for _ in range(6):
            c.feed(room)
        self.assertEqual(got, [(0.0, 4.3)])

    def test_a_silent_device_channel_makes_no_chunk(self) -> None:
        got, c = self.chunker()
        for _ in range(300):  # 30 s of digital silence (nothing playing)
            c.feed([0.0] * (ma.RATE // 10))
        c.flush()
        self.assertEqual(got, [])



class RecordTest(Base):
    def test_record_transcribes_as_it_goes_and_cleans_up(self) -> None:
        sid = self.session(title="Lecture")
        for n, text in ((1, "First point."), (2, "Second point.")):
            (ma.audio_dir(self.home) / sid / "chunks" / "mic").mkdir(parents=True, exist_ok=True)
            self.side(sid, n, "mic", text)
        speech, pause = tone(0.1), [0.0] * (ma.RATE // 10)
        frames = [speech] * 20 + [pause] * 5 + [speech] * 20 + [pause] * 5
        out = io.StringIO()
        result = ma.record(sid, ["mic"], None, self.home, out=out, transcribe_live=True, frames={"mic": iter(frames)},
                           engine=ma.StubEngine())
        self.assertEqual(result["chunks"], {"mic": 2})
        self.assertEqual(result["segments"], 2)
        lines = out.getvalue().splitlines()
        self.assertIn("recording mic into", lines[0])
        self.assertEqual(lines[1:], ["[0:00] mic    First point.", "[0:02] mic    Second point."])
        self.assertFalse(ma.live_path(self.home).exists(), "the band's file goes with the recorder")

    def test_a_stalled_device_never_shifts_the_times_after_it(self) -> None:
        # #313: a recorder that stopped getting sound for minutes stamped everything after it minutes early; the gap
        # is now counted, the chunk so far ends, and the next words carry the clock's time
        sid = self.session(title="Lab meeting")
        speech, pause = tone(0.1), [0.0] * (ma.RATE // 10)
        frames = [speech] * 20 + [pause] * 5 + [speech] * 20 + [pause] * 5
        ticks = iter([0.0] * 26 + [32.6] * 100)  # the clock: 2.5 s of sound, then 30 s passed with none
        seen = []
        result = ma.record(sid, ["mic"], None, self.home, out=io.StringIO(), frames={"mic": iter(frames)},
                           engine=ma.StubEngine(), clock=lambda: next(ticks), on_chunk=lambda source, row: seen.append(row["start"]))
        self.assertEqual(result["chunks"], {"mic": 2})
        self.assertGreaterEqual(result["lost"]["mic"], 29.0)
        starts = [c["start"] for c in ma.read_jsonl(ma.audio_dir(self.home) / sid / "chunks.jsonl")]
        self.assertEqual(starts[0], 0.0)
        self.assertGreater(starts[1], 30.0, "the second chunk is where the clock says it was said")
        self.assertEqual(seen, starts, "each chunk is told to the listener (the app's transcriber wakes)")

    def test_a_reader_holding_the_status_file_never_ends_a_recording(self) -> None:
        # Windows refuses to replace live.json while the mod or the app reads it (#304): the write is tried again,
        # then skipped, and the recording goes on to its end.
        from unittest import mock
        sid = self.session(title="Lab meeting")
        speech, pause = tone(0.1), [0.0] * (ma.RATE // 10)
        frames = [speech] * 20 + [pause] * 5 + [speech] * 20 + [pause] * 5
        real = os.replace

        def held(src, dst, *args, **kwargs):
            if Path(dst).name == "live.json":
                raise PermissionError(5, "Access is denied")
            return real(src, dst, *args, **kwargs)

        with mock.patch.object(ma.os, "replace", held), mock.patch.object(ma.time, "sleep", lambda s: None):
            result = ma.record(sid, ["mic"], None, self.home, out=io.StringIO(), transcribe_live=False,
                               frames={"mic": iter(frames)}, engine=ma.StubEngine())
        self.assertEqual(result["chunks"], {"mic": 2})
        self.assertEqual(result["errors"], [])
        self.assertEqual([p.name for p in ma.live_path(self.home).parent.glob(".*.tmp")], [])

    def test_a_session_read_waits_out_a_replace(self) -> None:
        # Windows CI: a window asked about a recording the moment session.json was being replaced, and got a 500
        from unittest import mock
        sid = self.session(title="Lab meeting")
        real, calls = ma.read_json, {"n": 0}

        def held(path, default):
            if Path(path).name == "session.json" and calls["n"] < 2:
                calls["n"] += 1
                return default  # PermissionError while another thread replaces it
            return real(path, default)
        with mock.patch.object(ma, "read_json", held), mock.patch.object(ma.time, "sleep", lambda s: None):
            path, info = ma.load_session(sid, self.home)
        self.assertEqual(info["title"], "Lab meeting")
        with self.assertRaises(ma.Finding):
            ma.load_session("20261214-000000-nothing-here", self.home)

    def test_a_status_write_waits_for_a_reader_and_an_important_one_says_so(self) -> None:
        from unittest import mock
        path = self.home / "x" / "state.json"
        real, calls = os.replace, {"n": 0}

        def busy_twice(src, dst, *args, **kwargs):
            calls["n"] += 1
            if calls["n"] <= 2:
                raise PermissionError(5, "Access is denied")
            return real(src, dst, *args, **kwargs)

        with mock.patch.object(ma.os, "replace", busy_twice), mock.patch.object(ma.time, "sleep", lambda s: None):
            self.assertTrue(ma.write_json(path, {"a": 1}))
        self.assertEqual(json.loads(path.read_text(encoding="utf-8")), {"a": 1})
        with mock.patch.object(ma.os, "replace", side_effect=PermissionError(5, "denied")), \
                mock.patch.object(ma.time, "sleep", lambda s: None):
            self.assertFalse(ma.write_json(path, {"a": 2}, best_effort=True))
            with self.assertRaises(PermissionError):
                ma.write_json(path, {"a": 3})
        self.assertEqual(json.loads(path.read_text(encoding="utf-8")), {"a": 1})
        self.assertEqual(list(path.parent.glob(".*.tmp")), [])

    def test_stop_ends_a_running_recorder(self) -> None:
        import threading
        sid = self.session()
        speech = tone(0.1)

        def endless():
            while True:
                time.sleep(0.01)
                yield speech
        box = {}
        t = threading.Thread(target=lambda: box.update(r=ma.record(sid, ["mic"], 30, self.home, out=io.StringIO(),
                                                                   frames={"mic": endless()}, engine=ma.StubEngine())))
        t.start()
        deadline = time.time() + 5
        while not ma.live_path(self.home).exists() and time.time() < deadline:
            time.sleep(0.05)
        live = json.loads(ma.live_path(self.home).read_text(encoding="utf-8"))
        self.assertEqual((live["session"], live["state"]), (sid, "recording"))
        ma.stop_session(sid, self.home)
        t.join(10)
        self.assertFalse(t.is_alive())
        self.assertLess(box["r"]["seconds"], 10)
        self.assertFalse((ma.audio_dir(self.home) / sid / "stop").exists())


class CaptureTest(unittest.TestCase):
    def backends(self, system: str, have: set[str], arm: bool = False, emulated: bool = False) -> dict:
        m = {"system": system, "arm_host": arm, "emulated": emulated}
        return ma.capture_backends(m, has=lambda name: name in have)

    def test_every_platform_records_the_microphone_through_portaudio(self) -> None:
        for system in ("Windows", "Linux", "Darwin"):
            self.assertTrue(self.backends(system, {"sounddevice"})["mic"], system)
        self.assertTrue(self.backends("Windows", {"sounddevice"}, arm=True)["mic"])
        missing = self.backends("Linux", set())
        self.assertFalse(missing["mic"])
        self.assertIn("pip install sounddevice", missing["how_mic"])

    def test_the_device_sound_where_a_loopback_exists_and_how_elsewhere(self) -> None:
        both = {"sounddevice", "soundcard"}
        self.assertTrue(self.backends("Windows", both)["device"])
        self.assertTrue(self.backends("Linux", both)["device"])
        mac = self.backends("Darwin", both)
        self.assertFalse(mac["device"])
        self.assertIn("app", mac["note"])
        arm = self.backends("Windows", both, arm=True)
        self.assertFalse(arm["device"], "soundcard crashes in a native Windows ARM64 Python")
        self.assertIn("app", arm["note"])
        self.assertTrue(self.backends("Windows", both, arm=True, emulated=True)["device"])
        self.assertIn("pip install soundcard", self.backends("Linux", {"sounddevice"})["note"])



class CheckTest(Base):
    def test_check_answers_without_the_engine_and_names_what_is_missing(self) -> None:
        result = ma.check(self.home)
        self.assertIn("machine", result)
        names = [m["what"] for m in result["missing"]]
        self.assertTrue(any("model parakeet" in n for n in names))
        self.assertTrue(any("model vad" in n for n in names))
        self.assertFalse(result["ready"])
        out = io.StringIO()
        with redirect_stdout(out):
            code = ma.main(["--home", str(self.home), "--json", "check"])
        self.assertEqual(code, 1)
        self.assertIn('"missing"', out.getvalue())

    def test_a_model_is_downloaded_only_with_yes(self) -> None:
        with self.assertRaises(ma.Finding):
            ma.get_model("vad", yes=False, home=self.home)
        with self.assertRaises(ma.UsageError):
            ma.get_model("nonsense", yes=True, home=self.home)

        class Resp(io.BytesIO):
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False
        got = ma.get_model("vad", yes=True, home=self.home, opener=lambda url, timeout: Resp(b"onnx"))
        self.assertEqual(got["action"], "downloaded")
        self.assertEqual((ma.models_dir(self.home) / "silero_vad.onnx").read_bytes(), b"onnx")
        self.assertEqual(ma.get_model("vad", yes=True, home=self.home)["action"], "present")
        self.assertTrue(next(m for m in ma.catalog(self.home) if m["name"] == "vad")["installed"])

    def test_the_cli(self) -> None:
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(ma.main(["--home", str(self.home), "--json", "new", "--kind", "lecture", "--title", "Talk"]), 0)
        sid = json.loads(out.getvalue())["id"]
        self.assertTrue(sid.endswith("-lecture-talk"))
        self.assertEqual(ma.main(["--home", str(self.home), "transcribe", "--session", "bad id"]), 2)
        self.assertEqual(ma.main(["--home", str(self.home), "nosuchcommand"]), 2)


class SpeechTextTest(unittest.TestCase):
    """What the voice reads, and transcripts as turns rather than the recogniser's pieces."""

    def test_speakable_reads_no_markdown(self) -> None:
        text = ("## Tasks\n\n**Three** tasks wait:\n- *Write* the abstract (`paper/abstract.md`)\n"
                "- [Hive meeting](https://example.org/x) on Tuesday\n1. First\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n"
                "```python\nx = 1\n```\nDone")
        self.assertEqual(ma.speakable(text), "Tasks. Three tasks wait: Write the abstract (paper/abstract.md). "
                                             "Hive meeting on Tuesday. First. a, b. 1, 2. Done.")
        self.assertEqual(ma.speakable(""), "")
        self.assertEqual(ma.first_sentences("One. Two! Three? Four.", 2), "One. Two!")
        self.assertTrue(ma.first_sentences("word " * 200, 3, 50).endswith("…"))

    def test_turns_join_one_voice(self) -> None:
        rows = [{"start": 0.0, "end": 1.0, "text": "So the data", "speaker": "S1", "source": "mic"},
                {"start": 2.5, "end": 3.0, "text": "from the pilot.", "speaker": "S1", "source": "mic"},
                {"start": 3.2, "end": 4.0, "text": "Good.", "speaker": "S2", "source": "mic"},
                {"start": 9.0, "end": 9.5, "text": "And then?", "speaker": "S2", "source": "mic"},
                {"start": 9.8, "end": 10.0, "text": " ", "speaker": "S2", "source": "mic"},
                {"start": 10.6, "end": 11.0, "text": "unlabelled", "speaker": None, "source": "mic"},
                {"start": 11.3, "end": 11.6, "text": "split", "speaker": None, "source": "mic"},
                {"start": 13.0, "end": 13.4, "text": "later", "speaker": None, "source": "mic"}]
        got = [(t["speaker"], t["text"], t["start"], t["end"]) for t in ma.turns(rows)]
        self.assertEqual(got, [("S1", "So the data from the pilot.", 0.0, 3.0), ("S2", "Good.", 3.2, 4.0),
                               ("S2", "And then?", 9.0, 9.5), (None, "unlabelled split", 10.6, 11.6), (None, "later", 13.0, 13.4)])
        self.assertEqual(rows[0]["text"], "So the data", "the rows are not changed")


class VoiceTest(Base):
    """The voice without a model: names, the language lookup, the phrase bank with a fake speaker, a clip heard."""

    def install(self, name: str) -> None:
        d = ma.models_dir(self.home) / f"vits-piper-{name}"
        d.mkdir(parents=True)
        (d / "tokens.txt").write_text("a 1", encoding="utf-8")

    def test_a_voice_is_a_named_piper_model_and_nothing_else(self) -> None:
        spec = ma.model_spec("voice:en_US-lessac-medium-int8")
        self.assertTrue(spec["url"].endswith("/tts-models/vits-piper-en_US-lessac-medium-int8.tar.bz2"))
        self.assertEqual(spec["check"], "vits-piper-en_US-lessac-medium-int8/tokens.txt")
        for bad in ("voice:../../x", "voice:en_US-lessac", "voice:en-lessac-medium", "voice:"):
            with self.assertRaises(ma.UsageError):
                ma.model_spec(bad)
        with self.assertRaises(ma.Finding):
            ma.get_model("voice:en_US-lessac-medium", False, self.home)

    def test_the_voice_for_a_language(self) -> None:
        self.install("en_US-lessac-medium-int8")
        self.install("de_DE-thorsten-medium")
        self.assertEqual(ma.voice_for("en", self.home), "en_US-lessac-medium-int8")
        self.assertEqual(ma.voice_for("de-DE", self.home), "de_DE-thorsten-medium")
        self.assertEqual(ma.voice_for("de_AT", self.home), "de_DE-thorsten-medium", "the language when the region differs")
        self.assertIsNone(ma.voice_for("fr", self.home))
        self.assertIsNone(ma.voice_for(None, self.home))

    def test_the_phrase_bank_keeps_only_known_keys_in_the_voices_language(self) -> None:
        self.install("de_DE-thorsten-medium")
        said = []

        class Fake:
            def say(self, text, name):
                said.append((text, name))
                return ma.wav_bytes(ma.pcm16([0.0] * 160))
        got = ma.prepare_voice("de_DE-thorsten-medium", {"written": "Geschrieben.", "evil": "x", "done": ""}, self.home, Fake())
        self.assertEqual(got["phrases"], ["written"])
        self.assertEqual(said, [("Geschrieben.", "de_DE-thorsten-medium")])
        self.assertIsNotNone(ma.phrase_wav("written", "de", self.home))
        self.assertIsNone(ma.phrase_wav("done", "de", self.home), "a key it lacks is never spoken in another language")
        self.assertIsNone(ma.phrase_wav("written", "fr", self.home))
        with self.assertRaises(ma.UsageError):
            ma.prepare_voice("../x", None, self.home, Fake())

    def test_a_clip_is_heard_without_a_trace(self) -> None:
        ma.StubEngine.heard.append("neuroflow next item")
        try:
            got = ma.hear(wav(1.0), ma.StubEngine())
        finally:
            ma.StubEngine.heard.clear()
        self.assertEqual((got["text"], got["seconds"]), ("neuroflow next item", 1.0))
        self.assertFalse(ma.audio_dir(self.home).exists())
        with self.assertRaises(ma.UsageError):
            ma.hear(wav(16.0), ma.StubEngine())


if __name__ == "__main__":
    unittest.main()
