"""Tests for skills/phase-app/scripts/app_area_machines.py and its remote side (app.py machine probe|give|act, the
worker in app_area_ai.py): `machines:` in user.yaml, the fixed ssh command line and its quoting, how an ssh failure
is told apart (unreachable, auth, no neuroflow, version), the probe cache, the routes, remote items in the command
centre, the consent `agent_remote` and the worker's lock, budget and drain.

Never real ssh: the laptop's routes get an injected runner that runs `app.py machine …` locally against a second temp
home (the "lab server"), so the quoting round trip is real. Never a real claude: the worker gets a fake runner. Never
the real ~/.neuroflow."""

from __future__ import annotations

import importlib.util
import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("app_fixtures", HERE / "app_fixtures.py")
fx = importlib.util.module_from_spec(_spec)
sys.modules["app_fixtures"] = fx
_spec.loader.exec_module(fx)

app_server = fx.load("app_server")
app_data = fx.load("app_data")
ai = fx.load("app_area_ai")
mx = fx.load("app_area_machines")
APP = fx.SCRIPTS / "app.py"

_aispec = importlib.util.spec_from_file_location("nf_test_app_area_ai", HERE / "test_app_area_ai.py")
aitest = importlib.util.module_from_spec(_aispec)
_aispec.loader.exec_module(aitest)

SSH_HEAD = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=6"]


def make_project(base: Path, home: Path, card: str, name: str) -> Path:
    """A git project with two tasks, registered in `home`'s local-projects.json under `card`."""
    root = base / "work" / card
    base.mkdir(parents=True, exist_ok=True)
    fx.git(base, "init", "-q", "-b", "main", str(root))
    fx.configure(root)
    fx.write(root / ".neuroflow" / "project_config.md",
             f"---\nnf_schema: 1\nproject_name: {name}\nactive_phase: data-analyze\n---\n")
    fx.write(root / ".neuroflow" / "tasks" / "ready" / "clean-eeg.md", fx.task_text("Clean the EEG", "ready"))
    fx.write(root / ".neuroflow" / "tasks" / "inbox" / "plot-erps.md", fx.task_text("Plot ERPs", "inbox"))
    fx.write(root / "README.md", "# study\n")
    fx.git(root, "add", "-A")
    fx.git(root, "commit", "-q", "-m", "init")
    path = home / ".neuroflow" / "local-projects.json"
    data = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {"projects": []}
    data["projects"].append({"id": card, "path": str(root)})
    fx.write(path, json.dumps(data))
    return root


def run_machine(home: Path, *args: str) -> tuple[int, dict | None, str, str]:
    done = subprocess.run([sys.executable, str(APP), "machine", *args, "--home", str(home)], capture_output=True,
                          text=True, encoding="utf-8", stdin=subprocess.DEVNULL, timeout=120)
    try:
        data = json.loads(done.stdout)
    except ValueError:
        data = None
    return done.returncode, data, done.stdout, done.stderr


class LocalSsh:
    """Stands in for ssh: checks the argv is exactly `ssh -o BatchMode=yes -o ConnectTimeout=6 <alias> <line>`, then
    runs the line's `app.py machine …` part locally against the remote's home — the shell quoting undone by
    shlex.split, as a POSIX shell would. `fail` makes it answer like a failing ssh instead."""

    def __init__(self, homes: dict[str, Path]) -> None:
        self.homes = homes
        self.calls: list[list[str]] = []
        self.fail: tuple[int, str, str] | None = None
        self.lock = threading.Lock()

    def __call__(self, argv: list[str], timeout: float) -> tuple[int, str, str]:
        with self.lock:
            self.calls.append(list(argv))
        assert argv[:5] == SSH_HEAD, argv
        assert len(argv) == 7, argv
        alias, line = argv[5], argv[6]
        assert line.startswith(mx.FIND_APP), line
        if self.fail is not None:
            return self.fail
        words = shlex.split(line.split('exec python3 "$f" ', 1)[1])
        assert words[0] == "machine" and words[2] == "--json", words
        extra = ["--no-worker"] if words[1] in ("give", "act") else []
        done = subprocess.run([sys.executable, str(APP), *words, *extra, "--home", str(self.homes[alias])],
                              capture_output=True, text=True, encoding="utf-8", stdin=subprocess.DEVNULL, timeout=timeout)
        return done.returncode, done.stdout, done.stderr


