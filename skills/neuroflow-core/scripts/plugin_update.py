#!/usr/bin/env python3
"""neuroflow plugin_update — is a newer neuroflow published, and install it through Claude Code's own CLI.

The one executable home of the update notice (neuroflow-core → Command lifecycle, step 3), of
`/neuroflow:migrate --update` (Step 0) and of the neuroflow mod's update key on the band.

Modes (one at a time):
    (none)            the check: the running version (the plugin's .claude-plugin/plugin.json) against the version
                      published on GitHub (the same file in the repository plugin.json names, at its default branch)
    --apply           install the newest version: `claude plugin update neuroflow@neuroflow --json`, never with -y;
                      a marketplace-declared command that needs a person's yes is left to them (/plugin)
    --set KEY=VALUE   record auto_migrate or update_check (on | off) in ~/.neuroflow/user.yaml, merged: every other
                      line of the file stays as it is

The check is a read: one GET of the public plugin.json (User-Agent `neuroflow-update-check`, no cookies, no query
string, nothing about the person or the project), at most 64 KB, 4 s by default. It does not ask at all when
`update_check` is off in ~/.neuroflow/user.yaml, when Claude Code's DISABLE_UPDATES, DISABLE_AUTOUPDATER or
CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC is set, or when the running plugin is a development copy (a git checkout).

Check states (--json: state, running, published, line, why):
    newer        a newer version is published: `line` is the notice, word for word          exit 1
    current      the running version is the published one, or newer                         exit 0
    off          the check is switched off (`why` says by what)                             exit 0
    development  a development copy: git updates it, not Claude Code                        exit 0
    unknown      it could not check: offline, timeout, HTTP error, an unreadable answer,     exit 2
                 no GitHub repository in plugin.json

--apply (--json: outcome, running, installed, reload_needed, plugin, why):
    updated | up_to_date   exit 0; reload_needed is true when the installed version is newer than the running one
                           (also after Claude Code's own auto-update installed it: up_to_date then)
    failed                 exit 2; `why` says what the person can do. Also when Claude Code skipped the update, and
                           when it reports up_to_date but could not refresh the marketplace (it may not know the newest)
When no installed plugin has the id neuroflow@neuroflow, it asks `claude plugin list --json` once and retries once with
neuroflow's installed id (`plugin` then names it). The default timeout is 300 s, in all (the retry included); a run
past it is stopped together with every process it started.

Exit codes: 0 as above, 1 a newer version is published (the check), 2 usage or runtime error, or it could not check
or update. Versions compare number by number (0.2.10 is newer than 0.2.9). Standard library only.
"""

from __future__ import annotations

import argparse
import contextlib
import http.client
import importlib.util
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

PLUGIN = Path(__file__).resolve().parents[3]


