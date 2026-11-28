"""Tests for skills/neuroflow-core/scripts/tasks.py: moves at every level and the finishing habit (real git, temp dirs)."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "skills" / "neuroflow-core" / "scripts" / "tasks.py"

spec = importlib.util.spec_from_file_location("nf_tasks_under_test", SCRIPT)
tasks = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = tasks
spec.loader.exec_module(tasks)

TASK = "---\ntitle: \"Re-run ICA on sub-07\"\nstatus: active\nowner: jana\ncreated: 2026-08-13\nupdated: 2026-08-14\n---\n\nNotes stay.\n"


def git(cwd: Path, *args: str) -> str:
    out = subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, text=True, check=True,
                         encoding="utf-8")
    return out.stdout


def init_repo(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    git(folder, "init", "-q")
    git(folder, "config", "user.email", "test@example.org")
    git(folder, "config", "user.name", "Test")
    git(folder, "config", "commit.gpgsign", "false")
    git(folder, "config", "core.autocrlf", "false")


def commit_all(folder: Path, message: str = "init") -> None:
    git(folder, "add", "-A")
    git(folder, "commit", "-q", "-m", message)


def run(*args: str) -> tuple[int, dict | str]:
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
        code = tasks.main(list(args))
    text = out.getvalue()
    try:
        return code, json.loads(text)
    except json.JSONDecodeError:
        return code, text


@unittest.skipUnless(shutil.which("git"), "needs git")
class MoveTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.home = Path(self._tmp.name) / "home"
        self.flowie = self.home / ".neuroflow" / "flowie"
        init_repo(self.flowie)
        (self.flowie / "tasks" / "active").mkdir(parents=True)
        (self.flowie / "tasks" / "active" / "rerun-ica.md").write_bytes(TASK.encode("utf-8"))
        (self.flowie / "profile.md").write_text("# me\n", encoding="utf-8")
        commit_all(self.flowie)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def move(self, *extra: str, level: str = "flowie") -> tuple[int, dict | str]:
        return run("move", "--level", level, "--home", str(self.home), "--today", "2026-11-27", "--json", *extra)

    def test_a_flowie_move_sets_status_and_updated_moves_with_git_and_commits_by_path(self) -> None:
        (self.flowie / "profile.md").write_text("# me, edited\n", encoding="utf-8")  # another local change
        code, result = self.move("--slug", "rerun-ica", "--to", "review")
        self.assertEqual(code, 0, result)
        self.assertEqual((result["source"], result["to"], result["moved"], result["needs_push"]), ("active", "review", True, True))
        moved = self.flowie / "tasks" / "review" / "rerun-ica.md"
        self.assertFalse((self.flowie / "tasks" / "active" / "rerun-ica.md").exists())
        self.assertEqual(moved.read_text(encoding="utf-8"),
                         TASK.replace("status: active", "status: review").replace("updated: 2026-08-14", "updated: 2026-11-27"))
        self.assertEqual(git(self.flowie, "log", "-1", "--format=%s").strip(), "tasks: move rerun-ica → review")
        changed = git(self.flowie, "show", "--name-status", "--format=", "HEAD").split()
        self.assertIn("tasks/review/rerun-ica.md", changed)
        self.assertNotIn("profile.md", changed, "a move commits only its own paths")
        self.assertIn("profile.md", git(self.flowie, "status", "--porcelain"))
        self.assertEqual(result["committed"], git(self.flowie, "rev-parse", "HEAD").strip())

    def test_line_endings_bom_and_comments_survive(self) -> None:
        crlf = ("﻿" + TASK.replace("owner: jana", "owner: jana  # roster handle")).replace("\n", "\r\n")
        path = self.flowie / "tasks" / "active" / "rerun-ica.md"
        path.write_bytes(crlf.encode("utf-8"))
        commit_all(self.flowie, "crlf")
        code, result = self.move("--slug", "rerun-ica", "--to", "done")
        self.assertEqual(code, 0, result)
        raw = (self.flowie / "tasks" / "done" / "rerun-ica.md").read_bytes()
        self.assertTrue(raw.startswith("﻿".encode("utf-8")))
        self.assertNotIn(b"\n", raw.replace(b"\r\n", b""))
        self.assertIn(b"status: done\r\n", raw)
        self.assertIn(b"owner: jana  # roster handle\r\n", raw)

    def test_missing_keys_are_added_in_place(self) -> None:
        bare = "---\ntitle: Bare\ncreated: 2026-01-01\n---\n"
        (self.flowie / "tasks" / "active" / "bare.md").write_text(bare, encoding="utf-8")
        commit_all(self.flowie, "bare")
        code, result = self.move("--slug", "bare", "--to", "meeting")
        self.assertEqual(code, 0, result)
        self.assertEqual((self.flowie / "tasks" / "meeting" / "bare.md").read_text(encoding="utf-8"),
                         "---\ntitle: Bare\nstatus: meeting\ncreated: 2026-01-01\nupdated: 2026-11-27\n---\n")

    def test_the_same_column_is_nothing_to_do(self) -> None:
        code, result = self.move("--slug", "rerun-ica", "--to", "active")
        self.assertEqual((code, result["moved"], result["notes"]), (0, False, ["already in active"]))

    def test_findings_change_nothing(self) -> None:
        before = git(self.flowie, "rev-parse", "HEAD")
        for extra, text in ((("--slug", "nope", "--to", "done"), "no task 'nope'"),
                            (("--slug", "rerun-ica", "--to", "someday"), "no column 'someday'")):
            code, result = self.move(*extra)
            self.assertEqual(code, 1)
            self.assertIn(text, result["finding"])
        (self.flowie / "tasks" / "done").mkdir()
        shutil.copy(self.flowie / "tasks" / "active" / "rerun-ica.md", self.flowie / "tasks" / "done" / "rerun-ica.md")
        code, result = self.move("--slug", "rerun-ica", "--to", "review")
        self.assertEqual(code, 1)
        self.assertIn("is in 2 columns", result["finding"])
        (self.flowie / "tasks" / "done" / "rerun-ica.md").unlink()
        (self.flowie / "tasks" / "active" / "rerun-ica.md").write_text(TASK + "<<<<<<< HEAD\nx\n>>>>>>> b\n", encoding="utf-8")
        code, result = self.move("--slug", "rerun-ica", "--to", "review")
        self.assertEqual(code, 1)
        self.assertIn("conflict markers", result["finding"])
        self.assertEqual(git(self.flowie, "rev-parse", "HEAD"), before)

    def test_a_legacy_flat_file_points_to_migrate(self) -> None:
        (self.flowie / "tasks" / "t-014-old.md").write_text("---\nid: t-014\nstatus: active\n---\n", encoding="utf-8")
        code, result = self.move("--slug", "old", "--to", "done")
        self.assertEqual(code, 1)
        self.assertIn("/neuroflow:migrate", result["finding"])

    def test_custom_columns_from_config(self) -> None:
        (self.flowie / "tasks" / "config.json").write_text(json.dumps({"columns": [{"id": "todo"}, {"id": "doing"}, {"id": "done"}]}),
                                                          encoding="utf-8")
        code, result = self.move("--slug", "rerun-ica", "--to", "review")
        self.assertEqual(code, 1)
        self.assertIn("todo, doing, done", result["finding"])
        code, result = self.move("--slug", "rerun-ica", "--to", "Doing")
        self.assertEqual((code, result["to"]), (0, "doing"))

    def test_a_hive_move_commits_and_never_pushes(self) -> None:
        remote = Path(self._tmp.name) / "remote.git"
        git(Path(self._tmp.name), "init", "-q", "--bare", str(remote))
        hive = self.home / ".neuroflow" / "hives" / "example-lab-hive"
        init_repo(hive)
        (hive / "tasks" / "inbox").mkdir(parents=True)
        (hive / "tasks" / "inbox" / "book-room.md").write_text(TASK.replace("active", "inbox"), encoding="utf-8")
        commit_all(hive)
        git(hive, "remote", "add", "origin", str(remote))
        git(hive, "push", "-q", "origin", "HEAD:main")
        code, result = self.move("--slug", "book-room", "--to", "done", level="hive")
        self.assertEqual(code, 0, result)
        self.assertTrue(result["needs_push"])
        self.assertNotEqual(git(hive, "rev-parse", "HEAD").strip(), git(remote, "rev-parse", "main").strip(),
                            "the move is committed, never pushed")

    def test_the_hive_must_be_named_when_several_are_cached(self) -> None:
        for name in ("a-hive", "b-hive"):
            (self.home / ".neuroflow" / "hives" / name).mkdir(parents=True)
        code, _ = self.move("--slug", "x", "--to", "done", level="hive")
        self.assertEqual(code, 2)

    def test_a_project_move_stays_in_the_working_tree(self) -> None:
        project = Path(self._tmp.name) / "study"
        init_repo(project)
        (project / ".neuroflow" / "tasks" / "active").mkdir(parents=True)
        (project / ".neuroflow" / "project_config.md").write_text("---\nnf_schema: 1\n---\n", encoding="utf-8")
        (project / ".neuroflow" / "tasks" / "active" / "fix-pipeline.md").write_text(TASK, encoding="utf-8")
        commit_all(project)
        head = git(project, "rev-parse", "HEAD")
        code, result = run("move", "--level", "project", "--root", str(project / "analysis"), "--home", str(self.home),
                           "--slug", "fix-pipeline", "--to", "done", "--today", "2026-11-27", "--json")
        self.assertEqual(code, 0, result)
        self.assertEqual((result["committed"], result["needs_push"]), (None, False))
        self.assertEqual(git(project, "rev-parse", "HEAD"), head)
        self.assertTrue((project / ".neuroflow" / "tasks" / "done" / "fix-pipeline.md").exists())
        self.assertIn("R  .neuroflow/tasks/active/fix-pipeline.md -> .neuroflow/tasks/done/fix-pipeline.md",
                      git(project, "status", "--porcelain"))

    def test_outside_a_git_repository_the_file_just_moves(self) -> None:
        shutil.rmtree(self.flowie / ".git", onerror=lambda f, p, e: (Path(p).chmod(0o700), f(p)))
        code, result = self.move("--slug", "rerun-ica", "--to", "done")
        self.assertEqual(code, 0, result)
        self.assertTrue((self.flowie / "tasks" / "done" / "rerun-ica.md").exists())
        self.assertIn("not a git repository", " ".join(result["notes"]))

    def test_no_project_is_a_usage_error(self) -> None:
        nowhere = self.home / "Downloads"  # below the (test) home folder, so the walk-up ends there
        nowhere.mkdir(parents=True)
        code, _ = run("move", "--level", "project", "--root", str(nowhere), "--home", str(self.home), "--slug", "x",
                      "--to", "done")
        self.assertEqual(code, 2)

    def test_the_home_folder_is_never_a_project(self) -> None:
        # ~/.neuroflow/ is the user level; a stray project_config.md there must not make every folder below a project.
        (self.home / ".neuroflow" / "project_config.md").write_text("---\nproject_name: home\n---\n", encoding="utf-8")
        (self.home / ".neuroflow" / "tasks" / "active").mkdir(parents=True)
        (self.home / ".neuroflow" / "tasks" / "active" / "x.md").write_text(TASK, encoding="utf-8")
        work = self.home / "Documents" / "notes"
        work.mkdir(parents=True)
        code, _ = run("move", "--level", "project", "--root", str(work), "--home", str(self.home), "--slug", "x",
                      "--to", "done")
        self.assertEqual(code, 2)
        self.assertTrue((self.home / ".neuroflow" / "tasks" / "active" / "x.md").exists())

    def test_the_walk_up_stops_at_the_git_repository_root(self) -> None:
        outer = Path(self._tmp.name) / "outer"
        (outer / ".neuroflow").mkdir(parents=True)
        (outer / ".neuroflow" / "project_config.md").write_text("---\n---\n", encoding="utf-8")
        inner = outer / "vendored-repo"
        init_repo(inner)
        code, _ = run("move", "--level", "project", "--root", str(inner / "src"), "--home", str(self.home), "--slug", "x",
                      "--to", "done")
        self.assertEqual(code, 2, "a git repository inside a project is not that project")


@unittest.skipUnless(shutil.which("git"), "needs git")
class PointerTest(unittest.TestCase):
    """#266: a hive task on the flowie board is a pointer, never a copy."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.home = Path(self._tmp.name) / "home"
        self.flowie = self.home / ".neuroflow" / "flowie"
        init_repo(self.flowie)
        (self.flowie / "profile.md").write_text("# me\n", encoding="utf-8")
        commit_all(self.flowie)
        self.hive = self.home / ".neuroflow" / "hives" / "example-lab-hive"
        init_repo(self.hive)
        git(self.hive, "remote", "add", "origin", "https://github.com/example-lab/hive.git")
        (self.hive / "tasks" / "active").mkdir(parents=True)
        (self.hive / "tasks" / "active" / "rerun-ica.md").write_text(
            TASK.replace("owner: jana", "owner: jana\ndue: 2026-12-01\nproject: oddball"), encoding="utf-8")
        commit_all(self.hive)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def run_json(self, *args: str) -> tuple[int, dict]:
        code, result = run(*args, "--home", str(self.home), "--json")
        self.assertIsInstance(result, dict, result)
        return code, result

    def take(self) -> dict:
        code, result = self.run_json("take", "--slug", "rerun-ica", "--today", "2026-11-27")
        self.assertEqual(code, 0, result)
        return result

    def test_take_writes_a_pointer_in_the_hive_tasks_column_and_commits_it(self) -> None:
        result = self.take()
        self.assertEqual((result["ref"], result["path"], result["column"], result["needs_push"]),
                         ("hive:example-lab/hive#rerun-ica", "tasks/active/rerun-ica.md", "active", True))
        self.assertEqual((self.flowie / "tasks" / "active" / "rerun-ica.md").read_text(encoding="utf-8"),
                         "---\nref: hive:example-lab/hive#rerun-ica\ncreated: 2026-11-27\n---\n\n")
        self.assertEqual(git(self.flowie, "log", "-1", "--format=%s").strip(), "tasks: take rerun-ica from example-lab/hive")
        code, again = self.run_json("take", "--slug", "rerun-ica")
        self.assertEqual(code, 1)
        self.assertIn("already on your board", again["finding"])

    def test_a_flowie_task_of_the_same_name_keeps_its_name(self) -> None:
        (self.flowie / "tasks" / "inbox").mkdir(parents=True)
        (self.flowie / "tasks" / "inbox" / "rerun-ica.md").write_text("---\ntitle: Mine\nstatus: inbox\n---\n", encoding="utf-8")
        self.assertEqual(self.take()["path"], "tasks/active/rerun-ica-2.md")

    def test_moving_a_pointer_moves_the_hive_task_then_the_pointer(self) -> None:
        self.take()
        pointer = self.flowie / "tasks" / "active" / "rerun-ica.md"
        pointer.write_text(pointer.read_text(encoding="utf-8") + "Private: ask about the mastoids.\n", encoding="utf-8")
        commit_all(self.flowie, "notes")
        hive_head = git(self.hive, "rev-parse", "HEAD")
        code, result = self.run_json("move", "--level", "flowie", "--slug", "rerun-ica", "--to", "review", "--today", "2026-11-28")
        self.assertEqual(code, 0, result)
        hive_move = result["pointer"]["hive"]
        self.assertEqual((hive_move["source"], hive_move["to"], hive_move["needs_push"]), ("active", "review", True))
        self.assertNotEqual(git(self.hive, "rev-parse", "HEAD"), hive_head)
        moved = (self.hive / "tasks" / "review" / "rerun-ica.md").read_text(encoding="utf-8")
        self.assertIn("status: review", moved)
        self.assertIn("updated: 2026-11-28", moved)
        self.assertNotIn("Private", moved, "private notes never reach the hive")
        self.assertEqual(result["path_to"], "tasks/review/rerun-ica.md")
        self.assertEqual((self.flowie / "tasks" / "review" / "rerun-ica.md").read_text(encoding="utf-8"),
                         "---\nref: hive:example-lab/hive#rerun-ica\ncreated: 2026-11-27\n---\n\nPrivate: ask about the mastoids.\n",
                         "the pointer itself never changes, it only follows")
        self.assertTrue(result["needs_push"])

    def test_a_pointer_to_a_hive_not_cloned_here_is_a_finding(self) -> None:
        self.take()
        shutil.rmtree(self.hive, onerror=lambda f, p, e: (Path(p).chmod(0o700), f(p)))
        code, result = self.run_json("move", "--level", "flowie", "--slug", "rerun-ica", "--to", "done")
        self.assertEqual(code, 1)
        self.assertIn("not cloned here", result["finding"])

    def test_the_board_reads_pointers_from_their_hive_tasks(self) -> None:
        self.take()
        (self.flowie / "tasks" / "active" / "stale.md").write_text("---\nref: hive:example-lab/hive#gone\ncreated: 2026-11-01\n---\n", encoding="utf-8")
        (self.flowie / "tasks" / "active" / "away.md").write_text("---\nref: hive:other-lab/hive#x\ncreated: 2026-11-01\n---\n", encoding="utf-8")
        (self.flowie / "tasks" / "inbox").mkdir(parents=True)
        (self.flowie / "tasks" / "inbox" / "mine.md").write_text("---\ntitle: Mine\nstatus: inbox\ndue: 2026-12-24\n---\n", encoding="utf-8")
        git(self.hive, "mv", "tasks/active/rerun-ica.md", "tasks/done-later.md")  # a teammate's move, mid-flight
        git(self.hive, "mv", "tasks/done-later.md", "tasks/active/rerun-ica.md")
        code, result = self.run_json("board", "--level", "flowie")
        self.assertEqual(code, 0)
        cards = {c["slug"]: c for c in result["cards"]}
        self.assertEqual((cards["rerun-ica"]["column"], cards["rerun-ica"]["title"], cards["rerun-ica"]["due"],
                          cards["rerun-ica"]["pointer"]["state"]), ("active", "Re-run ICA on sub-07", "2026-12-01", "ok"))
        self.assertEqual(cards["stale"]["pointer"]["state"], "dangling")
        self.assertEqual(cards["away"]["pointer"]["state"], "unresolved")
        self.assertNotIn("pointer", cards["mine"])
        (self.hive / "tasks" / "done").mkdir()
        git(self.hive, "mv", "tasks/active/rerun-ica.md", "tasks/done/rerun-ica.md")
        _, result = self.run_json("board", "--level", "flowie")
        card = next(c for c in result["cards"] if c["slug"] == "rerun-ica")
        self.assertEqual((card["column"], card["folder"], card["pointer"]["state"]), ("done", "active", "closed"))

    def test_realign_follows_a_teammates_move(self) -> None:
        self.take()
        (self.hive / "tasks" / "meeting").mkdir()
        git(self.hive, "mv", "tasks/active/rerun-ica.md", "tasks/meeting/rerun-ica.md")
        commit_all(self.hive, "a teammate moved it")
        (self.flowie / "tasks" / "active" / "gone.md").write_text("---\nref: hive:example-lab/hive#gone\ncreated: 2026-11-01\n---\n", encoding="utf-8")
        code, result = self.run_json("realign")
        self.assertEqual(code, 1, "a dangling pointer is a finding")
        self.assertEqual(result["moved"], [{"path": "tasks/meeting/rerun-ica.md", "from": "active", "to": "meeting"}])
        self.assertEqual([p["state"] for p in result["problems"]], ["dangling"])
        self.assertTrue((self.flowie / "tasks" / "meeting" / "rerun-ica.md").exists())
        self.assertEqual(git(self.flowie, "log", "-1", "--format=%s").strip(), "tasks: realign pointers with their hive tasks")


