"""Smoke test for hooks/hooks.json: feed simulated PostToolUse events into the real command hooks.

Hooks end in `; true`, so a broken hook fails invisibly (the ruff and flowie hooks were dead for
many releases before 0.2.21). This runs each command with sample stdin JSON and checks the
outcome: ruff is called on .py files only, and an edit inside ~/.neuroflow/flowie/ — by Write or
Edit, or by a Bash command that names the flowie — is committed and pushed without
integrations.json, while a Bash command that does not name it runs no git at all. A fake `ruff`,
a throwaway home and flowie repo with a bare remote keep it offline and away from the real
~/.neuroflow.
"""

from __future__ import annotations

import json
import os
import shutil
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SH = shutil.which("sh") or shutil.which("bash")


def hook_commands() -> list[str]:
    data = json.loads((REPO / "hooks" / "hooks.json").read_text(encoding="utf-8"))
    return [h["command"] for group in data.get("hooks", {}).get("PostToolUse", [])
            for h in group.get("hooks", []) if h.get("type") == "command"]


def pick(fragment: str) -> str:
    matches = [c for c in hook_commands() if fragment in c]
    if len(matches) != 1:
        raise AssertionError(f"expected one PostToolUse command hook containing {fragment!r}, found {len(matches)}")
    return matches[0]