class UserYamlTest(unittest.TestCase):
    def test_machines_in_both_forms_and_what_is_ignored(self) -> None:
        text = ("name: x\nmachines:\n  - label: lab   # the lab server\n    ssh: labsrv\n"
                "  - {label: hpc, ssh: \"-oProxyCommand=evil\"}\n\n  - ssh: b\n    label: \"me@x\"\n"
                "  - label: lab\n    ssh: other\n  - label: gpu\n    ssh: ana@gpu\nhives: [a/b]\n")
        self.assertEqual(app_data.user_maps(text, "machines")[:2],
                         [{"label": "lab", "ssh": "labsrv"}, {"label": "hpc", "ssh": "-oProxyCommand=evil"}])
        self.assertEqual(app_data.user_maps("machines: [{label: a, ssh: b}, {label: 'c', ssh: d}]  # two\n", "machines"),
                         [{"label": "a", "ssh": "b"}, {"label": "c", "ssh": "d"}])
        self.assertEqual(app_data.user_maps("hives: [a/b]\n", "machines"), [])
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            fx.write(home / ".neuroflow" / "user.yaml", text)
            good, ignored = app_data.user_machines(home)
            self.assertEqual(good, [{"label": "lab", "ssh": "labsrv"}])
            self.assertEqual([i["label"] for i in ignored], ["hpc", "me@x", "lab", "gpu"])
            self.assertIn("never an option", ignored[0]["why"])
            self.assertIn("twice", ignored[2]["why"])