@unittest.skipUnless(shutil.which("git"), "needs git")
class HabitTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.home = Path(self._tmp.name) / "home"
        self.flowie = self.home / ".neuroflow" / "flowie"
        init_repo(self.flowie)
        (self.flowie / "profile.md").write_text("# me\n", encoding="utf-8")
        commit_all(self.flowie)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def finish(self, slug: str, route: list[str]) -> None:
        """A task created in route[0], then moved column by column with tasks.py, as /tasks would."""
        folder = self.flowie / "tasks" / route[0]
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f"{slug}.md").write_text(TASK.replace("Re-run ICA on sub-07", slug).replace("active", route[0]), encoding="utf-8")
        commit_all(self.flowie, f"add {slug}")
        for column in route[1:]:
            code, result = run("move", "--level", "flowie", "--home", str(self.home), "--slug", slug, "--to", column, "--json")
            self.assertEqual(code, 0, result)

    def habits(self) -> dict:
        code, result = run("habits", "--level", "flowie", "--home", str(self.home), "--json")
        self.assertEqual(code, 0, result)
        return result

    def test_too_few_finished_tasks_means_done(self) -> None:
        self.finish("a", ["active", "meeting", "done"])
        result = self.habits()
        self.assertEqual((result["finished"], result["recommend"]), (1, "done"))
        self.assertIn("too few", result["reason"])

    def test_a_meeting_habit_is_learned(self) -> None:
        for n in range(4):
            self.finish(f"m{n}", ["active", "meeting", "done"])
        self.finish("d0", ["active", "done"])
        result = self.habits()
        self.assertEqual((result["finished"], result["via_meeting"], result["recommend"]), (5, 4, "meeting"))

    def test_a_straight_to_done_habit_is_learned(self) -> None:
        for n in range(5):
            self.finish(f"d{n}", ["inbox", "active", "done"])
        self.finish("m0", ["active", "meeting", "done"])
        result = self.habits()
        self.assertEqual((result["finished"], result["via_meeting"], result["recommend"]), (6, 1, "done"))

    def test_a_task_reopened_and_finished_again_counts_its_last_finish(self) -> None:
        self.finish("x", ["active", "done", "active", "meeting", "done"])
        self.assertEqual(self.habits()["via_meeting"], 1)


