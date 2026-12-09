"""Tests for skills/phase-meeting/scripts/meeting_series.py: the dates of a recurring meeting (weekly, every two
weeks, until), one date cancelled, moved or in another room (one file per date), opening a date's meeting file from
the template (twice writes once), define keeping every other key, and bad input exiting 2. Temporary folders only."""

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

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "skills" / "phase-meeting" / "scripts" / "meeting_series.py"
_spec = importlib.util.spec_from_file_location("meeting_series", SCRIPT)
ms = importlib.util.module_from_spec(_spec)
sys.modules["meeting_series"] = ms
_spec.loader.exec_module(ms)

CONFIG = {
    "recurring": [
        {"name": "Weekly Lab Meeting", "slug": "weekly-lab", "duration": 60, "location": "Room 301", "level": "hive",
         "default_attendees": ["all-hive-members"], "default_tags": ["lab-meeting"],
         "agenda_template": "## Updates\n\n## Papers\n- one paper each\n\n## Action Items", "report_from": ["hive"],
         "schedule": {"every": "week", "interval": 1, "weekday": "mon", "time": "10:00", "starts": "2026-11-28"}},
        {"name": "Journal club", "slug": "journal", "duration": 45,
         "schedule": {"every": "week", "interval": 2, "weekday": "thu", "time": "15:00", "starts": "2026-12-03",
                      "until": "2027-01-14"}},
        {"name": "Supervisor 1:1", "slug": "supervisor-1on1", "duration": 30, "location": "Zoom"},
    ],
    "custom_key": {"kept": True},
}


class SeriesTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.root = Path(self._tmp.name) / "hive"
        (self.root / "meetings").mkdir(parents=True)
        (self.root / "meetings" / "config.json").write_text(json.dumps(CONFIG, indent=2) + "\n", encoding="utf-8")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def cli(self, *argv: str) -> tuple[int, dict | str]:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = ms.main([argv[0], "--root", str(self.root), *argv[1:]])
        text = out.getvalue()
        try:
            return code, json.loads(text)
        except ValueError:
            return code, text + err.getvalue()

    def dates(self, start: str = "2026-11-28", end: str = "2027-01-31", series: str | None = None) -> list[str]:
        rows = ms.occurrences(self.root, date.fromisoformat(start), date.fromisoformat(end))["occurrences"]
        return [r["date"] for r in rows if series is None or r["series"] == series]

    # ── the dates ──

    def test_weekly_on_mondays_from_the_first_monday_on_or_after_starts(self) -> None:
        got = self.dates(end="2026-12-31", series="weekly-lab")
        self.assertEqual(got, ["2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"])
        code, data = self.cli("occurrences", "--today", "2026-11-28", "--json")
        self.assertEqual(code, 0, data)
        first = data["occurrences"][0]
        self.assertEqual((first["series"], first["start"], first["location"], first["file"], first["cancelled"]),
                         ("weekly-lab", "2026-11-30T10:00", "Room 301", None, False))
        self.assertEqual(data["from"], "2026-11-14", "14 days back by default")
        self.assertEqual(data["to"], "2027-01-27", "60 days ahead by default")
        self.assertEqual({s["slug"] for s in data["series"]}, {"weekly-lab", "journal"}, "a template without a schedule is no series")

    def test_every_two_weeks_until_a_last_date(self) -> None:
        self.assertEqual(self.dates(series="journal"), ["2026-12-03", "2026-12-17", "2026-12-31", "2027-01-14"])
        self.assertEqual(self.dates("2026-12-10", "2026-12-31", "journal"), ["2026-12-17", "2026-12-31"],
                         "a range that starts between two dates keeps the rhythm")
        self.assertEqual(self.dates("2027-01-15", "2027-03-01", "journal"), [], "nothing after until")

    # ── one date ──

    def test_a_cancelled_date_has_its_own_file_and_can_be_restored(self) -> None:
        code, data = self.cli("cancel", "--series", "weekly-lab", "--date", "2026-12-07", "--reason", "Retreat week", "--json")
        self.assertEqual(code, 0, data)
        path = self.root / "meetings" / "series" / "weekly-lab" / "2026-12-07.json"
        self.assertEqual(json.loads(path.read_text(encoding="utf-8")), {"cancelled": True, "reason": "Retreat week"})
        self.assertEqual(data["written"], ["meetings/series/weekly-lab/2026-12-07.json"])
        rows = {r["date"]: r for r in ms.occurrences(self.root, date(2026, 11, 28), date(2026, 12, 31))["occurrences"]}
        self.assertTrue(rows["2026-12-07"]["cancelled"])
        self.assertEqual(rows["2026-12-07"]["reason"], "Retreat week")
        self.assertFalse(rows["2026-12-14"]["cancelled"])
        self.assertEqual(self.cli("open", "--series", "weekly-lab", "--date", "2026-12-07")[0], 1, "a cancelled date refuses")
        self.assertEqual(self.cli("restore", "--series", "weekly-lab", "--date", "2026-12-07")[0], 0)
        self.assertFalse(path.exists(), "nothing left: the date's file goes")
        self.assertFalse(ms.occurrences(self.root, date(2026, 12, 7), date(2026, 12, 7))["occurrences"][0]["cancelled"])

    def test_a_moved_time_and_a_room_for_one_date(self) -> None:
        code, data = self.cli("set", "--series", "weekly-lab", "--date", "2026-12-14", "--time", "11:30", "--location", "Room 2.14", "--json")
        self.assertEqual(code, 0, data)
        occ = data["occurrence"]
        self.assertEqual((occ["start"], occ["location"], occ["moved"], occ["room_changed"]),
                         ("2026-12-14T11:30", "Room 2.14", True, True))
        other = ms.occurrences(self.root, date(2026, 12, 21), date(2026, 12, 21))["occurrences"][0]
        self.assertEqual((other["start"], other["location"]), ("2026-12-21T10:00", "Room 301"), "only that date")
        # the series' own values clear the change again
        self.cli("set", "--series", "weekly-lab", "--date", "2026-12-14", "--time", "10:00", "--location", "")
        self.assertFalse((self.root / "meetings" / "series" / "weekly-lab" / "2026-12-14.json").exists())

    def test_a_date_that_is_not_one_of_the_series_is_a_finding(self) -> None:
        code, data = self.cli("cancel", "--series", "weekly-lab", "--date", "2026-12-08", "--json")
        self.assertEqual(code, 1)
        self.assertIn("is not a date of weekly-lab", data["finding"])
        self.assertEqual(self.cli("cancel", "--series", "nope", "--date", "2026-12-07")[0], 1)
        self.assertEqual(self.cli("cancel", "--series", "supervisor-1on1", "--date", "2026-12-07")[0], 1, "no schedule")

    # ── open ──

    def test_open_writes_the_meeting_from_the_template_once(self) -> None:
        self.cli("set", "--series", "weekly-lab", "--date", "2026-11-30", "--location", "Room 2.14")
        code, data = self.cli("open", "--series", "weekly-lab", "--date", "2026-11-30", "--json")
        self.assertEqual(code, 0, data)
        self.assertTrue(data["created"])
        self.assertEqual(data["file"], "2026-11-30-weekly-lab.md")
        path = self.root / "meetings" / "2026-11-30-weekly-lab.md"
        text = path.read_text(encoding="utf-8")
        for line in ("title: Weekly Lab Meeting", "date: 2026-11-30T10:00:00", "duration: 60", "location: Room 2.14",
                     "level: hive", "tags: [lab-meeting]", "template: weekly-lab", "### Updates", "### Papers",
                     "- one paper each", "## Notes", "## Decisions", "## Action Items"):
            self.assertIn(line, text)
        self.assertEqual(text.count("## Action Items"), 1, "the template's own Action Items is the file's")
        self.assertLess(text.index("### Papers"), text.index("## Notes"), "the programme sits under ## Agenda")
        code, again = self.cli("open", "--series", "weekly-lab", "--date", "2026-11-30", "--json")
        self.assertEqual((code, again["created"], again["written"]), (0, False, []))
        self.assertEqual(path.read_text(encoding="utf-8"), text, "a second open writes nothing")
        rows = ms.occurrences(self.root, date(2026, 11, 30), date(2026, 11, 30))["occurrences"]
        self.assertEqual(rows[0]["file"], "2026-11-30-weekly-lab.md")

    def test_changes_to_an_opened_date_reach_its_file(self) -> None:
        self.cli("open", "--series", "weekly-lab", "--date", "2026-11-30")
        path = self.root / "meetings" / "2026-11-30-weekly-lab.md"
        self.cli("set", "--series", "weekly-lab", "--date", "2026-11-30", "--time", "09:15", "--location", "Zoom: https://example.org/x")
        text = path.read_text(encoding="utf-8")
        self.assertIn("date: 2026-11-30T09:15:00", text)
        self.assertIn('location: "Zoom: https://example.org/x"', text)
        code, data = self.cli("cancel", "--series", "weekly-lab", "--date", "2026-11-30", "--reason", "Half the lab is ill", "--json")
        self.assertIn("meetings/2026-11-30-weekly-lab.md", data["written"])
        self.assertIn('cancelled: "Half the lab is ill"', path.read_text(encoding="utf-8"))
        self.cli("restore", "--series", "weekly-lab", "--date", "2026-11-30")
        self.assertNotIn("cancelled:", path.read_text(encoding="utf-8"))

    def test_a_crlf_meeting_file_keeps_its_line_endings(self) -> None:
        self.cli("open", "--series", "weekly-lab", "--date", "2026-11-30")
        path = self.root / "meetings" / "2026-11-30-weekly-lab.md"
        path.write_bytes(path.read_bytes().replace(b"\n", b"\r\n"))
        self.cli("set", "--series", "weekly-lab", "--date", "2026-11-30", "--location", "Room 9")
        raw = path.read_bytes()
        self.assertIn(b"location: Room 9\r\n", raw)
        self.assertNotIn(b"\n", raw.replace(b"\r\n", b""))

    # ── define ──

    def test_define_adds_a_series_and_keeps_every_other_key(self) -> None:
        code, data = self.cli("define", "--name", "Monday meeting", "--weekday", "mon", "--time", "10:00", "--interval", "2",
                              "--starts", "2026-11-30", "--duration", "90", "--location", "Room 2.14", "--level", "hive",
                              "--agenda", "## Updates\\n\\n## Programme", "--json")
        self.assertEqual(code, 0, data)
        self.assertTrue(data["created"])
        self.assertEqual(data["series"]["slug"], "monday-meeting")
        config = json.loads((self.root / "meetings" / "config.json").read_text(encoding="utf-8"))
        self.assertEqual(config["custom_key"], {"kept": True})
        self.assertEqual([e["slug"] for e in config["recurring"]], ["weekly-lab", "journal", "supervisor-1on1", "monday-meeting"])
        self.assertEqual(config["recurring"][0], CONFIG["recurring"][0], "the other templates stay as they were")
        new = config["recurring"][3]
        self.assertEqual(new["schedule"], {"every": "week", "interval": 2, "weekday": "mon", "time": "10:00", "starts": "2026-11-30"})
        self.assertEqual(new["agenda_template"], "## Updates\n\n## Programme")
        self.assertEqual(self.dates(series="monday-meeting")[:3], ["2026-11-30", "2026-12-14", "2026-12-28"])
        # an update changes only what it names
        code, data = self.cli("define", "--slug", "weekly-lab", "--time", "09:30", "--json")
        self.assertEqual((code, data["created"]), (0, False))
        lab = json.loads((self.root / "meetings" / "config.json").read_text(encoding="utf-8"))["recurring"][0]
        self.assertEqual(lab["schedule"]["time"], "09:30")
        for key in ("default_attendees", "report_from", "agenda_template", "location", "default_tags"):
            self.assertEqual(lab[key], CONFIG["recurring"][0][key], key)
        # a template without a schedule gets one
        self.cli("define", "--slug", "supervisor-1on1", "--weekday", "fri", "--time", "14:00", "--starts", "2026-11-28")
        self.assertEqual(self.dates(end="2026-12-12", series="supervisor-1on1"), ["2026-12-04", "2026-12-11"])

    def test_define_on_a_level_without_a_config(self) -> None:
        (self.root / "meetings" / "config.json").unlink()
        fields = {"name": "Lab", "weekday": "mon", "time": "10:00", "starts": "2026-11-30"}
        result = ms.define(self.root, fields, today=date(2026, 11, 28))
        self.assertEqual(result["written"], ["meetings/config.json"])
        self.assertEqual(json.loads((self.root / "meetings" / "config.json").read_text(encoding="utf-8"))["recurring"][0]["slug"], "lab")

    # ── bad input ──

    def test_bad_input_exits_2(self) -> None:
        bad = [
            ("cancel", "--series", "weekly-lab", "--date", "2026-13-01"),
            ("cancel", "--series", "../x", "--date", "2026-12-07"),
            ("cancel", "--series", "weekly-lab", "--date", "2026-12-07", "--reason", "two\nlines"),
            ("set", "--series", "weekly-lab", "--date", "2026-12-07", "--time", "25:00"),
            ("set", "--series", "weekly-lab", "--date", "2026-12-07"),
            ("define", "--name", "x", "--weekday", "mon"),
            ("define", "--name", "x", "--weekday", "mon", "--time", "10:00", "--starts", "2026-12-01", "--until", "2026-11-01"),
            ("define", "--slug", "Bad Slug", "--weekday", "mon", "--time", "10:00"),
            ("occurrences", "--from", "2026-12-01", "--to", "2026-11-01"),
            ("nope",),
        ]
        for argv in bad:
            self.assertEqual(self.cli(*argv)[0], 2, argv)
        self.assertEqual(ms.main(["occurrences", "--root", str(self.root / "missing")]), 2)
        (self.root / "meetings" / "config.json").write_text("{not json", encoding="utf-8")
        self.assertEqual(self.cli("occurrences")[0], 2)

    def test_a_broken_schedule_is_reported_not_fatal(self) -> None:
        config = json.loads(json.dumps(CONFIG))
        config["recurring"][1]["schedule"]["weekday"] = "someday"
        (self.root / "meetings" / "config.json").write_text(json.dumps(config), encoding="utf-8")
        code, data = self.cli("occurrences", "--json")
        self.assertEqual(code, 0)
        self.assertEqual({s["slug"] for s in data["series"]}, {"weekly-lab"})
        self.assertTrue(any(p.startswith("journal:") for p in data["problems"]))


class NewMeetingTest(unittest.TestCase):
    def test_a_one_off_meeting_is_written_once(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            got = ms.new_meeting(root, "Grant kickoff", "2026-12-03", "14:30", "hive", location="Room 2")
            self.assertEqual((got["file"], got["created"]), ("2026-12-03-grant-kickoff.md", True))
            text = (root / "meetings" / got["file"]).read_text(encoding="utf-8")
            for line in ("title: Grant kickoff", "date: 2026-12-03T14:30:00", "level: hive", "location: Room 2",
                         "## Agenda", "## Action Items"):
                self.assertIn(line, text)
            (root / "meetings" / got["file"]).write_text(text + "kept", encoding="utf-8")
            again = ms.new_meeting(root, "Grant kickoff", "2026-12-03")
            self.assertFalse(again["created"])
            self.assertTrue((root / "meetings" / got["file"]).read_text(encoding="utf-8").endswith("kept"))
            for bad in ((root, "", "2026-12-03"), (root, "x", "03.12.2026"), (root, "x", "2026-12-03", "25:00")):
                with self.assertRaises(ms.UsageError):
                    ms.new_meeting(*bad)


if __name__ == "__main__":
    unittest.main()
