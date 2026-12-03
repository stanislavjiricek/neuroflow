"""Tests for skills/phase-flowie/scripts/flowie_autosync.py (the flowie auto-sync hook's script).

The end-to-end runs (a temporary home, a flowie clone and its bare remote, through the hook command in hooks.json)
are in tests/automation/test_hooks_json.py; these cover which Bash commands name the flowie, which file a Write
names, and the exit codes.
"""
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[2] / "skills" / "phase-flowie" / "scripts" / "flowie_autosync.py"
spec = importlib.util.spec_from_file_location("flowie_autosync", SCRIPT)
fa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fa)


def run(stdin: str, *args: str) -> tuple[int, str, str]:
    out, err = io.StringIO(), io.StringIO()
    fake = mock.Mock()
    fake.buffer.read.return_value = stdin.encode("utf-8")
    with mock.patch.object(sys, "stdin", fake), redirect_stdout(out), redirect_stderr(err):
        code = fa.main(list(args))
    return code, out.getvalue(), err.getvalue()


class MentionTests(unittest.TestCase):
    def test_commands_that_name_the_flowie(self) -> None:
        for command in (
            "python close.py ~/.neuroflow/flowie/meetings/2026-12-01-standup.md",
            'cd "$HOME/.neuroflow/flowie" && git status',
            "git -C ~/.neuroflow/flowie log -1",
            r"Get-Content C:\Users\someone\.neuroflow\flowie\profile.md",
            "cd ~/.neuroflow && sed -i 's/a/b/' flowie/tasks/active/x.md",
        ):
            self.assertTrue(fa.MENTION.search(command.replace("\\", "/")), command)

    def test_commands_that_do_not(self) -> None:
        for command in (
            "ls -la",
            "python skills/phase-flowie/scripts/local_paths.py --help",
            "tail -n 5 ~/.neuroflow/flowie-sync.log",
            "echo 'run /neuroflow:flowie --sync'",
            "cat .neuroflow/flowie.bak",
        ):
            self.assertIsNone(fa.MENTION.search(command), command)

    def test_an_absolute_flowie_is_used_and_a_home_mention_means_the_home_flowie(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            elsewhere = base / "elsewhere" / ".neuroflow" / "flowie"
            home = base / "home"
            (elsewhere / ".git").mkdir(parents=True)
            (home / ".neuroflow" / "flowie" / ".git").mkdir(parents=True)
            self.assertEqual(fa.flowies_named(f"cat '{elsewhere / 'profile.md'}'", home), [elsewhere])
            self.assertEqual(fa.flowies_named("cat ~/.neuroflow/flowie/profile.md", home), [home / ".neuroflow" / "flowie"])
            both = fa.flowies_named(f"cp '{elsewhere / 'a.md'}' ~/.neuroflow/flowie/a.md", home)
            self.assertEqual(both, [elsewhere, home / ".neuroflow" / "flowie"])
            # no git repository there: nothing to sync
            self.assertEqual(fa.flowies_named("cat ~/.neuroflow/flowie/x.md", base / "nobody"), [])
            self.assertEqual(fa.flowies_named("ls", home), [])

    def test_a_written_file_names_its_flowie_and_its_path_in_it(self) -> None:
        flowie, rel = fa.flowie_of_file("/home/someone/.neuroflow/flowie/tasks/active/x.md")
        self.assertEqual((flowie.as_posix(), rel), ("/home/someone/.neuroflow/flowie", "tasks/active/x.md"))
        self.assertEqual(fa.flowie_of_file(r"C:\Users\someone\.neuroflow\flowie\profile.md")[1], "profile.md")
        self.assertIsNone(fa.flowie_of_file("/home/someone/project/.neuroflow/flow.md"))
        self.assertIsNone(fa.flowie_of_file("/home/someone/.neuroflow/flowie/"))

    def test_never_synced_names(self) -> None:
        for rel in ("integrations.json", "app/integrations.json", ".git/config"):
            self.assertTrue(fa.skipped_name(rel), rel)
        self.assertFalse(fa.skipped_name("profile.md"))


class CliTests(unittest.TestCase):
    def test_unreadable_event_is_exit_2(self) -> None:
        self.assertEqual(run("not json")[0], 2)
        self.assertEqual(run("[1, 2]")[0], 2)

    def test_an_event_that_names_no_flowie_does_nothing(self) -> None:
        code, out, _ = run(json.dumps({"tool_name": "Bash", "tool_input": {"command": "ls"}}), "--json")
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out), {"mode": "bash", "flowies": [], "committed": [], "logged": []})
        code, out, _ = run(json.dumps({"tool_name": "Write", "tool_input": {"file_path": "/tmp/notes.md"}}), "--json")
        self.assertEqual((code, json.loads(out)["mode"]), (0, "none"))

    def test_help(self) -> None:
        result = subprocess.run([sys.executable, str(SCRIPT), "--help"], capture_output=True, text=True,
                                env=dict(os.environ, PYTHONIOENCODING="utf-8"), encoding="utf-8")
        self.assertEqual(result.returncode, 0)
        self.assertIn("--json", result.stdout)


if __name__ == "__main__":
    unittest.main()
