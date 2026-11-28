"""app_sync.py: the app's sync engine, one per machine, over every repository the app shows (neuroflow-core →
Sharing tiers → Live sync).

Per repository (the project, the flowie, each hive clone):

  - change detection with `git ls-remote` against the remote-tracking ref: every 5 s while an app window is visible
    (every 2 s for a repository in `fast`: a hive whose meeting runs now), every 30 s while none is, paused while no
    window is open;
  - a pull when the remote moved: `pull --rebase --autostash` for the flowie and the hives; for the project, a
    fast-forward only, and only when its working tree is clean and nothing is waiting to be pushed (the project is
    the person's code: the app never rebases their work);
  - a push queue with a 2 s debounce, for what may leave on its own:
      flowie  the person's own private repository (the EGRESS-CONFIRM exception for the flowie): everything the
              app wrote there;
      hive    only under the live-sync consent (the person's `app_live` in user.yaml AND `live: on` in the hive's
              app/app.json): presence, live-meeting events, the person's own task moves and edits, and chat —
              each commit marked with a `Neuroflow-Live: {category}` trailer. Under the everything-live consent
              (the person's `app_live_all` AND `live: all`) every change the app writes there goes the same way.
              Only an unbroken run of such commits right above the upstream is pushed; anything else waits for a
              confirmed push;
      project never on its own.
    Everything else waits in `pending` until `push(key, files, confirm=True)`, whose files must be exactly what is
    pending — or `sync_all(files, confirm=True)`, the app's Sync button: every repository at once, each one's files
    exactly what is pending there.

Offline (`set_offline(True)`): nothing is checked, pulled or pushed — not even the flowie or a live commit — until it
is switched off; what the app writes meanwhile is committed or kept pending as usual and leaves afterwards.

States: synced, syncing, behind, resolving, needs-you, offline, auth. Every change emits a `sync` event.

Conflicts, in tiers: first the rules in .gitattributes (merge=union, the neuroflow-task driver) resolve what they
can inside git itself; a rebase that still stops goes to an agent (an injectable runner: a `claude -p` run limited to
reading and editing the conflicted files); what the agent cannot settle is aborted and becomes a conflict card
(`needs-you`, with the files) for the person.

Standard library only; Python 3.10+.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

STATES = ("synced", "syncing", "behind", "resolving", "needs-you", "offline", "auth")
LIVE_CATEGORIES = ("presence", "live", "task", "chat")
TRAILER = "Neuroflow-Live"
VISIBLE_EVERY = 5.0
MEETING_EVERY = 2.0  # a visible window, a hive whose meeting runs now (App.meeting_pace)
HIDDEN_EVERY = 30.0
DEBOUNCE = 2.0
PRESENCE_EVERY = 60.0
SUBJECTS = 5  # commit subjects shown per direction (incoming, outgoing) in GET /api/sync
AUTH_RE = re.compile(r"authentication failed|permission denied|could not read username|terminal prompts disabled|"
                     r"403|401|access denied|repository not found|invalid credentials|publickey", re.I)
CONFLICT_RE = re.compile(r"^(<{7}|>{7})( |$)", re.M)
APP_PATH_RE = re.compile(r"^app/(lounge/[A-Za-z0-9_-]+/\d{4}-\d{2}|live/[A-Za-z0-9][\w.-]*)/([A-Za-z0-9-]+)\.jsonl$")


def now_iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def git_env() -> dict:
    env = dict(os.environ)
    env.update({"GIT_TERMINAL_PROMPT": "0", "GIT_EDITOR": "true", "GIT_SEQUENCE_EDITOR": "true", "LC_ALL": "C",
                "LANG": "C", "GCM_INTERACTIVE": "never", "GIT_MERGE_AUTOEDIT": "no"})
    env.setdefault("GIT_SSH_COMMAND", "ssh -o BatchMode=yes -o ConnectTimeout=10")
    return env


def default_git(repo: Path, *args: str, timeout: float = 60) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(["git", "-C", str(repo), "-c", "core.quotepath=off", *args], capture_output=True,
                              text=True, encoding="utf-8", errors="replace", timeout=timeout, env=git_env())
    except subprocess.TimeoutExpired as exc:
        return subprocess.CompletedProcess(exc.cmd, 124, "", "timed out")
    except OSError as exc:
        return subprocess.CompletedProcess(["git"], 127, "", str(exc))


def default_agent(repo: Path, files: list[str], kind: str) -> bool:
    """Tier 2: a `claude -p` run that may only read and edit the conflicted files. False when claude is missing."""
    claude = shutil.which("claude")
    if claude is None:
        return False
    prompt = (
        f"A git rebase in this neuroflow {kind} repository stopped on merge conflicts in: {', '.join(files)}. "
        "Resolve every conflict marker (<<<<<<<, =======, >>>>>>>) in those files only. Keep both people's "
        "additions where they do not contradict each other; for a task file's frontmatter field changed on both "
        "sides, keep the value whose `updated` date is later. Never run git, never touch other files. "
        "If a conflict cannot be settled without a person's judgement, leave that file unchanged.")
    try:
        proc = subprocess.run([claude, "-p", prompt, "--output-format", "json", "--allowedTools", "Read,Edit",
                               "--max-turns", "12"], cwd=str(repo), capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=300)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return proc.returncode == 0


@dataclass
class Repo:
    key: str  # project | flowie | hive:{folder}
    kind: str  # project | flowie | hive
    path: Path
    org_repo: str | None = None
    state: str = "synced"
    ahead: int = 0
    behind: int = 0
    last: str | None = None  # the last successful check, ISO
    remote: bool = True
    checked: bool = False  # whether a check has run: until then the API says remote is unknown (null)
    branch: str | None = None
    error: str | None = None
    conflict: dict | None = None
    pending: list[str] = field(default_factory=list)  # files that wait for a confirmed push
    everything: bool = False  # a hive under the everything-live consent: every change leaves on its own
    paused: bool = False  # the app is offline: nothing is checked, pulled or pushed
    uncommitted: set[str] = field(default_factory=set)  # app-written paths left uncommitted (pending)
    incoming: list[dict] = field(default_factory=list)  # the newest commits on the upstream not here yet
    outgoing: list[dict] = field(default_factory=list)  # the newest commits here not on the upstream yet
    next_check: float = 0.0
    push_due: float | None = None
    presence_at: float = 0.0
    lock: threading.RLock = field(default_factory=threading.RLock, repr=False)

    def view(self) -> dict:
        return {"key": self.key, "kind": self.kind, "repo": self.org_repo, "state": self.state, "ahead": self.ahead,
                "behind": self.behind, "last": self.last, "remote": self.remote if self.checked else None, "branch": self.branch,
                "error": self.error, "conflict": self.conflict, "pending": sorted(self.pending),
                "queued": self.push_due is not None, "incoming": list(self.incoming), "outgoing": list(self.outgoing),
                "everything": self.everything, "paused": self.paused}


class SyncEngine:
    def __init__(self, home: Path, emit: Callable[[dict], None] = lambda event: None,
                 git: Callable[..., subprocess.CompletedProcess] = default_git,
                 agent: Callable[[Path, list[str], str], bool] | None = default_agent,
                 clock: Callable[[], float] = time.time, live_consent: Callable[[Repo], bool] | None = None,
                 handle: Callable[[], str | None] | None = None, debounce: float = DEBOUNCE,
                 everything_consent: Callable[[Repo], bool] | None = None, offline: bool = False) -> None:
        self.home = home
        self.emit = emit
        self.git = git
        self.agent = agent
        self.clock = clock
        self.debounce = debounce
        self.repos: dict[str, Repo] = {}
        self._live_consent = live_consent
        self._everything_consent = everything_consent
        self._handle = handle
        self.offline = offline
        self.fast: set[str] = set()  # repositories checked every MEETING_EVERY while a window is visible
        self.lock = threading.RLock()

    # ── repositories ──

    def set_repos(self, repos: list[tuple[str, str, Path, str | None]]) -> None:
        with self.lock:
            keep = {}
            for key, kind, path, org_repo in repos:
                old = self.repos.get(key)
                keep[key] = old if old is not None and old.path == path else Repo(key, kind, path, org_repo)
                keep[key].paused = self.offline
                keep[key].everything = self.everything_allowed(keep[key])
            self.repos = keep

    def repo(self, key: str) -> Repo:
        with self.lock:
            found = self.repos.get(key)
        if found is None:
            raise KeyError(key)
        return found

    @contextmanager
    def locked(self, key: str):
        """Hold a repository while the app writes to it, so a pull never runs in the middle of a write."""
        repo = self.repos.get(key)
        if repo is None:
            yield None
            return
        with repo.lock:
            yield repo

    def snapshot(self) -> list[dict]:
        with self.lock:
            return [repo.view() for repo in self.repos.values()]

    def set_state(self, repo: Repo, state: str, error: str | None = None) -> None:
        changed = (repo.state, repo.error) != (state, error)
        repo.state, repo.error = state, error
        if changed:
            self.emit({"type": "sync", "level": repo.key, **repo.view()})

    def run(self, repo: Repo, *args: str, timeout: float = 60) -> subprocess.CompletedProcess:
        return self.git(repo.path, *args, timeout=timeout)

    def handle(self) -> str | None:
        return self._handle() if self._handle else None

    # ── consent ──

    def live_allowed(self, repo: Repo) -> bool:
        """The live-sync consent: the person's (app_live in user.yaml) and the team's (app/app.json live: on)."""
        if repo.kind != "hive":
            return False
        if self._live_consent is not None:
            return self._live_consent(repo)
        if self.everything_allowed(repo):
            return True
        return person_allows(self.home, repo.org_repo) and team_allows(repo.path)

    def everything_allowed(self, repo: Repo) -> bool:
        """The everything-live consent: the person's (app_live_all in user.yaml) and the team's (app/app.json
        live: all). Then every change the app writes in that hive leaves on its own, not only the live categories."""
        if repo.kind != "hive":
            return False
        if self._everything_consent is not None:
            return self._everything_consent(repo)
        return person_allows_all(self.home, repo.org_repo) and team_mode(repo.path) == "all"

    # ── offline ──

    def set_offline(self, on: bool) -> None:
        """Offline: nothing is checked, pulled or pushed until it is switched off; then every repository is checked at
        the next tick and what waited in the queue leaves."""
        with self.lock:
            self.offline = bool(on)
            repos = list(self.repos.values())
        for repo in repos:
            repo.paused = self.offline
            if not self.offline:
                repo.next_check = 0.0
                if repo.ahead and repo.kind != "project":
                    repo.push_due = self.clock()
            self.emit({"type": "sync", "level": repo.key, **repo.view()})

    # ── git facts ──

    def upstream(self, repo: Repo) -> tuple[str | None, str | None]:
        """(branch, remote-tracking ref) of the clone; (None, None) without an upstream."""
        branch = self.run(repo, "symbolic-ref", "--quiet", "--short", "HEAD").stdout.strip() or None
        up = self.run(repo, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}")
        repo.branch = branch
        return branch, (up.stdout.strip() if up.returncode == 0 and up.stdout.strip() else None)

    def counts(self, repo: Repo) -> None:
        proc = self.run(repo, "rev-list", "--left-right", "--count", "@{u}...HEAD")
        if proc.returncode == 0 and proc.stdout.split():
            behind, ahead = proc.stdout.split()[:2]
            repo.behind, repo.ahead = int(behind), int(ahead)
        repo.incoming = self.subjects(repo, "HEAD..@{u}") if repo.behind else []
        repo.outgoing = self.subjects(repo, "@{u}..HEAD") if repo.ahead else []

    def subjects(self, repo: Repo, span: str) -> list[dict]:
        """The newest SUBJECTS commits of a range: {sha, subject, author, at} each, newest first."""
        proc = self.run(repo, "log", f"-n{SUBJECTS}", "--format=%H%x1f%s%x1f%an%x1f%cI", span)
        if proc.returncode != 0:
            return []
        out = []
        for line in proc.stdout.splitlines():
            parts = line.split("\x1f")
            if len(parts) == 4:
                out.append({"sha": parts[0], "subject": parts[1][:200], "author": parts[2][:80], "at": parts[3]})
        return out

    def ahead_commits(self, repo: Repo) -> list[tuple[str, bool, list[str]]]:
        """Commits above the upstream, oldest first: (sha, whether it carries the live trailer, files)."""
        proc = self.run(repo, "log", "--reverse", "--name-only", "--format=%x1e%H%x00%B%x00", "@{u}..HEAD")
        if proc.returncode != 0:
            return []
        out = []
        for chunk in proc.stdout.split("\x1e")[1:]:
            parts = chunk.split("\x00")
            if len(parts) < 3:
                continue
            sha, body, files = parts[0].strip(), parts[1], parts[2]
            live = any(line.startswith(f"{TRAILER}:") for line in body.splitlines())
            out.append((sha, live, [f for f in files.splitlines() if f.strip()]))
        return out

    def refresh_pending(self, repo: Repo) -> None:
        if repo.kind == "flowie":
            repo.pending = []
            return
        files = set(repo.uncommitted)
        for _, live, changed in self.ahead_commits(repo):
            if not live or repo.kind == "project":
                files.update(changed)
        repo.pending = sorted(files)

    def classify(self, text: str) -> str:
        return "auth" if AUTH_RE.search(text or "") else "offline"

    # ── change detection and pull ──

    def check(self, key: str) -> str:
        repo = self.repo(key)
        with repo.lock:
            repo.everything = self.everything_allowed(repo)
            if self.offline:
                return repo.state
            branch, upstream = self.upstream(repo)
            repo.checked = True
            if upstream is None or not branch:
                repo.remote = False
                self.set_state(repo, "synced")
                return repo.state
            repo.remote = True
            remote_name = upstream.split("/", 1)[0]
            ls = self.run(repo, "ls-remote", remote_name, f"refs/heads/{upstream.split('/', 1)[1]}", timeout=30)
            if ls.returncode != 0:
                self.set_state(repo, self.classify(ls.stderr), (ls.stderr or "").strip().splitlines()[-1:][0]
                               if (ls.stderr or "").strip() else "git ls-remote failed")
                return repo.state
            remote_sha = (ls.stdout.split() or [""])[0]
            local_sha = self.run(repo, "rev-parse", "--verify", "--quiet", f"refs/remotes/{upstream}").stdout.strip()
            repo.last = now_iso(self.clock())
            self.counts(repo)
            if (remote_sha and remote_sha != local_sha) or repo.behind:
                self.set_state(repo, "behind")
                self.pull(repo)
            else:
                self.refresh_pending(repo)
                if repo.state not in ("needs-you",):
                    self.set_state(repo, "synced")
                if repo.ahead and repo.push_due is None and repo.kind != "project":
                    repo.push_due = self.clock()  # a push that failed earlier: the queue tries again
            return repo.state

    def pull(self, repo: Repo) -> bool:
        if repo.kind == "project":
            clean = not self.run(repo, "status", "--porcelain", "--untracked-files=no").stdout.strip()
            self.counts(repo)
            if not clean or repo.ahead:
                fetch = self.run(repo, "fetch", "--quiet")
                self.counts(repo)
                self.set_state(repo, "behind" if fetch.returncode == 0 else self.classify(fetch.stderr))
                return False
            self.set_state(repo, "syncing")
            proc = self.run(repo, "pull", "--ff-only", "--quiet", timeout=120)
            if proc.returncode != 0:
                self.counts(repo)
                self.set_state(repo, "behind" if "fast-forward" in (proc.stderr or "").lower() else self.classify(proc.stderr),
                               (proc.stderr or "").strip()[:200] or None)
                return False
            self.counts(repo)
            self.set_state(repo, "synced")
            return True
        self.set_state(repo, "syncing")
        proc = self.run(repo, "pull", "--rebase", "--autostash", "--quiet", timeout=120)
        if proc.returncode == 0 and not self.unmerged(repo):
            self.counts(repo)
            self.refresh_pending(repo)
            repo.conflict = None
            self.set_state(repo, "synced")
            return True
        if self.rebasing(repo):
            return self.resolve(repo)
        if self.unmerged(repo):  # the rebase went through but the autostash could not be put back
            self.card(repo, self.unmerged(repo), "your uncommitted changes conflict with what was pulled", "autostash")
            return False
        self.counts(repo)
        self.set_state(repo, self.classify(proc.stderr), (proc.stderr or "").strip()[:200] or "git pull failed")
        return False

    def rebasing(self, repo: Repo) -> bool:
        git_dir = self.run(repo, "rev-parse", "--absolute-git-dir").stdout.strip()
        return bool(git_dir) and any((Path(git_dir) / m).exists() for m in ("rebase-merge", "rebase-apply"))

    def unmerged(self, repo: Repo) -> list[str]:
        return [f for f in self.run(repo, "diff", "--name-only", "--diff-filter=U").stdout.splitlines() if f.strip()]

    def resolve(self, repo: Repo) -> bool:
        """Tier 2 then tier 3: the agent, and when it cannot settle the rebase, a conflict card."""
        for _ in range(8):
            files = self.unmerged(repo)
            if not files:
                done = self.run(repo, "-c", "core.editor=true", "rebase", "--continue", timeout=120)
                if done.returncode == 0 and not self.rebasing(repo):
                    self.counts(repo)
                    self.refresh_pending(repo)
                    repo.conflict = None
                    self.set_state(repo, "synced")
                    return True
                if not self.unmerged(repo):
                    break
                continue
            if self.agent is None:
                break
            self.set_state(repo, "resolving")
            try:
                ok = self.agent(repo.path, files, repo.kind)
            except Exception:  # noqa: BLE001 - an agent failure is a card, never a crash
                ok = False
            if not ok or any(CONFLICT_RE.search(self.read(repo, f)) for f in files):
                break
            self.run(repo, "add", "--", *files)
        files = self.unmerged(repo)
        self.run(repo, "rebase", "--abort")
        self.card(repo, files, "the changes could not be merged on their own", "agent" if self.agent else "rules")
        return False

    def read(self, repo: Repo, rel: str) -> str:
        try:
            return (repo.path / rel).read_bytes().decode("utf-8", "replace")
        except OSError:
            return ""

    def card(self, repo: Repo, files: list[str], reason: str, tier: str) -> None:
        repo.conflict = {"files": files, "reason": reason, "tier": tier, "at": now_iso(self.clock())}
        self.counts(repo)
        self.set_state(repo, "needs-you", reason)
        self.emit({"type": "sync", "level": repo.key, "conflict": repo.conflict, **repo.view()})

    def clear_conflict(self, key: str) -> None:
        repo = self.repo(key)
        with repo.lock:
            repo.conflict = None
            self.set_state(repo, "behind")
            if not self.offline:
                self.pull(repo)

    # ── writes and the push queue ──

    def commit(self, repo: Repo, paths: list[str], message: str, category: str | None) -> str | None:
        """Commit exactly these paths (a removed path counts); a live commit carries the trailer."""
        if not paths:
            return None
        # A path that is gone from the disk and the index (a rename's source tasks.py staged with git mv) would make
        # `git add` and `git commit` stop at "did not match any files" and leave the rest out: stage what exists, drop
        # what is gone, and commit only the paths git knows (in the index or in HEAD).
        present = [p for p in paths if (repo.path / p).exists()]
        gone = [p for p in paths if p not in present]
        if present:
            self.run(repo, "add", "-A", "--", *present)
        if gone:
            self.run(repo, "rm", "-q", "--cached", "--ignore-unmatch", "--", *gone)
        known = set(self.run(repo, "ls-files", "-z", "--", *paths).stdout.split("\0"))
        known |= set(self.run(repo, "ls-tree", "-r", "-z", "--name-only", "HEAD", "--", *paths).stdout.split("\0"))
        targets = [p for p in paths if p in known]
        if not targets:
            return None
        text = message + (f"\n\n{TRAILER}: {category}" if category else "")
        done = self.run(repo, "commit", "-q", "-m", text, "--", *targets)
        if done.returncode != 0:
            return None
        return self.run(repo, "rev-parse", "HEAD").stdout.strip() or None

    def record(self, key: str, paths: list[str], message: str, category: str | None, own: bool = False) -> dict:
        """After the app wrote `paths` into a repository: how they leave. Returns {sync, needs_push, committed}.

        project  stays in the working tree (the person commits and pushes with /git): sync `local`;
        flowie   committed and queued for the private sync: `private`;
        hive     a live category under the consent (a task only when it is the person's own): committed with the
                 trailer and queued: `live`; anything else stays uncommitted until a confirmed push: `pending`."""
        repo = self.repo(key)
        with repo.lock:
            if repo.kind == "project":
                return {"sync": "local", "needs_push": False, "committed": None}
            live = (category in LIVE_CATEGORIES and (category != "task" or own) and self.live_allowed(repo)) \
                or self.everything_allowed(repo)
            if repo.kind == "flowie" or live:
                sha = self.commit(repo, paths, message, (category or "change") if live else None)
                repo.uncommitted.difference_update(paths)
                repo.push_due = self.clock() + self.debounce
                self.counts(repo)
                self.refresh_pending(repo)
                self.emit({"type": "sync", "level": repo.key, **repo.view()})
                return {"sync": "live" if live else "private", "needs_push": False, "committed": sha}
            repo.uncommitted.update(paths)
            self.refresh_pending(repo)
            self.emit({"type": "sync", "level": repo.key, **repo.view()})
            return {"sync": "pending", "needs_push": True, "committed": None}

    def append(self, key: str, rel: str, record: dict, category: str) -> dict:
        """Append one JSON line to a person's own append-only app file (app/lounge/{room}/{YYYY-MM}/{handle}.jsonl,
        app/live/{meeting}/{handle}.jsonl) and record it. Only the person's own file: never anyone else's."""
        repo = self.repo(key)
        match = APP_PATH_RE.match(rel)
        if not match or match.group(2) != self.handle():
            raise ValueError("only your own app/lounge or app/live file")
        if category not in ("chat", "live"):
            raise ValueError("category is chat or live")
        with repo.lock:
            path = repo.path / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            with open(path, "ab") as fh:
                fh.write((json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8"))
            return self.record(key, [rel], f"app: {category} {Path(rel).parent.as_posix()}", category, own=True)

    def flush(self, key: str, force: bool = False) -> dict:
        """Push what may leave on its own: the flowie's commits, or a hive's unbroken run of live commits."""
        repo = self.repo(key)
        with repo.lock:
            if repo.push_due is None and not force:
                return {"pushed": None}
            if self.offline:
                return {"pushed": None}  # stays queued: it leaves once the app is online again
            repo.push_due = None
            if repo.kind == "project" or not repo.remote:
                return {"pushed": None}
            commits = self.ahead_commits(repo)
            if repo.kind == "flowie":
                target = commits[-1][0] if commits else None
            else:
                prefix = []
                for sha, live, _ in commits:
                    if not live:
                        break
                    prefix.append(sha)
                target = prefix[-1] if prefix else None
            if target is None:
                self.refresh_pending(repo)
                return {"pushed": None}
            return self.push_ref(repo, target)

    def push_ref(self, repo: Repo, target: str, attempts: int = 4) -> dict:
        branch, upstream = self.upstream(repo)
        if upstream is None:
            return {"pushed": None, "error": "no upstream"}
        remote_name, remote_branch = upstream.split("/", 1)
        tip = target
        for _ in range(attempts):
            self.set_state(repo, "syncing")
            proc = self.run(repo, "push", "--quiet", remote_name, f"{tip}:refs/heads/{remote_branch}", timeout=120)
            if proc.returncode == 0:
                self.run(repo, "fetch", "--quiet", remote_name)
                self.counts(repo)
                self.refresh_pending(repo)
                self.set_state(repo, "synced")
                return {"pushed": tip}
            err = (proc.stderr or "").lower()
            if "rejected" not in err and "fetch first" not in err and "non-fast-forward" not in err:
                self.set_state(repo, self.classify(proc.stderr), (proc.stderr or "").strip()[:200])
                return {"pushed": None, "error": (proc.stderr or "").strip()[:200]}
            index = self.position(repo, tip)  # the same commit after the rebase: count from the bottom
            if not self.pull(repo):
                return {"pushed": None, "error": repo.error or "pull failed"}
            commits = self.ahead_commits(repo)
            if index is None or index >= len(commits):
                return {"pushed": None}
            tip = commits[index][0]
        return {"pushed": None, "error": "the remote kept moving"}

    def position(self, repo: Repo, sha: str) -> int | None:
        for i, (commit, _, _) in enumerate(self.ahead_commits(repo)):
            if commit == sha:
                return i
        return None

    def push(self, key: str, files: list[str], confirm: bool) -> dict:
        """The person's confirmed push: refused without confirm, and the files must be exactly what is pending."""
        repo = self.repo(key)
        if confirm is not True:
            raise PermissionError("a push needs confirm: true, after the person saw what leaves")
        if self.offline:
            raise PermissionError("the app is offline: switch it online first")
        with repo.lock:
            self.counts(repo)
            self.refresh_pending(repo)
            if not repo.pending and not repo.ahead:
                return {"pushed": None, "files": [], "note": "nothing is pending"}
            if sorted(set(files or [])) != repo.pending:
                raise ValueError("the files do not match what is pending: " + ", ".join(repo.pending))
            if repo.uncommitted:
                if not self.commit(repo, sorted(repo.uncommitted), "app: changes confirmed in the app", None):
                    raise RuntimeError("the commit failed")
                repo.uncommitted.clear()
            commits = self.ahead_commits(repo)
            result = self.push_ref(repo, commits[-1][0]) if commits else {"pushed": None}
            return {**result, "files": files}

    def sync_all(self, files: dict[str, list[str]], confirm: bool, keys: list[str] | None = None) -> list[dict]:
        """The Sync button: every repository at once. First each one's waiting files are checked against `files`
        (exactly what is pending there, as the button showed them — a mismatch sends nothing anywhere); then each
        sends what waits (a confirmed push for its pending files, the queue for the flowie and live commits) and
        pulls. The project is only pulled: committing it stays the person's."""
        if confirm is not True:
            raise PermissionError("sync needs confirm: true, after the person saw what leaves")
        if self.offline:
            raise PermissionError("the app is offline: switch it online first")
        with self.lock:
            repos = [r for r in self.repos.values() if keys is None or r.key in keys]
        for repo in repos:
            with repo.lock:
                if repo.kind == "project":
                    continue
                self.counts(repo)
                self.refresh_pending(repo)
                given = sorted(set(files.get(repo.key) or []))
                if given != repo.pending:
                    raise ValueError(f"{repo.key}: the files do not match what is pending: " + ", ".join(repo.pending))
        out = []
        for repo in repos:
            result: dict = {"level": repo.key, "pushed": None, "files": []}
            if repo.state == "needs-you":
                result["error"] = "a conflict waits for you first"
                out.append(result)
                continue
            try:
                if repo.kind != "project" and repo.remote:
                    if repo.pending:
                        result.update(self.push(repo.key, list(repo.pending), True))
                    else:
                        result.update(self.flush(repo.key, force=True))
                repo.next_check = 0.0
                result["state"] = self.check(repo.key)
            except (PermissionError, ValueError, RuntimeError) as exc:
                result["error"] = str(exc)
            if repo.error and "error" not in result:
                result["error"] = repo.error
            out.append(result)
        return out

    # ── presence ──

    def publish_presence(self, key: str, status: str) -> bool:
        """refs/presence/{handle}: one parentless commit holding presence.json, force-pushed — no history kept."""
        repo = self.repo(key)
        handle = self.handle()
        if not handle or not self.live_allowed(repo) or not person_presence(self.home):
            return False
        with repo.lock:
            body = json.dumps({"handle": handle, "status": status, "at": now_iso(self.clock())}).encode("utf-8")

            def plumbing(args: list[str], data: bytes | None = None, env: dict | None = None) -> str | None:
                proc = subprocess.run(["git", "-C", str(repo.path), *args], input=data, capture_output=True,
                                      env=env or git_env())  # bytes: no newline translation on any system
                return proc.stdout.decode("utf-8").strip() if proc.returncode == 0 else None

            blob = plumbing(["hash-object", "-w", "--stdin"], body)
            tree = blob and plumbing(["mktree"], f"100644 blob {blob}\tpresence.json\n".encode("utf-8"))
            env = {**git_env(), "GIT_AUTHOR_NAME": handle, "GIT_AUTHOR_EMAIL": f"{handle}@presence.invalid",
                   "GIT_COMMITTER_NAME": handle, "GIT_COMMITTER_EMAIL": f"{handle}@presence.invalid"}
            commit = tree and plumbing(["commit-tree", tree, "-m", "presence"], env=env)
            if not commit:
                return False
            done = self.run(repo, "push", "--quiet", "--force", "origin", f"{commit}:refs/presence/{handle}")
            repo.presence_at = self.clock()
            return done.returncode == 0

    def read_presence(self, key: str) -> list[dict]:
        repo = self.repo(key)
        with repo.lock:
            fetch = self.run(repo, "fetch", "--quiet", "--force", "origin", "+refs/presence/*:refs/nf-presence/*")
            if fetch.returncode != 0:
                return []
            refs = self.run(repo, "for-each-ref", "--format=%(refname)", "refs/nf-presence/").stdout.splitlines()
            out = []
            for ref in refs:
                text = self.run(repo, "cat-file", "-p", f"{ref}:presence.json").stdout
                try:
                    row = json.loads(text)
                except ValueError:
                    continue
                if isinstance(row, dict) and row.get("handle"):
                    out.append({k: row.get(k) for k in ("handle", "status", "at")})
            return out

    # ── the loop ──

    def set_fast(self, keys: set[str]) -> None:
        """The repositories checked every MEETING_EVERY seconds (a hive whose meeting runs now); one that just joined
        is checked within that time."""
        now = self.clock()
        for key in keys - self.fast:
            repo = self.repos.get(key)
            if repo is not None:
                repo.next_check = min(repo.next_check, now + MEETING_EVERY)
        self.fast = set(keys)

    def interval(self, repo: Repo, visible: bool) -> float:
        if not visible:
            return HIDDEN_EVERY
        return MEETING_EVERY if repo.key in self.fast else VISIBLE_EVERY

    def tick(self, clients: int, visible: bool) -> None:
        """One scheduler step: flush due pushes; check each repository when its interval passed (paused without a
        window); refresh presence while a window is open."""
        if self.offline:
            return
        now = self.clock()
        for repo in list(self.repos.values()):
            if repo.push_due is not None and now >= repo.push_due:
                self.flush(repo.key)
            if clients <= 0 or repo.state == "needs-you":
                continue
            if now >= repo.next_check:
                repo.next_check = now + self.interval(repo, visible)
                self.check(repo.key)
                if repo.kind == "hive" and repo.remote and now - repo.presence_at >= PRESENCE_EVERY and self.live_allowed(repo) \
                        and person_presence(self.home):
                    self.publish_presence(repo.key, "online" if visible else "away")
                    for row in self.read_presence(repo.key):
                        self.emit({"type": "presence", "level": repo.key, **row})


