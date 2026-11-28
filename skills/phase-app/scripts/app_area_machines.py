#!/usr/bin/env python3
"""app_area_machines.py: the person's other machines over ssh (commands/app.md → Other machines).

`machines:` in ~/.neuroflow/user.yaml lists them, each `{label, ssh}`: a label the app shows and an ssh host alias from
~/.ssh/config. The app reaches a machine only with

    ssh -o BatchMode=yes -o ConnectTimeout=6 <alias> <REMOTE: a fixed POSIX shell line>

which finds the newest neuroflow installed under ~/.claude/plugins/ there and runs its `app.py machine <sub> --json`
with each argument checked first and put through shlex.quote. Never a password prompt (BatchMode), never a credential,
never an open port: the remote side answers on stdout and exits.

As an area (app_areas.py) it adds these routes (all private: 403 on a shared screen):

    GET  /api/machines                                every machine with its last probe (never ssh in the request)
    POST /api/machines/check {label?}                 probe now, in the background
    POST /api/machines/{label}/give {project, slug | title+notes, object?}   a task to Claude on that machine
    POST /api/machines/{label}/act {project, slug, action, comments?}        accept, changes, reject, cancel, retry

`POST /api/ai/give {to: "machine", machine: label, …}` comes here too, and `GET /api/ai/centre` adds the queue items
of every reachable machine from its last probe. The server probes every machine every 60 s while a window is open and
keeps the last state, with its time, in the machine-local ~/.neuroflow/app/machines.json.

The remote side (`app.py machine probe|give|act`) is here as well:

    probe   read-only: protocol, neuroflow version, the projects local-projects.json registers (card id, name, branch,
            ahead, behind, dirty, open tasks), the agent's queue there (command-centre items, no folder path) and
            whether `agent_remote` is on. Never a folder path.
    give    queues a task for the agent there (`via: machine`) and starts the detached worker (app_area_ai.py worker),
            only with `agent_remote: on` in that machine's own user.yaml.
    act     accept, changes, reject, cancel or retry a queue item there, under the same consent.

Exit codes of the remote side: 0 done; 1 a finding (no consent, no such project or task, the wrong state), nothing
changed; 2 usage or runtime error. Standard library only; Python 3.10+.
"""

from __future__ import annotations

import json
import re
import shlex
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Callable

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import app_data  # noqa: E402
from app_data import DataError, script  # noqa: E402

if "app_area_ai" in sys.modules:  # as the server's areas (or a test) loaded it
    ai = sys.modules["app_area_ai"]
else:
    import app_area_ai as ai  # noqa: E402

PROTOCOL = 1  # what `app.py machine` answers; a machine speaking another one is a `version` finding
PROBE_EVERY = 60.0  # seconds between probes while a window is open
SSH_OPTIONS = ("-o", "BatchMode=yes", "-o", "ConnectTimeout=6")
TIMEOUTS = {"probe": 45.0, "give": 90.0, "act": 180.0}  # seconds, the connection's 6 included
ACTIONS = ("accept", "changes", "reject", "cancel", "retry")
STATES = ("ok", "unreachable", "auth", "no-neuroflow", "version", "error", "unknown")
LABEL_RE = app_data.MACHINE_LABEL_RE
ALIAS_RE = app_data.SSH_ALIAS_RE
PROJECT_RE = ai.PROJECT_RE
SLUG_RE = ai.SLUG_RE
MAX_TITLE, MAX_NOTES, MAX_COMMENTS = 200, 8000, ai.MAX_COMMENTS
NO_NEUROFLOW = "neuroflow-machine: no-neuroflow"
# The fixed line that finds the newest neuroflow installed there (Claude Code's plugin cache:
# ~/.claude/plugins/cache/{marketplace}/neuroflow/{version}/), its version folder compared number by number.
FIND_APP = (
    'f=$(ls -1d "$HOME"/.claude/plugins/cache/*/neuroflow/*/skills/phase-app/scripts/app.py 2>/dev/null'
    " | awk -F/ '{split($(NF-4),v,\".\"); printf \"%06d%06d%06d %s\\n\",v[1],v[2],v[3],$0}'"
    ' | sort | tail -n 1 | cut -d" " -f2-); '
    f'[ -n "$f" ] || {{ echo "{NO_NEUROFLOW}" >&2; exit 3; }}; '
)