@unittest.skipUnless(shutil.which("git"), "needs git")
class AddEditTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.home = Path(self._tmp.name) / "home"
        self.flowie = self.home / ".neuroflow" / "flowie"
        init_repo(self.flowie)
        (self.flowie / "tasks" / "active").mkdir(parents=True)
        (self.flowie / "tasks" / "active" / "rerun-ica.md").write_bytes(TASK.replace("\n", "\r\n").encode("utf-8"))
        commit_all(self.flowie)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def cli(self, *args: str) -> tuple[int, dict | str]:
        return run(*args[:1], "--level", "flowie", "--home", str(self.home), "--today", "2026-11-27", "--json", *args[1:])

    def test_add_writes_the_format_takes_a_free_slug_and_commits_by_path(self) -> None:
        code, result = self.cli("add", "--title", "Re-run ICA on sub-07", "--owner", "@jana", "--due", "2026-12-01",
                                "--tags", "eeg, qc", "--project", "oddball-eeg", "--notes", "Why: the channel map.")
        self.assertEqual(code, 0, result)
        self.assertEqual((result["slug"], result["column"], result["needs_push"]), ("re-run-ica-on-sub-07", "inbox", True))
        text = (self.flowie / result["path"]).read_text(encoding="utf-8")
        self.assertTrue(text.startswith('---\ntitle: "Re-run ICA on sub-07"\nstatus: inbox\nowner: jana\ndue: 2026-12-01\n'
                                        "tags: [eeg, qc]\ncreated: 2026-11-27\nupdated: 2026-11-27\n"
                                        'project: "oddball-eeg"\n---\n\nWhy: the channel map.\n'), text)
        self.assertEqual(git(self.flowie, "status", "--porcelain").strip(), "")
        code, again = self.cli("add", "--title", "Re-run ICA on sub-07")
        self.assertEqual(again["slug"], "re-run-ica-on-sub-07-2")

    def test_add_refuses_bad_fields(self) -> None:
        for args in (("--title", "two\nlines"), ("--title", "ok", "--owner", "jana doe"),
                     ("--title", "ok", "--due", "next week"), ("--title", "ok", "--column", "nowhere")):
            code, result = self.cli("add", *args)
            self.assertEqual(code, 1, args)
            self.assertIn("finding", result)

    def test_edit_sets_and_removes_fields_keeps_crlf_and_stamps_updated(self) -> None:
        code, result = self.cli("edit", "--slug", "rerun-ica", "--set", "due=2026-12-24", "--unset", "owner",
                                "--set", 'title=Re-run ICA "properly"')
        self.assertEqual(code, 0, result)
        self.assertEqual(sorted(result["changed"]), ["due", "owner", "title"])
        data = (self.flowie / "tasks" / "active" / "rerun-ica.md").read_bytes()
        text = data.decode("utf-8")
        self.assertNotIn(b"\n", data.replace(b"\r\n", b""))
        self.assertIn('title: "Re-run ICA \\"properly\\""\r\n', text)
        self.assertNotIn("owner:", text)
        self.assertIn("due: 2026-12-24\r\n", text)
        self.assertIn("updated: 2026-11-27\r\n", text)
        self.assertIn("Notes stay.", text)
        self.assertTrue(result["committed"])

    def test_edit_replaces_notes_and_a_pointer_takes_notes_only(self) -> None:
        code, result = self.cli("edit", "--slug", "rerun-ica", "--notes", "New notes.")
        self.assertEqual(code, 0, result)
        self.assertTrue((self.flowie / "tasks" / "active" / "rerun-ica.md").read_bytes().endswith(b"---\r\n\r\nNew notes.\r\n"))
        pointer = self.flowie / "tasks" / "active" / "team-task.md"
        pointer.write_text("---\nref: hive:example-lab/hive#team-task\ncreated: 2026-11-27\n---\n", encoding="utf-8")
        code, result = self.cli("edit", "--slug", "team-task", "--set", "due=2026-12-01")
        self.assertEqual(code, 1)
        code, result = self.cli("edit", "--slug", "team-task", "--notes", "mine")
        self.assertEqual(code, 0, result)
        self.assertNotIn("updated:", pointer.read_text(encoding="utf-8"))


