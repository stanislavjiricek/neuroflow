"""Tests for skills/neuroflow-core/scripts/plugin_update.py (stdlib unittest, temp folders, no network, no real CLI).

The network (`fetch_text`), the CLI (`run_cli`) and `shutil.which` are replaced on the loaded module; `fetch_text`
itself is tested with `urllib.request.urlopen` replaced, and `run_cli` with quick real children that are not claude.
"""

import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.parse
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "skills" / "neuroflow-core" / "scripts" / "plugin_update.py"
SPEC = importlib.util.spec_from_file_location("plugin_update", SCRIPT)
pu = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(pu)

CLAUDE = r"C:\Users\Example User\AppData\Roaming\npm\claude.cmd"
RAW = "https://raw.githubusercontent.com/example-org/neuroflow/HEAD/.claude-plugin/plugin.json"
CHECK_KEYS = {"state", "running", "published", "line", "why"}
APPLY_KEYS = {"outcome", "running", "installed", "reload_needed", "plugin", "why"}


def published(version) -> str:
    return json.dumps({"name": "neuroflow", "version": version, "description": "x"})


class Fetch:
    """Stands in for fetch_text: records each call, answers with text or raises."""

    def __init__(self, answer=None):
        self.answer = answer
        self.calls: list[tuple[str, float]] = []

    def __call__(self, url, timeout):
        self.calls.append((url, timeout))
        if isinstance(self.answer, BaseException):
            raise self.answer
        if self.answer is None:
            raise AssertionError("the check went to the network")
        return self.answer


