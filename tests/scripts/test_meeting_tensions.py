"""Tests for skills/phase-meeting/scripts/meeting_tensions.py: one list of tensions per level (#286), which meeting
each one is for (#287), parked tensions, and the outcome a close ticks. Temp folders only."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPT = HERE.parents[1] / "skills" / "phase-meeting" / "scripts" / "meeting_tensions.py"
_spec = importlib.util.spec_from_file_location("meeting_tensions_under_test", SCRIPT)
mt = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = mt
_spec.loader.exec_module(mt)

TODAY = date(2026, 12, 3)
SERIES = {"recurring": [{"slug": "weekly", "name": "Weekly", "duration": 30,
                         "schedule": {"every": "week", "interval": 1, "weekday": "fri", "time": "10:00",
                                      "starts": "2026-11-05"}}]}


def meeting(root: Path, name: str, when: str, extra: str = "") -> None:
    (root / "meetings").mkdir(parents=True, exist_ok=True)
    (root / "meetings" / name).write_text(f"---\ntitle: {name}\ndate: {when}\n{extra}---\n\n## Agenda\n",
                                          encoding="utf-8")


class TensionsTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / "hive"
        meeting(self.root, "2026-12-01-old.md", "2026-12-01T10:00:00", "closed: 2026-12-01\n")
        meeting(self.root, "2026-12-03-test.md", "2026-12-03T14:00:00")
        meeting(self.root, "2026-12-04-weekly.md", "2026-12-04T10:00:00", "template: weekly\n")
        (self.root / "meetings" / "config.json").write_text(json.dumps(SERIES), encoding="utf-8")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def cli(self, *args: str) -> tuple[int, dict]:
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            code = mt.main([*args[:1], "--root", str(self.root), "--today", TODAY.isoformat(), "--json", *args[1:]])
        return code, json.loads(out.getvalue() or "{}")

    def for_meeting(self, name: str) -> list[str]:
        return [e.text for e in mt.for_meeting(self.root, name, TODAY)[0]]

    def test_the_line_format_round_trips(self) -> None:
        line = "- [ ] Average or mastoid reference? — @jana 2026-11-27 [project:oddball] [meeting:2026-12-03-test]"
        e = mt.parse_line(line, 3)
        self.assertEqual((e.text, e.by, e.date, e.project, e.meeting, e.done, e.draft),
                         ("Average or mastoid reference?", "jana", "2026-11-27", "oddball", "2026-12-03-test", False, False))
        self.assertEqual(mt.render(e), line)
        done = mt.parse_line("- [x] Old one — @ben 2026-11-01 → decision: yes (2026-11-05)", 1)
        self.assertEqual((done.done, done.outcome, done.text), (True, "decision: yes (2026-11-05)", "Old one"))
        self.assertEqual(mt.render(done), "- [x] Old one — @ben 2026-11-01 → decision: yes (2026-11-05)")
        self.assertIsNone(mt.parse_line("# Tensions", 1))
        self.assertRegex(e.id, r"^t-[0-9a-f]{8}$")
        self.assertEqual(e.id, mt.parse_line(line.replace("[project:oddball] ", ""), 9).id, "the id is text, author, date")

    def test_a_tension_is_for_one_meeting_only(self) -> None:
        self.cli("add", "--text", "For the test meeting", "--by", "ana", "--date", "2026-12-02", "--meeting", "2026-12-03-test")
        self.cli("add", "--text", "For the weekly", "--by", "ana", "--date", "2026-12-02", "--series", "weekly")
        self.cli("add", "--text", "Whenever we meet", "--by", "ben", "--date", "2026-12-02")
        self.cli("add", "--text", "Not yet", "--by", "ben", "--date", "2026-12-02", "--draft")
        self.assertEqual(self.for_meeting("2026-12-03-test.md"), ["For the test meeting", "Whenever we meet"],
                         "an untargeted tension goes to the next meeting only")
        self.assertEqual(self.for_meeting("2026-12-04-weekly.md"), ["For the weekly"],
                         "the series' tension is not the test meeting's, the test meeting's not the weekly's")
        self.assertEqual(self.for_meeting("2026-12-01-old.md"), [])
        _, parked = mt.for_meeting(self.root, "2026-12-03-test.md", TODAY)
        self.assertEqual([e.text for e in parked], ["Not yet"], "a parked tension is at no meeting")

    def test_a_series_tension_waits_for_a_date_without_a_file(self) -> None:
        (self.root / "meetings" / "2026-12-04-weekly.md").write_text(
            "---\ntitle: w\ndate: 2026-12-04T10:00:00\ntemplate: weekly\nclosed: 2026-12-04\n---\n", encoding="utf-8")
        self.cli("add", "--text", "Next week then", "--by", "ana", "--date", "2026-12-04", "--series", "weekly")
        code, listed = self.cli("list")
        self.assertEqual(code, 0)
        self.assertEqual(listed["tensions"][0]["target"], "weekly@2026-12-11", "the series' next date, file or not")

    def test_a_tension_left_by_a_closed_meeting_goes_on(self) -> None:
        self.cli("add", "--text", "Said at the weekly", "--by", "ana", "--date", "2026-12-02", "--meeting", "2026-12-04-weekly")
        self.cli("add", "--text", "Not made yet", "--by", "ana", "--date", "2026-12-02", "--meeting", "2026-12-20-later")
        (self.root / "meetings" / "2026-12-04-weekly.md").write_text(
            "---\ntitle: w\ndate: 2026-12-04T10:00:00\ntemplate: weekly\nclosed: 2026-12-04\n---\n", encoding="utf-8")
        listed = {t["text"]: t["target"] for t in self.cli("list")[1]["tensions"]}
        self.assertEqual(listed["Said at the weekly"], "weekly@2026-12-11",
                         "closed without an outcome: the series' next meeting, not the closed one")
        self.assertEqual(listed["Not made yet"], "2026-12-20-later.md", "a meeting not made yet: it waits for it")

    def test_park_bring_outcome_and_carry(self) -> None:
        _, added = self.cli("add", "--text", "Park me", "--by", "ana", "--date", "2026-12-02")
        tid = added["tension"]["id"]
        self.assertEqual(self.cli("park", "--id", tid)[0], 0)
        self.assertNotIn("Park me", self.for_meeting("2026-12-03-test.md"))
        self.assertEqual(self.cli("bring", "--id", tid, "--meeting", "2026-12-04-weekly")[0], 0)
        self.assertEqual(self.for_meeting("2026-12-04-weekly.md"), ["Park me"])
        self.assertEqual(self.cli("carry", "--id", tid, "--series", "weekly")[0], 0)
        self.assertIn("[series:weekly]", (self.root / "meetings" / "tensions.md").read_text(encoding="utf-8"))
        self.assertEqual(self.cli("outcome", "--id", tid, "--outcome", "information only", "--date", "2026-12-04")[0], 0)
        text = (self.root / "meetings" / "tensions.md").read_text(encoding="utf-8")
        self.assertIn("- [x] Park me — @ana 2026-12-02 [series:weekly] → information only (2026-12-04)", text)
        self.assertEqual(self.cli("outcome", "--id", tid, "--outcome", "again")[0], 1, "a ticked one stays as it is")
        self.assertEqual(self.cli("park", "--id", "t-00000000")[0], 1)
        self.assertEqual(self.cli("park", "--id", "nope")[0], 2)
        self.assertEqual(self.for_meeting("2026-12-04-weekly.md"), [])

    def test_bad_input_and_the_file_kept(self) -> None:
        self.assertEqual(self.cli("add", "--text", "x", "--by", "bad handle!")[0], 2)
        self.assertEqual(self.cli("add", "--text", "ends with a tag [draft]")[0], 2)
        self.assertEqual(self.cli("add", "--text", "both", "--meeting", "a", "--series", "b")[0], 2)
        path = self.root / "meetings" / "tensions.md"
        path.write_bytes(b"# Tensions\r\n\r\nSome words the team wrote.\r\n- [ ] Kept \xe2\x80\x94 @ana 2026-11-30\r\n")
        _, added = self.cli("add", "--text", "New one", "--by", "ben", "--date", "2026-12-02")
        raw = path.read_bytes()
        self.assertIn(b"Some words the team wrote.\r\n- [ ] Kept", raw, "every other line stays, line endings too")
        self.assertTrue(raw.endswith("- [ ] New one — @ben 2026-12-02\r\n".encode("utf-8")))
        again = self.cli("add", "--text", "New one", "--by", "ben", "--date", "2026-12-02")[1]
        self.assertEqual(again["written"], [], "the same tension twice is one line")


if __name__ == "__main__":
    unittest.main()
