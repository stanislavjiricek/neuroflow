"""meeting_live.py: stable ids, the schema check, the tick's input, the state files, the persistent session (a fake
claude process) and the extractor over a recording (the stub engine). No model, no network, no claude."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import math
import queue
import sys
import tempfile
import time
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

    def test_a_tension_or_an_update_the_meeting_has_already_is_not_proposed_again(self) -> None:
        # a test meeting (#310): the prepared update came back as a proposal, and one new tension twice, once under no
        # stop and once under its own stop
        agenda = [{"id": "r14", "kind": "round", "text": "Updates"},
                  {"id": "u16", "kind": "update", "text": "neuroflow 0.2.45 released: live hears the name said apart"},
                  {"id": "r18", "kind": "round", "text": "Tensions"},
                  {"id": "t-1a2b3c4d", "kind": "tension", "text": "Multisport card"}]
        taken = [{"kind": "tension", "text": "Coffee supplies", "status": "accepted"}]
        answer = {"proposals": [
            {"kind": "update", "text": "A new neuroflow version (0.2.45) released: live hears the name said apart.", "of": "u16"},
            {"kind": "tension", "text": "multisport card!", "of": "t-1a2b3c4d"},
            {"kind": "tension", "text": "Coffee supplies", "of": "r18"},
            {"kind": "tension", "text": "Who books the EEG room?"},
            {"kind": "update", "text": "The preprint was submitted", "of": "r14"},
            {"kind": "next", "of": "r18"},
            {"kind": "outcome", "text": "Info", "of": "r18", "outcome": "info"},
        ]}
        kept, dropped = ml.validate(answer, {s["id"] for s in agenda}, ROSTER, taken=taken, agenda=agenda)
        self.assertEqual([(p["kind"], p["text"]) for p in kept["proposals"]],
                         [("tension", "Who books the EEG room?"), ("update", "The preprint was submitted")])
        self.assertIn("a update that is already on the agenda", dropped)
        self.assertIn("a tension that is already on the agenda", dropped)
        self.assertIn("a tension proposed already", dropped)
        self.assertEqual(kept["proposals"][1]["of"], "r14", "an update said in a round with no item is under the round")
        self.assertFalse(ml.same_meaning("Order caps", "Order chairs"))
        self.assertTrue(ml.same_meaning("Multisport Karta", "multisport karta"))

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


class TensionRoundTest(unittest.TestCase):
    """#313: the whole tension round gave no proposal; updates were the recorder's; one update proposed four times."""

    STOPS = [{"id": "r10", "kind": "round", "text": "Updates"}, {"id": "u11", "kind": "update", "text": "Preprint out"},
             {"id": "r14", "kind": "round", "text": "Tensions"}, {"id": "t-00000001", "kind": "tension", "text": "Room booking"},
             {"id": "t-00000002", "kind": "tension", "text": "Setkání s Edo"}, {"id": "t-00000003", "kind": "tension", "text": "Minuta ticha"}]

    def test_the_tick_says_what_comes_next_and_which_tension_to_settle(self) -> None:
        state = {"stop": "t-00000002", "digest": [{"text": "x", "stop": "t-00000001"}, {"text": "y", "stop": "t-00000002"}],
                 "proposals": []}
        text = ml.tick_input({"stops": self.STOPS}, [], state)
        self.assertIn("Next in agenda order: t-00000003 Minuta ticha", text)
        self.assertIn('Settle now (talked about, then left, no outcome yet — propose its outcome): t-00000001 "Room booking"', text)
        settled = {**state, "proposals": [{"id": "p-1", "kind": "outcome", "text": "x", "of": "t-00000001", "status": "pending"}]}
        self.assertNotIn("Settle now", ml.tick_input({"stops": self.STOPS}, [], settled), "one with an outcome waiting is settled")

    def test_one_outcome_per_tension_an_update_is_someones_and_a_skipped_meeting_is_said(self) -> None:
        stops = {s["id"] for s in self.STOPS}
        answer = {"proposals": [
            {"kind": "outcome", "of": "t-00000001", "outcome": "info", "text": "Booked until the end of the year"},
            {"kind": "update", "text": "Fish videos labelled", "owner": "@ana", "of": "r10"},
            {"kind": "update", "text": "Dataset received", "owner": None, "who": "Marcelo", "of": "r10"},
            {"kind": "update", "text": "Detector at 99 %", "owner": "S12", "of": "r10"},
            {"kind": "decision", "text": "No meeting next week", "series": "skip-next"}]}
        taken = [{"kind": "outcome", "of": "t-00000001", "status": "accepted", "text": "Book the room"}]
        kept, dropped = ml.validate(answer, stops, {"ana"}, taken=taken, agenda=self.STOPS)
        self.assertIn("a second outcome for one tension", dropped)
        updates = {p["text"]: (p["owner"], p.get("who")) for p in kept["proposals"] if p["kind"] == "update"}
        self.assertEqual(updates, {"Fish videos labelled": ("ana", None), "Dataset received": (None, "Marcelo"),
                                   "Detector at 99 %": (None, None)}, "a voice label is nobody's name: asked in the app")
        decision = next(p for p in kept["proposals"] if p["kind"] == "decision")
        self.assertEqual(decision["series"], "skip-next")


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
                     "Digest so far: ICA is done", "p-1 task", 'Already answered (never again, in any words, under any stop): p-2 task "Old" (dismissed)', "[5] 0:05 (voice not known, mic): line 5"):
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
                     "Earlier lines (context only", "[1] 0:01 @stan (S1): So the data from",
                     "New lines:\n[2] 0:03 @stan (S1): the pilot is in.", "Addressing: by name"):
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

    def test_a_restart_swaps_to_a_standby_started_ahead(self) -> None:
        spawned: list[FakeProc] = []

        def spawn(argv, cwd=None):
            spawned.append(FakeProc(lambda text, n: "{}"))
            return spawned[-1]
        s = ml.ClaudeSession(["claude"], spawn, restart_every=4)
        s.warm()
        self.assertEqual(len(spawned), 1, "warm starts the process before any ask")
        for _ in range(4):
            s.ask("x", timeout=5)
        self.assertEqual(len(spawned), 2, "the standby started two asks before the restart")
        standby = spawned[1]
        self.assertEqual(standby.sent, [], "a standby is asked nothing ahead")
        s.ask("y", timeout=5)
        self.assertIs(s.proc, standby, "the restart takes the standby: no boot to wait for")
        self.assertEqual(standby.sent, ["y"])
        s.close()
        self.assertTrue(standby.dead)

    def test_a_fresh_session_asks_each_in_its_own_process_booted_ahead(self) -> None:
        spawned: list[FakeProc] = []

        def spawn(argv, cwd=None):
            spawned.append(FakeProc(lambda text, n: "{}"))
            return spawned[-1]
        s = ml.ClaudeSession(["claude"], spawn, restart_every=ml.FRESH)
        s.warm()
        for word in ("a", "b", "c"):
            s.ask(word, timeout=5)
        self.assertEqual([p.sent for p in spawned[:3]], [["a"], ["b"], ["c"]], "no earlier ask in any process")
        self.assertEqual(len(spawned), 4, "the next process already boots for the next ask")
        self.assertEqual(spawned[3].sent, [])
        deadline = time.monotonic() + 3
        while not (spawned[0].dead and spawned[1].dead) and time.monotonic() < deadline:
            time.sleep(0.02)  # ended on a thread of its own, never waited for
        self.assertTrue(spawned[0].dead and spawned[1].dead, "a used process is ended")
        s.close()

    def test_a_line_with_the_name_ticks_at_once(self) -> None:
        ex = ml.Extractor(Path("."), dict, None, clock=lambda: 0.0)
        lines = [{"n": 1, "text": "so the filter"}, {"n": 2, "text": "neuroflow, make that a task"}]
        self.assertFalse(ex.due(1, 0, lines))
        self.assertTrue(ex.due(2, 1, lines), "a request or a question to neuroflow never waits")

    def test_the_argv_reads_only_what_it_is_sent(self) -> None:
        argv = ml.claude_argv("haiku", "claude")
        for flag in ("--tools", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"):
            self.assertIn(flag, argv)
        self.assertEqual(argv[argv.index("--tools") + 1], "")
        self.assertEqual(argv[argv.index("--system-prompt") + 1], ml.SYSTEM, "its own prompt alone: no default to read")
        self.assertNotIn("--append-system-prompt", argv)
        reading = ml.claude_argv("haiku", "claude", system=ml.ANSWER_SYSTEM, read=True)
        self.assertIn("--append-system-prompt", reading, "a session with tools keeps the prompt that explains them")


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
            self.assertIn("[2] 0:02 (voice not known, mic): Jasně, objednám.", procs[0].sent[0])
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
                            spawn=lambda argv, cwd=None: FakeProc(lambda text, n: json.dumps(answer)), poll=0.01, idle_exit=1.0,
                            final=False)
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
                     "Neuroflows", "Nojroflou, what is new", "Eurofloff, show the last commit", "no jeroflou, next", "Neurov, stop it", "Hey Niraflo, show me the last commit", "Mirrorflow stop", "Na Jirflow, what is new"):
            self.assertTrue(ml.wake_match(said), said)
        for said in ("start the meeting", "a new workflow for the data", "the overflow", "", "never follow",
                     "heroes follow", "I need your follow up", "europe follows", "new role for you", "no reply yet", "no rule here", "make flow charts"):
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