# ── the command line the laptop sends ───────────────────────────────────────────────────────────

def remote_command(sub: str, args: list[str]) -> str:
    """The fixed POSIX line for `app.py machine {sub} --json {args}`, every argument quoted."""
    if sub not in ("probe", "give", "act"):
        raise ValueError(f"no remote command {sub}")
    if any(not isinstance(a, str) or not a.startswith("--") or "\0" in a for a in args):
        raise ValueError("a remote argument is a --name=value string")
    return FIND_APP + f'exec python3 "$f" machine {sub} --json' + "".join(" " + shlex.quote(a) for a in args)


def ssh_argv(alias: str, sub: str, args: list[str]) -> list[str]:
    """`ssh -o BatchMode=yes -o ConnectTimeout=6 <alias> <the fixed line>`; an alias that is not a plain name is
    refused, so it can never be read as an option."""
    if not isinstance(alias, str) or not ALIAS_RE.match(alias):
        raise DataError(400, "ssh must be a host alias from ~/.ssh/config (letters, digits, . _ -)")
    return ["ssh", *SSH_OPTIONS, alias, remote_command(sub, args)]


def default_ssh(argv: list[str], timeout: float) -> tuple[int, str, str]:
    """Runs ssh, no input, and returns (exit code, stdout, stderr); -1 when it took longer than `timeout`."""
    try:
        done = subprocess.run(argv, capture_output=True, text=True, encoding="utf-8", errors="replace",
                              stdin=subprocess.DEVNULL, timeout=timeout)
    except subprocess.TimeoutExpired:
        return -1, "", f"ssh timed out after {timeout:g} s"
    except FileNotFoundError:
        return 127, "", "ssh: no ssh client on this machine"
    return done.returncode, done.stdout or "", done.stderr or ""


def _first_line(text: str) -> str:
    for line in (text or "").splitlines():
        if line.strip():
            return line.strip()[:200]
    return ""


def classify(code: int, out: str, err: str) -> dict:
    """What an ssh call came to: `{kind, why, data}` with kind `ok`, `finding` (the remote said no: exit 1),
    `unreachable` (a timeout, no route: the VPN?), `auth`, `no-neuroflow`, `version` or `error`."""
    data = None
    # the answer is one JSON line; a login script may print something before it
    for line in reversed((out or "").strip().splitlines()):
        if line.strip().startswith("{"):
            try:
                data = json.loads(line)
            except ValueError:
                data = None
            break
    data = data if isinstance(data, dict) else None
    if code in (0, 1) and data is not None:
        protocol = data.get("protocol")
        if protocol != PROTOCOL:
            older = isinstance(protocol, int) and protocol < PROTOCOL or protocol is None
            return {"kind": "version", "data": data,
                    "why": f"neuroflow {data.get('version') or '?'} there is {'older' if older else 'newer'} than this "
                           f"one: update {'it there' if older else 'it here'} (claude plugin update)"}
        if code == 0:
            return {"kind": "ok", "why": None, "data": data}
        return {"kind": "finding", "why": str(data.get("finding") or "the machine said no")[:500], "data": data}
    text = f"{err}\n{out}"
    if "Permission denied" in text or "Host key verification failed" in text:
        return {"kind": "auth", "data": None,
                "why": "ssh could not sign in without a prompt: a key for this alias, and the host's key in known_hosts"}
    if NO_NEUROFLOW in text:
        return {"kind": "no-neuroflow", "data": None, "why": "no neuroflow installed there under ~/.claude/plugins"}
    if code == 127 or re.search(r"python3: (command )?not found|python3: No such file", text):
        return {"kind": "no-neuroflow", "data": None, "why": "no python3 there"}
    if code in (255, -1):
        if re.search(r"timed out|No route to host|Network is unreachable|Connection refused|Could not resolve|"
                     r"Name or service not known|nodename nor servname|Connection closed|Connection reset", text, re.I):
            return {"kind": "unreachable", "data": None, "why": f"no connection — VPN? ({_first_line(err) or 'timed out'})"}
        return {"kind": "unreachable", "data": None, "why": _first_line(err) or "ssh failed"}
    if code == 2 and "invalid choice" in text:
        return {"kind": "version", "data": None, "why": "an older neuroflow there: update it (claude plugin update)"}
    return {"kind": "error", "data": None, "why": _first_line(err) or f"exit code {code}"}


