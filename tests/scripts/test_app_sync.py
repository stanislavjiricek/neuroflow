"""Tests for the app's sync engine (skills/phase-app/scripts/app_sync.py): states, the live-sync consent, the push
queue, confirmed pushes, the conflict tiers, presence, the scheduler — and a team simulation: three people on one
hive (a local bare repository and three clones), seeded random operations, everything converges, nothing is lost.
Real git, temp folders, no network, never a real claude."""

from __future__ import annotations

import importlib.util
import json
import random
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("app_fixtures", HERE / "app_fixtures.py")
fx = importlib.util.module_from_spec(_spec)
sys.modules["app_fixtures"] = fx
_spec.loader.exec_module(fx)

app_sync = fx.load("app_sync")
app_data = fx.load("app_data")
tasks = app_data.script("tasks")
merge_task = app_data.script("merge_task")

HIVE_URL = "https://example.org/example-lab/hive"
KEY = "hive:example-lab-hive"
COLUMNS = ["inbox", "ready", "active", "review", "meeting", "done"]


def hive_files(people: list[str], live: bool | str = True) -> dict[str, str]:
    mode = live if isinstance(live, str) else ("on" if live else "off")
    files = {
        "hive.md": "# Example Lab\n\nline one\nline two\n",
        ".gitattributes": "tasks/**/*.md merge=neuroflow-task\napp/**/*.jsonl merge=union\n",
        "app/app.json": json.dumps({"live": mode}) + "\n",
        "tasks/inbox/shared-plan.md": fx.task_text("Shared plan", "inbox"),
    }
    for person in people:
        for n in range(1, 4):
            files[f"tasks/inbox/{person}-{n}.md"] = fx.task_text(f"{person} task {n}", "inbox", person)
    return files


class Team:
    """A hive remote and one clone, home and sync engine per person."""

    def __init__(self, base: Path, people: list[str], live: bool | str = True, consent: bool | str = True,
                 agent=None) -> None:
        self.base = base
        self.people = people
        seed_home = base / people[0]
        clone = seed_home / ".neuroflow" / "hives" / "example-lab-hive"
        self.bare = fx.bare_with_clone(base, "hive", clone, hive_files(people, live), person=people[0], url=HIVE_URL)
        self.clones, self.engines, self.homes = {}, {}, {}
        for person in people:
            home = base / person
            path = home / ".neuroflow" / "hives" / "example-lab-hive"
            if person != people[0]:
                fx.add_clone(base, self.bare, path, HIVE_URL, person)
            fx.write(home / ".neuroflow" / "user.yaml", f"flowie_handle: {person}\n"
                     + ("app_live_all: [example-lab/hive]\n" if consent == "all" else "")
                     + ("app_live: [example-lab/hive]\napp_presence: on\n" if consent is True else ""))
            merge_task.install(path)
            engine = app_sync.SyncEngine(home, agent=agent, debounce=0.0, handle=(lambda p=person: p))
            engine.set_repos([(KEY, "hive", path, "example-lab/hive")])
            self.clones[person], self.engines[person], self.homes[person] = path, engine, home

    def move(self, person: str, slug: str, to: str, today: str = "2026-11-27") -> dict:
        engine, clone = self.engines[person], self.clones[person]
        with engine.locked(KEY):
            moved = tasks.move("hive", clone, slug, to, today, commit=False)
            if not moved.moved:
                return {"sync": "none"}
            own = tasks.frontmatter((clone / moved.path_to).read_text(encoding="utf-8")).get("owner") == person
            return engine.record(KEY, [moved.path_from, moved.path_to], f"tasks: move {slug} → {to}", "task", own)

    def edit(self, person: str, slug: str, fields: dict, today: str = "2026-11-27") -> dict:
        engine, clone = self.engines[person], self.clones[person]
        with engine.locked(KEY):
            change = tasks.edit("hive", clone, slug, fields, today, commit=False)
            own = change.owner == person
            return engine.record(KEY, [change.path], f"tasks: edit {slug}", "task", own)

    def settle(self, rounds: int = 12) -> None:
        for _ in range(rounds):
            for engine in self.engines.values():
                engine.flush(KEY, force=True)
                engine.check(KEY)
            heads = {fx.git(c, "rev-parse", "HEAD").strip() for c in self.clones.values()}
            remote = fx.git(self.bare, "rev-parse", "main").strip()
            if heads == {remote}:
                return

    def column_of(self, person: str, slug: str) -> str | None:
        found = list((self.clones[person] / "tasks").glob(f"*/{slug}.md"))
        return found[0].parent.name if len(found) == 1 else None


