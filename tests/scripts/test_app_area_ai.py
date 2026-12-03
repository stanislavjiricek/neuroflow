"""Tests for skills/phase-app/scripts/app_area_ai.py: threads, the bridge to the live session, "fix this", triage
suggestions, drafted health updates and the agent as an assignee (queue, branch, limits, ai_processing, review). A real
server on an ephemeral port, a temp home and a temp project repository; never the real ~/.neuroflow, never a real
claude: every run goes through a fake runner."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("app_fixtures", HERE / "app_fixtures.py")
fx = importlib.util.module_from_spec(_spec)
sys.modules["app_fixtures"] = fx
_spec.loader.exec_module(fx)

app_server = fx.load("app_server")
ai = fx.load("app_area_ai")
areas = fx.load("app_areas")

BOARD_REPORT = ("Done.\n\n## Summary\nArchived the task and noted why.\n\n## Board actions\n- archive\n"
                "- note The trip is booked\n- set due=2026-12-24\n- delete everything\n- set agent={}\n")
REPORT = "Plotted the grand averages.\n\n## Summary\nWrote analysis/plot_erps.py.\n\n## Open questions\n- Which baseline window?\n- none\n"


class FakeClaude:
    """Stands in for `claude -p --output-format stream-json`: an agent run writes a file in its folder; a triage run
    answers JSON; anything else answers text. Every call is recorded; `gate` holds a run until it is set."""

    def __init__(self) -> None:
        self.calls: list[tuple[list[str], Path]] = []
        self.gate: threading.Event | None = None
        self.lock = threading.Lock()
        self.report = REPORT  # what an agent run ends with
        self.writes = True  # whether an agent run changes a file
        self.board_report = BOARD_REPORT  # what a board run (the Claude button on a flowie or hive task) answers
        self.request_report = "The ICA run comes first."  # what a request from the Claude panel answers

    def __call__(self, argv, cwd, on_line, stop) -> int:
        with self.lock:
            self.calls.append((list(argv), Path(cwd)))
        prompt = argv[2]
        on_line(json.dumps({"type": "system", "subtype": "init", "session_id": "s-1"}))
        if "neuroflow agent" in prompt:
            on_line(json.dumps({"type": "assistant", "message": {"content": [
                {"type": "tool_use", "name": "Read", "input": {"file_path": "README.md"}}]}}))
        if self.gate is not None and "neuroflow agent" in prompt:
            self.gate.wait(10)
        if "neuroflow agent" in prompt:
            if self.writes:
                (Path(cwd) / "analysis").mkdir(exist_ok=True)
                run = sum(1 for a, _ in self.calls if "neuroflow agent" in a[2])
                (Path(cwd) / "analysis" / "plot_erps.py").write_text(f"# run {run}\nprint('erps')\n", encoding="utf-8")
            on_line(json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "Working <b>on</b> it"}]}}))
            on_line(json.dumps({"type": "result", "subtype": "success", "result": self.report, "num_turns": 3,
                                "total_cost_usd": 0.12, "usage": {"input_tokens": 100, "output_tokens": 50}}))
            return 0
        if "pressed the Claude button on one task" in prompt:
            on_line(json.dumps({"type": "result", "subtype": "success", "result": self.board_report}))
            return 0
        if "typed this request in the app's Claude panel" in prompt:
            on_line(json.dumps({"type": "result", "subtype": "success", "result": self.request_report}))
            return 0
        if "triage this inbox" in prompt:
            text = json.dumps([{"id": "assign:project:plot-erps", "action": "agent", "why": "Claude can plot it"},
                               {"id": "nope", "action": "now", "why": "unknown id"},
                               {"id": "mention-1", "action": "explode", "why": "bad action"}])
            on_line(json.dumps({"type": "result", "subtype": "success", "result": "Here: " + text}))
            return 0
        on_line(json.dumps({"type": "result", "subtype": "success", "result": "Status: on track\nERPs next."}))
        return 0

    def agent_calls(self) -> list[tuple[list[str], Path]]:
        return [c for c in self.calls if "neuroflow agent" in c[0][2]]


def wait_for(check, timeout: float = 15.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        value = check()
        if value:
            return value
        time.sleep(0.05)
    raise AssertionError("timed out")


class AskObjectTest(unittest.TestCase):
    """context.object: a known kind, bounded one-line strings, never a file path."""

    def test_a_good_object_is_kept_without_unknown_keys(self) -> None:
        for obj in ({"kind": "task", "id": "plot-erps", "title": "Plot the ERPs", "level": "project"},
                    {"kind": "page", "id": "methods/ica.md", "title": "ICA and/or PCA", "level": "hive:example-lab"},
                    {"kind": "person", "id": "sub-07", "title": "sub-07", "project": "oddball"},
                    {"kind": "item", "id": "assign:project:plot-erps", "title": "See https://example.org/x"},
                    {"kind": "run", "id": "r-1", "title": "  Nightly QC  ", "level": "repo:example.org/lab/tools"}):
            got = ai.ask_object({**obj, "path": "/home/someone"})
            self.assertNotIn("path", got)
            self.assertEqual(got["title"], obj["title"].strip())
            self.assertEqual({k: v for k, v in got.items() if k != "title"}, {k: v for k, v in obj.items() if k != "title"})
        self.assertEqual(set(ai.ASK_KINDS), {"task", "stop", "page", "figure", "run", "decision", "person", "item", "finding"})

    def test_unknown_kinds_long_strings_and_paths_are_refused(self) -> None:
        good = {"kind": "task", "id": "a", "title": "t"}
        for change in ({"kind": "rule"}, {"kind": None}, {"id": ""}, {"id": "x" * 201}, {"id": "/etc/passwd"},
                       {"id": "C:/Users/me"}, {"id": "a/../b"}, {"id": "a\\b"}, {"id": "..:x"}, {"id": 7},
                       {"title": ""}, {"title": "x" * 301}, {"title": "two\nlines"}, {"title": "see /Users/me/notes"},
                       {"title": "C:\\Users\\me"}, {"title": "~/notes"}, {"title": "\\\\server\\share"},
                       {"level": "hive:../x"}, {"level": "/abs"}, {"level": "team"}, {"project": "../x"},
                       {"project": ".."}, {"project": "a/b"}, {"project": "x" * 101}):
            with self.assertRaises(ai.DataError, msg=change) as caught:
                ai.ask_object({**good, **change})
            self.assertEqual(caught.exception.status, 400)
        for bad in (None, "task a", ["task"]):
            with self.assertRaises(ai.DataError):
                ai.ask_object(bad)

    def test_the_prompt_line_names_the_object_and_a_context_without_one_passes(self) -> None:
        ctx = ai.checked_context({"view": "board", "object": {"kind": "stop", "id": "u12", "title": "Pilot update",
                                                              "level": "hive:example-lab"}})
        self.assertEqual(ai.object_line(ctx), 'The person asks about this stop in the app: "Pilot update" (id "u12", '
                                              'level hive:example-lab). Look it up before answering.')
        self.assertEqual(ai.checked_context({"view": "board"}), {"view": "board"})
        self.assertEqual(ai.checked_context("the board"), "the board")
        self.assertEqual(ai.object_line({"view": "board"}), "")


class AiBase(unittest.TestCase):
    """A temp home, a project repository with one commit, and the app on an ephemeral port with a fake claude."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.base = Path(self._tmp.name).resolve()  # app.py passes the real root
        self.world = fx.make_world(self.base)
        self.home = self.world["home"]
        self.project = self.world["project"]
        fx.git(self.base, "init", "-q", "-b", "main", str(self.project))
        fx.configure(self.project)
        fx.write(self.project / "README.md", "# Oddball\n")
        fx.git(self.project, "add", "-A")
        fx.git(self.project, "commit", "-q", "-m", "init")
        self.head = fx.git(self.project, "rev-parse", "HEAD").strip()
        self.claude = FakeClaude()
        self.app = app_server.App(self.home, root=self.project, runner=self.claude, agent=None, sync=False, sig_ttl=0.0)
        self.app.start(port=0)
        self.client = fx.Client(self.app.port, self.app.token, self.app.default_ctx.id)

    def tearDown(self) -> None:
        self.app.close()
        self._tmp.cleanup()

    def get(self, path, **kw):
        return self.client.get(path, **kw)

    def post(self, path, obj, **kw):
        return self.client.post(path, obj, **kw)

    def task(self, slug: str) -> Path:
        found = list((self.project / ".neuroflow" / "tasks").glob(f"*/{slug}.md"))
        self.assertEqual(len(found), 1, found)
        return found[0]

    def item(self, slug: str) -> dict:
        status, data = self.get("/api/ai/agent")
        self.assertEqual(status, 200, data)
        return next((i for i in data["items"] if i["slug"] == slug), {})

    def wait_state(self, slug: str, state: str) -> dict:
        return wait_for(lambda: (lambda i: i if i.get("state") == state else None)(self.item(slug)))

    def requests(self) -> list[dict]:
        text = (self.home / ".neuroflow" / "app" / "requests.jsonl").read_text(encoding="utf-8")
        return [json.loads(line) for line in text.splitlines()]