# ── consent files ───────────────────────────────────────────────────────────────────────────────

def user_yaml(home: Path) -> str:
    try:
        return (home / ".neuroflow" / "user.yaml").read_bytes().decode("utf-8", "replace").replace("\r\n", "\n")
    except OSError:
        return ""


def user_list(home: Path, key: str) -> list[str]:
    lines = user_yaml(home).split("\n")
    for i, line in enumerate(lines):
        match = re.match(rf"^{re.escape(key)}:\s*(.*?)\s*(?:#.*)?$", line)
        if not match:
            continue
        value = match.group(1)
        if value.startswith("["):
            return [v.strip().strip("'\"") for v in value.strip("[]").split(",") if v.strip()]
        if value:
            return [value.strip("'\"")]
        out = []
        for item in lines[i + 1:]:
            m = re.match(r"^\s+-\s+(.*?)\s*$", item)
            if not m:
                break
            out.append(m.group(1).strip("'\""))
        return out
    return []


def person_allows(home: Path, org_repo: str | None) -> bool:
    """The person's live-sync yes for a hive: in app_live, or in app_live_all (everything live includes live)."""
    allowed = {v.lower() for v in user_list(home, "app_live") + user_list(home, "app_live_all")}
    return bool(org_repo) and org_repo.lower() in allowed


def person_allows_all(home: Path, org_repo: str | None) -> bool:
    return bool(org_repo) and org_repo.lower() in {v.lower() for v in user_list(home, "app_live_all")}


def person_presence(home: Path) -> bool:
    match = re.search(r"^app_presence:\s*['\"]?on['\"]?\s*(?:#.*)?$", user_yaml(home), re.M)
    return bool(match)


def team_mode(hive: Path) -> str:
    """The team's switch in the hive's app/app.json: `off`, `on` (live sync) or `all` (everything live)."""
    try:
        data = json.loads((hive / "app" / "app.json").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return "off"
    value = str(data.get("live", "")).lower() if isinstance(data, dict) else ""
    return value if value in ("on", "all") else "off"


def team_allows(hive: Path) -> bool:
    return team_mode(hive) in ("on", "all")