# ── what a probe may carry: checked, bounded ────────────────────────────────────────────────────

def _str(value, limit: int) -> str | None:
    return value[:limit] if isinstance(value, str) and value else None


def _int(value) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _num(value) -> float:
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else 0.0


ITEM_STATES = ("queued", "sent", "running", "waiting", "review", "blocked", "accepted", "rejected", "cancelled")


def clean_item(item) -> dict | None:
    """One queue item a machine sent, checked and bounded (it is shown as text, never as markup)."""
    if not isinstance(item, dict) or not isinstance(item.get("slug"), str) or not SLUG_RE.match(item["slug"]):
        return None
    if item.get("state") not in ITEM_STATES:
        return None
    project = item.get("project") if isinstance(item.get("project"), str) and PROJECT_RE.match(item["project"]) else None
    out = {"slug": item["slug"], "state": item["state"], "project": project,
           "key": _str(item.get("key"), 140) or item["slug"], "title": _str(item.get("title"), 300) or item["slug"],
           "project_name": _str(item.get("project_name"), 120),
           "mode": "session" if item.get("mode") == "session" else "background",
           "usd": round(_num(item.get("usd")), 4), "turns": _int(item.get("turns")) or 0}
    for key, limit in (("summary", 6000), ("reason", 500), ("error", 500), ("started", 40), ("finished", 40),
                       ("created", 40), ("updated", 40), ("branch", 120), ("via", 20)):
        if _str(item.get(key), limit):
            out[key] = _str(item.get(key), limit)
    if item.get("outcome") in ai.OUTCOMES:
        out["outcome"] = item["outcome"]
    if _int(item.get("run")):
        out["run"] = _int(item.get("run"))
    out["questions"] = [q[:500] for q in item.get("questions") or [] if isinstance(q, str)][:20] \
        if isinstance(item.get("questions"), list) else []
    out["log_tail"] = [s[:200] for s in item.get("log_tail") or [] if isinstance(s, str)][:ai.LOG_TAIL] \
        if isinstance(item.get("log_tail"), list) else []
    files = item.get("files") if isinstance(item.get("files"), list) else []
    out["files"] = [{"path": f["path"][:300], "added": _int(f.get("added")), "removed": _int(f.get("removed"))}
                    for f in files[:200] if isinstance(f, dict) and isinstance(f.get("path"), str)]
    limits = item.get("limits") if isinstance(item.get("limits"), list) else []
    out["limits"] = [{"metric": str(l.get("metric"))[:20], "max": _num(l.get("max")), "per": str(l.get("per"))[:20]}
                     for l in limits[:10] if isinstance(l, dict)]
    follow = item.get("followups") if isinstance(item.get("followups"), list) else []
    out["followups"] = [{"slug": str(f.get("slug"))[:90], "title": str(f.get("title"))[:200]}
                        for f in follow[:10] if isinstance(f, dict)]
    meeting = item.get("meeting")
    if isinstance(meeting, dict) and meeting.get("item") in ai.MEETING_ITEMS and isinstance(meeting.get("note"), str):
        out["meeting"] = {"item": meeting["item"], "note": meeting["note"][:300]}
    return out


def clean_probe(data: dict) -> dict:
    """A probe's answer, checked and bounded: what the cache keeps and the app shows."""
    projects = []
    for p in data.get("projects") or [] if isinstance(data.get("projects"), list) else []:
        if not isinstance(p, dict) or not isinstance(p.get("project"), str) or not PROJECT_RE.match(p["project"]):
            continue
        projects.append({"project": p["project"], "name": _str(p.get("name"), 120) or p["project"],
                         "phase": _str(p.get("phase"), 40), "branch": _str(p.get("branch"), 120),
                         "ahead": _int(p.get("ahead")), "behind": _int(p.get("behind")),
                         "dirty": p.get("dirty") if isinstance(p.get("dirty"), bool) else None,
                         "tasks_open": _int(p.get("tasks_open")) or 0})
    raw = data.get("queue") if isinstance(data.get("queue"), list) else []
    queue = [c for c in (clean_item(i) for i in raw[:200]) if c]
    budget = data.get("budget_today")
    return {"protocol": _int(data.get("protocol")), "version": _str(data.get("version"), 40),
            "host": _str(data.get("host"), 64), "agent_remote": data.get("agent_remote") is True,
            "claude": data.get("claude") is True, "worker": data.get("worker") is True,
            "spent_today": round(_num(data.get("spent_today")), 4),
            "budget_today": round(_num(budget), 2) if isinstance(budget, (int, float)) and budget else None,
            "projects": projects[:100], "queue": queue}