@unittest.skipUnless(shutil.which("git"), "needs git")
class AiAreaTest(AiBase):
    # ── the area ──

    def test_the_area_loads_with_the_shipped_areas(self) -> None:
        found = areas.Areas()
        self.assertIn("app_area_ai", found.names)
        self.assertIsNotNone(found.find("POST", "/api/ai/agent/assign"))

    # ── threads ──

    def test_threads_list_and_read_what_the_server_kept(self) -> None:
        status, job = self.post("/api/claude/ask", {"prompt": "What is left before the abstract?", "context": {"view": "project"}})
        self.assertEqual(status, 200, job)
        wait_for(lambda: len(ai.thread_rows(self.home, job["thread"])) == 2)
        status, data = self.get("/api/ai/threads")
        self.assertEqual(status, 200)
        self.assertEqual(data["threads"][0]["id"], job["thread"])
        self.assertEqual(data["threads"][0]["title"], "What is left before the abstract?")
        status, thread = self.get(f"/api/ai/thread?id={job['thread']}")
        self.assertEqual([r["role"] for r in thread["rows"]], ["user", "assistant"])
        self.assertEqual(self.get("/api/ai/thread?id=../../user")[0], 400)
        self.assertEqual(self.get("/api/ai/thread?id=t-none")[0], 404)
        self.assertEqual(self.get("/api/ai/threads?screen=1")[0], 403, "threads are private on a shared screen")

    def test_a_question_for_the_live_session_goes_through_the_bridge_and_the_reply_comes_back(self) -> None:
        status, result = self.post("/api/ai/session", {"prompt": "Why is sub-07 so noisy?", "context": {"view": "board"}})
        self.assertEqual(status, 200, result)
        row = self.requests()[-1]
        self.assertEqual((row["id"], row["command"], row["status"], row["project"]),
                         (result["request"], f"/neuroflow:app --ask {result['thread']}", "pending", str(self.project)))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = ai.main(["reply", "--home", str(self.home), "--thread", result["thread"], "--text", "Line noise at 50 Hz.", "--json"])
        self.assertEqual(code, 0, out.getvalue())
        status, thread = self.get(f"/api/ai/thread?id={result['thread']}")
        self.assertEqual([(r["role"], r["via"]) for r in thread["rows"]], [("user", "session"), ("assistant", "session")])
        self.assertEqual(thread["rows"][1]["text"], "Line noise at 50 Hz.")
        self.assertEqual(self.post("/api/ai/session", {"prompt": ""})[0], 400)
        self.assertEqual(self.post("/api/ai/session", {"prompt": "x", "thread": "../x"})[0], 400)
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(ai.main(["reply", "--home", str(self.home), "--thread", "t-missing", "--text", "x"]), 1)

    def test_fix_this_hands_a_finding_to_the_live_session(self) -> None:
        status, result = self.post("/api/ai/fix", {"kind": "conflict", "text": "hive: tasks/active/x.md conflicts",
                                                   "files": ["tasks/active/x.md"], "level": "hive:example-lab-hive"})
        self.assertEqual(status, 200, result)
        self.assertEqual(self.requests()[-1]["command"], f"/neuroflow:app --ask {result['thread']}")
        rows = ai.thread_rows(self.home, result["thread"])
        self.assertTrue(rows[0]["prompt"].startswith("Fix this (conflict, hive:example-lab-hive): hive: tasks/active/x.md"))
        self.assertEqual(rows[0]["kind"], "fix")
        self.assertEqual(self.post("/api/ai/fix", {"kind": "anything", "text": "x"})[0], 400)
        self.assertEqual(self.post("/api/ai/fix", {"kind": "conflict", "text": "x"}, headers={}, origin="http://evil.example")[0], 403)

    # ── Claude on any object ──

    def test_a_question_about_one_object_carries_it_checked_to_the_session(self) -> None:
        obj = {"kind": "figure", "id": "fig-erp", "title": "Grand-average ERP", "level": "project", "extra": "dropped"}
        status, result = self.post("/api/ai/session", {"prompt": "Is the baseline right?", "context": {"view": "records", "object": obj}})
        self.assertEqual(status, 200, result)
        row = ai.thread_rows(self.home, result["thread"])[0]
        self.assertEqual(row["prompt"], "Is the baseline right?", "the thread keeps the question as typed")
        self.assertEqual(json.loads(row["context"]),
                         {"view": "records", "object": {"kind": "figure", "id": "fig-erp", "title": "Grand-average ERP", "level": "project"}})
        before = len(self.requests())
        for bad in ({"kind": "rule", "id": "x", "title": "x"}, {"kind": "task", "id": "/etc/passwd", "title": "x"},
                    {"kind": "task", "id": "x", "title": "see C:\\Users\\me"}, "task plot-erps"):
            self.assertEqual(self.post("/api/ai/session", {"prompt": "x", "context": {"object": bad}})[0], 400, bad)
        self.assertEqual(len(self.requests()), before, "a refused object asks nothing")
        status, job = self.post("/api/claude/ask", {"prompt": "What does it show?", "context": {"object": obj}})
        self.assertEqual(status, 200, job)
        argv = wait_for(lambda: next((a for a, _ in self.claude.calls if a[2].endswith("What does it show?")), None))
        self.assertIn('this figure in the app: "Grand-average ERP" (id "fig-erp", level project)', argv[2])
        self.assertEqual(self.post("/api/claude/ask", {"prompt": "x", "context": {"object": {"kind": "task"}}})[0], 400)
        self.assertEqual(self.post("/api/ai/session?screen=1", {"prompt": "x", "context": {"object": obj}})[0], 403)

    # ── triage and health drafts ──

    def test_triage_suggestions_keep_only_known_items_and_actions(self) -> None:
        items = [{"id": "assign:project:plot-erps", "kind": "assignment", "title": "Plot ERPs"},
                 {"id": "mention-1", "kind": "mention", "title": "Look at this"}]
        status, result = self.post("/api/ai/triage", {"items": items})
        self.assertEqual(status, 200, result)
        data = wait_for(lambda: (lambda d: d if d["suggestions"] else None)(self.get("/api/ai/triage")[1]))
        self.assertEqual(data["suggestions"], [{"id": "assign:project:plot-erps", "action": "agent", "why": "Claude can plot it"}])
        argv = self.claude.calls[-1][0]
        self.assertIn("Read", argv)
        self.assertIn("Bash", argv[argv.index("--disallowedTools"):], "triage reads only")
        self.assertEqual(self.post("/api/ai/triage", {"items": []})[0], 400)

    def test_a_health_update_is_drafted_from_the_projects_facts_and_kept_as_a_thread(self) -> None:
        status, result = self.post("/api/ai/health-draft", {})
        self.assertEqual(status, 200, result)
        self.assertIn('"phase": "data-analyze"', self.claude.calls[-1][0][2])
        rows = wait_for(lambda: (lambda r: r if len(r) == 2 else None)(ai.thread_rows(self.home, result["thread"])))
        self.assertEqual(rows[1]["text"], "Status: on track\nERPs next.")
        status, _, data = self.client.raw("GET", result["stream"])
        self.assertIn("event: end", data.decode("utf-8"))

    # ── the agent as an assignee ──

    def test_a_background_run_works_on_its_own_branch_and_waits_for_review_then_accept_merges(self) -> None:
        status, result = self.post("/api/ai/agent/assign", {"slug": "plot-erps", "notes": "Use the 0.1-40 Hz data."})
        self.assertEqual(status, 200, result)
        self.assertEqual((result["mode"], result["sync"]), ("background", "local"))
        item = self.wait_state("plot-erps", "review")
        text = self.task("plot-erps").read_text(encoding="utf-8")
        self.assertEqual(self.task("plot-erps").parent.name, "review")
        self.assertIn("owner: agent", text)
        self.assertIn("## Agent run 1", text)
        self.assertIn("Use the 0.1-40 Hz data.", text)
        self.assertIn("- Which baseline window?", text)
        self.assertEqual(item["questions"], ["Which baseline window?"])
        self.assertEqual(item["summary"], "Plotted the grand averages.\n\nWrote analysis/plot_erps.py.")
        self.assertEqual([f["path"] for f in item["files"]], ["analysis/plot_erps.py"])
        # the person's checkout and branch are untouched; the work is on agent/plot-erps, by the agent
        self.assertEqual(fx.git(self.project, "rev-parse", "HEAD").strip(), self.head)
        self.assertEqual(fx.git(self.project, "symbolic-ref", "--short", "HEAD").strip(), "main")
        self.assertFalse((self.project / "analysis").exists())
        self.assertEqual(fx.git(self.project, "log", "-1", "--format=%an", "agent/plot-erps").strip(), ai.AGENT_NAME)
        argv, cwd = self.claude.agent_calls()[-1]
        self.assertNotEqual(cwd.resolve(), self.project.resolve())
        self.assertEqual(argv[argv.index("--output-format") + 1:argv.index("--output-format") + 3], ["stream-json", "--verbose"])
        self.assertIn("Bash(git push:*)", argv, "glia's denials hold")
        self.assertEqual(argv[argv.index("--max-turns") + 1], "40")
        self.assertIn("Use the 0.1-40 Hz data.", argv[2])
        status, diff = self.get("/api/ai/agent/diff?slug=plot-erps")
        self.assertIn("+print('erps')", diff["patch"])
        status, log = self.get("/api/ai/agent/log?slug=plot-erps")
        self.assertTrue(any(r.get("type") == "result" for r in log["lines"]))
        status, accepted = self.post("/api/ai/agent/accept", {"slug": "plot-erps"})
        self.assertEqual(status, 200, accepted)
        self.assertEqual(accepted["merged_into"], "main")
        self.assertTrue((self.project / "analysis" / "plot_erps.py").is_file())
        self.assertEqual(len(fx.git(self.project, "log", "-1", "--format=%P").split()), 2, "a merge commit")
        status_lines = fx.git(self.project, "status", "--porcelain").splitlines()
        self.assertIn("D  .neuroflow/tasks/inbox/plot-erps.md", status_lines, "the board's staged moves stay as they were")
        self.assertFalse(any("analysis" in line for line in status_lines))
        self.assertEqual(self.task("plot-erps").parent.name, "done")
        self.assertFalse(ai.worktree_dir(self.home, self.project, "plot-erps").exists())
        self.assertNotEqual(fx.git(self.project, "branch", "--list", "agent/plot-erps").strip(), "agent/plot-erps")
        self.assertEqual(self.post("/api/ai/agent/accept", {"slug": "plot-erps"})[0], 409)

    def test_accept_refuses_and_changes_nothing_when_your_change_is_in_the_way(self) -> None:
        self.post("/api/ai/agent/assign", {"slug": "plot-erps"})
        self.wait_state("plot-erps", "review")
        fx.write(self.project / "analysis" / "plot_erps.py", "# mine\n")  # the same file, untracked in the checkout
        head = fx.git(self.project, "rev-parse", "HEAD").strip()
        status, result = self.post("/api/ai/agent/accept", {"slug": "plot-erps"})
        self.assertEqual((status, result["finding"]), (409, "merge"), result)
        self.assertEqual(fx.git(self.project, "rev-parse", "HEAD").strip(), head)
        self.assertEqual((self.project / "analysis" / "plot_erps.py").read_text(encoding="utf-8"), "# mine\n")
        self.assertEqual(self.item("plot-erps")["state"], "review")

    def test_asking_for_changes_runs_again_with_the_comments_and_reject_takes_it_back(self) -> None:
        self.post("/api/ai/agent/assign", {"slug": "plot-erps"})
        self.wait_state("plot-erps", "review")
        status, result = self.post("/api/ai/agent/changes", {"slug": "plot-erps", "comments": "Baseline -200 to 0 ms."})
        self.assertEqual(status, 200, result)
        item = wait_for(lambda: (lambda i: i if i.get("state") == "review" and i.get("run") == 2 else None)(self.item("plot-erps")))
        self.assertIn("Baseline -200 to 0 ms.", self.claude.agent_calls()[-1][0][2])
        self.assertIn("run 2", fx.git(self.project, "show", "agent/plot-erps:analysis/plot_erps.py"))
        self.assertEqual([f["path"] for f in item["files"]], ["analysis/plot_erps.py"])
        status, result = self.post("/api/ai/agent/reject", {"slug": "plot-erps"})
        self.assertEqual(status, 200, result)
        text = self.task("plot-erps").read_text(encoding="utf-8")
        self.assertEqual(self.task("plot-erps").parent.name, "inbox")
        self.assertNotIn("owner:", text)
        self.assertNotIn("agent:", text)
        self.assertEqual(fx.git(self.project, "branch", "--list", "agent/plot-erps").strip(), "")
        self.assertFalse((self.project / "analysis").exists())

    def test_ai_processing_refuses_participant_data_before_anything_changes(self) -> None:
        before = self.task("plot-erps").read_bytes()
        status, result = self.post("/api/ai/agent/assign", {"slug": "plot-erps", "data": "participant"})
        self.assertEqual(status, 409, result)
        self.assertEqual(result["finding"], "ai-processing")
        self.assertEqual(self.task("plot-erps").read_bytes(), before)
        self.assertEqual(self.claude.agent_calls(), [])
        for bad in ({"slug": "plot-erps", "tools": ["Bash"]}, {"slug": "plot-erps", "mode": "now"},
                    {"slug": "../../etc"}, {"title": ""}):
            self.assertIn(self.post("/api/ai/agent/assign", bad)[0], (400, 409), bad)
        self.assertEqual(self.task("plot-erps").read_bytes(), before)

    def test_a_limit_hit_waits_instead_of_running(self) -> None:
        limits = [{"metric": "runs", "max": 1, "per": "day", "scope": "project"}]
        self.post("/api/ai/agent/assign", {"slug": "plot-erps", "limits": limits})
        self.wait_state("plot-erps", "review")
        status, result = self.post("/api/ai/agent/assign", {"title": "Plot the topographies", "limits": limits})
        self.assertEqual(status, 200, result)
        item = self.wait_state(result["slug"], "waiting")
        self.assertIn("limit runs 1 per day", item["reason"])
        self.assertEqual(len(self.claude.agent_calls()), 1)
        self.assertEqual(self.task(result["slug"]).parent.name, "inbox", "a waiting task does not start")

    def test_the_queue_runs_one_at_a_time_until_the_person_allows_more(self) -> None:
        self.claude.gate = threading.Event()
        self.post("/api/ai/agent/assign", {"slug": "plot-erps"})
        status, second = self.post("/api/ai/agent/assign", {"title": "Write the methods"})
        self.assertEqual(status, 200, second)
        self.wait_state("plot-erps", "running")
        time.sleep(0.3)
        self.assertEqual(self.item(second["slug"])["state"], "queued")
        self.assertEqual(self.post("/api/ai/agent/assign", {"slug": "plot-erps"})[0], 409, "one queue entry per task")
        self.assertEqual(self.post("/api/ai/agent/settings", {"parallel": 2})[1], {"parallel": 2, "agent_budget_usd_day": None})
        self.wait_state(second["slug"], "running")
        self.claude.gate.set()
        self.wait_state("plot-erps", "review")
        self.wait_state(second["slug"], "review")
        self.assertEqual(self.post("/api/ai/agent/settings", {"parallel": 9})[0], 400)

    def test_cancel_takes_a_queued_task_back(self) -> None:
        self.claude.gate = threading.Event()
        self.post("/api/ai/agent/assign", {"slug": "plot-erps"})
        _, second = self.post("/api/ai/agent/assign", {"title": "Write the methods"})
        self.wait_state("plot-erps", "running")
        status, result = self.post("/api/ai/agent/cancel", {"slug": second["slug"]})
        self.assertEqual(status, 200, result)
        self.assertNotIn("owner:", self.task(second["slug"]).read_text(encoding="utf-8"))
        self.claude.gate.set()
        self.wait_state("plot-erps", "review")
        self.assertEqual(len(self.claude.agent_calls()), 1)
        self.assertEqual(self.post("/api/ai/agent/cancel", {"slug": "no-such-task"})[0], 404)

    def test_a_session_task_goes_through_the_bridge_and_the_cli(self) -> None:
        status, result = self.post("/api/ai/agent/assign", {"slug": "plot-erps", "mode": "session"})
        self.assertEqual((status, result["state"]), (200, "sent"))
        self.assertEqual(self.requests()[-1]["command"], "/neuroflow:tasks --agent plot-erps")
        self.assertEqual(self.claude.agent_calls(), [], "the app never runs a session task itself")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = ai.main(["agent-start", "--home", str(self.home), "--root", str(self.project), "--slug", "plot-erps", "--json"])
        self.assertEqual(code, 0, out.getvalue())
        started = json.loads(out.getvalue())
        self.assertEqual(started["branch"], "agent/plot-erps")
        self.assertIn("Never commit, never push", started["prompt"])
        self.assertEqual(self.task("plot-erps").parent.name, "active")
        (Path(started["worktree"]) / "notes.md").write_text("done by the session\n", encoding="utf-8")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = ai.main(["agent-done", "--home", str(self.home), "--root", str(self.project), "--slug", "plot-erps",
                            "--summary", "Wrote notes.md.", "--question", "Keep it?", "--json"])
        self.assertEqual(code, 0, out.getvalue())
        self.assertEqual([f["path"] for f in json.loads(out.getvalue())["files"]], ["notes.md"])
        item = self.item("plot-erps")
        self.assertEqual((item["state"], item["questions"]), ("review", ["Keep it?"]))
        self.assertEqual(self.task("plot-erps").parent.name, "review")
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(ai.main(["agent-start", "--home", str(self.home), "--root", str(self.project), "--slug", "clean-data"]), 1,
                             "not the agent's task")

    def test_reads_write_nothing_and_the_shared_screen_sees_nothing(self) -> None:
        self.assertEqual(self.get("/api/ai/agent")[1]["items"], [])
        self.assertEqual(self.get("/api/ai/triage")[1]["suggestions"], [])
        self.assertFalse(ai.ai_dir(self.home).exists(), "GET wrote nothing")
        for path in ("/api/ai/agent?screen=1", "/api/ai/triage?screen=1", "/api/ai/agent/diff?slug=x&screen=1"):
            self.assertEqual(self.get(path)[0], 403, path)
        self.assertEqual(self.post("/api/ai/agent/assign?screen=1", {"slug": "plot-erps"})[0], 403)
        self.assertEqual(self.get("/api/ai/agent/diff?slug=..%2Fx")[0], 400)

    def test_outside_a_project_the_agent_has_nothing_to_work_on(self) -> None:
        outside = app_server.App(self.home, root=None, runner=self.claude, agent=None, sync=False, sig_ttl=0.0)
        outside.start(port=0)
        try:
            client = fx.Client(outside.port, outside.token, outside.default_ctx.id)
            self.assertEqual(client.get("/api/ai/agent")[1]["project"], False)
            self.assertEqual(client.post("/api/ai/agent/assign", {"title": "x"})[0], 404)
        finally:
            outside.close()


