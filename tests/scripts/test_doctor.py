"""Tests for skills/neuroflow-core/scripts/doctor.py (stdlib unittest, no network)."""

import importlib.util
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("doctor", ROOT / "skills" / "neuroflow-core" / "scripts" / "doctor.py")
doctor = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(doctor)


def report(project: Path, home: Path | None = None) -> tuple[int, dict]:
    """The doctor's JSON report by check id; `home` stands in for the home directory (default: an empty one)."""
    out = io.StringIO()
    with redirect_stdout(out):
        code = doctor.main(["--project", str(project), "--json", "--home", str(home or project / "no-home")])
    return code, {item["id"]: item for item in json.loads(out.getvalue())["checks"]}


def flowie_checks(home: Path | None) -> dict:
    checks: list = []
    doctor.check_flowie(checks, home)
    return {item["id"]: item for item in checks}


class DoctorTest(unittest.TestCase):
    def test_legacy_config_and_missing_gitignore_warn(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)
            (project / ".neuroflow").mkdir()
            (project / ".neuroflow" / "project_config.md").write_text("# Project config\nactive_phase: data\n", encoding="utf-8")
            code, checks = report(project)
            self.assertEqual(code, 1)
            self.assertEqual(checks["config"]["status"], "warn")
            self.assertIn("/neuroflow:migrate", checks["config"]["message"])
            self.assertEqual(checks["gitignore"]["status"], "warn")

    def test_current_contract_is_ok(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)
            (project / ".neuroflow").mkdir()
            (project / ".neuroflow" / "project_config.md").write_text("---\nnf_schema: 1\nactive_phase: data\n---\n", encoding="utf-8")
            (project / ".gitignore").write_text("\n".join(doctor.LOCAL_ONLY) + "\n", encoding="utf-8")
            (project / ".gitattributes").write_text("".join(f"{p} merge=union\n" for p in doctor.UNION_FILES), encoding="utf-8")
            _, checks = report(project)
            self.assertEqual(checks["config"]["status"], "ok")
            self.assertEqual(checks["gitignore"]["status"], "ok")
            self.assertEqual(checks["gitattributes"]["status"], "ok")

    def test_an_ignored_project_memory_covers_the_local_only_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)
            (project / ".neuroflow").mkdir()
            (project / ".neuroflow" / "project_config.md").write_text("---\nnf_schema: 1\nactive_phase: data\n---\n", encoding="utf-8")
            (project / ".gitignore").write_text("# memory stays local\n.neuroflow/\n", encoding="utf-8")
            _, checks = report(project)
            self.assertEqual(checks["gitignore"]["status"], "ok")
            (project / ".gitignore").write_text("# .neuroflow/\n.neuroflow/sessions/x\n", encoding="utf-8")
            _, checks = report(project)
            self.assertEqual(checks["gitignore"]["status"], "warn", "a comment or a longer path covers nothing")
            (project / ".gitignore").write_text(".neuroflow/*\n!.neuroflow/sessions/\n", encoding="utf-8")
            _, checks = report(project)
            self.assertEqual(checks["gitignore"]["status"], "warn", "a negation brings a local-only folder back")

    def test_a_project_behind_the_installed_neuroflow_is_named(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)
            (project / ".neuroflow").mkdir()
            config = project / ".neuroflow" / "project_config.md"
            config.write_text("---\nnf_schema: 1\nactive_phase: data\nplugin_version: 0.0.1\n---\n", encoding="utf-8")
            _, checks = report(project)
            self.assertEqual(checks["version"]["status"], "warn")
            self.assertIn("this project is on 0.0.1", checks["version"]["message"])
            self.assertIn("/neuroflow:migrate", checks["version"]["message"])
            config.write_text("---\nnf_schema: 1\nactive_phase: data\nplugin_version: 999.0.0\n---\n", encoding="utf-8")
            _, checks = report(project)
            self.assertNotIn("version", checks, "a newer recorded version is a teammate's newer neuroflow, not an update")

    @unittest.skipUnless(shutil.which("git"), "needs git")
    def test_git_decides_what_the_gitignore_covers(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)
            subprocess.run(["git", "init", "-q", str(project)], check=True)
            (project / ".neuroflow").mkdir()
            (project / ".neuroflow" / "project_config.md").write_text("---\nnf_schema: 1\nactive_phase: data\n---\n", encoding="utf-8")
            anchored = "".join(f"/{line}\n" for line in doctor.LOCAL_ONLY)
            globbed = ".neuroflow/sessions/*\n.neuroflow/review/**\n.neuroflow/integrations.json\n.neuroflow/flowie/\n.neuroflow/paper/xray-*\n.neuroflow/wiki/.pending/\n"
            for gitignore, expected in ((anchored, "ok"), (globbed, "ok"), (".neuroflow/*\n!.neuroflow/sessions/\n", "warn")):
                (project / ".gitignore").write_text(gitignore, encoding="utf-8")
                _, checks = report(project)
                self.assertEqual((gitignore, checks["gitignore"]["status"]), (gitignore, expected))
            self.assertIn(".neuroflow/sessions/", checks["gitignore"]["message"])

    def test_synced_folder_warns(self):
        checks: list = []
        doctor.check_location(checks, Path("C:/Users/me/OneDrive/projects/study"))
        self.assertEqual(checks[0]["status"], "warn")
        checks = []
        doctor.check_location(checks, Path("//server/share/study"))
        self.assertEqual(checks[0]["status"], "warn")

    def test_version_parse(self):
        self.assertEqual(doctor.parse_version("2.1.292 (Claude Code)"), (2, 1, 292))
        self.assertIsNone(doctor.parse_version("unknown"))

    def test_bad_project_is_usage_error(self):
        self.assertEqual(doctor.main(["--project", "/definitely/not/here/xyz"]), 2)

    def test_text_output_survives_a_legacy_code_page(self):
        # A Windows pipe defaults to the ANSI code page, which has no check mark and no CJK.
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "日本"
            (project / ".neuroflow").mkdir(parents=True)
            env = dict(os.environ, PYTHONIOENCODING="cp1250")
            proc = subprocess.run(
                [sys.executable, str(ROOT / "skills" / "neuroflow-core" / "scripts" / "doctor.py"),
                 "--project", str(project), "--home", str(Path(tmp) / "no-home")],
                capture_output=True, env=env, timeout=120)
            self.assertIn(proc.returncode, (0, 1), proc.stderr.decode("utf-8", "replace"))
            self.assertIn("✔", proc.stdout.decode("utf-8"))


