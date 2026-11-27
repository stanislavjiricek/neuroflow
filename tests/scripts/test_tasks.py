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


if __name__ == "__main__":
    unittest.main()