def outcome_report(word: str, extra: str = "") -> str:
    return (f"## Outcome\n{word}\n\n## Summary\nWrote analysis/plot_erps.py.\n\n## Open questions\n- Which baseline window?\n\n"
            "## Follow-up tasks\n- Plot the topographies — Fz, Cz and Pz\n- Check the trigger delays\n\n" + extra)


@unittest.skipUnless(shutil.which("git"), "needs git")
class OutcomeTest(AiBase):
    """F1.2-1.3: how a run ends, written through tasks.py, never committed to the person's branch, never pushed."""

    def flowie_head(self) -> str:
        return fx.git(self.world["flowie"], "rev-parse", "HEAD").strip()

    def run_with(self, report: str, slug: str = "plot-erps") -> dict:
        self.claude.report = report
        status, result = self.post("/api/ai/agent/assign", {"slug": slug})
        self.assertEqual(status, 200, result)
        return wait_for(lambda: (lambda i: i if i.get("state") in ("review", "blocked") else None)(self.item(slug)))

    def test_review_moves_the_task_to_review(self) -> None:
        item = self.run_with(outcome_report("review"))
        self.assertEqual((item["state"], item["outcome"], item["followups"]), ("review", "review", []))
        text = self.task("plot-erps").read_text(encoding="utf-8")
        self.assertEqual(self.task("plot-erps").parent.name, "review")
        self.assertIn("Outcome: review", text)
        self.assertIn("Suggested follow-up tasks:", text, "follow-ups the run only mentioned stay suggestions")
        self.assertEqual(sorted(p.stem for p in (self.project / ".neuroflow" / "tasks" / "inbox").glob("*.md")), [])

    def test_meeting_sets_the_meeting_item_and_note_and_moves_to_review(self) -> None:
        item = self.run_with(outcome_report("meeting", "## For the meeting\nquestion: which reference for the ERPs?\n"))
        self.assertEqual((item["state"], item["outcome"]), ("review", "meeting"))
        self.assertEqual(item["meeting"], {"item": "question", "note": "which reference for the ERPs?"})
        text = self.task("plot-erps").read_text(encoding="utf-8")
        self.assertEqual(self.task("plot-erps").parent.name, "review")
        self.assertIn("meeting_item: tension", text, "a question for the meeting is a tension there")
        self.assertIn('meeting_note: "which reference for the ERPs?"', text)

    def test_followup_writes_draft_tasks_in_inbox_that_stay_on_this_machine(self) -> None:
        head, flowie = fx.git(self.project, "rev-parse", "HEAD").strip(), self.flowie_head()
        item = self.run_with(outcome_report("followup"))
        self.assertEqual((item["state"], item["outcome"]), ("review", "followup"))
        self.assertEqual([f["title"] for f in item["followups"]], ["Plot the topographies", "Check the trigger delays"])
        draft = self.task(item["followups"][0]["slug"])
        self.assertEqual(draft.parent.name, "inbox")
        text = draft.read_text(encoding="utf-8")
        self.assertIn("Fz, Cz and Pz", text)
        self.assertIn("From the agent's run on plot-erps", text)
        self.assertNotIn("owner:", text, "a draft is nobody's until the person keeps it")
        self.assertIn("Follow-up tasks (drafts in inbox):", self.task("plot-erps").read_text(encoding="utf-8"))
        self.assertEqual(fx.git(self.project, "rev-parse", "HEAD").strip(), head, "nothing is committed on the person's branch")
        self.assertIn(f"?? .neuroflow/tasks/inbox/{draft.name}", fx.git(self.project, "status", "--porcelain", "--untracked-files=all").splitlines())
        self.assertEqual(self.flowie_head(), flowie)

    def test_blocked_keeps_the_task_active_with_the_reason_and_runs_again_on_retry(self) -> None:
        item = self.run_with(outcome_report("blocked", "## Blocked because\nThe epochs file is missing.\n"))
        self.assertEqual((item["state"], item["outcome"], item["reason"]), ("blocked", "blocked", "The epochs file is missing."))
        self.assertEqual(self.task("plot-erps").parent.name, "active")
        self.assertIn("Blocked because: The epochs file is missing.", self.task("plot-erps").read_text(encoding="utf-8"))
        self.assertEqual(self.post("/api/ai/agent/assign", {"slug": "plot-erps"})[0], 409, "a blocked task is still the agent's")
        self.claude.report = outcome_report("review")
        status, result = self.post("/api/ai/agent/retry", {"slug": "plot-erps"})
        self.assertEqual((status, result["state"]), (200, "queued"), result)
        item = wait_for(lambda: (lambda i: i if i.get("state") == "review" else None)(self.item("plot-erps")))
        self.assertEqual((item["run"], item["outcome"], item.get("reason")), (2, "review", None))

    def test_question_adds_a_machine_local_inbox_line(self) -> None:
        flowie = self.flowie_head()
        item = self.run_with(outcome_report("question"))
        self.assertEqual((item["state"], item["outcome"]), ("review", "question"))
        rows = [json.loads(line) for line in ai.local_inbox(self.home).read_text(encoding="utf-8").splitlines()]
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]["kind"], rows[0]["ref"], rows[0]["project"], rows[0]["detail"]),
                         ("question", "plot-erps", "oddball-eeg", "Which baseline window?"))
        status, inbox = self.get("/api/inbox")
        self.assertEqual(status, 200, inbox)
        found = [i for i in inbox["items"] if i["kind"] == "question"]
        self.assertEqual([i["title"] for i in found], ["Claude asks about “Plot ERPs”"])
        self.assertFalse((self.world["flowie"] / "app" / "inbox.jsonl").exists(), "never the flowie, which syncs on its own")
        self.assertEqual(self.flowie_head(), flowie)

    def test_a_run_that_did_not_finish_is_only_reviewed(self) -> None:
        def failing(argv, cwd, on_line, stop) -> int:
            on_line(json.dumps({"type": "result", "subtype": "error_during_execution", "is_error": True,
                                "result": outcome_report("followup"), "num_turns": 1}))
            return 1
        self.app.runner = failing
        status, _ = self.post("/api/ai/agent/assign", {"slug": "plot-erps"})
        item = self.wait_state("plot-erps", "review")
        self.assertEqual((item["outcome"], item["followups"]), ("review", []))
        self.assertIn("The run did not finish", item["summary"])

    def test_agent_done_takes_the_same_outcome_flags(self) -> None:
        def cli(*extra: str) -> tuple[int, dict]:
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = ai.main(["agent-done", "--home", str(self.home), "--root", str(self.project), "--slug", "plot-erps",
                                "--summary", "Wrote notes.md.", "--json", *extra])
            return code, json.loads(out.getvalue())

        self.post("/api/ai/agent/assign", {"slug": "plot-erps", "mode": "session"})
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(ai.main(["agent-start", "--home", str(self.home), "--root", str(self.project), "--slug", "plot-erps"]), 0)
        before = self.task("plot-erps").read_bytes()
        for bad in (("--outcome", "blocked"), ("--outcome", "followup"), ("--outcome", "question"), ("--outcome", "meeting"),
                    ("--reason", "x"), ("--meeting-note", "x")):
            code, data = cli(*bad)
            self.assertEqual(code, 1, bad)
            self.assertIn("finding", data)
        self.assertEqual(self.task("plot-erps").read_bytes(), before, "a refused outcome changes nothing")
        self.assertEqual(self.item("plot-erps")["state"], "running")
        code, data = cli("--outcome", "followup", "--followup", "Plot the topographies — Fz, Cz and Pz", "--followup", "Check the delays")
        self.assertEqual(code, 0, data)
        self.assertEqual((data["state"], data["outcome"], len(data["followups"])), ("review", "followup", 2))
        self.assertIn("2 draft follow-up task(s)", data["line"])
        self.assertEqual(self.task(data["followups"][1]["slug"]).parent.name, "inbox")
        item = self.item("plot-erps")
        self.assertEqual((item["state"], item["outcome"]), ("review", "followup"))
        # the same task blocked, through the live session's path
        status, _ = self.post("/api/ai/agent/changes", {"slug": "plot-erps", "comments": "Use the cleaned epochs."})
        self.assertEqual(status, 200)
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(ai.main(["agent-start", "--home", str(self.home), "--root", str(self.project), "--slug", "plot-erps"]), 0)
        code, data = cli("--outcome", "blocked", "--reason", "The cleaned epochs are not there.")
        self.assertEqual((code, data["state"]), (0, "blocked"), data)
        self.assertEqual(self.task("plot-erps").parent.name, "active")
        self.assertEqual(self.item("plot-erps")["reason"], "The cleaned epochs are not there.")
        # and to the meeting
        self.post("/api/ai/agent/retry", {"slug": "plot-erps"})
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(ai.main(["agent-start", "--home", str(self.home), "--root", str(self.project), "--slug", "plot-erps"]), 0)
        code, data = cli("--outcome", "meeting", "--meeting-item", "update", "--meeting-note", "ERPs plotted for all 30")
        self.assertEqual((code, data["outcome"]), (0, "meeting"), data)
        text = self.task("plot-erps").read_text(encoding="utf-8")
        self.assertIn("meeting_item: update", text)
        self.assertIn('meeting_note: "ERPs plotted for all 30"', text)