def _load_news():
    """news.py is the one home of the version helpers and of the user.yaml reader and merge-writer."""
    spec = importlib.util.spec_from_file_location("nf_news_for_update", Path(__file__).resolve().with_name("news.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


news = _load_news()

PLUGIN_ID = "neuroflow@neuroflow"
USER_AGENT = "neuroflow-update-check"
MAX_BYTES = 64 * 1024
CHECK_TIMEOUT = 4.0
APPLY_TIMEOUT = 300.0
MAX_TIMEOUT = 3600.0
#: The least time left (seconds) for the retry with the installed plugin's id (a `plugin list` and a second update).
RETRY_FLOOR = 5.0
#: run_cli's exit code when the command did not finish in time (as coreutils' timeout).
TIMED_OUT = 124
#: run_cli's exit code when the command could not start.
NOT_STARTED = 127

SETTABLE = {"auto_migrate": ("on", "off"), "update_check": ("on", "off")}
OFF_VALUES = ("off", "no", "false")
TRUTHY = ("1", "true", "yes", "on")
#: Claude Code's switches that also switch the check off, the strictest first (the first one set is named in `why`).
ENV_SWITCHES = ("DISABLE_UPDATES", "DISABLE_AUTOUPDATER", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC")

REPOSITORY_RE = re.compile(r"^https://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?/?$")
RAW_URL = "https://raw.githubusercontent.com/{owner}/{repo}/HEAD/.claude-plugin/plugin.json"
PUBLISHED_RE = re.compile(r"^\d+(\.\d+){1,3}$")
#: An id `claude plugin list --json` may give for neuroflow (the retry passes it to the CLI, so nothing else goes).
INSTALLED_ID_RE = re.compile(r"^neuroflow(?:@[A-Za-z0-9_.-]+)?$")
#: Claude Code's failure codes for an id no installed plugin has.
NOT_INSTALLED_CODES = frozenset({"not_installed", "not_found", "not_cached", "installed_from_other_marketplace"})
NOT_INSTALLED_RE = re.compile(r"not\s+(?:installed|found)|isn't\s+installed|no\s+such\s+plugin|unknown\s+plugin", re.I)
#: Claude Code's failure codes for a marketplace-declared command that waits for a person's yes.
APPROVAL_CODES = frozenset({"command_source_refused", "command_source_declined", "entry_helper_unconfirmed",
                            "entry_helper_declined"})

DEVELOPMENT_WHY = "a development copy (a git checkout): update it with git pull"
NO_CLAUDE_WHY = "the claude command is not on PATH — open /plugin → Installed → neuroflow → Update now"
APPROVE_WHY = "the marketplace asks you to approve a command — open /plugin → Installed → neuroflow → Update now"


class FetchError(Exception):
    """The published plugin.json could not be read; the message is short and human."""


# ── the two outside calls (tests replace them) ──────────────────────────────────────────────────

def fetch_text(url: str, timeout: float) -> str:
    """GET `url` as text, at most 64 KB. Raises FetchError with a short, human reason.

    The only place that touches the network: headers User-Agent and Accept, nothing else (urllib sends no cookies).
    """
    parts = urllib.parse.urlsplit(url)
    host = parts.hostname or "the server"
    if parts.scheme not in ("https", "http") or not parts.hostname:
        raise FetchError("not a web address to ask")
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310 - http(s) only, checked above
            body = response.read(MAX_BYTES + 1)
    except urllib.error.HTTPError as exc:
        with contextlib.suppress(Exception):
            exc.close()
        raise FetchError(f"{host} answered HTTP {exc.code}") from None
    except urllib.error.URLError as exc:
        if isinstance(exc.reason, TimeoutError):
            raise FetchError(f"{host} did not answer within {timeout:g} s") from None
        raise FetchError(f"could not reach {host} — offline, or the network blocks it") from None
    except TimeoutError:
        raise FetchError(f"{host} did not answer within {timeout:g} s") from None
    except (OSError, http.client.HTTPException, ValueError):
        raise FetchError(f"the connection to {host} broke off") from None
    if len(body) > MAX_BYTES:
        raise FetchError(f"{host} sent more than 64 KB")
    try:
        return body.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise FetchError(f"{host} did not send text") from None


def run_cli(argv: list[str], timeout: float) -> tuple[int, str, str]:
    """Run Claude Code's CLI without a terminal (stdin closed): (exit code, stdout, stderr).

    The only place that runs a command. Its output goes to temporary files, not pipes, so a process it starts that
    keeps the handles open (an npm claude.cmd is cmd.exe running node.exe) cannot hold up the wait. A run past `timeout`
    is stopped with every process it started and reported as exit 124, with the stdout it wrote until then.
    """
    windows = sys.platform == "win32"
    with contextlib.ExitStack() as files:
        try:
            out = files.enter_context(tempfile.TemporaryFile())
            err = files.enter_context(tempfile.TemporaryFile())
            proc = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=out, stderr=err,
                                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0) if windows else 0,
                                    start_new_session=not windows)
        except OSError as exc:
            return NOT_STARTED, "", f"could not start the claude command: {exc.strerror or exc}"
        timed_out = False
        try:
            proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            kill_tree(proc)
        except BaseException:  # Ctrl-C: the run stops with the script, so it does not go on unseen
            kill_tree(proc)
            raise
        stdout, stderr = _read_back(out), _read_back(err)
    if timed_out:
        return TIMED_OUT, stdout, f"{' '.join(['claude', *argv[1:3]])} did not finish within {timeout:g} s"
    return proc.returncode, stdout, stderr


def kill_tree(proc: subprocess.Popen) -> None:
    """Stop a run and every process it started, then wait for it a bounded time (at most 20 s in all).

    Windows: taskkill /T /F (cmd.exe and the node.exe under it). Elsewhere the run leads its own session (run_cli
    starts it so), and the whole process group is killed.
    """
    try:
        if sys.platform == "win32":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], stdin=subprocess.DEVNULL,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        else:
            os.killpg(proc.pid, signal.SIGKILL)
    except (OSError, subprocess.SubprocessError):
        with contextlib.suppress(OSError):
            proc.kill()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        with contextlib.suppress(OSError):
            proc.kill()
        with contextlib.suppress(subprocess.TimeoutExpired):
            proc.wait(timeout=5)


def _read_back(handle) -> str:
    """A temporary output file as text (UTF-8; a byte that is not becomes U+FFFD)."""
    try:
        handle.seek(0)
        return handle.read().decode("utf-8", errors="replace")
    except OSError:
        return ""