class AgentTest(unittest.TestCase):
    """owner: agent (the reserved roster handle) and its `agent:` block (commands/tasks.md → The agent as an assignee)."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        base = Path(self._tmp.name)
        self.home = base / "home"
        self.home.mkdir()
        self.project = base / "work" / "oddball"
        self.nf = self.project / ".neuroflow"
        (self.nf / "tasks" / "inbox").mkdir(parents=True)
        (self.nf / "project_config.md").write_text("---\nnf_schema: 1\nproject_name: Oddball\n---\n", encoding="utf-8")
        (self.nf / "tasks" / "inbox" / "plot-erps.md").write_bytes(
            TASK.replace("status: active", "status: inbox").replace("\n", "\r\n").encode("utf-8"))
        self.flowie = self.home / ".neuroflow" / "flowie"
        (self.flowie / "tasks" / "inbox").mkdir(parents=True)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def cli(self, *args: str, level: str = "project") -> tuple[int, dict | str]:
        return run(*args[:1], "--level", level, "--root", str(self.project), "--home", str(self.home),
                   "--today", "2026-11-28", "--json", *args[1:])

    def test_add_with_owner_agent_writes_the_default_block(self) -> None:
        code, result = self.cli("add", "--title", "Draft the methods", "--owner", "agent")
        self.assertEqual(code, 0, result)
        self.assertIn("agent", result["changed"])
        text = (self.nf / result["path"]).read_text(encoding="utf-8")
        self.assertIn('owner: agent\n', text)
        self.assertIn('agent:\n  mode: background\n  tools: ["Read", "Glob", "Grep", "Edit", "Write"]\n', text)
        self.assertEqual(tasks.agent_of(text), tasks.agent_block())
        board = tasks.board("project", self.nf, self.home)
        card = next(c for c in board["cards"] if c["slug"] == "draft-the-methods")
        self.assertEqual((card["owner"], card["agent"]["mode"]), ("agent", "background"))

    def test_edit_assigns_changes_the_block_and_keeps_crlf_and_notes(self) -> None:
        block = '{"mode": "session", "tools": ["Read", "Bash(python scripts/qc/*)"], "limits": [{"metric": "usd", "max": 2, "per": "run"}], "data": "pseudonymised"}'
        code, result = self.cli("edit", "--slug", "plot-erps", "--set", "owner=agent", "--set", f"agent={block}")
        self.assertEqual(code, 0, result)
        data = (self.nf / "tasks" / "inbox" / "plot-erps.md").read_bytes()
        self.assertNotIn(b"\n", data.replace(b"\r\n", b""))
        text = data.decode("utf-8")
        self.assertIn("Notes stay.", text)
        self.assertEqual(tasks.agent_of(text), {"mode": "session", "tools": ["Read", "Bash(python scripts/qc/*)"],
                                                "limits": [{"metric": "usd", "max": 2, "per": "run"}], "data": "pseudonymised"})
        code, result = self.cli("edit", "--slug", "plot-erps", "--set", 'agent={"mode": "background"}')
        self.assertEqual(code, 0, result)
        text = (self.nf / "tasks" / "inbox" / "plot-erps.md").read_text(encoding="utf-8")
        self.assertEqual(text.count("agent:"), 1)
        self.assertEqual(tasks.agent_of(text)["mode"], "background")
        # another owner takes the task back: the block goes with it
        code, result = self.cli("edit", "--slug", "plot-erps", "--set", "owner=jana")
        self.assertEqual(code, 0, result)
        self.assertIn("agent", result["changed"])
        text = (self.nf / "tasks" / "inbox" / "plot-erps.md").read_text(encoding="utf-8")
        self.assertIsNone(tasks.agent_of(text))
        self.assertNotIn("mode:", text)

    def test_the_block_is_checked_with_glias_limit_model_and_tool_rules(self) -> None:
        self.cli("edit", "--slug", "plot-erps", "--set", "owner=agent")
        before = (self.nf / "tasks" / "inbox" / "plot-erps.md").read_bytes()
        for block in ('{"mode": "always"}', '{"tools": ["Bash"]}', '{"tools": ["Bash(git push:*)"]}', '{"tools": ["WebFetch"]}',
                      '{"limits": [{"metric": "beers", "max": 1, "per": "run"}]}', '{"limits": [{"metric": "turns", "max": 0, "per": "run"}]}',
                      '{"data": "everything"}', '{"branch": "main"}', 'not json', '[1]'):
            code, result = self.cli("edit", "--slug", "plot-erps", "--set", f"agent={block}")
            self.assertEqual(code, 1, block)
            self.assertIn("finding", result)
        self.assertEqual((self.nf / "tasks" / "inbox" / "plot-erps.md").read_bytes(), before, "a refused block changes nothing")

    def test_a_block_needs_owner_agent_and_a_project_task(self) -> None:
        code, result = self.cli("edit", "--slug", "plot-erps", "--set", 'agent={"mode": "background"}')
        self.assertEqual(code, 1)
        self.assertIn("owner: agent", result["finding"])
        self.cli("edit", "--slug", "plot-erps", "--set", "owner=agent")
        code, result = self.cli("edit", "--slug", "plot-erps", "--unset", "agent")
        self.assertEqual(code, 1, "the agent's task keeps its block until another owner takes it")
        code, result = self.run_flowie_add()
        self.assertEqual(code, 1)
        self.assertIn("project tasks only", result["finding"])

    def run_flowie_add(self):
        return run("add", "--level", "flowie", "--home", str(self.home), "--today", "2026-11-28", "--json",
                   "--title", "Mine", "--owner", "agent")

    def test_other_readers_take_the_agent_as_an_owner(self) -> None:
        self.cli("edit", "--slug", "plot-erps", "--set", "owner=agent")
        text = (self.nf / "tasks" / "inbox" / "plot-erps.md").read_text(encoding="utf-8")
        self.assertEqual(tasks.frontmatter(text)["owner"], "agent")
        self.assertEqual(tasks.frontmatter(text)["updated"], "2026-11-28", "the indented block is no top-level key")
        code, moved = self.cli("move", "--slug", "plot-erps", "--to", "active")
        self.assertEqual(code, 0, moved)
        self.assertEqual(tasks.agent_of((self.nf / "tasks" / "active" / "plot-erps.md").read_text(encoding="utf-8"))["mode"],
                         "background")


if __name__ == "__main__":
    unittest.main()
