"""live_listen.py: where the words go (the sessions, the two modes), the name, the inbox and the answers, the
segmenter, the listener over stubbed engines, the state files on Windows, this machine's setup (which Python, the plan)
and the speech Python that meeting_audio.py and the app hand over to. No microphone, no model, no network."""

from __future__ import annotations

import importlib.util
import json
import math
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "skills" / "phase-meeting" / "scripts"


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


ll = _load("live_listen")
ma = ll.ma
ml = ll.ml


def session(sid: str, *, focus: str = "blurred", focused_at: int = 0, typed_at: int = 0, alive: bool = True,
            folder: str | None = None) -> dict:
    return {"session": sid, "cwd": f"/work/{folder or sid}", "folder": folder or sid, "focus": focus,
            "focused_at": focused_at, "typed_at": typed_at, "at": 1, "busy": False, "alive": alive}


class Clock:
    def __init__(self, t: float = 1000.0) -> None:
        self.t = t

    def __call__(self) -> float:
        return self.t


class Heard(list):
    """An utterance: as many samples as it lasted, and what the stub recogniser hears in it."""

    def __init__(self, text: str, seconds: float = 1.0) -> None:
        super().__init__([0.0] * int(seconds * ll.RATE))
        self.text = text


class Talking:
    """A segmenter stub whose `in_speech` a test sets: whether the person is speaking at that moment; `pieces` are the
    utterances its next feed gives."""

    def __init__(self) -> None:
        self.in_speech = False
        self.pieces: list = []

    def feed(self, block) -> list:
        out, self.pieces = self.pieces, []
        return out

    def reset(self) -> None:
        self.in_speech = False


class Reader:
    def __init__(self, answer: dict | None = None) -> None:
        self.answer = answer or {"intent": "none"}
        self.calls: list[tuple[str, str, dict]] = []

    def read(self, text: str, mode: str, context: dict) -> dict:
        self.calls.append((text, mode, context))
        return dict(self.answer)


class Voice:
    def __init__(self) -> None:
        self.speaking = False
        self.enabled = True
        self.text = ""
        self.tones = 0
        self.stops = 0
        self.said: list[str] = []

    def tone(self) -> None:
        self.tones += 1

    def stop(self) -> None:
        self.stops += 1
        self.speaking = False

    def say(self, text: str, lang: str | None) -> bool:
        if not getattr(self, "enabled", True):
            return False
        self.said.append(text)
        self.text = text
        return True