# ── the cache: ~/.neuroflow/app/machines.json (machine-local) ───────────────────────────────────

_cache_lock = threading.Lock()


def cache_path(home: Path) -> Path:
    return home / ".neuroflow" / "app" / "machines.json"


def read_cache(home: Path) -> dict[str, dict]:
    data = app_data.read_json(cache_path(home), {}) or {}
    machines = data.get("machines") if isinstance(data, dict) else None
    return {k: v for k, v in (machines or {}).items() if isinstance(v, dict)} if isinstance(machines, dict) else {}


def write_entry(home: Path, label: str, entry: dict) -> None:
    with _cache_lock:
        machines = read_cache(home)
        machines[label] = entry
        app_data.write_json_atomic(cache_path(home), {"machines": machines})


# ── the machines of one server ──────────────────────────────────────────────────────────────────

_machines: dict[int, "Machines"] = {}
_machines_lock = threading.Lock()


def machines(app) -> "Machines":
    with _machines_lock:
        found = _machines.get(id(app))
        if found is None or found.app is not app:
            found = _machines[id(app)] = Machines(app)
        return found


class Machines:
    """Probes the configured machines and calls them; `runner(argv, timeout) -> (code, stdout, stderr)` is ssh (a test
    puts its own)."""

    def __init__(self, app, runner: Callable[[list[str], float], tuple[int, str, str]] = default_ssh) -> None:
        self.app = app
        self.runner = runner
        self.lock = threading.Lock()
        self.probing: dict[str, threading.Event] = {}  # label → set when its probe in flight ends
        self.thread: threading.Thread | None = None

    def configured(self) -> list[dict]:
        return app_data.user_machines(self.app.home)[0]

    def find(self, label) -> dict:
        if not isinstance(label, str) or not LABEL_RE.match(label):
            raise DataError(400, "machine must be a machine's label from machines: in ~/.neuroflow/user.yaml")
        found = next((m for m in self.configured() if m["label"] == label), None)
        if found is None:
            raise DataError(404, f"no machine {label} in machines: of ~/.neuroflow/user.yaml", "unknown-machine")
        return found

    def call(self, machine: dict, sub: str, args: list[str]) -> dict:
        argv = ssh_argv(machine["ssh"], sub, args)
        code, out, err = self.runner(argv, TIMEOUTS[sub])
        return classify(code, out, err)

    # ── probing ──

    def probe(self, machine: dict) -> dict | None:
        """One probe: the machine's state and, when it answered, what it holds; kept in the cache with its time. A
        probe of that machine already in flight is waited for instead of run twice."""
        label = machine["label"]
        with self.lock:
            running = self.probing.get(label)
            if running is None:
                done = self.probing[label] = threading.Event()
        if running is not None:
            running.wait(TIMEOUTS["probe"] + 5)
            return read_cache(self.app.home).get(label)
        try:
            try:
                result = self.call(machine, "probe", [])
            except Exception as exc:  # noqa: BLE001 - a probe never takes the server down
                result = {"kind": "error", "why": str(exc)[:200], "data": None}
            before = read_cache(self.app.home).get(label) or {}
            now = ai.utc_iso(self.app.clock())
            entry = {"label": label, "ssh": machine["ssh"], "state": "ok" if result["kind"] == "ok" else result["kind"],
                     "why": result["why"], "checked": now, "last_seen": before.get("last_seen"),
                     "probe": before.get("probe")}
            if result["kind"] == "ok":
                entry.update(last_seen=now, probe=clean_probe(result["data"]))
            elif result["kind"] == "finding":
                entry.update(state="error")
            write_entry(self.app.home, label, entry)
            if entry["state"] != before.get("state") or result["kind"] == "ok":
                self.app.hub.publish({"type": "machines", "machine": label, "state": entry["state"]})
            return entry
        finally:
            with self.lock:
                self.probing.pop(label, None)
            done.set()

    def probe_all(self, labels: list[str] | None = None) -> None:
        targets = [m for m in self.configured() if labels is None or m["label"] in labels]
        threads = [threading.Thread(target=self.probe, args=(m,), name=f"nf-app-probe-{m['label']}", daemon=True)
                   for m in targets]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(TIMEOUTS["probe"] + 5)

    def probe_later(self, labels: list[str] | None = None) -> list[str]:
        targets = [m["label"] for m in self.configured() if labels is None or m["label"] in labels]
        threading.Thread(target=self.probe_all, args=(targets,), name="nf-app-probe", daemon=True).start()
        return targets

    def start(self) -> None:
        if self.thread is not None and self.thread.is_alive():
            return
        self.thread = threading.Thread(target=self.loop, name="nf-app-machines", daemon=True)
        self.thread.start()

    def loop(self) -> None:
        """Every machine every 60 s while a window is open; nothing while none is."""
        due = 0.0
        while not self.app.stopping.wait(1.0):
            clients, _ = self.app.hub.counts()
            if clients <= 0 or time.monotonic() < due or not self.configured():
                continue
            due = time.monotonic() + PROBE_EVERY
            try:
                self.probe_all()
            except Exception:  # noqa: BLE001 - one failed round must not stop the loop
                pass


