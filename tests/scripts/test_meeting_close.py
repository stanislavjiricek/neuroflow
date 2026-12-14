"""Tests for skills/phase-meeting/scripts/meeting_close.py (stdlib unittest, no network)."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "skills" / "phase-meeting" / "scripts" / "meeting_close.py"

spec = importlib.util.spec_from_file_location("nf_meeting_close_under_test", SCRIPT)
meeting_close = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = meeting_close
spec.loader.exec_module(meeting_close)

MEETING = """---
title: Weekly Lab Meeting
date: 2026-04-20T10:00:00
level: project
linked_tasks: []
calendar_event_id: ""
---

## Agenda

- [ ] not an action item (agenda checkbox)

## Notes

Talked about ICA.

## Action Items

- [ ] Fix RT pipeline → @stan [project/active]
- [ ] Update ethics form
- [ ] Review grant draft -> @jana due:2026-10-20 [flowie]
- [x] Book the room
- Bring the grand average
- [ ] Čistě přepsat preprocessing [review]

## Decisions

- [ ] not an action item either
"""


def run(*args: str) -> tuple[int, dict]:
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        code = meeting_close.main([*args, "--json", "--today", "2026-10-07"])
    return code, json.loads(out.getvalue())


def run_text(*args: str) -> tuple[int, str]:
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
        code = meeting_close.main([*args, "--today", "2026-10-07"])
    return code, out.getvalue()


class MeetingCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        base = Path(self._tmp.name)
        self.project = base / "study"
        self.nf = self.project / ".neuroflow"
        (self.nf / "meetings").mkdir(parents=True)
        (self.nf / "project_config.md").write_text(
            "---\nnf_schema: 1\nproject_name: Oddball EEG\n---\n", encoding="utf-8"
        )
        self.home = base / "home"  # never the real home folder: projects.py reads registries under it
        self.flowie = self.home / ".neuroflow" / "flowie"
        self.flowie.mkdir(parents=True)
        self.meeting = self.nf / "meetings" / "2026-04-20-weekly-lab.md"
        self.meeting.write_text(MEETING, encoding="utf-8")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def close(self, *extra: str) -> tuple[int, dict]:
        return run(str(self.meeting), "--flowie-root", str(self.flowie), "--home", str(self.home), *extra)


class MeetingCloseTest(MeetingCase):
    def test_dry_run_plans_items_and_writes_nothing(self) -> None:
        code, plan = self.close()
        self.assertEqual(code, 0)
        self.assertEqual(plan["source"], "project:meetings/2026-04-20-weekly-lab.md")
        items = {i["slug"]: i for i in plan["items"]}
        self.assertEqual(
            set(items),
            {
                "fix-rt-pipeline",
                "update-ethics-form",
                "review-grant-draft",
                "ciste-prepsat-preprocessing",
            },
        )
        fix = items["fix-rt-pipeline"]
        self.assertEqual(
            (fix["level"], fix["column"], fix["owner"], fix["title"]),
            ("project", "active", "stan", "Fix RT pipeline"),
        )
        grant = items["review-grant-draft"]
        self.assertEqual(
            (grant["level"], grant["column"], grant["owner"], grant["due"]),
            ("flowie", "ready", "jana", "2026-10-20"),
        )
        self.assertEqual(items["update-ethics-form"]["column"], "inbox")
        self.assertEqual(items["ciste-prepsat-preprocessing"]["column"], "review")
        reasons = sorted(s["reason"] for s in plan["skipped"])
        self.assertEqual(reasons, ["checked", "not a checkbox"])
        self.assertFalse((self.nf / "tasks").exists())
        self.assertFalse((self.flowie / "tasks").exists())
        self.assertEqual(self.meeting.read_text(encoding="utf-8"), MEETING)

    def test_write_creates_task_files_and_updates_meeting(self) -> None:
        code, plan = self.close("--write")
        self.assertEqual(code, 0, plan)
        task = self.nf / "tasks" / "active" / "fix-rt-pipeline.md"
        text = task.read_text(encoding="utf-8")
        self.assertIn('title: "Fix RT pipeline"', text)
        self.assertIn("status: active", text)
        self.assertIn("owner: stan", text)
        self.assertIn("created: 2026-10-07", text)
        self.assertIn("updated: 2026-10-07", text)
        self.assertIn("source: project:meetings/2026-04-20-weekly-lab.md", text)
        self.assertNotIn("project:", text.split("source:")[0])
        flowie_task = (
            self.flowie / "tasks" / "ready" / "review-grant-draft.md"
        ).read_text(encoding="utf-8")
        # No card lists this folder: the flowie task names no project (never the config's project_name).
        self.assertNotIn("project:", flowie_task.split("source:")[0])
        self.assertNotIn("Oddball EEG", flowie_task)
        self.assertEqual(plan["project_source"], "none")
        self.assertTrue(any("no registered project card" in w for w in plan["warnings"]))
        self.assertIn("due: 2026-10-20", flowie_task)
        meeting = self.meeting.read_text(encoding="utf-8")
        self.assertIn(
            "linked_tasks: [project:fix-rt-pipeline, project:update-ethics-form, flowie:review-grant-draft, "
            "project:ciste-prepsat-preprocessing]",
            meeting,
        )
        self.assertIn("closed: 2026-10-07", meeting)
        self.assertEqual(len(plan["created"]), 4)

    def test_second_run_is_idempotent(self) -> None:
        self.close("--write")
        code, plan = self.close("--write")
        self.assertEqual(code, 0)
        self.assertEqual({i["action"] for i in plan["items"]}, {"exists"})
        self.assertEqual(plan["created"], [])
        self.assertEqual(len(list((self.nf / "tasks").rglob("*.md"))), 3)
        meeting = self.meeting.read_text(encoding="utf-8")
        self.assertEqual(meeting.count("project:fix-rt-pipeline"), 1)
        self.assertEqual(meeting.count("closed:"), 1)

    def test_moved_task_still_counts_as_existing(self) -> None:
        self.close("--write")
        src = self.nf / "tasks" / "active" / "fix-rt-pipeline.md"
        (self.nf / "tasks" / "done").mkdir()
        src.rename(self.nf / "tasks" / "done" / "fix-rt-pipeline.md")
        _, plan = self.close()
        fix = next(i for i in plan["items"] if i["title"] == "Fix RT pipeline")
        self.assertEqual((fix["action"], fix["column"]), ("exists", "done"))

    def test_unrelated_task_with_same_slug_gets_suffix(self) -> None:
        other = self.nf / "tasks" / "inbox"
        other.mkdir(parents=True)
        (other / "update-ethics-form.md").write_text(
            '---\ntitle: "Update ethics form"\nstatus: inbox\n---\n', encoding="utf-8"
        )
        _, plan = self.close()
        item = next(i for i in plan["items"] if i["title"] == "Update ethics form")
        self.assertEqual(
            (item["action"], item["slug"]), ("create", "update-ethics-form-2")
        )

    def test_errors_block_writing(self) -> None:
        self.meeting.write_text(
            MEETING.replace("[project/active]", "[team/inbox]"), encoding="utf-8"
        )
        code, plan = self.close("--write")
        self.assertEqual(code, 1)
        self.assertEqual(plan["errors"], 1)
        self.assertIn(
            "unknown level 'team'",
            next(i["message"] for i in plan["items"] if i["action"] == "error"),
        )
        self.assertFalse((self.nf / "tasks").exists())
        self.assertNotIn("closed:", self.meeting.read_text(encoding="utf-8"))

    def test_unknown_single_annotation_and_bad_due_are_errors(self) -> None:
        self.meeting.write_text(
            MEETING.replace("[review]", "[draft]").replace(
                "due:2026-10-20", "due:tomorrow"
            ),
            encoding="utf-8",
        )
        code, plan = self.close()
        self.assertEqual(code, 1)
        messages = " | ".join(
            i["message"] for i in plan["items"] if i["action"] == "error"
        )
        self.assertIn("unknown level or column 'draft'", messages)
        self.assertIn("due date 'tomorrow' is not YYYY-MM-DD", messages)

    def test_missing_level_storage_is_an_error(self) -> None:
        missing = Path(self._tmp.name) / "nowhere" / "flowie"
        code, plan = run(str(self.meeting), "--flowie-root", str(missing), "--home", str(self.home))
        self.assertEqual(code, 1)
        err = next(i for i in plan["items"] if i["action"] == "error")
        self.assertIn("flowie level not set up", err["message"])

    def test_hive_item_needs_hive_root(self) -> None:
        self.meeting.write_text(
            MEETING.replace("[flowie]", "[hive/inbox]"), encoding="utf-8"
        )
        code, plan = self.close()
        self.assertEqual(code, 1)
        self.assertIn(
            "--hive-root",
            next(i["message"] for i in plan["items"] if i["action"] == "error"),
        )
        hive = Path(self._tmp.name) / "home" / ".neuroflow" / "hives" / "acme-lab"
        hive.mkdir(parents=True)
        code, plan = self.close("--hive-root", str(hive))
        self.assertEqual(code, 1)  # a hive task needs the project's card
        self.assertIn("no registered project card", next(i["message"] for i in plan["items"] if i["action"] == "error"))
        (hive / "projects").mkdir()
        (hive / "projects" / "projects.json").write_text(json.dumps([{"id": "oddball"}]), encoding="utf-8")
        code, plan = self.close("--hive-root", str(hive), "--project", "oddball", "--write")
        self.assertEqual(code, 0, plan)
        task = (hive / "tasks" / "inbox" / "review-grant-draft.md").read_text(encoding="utf-8")
        self.assertIn('project: "oddball"', task)

    def test_custom_columns_from_config(self) -> None:
        tasks = self.nf / "tasks"
        tasks.mkdir()
        (tasks / "config.json").write_text(
            json.dumps({"columns": [{"id": "inbox"}, {"id": "doing"}, {"id": "done"}]}),
            encoding="utf-8",
        )
        self.meeting.write_text(
            MEETING.replace("[project/active]", "[project/doing]"), encoding="utf-8"
        )
        code, plan = self.close()
        self.assertEqual(code, 1)  # [review] is not a column in this project's config
        fix = next(i for i in plan["items"] if i["title"] == "Fix RT pipeline")
        self.assertEqual((fix["action"], fix["column"]), ("create", "doing"))

    def test_missing_section_is_a_finding(self) -> None:
        self.meeting.write_text(
            MEETING.replace("## Action Items", "## Todo"), encoding="utf-8"
        )
        code, plan = self.close()
        self.assertEqual(code, 1)
        self.assertIn("no 'Action Items' heading", plan["items"][0]["message"])
        code, plan = self.close("--section", "Todo")
        self.assertEqual(code, 0)

    def test_missing_file_is_usage_error(self) -> None:
        code, _ = run_text(str(self.nf / "meetings" / "nope.md"), "--home", str(self.home))
        self.assertEqual(code, 2)

    def test_crlf_and_block_list_are_preserved(self) -> None:
        text = MEETING.replace(
            "linked_tasks: []", "linked_tasks:\n  - project:older-task"
        ).replace("\n", "\r\n")
        self.meeting.write_bytes(text.encode("utf-8"))
        code, _ = self.close("--write")
        self.assertEqual(code, 0)
        raw = self.meeting.read_bytes()
        self.assertNotIn(b"\n", raw.replace(b"\r\n", b""))
        self.assertIn(
            b"linked_tasks: [project:older-task, project:fix-rt-pipeline", raw
        )

    def test_template_comments_are_respected(self) -> None:
        text = MEETING.replace(
            "linked_tasks: []",
            "linked_tasks: []            # {level}:{slug} entries written by --close\n"
            'closed: ""                  # YYYY-MM-DD, stamped by --close',
        )
        self.meeting.write_text(text, encoding="utf-8")
        code, _ = self.close("--write")
        self.assertEqual(code, 0)
        meeting = self.meeting.read_text(encoding="utf-8")
        self.assertIn(
            "linked_tasks: [project:fix-rt-pipeline, project:update-ethics-form",
            meeting,
        )
        self.assertIn("]  # {level}:{slug} entries written by --close", meeting)
        self.assertIn("closed: 2026-10-07  # YYYY-MM-DD, stamped by --close", meeting)
        self.assertEqual(meeting.count("closed:"), 1)
        self.assertEqual(
            meeting_close.split_comment('"a # b"  # note'), ('"a # b"', "# note")
        )

    def test_text_output_mentions_dry_run(self) -> None:
        code, out = run_text(str(self.meeting), "--flowie-root", str(self.flowie), "--home", str(self.home))
        self.assertEqual(code, 0)
        self.assertIn("dry run", out)
        self.assertIn("Project: none - no registered card for this folder", out)
        self.assertIn("Warning: no registered project card", out)
        self.assertIn("--write", out)

    def test_slugify(self) -> None:
        self.assertEqual(
            meeting_close.slugify("Re-run ICA on sub-07!"), "re-run-ica-on-sub-07"
        )
        self.assertEqual(meeting_close.slugify("日本語"), "task")
        long = meeting_close.slugify(
            "a very long action item title that keeps going and going"
        )
        self.assertLessEqual(len(long), 40)
        self.assertFalse(long.endswith("-"))


AGENDA = """## Agenda

