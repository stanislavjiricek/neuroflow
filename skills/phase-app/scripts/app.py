#!/usr/bin/env python3
"""app.py: the neuroflow app — a local cockpit in the browser beside Claude Code (commands/app.md).

    open     open the app for the current folder: starts a detached server when none runs (or the one running is
             another neuroflow version), then opens the browser at /auth?t=… for this folder's context. A stale
             state file (its process is gone) is cleared; a port in use moves the server to the next free one.
    serve    run the server in the foreground (what `open` starts in the background).
    stop     stop the running server.
    status   whether a server runs, its port, process and version, and how many windows are open.
    mark     record that a request the app sent to the live session was taken or dismissed: one line appended to
             requests.jsonl under its lock (the neuroflow mod and the prose use this; nothing rewrites a line).
             --if-pending writes only while the request is still pending (exit 1 otherwise): a session claims a
             request before it runs it, so two live sessions of one project never both run it.
    session-end  remove a live session's heartbeat (~/.neuroflow/app/sessions/{session}.json): the neuroflow mod
             writes it on every look at the bridge and runs this when the session ends.
    machine  this machine's side of the person's other machine, which runs it over ssh (app_area_machines.py):
             `probe` reads (projects with their git state, the agent's queue, the consent; never a folder path),
             `give` queues a task for the agent here and starts the worker, `act` accepts, asks for changes, rejects,
             cancels or retries one; give and act only with `agent_remote: on` in this machine's user.yaml.

The server listens on 127.0.0.1 only and stops on its own 2 hours after the last window closed. Its files are
machine-local (~/.neuroflow/app/: token, state.json, contexts.json, cache/, requests.jsonl, server.log).

Usage:
    python app.py open [--root DIR] [--screen] [--no-browser] [--port N] [--json]
    python app.py serve [--root DIR] [--screen] [--port N] [--idle-hours H] [--offline] [--no-sync]
    python app.py stop [--json]
    python app.py status [--json]
    python app.py mark --id r-… --status taken|dismissed [--by mod] [--if-pending] [--json]
    python app.py session-end --session ID [--json]
    python app.py machine probe --json
    python app.py machine give --project CARD (--slug SLUG | --title TEXT [--notes TEXT]) --json
    python app.py machine act --project CARD --slug SLUG --action accept|changes|reject|cancel|retry [--comments TEXT] --json

Exit codes: open/serve/stop 0 done, 1 (stop) nothing was running, 2 usage or runtime error;
status 0 a server runs, 1 none runs, 2 error; mark 0 written, 1 no such request (already compacted away), 2 error;
session-end 0 removed, 1 there was none, 2 error; machine 0 done, 1 a finding (no consent, no such project or task,
the wrong state), 2 error.
Standard library only; Python 3.10+.
"""

from __future__ import annotations

import argparse
import http.client
import json
import os
import subprocess
import sys
import time
import webbrowser
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import app_data  # noqa: E402
import app_server  # noqa: E402

START_TIMEOUT = 8.0


def utf8_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass


def pid_alive(pid: int) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    if os.name == "nt":
        import ctypes
        kernel = ctypes.windll.kernel32
        handle = kernel.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return False
        try:
            code = ctypes.c_ulong()
            return bool(kernel.GetExitCodeProcess(handle, ctypes.byref(code))) and code.value == 259  # STILL_ACTIVE
        finally:
            kernel.CloseHandle(handle)
    try:  # a child of this process that has exited is a zombie until it is reaped: kill(pid, 0) still finds it
        done, _ = os.waitpid(pid, os.WNOHANG)
        if done == pid:
            return False
    except ChildProcessError:
        pass  # not this process's child (the usual case: the server outlives the open that started it)
    except OSError:
        pass
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def diagnose(home: Path) -> dict:
    """What the state file says and whether that server answers: for the message when it did not start."""
    path = app_server.app_dir(home) / "state.json"
    state = app_data.read_json(path)
    out: dict = {"state_file": path.exists(), "state": state if isinstance(state, dict) else None}
    if isinstance(state, dict):
        out["alive"] = pid_alive(state.get("pid"))
        try:
            status, health = request(state.get("port"), "GET", "/api/health", timeout=2.0)
            out["health"] = {"status": status, "pid": health.get("pid")}
        except (OSError, TypeError) as exc:
            out["health"] = {"error": f"{type(exc).__name__}: {exc}"[:200]}
    return out