def recording(home: Path, said: list[tuple[str, str | None]]) -> tuple[str, Path]:
    """A closed meeting recording whose transcript is `said` (text, voice label), one chunk per line."""
    sid = ma.new_session("meeting", meeting="2026-12-12-lab", home=home)["id"]
    folder = ma.audio_dir(home) / sid
    (folder / "chunks" / "mic").mkdir(parents=True, exist_ok=True)
    tone = [0.2 * math.sin(i / 10) for i in range(ma.RATE)]
    for n, (text, _) in enumerate(said, 1):
        (folder / "chunks" / "mic" / f"{n:06d}.txt").write_text(text, encoding="utf-8")
        ma.add_chunk(sid, "mic", float(n), ma.wav_bytes(ma.pcm16(tone)), home)
    ma.transcribe(sid, home=home, engine=ma.StubEngine())
    for row, (_, label) in zip(ma.segments(sid, home), said):
        if label:
            ma.append_jsonl(folder / "speakers.jsonl", {"chunk": row["chunk"], "start": row["start"], "label": label})
    return sid, folder


class RequestTest(unittest.TestCase):
    """#305: a request said to neuroflow becomes a proposal at once, and its content may come later."""

    def test_a_request_before_its_content_waits_and_a_later_line_fills_it(self) -> None:
        kept, dropped = ml.validate({"proposals": [{"kind": "task", "text": None, "request": True, "owner": "@ana", "evidence": [4]},
                                                   {"kind": "decision", "text": None}]}, STOPS, ROSTER, salt=4)
        self.assertEqual(len(kept["proposals"]), 1, "a draft only when it was asked for")
        draft = kept["proposals"][0]
        self.assertEqual((draft["text"], draft["missing"], draft["request"], draft["owner"]), ("", "text", True, "ana"))
        self.assertTrue(any("decision without text" in d for d in dropped))
        again, _ = ml.validate({"proposals": [{"kind": "task", "text": None, "request": True, "evidence": [9]}]}, STOPS, ROSTER, salt=9)
        self.assertNotEqual(again["proposals"][0]["id"], draft["id"], "two requests said apart are two proposals")
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            ma.append_jsonl(folder / "extract.jsonl", {"tick": 1, "upto": 4, **kept})
            fill, _ = ml.validate({"proposals": [{"kind": "task", "text": "Send the pilot data to Ben", "owner": "ana",
                                                  "due": "2026-12-18", "fills": draft["id"]},
                                                 {"kind": "task", "text": "Book the room", "fills": "p-notopen00"}]},
                                  STOPS, ROSTER, known={draft["id"]}, open_ids={draft["id"]}, salt=6)
            self.assertEqual(fill["proposals"][0]["fills"], draft["id"])
            self.assertNotIn("fills", fill["proposals"][1], "only an open proposal can be filled")
            ma.append_jsonl(folder / "extract.jsonl", {"tick": 2, "upto": 6, **fill})
            st = ml.state(folder)
            pending = [p for p in st["proposals"] if p["status"] == "pending"]
            self.assertEqual(len(pending), 2, "the filler is not a second card")
            got = next(p for p in pending if p["id"] == draft["id"])
            self.assertEqual((got["text"], got["due"], got["missing"], got["filled"]),
                             ("Send the pilot data to Ben", "2026-12-18", None, 1))
            self.assertIn(fill["proposals"][0]["id"], st["seen"], "the filler is never proposed again")
            # a correction of the same text with another owner is new, and moves the card
            fix, _ = ml.validate({"proposals": [{"kind": "task", "text": "Send the pilot data to Ben", "owner": "ben",
                                                 "fills": draft["id"]}]}, STOPS, ROSTER, known=set(st["seen"]),
                                 open_ids={draft["id"]})
            self.assertEqual(len(fix["proposals"]), 1)
            ma.append_jsonl(folder / "extract.jsonl", {"tick": 3, "upto": 7, **fix})
            ml.answer(folder, draft["id"], "accept", "ana")
            late, _ = ml.validate({"proposals": [{"kind": "task", "text": "Something else", "fills": draft["id"]}]},
                                  STOPS, ROSTER, open_ids=set())
            self.assertNotIn("fills", late["proposals"][0], "an answered proposal is filled no more")
            st = ml.state(folder)
            self.assertEqual(next(p for p in st["proposals"] if p["id"] == draft["id"])["owner"], "ben")

    def test_the_tick_names_drafts_people_and_how_neuroflow_is_addressed(self) -> None:
        st = {"proposals": [{"id": "p-1", "kind": "task", "text": "", "status": "pending", "missing": "text", "owner": "ana"}],
              "participants": [{"label": "S2", "name": "Dana", "handle": None, "how": "answered"}],
              "voices": [{"label": "S1", "name": None, "handle": None, "sample": "so we need the caps"},
                         {"label": "S2", "name": "Dana", "handle": None, "sample": "yes"}],
              "refused": [{"label": "S1", "name": "robert"}]}
        lines = [{"n": 3, "at": "0:03", "speaker": "S2", "text": "I can do it."}]
        text = ml.tick_input({"addressing": "context", "stops": []}, lines, st)
        for part in ("p-1 task (waiting for its text) → @ana", "S2 = Dana (a guess)", "Addressing: from context",
                     "Voices nobody named yet: S1 (said: \"so we need the caps\")", "Refused pairings (never again): S1 is not robert",
                     "[3] 0:03 Dana? (S2): I can do it.", "(none: this meeting has no agenda)"):
            self.assertIn(part, text)
        self.assertIn("Addressing: by name", ml.tick_input({}, lines, st))
        self.assertEqual(ml.proposal_line({"id": "p-1", "kind": "task", "text": "", "request": True}),
                         "[p-1] task (asked): (what should it say?) → owner?")
        # a request still waiting for its words never shows its stop as the text (Claude could write a task "u12")
        self.assertEqual(ml.proposal_line({"id": "p-2", "kind": "task", "text": None, "of": "u12", "request": True,
                                           "missing": "text", "owner": "ana"}),
                         "[p-2] task (asked): (what should it say?) → @ana")
        self.assertEqual(ml.proposal_line({"id": "p-3", "kind": "next", "text": None, "of": "t14"}), "[p-3] next item: t14")

    def test_the_view_says_where_the_talk_is_in_words(self) -> None:
        # the terminal pane follows the talk: the stop the extractor read, with its words from the session's context
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "20261007-140000-meeting"
            folder.mkdir()
            (folder / "context.json").write_text(json.dumps({"stops": [{"id": "u12", "kind": "update", "text": "Re-run ICA"}]}), encoding="utf-8")
            row = {"tick": 1, "at": "2026-10-07T14:01:00Z", "upto": 3, "stop": "u12", "digest": [], "proposals": [], "points": [],
                   "question": {"addressed": False, "text": None, "lang": None}, "participants": []}
            (folder / "extract.jsonl").write_text(json.dumps(row) + "\n", encoding="utf-8")
            got = ml.view(folder)
            self.assertEqual((got["stop"], got["stop_text"]), ("u12", "Re-run ICA"))
            (folder / "context.json").unlink()
            self.assertIsNone(ml.view(folder)["stop_text"], "no context: the id alone")

    def test_profiles_only_from_a_hive_clone_whose_consents_can_be_read(self) -> None:
        # a clone kept elsewhere (user.yaml local:) must not look like a hive without consents: that would delete
        # every profile of the hive on this machine
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            clone = home / ".neuroflow" / "hives" / "lab"
            self.assertIsNone(ml._hive_root(home, {"hive": "lab"}, "lab"), "no clone: no profile, none deleted")
            clone.mkdir(parents=True)
            self.assertIsNone(ml._hive_root(home, {"hive": "lab"}, "lab"), "a folder that is no clone")
            (clone / ".git").mkdir()
            self.assertEqual(ml._hive_root(home, {"hive": "lab"}, "lab"), clone)
            elsewhere = home / "work" / "lab-hive"
            elsewhere.mkdir(parents=True)
            self.assertEqual(ml._hive_root(home, {"hive": "lab", "hive_root": str(elsewhere)}, "lab"), elsewhere)
            self.assertIsNone(ml._hive_root(home, {"hive": "lab", "hive_root": str(home / "gone")}, "lab"))
            self.assertIsNone(ml._hive_root(home, {"hive": "../x"}, "../x"))

    def test_output_is_utf8_on_a_console_that_cannot_encode_it(self) -> None:
        # Windows consoles (cp1250, cp1252) cannot encode → or ✓: a print must never end the follower or the extractor
        import os
        import subprocess
        with tempfile.TemporaryDirectory() as tmp:
            env = {**os.environ, "PYTHONIOENCODING": "cp1252", "PYTHONUTF8": "0"}
            out = subprocess.run([sys.executable, str(SCRIPTS / "meeting_live.py"), "settings", "--home", tmp],
                                 capture_output=True, env=env, timeout=60)
            self.assertEqual(out.returncode, 0, out.stderr.decode("utf-8", "replace"))
            code = ("import importlib.util, sys; spec = importlib.util.spec_from_file_location('ml', sys.argv[1]); "
                    "ml = importlib.util.module_from_spec(spec); spec.loader.exec_module(ml); ml._utf8_output(); "
                    "print(ml.proposal_line({'id': 'p-1', 'kind': 'task', 'text': 'Žádost', 'owner': 'ana'})); print('✓ done')")
            out = subprocess.run([sys.executable, "-c", code, str(SCRIPTS / "meeting_live.py")], capture_output=True, env=env, timeout=60)
            self.assertEqual(out.returncode, 0, out.stderr.decode("utf-8", "replace"))
            self.assertEqual(out.stdout.decode("utf-8").split(), ["[p-1]", "task:", "Žádost", "→", "@ana", "✓", "done"])