def start(app) -> None:
    """The server calls this once it listens (app_areas.Areas.start): the probe loop."""
    machines(app).start()


# ── the routes ──────────────────────────────────────────────────────────────────────────────────

def counts(queue: list[dict], project: str | None = None) -> dict:
    rows = [i for i in queue if project is None or i.get("project") == project]
    return {"running": sum(1 for i in rows if i["state"] == "running"),
            "needs": sum(1 for i in rows if i["state"] in ("review", "blocked")),
            "queued": sum(1 for i in rows if i["state"] in ("queued", "waiting", "sent"))}


def machine_view(machine: dict, entry: dict, probing: bool) -> dict:
    probe = entry.get("probe") if isinstance(entry.get("probe"), dict) else {}
    queue = probe.get("queue") or []
    state = entry.get("state") if entry.get("ssh") == machine["ssh"] and entry.get("state") in STATES else "unknown"
    return {"label": machine["label"], "ssh": machine["ssh"], "state": state,
            "why": entry.get("why") if state != "unknown" else None,
            "checked": entry.get("checked") if state != "unknown" else None,
            "last_seen": entry.get("last_seen") if state != "unknown" else None,
            "version": probe.get("version"), "host": probe.get("host"), "agent_remote": bool(probe.get("agent_remote")),
            "claude": bool(probe.get("claude")), "spent_today": probe.get("spent_today") or 0.0,
            "budget_today": probe.get("budget_today"), "probing": probing,
            "projects": [{**p, **counts(queue, p["project"])} for p in probe.get("projects") or []]
            if state != "unknown" else [],
            **counts(queue if state == "ok" else [])}


def get_machines(app, ctx, query, body) -> dict:
    """Every machine of `machines:` with its last probe (state, why, when, its projects, its queue counts). Reads the
    cache only: never ssh in a request."""
    ai.private(ctx)
    mx = machines(app)
    configured, ignored = app_data.user_machines(app.home)
    cache = read_cache(app.home)
    with mx.lock:
        probing = set(mx.probing)
    return {"machines": [machine_view(m, cache.get(m["label"]) or {}, m["label"] in probing) for m in configured],
            "ignored": ignored, "every": PROBE_EVERY}


def post_check(app, ctx, query, body) -> dict:
    """Probe now (one machine, or all), in the background: the answer comes as a `machines` event."""
    ai.private(ctx)
    label = body.get("label")
    mx = machines(app)
    if label is not None:
        mx.find(label)
    return {"checking": mx.probe_later([label] if label else None)}


def centre_items(app) -> list[dict]:
    """The command centre's rows of every reachable machine, from its last probe: each with `machine` (its label) and
    a key of its own."""
    out = []
    cache = read_cache(app.home)
    for machine in app_data.user_machines(app.home)[0]:
        entry = cache.get(machine["label"]) or {}
        if entry.get("state") != "ok" or entry.get("ssh") != machine["ssh"] or not isinstance(entry.get("probe"), dict):
            continue
        for item in entry["probe"].get("queue") or []:
            out.append({**item, "key": f"{machine['label']}/{item.get('key') or item['slug']}", "machine": machine["label"]})
    return out