@unittest.skipUnless(SH and shutil.which("git"), "needs a POSIX shell and git")
class HookSmokeTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        self.ruff_log = self.tmp / "ruff.log"
        fake = self.bin / "ruff"
        fake.write_text('#!/bin/sh\nprintf "%s\\n" "$@" >> "$RUFF_LOG"\n', encoding="utf-8", newline="\n")
        fake.chmod(fake.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        # Claude Code sets CLAUDE_PLUGIN_ROOT for every plugin hook; the flowie hook runs the plugin's script from it.
        self.env = dict(os.environ, RUFF_LOG=str(self.ruff_log), CLAUDE_PLUGIN_ROOT=str(REPO),
                        PATH=str(self.bin) + os.pathsep + os.environ.get("PATH", ""),
                        GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.com",
                        GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.com")

    def tearDown(self):
        self._tmp.cleanup()

    def run_hook(self, command: str, file_path: Path | None):
        payload = {"hook_event_name": "PostToolUse", "tool_name": "Write", "tool_response": {"type": "update"},
                   "tool_input": {"file_path": str(file_path)} if file_path else {}}
        return subprocess.run([SH, "-c", command], input=json.dumps(payload), capture_output=True, text=True,
                              env=self.env, timeout=120)

    def run_bash_hook(self, command: str, bash: str, **env: str):
        payload = {"hook_event_name": "PostToolUse", "tool_name": "Bash", "tool_input": {"command": bash},
                   "tool_response": {"stdout": "", "stderr": "", "interrupted": False}}
        return subprocess.run([SH, "-c", command], input=json.dumps(payload), capture_output=True, text=True,
                              env={**self.env, **env}, timeout=120)

    def git(self, cwd: Path, *args: str) -> str:
        return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True,
                              env=self.env).stdout.strip()

    def fake_home(self) -> tuple[Path, Path, Path]:
        """A throwaway home with a flowie clone of a bare remote: (home, flowie, remote). HOME and USERPROFILE point
        there, so a hook that reads ~/.neuroflow never reaches the real one."""
        home = self.tmp / "home"
        flowie = home / ".neuroflow" / "flowie"
        remote = self.tmp / "remote.git"
        self.git(self.tmp, "init", "-q", "--bare", "-b", "main", str(remote))
        flowie.mkdir(parents=True)
        self.git(flowie, "init", "-q", "-b", "main")
        (flowie / ".gitignore").write_text("integrations.json\n", encoding="utf-8")
        (flowie / "profile.md").write_text("# profile\n", encoding="utf-8")
        (flowie / "meetings").mkdir()
        (flowie / "meetings" / "2026-12-01-standup.md").write_text("---\ntitle: Standup\n---\n\n## Notes\n", encoding="utf-8")
        (flowie / "notes").mkdir()
        (flowie / "notes" / "old.md").write_text("an old note\n", encoding="utf-8")
        self.git(flowie, "add", "-A")
        self.git(flowie, "commit", "-q", "-m", "init")
        self.git(flowie, "remote", "add", "origin", str(remote))
        self.git(flowie, "push", "-q", "-u", "origin", "main")
        self.env.update(HOME=str(home), USERPROFILE=str(home))
        return home, flowie, remote

    def test_ruff_hook_formats_python_files_only(self):
        command = pick("ruff format")
        script = self.tmp / "analysis.py"
        script.write_text("x=1\n", encoding="utf-8")
        notes = self.tmp / "notes.md"
        notes.write_text("# notes\n", encoding="utf-8")
        for target in (notes, None):
            self.assertEqual(self.run_hook(command, target).returncode, 0)
        self.assertFalse(self.ruff_log.exists(), "ruff ran on a non-Python file")
        result = self.run_hook(command, script)
        self.assertEqual(result.returncode, 0)
        if not self.ruff_log.exists():
            self.skipTest("this shell could not run the fake ruff executable")
        logged = self.ruff_log.read_text(encoding="utf-8").split()
        self.assertEqual(logged[0], "format")
        self.assertEqual(logged[1].replace("\\", "/"), str(script).replace("\\", "/"))

    def test_flowie_hook_commits_and_pushes_without_credentials(self):
        command = pick("flowie_autosync")
        remote = self.tmp / "remote.git"
        flowie = self.tmp / "home" / ".neuroflow" / "flowie"
        self.git(self.tmp, "init", "-q", "--bare", "-b", "main", str(remote))
        flowie.mkdir(parents=True)
        self.git(flowie, "init", "-q", "-b", "main")
        (flowie / "profile.md").write_text("# profile\n", encoding="utf-8")
        self.git(flowie, "add", "-A")
        self.git(flowie, "commit", "-q", "-m", "init")
        self.git(flowie, "remote", "add", "origin", str(remote))
        self.git(flowie, "push", "-q", "-u", "origin", "main")

        (flowie / "profile.md").write_text("# profile\n\nNew line.\n", encoding="utf-8")
        (flowie / "integrations.json").write_text('{"api_key": "not-for-git"}\n', encoding="utf-8")
        result = self.run_hook(command, flowie / "profile.md")
        self.assertEqual(result.returncode, 0)

        remote_files = self.git(remote, "ls-tree", "-r", "--name-only", "main").split()
        self.assertIn("profile.md", remote_files)
        self.assertNotIn("integrations.json", remote_files)
        self.assertIn("New line.", self.git(remote, "show", "main:profile.md"))

    def test_flowie_hook_keeps_a_machine_local_path_off_the_remote(self):
        command = pick("flowie_autosync")
        remote = self.tmp / "remote.git"
        home = self.tmp / "home" / ".neuroflow"
        flowie = home / "flowie"
        self.git(self.tmp, "init", "-q", "--bare", "-b", "main", str(remote))
        flowie.mkdir(parents=True)
        self.git(flowie, "init", "-q", "-b", "main")
        (flowie / "profile.md").write_text("# profile\n", encoding="utf-8")
        (flowie / "projects").mkdir()
        project = flowie / "projects" / "Oddball.md"
        project.write_text("# Oddball\n", encoding="utf-8")  # tracked: a held-back edit leaves it modified
        self.git(flowie, "add", "-A")
        self.git(flowie, "commit", "-q", "-m", "init")
        self.git(flowie, "remote", "add", "origin", str(remote))
        self.git(flowie, "push", "-q", "-u", "origin", "main")
        project.write_text("# Oddball\n\n| server-a | /scratch/alice/oddball |\n", encoding="utf-8")
        result = self.run_hook(command, project)
        self.assertEqual(result.returncode, 0)
        self.assertNotIn("/scratch/", self.git(remote, "show", "main:projects/Oddball.md"))
        self.assertIn("skipped (machine-local path; /flowie --sync): projects/Oddball.md",
                      (home / "flowie-sync.log").read_text(encoding="utf-8"))
        # The held file never blocks the next sync: an edit elsewhere is still pulled and pushed (--autostash).
        (flowie / "profile.md").write_text("# profile\n\nLater line.\n", encoding="utf-8")
        self.run_hook(command, flowie / "profile.md")
        self.assertIn("Later line.", self.git(remote, "show", "main:profile.md"))
        self.assertNotIn("pull failed", (home / "flowie-sync.log").read_text(encoding="utf-8"))
        # The same file without the path syncs as usual.
        project.write_text("# Oddball\n\nLives in example-lab/oddball.\n", encoding="utf-8")
        self.run_hook(command, project)
        self.assertIn("Lives in example-lab/oddball.", self.git(remote, "show", "main:projects/Oddball.md"))

    def test_flowie_hook_adds_nothing_while_a_conflict_is_unresolved(self):
        command = pick("flowie_autosync")
        remote = self.tmp / "remote.git"
        home = self.tmp / "home" / ".neuroflow"
        flowie = home / "flowie"
        other = self.tmp / "other"
        self.git(self.tmp, "init", "-q", "--bare", "-b", "main", str(remote))
        flowie.mkdir(parents=True)
        self.git(flowie, "init", "-q", "-b", "main")
        (flowie / "notes.md").write_text("one\n", encoding="utf-8")
        (flowie / "profile.md").write_text("# profile\n", encoding="utf-8")
        self.git(flowie, "add", "-A")
        self.git(flowie, "commit", "-q", "-m", "init")
        self.git(flowie, "remote", "add", "origin", str(remote))
        self.git(flowie, "push", "-q", "-u", "origin", "main")
        # Another machine changes notes.md; this one has its own uncommitted change to it.
        self.git(self.tmp, "clone", "-q", str(remote), str(other))
        (other / "notes.md").write_text("two (other machine)\n", encoding="utf-8")
        self.git(other, "commit", "-q", "-am", "elsewhere")
        self.git(other, "push", "-q")
        (flowie / "notes.md").write_text("two (this machine)\n", encoding="utf-8")
        # The hook's own pull (after it commits profile.md) carries notes.md along and cannot put it back: it says so.
        (flowie / "profile.md").write_text("# profile\n\nFirst line.\n", encoding="utf-8")
        self.assertEqual(self.run_hook(command, flowie / "profile.md").returncode, 0)
        self.assertIn("notes.md", self.git(flowie, "diff", "--name-only", "--diff-filter=U"))
        self.assertIn("autostash conflict in notes.md (/flowie --sync): profile.md",
                      (home / "flowie-sync.log").read_text(encoding="utf-8"))
        # Now a write elsewhere in the flowie: nothing is added, committed or pushed, and the log says why.
        (flowie / "profile.md").write_text("# profile\n\nNew line.\n", encoding="utf-8")
        before = self.git(remote, "rev-parse", "main")
        self.assertEqual(self.run_hook(command, flowie / "profile.md").returncode, 0)
        self.assertEqual(self.git(remote, "rev-parse", "main"), before)
        self.assertIn("skipped (unresolved conflict; /flowie --sync): profile.md",
                      (home / "flowie-sync.log").read_text(encoding="utf-8"))
        self.assertNotIn("<<<<<<<", self.git(remote, "show", "main:notes.md"))

    def test_hooks_ignore_unrelated_paths_and_bad_input(self):
        command = pick("flowie_autosync")
        self.assertEqual(self.run_hook(command, self.tmp / "project" / "x.md").returncode, 0)
        broken = subprocess.run([SH, "-c", command], input="not json", capture_output=True, text=True,
                                env=self.env, timeout=60)
        self.assertEqual(broken.returncode, 0)

    # ── a Bash command that edits the flowie (#284) ──

    def test_flowie_hook_commits_and_pushes_a_bash_edit(self):
        command = pick("flowie_autosync")
        home, flowie, remote = self.fake_home()
        (flowie / ".gitignore").write_text("*.tmp\n", encoding="utf-8")
        self.git(flowie, "add", "--", ".gitignore")
        self.git(flowie, "commit", "-q", "-m", "ignore scratch files")
        # What a Bash one-off did: close a meeting, add a note, delete an old one. integrations.json (never synced)
        # and a gitignored file are lying around.
        meeting = flowie / "meetings" / "2026-12-01-standup.md"
        meeting.write_text("---\ntitle: Standup\nclosed: 2026-12-01\n---\n\n## Notes\n\nDecided: weekly.\n", encoding="utf-8")
        (flowie / "notes" / "new idea.md").write_text("a new note\n", encoding="utf-8")
        (flowie / "notes" / "old.md").unlink()
        (flowie / "integrations.json").write_text('{"api_key": "not-for-git"}\n', encoding="utf-8")
        (flowie / "scratch.tmp").write_text("scratch\n", encoding="utf-8")
        bash = "python -c \"import pathlib; p = pathlib.Path.home() / '.neuroflow/flowie/meetings/2026-12-01-standup.md'\""
        self.assertEqual(self.run_bash_hook(command, bash).returncode, 0)

        remote_files = self.git(remote, "ls-tree", "-r", "--name-only", "main").splitlines()
        self.assertIn("notes/new idea.md", remote_files)
        self.assertNotIn("notes/old.md", remote_files)
        self.assertNotIn("integrations.json", remote_files)
        self.assertNotIn("scratch.tmp", remote_files)
        self.assertIn("closed: 2026-12-01", self.git(remote, "show", "main:meetings/2026-12-01-standup.md"))
        self.assertIn("sync: auto", self.git(remote, "log", "-1", "--format=%s", "main"))
        self.assertEqual(self.git(flowie, "status", "--porcelain"), "?? integrations.json")
        self.assertFalse((home / ".neuroflow" / "flowie-sync.log").exists())

    def test_flowie_hook_follows_an_absolute_flowie_path_in_a_bash_command(self):
        command = pick("flowie_autosync")
        _, flowie, remote = self.fake_home()
        self.env.update(HOME=str(self.tmp / "elsewhere"), USERPROFILE=str(self.tmp / "elsewhere"))
        (flowie / "profile.md").write_text("# profile\n\nWritten by Bash.\n", encoding="utf-8")
        bash = f"Set-Content -Path '{flowie / 'profile.md'}' -Value x"  # a Windows path keeps its backslashes
        self.assertEqual(self.run_bash_hook(command, bash).returncode, 0)
        self.assertIn("Written by Bash.", self.git(remote, "show", "main:profile.md"))

    def test_flowie_hook_holds_a_machine_local_path_from_bash_and_logs_it_once(self):
        command = pick("flowie_autosync")
        home, flowie, remote = self.fake_home()
        (flowie / "projects").mkdir()
        (flowie / "projects" / "Oddball.md").write_text("# Oddball\n\n| server-a | /scratch/alice/oddball |\n", encoding="utf-8")
        (flowie / "profile.md").write_text("# profile\n\nSynced.\n", encoding="utf-8")
        for _ in range(2):
            self.assertEqual(self.run_bash_hook(command, "cat ~/.neuroflow/flowie/profile.md").returncode, 0)
        self.assertIn("Synced.", self.git(remote, "show", "main:profile.md"))
        self.assertNotIn("projects/Oddball.md", self.git(remote, "ls-tree", "-r", "--name-only", "main"))
        log = (home / ".neuroflow" / "flowie-sync.log").read_text(encoding="utf-8")
        self.assertEqual(log.count("skipped (machine-local path; /flowie --sync): projects/Oddball.md"), 1)

    def test_flowie_hook_waits_while_a_bash_command_leaves_a_conflict(self):
        command = pick("flowie_autosync")
        home, flowie, remote = self.fake_home()
        other = self.tmp / "other"
        self.git(self.tmp, "clone", "-q", str(remote), str(other))
        (other / "profile.md").write_text("# profile\n\nother machine\n", encoding="utf-8")
        self.git(other, "commit", "-q", "-am", "elsewhere")
        self.git(other, "push", "-q")
        (flowie / "profile.md").write_text("# profile\n\nthis machine\n", encoding="utf-8")
        self.git(flowie, "commit", "-q", "-am", "here")
        subprocess.run(["git", "-C", str(flowie), "pull", "-q", "--rebase"], capture_output=True, env=self.env)
        self.assertTrue((flowie / ".git" / "rebase-merge").is_dir() or (flowie / ".git" / "rebase-apply").is_dir())
        before = self.git(remote, "rev-parse", "main")
        self.assertEqual(self.run_bash_hook(command, "git -C ~/.neuroflow/flowie status").returncode, 0)
        self.assertEqual(self.git(remote, "rev-parse", "main"), before)
        self.assertTrue((flowie / ".git" / "rebase-merge").is_dir() or (flowie / ".git" / "rebase-apply").is_dir(),
                        "the hook must leave a rebase the person is in the middle of alone")
        self.assertIn("skipped (rebase or merge in progress): changes made through Bash",
                      (home / ".neuroflow" / "flowie-sync.log").read_text(encoding="utf-8"))

    def test_flowie_hook_runs_no_git_for_a_bash_command_that_does_not_name_the_flowie(self):
        command = pick("flowie_autosync")
        home, flowie, remote = self.fake_home()
        (flowie / "profile.md").write_text("# profile\n\nNot synced by an unrelated command.\n", encoding="utf-8")
        before = self.git(remote, "rev-parse", "main")
        trace = self.tmp / "git-trace.log"  # git writes a line here for every run, if any
        for bash in ("ls -la", "python skills/phase-flowie/scripts/local_paths.py --help",
                     "tail -n 5 ~/.neuroflow/flowie-sync.log", "echo 'run /neuroflow:flowie --sync'"):
            self.assertEqual(self.run_bash_hook(command, bash, GIT_TRACE=str(trace)).returncode, 0)
        self.assertFalse(trace.exists(), "a Bash command that does not name the flowie ran git")
        self.assertEqual(self.git(remote, "rev-parse", "main"), before)
        self.assertIn("profile.md", self.git(flowie, "status", "--porcelain"))
        self.assertFalse((home / ".neuroflow" / "flowie-sync.log").exists())


if __name__ == "__main__":
    unittest.main()
