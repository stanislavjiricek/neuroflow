#!/usr/bin/env python3
"""glia — neuroflow's optional per-machine background service: always-on agents and a project's folder rules.

A glia project keeps its rules in `.neuroflow/glia/rules.json` (shared, git-tracked). Everything this machine does
with them stays local: `.neuroflow/glia/local/` (gitignored: approved.json, state.json, runs.jsonl, jobs/, logs/,
status.json, seen.json) and `~/.neuroflow/glia/` (the launcher, the list of projects, the machine budget ledger).
The contract lives in neuroflow-core -> glia; the command is /neuroflow:glia (commands/glia.md).

The same service runs this machine's glias: always-on agents, each with its own git repository (instructions,
schedule, inbox, results, journal, memory, heartbeat). Their code is glia_agent.py beside this file (`glia.py agent ...`).

glia never commits and never pushes. A rule runs only when `glia: on` is set in ~/.neuroflow/user.yaml, the rule is
`enabled`, and its sha256 is approved on this machine (a rule changed by a pull pauses until approved again). Command
rules run `claude -p` and are refused when the project's `ai_processing` does not let the model read the data.

Usage:
    python glia.py validate [--project PATH] [--json]
    python glia.py scan --dry-run [--project PATH] [--json]
    python glia.py run [--once] [--interval SECONDS] [--rule ID --unit PATH]
    python glia.py status [--project PATH] [--since-seen] [--json]
    python glia.py approve [--project PATH] (--rule ID | --all)
    python glia.py pause|resume [--project PATH] [--rule ID] [--machine] [--retry-failed]
    python glia.py stop [--project PATH]
    python glia.py install|uninstall [--dry-run] [--project PATH]
    python glia.py logs [JOB] [--project PATH]
    python glia.py agent new|deploy|undeploy|list|send|status|tick ...   (glia_agent.py: always-on agents)

Exit codes: 0 = clean, 1 = findings (invalid rules, something needs attention), 2 = usage or runtime error.
Standard library only; Python 3.10+.
"""

from __future__ import annotations

import argparse
import dataclasses
import hashlib
import importlib.util
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path, PurePosixPath
from typing import Callable
from xml.sax.saxutils import escape as xml_escape

SCHEMA = 1
STATUS_SCHEMA = 1
DEFAULT_INTERVAL = 60
SERVICE_POLL = 5  # seconds: how soon an uninstalled service notices and ends
DEFAULT_SETTLE = 120
DEFAULT_TIMEOUT_MIN = 60
AUTH_EVERY = 24 * 3600
EXPIRING_DAYS = 7
USAGE_WAIT_FALLBACK = 3600
KEEP_RECENT = 50
SERVICE_NAME = "neuroflow-glia"
LAUNCHD_LABEL = "org.neuroflow.glia"

METRICS = ("runs", "turns", "tokens", "usd", "minutes", "files")
PERIODS = ("run", "day", "week", "month", "5h", "24h", "7d")
ROLLING = {"5h": 5 * 3600, "24h": 24 * 3600, "7d": 7 * 86400}
SCOPES = ("rule", "project", "machine")
ON_HIT = ("wait", "pause", "warn")
DATA_KINDS = ("participant", "pseudonymised", "none")
WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
RULE_KEYS = {"id", "enabled", "watch", "pattern", "settle", "schedule", "run", "runs_on", "rerun_on_change", "data",
             "limits", "timeout_minutes", "allow_network", "description"}
RUN_KEYS = {"script", "args", "command", "prompt", "allowed_tools", "on_failure"}
ON_FAILURE_KEYS = {"command", "prompt", "allowed_tools"}
STDERR_TAIL = 40  # lines of a failed script's stderr an on_failure run is given
LIMIT_KEYS = {"metric", "max", "per", "scope", "on_hit"}
# Never allowed to a claude run, whatever a rule lists: glia never commits and never pushes.
ALWAYS_DENIED = ("Bash(git push:*)", "Bash(git push *)", "Bash(git commit:*)", "Bash(git commit *)")
NETWORK_TOOL = re.compile(r"^(WebFetch|WebSearch)\b|^mcp__", re.I)
GIT_WRITE = re.compile(r"\bgit\b.*\b(push|commit)\b", re.I)
BROAD_BASH = re.compile(r"^Bash(\(\s*(\*|:\*|git\s*(:?\*)?)\s*\))?$", re.I)
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")


# ── small helpers ───────────────────────────────────────────────────────────────────────────────

def iso(ts: float | None) -> str | None:
    return None if ts is None else datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(text) -> float | None:
    if not isinstance(text, str) or not text:
        return None
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def read_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    os.replace(tmp, path)


