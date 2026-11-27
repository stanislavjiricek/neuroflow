"""Tests for skills/neuroflow-core/scripts/merge_task.py: the field-level task merge driver (unit cases and real git)."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "skills" / "neuroflow-core" / "scripts" / "merge_task.py"

spec = importlib.util.spec_from_file_location("nf_merge_task_under_test", SCRIPT)
merge_task = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = merge_task
spec.loader.exec_module(merge_task)


def task(title="Re-run ICA", status="active", owner="jana", due=None, updated="2026-11-20", notes="Notes.\n",
         tags=None) -> str:
    lines = ["---", f'title: "{title}"', f"status: {status}", f"owner: {owner}"]
    if due:
        lines.append(f"due: {due}")
    if tags:
        lines.append("tags:")
        lines += [f"  - {tag}" for tag in tags]
    lines += ["created: 2026-11-01", f"updated: {updated}", "---", ""]
    return "\n".join(lines) + "\n" + notes


def merged(base: str, ours: str, theirs: str) -> tuple[str, bool, list[str]]:
    data, conflict, decided = merge_task.merge(base.encode(), ours.encode(), theirs.encode())
    return data.decode("utf-8"), conflict, decided


class FieldMergeTest(unittest.TestCase):
    def test_fields_changed_on_one_side_each_are_both_kept(self) -> None:
        base = task()
        ours = task(status="review", updated="2026-11-21")
        theirs = task(due="2026-12-01", updated="2026-11-21")
        text, conflict, decided = merged(base, ours, theirs)
        self.assertFalse(conflict)
        self.assertEqual(decided, [])
        self.assertIn("status: review", text)
        self.assertIn("due: 2026-12-01", text)

    def test_a_field_both_changed_takes_the_later_updated(self) -> None:
        base = task()
        ours = task(owner="ana", updated="2026-11-21")
        theirs = task(owner="ben", updated="2026-11-22")
        text, conflict, decided = merged(base, ours, theirs)
        self.assertFalse(conflict)
        self.assertIn("owner", decided)
        self.assertIn("owner: ben", text)
        self.assertIn("updated: 2026-11-22", text)
        text, _, _ = merged(base, theirs, ours)  # the other way round: still the later one
        self.assertIn("owner: ben", text)

    def test_a_tie_keeps_the_current_branch(self) -> None:
        text, _, decided = merged(task(), task(owner="ana", updated="2026-11-21"), task(owner="ben", updated="2026-11-21"))
        self.assertEqual(decided, ["owner"])
        self.assertIn("owner: ana", text)

    def test_a_removed_field_stays_removed_and_a_block_list_merges_as_one_field(self) -> None:
        base = task(due="2026-12-01", tags=["eeg"])
        ours = task(tags=["eeg"], updated="2026-11-21")  # due removed
        theirs = task(due="2026-12-01", tags=["eeg", "qc"], updated="2026-11-21")
        text, conflict, _ = merged(base, ours, theirs)
        self.assertFalse(conflict)
        self.assertNotIn("due:", text)
        self.assertIn("tags:\n  - eeg\n  - qc", text)

    def test_notes_merge_and_a_notes_conflict_is_left_with_markers(self) -> None:
        base = task(notes="one\ntwo\nthree\n")
        clean, conflict, _ = merged(base, task(notes="one!\ntwo\nthree\n"), task(notes="one\ntwo\nthree!\n"))
        self.assertFalse(conflict)
        self.assertIn("one!\ntwo\nthree!", clean)
        text, conflict, _ = merged(base, task(notes="mine\ntwo\nthree\n"), task(notes="yours\ntwo\nthree\n"))
        self.assertTrue(conflict)
        self.assertIn("<<<<<<< current", text)
        self.assertIn("status: active", text)  # the frontmatter is still whole

    def test_crlf_and_bom_of_the_current_side_are_kept(self) -> None:
        base = task()
        ours = "﻿" + task(status="done", updated="2026-11-21").replace("\n", "\r\n")
        theirs = task(due="2026-12-01", updated="2026-11-21")
        data, _, _ = merge_task.merge(base.encode(), ours.encode(), theirs.encode())
        self.assertTrue(data.startswith("﻿".encode()))
        self.assertNotIn(b"\n", data.replace(b"\r\n", b""))
        self.assertIn(b"due: 2026-12-01\r\n", data)

    def test_cli_writes_the_current_file_and_exits_1_on_a_conflict(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            o, a, b = (Path(tmp) / n for n in ("o", "a", "b"))
            o.write_text(task(notes="x\n"), encoding="utf-8")
            a.write_text(task(notes="a\n"), encoding="utf-8")
            b.write_text(task(notes="b\n"), encoding="utf-8")
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(merge_task.main([str(o), str(a), str(b), "tasks/active/x.md"]), 1)
            self.assertIn("<<<<<<<", a.read_text(encoding="utf-8"))
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(merge_task.main([str(o)]), 2)


def git(cwd: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, text=True, encoding="utf-8")


@unittest.skipUnless(shutil.which("git"), "needs git")
class RealGitTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.repo = Path(self._tmp.name) / "hive"
        self.repo.mkdir()
        for args in (("init", "-q", "-b", "main"), ("config", "user.email", "test@example.org"),
                     ("config", "user.name", "Test"), ("config", "commit.gpgsign", "false"),
                     ("config", "core.autocrlf", "false")):
            git(self.repo, *args)
        (self.repo / ".gitattributes").write_text("tasks/**/*.md merge=neuroflow-task\n", encoding="utf-8")
        (self.repo / "tasks" / "active").mkdir(parents=True)
        (self.repo / "tasks" / "active" / "rerun-ica.md").write_text(task(), encoding="utf-8")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", "init")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_install_is_idempotent_and_needs_a_repository(self) -> None:
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(merge_task.main(["--install", "--repo", str(self.repo)]), 0)
        first = merge_task.install(self.repo)
        self.assertEqual(first["changed"], [])
        self.assertIn("%O %A %B %P", git(self.repo, "config", "--get", "merge.neuroflow-task.driver").stdout)
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(merge_task.main(["--install", "--repo", self._tmp.name]), 2)

    def test_a_move_on_one_branch_and_an_edit_on_the_other_merge_cleanly(self) -> None:
        merge_task.install(self.repo)
        git(self.repo, "checkout", "-q", "-b", "other")
        path = self.repo / "tasks" / "active" / "rerun-ica.md"
        path.write_text(task(due="2026-12-01", updated="2026-11-21"), encoding="utf-8")
        git(self.repo, "commit", "-q", "-am", "due")
        git(self.repo, "checkout", "-q", "main")
        (self.repo / "tasks" / "review").mkdir()
        git(self.repo, "mv", "tasks/active/rerun-ica.md", "tasks/review/rerun-ica.md")
        (self.repo / "tasks" / "review" / "rerun-ica.md").write_text(task(status="review", updated="2026-11-21"),
                                                                    encoding="utf-8")
        git(self.repo, "commit", "-q", "-am", "move")
        done = git(self.repo, "merge", "-q", "--no-edit", "other")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        text = (self.repo / "tasks" / "review" / "rerun-ica.md").read_text(encoding="utf-8")
        self.assertIn("status: review", text)
        self.assertIn("due: 2026-12-01", text)

    def test_the_same_field_on_both_branches_follows_updated(self) -> None:
        merge_task.install(self.repo)
        path = self.repo / "tasks" / "active" / "rerun-ica.md"
        git(self.repo, "checkout", "-q", "-b", "other")
        path.write_text(task(owner="ben", updated="2026-11-23"), encoding="utf-8")
        git(self.repo, "commit", "-q", "-am", "ben")
        git(self.repo, "checkout", "-q", "main")
        path.write_text(task(owner="ana", updated="2026-11-22"), encoding="utf-8")
        git(self.repo, "commit", "-q", "-am", "ana")
        done = git(self.repo, "merge", "-q", "--no-edit", "other")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertIn("owner: ben", path.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