@unittest.skipUnless(shutil.which("git"), "needs git")
class EngineTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.base = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_check_is_synced_then_behind_and_pulls(self) -> None:
        team = Team(self.base, ["ana", "ben"])
        ana, ben = team.engines["ana"], team.engines["ben"]
        events = []
        ben.emit = events.append
        self.assertEqual(ben.check(KEY), "synced")
        self.assertEqual(team.move("ana", "ana-1", "active")["sync"], "live")
        self.assertEqual(ana.flush(KEY)["pushed"], fx.git(team.clones["ana"], "rev-parse", "HEAD").strip())
        self.assertEqual(ben.check(KEY), "synced")
        self.assertEqual(team.column_of("ben", "ana-1"), "active", "ben pulled ana's move")
        self.assertIn("behind", [e.get("state") for e in events if e["type"] == "sync"])
        self.assertIn("syncing", [e.get("state") for e in events if e["type"] == "sync"])

    def test_offline_and_auth_states(self) -> None:
        team = Team(self.base, ["ana"])
        engine = team.engines["ana"]
        team.bare.rename(team.bare.with_name("gone.git"))
        self.assertEqual(engine.check(KEY), "offline")

        def denied(repo, *args, timeout=60):
            if args[0] == "ls-remote":
                return subprocess.CompletedProcess(args, 128, "", "fatal: Authentication failed for 'https://example.org/'")
            return app_sync.default_git(repo, *args, timeout=timeout)
        engine.git = denied
        self.assertEqual(engine.check(KEY), "auth")
        self.assertIn("Authentication failed", engine.snapshot()[0]["error"])

    def test_live_sync_needs_both_consents_and_an_own_task(self) -> None:
        team = Team(self.base, ["ana", "ben"], live=False)
        self.assertEqual(team.move("ana", "ana-1", "active")["sync"], "pending", "the team has not switched live on")
        team2 = Team(self.base / "two", ["ana", "ben"], live=True, consent=False)
        self.assertEqual(team2.move("ana", "ana-1", "active")["sync"], "pending", "the person has not said yes")
        team3 = Team(self.base / "three", ["ana", "ben"])
        self.assertEqual(team3.move("ana", "ben-1", "active")["sync"], "pending", "someone else's task")
        self.assertEqual(team3.move("ana", "ana-1", "active")["sync"], "live")
        result = team3.engines["ana"].flush(KEY)
        self.assertTrue(result["pushed"])
        remote = fx.git(team3.bare, "ls-tree", "-r", "--name-only", "main")
        self.assertIn("tasks/active/ana-1.md", remote, "the live move left")
        self.assertIn("tasks/inbox/ben-1.md", remote, "the pending move did not")
        self.assertEqual(team3.engines["ana"].snapshot()[0]["pending"], ["tasks/active/ben-1.md", "tasks/inbox/ben-1.md"])
        clone = team3.clones["ana"]
        fx.write(clone / "hive.md", "# changed outside the app, committed, not pushed\n")
        fx.git(clone, "commit", "-q", "-am", "hive: by hand")
        team3.engines["ana"].append(KEY, "app/lounge/general/2026-11/ana.jsonl", {"text": "hi"}, "chat")
        self.assertIsNone(team3.engines["ana"].flush(KEY)["pushed"], "a commit nobody confirmed sits below: the chat waits")

    def test_everything_live_needs_both_yeses_and_then_sends_every_change(self) -> None:
        # someone else's task is no live category: it leaves on its own only when both said yes to everything
        half = Team(self.base / "half", ["ana", "ben"], live="on", consent="all")
        self.assertEqual(half.move("ana", "ben-1", "active")["sync"], "pending", "the team said live, not all")
        self.assertFalse(half.engines["ana"].snapshot()[0]["everything"])
        mine = Team(self.base / "mine", ["ana", "ben"], live="all", consent=True)
        self.assertEqual(mine.move("ana", "ben-1", "active")["sync"], "pending", "the person said live, not all")
        self.assertEqual(mine.move("ana", "ana-1", "active")["sync"], "live", "live: all includes live: on")
        both = Team(self.base / "both", ["ana", "ben"], live="all", consent="all")
        engine = both.engines["ana"]
        engine.check(KEY)
        self.assertTrue(engine.snapshot()[0]["everything"])
        self.assertEqual(both.move("ana", "ben-1", "active")["sync"], "live")
        fx.write(both.clones["ana"] / "wiki" / "methods.md", "# Methods\n")
        self.assertEqual(engine.record(KEY, ["wiki/methods.md"], "wiki: methods", None)["sync"], "live")
        self.assertEqual(engine.snapshot()[0]["pending"], [], "nothing waits for a dialog")
        self.assertTrue(engine.flush(KEY)["pushed"])
        remote = fx.git(both.bare, "ls-tree", "-r", "--name-only", "main")
        self.assertIn("tasks/active/ben-1.md", remote)
        self.assertIn("wiki/methods.md", remote)
        body = fx.git(both.clones["ana"], "log", "-1", "--format=%B")
        self.assertIn("Neuroflow-Live: change", body, "a change of no live category is marked as such")

    def test_sync_all_sends_exactly_what_waits_everywhere_then_pulls(self) -> None:
        team = Team(self.base, ["ana", "ben"], live=False)
        ana, ben = team.engines["ana"], team.engines["ben"]
        self.assertEqual(team.move("ana", "ana-1", "active")["sync"], "pending")
        self.assertEqual(team.move("ben", "ben-1", "review")["sync"], "pending")
        with self.assertRaises(PermissionError):
            ana.sync_all({KEY: ana.snapshot()[0]["pending"]}, confirm=False)
        before = fx.git(team.bare, "rev-parse", "main").strip()
        with self.assertRaises(ValueError, msg="a list that is not what waits sends nothing"):
            ana.sync_all({KEY: ana.snapshot()[0]["pending"][:1]}, confirm=True)
        self.assertEqual(fx.git(team.bare, "rev-parse", "main").strip(), before)
        result = ana.sync_all({KEY: ana.snapshot()[0]["pending"]}, confirm=True)
        self.assertTrue(result[0]["pushed"], result)
        self.assertEqual(result[0]["state"], "synced")
        result = ben.sync_all({KEY: ben.snapshot()[0]["pending"]}, confirm=True)
        self.assertTrue(result[0]["pushed"], result)
        self.assertEqual(team.column_of("ben", "ana-1"), "active", "ben's sync pulled ana's move")
        ana.sync_all({}, confirm=True)
        self.assertEqual(team.column_of("ana", "ben-1"), "review", "a sync with nothing to send still pulls")
        self.assertEqual(ana.snapshot()[0]["pending"], [])

    def test_offline_checks_pulls_and_sends_nothing_until_online(self) -> None:
        team = Team(self.base, ["ana", "ben"])
        ana = team.engines["ana"]
        calls = []

        def counting(repo, *args, timeout=60):
            calls.append(args[0])
            return app_sync.default_git(repo, *args, timeout=timeout)
        ana.git = counting
        ana.set_offline(True)
        self.assertTrue(ana.snapshot()[0]["paused"])
        before = fx.git(team.bare, "rev-parse", "main").strip()
        self.assertEqual(team.move("ana", "ana-1", "active")["sync"], "live", "committed and queued as usual")
        calls.clear()
        ana.tick(clients=1, visible=True)
        ana.check(KEY)
        self.assertNotIn("ls-remote", calls)
        self.assertNotIn("push", calls)
        self.assertNotIn("pull", calls)
        self.assertEqual(fx.git(team.bare, "rev-parse", "main").strip(), before, "nothing left while offline")
        with self.assertRaises(PermissionError):
            ana.push(KEY, [], True)
        with self.assertRaises(PermissionError):
            ana.sync_all({}, True)
        ana.set_offline(False)
        self.assertFalse(ana.snapshot()[0]["paused"])
        ana.tick(clients=1, visible=True)
        self.assertIn("tasks/active/ana-1.md", fx.git(team.bare, "ls-tree", "-r", "--name-only", "main"),
                      "the queued move left once online")

    def test_a_commit_with_a_staged_rename_source_keeps_every_new_file(self) -> None:
        # tasks.py moves a task with git mv: the old path is gone from the disk and the index. A commit naming it and a
        # brand-new task file must commit both, not stop at "did not match any files".
        team = Team(self.base, ["ana"])
        engine, clone = team.engines["ana"], team.clones["ana"]
        (clone / "tasks" / "active").mkdir(parents=True, exist_ok=True)
        fx.git(clone, "mv", "tasks/inbox/ana-1.md", "tasks/active/ana-1.md")
        fx.write(clone / "tasks" / "inbox" / "new-task.md", "---\ntitle: New\nowner: ana\n---\n")
        paths = ["tasks/inbox/ana-1.md", "tasks/active/ana-1.md", "tasks/inbox/new-task.md", "tasks/inbox/never-there.md"]
        sha = engine.commit(engine.repo(KEY), paths, "tasks: a move and a new task", "task")
        self.assertTrue(sha)
        changed = fx.git(clone, "show", "--name-status", "--format=", "HEAD").split("\n")
        self.assertIn("A\ttasks/inbox/new-task.md", changed)
        self.assertTrue(any(line.startswith("R") and "tasks/active/ana-1.md" in line for line in changed)
                        or "A\ttasks/active/ana-1.md" in changed)
        self.assertEqual(fx.git(clone, "status", "--porcelain", "--", "tasks").strip(), "", "nothing left behind")

    def test_append_only_to_your_own_file(self) -> None:
        team = Team(self.base, ["ana"])
        engine = team.engines["ana"]
        for rel in ("app/lounge/general/2026-11/ben.jsonl", "app/lounge/../../hive.md", "tasks/inbox/x.jsonl",
                    "app/live/m/../ana.jsonl"):
            with self.assertRaises(ValueError, msg=rel):
                engine.append(KEY, rel, {"text": "hi"}, "chat")
        result = engine.append(KEY, "app/lounge/general/2026-11/ana.jsonl", {"text": "hi"}, "chat")
        self.assertEqual(result["sync"], "live")
        body = fx.git(team.clones["ana"], "log", "-1", "--format=%B")
        self.assertIn("Neuroflow-Live: chat", body)

    def test_a_confirmed_push_must_name_exactly_what_is_pending(self) -> None:
        team = Team(self.base, ["ana"])
        engine = team.engines["ana"]
        team.edit("ana", "shared-plan", {"due": "2026-12-24"})
        self.assertEqual(engine.snapshot()[0]["pending"], ["tasks/inbox/shared-plan.md"])
        with self.assertRaises(PermissionError):
            engine.push(KEY, ["tasks/inbox/shared-plan.md"], confirm=False)
        with self.assertRaises(ValueError):
            engine.push(KEY, ["tasks/inbox/shared-plan.md", "hive.md"], confirm=True)
        result = engine.push(KEY, ["tasks/inbox/shared-plan.md"], confirm=True)
        self.assertTrue(result["pushed"])
        self.assertIn("due: 2026-12-24", fx.git(team.bare, "show", "main:tasks/inbox/shared-plan.md"))
        self.assertEqual(engine.snapshot()[0]["pending"], [])

    def conflict(self, agent) -> tuple[Team, dict]:
        team = Team(self.base, ["ana", "ben"], agent=agent)
        for person, text in (("ana", "line one by ana\n"), ("ben", "line one by ben\n")):
            path = team.clones[person] / "hive.md"
            path.write_text(path.read_text(encoding="utf-8").replace("line one\n", text), encoding="utf-8")
            team.engines[person].record(KEY, ["hive.md"], "hive: edit", None)
        team.engines["ana"].push(KEY, ["hive.md"], confirm=True)
        result = team.engines["ben"].push(KEY, ["hive.md"], confirm=True)
        return team, result

    def test_a_conflict_the_rules_cannot_merge_and_no_agent_becomes_a_card(self) -> None:
        team, result = self.conflict(agent=None)
        self.assertIsNone(result["pushed"])
        view = team.engines["ben"].snapshot()[0]
        self.assertEqual(view["state"], "needs-you")
        self.assertEqual(view["conflict"]["files"], ["hive.md"])
        self.assertFalse(team.engines["ben"].rebasing(team.engines["ben"].repo(KEY)), "the rebase was aborted")
        self.assertIn("by ben", (team.clones["ben"] / "hive.md").read_text(encoding="utf-8"), "ben's work is intact")

    def test_the_agent_tier_resolves_and_the_push_goes_through(self) -> None:
        calls = []

        def agent(repo: Path, files: list[str], kind: str) -> bool:
            calls.append(files)
            for rel in files:
                path = repo / rel
                text = path.read_text(encoding="utf-8")
                text = "".join(line for line in text.splitlines(keepends=True)
                               if not line.startswith(("<<<<<<<", "=======", ">>>>>>>")))
                path.write_text(text, encoding="utf-8")
            return True

        team, result = self.conflict(agent=agent)
        self.assertEqual(calls, [["hive.md"]])
        self.assertTrue(result["pushed"], result)
        final = fx.git(team.bare, "show", "main:hive.md")
        self.assertIn("by ana", final)
        self.assertIn("by ben", final)
        self.assertEqual(team.engines["ben"].snapshot()[0]["state"], "synced")

    def test_presence_has_no_history(self) -> None:
        team = Team(self.base, ["ana", "ben"])
        self.assertTrue(team.engines["ana"].publish_presence(KEY, "online"))
        self.assertTrue(team.engines["ana"].publish_presence(KEY, "away"))
        seen = team.engines["ben"].read_presence(KEY)
        self.assertEqual([(p["handle"], p["status"]) for p in seen], [("ana", "away")])
        log = fx.git(team.bare, "rev-list", "refs/presence/ana")
        self.assertEqual(len(log.split()), 1, "one parentless commit, force-pushed")

    def test_the_scheduler_pauses_without_a_window_and_slows_when_hidden(self) -> None:
        calls = []
        now = [1000.0]

        def counting(repo, *args, timeout=60):
            calls.append(args[0])
            return app_sync.default_git(repo, *args, timeout=timeout)
        team = Team(self.base, ["ana"])
        engine = app_sync.SyncEngine(team.homes["ana"], git=counting, agent=None, clock=lambda: now[0],
                                     handle=lambda: "ana")
        engine.set_repos([(KEY, "hive", team.clones["ana"], "example-lab/hive")])
        engine.tick(clients=0, visible=False)
        self.assertNotIn("ls-remote", calls, "paused while no window is open")
        engine.tick(clients=1, visible=True)
        self.assertEqual(calls.count("ls-remote"), 1)
        now[0] += 4
        engine.tick(clients=1, visible=True)
        self.assertEqual(calls.count("ls-remote"), 1)
        now[0] += 2
        engine.tick(clients=1, visible=False)
        self.assertEqual(calls.count("ls-remote"), 2)
        now[0] += 10
        engine.tick(clients=1, visible=False)
        self.assertEqual(calls.count("ls-remote"), 2, "30 s while hidden")
        now[0] += 25
        engine.tick(clients=1, visible=False)
        self.assertEqual(calls.count("ls-remote"), 3)

    def test_a_hive_whose_meeting_runs_now_is_checked_every_two_seconds(self) -> None:
        calls = []
        now = [1000.0]

        def counting(repo, *args, timeout=60):
            calls.append(args[0])
            return app_sync.default_git(repo, *args, timeout=timeout)
        team = Team(self.base, ["ana"])
        engine = app_sync.SyncEngine(team.homes["ana"], git=counting, agent=None, clock=lambda: now[0],
                                     handle=lambda: "ana")
        engine.set_repos([(KEY, "hive", team.clones["ana"], "example-lab/hive")])
        engine.tick(clients=1, visible=True)
        self.assertEqual(calls.count("ls-remote"), 1)
        engine.set_fast({KEY})  # a meeting starts: the next check comes within 2 s, not 5
        now[0] += 2
        engine.tick(clients=1, visible=True)
        self.assertEqual(calls.count("ls-remote"), 2)
        now[0] += 2
        engine.tick(clients=1, visible=True)
        self.assertEqual(calls.count("ls-remote"), 3, "every 2 s while the meeting runs")
        now[0] += 2
        engine.tick(clients=1, visible=False)
        self.assertEqual(calls.count("ls-remote"), 4)
        now[0] += 2
        engine.tick(clients=1, visible=False)
        self.assertEqual(calls.count("ls-remote"), 4, "a hidden window stays at 30 s")
        engine.set_fast(set())
        now[0] += 30
        engine.tick(clients=1, visible=True)
        now[0] += 2
        engine.tick(clients=1, visible=True)
        self.assertEqual(calls.count("ls-remote"), 5, "back to 5 s once it ends")
        self.assertEqual(app_sync.MEETING_EVERY, 2.0)

    def test_the_project_is_only_fast_forwarded_when_clean(self) -> None:
        bare = self.base / "remotes" / "proj.git"
        bare.mkdir(parents=True)
        fx.git(bare, "init", "-q", "--bare", "-b", "main")
        mine, theirs = self.base / "mine", self.base / "theirs"
        for path in (mine, theirs):
            pass
        seed = self.base / "seed"
        seed.mkdir()
        fx.git(seed, "init", "-q", "-b", "main")
        fx.configure(seed)
        fx.write(seed / "code.py", "x = 1\n")
        fx.git(seed, "add", "-A")
        fx.git(seed, "commit", "-q", "-m", "init")
        fx.git(seed, "push", "-q", str(bare), "main")
        fx.add_clone(self.base, bare, mine, None)
        fx.add_clone(self.base, bare, theirs, None)
        fx.write(theirs / "code.py", "x = 2\n")
        fx.git(theirs, "commit", "-q", "-am", "two")
        fx.git(theirs, "push", "-q")
        engine = app_sync.SyncEngine(self.base, agent=None)
        engine.set_repos([("project:mine", "project", mine, None)])
        fx.write(mine / "code.py", "x = 3  # the person's unsaved work\n")
        self.assertEqual(engine.check("project:mine"), "behind")
        self.assertIn("x = 3", (mine / "code.py").read_text(encoding="utf-8"), "never touched")
        fx.git(mine, "checkout", "--", "code.py")
        self.assertEqual(engine.check("project:mine"), "synced")
        self.assertIn("x = 2", (mine / "code.py").read_text(encoding="utf-8"))
        self.assertEqual(engine.record("project:mine", ["code.py"], "x", "task", True)["sync"], "local")