def heartbeat(home: Path, session: str, cwd: Path | str, age: float = 0.0) -> Path:
    stamp = datetime.fromtimestamp(time.time() - age, timezone.utc).isoformat().replace("+00:00", "Z")
    return fx.write(home / ".neuroflow" / "app" / "sessions" / f"{session}.json",
                    json.dumps({"session": session, "cwd": Path(cwd).as_posix(), "at": stamp, "version": "0.2.32"}))


@unittest.skipUnless(shutil.which("git"), "needs git")
class CentreTest(AiBase):
    """F1.4-1.9: live sessions, projects across the machine, give, the daily budget and the command centre."""

    def setUp(self) -> None:
        super().setUp()
        self.second = self.base / "work" / "second"
        fx.git(self.base, "init", "-q", "-b", "main", str(self.second))
        fx.configure(self.second)
        fx.write(self.second / ".neuroflow" / "project_config.md", "---\nnf_schema: 1\nproject_name: Second Study\n---\n")
        fx.write(self.second / ".neuroflow" / "tasks" / "ready" / "clean-eeg.md", fx.task_text("Clean the EEG", "ready"))
        fx.git(self.second, "add", "-A")
        fx.git(self.second, "commit", "-q", "-m", "init")
        fx.write(self.home / ".neuroflow" / "local-projects.json", json.dumps({"projects": [
            {"id": "oddball-eeg", "path": str(self.project)}, {"id": "second-study", "path": str(self.second)}]}))

    def raw_get(self, path: str) -> tuple[int, str]:
        status, _, data = self.client.raw("GET", path)
        return status, data.decode("utf-8")

    def assert_no_folder(self, text: str) -> None:
        for form in (str(self.base), self.base.as_posix(), json.dumps(str(self.base))[1:-1], str(self.base).lower()):
            self.assertNotIn(form, text)
            self.assertNotIn(form, text.lower())

    # ── 1.4 / 1.5 live sessions ──

    def test_live_sessions_are_the_fresh_heartbeats_per_project_without_a_folder(self) -> None:
        self.assertEqual(self.get("/api/ai/sessions"), (200, []))
        heartbeat(self.home, "s-fresh", self.project / ".neuroflow" / "tasks")
        heartbeat(self.home, "s-older", self.project, age=5)
        heartbeat(self.home, "s-stale", self.second, age=31)
        heartbeat(self.home, "s-outside", self.home / "notes")
        fx.write(self.home / ".neuroflow" / "app" / "sessions" / "bad name.json", "{}")
        fx.write(self.home / ".neuroflow" / "app" / "sessions" / "s-broken.json", "not json")
        status, text = self.raw_get("/api/ai/sessions")
        self.assertEqual(status, 200, text)
        rows = json.loads(text)
        self.assertEqual([(r["project"], r["root_key"]) for r in rows], [("oddball-eeg", ai.root_id(self.project))])
        self.assert_no_folder(text)
        self.assertEqual(self.get("/api/ai/sessions?screen=1")[0], 403)

    def test_app_py_session_end_removes_a_heartbeat(self) -> None:
        app_cli = fx.load("app")
        path = heartbeat(self.home, "s-1", self.project)
        left = heartbeat(self.home, "s-crashed", self.project)
        live = heartbeat(self.home, "s-other", self.second)
        os.utime(left, (time.time() - 2 * 86400, time.time() - 2 * 86400))
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(app_cli.main(["session-end", "--home", str(self.home), "--session", "s-1", "--json"]), 0)
            self.assertFalse(path.exists())
            self.assertFalse(left.exists(), "a heartbeat a crash left a day ago goes too")
            self.assertTrue(live.exists(), "another live session's stays")
            self.assertEqual(app_cli.main(["session-end", "--home", str(self.home), "--session", "s-1"]), 1)
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(app_cli.main(["session-end", "--home", str(self.home), "--session", "../x"]), 2)

    # ── 1.6 projects across the machine ──

    def test_a_project_is_named_by_its_card_and_resolves_only_to_a_registered_folder(self) -> None:
        status, result = self.post("/api/ai/agent/assign", {"project": "second-study", "slug": "clean-eeg"})
        self.assertEqual(status, 200, result)
        self.wait_state_in("second-study", "clean-eeg", "review")
        self.assertEqual(self.task_in(self.second, "clean-eeg").parent.name, "review")
        self.assertEqual(self.get("/api/ai/agent")[1]["items"], [], "the window's project has none")
        status, text = self.raw_get("/api/ai/agent?all=1")
        data = json.loads(text)
        self.assertEqual([(i["project"], i["project_name"], i["slug"]) for i in data["items"]], [("second-study", "Second Study", "clean-eeg")])
        self.assert_no_folder(text)
        status, text = self.raw_get("/api/ai/agent?project=second-study")
        self.assertEqual([i["slug"] for i in json.loads(text)["items"]], ["clean-eeg"])
        for path in ("/api/ai/agent?project=nope", "/api/ai/agent/diff?slug=clean-eeg&project=nope"):
            status, data = self.get(path)
            self.assertEqual((status, data.get("finding")), (404, "unknown-project"), path)
        self.assertEqual(self.get("/api/ai/agent?project=..%2Fx")[0], 400)
        self.assertEqual(self.post("/api/ai/agent/assign", {"project": "nope", "slug": "clean-eeg"})[0], 404)
        status, diff = self.get("/api/ai/agent/diff?slug=clean-eeg&project=second-study")
        self.assertEqual(status, 200, diff)
        self.assertIn("+print('erps')", diff["patch"])
        status, result = self.post("/api/ai/agent/reject", {"project": "second-study", "slug": "clean-eeg"})
        self.assertEqual((status, result["state"]), (200, "rejected"), result)
        self.assertEqual(self.task_in(self.second, "clean-eeg").parent.name, "ready")

    def task_in(self, root: Path, slug: str) -> Path:
        found = list((root / ".neuroflow" / "tasks").glob(f"*/{slug}.md"))
        self.assertEqual(len(found), 1, found)
        return found[0]

    def wait_state_in(self, project: str, slug: str, state: str) -> dict:
        def check():
            items = self.get(f"/api/ai/agent?project={project}")[1]["items"]
            return next((i for i in items if i["slug"] == slug and i["state"] == state), None)
        return wait_for(check)

    # ── 1.7 give ──

    def test_give_goes_to_the_background_without_a_live_session(self) -> None:
        status, result = self.post("/api/ai/give", {"slug": "plot-erps"})
        self.assertEqual(status, 200, result)
        self.assertEqual((result["route"], result["slug"], result["project"]), ("background", "plot-erps", "oddball-eeg"))
        self.assertEqual(result["item"]["project_name"], "Oddball EEG")
        self.assertEqual(self.wait_state("plot-erps", "review")["mode"], "background")
        self.assertEqual(len(self.claude.agent_calls()), 1)

    def test_give_goes_to_the_live_session_of_that_project_when_its_heartbeat_is_fresh(self) -> None:
        heartbeat(self.home, "s-2", self.second)
        heartbeat(self.home, "s-old", self.project, age=40)
        self.assertEqual((self.get("/api/ai/agent?project=second-study")[1]["live_session"], self.get("/api/ai/agent")[1]["live_session"]),
                         (True, False))
        status, result = self.post("/api/ai/give", {"project": "second-study", "slug": "clean-eeg"})
        self.assertEqual((status, result["route"]), (200, "session"), result)
        row = self.requests()[-1]
        self.assertEqual((row["command"], row["project"]), ("/neuroflow:tasks --agent clean-eeg", str(self.second)))
        self.assertEqual(result["item"]["state"], "sent")
        self.assertIn("mode: session", self.task_in(self.second, "clean-eeg").read_text(encoding="utf-8"))
        status, result = self.post("/api/ai/give", {"slug": "plot-erps"})
        self.assertEqual(result["route"], "background", "the window's project has no fresh session")
        self.wait_state("plot-erps", "review")
        self.assertEqual(self.claude.agent_calls()[0][1].parent.name, ai.root_id(self.project), "only the background one ran")
        self.assertNotIn(str(self.base), json.dumps(result))

    def test_give_makes_a_new_task_from_a_title_with_the_object_in_its_notes(self) -> None:
        heartbeat(self.home, "s-1", self.project)
        obj = {"kind": "figure", "id": "fig-erp", "level": "project", "title": "Grand-average ERP"}
        status, result = self.post("/api/ai/give", {"title": "Check the y axis", "notes": "Units are µV.", "object": obj, "to": "background",
                                                    "limits": [{"metric": "turns", "max": 7, "per": "run"}]})
        self.assertEqual((status, result["route"]), (200, "background"), result)
        text = self.task(result["slug"]).read_text(encoding="utf-8")
        self.assertIn("owner: agent", text)
        self.assertIn('"max": 7', text, "the give dialog's limits")
        self.assertIn("Units are µV.", text)
        self.assertIn("About: figure “Grand-average ERP” (fig-erp, project)", text)
        for bad in ({"title": "x", "to": "machine"}, {"title": "x", "object": {"kind": "spaceship", "id": "x", "title": "y"}},
                    {"title": "x", "object": {"kind": "task", "id": "x"}}, {"title": "x", "object": {"kind": "task", "id": "x", "title": "y", "path": "/etc"}},
                    {}, {"slug": "../x"}, {"title": ""}, {"slug": "plot-erps", "project": "nope"}):
            self.assertIn(self.post("/api/ai/give", bad)[0], (400, 404), bad)
        self.assertEqual(self.post("/api/ai/give?screen=1", {"slug": "plot-erps"})[0], 403)
        status, result = self.post("/api/ai/give", {"slug": "plot-erps", "to": "session"})
        self.assertEqual((status, result["route"], result["item"]["state"]), (200, "session", "sent"), result)

    def test_give_keeps_the_block_a_task_already_has(self) -> None:
        limits = [{"metric": "turns", "max": 5, "per": "run"}]
        tasks = fx.load("app_data").script("tasks")
        tasks.edit("project", self.project / ".neuroflow", "plot-erps", {"owner": "agent", "agent": {"limits": limits, "data": "none"}},
                   "2026-11-28", None, commit=False)
        status, result = self.post("/api/ai/give", {"slug": "plot-erps", "to": "background"})
        self.assertEqual(status, 200, result)
        self.assertIn('"max": 5', self.task("plot-erps").read_text(encoding="utf-8"))
        self.assertIn("mode: background", self.task("plot-erps").read_text(encoding="utf-8"))

    # ── 1.8 the budget ──

    def test_the_pump_starts_nothing_once_the_days_budget_is_spent(self) -> None:
        fx.write(ai.ai_dir(self.home) / "runs.jsonl", json.dumps({"ts": time.time(), "at": ai.utc_iso(), "project": "x",
                                                                  "rule": "x:y", "usd": 0.5, "turns": 1}) + "\n"
                 + json.dumps({"ts": time.time() - 3 * 86400, "usd": 9.0}) + "\n")
        self.assertEqual(self.post("/api/ai/agent/settings", {"agent_budget_usd_day": 0.5})[1],
                         {"parallel": 1, "agent_budget_usd_day": 0.5})
        status, result = self.post("/api/ai/give", {"slug": "plot-erps"})
        self.assertEqual(status, 200, result)
        time.sleep(0.4)
        self.assertEqual(self.item("plot-erps")["state"], "queued")
        self.assertEqual(self.claude.agent_calls(), [])
        centre = self.get("/api/ai/centre")[1]
        self.assertEqual((centre["spent_today"], centre["budget_today"], centre["held"]), (0.5, 0.5, "budget"))
        self.assertEqual(self.post("/api/ai/agent/settings", {"agent_budget_usd_day": 0.75})[0], 200)
        self.wait_state("plot-erps", "review")
        argv = self.claude.agent_calls()[0][0]
        self.assertEqual(argv[argv.index("--max-budget-usd") + 1], "0.25", "a run spends at most what is left of the day")
        for bad in ({"agent_budget_usd_day": -1}, {"agent_budget_usd_day": "5"}, {"agent_budget_usd_day": True}, {}):
            self.assertEqual(self.post("/api/ai/agent/settings", bad)[0], 400, bad)
        self.assertEqual(self.post("/api/ai/agent/settings", {"agent_budget_usd_day": None})[1]["agent_budget_usd_day"], None)

    # ── 1.9 the centre ──

    def test_the_centre_lists_every_item_on_the_machine_with_runs_limits_and_sessions(self) -> None:
        self.claude.gate = threading.Event()
        self.post("/api/ai/agent/assign", {"slug": "plot-erps", "limits": [{"metric": "turns", "max": 40, "per": "run"}]})
        self.post("/api/ai/give", {"project": "second-study", "slug": "clean-eeg", "to": "background"})
        heartbeat(self.home, "s-1", self.second)
        self.wait_state("plot-erps", "running")

        def running_tail():
            items = self.get("/api/ai/centre")[1]["items"]
            found = next((i for i in items if i["slug"] == "plot-erps"), {})
            return found if found.get("log_tail") else None
        running = wait_for(running_tail)
        self.assertEqual((running["state"], running["turns"], running["log_tail"]), ("running", 1, ["Read README.md"]))
        self.assertEqual(running["limits"], [{"metric": "turns", "max": 40, "per": "run"}])
        self.assertTrue(running["started"])
        status, text = self.raw_get("/api/ai/centre")
        centre = json.loads(text)
        queued = next(i for i in centre["items"] if i["slug"] == "clean-eeg")
        self.assertEqual((queued["state"], queued["project"], queued["project_name"]), ("queued", "second-study", "Second Study"))
        self.assertEqual(queued["key"], f"{ai.root_id(self.second)}:clean-eeg")
        self.assertEqual(centre["sessions"], [{"project": "second-study", "root_key": ai.root_id(self.second), "at": centre["sessions"][0]["at"]}])
        self.assertEqual((centre["parallel"], centre["spent_today"], centre["budget_today"], centre["held"]), (1, 0.0, None, None))
        self.assert_no_folder(text)
        self.claude.gate.set()
        self.wait_state("plot-erps", "review")
        self.wait_state_in("second-study", "clean-eeg", "review")
        self.post("/api/ai/agent/reject", {"slug": "plot-erps"})
        centre = self.get("/api/ai/centre")[1]
        done = next(i for i in centre["items"] if i["slug"] == "plot-erps")
        self.assertEqual((done["state"], done["usd"], done["turns"], done["outcome"], done["log_tail"]), ("rejected", 0.12, 3, "review", []))
        self.assertTrue(done["finished"])
        self.assertEqual(centre["spent_today"], 0.24)
        self.assertEqual(self.get("/api/ai/centre?screen=1")[0], 403)

    def test_an_item_closed_on_another_day_leaves_the_centre(self) -> None:
        queue = {"parallel": 1, "items": [
            {"key": "abc:old", "root": str(self.project), "slug": "old", "title": "Old", "state": "accepted", "mode": "background",
             "updated": "2001-01-01T10:00:00Z", "created": "2001-01-01T09:00:00Z"},
            {"key": "abc:open", "root": str(self.base / "gone"), "slug": "open", "title": "Open", "state": "review",
             "mode": "background", "updated": "2001-01-01T10:00:00Z", "created": "2001-01-01T09:00:00Z"}]}
        fx.write(ai.ai_dir(self.home) / "queue.json", json.dumps(queue))
        status, text = self.raw_get("/api/ai/centre")
        items = json.loads(text)["items"]
        self.assertEqual([(i["slug"], i["project"]) for i in items], [("open", None)])
        self.assertEqual(items[0]["limits"], [])
        self.assert_no_folder(text)


