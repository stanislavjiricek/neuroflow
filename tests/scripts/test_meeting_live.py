"""meeting_live.py: stable ids, the schema check, the tick's input, the state files, the persistent session (a fake
claude process) and the extractor over a recording (the stub engine). No model, no network, no claude."""

from __future__ import annotations

import importlib.util
import json
import math
import queue
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "skills" / "phase-meeting" / "scripts"


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


ma = _load("meeting_audio")
ml = _load("meeting_live")

STOPS = {"u12", "t-1a2b3c4d", "a20"}
ROSTER = {"ana", "vlasta", "ben"}


class FakeProc:
    """A `claude -p --input-format stream-json` stand-in: each message on stdin gets one `result` line on stdout."""

    def __init__(self, answer) -> None:
        self.answer = answer
        self.out: queue.Queue = queue.Queue()
        self.sent: list[str] = []
        self.dead = False
        proc = self

        class In:
            def write(self, text: str) -> None:
                if proc.dead:
                    raise OSError("closed")
                msg = json.loads(text)
                proc.sent.append(msg["message"]["content"])
                reply = proc.answer(msg["message"]["content"], len(proc.sent))
                proc.out.put(json.dumps({"type": "result", "result": reply, "is_error": False}) + "\n")

            def flush(self) -> None:
                pass

            def close(self) -> None:
                proc.dead = True
                proc.out.put(None)
        self.stdin = In()

    @property
    def stdout(self):
        while True:
            line = self.out.get()
            if line is None:
                return
            yield line

    def poll(self):
        return 0 if self.dead else None

    def wait(self, timeout=None):
        return 0

    def kill(self) -> None:
        self.dead = True


class SchemaTest(unittest.TestCase):
    def test_the_same_proposal_said_again_has_the_same_id(self) -> None:
        a = ml.stable_id("task", "Objednat čepice", None)
        self.assertEqual(a, ml.stable_id("task", "  objednat   CEPICE ", None))
        self.assertNotEqual(a, ml.stable_id("decision", "Objednat čepice", None))
        self.assertNotEqual(a, ml.stable_id("task", "Objednat čepice", "t-1a2b3c4d"))

    def test_an_answer_is_cut_to_the_schema(self) -> None:
        answer = {
            "stop": "t-1a2b3c4d",
            "digest": ["Average reference for the main analysis.", "", "Mastoids in the supplement.", "x", "y"],
            "proposals": [
                {"kind": "task", "text": "Order 40 new EEG caps", "owner": "@vlasta", "due": "2026-12-31", "confidence": 0.9, "evidence": [7, 8]},
                {"kind": "task", "text": "Rerun ICA for subject 7", "owner": "Plasto", "due": "Friday"},
                {"kind": "outcome", "text": "Average reference", "of": "t-1a2b3c4d", "outcome": "decision"},
                {"kind": "outcome", "text": "Somewhere", "of": "t-unknown", "outcome": "decision"},
                {"kind": "next", "of": "a20"},
                {"kind": "gossip", "text": "Ana seemed annoyed"},
                {"kind": "consent", "text": "Yes, I agree to the recording", "who": "S2"},
            ],
            "question": {"addressed": True, "text": None},
            "participants": [{"label": "S2", "name": "Guest Speaker", "handle": None, "how": "introduced"}],
        }
        kept, dropped = ml.validate(answer, STOPS, ROSTER)
        self.assertEqual(kept["stop"], "t-1a2b3c4d")
        self.assertEqual(len(kept["digest"]), 3)
        kinds = [p["kind"] for p in kept["proposals"]]
        self.assertEqual(kinds, ["task", "task", "outcome", "next", "consent"])
        caps, ica = kept["proposals"][0], kept["proposals"][1]
        self.assertEqual((caps["owner"], caps["due"], caps["evidence"]), ("vlasta", "2026-12-31", [7, 8]))
        self.assertEqual((ica["owner"], ica["due"], ica.get("ask_owner")), (None, None, True), "a name not in the roster is asked, never guessed")
        self.assertEqual(kept["proposals"][2]["outcome"], "decision")
        self.assertEqual(kept["proposals"][4]["answer"], "yes")
        self.assertFalse(kept["question"]["addressed"], "addressed needs the question's text")
        self.assertEqual(kept["participants"][0]["name"], "Guest Speaker")
        self.assertTrue(any("gossip" in d for d in dropped))
        self.assertTrue(any("outcome without a known stop" in d for d in dropped))

    def test_a_proposal_already_known_is_not_proposed_again(self) -> None:
        pid = ml.stable_id("task", "Order caps", None)
        kept, _ = ml.validate({"proposals": [{"kind": "task", "text": "Order caps"}]}, STOPS, ROSTER, known={pid})
        self.assertEqual(kept["proposals"], [])

    def test_the_answer_is_found_around_words_and_fences(self) -> None:
        self.assertEqual(ml.parse_answer('```json\n{"stop": null}\n```'), {"stop": None})
        self.assertIsNone(ml.parse_answer("no json here"))
        self.assertIsNone(ml.parse_answer("[1, 2]"))