def log_tail(home: Path, lines: int = 20) -> str:
    """The last lines of the server's log, for the message when it did not start."""
    try:
        text = (app_server.app_dir(home) / "server.log").read_bytes().decode("utf-8", "replace")
    except OSError:
        return ""
    return "\n".join(text.strip().splitlines()[-lines:])


def request(port: int, method: str, path: str, token: str | None = None, timeout: float = 1.0,
            data: dict | None = None) -> tuple[int, dict]:
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        headers = {"Host": f"127.0.0.1:{port}"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        body = json.dumps(data or {}).encode("utf-8") if method == "POST" else None
        if body is not None:
            headers["Content-Type"] = "application/json"
        conn.request(method, path, body=body, headers=headers)
        resp = conn.getresponse()
        raw = resp.read()
        try:
            return resp.status, json.loads(raw.decode("utf-8") or "{}")
        except ValueError:
            return resp.status, {}
    finally:
        conn.close()


def running(home: Path) -> dict | None:
    """The live server's state ({pid, port, version, …}), or None. A state file whose process is gone is removed."""
    path = app_server.app_dir(home) / "state.json"
    state = app_data.read_json(path)
    if not isinstance(state, dict):
        return None
    pid, port = state.get("pid"), state.get("port")
    if not isinstance(port, int) or not pid_alive(pid):
        try:
            path.unlink()
        except OSError:
            pass
        return None
    try:
        status, health = request(port, "GET", "/api/health", timeout=1.0)
    except OSError:
        return None
    if status != 200 or health.get("pid") != pid:
        return None
    return {**state, "clients": health.get("clients"), "version": health.get("version")}


def server_python(home: Path) -> tuple[str, dict | None]:
    """The Python the server runs in: this machine's Python for speech when /neuroflow:live --setup made one
    (~/.neuroflow/app/live/config.json), so the app's Live view finds the same engine; else the one running this.
    The environment drops what ties a process to another install (a launcher such as uv's sets PYTHONHOME)."""
    try:
        config = json.loads((app_server.app_dir(home) / "live" / "config.json").read_text(encoding="utf-8"))
        python = config.get("python") if isinstance(config, dict) else None
        if isinstance(python, str) and python and Path(python).is_file() \
                and Path(python).resolve() != Path(sys.executable).resolve():
            env = {**os.environ}
            for name in ("PYTHONHOME", "PYTHONPATH", "PYTHONEXECUTABLE", "__PYVENV_LAUNCHER__"):
                env.pop(name, None)
            return python, env
    except (OSError, ValueError):
        pass
    return sys.executable, None


def start_detached(home: Path, root: Path | None, screen: bool, port: int, home_given: bool,
                   offline: bool = False) -> None:
    python, env = server_python(home)
    argv = [python, str(HERE / "app.py"), "serve", "--port", str(port)]
    if root is not None:
        argv += ["--root", str(root)]
    if screen:
        argv.append("--screen")
    if offline:
        argv.append("--offline")
    if home_given:
        argv += ["--home", str(home)]
    log_dir = app_server.app_dir(home)
    log_dir.mkdir(parents=True, exist_ok=True)
    log = open(log_dir / "server.log", "ab")  # noqa: SIM115 - handed to the child
    kwargs: dict = {"stdin": subprocess.DEVNULL, "stdout": log, "stderr": log, "close_fds": True,
                    "cwd": str(root or home)}
    if env is not None:
        kwargs["env"] = env
    if os.name == "nt":
        # A hidden console of its own, never DETACHED_PROCESS or pythonw: a process without a console makes Windows
        # open a terminal window for every console program it starts, and `python.exe` is often a launcher (uv, pyenv,
        # the py shim) that starts the real interpreter as such a program. Everything under the hidden console shares
        # it, so neither the interpreter nor git opens a window; the server survives its parent all the same.
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
    else:
        kwargs["start_new_session"] = True
    try:
        subprocess.Popen(argv, **kwargs)
    finally:
        log.close()


def wait_for(home: Path, timeout: float = START_TIMEOUT, not_pid: int | None = None) -> dict | None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        state = running(home)
        if state and state.get("pid") != not_pid:
            return state
        time.sleep(0.03)
    return None


def stop_server(home: Path, state: dict) -> bool:
    token = app_server.read_token(home, create=False)
    try:
        request(state["port"], "POST", "/api/stop", token=token, timeout=2.0)
    except OSError:
        pass
    deadline = time.monotonic() + 5.0
    while time.monotonic() < deadline and pid_alive(state["pid"]):
        time.sleep(0.05)
    if pid_alive(state["pid"]):
        try:
            if os.name == "nt":
                subprocess.run(["taskkill", "/PID", str(state["pid"]), "/T", "/F"], capture_output=True)
            else:
                import signal
                os.kill(state["pid"], signal.SIGTERM)
        except OSError:
            pass
        time.sleep(0.2)
    try:
        (app_server.app_dir(home) / "state.json").unlink()
    except OSError:
        pass
    return not pid_alive(state["pid"])


def emit(args, data: dict, text: str) -> None:
    print(json.dumps(data, indent=2, ensure_ascii=False) if args.json else text)


def cmd_open(args, home: Path) -> int:
    started = time.perf_counter()
    token = app_server.read_token(home)
    start = Path(args.root).expanduser() if args.root else Path.cwd()
    root = app_data.find_project(start, home) if start.exists() else None
    cid = app_server.register_context(home, root, args.screen)
    state = running(home)
    version = app_data.AppData(home).version()
    fresh = False
    if state is not None and version and state.get("version") != version:
        stop_server(home, state)  # another neuroflow version's server: replace it
        state = None
    if state is None:
        start_detached(home, root, args.screen, args.port, args.home is not None, args.offline)
        state = wait_for(home)
        fresh = True
        if state is None:
            if args.json:
                print(json.dumps({"started": False, "error": "the server did not start", "log": log_tail(home),
                                  "diagnosis": diagnose(home)}, indent=2))
            print(f"app: the server did not start — see {app_server.app_dir(home) / 'server.log'}", file=sys.stderr)
            return 2
    elif args.offline:  # a server that runs already goes offline too: nothing is pulled or sent from now on
        try:
            request(state["port"], "POST", "/api/sync/offline", token=token, timeout=2.0, data={"on": True})
        except OSError:
            pass
    url = f"http://127.0.0.1:{state['port']}/auth?t={token}&ctx={cid}"
    if not args.no_browser:
        try:
            webbrowser.open(url, new=2)
        except webbrowser.Error:
            pass
    ms = round((time.perf_counter() - started) * 1000)
    emit(args, {"url": url, "port": state["port"], "pid": state["pid"], "started": fresh, "context": cid,
                "project": str(root) if root else None, "screen": args.screen, "offline": args.offline, "ms": ms},
         f"neuroflow app on port {state['port']}" + (" (started)" if fresh else "") + (", offline" if args.offline else "")
         + f": {url}")
    return 0


def cmd_status(args, home: Path) -> int:
    state = running(home)
    if state is None:
        emit(args, {"running": False}, "the neuroflow app is not running")
        return 1
    emit(args, {"running": True, "pid": state["pid"], "port": state["port"], "version": state.get("version"),
                "started": state.get("started"), "clients": state.get("clients"),
                "base": f"http://127.0.0.1:{state['port']}/"},
         f"the neuroflow app runs on port {state['port']} (pid {state['pid']}, {state.get('clients') or 0} window(s))")
    return 0


def cmd_stop(args, home: Path) -> int:
    state = running(home)
    if state is None:
        emit(args, {"stopped": False, "running": False}, "the neuroflow app is not running")
        return 1
    ok = stop_server(home, state)
    emit(args, {"stopped": ok, "pid": state["pid"]}, "stopped" if ok else f"could not stop process {state['pid']}")
    return 0 if ok else 2


def cmd_serve(args, home: Path) -> int:
    app_server.hide_child_windows()  # the server polls git every few seconds: never a flashing terminal
    root = None
    if args.root:
        root = app_data.find_project(Path(args.root).expanduser(), home)
    return app_server.run(home, port=args.port, root=root, screen=args.screen,
                          idle_seconds=args.idle_hours * 3600, sync=not args.no_sync, offline=args.offline)


def cmd_mark(args, home: Path) -> int:
    if args.if_pending:
        at = app_server.utc_iso()
        got = app_server.claim_request(home, args.id, args.status, args.by, at)
        if got != "written":
            emit(args, {"marked": False, "id": args.id, "why": got},
                 f"{args.id}: {'no such request' if got == 'gone' else 'already taken or dismissed'}")
            return 1
        emit(args, {"marked": True, "id": args.id, "at": at, "status": args.status, "by": args.by}, f"{args.id}: {args.status}")
        return 0
    if not any(row["id"] == args.id for row in app_server.read_requests(home)):
        emit(args, {"marked": False, "id": args.id}, f"no request {args.id}")
        return 1
    row = {"id": args.id, "at": app_server.utc_iso(), "status": args.status, "by": args.by}
    app_server.append_request(home, row)
    emit(args, {"marked": True, **row}, f"{args.id}: {args.status}")
    return 0


def cmd_session_end(args, home: Path) -> int:
    if not app_server.SESSION_ID_RE.match(args.session or ""):
        print("app: --session must be a session id (letters, digits, - and _)", file=sys.stderr)
        return 2
    folder = app_server.app_dir(home) / "sessions"
    path = folder / f"{args.session}.json"
    for other in folder.glob("*.json") if folder.is_dir() else []:  # heartbeats a crash left behind, a day old
        try:
            if other != path and time.time() - other.stat().st_mtime > 86400:
                other.unlink()
        except OSError:
            pass
    try:
        path.unlink()
    except FileNotFoundError:
        emit(args, {"removed": False, "session": args.session}, f"no heartbeat for {args.session}")
        return 1
    emit(args, {"removed": True, "session": args.session}, f"{args.session}: heartbeat removed")
    return 0


def cmd_machine(args, home: Path) -> int:
    """This machine's side of another machine's app, over ssh (app_area_machines.py): probe reads, give and act need
    `agent_remote: on` in this machine's user.yaml. Always JSON: the other machine reads it."""
    import app_area_machines as mx  # noqa: PLC0415
    ai = mx.ai
    try:
        if args.machine_command == "probe":
            result = mx.machine_probe(home)
        elif args.machine_command == "give":
            result = mx.machine_give(home, args.project, args.slug, args.title, args.notes, worker=not args.no_worker,
                                     home_given=args.home is not None)
        else:
            result = mx.machine_act(home, args.project, args.slug, args.action, args.comments,
                                    worker=not args.no_worker, home_given=args.home is not None)
    except (ai.Finding, app_data.DataError) as exc:
        message = exc.message if isinstance(exc, app_data.DataError) else str(exc)
        if isinstance(exc, app_data.DataError) and exc.status >= 500:
            print(f"app: {message}", file=sys.stderr)
            return 2
        print(json.dumps({"protocol": mx.PROTOCOL, "finding": message}, ensure_ascii=False) if args.json
              else f"app machine: {message}")
        return 1
    if args.json:
        print(json.dumps(result, ensure_ascii=False))
    elif args.machine_command == "probe":
        print(f"{len(result['projects'])} project(s), {len(result['queue'])} queue item(s), "
              f"agent_remote {'on' if result['agent_remote'] else 'off'}")
    else:
        print(f"{result.get('slug')}: {result.get('state')}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="app.py", description="the neuroflow app: a local cockpit beside Claude Code")
    sub = ap.add_subparsers(dest="command", required=True)
    for name, text in (("open", "open the app for this folder (starts the server when needed)"),
                       ("serve", "run the server in the foreground"), ("stop", "stop the running server"),
                       ("status", "whether a server runs"), ("mark", "mark a request to the live session taken or dismissed"),
                       ("session-end", "remove a live session's heartbeat")):
        p = sub.add_parser(name, help=text)
        p.add_argument("--home", help=argparse.SUPPRESS)  # stands in for the home folder (tests)
        p.add_argument("--json", action="store_true", help="print the result as JSON")
        if name in ("open", "serve"):
            p.add_argument("--root", help="the folder to open the app for (default: the current folder)")
            p.add_argument("--screen", action="store_true", help="a shared screen: never shows the flowie")
            p.add_argument("--port", type=int, default=app_server.DEFAULT_PORT, help="the port to try first")
            p.add_argument("--offline", action="store_true",
                           help="pull and send nothing until you switch it online in the app (try things with real data)")
    sub.choices["open"].add_argument("--no-browser", action="store_true", help="print the link, open no browser")
    sub.choices["serve"].add_argument("--idle-hours", type=float, default=2.0, help="stop this long after the last window closed")
    sub.choices["serve"].add_argument("--no-sync", action="store_true", help="no git sync (tests)")
    mark = sub.choices["mark"]
    mark.add_argument("--id", required=True, help="the request's id (r-…)")
    mark.add_argument("--status", required=True, choices=("taken", "dismissed"))
    mark.add_argument("--by", default="prose", choices=("mod", "prose"), help="who took or dismissed it")
    mark.add_argument("--if-pending", action="store_true",
                      help="only while it is still pending (exit 1 when another session or the app settled it)")
    sub.choices["session-end"].add_argument("--session", required=True, help="the Claude Code session's id")
    machine = sub.add_parser("machine", help="this machine's side of another machine's app (it runs this over ssh)")
    msub = machine.add_subparsers(dest="machine_command", required=True)
    for name, text in (("probe", "what this machine holds: projects, git state, the agent's queue (read only)"),
                       ("give", "queue a task for the agent here (agent_remote: on) and start the worker"),
                       ("act", "accept, changes, reject, cancel or retry a queue item here (agent_remote: on)")):
        p = msub.add_parser(name, help=text)
        p.add_argument("--home", help=argparse.SUPPRESS)
        p.add_argument("--json", action="store_true", help="print the result as JSON")
        if name != "probe":
            p.add_argument("--project", required=True, help="the project's card id (local-projects.json)")
            p.add_argument("--no-worker", action="store_true", help=argparse.SUPPRESS)  # tests: start no worker
    give = msub.choices["give"]
    give.add_argument("--slug", help="a task of the project")
    give.add_argument("--title", help="a new task's title")
    give.add_argument("--notes", help="the new task's notes")
    act = msub.choices["act"]
    act.add_argument("--slug", required=True, help="the task's slug")
    act.add_argument("--action", required=True, choices=("accept", "changes", "reject", "cancel", "retry"))
    act.add_argument("--comments", help="what to change (--action changes)")
    return ap


def main(argv: list[str] | None = None) -> int:
    utf8_stdio()
    try:
        args = build_parser().parse_args(argv)
    except SystemExit as exc:
        return 0 if exc.code == 0 else 2
    try:
        home = Path(args.home).expanduser() if args.home else Path.home()
    except RuntimeError:
        print("app: no home folder", file=sys.stderr)
        return 2
    try:
        return {"open": cmd_open, "status": cmd_status, "stop": cmd_stop, "serve": cmd_serve,
                "mark": cmd_mark, "session-end": cmd_session_end, "machine": cmd_machine}[args.command](args, home)
    except OSError as exc:
        print(f"app: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