@unittest.skipUnless(shutil.which("git"), "needs git")
class BoardRunTest(AiBase):
    """The Claude button on a flowie or hive task: Claude changes that task on its own board, through the board's
    write path, and leaves no project task, queue item, worktree or branch behind."""

    def project_tasks(self) -> set[str]:
        return {p.stem for p in (self.project / ".neuroflow" / "tasks").glob("*/*.md")}

    def board_task(self, root: Path, slug: str) -> Path:
        found = list((root / "tasks").glob(f"*/{slug}.md"))
        self.assertEqual(len(found), 1, found)
        return found[0]

    def give_about(self, level: str, slug: str, title: str, words: str) -> dict:
        obj = {"kind": "task", "id": slug, "level": level, "title": title}
        status, result = self.post("/api/ai/give", {"title": words, "object": obj, "to": "auto"})
        self.assertEqual(status, 200, result)
        return result

    def test_a_flowie_task_is_changed_on_the_flowie_and_nothing_stays_in_the_project(self) -> None:
        before = self.project_tasks()
        result = self.give_about("flowie", "write-intro", "Write the intro", "move to archive")
        self.assertEqual((result["route"], result["slug"], result["level"], result["item"]), ("board", "write-intro", "flowie", None))
        rows = wait_for(lambda: (lambda r: r if len(r) == 2 else None)(self.get(f"/api/ai/thread?id={result['thread']}")[1].get("rows", [])))
        path = self.board_task(self.world["flowie"], "write-intro")
        self.assertEqual(path.parent.name, "archive")
        text = path.read_text(encoding="utf-8")
        self.assertIn("The trip is booked", text)
        self.assertIn("due: 2026-12-24", text)
        self.assertNotIn("agent:", text, "set agent is not a board action")
        self.assertEqual(self.project_tasks(), before, "no stray project task")
        self.assertEqual(self.get("/api/ai/agent")[1]["items"], [], "no queue item")
        self.assertFalse((self.home / ".neuroflow" / "app" / "ai" / "worktrees").exists(), "no worktree")
        self.assertNotIn("agent/", fx.git(self.project, "branch", "--list"), "no branch")
        argv = next(a for a, _ in self.claude.calls if "pressed the Claude button" in a[2])
        self.assertIn("Read", argv[argv.index("--allowedTools") + 1:])
        self.assertIn("Write", argv[argv.index("--disallowedTools") + 1:], "the run itself writes nothing")
        self.assertIn("Write the intro", argv[2], "the task's file is in the prompt")
        self.assertEqual(rows[0]["text"], "move to archive")
        self.assertIn("Archived the task", rows[1]["text"])
        self.assertIn("- move archive: done", rows[1]["text"])
        self.assertIn("- set due 2026-12-24: done", rows[1]["text"])

    def test_a_hive_task_is_changed_on_its_hive_and_a_bad_action_is_reported(self) -> None:
        self.claude.board_report = "## Summary\nMoved it.\n\n## Board actions\n- move to done\n- move nowhere\n- add Book the hotel\n"
        result = self.give_about("hive:example-lab-hive", "rerun-ica", "Re-run ICA", "mark it done and split off the hotel")
        rows = wait_for(lambda: (lambda r: r if len(r) == 2 else None)(self.get(f"/api/ai/thread?id={result['thread']}")[1].get("rows", [])))
        hive = self.world["hive"]
        self.assertEqual(self.board_task(hive, "rerun-ica").parent.name, "done")
        self.assertTrue(list((hive / "tasks").glob("*/book-the-hotel.md")), "the split-off task is on the hive board")
        self.assertIn("- move nowhere: not done", rows[1]["text"])

    def test_a_board_run_is_refused_for_an_unknown_task_or_level_and_on_a_screen(self) -> None:
        for obj in ({"kind": "task", "id": "nope", "level": "flowie", "title": "x"},
                    {"kind": "task", "id": "write-intro", "level": "hive:no-such", "title": "x"}):
            self.assertEqual(self.post("/api/ai/give", {"title": "archive it", "object": obj})[0], 404, obj)
        obj = {"kind": "task", "id": "write-intro", "level": "flowie", "title": "Write the intro"}
        self.assertEqual(self.post("/api/ai/give", {"object": obj})[0], 400, "a board run needs the request")
        self.assertEqual(self.post("/api/ai/give?screen=1", {"title": "archive", "object": obj})[0], 403)

    def test_a_run_that_changed_no_file_leaves_no_worktree_and_is_accepted_without_a_merge(self) -> None:
        self.claude.writes = False
        self.assertEqual(self.post("/api/ai/give", {"slug": "plot-erps", "to": "background"})[0], 200)
        item = self.wait_state("plot-erps", "review")
        self.assertEqual(item["files"], [])
        self.assertFalse(ai.worktree_dir(self.home, self.project, "plot-erps").exists())
        self.assertNotIn("agent/plot-erps", fx.git(self.project, "branch", "--list"))
        status, result = self.post("/api/ai/agent/accept", {"slug": "plot-erps"})
        self.assertEqual((status, result["state"], result["merged_into"]), (200, "accepted", None), result)
        self.assertEqual(self.task("plot-erps").parent.name, "done")
        self.assertEqual(fx.git(self.project, "rev-parse", "HEAD").strip(), self.head, "nothing merged")