# ── the running plugin ──────────────────────────────────────────────────────────────────────────

def read_manifest(root: Path) -> dict:
    try:
        data = json.loads((root / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def running_of(manifest: dict) -> str | None:
    return version_text(manifest.get("version"))


def version_text(value) -> str | None:
    """A version as text, or None (a missing, empty or non-scalar value)."""
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        return None
    return str(value).strip() or None


def is_development(root: Path) -> bool:
    """A git checkout (`.git` is a folder, or a file in a worktree): git updates it, not Claude Code."""
    return (root / ".git").exists()


def published_url(manifest: dict) -> str | None:
    """The raw plugin.json at the default branch of the GitHub repository plugin.json names, or None."""
    repository = manifest.get("repository")
    if isinstance(repository, dict):
        repository = repository.get("url")
    if not isinstance(repository, str):
        return None
    match = REPOSITORY_RE.match(repository.strip())
    if not match:
        return None
    return RAW_URL.format(owner=match.group(1), repo=match.group(2))


# ── the check ───────────────────────────────────────────────────────────────────────────────────

def switched_off(user: dict[str, str], environ) -> str | None:
    """Why the check is off, or None: the person's update_check, then Claude Code's switches."""
    if user.get("update_check", "").strip().lower() in OFF_VALUES:
        return "update_check is off in ~/.neuroflow/user.yaml"
    for name in ENV_SWITCHES:
        if str(environ.get(name, "")).strip().lower() in TRUTHY:
            return f"{name} is set"
    return None


def notice_line(published: str, running: str) -> str:
    return f"neuroflow {published} is out; you run {running} — /neuroflow:migrate --update installs it, then reload and migrate."


def check(root: Path, home: Path | None, url: str | None, timeout: float, environ=None) -> tuple[dict, int]:
    environ = os.environ if environ is None else environ
    manifest = read_manifest(root)
    result = {"state": "unknown", "running": running_of(manifest), "published": None, "line": None, "why": None}
    why = switched_off(news.read_user(home) if home is not None else {}, environ)
    if why:
        result.update(state="off", why=why)
        return result, 0
    if is_development(root):
        result.update(state="development", why=DEVELOPMENT_WHY)
        return result, 0
    running = result["running"]
    if running is None:
        result["why"] = "the running plugin.json names no version"
        return result, 2
    url = url or published_url(manifest)
    if not url:
        result["why"] = "plugin.json names no GitHub repository to ask"
        return result, 2
    try:
        text = fetch_text(url, timeout)
    except FetchError as exc:
        result["why"] = str(exc) or "the published version could not be read"
        return result, 2
    except (OSError, ValueError, http.client.HTTPException):
        result["why"] = "the published version could not be read"
        return result, 2
    try:
        data = json.loads(text)
    except (TypeError, ValueError):
        result["why"] = "the published plugin.json is not JSON"
        return result, 2
    published = data.get("version") if isinstance(data, dict) else None
    published = published.strip() if isinstance(published, str) else None
    if not published or not PUBLISHED_RE.fullmatch(published):
        result["why"] = "the published plugin.json names no usable version"
        return result, 2
    result["published"] = published
    if news.compare(published, running) > 0:
        result.update(state="newer", line=notice_line(published, running))
        return result, 1
    result["state"] = "current"
    return result, 0


def check_text(result: dict) -> str:
    state, running, published = result["state"], result["running"], result["published"]
    if state == "newer":
        return result["line"]
    if state == "current":
        if published and news.compare(running, published) > 0:
            return f"neuroflow {running} is newer than the published {published}."
        return f"neuroflow {running} is the newest published version."
    if state in ("off", "development"):
        return f"No update check — {result['why']}."
    return f"Could not check for a newer neuroflow: {result['why']}."


# ── --apply ─────────────────────────────────────────────────────────────────────────────────────

def one_line(text: str, limit: int = 300) -> str:
    line = " ".join(str(text).split())
    return line if len(line) <= limit else line[: limit - 1].rstrip() + "…"


def last_json_object(text: str) -> dict | None:
    """The last stdout line that is a JSON object (Claude Code's --json result line comes last)."""
    for line in reversed(text.splitlines()):
        line = line.strip()
        if not line:
            continue
        try:
            data = json.loads(line)
        except ValueError:
            continue
        if isinstance(data, dict):
            return data
    return None


def interpret(code: int, out: str, err: str) -> dict:
    """One `claude plugin update --json` run → {status: updated | up_to_date | failed, installed, why, retry, refresh}.

    `retry` marks a failure because no installed plugin has that id; `refresh` why the marketplace was not refreshed.
    """
    data = last_json_object(out)
    found = {"status": "failed", "installed": None, "why": None, "retry": False, "refresh": None}
    last_err = next((line.strip() for line in reversed(err.splitlines()) if line.strip()), "")
    if data is not None:
        failure = data.get("failureCode") if isinstance(data.get("failureCode"), str) else None
        if data.get("shownCommand") or failure in APPROVAL_CODES:
            found["why"] = APPROVE_WHY
            return found
        message = one_line(data.get("message") or "") if isinstance(data.get("message"), str) else ""
        if data.get("outcome") == "ok":
            kind = data.get("updateOutcome")
            new, old = version_text(data.get("newVersion")), version_text(data.get("oldVersion"))
            if data.get("refreshRefusedByPolicy"):
                found["refresh"] = "your organization's policy keeps Claude Code from refreshing the neuroflow marketplace"
            elif data.get("refreshFailed"):
                found["refresh"] = "Claude Code could not refresh the neuroflow marketplace (offline?), so it could not see a newer version"
            if kind == "updated":
                found.update(status="updated", installed=new)
                return found
            if kind == "up_to_date":
                found.update(status="up_to_date", installed=new or old)
                return found
            if kind == "skipped":
                found["why"] = message or f"Claude Code skipped the update ({data.get('skipReason') or 'no reason given'})"
                return found
            found["why"] = f"Claude Code answered with an outcome this script does not know: {one_line(str(kind), 60)}"
            return found
        if message:
            found["why"] = message
        elif failure:
            found["why"] = f"Claude Code could not update it ({one_line(failure, 60)})"
        else:
            found["why"] = one_line(last_err) if last_err else f"claude plugin update exited with {code}"
        found["retry"] = failure in NOT_INSTALLED_CODES or bool(NOT_INSTALLED_RE.search(message))
        return found
    if code == 0:
        found["why"] = "Claude Code's answer could not be read" + (f": {one_line(out, 120)}" if out.strip() else "")
        return found
    found["why"] = one_line(last_err) if last_err else f"claude plugin update exited with {code}"
    found["retry"] = code not in (TIMED_OUT, NOT_STARTED) and bool(NOT_INSTALLED_RE.search(err + "\n" + out))
    return found


def _same_path(a: str, b: Path) -> bool:
    try:
        return os.path.normcase(str(Path(a).resolve())) == os.path.normcase(str(b.resolve()))
    except (OSError, ValueError, RuntimeError):
        return False


def installed_ids(text: str, root: Path) -> list[str]:
    """neuroflow's ids in `claude plugin list --json`, the copy that runs here first, then the enabled ones."""
    try:
        data = json.loads(text)
    except ValueError:
        data = last_json_object(text)
    if isinstance(data, dict):
        data = next((data[key] for key in ("plugins", "installed") if isinstance(data.get(key), list)), [])
    if not isinstance(data, list):
        return []
    ranked: list[tuple[int, int, int, str]] = []
    for index, entry in enumerate(data):
        if not isinstance(entry, dict):
            continue
        pid = entry.get("id")
        if not isinstance(pid, str) or not pid:
            name, market = entry.get("name"), entry.get("marketplace")
            pid = f"{name}@{market}" if isinstance(name, str) and isinstance(market, str) and market else name
        if not isinstance(pid, str) or not INSTALLED_ID_RE.match(pid):
            continue
        here = isinstance(entry.get("installPath"), str) and _same_path(entry["installPath"], root)
        ranked.append((0 if here else 1, 0 if entry.get("enabled", True) is not False else 1, index, pid))
    ids: list[str] = []
    for *_, pid in sorted(ranked):
        if pid not in ids:
            ids.append(pid)
    return ids


def apply(root: Path, timeout: float) -> tuple[dict, int]:
    running = running_of(read_manifest(root))
    result = {"outcome": "failed", "running": running, "installed": None, "reload_needed": False,
              "plugin": PLUGIN_ID, "why": None}
    if is_development(root):
        result["why"] = DEVELOPMENT_WHY
        return result, 2
    claude = shutil.which("claude")
    if not claude:
        result["why"] = NO_CLAUDE_WHY
        return result, 2
    deadline = time.monotonic() + timeout
    found = interpret(*run_cli([claude, "plugin", "update", PLUGIN_ID, "--json"], timeout))
    if found["status"] == "failed" and found["retry"] and deadline - time.monotonic() >= RETRY_FLOOR:
        code, out, _ = run_cli([claude, "plugin", "list", "--json"], max(1.0, min(60.0, deadline - time.monotonic())))
        other = next((pid for pid in installed_ids(out, root) if pid != PLUGIN_ID), None) if code == 0 else None
        left = deadline - time.monotonic()
        if other and left >= 1.0:
            result["plugin"] = other
            found = interpret(*run_cli([claude, "plugin", "update", other, "--json"], left))
    installed = found["installed"]
    reload_needed = False
    if found["status"] != "failed":
        if installed and running and news.is_version(installed) and news.is_version(running):
            reload_needed = news.compare(installed, running) > 0
        else:
            reload_needed = found["status"] == "updated" and installed != running
    if found["status"] == "up_to_date" and found["refresh"] and not reload_needed:
        found.update(status="failed", why=found["refresh"])
    result.update(outcome=found["status"], installed=installed, reload_needed=reload_needed,
                  why=found["why"] if found["status"] == "failed" else found["refresh"])
    return result, 2 if found["status"] == "failed" else 0


def apply_text(result: dict) -> str:
    if result["outcome"] == "failed":
        return f"The update did not run: {result['why']}"
    if result["reload_needed"]:
        return (f"neuroflow {result['installed']} is installed. Type /reload-plugins (or restart Claude Code), then "
                "/neuroflow:migrate — the migration runs with the new version's rules.")
    if result["outcome"] == "updated":
        return f"neuroflow {result['installed'] or result['running']} is installed and already running."
    return f"neuroflow {result['running'] or result['installed']} is already the newest."


# ── --set ───────────────────────────────────────────────────────────────────────────────────────

def parse_setting(text: str) -> tuple[str, str]:
    """`auto_migrate=on` → ("auto_migrate", "on"); ValueError with a usage message otherwise."""
    key, sep, value = text.partition("=")
    key, value = key.strip(), value.strip().lower()
    if not sep:
        raise ValueError(f"--set needs KEY=VALUE, such as auto_migrate=on, not {text!r}")
    if key not in SETTABLE:
        raise ValueError(f"--set knows {' and '.join(SETTABLE)}, not {key!r}")
    if value not in SETTABLE[key]:
        raise ValueError(f"{key} is {' or '.join(SETTABLE[key])}, not {value!r}")
    return key, value


# ── the command line ────────────────────────────────────────────────────────────────────────────

def main(argv: list[str] | None = None) -> int:
    news.utf8_stdio()
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true", help="install the newest neuroflow through Claude Code's CLI")
    mode.add_argument("--set", metavar="KEY=VALUE", help="record auto_migrate or update_check (on | off) in ~/.neuroflow/user.yaml")
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    parser.add_argument("--timeout", type=float, metavar="S", help="seconds to wait (the check 4, --apply 300)")
    parser.add_argument("--home", help=argparse.SUPPRESS)  # tests only: stands in for the home directory
    parser.add_argument("--plugin-root", help=argparse.SUPPRESS)  # tests only: a plugin folder
    parser.add_argument("--url", help=argparse.SUPPRESS)  # tests only: where the published plugin.json is
    args = parser.parse_args(argv)
    if args.timeout is not None and not 0 < args.timeout <= MAX_TIMEOUT:
        parser.error(f"--timeout is seconds, more than 0 and at most {MAX_TIMEOUT:g}")
    setting = None
    if args.set is not None:
        try:
            setting = parse_setting(args.set)
        except ValueError as exc:
            parser.error(str(exc))

    root = Path(args.plugin_root).resolve() if args.plugin_root else PLUGIN
    try:
        home: Path | None = Path(args.home) if args.home else Path.home()
    except RuntimeError:
        home = None

    if setting is not None:
        key, value = setting
        if home is None:
            print("no home folder: cannot write ~/.neuroflow/user.yaml", file=sys.stderr)
            return 2
        try:
            changed = news.set_user_keys(home, {key: value})
        except OSError as exc:
            print(f"could not write {news.user_yaml_path(home)}: {exc.strerror or exc}", file=sys.stderr)
            return 2
        if args.json:
            print(json.dumps({"key": key, "value": value, "changed": changed}, indent=1, ensure_ascii=False))
        else:
            print(f"{key}: {value} {'is now' if changed else 'was already'} in ~/.neuroflow/user.yaml")
        return 0

    if args.apply:
        result, code = apply(root, args.timeout or APPLY_TIMEOUT)
        text = apply_text(result)
    else:
        result, code = check(root, home, args.url, args.timeout or CHECK_TIMEOUT)
        text = check_text(result)
    if args.json:
        print(json.dumps(result, indent=1, ensure_ascii=False))
    else:
        print(text, file=sys.stderr if code == 2 else sys.stdout)
    return code


if __name__ == "__main__":
    sys.exit(main())
