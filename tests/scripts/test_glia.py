"""Tests for skills/phase-glia/scripts/glia.py (stdlib unittest, temp folders, a fake clock and an injected runner:
no real claude, no network, nothing registered in the registry, with systemd or with launchd)."""

import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "skills" / "phase-glia" / "scripts" / "glia.py"
SPEC = importlib.util.spec_from_file_location("glia", SCRIPT)
glia = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = glia
SPEC.loader.exec_module(glia)

UTC = timezone.utc
WED_NOON = datetime(2026, 11, 25, 12, 0, tzinfo=UTC).timestamp()  # a Wednesday


class Clock:
    def __init__(self, now: float):
        self.t = now

    def __call__(self) -> float:
        return self.t


class FakeRunner:
    """Answers every process glia starts. `reply(argv)` returns a RunResult; the call is recorded."""

    def __init__(self, reply=None):
        self.calls = []
        self.reply = reply or (lambda argv: glia.RunResult(0, "", ""))

    def __call__(self, argv, cwd, timeout, env=None, should_stop=None, log_path=None):
        self.calls.append({"argv": list(argv), "cwd": cwd, "timeout": timeout, "should_stop": should_stop})
        return self.reply(argv)


def claude_json(turns=3, usd=0.25, tokens=(100, 50, 0, 0), ok=True, subtype="success", text="done"):
    return json.dumps({"type": "result", "subtype": subtype, "is_error": not ok, "num_turns": turns, "result": text,
                       "total_cost_usd": usd, "usage": {"input_tokens": tokens[0], "output_tokens": tokens[1],
                                                        "cache_creation_input_tokens": tokens[2], "cache_read_input_tokens": tokens[3]}})


SCRIPT_RULE = {"id": "intake-qc", "enabled": True, "watch": "sourcedata", "pattern": "sub-*/eeg/*.xdf",
               "settle": {"seconds": 60}, "run": {"script": "scripts/qc.py", "args": ["{file}"]}}
COMMAND_RULE = {"id": "summarise", "enabled": True, "watch": "results", "pattern": "*.csv", "settle": {"seconds": 60},
                "data": "none", "run": {"command": "/neuroflow:data-analyze", "prompt": "summarise {file}",
                                        "allowed_tools": ["Read", "Bash(python scripts/summary.py *)"]}}