def text_arg(value, name: str, limit: int) -> str:
    """Free text for a remote argument: 1-`limit` characters, no control character but a line break or a tab."""
    if (not isinstance(value, str) or not value.strip() or len(value) > limit
            or any((ord(ch) < 32 and ch not in "\n\t") or ord(ch) == 127 for ch in value)):
        raise DataError(400, f"{name} must be 1-{limit} characters of text")
    return value.strip()


def checked_project(value) -> str:
    if not isinstance(value, str) or not PROJECT_RE.match(value):
        raise DataError(400, "project must be the project's card id on that machine")
    return value


def remote_error(label: str, result: dict) -> DataError:
    kind, why = result["kind"], result["why"]
    if kind == "finding":
        return DataError(409, f"{label}: {why}", "remote")
    status = {"unreachable": 503, "version": 409}.get(kind, 502)
    words = {"unreachable": "is unreachable", "auth": "refused the ssh sign-in", "no-neuroflow": "has no neuroflow",
             "version": "runs another neuroflow", "error": "failed"}.get(kind, "failed")
    return DataError(status, f"{label} {words}: {why}", kind)


def give_remote(app, ctx, body: dict, label: str | None = None) -> dict:
    """Gives a task to Claude on another machine (app.py machine give there): a task of that machine's project by
    `slug`, or a new one from `title` and `notes` (and `object`, as /api/ai/give words it). Answers like
    /api/ai/give: `{route: "machine", machine, slug, project, item}`."""
    ai.private(ctx)
    machine = machines(app).find(label if label is not None else body.get("machine"))
    project = checked_project(body.get("project"))
    args = [f"--project={project}"]
    if body.get("slug") is not None:
        args.append(f"--slug={ai.checked_slug(body.get('slug'))}")
    elif body.get("title") is not None:
        args.append(f"--title={' '.join(text_arg(body.get('title'), 'title', MAX_TITLE).split())}")
        notes = body.get("notes") if isinstance(body.get("notes"), str) else ""
        obj = ai.checked_object(body.get("object"))
        if obj:
            notes = (notes.strip() + "\n\n" if notes.strip() else "") + ai.object_note(obj)
        if notes.strip():
            args.append(f"--notes={text_arg(notes, 'notes', MAX_NOTES)}")
    else:
        raise DataError(400, "send a task's slug, or a title for a new task")
    result = machines(app).call(machine, "give", args)
    if result["kind"] != "ok":
        raise remote_error(machine["label"], result)
    data = result["data"]
    machines(app).probe_later([machine["label"]])
    item = clean_item(data.get("item")) if isinstance(data.get("item"), dict) else None
    return {"route": "machine", "machine": machine["label"], "slug": str(data.get("slug") or ""), "project": project,
            "item": {**item, "machine": machine["label"]} if item else None}


def post_give(app, ctx, query, body, label: str) -> dict:
    return give_remote(app, ctx, body, label)


def post_act(app, ctx, query, body, label: str) -> dict:
    """Acts on a queue item of another machine (app.py machine act there)."""
    ai.private(ctx)
    machine = machines(app).find(label)
    action = body.get("action")
    if action not in ACTIONS:
        raise DataError(400, f"action is one of {', '.join(ACTIONS)}")
    args = [f"--project={checked_project(body.get('project'))}", f"--slug={ai.checked_slug(body.get('slug'))}",
            f"--action={action}"]
    if action == "changes":
        args.append(f"--comments={text_arg(body.get('comments'), 'comments', MAX_COMMENTS)}")
    result = machines(app).call(machine, "act", args)
    if result["kind"] != "ok":
        raise remote_error(machine["label"], result)
    machines(app).probe_later([machine["label"]])
    data = result["data"]
    return {"machine": machine["label"], "slug": str(data.get("slug") or body.get("slug")),
            "state": str(data.get("state") or ""), "merged_into": data.get("merged_into")}


ROUTES = {
    ("GET", "/api/machines"): get_machines,
    ("POST", "/api/machines/check"): post_check,
}

