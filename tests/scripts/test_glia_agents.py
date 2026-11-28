"""Tests for glia's always-on agents (skills/phase-glia/scripts/glia_agent.py, run as `glia.py agent …` and by the
service loop). Local bare repositories stand in for the remotes, a temporary folder for the home, a fake clock and an
injected runner for claude: no real `claude -p`, no network, never the real ~/.neuroflow."""

import importlib.util
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "skills" / "phase-glia" / "scripts" / "glia.py"
SPEC = importlib.util.spec_from_file_location("glia_for_agents", SCRIPT)
glia = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = glia
SPEC.loader.exec_module(glia)
agents = glia.agents_module()

UTC = timezone.utc
WED_NOON = datetime(2026, 11, 25, 12, 0, tzinfo=UTC).timestamp()  # a Wednesday
NAME = "glia-nightly"
IDENTITY = ["-c", "user.name=Test Person", "-c", "user.email=person@example.org", "-c", "commit.gpgsign=false"]

REPORT = """I looked at it.

## Outcome
question

## Summary
Counted the files: 3 recordings.

## Open questions
- Which threshold should the QC use?

## Follow-up tasks
- none

## For the meeting
none

## Blocked because
none
"""


def git(cwd, *args, check=True):
    proc = subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, text=True, encoding="utf-8",
                          errors="replace", stdin=subprocess.DEVNULL)
    if check and proc.returncode != 0:
        raise AssertionError(f"git {' '.join(args)} failed: {proc.stderr}")
    return proc.stdout.strip()


class Clock:
    def __init__(self, now):
        self.t = now

    def __call__(self):
        return self.t


def claude_json(text=REPORT, turns=4, usd=0.31, ok=True, subtype="success"):
    return json.dumps({"type": "result", "subtype": subtype, "is_error": not ok, "num_turns": turns, "result": text,
                       "total_cost_usd": usd, "usage": {"input_tokens": 100, "output_tokens": 40}})


class FakeRunner:
    """Answers claude (auth status and -p runs). `during(argv, cwd)` runs inside a -p call; `text` is its answer."""

    def __init__(self):
        self.calls = []
        self.during = None
        self.reply = lambda argv: glia.RunResult(0, claude_json(), "", seconds=30.0)

    def __call__(self, argv, cwd, timeout, env=None, should_stop=None, log_path=None):
        if "auth" in argv:
            return glia.RunResult(0, json.dumps({"loggedIn": True, "authMethod": "claude.ai"}), "")
        self.calls.append({"argv": list(argv), "cwd": Path(cwd), "timeout": timeout, "env": env})
        if self.during:
            self.during(argv, Path(cwd))
        return self.reply(argv)

    @property
    def prompts(self):
        return [c["argv"][c["argv"].index("-p") + 1] for c in self.calls]


