"""neuroflow live's spoken commands in the app (plan-live-audio phase 3): a clip heard in memory, the wake phrase as a
candidate the model confirms, a command read against the meetings that exist (never a file the model made up), a new
meeting written on the reading, the local voice, and a shared screen that may do none of it. A real server, a temp
home, local bare repositories; the stub speech engine and a fake claude process; never a real model."""

from __future__ import annotations

import base64
import importlib.util
import json
import math
import queue
import shutil
import sys
import tempfile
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
NOW = datetime(2026, 12, 3, 9, 50).timestamp()
MEETING = "---\ntitle: Lab meeting\ndate: 2026-12-03T10:00:00\nduration: 60\nlevel: hive\nclosed: \"\"\n---\n\n## Agenda\n\n## Notes\n"


def no_claude(*_args, **_kwargs):
    raise AssertionError("no claude -p job here")


class FakeProc:
    """`claude -p --input-format stream-json`: each message gets the next answer, as one `result` line."""

    def __init__(self, answers: list[dict]) -> None:
        self.answers, self.out, self.dead, self.sent = answers, queue.Queue(), False, []
        proc = self

        class In:
            def write(self, text: str) -> None:
                proc.sent.append(json.loads(json.loads(text)["message"]["content"]))
                answer = proc.answers.pop(0) if proc.answers else {"intent": "none"}
                result = answer if isinstance(answer, str) else json.dumps(answer)  # an answerer's text is plain
                proc.out.put(json.dumps({"type": "result", "result": result, "is_error": False}) + "\n")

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
class LiveCommandTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.world = fx.make_world(Path(self._tmp.name), live=True)
        self.hive = self.world["hive"]
        fx.write(self.hive / "meetings" / FILE, MEETING)
        fx.git(self.hive, "add", "-A")
        fx.git(self.hive, "commit", "-q", "-m", "meeting")
        fx.git(self.hive, "push", "-q", "origin", "main")
        self.home = self.world["home"]
        self.app = app_server.App(self.home, root=self.world["project"], runner=no_claude, agent=None, sync=False,
                                  sig_ttl=0.0, clock=lambda: NOW)
        self.app.data._today = date(2026, 12, 3)
        self.app.start(port=0)
        self.area = sys.modules["app_area_audio"]
        self.area.ENGINE = "stub"
        self.answers: list = []
        self.procs: list[FakeProc] = []

        def spawn(argv, cwd=None):
            proc = FakeProc(self.answers)
            proc.argv, proc.cwd = argv, cwd
            self.procs.append(proc)
            return proc
        self.area.SPAWN = spawn
        self.client = fx.Client(self.app.port, self.app.token, self.app.default_ctx.id)

    def tearDown(self) -> None:
        self.area.ENGINE = "auto"
        self.area.SPAWN = None
        ma.StubEngine.heard.clear()
        self.area._readers.clear()
        self.area._answerers.clear()
        self.app.close()
        self._tmp.cleanup()

    def command(self, **body) -> dict:
        status, data = self.client.post("/api/audio/command", body)
        self.assertEqual(status, 200, data)
        return data

    def test_a_mention_without_the_name_costs_nothing(self) -> None:
        out = self.command(text="we should order the caps", mode="wake")
        self.assertEqual((out["intent"], out["addressed"]), ("none", False))
        self.assertEqual(self.procs, [], "no model asked when no name like neuroflow was said")

    def test_a_command_names_a_listed_meeting_and_a_made_up_file_is_refused(self) -> None:
        self.answers += [{"addressed": True, "intent": "start_meeting", "meeting": {"level": HIVE, "file": FILE},
                          "say": "Start the lab meeting now?", "lang": "en"},
                         {"intent": "start_meeting", "meeting": {"level": HIVE, "file": "2026-12-03-invented.md"},
                          "say": "Start it?", "lang": "en"}]
        out = self.command(text="neuroflow, start the lab meeting", mode="wake")
        self.assertEqual(out["intent"], "start_meeting")
        self.assertEqual(out["meeting"], {"level": HIVE, "file": FILE})
        self.assertEqual(out["say"], "Start the lab meeting now?")
        sent = self.procs[0].sent[0]
        self.assertEqual(sent["mode"], "wake")
        self.assertIn(FILE, [m["file"] for m in sent["context"]["meetings"]], "the meetings that exist are listed")
        self.assertEqual(sent["context"]["today"], "2026-12-03")
        out = self.command(text="start the other one")
        self.assertEqual((out["intent"], out["meeting"], out["say"]), ("none", None, ""))
        self.assertEqual(len(self.procs), 1, "one warm session for every command")

    def test_a_new_meeting_is_written_once_and_opened_after(self) -> None:
        self.answers.append({"intent": "start_meeting", "new": {"title": "Grant kickoff", "level": HIVE, "date": "2026-12-03"},
                             "say": "There is no grant kickoff yet. Shall I start a new one?", "lang": "en"})
        out = self.command(text="start the grant kickoff meeting")
        self.assertEqual(out["new"], {"title": "Grant kickoff", "level": HIVE, "date": "2026-12-03"})
        status, made = self.client.post("/api/meetings/new", {"level": HIVE, "title": "Grant kickoff", "date": "2026-12-03"})
        self.assertEqual(status, 200, made)
        self.assertEqual((made["file"], made["created"]), ("2026-12-03-grant-kickoff.md", True))
        text = (self.hive / "meetings" / "2026-12-03-grant-kickoff.md").read_text(encoding="utf-8")
        self.assertIn("title: Grant kickoff", text)
        self.assertIn("## Action Items", text)
        again = self.client.post("/api/meetings/new", {"level": HIVE, "title": "Grant kickoff", "date": "2026-12-03"})[1]
        self.assertEqual(again["created"], False)

    def test_a_clip_is_heard_in_memory_and_never_kept(self) -> None:
        ma.StubEngine.heard.append("neuro flow, what is the grant deadline?")
        self.answers.append({"addressed": True, "intent": "question", "text": "What is the grant deadline?", "lang": "en"})
        out = self.command(wav=wav64(), mode="wake")
        self.assertEqual(out["said"], "neuro flow, what is the grant deadline?")
        self.assertEqual((out["intent"], out["text"]), ("question", "What is the grant deadline?"))
        self.assertFalse(ma.audio_dir(self.home).exists() and any(ma.audio_dir(self.home).iterdir()),
                         "a command leaves no audio and no transcript")
        self.answers.append({"addressed": False, "intent": "start_notes"})
        ma.StubEngine.heard.append("we keep it in neuroflow anyway")
        out = self.command(wav=wav64(), mode="wake")
        self.assertEqual((out["intent"], out["addressed"]), ("none", False), "a mention is not a command")

    def test_work_needs_a_project_and_confirm_needs_an_answer(self) -> None:
        self.answers += [{"intent": "work", "text": "rerun the ICA for subject 7"}, {"intent": "confirm", "answer": "yes"},
                         {"intent": "confirm", "answer": "maybe"}]
        self.assertEqual(self.command(text="rerun the ICA for subject 7")["intent"], "work", "the app runs in a project")
        self.assertEqual(self.command(text="yes, go", mode="confirm", asked="Start the lab meeting now?")["answer"], "yes")
        self.assertEqual(self.procs[0].sent[1]["context"]["asked"], "Start the lab meeting now?")
        self.assertEqual(self.command(text="hmm", mode="confirm", asked="Start?")["intent"], "none")

    def test_the_voice_and_the_guards(self) -> None:
        status, out = self.client.post("/api/audio/say", {"key": "written", "lang": "en"})
        self.assertEqual((status, out.get("finding")), (404, "no-voice"), "no voice installed: the browser speaks")
        self.assertEqual(self.client.post("/api/audio/say", {"key": "nonsense"})[0], 400)
        self.assertEqual(self.client.post("/api/audio/command", {"text": "x", "mode": "shout"})[0], 400)
        self.assertEqual(self.client.post("/api/audio/command", {"wav": "not base64!"})[0], 400)
        self.assertEqual(self.command(warm=True), {"warm": True})
        self.assertEqual(len(self.procs), 2, "warm starts the reader and the answering session, asks nothing")
        self.assertEqual([p.sent for p in self.procs], [[], []])
        reader, answerer = self.procs
        self.assertIn("--tools", reader.argv)
        self.assertEqual(reader.argv[reader.argv.index("--tools") + 1], "", "the reader has no tools")
        self.assertEqual(answerer.argv[answerer.argv.index("--tools") + 1], "Read,Glob,Grep", "the answerer only reads")
        self.assertEqual(Path(answerer.cwd), self.world["project"], "it answers from the project")
        screen = fx.Client(self.app.port, self.app.token, app_server.register_context(self.home, self.world["project"], True))
        for path, body in (("/api/audio/command", {"text": "neuroflow start"}), ("/api/audio/say", {"key": "done"}),
                           ("/api/meetings/new", {"level": HIVE, "title": "x"})):
            self.assertEqual(screen.post(path, body)[0], 403, path)

    def test_a_question_asked_aloud_is_answered_in_plain_speech(self) -> None:
        self.answers.append("**The abstract** is due on `Friday`.\n\n- Jana owns it.\n- See [the board](http://x/y).")
        status, out = self.client.post("/api/audio/answer", {"text": "When is the abstract due?", "lang": "en"})
        self.assertEqual(status, 200, out)
        self.assertIn("**The abstract**", out["answer"], "the screen gets the whole answer")
        self.assertEqual(out["say"], "The abstract is due on Friday. Jana owns it. See the board.", "the voice reads no markdown")
        sent = self.procs[0].sent[0]
        self.assertEqual(sent["question"], "When is the abstract due?")
        self.assertIn("project", [p["level"] for p in sent["context"]["places"]])
        self.assertNotIn("meeting", sent["context"])
        if out["thread"]:
            rows = [json.loads(x) for x in (self.home / ".neuroflow/flowie/app/threads" / f"{out['thread']}.jsonl").read_text(encoding="utf-8").splitlines()]
            self.assertEqual([r["role"] for r in rows], ["user", "assistant"])
            self.assertEqual(rows[0]["via"], "voice")
        self.answers.append("A follow-up.")
        self.client.post("/api/audio/answer", {"text": "And who owns it?"})
        self.assertEqual(len(self.procs), 1, "one warm answering session for every question")

    def test_a_question_in_a_meeting_reads_its_lines(self) -> None:
        sid = "20261203-100000-meeting-test"
        folder = self.home / ".neuroflow/app/audio" / sid
        folder.mkdir(parents=True)
        (folder / "session.json").write_text(json.dumps({"id": sid, "kind": "meeting", "title": "Lab meeting", "level": HIVE,
                                                         "meeting": FILE, "v": 1}), encoding="utf-8")
        lines = [("S1", "So, it's me here, Stan."), ("S1", "And the rest is late."), ("S2", "Robert is here too."),
                 ("S1", "Neuroflow, who is speaking?")]
        (folder / "segments.jsonl").write_text("".join(
            json.dumps({"chunk": i, "source": "mic", "start": i * 4.0, "end": i * 4.0 + 3, "text": t, "lang": "en", "speaker": w,
                        "run": 1}) + "\n" for i, (w, t) in enumerate(lines)), encoding="utf-8")
        self.answers.append("S1 is Stan, who records.")
        status, out = self.client.post("/api/audio/answer", {"text": "who is speaking?", "lang": "en", "session": sid})
        self.assertEqual((status, out["say"]), (200, "S1 is Stan, who records."), out)
        meeting = self.procs[0].sent[0]["context"]["meeting"]
        self.assertEqual([x["who"] for x in meeting["lines"]], ["S1", "S1", "S2", "S1"])
        self.assertEqual(meeting["title"], "Lab meeting")
        self.assertTrue(meeting["recorded_by"])
        self.assertEqual(self.client.post("/api/audio/answer", {"text": "x", "session": "20261203-100000-nope"})[0], 404)

    def test_the_answer_guards(self) -> None:
        self.assertEqual(self.client.post("/api/audio/answer", {"text": "  "})[0], 400)
        self.assertEqual(self.client.post("/api/audio/answer", {"text": "x" * 601})[0], 400)
        self.assertEqual(self.client.post("/api/audio/answer", {"text": "x", "session": 5})[0], 400)
        screen = fx.Client(self.app.port, self.app.token, app_server.register_context(self.home, self.world["project"], True))
        self.assertEqual(screen.post("/api/audio/answer", {"text": "when?"})[0], 403, "never on a shared screen")
        self.assertEqual(self.procs, [], "no model asked")


if __name__ == "__main__":
    unittest.main()