class PeopleTest(unittest.TestCase):
    """Who is who: names held to the lines, guesses marked, and the person's word over the model's."""

    LINES = {1: {"n": 1, "speaker": "S1", "text": "Hi, I am Dana, from the imaging core."},
             2: {"n": 2, "speaker": "S2", "text": "Robert, what do you think?"},
             3: {"n": 3, "speaker": "S3", "text": "I think we wait."},
             4: {"n": 4, "speaker": "S2", "text": "So S3 is Robert, and the one before was Danou."}}

    def test_a_name_is_held_to_the_lines_it_cites(self) -> None:
        got = ml.check_people([
            {"label": "S1", "name": "Dana", "how": "introduced", "evidence": [1]},
            {"label": "S3", "name": "Robert", "how": "introduced", "evidence": [2, 3]},
            {"label": "S3", "name": "Robert", "how": "introduced", "evidence": [4]},
            {"label": "S1", "name": "Dana", "how": "introduced", "evidence": [4]},
            {"label": "S4", "name": "Eva", "how": "introduced", "evidence": [2]},
            {"label": "S3", "name": "Robert", "how": "not", "evidence": []},
            {"label": "S2", "name": "Ben", "how": "introduced", "evidence": []},
        ], self.LINES, fallback=[3])
        self.assertEqual([(p["label"], p["how"]) for p in got],
                         [("S1", "introduced"), ("S3", "answered"), ("S3", "introduced"), ("S1", "answered"),
                          ("", "addressed"), ("S3", "not"), ("", "addressed")])

    def test_the_persons_word_beats_the_model(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            sid, folder = recording(home, [("Hi, I am Dana.", "S1"), ("Robert, ready?", "S1"), ("Yes.", "S2"),
                                           ("Good.", "S2"), ("Fine.", "S2"), ("Next.", "S3")])
            ma.append_jsonl(folder / "extract.jsonl", {"tick": 1, "upto": 3, "participants": [
                {"label": "S1", "name": "Dana", "handle": None, "how": "introduced"},
                {"label": "S2", "name": "Robert", "handle": None, "how": "answered"}]})
            st = ml.state(folder)
            names = {v["label"]: (v["name"], v["how"], v["lines"]) for v in st["voices"]}
            self.assertEqual(names, {"S1": ("Dana", "introduced", 2), "S2": ("Robert", "answered", 3), "S3": (None, None, 1)})
            self.assertEqual(st["ask"], [], "S3 spoke once: nobody is asked yet")
            ma.append_jsonl(folder / "extract.jsonl", {"tick": 2, "upto": 6, "participants": [
                {"label": "S1", "name": "Eva", "handle": None, "how": "answered"}]})
            self.assertEqual({v["label"]: v["name"] for v in ml.state(folder)["voices"]}["S1"], "Dana",
                             "a guess never takes the voice of someone who introduced themselves")
            ml.name_voice(folder, "S2", refuse=True, name="Robert")
            st = ml.state(folder)
            self.assertIsNone(next(v for v in st["voices"] if v["label"] == "S2")["name"])
            self.assertEqual([a["label"] for a in st["ask"]], ["S2"], "heard three times, nobody named: asked")
            self.assertEqual(st["refused"], [{"label": "S2", "name": "robert"}])
            ma.append_jsonl(folder / "extract.jsonl", {"tick": 3, "upto": 6, "participants": [
                {"label": "S2", "name": "Robert", "handle": None, "how": "introduced"}]})
            self.assertIsNone(next(v for v in ml.state(folder)["voices"] if v["label"] == "S2")["name"],
                              "a refused pairing stays refused")
            ml.name_voice(folder, "S2", name="Ben Example", handle="@ben")
            st = ml.state(folder)
            self.assertEqual(next(v for v in st["voices"] if v["label"] == "S2")["handle"], "ben")
            self.assertEqual(st["ask"], [])
            ml.name_voice(folder, "S1", name="Ben Example", handle="ben")
            voices = {v["label"]: v["handle"] for v in ml.state(folder)["voices"]}
            self.assertEqual((voices["S1"], voices["S2"]), ("ben", None), "one person, one voice: the newest word wins")
            ml.name_voice(folder, "S2", skip=True)
            ml.name_voice(folder, "S2")  # unnamed again
            self.assertEqual(ml.state(folder)["ask"], [], "a skipped voice is not asked about again")
            with self.assertRaises(ml.UsageError):
                ml.name_voice(folder, "not a label!", name="x")
            with self.assertRaises(ml.UsageError):
                ml.name_voice(folder, "S2", refuse=True)
            view = json.loads((folder / "view.json").read_text(encoding="utf-8"))
            self.assertEqual(view["session"], sid)

    def test_one_line_given_to_another_voice(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            sid, folder = recording(home, [("First.", "S1"), ("Second.", "S1")])
            row = ma.segments(sid, home)[1]
            ml.set_line(folder, row["chunk"], row["start"], "@ana")
            self.assertEqual([r["speaker"] for r in ma.segments(sid, home)], ["S1", "ana"])
            ml.set_line(folder, row["chunk"], row["start"], "S2")
            self.assertEqual([r["speaker"] for r in ma.segments(sid, home)], ["S1", "S2"], "the last word on a line wins")
            with self.assertRaises(ml.Finding):
                ml.set_line(folder, 99, 0.0, "S1")
            with self.assertRaises(ml.UsageError):
                ml.set_line(folder, row["chunk"], row["start"], "two words")


class NotesTest(unittest.TestCase):
    """#303: the digest goes into the meeting as it is made, beside whatever else writes the file."""

    def test_the_digest_goes_to_the_end_of_the_notes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "m.md"
            path.write_bytes("\ufeff---\ntitle: Lab\n---\r\n## Agenda\r\n- one\r\n\r\n## Notes\r\n[10:00] typed\r\n\r\n## Decisions\r\n".encode("utf-8"))
            line = ml.digest_line("Ana reruns the ICA.", "2026-12-12T09:05:00Z")
            self.assertRegex(line, r"^\[\d\d:\d\d\] Ana reruns the ICA\. — live$")
            self.assertEqual(ml.write_notes(path, [line]), 1)
            self.assertEqual(ml.write_notes(path, [line]), 0, "a line already there is not written twice")
            raw = path.read_bytes()
            self.assertTrue(raw.startswith(b"\xef\xbb\xbf"), "the BOM stays")
            text = raw.decode("utf-8-sig")
            self.assertIn(f"[10:00] typed\r\n{line}\r\n\r\n## Decisions", text, "CRLF kept, before the next section")
            bare = Path(tmp) / "bare.md"
            bare.write_text("# Lab\n\nSome text.\n", encoding="utf-8")
            ml.write_notes(bare, [line])
            self.assertEqual(bare.read_text(encoding="utf-8"), f"# Lab\n\nSome text.\n\n## Notes\n\n{line}\n")
            empty = Path(tmp) / "empty.md"
            empty.write_text("## Notes\n\n## Decisions\n", encoding="utf-8")
            ml.write_notes(empty, [line])
            self.assertEqual(empty.read_text(encoding="utf-8"), f"## Notes\n\n{line}\n\n## Decisions\n")

    def test_a_writer_that_raced_is_read_again(self) -> None:
        from unittest import mock
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "m.md"
            path.write_text("## Notes\n[10:00] typed\n", encoding="utf-8")
            real = ml._meeting_audio().replace_file
            calls = {"n": 0}
            original_stat = Path.stat

            def racing_stat(self, *a, **k):
                result = original_stat(self, *a, **k)
                if self == path and calls["n"] == 1:  # the second look, just before the write: someone wrote it
                    calls["n"] += 1
                    data = self.read_text(encoding="utf-8") + "[10:01] typed meanwhile\n"
                    self.write_text(data, encoding="utf-8")
                    import os as _os
                    _os.utime(self, ns=(result.st_atime_ns, result.st_mtime_ns + 10_000_000))
                    return original_stat(self, *a, **k)
                if self == path:
                    calls["n"] += 1
                return result
            with mock.patch.object(Path, "stat", racing_stat):
                self.assertEqual(ml.write_notes(path, ["[10:02] digest — live"]), 1)
            self.assertEqual(path.read_text(encoding="utf-8"),
                             "## Notes\n[10:00] typed\n[10:01] typed meanwhile\n[10:02] digest — live\n")
            del real


class SettingsTest(unittest.TestCase):
    def test_this_machines_voice_settings(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            self.assertEqual(ml.settings(home), ml.SETTINGS_DEFAULTS)
            path = ml.settings_path(home)
            path.parent.mkdir(parents=True)
            path.write_text(json.dumps({"mode": "global", "python": "/x/python", "speak": "loud", "wake": "context"}), encoding="utf-8")
            self.assertEqual((ml.settings(home)["speak"], ml.settings(home)["wake"]), ("on", "context"), "a bad value reads as the default")
            got = ml.set_settings(home, speak="off", final="off", final_model="opus")
            self.assertEqual((got["speak"], got["final"], got["final_model"]), ("off", "off", "opus"))
            raw = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual((raw["mode"], raw["python"]), ("global", "/x/python"), "neuroflow live's own keys stay")
            for bad in ({"wake": "shout"}, {"volume": "11"}, {"model": "two words"}):
                with self.assertRaises(ml.UsageError):
                    ml.set_settings(home, **bad)
            self.assertEqual(ml.set_settings(home, speak=None)["speak"], "on", "None takes it back to the default")
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(ml.main(["--home", str(home), "settings", "--set", "follow=off", "--json"]), 0)
            self.assertEqual(ml.settings(home)["follow"], "off")
            self.assertEqual(ml.main(["--home", str(home), "settings", "--set", "follow"]), 2)

    def test_one_language_for_a_meeting_and_who_records_the_microphone(self) -> None:
        # #313: proposals and digest switched languages within one meeting; the browser lost minutes of sound
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            self.assertEqual((ml.settings(home)["lang"], ml.settings(home)["capture"]), ("agenda", "machine"))
            self.assertEqual(ml.set_settings(home, lang="cs", capture="browser")["lang"], "cs")
            self.assertEqual(ml.settings(home)["capture"], "browser")
            for bad in ({"lang": "Czech please"}, {"capture": "phone"}):
                with self.assertRaises(ml.UsageError):
                    ml.set_settings(home, **bad)
            self.assertIn("Language: cs", ml.tick_input({"lang": "cs"}, [], {}))
            self.assertIn("the agenda's", ml.tick_input({}, [], {}))
            self.assertIn("the language it was said in", ml.tick_input({"lang": "said"}, [], {}))


class FinalPassTest(unittest.TestCase):
    """#305: before the close, the whole transcript once more for what the live ticks missed."""

    def test_windows_overlap_so_nothing_said_across_a_cut_is_lost(self) -> None:
        lines = [{"n": i, "text": "x" * 100} for i in range(1, 41)]
        parts = ml.windows(lines, budget=1000)
        self.assertGreater(len(parts), 3)
        for a, b in zip(parts, parts[1:]):
            self.assertEqual(a[-ml.EARLIER_LINES:], b[:ml.EARLIER_LINES])
        self.assertEqual(parts[-1][-1]["n"], 40)

    def test_the_final_pass_adds_what_was_missed_once(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            sid, folder = recording(home, [("Ana takes the ethics form.", "S1"), ("And we keep the old filter.", "S2")])
            old = ml.stable_id("task", "Ethics form", None)
            ma.append_jsonl(folder / "extract.jsonl", {"tick": 1, "upto": 2, "proposals": [
                {"id": old, "kind": "task", "text": "Ethics form", "owner": None}]})
            ml.answer(folder, old, "dismiss", "ana")
            answer = {"proposals": [{"kind": "task", "text": "Ethics form"},
                                    {"kind": "decision", "text": "Keep the old filter", "evidence": [2]},
                                    {"kind": "consent", "text": "yes"}]}
            sent = []

            class Session:
                def ask(self, text, timeout):
                    sent.append(text)
                    return json.dumps(answer), 2.0, None
            lines = ml.Extractor(folder, dict, Session()).lines(sid, home)
            row = ml.final_pass(folder, lines, {"stops": [], "roster": []}, Session())
            self.assertEqual([(p["kind"], p["text"], p["final"]) for p in row["proposals"]],
                             [("decision", "Keep the old filter", True)], "never a dismissed one, never a consent")
            self.assertIn("Proposals dismissed: task \"Ethics form\"", sent[0])
            self.assertIn("The transcript (the whole transcript", sent[0])
            self.assertIsNone(ml.final_pass(folder, lines, {}, Session()), "once per recording")
            st = ml.state(folder)
            self.assertEqual(st["final"]["proposals"], 1)
            self.assertTrue(next(p for p in st["proposals"] if p["kind"] == "decision")["final"])
            self.assertTrue(ml.proposal_line(row["proposals"][0]).endswith("] decision (after the meeting): Keep the old filter"))

            class Silent:
                def ask(self, text, timeout):
                    return None, 1.0, "no answer in 180 s"
            with self.assertRaises(RuntimeError):
                ml.final_pass(folder, lines, {}, Silent(), force=True)

    def test_the_final_pass_writes_the_minutes_and_settles_every_tension(self) -> None:
        # #313: the final pass of a 43-minute meeting returned nothing; 7 tensions were left without an outcome
        stops = [{"id": "r3", "kind": "round", "text": "Updates"}, {"id": "t-00000001", "kind": "tension", "text": "Room"},
                 {"id": "t-00000002", "kind": "tension", "text": "Minuta ticha"}]
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            sid, folder = recording(home, [("The room is booked till December.", "S1"), ("Let us skip next week.", "S2")])
            answer = {"minutes": [{"stop": "t-00000001", "summary": ["Booked to the end of the year", "Book it again"]},
                                  {"stop": "nowhere", "summary": ["dropped"]}],
                      "proposals": [{"kind": "outcome", "of": f"t-0000000{i % 2 + 1}", "outcome": "info", "text": f"said {i}"}
                                    for i in range(2)]
                      + [{"kind": "update", "text": f"Update {i}", "owner": None, "who": "Marcelo"} for i in range(7)]
                      + [{"kind": "decision", "text": "Skip next week", "series": "skip-next"}]}
            sent = []

            class Session:
                def ask(self, text, timeout):
                    sent.append(text)
                    return json.dumps(answer), 2.0, None
            lines = ml.Extractor(folder, dict, Session()).lines(sid, home)
            row = ml.final_pass(folder, lines, {"stops": stops, "roster": [], "lang": "cs"}, Session())
            self.assertIn('Tensions without an outcome: t-00000001 "Room"; t-00000002 "Minuta ticha"', sent[0])
            self.assertIn("Language: cs", sent[0])
            self.assertEqual(row["minutes"], [{"stop": "t-00000001", "summary": ["Booked to the end of the year", "Book it again"]}])
            kinds = [p["kind"] for p in row["proposals"]]
            self.assertEqual(kinds.count("outcome"), 2)
            self.assertEqual(kinds.count("update"), 7, "more than a tick's six: the minutes of a whole meeting")
            self.assertEqual(row["lines"], 2)
            self.assertEqual(ml.state(folder)["final"]["minutes"], row["minutes"])


class TerminalRunTest(unittest.TestCase):
    """#303: in the terminal the digest reaches the meeting, and proposals reach a watcher, while it records."""

    def test_run_writes_the_digest_into_the_meeting_and_follow_prints_each_proposal_once(self) -> None:
        import io
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            sid, folder = recording(home, [("Ana reruns the ICA.", "S1"), ("By Friday.", "S1")])
            ma.close_session(sid, home)
            meeting = home / "2026-12-12-lab.md"
            meeting.write_text("---\ntitle: Lab\n---\n## Notes\n\n## Decisions\n", encoding="utf-8")
            tick = {"digest": ["Ana reruns the ICA by Friday."],
                    "proposals": [{"kind": "task", "text": "Rerun the ICA", "owner": "ana", "due": "2026-12-18"}]}
            last = {"proposals": [{"kind": "decision", "text": "Average reference", "evidence": [1]}]}

            def spawn(argv, cwd=None):
                final = ml.FINAL_SYSTEM in argv
                return FakeProc(lambda text, n: json.dumps(last if final else tick))
            out = io.StringIO()
            ml.run(sid, {"roster": [{"handle": "ana", "name": "Ana"}], "stops": []}, home, out=out, spawn=spawn,
                   poll=0.01, idle_exit=1.0, meeting=meeting, final=True)
            printed = out.getvalue().splitlines()
            self.assertIn("· Ana reruns the ICA by Friday.", printed)
            self.assertTrue(any(line.endswith("decision (after the meeting): Average reference") for line in printed))
            self.assertIn("✓ final pass: 1 more", printed)
            self.assertRegex(meeting.read_text(encoding="utf-8"),
                             r"## Notes\n\n\[\d\d:\d\d\] Ana reruns the ICA by Friday\. — live\n\n## Decisions")
            view = json.loads((folder / "view.json").read_text(encoding="utf-8"))
            self.assertTrue(view["ended"])
            self.assertEqual([p["kind"] for p in view["pending"]], ["task", "decision"])
            watched = io.StringIO()
            self.assertEqual(ml.follow(sid, home, out=watched, poll=0.01)["printed"], 2)
            self.assertTrue(watched.getvalue().endswith("✓ the recording has ended\n"))
            again = io.StringIO()
            self.assertEqual(ml.follow(sid, home, out=again, poll=0.01)["printed"], 0, "a watcher started again goes on")
            pid = view["pending"][0]["id"]
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(ml.main(["--home", str(home), "answer", "--session", sid, "--id", pid, "--action", "accept", "--json"]), 0)
            self.assertEqual(len(json.loads((folder / "view.json").read_text(encoding="utf-8"))["pending"]), 1,
                             "an answer redraws the pane")


class ContextModeTest(unittest.TestCase):
    """#305: no wake word, when the person chose so — the model decides from the words."""

    def test_context_needs_the_model_to_say_it_was_addressed_but_no_name(self) -> None:
        asked = []

        class Session:
            def __init__(self, answer):
                self.answer = answer

            def ask(self, text, timeout):
                asked.append(json.loads(text))
                return json.dumps(self.answer), 0.3, None
        context = CommandTest.CONTEXT
        got = ml.CommandReader(Session({"addressed": True, "intent": "next"})).read("next item please", "context", context)
        self.assertEqual(got["intent"], "next")
        self.assertEqual(asked[-1]["mode"], "context", "no name needed: the words go to the reader")
        self.assertEqual(ml.CommandReader(Session({"intent": "next"})).read("next item please", "context", context)["intent"],
                         "none", "unless the model says it was for neuroflow, nothing happens")
        got = ml.PromptReader(Session({"addressed": True, "intent": "prompt", "prompt": "rerun the ICA"})).read(
            "rerun the ICA", "context", {"sessions": []})
        self.assertEqual(got["prompt"], "rerun the ICA")
        self.assertEqual(ml.PromptReader(Session({"intent": "prompt", "prompt": "x"})).read("x", "context", {})["intent"], "none")
        self.assertIn('Mode "context"', ml.COMMAND_SYSTEM)
        self.assertIn('Mode "context"', ml.PROMPT_SYSTEM)


if __name__ == "__main__":
    unittest.main()