class Base(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        self.live = self.home / ".neuroflow" / "app" / "live"

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def presence(self, sid: str, *, focus: str = "blurred", at: int | None = None, focused_at: int = 0,
                 typed_at: int = 0, folder: str | None = None) -> None:
        ll.write_json(self.live / "sessions" / f"{sid}.json", {
            "session": sid, "cwd": f"C:\\Work\\{folder or sid}", "folder": folder or sid, "focus": focus,
            "focusedAt": focused_at, "typedAt": typed_at, "busy": False, "at": ll.now_ms() if at is None else at})

    def inbox(self, sid: str) -> list[dict]:
        folder = self.live / "inbox" / sid
        return [json.loads(p.read_text(encoding="utf-8")) for p in sorted(folder.glob("*.json"))] if folder.is_dir() else []


class TestWhereTheWordsGo(Base):
    def test_focus_mode_takes_the_terminal_in_front_and_pauses_without_one(self) -> None:
        a = session("a", focus="focused", focused_at=5)
        b = session("b", focus="blurred", typed_at=50)
        self.assertEqual(ll.pick_target([a, b], "focus")["session"], "a")
        self.assertIsNone(ll.pick_target([session("a"), b], "focus"))
        # a terminal that reports no focus: the one used last among those
        u1, u2 = session("u1", focus="unknown", typed_at=3), session("u2", focus="unknown", focused_at=9)
        self.assertEqual(ll.pick_target([u1, u2, b], "focus")["session"], "u2")

    def test_global_mode_takes_the_one_in_front_else_the_one_used_last(self) -> None:
        a, b = session("a", typed_at=10), session("b", focused_at=40)
        self.assertEqual(ll.pick_target([a, b], "global")["session"], "b")
        c = session("c", focus="focused", focused_at=1)
        self.assertEqual(ll.pick_target([a, b, c], "global")["session"], "c")
        self.assertIsNone(ll.pick_target([session("x", alive=False)], "global"))

    def test_a_named_session_wins_and_a_closed_one_never_counts(self) -> None:
        a, b = session("a", focus="focused", focused_at=9), session("b")
        self.assertEqual(ll.pick_target([a, b], "focus", prefer="b")["session"], "b")
        self.assertEqual(ll.pick_target([a, session("b", alive=False)], "focus", prefer="b")["session"], "a")

    def test_the_sessions_are_read_from_the_mod_files_and_held_to_their_names(self) -> None:
        self.presence("s-1", focus="focused", folder="paper")
        self.presence("s-2", at=ll.now_ms() - 60_000)
        ll.write_json(self.live / "sessions" / "s-3.json", {"session": "other", "at": ll.now_ms()})
        (self.live / "sessions" / "s-4.json").write_text("{broken", encoding="utf-8")
        seen = {s["session"]: s for s in ll.read_sessions(self.home)}
        self.assertEqual(sorted(seen), ["s-1", "s-2"])
        self.assertTrue(seen["s-1"]["alive"])
        self.assertEqual(seen["s-1"]["folder"], "paper")
        self.assertEqual(seen["s-1"]["focus"], "focused")
        self.assertFalse(seen["s-2"]["alive"])

    def test_the_reader_sees_numbered_sessions_with_the_default_marked(self) -> None:
        a, b = session("a", typed_at=10), session("b", focus="focused", focused_at=40)
        listed = ll.numbered([a, b, session("z", alive=False)], b)
        self.assertEqual([(s["n"], s["session"], s["default"], s["focused"]) for s in listed],
                         [(1, "b", True, True), (2, "a", False, False)])


class TestTheName(unittest.TestCase):
    def test_the_name_alone_is_read_here_anything_beside_it_goes_to_the_model(self) -> None:
        for text in ("Neuroflow.", "neuroflow?", "neuro flow", "Neurof low"):
            self.assertTrue(ll.name_alone(text), text)
        for text in ("Neuroflow, stop.", "hey neuroflow", "neuroflow run the tests", "neural network", ""):
            self.assertFalse(ll.name_alone(text), text)

    def test_the_name_is_heard_as_the_recogniser_writes_it_never_a_near_word(self) -> None:
        for text in ("Neuroflow, run the tests", "Neurof EG in the MRI model", "neural flow, next", "Nero flow, stop"):
            self.assertTrue(ml.wake_match(text), text)
        for text in ("a neural network model", "neuroscience is hard", "the flow of the data"):
            self.assertFalse(ml.wake_match(text), text)

    def test_the_voice_heard_back_is_an_echo(self) -> None:
        self.assertTrue(ll.is_echo("the ICA ran on twenty subjects", "The ICA ran on twenty four subjects."))
        self.assertFalse(ll.is_echo("neuroflow, stop", "The ICA ran on twenty four subjects."))
        self.assertFalse(ll.is_echo("", "anything"))


class TestTheReading(unittest.TestCase):
    def test_the_reader_is_held_to_what_exists(self) -> None:
        ctx = {"sessions": [{"n": 1, "folder": "a"}, {"n": 2, "folder": "b"}]}
        read = lambda answer, mode="wake": ml.parse_prompt(json.dumps(answer), ctx, mode)  # noqa: E731
        self.assertEqual(read({"addressed": True, "intent": "voice", "speak": "off"})["speak"], "off")
        self.assertEqual(read({"addressed": True, "intent": "voice", "speak": "loud"})["intent"], "none")
        self.assertEqual(read({"addressed": True, "intent": "prompt", "prompt": "x", "to": 9})["to"], None)
        self.assertEqual(read({"addressed": True, "intent": "prompt", "prompt": "x", "to": 2})["to"], 2)
        self.assertEqual(read({"addressed": False, "intent": "prompt", "prompt": "x"})["intent"], "none")
        self.assertEqual(read({"intent": "prompt", "prompt": "go on"}, "follow")["intent"], "prompt")
        self.assertEqual(read({"addressed": True, "intent": "mode", "mode": "everywhere"})["intent"], "none")


class TestTheFiles(Base):
    def test_an_inbox_item_is_one_file_named_by_a_time_ordered_id(self) -> None:
        first = ll.send(self.home, "s-1", "prompt", "rerun the ICA", "en")
        second = ll.send(self.home, "s-1", "stop")
        items = self.inbox("s-1")
        self.assertEqual([i["id"] for i in items], [first["id"], second["id"]])
        self.assertRegex(first["id"], r"^[0-9]{17}-[0-9a-f]{4}$")  # the form the mod accepts (lib/listen.ts)
        self.assertEqual(items[0]["text"], "rerun the ICA")
        self.assertEqual(items[1]["kind"], "stop")
        self.assertNotIn("said", items[0])  # the words as heard are never kept
        with self.assertRaises(ll.UsageError):
            ll.send(self.home, "../x", "prompt", "x")
        with self.assertRaises(ll.UsageError):
            ll.send(self.home, "s-1", "shell", "rm")

    def test_the_answers_are_taken_once_and_an_old_one_dropped(self) -> None:
        now = ll.now_ms()
        ll.write_json(self.live / "replies" / "1.json", {"id": "r1", "text": "Two failed.", "session": "s", "at": now})
        ll.write_json(self.live / "replies" / "2.json", {"id": "r2", "text": "old", "at": now - 120_000})
        taken = ll.take_replies(self.home, now)
        self.assertEqual([r["id"] for r in taken], ["r1"])
        self.assertEqual(list((self.live / "replies").glob("*.json")), [])
        self.assertEqual(ll.take_replies(self.home, now), [])

    def test_the_state_file_waits_for_a_reader_on_windows_and_never_ends_the_listener(self) -> None:
        path = self.live / "listen.json"
        real = os.replace
        calls = {"n": 0}

        def busy_twice(src, dst):
            calls["n"] += 1
            if calls["n"] <= 2:
                raise PermissionError(5, "Access is denied")
            return real(src, dst)

        with mock.patch.object(ll.os, "replace", busy_twice), mock.patch.object(ll.time, "sleep"):
            self.assertTrue(ll.write_json(path, {"a": 1}))
        self.assertEqual(json.loads(path.read_text(encoding="utf-8")), {"a": 1})
        with mock.patch.object(ll.os, "replace", side_effect=PermissionError(5, "denied")), \
                mock.patch.object(ll.time, "sleep"):
            self.assertFalse(ll.write_json(path, {"a": 2}))
        self.assertEqual(json.loads(path.read_text(encoding="utf-8")), {"a": 1})
        self.assertEqual(list(self.live.glob(".*.tmp")), [])

    def test_the_settings_are_this_machines_and_merged(self) -> None:
        self.assertEqual(ll.read_config(self.home)["mode"], "focus")
        ll.write_config(self.home, mode="global")
        ll.write_config(self.home, speak="off")
        config = ll.read_config(self.home)
        self.assertEqual((config["mode"], config["speak"]), ("global", "off"))
        with self.assertRaises(ll.UsageError):
            ll.setup(self.home, mode="everywhere")
        with self.assertRaises(ll.UsageError):
            ll.setup(self.home, python=str(self.home / "no-python"))


class TestTheSegmenter(unittest.TestCase):
    def test_a_word_between_two_silences_is_one_utterance_with_its_edges(self) -> None:
        seg = ll.EnergySegmenter()
        quiet = [0.0005 * math.sin(i / 3) for i in range(ll.BLOCK)]
        loud = [0.3 * math.sin(i / 5) for i in range(ll.BLOCK)]
        out = []
        for block in [quiet] * 10 + [loud] * 8 + [quiet] * 15:
            out += seg.feed(block)
        self.assertEqual(len(out), 1)
        self.assertGreaterEqual(len(out[0]), 8 * ll.BLOCK)
        self.assertFalse(seg.in_speech)

    def test_a_click_too_short_to_be_speech_is_dropped(self) -> None:
        seg = ll.EnergySegmenter()
        quiet = [0.0005] * ll.BLOCK
        click = [0.4] * (ll.BLOCK // 4)
        out = []
        for block in [quiet] * 10 + [click] + [quiet] * 15:
            out += seg.feed(block)
        self.assertEqual(out, [])


class TestTheListener(Base):
    def listener(self, answer: dict | None = None, mode: str = "focus") -> tuple:
        clock, reader, voice = Clock(), Reader(answer), Voice()
        listener = ll.Listener(self.home, mode, lambda u: (u.text, "en"), reader, voice, ll.EnergySegmenter(),
                               clock=clock, pid=4242)
        return listener, clock, reader, voice

    def two_sessions(self) -> None:
        self.presence("here-1", focus="focused", focused_at=ll.now_ms(), folder="neuroflow_dev")
        self.presence("other-2", focus="blurred", typed_at=ll.now_ms() - 5000, folder="eeg-model")

    def test_a_request_with_the_name_becomes_the_prompt_of_the_terminal_in_front(self) -> None:
        self.two_sessions()
        listener, clock, reader, voice = self.listener({"intent": "prompt", "prompt": "Run the tests.", "lang": "en"})
        listener.tick()
        result = listener.handle(Heard("Neuroflow, please run the tests"))
        self.assertEqual(result["intent"], "prompt")
        self.assertEqual(result["session"], "here-1")
        self.assertEqual(reader.calls[0][1], "wake")
        self.assertEqual([s["folder"] for s in reader.calls[0][2]["sessions"]], ["neuroflow_dev", "eeg-model"])
        self.assertEqual([i["text"] for i in self.inbox("here-1")], ["Run the tests."])
        self.assertEqual(self.inbox("other-2"), [])
        self.assertIn(result["id"], listener.waiting)
        self.assertEqual(listener.sent, "Run the tests.")

    def test_words_that_name_another_session_go_there(self) -> None:
        self.two_sessions()
        listener, *_ = self.listener({"intent": "prompt", "prompt": "Rerun the model fit.", "to": 2})
        listener.tick()
        self.assertEqual(listener.handle(Heard("neuroflow, in the eeg model rerun the fit"))["session"], "other-2")
        self.assertEqual([i["text"] for i in self.inbox("other-2")], ["Rerun the model fit."])

    def test_a_sentence_without_the_name_is_dropped_where_it_was_heard(self) -> None:
        self.two_sessions()
        listener, _, reader, _ = self.listener({"intent": "prompt", "prompt": "x"})
        listener.tick()
        self.assertIsNone(listener.handle(Heard("we should rerun the ICA tomorrow")))
        self.assertEqual(reader.calls, [])
        self.assertEqual(listener.said, "")

    def test_with_wake_context_no_name_is_needed_and_the_reader_decides(self) -> None:
        self.two_sessions()
        self.assertEqual(ll.set_wake(self.home, "context")["wake"], "context")
        listener, clock, reader, voice = self.listener({"addressed": True, "intent": "prompt", "prompt": "Rerun the ICA."})
        listener.tick()
        self.assertEqual(listener.snapshot()["wake"], "context")
        result = listener.handle(Heard("rerun the ICA for subject seven"))
        self.assertEqual((result["intent"], reader.calls[0][1]), ("prompt", "context"))
        listener.reader = Reader({"addressed": False, "intent": "none"})
        self.assertEqual(listener.handle(Heard("we should get lunch"))["intent"], "none")
        self.assertEqual([i["text"] for i in self.inbox("here-1")], ["Rerun the ICA."], "only what was meant for it")
        voice.speaking, voice.text = True, "The ICA ran on all subjects."
        self.assertIsNone(listener.handle(Heard("mhm")), "a backchannel over the voice is neither a prompt nor a stop")
        self.assertEqual(voice.stops, 0)
        voice.speaking = False
        ll.write_config(self.home, wake="name")
        clock.t += ll.FOLLOW_S + 5  # past the few seconds after a prompt in which the rest of it needs no name
        listener.tick()
        self.assertEqual(listener.wake, "name", "the switch takes at the next tick")
        self.assertIsNone(listener.handle(Heard("rerun it again")))
        with self.assertRaises(ll.UsageError):
            ll.set_wake(self.home, "always")

    def test_a_long_request_said_with_pauses_is_read_and_sent_once(self) -> None:
        # a pause longer than the utterance's end splits a long prompt: while the person speaks on, the piece is held
        # and the next joins it — one prompt, not the first half sent and the rest dropped for lacking the name
        self.two_sessions()
        listener, clock, reader, voice = self.listener({"intent": "prompt", "prompt": "Write the abstract and plan next week."})
        listener.segmenter = Talking()
        listener.tick()
        listener.segmenter.in_speech = True  # the person goes on talking
        held = listener.handle(Heard("Neuroflow, write the abstract for the conference", 3.0))
        self.assertEqual((held["intent"], reader.calls), ("held", []))
        listener.segmenter.in_speech = False
        clock.t += 2
        result = listener.handle(Heard("and then make me a plan for next week", 2.5))
        self.assertEqual(result["intent"], "prompt")
        self.assertEqual(reader.calls[0][0], "Neuroflow, write the abstract for the conference and then make me a plan for next week")
        self.assertEqual(reader.calls[0][1], "wake", "the joined request keeps its name")
        self.assertEqual(len(self.inbox("here-1")), 1)
        # what comes right after the prompt needs no name either (a correction, the rest of it)
        clock.t += 3
        reader.answer = {"intent": "prompt", "prompt": "Make it Friday."}
        self.assertEqual(listener.handle(Heard("no, make it Friday"))["intent"], "prompt")
        self.assertEqual(reader.calls[-1][1], "follow")

    def test_a_held_piece_is_read_alone_when_nothing_more_comes(self) -> None:
        self.two_sessions()
        listener, clock, reader, _ = self.listener({"intent": "prompt", "prompt": "Run the tests."})
        listener.segmenter = Talking()
        listener.tick()
        listener.segmenter.in_speech = True
        self.assertEqual(listener.handle(Heard("Neuroflow, run the tests"))["intent"], "held")
        listener.segmenter.in_speech = False  # a cough, too short to be an utterance: nothing more comes
        clock.t += ll.JOIN_WAIT_S + 0.5
        listener.tick()
        kind, payload, _ = listener.work.get_nowait()
        self.assertEqual((kind, payload), ("flush", None))
        listener.tick()
        self.assertTrue(listener.work.empty(), "flushed once")
        self.assertEqual(listener.handle(None)["intent"], "prompt")
        self.assertEqual([i["text"] for i in self.inbox("here-1")], ["Run the tests."])
        self.assertIsNone(listener.held)
        self.assertIsNone(listener.handle(None), "nothing held: nothing to read")

    def test_more_said_while_it_was_read_joins_the_request(self) -> None:
        self.two_sessions()
        listener, clock, reader, _ = self.listener({"intent": "prompt", "prompt": "Half of it."})
        listener.segmenter = Talking()
        listener.tick()

        def read_while_speaking(text, how, context):
            listener.segmenter.in_speech = True  # the person goes on while the reader reads
            reader.calls.append((text, how, context["sessions"]))
            return {"intent": "prompt", "prompt": "Half of it."}

        listener.reader = type("R", (), {"read": staticmethod(read_while_speaking)})()
        self.assertEqual(listener.handle(Heard("Neuroflow, rerun the ICA"))["intent"], "held")
        self.assertEqual(self.inbox("here-1"), [], "nothing sent while the person still speaks")
        listener.segmenter.in_speech = False
        listener.reader = reader
        reader.answer = {"intent": "prompt", "prompt": "Rerun the ICA for subject seven and eight."}
        clock.t += 2
        self.assertEqual(listener.handle(Heard("for subject seven and eight"))["intent"], "prompt")
        self.assertEqual([i["text"] for i in self.inbox("here-1")], ["Rerun the ICA for subject seven and eight."])

    def test_a_presence_being_rewritten_never_drops_the_words_in_progress(self) -> None:
        # the mod rewrites a session's presence (a turn starts, the focus moves); read at that moment the file is empty
        # or locked. The session must not vanish, and the words being said must not be thrown away with it.
        self.two_sessions()
        listener, clock, reader, _ = self.listener({"intent": "prompt", "prompt": "Plan next week."})
        listener.segmenter = Talking()
        listener.tick()
        self.assertEqual(listener.target["session"], "here-1")
        (self.live / "sessions" / "here-1.json").write_text("", encoding="utf-8")  # half written
        (self.live / "sessions" / "other-2.json").write_text("{", encoding="utf-8")
        listener.segmenter.in_speech = True
        listener.tick()
        self.assertEqual([s["session"] for s in listener.sessions], ["here-1", "other-2"], "the last reading is kept")
        self.assertEqual(listener.target["session"], "here-1")
        self.assertTrue(listener.segmenter.in_speech, "the words in progress were not reset")
        self.assertNotEqual(listener.state, "paused")

    def test_a_session_gone_for_a_moment_keeps_the_target_then_pauses(self) -> None:
        self.presence("only", focus="focused", focused_at=ll.now_ms())
        listener, clock, reader, _ = self.listener({"intent": "prompt", "prompt": "Run it."})
        listener.segmenter = Talking()
        listener.tick()
        (self.live / "sessions" / "only.json").unlink()  # the window really went away
        listener.segmenter.in_speech = True
        listener.tick()
        self.assertEqual(listener.target["session"], "only", "a moment's absence keeps the words going")
        self.assertTrue(listener.segmenter.in_speech)
        clock.t += ll.TARGET_LOST_S + 0.5
        listener.tick()
        self.assertIsNone(listener.target)
        self.assertEqual(listener.state, "paused")
        self.assertFalse(listener.segmenter.in_speech, "after that, the words in progress are dropped")

    def test_only_speech_begun_after_a_piece_counts_as_speaking_on(self) -> None:
        # the VAD still reports speech during the silence that ends a piece: that is not the person going on, so a
        # lone request is read at once, not held
        self.two_sessions()
        listener, clock, reader, _ = self.listener({"intent": "prompt", "prompt": "Run the tests."})
        listener.segmenter = Talking()
        listener.tick()
        listener.segmenter.in_speech = True
        listener.feed([0.0] * ll.BLOCK)  # speech begins
        clock.t += 2
        listener.piece_at = clock.t  # the piece ends while the VAD still says speech
        self.assertFalse(listener.continuing())
        self.assertEqual(listener.handle(Heard("Neuroflow, run the tests"))["intent"], "prompt", "read at once")
        listener.segmenter.in_speech = False
        listener.feed([0.0] * ll.BLOCK)
        clock.t += 1
        listener.segmenter.in_speech = True
        listener.feed([0.0] * ll.BLOCK)  # new words after the piece: the person goes on
        self.assertTrue(listener.continuing())
        reader.answer = {"intent": "prompt", "prompt": "Plan next week."}
        self.assertEqual(listener.handle(Heard("Neuroflow, plan next week"))["intent"], "held")
        clock.t += ll.JOIN_WAIT_S - 0.5
        listener.segmenter.in_speech = False
        listener.tick()
        self.assertTrue(listener.work.empty(), "the wait counts from the last words begun")

    def test_a_piece_cut_at_the_longest_length_waits_for_the_rest(self) -> None:
        # twenty seconds without a pause: the recogniser cuts the piece while the person still speaks, so the VAD
        # never stopped hearing speech; the piece is held for the rest, not sent alone
        self.two_sessions()
        listener, clock, reader, _ = self.listener({"intent": "prompt", "prompt": "Process twenty subjects."})
        listener.segmenter = Talking()
        listener.tick()
        listener.segmenter.in_speech = True
        listener.feed([0.0] * ll.BLOCK)  # speech begins
        clock.t += ll.MAX_UTTERANCE_S
        listener.segmenter.pieces = [[0.0] * int(ll.MAX_UTTERANCE_S * ll.RATE)]
        listener.feed([0.0] * ll.BLOCK)  # cut at the longest, speech goes on
        self.assertTrue(listener.continuing())
        listener.work.get_nowait()
        self.assertEqual(listener.handle(Heard("Neuroflow, process twenty subjects, ten controls"))["intent"], "held")
        clock.t += 3
        listener.segmenter.pieces = [[0.0] * ll.RATE]
        listener.feed([0.0] * ll.BLOCK)  # a short piece ending on a pause, the VAD still on: not going on by itself
        listener.work.get_nowait()
        self.assertFalse(listener.continuing())

    def test_words_that_begin_with_another_session_go_there_when_the_reader_named_none(self) -> None:
        self.two_sessions()
        listener, clock, reader, _ = self.listener({"intent": "prompt", "prompt": "rebuild the figures", "to": None})
        listener.tick()
        result = listener.handle(Heard("Neuroflow, in eeg model, rebuild the figures"))
        self.assertEqual(result["session"], "other-2", "the folder it began with, left out of the prompt")
        reader.answer = {"intent": "prompt", "prompt": "rebuild the figures", "to": 1}  # the default, wrongly
        self.assertEqual(listener.handle(Heard("Neuroflow, in eeg mod el, rebuild the figures"))["session"], "other-2",
                         "a folder the recogniser split still counts")
        reader.answer = {"intent": "prompt", "prompt": "compare it with the eeg model figures", "to": None}
        result = listener.handle(Heard("Neuroflow, compare the figures with the ones in the eeg model"))
        self.assertEqual(result["session"], "here-1", "a folder named inside the request stays a word of it")

    def test_the_reader_routes_only_to_a_session_the_words_name(self) -> None:
        self.two_sessions()
        listener, clock, reader, _ = self.listener({"intent": "prompt", "prompt": "When is the abstract due?", "to": 2})
        listener.tick()
        result = listener.handle(Heard("Neuroflow, when is the abstract due?"))
        self.assertEqual(result["session"], "here-1", "chosen by the topic, not named: the session in front")
        reader.answer = {"intent": "prompt", "prompt": "rebuild the figures", "to": 2}
        self.assertEqual(listener.handle(Heard("Neuroflow, in eeg model rebuild the figures"))["session"], "other-2")

    def test_a_request_heard_for_a_session_reaches_it_though_its_presence_blinked(self) -> None:
        self.presence("only", focus="focused", focused_at=ll.now_ms(), folder="work")
        listener, clock, reader, _ = self.listener({"intent": "prompt", "prompt": "Run the tests."})
        listener.tick()
        heard_for = listener.target
        listener.target, listener.sessions = None, []  # gone for the moment the request is read
        result = listener.handle(Heard("Neuroflow, run the tests"), heard_for)
        self.assertEqual(result["session"], "only")

    def test_a_short_call_then_a_request_goes_to_the_reader_to_judge(self) -> None:
        # name mode: the name said apart and misheard ("never of love"), then the question: both are read together
        self.presence("only", focus="focused", focused_at=ll.now_ms(), folder="work")
        listener, clock, reader, _ = self.listener({"intent": "prompt", "prompt": "What is new?"})
        listener.tick()
        self.assertIsNone(listener.handle(Heard("Never of love.")))
        self.assertEqual(reader.calls, [], "a short piece alone costs nothing")
        clock.t += 2.5
        result = listener.handle(Heard("What is new?", seconds=1.0))
        self.assertEqual(result["intent"], "prompt")
        self.assertEqual(reader.calls[-1][:2], ("Never of love. What is new?", "maybe"))

    def test_a_short_piece_long_before_the_request_is_not_a_call(self) -> None:
        self.presence("only", focus="focused", focused_at=ll.now_ms(), folder="work")
        listener, clock, reader, _ = self.listener({"intent": "prompt", "prompt": "What is new?"})
        listener.tick()
        self.assertIsNone(listener.handle(Heard("Never of love.")))
        clock.t += 20
        self.assertIsNone(listener.handle(Heard("What is new?")))
        self.assertIsNone(listener.handle(Heard("so where were we with the data from Monday")))
        clock.t += 1
        self.assertIsNone(listener.handle(Heard("What is new?")), "a long piece is never taken for a call")
        self.assertEqual(reader.calls, [])

    def test_a_failing_reader_is_logged_without_the_words(self) -> None:
        self.two_sessions()
        listener, *_ = self.listener({"intent": "none", "error": "no answer within 20 s"})
        listener.tick()
        listener.reader.answer = {"intent": "none", "error": "no answer within 20 s"}
        result = listener.handle(Heard("Neuroflow, what are my tasks"))
        self.assertEqual(result["error"], "no answer within 20 s")
        logged = (ll.live_dir(self.home) / "listen.log").read_text(encoding="utf-8")
        self.assertIn("reader: no answer within 20 s", logged)
        self.assertNotIn("tasks", logged)

    def test_the_name_alone_calls_it_and_the_next_words_need_no_name(self) -> None:
        self.two_sessions()
        listener, clock, reader, voice = self.listener({"intent": "prompt", "prompt": "What failed?"})
        listener.tick()
        self.assertEqual(listener.handle(Heard("Neuroflow?"))["intent"], "summon")
        self.assertEqual((voice.tones, reader.calls), (1, []))
        clock.t += 3
        self.assertEqual(listener.handle(Heard("what failed in the last run", 1.5))["intent"], "prompt")
        self.assertEqual(reader.calls[0][1], "follow")
        clock.t += ll.FOLLOW_S + 5
        self.assertIsNone(listener.handle(Heard("and what about subject seven")))

    def test_stop_goes_to_the_session_answering_the_spoken_prompt(self) -> None:
        self.two_sessions()
        listener, *_ = self.listener({"intent": "prompt", "prompt": "Fit the model.", "to": 2})
        listener.tick()
        listener.handle(Heard("neuroflow, in the eeg model fit it"))
        listener.reader = Reader({"intent": "stop"})
        self.assertEqual(listener.handle(Heard("neuroflow, stop"))["session"], "other-2")
        self.assertEqual([i["kind"] for i in self.inbox("other-2")], ["prompt", "stop"])

    def test_a_run_leaves_no_inbox_answer_or_presence_behind(self) -> None:
        ll.send(self.home, "old-1", "prompt", "left from an earlier run")
        ll.write_json(self.live / "replies" / "r.json", {"id": "r", "text": "x", "at": ll.now_ms()})
        self.presence("old-1")
        ll.clear_exchange(self.home)
        self.assertEqual([p for p in self.live.rglob("*") if p.is_file()], [])

    def test_stop_ends_the_turn_and_the_voice(self) -> None:
        self.two_sessions()
        listener, _, _, voice = self.listener({"intent": "stop"})
        listener.tick()
        self.assertEqual(listener.handle(Heard("Neuroflow, stop."))["intent"], "stop")
        self.assertEqual([i["kind"] for i in self.inbox("here-1")], ["stop"])
        self.assertEqual(voice.stops, 1)

    def test_a_mode_said_aloud_is_kept_and_off_ends_it(self) -> None:
        self.two_sessions()
        listener, *_ = self.listener({"intent": "mode", "mode": "global"})
        listener.tick()
        self.assertEqual(listener.handle(Heard("neuroflow, listen everywhere"))["mode"], "global")
        self.assertEqual(ll.read_config(self.home)["mode"], "global")
        self.assertEqual(ll.read_json(self.live / "control.json")["mode"], "global")
        listener.reader = Reader({"intent": "off"})
        listener.handle(Heard("neuroflow, stop listening"))
        self.assertEqual(listener.ended, "turned off by voice")

    def test_the_voice_heard_back_is_never_a_request(self) -> None:
        self.two_sessions()
        listener, _, reader, voice = self.listener({"intent": "prompt", "prompt": "x"})
        listener.tick()
        voice.speaking, voice.text = True, "Neuroflow ran the tests and two failed."
        self.assertIsNone(listener.handle(Heard("neuroflow ran the tests and two failed")))
        self.assertEqual(reader.calls, [])

    def test_focus_mode_with_no_claude_terminal_in_front_pauses_and_sends_nothing(self) -> None:
        self.presence("only", focus="blurred")
        listener, _, reader, _ = self.listener({"intent": "prompt", "prompt": "x"})
        listener.tick()
        self.assertEqual(listener.state, "paused")
        self.assertIsNone(listener.handle(Heard("neuroflow, run it")))
        self.assertEqual(json.loads((self.live / "listen.json").read_text(encoding="utf-8"))["target"], None)
        listener.mode = "global"
        listener.tick()
        self.assertEqual(listener.state, "listening")
        self.assertEqual(listener.target["session"], "only")

    def test_an_answer_to_a_spoken_prompt_is_read_aloud_and_opens_a_follow_up(self) -> None:
        self.two_sessions()
        listener, clock, _, voice = self.listener({"intent": "prompt", "prompt": "What failed?"})
        listener.tick()
        asked = listener.handle(Heard("neuroflow, what failed"))
        ll.write_json(self.live / "replies" / f"{asked['id']}.json",
                      {"id": asked["id"], "text": "Two subjects failed. Both had bad channels. Details follow.",
                       "reason": "answer", "at": ll.now_ms()})
        listener.tick()
        kind, text, lang = listener.work.get_nowait()
        self.assertEqual(kind, "reply")
        listener.speak_reply(text, lang)
        self.assertEqual(voice.said, ["Two subjects failed. Both had bad channels."])
        voice.speaking = False
        listener.tick()
        self.assertTrue(listener.snapshot()["follow"])

    def test_with_no_claude_code_session_for_two_minutes_it_stops(self) -> None:
        listener, clock, _, _ = self.listener()
        listener.tick()
        self.assertIsNone(listener.ended)
        clock.t += ll.IDLE_EXIT_S + 1
        listener.tick()
        self.assertEqual(listener.ended, "no Claude Code session is open")

    def test_a_microphone_that_gives_only_zeros_is_said_on_the_band(self) -> None:
        self.two_sessions()
        listener, clock, _, _ = self.listener()
        listener.tick()
        listener.feed([0.0] * ll.BLOCK)
        self.assertEqual(listener.snapshot()["mic"], "ok")
        clock.t += ll.SILENT_AFTER_S + 1
        listener.feed([0.0] * ll.BLOCK)
        self.assertEqual(listener.snapshot()["mic"], "silent")
        listener.feed([0.001 * math.sin(i) for i in range(ll.BLOCK)])  # a quiet room is still sound
        self.assertEqual(listener.snapshot()["mic"], "ok")

    def test_the_voice_switch_takes_at_once_from_the_command_or_aloud(self) -> None:
        self.two_sessions()
        listener, _, _, voice = self.listener({"intent": "voice", "speak": "off"})
        voice.enabled = True
        listener.tick()
        self.assertEqual(listener.snapshot()["speak"], "on")
        voice.speaking = True
        self.assertEqual(listener.handle(Heard("neuroflow, don't talk, just show it"))["speak"], "off")
        self.assertEqual((voice.enabled, voice.speaking, ll.read_config(self.home)["speak"]), (False, False, "off"))
        listener.speak_reply("Two failed.", "en")
        self.assertEqual(voice.said, [])
        # /neuroflow:live --voice on (live_listen.py voice on) is taken at the next tick
        self.assertEqual(ll.set_voice(self.home, "on")["speak"], "on")
        listener.tick()
        self.assertTrue(voice.enabled)
        with self.assertRaises(ll.UsageError):
            ll.set_voice(self.home, "loud")

    def test_the_stop_file_ends_it(self) -> None:
        listener, *_ = self.listener()
        self.live.mkdir(parents=True, exist_ok=True)
        (self.live / "stop").write_text("", encoding="utf-8")
        listener.tick()
        self.assertEqual(listener.ended, "stopped")


def probe(python: str, arch: str, version=(3, 12), complete: bool = False, ensurepip: bool = True, sound=None) -> dict:
    packages = {name: complete for name in ll.PACKAGES}
    if sound is not None:
        packages["sounddevice"] = sound
    return {"python": python, "arch": arch, "version": tuple(version), "ensurepip": ensurepip, "packages": packages}


class TestThisMachine(Base):
    def test_a_python_of_this_machines_architecture_with_the_packages_is_kept(self) -> None:
        infos = [probe("x64-full", "x64", complete=True), probe("arm-full", "arm64", complete=True)]
        self.assertEqual(ll.choose_python(infos, "arm64", "env"), (infos[1], None))

    def test_an_emulated_python_with_the_packages_loses_to_a_native_environment(self) -> None:
        infos = [probe("x64-full", "x64", complete=True), probe("arm-bare", "arm64", (3, 11))]
        self.assertEqual(ll.choose_python(infos, "arm64", "env"), (None, infos[1]))

    def test_without_a_native_python_the_emulated_one_with_the_packages_serves(self) -> None:
        infos = [probe("x64-full", "x64", complete=True)]
        self.assertEqual(ll.choose_python(infos, "arm64", "env"), (infos[0], None))

    def test_neuroflows_own_environment_is_reused_and_the_best_version_makes_a_new_one(self) -> None:
        env = probe("env", "x64")
        self.assertEqual(ll.choose_python([probe("sys", "x64", complete=False), env], "x64", "env"), (env, None))
        infos = [probe("py39", "x64", (3, 9)), probe("py314", "x64", (3, 14)), probe("py310", "x64", (3, 10)),
                 probe("py312", "x64", (3, 12)), probe("nopip", "x64", (3, 12), ensurepip=False)]
        self.assertEqual(ll.choose_python(infos, "x64", "env")[1]["python"], "py312")
        self.assertEqual(ll.choose_python([probe("py39", "x64", (3, 9))], "x64", "env"), (None, None))

    def test_the_architecture_comes_from_the_build_names(self) -> None:
        self.assertEqual([ll.arch_of(n) for n in ("ARM64", "aarch64", "AMD64", "x86_64", "arm64e", "riscv64")],
                         ["arm64", "arm64", "x64", "x64", "arm64", "riscv64"])
        for tag, want in (("win-amd64", "AMD64"), ("win-arm64", "ARM64"), ("win32", "x86"), ("macosx-11.0-arm64", "arm64")):
            with mock.patch.object(ma.sysconfig, "get_platform", return_value=tag):
                self.assertEqual(ma.python_arch(), want)

    def test_the_plan_names_each_part_and_installs_nothing_without_yes(self) -> None:
        bare = probe(sys.executable, "x64")
        with mock.patch.object(ll, "probe", return_value=bare), mock.patch.object(ll, "host_arch", return_value="x64"), \
                mock.patch.object(ma, "installed_models", return_value={n: False for n in ma.CATALOG}):
            result = ll.install(self.home, yes=False, voice="en_US-lessac-medium-int8", candidates=[sys.executable])
        steps = [item["step"] for item in result["plan"]]
        self.assertEqual(steps[0], "env")
        self.assertIn("packages", steps)
        self.assertEqual(sorted(i["name"] for i in result["plan"] if i["step"] == "model"),
                         sorted(n for n, s in ma.CATALOG.items() if s["required"]))
        self.assertIn("voice", steps)
        self.assertFalse(result["ready"])
        self.assertGreater(result["mb"], 400)
        self.assertFalse((self.live / "env").exists())
        self.assertFalse((self.live / "config.json").exists())
        with self.assertRaises(ma.UsageError):
            ll.install(self.home, voice="../evil", candidates=[sys.executable])

    def test_a_ready_machine_keeps_its_python_as_the_setting(self) -> None:
        full = probe("C:/py/python.exe", "x64", complete=True)
        with mock.patch.object(ll, "probe", return_value=full), mock.patch.object(ll, "host_arch", return_value="x64"), \
                mock.patch.object(ma, "installed_models", return_value={n: True for n in ma.CATALOG}), \
                mock.patch.object(ll, "check_in", return_value={"ready": True}):
            result = ll.install(self.home, candidates=["C:/py/python.exe"])
        self.assertEqual((result["ready"], result["plan"]), (True, []))
        self.assertEqual(ll.read_config(self.home)["python"], "C:/py/python.exe")

    def test_no_usable_python_is_a_finding_with_what_to_do(self) -> None:
        with mock.patch.object(ll, "probe", return_value=probe("old", "x64", (3, 8))), \
                mock.patch.object(ll, "host_arch", return_value="x64"):
            with self.assertRaises(ll.Finding) as caught:
                ll.install(self.home, candidates=["old"])
        self.assertTrue(caught.exception.data["manual"])

    def test_another_python_runs_without_the_variables_of_this_install(self) -> None:
        with mock.patch.dict(os.environ, {"PYTHONHOME": "C:/x64", "PYTHONPATH": "C:/lib"}):
            other = ll.child_env(str(self.home / "other" / "python.exe"))
            same = ll.child_env(sys.executable)
        self.assertNotIn("PYTHONHOME", other)
        self.assertNotIn("PYTHONPATH", other)
        self.assertEqual(same.get("PYTHONHOME"), "C:/x64")


class TestTheSpeechPython(Base):
    def test_meeting_audio_hands_over_to_the_machines_speech_python_once(self) -> None:
        other = self.home / "env" / "python.exe"
        other.parent.mkdir(parents=True)
        other.write_bytes(b"")
        self.assertIsNone(ma.speech_python(self.home))
        ll.write_config(self.home, python=str(other))
        self.assertEqual(ma.speech_python(self.home), str(other))
        ll.write_config(self.home, python=sys.executable)
        self.assertIsNone(ma.speech_python(self.home))
        ll.write_config(self.home, python=str(other))
        ran = []
        with mock.patch.object(ma, "_has", return_value=False), mock.patch.dict(os.environ, {}, clear=False), \
                mock.patch("subprocess.run", side_effect=lambda argv, env: ran.append((argv, env)) or
                           mock.Mock(returncode=0)):
            os.environ.pop(ma.HANDOVER, None)
            self.assertEqual(ma.handover(["check", "--json", "--home", str(self.home)]), 0)
            os.environ[ma.HANDOVER] = "1"
            self.assertIsNone(ma.handover(["check", "--json", "--home", str(self.home)]))
            os.environ.pop(ma.HANDOVER, None)
        self.assertEqual(ran[0][0][0], str(other))
        self.assertEqual(ran[0][0][-4:], ["check", "--json", "--home", str(self.home)])
        self.assertEqual(ran[0][1][ma.HANDOVER], "1")
        with mock.patch.object(ma, "_has", return_value=True):
            self.assertIsNone(ma.handover(["check", "--home", str(self.home)]))

    def test_json_and_home_are_taken_after_the_command_as_the_prose_writes_them(self) -> None:
        args = ma.build_parser().parse_args(["check", "--json", "--home", "/h"])
        self.assertEqual((args.cmd, args.json, args.home), ("check", True, "/h"))
        args = ma.build_parser().parse_args(["--json", "models"])
        self.assertTrue(args.json)


class TestTheCommandLine(Base):
    def run_cli(self, *argv: str) -> tuple[int, dict]:
        from io import StringIO
        out = StringIO()
        with mock.patch("sys.stdout", out):
            code = ll.main([*argv, "--home", str(self.home)])
        text = out.getvalue().strip()
        return code, (json.loads(text) if text.startswith("{") else {"text": text})

    def test_status_and_stop_say_not_running_with_exit_1(self) -> None:
        self.assertEqual(self.run_cli("status", "--json")[0], 1)
        self.assertEqual(self.run_cli("stop", "--json"), (1, {"finding": "the listener is not running"}))

    def test_mode_is_kept_for_this_machine(self) -> None:
        code, data = self.run_cli("mode", "global", "--json")
        self.assertEqual(code, 0)
        self.assertEqual(ll.read_config(self.home)["mode"], "global")

    def test_a_bad_argument_is_exit_2(self) -> None:
        self.assertEqual(ll.main(["start", "--mode", "loud", "--home", str(self.home)]), 2)


if __name__ == "__main__":
    unittest.main()