class InputTest(unittest.TestCase):
    def test_the_tick_sends_the_meeting_the_state_and_the_newest_lines(self) -> None:
        ctx = {"title": "Lab meeting", "date": "2026-12-08", "today": "2026-12-08",
               "roster": [{"handle": "ana", "name": "Ana Example"}], "stops": [{"id": "t-1a2b3c4d", "kind": "tension", "text": "Which reference?"}],
               "current": "t-1a2b3c4d"}
        st = {"digest": [{"text": "ICA is done"}], "proposals": [{"id": "p-1", "kind": "task", "text": "Order caps", "status": "pending"},
                                                                {"id": "p-2", "kind": "task", "text": "Old", "status": "dismissed"}]}
        lines = [{"n": i, "at": "0:0%d" % i, "source": "mic", "text": f"line {i} " + "x" * 50} for i in range(1, 6)]
        text = ml.tick_input(ctx, lines, st)
        for part in ("@ana (Ana Example)", "t-1a2b3c4d: tension Which reference?", "Current stop (the app): t-1a2b3c4d",
                     "Digest so far: ICA is done", "p-1 task", "Already answered (never again): p-2", "[5] 0:05 mic: line 5"):
            self.assertIn(part, text)
        short = ml.tick_input(ctx, lines, st, budget=len(text) - 100)
        self.assertNotIn("[1] ", short, "the oldest lines go first when the input is too long")
        self.assertIn("[5] ", short)


