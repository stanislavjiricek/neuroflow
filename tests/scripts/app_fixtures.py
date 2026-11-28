"""Shared fixtures for the app tests (test_app_*.py): a temp home with a flowie, a hive with its bare remote and a
project, plus an HTTP client that signs in the way a browser does. Never the real home, never a real remote."""

from __future__ import annotations

import http.client
import importlib.util
import json
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SCRIPTS = REPO / "skills" / "phase-app" / "scripts"


def load(name: str):
    """app.py, app_server.py, app_data.py or app_sync.py, imported the way the server imports its siblings."""
    if str(SCRIPTS) not in sys.path:
        sys.path.insert(0, str(SCRIPTS))
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def git(cwd: Path, *args: str, check: bool = True) -> str:
    proc = subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, text=True, encoding="utf-8")
    if check and proc.returncode != 0:
        raise AssertionError(f"git {' '.join(args)}: {proc.stderr}")
    return proc.stdout


def configure(repo: Path, name: str = "Test") -> None:
    for args in (("config", "user.email", f"{name.lower()}@example.org"), ("config", "user.name", name),
                 ("config", "commit.gpgsign", "false"), ("config", "core.autocrlf", "false")):
        git(repo, *args)


def write(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    return path


def task_text(title: str, column: str, owner: str | None = None, due: str | None = None, project: str | None = None) -> str:
    lines = ["---", f'title: "{title}"', f"status: {column}"]
    if owner:
        lines.append(f"owner: {owner}")
    if due:
        lines.append(f"due: {due}")
    lines += ["created: 2026-11-01", "updated: 2026-11-01"]
    if project:
        lines.append(f'project: "{project}"')
    return "\n".join(lines + ["---", "", "Notes.", ""])


def add_clone(base: Path, bare: Path, clone: Path, url: str | None, person: str = "Test") -> Path:
    """Another clone of `bare`. With `url`, origin reads as that https URL (what neuroflow names a hive by) while
    git reaches the local bare repository through url.insteadOf — no network, ever."""
    clone.parent.mkdir(parents=True, exist_ok=True)
    # core.autocrlf before the checkout: set after it, a CRLF checkout (Git for Windows) reads as modified.
    git(base, "clone", "-q", "-c", "core.autocrlf=false", str(bare), str(clone))
    configure(clone, person)
    if url:
        git(clone, "config", f"url.{bare.as_posix()}.insteadOf", url)
        git(clone, "remote", "set-url", "origin", url)
    return clone


def bare_with_clone(base: Path, name: str, clone: Path, files: dict[str, str], person: str = "Test",
                    url: str | None = None) -> Path:
    """A bare repository (the remote) seeded with `files`, and a clone of it at `clone`."""
    bare = base / "remotes" / f"{name}.git"
    bare.mkdir(parents=True)
    git(bare, "init", "-q", "--bare", "-b", "main")
    seed = base / "seed" / name
    seed.mkdir(parents=True)
    git(seed, "init", "-q", "-b", "main")
    configure(seed)
    for rel, text in files.items():
        write(seed / rel, text)
    git(seed, "add", "-A")
    git(seed, "commit", "-q", "-m", "init")
    git(seed, "remote", "add", "origin", str(bare))
    git(seed, "push", "-q", "origin", "main")
    add_clone(base, bare, clone, url, person)
    return bare


def make_world(base: Path, handle: str = "ana", live: bool = False) -> dict:
    """home (flowie + hive clone), a project, a hive bare remote; user.yaml with the handle."""
    home = base / "home"
    nf = home / ".neuroflow"
    write(nf / "user.yaml", f"flowie_handle: {handle}\nhives: [example-lab/hive]\n" + ("app_live: [example-lab/hive]\n" if live else ""))
    flowie_files = {
        "profile.md": "# me\n",
        ".gitattributes": "tasks/**/*.md merge=neuroflow-task\napp/**/*.jsonl merge=union\n",
        "tasks/active/write-intro.md": task_text("Write the intro", "active", handle),
        "projects/projects.json": json.dumps({"projects": [{"id": "own-study", "description": "x", "repos": [],
                                                            "current_phase": "ideation", "status": "active"}]}),
    }
    flowie_bare = bare_with_clone(base, "flowie", nf / "flowie", flowie_files, url=f"https://example.org/{handle}/flowie")
    hive_files = {
        "hive.md": "---\nname: Example Lab\n---\n# Example Lab\n",
        "members.md": "| handle |\n|---|\n| ana |\n| ben |\n",
        ".gitattributes": "tasks/**/*.md merge=neuroflow-task\napp/**/*.jsonl merge=union\n",
        "tasks/inbox/shared-pipeline.md": task_text("Shared pipeline", "inbox", "ben", project="oddball-eeg"),
        "tasks/active/rerun-ica.md": task_text("Re-run ICA", "active", handle, "2026-12-01", "oddball-eeg"),
        "projects/projects.json": json.dumps({"projects": [{"id": "oddball-eeg", "description": "Oddball EEG",
                                                            "repos": ["https://example.org/example-lab/oddball-eeg"],
                                                            "current_phase": "data-analyze",
                                                            "visited_phases": ["ideation", "preregistration"],
                                                            "status": "active"}]}),
        "app/app.json": json.dumps({"live": "on" if live else "off"}) + "\n",
    }
    hive_clone = nf / "hives" / "example-lab-hive"
    hive_bare = bare_with_clone(base, "hive", hive_clone, hive_files, url="https://example.org/example-lab/hive")
    project = base / "work" / "oddball"
    pnf = project / ".neuroflow"
    write(pnf / "project_config.md", "---\nnf_schema: 1\nproject_name: Oddball EEG\nactive_phase: data-analyze\n"
          "recommended_phases: [ideation, preregistration, data, data-analyze, paper]\nhive_repo: example-lab/hive\n"
          "plugin_version: 0.2.31\n---\n\n# Oddball\n")
    write(pnf / "flow.md", "| folder | description | changed |\n|---|---|---|\n")
    write(pnf / "timeline.md", "| date | what | gates |\n|---|---|---|\n| 2099-01-10 | Abstract due | paper |\n"
          "| 2001-01-01 | Long past | |\n")
    write(pnf / "tasks" / "active" / "clean-data.md", task_text("Clean the data", "active", handle, "2001-01-01"))
    write(pnf / "tasks" / "inbox" / "plot-erps.md", task_text("Plot ERPs", "inbox"))
    write(pnf / "meetings" / "2026-11-20-lab.md", "---\ntitle: Lab meeting\ndate: 2026-11-20T10:00:00\nattendees:\n"
          "  - name: Ana Example\n    email: ana@example.org\nlevel: project\n---\n\n## Agenda\n\n## Action Items\n\n"
          "- [ ] Re-run ICA -> @ana due:2026-12-01\n- [x] Book room\n")
    write(pnf / "wiki" / "concepts" / "ica.md", "---\ntitle: ICA\n---\n# ICA\n\nSee [[methods/filtering|filtering]].\n")
    write(pnf / "wiki" / "methods" / "filtering.md", "# Filtering\n\nBand-pass 0.1-40 Hz.\n")
    write(pnf / "reasoning" / "data-analyze.jsonl", json.dumps({"statement": "Use ICA", "source": "t | 2026-11-01",
                                                               "reasoning": "eye blinks"}) + "\n")
    write(pnf / "sessions" / "2026-11-27.md", "## 09:00 — [data-analyze] ran the ERP pipeline\n")
    write(nf / "local-projects.json", json.dumps({"projects": [{"id": "oddball-eeg", "path": str(project)}]}))
    write(pnf / "ethics" / "status.md", "---\nnf_schema: 1\nstatus: approved\nexpires: 2099-06-30\nai_processing: none\n"
          "set_by: person\n---\n")
    return {"home": home, "flowie": nf / "flowie", "hive": hive_clone, "hive_bare": hive_bare,
            "flowie_bare": flowie_bare, "project": project, "handle": handle}


class Client:
    """A browser-like client: signs in through /auth, then sends the cookie, Host and Origin a browser would."""

    def __init__(self, port: int, token: str | None = None, ctx: str | None = None) -> None:
        self.port = port
        self.cookie = None
        self.ctx = ctx
        if token:
            status, headers, _ = self.raw("GET", f"/auth?t={token}" + (f"&ctx={ctx}" if ctx else ""), cookie=False)
            assert status == 302, status
            self.cookie = headers["set-cookie"].split(";")[0]
            self.set_cookie = headers["set-cookie"]

    def raw(self, method: str, path: str, body: bytes | None = None, headers: dict | None = None,
            cookie: bool = True, host: str | None = None, origin: str | None = "default") -> tuple[int, dict, bytes]:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15)
        h = {"Host": host or f"127.0.0.1:{self.port}"}
        if cookie and self.cookie:
            h["Cookie"] = self.cookie
        if method == "POST" and origin == "default":
            h["Origin"] = f"http://127.0.0.1:{self.port}"
        elif origin not in (None, "default"):
            h["Origin"] = origin
        if self.ctx:
            h["X-NF-Context"] = self.ctx
        if body is not None:
            h["Content-Type"] = "application/json"
        h.update(headers or {})
        try:
            conn.request(method, path, body=body, headers=h)
            resp = conn.getresponse()
            data = resp.read()
            return resp.status, {k.lower(): v for k, v in resp.getheaders()}, data
        finally:
            conn.close()

    def get(self, path: str, **kw) -> tuple[int, object]:
        status, _, data = self.raw("GET", path, **kw)
        return status, json.loads(data.decode("utf-8")) if data else None

    def post(self, path: str, obj: dict, **kw) -> tuple[int, object]:
        status, _, data = self.raw("POST", path, json.dumps(obj).encode("utf-8"), **kw)
        return status, json.loads(data.decode("utf-8")) if data else None