class Cli:
    """Stands in for run_cli: records each argv and timeout, answers in order."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.calls: list[tuple[list[str], float]] = []

    def __call__(self, argv, timeout):
        self.calls.append((list(argv), timeout))
        if not self.answers:
            raise AssertionError(f"an unexpected CLI run: {argv}")
        return self.answers.pop(0)

    @property
    def argvs(self) -> list[list[str]]:
        return [argv for argv, _ in self.calls]


def result_line(**fields) -> str:
    return json.dumps({"command": "update", "plugin": "neuroflow@neuroflow", "pluginId": "neuroflow@neuroflow",
                       "scope": "user", **fields})


def ok(update: str, old: str | None = "0.2.35", new: str | None = "0.2.36", **extra) -> tuple[int, str, str]:
    fields = {"outcome": "ok", "updateOutcome": update, "message": f"neuroflow {update}", **extra}
    if old is not None:
        fields["oldVersion"] = old
    if new is not None:
        fields["newVersion"] = new
    return 0, result_line(**fields) + "\n", ""


def failed(code: str, message: str, **extra) -> tuple[int, str, str]:
    return 1, result_line(outcome="failed", failureCode=code, message=message, **extra) + "\n", message + "\n"


class Fixture:
    """A plugin folder (.claude-plugin/plugin.json) and a home folder."""

    def __init__(self, tmp: Path, version: str = "0.2.35", repository="https://github.com/example-org/neuroflow"):
        self.plugin = tmp / "plugin"
        self.home = tmp / "home"
        (self.plugin / ".claude-plugin").mkdir(parents=True)
        self.home.mkdir()
        self.manifest(version, repository)

    def manifest(self, version, repository="https://github.com/example-org/neuroflow") -> None:
        data = {"name": "neuroflow", "version": version}
        if repository is not None:
            data["repository"] = repository
        (self.plugin / ".claude-plugin" / "plugin.json").write_text(json.dumps(data, indent=2), encoding="utf-8")

    def user(self, text: str) -> None:
        (self.home / ".neuroflow").mkdir(exist_ok=True)
        (self.home / ".neuroflow" / "user.yaml").write_bytes(text.encode("utf-8"))

    def user_bytes(self) -> bytes:
        return (self.home / ".neuroflow" / "user.yaml").read_bytes()

    def run(self, *args, fetch=None, cli=None, which: str | None = CLAUDE, env: dict | None = None):
        """(exit code, stdout, stderr) of main(); SystemExit (argparse) gives its code."""
        argv = [*args, "--plugin-root", str(self.plugin), "--home", str(self.home)]
        fetch = fetch if fetch is not None else Fetch()
        cli = cli if cli is not None else Cli()
        environ = {key: value for key, value in os.environ.items() if key not in pu.ENV_SWITCHES}
        environ.update(env or {})
        looked: list[str] = []

        def fake_which(name, *a, **kw):
            looked.append(name)
            return which if name == "claude" else None

        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(pu, "fetch_text", fetch), mock.patch.object(pu, "run_cli", cli), \
                mock.patch.object(pu.shutil, "which", fake_which), mock.patch.dict(os.environ, environ, clear=True), \
                redirect_stdout(out), redirect_stderr(err):
            try:
                code = pu.main(argv)
            except SystemExit as exc:
                code = exc.code
        self.looked = looked
        return code, out.getvalue(), err.getvalue()

    def check(self, *args, **kw) -> tuple[int, dict]:
        code, out, _ = self.run("--json", *args, **kw)
        data = json.loads(out)
        return code, data

    def apply(self, cli: Cli, *args, **kw) -> tuple[int, dict]:
        code, out, _ = self.run("--apply", "--json", *args, cli=cli, **kw)
        return code, json.loads(out)


class Case(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.fx = Fixture(Path(self._tmp.name))

    def tearDown(self):
        self._tmp.cleanup()


# ── the check ───────────────────────────────────────────────────────────────────────────────────

class CheckOffTests(Case):
    def test_off_by_the_personal_key_never_asks(self):
        for value in ("off", "no", "false", "Off", '"off"', "off   # not now"):
            with self.subTest(value=value):
                self.fx.user(f"name: Alice Example\nupdate_check: {value}\n")
                fetch = Fetch()
                code, data = self.fx.check(fetch=fetch)
                self.assertEqual((code, data["state"]), (0, "off"))
                self.assertIn("update_check", data["why"])
                self.assertEqual(fetch.calls, [])
                self.assertEqual(set(data), CHECK_KEYS)
                self.assertEqual(data["running"], "0.2.35")
                self.assertIsNone(data["published"])
                self.assertIsNone(data["line"])

    def test_update_check_on_or_absent_asks(self):
        for text in ("update_check: on\n", "name: Alice Example\n", ""):
            with self.subTest(text=text):
                self.fx.user(text)
                fetch = Fetch(published("0.2.35"))
                code, data = self.fx.check(fetch=fetch)
                self.assertEqual((code, data["state"]), (0, "current"))
                self.assertEqual(len(fetch.calls), 1)

    def test_a_byte_order_mark_before_the_first_key_still_switches_it_off(self):
        self.fx.user("﻿update_check: off\r\nname: Alice Example\r\n")
        fetch = Fetch()
        code, data = self.fx.check(fetch=fetch)
        self.assertEqual((code, data["state"]), (0, "off"))
        self.assertIn("update_check", data["why"])
        self.assertEqual(fetch.calls, [])

    def test_off_by_each_claude_code_switch(self):
        for name in ("DISABLE_UPDATES", "DISABLE_AUTOUPDATER", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"):
            for value in ("1", "true", "YES", "on", " 1 "):
                with self.subTest(name=name, value=value):
                    fetch = Fetch()
                    code, data = self.fx.check(fetch=fetch, env={name: value})
                    self.assertEqual((code, data["state"]), (0, "off"))
                    self.assertIn(name, data["why"])
                    self.assertEqual(fetch.calls, [])

    def test_the_strictest_switch_set_is_the_one_named(self):
        code, data = self.fx.check(fetch=Fetch(), env={"DISABLE_AUTOUPDATER": "1", "DISABLE_UPDATES": "1"})
        self.assertEqual((code, data["state"], data["why"]), (0, "off", "DISABLE_UPDATES is set"))

    def test_a_falsy_switch_value_does_not_switch_it_off(self):
        for value in ("0", "", "false", "no"):
            with self.subTest(value=value):
                fetch = Fetch(published("0.2.35"))
                code, data = self.fx.check(fetch=fetch, env={"DISABLE_AUTOUPDATER": value})
                self.assertEqual(data["state"], "current")
                self.assertEqual(len(fetch.calls), 1)

    def test_off_says_so_in_text_mode(self):
        self.fx.user("update_check: off\n")
        code, out, err = self.fx.run()
        self.assertEqual(code, 0)
        self.assertIn("No update check", out)
        self.assertEqual(err, "")


class CheckDevelopmentTests(Case):
    def test_a_git_checkout_is_never_checked(self):
        (self.fx.plugin / ".git").mkdir()
        fetch = Fetch()
        code, data = self.fx.check(fetch=fetch)
        self.assertEqual((code, data["state"]), (0, "development"))
        self.assertIn("git pull", data["why"])
        self.assertEqual(fetch.calls, [])

    def test_a_worktree_git_file_counts_too(self):
        (self.fx.plugin / ".git").write_text("gitdir: C:/somewhere/.git/worktrees/x\n", encoding="utf-8")
        code, data = self.fx.check(fetch=Fetch())
        self.assertEqual((code, data["state"]), (0, "development"))


class CheckUnknownTests(Case):
    def test_no_usable_repository(self):
        for repository in (None, "", "https://gitlab.com/example-org/neuroflow", "git@github.com:example-org/neuroflow.git",
                           "https://github.com/example-org", "https://github.com/example-org/neuroflow/tree/main", 42):
            with self.subTest(repository=repository):
                self.fx.manifest("0.2.35", repository)
                fetch = Fetch()
                code, data = self.fx.check(fetch=fetch)
                self.assertEqual((code, data["state"]), (2, "unknown"))
                self.assertIn("repository", data["why"])
                self.assertEqual(fetch.calls, [])

    def test_the_url_comes_from_the_repository(self):
        for repository in ("https://github.com/example-org/neuroflow", "https://github.com/example-org/neuroflow.git",
                           "https://github.com/example-org/neuroflow/", "https://github.com/example-org/neuroflow.git/",
                           {"type": "git", "url": "https://github.com/example-org/neuroflow"}):
            with self.subTest(repository=repository):
                self.fx.manifest("0.2.35", repository)
                fetch = Fetch(published("0.2.35"))
                self.fx.check(fetch=fetch)
                self.assertEqual(fetch.calls, [(RAW, 4.0)])
        self.assertEqual(pu.published_url({"repository": "https://github.com/a.b/c_d-e"}),
                         "https://raw.githubusercontent.com/a.b/c_d-e/HEAD/.claude-plugin/plugin.json")

    def test_the_real_plugin_json_names_a_checkable_repository(self):
        url = pu.published_url(pu.read_manifest(ROOT))
        self.assertIsNotNone(url)
        self.assertTrue(url.startswith("https://raw.githubusercontent.com/"))
        self.assertNotIn("?", url)

    def test_url_and_timeout_flags(self):
        fetch = Fetch(published("0.2.35"))
        self.fx.check("--url", "https://example.org/p.json", "--timeout", "1.5", fetch=fetch)
        self.assertEqual(fetch.calls, [("https://example.org/p.json", 1.5)])

    def test_a_failed_fetch_is_unknown(self):
        for reason in ("could not reach raw.githubusercontent.com — offline, or the network blocks it",
                       "raw.githubusercontent.com did not answer within 4 s",
                       "raw.githubusercontent.com answered HTTP 404"):
            with self.subTest(reason=reason):
                code, data = self.fx.check(fetch=Fetch(pu.FetchError(reason)))
                self.assertEqual((code, data["state"], data["why"]), (2, "unknown", reason))
                self.assertIsNone(data["published"])
                self.assertIsNone(data["line"])

    def test_an_unexpected_os_error_is_unknown_too(self):
        code, data = self.fx.check(fetch=Fetch(ConnectionResetError("reset")))
        self.assertEqual((code, data["state"]), (2, "unknown"))
        self.assertTrue(data["why"])

    def test_a_bad_answer_is_unknown(self):
        for text, part in (("<html>rate limited</html>", "not JSON"), ("", "not JSON"), ("[1, 2]", "no usable version"),
                           (json.dumps({"name": "neuroflow"}), "no usable version"), (published("latest"), "no usable version"),
                           (published("0.2.36-beta"), "no usable version"), (published("1.2.3.4.5"), "no usable version"),
                           (published("1"), "no usable version"), (published(0.3), "no usable version"),
                           (published("0.2.36\nx"), "no usable version")):
            with self.subTest(text=text):
                code, data = self.fx.check(fetch=Fetch(text))
                self.assertEqual((code, data["state"]), (2, "unknown"))
                self.assertIn(part, data["why"])

    def test_no_running_version_is_unknown(self):
        (self.fx.plugin / ".claude-plugin" / "plugin.json").write_text("{not json", encoding="utf-8")
        code, data = self.fx.check(fetch=Fetch())
        self.assertEqual((code, data["state"], data["running"]), (2, "unknown", None))

    def test_unknown_goes_to_stderr_in_text_mode(self):
        code, out, err = self.fx.run(fetch=Fetch(pu.FetchError("raw.githubusercontent.com answered HTTP 500")))
        self.assertEqual((code, out), (2, ""))
        self.assertIn("Could not check for a newer neuroflow: raw.githubusercontent.com answered HTTP 500", err)


class CheckVersionTests(Case):
    def test_newer_is_exit_1_with_the_line_word_for_word(self):
        code, data = self.fx.check(fetch=Fetch(published("0.2.36")))
        self.assertEqual(code, 1)
        self.assertEqual(data, {
            "state": "newer", "running": "0.2.35", "published": "0.2.36", "why": None,
            "line": "neuroflow 0.2.36 is out; you run 0.2.35 — /neuroflow:migrate --update installs it, then reload and migrate.",
        })
        code, out, err = self.fx.run(fetch=Fetch(published("0.2.36")))
        self.assertEqual((code, out, err), (1, data["line"] + "\n", ""))

    def test_equal_is_current(self):
        code, data = self.fx.check(fetch=Fetch(published("0.2.35")))
        self.assertEqual((code, data["state"], data["published"], data["line"], data["why"]), (0, "current", "0.2.35", None, None))
        code, out, _ = self.fx.run(fetch=Fetch(published("0.2.35")))
        self.assertIn("0.2.35 is the newest published version", out)

    def test_published_older_is_current(self):
        code, data = self.fx.check(fetch=Fetch(published("0.2.34")))
        self.assertEqual((code, data["state"], data["published"]), (0, "current", "0.2.34"))
        code, out, _ = self.fx.run(fetch=Fetch(published("0.2.34")))
        self.assertIn("newer than the published 0.2.34", out)

    def test_versions_compare_number_by_number(self):
        self.fx.manifest("0.2.9")
        code, data = self.fx.check(fetch=Fetch(published("0.2.10")))
        self.assertEqual((code, data["state"]), (1, "newer"))
        self.fx.manifest("0.2.10")
        code, data = self.fx.check(fetch=Fetch(published("0.2.9")))
        self.assertEqual((code, data["state"]), (0, "current"))
        self.fx.manifest("0.9.99")
        code, data = self.fx.check(fetch=Fetch(published("0.10.0")))
        self.assertEqual((code, data["state"]), (1, "newer"))
        self.fx.manifest("1.0")
        code, data = self.fx.check(fetch=Fetch(published("1.0.0")))
        self.assertEqual((code, data["state"]), (0, "current"))

    def test_crlf_in_the_answer_is_fine(self):
        text = json.dumps({"name": "neuroflow", "version": "0.2.40"}, indent=2).replace("\n", "\r\n") + "\r\n"
        code, data = self.fx.check(fetch=Fetch(text))
        self.assertEqual((code, data["published"]), (1, "0.2.40"))

    def test_a_crlf_running_plugin_json_with_a_bom(self):
        path = self.fx.plugin / ".claude-plugin" / "plugin.json"
        path.write_bytes(b"\xef\xbb\xbf" + json.dumps({"version": "0.2.35", "repository": "https://github.com/example-org/neuroflow"},
                                                       indent=2).replace("\n", "\r\n").encode("utf-8"))
        code, data = self.fx.check(fetch=Fetch(published("0.2.36")))
        self.assertEqual((code, data["running"]), (1, "0.2.35"))


# ── fetch_text itself (urlopen replaced) ────────────────────────────────────────────────────────

class FakeResponse:
    def __init__(self, body: bytes):
        self.body = body
        self.asked: list[int] = []

    def read(self, size=-1):
        self.asked.append(size)
        return self.body if size is None or size < 0 else self.body[:size]

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class FetchTextTests(unittest.TestCase):
    def fetch(self, answer, url=RAW, timeout=4.0):
        seen = []

        def urlopen(request, timeout=None):
            seen.append((request, timeout))
            if isinstance(answer, BaseException):
                raise answer
            return answer

        with mock.patch.object(pu.urllib.request, "urlopen", urlopen):
            try:
                return pu.fetch_text(url, timeout), seen
            except pu.FetchError as exc:
                return exc, seen

    def test_the_request_carries_only_the_two_headers(self):
        response = FakeResponse(published("0.2.36").encode("utf-8"))
        text, seen = self.fetch(response)
        self.assertEqual(json.loads(text)["version"], "0.2.36")
        request, timeout = seen[0]
        self.assertEqual(timeout, 4.0)
        self.assertEqual(request.full_url, RAW)
        self.assertEqual(request.get_method(), "GET")
        self.assertIsNone(request.data)
        headers = {key.lower(): value for key, value in request.header_items()}
        self.assertEqual(headers, {"user-agent": "neuroflow-update-check", "accept": "application/json"})
        self.assertEqual(urllib.parse.urlsplit(request.full_url).query, "")
        self.assertEqual(response.asked, [64 * 1024 + 1])

    def test_a_byte_order_mark_is_dropped(self):
        text, _ = self.fetch(FakeResponse(b"\xef\xbb\xbf" + published("0.2.40").encode("utf-8")))
        self.assertEqual(json.loads(text)["version"], "0.2.40")

    def test_more_than_64_kb_is_refused(self):
        error, _ = self.fetch(FakeResponse(b"x" * (64 * 1024 + 1)))
        self.assertIsInstance(error, pu.FetchError)
        self.assertIn("64 KB", str(error))
        text, _ = self.fetch(FakeResponse(b" " * (64 * 1024)))
        self.assertEqual(len(text), 64 * 1024)

    def test_offline(self):
        error, _ = self.fetch(urllib.error.URLError(OSError(11001, "getaddrinfo failed")))
        self.assertIsInstance(error, pu.FetchError)
        self.assertEqual(str(error), "could not reach raw.githubusercontent.com — offline, or the network blocks it")

    def test_timeout(self):
        for exc in (urllib.error.URLError(TimeoutError("timed out")), TimeoutError("timed out")):
            with self.subTest(exc=exc):
                error, _ = self.fetch(exc, timeout=4.0)
                self.assertEqual(str(error), "raw.githubusercontent.com did not answer within 4 s")

    def test_http_error(self):
        error, _ = self.fetch(urllib.error.HTTPError(RAW, 404, "Not Found", {}, None))
        self.assertEqual(str(error), "raw.githubusercontent.com answered HTTP 404")

    def test_a_broken_connection_and_binary_garbage(self):
        error, _ = self.fetch(ConnectionResetError(10054, "reset"))
        self.assertIn("broke off", str(error))
        error, _ = self.fetch(FakeResponse(b"\xff\xfe\x00garbage"))
        self.assertIn("did not send text", str(error))

    def test_only_web_addresses_are_asked(self):
        for url in ("file:///C:/Windows/win.ini", "ftp://example.org/p.json", "C:\\plugin.json", "https:///nohost"):
            with self.subTest(url=url):
                error, seen = self.fetch(FakeResponse(b"{}"), url=url)
                self.assertIsInstance(error, pu.FetchError)
                self.assertEqual(seen, [])


# ── --apply ─────────────────────────────────────────────────────────────────────────────────────

class ApplyTests(Case):
    def assertNeverYes(self, cli: Cli):
        for argv in cli.argvs:
            for flag in ("-y", "--yes", "--accept-command"):
                self.assertNotIn(flag, argv)
            self.assertFalse(any(arg.startswith("--accept-command") for arg in argv))

    def test_updated_needs_a_reload(self):
        cli = Cli(ok("updated", "0.2.35", "0.2.36"))
        code, data = self.fx.apply(cli)
        self.assertEqual(code, 0)
        self.assertEqual(data, {"outcome": "updated", "running": "0.2.35", "installed": "0.2.36", "reload_needed": True,
                                "plugin": "neuroflow@neuroflow", "why": None})
        self.assertEqual(cli.argvs, [[CLAUDE, "plugin", "update", "neuroflow@neuroflow", "--json"]])
        self.assertEqual(cli.calls[0][1], 300.0)
        self.assertEqual(self.fx.looked, ["claude"])
        self.assertNeverYes(cli)

    def test_updated_in_text_mode_says_reload_then_migrate(self):
        code, out, err = self.fx.run("--apply", cli=Cli(ok("updated", "0.2.35", "0.2.36")))
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(out.strip(), "neuroflow 0.2.36 is installed. Type /reload-plugins (or restart Claude Code), then "
                                      "/neuroflow:migrate — the migration runs with the new version's rules.")

    def test_lines_before_the_result_line_are_skipped(self):
        code, stdout, _ = ok("updated", "0.2.35", "0.2.36")
        cli = Cli((code, "The marketplace says hello\n{\"not\": \"it\"\n\n" + stdout + "\n\n", ""))
        code, data = self.fx.apply(cli)
        self.assertEqual((code, data["outcome"], data["installed"]), (0, "updated", "0.2.36"))

    def test_up_to_date_after_claude_codes_own_auto_update_needs_a_reload(self):
        code, data = self.fx.apply(Cli(ok("up_to_date", "0.2.36", "0.2.36")))
        self.assertEqual((code, data["outcome"], data["installed"], data["reload_needed"]), (0, "up_to_date", "0.2.36", True))

    def test_up_to_date_without_a_reload(self):
        cli = Cli(ok("up_to_date", "0.2.35", "0.2.35"))
        code, data = self.fx.apply(cli)
        self.assertEqual(code, 0)
        self.assertEqual(data, {"outcome": "up_to_date", "running": "0.2.35", "installed": "0.2.35", "reload_needed": False,
                                "plugin": "neuroflow@neuroflow", "why": None})
        self.assertEqual(len(cli.calls), 1)
        code, out, _ = self.fx.run("--apply", cli=Cli(ok("up_to_date", "0.2.35", "0.2.35")))
        self.assertIn("0.2.35 is already the newest", out)

    def test_up_to_date_with_only_the_old_version(self):
        code, data = self.fx.apply(Cli(ok("up_to_date", "0.2.36", None)))
        self.assertEqual((data["installed"], data["reload_needed"]), ("0.2.36", True))

    def test_multi_digit_versions_decide_the_reload(self):
        self.fx.manifest("0.2.9")
        code, data = self.fx.apply(Cli(ok("updated", "0.2.9", "0.2.10")))
        self.assertTrue(data["reload_needed"])
        self.fx.manifest("0.2.10")
        code, data = self.fx.apply(Cli(ok("up_to_date", "0.2.9", "0.2.9")))
        self.assertFalse(data["reload_needed"])

    def test_a_marketplace_command_that_needs_a_yes_is_left_to_the_person(self):
        shown = {"kind": "command", "command": "npx something", "sha256": "ab" * 32}
        for answer in (failed("command_source_refused", "This update runs a command you have to approve", shownCommand=shown),
                       failed("entry_helper_unconfirmed", "Aborted — the headersHelper command was not confirmed")):
            with self.subTest(answer=answer[1][:60]):
                cli = Cli(answer)
                code, data = self.fx.apply(cli)
                self.assertEqual((code, data["outcome"]), (2, "failed"))
                self.assertEqual(data["why"], "the marketplace asks you to approve a command — open /plugin → Installed → neuroflow → Update now")
                self.assertEqual(len(cli.calls), 1)
                self.assertNeverYes(cli)

    def test_not_installed_lists_and_retries_once_with_the_installed_id(self):
        listing = json.dumps([
            {"id": "caveman@caveman", "version": "63e797cd753b", "scope": "user", "enabled": True},
            {"id": "neuroflow@example-fork", "version": "0.2.35", "scope": "user", "enabled": True,
             "installPath": "C:\\Users\\Example User\\.claude\\plugins\\cache\\example-fork\\neuroflow\\0.2.35"},
        ], indent=2)
        cli = Cli(failed("not_installed", 'Plugin "neuroflow" is not installed'), (0, listing + "\n", ""),
                  ok("updated", "0.2.35", "0.2.36"))
        code, data = self.fx.apply(cli)
        self.assertEqual((code, data["outcome"], data["plugin"], data["reload_needed"]), (0, "updated", "neuroflow@example-fork", True))
        self.assertEqual(cli.argvs, [
            [CLAUDE, "plugin", "update", "neuroflow@neuroflow", "--json"],
            [CLAUDE, "plugin", "list", "--json"],
            [CLAUDE, "plugin", "update", "neuroflow@example-fork", "--json"],
        ])
        self.assertNeverYes(cli)
        # The whole run stays within the one timeout.
        self.assertTrue(all(timeout <= 300.0 for _, timeout in cli.calls))

    def test_not_found_from_stderr_alone_retries_too(self):
        listing = json.dumps([{"id": "neuroflow@my-marketplace", "enabled": True}])
        cli = Cli((1, "", 'Failed to update plugin "neuroflow@neuroflow": Plugin "neuroflow@neuroflow" not found\n'),
                  (0, listing, ""), ok("up_to_date", "0.2.35", "0.2.35"))
        code, data = self.fx.apply(cli)
        self.assertEqual((code, data["outcome"], data["plugin"]), (0, "up_to_date", "neuroflow@my-marketplace"))

    def test_the_retry_prefers_the_running_copy_then_an_enabled_one(self):
        listing = [
            {"id": "neuroflow@old-fork", "enabled": False},
            {"id": "neuroflow@other", "enabled": True},
            {"id": "neuroflow@this-one", "enabled": False, "installPath": str(self.fx.plugin)},
        ]
        self.assertEqual(pu.installed_ids(json.dumps(listing), self.fx.plugin),
                         ["neuroflow@this-one", "neuroflow@other", "neuroflow@old-fork"])
        self.assertEqual(pu.installed_ids(json.dumps(listing[:2]), self.fx.plugin), ["neuroflow@other", "neuroflow@old-fork"])
        if os.name == "nt":  # Windows paths compare without regard to case or slash direction
            listing[2]["installPath"] = str(self.fx.plugin).upper().replace("\\", "/")
            self.assertEqual(pu.installed_ids(json.dumps(listing), self.fx.plugin)[0], "neuroflow@this-one")

    def test_the_retry_takes_only_a_plain_neuroflow_id(self):
        listing = json.dumps({"plugins": [
            {"id": "neuroflow@x; calc.exe", "enabled": True},
            {"id": "neuroflow-extra@x", "enabled": True},
            {"id": "neuroflow@x --yes", "enabled": True},
            {"name": "neuroflow", "marketplace": "named-market", "enabled": True},
        ]})
        self.assertEqual(pu.installed_ids(listing, self.fx.plugin), ["neuroflow@named-market"])
        self.assertEqual(pu.installed_ids("not json", self.fx.plugin), [])
        self.assertEqual(pu.installed_ids(json.dumps({"x": 1}), self.fx.plugin), [])

    def test_no_neuroflow_in_the_list_keeps_the_first_failure(self):
        cli = Cli(failed("not_installed", 'Plugin "neuroflow" is not installed'),
                  (0, json.dumps([{"id": "neuroflow@neuroflow", "enabled": True}, {"id": "caveman@caveman"}]), ""))
        code, data = self.fx.apply(cli)
        self.assertEqual((code, data["outcome"], data["plugin"]), (2, "failed", "neuroflow@neuroflow"))
        self.assertEqual(data["why"], 'Plugin "neuroflow" is not installed')
        self.assertEqual(len(cli.calls), 2)

    def test_the_retry_happens_once(self):
        cli = Cli(failed("not_installed", "not installed"), (0, json.dumps([{"id": "neuroflow@fork"}]), ""),
                  failed("not_found", 'Plugin "neuroflow" not found'))
        code, data = self.fx.apply(cli)
        self.assertEqual((code, data["outcome"], data["plugin"]), (2, "failed", "neuroflow@fork"))
        self.assertEqual(len(cli.calls), 3)

    def test_a_failing_list_keeps_the_first_failure(self):
        cli = Cli(failed("not_installed", "not installed"), (1, "", "boom"))
        code, data = self.fx.apply(cli)
        self.assertEqual((code, data["why"]), (2, "not installed"))

    def test_other_failures_are_not_retried(self):
        cli = Cli(failed("plugin_policy_blocked", "Plugin \"neuroflow@neuroflow\" is blocked by your organization's policy and was not updated"))
        code, data = self.fx.apply(cli)
        self.assertEqual((code, data["outcome"], data["installed"], data["reload_needed"]), (2, "failed", None, False))
        self.assertIn("blocked by your organization's policy", data["why"])
        self.assertEqual(len(cli.calls), 1)
        code, out, err = self.fx.run("--apply", cli=Cli(failed("op_failed", "network down")))
        self.assertEqual((code, out), (2, ""))
        self.assertIn("The update did not run: network down", err)

    def test_a_failure_without_a_message(self):
        code, data = self.fx.apply(Cli((1, result_line(outcome="failed", failureCode="op_failed") + "\n", "")))
        self.assertEqual((code, data["why"]), (2, "Claude Code could not update it (op_failed)"))
        code, data = self.fx.apply(Cli((3, "", "")))
        self.assertEqual((code, data["why"]), (2, "claude plugin update exited with 3"))

    def test_skipped_is_a_failure_with_claude_codes_reason(self):
        message = 'Skipped — "neuroflow" fetches its archive through a headersHelper, which only runs when you update it yourself. Update it from /plugin.'
        code, data = self.fx.apply(Cli(ok("skipped", "0.2.35", None, message=message, skipReason="entry_helper_deferred")))
        self.assertEqual((code, data["outcome"], data["why"]), (2, "failed", message))

    def test_a_marketplace_that_could_not_refresh_is_no_proof_of_up_to_date(self):
        code, data = self.fx.apply(Cli(ok("up_to_date", "0.2.35", "0.2.35", refreshFailed=True)))
        self.assertEqual((code, data["outcome"]), (2, "failed"))
        self.assertIn("could not refresh", data["why"])
        code, data = self.fx.apply(Cli(ok("up_to_date", "0.2.35", "0.2.35", refreshRefusedByPolicy=True)))
        self.assertEqual((code, data["outcome"]), (2, "failed"))
        self.assertIn("policy", data["why"])
        # Already installed and newer: still a reload away, with the note.
        code, data = self.fx.apply(Cli(ok("up_to_date", "0.2.36", "0.2.36", refreshFailed=True)))
        self.assertEqual((code, data["outcome"], data["reload_needed"]), (0, "up_to_date", True))
        self.assertIn("could not refresh", data["why"])

    def test_an_unreadable_answer(self):
        code, data = self.fx.apply(Cli((0, "Updated neuroflow (human text)\n", "")))
        self.assertEqual((code, data["outcome"]), (2, "failed"))
        self.assertIn("could not be read", data["why"])

    def test_odd_fields_in_the_answer_never_crash(self):
        for line in ({"outcome": "failed", "failureCode": ["not_installed"], "message": {"x": 1}},
                     {"outcome": "ok", "updateOutcome": "teleported", "newVersion": {"v": 1}},
                     {"outcome": "ok", "updateOutcome": "updated", "newVersion": True}):
            with self.subTest(line=line):
                code, data = self.fx.apply(Cli((1, json.dumps(line) + "\n", "")))
                self.assertIn(code, (0, 2))
                self.assertEqual(set(data), APPLY_KEYS)
        code, data = self.fx.apply(Cli((0, json.dumps({"outcome": "ok", "updateOutcome": "teleported"}) + "\n", "")))
        self.assertEqual((code, data["outcome"]), (2, "failed"))
        self.assertIn("teleported", data["why"])
        # An updated answer without a version still asks for the reload: something new was installed.
        code, data = self.fx.apply(Cli((0, json.dumps({"outcome": "ok", "updateOutcome": "updated"}) + "\n", "")))
        self.assertEqual((code, data["outcome"], data["installed"], data["reload_needed"]), (0, "updated", None, True))

    def test_a_cli_timeout_is_not_retried(self):
        cli = Cli((pu.TIMED_OUT, "", "claude plugin update did not finish within 300 s"))
        code, data = self.fx.apply(cli)
        self.assertEqual((code, data["why"]), (2, "claude plugin update did not finish within 300 s"))
        self.assertEqual(len(cli.calls), 1)

    def test_a_result_line_written_before_the_stop_is_believed(self):
        """The update finished and said so, but the process did not exit in time: it is reported as it happened."""
        _, stdout, _ = ok("updated", "0.2.35", "0.2.36")
        cli = Cli((pu.TIMED_OUT, stdout, "claude plugin update did not finish within 300 s"))
        code, data = self.fx.apply(cli)
        self.assertEqual((code, data["outcome"], data["installed"], data["reload_needed"]), (0, "updated", "0.2.36", True))
        self.assertEqual(len(cli.calls), 1)

    def test_the_timeout_flag_bounds_the_run(self):
        cli = Cli(ok("up_to_date", "0.2.35", "0.2.35"))
        self.fx.apply(cli, "--timeout", "42")
        self.assertEqual(cli.calls[0][1], 42.0)

    def test_claude_not_on_path(self):
        cli = Cli()
        code, data = self.fx.apply(cli, which=None)
        self.assertEqual(code, 2)
        self.assertEqual(data, {"outcome": "failed", "running": "0.2.35", "installed": None, "reload_needed": False,
                                "plugin": "neuroflow@neuroflow",
                                "why": "the claude command is not on PATH — open /plugin → Installed → neuroflow → Update now"})
        self.assertEqual(cli.calls, [])

    def test_a_development_copy_is_refused(self):
        (self.fx.plugin / ".git").mkdir()
        cli = Cli()
        code, data = self.fx.apply(cli)
        self.assertEqual((code, data["outcome"], data["why"]), (2, "failed", "a development copy (a git checkout): update it with git pull"))
        self.assertEqual(set(data), APPLY_KEYS)
        self.assertEqual(cli.calls, [])
        self.assertEqual(self.fx.looked, [])

    def test_the_json_shape(self):
        for answer in (ok("updated"), ok("up_to_date", "0.2.35", "0.2.35"), failed("op_failed", "x")):
            code, data = self.fx.apply(Cli(answer))
            self.assertEqual(set(data), APPLY_KEYS)


def windows_process_alive(pid: int) -> bool:
    """Whether a Windows process still runs (OpenProcess and a zero wait; os.kill would end it)."""
    import ctypes
    from ctypes import wintypes
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)
    handle = kernel32.OpenProcess(0x00100000 | 0x1000, False, pid)  # SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return False
    try:
        return kernel32.WaitForSingleObject(handle, 0) == 0x102  # WAIT_TIMEOUT: it has not ended
    finally:
        kernel32.CloseHandle(handle)


class RunCliTests(unittest.TestCase):
    """run_cli itself, with real quick children (Python, and on Windows a .cmd shim): the real claude never runs."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def test_a_quick_child_gives_its_exit_code_and_output(self):
        child = ("import sys; print(repr(sys.stdin.read())); sys.stdout.flush(); "
                 "sys.stdout.buffer.write('\\u2713 \\u00e9 '.encode('utf-8') + b'\\xff\\n'); "
                 "sys.stderr.write('a note\\n'); sys.exit(3)")
        code, out, err = pu.run_cli([sys.executable, "-c", child], 60.0)
        self.assertEqual(code, 3)
        self.assertEqual(out.splitlines(), ["''", "✓ é �"])  # stdin closed; UTF-8; a bad byte replaced
        self.assertEqual(err.strip(), "a note")

    def test_stdin_closed_output_to_files_no_shell_and_no_window(self):
        seen = {}
        real = subprocess.Popen

        def spy(argv, **kw):
            seen.update(kw)
            return real(argv, **kw)

        with mock.patch.object(pu.subprocess, "Popen", spy):
            code, out, _ = pu.run_cli([sys.executable, "-c", "print('{}')"], 60.0)
        self.assertEqual((code, out.strip()), (0, "{}"))
        self.assertIs(seen["stdin"], subprocess.DEVNULL)
        for stream in ("stdout", "stderr"):
            self.assertTrue(hasattr(seen[stream], "fileno"), stream)  # a file: no pipe a grandchild could hold
        self.assertNotIn("shell", seen)
        if os.name == "nt":
            self.assertEqual(seen["creationflags"] & subprocess.CREATE_NO_WINDOW, subprocess.CREATE_NO_WINDOW)
        else:
            self.assertTrue(seen["start_new_session"])

    def test_a_command_that_cannot_start(self):
        code, out, err = pu.run_cli([str(self.tmp / "no-such-claude.exe"), "plugin", "update"], 5.0)
        self.assertEqual((code, out), (pu.NOT_STARTED, ""))
        self.assertTrue(err.startswith("could not start the claude command: "), err)

    def test_a_slow_child_is_stopped_with_what_it_wrote(self):
        child = "import time; print('{\"partial\": true}', flush=True); time.sleep(30)"
        started = time.monotonic()
        code, out, err = pu.run_cli([sys.executable, "-c", child], 2.0)
        self.assertLess(time.monotonic() - started, 15.0)
        self.assertEqual(code, pu.TIMED_OUT)
        self.assertEqual(out.strip(), '{"partial": true}')
        self.assertTrue(err.endswith("did not finish within 2 s"), err)

    def test_an_interruption_stops_the_run_too(self):
        runs = []
        real = subprocess.Popen

        def spy(argv, **kw):
            proc = real(argv, **kw)
            if not runs:  # the run itself (taskkill, on Windows, comes after)
                runs.append(proc)
                real_wait = proc.wait

                def wait(timeout=None):
                    if len(runs) == 1:
                        runs.append("interrupted")
                        raise KeyboardInterrupt
                    return real_wait(timeout=timeout)

                proc.wait = wait
            return proc

        with mock.patch.object(pu.subprocess, "Popen", spy), self.assertRaises(KeyboardInterrupt):
            pu.run_cli([sys.executable, "-c", "import time; time.sleep(30)"], 60.0)
        self.assertIsNotNone(runs[0].poll(), "the run went on after the interruption")

    @unittest.skipUnless(os.name == "nt", "an npm claude.cmd shim (cmd.exe running node.exe) is Windows only")
    def test_a_cmd_shim_is_stopped_together_with_the_process_under_it(self):
        pid_file = self.tmp / "grandchild.pid"
        if not (str(pid_file) + sys.executable).isascii():
            self.skipTest("a batch file is read in the console's code page")
        grandchild = f"import os, pathlib, time; pathlib.Path(r'{pid_file}').write_text(str(os.getpid())); time.sleep(10)"
        shim = self.tmp / "claude.cmd"
        shim.write_bytes(f'@echo off\r\necho starting\r\n"{sys.executable}" -c "{grandchild}"\r\n'.encode("ascii"))
        started = time.monotonic()
        code, out, err = pu.run_cli([str(shim), "plugin", "update", "neuroflow@neuroflow", "--json"], 2.0)
        self.assertLess(time.monotonic() - started, 8.0)  # not the grandchild's 10 s
        self.assertEqual((code, err), (pu.TIMED_OUT, "claude plugin update did not finish within 2 s"))
        self.assertIn("starting", out)
        self.assertTrue(pid_file.is_file(), "the grandchild never started")
        pid = int(pid_file.read_text())
        self.addCleanup(lambda: windows_process_alive(pid) and subprocess.run(["taskkill", "/F", "/PID", str(pid)],
                                                                              capture_output=True))
        gone_by = time.monotonic() + 5.0
        while windows_process_alive(pid) and time.monotonic() < gone_by:
            time.sleep(0.1)
        self.assertFalse(windows_process_alive(pid), "the grandchild outlived the stop")