### Updates
- [project:rerun-ica] Re-run ICA on sub-07 — @jana: done for all 30 subjects
- [flowie:draft-methods] Methods draft v2
- [project:gone-task] Something renamed

### Tensions
- [project:rerun-ica] Average or mastoid reference?
- Not a task, just a tension in words

"""


class ReportedAndLiveTest(MeetingCase):
    """The agenda's Updates and Tensions (item 6) and the live mode's one-item writes."""

    def setUp(self) -> None:
        super().setUp()
        for root, column, slug in ((self.nf, "meeting", "rerun-ica"), (self.flowie, "meeting", "draft-methods")):
            (root / "tasks" / column).mkdir(parents=True, exist_ok=True)
            (root / "tasks" / column / f"{slug}.md").write_text(f"---\ntitle: {slug}\nstatus: {column}\n---\n", encoding="utf-8")
        self.meeting.write_text(MEETING.replace("## Agenda\n\n- [ ] not an action item (agenda checkbox)\n\n", AGENDA),
                                encoding="utf-8")

    def test_reported_tasks_are_listed_with_their_column(self) -> None:
        code, plan = self.close()
        self.assertEqual(code, 0, plan)
        got = [(r["section"], r["level"], r["slug"], r["column"]) for r in plan["reported"]]
        self.assertEqual(got, [
            ("updates", "project", "rerun-ica", "meeting"),
            ("updates", "flowie", "draft-methods", "meeting"),
            ("updates", "project", "gone-task", None),
            ("tensions", "project", "rerun-ica", "meeting"),
        ])
        self.assertIn("renamed or removed", plan["reported"][2]["message"])
        self.assertFalse((self.nf / "tasks" / "done").exists(), "the script never moves a task")

    def test_reported_tasks_join_linked_tasks_on_write(self) -> None:
        code, plan = self.close("--write")
        self.assertEqual(code, 0, plan)
        linked = next(line for line in self.meeting.read_text(encoding="utf-8").splitlines()
                      if line.startswith("linked_tasks:"))
        self.assertIn("project:rerun-ica", linked)
        self.assertIn("flowie:draft-methods", linked)
        self.assertNotIn("project:gone-task", linked, "a task that is not found is not linked")
        self.assertEqual(linked.count("project:rerun-ica"), 1, "listed in two sections, linked once")

    def test_text_output_lists_reported_tasks(self) -> None:
        code, out = run_text(str(self.meeting), "--flowie-root", str(self.flowie), "--home", str(self.home))
        self.assertEqual(code, 0)
        self.assertIn("Reported (agenda Updates and Tensions):", out)
        self.assertIn("project:rerun-ica", out)

    def test_live_item_writes_one_task_and_leaves_the_meeting_open(self) -> None:
        line = next(n for n, text in enumerate(self.meeting.read_text(encoding="utf-8").splitlines(), 1)
                    if "Update ethics form" in text)
        code, plan = self.close("--item", str(line), "--write")
        self.assertEqual(code, 0, plan)
        self.assertEqual([i["slug"] for i in plan["items"]], ["update-ethics-form"])
        self.assertTrue((self.nf / "tasks" / "inbox" / "update-ethics-form.md").exists())
        self.assertFalse((self.nf / "tasks" / "active" / "fix-rt-pipeline.md").exists(), "only that item")
        meeting = self.meeting.read_text(encoding="utf-8")
        self.assertIn("linked_tasks: [project:update-ethics-form]", meeting)
        self.assertNotIn("closed:", meeting, "the meeting is still running")
        self.assertEqual(plan["reported"], [], "the live mode does not read the agenda")
        # The close at the end finds it and writes the rest.
        code, plan = self.close("--write")
        self.assertEqual(code, 0, plan)
        actions = {i["slug"]: i["action"] for i in plan["items"]}
        self.assertEqual(actions["update-ethics-form"], "exists")
        self.assertEqual(actions["fix-rt-pipeline"], "create")
        self.assertIn("closed: 2026-10-07", self.meeting.read_text(encoding="utf-8"))

    def test_live_item_on_a_line_that_is_no_open_action_item(self) -> None:
        line = next(n for n, text in enumerate(self.meeting.read_text(encoding="utf-8").splitlines(), 1)
                    if "Book the room" in text)
        code, plan = self.close("--item", str(line), "--write")
        self.assertEqual(code, 1)
        self.assertIn("no open action item", plan["items"][0]["message"])
        self.assertFalse((self.nf / "tasks" / "inbox").exists())


HIVE_MEETING = """---
title: Lab
date: 2026-12-03T10:00:00
level: hive
---