PATTERNS = [
    ("POST", r"^/api/machines/(?P<label>[A-Za-z0-9][A-Za-z0-9._-]{0,39})/give$", post_give),
    ("POST", r"^/api/machines/(?P<label>[A-Za-z0-9][A-Za-z0-9._-]{0,39})/act$", post_act),
]


# ── the remote side: app.py machine probe|give|act ──────────────────────────────────────────────

def git_state(root: Path) -> dict:
    """Branch, ahead and behind its upstream, and uncommitted changes — read only, no fetch."""
    if not ai.is_repo(root):
        return {"branch": None, "ahead": None, "behind": None, "dirty": None}
    branch = ai.git(root, "symbolic-ref", "--short", "-q", "HEAD", timeout=20).stdout.strip() or None
    ahead = behind = None
    counted = ai.git(root, "rev-list", "--left-right", "--count", "HEAD...@{u}", timeout=20)
    if counted.returncode == 0:
        parts = counted.stdout.split()
        if len(parts) == 2 and all(p.isdigit() for p in parts):
            ahead, behind = int(parts[0]), int(parts[1])
    dirty = bool(ai.git(root, "status", "--porcelain", timeout=30).stdout.strip())
    return {"branch": branch, "ahead": ahead, "behind": behind, "dirty": dirty}


def scrub(value, names: dict[str, str]):
    """Every folder of this machine in a string replaced by its name (a project's, or ~): an answer carries no path."""
    if isinstance(value, str):
        for raw in sorted(names, key=len, reverse=True):
            for form in {raw, raw.replace("\\", "/"), raw.replace("/", "\\")}:
                value = re.sub(re.escape(form), lambda _m, n=names[raw]: n, value, flags=re.I)
        return value
    if isinstance(value, list):
        return [scrub(v, names) for v in value]
    if isinstance(value, dict):
        return {k: scrub(v, names) for k, v in value.items()}
    return value


def _host(home: Path) -> str:
    host = script("news").read_user(home).get("glia_host") or ""
    return (host or socket.gethostname() or "")[:64]


def machine_probe(home: Path) -> dict:
    """What this machine holds, for the person's other machine: never a folder path."""
    app = ai.Headless(home)
    known = ai.registered(home)
    names: dict[str, str] = {str(home): "~"}
    projects = []
    for pid, path in known.items():
        if not (path / ".neuroflow" / "project_config.md").is_file():
            continue
        name = ai.project_name(path)
        names[str(path)] = name
        names[str(path.resolve())] = name
        config = app_data.AppData(home).project_config(path)
        tasks = script("projects").read_board(path / ".neuroflow" / "tasks")
        projects.append({"project": pid, "name": name, "phase": config.get("active_phase") or None,
                         **git_state(path), "tasks_open": sum(1 for t in tasks if t.get("open"))})
    queue = ai.load_queue(home)
    live, runs, item_names = ai.live_keys(app), ai.read_jsonl(ai.ai_dir(home) / "runs.jsonl"), {}
    today = ai.local_day(time.time())
    worker = ai.worker_state(home)
    items = []
    for item in queue["items"]:
        if item.get("state") not in ai.OPEN_STATES:
            stamp = ai.stamp_of(item.get("updated"))
            if stamp is None or ai.local_day(stamp) != today:
                continue
        view = ai.centre_item(app, item, live, known, item_names, runs)
        if view.get("state") == "running" and worker and worker.get("key") == item.get("key"):
            rows = ai.read_jsonl(ai.log_path(home, item))
            view.update(turns=sum(1 for r in rows if r.get("type") == "assistant"), log_tail=ai.log_tail(rows))
        items.append(scrub(view, names))
    return {"protocol": PROTOCOL, "version": app_data.AppData(home).version(), "host": _host(home),
            "agent_remote": ai.agent_remote_on(home), "claude": ai.find_claude(home) is not None,
            "worker": worker is not None, "spent_today": ai.spent_today(home, time.time()),
            "budget_today": queue["agent_budget_usd_day"], "projects": projects, "queue": items}


def _consent(home: Path) -> None:
    if not ai.agent_remote_on(home):
        raise ai.Finding("agent_remote is not on in this machine's ~/.neuroflow/user.yaml: the agent runs nothing here "
                         "for another machine until the person who signs in here sets agent_remote: on")