class FlowieTest(unittest.TestCase):
    """G119: the person's flowie — unpushed commits and logged auto-sync failures."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.base = Path(self._tmp.name)
        self.home = self.base / "home"
        self.flowie = self.home / ".neuroflow" / "flowie"
        self.log = self.home / ".neuroflow" / "flowie-sync.log"

    def tearDown(self):
        self._tmp.cleanup()

    def test_absent_flowie_says_nothing(self):
        self.assertEqual(flowie_checks(self.home), {})
        self.assertEqual(flowie_checks(None), {})
        self.home.mkdir()  # a home with no ~/.neuroflow/ at all
        self.assertEqual(flowie_checks(self.home), {})
        project = self.base / "project"
        project.mkdir()
        _, checks = report(project, self.home)
        self.assertFalse([cid for cid in checks if cid.startswith("flowie")])

    def test_logged_failures_are_counted_from_the_first_timestamp(self):
        self.flowie.mkdir(parents=True)
        self.log.write_text("2026-10-01T08:00:00Z push failed: tasks/inbox/review-figure-2.md\n\n"
                            "2026-10-02T09:30:00.000Z git pull failed: (command start)\n", encoding="utf-8")
        found = flowie_checks(self.home)
        self.assertEqual(set(found), {"flowie-sync-log"})  # not a git repository: no unpushed count
        self.assertEqual(found["flowie-sync-log"]["status"], "warn")
        self.assertIn("2 flowie auto-sync failure(s) since 2026-10-01T08:00:00Z", found["flowie-sync-log"]["message"])
        self.assertIn("/neuroflow:flowie --sync", found["flowie-sync-log"]["message"])
        project = self.base / "project"
        project.mkdir()
        code, checks = report(project, self.home)
        self.assertEqual(code, 1)
        self.assertEqual(checks["flowie-sync-log"]["status"], "warn")

    def test_empty_log_says_nothing(self):
        self.flowie.mkdir(parents=True)
        self.log.write_text("\n", encoding="utf-8")
        self.assertEqual(flowie_checks(self.home), {})

    def test_the_mods_synced_lines_are_no_failure(self):
        self.flowie.mkdir(parents=True)
        self.log.write_text("2026-10-07T07:30:00Z synced: wellbeing/2026-10-07.json wellbeing/.flow (mod)\n", encoding="utf-8")
        self.assertEqual(flowie_checks(self.home), {})
        with self.log.open("a", encoding="utf-8") as log:
            log.write("2026-10-08T07:30:00Z push failed: ideas-inbox.md (mod) — fatal: could not resolve host\n")
            log.write("2026-10-08T08:00:00Z synced: ideas-inbox.md (mod)\n")
        found = flowie_checks(self.home)
        self.assertIn("1 flowie auto-sync failure(s) since 2026-10-08T07:30:00Z", found["flowie-sync-log"]["message"])


class GliaTest(unittest.TestCase):
    """glia: installed and running, its login, its last error — nothing at all where glia is not used."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.base = Path(self._tmp.name)
        self.home = self.base / "home"
        self.gdir = self.home / ".neuroflow" / "glia"
        self.project = self.base / "project"
        (self.project / ".neuroflow").mkdir(parents=True)
        self.now = 1_800_000_000.0

    def tearDown(self):
        self._tmp.cleanup()

    def found(self) -> dict:
        checks: list = []
        doctor.check_glia(checks, self.home, self.project, self.now)
        return {item["id"]: item for item in checks}

    def put(self, path: Path, data) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data), encoding="utf-8")

    def test_no_glia_says_nothing(self):
        self.assertEqual(self.found(), {})
        doctor.check_glia([], None, self.project, self.now)

    def test_rules_without_the_service(self):
        self.put(self.project / ".neuroflow" / "glia" / "rules.json", {"rules": []})
        item = self.found()["glia"]
        self.assertEqual(item["status"], "warn")
        self.assertIn("/neuroflow:glia --install", item["message"])

    def test_installed_running_or_not(self):
        self.put(self.gdir / "service.json", {"kind": "systemd"})
        self.put(self.gdir / "heartbeat.json", {"ts": self.now - 30, "interval": 60})
        self.assertEqual(self.found()["glia"]["status"], "ok")
        self.put(self.gdir / "heartbeat.json", {"ts": self.now - 3600, "interval": 60})
        item = self.found()["glia"]
        self.assertEqual(item["status"], "warn")
        self.assertIn("not running", item["message"])

    def test_login_and_last_error(self):
        self.put(self.gdir / "service.json", {"kind": "schtasks"})
        self.put(self.gdir / "machine.json", {"auth": {"checked_at": "2027-01-15T08:00:00Z", "logged_in": True,
                                                       "expires_at": "2027-01-18T08:00:00Z", "expiring": True},
                                              "last_error": {"at": "2027-01-14T10:00:00Z", "message": "old"}})
        self.put(self.project / ".neuroflow" / "glia" / "local" / "status.json",
                 {"last_error": {"at": "2027-01-15T09:00:00Z", "rule": "intake-qc", "message": "ValueError: no channels"}})
        found = self.found()
        self.assertEqual(found["glia-login"]["status"], "warn")
        self.assertIn("expires 2027-01-18", found["glia-login"]["message"])
        self.assertIn("rule intake-qc", found["glia-error"]["message"])
        self.assertIn("no channels", found["glia-error"]["message"])
        self.put(self.gdir / "machine.json", {"auth": {"checked_at": "2027-01-15T08:00:00Z", "logged_in": False}})
        self.assertEqual(self.found()["glia-login"]["status"], "warn")
        self.put(self.gdir / "machine.json", {"auth": {"checked_at": "2027-01-15T08:00:00Z", "logged_in": True, "expires_at": "2027-06-01T00:00:00Z"}})
        self.assertEqual(self.found()["glia-login"]["status"], "ok")