class CommandLineTest(unittest.TestCase):
    def test_the_ssh_argv_is_fixed_and_every_argument_is_quoted(self) -> None:
        nasty = "Plot it'; rm -rf ~; echo \"$HOME\" `id` $(id) --slug=x"
        argv = mx.ssh_argv("lab-server.example", "give", ["--project=oddball", f"--title={nasty}"])
        self.assertEqual(argv[:6], SSH_HEAD + ["lab-server.example"])
        self.assertEqual(len(argv), 7)
        tail = argv[6].split('exec python3 "$f" ', 1)[1]
        self.assertEqual(shlex.split(tail), ["machine", "give", "--json", "--project=oddball", f"--title={nasty}"])
        self.assertTrue(argv[6].startswith(mx.FIND_APP))

    def test_an_alias_that_is_not_a_plain_name_is_refused(self) -> None:
        for alias in ("-oProxyCommand=x", "ana@lab", "lab server", "", "a;b", "x" * 65, "-p22"):
            with self.assertRaises(mx.DataError, msg=alias):
                mx.ssh_argv(alias, "probe", [])
        with self.assertRaises(ValueError):
            mx.remote_command("rm", [])
        with self.assertRaises(ValueError):
            mx.remote_command("give", ["oddball"])

    @unittest.skipUnless(shutil.which("bash") and shutil.which("awk"), "needs a POSIX shell")
    @unittest.skipIf(os.name == "nt" and os.environ.get("CI"), "the line runs on a POSIX server; a Windows runner's bash may be WSL's")
    def test_the_fixed_line_finds_the_newest_neuroflow(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            for market, version in (("neuroflow", "0.2.9"), ("neuroflow", "0.2.31"), ("other", "0.2.30"),
                                    ("neuroflow", "0.10.0-beta")):
                fx.write(home / ".claude" / "plugins" / "cache" / market / "neuroflow" / version / "skills" /
                         "phase-app" / "scripts" / "app.py", "")
            line = mx.FIND_APP + 'echo "$f"'
            done = subprocess.run(["bash", "-c", line], capture_output=True, text=True, timeout=30,
                                  env={**os.environ, "HOME": home.as_posix()})
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertTrue(done.stdout.strip().endswith("neuroflow/0.10.0-beta/skills/phase-app/scripts/app.py"),
                            done.stdout)
            empty = Path(tmp) / "empty"
            empty.mkdir()
            done = subprocess.run(["bash", "-c", line], capture_output=True, text=True, timeout=30,
                                  env={**os.environ, "HOME": empty.as_posix()})
            self.assertEqual(done.returncode, 3)
            self.assertEqual(mx.classify(done.returncode, done.stdout, done.stderr)["kind"], "no-neuroflow")

    def test_each_ssh_failure_has_its_kind(self) -> None:
        cases = [
            ((255, "", "ssh: connect to host lab port 22: Connection timed out\r\n"), "unreachable", "VPN?"),
            ((255, "", "ssh: connect to host 10.0.0.5 port 22: No route to host"), "unreachable", "VPN?"),
            ((255, "", "ssh: Could not resolve hostname lab: Name or service not known"), "unreachable", "VPN?"),
            ((-1, "", "ssh timed out after 45 s"), "unreachable", "VPN?"),
            ((255, "", "ana@lab: Permission denied (publickey)."), "auth", "key"),
            ((255, "", "Host key verification failed."), "auth", "known_hosts"),
            ((3, "", "neuroflow-machine: no-neuroflow\n"), "no-neuroflow", "neuroflow"),
            ((127, "", "sh: 1: exec: python3: not found"), "no-neuroflow", "python3"),
            ((2, "", "app.py: error: argument command: invalid choice: 'machine'"), "version", "older"),
            ((0, json.dumps({"protocol": 2, "version": "0.3.0"}), ""), "version", "newer"),
            ((0, json.dumps({"version": "0.2.31"}), ""), "version", "older"),
            ((1, json.dumps({"protocol": 1, "finding": "agent_remote is not on"}), ""), "finding", "agent_remote"),
            ((0, json.dumps({"protocol": 1, "projects": []}), ""), "ok", None),
            ((0, "Welcome to the lab server\n" + json.dumps({"protocol": 1}) + "\n", ""), "ok", None),
            ((70, "", "something odd\n"), "error", "something odd"),
        ]
        for (code, out, err), kind, word in cases:
            got = mx.classify(code, out, err)
            self.assertEqual(got["kind"], kind, (code, err))
            if word:
                self.assertIn(word, got["why"], (code, err))


    def test_what_a_machine_sends_is_checked_and_bounded(self) -> None:
        probe = mx.clean_probe({"protocol": 1, "queue": {"not": "a list"}, "projects": [
            {"project": "../x", "name": "bad"}, {"project": "ok-1", "name": "x" * 500, "dirty": "yes", "ahead": True}]})
        self.assertEqual(probe["queue"], [])
        self.assertEqual(probe["projects"][0]["project"], "ok-1")
        self.assertEqual(len(probe["projects"]), 1)
        self.assertEqual((len(probe["projects"][0]["name"]), probe["projects"][0]["dirty"], probe["projects"][0]["ahead"]),
                         (120, None, None))
        items = mx.clean_probe({"queue": [{"slug": "a", "state": "review", "questions": "no", "files": [{"path": 3}]},
                                          {"slug": "B!", "state": "review"}, {"slug": "c", "state": "exploded"}]})["queue"]
        self.assertEqual([(i["slug"], i["questions"], i["files"]) for i in items], [("a", [], [])])


@unittest.skipUnless(shutil.which("git"), "needs git")
class RemoteSideTest(unittest.TestCase):
    """app.py machine probe|give|act, run locally against a temp home and project (what ssh runs on the server)."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.base = Path(self._tmp.name).resolve()
        self.home = self.base / "server-home"
        fx.write(self.home / ".neuroflow" / "user.yaml", "glia_host: lab-pc\n")
        self.root = make_project(self.base, self.home, "oddball-eeg", "Oddball EEG")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def consent(self) -> None:
        fx.write(self.home / ".neuroflow" / "user.yaml", "glia_host: lab-pc\nagent_remote: on\n")

    def test_probe_reads_without_consent_and_shows_no_folder(self) -> None:
        fx.write(self.root / "notes.txt", "uncommitted\n")
        code, data, out, err = run_machine(self.home, "probe", "--json")
        self.assertEqual(code, 0, err)
        self.assertEqual(data["protocol"], mx.PROTOCOL)
        self.assertFalse(data["agent_remote"])
        self.assertEqual(data["host"], "lab-pc")
        self.assertEqual(data["projects"], [{"project": "oddball-eeg", "name": "Oddball EEG", "phase": "data-analyze",
                                             "branch": "main", "ahead": None, "behind": None, "dirty": True,
                                             "tasks_open": 2}])
        for raw in (str(self.base), self.base.as_posix(), str(self.home)):
            self.assertNotIn(raw, out)
            self.assertNotIn(raw.replace("\\", "\\\\"), out)

    def test_give_and_act_need_the_machines_own_consent(self) -> None:
        code, data, _, _ = run_machine(self.home, "give", "--project", "oddball-eeg", "--slug", "clean-eeg", "--json",
                                       "--no-worker")
        self.assertEqual(code, 1)
        self.assertIn("agent_remote", data["finding"])
        code, data, _, _ = run_machine(self.home, "act", "--project", "oddball-eeg", "--slug", "clean-eeg",
                                       "--action", "cancel", "--json", "--no-worker")
        self.assertEqual(code, 1)
        self.assertIn("agent_remote", data["finding"])
        self.assertFalse((self.home / ".neuroflow" / "app" / "ai" / "queue.json").exists(), "nothing changed")

    def test_give_queues_for_the_worker_and_act_takes_it_back(self) -> None:
        self.consent()
        code, data, out, err = run_machine(self.home, "give", "--project", "oddball-eeg", "--slug", "clean-eeg",
                                           "--json", "--no-worker")
        self.assertEqual(code, 0, err + out)
        self.assertEqual((data["slug"], data["project"], data["state"]), ("clean-eeg", "oddball-eeg", "queued"))
        self.assertEqual(data["item"]["via"], "machine")
        self.assertNotIn(str(self.base), out)
        queue = ai.load_queue(self.home)
        self.assertEqual([(i["slug"], i["via"], i["mode"]) for i in queue["items"]], [("clean-eeg", "machine", "background")])
        self.assertIn("owner: agent", (self.root / ".neuroflow" / "tasks" / "ready" / "clean-eeg.md").read_text(encoding="utf-8"))
        code, data, _, _ = run_machine(self.home, "give", "--project", "oddball-eeg", "--slug", "clean-eeg", "--json",
                                       "--no-worker")
        self.assertEqual(code, 1, "already the agent's")
        code, data, out, err = run_machine(self.home, "give", "--project", "oddball-eeg", "--title", "Check the montage",
                                           "--notes", "Two lines\nof notes", "--json", "--no-worker")
        self.assertEqual(code, 0, err)
        self.assertEqual(data["slug"], "check-the-montage")
        code, data, _, err = run_machine(self.home, "probe", "--json")
        self.assertTrue(data["agent_remote"])
        self.assertEqual(sorted(i["slug"] for i in data["queue"]), ["check-the-montage", "clean-eeg"])
        self.assertEqual({i["project"] for i in data["queue"]}, {"oddball-eeg"})
        code, data, _, err = run_machine(self.home, "act", "--project", "oddball-eeg", "--slug", "clean-eeg",
                                         "--action", "cancel", "--json", "--no-worker")
        self.assertEqual(code, 0, err)
        self.assertEqual(data["state"], "cancelled")
        self.assertNotIn("owner:", (self.root / ".neuroflow" / "tasks" / "ready" / "clean-eeg.md").read_text(encoding="utf-8"))
        code, data, _, _ = run_machine(self.home, "act", "--project", "oddball-eeg", "--slug", "clean-eeg",
                                       "--action", "accept", "--json", "--no-worker")
        self.assertEqual(code, 1, "not waiting for review")
        code, data, _, _ = run_machine(self.home, "act", "--project", "no-such", "--slug", "clean-eeg",
                                       "--action", "cancel", "--json", "--no-worker")
        self.assertEqual(code, 1)
        code, _, _, _ = run_machine(self.home, "act", "--project", "oddball-eeg", "--slug", "clean-eeg",
                                    "--action", "explode", "--json")
        self.assertEqual(code, 2, "argparse refuses an unknown action")


@unittest.skipUnless(shutil.which("git"), "needs git")
class WorkerTest(unittest.TestCase):
    """The worker's drain, in process with a fake claude: limits, the budget, the consent and its lock."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.base = Path(self._tmp.name).resolve()
        self.home = self.base / "server-home"
        fx.write(self.home / ".neuroflow" / "user.yaml", "agent_remote: on\n")
        self.root = make_project(self.base, self.home, "oddball-eeg", "Oddball EEG")
        self.claude = aitest.FakeClaude()

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def give(self, slug: str) -> None:
        mx.machine_give(self.home, "oddball-eeg", slug, None, None, worker=False)

    def headless(self):
        return ai.Headless(self.home, runner=self.claude, claude="claude")

    def test_the_worker_runs_what_another_machine_gave_to_review(self) -> None:
        self.give("clean-eeg")
        self.give("plot-erps")
        result = ai.drain(self.home, "oddball-eeg", self.headless())
        self.assertEqual(result["held"], None)
        self.assertEqual(sorted((r["slug"], r["state"]) for r in result["ran"]), [("clean-eeg", "review"), ("plot-erps", "review")])
        self.assertEqual(len(self.claude.agent_calls()), 2)
        self.assertTrue((self.root / ".neuroflow" / "tasks" / "review" / "clean-eeg.md").is_file())
        self.assertFalse(ai.worker_path(self.home).exists(), "the lock is let go")
        log = ai.read_jsonl(ai.log_path(self.home, ai.find_item(ai.load_queue(self.home), ai.item_key(self.root.resolve(), "clean-eeg"))))
        self.assertTrue(any(r.get("type") == "result" for r in log), "the run's lines are in its log")
        probe = mx.machine_probe(self.home)
        self.assertEqual([i["state"] for i in probe["queue"]], ["review", "review"])
        self.assertEqual(probe["queue"][0]["turns"], 3)
        data = mx.machine_act(self.home, "oddball-eeg", "clean-eeg", "changes", "Use the 0.1 Hz data", worker=False)
        self.assertEqual(data["state"], "queued")
        data = mx.machine_act(self.home, "oddball-eeg", "plot-erps", "accept", None, worker=False)
        self.assertEqual(data["state"], "accepted")
        self.assertTrue((self.root / "analysis" / "plot_erps.py").is_file(), "merged on that machine")

    def test_one_worker_at_a_time_and_a_dead_ones_lock_is_taken_over(self) -> None:
        self.give("clean-eeg")
        fx.write(ai.worker_path(self.home), json.dumps({"pid": os.getpid(), "project": None, "key": None}))
        result = ai.drain(self.home, "oddball-eeg", self.headless())
        self.assertTrue(result["busy"])
        self.assertEqual(self.claude.agent_calls(), [])
        fx.write(ai.worker_path(self.home), json.dumps({"pid": 999999999, "project": None, "key": None}))
        result = ai.drain(self.home, "oddball-eeg", self.headless())
        self.assertFalse(result["busy"])
        self.assertEqual([r["slug"] for r in result["ran"]], ["clean-eeg"])

    def test_the_app_on_that_machine_leaves_a_machine_task_to_the_worker(self) -> None:
        self.give("clean-eeg")
        self.give("plot-erps")
        key = ai.item_key(self.root.resolve(), "plot-erps")
        queue = ai.load_queue(self.home)
        ai.find_item(queue, key).update(state="running", job="j-000000000001")
        ai.save_queue(self.home, queue)
        fx.write(ai.worker_path(self.home), json.dumps({"pid": os.getpid(), "project": "oddball-eeg", "key": key}))
        app = app_server.App(self.home, root=self.root, runner=self.claude, agent=None, sync=False, sig_ttl=0.0)
        app.start(port=0)
        try:
            served = sys.modules["app_area_ai"]
            served.agents(app).pump()
            client = fx.Client(app.port, app.token, app.default_ctx.id)
            status, centre = client.get("/api/ai/centre")
            self.assertEqual(status, 200, centre)
            self.assertEqual(sorted((i["slug"], i["state"]) for i in centre["items"]),
                             [("clean-eeg", "queued"), ("plot-erps", "running")],
                             "the app neither starts a machine task nor calls the worker's run stopped")
            self.assertEqual(self.claude.agent_calls(), [])
        finally:
            app.close()

    def test_the_budget_and_the_consent_hold_the_worker(self) -> None:
        self.give("clean-eeg")
        queue = ai.load_queue(self.home)
        queue["agent_budget_usd_day"] = 0.05
        ai.save_queue(self.home, queue)
        ai.append_jsonl(ai.ai_dir(self.home) / "runs.jsonl", {"ts": __import__("time").time(), "usd": 0.06})
        result = ai.drain(self.home, None, self.headless())
        self.assertEqual((result["held"], result["ran"]), ("budget", []))
        queue = ai.load_queue(self.home)
        queue["agent_budget_usd_day"] = None
        ai.save_queue(self.home, queue)
        fx.write(self.home / ".neuroflow" / "user.yaml", "agent_remote: off\n")
        result = ai.drain(self.home, None, self.headless())
        self.assertEqual((result["held"], result["ran"]), ("consent", []))
        self.assertEqual(ai.load_queue(self.home)["items"][0]["state"], "queued")


@unittest.skipUnless(shutil.which("git"), "needs git")
class MachinesRoutesTest(unittest.TestCase):
    """The laptop: a server whose `lab` machine is a second temp home reached through LocalSsh."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.base = Path(self._tmp.name).resolve()
        self.world = fx.make_world(self.base)
        self.home = self.world["home"]
        with open(self.home / ".neuroflow" / "user.yaml", "a", encoding="utf-8") as fh:
            fh.write("machines:\n  - label: lab\n    ssh: labsrv\n  - {label: hpc, ssh: hpc1}\n")
        self.server = self.base / "server-home"
        fx.write(self.server / ".neuroflow" / "user.yaml", "glia_host: lab-pc\nagent_remote: on\n")
        self.remote_root = make_project(self.base / "srv", self.server, "oddball-eeg", "Oddball EEG")
        self.ssh = LocalSsh({"labsrv": self.server, "hpc1": self.server})
        self.app = app_server.App(self.home, root=self.world["project"], runner=aitest.FakeClaude(), agent=None,
                                  sync=False, sig_ttl=0.0)
        self.app.start(port=0)
        # the server's areas loaded their own copy of the module: its routes use that one's machines
        self.machines = sys.modules["app_area_machines"].machines(self.app)
        self.machines.runner = self.ssh
        self.client = fx.Client(self.app.port, self.app.token, self.app.default_ctx.id)

    def tearDown(self) -> None:
        self.app.close()
        self._tmp.cleanup()

    def get(self, path, **kw):
        return self.client.get(path, **kw)

    def post(self, path, obj, **kw):
        return self.client.post(path, obj, **kw)

    def machine(self, label: str) -> dict:
        _, data = self.get("/api/machines")
        return next(m for m in data["machines"] if m["label"] == label)

    def test_a_request_never_runs_ssh_and_a_probe_fills_the_cache(self) -> None:
        status, data = self.get("/api/machines")
        self.assertEqual(status, 200, data)
        self.assertEqual([(m["label"], m["state"]) for m in data["machines"]], [("lab", "unknown"), ("hpc", "unknown")])
        self.get("/api/ai/centre")
        self.assertEqual(self.ssh.calls, [], "no ssh in a GET")
        self.machines.probe_all(["lab"])
        lab = self.machine("lab")
        self.assertEqual(lab["state"], "ok")
        self.assertTrue(lab["agent_remote"])
        self.assertEqual(lab["host"], "lab-pc")
        self.assertEqual([(p["project"], p["branch"], p["dirty"], p["tasks_open"]) for p in lab["projects"]],
                         [("oddball-eeg", "main", False, 2)])
        self.assertIsNotNone(lab["last_seen"])
        cache = json.loads((self.home / ".neuroflow" / "app" / "machines.json").read_text(encoding="utf-8"))
        self.assertEqual(cache["machines"]["lab"]["state"], "ok")
        self.assertEqual(self.get("/api/machines?screen=1")[0], 403)

    def test_an_unreachable_machine_keeps_what_it_last_showed(self) -> None:
        self.machines.probe_all(["lab"])
        seen = self.machine("lab")["last_seen"]
        self.ssh.fail = (255, "", "ssh: connect to host lab port 22: Connection timed out")
        self.machines.probe_all(["lab"])
        lab = self.machine("lab")
        self.assertEqual(lab["state"], "unreachable")
        self.assertIn("VPN?", lab["why"])
        self.assertEqual(lab["last_seen"], seen)
        self.assertEqual(len(lab["projects"]), 1, "the last projects stay, marked by the state")
        status, data = self.post("/api/machines/lab/give", {"project": "oddball-eeg", "slug": "clean-eeg"})
        self.assertEqual((status, data.get("finding")), (503, "unreachable"), data)
        self.ssh.fail = (255, "", "ana@lab: Permission denied (publickey).")
        self.machines.probe_all(["lab"])
        self.assertEqual(self.machine("lab")["state"], "auth")

    def test_give_and_act_on_the_other_machine_and_its_items_in_the_command_centre(self) -> None:
        status, result = self.post("/api/machines/lab/give", {"project": "oddball-eeg", "slug": "clean-eeg"})
        self.assertEqual(status, 200, result)
        self.assertEqual((result["route"], result["machine"], result["slug"]), ("machine", "lab", "clean-eeg"))
        self.assertEqual(result["item"]["machine"], "lab")
        status, result = self.post("/api/ai/give", {"to": "machine", "machine": "lab", "project": "oddball-eeg",
                                                    "title": "Check the montage", "notes": "Fz looks flat",
                                                    "object": {"kind": "figure", "id": "fig-1", "title": "ERP at Fz"}})
        self.assertEqual(status, 200, result)
        self.assertEqual(result["route"], "machine")
        notes = (self.remote_root / ".neuroflow" / "tasks" / "inbox" / "check-the-montage.md").read_text(encoding="utf-8")
        self.assertIn("Fz looks flat", notes)
        self.assertIn("About: figure “ERP at Fz”", notes)
        self.machines.probe_all(["lab"])
        status, centre = self.get("/api/ai/centre")
        remote = [i for i in centre["items"] if i.get("machine") == "lab"]
        self.assertEqual(sorted(i["slug"] for i in remote), ["check-the-montage", "clean-eeg"])
        self.assertTrue(all(i["key"].startswith("lab/") and i["project"] == "oddball-eeg" for i in remote))
        self.assertNotIn(str(self.server), json.dumps(centre))
        self.assertNotIn(self.server.as_posix(), json.dumps(centre))
        lab = self.machine("lab")
        self.assertEqual((lab["queued"], lab["projects"][0]["queued"]), (2, 2))
        status, result = self.post("/api/machines/lab/act", {"project": "oddball-eeg", "slug": "clean-eeg", "action": "cancel"})
        self.assertEqual((status, result.get("state")), (200, "cancelled"), result)
        status, result = self.post("/api/machines/lab/act", {"project": "oddball-eeg", "slug": "clean-eeg", "action": "accept"})
        self.assertEqual((status, result.get("finding")), (409, "remote"), result)

    def test_the_other_machines_consent_and_bad_input(self) -> None:
        fx.write(self.server / ".neuroflow" / "user.yaml", "agent_remote: off\n")
        status, data = self.post("/api/machines/lab/give", {"project": "oddball-eeg", "slug": "clean-eeg"})
        self.assertEqual(status, 409, data)
        self.assertIn("agent_remote", data["error"])
        before = len(self.ssh.calls)
        for path, body, want in (
                ("/api/machines/nope/give", {"project": "oddball-eeg", "slug": "a"}, 404),
                ("/api/machines/lab/give", {"project": "../x", "slug": "a"}, 400),
                ("/api/machines/lab/give", {"project": "oddball-eeg", "slug": "A B"}, 400),
                ("/api/machines/lab/give", {"project": "oddball-eeg"}, 400),
                ("/api/machines/lab/give", {"project": "oddball-eeg", "title": "two\x00parts"}, 400),
                ("/api/machines/lab/act", {"project": "oddball-eeg", "slug": "a", "action": "merge"}, 400),
                ("/api/machines/lab/act", {"project": "oddball-eeg", "slug": "a", "action": "changes"}, 400),
                ("/api/ai/give", {"to": "machine", "machine": "-oProxyCommand=x", "project": "p", "slug": "a"}, 400),
                ("/api/machines/check", {"label": "nope"}, 404)):
            status, data = self.post(path, body)
            self.assertEqual(status, want, (path, body, data))
        self.assertEqual(len(self.ssh.calls), before, "nothing bad reaches ssh")
        self.assertEqual(self.post("/api/machines/lab/give?screen=1", {"project": "oddball-eeg", "slug": "a"})[0], 403)

    def test_a_newer_or_older_neuroflow_there_is_a_version_finding(self) -> None:
        self.ssh.fail = (0, json.dumps({"protocol": mx.PROTOCOL + 1, "version": "9.0.0"}), "")
        self.machines.probe_all(["lab"])
        lab = self.machine("lab")
        self.assertEqual(lab["state"], "version")
        self.assertIn("newer", lab["why"])
        self.ssh.fail = (3, "", "neuroflow-machine: no-neuroflow")
        self.machines.probe_all(["lab"])
        self.assertEqual(self.machine("lab")["state"], "no-neuroflow")
        status, centre = self.get("/api/ai/centre")
        self.assertEqual([i for i in centre["items"] if i.get("machine")], [], "only reachable machines' items")

    def test_settings_shows_the_machines_read_only(self) -> None:
        status, data = self.get("/api/settings")
        self.assertEqual(status, 200, data)
        self.assertEqual(data["machines"], [{"label": "lab", "ssh": "labsrv"}, {"label": "hpc", "ssh": "hpc1"}])
        self.assertEqual(data["machines_ignored"], [])
        status, data = self.post("/api/settings", {"user": {"machines": []}})
        self.assertEqual(status, 400, "the app never writes machines")


if __name__ == "__main__":
    unittest.main()