HIVE = "hive:example-lab-hive"
MEETING = "2026-12-03-lab.md"
MEETING_TEXT = """---
title: Lab meeting
date: 2026-12-03T10:00:00
level: hive
linked_tasks: []
---

## Agenda

### Tensions
- The coffee machines are dirty — @ana

## Action Items
"""


@unittest.skipUnless(shutil.which("git"), "needs git")
class RequestTest(AiBase):
    """The Claude panel's one request (POST /api/ai/request): a read-only run answers and, when asked, its `## Actions`
    are applied through the app's own write paths — a flowie or hive task changed on its board, a new task (from a
    hive meeting: in that hive, linked to the meeting), or work in the project for Claude."""

    def setUp(self) -> None:
        super().setUp()
        hive = self.world["hive"]
        fx.write(hive / "members.md", "| handle | name |\n|---|---|\n| ana | Ana Example |\n| ben | Ben Example |\n"
                                      "| dr-example | Dana Example |\n")
        fx.write(hive / "meetings" / MEETING, MEETING_TEXT)
        fx.git(hive, "add", "-A")
        fx.git(hive, "commit", "-q", "-m", "meeting")

    def ask(self, prompt: str, context: dict | None = None, thread: str | None = None) -> tuple[dict, list[dict]]:
        body: dict = {"prompt": prompt, "context": context or {"view": "board"}}
        if thread:
            body["thread"] = thread
        want = len(ai.thread_rows(self.home, thread)) + 2 if thread else 2
        status, started = self.post("/api/ai/request", body)
        self.assertEqual(status, 200, started)
        self.assertEqual(set(started), {"job", "stream", "thread"})
        rows = wait_for(lambda: (lambda r: r if len(r) >= want and r[-1]["role"] == "assistant" else None)(
            self.get(f"/api/ai/thread?id={started['thread']}")[1].get("rows", [])))
        return started, rows

    def request_argv(self) -> list[str]:
        return [a for a, _ in self.claude.calls if "typed this request in the app's Claude panel" in a[2]][-1]

    def project_tasks(self) -> set[str]:
        return {p.stem for p in (self.project / ".neuroflow" / "tasks").glob("*/*.md")}

    def stop(self) -> dict:
        return {"kind": "stop", "id": "t9", "title": "The coffee machines are dirty", "level": HIVE}

    def test_a_question_is_answered_read_only_and_nothing_changes(self) -> None:
        before = self.project_tasks()
        started, rows = self.ask("What comes first?", {"view": "project"})
        self.assertEqual([r["role"] for r in rows], ["user", "assistant"])
        self.assertEqual((rows[0]["text"], rows[0]["kind"]), ("What comes first?", "request"))
        self.assertEqual(rows[1]["text"], "The ICA run comes first.")
        argv = self.request_argv()
        self.assertEqual(argv[argv.index("--allowedTools") + 1:argv.index("--disallowedTools")], ai.READ_ONLY)
        self.assertIn("Write", argv[argv.index("--disallowedTools") + 1:])
        self.assertEqual(argv[argv.index("--max-turns") + 1], str(ai.REQUEST_TURNS))
        self.assertNotIn("--resume", argv)
        for words in ("What comes first?", f"`{HIVE}` (Example Lab)", "@ben (Ben Example)", "## Actions", "give <title>"):
            self.assertIn(words, argv[2])
        self.assertEqual(self.project_tasks(), before)
        self.assertEqual(self.get("/api/ai/agent")[1]["items"], [], "no queue item")
        # the same thread goes on, in the same Claude session
        _, rows = self.ask("And then?", {"view": "project"}, started["thread"])
        self.assertEqual([r["role"] for r in rows], ["user", "assistant", "user", "assistant"])
        argv = self.request_argv()
        self.assertEqual(argv[argv.index("--resume") + 1], "s-1")

    def test_a_flowie_task_is_changed_on_the_flowie_and_a_bad_line_says_why(self) -> None:
        self.claude.request_report = ("Done: archived, with a note.\n\n## Actions\n- archive\n- note The trip is booked\n"
                                      "- set due=2026-12-24\n- set agent={}\n- move nowhere/x\n")
        obj = {"kind": "task", "id": "write-intro", "level": "flowie", "title": "Write the intro"}
        before = self.project_tasks()
        _, rows = self.ask("archive it, the trip is booked", {"view": "board", "level": "flowie", "object": obj})
        path = next((self.world["flowie"] / "tasks").glob("*/write-intro.md"))
        self.assertEqual(path.parent.name, "archive")
        text = path.read_text(encoding="utf-8")
        self.assertIn("The trip is booked (Claude, ", text)
        self.assertIn("due: 2026-12-24", text)
        self.assertNotIn("agent:", text)
        self.assertIn("Write the intro", self.request_argv()[2], "the task's file is in the prompt")
        self.assertTrue(rows[1]["text"].startswith("Done: archived, with a note.\n\nDone in the app:"), rows[1]["text"])
        self.assertNotIn("## Actions", rows[1]["text"])
        for line in ("- move archive: done", "- note The trip is booked: done", "- set due 2026-12-24: done"):
            self.assertIn(line, rows[1]["text"])
        self.assertEqual(self.project_tasks(), before, "no project task")

    def test_a_task_asked_for_in_a_hive_meeting_lands_in_that_hive_linked_to_the_meeting(self) -> None:
        self.claude.request_report = ("Done.\n\n## Actions\n- add Clean the coffee machines @Dana due:2026-12-10\n"
                                      "- add project Clean the coffee machines @ben\n- add flowie Buy descaler\n"
                                      f"- add {HIVE} Order filters @zed\n- move done\n")
        before = self.project_tasks()
        context = {"view": "meeting", "level": HIVE, "meeting": MEETING, "object": self.stop()}
        _, rows = self.ask("give Dana a task to clean the coffee machines", context)
        hive = self.world["hive"]
        made = hive / "tasks" / "inbox" / "clean-the-coffee-machines.md"
        text = made.read_text(encoding="utf-8")
        for line in ('title: "Clean the coffee machines"', "owner: dr-example", "due: 2026-12-10",
                     f"source: hive:meetings/{MEETING}", 'project: "oddball-eeg"',
                     'meeting_note: "from the tension: The coffee machines are dirty"'):
            self.assertIn(line, text)
        self.assertIn('From meeting "Lab meeting" (2026-12-03).', text)
        self.assertIn("linked_tasks: [hive:clean-the-coffee-machines]", (hive / "meetings" / MEETING).read_text(encoding="utf-8"))
        self.assertEqual(self.project_tasks(), before, "nothing from a hive meeting on the project board")
        self.assertFalse(list((self.world["flowie"] / "tasks").glob("*/buy-descaler.md")))
        self.assertFalse(list((hive / "tasks").glob("*/order-filters.md")), "an owner off the roster is refused")
        answer = rows[1]["text"]
        self.assertIn("- add Clean the coffee machines @Dana due:2026-12-10: done (hive:clean-the-coffee-machines in "
                      "inbox on Example Lab, linked to the meeting)", answer)
        self.assertIn("- add project Clean the coffee machines @ben: not done (a task from this meeting goes to the "
                      "board of Example Lab, never to project)", answer)
        self.assertIn("- add flowie Buy descaler: not done", answer)
        self.assertIn("- add hive:example-lab-hive Order filters @zed: not done (@zed is not on the roster of Example Lab",
                      answer)
        self.assertIn("- move done: not done (this request is not about a task on the flowie or a hive board)", answer)
        prompt = self.request_argv()[2]
        self.assertIn("The request comes from the meeting 'Lab meeting' (2026-12-03)", prompt)
        self.assertIn(f"a task it asks for goes to `{HIVE}`", prompt)
        self.assertIn("@dr-example (Dana Example)", prompt)
        # asked again: one task more, the meeting links each once
        self.ask("one more, please", context)
        self.assertTrue((hive / "tasks" / "inbox" / "clean-the-coffee-machines-2.md").is_file())
        meeting = (hive / "meetings" / MEETING).read_text(encoding="utf-8")
        self.assertIn("linked_tasks: [hive:clean-the-coffee-machines, hive:clean-the-coffee-machines-2]", meeting)

    def test_during_a_live_meeting_the_task_is_linked_by_its_event_and_the_meeting_file_is_left_alone(self) -> None:
        self.claude.request_report = "Done.\n\n## Actions\n- add Clean the coffee machines @Dana\n"
        hive = self.world["hive"]
        live = hive / "app" / "live" / Path(MEETING).stem
        live.mkdir(parents=True)
        before = (hive / "meetings" / MEETING).read_bytes()
        context = {"view": "meeting", "level": HIVE, "meeting": MEETING, "object": self.stop()}
        _, rows = self.ask("give Dana a task to clean the coffee machines", context)
        self.assertIn("done (hive:clean-the-coffee-machines in inbox on Example Lab, linked to the meeting)", rows[1]["text"])
        self.assertEqual((hive / "meetings" / MEETING).read_bytes(), before, "nobody writes the shared file while it runs")
        events = [json.loads(line) for f in live.glob("*.jsonl") for line in f.read_text(encoding="utf-8").splitlines()]
        self.assertEqual([(e["kind"], e["of"], e["ref"]) for e in events], [("task", "t9", "hive:clean-the-coffee-machines")],
                         "the close links it through this event")

    def test_work_for_claude_from_a_hive_meeting_is_a_project_task_and_not_a_meeting_task(self) -> None:
        self.claude.request_report = "I will draft it.\n\n## Actions\n- give Draft the cleaning rota script\n"
        context = {"view": "meeting", "level": HIVE, "meeting": MEETING, "object": self.stop()}
        _, rows = self.ask("write a script that drafts the cleaning rota", context)
        self.assertIn("- give Draft the cleaning rota script: done (project task draft-the-cleaning-rota-script, "
                      "queued in the background)", rows[1]["text"])
        text = self.task("draft-the-cleaning-rota-script").read_text(encoding="utf-8")
        self.assertIn("owner: agent", text)
        self.assertIn("Asked in the neuroflow app: write a script that drafts the cleaning rota", text)
        for key in ("source:", "meeting_item:", "meeting_note:"):
            self.assertNotIn(key, text, "not a meeting task")
        self.assertIn("linked_tasks: []", (self.world["hive"] / "meetings" / MEETING).read_text(encoding="utf-8"))
        self.assertFalse(list((self.world["hive"] / "tasks").glob("*/draft-the-cleaning-rota-script.md")))

    def test_give_about_a_project_task_hands_over_that_task_and_new_tasks_go_where_they_are_named(self) -> None:
        self.claude.request_report = ("On it.\n\n## Actions\n- give Plot them\n- add hive Book the EEG room @ben\n"
                                      "- add project Check the triggers\n- give Second\n- give Third\n")
        obj = {"kind": "task", "id": "plot-erps", "level": "project", "title": "Plot ERPs"}
        _, rows = self.ask("do this one, and book the room for Ben", {"view": "board", "level": "project", "object": obj})
        answer = rows[1]["text"]
        self.assertIn("- give Plot them: done (project task plot-erps, queued in the background)", answer)
        self.assertIn("Asked in the neuroflow app: do this one", self.task("plot-erps").read_text(encoding="utf-8"))
        self.assertIn("- add hive Book the EEG room @ben: done (hive:book-the-eeg-room in inbox on Example Lab)", answer)
        self.assertIn("owner: ben", (self.world["hive"] / "tasks" / "inbox" / "book-the-eeg-room.md").read_text(encoding="utf-8"))
        self.assertIn("- add project Check the triggers: done (project:check-the-triggers in inbox", answer)
        self.assertNotIn("owner:", self.task("check-the-triggers").read_text(encoding="utf-8"))
        self.assertIn("- give Third: not done (at most 2 tasks for Claude from one request)", answer)

    def test_bad_requests_are_refused(self) -> None:
        self.assertEqual(self.post("/api/ai/request", {"prompt": ""})[0], 400)
        self.assertEqual(self.post("/api/ai/request", {"prompt": "x" * (ai.MAX_PROMPT + 1)})[0], 400)
        self.assertEqual(self.post("/api/ai/request", {"prompt": "x", "thread": "../x"})[0], 400)
        self.assertEqual(self.post("/api/ai/request", {"prompt": "x", "context": {"object": {"kind": "rule", "id": "a", "title": "b"}}})[0], 400)
        for obj in ({"kind": "task", "id": "nope", "level": "flowie", "title": "x"},
                    {"kind": "stop", "id": "t9", "level": "hive:no-such", "title": "x"}):
            self.assertEqual(self.post("/api/ai/request", {"prompt": "x", "context": {"object": obj}})[0], 404, obj)
        self.assertEqual(self.post("/api/ai/request?screen=1", {"prompt": "x"})[0], 403)
        self.assertEqual(self.claude.calls, [], "no run for a refused request")


