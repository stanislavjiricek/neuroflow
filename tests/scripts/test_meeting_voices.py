"""meeting_voices.py: the meeting's own speakers, voice profiles only with the person's consent file, withdrawal
deletes the profile, labelling a recording once. A temp home and hive, a fake embedder; no model, no network."""

from __future__ import annotations

import importlib.util
import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "skills" / "phase-meeting" / "scripts"


def _load(name: str):
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


ma = _load("meeting_audio")
mv = _load("meeting_voices")

A, A2, B, ANA = [1.0, 0.0, 0.0, 0.0], [0.9, 0.12, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0]


class FakeEmbedder:
    """Hands out the given vectors in order, one per utterance."""

    def __init__(self, vectors):
        self.vectors = list(vectors)
        self.calls = 0

    def embed(self, samples, rate):
        self.calls += 1
        assert rate == ma.RATE and len(samples) > 0
        return self.vectors.pop(0)


class Base(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.home = Path(self._tmp.name) / "home"
        self.hive = Path(self._tmp.name) / "example-lab-hive"
        self.hive.mkdir(parents=True)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def session(self) -> str:
        info = ma.new_session("meeting", "hive:example-lab-hive", "2026-12-08-lab.md", None, self.home)
        sid = info["id"]
        pcm = ma.pcm16([0.1] * (ma.RATE * 10))
        ma.add_chunk(sid, "mic", 0.0, ma.wav_bytes(pcm), self.home)
        side = ma.audio_dir(self.home) / sid / "chunks" / "mic" / "000001.txt"
        # each line long enough to tell a voice by (SHORT_SECONDS), but "Yes." too short to compare (MIN_SECONDS)
        side.write_text("0|3|en|Good morning everyone.\n3|6|en|Ana here.\n6|6.3|en|Yes.\n6.5|9.5|en|Back to the agenda.\n",
                        encoding="utf-8")
        ma.transcribe(sid, "stub", self.home)
        return sid


class SpeakersTest(Base):
    def test_the_same_voice_stays_one_speaker_and_a_new_one_is_added(self) -> None:
        s = mv.Speakers()
        self.assertEqual(s.assign(A)[0], "S1")
        self.assertEqual(s.assign(B)[0], "S2")
        label, score = s.assign(A2)
        self.assertEqual(label, "S1")
        self.assertGreater(score, mv.SAME_SPEAKER)
        self.assertEqual(s.counts, [2, 1])

    def test_a_short_utterance_joins_the_nearest_voice_and_never_starts_one(self) -> None:
        # #310: one person's short "and then another thing" became a voice of its own
        s = mv.Speakers()
        self.assertEqual(s.assign(A)[0], "S1")
        before = list(s.centroids[0])
        near = [0.5, 0.8, 0.0, 0.0]  # 0.53 alike: under SAME_SPEAKER, above SHORT_JOIN
        self.assertEqual(s.assign(near)[0], "S2", "a long line this far apart is someone else")
        s = mv.Speakers()
        s.assign(A)
        self.assertEqual(s.assign(near, short=True)[0], "S1", "too short to tell a new person")
        self.assertEqual(s.centroids[0], before, "and it does not move the voice it joined")
        # #313: a short line never starts a voice (131 voices for 9 people): nothing near enough, it is not known
        self.assertIsNone(s.assign(B, short=True)[0], "a short line nothing like any voice is not known")
        self.assertEqual(s.labels, ["S1"], "and no voice was made for it")
        self.assertIsNone(mv.Speakers().assign(B, short=True)[0], "nor is the first voice made from a short line")


class ShortLineTest(Base):
    def test_a_short_line_joins_the_person_their_profile_named_here(self) -> None:
        # #310: with a profile, a person's long lines are theirs; a short one scored under the profile's bar and
        # became "Voice 1" of its own
        sid = self.session()
        side = ma.audio_dir(self.home) / sid / "chunks" / "mic" / "000001.txt"
        side.write_text("0|3|en|Good morning everyone.\n3|4.5|en|And another thing.\n6.5|9.5|en|Back to the agenda.\n", encoding="utf-8")
        (ma.audio_dir(self.home) / sid / "state.json").unlink()
        ma.transcribe(sid, "stub", self.home)
        near_ana = [0.45, 0.45, 0.5, 0.0]  # cosine 0.62 to Ana's profile: just under PROFILE_MATCH, nearest to her
        profiles = {"ana": {"centroid": mv.norm(ANA)}}
        self.assertIsNone(mv.match_profile(near_ana, profiles)[0])
        rows = mv.label_session(sid, self.home, embedder=FakeEmbedder([ANA, near_ana, B]), profiles=profiles)
        self.assertEqual([(r["start"], r["label"]) for r in rows], [(0.0, "ana"), (3.0, "ana"), (6.5, "S1")])
        self.assertTrue(rows[1]["short"])
        self.assertIn("vec", rows[1], "a line named by a profile keeps its embedding, to compare the meeting's voices")


class ConsentTest(Base):
    def test_no_profile_without_the_persons_own_consent(self) -> None:
        with self.assertRaises(mv.Finding):
            mv.enroll(self.home, "example-lab-hive", self.hive, "ana", [ANA])
        self.assertFalse(mv.voices_dir(self.home, "example-lab-hive").exists())
        mv.write_consent(self.hive, "ana", "spoken")
        text = (self.hive / "consents" / "voice-profile" / "ana.md").read_text(encoding="utf-8")
        self.assertIn("person: ana", text)
        self.assertIn("given: spoken", text)
        self.assertIn("never audio", text)
        self.assertEqual(mv.enroll(self.home, "example-lab-hive", self.hive, "ana", [ANA, ANA])["vectors"], 2)
        profiles = mv.load_profiles(self.home, "example-lab-hive", self.hive)
        self.assertEqual(list(profiles), ["ana"])
        self.assertEqual(profiles["ana"]["count"], 2)

    def test_withdrawing_deletes_the_profile_on_the_next_read(self) -> None:
        mv.write_consent(self.hive, "ana")
        mv.enroll(self.home, "example-lab-hive", self.hive, "ana", [ANA])
        mv.write_consent(self.hive, "ana", withdraw=True)
        self.assertFalse(mv.read_consent(self.hive, "ana")["valid"])
        self.assertEqual(mv.load_profiles(self.home, "example-lab-hive", self.hive), {})
        self.assertFalse((mv.voices_dir(self.home, "example-lab-hive") / "ana.json").exists())
        with self.assertRaises(mv.Finding):
            mv.enroll(self.home, "example-lab-hive", self.hive, "ana", [ANA])

    def test_a_consent_file_for_someone_else_does_not_count(self) -> None:
        path = self.hive / "consents" / "voice-profile" / "ana.md"
        path.parent.mkdir(parents=True)
        path.write_text("---\nperson: ben\nwithdrawn: null\n---\n", encoding="utf-8")
        self.assertFalse(mv.read_consent(self.hive, "ana")["valid"])
        with self.assertRaises(mv.Finding):
            mv.enroll(self.home, "example-lab-hive", self.hive, "ana", [ANA])

    def test_handles_and_hive_keys_are_checked(self) -> None:
        for bad in ("../ana", "", "a/b", "x" * 50):
            with self.assertRaises(mv.UsageError):
                mv.consent_path(self.hive, bad)
        with self.assertRaises(mv.UsageError):
            mv.voices_dir(self.home, "../hives")

    def test_a_profile_keeps_only_the_newest_vectors(self) -> None:
        mv.write_consent(self.hive, "ana")
        mv.enroll(self.home, "example-lab-hive", self.hive, "ana", [ANA] * (mv.MAX_VECTORS + 5))
        data = json.loads((mv.voices_dir(self.home, "example-lab-hive") / "ana.json").read_text(encoding="utf-8"))
        self.assertEqual(len(data["vectors"]), mv.MAX_VECTORS)


class MatchTest(Base):
    def test_a_voice_is_named_only_when_it_is_clearly_one_persons(self) -> None:
        profiles = {"ana": {"centroid": mv.norm(ANA)}, "ben": {"centroid": mv.norm(B)}}
        self.assertEqual(mv.match_profile(ANA, profiles)[0], "ana")
        self.assertIsNone(mv.match_profile(A, profiles)[0])
        between = {"ana": {"centroid": mv.norm([1.0, 0.1, 0.0, 0.0])}, "ben": {"centroid": mv.norm([1.0, 0.0, 0.1, 0.0])}}
        self.assertIsNone(mv.match_profile(A, between)[0], "two profiles this close: no name")
        self.assertEqual(mv.match_profile(A, {})[0], None)


class LabelTest(Base):
    def test_each_utterance_is_labelled_once(self) -> None:
        sid = self.session()
        profiles = {"ana": {"centroid": mv.norm(ANA)}}
        emb = FakeEmbedder([A, ANA, A2])
        rows = mv.label_session(sid, self.home, embedder=emb, profiles=profiles)
        self.assertEqual([(r["start"], r["label"], r["profile"]) for r in rows],
                         [(0.0, "S1", False), (3.0, "ana", True), (6.5, "S1", False)])
        self.assertEqual(emb.calls, 3, "an utterance under MIN_SECONDS is not compared")
        self.assertIn("vec", rows[1], "a named voice keeps its embedding beside the recording, like every voice")
        again = mv.label_session(sid, self.home, embedder=FakeEmbedder([]), profiles=profiles)
        self.assertEqual(again, [])
        self.assertEqual({k[1]: v["label"] for k, v in mv.labels(sid, self.home).items()}, {0.0: "S1", 3.0: "ana", 6.5: "S1"})

    def test_meeting_speakers_continue_after_a_restart(self) -> None:
        sid = self.session()
        mv.label_session(sid, self.home, embedder=FakeEmbedder([A, B, A2]))
        folder = ma.audio_dir(self.home) / sid
        rows = ma.read_jsonl(folder / "speakers.jsonl")
        self.assertEqual([r["label"] for r in rows], ["S1", "S2", "S1"])
        pcm = ma.pcm16([0.1] * (ma.RATE * 4))
        ma.add_chunk(sid, "mic", 10.0, ma.wav_bytes(pcm), self.home)
        (folder / "chunks" / "mic" / "000002.txt").write_text("0|3|en|One more thing.\n", encoding="utf-8")
        ma.transcribe(sid, "stub", self.home)
        new = mv.label_session(sid, self.home, embedder=FakeEmbedder([B]))
        self.assertEqual([r["label"] for r in new], ["S2"], "the speakers are rebuilt from what is labelled")


def rot(v: list[float], eps: float, axis: int = 3) -> list[float]:
    """A vector a little off `v`, towards another axis: the same voice heard again, or a near one."""
    out = list(v)
    out[axis] += eps
    return out


class ConsolidateTest(Base):
    """#313: 131 voices for 9 people, the recorder's own voice under five labels at 0.67-0.82 to each other."""

    def row(self, label, vec, short=False, n=[0]):
        n[0] += 1
        return {"chunk": n[0], "start": 0.0, "label": label, "vec": vec, "profile": False, **({"short": True} if short else {})}

    def test_one_voice_split_under_several_labels_is_one_again(self) -> None:
        rows = [self.row("S1", A)] * 4 + [self.row("S2", rot(A, 0.4))] * 3 + [self.row("S3", B)] * 3
        merges = mv.consolidate(rows)
        self.assertEqual(merges, {"S2": "S1"}, "S2 is S1 (0.93 alike); B is someone else")

    def test_a_voice_whose_lines_together_match_a_profile_is_that_person(self) -> None:
        near = rot(ANA, 0.9, 0)  # 0.74 alike Ana: each line alone under PROFILE_MATCH, the voice clearly hers
        rows = [self.row("S4", near)] * 3 + [self.row("S5", B)] * 3
        self.assertEqual(mv.consolidate(rows, {"ana": {"centroid": mv.norm(ANA)}}), {"S4": "ana"})

    def test_two_voices_named_apart_never_merge_and_the_named_label_is_kept(self) -> None:
        rows = [self.row("S1", A)] * 3 + [self.row("S2", rot(A, 0.4))] * 3
        self.assertEqual(mv.consolidate(rows, pins={"S1": "ana", "S2": "ben"}), {}, "a person's word keeps them apart")
        self.assertEqual(mv.consolidate(rows, pins={"S2": "ben"}), {"S1": "S2"}, "the voice someone named stays the label")
        apart = [self.row("S1", A)] * 3 + [self.row("S2", B)]
        self.assertEqual(mv.consolidate(apart, pins={"S1": "dana", "S2": "dana"}), {"S2": "S1"},
                         "two labels someone named as one person are one voice, however unalike")

    def test_a_voice_with_too_few_lines_joins_the_nearest_or_is_not_known(self) -> None:
        rows = [self.row("S1", A)] * 4 + [self.row("S2", rot(A, 0.8))] + [self.row("S3", B)]
        merges = mv.consolidate(rows)
        self.assertEqual(merges["S2"], "S1", "one line 0.78 alike S1: S1's")
        self.assertNotIn("S3", merges, "early in a meeting a voice may just not have spoken much yet: it stays")
        merges = mv.consolidate(rows + [self.row("S1", A)] * mv.CLUSTER_SETTLED)
        self.assertIsNone(merges["S3"], "in a long meeting, one line like nothing heard: not known, not a voice of its own")

    def test_short_lines_never_shape_a_voice_and_the_segments_read_the_merges(self) -> None:
        sid = self.session()  # 0-3 s, 3-6 s, 6-6.3 s (too short to compare), 6.5-9.5 s
        mv.label_session(sid, self.home, embedder=FakeEmbedder([A, B, rot(A, 0.4)]))
        folder = ma.audio_dir(self.home) / sid
        self.assertEqual([r["label"] for r in ma.read_jsonl(folder / "speakers.jsonl")], ["S1", "S2", "S1"])
        ma.write_json(folder / "voices.json", {"merges": {"S2": "S1"}})
        speakers = [r.get("speaker") for r in ma.segments(sid, self.home)]
        self.assertEqual(speakers, ["S1", "S1", "S1", "S1"],
                         "S2 reads as S1, and the short line between two of S1's is S1's too")

    def test_labelling_consolidates_at_the_end_and_a_short_meeting_keeps_its_voices(self) -> None:
        sid = self.session()
        mv.label_session(sid, self.home, embedder=FakeEmbedder([A, B, A2]), final=True)
        folder = ma.audio_dir(self.home) / sid
        self.assertTrue((folder / "voices.json").is_file())
        self.assertEqual(mv.merges_of(folder), {}, "two voices a few lines each: nothing to merge, nothing dropped")
        self.assertEqual([r.get("speaker") for r in ma.segments(sid, self.home)], ["S1", "S2", None, "S1"])

    def test_a_transcript_set_mostly_unmapped_says_it_is_unreliable(self) -> None:
        sid = self.session()
        mv.label_session(sid, self.home, embedder=FakeEmbedder([A, B, A2]))
        got = mv.person_transcripts(sid, self.home, names={})
        self.assertTrue(got["unreliable"])
        self.assertIn("Unreliable:", got["files"]["_unmapped.md"])
        named = mv.person_transcripts(sid, self.home, names={"S1": "ana", "S2": "ben"})
        self.assertFalse(named["unreliable"])


class FakeScanner:
    def scan_text(self, text):
        return [(1, "email")] if "@" in text else []


class TranscriptTest(Base):
    def labelled(self) -> str:
        sid = self.session()
        mv.label_session(sid, self.home, embedder=FakeEmbedder([A, ANA, B]), profiles={"ana": {"centroid": mv.norm(ANA)}})
        return sid

    def test_one_file_per_person_guests_by_name_and_the_voices_nobody_named(self) -> None:
        sid = self.labelled()  # 0 s: S1, 3 s: ana (profile), 6.5 s: S2
        got = mv.person_transcripts(sid, self.home, names={"S2": "Dana Guest"}, roster={"ana", "ben"}, title="Lab")
        self.assertEqual(sorted(got["files"]), ["_unmapped.md", "ana.md", "guest-dana-guest.md"])
        self.assertIn("# @ana — Lab", got["files"]["ana.md"])
        self.assertIn("Ana here.", got["files"]["ana.md"])
        self.assertIn("(S1) Good morning everyone.", got["files"]["_unmapped.md"])
        self.assertIn("Back to the agenda.", got["files"]["guest-dana-guest.md"])
        self.assertEqual(got["left_out"], [])

    def test_a_no_leaves_the_person_out_and_the_unnamed_voices_too(self) -> None:
        sid = self.labelled()
        got = mv.person_transcripts(sid, self.home, names={"S2": "ben"}, consents={"ana": "no", "ben": "yes"}, roster={"ana", "ben"})
        self.assertEqual(sorted(got["files"]), ["ben.md"])
        self.assertEqual(got["left_out"], ["ana", "voices nobody named (someone said no)"])

    def test_a_line_with_personal_data_is_removed_and_its_value_never_kept(self) -> None:
        sid = self.session()
        side = ma.audio_dir(self.home) / sid / "chunks" / "mic" / "000001.txt"
        side.write_text("0|2|en|Write to someone@example.org about it.\n", encoding="utf-8")
        (ma.audio_dir(self.home) / sid / "state.json").unlink()
        ma.transcribe(sid, "stub", self.home)
        got = mv.person_transcripts(sid, self.home, scanner=FakeScanner())
        text = got["files"]["_unmapped.md"]
        self.assertIn("[removed: email]", text)
        self.assertNotIn("example.org", text)
        self.assertEqual(got["removed"], 1)

    def test_named_voices_grow_only_consented_profiles(self) -> None:
        sid = self.session()
        mv.label_session(sid, self.home, embedder=FakeEmbedder([A, B, A2]))  # S1, S2, S1
        mv.write_consent(self.hive, "ana")
        added = mv.learn(sid, "example-lab-hive", self.hive, {"S1": "@ana", "S2": "ben"}, self.home)
        self.assertEqual(added, {"ana": 2}, "ben has no consent file: nothing kept for him")
        profiles = mv.load_profiles(self.home, "example-lab-hive", self.hive)
        self.assertEqual(list(profiles), ["ana"])
        self.assertEqual(mv.match_profile(A, profiles)[0], "ana", "the next meeting names her voice")

    def test_the_cli_writes_the_folder(self) -> None:
        sid = self.labelled()
        out = Path(self._tmp.name) / "hive" / "meetings" / "transcripts" / "2026-12-08-lab"
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = mv.main(["--json", "--home", str(self.home), "transcripts", "--session", sid, "--out", str(out),
                            "--name", "S2=Dana Guest", "--refused", "@ana"])
        self.assertEqual(code, 0, buf.getvalue())
        self.assertEqual(sorted(p.name for p in out.iterdir()), ["guest-dana-guest.md"])
        self.assertEqual(json.loads(buf.getvalue())["written"], ["guest-dana-guest.md"])


class CliTest(Base):
    def run_cli(self, *argv: str) -> tuple[int, str]:
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = mv.main(["--json", "--home", str(self.home), *argv])
        return code, out.getvalue() + err.getvalue()

    def test_consent_profiles_forget_and_label(self) -> None:
        code, out = self.run_cli("consent", "--hive-root", str(self.hive), "--handle", "ana")
        self.assertEqual(code, 0, out)
        self.assertEqual(json.loads(out)["given"], "written")
        mv.enroll(self.home, "example-lab-hive", self.hive, "ana", [ANA])
        code, out = self.run_cli("profiles", "--hive", "example-lab-hive", "--hive-root", str(self.hive))
        self.assertEqual((code, [p["handle"] for p in json.loads(out)]), (0, ["ana"]))
        code, out = self.run_cli("consent", "--hive-root", str(self.hive), "--handle", "ana", "--withdraw")
        self.assertEqual(code, 0, out)
        self.assertTrue(json.loads(out)["profile"]["deleted"], "withdrawing deletes the profile on this machine")
        code, out = self.run_cli("consent", "--hive-root", str(self.hive), "--handle", "ben", "--withdraw")
        self.assertEqual(code, 1, out)
        code, out = self.run_cli("forget", "--hive", "example-lab-hive", "--handle", "ana")
        self.assertEqual((code, json.loads(out)["deleted"]), (0, False))
        code, out = self.run_cli("label", "--session", "20261208-100000-meeting-nobody")
        self.assertEqual(code, 1, out)
        code, out = self.run_cli("label", "--session", "../etc")
        self.assertEqual(code, 2, out)
        sid = ma.new_session("meeting", None, None, "x", self.home)["id"]
        code, out = self.run_cli("label", "--session", sid)
        self.assertEqual(code, 1, out)
        self.assertIn("speaker model", out)
        self.assertEqual(self.run_cli("consent", "--handle", "ana")[0], 2)


if __name__ == "__main__":
    unittest.main()
