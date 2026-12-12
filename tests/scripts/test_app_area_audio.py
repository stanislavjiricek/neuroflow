"""The app's audio area (neuroflow live, notes by voice): a session, chunks POSTed by the browser, the background
transcriber, stop, each person's own consent, and a shared screen that may only read. A real server, a temp home,
the stub engine (a chunk's text comes from a .txt beside its WAV); no model, no microphone, no network."""

from __future__ import annotations

import base64
import importlib.util
import math
import shutil
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("app_fixtures", HERE / "app_fixtures.py")
fx = importlib.util.module_from_spec(_spec)
sys.modules["app_fixtures"] = fx
_spec.loader.exec_module(fx)

app_server = fx.load("app_server")
ma = fx.load("app_data").script("meeting_audio")


def no_claude(*_args, **_kwargs):
    raise AssertionError("no claude run here")


def wav64(seconds: float) -> str:
    samples = [0.2 * math.sin(2 * math.pi * 220 * i / ma.RATE) for i in range(int(seconds * ma.RATE))]
    return base64.b64encode(ma.wav_bytes(ma.pcm16(samples))).decode("ascii")


@unittest.skipUnless(shutil.which("git"), "needs git")
class AudioAreaTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.world = fx.make_world(Path(self._tmp.name))
        self.home = self.world["home"]
        self.app = app_server.App(self.home, root=self.world["project"], runner=no_claude, agent=None, sync=False,
                                  sig_ttl=0.0)
        self.area = sys.modules["app_area_audio"]
        self.area.ENGINE = "stub"
        self.app.start(port=0)
        self.client = fx.Client(self.app.port, self.app.token, self.app.default_ctx.id)

    def tearDown(self) -> None:
        self.area.ENGINE = "auto"
        self.app.close()
        self._tmp.cleanup()

    def new(self, **body) -> str:
        status, data = self.client.post("/api/audio/session", {"kind": "notes", "title": "Lecture", **body})
        self.assertEqual(status, 200, data)
        return data["id"]

    def say(self, sid: str, n: int, text: str, source: str = "mic") -> None:
        """What the stub engine will hear in chunk n (written before the chunk arrives, so no race)."""
        fx.write(ma.audio_dir(self.home) / sid / "chunks" / source / f"{n:06d}.txt", text)

    def chunk(self, sid: str, start: float, seconds: float = 2.0, source: str = "mic", client=None) -> tuple[int, dict]:
        return (client or self.client).post("/api/audio/chunk", {"session": sid, "source": source, "start": start,
                                                                  "wav": wav64(seconds)})

    def until(self, sid: str, test, timeout: float = 10.0) -> dict:
        end = time.monotonic() + timeout
        while True:
            status, data = self.client.get(f"/api/audio/session?id={sid}")
            self.assertEqual(status, 200, data)
            if test(data) or time.monotonic() > end:
                return data
            time.sleep(0.05)

    def test_check_answers_without_the_engine(self) -> None:
        status, data = self.client.get("/api/audio/check")
        self.assertEqual(status, 200, data)
        self.assertFalse(data["ready"], "a temp home has no model")
        self.assertTrue(any("parakeet" in m["what"] for m in data["missing"]))
        self.assertIn("capture", data)

    def test_chunks_are_transcribed_in_order_as_they_arrive(self) -> None:
        sid = self.new()
        self.say(sid, 1, "0|1.5|en|Today: the oddball paradigm.")
        self.say(sid, 2, "0|2|en|Deviants are rare.")
        for n, start in ((1, 0.0), (2, 2.0)):
            status, data = self.chunk(sid, start)
            self.assertEqual(status, 200, data)
            self.assertEqual(data["chunk"]["n"], n)
        data = self.until(sid, lambda d: len(d["segments"]) == 2 and not d["behind"])
        self.assertEqual([s["text"] for s in data["segments"]], ["Today: the oddball paradigm.", "Deviants are rare."])
        self.assertEqual(data["segments"][1]["start"], 2.0)
        self.assertEqual(data["chunks"], 2)

    def test_a_chunk_that_failed_once_is_tried_again_within_a_second(self) -> None:
        m = self.area.ma()
        real, failed = m.transcribe, []

        def flaky(*args, **kwargs):  # a file another process holds a moment, as Windows does
            if not failed:
                failed.append(True)
                raise OSError("the chunk is in use by another process")
            return real(*args, **kwargs)
        m.transcribe = flaky
        try:
            sid = self.new()
            self.say(sid, 1, "Held a moment, then heard.")
            self.chunk(sid, 0.0)
            data = self.until(sid, lambda d: len(d["segments"]) == 1 and d["error"] is None, timeout=5.0)
        finally:
            m.transcribe = real
        self.assertEqual(failed, [True], "the first try failed")
        self.assertEqual([s["text"] for s in data["segments"]], ["Held a moment, then heard."], "the retry came in seconds")
        self.assertIsNone(data["error"], "a success clears the error")
        t = self.area.transcriber(self.app)
        now = time.monotonic()
        for tries, wait in ((1, 0.5), (3, 2.0), (12, 60.0)):
            t.errors["s-x"] = (now, "x", tries)
            self.assertAlmostEqual(t.retry_in("s-x"), wait, delta=0.2)
        t.errors.pop("s-x")
        self.assertEqual(t.retry_in("s-x"), 0.0)

    def test_stop_closes_the_session_once_the_last_chunk_is_transcribed(self) -> None:
        sid = self.new()
        self.say(sid, 1, "The end.")
        self.chunk(sid, 0.0)
        status, data = self.client.post("/api/audio/stop", {"session": sid})
        self.assertEqual(status, 200, data)
        data = self.until(sid, lambda d: d["session"]["closed"])
        self.assertTrue(data["session"]["closed"])
        self.assertEqual([s["text"] for s in data["segments"]], ["The end."], "nothing lost at the stop")
        self.assertEqual(self.chunk(sid, 2.0)[0], 409, "a closed session takes no chunk")

    def test_bad_chunks_are_refused(self) -> None:
        sid = self.new()
        self.assertEqual(self.chunk(sid, 0.0, seconds=21.0)[0], 413, "over 20 s")
        self.assertEqual(self.client.post("/api/audio/chunk", {"session": sid, "source": "mic", "start": 0,
                                                               "wav": "not base64!"})[0], 400)
        self.assertEqual(self.chunk(sid, 0.0, source="speaker")[0], 400)
        self.assertEqual(self.client.post("/api/audio/chunk", {"session": sid, "source": "mic", "start": True,
                                                               "wav": wav64(1)})[0], 400)
        self.assertEqual(self.chunk("20261208-100000-notes-nobody", 0.0)[0], 404)
        self.assertEqual(self.chunk("../../etc", 0.0)[0], 400)
        self.assertEqual(self.client.post("/api/audio/session", {"kind": "podcast"})[0], 400)

    def test_each_person_answers_for_themselves(self) -> None:
        fx.write(self.world["hive"] / "meetings" / "2026-12-08-weekly.md", "---\ntitle: Weekly\nlevel: hive\n---\n")
        sid = self.new(kind="meeting", level="hive:example-lab-hive", meeting="2026-12-08-weekly.md")
        status, data = self.client.post("/api/audio/consent", {"session": sid, "who": "ben", "how": "tap", "answer": "yes"})
        self.assertEqual(status, 200, data)
        self.assertEqual(data["consent"]["who"], "ana", "a tap is the person at this window, whatever the body says")
        status, data = self.client.post("/api/audio/consent", {"session": sid, "who": "Guest Speaker", "how": "voice",
                                                               "answer": "yes"})
        self.assertEqual(status, 200, data)
        self.assertEqual((data["consent"]["who"], data["consent"]["recorded_by"]), ("Guest Speaker", "ana"))
        self.assertEqual(self.client.post("/api/audio/consent", {"session": sid, "who": "x", "how": "nod",
                                                                 "answer": "yes"})[0], 400)
        info = ma.load_session(sid, self.home)[1]
        self.assertEqual([c["who"] for c in info["consent"]], ["ana", "Guest Speaker"])

    def test_a_shared_screen_reads_but_never_records(self) -> None:
        sid = self.new()
        screen = fx.Client(self.app.port, self.app.token, app_server.register_context(self.home, self.world["project"], True))
        self.assertEqual(screen.post("/api/audio/session", {"kind": "notes"})[0], 403)
        self.assertEqual(self.chunk(sid, 0.0, client=screen)[0], 403)
        self.assertEqual(screen.post("/api/audio/stop", {"session": sid})[0], 403)
        self.assertEqual(screen.post("/api/audio/consent", {"session": sid, "how": "tap", "answer": "yes"})[0], 403)
        self.assertEqual(screen.get(f"/api/audio/session?id={sid}")[0], 200)


if __name__ == "__main__":
    unittest.main()
