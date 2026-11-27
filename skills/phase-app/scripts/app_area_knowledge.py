"""app_area_knowledge.py: the app's knowledge and research area (A7) — wiki review, decisions, paper, figures,
integrity, finance, the DOI register, release readiness, the glia day and the opt-in items.

The wiki pages, search, glia status and the decision log of one phase are the core routes (app_server.py); this area
adds what the knowledge views need on top. Every read goes through neuroflow's own scripts — nf_check.py's frontmatter
reader, freeze.py's verify, ledger.py's tables and totals, cite_check.py's cache and verdicts, nf_provenance.py's
hashes, glia.py's status, ledgers and commands — never a second parser of a neuroflow format.

Rules this module keeps (neuroflow-core → Sharing tiers, EGRESS-CONFIRM, What neuroflow never does):
- GET never writes. A shared screen never sees local-tier files (wiki/.pending/, paper/xray-*), finance, or the opt-ins.
- Finance is read here and shown on this machine only: the app never caches it to disk, never syncs or exports it.
- Nothing reaches a network service without an explicit `confirm: true` from the person, and an opt-in that is on.
- A check names the test it ran and its date; no route rolls the checks up into one score.
- glia is changed only through `glia.py` (pause, resume, approve, stop); approving needs `confirm: true` after the
  person saw the rule.

Standard library only; Python 3.10+.
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import subprocess
import sys
import threading
import time
from datetime import date, datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parents[2]
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import app_data  # noqa: E402
from app_data import DataError, read_json, read_text  # noqa: E402

OWN_SCRIPTS = {
    "freeze": PLUGIN / "skills" / "phase-preregistration" / "scripts" / "freeze.py",
    "ledger": PLUGIN / "skills" / "phase-finance" / "scripts" / "ledger.py",
    "cite_check": PLUGIN / "skills" / "phase-paper" / "scripts" / "cite_check.py",
    "nf_provenance": PLUGIN / "skills" / "phase-data-analyze" / "scripts" / "nf_provenance.py",
}
GLIA = PLUGIN / "skills" / "phase-glia" / "scripts" / "glia.py"

CARD_RE = re.compile(r"^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]{0,80}\.md$")
MARK_RE = re.compile(r"^## \[(\d{4}-\d{2}-\d{2})\] consolidate\b")
SESSION_FILE_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})\.md$")
XRAY_RE = re.compile(r"^xray-(?P<stem>.+)-(?P<date>\d{4}-\d{2}-\d{2})\.jsonl$")
OUTPUT_PATH_RE = re.compile(r"^output_path:\s*(\S.*?)\s*$", re.M)
RULE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
FIGURE_EXT = {".png", ".jpg", ".jpeg", ".svg", ".pdf", ".eps", ".tif", ".tiff", ".gif", ".webp"}
WALK_SKIP = {".git", ".neuroflow", "node_modules", "__pycache__", "raw", "rawdata", "sourcedata", "derivatives",
             "venv", ".venv", "env", "site-packages", "dist", "build"}
WALK_DIRS = 4000
WALK_DEPTH = 6
DEFAULT_DAYS, DEFAULT_SESSIONS = 14, 10  # neuroflow-core → Consolidation check (user.yaml may change them)
DAY = 86400.0

# The opt-in items (plan item 10, A7): off unless the person switches them on, each saying what it would contact.
OPTINS = [
    {"id": "retraction_alerts", "label": "Retraction alerts",
     "what": "Checks the paper's cited DOIs for retraction, withdrawal and expression-of-concern notices "
             "(cite_check.py). Only the DOI strings leave this machine.",
     "network": "api.crossref.org and doi.org", "run": "app"},
    {"id": "trusted_timestamp", "label": "Trusted timestamp",
     "what": "Asks Claude Code to have the frozen preregistration hashes timestamped by a timestamp authority, "
             "so anyone can check they existed on that day. Only the hashes leave this machine.",
     "network": "a timestamp authority you choose", "run": "bridge",
     "command": "/neuroflow:preregistration timestamp the frozen hashes with a trusted timestamp authority"},
    {"id": "witness_signoff", "label": "Witness sign-off",
     "what": "Asks Claude Code to prepare a sign-off a colleague confirms for the frozen preregistration: a commit "
             "the team sees, pushed only after your yes.",
     "network": "your team's git remote", "run": "bridge",
     "command": "/neuroflow:preregistration prepare a witness sign-off of the frozen hashes for a colleague"},
    {"id": "reviewer_bundle", "label": "Reviewer bundle",
     "what": "Asks Claude Code to pack what a reviewer needs (frozen preregistration, analysis code, provenance "
             "records) through the export's sharing rules; nothing is sent anywhere by the app.",
     "network": None, "run": "bridge",
     "command": "/neuroflow:output a reviewer bundle: frozen preregistration, analysis code and provenance records"},
]
OPTIN_IDS = {item["id"] for item in OPTINS}

_modules: dict[str, object] = {}
_modules_lock = threading.Lock()
_jobs_lock = threading.Lock()
_jobs: dict[str, dict] = {}


def own(name: str):
    """A neuroflow script this area reads through, loaded by path once (its one executable home)."""
    with _modules_lock:
        if name not in _modules:
            spec = importlib.util.spec_from_file_location(f"nf_app_k_{name}", OWN_SCRIPTS[name])
            module = importlib.util.module_from_spec(spec)
            sys.modules[spec.name] = module
            spec.loader.exec_module(module)
            _modules[name] = module
        return _modules[name]


def script(name: str):
    return app_data.script(name)


# ── small helpers ───────────────────────────────────────────────────────────────────────────────

def project_root(ctx) -> Path:
    if ctx.root is None:
        raise DataError(404, "no project here: /app was opened outside a project")
    return ctx.root


def not_on_screen(ctx, what: str) -> None:
    if ctx.screen:
        raise DataError(403, f"{what}: not on a shared screen")


def q1(query: dict, name: str) -> str | None:
    values = query.get(name) if isinstance(query, dict) else None
    return values[0] if values else None


def frontmatter(path: Path) -> dict:
    fm, _, _ = script("nf_check").split_frontmatter(read_text(path) or "")
    return fm if isinstance(fm, dict) else {}


def text_or_none(value) -> str | None:
    return None if value is None or value == "" else str(value)


def jsonl_rows(path: Path) -> list[dict]:
    """The JSON objects of an append-only .jsonl file, in order (glia.py's reader: a broken line is skipped)."""
    return [row for row in script("glia").read_jsonl(path) if isinstance(row, dict)]


def parse_at(value) -> float | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        try:
            dt = datetime.fromisoformat(value[:10])
        except ValueError:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.timestamp()


def user_int(user: dict, key: str, fallback: int) -> int:
    try:
        value = int(str(user.get(key) or "").strip())
    except ValueError:
        return fallback
    return value if value > 0 else fallback


def table_rows(path: Path) -> list[dict]:
    """Every row of every Markdown table in a file, as {header: cell} (ledger.py's table reader)."""
    lg = own("ledger")
    if not path.is_file():
        return []
    try:
        found = lg.tables(path)
    except lg.UsageError:
        return []
    out = []
    for header, rows in found:
        for line, cells in rows:
            if all(re.fullmatch(r":?-{3,}:?", c.strip() or "-") for c in cells):
                continue
            out.append({**{h: (cells[i].strip() if i < len(cells) else "") for i, h in enumerate(header)}, "_line": line})
    return out


def run_script(argv: list[str], cwd: Path, timeout: float = 60) -> tuple[int, dict | None, str]:
    """A neuroflow script as its own process (never a console window: the server hides every child's), JSON out."""
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    try:
        proc = subprocess.run([sys.executable, *argv], cwd=str(cwd), capture_output=True, text=True, encoding="utf-8",
                              errors="replace", stdin=subprocess.DEVNULL, timeout=timeout, creationflags=flags)
    except (OSError, subprocess.TimeoutExpired) as exc:
        return 2, None, str(exc)
    try:
        data = json.loads(proc.stdout) if proc.stdout.strip() else None
    except ValueError:
        data = None
    return proc.returncode, data if isinstance(data, dict) else None, (proc.stderr or "").strip()[-400:]


# ── reasoning: the decision log with its attribution ──────────────────────────────────────────

def reasoning_rows(root: Path) -> list[dict]:
    """Every decision of every phase, oldest first, with who wrote it (neuroflow-core → Reasoning log)."""
    folder = root / ".neuroflow" / "reasoning"
    out = []
    files = sorted(folder.glob("*.jsonl")) if folder.is_dir() else []
    for path in files:
        for row in jsonl_rows(path):
            out.append(decision(path.stem, row))
    for path in sorted(folder.glob("*.json")) if folder.is_dir() else []:
        if (folder / f"{path.stem}.jsonl").exists():
            continue  # migrated: the .jsonl holds it
        data = read_json(path, [])
        for row in data if isinstance(data, list) else []:
            if isinstance(row, dict):
                out.append(decision(path.stem, row))
    out.sort(key=lambda d: d["at"] or "")
    return out


def decision(phase: str, row: dict) -> dict:
    drafted = row.get("drafted_by") if row.get("drafted_by") in ("model", "mod") else None
    approved = row.get("approved_by") == "person"
    who = "person" if drafted is None else ("model-approved" if approved else "model")
    return {"phase": phase, "statement": str(row.get("statement") or ""), "source": text_or_none(row.get("source")),
            "reasoning": text_or_none(row.get("reasoning")), "at": text_or_none(row.get("at") or row.get("date")),
            "drafted_by": drafted, "approved_by": "person" if approved else None, "who": who}


def attribution(rows: list[dict]) -> dict:
    return {"person": sum(1 for r in rows if r["who"] == "person"),
            "model_approved": sum(1 for r in rows if r["who"] == "model-approved"),
            "model": sum(1 for r in rows if r["who"] == "model")}


def decisions(app, ctx, query, body) -> dict:
    root = project_root(ctx)
    phase = q1(query, "phase")
    if phase is not None and phase not in (*app.data.phases(), "general"):
        raise DataError(400, f"unknown phase {phase!r}")
    rows = reasoning_rows(root)
    phases: dict[str, int] = {}
    for row in rows:
        phases[row["phase"]] = phases.get(row["phase"], 0) + 1
    shown = [r for r in rows if phase is None or r["phase"] == phase][::-1]
    return {"phase": phase, "entries": shown[:500], "total": len(shown),
            "phases": [{"id": k, "count": v} for k, v in sorted(phases.items())], "attribution": attribution(rows)}


# ── the wiki: consolidation review ─────────────────────────────────────────────────────────────

def consolidation(app, ctx, query, body) -> dict:
    """What the next consolidation would take in, and the drafts and capture cards waiting for review."""
    key = q1(query, "level") or "project"
    lv = app.data.level(ctx, key)
    if lv.kind == "hive":
        return {"level": lv.key, "consolidates": False, "cards": [], "mark": None, "since": None, "due": None,
                "note": "a hive wiki never consolidates: what reaches the team is shared on purpose (/hive --wiki-ingest)"}
    not_on_screen(ctx, "the review queue and your sessions")
    log = read_text(lv.root / "wiki" / "log.md") or ""
    marks = [m.group(1) for m in (MARK_RE.match(line) for line in log.splitlines()) if m]
    mark = marks[-1] if marks else None
    since = {"decisions": 0, "sessions": 0, "oldest": None}
    due = None
    if ctx.root is not None:
        mark_ts = parse_at(mark) if mark else None
        newer = [r for r in reasoning_rows(ctx.root) if mark_ts is None or (parse_at(r["at"]) or 0) >= mark_ts + DAY]
        days = sorted(m.group(1) for m in (SESSION_FILE_RE.match(p.name) for p in (ctx.root / ".neuroflow" / "sessions").glob("*.md")) if m) \
            if (ctx.root / ".neuroflow" / "sessions").is_dir() else []
        days = [d for d in days if mark is None or d > mark]
        oldest = min((r["at"] for r in newer if r["at"]), default=None)
        since = {"decisions": len(newer), "sessions": len(days), "oldest": oldest}
        user = app.data.user()
        limit_days = user_int(user, "consolidate_after_days", DEFAULT_DAYS)
        limit_sessions = user_int(user, "consolidate_after_sessions", DEFAULT_SESSIONS)
        oldest_ts = parse_at(oldest)
        if oldest_ts is not None and app.data.clock() - oldest_ts > limit_days * DAY:
            due = f"the oldest decision since the last consolidation is more than {limit_days} days old"
        elif len(days) >= limit_sessions:
            due = f"{len(days)} session days since the last consolidation (the threshold is {limit_sessions})"
    cards = []
    if lv.kind == "project":
        nfc = script("nf_check")
        folder = lv.root / "wiki" / ".pending"
        for path in sorted(folder.glob("*.md"), reverse=True) if folder.is_dir() else []:
            if not CARD_RE.match(path.name):
                continue
            fm, card_body, _ = nfc.split_frontmatter(read_text(path) or "")
            if not isinstance(fm, dict) or not str(fm.get("title") or "").strip():
                continue
            status = str(fm.get("status") or "pending")
            cards.append({"file": path.name, "title": str(fm["title"]).strip(), "type": str(fm.get("type") or "decision"),
                          "evidence": text_or_none(fm.get("evidence")), "captured": text_or_none(fm.get("captured")),
                          "by": text_or_none(fm.get("by")), "status": status if status in ("accepted", "skipped") else "pending",
                          "body": (card_body or "").strip()[:20000]})
    return {"level": lv.key, "consolidates": True, "mark": mark, "since": since, "due": due, "cards": cards,
            "draft_queue": lv.kind == "project",
            "commands": {"consolidate": "/neuroflow:wiki --consolidate" if lv.kind == "project" else "/neuroflow:flowie --wiki-consolidate",
                         "draft": "/neuroflow:wiki --consolidate --draft" if lv.kind == "project" else None}}


def review_card(app, ctx, query, body) -> dict:
    """Skip a card (status: skipped, the card stays: a skipped card is never raised again). Accepting runs the
    normal add flow in Claude Code (/wiki --add --from-pending), which the app asks for through the bridge."""
    not_on_screen(ctx, "the review queue")
    lv = app.data.level(ctx, "project")
    name = body.get("file")
    if not isinstance(name, str) or not CARD_RE.match(name):
        raise DataError(400, "file must be a card file name in wiki/.pending/ (YYYY-MM-DD-slug.md)")
    if body.get("action") != "skip":
        raise DataError(400, "action must be skip; accepting runs /neuroflow:wiki --add --from-pending in Claude Code")
    path = lv.root / "wiki" / ".pending" / name
    text = read_text(path)
    if text is None:
        raise DataError(404, f"no card {name}")
    fm, _, _ = script("nf_check").split_frontmatter(text)
    if not isinstance(fm, dict):
        raise DataError(409, f"{name} is not a card (no frontmatter)")
    status = str(fm.get("status") or "pending")
    if status != "pending":
        raise DataError(409, f"{name} is already {status}", "not-pending")
    newline = "\r\n" if "\r\n" in text else "\n"
    head, sep, rest = text.partition(f"{newline}---")
    if re.search(r"^status:\s*\S+", head, re.M):
        head = re.sub(r"^status:\s*\S+[^\r\n]*", "status: skipped", head, count=1, flags=re.M)
    else:
        head = head + f"{newline}status: skipped"
    with open(path, "w", encoding="utf-8", newline="") as fh:  # local tier: never committed, nothing to sync
        fh.write(head + sep + rest)
    app.hub.publish({"type": "wiki", "level": "project", "changed": [f".pending/{name}"], "removed": []})
    return {"file": name, "status": "skipped"}


# ── the paper ───────────────────────────────────────────────────────────────────────────────────

def output_path(root: Path) -> Path | None:
    match = OUTPUT_PATH_RE.search(read_text(root / ".neuroflow" / "paper" / "flow.md") or "")
    if not match:
        return None
    rel = match.group(1).strip().strip("'\"")
    path = (root / rel).resolve()
    try:
        path.relative_to(root.resolve())
    except ValueError:
        return None
    return path


def ledger_latest(root: Path) -> list[dict]:
    """paper-ledger.md: the latest row per key wins (rows are append-only)."""
    latest: dict[str, dict] = {}
    for row in table_rows(root / ".neuroflow" / "paper" / "paper-ledger.md"):
        key = row.get("key", "").strip("` ")
        if not key:
            continue
        latest[key] = {"key": key, "value": row.get("value", ""), "source": row.get("source", "").strip("` "),
                       "date": row.get("date", ""), "status": row.get("status", "").lower() or "draft"}
    return list(latest.values())


def citation_cards(root: Path, today: str) -> list[dict]:
    """The DOI cache cite_check.py keeps (.neuroflow/paper/doi-cache.json), judged offline: no network."""
    cc = own("cite_check")
    entries = cc._load_cache(root / ".neuroflow" / "paper" / "doi-cache.json")
    cards = []
    for doi, entry in sorted(entries.items()):
        if not isinstance(entry, dict):
            continue
        finding = cc.judge(doi, entry, [], None)
        try:
            age = (date.fromisoformat(today) - date.fromisoformat(str(entry.get("checked_at")))).days
        except ValueError:
            age = None
        cards.append({"doi": doi, "status": finding.status, "label": finding.label, "title": entry.get("title"),
                      "year": entry.get("year"), "container": entry.get("container"), "checked_at": entry.get("checked_at"),
                      "age_days": age, "notices": [n.get("type") for n in entry.get("notices") or [] if isinstance(n, dict)]})
    return cards


def xray_files(root: Path) -> list[dict]:
    folder = root / ".neuroflow" / "paper"
    out = []
    for path in sorted(folder.glob("xray-*.jsonl")) if folder.is_dir() else []:
        match = XRAY_RE.match(path.name)
        if not match or match.group("stem") == "changes":
            continue
        rows = jsonl_rows(path)
        count = lambda **kw: sum(1 for r in rows if all(r.get(k) == v for k, v in kw.items()))  # noqa: E731
        out.append({"file": path.name, "manuscript": match.group("stem"), "date": match.group("date"),
                    "findings": len(rows), "red_open": count(severity="red", status="open"),
                    "orange_open": count(severity="orange", status="open"), "open": count(status="open"),
                    "accepted": count(status="accepted"), "rejected": count(status="rejected"),
                    "by_model": count(basis="model"), "by_script": sum(1 for r in rows if str(r.get("basis", "")).startswith("script:")),
                    "_rows": rows})
    out.sort(key=lambda x: (x["date"], x["file"]))
    return out


def paper(app, ctx, query, body) -> dict:
    root = project_root(ctx)
    nf = root / ".neuroflow"
    config = app.data.project_config(root)
    skeleton_text = read_text(nf / "paper" / "skeleton.md")
    slots: list[str] = []
    synced = None
    if skeleton_text:
        m = re.search(r"generated by /paper --auto sync (\d{4}-\d{2}-\d{2})", skeleton_text)
        synced = m.group(1) if m else None
        for line in skeleton_text.splitlines():
            hit = re.search(r"\b(H\d+[a-z]?)\b.*no final result", line, re.I)
            if hit and hit.group(1) not in slots:
                slots.append(hit.group(1))
    out_dir = output_path(root)
    frozen = bool(out_dir and ((out_dir / "submission").is_dir() or (out_dir / "revision").is_dir()))
    ledger = ledger_latest(root)
    gaps = [{"gap": r.get("gap", ""), "item": r.get("checklist item", ""), "fill": r.get("fill with", "")}
            for r in table_rows(nf / "paper" / "gaps.md") if r.get("gap")]
    statement = out_dir / "submission" / "ai-use-statement.md" if out_dir else None
    rows = reasoning_rows(root)
    result = {
        "auto": str(config.get("paper_auto") or "off") == "on",
        "skeleton": {"exists": skeleton_text is not None, "synced": synced, "open_slots": slots, "frozen": frozen},
        "ledger": {"keys": len(ledger), "final": sum(1 for r in ledger if r["status"] == "final"), "rows": ledger[-200:]},
        "gaps": gaps[:200],
        "citations": citation_cards(root, app.data.today().isoformat()),
        "attribution": {"decisions": attribution(rows),
                        "facts": {"final_by_person": sum(1 for r in ledger if r["status"] == "final"),
                                  "draft": sum(1 for r in ledger if r["status"] != "final")},
                        "ai_use_statement": statement is not None and statement.is_file()},
        "xray": None,
        "commands": {"sync": "/neuroflow:paper --auto sync", "status": "/neuroflow:paper --auto status",
                     "xray": "/neuroflow:paper --xray"},
    }
    if not ctx.screen:  # X-ray files critique an unpublished manuscript: local tier
        files = xray_files(root)
        newest = files[-1] if files else None
        findings = []
        if newest:
            keep = ("id", "scope", "sentence", "line", "severity", "area", "basis", "finding", "fix", "status", "reason")
            order = {"red": 0, "orange": 1}
            for row in sorted(newest["_rows"], key=lambda r: (r.get("status") != "open", order.get(r.get("severity"), 2))):
                findings.append({k: row.get(k) for k in keep if k in row})
        result["xray"] = {"files": [{k: v for k, v in f.items() if k != "_rows"} for f in files],
                          "findings": findings[:200]}
        result["attribution"]["xray"] = {"by_model": newest["by_model"], "by_script": newest["by_script"],
                                         "accepted": newest["accepted"], "rejected": newest["rejected"]} if newest else None
    return result


# ── figures and their provenance ──────────────────────────────────────────────────────────────

def provenance_records(root: Path) -> list[Path]:
    """Run records nf_provenance.py wrote (`provenance/*.json` beside the pipeline scripts), found by a bounded walk
    that skips memory, raw data, environments and build output."""
    found: list[Path] = []
    seen = 0
    stack = [(root, 0)]
    while stack and seen < WALK_DIRS:
        folder, depth = stack.pop()
        seen += 1
        try:
            with os.scandir(folder) as it:
                entries = list(it)
        except OSError:
            continue
        for entry in entries:
            if not entry.is_dir(follow_symlinks=False):
                continue
            name = entry.name
            if name.startswith(".") or name in WALK_SKIP:
                continue
            if name == "provenance":
                found += sorted(Path(entry.path).glob("*.json"))
            elif depth < WALK_DEPTH:
                stack.append((Path(entry.path), depth + 1))
    return found


def figures(app, ctx, query, body) -> dict:
    root = project_root(ctx)

    def compute() -> dict:
        pv = own("nf_provenance")
        latest: dict[str, dict] = {}
        records = provenance_records(root)
        for record in records:
            rec = read_json(record, None)
            if not isinstance(rec, dict) or "nf_provenance" not in rec:
                continue
            for out in rec.get("outputs") or []:
                if not isinstance(out, dict) or not isinstance(out.get("path"), str):
                    continue
                rel = out["path"].replace("\\", "/")
                if Path(rel).suffix.lower() not in FIGURE_EXT and "figure" not in rel.lower():
                    continue
                if Path(rel).is_absolute() or ".." in rel.split("/"):
                    continue
                prior = latest.get(rel)
                if prior and str(prior["finished_at"] or "") >= str(rec.get("finished_at") or ""):
                    continue
                latest[rel] = {"path": rel, "sha256": out.get("sha256"), "record": record.relative_to(root).as_posix(),
                               "script": rec.get("script"), "finished_at": rec.get("finished_at"),
                               "status": rec.get("status"), "commit": ((rec.get("git") or {}).get("commit") or "")[:12] or None,
                               "dirty": (rec.get("git") or {}).get("dirty")}
        notes: dict[str, list[dict]] = {}
        for row in table_rows(root / ".neuroflow" / "data-analyze" / "figure-notes.md"):
            fig = (row.get("figure") or row.get("file") or "").strip("` ")
            if fig:
                notes.setdefault(fig, []).append({"finding": row.get("finding") or row.get("note") or "",
                                                  "kind": row.get("kind") or row.get("class") or "",
                                                  "status": row.get("status") or ""})
        out = []
        for rel, fig in sorted(latest.items()):
            now = pv.hash_path(root / rel)
            if now.get("missing"):
                state = "missing"
            elif not fig["sha256"]:
                state = "not-hashed"
            else:
                state = "match" if now.get("sha256") == fig["sha256"] else "changed"
            fig = {k: v for k, v in fig.items() if k != "sha256"}
            out.append({**fig, "state": state, "notes": notes.get(rel, [])})
        return {"figures": out, "records": len(records),
                "checked": app.data.today().isoformat(),
                "test": "sha256 of each figure against the run record nf_provenance.py wrote"}

    return app.data.ttl(f"k-figures|{root}", 10.0, compute)


# ── integrity: ethics, the frozen preregistration, raw data ───────────────────────────────────

def integrity(app, ctx, query, body) -> dict:
    root = project_root(ctx)
    nf = root / ".neuroflow"
    config = app.data.project_config(root)
    ethics = frontmatter(nf / "ethics" / "status.md")
    keep = ("status", "approval_id", "expires", "ai_processing", "set_by", "set_at")
    eth = {k: text_or_none(ethics.get(k)) for k in keep}
    not_applicable = str(config.get("ethics") or "") == "not-applicable"
    confirmed = eth["set_by"] == "person"
    eth["effective"] = "not-applicable" if not_applicable else (
        None if not ethics else eth["status"] if confirmed or eth["status"] not in ("approved",) else "unconfirmed")
    eth["ai_effective"] = "not-applicable" if not_applicable else (eth["ai_processing"] if confirmed else "none")
    if eth["expires"]:
        try:
            eth["days_left"] = (date.fromisoformat(eth["expires"][:10]) - app.data.today()).days
        except ValueError:
            eth["days_left"] = None

    def verify() -> dict:
        code, data, err = run_script([str(OWN_SCRIPTS["freeze"]), "verify", "--root", str(root), "--json"], root)
        if data is None:
            return {"status": "unknown", "files": [], "findings": [], "error": err or f"freeze.py exited {code}"}
        return data

    status = frontmatter(nf / "preregistration" / "status.md")
    checked = app.data.ttl(f"k-verify|{root}", 10.0, verify)
    prereg = {k: text_or_none(status.get(k)) for k in ("status", "frozen_at", "registry", "doi", "planned_n", "set_by", "set_at")}
    prereg["verify"] = {"files": [{"path": f.get("path"), "ok": bool(f.get("ok")), "expected": (f.get("expected") or "")[:12],
                                   "actual": (f.get("actual") or "")[:12] or None} for f in checked.get("files") or []],
                        "findings": checked.get("findings") or [], "error": checked.get("error"),
                        "test": "freeze.py verify: sha256 of each frozen file against status.md",
                        "checked": app.data.today().isoformat()}
    deviations = read_text(nf / "preregistration" / "deviations.md") or ""
    prereg["deviations"] = [line.lstrip("# ").strip() for line in deviations.splitlines() if line.startswith("## ")][-50:]
    raw_roots = config.get("raw_roots") if isinstance(config.get("raw_roots"), list) else (
        [config["raw_roots"]] if isinstance(config.get("raw_roots"), str) else [])
    declared = [str(r).strip("/") for r in raw_roots if isinstance(r, str) and r.strip()]
    candidates = list(dict.fromkeys(declared + ["sourcedata", "rawdata", "raw"]))
    raw = []
    for rel in candidates:
        if ".." in rel.split("/") or rel.startswith("/") or re.match(r"^[A-Za-z]:", rel):
            continue
        exists = (root / rel).is_dir()
        if exists or rel in declared:
            raw.append({"path": rel + "/", "declared": rel in declared, "exists": exists})
    return {"ethics": eth, "preregistration": prereg,
            "raw_data": {"folders": raw, "ai_processing": eth["ai_effective"],
                         "rule": "files under raw_roots are never modified (RAW-READONLY); the app never opens them"},
            "commands": {"ethics": "/neuroflow:ethics", "preregistration": "/neuroflow:preregistration",
                         "sentinel": "/neuroflow:sentinel"}}


# ── finance: on this machine only ─────────────────────────────────────────────────────────────

def finance(app, ctx, query, body) -> dict:
    not_on_screen(ctx, "finance")
    root = project_root(ctx)
    folder = root / ".neuroflow" / "finance"
    lg = own("ledger")
    base = {"local_only": True, "note": "read on this machine only: the app never caches, syncs or exports finance",
            "command": "/neuroflow:finance"}
    files = sorted(folder.glob("expenses-*.md")) if folder.is_dir() else []
    if not files:
        return {**base, "files": [], "rows": 0, "totals": None, "budget": None, "findings": []}
    findings: list[dict] = []
    try:
        rows = lg.read_expenses(files, findings)
        report = {"by_grant": lg.total(rows, "grant"), "by_grant_category": lg.total(rows, "grant", "category"),
                  "by_grant_budget_line": lg.total(rows, "grant", "budget_line")}
        budgets = sorted(folder.glob("budget-*.md"), key=lambda p: p.stat().st_mtime)
        budget, budget_file = None, None
        if budgets:
            budget_file = budgets[-1]
            try:
                budget = lg.compare_budget(rows, lg.read_budget(budget_file, findings), findings, str(budget_file))
            except lg.UsageError as exc:
                findings.append({"file": budget_file.name, "line": 0, "message": str(exc)})
    except lg.UsageError as exc:
        raise DataError(409, str(exc)) from exc
    for f in findings:
        if isinstance(f.get("file"), str):
            f["file"] = Path(f["file"]).name
    return {**base, "files": [p.name for p in files], "rows": len(rows), "totals": report, "budget": budget,
            "budget_file": budget_file.name if budget_file else None, "findings": findings[:100],
            "test": "ledger.py totals per currency; no currency conversion"}


# ── the DOI register and release readiness ────────────────────────────────────────────────────

def doi_register(root: Path, config: dict) -> list[dict]:
    cc = own("cite_check")
    nf = root / ".neuroflow"
    cache = cc._load_cache(nf / "paper" / "doi-cache.json")
    rows: list[dict] = []

    def add(kind: str, doi, where: str) -> None:
        if not isinstance(doi, str) or not doi.strip():
            return
        match = cc.DOI_RE.search(doi)
        clean = cc.clean_doi(match.group(0)) if match else doi.strip()
        if any(r["doi"].lower() == clean.lower() and r["kind"] == kind for r in rows):
            return
        entry = cache.get(clean) or cache.get(clean.lower())
        rows.append({"kind": kind, "doi": clean, "where": where,
                     "check": cc.judge(clean, entry, [], None).label if isinstance(entry, dict) else "not checked",
                     "checked_at": entry.get("checked_at") if isinstance(entry, dict) else None})

    add("dataset", config.get("dataset_doi"), "project_config.md")
    add("code", config.get("code_doi"), "project_config.md")
    add("preregistration", frontmatter(nf / "preregistration" / "status.md").get("doi"), "preregistration/status.md")
    for path in sorted((nf / "output").glob("archive-*.md")) if (nf / "output").is_dir() else []:
        try:
            for doi, _ in cc.extract_dois(path):
                add("archive", doi, f"output/{path.name}")
        except (OSError, ValueError):
            continue
    return rows


def check(cid: str, label: str, state: str, detail: str, fix: str | None = None) -> dict:
    return {"id": cid, "label": label, "state": state, "detail": detail, "fix": fix}


def release(app, ctx, query, body) -> dict:
    """Release readiness: each check names its test and date and stands alone — never one score."""
    root = project_root(ctx)
    config = app.data.project_config(root)
    today = app.data.today().isoformat()
    integ = integrity(app, ctx, query, body)
    pap = paper(app, ctx, query, body)
    figs = figures(app, ctx, query, body)
    checks = []
    eth = integ["ethics"]
    if eth["effective"] == "not-applicable":
        checks.append(check("ethics", "Ethics approval", "ok", "ethics: not-applicable in project_config.md (set by the person)"))
    elif eth["effective"] == "approved":
        left = eth.get("days_left")
        checks.append(check("ethics", "Ethics approval", "warn" if left is not None and left < 30 else "ok",
                            "approved, set by a person" + (f", expires {eth['expires']}" if eth["expires"] else ""),
                            "/neuroflow:ethics"))
    else:
        checks.append(check("ethics", "Ethics approval", "fail",
                            "not approved by a person" if eth["effective"] else "no ethics status recorded", "/neuroflow:ethics"))
    pre = integ["preregistration"]
    bad = [f for f in pre["verify"]["findings"] if f.get("kind") in ("changed", "missing", "unconfirmed-freeze", "no-files")]
    if pre["status"] == "frozen":
        checks.append(check("prereg", "Frozen preregistration", "fail" if bad else "ok",
                            f"freeze.py verify {today}: " + ("; ".join(f"{f.get('kind')} {f.get('path')}" for f in bad[:3]) if bad
                                                             else f"{len(pre['verify']['files'])} file(s) match their frozen sha256"),
                            "/neuroflow:preregistration"))
    else:
        checks.append(check("prereg", "Frozen preregistration", "info", "not frozen (exploratory work, or not preregistered)",
                            "/neuroflow:preregistration"))
    if pap["skeleton"]["exists"]:
        gaps, slots = len(pap["gaps"]), pap["skeleton"]["open_slots"]
        checks.append(check("skeleton", "Reporting gaps (living paper)", "ok" if not gaps and not slots else "warn",
                            f"gaps.md lists {gaps} gap(s); {len(slots)} Results slot(s) without a final result"
                            + (f" ({', '.join(slots[:5])})" if slots else ""), "/neuroflow:paper --auto sync"))
    xray = pap.get("xray")
    if xray and xray["files"]:
        newest = xray["files"][-1]
        checks.append(check("xray", "X-ray findings", "warn" if newest["red_open"] else "ok",
                            f"{newest['file']}: {newest['red_open']} red and {newest['orange_open']} orange finding(s) open",
                            "/neuroflow:paper --xray"))
    cites = pap["citations"]
    if cites:
        flagged = [c for c in cites if c["status"] == "flag"]
        unchecked = [c for c in cites if c["status"] == "unchecked"]
        oldest = min((c["checked_at"] for c in cites if c["checked_at"]), default=None)
        checks.append(check("citations", "Cited DOIs", "fail" if flagged else "warn" if unchecked else "ok",
                            f"cite_check.py cache (oldest lookup {oldest}): {len(cites)} DOI(s), {len(flagged)} flagged, "
                            f"{len(unchecked)} not checked", "/neuroflow:paper --xray check"))
    if figs["figures"]:
        changed = [f for f in figs["figures"] if f["state"] in ("changed", "missing")]
        checks.append(check("figures", "Figures against their run records", "warn" if changed else "ok",
                            f"{figs['test']} ({today}): {len(figs['figures'])} figure(s), {len(changed)} changed or missing",
                            "/neuroflow:data-analyze"))
    dois = doi_register(root, config)
    for kind in ("dataset", "code"):
        has = any(d["kind"] == kind for d in dois)
        checks.append(check(f"doi-{kind}", f"{kind.capitalize()} DOI", "ok" if has else "info",
                            f"{kind}_doi recorded" if has else f"no {kind}_doi in project_config.md",
                            "/neuroflow:output --archive"))
    checks.append(check("ai-use", "AI-use statement", "ok" if pap["attribution"]["ai_use_statement"] else "info",
                        "submission/ai-use-statement.md drafted" if pap["attribution"]["ai_use_statement"]
                        else "not drafted yet (/paper --submit drafts it from the session and critic logs)",
                        "/neuroflow:paper --submit"))
    return {"checks": checks, "dois": dois, "checked": today,
            "note": "each check stands alone and names its test; there is no overall score"}


# ── opt-in items ────────────────────────────────────────────────────────────────────────────────

def optin_state(app, ctx) -> dict:
    if ctx.screen:
        return {}
    try:
        settings = app.data.settings(ctx).get("settings") or {}
    except DataError:
        return {}
    value = settings.get("knowledge_optins") if isinstance(settings, dict) else None
    return value if isinstance(value, dict) else {}


def optins(app, ctx, query, body) -> dict:
    state = optin_state(app, ctx)
    items = [{**{k: v for k, v in item.items()}, "on": state.get(item["id"]) is True} for item in OPTINS]
    return {"items": items, "screen": ctx.screen, "flowie": app.data.flowie_root().is_dir(),
            "note": "every item is off until you switch it on; whatever reaches a network service asks you again first"}


def set_optin(app, ctx, query, body) -> dict:
    not_on_screen(ctx, "the opt-ins")
    oid, on = body.get("id"), body.get("on")
    if oid not in OPTIN_IDS or not isinstance(on, bool):
        raise DataError(400, f"id must be one of {', '.join(sorted(OPTIN_IDS))} and on true or false")
    item = next(i for i in OPTINS if i["id"] == oid)
    if on and item["network"] and body.get("confirm") is not True:
        raise DataError(400, f"switching on {item['label']} needs confirm: true, after the person read that it contacts "
                             f"{item['network']}", "confirm")
    current = app.data.settings(ctx).get("settings") or {}
    optin = dict(current.get("knowledge_optins") or {}) if isinstance(current.get("knowledge_optins"), dict) else {}
    if on:
        optin[oid] = True
    else:
        optin.pop(oid, None)
    app.data.set_settings(ctx, {"settings": {**current, "knowledge_optins": optin}})
    sync = {"sync": "local", "needs_push": False}
    engine = getattr(app, "engine", None)
    if engine is not None and "flowie" in getattr(engine, "repos", {}):
        sync = engine.record("flowie", ["app/settings.json"], f"app: opt-in {oid} {'on' if on else 'off'}", None)
    app.hub.publish({"type": "settings", "level": "flowie"})
    return {"id": oid, "on": on, **sync}


def check_citations(app, ctx, query, body) -> dict:
    """Retraction alerts, run now: cite_check.py online over the manuscript, updating its DOI cache. Needs the opt-in
    and confirm: true (only DOI strings leave the machine). The run is a background job; a `project` event says done."""
    not_on_screen(ctx, "checking citations")
    root = project_root(ctx)
    if optin_state(app, ctx).get("retraction_alerts") is not True:
        raise DataError(409, "retraction alerts are off: switch them on first", "optin-off")
    if body.get("confirm") is not True:
        raise DataError(400, "a check contacts api.crossref.org and doi.org: it needs confirm: true", "confirm")
    nf = root / ".neuroflow"
    out_dir = output_path(root)
    targets = [str(p) for p in (out_dir,) if p is not None and p.exists()]
    targets += [str(p) for p in sorted((nf / "paper").glob("*.bib"))] if (nf / "paper").is_dir() else []
    if not targets:
        raise DataError(409, "no manuscript to check: the paper's output_path (paper/flow.md) names no folder here")
    with _jobs_lock:
        running = [j for j in _jobs.values() if j["root"] == str(root) and not j["done"]]
        if running:
            return {"job": running[0]["id"], "running": True}
        jid = f"cite-{int(time.time() * 1000):x}"
        job = {"id": jid, "root": str(root), "done": False, "code": None, "lines": []}
        _jobs[jid] = job
    argv = [sys.executable, str(OWN_SCRIPTS["cite_check"]), *targets, "--cache", str(nf / "paper" / "doi-cache.json"), "--json"]
    stop = threading.Event()

    def work() -> None:
        try:
            code = app.runner(argv, root, lambda line: job["lines"].append(line), stop)
        except Exception as exc:  # the person sees a failed check, never a dead server
            job["lines"].append(str(exc))
            code = 2
        job.update(done=True, code=code)
        app.hub.publish({"type": "project", "level": "project", "changed": [".neuroflow/paper/doi-cache.json"], "removed": [],
                         "job": jid, "code": code})

    threading.Thread(target=work, daemon=True, name=f"nf-{jid}").start()
    return {"job": jid, "running": True}


# ── glia: the day, a rule, and its commands ───────────────────────────────────────────────────

def glia_root(ctx) -> Path:
    root = project_root(ctx)
    if not (root / ".neuroflow" / "glia" / "rules.json").is_file():
        raise DataError(404, "glia is not set up in this project — /neuroflow:glia --add")
    return root


def glia_day(app, ctx, query, body) -> dict:
    """The 24-hour dial: the runs of the last day, the schedule slots of the next, the limits and the usage."""
    root = glia_root(ctx)
    gl = script("glia")
    now = app.data.clock()
    runs = []
    for row in jsonl_rows(root / ".neuroflow" / "glia" / "local" / "runs.jsonl"):
        ts = row.get("ts") if isinstance(row.get("ts"), (int, float)) else parse_at(row.get("at"))
        if ts is None or ts < now - DAY:
            continue
        runs.append({"at": gl.iso(ts), "ts": ts, "rule": row.get("rule"), "unit": row.get("unit"), "status": row.get("status"),
                     "minutes": row.get("minutes"), "usd": row.get("usd"), "turns": row.get("turns"),
                     "tokens": row.get("tokens"), "error": row.get("error")})
    data, _ = gl.load_rules(root)
    schedule = []
    for rule in (data or {}).get("rules") or []:
        if isinstance(rule, dict) and "schedule" in rule and isinstance(rule.get("id"), str):
            dues: set[float] = set()
            for hour in range(25):  # the slots of the next 24 hours, probed hour by hour through glia's own clock
                try:
                    _, due = gl.schedule_slot(rule, now + hour * 3600)
                except (ValueError, KeyError, TypeError, AttributeError):
                    break
                if now <= due <= now + DAY:
                    dues.add(due)
            schedule += [{"rule": rule["id"], "at": gl.iso(due), "ts": due, "enabled": bool(rule.get("enabled"))}
                         for due in sorted(dues)]
    usage = {m: round(sum(gl.metric_of(r, m) for r in runs if r.get(m) is not None or m == "runs"), 4)
             for m in ("runs", "turns", "tokens", "usd", "minutes")}
    usage["runs"] = len(runs)
    usage["failed"] = sum(1 for r in runs if r["status"] in ("failed", "limit"))
    return {"now": gl.iso(now), "now_ts": now, "runs": runs, "schedule": schedule, "usage_24h": usage}


def glia_rule(app, ctx, query, body) -> dict:
    """One rule as rules.json holds it, with this machine's state and its sha256: what the person approves."""
    root = glia_root(ctx)
    rid = q1(query, "id")
    if not isinstance(rid, str) or not RULE_ID_RE.match(rid):
        raise DataError(400, "id must be a rule id (a-z, 0-9, -)")
    gl = script("glia")
    data, error = gl.load_rules(root)
    if data is None:
        raise DataError(409, error or "rules.json cannot be read")
    rule = next((r for r in data.get("rules") or [] if isinstance(r, dict) and r.get("id") == rid), None)
    if rule is None:
        raise DataError(404, f"no rule {rid}")
    approved = read_json(root / ".neuroflow" / "glia" / "local" / "approved.json", {}) or {}
    want = gl.rule_hash(rule, data.get("limits") or [])
    have = (approved.get("rules") or {}).get(rid)
    return {"id": rid, "rule": rule, "file_limits": data.get("limits") or [], "sha256": want,
            "approved": have == want, "approved_hash": have, "errors": gl.validate_rule(rule, 0)}


def glia_action(app, ctx, query, body) -> dict:
    """pause | resume | approve | stop, through glia.py (its one executable home)."""
    not_on_screen(ctx, "changing glia")
    root = glia_root(ctx)
    action = body.get("action")
    rule = body.get("rule")
    machine = body.get("machine") is True
    if action not in ("pause", "resume", "approve", "stop"):
        raise DataError(400, "action must be pause, resume, approve or stop")
    if rule is not None and (not isinstance(rule, str) or not RULE_ID_RE.match(rule)):
        raise DataError(400, "rule must be a rule id (a-z, 0-9, -)")
    argv = [str(GLIA), action, "--project", str(root), "--json", "--home", str(app.home)]
    if action == "approve":
        if body.get("confirm") is not True:
            raise DataError(400, "approving runs a rule on this machine: it needs confirm: true after the person saw "
                                 "the rule", "confirm")
        argv += ["--rule", rule] if rule else ["--all"]
    elif action in ("pause", "resume"):
        if machine:
            argv.append("--machine")
        elif rule:
            argv += ["--rule", rule]
        if action == "resume" and body.get("retry_failed") is True:
            argv.append("--retry-failed")
    elif action == "stop" and machine:
        argv = [str(GLIA), "stop", "--json", "--home", str(app.home)]
    code, data, err = run_script(argv, root)
    if code == 2 or data is None and code != 0:
        raise DataError(409, err or f"glia.py {action} failed (exit {code})")
    ttl = getattr(app.data, "_ttl_cache", None)
    if isinstance(ttl, dict):
        with app.data._lock:
            ttl.pop(f"glia|{root}", None)  # the next GET /api/glia reads the new state
    app.hub.publish({"type": "glia", "level": "project", "changed": ["glia/local/state.json"], "removed": []})
    return {"action": action, "rule": rule, "machine": machine, "code": code, "result": data or {}}


ROUTES = {
    ("GET", "/api/knowledge/decisions"): decisions,
    ("GET", "/api/knowledge/paper"): paper,
    ("GET", "/api/knowledge/figures"): figures,
    ("GET", "/api/knowledge/integrity"): integrity,
    ("GET", "/api/knowledge/finance"): finance,
    ("GET", "/api/knowledge/release"): release,
    ("GET", "/api/knowledge/optins"): optins,
    ("POST", "/api/knowledge/optins"): set_optin,
    ("POST", "/api/knowledge/citations/check"): check_citations,
    ("GET", "/api/wiki/review"): consolidation,
    ("POST", "/api/wiki/review"): review_card,
    ("GET", "/api/glia/day"): glia_day,
    ("GET", "/api/glia/rule"): glia_rule,
    ("POST", "/api/glia/action"): glia_action,
}
