"""Tests for skills/phase-app/scripts/app_area_glias.py: the person's glias in the app — `glias:` in user.yaml, the
viewer clones, the heartbeat ref, GET /api/glias, a task sent and a reply (one inbox file each, committed and
pushed), the glias' rows in the command centre, bad input, unknown glias, the shared screen, and no folder path in
any answer.

Each glia's remote is a local bare repository reached through an https URL (url.insteadOf in the environment), and
its heartbeat is planted with plumbing, the way app_sync.publish_presence makes presence. Never the network, never a
real claude, never the real ~/.neuroflow."""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("app_fixtures", HERE / "app_fixtures.py")
fx = importlib.util.module_from_spec(_spec)
sys.modules["app_fixtures"] = fx
_spec.loader.exec_module(fx)

app_server = fx.load("app_server")
app_data = fx.load("app_data")
ai = fx.load("app_area_ai")
gl = fx.load("app_area_glias")

_aispec = importlib.util.spec_from_file_location("nf_test_app_area_ai_g", HERE / "test_app_area_ai.py")
aitest = importlib.util.module_from_spec(_aispec)
_aispec.loader.exec_module(aitest)


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


NOW = datetime.now(timezone.utc).replace(microsecond=0)
TODAY = NOW.strftime("%Y%m%d")


def done_text(task_id: str, title: str, outcome: str, body: str, **extra) -> str:
    lines = ["---", f"id: {task_id}", f"title: {json.dumps(title)}", f"outcome: {outcome}",
             f"started: {iso(NOW - timedelta(minutes=30))}", f"finished: {iso(NOW - timedelta(minutes=5))}",
             "turns: 12", "usd: 0.41"]
    lines += [f"{k}: {v}" for k, v in extra.items()]
    return "\n".join(lines + ["---", "", body, ""])


def glia_files(name: str) -> dict[str, str]:
    q = f"{TODAY}-080000-score-the-questionnaires"
    b = f"{TODAY}-081500-epoch-the-sleep-data"
    r = f"{TODAY}-083000-plot-the-erps"
    old = "20200101-090000-an-old-review"
    return {
        "glia.md": f"---\nname: {name}\ndescription: Runs the nightly checks\ncreated: 2026-11-01\n"
                   "tools: [Read, Glob, Grep, Edit, Write]\ndata: none\nprojects: [oddball-eeg]\n---\n\nCheck the data.\n",
        "schedule.json": json.dumps({"jobs": []}) + "\n",
        ".gitattributes": "journal/*.md merge=union\n",
        "memory.md": "# memory\n",
        "journal/2026-11.md": "- 2026-11-28T08:00Z started\n",
        "inbox/.gitkeep": "",
        f"inbox/{TODAY}-090000-check-the-montage.md":
            f"---\nid: {TODAY}-090000-check-the-montage\ntitle: \"Check the montage\"\nfrom: \"ana\"\n"
            f"at: {iso(NOW - timedelta(minutes=10))}\nproject: oddball-eeg\n---\n\nFz looks flat.\n",
        f"done/{q}.md": done_text(q, "Score the questionnaires", "question",
                                  "## Summary\nScored 24 of 25.\n\n## Open questions\n- Keep sub-11, whose answers stop at item 12?\n",
                                  project="oddball-eeg", branch=f"glia/{q}"),
        f"done/{b}.md": done_text(b, "Epoch the sleep data", "blocked",
                                  "## Summary\nNothing ran.\n\n## Blocked because\nThe raw nights are not on this machine.\n"),
        f"done/{r}.md": done_text(r, "Plot the ERPs", "review", "## Summary\nPlotted P300 at Pz; see the branch.\n",
                                  project="oddball-eeg", branch=f"glia/{r}"),
        f"done/{old}.md": done_text(old, "An old review", "review", "## Summary\nLong ago.\n").replace(
            f"finished: {iso(NOW - timedelta(minutes=5))}", "finished: 2020-01-01T10:00:00Z"),
    }