class ParseTest(unittest.TestCase):
    def test_request_actions_are_read_from_their_section_and_the_answer_keeps_the_rest(self) -> None:
        text = ("Sure.\n\n## Actions\n- add hive:lab Book the EEG room @ben due:2026-12-05\n* add Order caps\n"
                "1. add project   \n- add flowie Ask @ana about caps @ben\n- give Draft the methods\n- give\n"
                "- archive\n- move to review\n- set owner=ben\n- note Booked\n- explode\n- none\n\n## Sources\n- wiki")
        self.assertEqual(ai.parse_actions(text), [
            {"op": "add", "level": "hive:lab", "title": "Book the EEG room", "owner": "ben", "due": "2026-12-05"},
            {"op": "add", "title": "Order caps"},
            {"op": "add", "level": "flowie", "title": "Ask @ana about caps", "owner": "ben"},
            {"op": "give", "title": "Draft the methods"},
            {"op": "move", "value": "archive"}, {"op": "move", "value": "review"},
            {"op": "set", "field": "owner", "value": "ben"}, {"op": "note", "value": "Booked"}])
        self.assertEqual(ai.split_answer(text)[0], "Sure.\n\n## Sources\n- wiki")
        self.assertEqual(ai.parse_actions("## Board actions\n- archive\n"), [{"op": "move", "value": "archive"}])
        self.assertEqual(ai.parse_actions("Just an answer."), [])
        self.assertEqual(ai.split_answer("Just an answer.\r\n"), ("Just an answer.", ""))
        self.assertEqual(len(ai.parse_actions("## Actions\n" + "- give x\n" * 30)), ai.MAX_ACTIONS)
        self.assertEqual(ai.action_words(ai.parse_actions(text)[0]), "add hive:lab Book the EEG room @ben due:2026-12-05")

    def test_board_actions_are_read_from_their_section_and_unknown_lines_are_dropped(self) -> None:
        text = ("Sure.\n\n## Summary\nDone it.\n\n## Board actions\n- archive\n* move to review\n1. set owner=ben\n"
                "- unset due\n- unset title\n- note Booked on Monday\n- add Book the hotel\n- set agent={}\n"
                "- move ../x\n- explode\n- none\n")
        self.assertEqual(ai.parse_board_actions(text), [
            {"op": "move", "value": "archive"}, {"op": "move", "value": "review"},
            {"op": "set", "field": "owner", "value": "ben"}, {"op": "unset", "field": "due"},
            {"op": "note", "value": "Booked on Monday"}, {"op": "add", "value": "Book the hotel"}])
        self.assertEqual(ai.board_summary(text), "Done it.")
        self.assertEqual(ai.parse_board_actions("## Board actions\n- none\n"), [])
        self.assertEqual(ai.parse_board_actions("no sections at all"), [])
        self.assertEqual(len(ai.parse_board_actions("## Board actions\n" + "- archive\n" * 30)), ai.MAX_BOARD_ACTIONS)

    def test_only_a_flowie_or_hive_task_is_a_board_run(self) -> None:
        self.assertTrue(ai.board_object({"kind": "task", "id": "a", "level": "flowie", "title": "t"}))
        self.assertTrue(ai.board_object({"kind": "task", "id": "a", "level": "hive:lab", "title": "t"}))
        for obj in (None, {"kind": "task", "id": "a", "level": "project", "title": "t"}, {"kind": "task", "id": "a", "title": "t"},
                    {"kind": "page", "id": "a", "level": "flowie", "title": "t"}, {"kind": "task", "id": "A b", "level": "flowie", "title": "t"},
                    {"kind": "task", "id": "a", "level": "repo:example.org/x/y", "title": "t"}):
            self.assertFalse(ai.board_object(obj), obj)

    def test_the_report_splits_into_summary_and_questions(self) -> None:
        self.assertEqual(ai.parse_report(REPORT), {"kind": "review", "summary": "Plotted the grand averages.\n\nWrote analysis/plot_erps.py.",
                                                   "questions": ["Which baseline window?"], "followups": []})
        self.assertEqual(ai.parse_report("Just text."), {"kind": "review", "summary": "Just text.", "questions": [], "followups": []})

    def test_every_outcome_kind_is_read_from_its_sections(self) -> None:
        def report(word: str, extra: str = "") -> str:
            return (f"## Outcome\n{word}\n\n## Summary\nDid it.\n\n## Open questions\n- Which window?\n\n"
                    "## Follow-up tasks\n- Plot the topographies — Fz, Cz and Pz\n- Check the trigger delays\n\n" + extra)

        self.assertEqual(ai.parse_report(report("review"))["kind"], "review")
        meeting = ai.parse_report(report("meeting", "## For the meeting\ntension: the baseline window splits the lab\n"))
        self.assertEqual((meeting["kind"], meeting["meeting"]), ("meeting", {"item": "tension", "note": "the baseline window splits the lab"}))
        self.assertEqual(ai.parse_report(report("**Meeting**", "## For the meeting\nERPs are done\n"))["meeting"], {"item": "update", "note": "ERPs are done"})
        self.assertEqual(ai.parse_report(report("meeting", "## For the meeting\nquestion: which reference?\n"))["meeting"]["item"], "question")
        followup = ai.parse_report(report("follow-up"))
        self.assertEqual((followup["kind"], followup["followups"]), ("followup", [
            {"title": "Plot the topographies", "notes": "Fz, Cz and Pz"}, {"title": "Check the trigger delays"}]))
        blocked = ai.parse_report(report("blocked", "## For the meeting\nnone\n\n## Blocked because\nThe epochs file is missing.\n"))
        self.assertEqual((blocked["kind"], blocked["reason"]), ("blocked", "The epochs file is missing."))
        self.assertNotIn("meeting", blocked)
        question = ai.parse_report(report("question"))
        self.assertEqual((question["kind"], question["questions"], question["summary"]), ("question", ["Which window?"], "Did it."))

    def test_malformed_text_reads_as_review(self) -> None:
        for text in (None, "", "## Outcome\nexplode\n## Summary\nx", "## Outcome\n\n## Summary\nx",
                     "## Outcome\nmeeting\n## Summary\nx\n## For the meeting\n(with the outcome meeting only)\n",
                     "## Outcome\nfollowup\n## Follow-up tasks\n- none\n", "## Outcome\nquestion\n## Open questions\n- none\n"):
            self.assertEqual(ai.parse_report(text)["kind"], "review", text)
        self.assertEqual(ai.parse_report("## Outcome\nblocked\n## Summary\nx\n")["reason"], "no reason given")
        self.assertEqual(ai.parse_report("## outcome\r\nquestion\r\n## open questions\r\n- Why?\r\n")["questions"], ["Why?"])

    def test_the_prompt_asks_for_every_closing_section(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fx.write(root / ".neuroflow" / "project_config.md", "---\nproject_name: X\n---\n")
            prompt = ai.agent_prompt(root, root, "plot", "---\ntitle: Plot\n---\n", {"data": "none"}, 1, None, None)
        for heading in ("## Outcome", "## Summary", "## Open questions", "## Follow-up tasks", "## For the meeting", "## Blocked because"):
            self.assertIn(heading, prompt)
        self.assertIn("review", prompt.split("## Outcome")[1].split("## Summary")[0])
        self.assertIn("Never commit, never push", prompt)

    def test_raw_folders_are_denied_unless_ai_processing_allows_them(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fx.write(root / ".neuroflow" / "project_config.md", "---\nproject_name: X\nraw_roots: [data/raw]\n---\n")
            fx.write(root / ".neuroflow" / "ethics" / "status.md", "---\nai_processing: none\nset_by: person\n---\n")
            denied = ai.raw_denials(root, "none")
            self.assertEqual(len(denied), 1)
            self.assertTrue(denied[0].startswith("Read(//") and denied[0].endswith("data/raw/**)"), denied)
            fx.write(root / ".neuroflow" / "ethics" / "status.md", "---\nai_processing: identifiable\nset_by: person\n---\n")
            self.assertEqual(ai.raw_denials(root, "participant"), [])


if __name__ == "__main__":
    unittest.main()