class Base(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.base = Path(self._tmp.name).resolve()
        self.home = self.base / "home"
        (self.home / ".neuroflow").mkdir(parents=True)
        self.user("glia: on\nglia_host: lab-server\nflowie_handle: alice\n")
        self.clock = Clock(WED_NOON)
        self.runner = FakeRunner()
        self.ctx = glia.Ctx(home=self.home, now=self.clock, sleep=lambda s: None, runner=self.runner, tz=UTC,
                            platform="linux", env={"PATH": ""})
        self.remote = self.base / "remote.git"
        subprocess.run(["git", "init", "-q", "--bare", str(self.remote)], check=True)
        git(self.remote, "symbolic-ref", "HEAD", "refs/heads/main")

    def tearDown(self):
        agents._workers.clear()
        self._tmp.cleanup()

    def user(self, text):
        (self.home / ".neuroflow" / "user.yaml").write_text(text, encoding="utf-8")

    def cli(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = glia.main(["agent", *argv, "--json"], self.ctx)
        text = out.getvalue().strip()
        return code, (json.loads(text) if text.startswith(("{", "[")) else text + err.getvalue())

    def make(self, *extra):
        code, data = self.cli("new", "--name", NAME, "--dir", str(self.base / "src"), "--description", "Nightly helper",
                              "--remote", str(self.remote), *extra)
        self.assertEqual(code, 0, data)
        return data

    def deploy(self, *extra):
        code, data = self.cli("deploy", "--name", NAME, "--repo", str(self.remote), *extra)
        self.assertEqual(code, 0, data)
        return data

    def viewer(self, name="viewer"):
        path = self.base / name
        if not path.exists():
            subprocess.run(["git", "clone", "-q", str(self.remote), str(path)], check=True, capture_output=True)
            git(path, "config", "user.name", "Test Person")
            git(path, "config", "user.email", "person@example.org")
        return path

    def send(self, title, *extra, viewer="viewer"):
        code, data = self.cli("send", "--dir", str(self.viewer(viewer)), "--title", title, *extra)
        self.assertEqual(code, 0, data)
        return data["id"]

    def edit(self, rel, text, message="edit"):
        """The person changes a file of the glia's repository from their viewer clone, and pushes."""
        path = self.viewer()
        git(path, "pull", "-q", "--rebase")
        (path / rel).parent.mkdir(parents=True, exist_ok=True)
        (path / rel).write_bytes(text.encode("utf-8"))
        git(path, "add", "-A")
        git(path, *IDENTITY, "commit", "-q", "-m", message)
        git(path, "push", "-q", "origin", "HEAD")

    def remote_files(self):
        return set(git(self.remote, "ls-tree", "-r", "--name-only", "main").splitlines())

    def remote_text(self, rel):
        return git(self.remote, "show", f"main:{rel}")

    def beat(self):
        text = git(self.remote, "show", f"{agents.HEARTBEAT_REF}:heartbeat.json", check=False)
        return json.loads(text) if text else None

    def tick(self):
        code, data = self.cli("tick", "--name", NAME)
        self.assertIn(code, (0, 1), data)
        return data

    def clone(self):
        return agents.clone_dir(self.ctx, NAME)

    def set_config(self, **changes):
        text = (self.viewer() / "glia.md").read_text(encoding="utf-8")
        fm, body = agents.split(text)
        fields = {k: fm.get(k) for k in agents.CONFIG_KEYS if k in fm}
        fields.update(changes)
        self.edit("glia.md", agents.frontmatter_text(fields) + body, "glia.md changed")


class NewDeployTest(Base):
    def test_new_makes_the_layout(self):
        data = self.make()
        self.assertTrue(data["pushed"])
        src = self.base / "src"
        for rel in ("glia.md", "schedule.json", "memory.md", ".gitattributes", "inbox/.gitkeep", "done/.gitkeep",
                    "journal/.gitkeep"):
            self.assertTrue((src / rel).is_file(), rel)
        self.assertEqual((src / ".gitattributes").read_text(encoding="utf-8"), "journal/*.md merge=union\n")
        self.assertEqual(json.loads((src / "schedule.json").read_text(encoding="utf-8")), {"jobs": []})
        cfg, body, errors = agents.read_config(src)
        self.assertEqual(errors, [])
        self.assertEqual(cfg["name"], NAME)
        self.assertEqual(cfg["description"], "Nightly helper")
        self.assertEqual(cfg["tools"], ["Read", "Glob", "Grep", "Edit", "Write"])
        self.assertEqual(cfg["data"], "none")
        self.assertEqual(cfg["projects"], [])
        self.assertEqual([(lim["metric"], lim["max"], lim["per"]) for lim in cfg["limits"]],
                         [("turns", 30.0, "run"), ("usd", 2.0, "run"), ("usd", 10.0, "week")])
        self.assertIn("Standing instructions", body)
        self.assertEqual(git(src, "rev-list", "--count", "HEAD"), "1")
        self.assertIn("glia.md", self.remote_files())

    def test_new_refuses_a_folder_that_is_not_empty(self):
        (self.base / "full").mkdir()
        (self.base / "full" / "x.txt").write_text("x", encoding="utf-8")
        code, _ = self.cli("new", "--name", NAME, "--dir", str(self.base / "full"))
        self.assertEqual(code, 2)

    def test_deploy_registers(self):
        self.make()
        data = self.deploy()
        self.assertEqual(data["errors"], [])
        registry = json.loads((self.home / ".neuroflow" / "glia" / "agents.json").read_text(encoding="utf-8"))
        self.assertEqual([(a["name"], a["repo"], a["projects"]) for a in registry["agents"]], [(NAME, str(self.remote), {})])
        self.assertTrue((self.clone() / "glia.md").is_file())
        code, listed = self.cli("list")
        self.assertEqual(code, 0)
        self.assertEqual([a["name"] for a in listed["agents"]], [NAME])
        self.assertEqual(listed["agents"][0]["state"], "idle")

    def test_deploy_refuses_a_repository_of_another_name(self):
        self.make()
        code, data = self.cli("deploy", "--name", "other-glia", "--repo", str(self.remote))
        self.assertEqual(code, 1, data)
        self.assertFalse(agents.clone_dir(self.ctx, "other-glia").exists())
        self.assertEqual(agents.registry(self.ctx), [])

    def test_undeploy(self):
        self.make()
        self.deploy()
        code, data = self.cli("undeploy", "--name", NAME)
        self.assertEqual(code, 0, data)
        self.assertEqual(agents.registry(self.ctx), [])
        self.assertFalse(self.clone().exists())
        self.assertEqual(self.beat()["state"], "stopped")

    def test_bad_names_and_ids_give_exit_2(self):
        self.make()
        self.deploy()
        viewer = str(self.viewer())
        for argv in (["new", "--name", "Bad_Name", "--dir", str(self.base / "x")],
                     ["new", "--name", "-dash", "--dir", str(self.base / "y")],
                     ["deploy", "--name", "a" * 41, "--repo", str(self.remote)],
                     ["deploy", "--name", NAME, "--repo", str(self.remote), "--project", "no-equals-sign"],
                     ["undeploy", "--name", "not-deployed"],
                     ["tick", "--name", "not-deployed"],
                     ["tick", "--name", "UPPER"],
                     ["send", "--dir", viewer, "--title", "x", "--reply-to", "not-an-id"],
                     ["send", "--dir", viewer, "--title", "x", "--project", "../escape"],
                     ["send", "--dir", viewer, "--title", "x", "--from", "a b"],
                     ["send", "--dir", viewer, "--title", "x", "--object", "{not json"],
                     ["send", "--dir", viewer, "--title", "   "],
                     ["send", "--dir", str(self.base), "--title", "x"],
                     ["status", "--dir", str(self.base)]):
            code, _ = self.cli(*argv)
            self.assertEqual(code, 2, argv)


class SendTest(Base):
    def test_send_writes_an_inbox_file_and_pushes(self):
        self.make()
        obj = json.dumps({"kind": "task", "id": "plot-erps", "title": "Plot the ERPs"})
        tid = self.send("Count the new recordings", "--body", "How many files arrived today?", "--project", "study-a",
                        "--reply-to", "20261124-090000-earlier", "--object", obj)
        self.assertRegex(tid, r"^20261125-120000-count-the-new-recordings$")
        self.assertIn(f"inbox/{tid}.md", self.remote_files())
        fm, body = agents.split(self.remote_text(f"inbox/{tid}.md"))
        self.assertEqual(fm["id"], tid)
        self.assertEqual(fm["title"], "Count the new recordings")
        self.assertEqual(fm["from"], "alice")
        self.assertEqual(fm["at"], "2026-11-25T12:00:00Z")
        self.assertEqual(fm["project"], "study-a")
        self.assertEqual(fm["reply_to"], "20261124-090000-earlier")
        self.assertEqual(fm["object"], {"kind": "task", "id": "plot-erps", "title": "Plot the ERPs"})
        self.assertEqual(body.strip(), "How many files arrived today?")
        self.assertIn(f"glia: task {tid}", git(self.remote, "log", "-1", "--format=%s", "main"))

    def test_the_same_title_in_the_same_second_gets_its_own_id(self):
        self.make()
        first, second = self.send("Same"), self.send("Same")
        self.assertNotEqual(first, second)
        self.assertTrue(second.endswith("-same-2"))

    def test_two_senders_writing_different_inbox_files_merge_cleanly(self):
        self.make()
        a, b = self.viewer("viewer-a"), self.viewer("viewer-b")  # both cloned before either sends
        first = self.send("From the laptop", viewer="viewer-a")
        self.clock.t += 1
        second = self.send("From the lab", viewer="viewer-b")  # b is behind: its push is rejected, then rebased
        files = self.remote_files()
        self.assertIn(f"inbox/{first}.md", files)
        self.assertIn(f"inbox/{second}.md", files)
        self.assertEqual(git(b, "status", "--porcelain"), "")
        self.assertTrue(a.exists())


class RunTest(Base):
    def setUp(self):
        super().setUp()
        self.make()
        self.deploy()

    def test_one_tick_runs_the_task(self):
        tid = self.send("Count the new recordings", "--body", "How many files arrived today?")
        memory_before = (self.clone() / "memory.md").read_bytes()
        seen = {}

        def during(argv, cwd):
            seen["beat"] = self.beat()

        self.runner.during = during
        data = self.tick()
        self.assertEqual([(r["id"], r["status"], r["outcome"]) for r in data["ran"]], [(tid, "done", "question")])
        call = self.runner.calls[0]
        self.assertEqual(call["cwd"], agents.work_dir(self.ctx, NAME))
        argv = call["argv"]
        self.assertIn("Bash(git push:*)", argv)
        self.assertEqual(argv[argv.index("--max-turns") + 1], "30")
        self.assertEqual(argv[argv.index("--max-budget-usd") + 1], "2.00")
        self.assertNotIn("--bare", argv)
        prompt = self.runner.prompts[0]
        self.assertIn("Standing instructions", prompt)
        self.assertIn("How many files arrived today?", prompt)
        self.assertIn("## Outcome", prompt)
        self.assertEqual(seen["beat"]["state"], "working")
        self.assertEqual(seen["beat"]["task"]["id"], tid)
        files = self.remote_files()
        self.assertNotIn(f"inbox/{tid}.md", files)
        self.assertIn(f"done/{tid}.md", files)
        fm, body = agents.split(self.remote_text(f"done/{tid}.md"))
        self.assertEqual(fm["outcome"], "question")
        self.assertEqual(fm["title"], "Count the new recordings")
        self.assertEqual((fm["started"], fm["turns"], fm["usd"]), ("2026-11-25T12:00:00Z", "4", "0.31"))
        for section in ("## Summary", "## Open questions", "## Follow-up tasks", "## For the meeting", "## Blocked because"):
            self.assertIn(section, body)
        self.assertIn("Which threshold should the QC use?", body)
        journal = self.remote_text("journal/2026-11.md").splitlines()
        self.assertEqual(len(journal), 1)
        self.assertRegex(journal[0], rf"^- 2026-11-25T12:00Z done {tid}: Count the new recordings — question$")
        self.assertEqual(self.remote_text("memory.md").encode("utf-8") + b"\n", memory_before.replace(b"\r\n", b"\n"),
                         "the memory is unchanged (a CRLF checkout under autocrlf is the same text)")
        self.assertEqual(git(self.remote, "log", "-1", "--format=%s", "main"), f"glia: done {tid}")
        self.assertEqual(agents.ahead(self.clone()), 0)
        runs = glia.read_jsonl(agents.local_dir(self.ctx, NAME) / "runs.jsonl")
        self.assertEqual([(r["task"], r["status"], r["usd"]) for r in runs], [(tid, "done", 0.31)])
        self.assertEqual(glia.read_jsonl(self.home / ".neuroflow" / "glia" / "usage.jsonl")[-1]["agent"], NAME)
        self.assertEqual(self.beat()["state"], "idle")

    def test_one_task_per_tick_oldest_first(self):
        first = self.send("First")
        self.clock.t += 5
        second = self.send("Second")
        self.assertEqual([r["id"] for r in self.tick()["ran"]], [first])
        self.assertEqual([r["id"] for r in self.tick()["ran"]], [second])
        self.assertEqual(self.tick()["ran"], [])

    def test_the_run_may_rewrite_its_memory(self):
        self.send("Remember this")

        def during(argv, cwd):
            (cwd / "memory.md").write_text("# Memory\n\n- the lab server's QC folder is results/qc\n", encoding="utf-8")

        self.runner.during = during
        self.tick()
        self.assertIn("results/qc", self.remote_text("memory.md"))

    def test_a_reply_carries_the_earlier_result(self):
        first = self.send("Count the new recordings")
        self.tick()
        self.send("Use 50 uV", "--reply-to", first)
        self.tick()
        self.assertIn("Counted the files: 3 recordings.", self.runner.prompts[1])
        self.assertIn("Which threshold should the QC use?", self.runner.prompts[1])

    def test_the_heartbeat_is_one_parentless_commit_and_its_state_changes(self):
        self.tick()
        beat = self.beat()
        self.assertEqual((beat["name"], beat["machine"], beat["state"], beat["inbox"], beat["protocol"]),
                         (NAME, "lab-server", "idle", 0, 1))
        self.assertEqual(beat["version"], json.loads((ROOT / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8"))["version"])
        self.assertEqual(git(self.remote, "rev-list", "--count", agents.HEARTBEAT_REF), "1")
        self.send("Waiting")
        (self.home / ".neuroflow" / "glia" / "STOP").write_text("stop\n", encoding="utf-8")
        self.clock.t += 10
        self.tick()
        beat = self.beat()
        self.assertEqual((beat["state"], beat["inbox"]), ("stopped", 1))
        self.assertIn("kill switch", beat["warning"])
        self.assertEqual(git(self.remote, "rev-list", "--count", agents.HEARTBEAT_REF), "1")
        self.assertEqual(self.runner.calls, [])

    def test_a_schedule_job_runs_once_per_slot(self):
        self.edit("schedule.json", json.dumps({"jobs": [{"id": "hourly-check", "every": "hour", "at": "00:05",
                                                          "prompt": "Check the disk space."}]}))
        self.tick()  # 12:00: not yet due (12:05)
        self.assertEqual(self.runner.calls, [])
        self.clock.t += 6 * 60
        ran = self.tick()["ran"]
        self.assertEqual([r["status"] for r in ran], ["done"])
        self.assertTrue(ran[0]["id"].endswith("-hourly-check"))
        self.assertIn("Check the disk space.", self.runner.prompts[0])
        self.clock.t += 20 * 60
        self.assertEqual(self.tick()["ran"], [])
        self.clock.t += 60 * 60  # 13:26: the next hour's slot
        self.assertEqual(len(self.tick()["ran"]), 1)
        self.assertEqual(len(self.runner.calls), 2)
        done = [f for f in self.remote_files() if f.startswith("done/") and f.endswith(".md")]
        self.assertEqual(len(done), 2)

    def test_pause_and_glia_off(self):
        self.send("Not now")
        with redirect_stdout(io.StringIO()):
            glia.main(["pause", "--machine"], self.ctx)
        self.tick()
        self.assertEqual(self.runner.calls, [])
        self.assertEqual(self.beat()["state"], "paused")
        with redirect_stdout(io.StringIO()):
            glia.main(["resume", "--machine"], self.ctx)
        self.user("glia_host: lab-server\n")  # glia is off
        self.tick()
        self.assertEqual(self.runner.calls, [])
        self.assertIn("glia is off", self.beat()["warning"])
        self.user("glia: on\nglia_host: lab-server\n")
        self.assertEqual(len(self.tick()["ran"]), 1)

    def test_a_running_task_sees_the_kill_switch(self):
        self.send("Long one")
        fake = self.runner

        def runner(argv, cwd, timeout, env=None, should_stop=None, log_path=None):
            if "-p" not in argv:
                return fake(argv, cwd, timeout, env, should_stop, log_path)
            self.assertFalse(should_stop())
            (self.home / ".neuroflow" / "glia" / "STOP").write_text("stop", encoding="utf-8")
            self.assertTrue(should_stop())
            return glia.RunResult(-1, "", "", stopped=True, seconds=2.0)

        self.ctx.runner = runner
        ran = self.tick()["ran"]
        self.assertEqual([(r["status"], r["outcome"]) for r in ran], [("failed", "review")])
        _, body = agents.split(self.remote_text(f"done/{ran[0]['id']}.md"))
        self.assertIn("stopped by the kill switch", body)

    def test_limits_from_glia_md_are_respected(self):
        self.set_config(limits=[{"metric": "runs", "max": 1, "per": "day", "on_hit": "wait"},
                                {"metric": "turns", "max": 12, "per": "run"}])
        first = self.send("One")
        self.clock.t += 1
        self.send("Two")
        self.assertEqual([r["id"] for r in self.tick()["ran"]], [first])
        argv = self.runner.calls[0]["argv"]
        self.assertEqual(argv[argv.index("--max-turns") + 1], "12")
        data = self.tick()
        self.assertEqual(data["ran"], [])
        self.assertEqual(len(self.runner.calls), 1)
        self.assertIn("waiting until", self.beat()["warning"])
        self.clock.t += 24 * 3600  # the next day frees it
        self.assertEqual(len(self.tick()["ran"]), 1)

    def test_a_pause_limit_pauses_the_glia_until_resumed(self):
        self.set_config(limits=[{"metric": "usd", "max": 0.3, "per": "week", "on_hit": "pause"}])
        self.send("One")
        self.clock.t += 1
        self.send("Two")
        self.assertEqual(len(self.tick()["ran"]), 1)  # spends 0.31
        self.tick()
        self.assertEqual(len(self.runner.calls), 1)
        self.assertEqual(self.beat()["state"], "paused")
        with redirect_stdout(io.StringIO()):
            glia.main(["resume", "--machine"], self.ctx)
        self.tick()  # resumed, but the week's limit is still spent: paused again, nothing ran
        self.assertEqual(len(self.runner.calls), 1)

    def test_machine_limits_from_user_yaml_apply(self):
        self.user("glia: on\nglia_host: lab-server\nglia_limits:\n  - metric: runs\n    max: 0.5\n    per: day\n    on_hit: wait\n")
        glia.append_jsonl(self.home / ".neuroflow" / "glia" / "usage.jsonl", {"ts": self.clock.t - 60, "rule": "intake-qc", "status": "done"})
        self.send("One")
        self.tick()
        self.assertEqual(self.runner.calls, [])

    def test_a_usage_limit_keeps_the_task_in_the_inbox(self):
        tid = self.send("One")
        self.runner.reply = lambda argv: glia.RunResult(1, claude_json(text=f"Claude usage limit reached|{int(WED_NOON) + 3600}", ok=False,
                                                                       subtype="error"), "")
        ran = self.tick()["ran"]
        self.assertEqual([r["status"] for r in ran], ["usage-limit"])
        self.assertIn(f"inbox/{tid}.md", self.remote_files())
        self.assertNotIn(f"done/{tid}.md", self.remote_files())
        self.assertEqual(self.beat()["state"], "paused")

    def test_an_interrupted_run_is_recorded_not_rerun(self):
        tid = self.send("Cut short again")
        agents.update_state(self.ctx, NAME, lambda s: s.update(running={"id": tid, "title": "Cut short again", "started": glia.iso(self.clock.t),
                                                                         "pid": os.getpid(), "kind": "task"}))
        calls = len(self.runner.calls)
        self.tick()
        self.assertEqual(len(self.runner.calls), calls)
        fm, body = agents.split(self.remote_text(f"done/{tid}.md"))
        self.assertEqual(fm["outcome"], "blocked")
        self.assertIn("interrupted", body)
        self.assertNotIn(f"inbox/{tid}.md", self.remote_files())

    def test_a_task_file_it_cannot_read_is_blocked_and_removed(self):
        self.edit("inbox/not-a-task.md", "---\ntitle: x\n---\nbody\n")
        self.tick()
        self.assertEqual(self.runner.calls, [])
        self.assertIn("done/not-a-task.md", self.remote_files())
        self.assertNotIn("inbox/not-a-task.md", self.remote_files())

    def test_a_push_conflict_is_retried(self):
        first = self.send("First")
        later = {}

        def during(argv, cwd):  # someone sends a task while the glia works: its push is rejected once
            self.clock.t += 2
            later["id"] = self.send("Sent meanwhile", viewer="other-viewer")

        self.runner.during = during
        self.tick()
        files = self.remote_files()
        self.assertIn(f"done/{first}.md", files)
        self.assertIn(f"inbox/{later['id']}.md", files)
        self.assertEqual(agents.ahead(self.clone()), 0)
        self.assertIsNone(agents.load_state(self.ctx, NAME).get("sync_error"))

    def test_journal_lines_merge_by_union(self):
        self.assertEqual(git(self.clone(), "check-attr", "merge", "journal/2026-11.md"), "journal/2026-11.md: merge: union")

    def test_status_before_the_first_heartbeat(self):
        code, data = self.cli("status", "--dir", str(self.viewer()))
        self.assertEqual(code, 0, data)
        self.assertEqual((data["alive"], data["heartbeat"], data["inbox"], data["done"]), (False, None, [], []))

    def test_status_reads_alive_inbox_and_done(self):
        first = self.send("Count the new recordings")
        self.tick()
        self.clock.t += 5
        second = self.send("Next one", "--project", "study-a")
        code, data = self.cli("status", "--dir", str(self.viewer()))
        self.assertEqual(code, 0, data)
        self.assertEqual(data["name"], NAME)
        self.assertTrue(data["alive"])
        self.assertEqual(data["heartbeat"]["state"], "idle")
        self.assertEqual([(t["id"], t["project"]) for t in data["inbox"]], [(second, "study-a")])
        done = data["done"]
        self.assertEqual([(d["id"], d["outcome"]) for d in done], [(first, "question")])
        self.assertEqual(done[0]["questions"], ["Which threshold should the QC use?"])
        self.assertIn("3 recordings", done[0]["summary"])
        self.assertEqual((done[0]["turns"], done[0]["usd"]), (4, 0.31))
        self.clock.t += 4 * 60
        code, data = self.cli("status", "--dir", str(self.viewer()), "--no-fetch")
        self.assertEqual(code, 0)
        self.assertFalse(data["alive"])

    def test_the_service_tick_runs_the_glias_in_the_background(self):
        tid = self.send("In the background")
        results = glia.agents_step(self.ctx, glia.user_yaml(self.ctx), True)
        self.assertEqual(results, [])
        worker = agents._workers[NAME]
        worker.join(60)
        self.assertFalse(worker.is_alive())
        self.assertIn(f"done/{tid}.md", self.remote_files())

    def test_project_rules_and_glias_share_one_tick(self):
        project = self.base / "study"
        (project / ".neuroflow" / "glia").mkdir(parents=True)
        (project / ".neuroflow" / "project_config.md").write_text("---\nproject_name: Study\n---\n", encoding="utf-8")
        (project / "scripts").mkdir()
        (project / "scripts" / "qc.py").write_text("print('ok')\n", encoding="utf-8")
        rule = {"id": "nightly-qc", "enabled": True, "schedule": {"every": "day", "at": "06:00"},
                "run": {"script": "scripts/qc.py"}}
        (project / ".neuroflow" / "glia" / "rules.json").write_text(json.dumps({"glia_schema": 1, "rules": [rule]}), encoding="utf-8")
        with redirect_stdout(io.StringIO()):
            self.assertEqual(glia.main(["approve", "--project", str(project), "--all"], self.ctx), 0)
        tid = self.send("Alongside the rules")
        results = glia.tick(self.ctx)
        self.assertEqual(sorted(r.get("rule") for r in results), ["agent glia-nightly", "nightly-qc"])
        self.assertIn(f"done/{tid}.md", self.remote_files())


class ProjectTaskTest(Base):
    def setUp(self):
        super().setUp()
        self.make()
        self.project = self.base / "study-a"
        (self.project / ".neuroflow").mkdir(parents=True)
        (self.project / ".neuroflow" / "project_config.md").write_text("---\nproject_name: Study A\n---\n", encoding="utf-8")
        (self.project / "notes.md").write_text("notes\n", encoding="utf-8")
        git(self.project, "init", "-q")
        git(self.project, "symbolic-ref", "HEAD", "refs/heads/main")
        git(self.project, "add", "-A")
        git(self.project, *IDENTITY, "commit", "-q", "-m", "start")
        self.set_config(projects=["study-a"])
        self.deploy("--project", f"study-a={self.project}")

    def test_a_project_task_works_on_its_own_branch_and_leaves_the_persons_branch_alone(self):
        head = git(self.project, "rev-parse", "HEAD")
        tid = self.send("Write the QC summary", "--project", "study-a")
        seen = {}

        def during(argv, cwd):
            seen["cwd"], seen["argv"] = cwd, argv
            seen["branch"] = git(cwd, "symbolic-ref", "--short", "HEAD")
            (cwd / "qc-summary.md").write_text("all good\n", encoding="utf-8")

        self.runner.during = during
        ran = self.tick()["ran"]
        self.assertEqual([(r["status"], r["branch"]) for r in ran], [("done", f"glia/{tid}")])
        self.assertEqual(seen["branch"], f"glia/{tid}")
        self.assertNotEqual(seen["cwd"], self.project)
        self.assertIn("--add-dir", seen["argv"])
        self.assertEqual(git(self.project, "symbolic-ref", "--short", "HEAD"), "main")
        self.assertEqual(git(self.project, "rev-parse", "HEAD"), head)
        self.assertFalse((self.project / "qc-summary.md").exists())
        self.assertIn("qc-summary.md", git(self.project, "show", "--name-only", "--format=", f"glia/{tid}"))
        self.assertFalse(seen["cwd"].exists())  # the worktree is gone; the branch stays for the review
        self.assertEqual(git(self.project, "remote"), "")  # nothing to push to, and nothing tried
        fm, _ = agents.split(self.remote_text(f"done/{tid}.md"))
        self.assertEqual((fm["project"], fm["branch"]), ("study-a", f"glia/{tid}"))

    def test_a_run_that_changes_nothing_leaves_no_branch(self):
        tid = self.send("Just look", "--project", "study-a")
        self.tick()
        self.assertEqual(git(self.project, "branch", "--list", f"glia/{tid}"), "")
        fm, _ = agents.split(self.remote_text(f"done/{tid}.md"))
        self.assertNotIn("branch", fm)

    def test_a_project_the_glia_may_not_work_in_is_blocked(self):
        tid = self.send("Elsewhere", "--project", "study-b")
        self.tick()
        self.assertEqual(self.runner.calls, [])
        fm, body = agents.split(self.remote_text(f"done/{tid}.md"))
        self.assertEqual(fm["outcome"], "blocked")
        self.assertIn("study-b", body)

    def test_the_ethics_gate_blocks_participant_data(self):
        self.set_config(data="participant")
        tid = self.send("Read the recordings", "--project", "study-a")
        self.tick()
        self.assertEqual(self.runner.calls, [])
        fm, body = agents.split(self.remote_text(f"done/{tid}.md"))
        self.assertEqual(fm["outcome"], "blocked")
        self.assertIn("ai_processing", body)



class ExamplesTest(unittest.TestCase):
    """The skill's example glia.md and schedule.json are valid as written."""

    def block(self, text, marker, fence):
        start = text.index(marker)
        start = text.index(fence, start) + len(fence)
        return text[start:text.index("\n```", start)].strip() + "\n"

    def test_the_skill_examples_validate(self):
        skill = (ROOT / "skills" / "phase-glia" / "SKILL.md").read_text(encoding="utf-8")
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "glia.md").write_text(self.block(skill, "**An example `glia.md`:**", "```markdown\n"), encoding="utf-8")
            (folder / "schedule.json").write_text(self.block(skill, "**An example `schedule.json`:**", "```json\n"), encoding="utf-8")
            cfg, body, errors = agents.read_config(folder)
            self.assertEqual(errors, [])
            self.assertEqual((cfg["name"], cfg["projects"]), ("glia-nightly", ["study-a"]))
            self.assertIn("Bash(python scripts/qc/*)", cfg["tools"])
            self.assertIn("QC digest", body)
            jobs, problems = agents.read_schedule(folder)
            self.assertEqual(problems, [])
            self.assertEqual([j["id"] for j in jobs], ["nightly-digest", "weekly-cleanup"])


if __name__ == "__main__":
    unittest.main()

APP_GLIAS = ROOT / "skills" / "phase-app" / "scripts" / "app_area_glias.py"
_GSPEC = importlib.util.spec_from_file_location("app_area_glias_for_agents", APP_GLIAS)
app_glias = importlib.util.module_from_spec(_GSPEC)
sys.modules[_GSPEC.name] = app_glias
_GSPEC.loader.exec_module(app_glias)


class AppAndGliaTest(Base):
    """The two sides of one contract: what the app writes, the glia runs; what the glia writes, the app reads."""

    def test_a_task_the_app_sends_is_run_by_the_glia_and_the_app_reads_its_result(self):
        self.make()
        self.deploy()
        view = self.viewer("app")
        tid = app_glias.write_task(view, "Count the recordings", "How many came in this week?", "alice", WED_NOON,
                                   obj={"kind": "figure", "id": "figures/erp.png", "title": "ERP figure"})
        git(view, "add", "-A")
        git(view, *IDENTITY, "commit", "-q", "-m", f"glia: task {tid}")
        git(view, "push", "-q", "origin", "HEAD")
        self.tick()
        files = self.remote_files()
        self.assertIn(f"done/{tid}.md", files, "the glia ran the task the app wrote")
        self.assertNotIn(f"inbox/{tid}.md", files)
        self.assertIn("Count the recordings", self.runner.prompts[-1])
        self.assertIn("How many came in this week?", self.runner.prompts[-1])
        git(view, "pull", "-q", "--rebase")
        git(view, "fetch", "-q", "--force", "origin", f"+{app_glias.HEARTBEAT_REF}:{app_glias.HEARTBEAT_REF}")
        done = {d["id"]: d for d in app_glias.read_done(view)}
        self.assertEqual(done[tid]["outcome"], "question")
        self.assertIn("Which threshold should the QC use?", done[tid]["questions"])
        self.assertEqual(app_glias.read_inbox(view), [])
        beat = app_glias.read_heartbeat(view)
        self.assertEqual((beat["name"], beat["machine"]), (NAME, "lab-server"))

    def test_a_task_glia_send_writes_reads_in_the_app(self):
        self.make()
        tid = self.send("Tidy the scratch folder", "--body", "Only the temp files.", "--project", "oddball-eeg")
        view = self.viewer()
        tasks = app_glias.read_inbox(view)
        self.assertEqual([(t["id"], t["title"], t["from"], t["project"]) for t in tasks],
                         [(tid, "Tidy the scratch folder", "alice", "oddball-eeg")])