class StateTest(unittest.TestCase):
    def test_ticks_and_answers_make_the_state(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            p1 = {"id": "p-1", "kind": "task", "text": "Order caps", "owner": "vlasta"}
            p2 = {"id": "p-2", "kind": "decision", "text": "Average reference"}
            ma.append_jsonl(folder / "extract.jsonl", {"tick": 1, "upto": 3, "stop": "t-1", "digest": ["a"], "proposals": [p1]})
            ma.append_jsonl(folder / "extract.jsonl", {"tick": 2, "upto": 5, "stop": None, "digest": ["b"], "proposals": [p1, p2],
                                                       "question": {"addressed": True, "text": "When is the deadline?"}})
            ml.answer(folder, "p-1", "accept", "ana", event="e-9")
            st = ml.state(folder)
            self.assertEqual((st["upto"], st["ticks"], st["stop"]), (5, 2, "t-1"))
            self.assertEqual([d["text"] for d in st["digest"]], ["a", "b"])
            status = {p["id"]: p["status"] for p in st["proposals"]}
            self.assertEqual(status, {"p-1": "accepted", "p-2": "pending"})
            self.assertEqual(next(p for p in st["proposals"] if p["id"] == "p-1")["event"], "e-9")
            self.assertEqual(st["question"]["text"], "When is the deadline?")
            with self.assertRaises(ml.UsageError):
                ml.answer(folder, "p-2", "maybe", "ana")


class ParticipantTest(unittest.TestCase):
    """Who is here: a voice belongs to a name only when the person said it themselves; a correction takes it back."""

    def tick(self, folder: Path, n: int, people: list[dict]) -> None:
        kept, _ = ml.validate({"participants": people}, set(), {"stan", "jana"})
        ma.append_jsonl(folder / "extract.jsonl", {"tick": n, "upto": n, **kept})

    def test_names_voices_and_corrections(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            self.tick(folder, 1, [{"label": "S1", "name": "Stan", "handle": "@stan", "how": "introduced"},
                                  {"label": None, "name": "Robert", "how": "addressed"},
                                  {"label": "nobody knows", "name": "Eva", "how": "introduced"},
                                  {"label": "S4", "name": "", "how": "introduced"}])
            st = ml.state(folder)
            got = {(p["handle"] or p["name"]): p["label"] for p in st["participants"]}
            self.assertEqual(got, {"stan": "S1", "Robert": "", "Eva": ""}, "a label is a voice or a handle, never words")
            self.tick(folder, 2, [{"label": "S3", "name": "Robert", "how": "introduced"}])
            self.tick(folder, 3, [{"label": None, "name": "Robert", "how": "addressed"}])
            got = {(p["handle"] or p["name"]): p["label"] for p in ml.state(folder)["participants"]}
            self.assertEqual(got["Robert"], "S3", "a later mention keeps the voice already known")
            self.tick(folder, 4, [{"label": "S3", "name": "Robert", "how": "not"},
                                  {"label": "S3", "name": "Jana", "handle": "jana", "how": "introduced"}])
            got = {(p["handle"] or p["name"]): p["label"] for p in ml.state(folder)["participants"]}
            self.assertEqual((got["Robert"], got["jana"]), ("", "S3"), "the correction moves the voice")
            self.tick(folder, 5, [{"label": "S1", "name": "Jana", "handle": "jana", "how": "introduced"}])
            got = {(p["handle"] or p["name"]): p["label"] for p in ml.state(folder)["participants"]}
            self.assertEqual((got["stan"], got["jana"]), ("", "S1"), "one voice is one person")
            kept, _ = ml.validate({"participants": [{"label": None, "name": "Robert", "how": "not"}]}, set(), set())
            self.assertEqual(kept["participants"], [], "a correction names the voice it takes back")

    def test_the_tick_names_the_recorder_the_people_and_the_lines_before(self) -> None:
        ctx = {"title": "Lab meeting", "recorded_by": "@stan (Stan Example)", "roster": [], "stops": []}
        st = {"digest": [], "proposals": [], "participants": [{"label": "S1", "handle": "stan", "name": "Stan"},
                                                             {"label": "", "handle": None, "name": "Robert"}]}
        earlier = [{"n": 1, "at": "0:01", "speaker": "S1", "text": "So the data from"}]
        text = ml.tick_input(ctx, [{"n": 2, "at": "0:03", "speaker": "S1", "text": "the pilot is in."}], st, earlier=earlier)
        for part in ("Recording: @stan (Stan Example)", "S1 = @stan", "voice not known = Robert",
                     "Earlier lines (context only", "[1] 0:01 S1: So the data from", "New lines:\n[2] 0:03 S1: the pilot is in."):
            self.assertIn(part, text)
        self.assertLess(text.index("[1] 0:01"), text.index("New lines:"), "the earlier lines come before the new ones")


class AnswererTest(unittest.TestCase):
    def test_the_answering_session_only_reads_and_answers_in_text(self) -> None:
        argv = ml.claude_argv("haiku", "claude", system=ml.ANSWER_SYSTEM, read=True, dirs=["/flowie", "/hive"])
        self.assertEqual(argv[argv.index("--tools") + 1], "Read,Glob,Grep")
        self.assertEqual(argv[argv.index("--max-turns") + 1], str(ml.ANSWER_TURNS))
        self.assertEqual([argv[i + 1] for i, a in enumerate(argv) if a == "--add-dir"], ["/flowie", "/hive"])
        for flag in ("--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"):
            self.assertIn(flag, argv)
        plain = ml.claude_argv("haiku", "claude", system="x", dirs=["/flowie"])
        self.assertEqual(plain[plain.index("--tools") + 1], "", "without read: no tools and no folders")
        self.assertNotIn("--add-dir", plain)

        class Session:
            def __init__(self) -> None:
                self.sent = []

            def ask(self, text, timeout):
                self.sent.append(json.loads(text))
                return "  It is due on Friday.  ", 1.5, None
        session = Session()
        out = ml.Answerer(session).answer("When is it due?", {"today": "2026-12-08"})
        self.assertEqual(out, {"answer": "It is due on Friday.", "ms": 1500, "error": None})
        self.assertEqual(session.sent[0], {"question": "When is it due?", "context": {"today": "2026-12-08"}})
        with self.assertRaises(ml.UsageError):
            ml.Answerer(session).answer("  ", {})


class SessionTest(unittest.TestCase):
    def test_one_process_answers_many_asks_and_starts_fresh_now_and_then(self) -> None:
        spawned: list[FakeProc] = []

        def spawn(argv, cwd=None):
            proc = FakeProc(lambda text, n: json.dumps({"digest": [f"tick {n}"]}))
            spawned.append(proc)
            return proc
        s = ml.ClaudeSession(["claude"], spawn)
        for n in range(ml.RESTART_EVERY + 1):
            text, took, error = s.ask("hello", timeout=5)
            self.assertIsNone(error)
        self.assertEqual(len(spawned), 2, "a fresh session after RESTART_EVERY asks")
        spawned[-1].dead = True
        text, _, error = s.ask("again", timeout=5)
        self.assertIsNone(error)
        self.assertEqual(len(spawned), 3, "a dead process is started again")
        s.close()

    def test_the_argv_reads_only_what_it_is_sent(self) -> None:
        argv = ml.claude_argv("haiku", "claude")
        for flag in ("--tools", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"):
            self.assertIn(flag, argv)
        self.assertEqual(argv[argv.index("--tools") + 1], "")


class ExtractorTest(unittest.TestCase):
    def test_a_tick_runs_after_enough_lines_and_writes_its_row(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            sid = ma.new_session("meeting", meeting="2026-12-08-lab", home=home)["id"]
            folder = ma.audio_dir(home) / sid
            tone = [0.2 * math.sin(i / 10) for i in range(ma.RATE)]
            for n, text in ((1, "Vlasto, objednáš prosím čtyřicet čepic do konce měsíce?"), (2, "Jasně, objednám.")):
                (folder / "chunks" / "mic").mkdir(parents=True, exist_ok=True)
                (folder / "chunks" / "mic" / f"{n:06d}.txt").write_text(text, encoding="utf-8")
                ma.add_chunk(sid, "mic", float(n), ma.wav_bytes(ma.pcm16(tone)), home)
            ma.transcribe(sid, home=home, engine=ma.StubEngine())
            answer = {"stop": None, "digest": ["Vlasta orders the caps."],
                      "proposals": [{"kind": "task", "text": "Objednat 40 čepic", "owner": "@vlasta", "due": "2026-12-31", "evidence": [1, 2]}]}
            procs: list[FakeProc] = []

            def spawn(argv, cwd=None):
                procs.append(FakeProc(lambda text, n: json.dumps(answer)))
                return procs[-1]
            ticks = []
            clock = [0.0]
            ex = ml.Extractor(folder, lambda: {"roster": [{"handle": "vlasta", "name": "Vlasta"}], "stops": []},
                              ml.ClaudeSession(["claude"], spawn), on_tick=ticks.append, clock=lambda: clock[0])
            row = ex.maybe_tick(sid, home)
            self.assertIsNotNone(row)
            self.assertEqual(row["upto"], 2)
            self.assertEqual(row["proposals"][0]["owner"], "vlasta")
            self.assertIn("[2] 0:02 mic: Jasně, objednám.", procs[0].sent[0])
            self.assertEqual(len(ticks), 1)
            self.assertIsNone(ex.maybe_tick(sid, home), "no new lines: no tick")
            st = ml.state(folder)
            self.assertEqual(st["proposals"][0]["status"], "pending")
            # the same proposal again is not proposed twice
            (folder / "chunks" / "mic" / "000003.txt").write_text("Ještě jednou: objednat čepice.", encoding="utf-8")
            ma.add_chunk(sid, "mic", 3.0, ma.wav_bytes(ma.pcm16(tone)), home)
            ma.transcribe(sid, home=home, engine=ma.StubEngine())
            self.assertIsNone(ex.maybe_tick(sid, home), "one new line waits ...")
            clock[0] += ml.TICK_MAX_WAIT_S + 0.1
            row = ex.maybe_tick(sid, home)
            self.assertEqual(row["proposals"], [], "... and the repeated proposal is dropped")
            ex.session.close()

    def test_run_prints_bullets_and_proposals_and_ends_with_the_recording(self) -> None:
        import io
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            sid = ma.new_session("meeting", meeting="2026-12-08-lab", home=home)["id"]
            folder = ma.audio_dir(home) / sid
            (folder / "chunks" / "mic").mkdir(parents=True)
            tone = [0.2 * math.sin(i / 10) for i in range(ma.RATE)]
            for n, text in ((1, "Ana reruns the ICA."), (2, "By Friday.")):
                (folder / "chunks" / "mic" / f"{n:06d}.txt").write_text(text, encoding="utf-8")
                ma.add_chunk(sid, "mic", float(n), ma.wav_bytes(ma.pcm16(tone)), home)
            ma.transcribe(sid, home=home, engine=ma.StubEngine())
            ma.close_session(sid, home)
            answer = {"digest": ["Ana reruns the ICA by Friday."], "proposals": [{"kind": "task", "text": "Rerun the ICA", "owner": "ana", "due": "2026-12-11"}],
                      "question": {"addressed": True, "text": "When is the deadline?"}}
            out = io.StringIO()
            result = ml.run(sid, {"roster": [{"handle": "ana", "name": "Ana"}], "stops": []}, home, out=out,
                            spawn=lambda argv, cwd=None: FakeProc(lambda text, n: json.dumps(answer)), poll=0.01, idle_exit=1.0)
            lines = out.getvalue().splitlines()
            self.assertEqual(lines[0], "· Ana reruns the ICA by Friday.")
            self.assertRegex(lines[1], r"^\[p-[0-9a-f]{10}\] task: Rerun the ICA → @ana due:2026-12-11$")
            self.assertEqual(lines[2], "? When is the deadline?")
            self.assertEqual(result["ticks"], 1)


class CommandTest(unittest.TestCase):
    CONTEXT = {"today": "2026-12-03", "levels": [{"key": "hive:lab", "kind": "hive", "name": "Lab"}],
               "meetings": [{"level": "hive:lab", "file": "2026-12-03-lab.md", "title": "Lab meeting"}],
               "series": [{"level": "hive:lab", "series": "journal", "dates": ["2026-12-07"]}], "project": False}

    def test_the_name_said_apart_or_misheard_is_a_candidate(self) -> None:
        for said in ("neuroflow, start the meeting", "Neural flow, next", "nero flow", "hey neuro flow what is due",
                     "Neuroflows"):
            self.assertTrue(ml.wake_match(said), said)
        for said in ("start the meeting", "a new workflow for the data", "the overflow", ""):
            self.assertFalse(ml.wake_match(said), said)

    def read(self, answer: dict, mode: str = "command", context: dict | None = None) -> dict:
        return ml.parse_command(json.dumps(answer), context or self.CONTEXT, mode)

    def test_a_reading_holds_only_to_what_exists(self) -> None:
        got = self.read({"intent": "start_meeting", "series": {"level": "hive:lab", "series": "journal", "date": "2026-12-07"},
                         "say": "Open Monday's journal club?", "lang": "en"})
        self.assertEqual(got["series"], {"level": "hive:lab", "series": "journal", "date": "2026-12-07"})
        self.assertEqual(self.read({"intent": "start_meeting", "series": {"level": "hive:lab", "series": "journal",
                                                                          "date": "2026-12-08"}})["intent"], "none")
        got = self.read({"intent": "start_meeting", "new": {"title": "  Grant   kickoff ", "level": "hive:lab"}})
        self.assertEqual(got["new"], {"title": "Grant kickoff", "level": "hive:lab", "date": "2026-12-03"})
        self.assertEqual(self.read({"intent": "start_meeting", "new": {"title": "x", "level": "hive:other"}})["intent"], "none")
        self.assertEqual(self.read({"intent": "work", "text": "rerun it"})["intent"], "none", "work needs a project")
        self.assertEqual(self.read({"intent": "work", "text": "rerun it"}, context={**self.CONTEXT, "project": True})["text"],
                         "rerun it")
        self.assertEqual(self.read({"intent": "launch_rockets"})["intent"], "none")
        self.assertEqual(self.read({"intent": "next", "lang": "not a language!"})["lang"], None)
        self.assertEqual(ml.parse_command("no json here", self.CONTEXT, "command")["intent"], "none")

    def test_wake_needs_the_model_to_say_it_was_addressed(self) -> None:
        self.assertEqual(self.read({"intent": "next"}, mode="wake")["intent"], "none")
        self.assertEqual(self.read({"addressed": True, "intent": "next"}, mode="wake")["intent"], "next")
        self.assertEqual(self.read({"intent": "next"}, mode="command")["intent"], "next", "a press on the ring addresses it")

    def test_the_reader_asks_only_for_a_candidate(self) -> None:
        asked = []

        class Session:
            def ask(self, text, timeout):
                asked.append(json.loads(text))
                return json.dumps({"addressed": True, "intent": "end"}), 0.4, None
        reader = ml.CommandReader(Session())
        self.assertEqual(reader.read("we said it in the meeting", "wake", self.CONTEXT)["intent"], "none")
        self.assertEqual(asked, [])
        got = reader.read("neuroflow, end the meeting", "wake", self.CONTEXT)
        self.assertEqual((got["intent"], got["ms"]), ("end", 400))
        self.assertEqual(asked[0]["said"], "neuroflow, end the meeting")
        with self.assertRaises(ml.UsageError):
            reader.read("x", "yell", self.CONTEXT)


if __name__ == "__main__":
    unittest.main()