def plant_heartbeat(bare: Path, beat: dict) -> None:
    """refs/glia/heartbeat in the glia's remote: one parentless commit holding heartbeat.json (plumbing, bytes)."""
    def plumbing(args: list[str], data: bytes | None = None) -> str:
        env = {**os.environ, "GIT_AUTHOR_NAME": "glia", "GIT_AUTHOR_EMAIL": "glia@example.org",
               "GIT_COMMITTER_NAME": "glia", "GIT_COMMITTER_EMAIL": "glia@example.org"}
        proc = subprocess.run(["git", "-C", str(bare), *args], input=data, capture_output=True, env=env)
        assert proc.returncode == 0, proc.stderr
        return proc.stdout.decode("utf-8").strip()

    blob = plumbing(["hash-object", "-w", "--stdin"], json.dumps(beat).encode("utf-8"))
    tree = plumbing(["mktree"], f"100644 blob {blob}\theartbeat.json\n".encode("utf-8"))
    commit = plumbing(["commit-tree", tree, "-m", "heartbeat"])
    plumbing(["update-ref", gl.HEARTBEAT_REF, commit])


def bare_file(bare: Path, rel: str) -> str:
    return fx.git(bare, "show", f"main:{rel}")


def bare_files(bare: Path, folder: str) -> list[str]:
    return sorted(fx.git(bare, "ls-tree", "--name-only", f"main:{folder}").split())


def all_strings(value) -> list[str]:
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        return [s for k, v in value.items() for s in [str(k), *all_strings(v)]]
    if isinstance(value, list):
        return [s for v in value for s in all_strings(v)]
    return []