class Base(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        base = Path(self._tmp.name).resolve()  # macOS /var is /private/var; RUNNER~1
        self.home = base / "home"
        (self.home / ".neuroflow").mkdir(parents=True)
        self.user("glia: on\nglia_host: lab-pc\n")
        self.root = base / "study"
        (self.root / ".neuroflow").mkdir(parents=True)
        self.config("nf_schema: 1\nproject_name: Example\nactive_phase: data\n")
        (self.root / "scripts").mkdir()
        (self.root / "scripts" / "qc.py").write_text("print('ok')\n", encoding="utf-8")
        self.clock = Clock(WED_NOON)
        self.runner = FakeRunner()
        self.ctx = glia.Ctx(home=self.home, now=self.clock, sleep=lambda s: None, runner=self.runner, tz=UTC,
                            platform="linux", env={"PATH": ""})

    def tearDown(self):
        self._tmp.cleanup()

    def user(self, text):
        (self.home / ".neuroflow" / "user.yaml").write_text(text, encoding="utf-8")

    def config(self, fm):
        (self.root / ".neuroflow" / "project_config.md").write_text(f"---\n{fm}---\n", encoding="utf-8")

    def ethics(self, fm):
        (self.root / ".neuroflow" / "ethics").mkdir(exist_ok=True)
        (self.root / ".neuroflow" / "ethics" / "status.md").write_text(f"---\nnf_schema: 1\nstatus: approved\n{fm}---\n", encoding="utf-8")

    def rules(self, *rules, limits=None):
        data = {"glia_schema": 1, "rules": list(rules)}
        if limits is not None:
            data["limits"] = limits
        path = self.root / ".neuroflow" / "glia" / "rules.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data), encoding="utf-8")
        return data

    def data_file(self, rel, age=600):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("x", encoding="utf-8")
        os.utime(path, (self.clock.t - age, self.clock.t - age))
        return path

    def approve(self):
        out = io.StringIO()
        with redirect_stdout(out):
            code = glia.main(["approve", "--project", str(self.root), "--all"], self.ctx)
        self.assertEqual(code, 0, out.getvalue())

    def cli(self, *argv):
        out = io.StringIO()
        with redirect_stdout(out):
            code = glia.main([*argv, "--project", str(self.root), "--json"], self.ctx)
        return code, json.loads(out.getvalue()) if out.getvalue().strip().startswith(("{", "[")) else out.getvalue()

    def tick(self):
        return glia.tick_project(self.ctx, self.root, glia.user_yaml(self.ctx))

    def state(self):
        return glia.load_state(self.root)


class ValidationTest(Base):
    def errors(self, *rules, limits=None):
        data = {"glia_schema": 1, "rules": list(rules)}
        if limits is not None:
            data["limits"] = limits
        return glia.validate(data)

    def test_the_example_rules_are_valid(self):
        self.assertEqual(self.errors(SCRIPT_RULE, COMMAND_RULE), [])
        weekly = {"id": "weekly", "enabled": True, "schedule": {"every": "week", "weekday": "mon", "at": "08:00"},
                  "run": {"command": "/neuroflow:write-report", "prompt": "weekly digest", "allowed_tools": ["Read"]}}
        self.assertEqual(self.errors(weekly), [])

    def test_shape_errors(self):
        self.assertTrue(self.errors({**SCRIPT_RULE, "schedule": {"every": "day"}}))
        self.assertTrue(self.errors({k: v for k, v in SCRIPT_RULE.items() if k != "watch"}))
        self.assertTrue(self.errors({**SCRIPT_RULE, "id": "Bad Id"}))
        self.assertTrue(self.errors(SCRIPT_RULE, SCRIPT_RULE), "an id used twice")
        self.assertTrue(self.errors({**SCRIPT_RULE, "colour": "blue"}), "unknown keys are typos")
        self.assertTrue(self.errors({**SCRIPT_RULE, "watch": "../elsewhere"}))
        self.assertTrue(self.errors({**SCRIPT_RULE, "watch": ".neuroflow/glia/local"}))
        self.assertTrue(self.errors({**SCRIPT_RULE, "settle": {"marker": "a/.done"}}))
        self.assertTrue(self.errors({**SCRIPT_RULE, "settle": {"seconds": 10, "scope": "disk"}}))
        self.assertTrue(self.errors({**SCRIPT_RULE, "run": {"script": "x.py", "prompt": "y"}}))
        self.assertTrue(self.errors({**SCRIPT_RULE, "data": "secret"}))
        self.assertEqual(glia.validate({"glia_schema": 2, "rules": []})[0][:13], "glia_schema 2")

    def test_tools_that_commit_push_or_reach_out_are_refused(self):
        def with_tools(*tools, network=False):
            rule = {**COMMAND_RULE, "run": {**COMMAND_RULE["run"], "allowed_tools": list(tools)}}
            return self.errors({**rule, "allow_network": True} if network else rule)
        for tool in ("Bash(git push:*)", "Bash(git commit -m x)", "Bash(git -C . push origin main)", "Bash", "Bash(*)", "Bash(git:*)"):
            self.assertTrue(with_tools(tool), tool)
        self.assertTrue(with_tools("WebFetch"))
        self.assertTrue(with_tools("mcp__example__search"))
        self.assertEqual(with_tools("WebFetch", network=True), [])
        self.assertEqual(with_tools("Bash(git status:*)", "Read", "Edit"), [])

    def test_limit_validation(self):
        good = {"metric": "usd", "max": 5, "per": "day", "scope": "project", "on_hit": "wait"}
        self.assertEqual(glia.validate_limit(good, "x"), [])
        for bad in ({**good, "metric": "coffee"}, {**good, "per": "fortnight"}, {**good, "scope": "galaxy"},
                    {**good, "on_hit": "panic"}, {**good, "max": 0}, {**good, "max": True},
                    {**good, "metric": "runs", "per": "run"}, {**good, "metric": "files", "per": "run", "on_hit": "wait"}):
            self.assertTrue(glia.validate_limit(bad, "x"), bad)

    def test_cli_exit_codes(self):
        self.rules(SCRIPT_RULE)
        self.assertEqual(self.cli("validate")[0], 0)
        self.rules({**SCRIPT_RULE, "id": "BAD"})
        code, out = self.cli("validate")
        self.assertEqual(code, 1)
        self.assertTrue(out["errors"])
        self.assertEqual(glia.main(["frobnicate"], self.ctx), 2)
        self.assertEqual(glia.main(["validate", "--project", str(self.home)], self.ctx), 2)


class SettleTest(Base):
    def test_file_scope(self):
        f = self.data_file("sourcedata/sub-01/eeg/run1.xdf", age=10)
        (unit,) = glia.watch_units(self.root, SCRIPT_RULE, self.clock.t)
        self.assertEqual(unit.key, "sourcedata/sub-01/eeg/run1.xdf")
        self.assertFalse(unit.settled)
        self.assertAlmostEqual(unit.wait_until, self.clock.t + 50, delta=1)
        os.utime(f, (self.clock.t - 61, self.clock.t - 61))
        self.assertTrue(glia.watch_units(self.root, SCRIPT_RULE, self.clock.t)[0].settled)

    def test_folder_scope_waits_for_the_newest_file(self):
        rule = {**SCRIPT_RULE, "settle": {"seconds": 60, "scope": "folder"}}
        self.data_file("sourcedata/sub-01/eeg/run1.xdf", age=600)
        self.data_file("sourcedata/sub-01/eeg/run2.xdf", age=600)
        side = self.data_file("sourcedata/sub-01/eeg/notes.txt", age=5)
        (unit,) = glia.watch_units(self.root, rule, self.clock.t)
        self.assertEqual(unit.key, "sourcedata/sub-01/eeg")
        self.assertTrue(unit.folder)
        self.assertEqual(len(unit.files), 3)
        self.assertFalse(unit.settled, "a file still being written in the folder holds it back")
        os.utime(side, (self.clock.t - 120, self.clock.t - 120))
        self.assertTrue(glia.watch_units(self.root, rule, self.clock.t)[0].settled)

    def test_marker(self):
        rule = {**SCRIPT_RULE, "settle": {"marker": ".done"}}
        self.data_file("sourcedata/sub-01/eeg/run1.xdf", age=6000)
        (unit,) = glia.watch_units(self.root, rule, self.clock.t)
        self.assertFalse(unit.settled, "no marker yet, however old the data")
        self.data_file("sourcedata/sub-01/eeg/.done", age=0)
        (unit,) = glia.watch_units(self.root, rule, self.clock.t)
        self.assertTrue(unit.settled)
        self.assertNotIn(".done", [f.name for f in unit.files])

    def test_schedule_slots(self):
        weekly = {"id": "w", "schedule": {"every": "week", "weekday": "mon", "at": "08:00"}}
        key, due = glia.schedule_slot(weekly, WED_NOON, UTC)
        self.assertEqual(key, "week-2026-11-23")
        self.assertEqual(due, datetime(2026, 11, 23, 8, 0, tzinfo=UTC).timestamp())
        key, due = glia.schedule_slot({"schedule": {"every": "day", "at": "18:30"}}, WED_NOON, UTC)
        self.assertEqual((key, due > WED_NOON), ("2026-11-25", True))
        key, _ = glia.schedule_slot({"schedule": {"every": "month", "day": 1}}, WED_NOON, UTC)
        self.assertEqual(key, "2026-11")


class RunTest(Base):
    def setUp(self):
        super().setUp()
        self.rules(SCRIPT_RULE)
        self.data_file("sourcedata/sub-01/eeg/run1.xdf")

    def test_nothing_runs_before_approval(self):
        self.assertEqual(self.tick(), [])
        self.assertEqual(self.runner.calls, [])
        self.assertEqual(glia.build_status(self.ctx, self.root)["rules"][0]["state"], "unapproved")

    def test_a_script_rule_runs_once_and_never_again_after_a_restart(self):
        self.approve()
        (entry,) = self.tick()
        self.assertEqual(entry["status"], "done")
        argv = self.runner.calls[0]["argv"]
        self.assertEqual(argv[0], sys.executable)
        self.assertEqual(argv[-1], "sourcedata/sub-01/eeg/run1.xdf")
        self.assertEqual(self.tick(), [])
        restarted = glia.Ctx(home=self.home, now=self.clock, runner=self.runner, tz=UTC, platform="linux", env={})
        self.assertEqual(glia.tick_project(restarted, self.root, glia.user_yaml(restarted)), [])
        self.assertEqual(len(self.runner.calls), 1)
        runs = glia.read_jsonl(self.root / ".neuroflow" / "glia" / "local" / "runs.jsonl")
        self.assertEqual([r["status"] for r in runs], ["done"])
        self.assertEqual((self.root / ".neuroflow" / "glia" / "local" / ".gitignore").read_text(encoding="utf-8"), "*\n")

    def test_changed_data_reruns_only_with_rerun_on_change(self):
        self.approve()
        self.tick()
        self.data_file("sourcedata/sub-01/eeg/run1.xdf", age=300)  # rewritten: new mtime
        self.assertEqual(self.tick(), [])
        self.rules({**SCRIPT_RULE, "rerun_on_change": True})
        self.approve()
        self.assertEqual([e["status"] for e in self.tick()], ["done"])

    def test_an_interrupted_job_is_recorded_and_not_rerun(self):
        self.approve()
        state = self.state()
        state["running"] = {"job": "j1", "rule": "intake-qc", "unit": "sourcedata/sub-01/eeg/run1.xdf", "fingerprint": "f"}
        glia.save_state(self.root, state)
        glia.recover(self.ctx, self.root)
        self.assertNotIn("running", self.state())
        self.assertEqual(self.state()["units"]["intake-qc"]["sourcedata/sub-01/eeg/run1.xdf"]["status"], "failed")
        self.assertEqual(self.tick(), [], "failed units wait for resume --retry-failed")
        self.cli("resume", "--rule", "intake-qc", "--retry-failed")
        self.assertEqual([e["status"] for e in self.tick()], ["done"])

    def test_a_failing_script_is_recorded_with_its_error(self):
        self.approve()
        self.runner.reply = lambda argv: glia.RunResult(1, "", "Traceback\nValueError: no channels")
        (entry,) = self.tick()
        self.assertEqual(entry["status"], "failed")
        self.assertEqual(self.state()["last_error"]["message"], "ValueError: no channels")

    def test_a_changed_rule_pauses_until_approved_again(self):
        self.approve()
        self.rules({**SCRIPT_RULE, "run": {"script": "scripts/qc.py", "args": ["--strict", "{file}"]}})
        status = glia.build_status(self.ctx, self.root)
        self.assertEqual(status["rules"][0]["state"], "changed")
        self.assertIn("intake-qc: changed", " ".join(glia.attention(status)))
        self.assertEqual(self.tick(), [])
        self.rules({**SCRIPT_RULE}, limits=[{"metric": "runs", "max": 99, "per": "day"}])
        self.assertEqual(glia.build_status(self.ctx, self.root)["rules"][0]["state"], "changed", "file-wide limits are part of the hash")
        self.approve()
        self.assertEqual(len(self.tick()), 1)

    def test_glia_off_disabled_and_other_hosts(self):
        self.approve()
        glia.register_project(self.ctx, self.root)
        self.user("glia: off\n")
        self.assertEqual(glia.tick(self.ctx), [])
        self.user("glia: on\nglia_host: laptop\n")
        self.rules({**SCRIPT_RULE, "runs_on": "lab-pc"})
        self.approve()
        state = glia.build_status(self.ctx, self.root)["rules"][0]
        self.assertEqual((state["state"], state["runs_on"]), ("other-host", "lab-pc"))
        self.assertEqual(glia.tick(self.ctx), [])
        self.rules({**SCRIPT_RULE, "enabled": False})
        self.approve()
        self.assertEqual(glia.build_status(self.ctx, self.root)["rules"][0]["state"], "disabled")

    def test_a_test_run_takes_one_unit_now(self):
        self.data_file("sourcedata/sub-02/eeg/run1.xdf", age=1)  # not settled
        self.rules({**SCRIPT_RULE, "runs_on": "lab-pc"})
        self.user("glia: off\nglia_host: laptop\n")
        self.approve()
        code, out = self.cli("run", "--rule", "intake-qc", "--unit", "sourcedata/sub-02/eeg/run1.xdf")
        self.assertEqual(code, 0, out)
        self.assertEqual([r["unit"] for r in out["runs"]], ["sourcedata/sub-02/eeg/run1.xdf"])
        self.assertTrue(glia.read_json(self.root / ".neuroflow/glia/local/jobs" / f"{out['runs'][0]['job']}.json", {})["test"])

    def test_scan_changes_nothing(self):
        self.approve()
        code, out = self.cli("scan", "--dry-run")
        self.assertEqual(code, 0)
        self.assertEqual(out["rules"][0]["would_run"], ["sourcedata/sub-01/eeg/run1.xdf"])
        self.assertEqual(self.runner.calls, [])

    def test_a_schedule_rule_runs_once_per_period(self):
        weekly = {"id": "weekly", "enabled": True, "schedule": {"every": "week", "weekday": "mon", "at": "08:00"},
                  "run": {"script": "scripts/qc.py"}}
        self.rules(weekly)
        self.approve()
        self.assertEqual([e["unit"] for e in self.tick()], ["week-2026-11-23"])
        self.assertEqual(self.tick(), [])
        self.clock.t += 7 * 86400
        self.assertEqual([e["unit"] for e in self.tick()], ["week-2026-11-30"])


FALLBACK = {"prompt": "find why QC failed on {file} and finish the report", "allowed_tools": ["Read", "Bash(python scripts/qc.py *)"]}


class OnFailureTest(Base):
    """#299: a failed script run is handed to one capped Claude Code run (run.on_failure)."""

    def setUp(self):
        super().setUp()
        self.config("nf_schema: 1\nproject_name: Example\nactive_phase: data\nethics: not-applicable\n")
        self.rules({**SCRIPT_RULE, "run": {**SCRIPT_RULE["run"], "on_failure": FALLBACK}})
        self.data_file("sourcedata/sub-01/eeg/run1.xdf")
        self.approve()

    def reply(self, script, claude):
        self.runner.reply = lambda argv: claude if argv[0] == "claude" else script

    def test_claude_finishes_what_the_script_could_not(self):
        self.reply(glia.RunResult(1, "", "Traceback\nValueError: no channels"), glia.RunResult(0, claude_json(turns=5, usd=0.4), ""))
        (entry,) = self.tick()
        self.assertEqual(entry["status"], "recovered")
        self.assertEqual(entry["fallback"]["status"], "done")
        self.assertEqual((entry["turns"], entry["usd"]), (5, 0.4))
        prompt = self.runner.calls[1]["argv"][2]
        self.assertIn("find why QC failed on sourcedata/sub-01/eeg/run1.xdf", prompt)
        self.assertIn("exit code 1", prompt)
        self.assertIn("ValueError: no channels", prompt)
        self.assertIn("Do not commit or push", prompt)
        self.assertIn("Bash(git push:*)", self.runner.calls[1]["argv"], "never a push")
        self.assertEqual(self.state()["units"]["intake-qc"]["sourcedata/sub-01/eeg/run1.xdf"]["status"], "recovered")
        self.assertEqual(self.tick(), [], "a recovered unit is not run again")
        self.assertEqual(glia.build_status(self.ctx, self.root)["since_seen"]["recovered"], 1)

    def test_a_failed_fallback_leaves_the_run_failed(self):
        self.reply(glia.RunResult(2, "", "boom"), glia.RunResult(1, claude_json(ok=False, subtype="error_max_turns"), ""))
        (entry,) = self.tick()
        self.assertEqual(entry["status"], "failed")
        self.assertEqual(entry["fallback"]["status"], "failed")
        self.assertEqual(entry["error"], "boom")

    def test_no_fallback_for_a_success_a_timeout_or_the_kill_switch(self):
        self.reply(glia.RunResult(0, "", ""), glia.RunResult(0, claude_json(), ""))
        self.assertEqual(self.tick()[0]["status"], "done")
        self.data_file("sourcedata/sub-02/eeg/run1.xdf")
        self.reply(glia.RunResult(-1, "", "", stopped=True), glia.RunResult(0, claude_json(), ""))
        self.assertNotIn("fallback", self.tick()[0])
        self.assertTrue(all(c["argv"][0] != "claude" for c in self.runner.calls))

    def test_the_ethics_gate_decides_as_for_a_command_rule(self):
        self.config("nf_schema: 1\nproject_name: Example\nactive_phase: data\n")
        self.reply(glia.RunResult(1, "", "boom"), glia.RunResult(0, claude_json(), ""))
        (entry,) = self.tick()
        self.assertEqual(entry["status"], "failed")
        self.assertEqual(entry["fallback"]["status"], "skipped")
        self.assertIn("no fallback", entry["fallback"]["error"])
        self.assertTrue(all(c["argv"][0] != "claude" for c in self.runner.calls))

    def test_validation(self):
        ok = {**SCRIPT_RULE, "run": {**SCRIPT_RULE["run"], "on_failure": FALLBACK}}
        self.assertEqual(glia.validate_rule(ok, 0), [])
        bad = {**SCRIPT_RULE, "run": {**SCRIPT_RULE["run"], "on_failure": {"prompt": "", "allowed_tools": ["Bash"], "x": 1}}}
        errors = " ".join(glia.validate_rule(bad, 0))
        for part in ("unknown key `x`", "on_failure.prompt", "allows any shell command"):
            self.assertIn(part, errors)
        on_command = {**COMMAND_RULE, "run": {**COMMAND_RULE["run"], "on_failure": FALLBACK}}
        self.assertIn("on_failure belongs to a script rule", " ".join(glia.validate_rule(on_command, 0)))


class EthicsGateTest(Base):
    RAW = {**COMMAND_RULE, "id": "raw-notes", "watch": "sourcedata", "pattern": "*.xdf", "data": "participant"}

    def gate(self, rule):
        return glia.ai_gate(self.root, rule)[0]

    def test_command_rules_follow_ai_processing(self):
        self.assertFalse(self.gate(self.RAW), "no ethics status: none")
        self.ethics("ai_processing: identifiable\nset_by: model\n")
        self.assertFalse(self.gate(self.RAW), "a value a model set counts as none")
        self.ethics("ai_processing: pseudonymised\nset_by: person\n")
        self.assertFalse(self.gate(self.RAW))
        self.assertTrue(self.gate({**self.RAW, "data": "pseudonymised"}))
        self.ethics("ai_processing: identifiable\nset_by: person\n")
        self.assertTrue(self.gate(self.RAW))

    def test_script_rules_and_not_applicable_projects(self):
        self.assertTrue(self.gate(SCRIPT_RULE))
        self.config("nf_schema: 1\nproject_name: Sim\nactive_phase: data\nethics: not-applicable\n")
        self.assertTrue(self.gate(self.RAW))

    def test_declared_no_data_is_not_believed_inside_raw_roots(self):
        self.assertTrue(self.gate(COMMAND_RULE))
        self.config("nf_schema: 1\nproject_name: Example\nactive_phase: data\nraw_roots: [sourcedata/]\n")
        self.assertFalse(self.gate({**self.RAW, "data": "none"}))

    def test_a_refused_rule_never_starts_claude(self):
        self.rules(self.RAW)
        self.approve()
        self.data_file("sourcedata/run1.xdf")
        self.assertEqual(self.tick(), [])
        self.assertEqual(self.runner.calls, [])
        rule = glia.build_status(self.ctx, self.root)["rules"][0]
        self.assertEqual(rule["state"], "refused")
        self.assertIn("ai_processing", rule["detail"])


class ClaudeRunTest(Base):
    def test_the_command_line(self):
        argv = glia.claude_argv("claude", "summarise x", ["Read", "Bash(git push:*)", "Bash(python a.py *)"], 12, 1.5)
        self.assertEqual(argv[:6], ["claude", "-p", "summarise x", "--output-format", "json", "--permission-prompts"])
        self.assertEqual(argv[6], "none")
        self.assertNotIn("--bare", argv)
        tools = argv[argv.index("--allowedTools") + 1:argv.index("--disallowedTools")]
        self.assertEqual(tools, ["Read", "Bash(python a.py *)"])
        for denied in ("Bash(git push:*)", "Bash(git commit:*)", "WebFetch", "WebSearch"):
            self.assertIn(denied, argv)
        self.assertIn("--strict-mcp-config", argv)
        self.assertEqual(argv[argv.index("--max-turns") + 1], "12")
        self.assertEqual(argv[argv.index("--max-budget-usd") + 1], "1.50")
        open_net = glia.claude_argv("claude", "p", [], None, None, allow_network=True)
        self.assertNotIn("--strict-mcp-config", open_net)
        self.assertNotIn("--max-turns", open_net)
        self.assertIn("Bash(git push:*)", open_net, "never a push, network or not")

    def test_a_command_rule_records_usage_and_cost(self):
        self.rules(COMMAND_RULE)
        self.approve()
        self.data_file("results/summary.csv")
        self.runner.reply = lambda argv: glia.RunResult(0, claude_json(turns=4, usd=0.31, tokens=(1000, 200, 50, 5)), "")
        (entry,) = self.tick()
        self.assertEqual((entry["status"], entry["turns"], entry["tokens"], entry["usd"]), ("done", 4, 1255, 0.31))
        argv = self.runner.calls[0]["argv"]
        self.assertEqual(argv[2], "/neuroflow:data-analyze summarise results/summary.csv")
        self.assertEqual(self.runner.calls[0]["cwd"], self.root)
        machine = glia.read_jsonl(self.home / ".neuroflow" / "glia" / "usage.jsonl")
        self.assertEqual(machine[0]["usd"], 0.31)

    def test_parse_survives_a_list_and_garbage(self):
        listed = json.dumps([{"type": "system"}, json.loads(claude_json(turns=2))])
        self.assertEqual(glia.parse_claude_json(listed)["turns"], 2)
        self.assertEqual(glia.parse_claude_json("not json")["subtype"], "unparsed")


class UsageLimitTest(Base):
    def test_detection(self):
        self.assertEqual(glia.usage_limit_reset("Claude AI usage limit reached|1764100800", WED_NOON, UTC), 1764100800.0)
        three_pm = datetime(2026, 11, 25, 15, 0, tzinfo=UTC).timestamp()
        self.assertEqual(glia.usage_limit_reset("5-hour limit reached ∙ resets 3pm", WED_NOON, UTC), three_pm)
        nine = datetime(2026, 11, 26, 9, 30, tzinfo=UTC).timestamp()
        self.assertEqual(glia.usage_limit_reset("Usage limit reached. Your limit resets at 09:30.", WED_NOON, UTC), nine)
        self.assertEqual(glia.usage_limit_reset("You are out of extra usage", WED_NOON, UTC), WED_NOON + glia.USAGE_WAIT_FALLBACK)
        self.assertIsNone(glia.usage_limit_reset("Error: file not found", WED_NOON, UTC))
        self.assertIsNone(glia.usage_limit_reset("", WED_NOON, UTC))

    def test_glia_waits_for_the_reset_and_the_job_stays_queued(self):
        self.rules(COMMAND_RULE)
        self.approve()
        glia.register_project(self.ctx, self.root)
        self.data_file("results/a.csv")
        self.runner.reply = lambda argv: (glia.RunResult(0, json.dumps({"type": "result", "subtype": "success", "auth": True, "loggedIn": True}), "")
                                          if "auth" in argv else
                                          glia.RunResult(1, claude_json(ok=False, subtype="error_during_execution",
                                                                        text="Claude AI usage limit reached|%d" % (WED_NOON + 7200)), ""))
        (entry,) = glia.tick(self.ctx)
        self.assertEqual(entry["status"], "usage-limit")
        self.assertNotIn("results/a.csv", self.state()["units"].get("summarise", {}))
        self.assertEqual(glia.build_status(self.ctx, self.root)["usage_wait_until"], glia.iso(WED_NOON + 7200))
        self.clock.t += 3600
        self.assertEqual(glia.tick(self.ctx), [])
        self.clock.t += 3601
        self.runner.reply = lambda argv: glia.RunResult(0, claude_json(), "")
        self.assertEqual([e["status"] for e in glia.tick(self.ctx)], ["done"])


class LimitsTest(Base):
    def lim(self, metric, max_, per, scope="project", on_hit="wait"):
        return glia.Limit(metric, float(max_), per, scope, on_hit, "rules.json")

    def entries(self, *pairs, rule="r"):
        return [{"ts": WED_NOON - age, "rule": rule, "turns": 5, "tokens": 1000, "usd": 1.0, "minutes": 10, "files": 2} for age in pairs]

    def test_calendar_periods_in_local_time(self):
        self.assertEqual(glia.window_start("day", WED_NOON, UTC), datetime(2026, 11, 25, tzinfo=UTC).timestamp())
        self.assertEqual(glia.window_start("week", WED_NOON, UTC), datetime(2026, 11, 23, tzinfo=UTC).timestamp())
        self.assertEqual(glia.window_start("month", WED_NOON, UTC), datetime(2026, 11, 1, tzinfo=UTC).timestamp())
        self.assertEqual(glia.window_end("month", WED_NOON, UTC), datetime(2026, 12, 1, tzinfo=UTC).timestamp())
        dec = datetime(2026, 12, 15, tzinfo=UTC).timestamp()
        self.assertEqual(glia.window_end("month", dec, UTC), datetime(2027, 1, 1, tzinfo=UTC).timestamp())
        self.assertEqual(glia.window_end("week", WED_NOON, UTC), datetime(2026, 11, 30, tzinfo=UTC).timestamp())

    def test_every_metric_and_period(self):
        # Entries 1 h, 13 h (yesterday), 3 days (Sunday, last week) and 30 days (last month) ago.
        entries = self.entries(3600, 13 * 3600, 3 * 86400, 30 * 86400)
        expect = {"day": 1, "5h": 1, "24h": 2, "week": 2, "7d": 3, "month": 3}
        for per, count in expect.items():
            for metric, each in (("runs", 1), ("turns", 5), ("tokens", 1000), ("usd", 1.0), ("minutes", 10), ("files", 2)):
                self.assertEqual(glia.used(self.lim(metric, 1, per), entries, WED_NOON, UTC), count * each, (metric, per))

    def test_rolling_and_calendar_free_times(self):
        entries = self.entries(3 * 3600, 3600)
        hit = self.lim("runs", 2, "5h")
        self.assertEqual(glia.free_at(hit, entries, WED_NOON, UTC), WED_NOON - 3 * 3600 + 5 * 3600)
        self.assertEqual(glia.free_at(self.lim("runs", 2, "day"), entries, WED_NOON, UTC), datetime(2026, 11, 26, tzinfo=UTC).timestamp())

    def test_scopes(self):
        project = self.entries(60, rule="a") + self.entries(120, rule="b")
        machine = project + self.entries(180, rule="other-project")
        self.assertEqual(len(glia.entries_for(self.lim("runs", 1, "day", "rule"), project, machine, "a")), 1)
        self.assertEqual(len(glia.entries_for(self.lim("runs", 1, "day", "project"), project, machine, "a")), 2)
        self.assertEqual(len(glia.entries_for(self.lim("runs", 1, "day", "machine"), project, machine, "a")), 3)

    def test_check_limits_hits_caps_and_warnings(self):
        entries = self.entries(60, 120)
        v = glia.check_limits([self.lim("runs", 2, "day")], entries, entries, "r", 1, WED_NOON, UTC)
        self.assertFalse(v.go)
        v = glia.check_limits([self.lim("runs", 2, "day", on_hit="warn")], entries, entries, "r", 1, WED_NOON, UTC)
        self.assertTrue(v.go)
        self.assertTrue(v.warnings)
        caps = glia.check_limits([self.lim("usd", 5, "day"), self.lim("usd", 1.5, "run"), self.lim("turns", 20, "week"),
                                  self.lim("minutes", 45, "24h")], entries, entries, "r", 1, WED_NOON, UTC).caps
        self.assertEqual(caps, {"usd": 1.5, "turns": 10.0, "minutes": 25.0})
        v = glia.check_limits([self.lim("files", 3, "run", on_hit="pause")], [], [], "r", 4, WED_NOON, UTC)
        self.assertFalse(v.go)

    def test_limits_come_from_every_source(self):
        self.user("glia: on\nglia_limits:\n  - metric: usd\n    max: 20\n    per: month\n")
        rule = {**SCRIPT_RULE, "limits": [{"metric": "runs", "max": 3, "per": "day"}]}
        found = glia.limits_for(glia.user_yaml(self.ctx), {"limits": [{"metric": "minutes", "max": 60, "per": "24h"}]}, rule)
        self.assertEqual([(lim.source, lim.scope, lim.metric, lim.max) for lim in found],
                         [("user.yaml", "machine", "usd", 20.0), ("rules.json", "project", "minutes", 60.0), ("rule intake-qc", "rule", "runs", 3.0)])

    def run_with(self, limits, n_files=3):
        self.rules({**SCRIPT_RULE, "limits": limits})
        self.approve()
        for i in range(n_files):
            self.data_file(f"sourcedata/sub-0{i}/eeg/run.xdf")
        return self.tick()

    def test_on_hit_wait(self):
        out = self.run_with([{"metric": "runs", "max": 2, "per": "day", "on_hit": "wait"}])
        self.assertEqual([e["status"] for e in out], ["done", "done", "waiting"])
        status = glia.build_status(self.ctx, self.root)
        self.assertEqual(status["rules"][0]["state"], "limit-wait")
        self.assertEqual([lim["used"] for lim in status["limits"]], [2])
        self.assertEqual(self.tick(), [], "still waiting")
        self.clock.t += 86400
        self.assertEqual([e["status"] for e in self.tick()], ["done"])

    def test_on_hit_pause(self):
        out = self.run_with([{"metric": "runs", "max": 1, "per": "day", "on_hit": "pause"}])
        self.assertEqual([e["status"] for e in out], ["done", "paused"])
        self.assertIn("intake-qc", self.state()["paused"])
        self.clock.t += 86400
        self.assertEqual(self.tick(), [], "a pause waits for a person, not for the clock")
        self.cli("resume", "--rule", "intake-qc")
        self.assertEqual([e["status"] for e in self.tick()], ["done", "paused"], "one more run, then the next day's limit")

    def test_on_hit_pause_at_project_and_machine_scope(self):
        self.run_with([{"metric": "runs", "max": 1, "per": "week", "scope": "project", "on_hit": "pause"}], n_files=2)
        self.assertIn("project", self.state()["paused"])
        self.cli("resume")
        self.rules({**SCRIPT_RULE, "limits": [{"metric": "runs", "max": 1, "per": "week", "scope": "machine", "on_hit": "pause"}]})
        self.approve()
        self.tick()
        self.assertTrue(glia.machine_state(self.ctx).get("paused"))
        glia.register_project(self.ctx, self.root)
        self.assertEqual(glia.tick(self.ctx), [])

    def test_on_hit_warn(self):
        out = self.run_with([{"metric": "runs", "max": 1, "per": "day", "on_hit": "warn"}])
        self.assertEqual([e["status"] for e in out], ["done", "done", "done"])
        self.assertTrue(glia.build_status(self.ctx, self.root)["warnings"])

    def test_mid_run_caps_reach_the_command_line_and_the_timeout(self):
        rule = {**COMMAND_RULE, "limits": [{"metric": "turns", "max": 8, "per": "run"}, {"metric": "usd", "max": 2, "per": "day"},
                                           {"metric": "minutes", "max": 15, "per": "run"}]}
        self.rules(rule)
        self.approve()
        self.data_file("results/a.csv")
        self.data_file("results/b.csv")
        self.runner.reply = lambda argv: glia.RunResult(0, claude_json(usd=1.25), "", seconds=120)
        self.tick()
        first, second = (c["argv"] for c in self.runner.calls)
        self.assertEqual(first[first.index("--max-turns") + 1], "8")
        self.assertEqual(first[first.index("--max-budget-usd") + 1], "2.00")
        self.assertEqual(second[second.index("--max-budget-usd") + 1], "0.75", "what the day has left")
        self.assertEqual(self.runner.calls[0]["timeout"], 15 * 60)
        runs = glia.read_jsonl(self.root / ".neuroflow" / "glia" / "local" / "runs.jsonl")
        self.assertEqual(runs[0]["minutes"], 2.0)

    def test_a_run_stopped_by_its_cap_is_a_limit_and_a_per_run_token_limit_pauses(self):
        self.rules({**COMMAND_RULE, "limits": [{"metric": "tokens", "max": 500, "per": "run", "on_hit": "pause"}]})
        self.approve()
        self.data_file("results/a.csv")
        self.runner.reply = lambda argv: glia.RunResult(1, claude_json(ok=False, subtype="error_max_turns", tokens=(900, 0, 0, 0)), "")
        (entry,) = self.tick()
        self.assertEqual(entry["status"], "limit")
        self.assertIn("summarise", self.state()["paused"])

    def test_timeout_is_a_limit(self):
        self.rules({**SCRIPT_RULE, "timeout_minutes": 1})
        self.approve()
        self.data_file("sourcedata/sub-01/eeg/run.xdf")
        self.runner.reply = lambda argv: glia.RunResult(-1, "", "", timed_out=True, seconds=60)
        (entry,) = self.tick()
        self.assertEqual((entry["status"], entry["error"]), ("limit", "stopped after 1 minutes"))


class StatusTest(Base):
    def test_status_and_since_seen(self):
        self.rules(SCRIPT_RULE)
        self.approve()
        self.data_file("sourcedata/sub-01/eeg/a.xdf")
        self.data_file("sourcedata/sub-02/eeg/b.xdf")
        replies = iter([glia.RunResult(0, "", ""), glia.RunResult(2, "", "boom")])
        self.runner.reply = lambda argv: next(replies)
        self.tick()
        status = glia.read_json(self.root / ".neuroflow" / "glia" / "local" / "status.json", {})
        self.assertEqual(status["glia_status"], 1)
        self.assertEqual(status["since_seen"], {"done": 1, "recovered": 0, "failed": 1, "usd": 0.0})
        self.assertEqual(status["last_error"]["message"], "boom")
        self.assertEqual([r["status"] for r in status["recent"]], ["done", "failed"])
        self.assertFalse(status["service"]["running"])
        code, out = self.cli("status", "--since-seen")
        self.assertEqual(code, 1, "a failure since the last look needs attention")
        self.assertTrue(any("failed run" in line for line in out["attention"]))
        self.clock.t += 10
        code, out = self.cli("status", "--since-seen")
        self.assertEqual(out["since_seen"], {"done": 0, "recovered": 0, "failed": 0, "usd": 0.0})

    def test_running_job_queue_and_heartbeat(self):
        self.rules(SCRIPT_RULE)
        self.approve()
        self.data_file("sourcedata/sub-01/eeg/a.xdf")
        self.data_file("sourcedata/sub-02/eeg/b.xdf", age=5)
        glia.write_json(self.home / ".neuroflow/glia/heartbeat.json", {"ts": self.clock.t - 30, "interval": 60, "pid": -1})
        state = self.state()
        state["running"] = {"job": "j", "rule": "intake-qc", "unit": "x", "since": glia.iso(self.clock.t)}
        glia.save_state(self.root, state)
        status = glia.build_status(self.ctx, self.root)
        self.assertTrue(status["service"]["running"])
        self.assertEqual(status["running"]["rule"], "intake-qc")
        self.assertEqual((status["queued"], status["settling"]), (1, 1))

    def test_auth_is_checked_daily_and_an_expiring_login_is_reported(self):
        expires = glia.iso(WED_NOON + 3 * 86400)
        self.runner.reply = lambda argv: glia.RunResult(0, json.dumps({"loggedIn": True, "authMethod": "claude.ai", "loginExpiresAt": expires}), "")
        info = glia.check_auth(self.ctx)
        self.assertEqual((info["logged_in"], info["expiring"], info["expires_at"]), (True, True, expires))
        self.assertEqual(self.runner.calls[0]["argv"][-3:], ["auth", "status", "--json"])
        glia.check_auth(self.ctx)
        self.assertEqual(len(self.runner.calls), 1, "once a day")
        self.clock.t += 86401
        glia.check_auth(self.ctx)
        self.assertEqual(len(self.runner.calls), 2)
        self.rules(SCRIPT_RULE)
        self.assertTrue(any("login expires" in line for line in glia.attention(glia.build_status(self.ctx, self.root))))


class KillSwitchTest(Base):
    def setUp(self):
        super().setUp()
        self.rules(SCRIPT_RULE)
        self.approve()
        self.data_file("sourcedata/sub-01/eeg/a.xdf")
        glia.register_project(self.ctx, self.root)

    def test_machine_stop(self):
        with redirect_stdout(io.StringIO()):
            self.assertEqual(glia.main(["stop"], self.ctx), 0)
        self.assertTrue((self.home / ".neuroflow" / "glia" / "STOP").exists())
        self.assertEqual(glia.tick(self.ctx), [])
        self.assertTrue(glia.build_status(self.ctx, self.root)["stopped"])
        self.cli("resume", "--machine")
        self.assertEqual(len(glia.tick(self.ctx)), 1)

    def test_project_stop_and_the_running_job_sees_it(self):
        seen = []

        def reply(argv):
            seen.append(self.runner.calls[-1]["should_stop"]())
            return glia.RunResult(0, "", "")
        self.runner.reply = reply
        glia.tick(self.ctx)
        self.assertEqual(seen, [False])
        self.data_file("sourcedata/sub-02/eeg/b.xdf")
        self.cli("stop")
        self.assertTrue((self.root / ".neuroflow" / "glia" / "local" / "STOP").exists())
        self.assertEqual(glia.tick(self.ctx), [])
        self.assertTrue(glia.stopped(self.ctx, self.root))
        self.cli("resume")
        self.assertEqual(len(glia.tick(self.ctx)), 1)

    def test_a_stopped_run_is_recorded(self):
        self.runner.reply = lambda argv: glia.RunResult(-1, "", "", stopped=True)
        (entry,) = glia.tick(self.ctx)
        self.assertEqual((entry["status"], entry["error"]), ("failed", "stopped by the kill switch"))


class DefaultRunnerTest(unittest.TestCase):
    """The real runner on a harmless child process (Python itself, never claude)."""

    def test_output_log_and_the_kill_switch(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "job.log"
            done = glia.default_runner([sys.executable, "-c", "import sys; print('hi'); sys.stderr.write('warn')"], Path(tmp), 60, None, None, log)
            self.assertEqual((done.code, done.stdout.strip()), (0, "hi"))
            self.assertIn("warn", log.read_text(encoding="utf-8"))
            killed = glia.default_runner([sys.executable, "-c", "import time; time.sleep(60)"], Path(tmp), 60, None, lambda: True, None)
            self.assertTrue(killed.stopped)
            self.assertLess(killed.seconds, 30)
            slow = glia.default_runner([sys.executable, "-c", "import time; time.sleep(60)"], Path(tmp), 0.5, None, None, None)
            self.assertTrue(slow.timed_out)


class InstallTest(Base):
    def test_plans_per_os_are_generated_not_run(self):
        launcher = self.home / ".neuroflow" / "glia" / "launcher.py"
        win = glia.install_plan("win32", self.home, r"C:\Python\pythonw.exe", launcher)
        # The per-user Run key: no administrator needed, unlike a Task Scheduler logon trigger.
        self.assertEqual(win["install"], [["reg", "add", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run", "/v",
                                           "neuroflow-glia", "/t", "REG_SZ", "/d",
                                           f'"C:\\Python\\pythonw.exe" "{launcher}" run --service', "/f"]])
        self.assertEqual(win["start"], [r"C:\Python\pythonw.exe", str(launcher), "run", "--service"])
        self.assertEqual(win["uninstall"][0], ["reg", "delete", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                                               "/v", "neuroflow-glia", "/f"])
        self.assertEqual(win["uninstall"][1], ["schtasks", "/Delete", "/TN", "neuroflow-glia", "/F"], "an earlier install's task")
        self.assertFalse(any("ONLOGON" in step for step in win["install"]))
        linux = glia.install_plan("linux", self.home, "/usr/bin/python3", launcher)
        (unit, body), = linux["files"].items()
        self.assertTrue(unit.endswith(os.path.join(".config", "systemd", "user", "neuroflow-glia.service")))
        self.assertIn(f'ExecStart="/usr/bin/python3" {glia.systemd_quote(str(launcher))} run --service', body)
        self.assertIn(["systemctl", "--user", "enable", "--now", "neuroflow-glia.service"], linux["install"])
        mac = glia.install_plan("darwin", self.home, "/usr/bin/python3", launcher)
        (plist, body), = mac["files"].items()
        self.assertTrue(plist.endswith("org.neuroflow.glia.plist"))
        self.assertIn("<key>RunAtLoad</key><true/>", body)
        self.assertEqual(mac["install"], [["launchctl", "load", "-w", plist]])

    def test_service_python_prefers_pythonw_on_windows(self):
        folder = self.home / "py"
        folder.mkdir()
        (folder / "python.exe").write_text("", encoding="utf-8")
        self.assertEqual(glia.service_python("win32", str(folder / "python.exe")), str(folder / "python.exe"))
        (folder / "pythonw.exe").write_text("", encoding="utf-8")
        self.assertEqual(glia.service_python("win32", str(folder / "python.exe")), str(folder / "pythonw.exe"))
        self.assertEqual(glia.service_python("linux", "/usr/bin/python3"), "/usr/bin/python3")

    def test_a_launcher_python_takes_the_base_interpreters_pythonw(self):
        # uv's, pyenv's or the py launcher's python.exe has no pythonw.exe beside it: the service would open a console
        # window at every logon. The base interpreter (sys.base_prefix) has one.
        shim, base = self.home / "bin", self.home / "cpython"
        shim.mkdir()
        base.mkdir()
        (shim / "python.exe").write_text("", encoding="utf-8")
        self.assertEqual(glia.service_python("win32", str(shim / "python.exe"), str(base)), str(shim / "python.exe"))
        (base / "pythonw.exe").write_text("", encoding="utf-8")
        self.assertEqual(glia.service_python("win32", str(shim / "python.exe"), str(base)), str(base / "pythonw.exe"))
        (shim / "pythonw.exe").write_text("", encoding="utf-8")
        self.assertEqual(glia.service_python("win32", str(shim / "python.exe"), str(base)), str(shim / "pythonw.exe"))
        self.assertEqual(glia.service_python("darwin", "/opt/py/bin/python3", "/opt/py"), "/opt/py/bin/python3")

    def test_paths_with_spaces_and_markup_survive_every_service_file(self):
        home = PurePosixPath("/home/Jo Doe & Co")  # a Linux or macOS home, whatever runs the test
        launcher = home / ".neuroflow" / "glia" / "launcher.py"
        python = "/opt/My Python 100%/bin/python3"
        (unit, body), = glia.install_plan("linux", home, python, launcher)["files"].items()
        exec_line = next(line for line in body.splitlines() if line.startswith("ExecStart="))
        self.assertEqual(exec_line, f'ExecStart="/opt/My Python 100%%/bin/python3" "{launcher}" run --service')
        self.assertEqual(glia.systemd_quote('a "b" \\c $HOME'), '"a \\"b\\" \\\\c $$HOME"')
        (plist, body), = glia.install_plan("darwin", home, python, launcher)["files"].items()
        import xml.etree.ElementTree as ET
        root = ET.fromstring(body.split("\n", 2)[2])  # past the XML declaration and the DOCTYPE
        args = [node.text for node in root.iter("string")]
        self.assertEqual(args[1:5], [python, str(launcher), "run", "--service"])  # after the label

    def test_install_starts_the_windows_service_now_and_uninstall_ends_it(self):
        started = []
        self.ctx.platform = "win32"
        self.ctx.spawn = lambda argv, cwd: started.append((argv, cwd))
        code, _ = self.cli("install")
        self.assertEqual(code, 0)
        self.assertEqual(len(started), 1, "started at once, not at the next logon")
        self.assertEqual(started[0][0][-2:], ["run", "--service"])
        self.assertEqual(self.runner.calls[0]["argv"][:2], ["reg", "add"])
        self.assertEqual(glia.read_json(self.home / ".neuroflow" / "glia" / "service.json", {})["kind"], "run-key")
        # A fresh heartbeat: a loop already runs, so a second install starts none.
        glia.write_json(self.home / ".neuroflow" / "glia" / "heartbeat.json", {"ts": self.ctx.now(), "pid": -1, "interval": 60})
        self.cli("install")
        self.assertEqual(len(started), 1)
        with redirect_stdout(io.StringIO()):
            self.assertEqual(glia.main(["uninstall", "--json"], self.ctx), 0)  # the machine's service, not --project
        self.assertFalse((self.home / ".neuroflow" / "glia" / "service.json").exists())
        self.assertEqual(self.runner.calls[-2]["argv"][:2], ["reg", "delete"])

    def test_the_installed_service_ends_soon_after_uninstall(self):
        gdir = self.home / ".neuroflow" / "glia"
        gdir.mkdir(parents=True, exist_ok=True)
        glia.write_json(gdir / "service.json", {"kind": "run-key"})
        naps = []

        def sleep(seconds):
            naps.append(seconds)
            if len(naps) == 3:
                (gdir / "service.json").unlink()  # uninstall, mid-wait

        self.ctx.sleep = sleep
        code, _ = self.cli("run", "--service", "--interval", "60")
        self.assertEqual(code, 0)
        self.assertEqual(naps, [glia.SERVICE_POLL] * 3, "it noticed within one poll, not after the whole interval")

    def test_a_loop_started_by_hand_ignores_service_json(self):
        naps = []

        def sleep(seconds):
            naps.append(seconds)
            if len(naps) >= 2:
                raise KeyboardInterrupt

        self.ctx.sleep = sleep
        with self.assertRaises(KeyboardInterrupt):
            self.cli("run", "--interval", "5")
        self.assertEqual(len(naps), 2, "no service.json and no --service: the loop keeps going")

    def test_localized_windows_messages_stay_legible(self):
        message = "Přístup byl odepřen."
        self.assertEqual(glia.decode_output(message.encode("utf-8")), message)
        if sys.platform == "win32":
            self.assertEqual(glia.decode_output(message.encode("oem", "replace")), message.encode("oem", "replace").decode("oem"))

    def test_install_and_uninstall_through_the_injected_runner(self):
        code, out = self.cli("install", "--dry-run")
        self.assertEqual((code, self.runner.calls), (0, []), "a dry run runs nothing")
        code, out = self.cli("install")
        self.assertEqual(code, 0, out)
        self.assertEqual([c["argv"][:3] for c in self.runner.calls], [["systemctl", "--user", "daemon-reload"], ["systemctl", "--user", "enable"]])
        self.assertTrue((self.home / ".neuroflow/glia/launcher.py").is_file())
        self.assertTrue((self.home / ".config/systemd/user/neuroflow-glia.service").is_file())
        self.assertEqual(glia.read_json(self.home / ".neuroflow/glia/service.json", {})["kind"], "systemd")
        with redirect_stdout(io.StringIO()):
            self.assertEqual(glia.main(["uninstall"], self.ctx), 0)
        self.assertFalse((self.home / ".config/systemd/user/neuroflow-glia.service").exists())
        self.assertFalse((self.home / ".neuroflow/glia/service.json").exists())

    def test_uninstall_project_only_stops_watching_it(self):
        glia.register_project(self.ctx, self.root)
        self.cli("uninstall", "--project", str(self.root))
        self.assertEqual(glia.projects(self.ctx), [])
        self.assertEqual(self.runner.calls, [])


class LauncherTest(Base):
    def plugin(self, where: Path) -> Path:
        script = where / "skills" / "phase-glia" / "scripts" / "glia.py"
        script.parent.mkdir(parents=True)
        script.write_text("", encoding="utf-8")
        return where

    def test_the_install_record_wins(self):
        config = self.home / ".claude"
        old = self.plugin(config / "plugins" / "cache" / "neuroflow" / "neuroflow" / "0.2.31")
        new = self.plugin(config / "plugins" / "cache" / "neuroflow" / "neuroflow" / "0.2.32")
        record = {"version": 2, "plugins": {"neuroflow@neuroflow": [
            {"scope": "project", "installPath": str(old), "lastUpdated": "2026-11-27T00:00:00Z"},
            {"scope": "user", "installPath": str(new), "lastUpdated": "2026-11-20T00:00:00Z"}],
            "other@x": [{"scope": "user", "installPath": str(old)}]}}
        (config / "plugins" / "installed_plugins.json").write_text(json.dumps(record), encoding="utf-8")
        self.assertEqual(glia.find_plugin_root(self.home, {}), new)

    def test_cache_then_the_recorded_folder(self):
        config = self.home / ".claude"
        self.plugin(config / "plugins" / "cache" / "neuroflow" / "neuroflow" / "0.2.9")
        newest = self.plugin(config / "plugins" / "cache" / "neuroflow" / "neuroflow" / "0.2.10")
        self.assertEqual(glia.find_plugin_root(self.home, {}), newest)
        moved = self.home / "elsewhere"
        self.assertIsNone(glia.find_plugin_root(moved, {}))
        dev = self.plugin(self.home / "dev-copy")
        glia.write_json(moved / ".neuroflow" / "glia" / "launcher.json", {"plugin_root": str(dev)})
        self.assertEqual(glia.find_plugin_root(moved, {}), dev)
        self.assertEqual(glia.find_plugin_root(self.home / "x", {"CLAUDE_CONFIG_DIR": str(config)}), newest)

    def test_the_generated_launcher_finds_the_plugin(self):
        plugin = self.plugin(self.home / ".claude" / "plugins" / "cache" / "neuroflow" / "neuroflow" / "0.2.32")
        launcher = self.home / ".neuroflow" / "glia" / "launcher.py"
        launcher.parent.mkdir(parents=True)
        launcher.write_text(glia.launcher_text(), encoding="utf-8")
        env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CONFIG_DIR"}
        proc = subprocess.run([sys.executable, str(launcher), "--print-root"], capture_output=True, text=True, env=env, timeout=60)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(Path(proc.stdout.strip()), plugin)


class LogsTest(Base):
    def test_logs(self):
        self.rules(SCRIPT_RULE)
        self.approve()
        self.data_file("sourcedata/sub-01/eeg/a.xdf")
        (entry,) = self.tick()
        code, out = self.cli("logs")
        self.assertEqual((code, out["runs"][0]["job"]), (0, entry["job"]))
        self.assertEqual(self.cli("logs", entry["job"])[0], 0)
        self.assertEqual(self.cli("logs", "../../etc")[0], 2)


if __name__ == "__main__":
    unittest.main()