## Action Items

"""
FLOWIE_MEETING = """---
title: 1:1
level: flowie
---

## Action Items

- [ ] Read the draft → @jana
- [ ] Think about it
"""


class MeetingLevelTest(MeetingCase):
    """#282, #289: an item goes to the meeting's own level; with an owner into ready, except a hive meeting's, which
    all go to the hive inbox."""

    def hive_meeting(self, body: str) -> tuple[Path, Path]:
        hive = self.home / ".neuroflow" / "hives" / "example-lab-hive"
        (hive / "meetings").mkdir(parents=True)
        (hive / "projects").mkdir()
        (hive / "projects" / "projects.json").write_text(json.dumps([{"id": "oddball"}]), encoding="utf-8")
        path = hive / "meetings" / "2026-12-03-lab.md"
        path.write_text(HIVE_MEETING + body, encoding="utf-8")
        return hive, path

    def test_a_flowie_meeting_keeps_its_items_in_the_flowie(self) -> None:
        (self.flowie / "meetings").mkdir()
        path = self.flowie / "meetings" / "2026-12-03-one-to-one.md"
        path.write_text(FLOWIE_MEETING, encoding="utf-8")
        code, plan = run(str(path), "--flowie-root", str(self.flowie), "--home", str(self.home))
        self.assertEqual([(i["level"], i["column"]) for i in plan["items"]], [("flowie", "ready"), ("flowie", "inbox")])

    def test_a_hive_meetings_items_all_go_to_the_hive_inbox(self) -> None:
        hive, path = self.hive_meeting("- [ ] Check the coffee supply → @vlasta due:2026-12-05\n- [ ] Nobody yet\n")
        code, plan = run(str(path), "--home", str(self.home), "--project", "oddball", "--write")
        self.assertEqual(code, 0, plan)
        self.assertEqual([(i["level"], i["column"]) for i in plan["items"]], [("hive", "inbox"), ("hive", "inbox")])
        self.assertIn("owner: vlasta", (hive / "tasks" / "inbox" / "check-the-coffee-supply.md").read_text(encoding="utf-8"))
        self.assertFalse((self.nf / "tasks").exists(), "nothing from a hive meeting on a project board")

    def test_a_hive_meeting_closes_without_a_project_card(self) -> None:
        # #312: "Book the EEG room" from a tension is the team's task, with no project: never a blocked close
        hive, path = self.hive_meeting("- [ ] Book the EEG room — from the tension: Room booking\n")
        code, plan = run(str(path), "--home", str(self.home), "--write")
        self.assertEqual(code, 0, plan)
        self.assertEqual(plan["project_source"], "none")
        self.assertTrue(any("the team's, with no project" in w for w in plan["warnings"]))
        task = (hive / "tasks" / "inbox" / "book-the-eeg-room.md").read_text(encoding="utf-8")
        self.assertNotIn("project:", task)
        self.assertIn('title: "Book the EEG room"', task, "the tension it came from is its note, not its title")
        self.assertIn('meeting_note: "from the tension: Room booking"', task)

    def test_the_tension_a_task_came_from_before_its_owner_and_due_date(self) -> None:
        _, path = self.hive_meeting("- [ ] Ask the facility — from the tension: Room booking → @vlasta due:2026-12-20\n")
        code, plan = run(str(path), "--home", str(self.home))
        item = plan["items"][0]
        self.assertEqual((item["title"], item["owner"], item["due"]), ("Ask the facility", "vlasta", "2026-12-20"))

    def test_a_hive_meeting_with_live_lines_closes_in_the_app(self) -> None:
        # #312: the CLI close would drop the live file's notes, updates and outcomes: it says so and writes nothing
        hive, path = self.hive_meeting("- [ ] Nobody yet\n")
        live = hive / "app" / "live" / path.stem
        live.mkdir(parents=True)
        (live / "ana.jsonl").write_text(
            '{"kind": "join", "by": "ana"}\n{"kind": "decision", "by": "ana", "text": "Keep the filter"}\n'
            '{"kind": "note", "by": "ana", "text": "x"}\n', encoding="utf-8")
        code, out = run(str(path), "--home", str(self.home), "--write")
        self.assertEqual((code, out["live_events"]), (1, 2))
        self.assertIn("close it in the app", out["finding"])
        self.assertFalse((hive / "tasks").exists(), "nothing written")
        code, plan = run(str(path), "--home", str(self.home), "--write", "--ignore-live")
        self.assertEqual(code, 0, plan)
        self.assertTrue((hive / "tasks" / "inbox" / "nobody-yet.md").is_file())
        code, plan = run(str(path), "--home", str(self.home), "--item", "16", "--write")
        self.assertNotIn("finding", plan, "one item written live is never held back")

    def test_another_level_or_column_in_a_hive_meeting_is_a_finding(self) -> None:
        _, path = self.hive_meeting("- [ ] Mine only [project]\n- [ ] Straight on [hive/ready]\n- [ ] Fine [hive]\n")
        code, plan = run(str(path), "--home", str(self.home), "--project", "oddball")
        self.assertEqual(code, 1)
        self.assertEqual([i["action"] for i in plan["items"]], ["error", "error", "create"])
        self.assertIn("hive inbox", plan["items"][0]["message"])


class ProjectCardTest(MeetingCase):
    """#266: a flowie or hive task names the project card's id, never the repository's name."""

    def origin(self, url: str) -> None:
        git = self.project / ".git"
        git.mkdir(exist_ok=True)
        (git / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")
        (git / "config").write_text(f'[core]\n\tbare = false\n[remote "origin"]\n\turl = {url}\n', encoding="utf-8")

    def registry(self, root: Path, entries: list[dict]) -> None:
        (root / "projects").mkdir(parents=True, exist_ok=True)
        (root / "projects" / "projects.json").write_text(json.dumps(entries), encoding="utf-8")

    def flowie_task(self) -> str:
        return (self.flowie / "tasks" / "ready" / "review-grant-draft.md").read_text(encoding="utf-8")

    def test_the_card_listing_this_origin_names_the_project(self) -> None:
        # The issue's case: one card, two repositories; this clone is repo-a, its config says project_name repo-a.
        (self.nf / "project_config.md").write_text("---\nnf_schema: 1\nproject_name: repo-a\n---\n", encoding="utf-8")
        self.origin("git@github.com:org/repo-a.git")
        self.registry(self.flowie, [{"id": "example_card", "repos": ["https://github.com/org/repo-a", "https://github.com/org/repo-b"]}])
        code, plan = self.close()
        self.assertEqual(code, 0, plan)
        self.assertEqual((plan["project"], plan["project_source"]), ("example_card", "card"))
        self.assertEqual(plan["warnings"], [])
        code, plan = self.close("--write")
        self.assertEqual(code, 0, plan)
        self.assertIn('project: "example_card"', self.flowie_task())
        self.assertNotIn("repo-a", self.flowie_task())

    def test_local_projects_json_names_the_project_first(self) -> None:
        self.origin("https://github.com/org/repo-a")
        self.registry(self.flowie, [{"id": "by_origin", "repos": ["https://github.com/org/repo-a"]}])
        (self.home / ".neuroflow" / "local-projects.json").write_text(
            json.dumps([{"name": "by_folder", "path": str(self.project)}]), encoding="utf-8")
        code, plan = self.close()
        self.assertEqual((plan["project"], plan["project_source"]), ("by_folder", "card"))

    def test_a_hive_card_through_a_flowie_pointer(self) -> None:
        hive = self.home / ".neuroflow" / "hives" / "example-lab-hive"
        self.registry(hive, [{"id": "oddball", "repos": ["https://github.com/org/repo-a"]}])
        self.registry(self.flowie, [{"id": "oddball", "ref": "hive:example-lab/hive"}])
        self.origin("https://github.com/org/repo-a.git")
        self.meeting.write_text(MEETING.replace("[flowie]", "[hive/inbox]"), encoding="utf-8")
        code, plan = self.close("--hive-root", str(hive), "--write")
        self.assertEqual(code, 0, plan)
        self.assertIn('project: "oddball"', (hive / "tasks" / "inbox" / "review-grant-draft.md").read_text(encoding="utf-8"))

    def test_an_explicit_project_wins_and_must_be_a_card_for_the_hive(self) -> None:
        self.origin("https://github.com/org/repo-a")
        self.registry(self.flowie, [{"id": "by_origin", "repos": ["https://github.com/org/repo-a"]}])
        code, plan = self.close("--project", "by_origin")
        self.assertEqual((plan["project"], plan["project_source"], plan["warnings"]), ("by_origin", "--project", []))
        # An id with no card: a flowie task still names it, with a warning ...
        code, plan = self.close("--project", "no_such_card")
        self.assertEqual(code, 0)
        self.assertTrue(any("no_such_card has no card" in w for w in plan["warnings"]))
        # ... and a hive task cannot be written.
        hive = self.home / ".neuroflow" / "hives" / "acme-lab"
        hive.mkdir(parents=True)
        self.meeting.write_text(MEETING.replace("[flowie]", "[hive/inbox]"), encoding="utf-8")
        code, plan = self.close("--hive-root", str(hive), "--project", "no_such_card", "--write")
        self.assertEqual(code, 1)
        self.assertFalse((hive / "tasks").exists())
        self.assertIn("has no card", next(i["message"] for i in plan["items"] if i["action"] == "error"))

    def test_project_level_items_never_need_a_card(self) -> None:
        self.meeting.write_text(MEETING.replace("- [ ] Review grant draft -> @jana due:2026-10-20 [flowie]\n", ""), encoding="utf-8")
        code, plan = self.close()
        self.assertEqual(code, 0, plan)
        self.assertEqual((plan["project"], plan["project_source"], plan["warnings"]), (None, "", []))

    def test_a_hive_clone_outside_the_home_folder_is_searched_too(self) -> None:
        elsewhere = Path(self._tmp.name) / "clones" / "lab-hive"
        self.registry(elsewhere, [{"id": "oddball", "repos": ["https://github.com/org/repo-a"]}])
        self.origin("https://github.com/org/repo-a")
        self.meeting.write_text(MEETING.replace("[flowie]", "[hive/inbox]"), encoding="utf-8")
        code, plan = self.close("--hive-root", str(elsewhere))
        self.assertEqual((code, plan["project"]), (0, "oddball"))


if __name__ == "__main__":
    unittest.main()