class UserYamlTest(unittest.TestCase):
    def test_glias_in_both_forms_and_what_is_ignored(self) -> None:
        text = ("name: x\nglias:\n  - name: glia-nightly\n    repo: ana/glia-nightly\n"
                "  - {name: glia-lit, repo: \"https://example.org/ana/glia-lit.git\"}\n"
                "  - name: Bad_Name\n    repo: ana/x\n  - name: glia-local\n    repo: /home/ana/glia\n"
                "  - name: glia-nightly\n    repo: ana/other\n  - name: glia-ssh\n    repo: git@example.org:ana/glia-ssh.git\n")
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            fx.write(home / ".neuroflow" / "user.yaml", text)
            good, ignored = app_data.user_glias(home)
        self.assertEqual([g["name"] for g in good], ["glia-nightly", "glia-lit", "glia-ssh"])
        self.assertEqual([i["name"] for i in ignored], ["Bad_Name", "glia-local", "glia-nightly"])
        self.assertIn("never a folder", ignored[1]["why"])
        self.assertNotIn("/home/ana", json.dumps(ignored))
        self.assertIn("twice", ignored[2]["why"])
        self.assertEqual([app_data.glia_repo_name(g["repo"]) for g in good], ["ana/glia-nightly", "ana/glia-lit", "ana/glia-ssh"])
        self.assertEqual(gl.repo_url("ana/glia-nightly"), "https://github.com/ana/glia-nightly.git")

    def test_a_task_file_follows_the_contract(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            clone = Path(tmp)
            stamp = datetime(2026, 11, 28, 10, 15, 0, tzinfo=timezone.utc).timestamp()
            first = gl.write_task(clone, 'Check the "montage" — Fz', "Fz looks flat.\n", "ana", stamp, "oddball-eeg",
                                  None, {"kind": "figure", "id": "fig-1", "title": "ERP at Fz"})
            second = gl.write_task(clone, 'Check the "montage" — Fz', "", "ana", stamp)
            self.assertEqual(first, "20261128-101500-check-the-montage-fz")
            self.assertEqual(second, "20261128-101500-check-the-montage-fz-2")
            raw = (clone / "inbox" / f"{first}.md").read_bytes()
            self.assertNotIn(b"\r\n", raw)
            fm, body = gl.read_file(clone / "inbox" / f"{first}.md")
            self.assertEqual((fm["id"], gl.unquote(fm["title"]), fm["from"], fm["at"], fm["project"]),
                             (first, 'Check the "montage" — Fz', "ana", "2026-11-28T10:15:00Z", "oddball-eeg"))
            self.assertEqual(fm["object"], {"kind": "figure", "id": "fig-1", "title": "ERP at Fz"})
            self.assertEqual(body.strip(), "Fz looks flat.")
            self.assertTrue(gl.ID_RE.match(first))
            self.assertEqual(gl.slug_of("Über — ½ the data!!"), "uber-12-the-data")
            self.assertEqual(gl.slug_of("!!!"), "task")


class GliasRoutesTest(unittest.TestCase):
    """A server whose person has two glias: glia-nightly, alive and working, and glia-lit, last seen two hours ago."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.base = Path(self._tmp.name).resolve()
        self.world = fx.make_world(self.base)
        self.home = self.world["home"]
        self.bares: dict[str, Path] = {}
        self._env = {k: os.environ.get(k) for k in ("GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0",
                                                     "GIT_CONFIG_KEY_1", "GIT_CONFIG_VALUE_1")}
        for i, name in enumerate(("glia-nightly", "glia-lit")):
            seed_clone = self.base / "seedclones" / name
            self.bares[name] = fx.bare_with_clone(self.base, name, seed_clone, glia_files(name))
            os.environ[f"GIT_CONFIG_KEY_{i}"] = f"url.{self.bares[name].as_posix()}.insteadOf"
            os.environ[f"GIT_CONFIG_VALUE_{i}"] = f"https://example.org/ana/{name}" + (".git" if name == "glia-lit" else "")
        os.environ["GIT_CONFIG_COUNT"] = "2"
        with open(self.home / ".neuroflow" / "user.yaml", "a", encoding="utf-8") as fh:
            fh.write("glias:\n  - name: glia-nightly\n    repo: https://example.org/ana/glia-nightly\n"
                     "  - {name: glia-lit, repo: \"https://example.org/ana/glia-lit.git\"}\n"
                     "  - name: glia-local\n    repo: " + (self.base / "remotes" / "x.git").as_posix() + "\n")
        task = f"{TODAY}-090000-check-the-montage"
        plant_heartbeat(self.bares["glia-nightly"], {
            "name": "glia-nightly", "machine": "lab-server", "at": iso(datetime.now(timezone.utc)), "state": "working",
            "task": {"id": task, "title": "Check the montage", "started": iso(NOW - timedelta(minutes=2))},
            "inbox": 1, "version": "0.2.32", "protocol": 1})
        plant_heartbeat(self.bares["glia-lit"], {
            "name": "glia-lit", "machine": "lab-server", "at": iso(datetime.now(timezone.utc) - timedelta(hours=2)),
            "state": "idle", "inbox": 1, "version": "0.2.32", "protocol": 1,
            "warning": "could not read " + str(self.base / "secret" / "notes.md")})
        self.app = app_server.App(self.home, root=self.world["project"], runner=aitest.FakeClaude(), agent=None,
                                  sync=False, sig_ttl=0.0)
        self.app.start(port=0)
        self.glias = sys.modules["app_area_glias"].glias(self.app)  # the server's areas loaded their own copy
        self.client = fx.Client(self.app.port, self.app.token, self.app.default_ctx.id)
        self.answers: list[object] = []

    def tearDown(self) -> None:
        self.app.close()
        for key, value in self._env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self._tmp.cleanup()

    def get(self, path, **kw):
        status, data = self.client.get(path, **kw)
        self.answers.append(data)
        return status, data

    def post(self, path, obj, **kw):
        status, data = self.client.post(path, obj, **kw)
        self.answers.append(data)
        return status, data

    def glia(self, name: str) -> dict:
        status, data = self.get("/api/glias")
        self.assertEqual(status, 200, data)
        return next(g for g in data["glias"] if g["name"] == name)

    def assert_no_paths(self) -> None:
        forms = {str(self.base), self.base.as_posix(), str(self.home), self.home.as_posix(), "/remotes/", "seedclones"}
        for text in (s for a in self.answers for s in all_strings(a)):
            for form in forms:
                self.assertNotIn(form.lower(), text.lower(), f"a path in an answer: {text}")

    def test_a_get_never_fetches_and_the_list_shows_alive_and_stale(self) -> None:
        status, data = self.get("/api/glias")
        self.assertEqual(status, 200, data)
        self.assertEqual([(g["name"], g["cloned"], g["alive"]) for g in data["glias"]],
                         [("glia-nightly", False, False), ("glia-lit", False, False)])
        self.assertEqual([i["name"] for i in data["ignored"]], ["glia-local"])
        self.assertFalse((self.home / ".neuroflow" / "glias" / "glia-nightly").exists(), "a GET never clones")
        self.glias.refresh_all()
        nightly = self.glia("glia-nightly")
        self.assertTrue(nightly["cloned"])
        self.assertEqual((nightly["repo"], nightly["description"]), ("ana/glia-nightly", "Runs the nightly checks"))
        self.assertTrue(nightly["alive"])
        self.assertEqual((nightly["machine"], nightly["state"], nightly["task"]["title"]), ("lab-server", "working", "Check the montage"))
        self.assertEqual(nightly["inbox"], 1)
        self.assertEqual(nightly["needs_you"], 3, "the question, the blocked task, today's review; not the old one")
        self.assertEqual([d["outcome"] for d in nightly["done"]], ["review", "blocked", "question", "review"])
        question = next(d for d in nightly["done"] if d["outcome"] == "question")
        self.assertEqual(question["questions"], ["Keep sub-11, whose answers stop at item 12?"])
        self.assertEqual((question["project"], question["branch"]), ("oddball-eeg", f"glia/{question['id']}"))
        self.assertEqual(question["summary"], "Scored 24 of 25.")
        blocked = next(d for d in nightly["done"] if d["outcome"] == "blocked")
        self.assertEqual(blocked["reason"], "The raw nights are not on this machine.")
        lit = self.glia("glia-lit")
        self.assertFalse(lit["alive"])
        self.assertIsNotNone(lit["last_seen"])
        self.assertEqual(lit["state"], "idle")
        self.assertIn("could not read", lit["warning"])
        self.assertIsNone(lit["error"])
        # the glia moves on: a new heartbeat and a result arrive with the next refresh, never with a GET
        plant_heartbeat(self.bares["glia-lit"], {"name": "glia-lit", "machine": "lab-server", "state": "idle",
                                                 "at": iso(datetime.now(timezone.utc)), "inbox": 0, "protocol": 1})
        self.assertFalse(self.glia("glia-lit")["alive"])
        self.glias.refresh_all(["glia-lit"])
        self.assertTrue(self.glia("glia-lit")["alive"])
        # a repository that cannot be reached: the error says so, without the folder git names
        os.environ["GIT_CONFIG_COUNT"] = "3"
        os.environ["GIT_CONFIG_KEY_2"] = f"url.{(self.base / 'remotes' / 'gone.git').as_posix()}.insteadOf"
        os.environ["GIT_CONFIG_VALUE_2"] = "https://example.org/ana/glia-gone"
        self._env.setdefault("GIT_CONFIG_KEY_2", None)
        self._env.setdefault("GIT_CONFIG_VALUE_2", None)
        with open(self.home / ".neuroflow" / "user.yaml", "a", encoding="utf-8") as fh:
            fh.write("  - {name: glia-gone, repo: https://example.org/ana/glia-gone}\n")
        self.glias.refresh_all(["glia-gone"])
        gone = self.glia("glia-gone")
        self.assertEqual((gone["cloned"], gone["alive"]), (False, False))
        self.assertIn("could not be cloned", gone["error"])
        self.assert_no_paths()

    def test_send_writes_commits_and_pushes_one_inbox_file(self) -> None:
        before = bare_files(self.bares["glia-nightly"], "inbox")
        status, result = self.post("/api/glias/glia-nightly/send", {
            "title": "Check the montage again", "body": "Fz still looks flat.\nCompare with Cz.", "project": "oddball-eeg",
            "object": {"kind": "figure", "id": "fig-1", "title": "ERP at Fz"}})
        self.assertEqual(status, 200, result)
        self.assertTrue(result["pushed"], result)
        task_id = result["id"]
        self.assertRegex(task_id, r"^\d{8}-\d{6}-check-the-montage-again$")
        after = bare_files(self.bares["glia-nightly"], "inbox")
        self.assertEqual(sorted(set(after) - set(before)), [f"{task_id}.md"])
        shown = fx.git(self.bares["glia-nightly"], "show", "--name-only", "--format=%s", "main").split()
        self.assertEqual(shown, ["glia:", "task", task_id, f"inbox/{task_id}.md"], "one commit, one file")
        text = bare_file(self.bares["glia-nightly"], f"inbox/{task_id}.md")
        self.assertIn(f"id: {task_id}\n", text)
        self.assertIn('title: "Check the montage again"\n', text)
        self.assertIn('from: "ana"\n', text)
        self.assertIn("project: oddball-eeg\n", text)
        self.assertIn('object:\n  kind: "figure"\n  id: "fig-1"\n  title: "ERP at Fz"\n', text)
        self.assertTrue(text.endswith("---\n\nFz still looks flat.\nCompare with Cz.\n"), text)
        self.assertNotIn("reply_to", text)
        self.assertEqual(self.glia("glia-nightly")["inbox"], 2)
        # the glia pushed meanwhile: the next task goes on top of it
        seed = self.base / "seedclones" / "glia-nightly"
        fx.git(seed, "pull", "-q", "--rebase", "origin", "main")
        fx.write(seed / "journal" / "2026-11.md", "- 2026-11-28T08:00Z started\n- 2026-11-28T09:00Z checked\n")
        fx.git(seed, "commit", "-q", "-am", "glia: journal")
        fx.git(seed, "push", "-q", "origin", "main")
        status, second = self.post("/api/glias/glia-nightly/send", {"title": "And Pz"})
        self.assertEqual((status, second["pushed"]), (200, True), second)
        self.assertIn(f"{second['id']}.md", bare_files(self.bares["glia-nightly"], "inbox"))
        self.assertIn("09:00Z checked", bare_file(self.bares["glia-nightly"], "journal/2026-11.md"))
        self.assert_no_paths()

    def test_a_task_sent_offline_leaves_when_the_app_is_online(self) -> None:
        self.glias.refresh_all()
        self.app.engine.set_offline(True)
        try:
            status, result = self.post("/api/glias/glia-lit/send", {"title": "Read the new preprints"})
            self.assertEqual((status, result["pushed"]), (200, False), result)
            self.assertIn("offline", result["why"])
            self.assertNotIn(f"{result['id']}.md", bare_files(self.bares["glia-lit"], "inbox"))
        finally:
            self.app.engine.set_offline(False)
        self.glias.refresh_all(["glia-lit"])
        self.assertIn(f"{result['id']}.md", bare_files(self.bares["glia-lit"], "inbox"))

    def test_reply_carries_reply_to_and_answers_the_question(self) -> None:
        self.glias.refresh_all()
        nightly = self.glia("glia-nightly")
        question = next(d for d in nightly["done"] if d["outcome"] == "question")
        status, result = self.post("/api/glias/glia-nightly/reply", {"id": question["id"], "text": "Keep sub-11, but mark it."})
        self.assertEqual((status, result["pushed"]), (200, True), result)
        text = bare_file(self.bares["glia-nightly"], f"inbox/{result['id']}.md")
        self.assertIn(f"reply_to: {question['id']}\n", text)
        self.assertIn('title: "Re: Score the questionnaires"\n', text)
        self.assertIn("project: oddball-eeg\n", text, "the answer runs in the question's project")
        self.assertTrue(text.endswith("Keep sub-11, but mark it.\n"))
        after = self.glia("glia-nightly")
        self.assertEqual(after["needs_you"], nightly["needs_you"] - 1)
        self.assertTrue(next(d for d in after["done"] if d["id"] == question["id"])["replied"])
        self.assertEqual(self.post("/api/glias/glia-nightly/reply", {"id": f"{TODAY}-000000-no-such", "text": "x"})[0], 404)
        self.assertEqual(self.post("/api/glias/glia-nightly/reply", {"id": question["id"], "text": "  "})[0], 400)
        self.assert_no_paths()

    def test_the_results_and_running_tasks_are_in_the_command_centre(self) -> None:
        status, centre = self.get("/api/ai/centre")
        self.assertEqual(status, 200, centre)
        self.assertEqual([i for i in centre["items"] if i.get("glia")], [], "nothing before a clone: a GET never fetches")
        self.glias.refresh_all()
        status, centre = self.get("/api/ai/centre")
        rows = {(i["glia"], i["title"]): i for i in centre["items"] if i.get("glia")}
        running = rows[("glia-nightly", "Check the montage")]
        self.assertEqual((running["state"], running["glia_machine"], running["project"]), ("running", "lab-server", "oddball-eeg"))
        self.assertEqual(running["project_name"], "Oddball EEG", "a card registered here shows its name")
        question = rows[("glia-nightly", "Score the questionnaires")]
        self.assertEqual((question["state"], question["outcome"]), ("review", "question"))
        self.assertEqual(question["questions"], ["Keep sub-11, whose answers stop at item 12?"])
        self.assertTrue(question["key"].startswith("glia/glia-nightly/"))
        blocked = rows[("glia-nightly", "Epoch the sleep data")]
        self.assertEqual((blocked["state"], blocked["reason"]), ("blocked", "The raw nights are not on this machine."))
        review = rows[("glia-nightly", "Plot the ERPs")]
        self.assertEqual((review["state"], review["branch"]), ("review", f"glia/{review['slug']}"))
        self.assertNotIn(("glia-nightly", "An old review"), rows)
        waiting = rows[("glia-lit", "Check the montage")]
        self.assertEqual(waiting["state"], "waiting", "the stale glia's inbox waits")
        self.assertIn("glia glia-lit is not running", waiting["reason"])
        self.assert_no_paths()

    def test_bad_input_unknown_glias_and_the_shared_screen(self) -> None:
        for name in ("Bad_Name", "-x", "a" * 41, "glia%20x", "..", "glia.lit"):
            self.assertEqual(self.post(f"/api/glias/{name}/send", {"title": "x"})[0], 400, name)
        self.assertEqual(self.post("/api/glias/glia-unknown/send", {"title": "x"})[0], 404)
        self.assertEqual(self.post("/api/glias/glia-local/send", {"title": "x"})[0], 404, "an ignored entry is unknown")
        self.assertEqual(self.post("/api/glias/glia-unknown/reply", {"id": f"{TODAY}-000000-x", "text": "x"})[0], 404)
        for body in ({}, {"title": ""}, {"title": "two\nlines"}, {"title": "x" * 201}, {"title": "x", "project": "../p"},
                     {"title": "x", "reply_to": "not-an-id"}, {"title": "x", "object": {"kind": "folder", "id": "a", "title": "b"}},
                     {"title": "x", "body": 5}):
            self.assertEqual(self.post("/api/glias/glia-nightly/send", body)[0], 400, body)
        self.assertEqual(self.post("/api/glias/glia-nightly/reply", {"id": "../../etc", "text": "x"})[0], 400)
        self.assertFalse((self.home / ".neuroflow" / "glias" / "glia-nightly").exists(), "nothing was written")
        self.assertEqual(self.get("/api/glias?screen=1")[0], 403)
        self.assertEqual(self.post("/api/glias/glia-nightly/send?screen=1", {"title": "x"})[0], 403)
        self.assertEqual(self.post("/api/glias/glia-nightly/reply?screen=1", {"id": f"{TODAY}-000000-x", "text": "x"})[0], 403)
        self.assert_no_paths()

    def test_settings_show_the_glias_read_only(self) -> None:
        status, settings = self.get("/api/settings")
        self.assertEqual(status, 200, settings)
        self.assertEqual(settings["glias"], [{"name": "glia-nightly", "repo": "ana/glia-nightly"},
                                             {"name": "glia-lit", "repo": "ana/glia-lit"}])
        self.assertEqual([i["name"] for i in settings["glias_ignored"]], ["glia-local"])
        self.assertEqual(settings["user"]["glias"], ["glia-nightly", "glia-lit"])
        self.assertEqual(settings["user_keys"]["glias"], "read-only")
        self.assertEqual(settings["user_keys"]["default_mode"], ["teacher", "executor", "critic"])
        status, data = self.post("/api/settings", {"user": {"glias": ["glia-x"]}})
        self.assertEqual(status, 400, data)
        self.assertIn("read-only", data["error"])
        self.assertEqual(self.get("/api/settings?screen=1")[0], 403)
        self.assert_no_paths()

    def test_the_refresh_loop_runs_only_while_a_window_is_open(self) -> None:
        self.glias.start()
        time.sleep(1.5)
        self.assertFalse((self.home / ".neuroflow" / "glias" / "glia-nightly").exists(), "no window, no fetch")


if __name__ == "__main__":
    unittest.main()
