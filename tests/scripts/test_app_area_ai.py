"""Tests for skills/phase-app/scripts/app_area_ai.py: threads, the bridge to the live session, "fix this", triage
suggestions, drafted health updates and the agent as an assignee (queue, branch, limits, ai_processing, review). A real
server on an ephemeral port, a temp home and a temp project repository; never the real ~/.neuroflow, never a real
claude: every run goes through a fake runner."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import shutil
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("app_fixtures", HERE / "app_fixtures.py")
fx = importlib.util.module_from_spec(_spec)
sys.modules["app_fixtures"] = fx
_spec.loader.exec_module(fx)

app_server = fx.load("app_server")
ai = fx.load("app_area_ai")
areas = fx.load("app_areas")

REPORT = "Plotted the grand averages.\n\n## Summary\nWrote analysis/plot_erps.py.\n\n## Open questions\n- Which baseline window?\n- none\n"


class FakeClaude:
    """Stands in for `claude -p --output-format stream-json`: an agent run writes a file in its folder; a triage run
    answers JSON; anything else answers text. Every call is recorded; `gate` holds a run until it is set."""

    def __init__(self) -> None:
        self.calls: list[tuple[list[str], Path]] = []
        self.gate: threading.Event | None = None
        self.lock = threading.Lock()

    def __call__(self, argv, cwd, on_line, stop) -> int:
        with self.lock:
            self.calls.append((list(argv), Path(cwd)))
        prompt = argv[2]
        on_line(json.dumps({"type": "system", "subtype": "init", "session_id": "s-1"}))
        if self.gate is not None and "neuroflow agent" in prompt:
            self.gate.wait(10)
        if "neuroflow agent" in prompt:
            (Path(cwd) / "analysis").mkdir(exist_ok=True)
            run = sum(1 for a, _ in self.calls if "neuroflow agent" in a[2])
            (Path(cwd) / "analysis" / "plot_erps.py").write_text(f"# run {run}\nprint('erps')\n", encoding="utf-8")
            on_line(json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "Working <b>on</b> it"}]}}))
            on_line(json.dumps({"type": "result", "subtype": "success", "result": REPORT, "num_turns": 3,
                                "total_cost_usd": 0.12, "usage": {"input_tokens": 100, "output_tokens": 50}}))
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


@unittest.skipUnless(shutil.which("git"), "needs git")
class AiAreaTest(unittest.TestCase):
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
        self.assertEqual(self.post("/api/ai/agent/settings", {"parallel": 2})[1], {"parallel": 2})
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


class ParseTest(unittest.TestCase):
    def test_the_report_splits_into_summary_and_questions(self) -> None:
        self.assertEqual(ai.parse_report(REPORT), ("Plotted the grand averages.\n\nWrote analysis/plot_erps.py.", ["Which baseline window?"]))
        self.assertEqual(ai.parse_report("Just text."), ("Just text.", []))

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