@unittest.skipUnless(shutil.which("git"), "needs git")
class TeamSimulationTest(unittest.TestCase):
    """Three people, one hive, live sync on: seeded random task moves and edits of their own tasks, chat lines and
    live-meeting events, pushes and pulls in random order; then each edits a different field of one shared task and
    confirms the push. Every clone must end on the remote's commit with every write in it."""

    def test_three_people_converge_and_nothing_is_lost(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            people = ["ana", "ben", "cem"]
            team = Team(Path(tmp), people)
            rng = random.Random(20261127)
            columns: dict[str, str] = {f"{p}-{n}": "inbox" for p in people for n in range(1, 4)}
            dues: dict[str, str] = {}
            chat: set[str] = set()
            live: set[str] = set()
            for step in range(30):
                person = rng.choice(people)
                engine = team.engines[person]
                op = rng.choice(["move", "move", "edit", "chat", "chat", "live"])
                if op == "move":
                    slug = f"{person}-{rng.randint(1, 3)}"
                    to = rng.choice([c for c in COLUMNS if c != columns[slug]])
                    self.assertEqual(team.move(person, slug, to)["sync"], "live")
                    columns[slug] = to
                elif op == "edit":
                    slug = f"{person}-{rng.randint(1, 3)}"
                    due = f"2026-12-{rng.randint(10, 28)}"
                    team.edit(person, slug, {"due": due})
                    dues[slug] = due
                elif op == "chat":
                    text = f"{person} says {step}"
                    engine.append(KEY, f"app/lounge/general/2026-11/{person}.jsonl", {"text": text}, "chat")
                    chat.add(text)
                else:
                    event = f"{person} event {step}"
                    engine.append(KEY, f"app/live/2026-11-27-lab/{person}.jsonl", {"event": event}, "live")
                    live.add(event)
                for other in people:  # pushes and pulls happen whenever they happen
                    roll = rng.random()
                    if roll < 0.35:
                        team.engines[other].flush(KEY)
                    elif roll < 0.6:
                        team.engines[other].check(KEY)
            # each person edits a different field of one shared task, from the same base, then confirms the push
            for person, fields in zip(people, ({"due": "2027-01-15"}, {"phase": "data-analyze"}, {"tags": ["eeg", "qc"]})):
                self.assertEqual(team.edit(person, "shared-plan", fields)["sync"], "pending")
            for person in people:
                engine = team.engines[person]
                pending = engine.snapshot()[0]["pending"]
                result = engine.push(KEY, pending, confirm=True)
                self.assertTrue(result.get("pushed"), (person, result, engine.snapshot()))
            team.settle()

            remote = fx.git(team.bare, "rev-parse", "main").strip()
            for person in people:
                clone = team.clones[person]
                self.assertEqual(fx.git(clone, "rev-parse", "HEAD").strip(), remote, person)
                self.assertEqual(fx.git(clone, "status", "--porcelain").strip(), "", person)
                self.assertEqual(team.engines[person].snapshot()[0]["state"], "synced")
            clone = team.clones["ana"]
            for slug, column in columns.items():
                self.assertEqual(team.column_of("ana", slug), column, slug)
                if slug in dues:
                    self.assertIn(f"due: {dues[slug]}", (clone / "tasks" / column / f"{slug}.md").read_text(encoding="utf-8"))
            shared = next((clone / "tasks").glob("*/shared-plan.md")).read_text(encoding="utf-8")
            for expected in ("due: 2027-01-15", "phase: data-analyze", "tags: [eeg, qc]"):
                self.assertIn(expected, shared, "every person's field survived the merge")
            lines = []
            for log in (clone / "app").rglob("*.jsonl"):
                lines += [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines() if line.strip()]
            self.assertEqual({row["text"] for row in lines if "text" in row}, chat)
            self.assertEqual({row["event"] for row in lines if "event" in row}, live)
            markers = fx.git(clone, "grep", "-l", "-E", "^(<<<<<<<|>>>>>>>)", check=False)
            self.assertEqual(markers.strip(), "")


if __name__ == "__main__":
    unittest.main()