@unittest.skipUnless(shutil.which("git"), "needs git")
class FlowieGitTest(unittest.TestCase):
    """The unpushed count needs a git repository with an upstream; a local bare remote keeps it offline."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.base = Path(self._tmp.name)
        gitconfig = self.base / "gitconfig"
        gitconfig.write_text("", encoding="utf-8")
        self.env = mock.patch.dict(os.environ, {
            "GIT_CONFIG_GLOBAL": str(gitconfig), "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CEILING_DIRECTORIES": str(self.base),
            "GIT_AUTHOR_NAME": "T", "GIT_AUTHOR_EMAIL": "t@example.org",
            "GIT_COMMITTER_NAME": "T", "GIT_COMMITTER_EMAIL": "t@example.org"})
        self.env.start()
        self.home = self.base / "home"
        self.flowie = self.home / ".neuroflow" / "flowie"
        self.flowie.mkdir(parents=True)
        self.git(self.flowie, "init", "-q", "-b", "main")
        self.commit("profile.md")

    def tearDown(self):
        self.env.stop()
        self._tmp.cleanup()

    def git(self, cwd: Path, *args: str) -> None:
        subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)

    def commit(self, name: str) -> None:
        (self.flowie / name).write_text(f"# {name}\n", encoding="utf-8")
        self.git(self.flowie, "add", "--", name)
        self.git(self.flowie, "commit", "-q", "-m", name, "--", name)

    def test_no_upstream_says_nothing(self):
        self.assertEqual(flowie_checks(self.home), {})

    def test_unpushed_commits_are_counted(self):
        remote = self.base / "remote.git"
        self.git(self.base, "init", "-q", "--bare", "-b", "main", str(remote))
        self.git(self.flowie, "remote", "add", "origin", str(remote))
        self.git(self.flowie, "push", "-q", "-u", "origin", "main")
        self.assertEqual(flowie_checks(self.home)["flowie-unpushed"]["status"], "ok")
        self.commit("ideas.md")
        self.commit("tasks.md")
        found = flowie_checks(self.home)["flowie-unpushed"]
        self.assertEqual(found["status"], "warn")
        self.assertIn("2 flowie commit(s) not pushed", found["message"])
        self.assertIn("/neuroflow:flowie --sync", found["message"])

    def test_uncommitted_changes_are_counted_with_up_to_three_paths(self):
        self.assertNotIn("flowie-uncommitted", flowie_checks(self.home), "a clean flowie says nothing")
        (self.flowie / "integrations.json").write_text('{"token": "x"}\n', encoding="utf-8")
        self.assertNotIn("flowie-uncommitted", flowie_checks(self.home), "integrations.json is never committed")

        (self.flowie / "profile.md").write_text("# profile.md\n\nA private line.\n", encoding="utf-8")
        found = flowie_checks(self.home)["flowie-uncommitted"]
        self.assertEqual(found["status"], "warn")
        self.assertEqual(found["message"], "1 uncommitted change(s) in your flowie (profile.md) — run /neuroflow:flowie --sync")

        (self.flowie / "wellbeing").mkdir()
        (self.flowie / "wellbeing" / "2026-10-08.json").write_text('{"mood": 2}\n', encoding="utf-8")
        (self.flowie / "tasks" / "inbox").mkdir(parents=True)
        for name in ("a.md", "b.md"):
            (self.flowie / "tasks" / "inbox" / name).write_text("---\ntitle: Secret plan\n---\n", encoding="utf-8")
        found = flowie_checks(self.home)["flowie-uncommitted"]
        self.assertEqual(found["message"], "4 uncommitted change(s) in your flowie (profile.md, tasks/inbox/a.md, "
                                           "tasks/inbox/b.md and 1 more) — run /neuroflow:flowie --sync")
        for content in ("private line", "mood", "Secret plan", "token"):
            self.assertNotIn(content, found["message"], "paths only, never file contents")
        project = self.base / "project"
        project.mkdir()
        code, checks = report(project, self.home)
        self.assertEqual((code, checks["flowie-uncommitted"]["status"]), (1, "warn"))



class RecallIndexTest(unittest.TestCase):
    """The recall index check is information only and never builds or changes the index."""

    def recall_check(self, home: Path) -> dict:
        checks: list = []
        doctor.check_recall(checks, home)
        return {item["id"]: item for item in checks}["recall"]

    def test_not_built_yet(self):
        with tempfile.TemporaryDirectory() as tmp:
            item = self.recall_check(Path(tmp))
            self.assertEqual(item["status"], "info")
            self.assertIn("not built yet", item["message"])
            self.assertFalse((Path(tmp) / ".neuroflow" / "index").exists())

    def test_built_index_is_reported_with_size_and_update(self):
        recall = doctor._load_recall()
        if not recall.fts5_available():
            self.skipTest("this Python's SQLite has no FTS5")
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / ".neuroflow" / "flowie").mkdir(parents=True)
            (home / ".neuroflow" / "flowie" / "ideas.md").write_text("# Ideas\n\nTheta bursts.\n", encoding="utf-8")
            with redirect_stdout(io.StringIO()):
                self.assertEqual(recall.main(["build", "--home", str(home), "--project", str(home)]), 0)
            item = self.recall_check(home)
            self.assertEqual(item["status"], "ok")
            self.assertRegex(item["message"], r"recall index: 1 chunks, [0-9.]+ MB, updated \d{4}-\d{2}-\d{2}T")

    def test_missing_fts5_is_named(self):
        with tempfile.TemporaryDirectory() as tmp:
            recall = doctor._load_recall()
            with mock.patch.object(doctor, "_load_recall", return_value=recall), mock.patch.object(recall, "fts5_available", return_value=False):
                item = self.recall_check(Path(tmp))
            self.assertEqual(item["status"], "info")
            self.assertIn("no FTS5", item["message"])


if __name__ == "__main__":
    unittest.main()


class LiveTest(unittest.TestCase):
    """neuroflow live is optional: one information line, never a warning."""

    def test_live_is_one_information_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            checks: list[dict] = []
            doctor.check_live(checks, Path(tmp))
            self.assertEqual([c["id"] for c in checks], ["live"])
            self.assertIn(checks[0]["status"], ("info", "ok"))
            if checks[0]["status"] == "info":
                self.assertIn("/neuroflow:setup offers it", checks[0]["message"])