# ── --set ───────────────────────────────────────────────────────────────────────────────────────

class SetTests(Case):
    def test_writes_a_new_file(self):
        code, out, err = self.fx.run("--set", "auto_migrate=on")
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(self.fx.user_bytes(), b"auto_migrate: on\n")
        self.assertIn("auto_migrate: on", out)

    def test_merge_keeps_every_other_line_and_crlf(self):
        self.fx.user("# my settings\r\nname: Alice Example\r\nauto_migrate: off\r\nprojects:\r\n  - a\r\nnews_seen: 0.2.30\r\n")
        code, out, _ = self.fx.run("--set", "auto_migrate=on", "--json")
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out), {"key": "auto_migrate", "value": "on", "changed": True})
        self.assertEqual(self.fx.user_bytes(),
                         b"# my settings\r\nname: Alice Example\r\nauto_migrate: on\r\nprojects:\r\n  - a\r\nnews_seen: 0.2.30\r\n")
        code, out, _ = self.fx.run("--set", "update_check=OFF", "--json")
        self.assertEqual(json.loads(out), {"key": "update_check", "value": "off", "changed": True})
        self.assertTrue(self.fx.user_bytes().endswith(b"news_seen: 0.2.30\r\nupdate_check: off\r\n"))
        self.assertNotIn(b"\n\n", self.fx.user_bytes().replace(b"\r\n", b"\n"))
        code, out, _ = self.fx.run("--set", " update_check = off ", "--json")
        self.assertEqual(json.loads(out)["changed"], False)

    def test_a_byte_order_mark_before_the_first_key_is_replaced_in_place(self):
        self.fx.user("﻿auto_migrate: off\r\nname: Alice Example\r\n")
        code, out, _ = self.fx.run("--set", "auto_migrate=on", "--json")
        self.assertEqual((code, json.loads(out)["changed"]), (0, True))
        self.assertEqual(self.fx.user_bytes(), b"auto_migrate: on\r\nname: Alice Example\r\n")  # one line; the mark dropped
        self.assertEqual(pu.news.read_user(self.fx.home)["auto_migrate"], "on")
        # Nothing to change: the file is not written, so the mark stays.
        self.fx.user("﻿update_check: off\n")
        code, out, _ = self.fx.run("--set", "update_check=off", "--json")
        self.assertEqual((code, json.loads(out)["changed"]), (0, False))
        self.assertEqual(self.fx.user_bytes(), b"\xef\xbb\xbfupdate_check: off\n")

    def test_the_recorded_switch_stops_the_check(self):
        self.fx.run("--set", "update_check=off")
        fetch = Fetch()
        code, data = self.fx.check(fetch=fetch)
        self.assertEqual((code, data["state"]), (0, "off"))
        self.assertEqual(fetch.calls, [])

    def test_a_bad_key_or_value_is_a_usage_error(self):
        self.fx.user("name: Alice Example\n")
        for setting in ("news_seen=0.2.36", "auto_migrate=yes", "auto_migrate=", "auto_migrate", "=on", "update_check=1"):
            with self.subTest(setting=setting):
                code, out, err = self.fx.run("--set", setting)
                self.assertEqual(code, 2)
                self.assertEqual(out, "")
                self.assertTrue(err)
                self.assertEqual(self.fx.user_bytes(), b"name: Alice Example\n")

    def test_set_and_apply_do_not_go_together(self):
        code, _, err = self.fx.run("--set", "auto_migrate=on", "--apply")
        self.assertEqual(code, 2)
        self.assertIn("not allowed", err)


