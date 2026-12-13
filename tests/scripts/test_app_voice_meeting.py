"""A team meeting by voice in the app (plan-live-audio phase 2): a meeting recording, the extractor's proposals (a
fake claude process), a yes that writes the same live event a typed line writes (a task in the hive inbox), a no,
the digest as live events everyone syncs, REC and each person's own consent as live lines, and a shared screen that
may only read. A real server, a temp home, local bare repositories; the stub speech engine; never a real claude."""

from __future__ import annotations

import base64
import importlib.util
import json
import math
import queue
import shutil
import sys
import tempfile
import time
import unittest
from datetime import date, datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("app_fixtures", HERE / "app_fixtures.py")
fx = importlib.util.module_from_spec(_spec)
sys.modules["app_fixtures"] = fx
_spec.loader.exec_module(fx)

app_server = fx.load("app_server")
ma = fx.load("app_data").script("meeting_audio")

HIVE = "hive:example-lab-hive"
FILE = "2026-12-03-lab.md"
NOW = datetime(2026, 12, 3, 10, 5).timestamp()
MEETING = """---
title: Lab meeting
date: 2026-12-03T10:00:00
level: hive
---

## Agenda

### Updates

- @ana: preprocessing

### Tensions

- Which reference for the ERP? — @ben

## Notes

## Decisions

## Action Items
"""
MEMBERS = "| name | handle |\n|---|---|\n| Ana Example | ana |\n| Ben Example | ben |\n"


def no_claude(*_args, **_kwargs):
    raise AssertionError("no claude -p job here")


class FakeProc:
    """`claude -p --input-format stream-json`: every message gets the same answer, as one `result` line."""

    def __init__(self, answer: dict) -> None:
        self.answer, self.out, self.dead, self.sent = answer, queue.Queue(), False, []
        proc = self

        class In:
            def write(self, text: str) -> None:
                proc.sent.append(json.loads(text)["message"]["content"])
                proc.out.put(json.dumps({"type": "result", "result": json.dumps(proc.answer), "is_error": False}) + "\n")

            def flush(self) -> None:
                pass

            def close(self) -> None:
                proc.dead = True
                proc.out.put(None)
        self.stdin = In()

    @property
    def stdout(self):
        while (line := self.out.get()) is not None:
            yield line

    def poll(self):
        return 0 if self.dead else None

    def wait(self, timeout=None):
        return 0

    def kill(self) -> None:
        self.dead = True


def wav64(seconds: float = 1.0) -> str:
    samples = [0.2 * math.sin(2 * math.pi * 220 * i / ma.RATE) for i in range(int(seconds * ma.RATE))]
    return base64.b64encode(ma.wav_bytes(ma.pcm16(samples))).decode("ascii")