def append_jsonl(path: Path, entry: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8", newline="\n") as out:
        out.write(json.dumps(entry, ensure_ascii=False) + "\n")


def read_jsonl(path: Path) -> list[dict]:
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    out = []
    for line in lines:
        try:
            item = json.loads(line)
        except ValueError:
            continue
        if isinstance(item, dict):
            out.append(item)
    return out


def _load_nf_check():
    """nf_check.py (neuroflow-core) is the one home of the frontmatter and YAML-subset reader."""
    path = Path(__file__).resolve().parents[2] / "neuroflow-core" / "scripts" / "nf_check.py"
    spec = importlib.util.spec_from_file_location("nf_check_for_glia", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


nfc = _load_nf_check()


def frontmatter(path: Path) -> dict:
    try:
        fm, _, _ = nfc.split_frontmatter(path.read_text(encoding="utf-8", errors="replace"))
    except OSError:
        return {}
    return fm or {}


_AGENTS = None


def agents_module():
    """glia_agent.py (the always-on agents), loaded by path once, with `G` set to this module."""
    global _AGENTS
    if _AGENTS is None:
        spec = importlib.util.spec_from_file_location(f"{__name__}_agent", Path(__file__).resolve().with_name("glia_agent.py"))
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
        module.G = sys.modules[__name__]
        _AGENTS = module
    return _AGENTS


def has_agents(ctx: "Ctx") -> bool:
    return (ctx.gdir / "agents.json").is_file()


def agents_step(ctx: "Ctx", user: dict, background: bool) -> list[dict]:
    """Every deployed glia, once: pull, heartbeat, due jobs, the oldest task. Never stops the loop."""
    if not has_agents(ctx):
        return []
    try:
        return agents_module().service_step(ctx, user, background)
    except Exception as exc:  # noqa: BLE001 — the loop must outlive the agents' surprise
        m = machine_state(ctx)
        m["last_error"] = {"at": iso(ctx.now()), "project": "glia agents", "message": f"{type(exc).__name__}: {exc}"[:300]}
        save_machine(ctx, m)
        return []


# ── context: everything outside the script is injected, so tests run on a fake clock and runner ─────

@dataclasses.dataclass
class RunResult:
    code: int
    stdout: str
    stderr: str
    timed_out: bool = False
    stopped: bool = False
    seconds: float = 0.0


Runner = Callable[..., RunResult]


@dataclasses.dataclass
class Ctx:
    home: Path
    now: Callable[[], float] = time.time
    sleep: Callable[[float], None] = time.sleep
    runner: Runner | None = None
    tz: timezone | None = None  # None: local time
    platform: str = sys.platform
    env: dict | None = None
    spawn: Callable[[list[str], Path], None] | None = None  # starts the service now, detached (tests inject it)

    @property
    def gdir(self) -> Path:
        return self.home / ".neuroflow" / "glia"

    def environ(self) -> dict:
        return dict(os.environ) if self.env is None else dict(self.env)

    def run(self, *args, **kwargs) -> RunResult:
        return (self.runner or default_runner)(*args, **kwargs)


def decode_output(data: bytes) -> str:
    """A child's output as text: UTF-8, else (Windows) the console's OEM code page, so a localized message stays legible."""
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        if sys.platform == "win32":
            return data.decode("oem", "replace")
        return data.decode("utf-8", "replace")


def default_runner(argv: list[str], cwd: Path, timeout: float | None, env: dict | None = None,
                   should_stop: Callable[[], bool] | None = None, log_path: Path | None = None) -> RunResult:
    """Runs one process, polling every second for the kill switch and the timeout; stops the whole process tree.
    stdout goes to a temporary file (no pipe to fill up), stderr to the job's log."""
    import tempfile
    started = time.time()
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
    timed_out = stopped_ = False
    try:
        with tempfile.TemporaryFile() as out, (log_path.open("ab") if log_path else tempfile.TemporaryFile()) as err:
            proc = subprocess.Popen(argv, cwd=str(cwd), env=env, stdout=out, stderr=err, stdin=subprocess.DEVNULL,
                                    creationflags=flags, start_new_session=sys.platform != "win32")
            while True:
                try:
                    proc.wait(timeout=1)
                    break
                except subprocess.TimeoutExpired:
                    pass
                if timeout is not None and time.time() - started > timeout:
                    timed_out = True
                elif should_stop is not None and should_stop():
                    stopped_ = True
                if timed_out or stopped_:
                    kill_tree(proc)
                    break
            out.seek(0)
            stdout = decode_output(out.read())
            if log_path is None:
                err.seek(0)
                tail = decode_output(err.read())[-2000:]
            else:
                err.flush()
                tail = log_path.read_text(encoding="utf-8", errors="replace")[-2000:]
    except OSError as exc:
        return RunResult(127, "", str(exc), seconds=time.time() - started)
    return RunResult(proc.returncode if proc.returncode is not None else -1, stdout, tail, timed_out, stopped_,
                     time.time() - started)

def kill_tree(proc: subprocess.Popen) -> None:
    try:
        if sys.platform == "win32":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True, timeout=30)
        else:
            os.killpg(proc.pid, signal.SIGTERM)
        proc.wait(timeout=10)
    except (OSError, subprocess.SubprocessError):
        try:
            proc.kill()
        except OSError:
            pass


# ── where things live ───────────────────────────────────────────────────────────────────────────

def find_root(start: Path, home: Path | None = None) -> Path | None:
    """The project root at or above `start` (neuroflow-core -> Finding the project); never the home folder or above."""
    here = Path(os.path.abspath(start))
    stops = {Path(os.path.abspath(h)) for h in (home, _real_home()) if h is not None}
    for folder in (here, *here.parents):
        if folder in stops:
            return None
        if (folder / ".neuroflow" / "project_config.md").is_file():
            return folder
        if (folder / ".git").exists():
            return None
    return None


def _real_home() -> Path | None:
    try:
        return Path.home()
    except RuntimeError:
        return None


def gl(root: Path) -> Path:
    return root / ".neuroflow" / "glia"


def local(root: Path) -> Path:
    path = gl(root) / "local"
    path.mkdir(parents=True, exist_ok=True)
    ignore = path / ".gitignore"
    if not ignore.exists():  # local even where the project's .gitignore lacks the line (neuroflow-core -> Sharing tiers)
        ignore.write_text("*\n", encoding="utf-8", newline="\n")
    return path


def user_yaml(ctx: Ctx) -> dict:
    path = ctx.home / ".neuroflow" / "user.yaml"
    try:
        return nfc.parse_yaml_subset(path.read_text(encoding="utf-8", errors="replace")) or {}
    except OSError:
        return {}


def glia_on(user: dict) -> bool:
    return str(user.get("glia", "")).strip().lower() in ("on", "yes", "true")


def host_label(user: dict) -> str | None:
    value = user.get("glia_host")
    return str(value).strip() if isinstance(value, str) and value.strip() else None


def projects(ctx: Ctx) -> list[Path]:
    data = read_json(ctx.gdir / "projects.json", {})
    return [Path(item["root"]) for item in data.get("projects", []) if isinstance(item, dict) and item.get("root")]


def register_project(ctx: Ctx, root: Path) -> None:
    data = read_json(ctx.gdir / "projects.json", {})
    items = [item for item in data.get("projects", []) if isinstance(item, dict)]
    if not any(Path(item.get("root", "")) == root for item in items):
        items.append({"root": str(root), "added": iso(ctx.now())})
    write_json(ctx.gdir / "projects.json", {"projects": items})


def unregister_project(ctx: Ctx, root: Path) -> None:
    data = read_json(ctx.gdir / "projects.json", {})
    items = [item for item in data.get("projects", []) if isinstance(item, dict) and Path(item.get("root", "")) != root]
    write_json(ctx.gdir / "projects.json", {"projects": items})


# ── rules ───────────────────────────────────────────────────────────────────────────────────────

def load_rules(root: Path) -> tuple[dict | None, str | None]:
    path = gl(root) / "rules.json"
    if not path.exists():
        return None, "no .neuroflow/glia/rules.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return None, f"rules.json is not valid JSON: {exc}"
    if not isinstance(data, dict):
        return None, "rules.json must hold an object with a `rules` list"
    return data, None


def _rel_ok(value) -> bool:
    if not isinstance(value, str) or not value.strip():
        return False
    p = PurePosixPath(value.replace("\\", "/"))
    return not p.is_absolute() and not re.match(r"^[A-Za-z]:", value) and ".." not in p.parts


def validate_limit(item, where: str) -> list[str]:
    if not isinstance(item, dict):
        return [f"{where}: a limit is an object {{metric, max, per, scope, on_hit}}"]
    errors = [f"{where}: unknown key `{key}`" for key in item if key not in LIMIT_KEYS]
    metric, per, on_hit = item.get("metric"), item.get("per"), item.get("on_hit", "wait")
    if metric not in METRICS:
        errors.append(f"{where}: metric must be one of {', '.join(METRICS)}")
    if per not in PERIODS:
        errors.append(f"{where}: per must be one of {', '.join(PERIODS)}")
    if item.get("scope", "rule") not in SCOPES:
        errors.append(f"{where}: scope must be one of {', '.join(SCOPES)}")
    if on_hit not in ON_HIT:
        errors.append(f"{where}: on_hit must be one of {', '.join(ON_HIT)}")
    value = item.get("max")
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0:
        errors.append(f"{where}: max must be a number above 0")
    if per == "run" and metric == "runs":
        errors.append(f"{where}: `runs` per `run` limits nothing — use a period")
    if per == "run" and on_hit == "wait" and metric in ("files", "tokens"):
        errors.append(f"{where}: a per-run {metric} limit cannot wait (the same run would hit it again) — use pause or warn")
    return errors


def validate_tools(tools, network: bool, where: str) -> list[str]:
    if not isinstance(tools, list) or not all(isinstance(t, str) and t.strip() for t in tools):
        return [f"{where}: allowed_tools must be a list of tool names (Bash only with a pattern)"]
    errors = []
    for tool in tools:
        t = tool.strip()
        if GIT_WRITE.search(t):
            errors.append(f"{where}: `{t}` would let the run commit or push — glia never does")
        elif BROAD_BASH.match(t):
            errors.append(f"{where}: `{t}` allows any shell command — name a pattern, e.g. Bash(python scripts/qc/*)")
        elif NETWORK_TOOL.match(t) and not network:
            errors.append(f"{where}: `{t}` reaches the network — glia allows no web or MCP tools unless the rule sets allow_network: true")
    return errors


def validate_rule(rule, index: int) -> list[str]:
    where = f"rules[{index}]"
    if not isinstance(rule, dict):
        return [f"{where}: a rule is an object"]
    rid = rule.get("id")
    if isinstance(rid, str):
        where = f"rule `{rid}`"
    errors = [f"{where}: unknown key `{key}`" for key in rule if key not in RULE_KEYS]
    if not isinstance(rid, str) or not ID_RE.match(rid):
        errors.append(f"{where}: id must be lower-case letters, digits and hyphens")
    for key in ("enabled", "rerun_on_change", "allow_network"):
        if key in rule and not isinstance(rule[key], bool):
            errors.append(f"{where}: {key} must be true or false")
    if ("watch" in rule) == ("schedule" in rule):
        errors.append(f"{where}: give either watch (a folder) or schedule (a time), not both and not neither")
    if "watch" in rule:
        if not _rel_ok(rule["watch"]) or str(rule["watch"]).replace("\\", "/").strip("/").startswith((".neuroflow/glia", ".git")):
            errors.append(f"{where}: watch must be a project-relative folder outside .git and .neuroflow/glia")
        if not isinstance(rule.get("pattern"), str) or not rule["pattern"].strip():
            errors.append(f"{where}: pattern must be a glob such as sub-*/eeg/*.xdf")
        settle = rule.get("settle", {"seconds": DEFAULT_SETTLE})
        if not isinstance(settle, dict) or set(settle) - {"seconds", "scope", "marker"}:
            errors.append(f"{where}: settle is {{seconds, scope: file|folder}} or {{marker: .done}}")
        else:
            seconds = settle.get("seconds", DEFAULT_SETTLE)
            if isinstance(seconds, bool) or not isinstance(seconds, (int, float)) or seconds < 0:
                errors.append(f"{where}: settle.seconds must be a number of seconds")
            if settle.get("scope", "file") not in ("file", "folder"):
                errors.append(f"{where}: settle.scope must be file or folder")
            if "marker" in settle and (not isinstance(settle["marker"], str) or "/" in settle["marker"] or not settle["marker"].strip()):
                errors.append(f"{where}: settle.marker is a file name, e.g. .done")
    if "schedule" in rule:
        sched = rule["schedule"]
        if not isinstance(sched, dict) or sched.get("every") not in ("hour", "day", "week", "month"):
            errors.append(f"{where}: schedule needs every: hour | day | week | month")
        else:
            if "at" in sched and not (isinstance(sched["at"], str) and re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", sched["at"])):
                errors.append(f"{where}: schedule.at is HH:MM")
            if "weekday" in sched and sched["weekday"] not in WEEKDAYS:
                errors.append(f"{where}: schedule.weekday is one of {', '.join(WEEKDAYS)}")
            if "day" in sched and not (isinstance(sched["day"], int) and 1 <= sched["day"] <= 28):
                errors.append(f"{where}: schedule.day is 1-28")
    run = rule.get("run")
    if not isinstance(run, dict):
        errors.append(f"{where}: run is {{script, args}} or {{command, prompt, allowed_tools}}")
    else:
        errors += [f"{where}: run has an unknown key `{key}`" for key in run if key not in RUN_KEYS]
        if ("script" in run) == ("command" in run or "prompt" in run):
            errors.append(f"{where}: run is either a script or a command with a prompt")
        elif "script" in run:
            if not _rel_ok(run["script"]):
                errors.append(f"{where}: run.script must be a project-relative path")
            if not isinstance(run.get("args", []), list) or not all(isinstance(a, str) for a in run.get("args", [])):
                errors.append(f"{where}: run.args must be a list of strings")
            fallback = run.get("on_failure")
            if fallback is not None:  # #299: a failed script run handed to a capped Claude Code run
                if not isinstance(fallback, dict):
                    errors.append(f"{where}: run.on_failure is {{prompt, allowed_tools, command?}}")
                else:
                    errors += [f"{where}: run.on_failure has an unknown key `{key}`" for key in fallback if key not in ON_FAILURE_KEYS]
                    if not isinstance(fallback.get("command", ""), str):
                        errors.append(f"{where}: run.on_failure.command must be text, e.g. /neuroflow:data-preprocess")
                    if not isinstance(fallback.get("prompt"), str) or not fallback["prompt"].strip():
                        errors.append(f"{where}: run.on_failure.prompt must say what Claude does when the script fails")
                    errors += validate_tools(fallback.get("allowed_tools"), bool(rule.get("allow_network")), f"{where} on_failure")
        else:
            if not isinstance(run.get("command", ""), str):
                errors.append(f"{where}: run.command must be text, e.g. /neuroflow:data")
            if not isinstance(run.get("prompt"), str) or not run["prompt"].strip():
                errors.append(f"{where}: run.prompt must say what the run does")
            errors += validate_tools(run.get("allowed_tools"), bool(rule.get("allow_network")), where)
            if "on_failure" in run:
                errors.append(f"{where}: on_failure belongs to a script rule (a command rule is a Claude run already)")
    if "runs_on" in rule and (not isinstance(rule["runs_on"], str) or not rule["runs_on"].strip()):
        errors.append(f"{where}: runs_on is the glia_host label of a machine")
    if rule.get("data", "participant" if "watch" in rule else "none") not in DATA_KINDS:
        errors.append(f"{where}: data must be one of {', '.join(DATA_KINDS)}")
    if "timeout_minutes" in rule and (isinstance(rule["timeout_minutes"], bool) or not isinstance(rule["timeout_minutes"], (int, float)) or rule["timeout_minutes"] <= 0):
        errors.append(f"{where}: timeout_minutes must be a number above 0")
    limits = rule.get("limits", [])
    if not isinstance(limits, list):
        errors.append(f"{where}: limits must be a list")
    else:
        for n, item in enumerate(limits):
            errors += validate_limit(item, f"{where} limits[{n}]")
    return errors


def validate(data: dict) -> list[str]:
    errors = []
    schema = data.get("glia_schema", SCHEMA)
    if not isinstance(schema, int) or schema > SCHEMA:
        return [f"glia_schema {schema} is newer than this neuroflow knows ({SCHEMA}) — update neuroflow"]
    errors += [f"unknown top-level key `{key}`" for key in data if key not in ("glia_schema", "rules", "limits")]
    rules = data.get("rules")
    if not isinstance(rules, list):
        return errors + ["`rules` must be a list"]
    for n, item in enumerate(data.get("limits", []) if isinstance(data.get("limits", []), list) else [None]):
        errors += validate_limit(item, f"limits[{n}]")
    seen = set()
    for n, rule in enumerate(rules):
        errors += validate_rule(rule, n)
        rid = rule.get("id") if isinstance(rule, dict) else None
        if rid in seen:
            errors.append(f"rule `{rid}`: the id is used twice")
        seen.add(rid)
    return errors


def rule_hash(rule: dict, top_limits: list) -> str:
    """The approval hash: the rule and the file-wide limits, canonical JSON. A change to either pauses the rule."""
    blob = json.dumps({"rule": rule, "limits": top_limits}, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


# ── the ethics gate (neuroflow-core -> Integrity markers, PARTICIPANT-ROUTE) ─────────────────────

def ai_gate(root: Path, rule: dict) -> tuple[bool, str]:
    """Whether a command rule's run may let the model read its data. Script rules never ask."""
    run = rule.get("run") or {}
    if "script" in run:
        return True, "script rule"
    config = frontmatter(root / ".neuroflow" / "project_config.md")
    if str(config.get("ethics", "")).strip() == "not-applicable":
        return True, "ethics: not-applicable"
    data = rule.get("data", "participant" if "watch" in rule else "none")
    raw_roots = config.get("raw_roots") or []
    raw_roots = raw_roots if isinstance(raw_roots, list) else [raw_roots]
    watch = str(rule.get("watch", "")).replace("\\", "/").strip("/")
    in_raw = bool(watch) and any(watch == r.strip("/") or watch.startswith(r.strip("/") + "/") or r.strip("/").startswith(watch + "/")
                                 for r in (str(x).replace("\\", "/") for x in raw_roots) if r.strip("/"))
    if data == "none" and not in_raw:
        return True, "the rule declares no participant data"
    ethics = frontmatter(root / ".neuroflow" / "ethics" / "status.md")
    level = str(ethics.get("ai_processing") or "none").strip()
    if str(ethics.get("set_by", "")).strip() != "person":
        level = "none"  # a missing field, or one a model set, counts as none
    if level == "identifiable":
        return True, "ai_processing: identifiable"
    if level == "pseudonymised" and data == "pseudonymised":
        return True, "ai_processing: pseudonymised"
    return False, (f"ai_processing is {level}: the model may not read this rule's {'raw ' if in_raw else ''}data — "
                   "use a script rule, or ask the person to record the approval with /neuroflow:ethics")


# ── units: what a watch rule sees, and when it has settled ─────────────────────────────────────

@dataclasses.dataclass
class Unit:
    rule: str
    key: str            # project-relative path (file or folder), or the schedule slot
    files: list[Path]
    fingerprint: str
    settled: bool
    newest: float
    wait_until: float | None = None
    folder: bool = False


def _fingerprint(root: Path, files: list[Path]) -> str:
    h = hashlib.sha256()
    for f in sorted(files):
        try:
            st = f.stat()
        except OSError:
            continue
        h.update(f"{f.relative_to(root).as_posix()}|{st.st_size}|{st.st_mtime_ns}\n".encode("utf-8"))
    return h.hexdigest()[:16]


def _mtime(path: Path) -> float:
    try:
        return path.stat().st_mtime
    except OSError:
        return 0.0


def watch_units(root: Path, rule: dict, now: float) -> list[Unit]:
    base = root / str(rule["watch"]).replace("\\", "/")
    if not base.is_dir():
        return []
    settle = rule.get("settle", {"seconds": DEFAULT_SETTLE})
    marker = settle.get("marker")
    seconds = float(settle.get("seconds", 0 if marker else DEFAULT_SETTLE))
    folder_scope = bool(marker) or settle.get("scope") == "folder"
    matches = [p for p in base.glob(rule["pattern"]) if p.is_file() and not p.name.startswith(".")]
    units: list[Unit] = []
    if not folder_scope:
        for f in sorted(matches):
            newest = _mtime(f)
            units.append(Unit(rule["id"], f.relative_to(root).as_posix(), [f], _fingerprint(root, [f]),
                              now - newest >= seconds, newest, newest + seconds))
        return units
    for folder in sorted({f.parent for f in matches}):
        files = [p for p in folder.rglob("*") if p.is_file() and p.name != marker and ".git" not in p.parts]
        newest = max((_mtime(p) for p in files), default=0.0)
        settled = now - newest >= seconds
        if marker:
            settled = settled and (folder / marker).is_file()
        units.append(Unit(rule["id"], folder.relative_to(root).as_posix(), files, _fingerprint(root, files),
                          settled, newest, None if marker else newest + seconds, True))
    return units


def _local_dt(ts: float, tz) -> datetime:
    return datetime.fromtimestamp(ts, tz) if tz is not None else datetime.fromtimestamp(ts)


def schedule_slot(rule: dict, now: float, tz=None) -> tuple[str, float]:
    """The current period's slot key and the time it is due (local time unless `tz`)."""
    sched = rule["schedule"]
    dt = _local_dt(now, tz)
    hh, mm = (int(x) for x in sched.get("at", "00:00").split(":"))
    every = sched["every"]
    if every == "hour":
        start = dt.replace(minute=0, second=0, microsecond=0)
        return start.strftime("%Y-%m-%dT%H"), start.replace(minute=mm).timestamp()
    if every == "day":
        start = dt.replace(hour=0, minute=0, second=0, microsecond=0)
        return start.strftime("%Y-%m-%d"), start.replace(hour=hh, minute=mm).timestamp()
    if every == "week":
        start = (dt - timedelta(days=dt.weekday())).replace(hour=0, minute=0, second=0, microsecond=0)
        due = start + timedelta(days=WEEKDAYS.index(sched.get("weekday", "mon")))
        return "week-" + start.strftime("%Y-%m-%d"), due.replace(hour=hh, minute=mm).timestamp()
    start = dt.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    return start.strftime("%Y-%m"), start.replace(day=sched.get("day", 1), hour=hh, minute=mm).timestamp()


# ── limits ──────────────────────────────────────────────────────────────────────────────────────

@dataclasses.dataclass
class Limit:
    metric: str
    max: float
    per: str
    scope: str
    on_hit: str
    source: str            # user.yaml | rules.json | rule <id>
    rule: str | None = None


def limits_for(user: dict, data: dict, rule: dict) -> list[Limit]:
    """Every limit that applies to one rule's runs: user.yaml, rules.json and the rule's own — all of them apply."""
    out = []
    sources = ((user.get("glia_limits") or [], "user.yaml", "machine"), (data.get("limits") or [], "rules.json", "project"),
               (rule.get("limits") or [], f"rule {rule.get('id')}", "rule"))
    for items, source, default_scope in sources:
        for item in items if isinstance(items, list) else []:
            if not isinstance(item, dict) or validate_limit(_typed_limit(item), source):
                continue
            item = _typed_limit(item)
            scope = item.get("scope", default_scope)
            out.append(Limit(item["metric"], float(item["max"]), item["per"], scope, item.get("on_hit", "wait"), source,
                             rule.get("id") if scope == "rule" else None))
    return out


def _typed_limit(item: dict) -> dict:
    """user.yaml values arrive as text: `max: 10` is the number 10."""
    out = dict(item)
    if isinstance(out.get("max"), str):
        try:
            out["max"] = float(out["max"])
        except ValueError:
            pass
    return out


def window_start(per: str, now: float, tz=None) -> float:
    if per in ROLLING:
        return now - ROLLING[per]
    dt = _local_dt(now, tz).replace(hour=0, minute=0, second=0, microsecond=0)
    if per == "week":
        dt -= timedelta(days=dt.weekday())
    elif per == "month":
        dt = dt.replace(day=1)
    return dt.timestamp()


def window_end(per: str, now: float, tz=None) -> float:
    dt = _local_dt(window_start(per, now, tz), tz)
    if per == "day":
        return (dt + timedelta(days=1)).timestamp()
    if per == "week":
        return (dt + timedelta(days=7)).timestamp()
    year, month = (dt.year + 1, 1) if dt.month == 12 else (dt.year, dt.month + 1)
    return dt.replace(year=year, month=month).timestamp()


def entries_for(limit: Limit, project_runs: list[dict], machine_runs: list[dict], rule_id: str) -> list[dict]:
    if limit.scope == "machine":
        return machine_runs
    if limit.scope == "project":
        return project_runs
    return [e for e in project_runs if e.get("rule") == rule_id]


def metric_of(entry: dict, metric: str) -> float:
    if metric == "runs":
        return 1.0 if entry.get("counts", True) else 0.0
    value = entry.get(metric, 0)
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else 0.0


def used(limit: Limit, entries: list[dict], now: float, tz=None) -> float:
    start = window_start(limit.per, now, tz)
    return sum(metric_of(e, limit.metric) for e in entries if isinstance(e.get("ts"), (int, float)) and e["ts"] >= start)


def free_at(limit: Limit, entries: list[dict], now: float, tz=None) -> float:
    """When a period limit that is hit frees up: the next calendar period, or when enough rolling entries age out."""
    if limit.per not in ROLLING:
        return window_end(limit.per, now, tz)
    start = window_start(limit.per, now, tz)
    inside = sorted((e for e in entries if isinstance(e.get("ts"), (int, float)) and e["ts"] >= start), key=lambda e: e["ts"])
    total = sum(metric_of(e, limit.metric) for e in inside)
    for e in inside:
        total -= metric_of(e, limit.metric)
        if total < limit.max:
            return e["ts"] + ROLLING[limit.per]
    return now


@dataclasses.dataclass
class Verdict:
    go: bool
    hits: list[tuple[Limit, float]]   # the limit and when it frees (for wait)
    caps: dict                         # turns / usd / minutes left for this run (mid-run enforcement)
    warnings: list[str]


def check_limits(limits: list[Limit], project_runs: list[dict], machine_runs: list[dict], rule_id: str,
                 unit_files: int, now: float, tz=None) -> Verdict:
    """Before a run: period limits from the ledgers, the per-run file count, and the caps a run gets mid-run."""
    hits, warnings, caps = [], [], {}
    for limit in limits:
        if limit.per == "run":
            if limit.metric in ("turns", "usd", "minutes"):
                caps[limit.metric] = min(caps.get(limit.metric, limit.max), limit.max)
            elif limit.metric == "files" and unit_files > limit.max:
                hits.append((limit, now))
            continue
        entries = entries_for(limit, project_runs, machine_runs, rule_id)
        spent = used(limit, entries, now, tz)
        if spent >= limit.max:
            hits.append((limit, free_at(limit, entries, now, tz)))
        elif limit.metric in ("turns", "usd", "minutes"):
            caps[limit.metric] = min(caps.get(limit.metric, limit.max - spent), limit.max - spent)
    blocking = []
    for limit, until in hits:
        if limit.on_hit == "warn":
            warnings.append(f"{limit.metric} {limit.max:g} per {limit.per} ({limit.scope}, {limit.source}) reached — running anyway (warn)")
        else:
            blocking.append((limit, until))
    return Verdict(not blocking, blocking, caps, warnings)


def after_run_hits(limits: list[Limit], entry: dict) -> list[Limit]:
    """Per-run limits only a finished run can show (tokens; turns, usd and minutes stopped mid-run)."""
    return [lim for lim in limits if lim.per == "run" and lim.metric in ("tokens", "turns", "usd", "minutes")
            and metric_of(entry, lim.metric) >= lim.max and (lim.metric == "tokens" or entry.get("status") == "limit")]


# ── claude runs ─────────────────────────────────────────────────────────────────────────────────

def claude_argv(claude: str, prompt: str, allowed_tools: list[str], max_turns: int | None, max_usd: float | None,
                allow_network: bool = False) -> list[str]:
    """The one command line glia gives Claude Code. Never --bare (it would ignore CLAUDE_CODE_OAUTH_TOKEN and the
    login), never a commit or a push, no web or MCP tools unless the rule allows the network."""
    argv = [claude, "-p", prompt, "--output-format", "json", "--permission-prompts", "none"]
    tools = [t for t in allowed_tools if not GIT_WRITE.search(t)]
    if tools:
        argv += ["--allowedTools", *tools]
    argv += ["--disallowedTools", *ALWAYS_DENIED]
    if not allow_network:
        argv += ["--disallowedTools", "WebFetch", "WebSearch", "--strict-mcp-config"]
    if max_turns is not None:
        argv += ["--max-turns", str(max(1, int(max_turns)))]
    if max_usd is not None:
        argv += ["--max-budget-usd", f"{max(0.01, max_usd):.2f}"]
    return argv


def parse_claude_json(stdout: str) -> dict:
    """Turns, tokens, cost and the result text from `--output-format json` (the last `result` object)."""
    data = None
    try:
        data = json.loads(stdout)
    except ValueError:
        for line in reversed(stdout.strip().splitlines()):
            try:
                data = json.loads(line)
                break
            except ValueError:
                continue
    if isinstance(data, list):
        data = next((d for d in reversed(data) if isinstance(d, dict) and d.get("type") == "result"), None)
    if not isinstance(data, dict):
        return {"ok": False, "turns": 0, "tokens": 0, "usd": 0.0, "text": stdout[-2000:], "subtype": "unparsed"}
    usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
    tokens = sum(int(usage.get(k) or 0) for k in ("input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))
    return {"ok": not data.get("is_error") and data.get("subtype", "success") == "success",
            "turns": int(data.get("num_turns") or 0), "tokens": tokens, "usd": float(data.get("total_cost_usd") or 0.0),
            "text": str(data.get("result") or ""), "subtype": str(data.get("subtype") or "")}


def usage_limit_reset(text: str, now: float, tz=None) -> float | None:
    """When a plan usage limit resets, if `text` reports one; None when it is no usage-limit error.

    UNVERIFIED: how Claude Code words this error in `-p` JSON output has not been checked against a live limit. Two
    known shapes are read — `...usage limit reached|<epoch seconds>` and `...limit reached ... resets 3pm` (or `at
    15:00`) — and any other `usage limit` / `limit reached` wording waits an hour. Keep this function small and its
    tests current when the real wording is seen."""
    if not text:
        return None
    low = text.lower()
    m = re.search(r"limit reached\|(\d{9,11})", low)
    if m:
        return float(m.group(1))
    if not re.search(r"usage limit|limit reached|out of (extra )?usage|limit will reset|limit resets", low):
        return None
    m = re.search(r"resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?", low)
    if m:
        hour, minute = int(m.group(1)), int(m.group(2) or 0)
        if m.group(3) == "pm" and hour < 12:
            hour += 12
        if m.group(3) == "am" and hour == 12:
            hour = 0
        if hour < 24 and minute < 60:
            dt = _local_dt(now, tz).replace(hour=hour, minute=minute, second=0, microsecond=0)
            if dt.timestamp() <= now:
                dt += timedelta(days=1)
            return dt.timestamp()
    return now + USAGE_WAIT_FALLBACK


def fill(text: str, rule: dict, unit: Unit | None) -> str:
    key = unit.key if unit else ""
    folder = key if unit and unit.folder else str(PurePosixPath(key).parent) if key else ""
    for token, value in (("{file}", key), ("{folder}", folder), ("{name}", PurePosixPath(key).name if key else ""),
                         ("{rule}", rule.get("id", ""))):
        text = text.replace(token, value)
    return text


# ── machine state, auth and the kill switch ───────────────────────────────────────────────────

def machine_state(ctx: Ctx) -> dict:
    return read_json(ctx.gdir / "machine.json", {})


def save_machine(ctx: Ctx, data: dict) -> None:
    write_json(ctx.gdir / "machine.json", data)


def stopped(ctx: Ctx, root: Path | None = None) -> bool:
    if (ctx.gdir / "STOP").exists():
        return True
    return root is not None and (gl(root) / "local" / "STOP").exists()


def check_auth(ctx: Ctx, force: bool = False) -> dict:
    """`claude auth status` once a day; a login that expires within a week is flagged for status.json."""
    state = machine_state(ctx)
    auth = state.get("auth") or {}
    now = ctx.now()
    if not force and isinstance(auth.get("checked_ts"), (int, float)) and now - auth["checked_ts"] < AUTH_EVERY:
        return auth
    claude = shutil.which("claude", path=ctx.environ().get("PATH")) or "claude"
    result = ctx.run([claude, "auth", "status", "--json"], ctx.home, 60, ctx.environ(), None, None)
    info = {"checked_ts": now, "checked_at": iso(now), "logged_in": False, "method": None, "expires_at": None, "expiring": False}
    if ctx.environ().get("CLAUDE_CODE_OAUTH_TOKEN"):
        info["method"] = "CLAUDE_CODE_OAUTH_TOKEN"
    try:
        data = json.loads(result.stdout)
    except ValueError:
        data = None
    if isinstance(data, dict):
        info["logged_in"] = bool(data.get("loggedIn"))
        info["method"] = info["method"] or data.get("authMethod")
        expires = parse_iso(data.get("loginExpiresAt"))
        info["expires_at"] = iso(expires)
        info["expiring"] = expires is not None and expires - now < EXPIRING_DAYS * 86400
    elif info["method"]:
        info["logged_in"] = True
    else:
        info["error"] = (result.stderr or result.stdout or "claude auth status gave no answer").strip()[-300:]
    state["auth"] = info
    save_machine(ctx, state)
    return info


# ── project state ───────────────────────────────────────────────────────────────────────────────

def load_state(root: Path) -> dict:
    data = read_json(gl(root) / "local" / "state.json", {})
    data.setdefault("units", {})
    data.setdefault("paused", {})
    return data


def save_state(root: Path, state: dict) -> None:
    write_json(local(root) / "state.json", state)


def rule_state(ctx: Ctx, root: Path, data: dict, rule: dict, user: dict, approved: dict, state: dict) -> tuple[str, str]:
    """(state, detail) of one rule on this machine. `active` is the only state that runs."""
    rid = rule.get("id")
    if validate_rule(rule, 0):
        return "invalid", "; ".join(validate_rule(rule, 0))
    if not rule.get("enabled"):
        return "disabled", "enabled is not true"
    host = host_label(user)
    if rule.get("runs_on") and rule["runs_on"] != host:
        return "other-host", f"runs on {rule['runs_on']}" + (f" (this machine is {host})" if host else " (this machine has no glia_host)")
    if state.get("paused", {}).get("project"):
        return "paused", state["paused"]["project"]
    if state.get("paused", {}).get(rid):
        return "paused", state["paused"][rid]
    want = rule_hash(rule, data.get("limits") or [])
    have = (approved.get("rules") or {}).get(rid)
    if have is None:
        return "unapproved", "not approved on this machine — /neuroflow:glia --approve"
    if have != want:
        return "changed", "the rule changed since it was approved here (a pull?) — paused until /neuroflow:glia --approve"
    ok, why = ai_gate(root, rule)
    if not ok:
        return "refused", why
    return "active", ""


def ledgers(ctx: Ctx, root: Path) -> tuple[list[dict], list[dict]]:
    return read_jsonl(gl(root) / "local" / "runs.jsonl"), read_jsonl(ctx.gdir / "usage.jsonl")


def due_units(ctx: Ctx, root: Path, rule: dict, state: dict) -> tuple[list[Unit], list[Unit]]:
    """(ready, waiting): ready units are settled and not yet done (or changed, with rerun_on_change)."""
    now = ctx.now()
    done = state["units"].get(rule["id"], {})
    if "schedule" in rule:
        key, due = schedule_slot(rule, now, ctx.tz)
        unit = Unit(rule["id"], key, [], key, now >= due, now, due)
        if key in done:
            return [], []
        return ([unit], []) if unit.settled else ([], [unit])
    ready, waiting = [], []
    for unit in watch_units(root, rule, now):
        record = done.get(unit.key)
        if record is not None and (record.get("fingerprint") == unit.fingerprint or not rule.get("rerun_on_change")):
            continue
        (ready if unit.settled else waiting).append(unit)
    return ready, waiting


def job_id(rule: str, key: str, now: float) -> str:
    stamp = datetime.fromtimestamp(now, timezone.utc).strftime("%Y%m%d-%H%M%S")
    return f"{stamp}-{rule}-{hashlib.sha256(key.encode('utf-8')).hexdigest()[:6]}"


def recover(ctx: Ctx, root: Path) -> None:
    """A job left `running` by a loop that died is recorded as interrupted — never silently rerun."""
    state = load_state(root)
    running = state.pop("running", None)
    if not running:
        return
    now = ctx.now()
    rec = state["units"].setdefault(running["rule"], {})
    rec[running["unit"]] = {"fingerprint": running.get("fingerprint"), "status": "failed", "at": iso(now), "job": running.get("job"),
                            "error": "interrupted (glia stopped mid-run)"}
    save_state(root, state)
    append_jsonl(local(root) / "runs.jsonl", {"ts": now, "at": iso(now), "rule": running["rule"], "unit": running["unit"],
                                               "job": running.get("job"), "status": "failed", "error": "interrupted", "counts": False})


def pause(ctx: Ctx, root: Path, scope: str, rule: str | None, reason: str) -> None:
    if scope == "machine":
        m = machine_state(ctx)
        m["paused"] = reason
        save_machine(ctx, m)
        return
    state = load_state(root)
    state["paused"]["project" if scope == "project" else rule] = reason
    save_state(root, state)


def fallback_prompt(rule: dict, unit: Unit, run: dict, result: "RunResult", log: Path) -> str:
    """What an on_failure run is told (#299): its own prompt, then the facts of the failure — the rule, the unit, the
    exit code, the last lines of stderr and the log — and the limits it keeps."""
    fallback = run["on_failure"]
    tail = "\n".join((result.stderr or "").strip().splitlines()[-STDERR_TAIL:]) or "(no stderr)"
    facts = (f"The glia rule `{rule['id']}` ran the script {run['script']} on `{unit.key}` and it failed with exit code "
             f"{result.code}. The full log is {log.as_posix()}. The last lines of its stderr:\n{tail}\n"
             "Find the cause and finish the job the script was meant to do, inside this project. Do not commit or push, "
             "do not change the rule, and say at the end what was wrong and what you changed.")
    return " ".join(x for x in (fallback.get("command", "").strip(), fill(fallback["prompt"], rule, unit).strip()) if x) \
        + "\n\n" + facts


def run_fallback(ctx: Ctx, root: Path, rule: dict, unit: Unit, run: dict, result: "RunResult", log: Path, verdict,
                 env: dict, stop_check, timeout_min: float) -> dict:
    """One capped Claude Code run after a failed script (#299). The ethics gate decides as for a command rule (the
    model reads what the script read); the rule's caps and the time left apply; never a commit or a push."""
    out = {"status": "skipped", "turns": 0, "tokens": 0, "usd": 0.0}
    ok, why = ai_gate(root, {**rule, "run": run["on_failure"]})
    if not ok:
        out["error"] = f"no fallback: {why}"
        return out
    fallback = run["on_failure"]
    claude = shutil.which("claude", path=env.get("PATH")) or "claude"
    argv = claude_argv(claude, fallback_prompt(rule, unit, run, result, log), fallback.get("allowed_tools", []),
                       verdict.caps.get("turns"), verdict.caps.get("usd"), bool(rule.get("allow_network")))
    left = max(1.0, timeout_min * 60 - result.seconds)
    try:
        with log.open("a", encoding="utf-8", newline="\n") as head:
            head.write(f"# the script failed (exit code {result.code}): on_failure hands it to Claude Code\n")
    except OSError:
        pass
    second = ctx.run(argv, root, left, env, stop_check, log)
    parsed = parse_claude_json(second.stdout)
    out.update(turns=parsed["turns"], tokens=parsed["tokens"], usd=round(parsed["usd"], 4))
    if second.stopped:
        out["status"], out["error"] = "failed", "stopped by the kill switch"
    elif second.timed_out:
        out["status"], out["error"] = "failed", "the time of the rule ran out"
    elif parsed["subtype"] in ("error_max_turns", "error_max_budget_usd", "error_max_budget"):
        out["status"], out["error"] = "failed", "a per-run limit was reached"
    else:
        out["status"] = "done" if parsed["ok"] and second.code == 0 else "failed"
        if out["status"] == "failed":
            out["error"] = f"exit code {second.code}"
    out["summary"] = (parsed["text"] or "").strip()[-500:]
    try:
        with log.open("a", encoding="utf-8") as tail:
            tail.write((parsed["text"] or "") + "\n")
    except OSError:
        pass
    return out


def run_unit(ctx: Ctx, root: Path, data: dict, rule: dict, unit: Unit, user: dict, test: bool = False) -> dict:
    """Runs one job and records it. Returns the runs.jsonl entry (status done | failed | limit | usage-limit | waiting)."""
    now = ctx.now()
    project_runs, machine_runs = ledgers(ctx, root)
    limits = limits_for(user, data, rule)
    verdict = check_limits(limits, project_runs, machine_runs, rule["id"], len(unit.files) or 1, now, ctx.tz)
    state = load_state(root)
    for warning in verdict.warnings:
        state.setdefault("warnings", {})[warning] = iso(now)
    if not verdict.go:
        limit, until = verdict.hits[0]
        reason = f"limit {limit.metric} {limit.max:g} per {limit.per} ({limit.scope}, {limit.source})"
        if limit.on_hit == "pause":
            save_state(root, state)
            pause(ctx, root, limit.scope, rule["id"], reason + " reached — paused")
            return {"status": "paused", "reason": reason}
        state.setdefault("waits", {})[rule["id"]] = {"until": until, "reason": reason}
        save_state(root, state)
        return {"status": "waiting", "until": until, "reason": reason}
    state.get("waits", {}).pop(rule["id"], None)
    jid = job_id(rule["id"], unit.key, now)
    job = {"job": jid, "rule": rule["id"], "unit": unit.key, "fingerprint": unit.fingerprint, "started": iso(now), "test": test}
    state["running"] = {**job, "since": iso(now)}
    save_state(root, state)
    write_json(local(root) / "jobs" / f"{jid}.json", {**job, "status": "running"})
    log = local(root) / "logs" / f"{jid}.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open("a", encoding="utf-8", newline="\n") as head:
        head.write(f"# glia job {jid}: rule {rule['id']} on {unit.key}{' (test run)' if test else ''}, started {iso(now)}\n")
    run = rule["run"]
    timeout_min = min(float(rule.get("timeout_minutes", DEFAULT_TIMEOUT_MIN)), verdict.caps.get("minutes", float("inf")))
    env = ctx.environ()
    env["NEUROFLOW_GLIA"] = "1"
    stop_check = lambda: stopped(ctx, root)  # noqa: E731
    entry = {"ts": now, "at": iso(now), "rule": rule["id"], "unit": unit.key, "job": jid, "kind": "script" if "script" in run else "command",
             "files": len(unit.files), "turns": 0, "tokens": 0, "usd": 0.0}
    if "script" in run:
        script = (root / run["script"]).resolve()
        if not str(script).startswith(str(root.resolve())) or not script.is_file():
            result = RunResult(2, "", f"script not found inside the project: {run['script']}")
        else:
            argv = ([sys.executable] if script.suffix == ".py" else []) + [str(script), *(fill(a, rule, unit) for a in run.get("args", []))]
            result = ctx.run(argv, root, timeout_min * 60, env, stop_check, log)
        entry["status"] = "done" if result.code == 0 and not result.timed_out and not result.stopped else "failed"
        if entry["status"] == "failed" and run.get("on_failure") and not result.timed_out and not result.stopped:
            entry["fallback"] = run_fallback(ctx, root, rule, unit, run, result, log, verdict, env, stop_check, timeout_min)
            entry["turns"], entry["tokens"], entry["usd"] = (entry["fallback"].pop(k) for k in ("turns", "tokens", "usd"))
            if entry["fallback"]["status"] == "done":
                entry["status"] = "recovered"  # the script failed and Claude finished the work: it waits for the person's review
    else:
        claude = shutil.which("claude", path=env.get("PATH")) or "claude"
        prompt = " ".join(x for x in (run.get("command", "").strip(), fill(run["prompt"], rule, unit).strip()) if x)
        argv = claude_argv(claude, prompt, run.get("allowed_tools", []), verdict.caps.get("turns"), verdict.caps.get("usd"),
                           bool(rule.get("allow_network")))
        result = ctx.run(argv, root, timeout_min * 60, env, stop_check, log)
        parsed = parse_claude_json(result.stdout)
        entry.update(turns=parsed["turns"], tokens=parsed["tokens"], usd=round(parsed["usd"], 4))
        reset = usage_limit_reset(parsed["text"] + "\n" + result.stderr, ctx.now(), ctx.tz) if not parsed["ok"] or result.code else None
        if reset is not None:
            entry["status"] = "usage-limit"
            m = machine_state(ctx)
            m["usage_wait_until"] = reset
            save_machine(ctx, m)
        elif parsed["subtype"] in ("error_max_turns", "error_max_budget_usd", "error_max_budget"):
            entry["status"] = "limit"
        else:
            entry["status"] = "done" if parsed["ok"] and result.code == 0 and not result.timed_out and not result.stopped else "failed"
        try:
            with log.open("a", encoding="utf-8") as out:
                out.write(parsed["text"] + "\n")
        except OSError:
            pass
    if result.timed_out:
        entry["status"], entry["error"] = "limit", f"stopped after {timeout_min:g} minutes"
    if result.stopped:
        entry["status"], entry["error"] = "failed", "stopped by the kill switch"
    if entry["status"] == "failed" and "error" not in entry:
        entry["error"] = (result.stderr or "").strip().splitlines()[-1][-300:] if (result.stderr or "").strip() else f"exit code {result.code}"
    entry["minutes"] = round(result.seconds / 60, 3)
    entry["end"] = iso(ctx.now())
    append_jsonl(local(root) / "runs.jsonl", entry)
    append_jsonl(ctx.gdir / "usage.jsonl", {**{k: entry[k] for k in ("ts", "rule", "turns", "tokens", "usd", "minutes", "files", "status")},
                                             "project": str(root)})
    state = load_state(root)
    state.pop("running", None)
    if entry["status"] in ("done", "recovered", "failed", "limit"):  # a usage-limit run is not done: it waits for the reset
        state["units"].setdefault(rule["id"], {})[unit.key] = {"fingerprint": unit.fingerprint, "status": entry["status"],
                                                               "at": entry["end"], "job": jid}
    if entry["status"] == "failed":
        state["last_error"] = {"at": entry["end"], "rule": rule["id"], "job": jid, "message": entry.get("error", "")}
    save_state(root, state)
    write_json(local(root) / "jobs" / f"{jid}.json", {**job, "status": entry["status"], "ended": entry["end"]})
    for lim in after_run_hits(limits, entry):
        if lim.on_hit == "pause":
            pause(ctx, root, lim.scope, rule["id"], f"limit {lim.metric} {lim.max:g} per run reached — paused")
        else:
            st = load_state(root)
            st.setdefault("warnings", {})[f"{lim.metric} {lim.max:g} per run reached by {jid}"] = entry["end"]
            save_state(root, st)
    return entry


def tick_project(ctx: Ctx, root: Path, user: dict, only_rule: str | None = None, only_unit: str | None = None) -> list[dict]:
    """One pass over one project: every active rule, every ready unit, one job at a time."""
    results: list[dict] = []
    data, error = load_rules(root)
    if data is None or validate(data):
        write_status(ctx, root)
        return results
    approved = read_json(gl(root) / "local" / "approved.json", {})
    for rule in data["rules"]:
        if only_rule and rule.get("id") != only_rule:
            continue
        state = load_state(root)
        rstate, _ = rule_state(ctx, root, data, rule, user, approved, state)
        if only_unit is not None and rstate == "other-host":
            # A test run is the person's own request on this machine: runs_on alone does not stop it.
            here = {**user, "glia_host": rule.get("runs_on")}
            rstate, _ = rule_state(ctx, root, data, rule, here, approved, state)
        if rstate != "active":
            continue
        if only_unit is not None:
            match = [u for u in (watch_units(root, rule, ctx.now()) if "watch" in rule else []) if u.key == only_unit.replace("\\", "/").strip("/")]
            ready = [dataclasses.replace(u, settled=True) for u in match]
            if not ready and "schedule" in rule:
                key, _ = schedule_slot(rule, ctx.now(), ctx.tz)
                ready = [Unit(rule["id"], key, [], key, True, ctx.now())]
        else:
            wait = (state.get("waits") or {}).get(rule["id"])
            if wait and wait.get("until", 0) > ctx.now():
                continue
            ready, _ = due_units(ctx, root, rule, state)
        for unit in ready:
            if stopped(ctx, root) or (machine_state(ctx).get("usage_wait_until") or 0) > ctx.now():
                break
            entry = run_unit(ctx, root, data, rule, unit, user, test=only_unit is not None)
            results.append(entry)
            if entry["status"] in ("waiting", "paused", "usage-limit"):
                break
            write_status(ctx, root)
    write_status(ctx, root)
    return results


def loop_alive(ctx: Ctx) -> bool:
    """Whether another glia loop beats on this machine (its heartbeat is fresh and not this process's)."""
    beat = read_json(ctx.gdir / "heartbeat.json", {})
    interval = beat.get("interval") if isinstance(beat.get("interval"), (int, float)) else DEFAULT_INTERVAL
    return isinstance(beat.get("ts"), (int, float)) and ctx.now() - beat["ts"] < 2 * interval + 30 and beat.get("pid") != os.getpid()


def tick(ctx: Ctx, interval: float = DEFAULT_INTERVAL, background: bool = False) -> list[dict]:
    """One pass of the service over every registered project and every deployed glia. One broken project never stops
    the others. With `background` (the service), a glia's run starts in a thread of its own."""
    user = user_yaml(ctx)
    write_json(ctx.gdir / "heartbeat.json", {"ts": ctx.now(), "at": iso(ctx.now()), "pid": os.getpid(), "interval": interval})
    out: list[dict] = []
    m = machine_state(ctx)
    if not glia_on(user) or stopped(ctx) or m.get("paused") or (m.get("usage_wait_until") or 0) > ctx.now():
        for root in projects(ctx):
            if (root / ".neuroflow").is_dir():
                write_status(ctx, root)
        return out + agents_step(ctx, user, background)  # their heartbeats say paused or stopped
    if has_agents(ctx) or any(_has_command_rules(root) for root in projects(ctx)):
        check_auth(ctx)
    for root in projects(ctx):
        if not (gl(root) / "rules.json").is_file():
            continue
        try:
            if stopped(ctx, root):
                write_status(ctx, root)
                continue
            out += tick_project(ctx, root, user)
        except Exception as exc:  # noqa: BLE001 — the loop must outlive one project's surprise
            m = machine_state(ctx)
            m["last_error"] = {"at": iso(ctx.now()), "project": root.name, "message": f"{type(exc).__name__}: {exc}"[:300]}
            save_machine(ctx, m)
    return out + agents_step(ctx, user, background)


def _has_command_rules(root: Path) -> bool:
    data, _ = load_rules(root)
    return bool(data) and any(isinstance(r, dict) and "command" in (r.get("run") or {}) for r in data.get("rules", []) or [])


# ── status ──────────────────────────────────────────────────────────────────────────────────────

def service_info(ctx: Ctx) -> dict:
    service = read_json(ctx.gdir / "service.json", {})
    beat = read_json(ctx.gdir / "heartbeat.json", {})
    ts = beat.get("ts") if isinstance(beat.get("ts"), (int, float)) else None
    interval = beat.get("interval") or DEFAULT_INTERVAL
    return {"installed": bool(service.get("kind")), "kind": service.get("kind"), "running": ts is not None and ctx.now() - ts < 3 * interval + 30,
            "heartbeat": iso(ts)}


def build_status(ctx: Ctx, root: Path) -> dict:
    now = ctx.now()
    user = user_yaml(ctx)
    data, error = load_rules(root)
    state = load_state(root)
    approved = read_json(gl(root) / "local" / "approved.json", {})
    seen = read_json(gl(root) / "local" / "seen.json", {})
    m = machine_state(ctx)
    project_runs, machine_runs = ledgers(ctx, root)
    rules, queue, limits_out = [], [], []
    errors = validate(data) if data is not None else [error]
    if data is not None:
        for rule in data.get("rules", []) if isinstance(data.get("rules"), list) else []:
            if not isinstance(rule, dict):
                continue
            rstate, detail = rule_state(ctx, root, data, rule, user, approved, state)
            wait = (state.get("waits") or {}).get(rule.get("id"))
            if rstate == "active" and wait and wait.get("until", 0) > now:
                rstate, detail = "limit-wait", f"{wait.get('reason')} — until {iso(wait['until'])}"
            rules.append({"id": rule.get("id"), "state": rstate, "detail": detail, "runs_on": rule.get("runs_on"),
                          "kind": "schedule" if "schedule" in rule else "watch",
                          "run": "command" if "command" in (rule.get("run") or {}) or "prompt" in (rule.get("run") or {}) else "script"})
            if rstate in ("active", "limit-wait"):
                ready, waiting = due_units(ctx, root, rule, state)
                queue += [{"rule": rule["id"], "unit": u.key, "ready": True} for u in ready]
                queue += [{"rule": rule["id"], "unit": u.key, "ready": False, "settles": iso(u.wait_until)} for u in waiting]
                for lim in limits_for(user, data, rule):
                    if lim.per == "run":
                        limits_out.append({**dataclasses.asdict(lim), "used": None, "hit": False})
                        continue
                    spent = used(lim, entries_for(lim, project_runs, machine_runs, rule["id"]), now, ctx.tz)
                    limits_out.append({**dataclasses.asdict(lim), "used": round(spent, 4), "hit": spent >= lim.max})
    # one row per distinct limit (project and machine limits repeat for every rule)
    unique, keys = [], set()
    for item in limits_out:
        key = (item["metric"], item["max"], item["per"], item["scope"], item["source"], item["rule"])
        if key not in keys:
            keys.add(key)
            unique.append(item)
    seen_ts = seen.get("seen_ts") if isinstance(seen.get("seen_ts"), (int, float)) else None
    since = [e for e in project_runs if seen_ts is None or (e.get("ts") or 0) > seen_ts]
    recent = [{k: e.get(k) for k in ("at", "rule", "unit", "job", "status", "usd", "turns", "minutes", "error") if k in e}
              for e in project_runs[-KEEP_RECENT:]]
    running = state.get("running")
    auth = m.get("auth") or {}
    usage_wait = m.get("usage_wait_until") if (m.get("usage_wait_until") or 0) > now else None
    return {
        "glia_status": STATUS_SCHEMA,
        "written_at": iso(now), "written_ts": now,
        "project": root.name,
        "host": host_label(user),
        "machine_on": glia_on(user),
        "service": service_info(ctx),
        "stopped": stopped(ctx, root),
        "machine_paused": m.get("paused"),
        "project_paused": state.get("paused", {}).get("project"),
        "running": None if not running else {"rule": running.get("rule"), "unit": running.get("unit"), "since": running.get("since"), "job": running.get("job")},
        "queue": queue[:20], "queued": len([q for q in queue if q["ready"]]), "settling": len([q for q in queue if not q["ready"]]),
        "rules": rules,
        "rule_errors": [e for e in errors if e],
        "limits": unique,
        "warnings": sorted((state.get("warnings") or {}).keys())[-5:],
        "recent": recent,
        "seen_at": iso(seen_ts),
        "since_seen": {"done": sum(1 for e in since if e.get("status") in ("done", "recovered")),
                       "recovered": sum(1 for e in since if e.get("status") == "recovered"),
                       "failed": sum(1 for e in since if e.get("status") in ("failed", "limit")),
                       "usd": round(sum(metric_of(e, "usd") for e in since), 4)},
        "auth": {k: auth.get(k) for k in ("checked_at", "logged_in", "method", "expires_at", "expiring", "error") if k in auth},
        "usage_wait_until": iso(usage_wait),
        "last_error": state.get("last_error"),
    }


def write_status(ctx: Ctx, root: Path) -> dict:
    status = build_status(ctx, root)
    write_json(local(root) / "status.json", status)
    return status


def attention(status: dict) -> list[str]:
    """What needs a person, in the order the /glia command names it."""
    out = []
    if status["rule_errors"]:
        out.append(f"rules.json: {status['rule_errors'][0]}")
    if not status["machine_on"]:
        out.append("glia is off on this machine (glia: on in ~/.neuroflow/user.yaml)")
    elif not status["service"]["running"] and any(r["state"] == "active" for r in status["rules"]):
        out.append("the glia service is not running on this machine — /neuroflow:glia --install")
    if status["stopped"]:
        out.append("stopped by the kill switch — /neuroflow:glia --resume")
    for r in status["rules"]:
        if r["state"] in ("changed", "unapproved", "refused", "invalid", "paused"):
            out.append(f"{r['id']}: {r['state']} — {r['detail']}")
    if status["auth"].get("expiring"):
        out.append(f"the Claude Code login expires {status['auth'].get('expires_at')} — claude auth login, or claude setup-token")
    if status["auth"].get("logged_in") is False and status["auth"].get("checked_at"):
        out.append("Claude Code is not logged in on this machine — command rules cannot run")
    if status["since_seen"]["failed"]:
        out.append(f"{status['since_seen']['failed']} failed run(s) since you last looked — /neuroflow:glia --logs")
    if status["since_seen"].get("recovered"):
        out.append(f"{status['since_seen']['recovered']} run(s) Claude finished after the script failed — review them: /neuroflow:glia --logs")
    if status["usage_wait_until"]:
        out.append(f"waiting for the plan's usage limit to reset ({status['usage_wait_until']})")
    return out


# ── the service: launcher and per-OS registration ─────────────────────────────────────────────

def find_plugin_root(home: Path, environ: dict) -> Path | None:
    """The currently installed neuroflow plugin: Claude Code's install record first, then its plugin cache, then the
    folder the launcher was written from. Read only — glia never changes Claude Code's files."""
    config = Path(environ.get("CLAUDE_CONFIG_DIR") or (home / ".claude"))
    rel = Path("skills") / "phase-glia" / "scripts" / "glia.py"
    try:
        record = json.loads((config / "plugins" / "installed_plugins.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        record = {}
    found = []
    plugins = record.get("plugins") if isinstance(record, dict) else None
    for name, installs in (plugins or {}).items():
        if not str(name).startswith("neuroflow@"):
            continue
        for item in installs if isinstance(installs, list) else [installs]:
            if isinstance(item, dict) and item.get("installPath") and (Path(item["installPath"]) / rel).is_file():
                found.append((0 if item.get("scope") == "user" else 1, str(item.get("lastUpdated") or ""), Path(item["installPath"])))
    if found:
        found.sort(key=lambda f: f[1], reverse=True)  # the newest install first,
        found.sort(key=lambda f: f[0])                # a user-scope install before a project-scope one
        return found[0][2]
    cached = sorted((p.parents[3] for p in (config / "plugins" / "cache").glob("*/neuroflow/*/skills/phase-glia/scripts/glia.py")),
                    key=lambda p: [int(x) if x.isdigit() else -1 for x in re.split(r"[.-]", p.name)], reverse=True)
    if cached:
        return cached[0]
    try:
        fallback = Path(json.loads((home / ".neuroflow" / "glia" / "launcher.json").read_text(encoding="utf-8"))["plugin_root"])
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return fallback if (fallback / rel).is_file() else None


LAUNCHER = '''#!/usr/bin/env python3
"""neuroflow glia launcher (generated by glia.py install). Finds the installed neuroflow plugin on every start, so a
plugin update never strands the service, then runs its glia.py with these arguments. Safe to delete with uninstall."""
import json, re, subprocess, sys
from pathlib import Path
import os

{find}

if __name__ == "__main__":
    home = Path(__file__).resolve().parents[2]
    root = find_plugin_root(home, dict(os.environ))
    if "--print-root" in sys.argv:
        print(root or "")
        sys.exit(0 if root else 2)
    if root is None:
        sys.stderr.write("glia: no installed neuroflow plugin found\\n")
        sys.exit(2)
    script = root / "skills" / "phase-glia" / "scripts" / "glia.py"
    # Under pythonw (the logon service) glia runs on the console python.exe beside it, in a hidden console that
    # everything it starts (git, claude) shares: no terminal window ever opens.
    exe = Path(sys.executable)
    console = exe.with_name(exe.name.lower().replace("pythonw", "python"))
    python = str(console) if console.is_file() else sys.executable
    sys.exit(subprocess.call([python, str(script), *sys.argv[1:], "--home", str(home)],
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)))
'''


def launcher_text() -> str:
    import inspect
    return LAUNCHER.replace("{find}", inspect.getsource(find_plugin_root))


CREATE_NO_WINDOW = 0x08000000
NEW_CONSOLE_OR_DETACHED = 0x00000010 | 0x00000008  # CREATE_NEW_CONSOLE, DETACHED_PROCESS


def hide_child_windows(windows: bool = os.name == "nt") -> None:
    """On Windows, no child of this process opens a console window.

    The glia service runs without a console (pythonw, or detached), and Windows gives every console program it then
    starts (git, taskkill, claude) a window of its own: a terminal flashing up every few seconds. From here on, each
    child gets CREATE_NO_WINDOW unless its caller asked for a console or a detached process on purpose. Idempotent.
    """
    if not windows or getattr(subprocess.Popen, "nf_quiet", False):
        return
    base = subprocess.Popen

    class QuietPopen(base):  # type: ignore[misc, valid-type]
        nf_quiet = True

        def __init__(self, *args, **kwargs):
            flags = kwargs.get("creationflags", 0) or 0
            if not flags & NEW_CONSOLE_OR_DETACHED:
                kwargs["creationflags"] = flags | CREATE_NO_WINDOW
            super().__init__(*args, **kwargs)

    subprocess.Popen = QuietPopen  # subprocess.run and check_output build their children through this name


def service_python(platform: str, executable: str, base_prefix: str | None = None) -> str:
    """On Windows the service runs under pythonw.exe, so no console window opens at logon.

    The pythonw.exe beside python.exe first (a venv has one); else the base interpreter's: python.exe is often a launcher
    (uv's or pyenv's shim, the py launcher) with no pythonw.exe beside it, and the service would open a window.
    """
    if platform == "win32" and Path(executable).name.lower() == "python.exe":
        candidates = [Path(executable).with_name("pythonw.exe")]
        if base_prefix:
            candidates.append(Path(base_prefix) / "pythonw.exe")
        for windowless in candidates:
            if windowless.is_file():
                return str(windowless)
    return executable


# Windows starts what this key lists at the person's logon: per user, and no administrator needed (a Task Scheduler
# logon trigger needs one: "Access is denied" for everyone else).
RUN_KEY = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run"


def spawn_service(argv: list[str], cwd: Path) -> None:
    """Starts the installed service now, so it need not wait for the next logon. Under pythonw no console exists; under
    python.exe CREATE_NO_WINDOW gives it a hidden one. It outlives this process either way."""
    kwargs: dict = {"cwd": str(cwd), "stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL,
                    "close_fds": True}
    if sys.platform == "win32":
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
    else:
        kwargs["start_new_session"] = True
    subprocess.Popen(argv, **kwargs)


def systemd_quote(value: str) -> str:
    """One ExecStart argument, quoted for systemd: spaces, quotes, backslashes, `%` and `$` survive."""
    inner = value.replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%").replace("$", "$$")
    return f'"{inner}"'


def install_plan(platform: str, home: Path, python: str, launcher: Path) -> dict:
    """The files and commands that register the service: generated here, run only by `install` (never by tests)."""
    if platform == "win32":
        action = f'"{python}" "{launcher}" run --service'
        return {"kind": "run-key", "files": {},
                "install": [["reg", "add", RUN_KEY, "/v", SERVICE_NAME, "/t", "REG_SZ", "/d", action, "/f"]],
                "start": [python, str(launcher), "run", "--service"],
                # The Task Scheduler entry of an earlier install goes too, where one exists; neither step's failure matters.
                "uninstall": [["reg", "delete", RUN_KEY, "/v", SERVICE_NAME, "/f"],
                              ["schtasks", "/Delete", "/TN", SERVICE_NAME, "/F"]]}
    if platform == "darwin":
        plist = home / "Library" / "LaunchAgents" / f"{LAUNCHD_LABEL}.plist"
        body = ('<?xml version="1.0" encoding="UTF-8"?>\n'
                '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
                '<plist version="1.0">\n<dict>\n'
                f'  <key>Label</key><string>{LAUNCHD_LABEL}</string>\n'
                f'  <key>ProgramArguments</key><array><string>{xml_escape(python)}</string><string>{xml_escape(str(launcher))}</string>'
                '<string>run</string><string>--service</string></array>\n'
                '  <key>RunAtLoad</key><true/>\n  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>\n'
                f'  <key>StandardErrorPath</key><string>{xml_escape(str(home / ".neuroflow" / "glia" / "service.log"))}</string>\n'
                '</dict>\n</plist>\n')
        return {"kind": "launchd", "files": {str(plist): body},
                "install": [["launchctl", "load", "-w", str(plist)]],
                "uninstall": [["launchctl", "unload", "-w", str(plist)]], "remove": [str(plist)]}
    unit = home / ".config" / "systemd" / "user" / f"{SERVICE_NAME}.service"
    body = ("[Unit]\nDescription=neuroflow glia: watches glia projects and runs their approved rules\n\n"
            f"[Service]\nExecStart={systemd_quote(python)} {systemd_quote(str(launcher))} run --service\nRestart=on-failure\nRestartSec=60\n\n"
            "[Install]\nWantedBy=default.target\n")
    return {"kind": "systemd", "files": {str(unit): body},
            "install": [["systemctl", "--user", "daemon-reload"], ["systemctl", "--user", "enable", "--now", f"{SERVICE_NAME}.service"]],
            "uninstall": [["systemctl", "--user", "disable", "--now", f"{SERVICE_NAME}.service"]], "remove": [str(unit)]}


# ── command line ────────────────────────────────────────────────────────────────────────────────

def utf8_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except (ValueError, OSError):
                pass


def emit(args, data, lines: list[str]) -> None:
    if args.json:
        print(json.dumps(data, indent=1, ensure_ascii=False))
    else:
        for line in lines:
            print(line)


def project_of(args, ctx: Ctx) -> Path | None:
    return find_root(Path(args.project) if args.project else Path.cwd(), ctx.home)


def cmd_validate(args, ctx: Ctx) -> int:
    root = project_of(args, ctx)
    if root is None:
        print("no neuroflow project here (.neuroflow/project_config.md not found)", file=sys.stderr)
        return 2
    data, error = load_rules(root)
    errors = [error] if data is None else validate(data)
    emit(args, {"project": str(root), "errors": errors}, [f"✖ {e}" for e in errors] or ["✔ rules.json is valid"])
    return 1 if errors else 0


def cmd_scan(args, ctx: Ctx) -> int:
    root = project_of(args, ctx)
    if root is None:
        print("no neuroflow project here", file=sys.stderr)
        return 2
    data, error = load_rules(root)
    if data is None or validate(data):
        emit(args, {"errors": [error] if data is None else validate(data)}, ["rules.json has errors — glia.py validate names them"])
        return 1
    user = user_yaml(ctx)
    approved = read_json(gl(root) / "local" / "approved.json", {})
    state = load_state(root)
    out, lines = [], []
    for rule in data["rules"]:
        rstate, detail = rule_state(ctx, root, data, rule, user, approved, state)
        ready, waiting = due_units(ctx, root, rule, state)
        out.append({"rule": rule["id"], "state": rstate, "detail": detail, "would_run": [u.key for u in ready] if rstate == "active" else [],
                    "ready": [u.key for u in ready], "settling": [{"unit": u.key, "settles": iso(u.wait_until)} for u in waiting]})
        lines.append(f"{rule['id']}: {rstate}{' — ' + detail if detail else ''}; {len(ready)} ready, {len(waiting)} settling")
        lines += [f"  {'→ would run' if rstate == 'active' else '· ready'} {u.key}" for u in ready[:10]]
    emit(args, {"project": str(root), "rules": out}, lines)
    return 0


def cmd_run(args, ctx: Ctx) -> int:
    hide_child_windows()  # the service starts at logon without a console: its children open no window
    if args.unit or args.rule:
        root = project_of(args, ctx)
        if root is None or not args.rule:
            print("a test run needs --rule and a project", file=sys.stderr)
            return 2
        if not loop_alive(ctx):
            recover(ctx, root)
        results = tick_project(ctx, root, user_yaml(ctx), args.rule, args.unit or "")
        emit(args, {"runs": results}, [f"{r.get('status')}: {r.get('rule', args.rule)} {r.get('unit', '')} {r.get('error', r.get('reason', ''))}".rstrip() for r in results]
             or ["nothing ran: the rule is not active here or the unit was not found — glia.py status says why"])
        return 0 if results and all(r.get("status") in ("done", "recovered") for r in results) else 1
    if loop_alive(ctx):
        if not args.once:
            print("another glia loop is running on this machine", file=sys.stderr)
            return 0
    else:
        for root in projects(ctx):
            if (root / ".neuroflow").is_dir():
                recover(ctx, root)
    while True:
        if args.service and not (ctx.gdir / "service.json").is_file():
            return 0  # uninstalled: the service ends (exit 0, so systemd and launchd do not restart it)
        results = tick(ctx, args.interval, background=not args.once)
        if args.once:
            emit(args, {"runs": results}, [f"{r.get('status')}: {r.get('rule')} {r.get('unit', '')}" for r in results] or ["nothing to run"])
            return 0
        slept = 0.0
        while slept < args.interval and not (args.service and not (ctx.gdir / "service.json").is_file()):
            step = min(SERVICE_POLL, args.interval - slept)
            ctx.sleep(step)
            slept += step
            if has_agents(ctx) and slept < args.interval:  # a glia pulls every 30 s and beats every 60 s
                agents_step(ctx, user_yaml(ctx), True)


def cmd_status(args, ctx: Ctx) -> int:
    root = project_of(args, ctx)
    if root is None:
        print("no neuroflow project here", file=sys.stderr)
        return 2
    if not (gl(root) / "rules.json").is_file():
        # Not a glia project: report it, and leave no status.json behind for the mod to draw a card from.
        emit(args, {"project": str(root), "rule_errors": ["no .neuroflow/glia/rules.json"], "attention": ["glia is not set up in this project — /neuroflow:glia --add"]},
             ["glia is not set up in this project — /neuroflow:glia --add"])
        return 1
    status = write_status(ctx, root)
    needs = attention(status)
    lines = [f"glia on {status['host'] or 'this machine (no glia_host)'}: {'on' if status['machine_on'] else 'off'}, "
             f"service {'running' if status['service']['running'] else 'installed, not running' if status['service']['installed'] else 'not installed'}"]
    if status["running"]:
        lines.append(f"running: {status['running']['rule']} on {status['running']['unit']} since {status['running']['since']}")
    lines.append(f"queue: {status['queued']} ready, {status['settling']} settling")
    lines += [f"rule {r['id']}: {r['state']}{' — ' + r['detail'] if r['detail'] else ''}" for r in status["rules"]]
    lines += [f"limit {lim['metric']} {lim['used'] if lim['used'] is not None else '-'}/{lim['max']:g} per {lim['per']} ({lim['scope']}, {lim['on_hit']})" for lim in status["limits"]]
    if args.since_seen:
        s = status["since_seen"]
        recovered = f" ({s['recovered']} recovered by Claude after the script failed)" if s.get("recovered") else ""
        lines.append(f"since {status['seen_at'] or 'the start'}: {s['done']} done{recovered}, {s['failed']} failed, ${s['usd']:.2f}")
        write_json(local(root) / "seen.json", {"seen_ts": ctx.now(), "seen_at": iso(ctx.now())})
    lines += [f"⚠ {n}" for n in needs]
    emit(args, {**status, "attention": needs}, lines)
    return 1 if needs else 0


def cmd_approve(args, ctx: Ctx) -> int:
    root = project_of(args, ctx)
    if root is None or not (args.rule or args.all):
        print("approve needs a project and --rule ID or --all", file=sys.stderr)
        return 2
    data, error = load_rules(root)
    if data is None:
        print(error, file=sys.stderr)
        return 2
    errors = validate(data)
    if errors:
        emit(args, {"errors": errors}, [f"✖ {e}" for e in errors] + ["nothing approved: fix rules.json first"])
        return 1
    approved = read_json(gl(root) / "local" / "approved.json", {})
    approved.setdefault("rules", {})
    approved.setdefault("at", {})
    names = [r["id"] for r in data["rules"] if args.all or r["id"] == args.rule]
    if not names:
        print(f"no rule {args.rule} in rules.json", file=sys.stderr)
        return 2
    for rule in data["rules"]:
        if rule["id"] in names:
            approved["rules"][rule["id"]] = rule_hash(rule, data.get("limits") or [])
            approved["at"][rule["id"]] = iso(ctx.now())
    write_json(local(root) / "approved.json", approved)
    register_project(ctx, root)
    write_status(ctx, root)
    emit(args, {"approved": names}, [f"✔ approved on this machine: {', '.join(names)}"])
    return 0


def cmd_pause_resume(args, ctx: Ctx) -> int:
    if args.machine:
        m = machine_state(ctx)
        if args.cmd == "pause":
            m["paused"] = "paused by the person"
        else:
            m.pop("paused", None)
            m.pop("usage_wait_until", None)
            try:
                (ctx.gdir / "STOP").unlink()
            except OSError:
                pass
            if has_agents(ctx):
                agents_module().resume_all(ctx)  # each glia's own limit pause and wait end too
        save_machine(ctx, m)
        emit(args, {"machine": args.cmd}, [f"✔ glia {args.cmd}d on this machine"])
        return 0
    root = project_of(args, ctx)
    if root is None:
        print("no neuroflow project here", file=sys.stderr)
        return 2
    state = load_state(root)
    key = args.rule or "project"
    if args.cmd == "pause":
        state["paused"][key] = "paused by the person"
    else:
        state["paused"].pop(key, None)
        if args.rule:
            state.get("waits", {}).pop(args.rule, None)
        else:
            state.pop("waits", None)
        if args.retry_failed:
            for rid, units in state["units"].items():
                if args.rule in (None, rid):
                    for unit in [u for u, rec in units.items() if rec.get("status") in ("failed", "limit")]:
                        del units[unit]
        if not args.rule:
            try:
                (gl(root) / "local" / "STOP").unlink()
            except OSError:
                pass
    save_state(root, state)
    write_status(ctx, root)
    emit(args, {"paused" if args.cmd == "pause" else "resumed": key}, [f"✔ {key} {args.cmd}d"])
    return 0


def cmd_stop(args, ctx: Ctx) -> int:
    root = project_of(args, ctx) if args.project else None
    target = (local(root) if root else ctx.gdir) / "STOP"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(f"stopped {iso(ctx.now())}\n", encoding="utf-8")
    emit(args, {"stop": str(target)}, [f"✔ glia stopped {'in this project' if root else 'on this machine'}: the running job ends within seconds, "
                                        "no new one starts — glia.py resume" + (" --machine" if not root else "") + " undoes it"])
    return 0


def cmd_install(args, ctx: Ctx) -> int:
    if args.cmd == "uninstall" and args.project:
        root = project_of(args, ctx)
        if root is None:
            return 2
        unregister_project(ctx, root)
        emit(args, {"unregistered": str(root)}, ["✔ this project is no longer watched on this machine"])
        return 0
    launcher = ctx.gdir / "launcher.py"
    plan = install_plan(ctx.platform, ctx.home, service_python(ctx.platform, sys.executable, sys.base_prefix), launcher)
    steps = plan["install" if args.cmd == "install" else "uninstall"]
    if args.dry_run:
        emit(args, plan, [" ".join(step) for step in steps] + [f"write {path}" for path in plan["files"]])
        return 0
    failed = []
    if args.cmd == "install":
        ctx.gdir.mkdir(parents=True, exist_ok=True)
        launcher.write_text(launcher_text(), encoding="utf-8", newline="\n")
        write_json(ctx.gdir / "launcher.json", {"plugin_root": str(Path(__file__).resolve().parents[3]), "written": iso(ctx.now())})
        for path, body in plan["files"].items():
            Path(path).parent.mkdir(parents=True, exist_ok=True)
            Path(path).write_text(body, encoding="utf-8", newline="\n")
    for step in steps:
        result = ctx.run(step, ctx.home, 120, ctx.environ(), None, None)
        if result.code != 0 and args.cmd == "install":
            failed.append(f"{' '.join(step[:3])}: {(result.stderr or result.stdout).strip()[-200:]}")
    if args.cmd == "install" and not failed:
        write_json(ctx.gdir / "service.json", {"kind": plan["kind"], "installed_at": iso(ctx.now())})
        if plan.get("start") and not loop_alive(ctx):
            try:
                (ctx.spawn or spawn_service)(plan["start"], ctx.home)
            except OSError as exc:
                failed.append(f"start: {exc}")
    if args.cmd == "uninstall":
        for path in plan.get("remove", []):
            try:
                Path(path).unlink()
            except OSError:
                pass
        for name in ("service.json", "launcher.py", "launcher.json", "heartbeat.json"):
            try:
                (ctx.gdir / name).unlink()
            except OSError:
                pass
    emit(args, {"kind": plan["kind"], "failed": failed},
         [f"✖ {f}" for f in failed] or [f"✔ glia {args.cmd}ed ({plan['kind']})"])
    return 1 if failed else 0


def cmd_logs(args, ctx: Ctx) -> int:
    root = project_of(args, ctx)
    if root is None:
        print("no neuroflow project here", file=sys.stderr)
        return 2
    if args.job:
        log = gl(root) / "local" / "logs" / f"{args.job}.log"
        if not re.fullmatch(r"[\w.-]+", args.job) or not log.is_file():
            print(f"no log for job {args.job}", file=sys.stderr)
            return 2
        text = log.read_text(encoding="utf-8", errors="replace")
        emit(args, {"job": args.job, "log": text[-20000:]}, [text[-20000:]])
        return 0
    runs = read_jsonl(gl(root) / "local" / "runs.jsonl")[-20:]
    emit(args, {"runs": runs}, [f"{r.get('at')} {r.get('status'):<11} {r.get('rule')} {r.get('unit', '')} {r.get('job', '')}"
                                f"{' — ' + r['error'] if r.get('error') else ''}" for r in runs] or ["no runs yet"])
    return 0


def main(argv: list[str] | None = None, ctx: Ctx | None = None) -> int:
    utf8_stdio()
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="cmd", required=True)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--project", help="project root (default: the project above the working folder)")
    common.add_argument("--json", action="store_true", help="print JSON")
    common.add_argument("--home", help=argparse.SUPPRESS)  # tests and the launcher: stands in for the home folder
    sub.add_parser("validate", parents=[common], help="check .neuroflow/glia/rules.json")
    p = sub.add_parser("scan", parents=[common], help="what each rule sees and would run (changes nothing)")
    p.add_argument("--dry-run", action="store_true", default=True, help="the only mode: scan never runs anything")
    p = sub.add_parser("run", parents=[common], help="the service loop (or one pass, or one test run)")
    p.add_argument("--once", action="store_true", help="one pass over every registered project, then exit")
    p.add_argument("--interval", type=float, default=DEFAULT_INTERVAL, help="seconds between passes")
    p.add_argument("--rule", help="a test run: this rule only")
    p.add_argument("--unit", help="a test run: this file or folder (project-relative), settled or not")
    p.add_argument("--service", action="store_true", help=argparse.SUPPRESS)  # the installed service: ends once uninstalled
    p = sub.add_parser("status", parents=[common], help="write and print .neuroflow/glia/local/status.json")
    p.add_argument("--since-seen", action="store_true", help="report runs since you last looked, then mark them seen")
    p = sub.add_parser("approve", parents=[common], help="approve rules on this machine (their sha256)")
    p.add_argument("--rule")
    p.add_argument("--all", action="store_true")
    for name in ("pause", "resume"):
        p = sub.add_parser(name, parents=[common], help=f"{name} a rule, the project, or the machine")
        p.add_argument("--rule")
        p.add_argument("--machine", action="store_true", help="the whole machine (resume also clears the machine STOP)")
        p.add_argument("--retry-failed", action="store_true", help="resume: run failed units again")
    sub.add_parser("stop", parents=[common], help="the kill switch: a STOP file (the machine's, or the project's with --project)")
    for name in ("install", "uninstall"):
        p = sub.add_parser(name, parents=[common], help=f"{name} the per-user service (uninstall --project: stop watching one project)")
        p.add_argument("--dry-run", action="store_true", help="print the commands and files, run nothing")
    p = sub.add_parser("logs", parents=[common], help="recent runs, or one job's log")
    p.add_argument("job", nargs="?")
    p = sub.add_parser("agent", help="always-on agents, each with its own repository: new, deploy, undeploy, list, send, status, tick")
    agents_module().add_parser(p, common)
    try:
        args = parser.parse_args(argv)
    except SystemExit as exc:
        return 0 if exc.code == 0 else 2
    if ctx is None:
        try:
            home = Path(args.home) if args.home else Path.home()
        except RuntimeError:
            print("no home folder", file=sys.stderr)
            return 2
        ctx = Ctx(home=home)
    handlers = {"validate": cmd_validate, "scan": cmd_scan, "run": cmd_run, "status": cmd_status, "approve": cmd_approve,
                "pause": cmd_pause_resume, "resume": cmd_pause_resume, "stop": cmd_stop, "install": cmd_install,
                "uninstall": cmd_install, "logs": cmd_logs, "agent": lambda a, c: agents_module().dispatch(a, c)}
    try:
        return handlers[args.cmd](args, ctx)
    except OSError as exc:
        print(f"glia: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