# ── the command line ────────────────────────────────────────────────────────────────────────────

class CliTests(Case):
    def test_help(self):
        code, out, _ = self.fx.run("--help")
        self.assertEqual(code, 0)
        for flag in ("--apply", "--set", "--json", "--timeout"):
            self.assertIn(flag, out)
        for hidden in ("--home", "--plugin-root", "--url"):
            self.assertNotIn(hidden, out)

    def test_a_bad_timeout_is_a_usage_error(self):
        for value in ("0", "-1", "nan", "99999", "soon"):
            with self.subTest(value=value):
                code, _, err = self.fx.run("--timeout", value, fetch=Fetch())
                self.assertEqual(code, 2)
                self.assertIn("--timeout", err)

    def test_the_script_runs_on_its_own(self):
        """A real process (it finds news.py beside it); a development copy never asks the network."""
        (self.fx.plugin / ".git").mkdir()
        env = {key: value for key, value in os.environ.items() if key not in pu.ENV_SWITCHES}
        done = subprocess.run([sys.executable, str(SCRIPT), "--json", "--plugin-root", str(self.fx.plugin), "--home", str(self.fx.home)],
                              capture_output=True, timeout=60, env=env)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(json.loads(done.stdout.decode("utf-8"))["state"], "development")
        done = subprocess.run([sys.executable, str(SCRIPT), "--help"], capture_output=True, timeout=60, env=env)
        self.assertEqual(done.returncode, 0)
        self.assertIn(b"--apply", done.stdout)
        done = subprocess.run([sys.executable, str(SCRIPT), "--set", "auto_migrate=on", "--home", str(self.fx.home)],
                              capture_output=True, timeout=60, env=env)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.fx.user_bytes(), b"auto_migrate: on\n")

    def test_the_text_line_survives_a_utf8_pipe(self):
        (self.fx.plugin / ".git").mkdir()
        env = {key: value for key, value in os.environ.items() if key not in pu.ENV_SWITCHES}
        env.pop("PYTHONIOENCODING", None)
        done = subprocess.run([sys.executable, str(SCRIPT), "--plugin-root", str(self.fx.plugin), "--home", str(self.fx.home)],
                              capture_output=True, timeout=60, env=env)
        self.assertEqual(done.returncode, 0)
        self.assertIn("No update check — a development copy", done.stdout.decode("utf-8"))


if __name__ == "__main__":
    unittest.main()