@unittest.skipUnless(shutil.which("git"), "needs git")
class VoiceMeetingTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.world = fx.make_world(Path(self._tmp.name), live=True)
        self.hive = self.world["hive"]
        fx.write(self.hive / "meetings" / FILE, MEETING)
        fx.write(self.hive / "members.md", MEMBERS)
        fx.git(self.hive, "add", "-A")
        fx.git(self.hive, "commit", "-q", "-m", "meeting")
        fx.git(self.hive, "push", "-q", "origin", "main")
        self.home = self.world["home"]
        self.app = app_server.App(self.home, root=self.world["project"], runner=no_claude, agent=None, sync=False,
                                  sig_ttl=0.0, clock=lambda: NOW)
        self.app.data._today = date(2026, 12, 3)
        self.area = sys.modules.get("app_area_audio")
        self.procs: list[FakeProc] = []
        self.answer = {"stop": None, "digest": ["Ana finished the preprocessing."],
                       "proposals": [{"kind": "task", "text": "Rerun the ICA for subject 7", "owner": "@ana", "due": "2026-12-04"},
                                     {"kind": "decision", "text": "Average reference for the main analysis"}]}
        self.app.start(port=0)
        self.area = sys.modules["app_area_audio"]
        self.area.ENGINE = "stub"
        self.area.SPAWN = lambda argv, cwd=None: self.procs.append(FakeProc(self.answer)) or self.procs[-1]
        self.client = fx.Client(self.app.port, self.app.token, self.app.default_ctx.id)

    def tearDown(self) -> None:
        self.area.ENGINE = "auto"
        self.area.SPAWN = None
        self.area.VOICES = "auto"
        self.app.close()
        self._tmp.cleanup()

    def until(self, path: str, test, timeout: float = 15.0):
        end = time.monotonic() + timeout
        while True:
            status, data = self.client.get(path)
            self.assertEqual(status, 200, data)
            if test(data) or time.monotonic() > end:
                return data
            time.sleep(0.05)

    def record(self) -> str:
        status, data = self.client.post("/api/audio/session", {"kind": "meeting", "level": HIVE, "meeting": FILE})
        self.assertEqual(status, 200, data)
        sid = data["id"]
        folder = ma.audio_dir(self.home) / sid / "chunks" / "mic"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "000001.txt").write_text("Ana, can you rerun the ICA for subject 7 by tomorrow?", encoding="utf-8")
        (folder / "000002.txt").write_text("Yes. And we use the average reference.", encoding="utf-8")
        for n in (1, 2):
            self.assertEqual(self.client.post("/api/audio/chunk", {"session": sid, "source": "mic", "start": float(n), "wav": wav64()})[0], 200)
        return sid

    def test_a_meeting_recording_proposes_and_a_yes_writes_the_live_line(self) -> None:
        sid = self.record()
        live = self.until(f"/api/audio/live?id={sid}", lambda d: len(d["state"]["proposals"]) == 2)
        props = {p["kind"]: p for p in live["state"]["proposals"]}
        self.assertEqual(props["task"]["owner"], "ana")
        self.assertEqual(props["task"]["status"], "pending")
        self.assertEqual(live["meeting"], {"level": HIVE, "file": FILE})
        self.assertIn("Which reference for the ERP?", self.procs[0].sent[0], "the tick sends the meeting's tensions")
        # the digest is a live event of the person recording: everyone's app shows it after a sync
        state = self.until(f"/api/meetings/live?level={HIVE}&file={FILE}", lambda d: d.get("digest"))
        self.assertEqual([d["text"] for d in state["digest"]], ["Ana finished the preprocessing."])
        # a yes: the same live action a typed line writes, and its task in the hive inbox
        status, out = self.client.post("/api/audio/proposal", {"session": sid, "id": props["task"]["id"], "action": "accept",
                                                               "owner": "ben", "due": "2026-12-05"})
        self.assertEqual(status, 200, out)
        self.assertTrue(out["event"].startswith("ana:"))
        self.assertIn("task", out)
        task_files = list((self.hive / "tasks" / "inbox").glob("rerun-the-ica*.md"))
        self.assertEqual(len(task_files), 1)
        self.assertIn("owner: ben", task_files[0].read_text(encoding="utf-8"))
        # a no: nothing written; asked twice: 409
        self.assertEqual(self.client.post("/api/audio/proposal", {"session": sid, "id": props["decision"]["id"], "action": "dismiss"})[0], 200)
        self.assertEqual(self.client.post("/api/audio/proposal", {"session": sid, "id": props["decision"]["id"], "action": "accept"})[0], 409)
        state = self.client.get(f"/api/meetings/live?level={HIVE}&file={FILE}")[1]
        self.assertEqual([a["text"] for a in state["actions"]], ["Rerun the ICA for subject 7 → @ben due:2026-12-05"])
        self.assertEqual(state["decisions"], [])
        live = self.client.get(f"/api/audio/live?id={sid}")[1]
        self.assertEqual({p["kind"]: p["status"] for p in live["state"]["proposals"]}, {"task": "accepted", "decision": "dismissed"})

    def test_rec_and_each_persons_own_consent_are_live_lines(self) -> None:
        for body in ({"kind": "recording", "on": True}, {"kind": "consent", "text": "yes"}):
            status, out = self.client.post("/api/meetings/live", {"level": HIVE, "file": FILE, **body})
            self.assertEqual(status, 200, out)
        self.assertEqual(self.client.post("/api/meetings/live", {"level": HIVE, "file": FILE, "kind": "consent", "text": "maybe"})[0], 400)
        state = self.client.get(f"/api/meetings/live?level={HIVE}&file={FILE}")[1]
        self.assertEqual(state["recording"]["by"], "ana")
        self.assertEqual([(c["who"], c["answer"], c["how"]) for c in state["consents"]], [("ana", "yes", "tap")])
        self.client.post("/api/meetings/live", {"level": HIVE, "file": FILE, "kind": "recording", "on": False})
        self.assertIsNone(self.client.get(f"/api/meetings/live?level={HIVE}&file={FILE}")[1]["recording"])

    def test_a_meeting_recording_needs_a_meeting_and_a_shared_screen_only_reads(self) -> None:
        self.assertEqual(self.client.post("/api/audio/session", {"kind": "meeting", "level": HIVE, "meeting": "nope.md"})[0], 404)
        self.assertEqual(self.client.post("/api/audio/session", {"kind": "meeting"})[0], 400)
        sid = self.record()
        live = self.until(f"/api/audio/live?id={sid}", lambda d: len(d["state"]["proposals"]) == 2)
        screen = fx.Client(self.app.port, self.app.token, app_server.register_context(self.home, self.world["project"], True))
        self.assertEqual(screen.post("/api/audio/proposal", {"session": sid, "id": live["state"]["proposals"][0]["id"], "action": "accept"})[0], 403)
        self.assertEqual(screen.get(f"/api/audio/live?id={sid}")[0], 200)

    def test_voices_are_named_by_consented_profiles_and_people_heard_join(self) -> None:
        mv = fx.load("app_data").script("meeting_voices")
        ben, other = [0.0, 1.0, 0.0], [1.0, 0.0, 0.0]
        mv.write_consent(self.hive, "ben", "spoken")
        mv.enroll(self.home, "example-lab-hive", self.hive, "ben", [ben])
        with self.assertRaises(mv.Finding):  # no consent file of ana's: no profile is kept
            mv.enroll(self.home, "example-lab-hive", self.hive, "ana", [other])
        given = [ben, other]

        class Fake:
            def embed(self, samples, rate):
                return given.pop(0)
        self.area.VOICES = Fake()
        self.answer["participants"] = [{"label": "S1", "name": "Ana Example", "handle": "@ana", "how": "addressed"},
                                       {"label": "S2", "name": "Dana Guest", "handle": None, "how": "introduced"}]
        sid = self.record()
        data = self.until(f"/api/audio/session?id={sid}", lambda d: len(d["segments"]) == 2 and all(s.get("speaker") for s in d["segments"]))
        self.assertEqual([s["speaker"] for s in data["segments"]], ["ben", "S1"])
        state = self.until(f"/api/meetings/live?level={HIVE}&file={FILE}", lambda d: len(d.get("heard") or []) == 3)
        self.assertEqual({(h["who"], h["how"]) for h in state["heard"]},
                         {("ben", "voice-profile"), ("ana", "addressed"), ("Dana Guest", "addressed")},
                         "a voice no line of the recording shows keeps the name heard, never the voice")
        self.assertNotIn("ben", state["here"], "heard is not a presence: only an open app joins")
        mv.write_consent(self.hive, "ben", withdraw=True)
        self.assertEqual(mv.load_profiles(self.home, "example-lab-hive", self.hive), {})
        self.assertEqual(self.client.post("/api/meetings/live", {"level": HIVE, "file": FILE, "kind": "heard", "who": "x",
                                                                 "how": "guessed"})[0], 400)

    def test_a_request_waits_for_its_text_and_names_follow_every_line(self) -> None:
        # #305: "neuroflow, make a task for me" is a proposal at once; a yes needs its text first
        self.answer = {"stop": None, "digest": [], "proposals": [{"kind": "task", "text": None, "request": True,
                                                                   "owner": "ana", "evidence": [1]}],
                       "participants": [{"label": "S1", "name": "Ana Example", "handle": "ana", "how": "introduced", "evidence": [1]}]}
        sid = self.record()
        live = self.until(f"/api/audio/live?id={sid}", lambda d: len(d["state"]["proposals"]) == 1)
        draft = live["state"]["proposals"][0]
        self.assertEqual((draft["missing"], draft["request"]), ("text", True))
        self.assertEqual(live["settings"], {"speak": "on", "wake": "name", "final": "on", "follow": "on"})
        status, out = self.client.post("/api/audio/proposal", {"session": sid, "id": draft["id"], "action": "accept"})
        self.assertEqual((status, out.get("finding")), (400, "missing-text"), out)
        status, out = self.client.post("/api/audio/proposal", {"session": sid, "id": draft["id"], "action": "accept",
                                                               "text": "Send Ben the pilot data"})
        self.assertEqual(status, 200, out)
        # the person's word on who is who: a voice named, a line given to someone else
        segs = self.until(f"/api/audio/session?id={sid}", lambda d: len(d["segments"]) == 2)["segments"]
        status, out = self.client.post("/api/audio/people", {"session": sid, "kind": "line", "chunk": segs[1]["chunk"],
                                                             "start": segs[1]["start"], "speaker": "S2"})
        self.assertEqual(status, 200, out)
        status, out = self.client.post("/api/audio/people", {"session": sid, "kind": "voice", "label": "S2",
                                                             "name": "Ben Example", "handle": "ben"})
        self.assertEqual(status, 200, out)
        self.assertEqual({v["label"]: v["handle"] for v in out["voices"]}, {"S2": "ben"})
        self.assertEqual([s.get("speaker") for s in self.client.get(f"/api/audio/session?id={sid}")[1]["segments"]],
                         [None, "S2"])
        self.assertEqual(self.client.post("/api/audio/people", {"session": sid, "kind": "voice", "label": "two words"})[0], 400)
        self.assertEqual(self.client.post("/api/audio/people", {"session": sid, "kind": "line", "chunk": 99, "start": 0.0,
                                                                "speaker": "S1"})[0], 404)
        self.assertEqual(self.client.post("/api/audio/people", {"session": sid, "kind": "shout"})[0], 400)

    def test_the_final_pass_runs_when_the_recording_stops_and_the_close_shows_what_waits(self) -> None:
        sid = self.record()
        self.until(f"/api/audio/live?id={sid}", lambda d: len(d["state"]["proposals"]) == 2)
        self.answer = {"proposals": [{"kind": "decision", "text": "Keep the old filter", "evidence": [2]}]}
        self.assertEqual(self.client.post("/api/audio/stop", {"session": sid})[0], 200)
        live = self.until(f"/api/audio/live?id={sid}", lambda d: (d["state"].get("final") or {}).get("proposals") == 1
                          and not d["finalizing"])
        final = [p for p in live["state"]["proposals"] if p.get("final")]
        self.assertEqual([p["text"] for p in final], ["Keep the old filter"])
        self.assertTrue(any("Transcript, part 1 of 1" in sent for proc in self.procs for sent in proc.sent))
        status, out = self.client.post("/api/meetings/close", {"level": HIVE, "file": FILE})
        self.assertEqual(status, 200, out)
        self.assertEqual(sorted(w["text"] for w in out["waiting"]),
                         ["Average reference for the main analysis", "Keep the old filter", "Rerun the ICA for subject 7"])
        self.assertTrue(all(w["session"] == sid for w in out["waiting"]))
        self.assertTrue(out["recorded"], "recorded here: the close offers the person their own voice profile")
        before = len(self.procs)
        self.assertEqual(self.client.post("/api/audio/final", {"session": sid, "force": True})[1]["started"], True, "again, on request")
        # after the recording, read again with the meeting: its roster, not "(none)" (owners would be dropped)
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline and not any("Transcript, part 1 of 1" in sent for proc in self.procs[before:] for sent in proc.sent):
            time.sleep(0.05)
        again = [sent for proc in self.procs[before:] for sent in proc.sent if "Transcript, part 1 of 1" in sent]
        self.assertTrue(again and "Roster: (none)" not in again[0], again[:1])

    def test_this_machines_voice_settings_and_the_ring_without_the_name(self) -> None:
        status, out = self.client.get("/api/voice/settings")
        self.assertEqual((status, out["settings"]["wake"]), (200, "name"))
        status, out = self.client.post("/api/voice/settings", {"speak": "off", "wake": "context"})
        self.assertEqual((status, out["settings"]["speak"], out["settings"]["wake"]), (200, "off", "context"))
        self.assertEqual(self.client.post("/api/voice/settings", {"speak": "loud"})[0], 400)
        self.assertEqual(self.client.post("/api/voice/settings", {"colour": "red"})[0], 400)
        self.answer = {"addressed": True, "intent": "next"}
        status, out = self.client.post("/api/audio/command", {"text": "next item please", "mode": "wake"})
        self.assertEqual((status, out["intent"], out["wake"], out["candidate"]), (200, "next", "context", True), out)
        self.assertIn('"mode": "context"', [sent for proc in self.procs for sent in proc.sent][-1])
        screen = fx.Client(self.app.port, self.app.token, app_server.register_context(self.home, self.world["project"], True))
        self.assertEqual(screen.post("/api/voice/settings", {"speak": "on"})[0], 403)

    def test_a_voice_profile_is_the_persons_own_yes_per_team(self) -> None:
        status, out = self.client.get("/api/voice/profiles")
        self.assertEqual(status, 200, out)
        self.assertEqual([(h["level"], h["on"]) for h in out["hives"]], [(HIVE, False)])
        status, out = self.client.post("/api/voice/profile", {"level": HIVE, "on": True})
        self.assertEqual(status, 200, out)
        consent = self.hive / "consents" / "voice-profile" / "ana.md"
        self.assertIn("person: ana", consent.read_text(encoding="utf-8"))
        self.assertEqual(self.client.get("/api/voice/profiles")[1]["hives"][0]["on"], True)
        status, out = self.client.post("/api/voice/profile", {"level": HIVE, "on": False})
        self.assertEqual(status, 200, out)
        self.assertNotIn("withdrawn: null", consent.read_text(encoding="utf-8"))
        self.assertEqual(self.client.get("/api/voice/profiles")[1]["hives"][0]["on"], False)
        self.assertEqual(self.client.post("/api/voice/profile", {"level": "flowie", "on": True})[0], 400)

    def close_after_recording(self) -> dict:
        sid = self.record()
        self.until(f"/api/audio/live?id={sid}", lambda d: len(d["state"]["proposals"]) == 2)
        self.assertEqual(self.client.post("/api/audio/stop", {"session": sid})[0], 200)
        self.until(f"/api/audio/session?id={sid}", lambda d: bool(d["session"].get("closed")))
        status, out = self.client.post("/api/meetings/close", {"level": HIVE, "file": FILE, "write": True})
        self.assertEqual(status, 200, out)
        return out

    def test_the_extractor_sees_each_round_and_then_its_items(self) -> None:
        # #310: a check-in or a closing round with no item had no stop, so its talk was "outside the agenda"
        detail = {"stops": [{"id": "u12", "kind": "update", "text": "U", "line": 12},
                            {"id": "t-1a2b3c4d", "kind": "tension", "text": "T"},
                            {"id": "a30", "kind": "action", "text": "A", "line": 30}],
                  "rounds": [{"id": "r8", "line": 8, "heading": "Check-in", "kind": "round"},
                             {"id": "r10", "line": 10, "heading": "Updates", "kind": "update"},
                             {"id": "r14", "line": 14, "heading": "Tensions", "kind": "tension"},
                             {"id": "r20", "line": 20, "heading": "Closing", "kind": "round"}]}
        stops = self.area.agenda_stops(detail)
        self.assertEqual([s["id"] for s in stops], ["r8", "r10", "u12", "r14", "t-1a2b3c4d", "r20", "a30"])
        self.assertEqual(stops[0], {"id": "r8", "kind": "round", "text": "Check-in"})

    def test_closing_the_meeting_while_it_records_ends_the_recording(self) -> None:
        # #310: the recording ran on after the close, and what was said then reached the team's live file
        sid = self.record()
        self.until(f"/api/audio/live?id={sid}", lambda d: len(d["state"]["proposals"]) == 2)
        status, out = self.client.post("/api/meetings/close", {"level": HIVE, "file": FILE, "write": True})
        self.assertEqual(status, 200, out)
        self.until(f"/api/audio/session?id={sid}", lambda d: bool(d["session"].get("closed")))
        status, out = self.client.post("/api/audio/chunk", {"session": sid, "source": "mic", "start": 9.0, "wav": wav64()})
        self.assertEqual(status, 409, "a chunk after the close is refused: the window stops its microphone on it")
        live = (self.hive / "app" / "live" / "2026-12-03-lab" / "ana.jsonl").read_text(encoding="utf-8").splitlines()
        kinds = [json.loads(line)["kind"] for line in live]
        self.assertNotIn("digest", kinds[kinds.index("end"):], "nothing is digested after the end")

    def test_an_update_said_in_the_room_joins_the_updates_and_notes_keep_their_order(self) -> None:
        # #310: an accepted update was a note under ## Notes, a level below the prepared updates; one minute's notes
        # came out in A-Z order
        sid = self.record()
        self.until(f"/api/audio/live?id={sid}", lambda d: len(d["state"]["proposals"]) == 2)
        lib = self.area.ml()
        folder = ma.audio_dir(self.home) / sid
        lib._append(folder / "extract.jsonl", {"tick": 99, "at": "2026-12-03T09:06:00Z", "upto": 2, "stop": "r9",
                                               "digest": [], "points": [], "participants": [],
                                               "question": {"addressed": False, "text": None, "lang": None},
                                               "proposals": [{"id": "p-update1", "kind": "update", "text": "The preprint is out",
                                                              "owner": None, "due": None, "of": "r9", "confidence": 0.8, "evidence": [2]}]})
        status, out = self.client.post("/api/audio/proposal", {"session": sid, "id": "p-update1", "action": "accept"})
        self.assertEqual(status, 200, out)
        for text in ("Zeta said last", "Alpha said first"):
            self.assertEqual(self.client.post("/api/meetings/live", {"level": HIVE, "file": FILE, "kind": "note", "text": text})[0], 200)
        status, out = self.client.post("/api/meetings/close", {"level": HIVE, "file": FILE, "write": True})
        self.assertEqual(status, 200, out)
        text = (self.hive / "meetings" / FILE).read_text(encoding="utf-8")
        updates = text[text.index("### Updates"):text.index("### Tensions")]
        self.assertIn("- @ana: preprocessing", updates)
        self.assertIn("- The preprint is out — @ana", updates, "beside the prepared update, one level with it")
        notes = text[text.index("## Notes"):text.index("## Decisions")]
        self.assertNotIn("The preprint is out", notes)
        self.assertLess(notes.index("Zeta said last"), notes.index("Alpha said first"), "in the order said, not A-Z")

    def test_the_close_writes_the_transcript_at_the_meetings_level(self) -> None:
        out = self.close_after_recording()
        self.assertEqual(out["transcripts"]["written"], ["_unmapped.md"])
        text = (self.hive / "meetings" / "transcripts" / "2026-12-03-lab" / "_unmapped.md").read_text(encoding="utf-8")
        self.assertIn("rerun the ICA for subject 7", text)
        self.assertIn("audio stayed there", text)
        self.assertNotIn("Ana finished the preprocessing.", text, "the digest is in the meeting file, not the transcript")
        self.assertIn("Ana finished the preprocessing.", (self.hive / "meetings" / FILE).read_text(encoding="utf-8"))

    def test_a_no_keeps_the_voices_nobody_named_out_of_the_transcript(self) -> None:
        status, out = self.client.post("/api/meetings/live", {"level": HIVE, "file": FILE, "kind": "consent", "text": "no", "who": "ben"})
        self.assertEqual(status, 200, out)
        out = self.close_after_recording()
        self.assertEqual(out["transcripts"]["written"], [])
        self.assertEqual(out["transcripts"]["left_out"], ["voices nobody named (someone said no)"])
        self.assertFalse((self.hive / "meetings" / "transcripts").exists())


if __name__ == "__main__":
    unittest.main()