def _headless(home: Path):
    app = ai.Headless(home)
    ai.headless_agents(app)
    return app, app_data.Context("machine", None, False)


def _item_out(app, root: Path, slug: str) -> dict | None:
    item = ai.find_item(ai.load_queue(app.home), ai.item_key(root, slug))
    if item is None:
        return None
    known = ai.registered(app.home)
    view = ai.centre_item(app, item, ai.live_keys(app), known, {}, [])
    return scrub(view, {str(app.home): "~", str(root): ai.project_name(root)})


def machine_give(home: Path, project: str, slug: str | None, title: str | None, notes: str | None,
                 worker: bool = True, home_given: bool = False) -> dict:
    """Queues a task for the agent here, given from another machine (`via: machine`), and starts the worker."""
    _consent(home)
    if not isinstance(project, str) or not PROJECT_RE.match(project):
        raise ai.Finding("--project must be a project's card id")
    app, ctx = _headless(home)
    root = ai.target_root(app, ctx, project)
    tk = script("tasks")
    body: dict = {"mode": "background"}
    if slug:
        body["slug"] = ai.checked_slug(slug)
        _, text = ai.read_task(root, slug)
        if tk.frontmatter(text).get("owner") == tk.AGENT:  # keep what the person chose before
            current = tk.agent_of(text) or {}
            body.update({k: current[k] for k in ("tools", "limits", "data") if k in current})
    elif title:
        body["title"] = text_arg(title, "title", MAX_TITLE)
    else:
        raise ai.Finding("give needs --slug or --title")
    if notes:
        body["notes"] = text_arg(notes, "notes", MAX_NOTES)
    result = ai.assign_to(app, ctx, root, body, extra={"via": ai.VIA_MACHINE})
    if worker:
        ai.spawn_worker(home, project, home_given)
    return {"protocol": PROTOCOL, "slug": result["slug"], "project": project, "state": result["state"],
            "item": _item_out(app, root, result["slug"])}


def _cancel_here(app, ctx, query, body) -> dict:
    """cancel, for a task the worker runs now: the person takes it back; the worker stops the run and removes its
    worktree when it ends. A run of the app on this machine is that app's to take back."""
    root, item = ai.agent_item(app, ctx, body)
    if item.get("state") == "running" and item.get("mode") == "background":
        if not ai.remote_run(app.home, item):
            raise ai.Finding(f"{item['slug']} runs in the app on this machine: take it back there")
        ai.update_item(app.home, item["key"], state="cancelled")
        with ai.headless_agents(app).locked(root):
            ai.unassign(root, item["slug"], item.get("from_column") or "ready")
        return {"slug": item["slug"], "state": "cancelled"}
    return ai.cancel(app, ctx, query, body)


def machine_act(home: Path, project: str, slug: str, action: str, comments: str | None,
                worker: bool = True, home_given: bool = False) -> dict:
    """accept, changes, reject, cancel or retry a queue item here, for the person's other machine."""
    _consent(home)
    if not isinstance(project, str) or not PROJECT_RE.match(project):
        raise ai.Finding("--project must be a project's card id")
    if action not in ACTIONS:
        raise ai.Finding(f"--action is one of {', '.join(ACTIONS)}")
    app, ctx = _headless(home)
    body = {"project": project, "slug": ai.checked_slug(slug)}
    if action == "changes":
        body["comments"] = text_arg(comments, "comments", MAX_COMMENTS)
    fn = {"accept": ai.accept, "changes": ai.changes, "reject": ai.reject, "retry": ai.retry,
          "cancel": _cancel_here}[action]
    root, item = ai.agent_item(app, ctx, body)
    again = {"changes": ("review", "blocked"), "retry": ("waiting", "queued", "blocked")}.get(action, ())
    if item.get("state") in again:  # it runs again here, in the worker: never through this machine's live session
        ai.update_item(home, item["key"], via=ai.VIA_MACHINE, mode="background")
    result = fn(app, ctx, {}, body)
    if again and worker:
        ai.spawn_worker(home, project, home_given)
    return {"protocol": PROTOCOL, "action": action, **{k: v for k, v in result.items() if k in
            ("slug", "state", "run", "merged_into")}, "project": project, "item": _item_out(app, root, slug)}
