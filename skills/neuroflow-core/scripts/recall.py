#!/usr/bin/env python3
"""recall.py: a local full-text index over neuroflow memory (neuroflow-core → Recall index).

What it indexes, chunked by Markdown heading (each reasoning-log line is a record of its own):

  project  .neuroflow/ Markdown of the current project and its reasoning/*.jsonl lines, the project wiki
  flowie   ~/.neuroflow/flowie/: wiki/, ideas.md, ideas-inbox.md, tasks/, notes/
  hive     ~/.neuroflow/hives/{name}/: wiki/, tasks/, meetings/, hive.md (directions), ideas.md

It never indexes review/, paper/xray-*, wiki/.pending/, fails/, the flowie's wellbeing/ and profile.md,
or raw data (any raw/, rawdata/ or sourcedata/ folder): one allowlist (SOURCES) and one exclusion list
(NEVER), both held by the tests.

The index is derived data in ~/.neuroflow/index/recall.sqlite (local tier: never committed, never
exported, never shared) and can be deleted at any time; `build` makes it again. Every query first
brings it up to date (file mtime and size, then the content hash; deleted files drop out), so it is
always as fresh as the files.

Engine: SQLite FTS5 from the standard library, two tables whose scores are merged:
  words    unicode61 with diacritics removed, plus the porter stemmer (English inflection)
  trigram  substrings of folded text (no case, no diacritics): inflected words in any language

subcommands:
  build                         index from scratch (the current project, the flowie, every hive clone)
  update                        index what changed since the last run
  query "TEXT" [--scope all|project|flowie|hive] [--k 8] [--max-chars N] [--min-score F]
               [--min-terms N] [--no-update | --update-ms N]
                                the best chunks, best first. --scope project or hive keeps the person's
                                flowie out of anything bound for a team; all = this project, the flowie
                                and the hives (never another project's memory)
  stats                         size, chunk counts, last build and update, FTS5 availability

common options: --project DIR (default: found by walking up from the working directory), --home DIR
(stands in for the home folder), --index FILE, --backend fts (the only backend so far), --json

exit codes: 0 done (query: at least one hit) · 1 query found nothing · 2 usage or runtime error,
including a Python whose SQLite lacks FTS5 (callers then fall back to reading flow.md and grep)
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import sqlite3
import sys
import time
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

SCHEMA = 1
BACKENDS = ("fts",)
MAX_FILE_BYTES = 2_000_000
MAX_CHUNK = 3000
MAX_TERMS = 32
CANDIDATES = 60
RRF_K = 60
COMMON_SHARE = 0.3  # a term in more than this share of the chunks says nothing about a chunk

# What each level indexes, relative to its root: a path matches when it equals an entry or lies below an
# entry ending in "/". The project indexes all of its .neuroflow/ Markdown and reasoning lines.
SOURCES: dict[str, tuple[str, ...]] = {
    "project": ("",),
    "flowie": ("wiki/", "ideas.md", "ideas-inbox.md", "tasks/", "notes/"),
    "hive": ("wiki/", "tasks/", "meetings/", "hive.md", "ideas.md"),
}

# What is never indexed, whatever SOURCES says (paths relative to the level's root, forward slashes).
NEVER: dict[str, re.Pattern[str]] = {
    "project": re.compile(r"^(review/|paper/xray-|wiki/\.pending/|fails/|flowie/|glia/local/)"),
    "flowie": re.compile(r"^(wellbeing/|profile\.md$|wiki/\.pending/)"),
    "hive": re.compile(r"^(wiki/\.pending/|members\.md$)"),
}
# Raw data and tooling at any depth, at every level.
NEVER_ANYWHERE = re.compile(r"(^|/)(raw|rawdata|sourcedata|\.git|\.obsidian|node_modules|__pycache__)(/|$)")

# The project's local-tier paths (neuroflow-core → Sharing tiers); everything else in the project is team tier.
LOCAL_TIER = re.compile(r"^(sessions/|integrations\.json$)")

HEADING = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
FENCE = re.compile(r"^\s*(```|~~~)")
FRONTMATTER = re.compile(r"\A---\r?\n(.*?)\r?\n---\s*(\r?\n|\Z)", re.S)
TERM = re.compile(r"\w+", re.UNICODE)


class UsageError(Exception):
    pass


# ── text ─────────────────────────────────────────────────────────────────────────────────────────


def fold(text: str) -> str:
    """Lower case without diacritics: what the trigram table stores and is asked."""
    if text.isascii():
        return text.lower()
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(ch for ch in decomposed if not unicodedata.combining(ch)).casefold()


def fold_with_map(text: str) -> tuple[str, list[int]]:
    """fold(), plus for each folded character the index of the character it came from."""
    if text.isascii():
        return text.lower(), list(range(len(text)))
    out: list[str] = []
    where: list[int] = []
    for index, ch in enumerate(text):
        piece = fold(ch)
        out.append(piece)
        where.extend([index] * len(piece))
    return "".join(out), where


def stem(term: str) -> str:
    """A prefix that survives inflection in most languages: the whole of a short word, else about 70 % of it."""
    return term if len(term) <= 4 else term[: max(4, math.ceil(len(term) * 0.7))]


def query_terms(text: str) -> list[str]:
    """Distinct folded words of three or more characters, in order, at most MAX_TERMS."""
    seen: list[str] = []
    for match in TERM.finditer(fold(text)):
        word = match.group(0).strip("_")
        if len(word) >= 3 and word not in seen:
            seen.append(word)
        if len(seen) >= MAX_TERMS:
            break
    return seen


def chunk_markdown(text: str, fallback_title: str) -> list[tuple[str, int, str]]:
    """(heading, line, body) per heading section; the part before the first heading takes the file's title."""
    title = fallback_title
    front = FRONTMATTER.match(text)
    lines = text.splitlines()
    if front:
        found = re.search(r"^title:\s*(.+)$", front.group(1), re.M)
        if found:
            title = found.group(1).strip().strip("\"'")
    sections: list[tuple[str, int, list[str]]] = [(title, 1, [])]
    in_fence = False
    for number, line in enumerate(lines, start=1):
        if FENCE.match(line):
            in_fence = not in_fence
        heading = None if in_fence else HEADING.match(line)
        if heading:
            sections.append((heading.group(2).strip() or title, number, []))
        else:
            sections[-1][2].append(line)
    out: list[tuple[str, int, str]] = []
    for heading, line, body in sections:
        joined = "\n".join(body).strip()
        if not joined:
            continue  # a heading with nothing under it (a title above its sections)
        for part, piece in enumerate(split_long(joined)):
            out.append((heading if part == 0 else f"{heading} ({part + 1})", line, piece))
    if not out and len(sections) > 1:
        out.append((sections[1][0], sections[1][1], ""))  # a file that is only a heading still has a record
    return out


def split_long(text: str) -> list[str]:
    """A section longer than MAX_CHUNK in pieces at paragraph boundaries (a heading with no body stays one)."""
    if len(text) <= MAX_CHUNK:
        return [text]
    pieces: list[str] = []
    current = ""
    for paragraph in re.split(r"\n\s*\n", text):
        while len(paragraph) > MAX_CHUNK:
            if current:
                pieces.append(current)
                current = ""
            pieces.append(paragraph[:MAX_CHUNK])
            paragraph = paragraph[MAX_CHUNK:]
        if current and len(current) + len(paragraph) + 2 > MAX_CHUNK:
            pieces.append(current)
            current = paragraph
        else:
            current = f"{current}\n\n{paragraph}" if current else paragraph
    if current:
        pieces.append(current)
    return pieces


def chunk_jsonl(text: str) -> list[tuple[str, int, str]]:
    """One record per reasoning-log line: the statement is its heading, the reasoning and source its body."""
    out: list[tuple[str, int, str]] = []
    for number, line in enumerate(text.splitlines(), start=1):
        if not line.strip():
            continue
        try:
            entry = json.loads(line)
        except ValueError:
            entry = None
        if isinstance(entry, dict):
            statement = str(entry.get("statement", "")).strip()
            body = "\n".join(str(entry.get(key, "")).strip() for key in ("reasoning", "source", "at") if entry.get(key))
            out.append((statement[:200] or f"entry {number}", number, body[:MAX_CHUNK]))
        else:
            out.append((f"line {number}", number, line.strip()[:MAX_CHUNK]))
    return out


# ── what to index ────────────────────────────────────────────────────────────────────────────────


def is_indexed(level: str, rel: str) -> bool:
    """Whether a file (path relative to its level's root) is indexed: one rule for build, update and the tests."""
    rel = rel.replace("\\", "/").lstrip("/")
    if NEVER_ANYWHERE.search(rel) or NEVER[level].search(rel):
        return False
    allowed = any(rel == entry or (entry.endswith("/") and rel.startswith(entry)) or entry == "" for entry in SOURCES[level])
    if not allowed:
        return False
    if rel.endswith(".md"):
        return True
    return level == "project" and rel.startswith("reasoning/") and rel.endswith(".jsonl")


def tier_of(level: str, rel: str) -> str:
    if level == "flowie":
        return "flowie"
    if level == "project" and LOCAL_TIER.search(rel):
        return "local"
    return "team"


def walk(root: Path) -> list[tuple[str, os.stat_result]]:
    """Every file below root as (relative path, stat), without following links into other folders."""
    found: list[tuple[str, os.stat_result]] = []
    top = str(root)
    cut = len(top) + 1
    stack = [top]
    while stack:
        folder = stack.pop()
        try:
            entries = list(os.scandir(folder))
        except OSError:
            continue
        for entry in entries:
            try:
                rel = entry.path[cut:].replace("\\", "/")
                if entry.is_dir(follow_symlinks=False):
                    if not NEVER_ANYWHERE.search(rel + "/"):
                        stack.append(entry.path)
                elif entry.is_file(follow_symlinks=False):
                    found.append((rel, entry.stat(follow_symlinks=False)))
            except OSError:
                continue
    return found


def find_project(start: Path, home: Path) -> Path | None:
    """The first folder upward whose .neuroflow/ holds project_config.md; never the home folder, never past a git root."""
    start = start.resolve()
    home_key = os.path.normcase(str(home.resolve()))
    for folder in [start, *start.parents]:
        if os.path.normcase(str(folder)) == home_key:
            return None
        if (folder / ".neuroflow" / "project_config.md").is_file():
            return folder
        if (folder / ".git").exists():
            return None
    return None


def sources(project: Path | None, home: Path) -> list[tuple[str, str, Path]]:
    """(level, source key, root folder) for every root this machine indexes."""
    out: list[tuple[str, str, Path]] = []
    if project is not None:
        out.append(("project", project.resolve().as_posix(), project / ".neuroflow"))
    flowie = home / ".neuroflow" / "flowie"
    if flowie.is_dir():
        out.append(("flowie", "flowie", flowie))
    hives = home / ".neuroflow" / "hives"
    if hives.is_dir():
        for hive in sorted(hives.iterdir()):
            if hive.is_dir():
                out.append(("hive", f"hive/{hive.name}", hive))
    return out


def shown_path(level: str, source: str, rel: str) -> str:
    if level == "project":
        return f".neuroflow/{rel}"
    if level == "flowie":
        return f"~/.neuroflow/flowie/{rel}"
    return f"~/.neuroflow/hives/{source.split('/', 1)[1]}/{rel}"


# ── the database ─────────────────────────────────────────────────────────────────────────────────


def fts5_available() -> bool:
    try:
        con = sqlite3.connect(":memory:")
        con.execute("CREATE VIRTUAL TABLE probe USING fts5(x)")
        con.close()
        return True
    except sqlite3.Error:
        return False


def trigram_available() -> bool:
    try:
        con = sqlite3.connect(":memory:")
        con.execute("CREATE VIRTUAL TABLE probe USING fts5(x, tokenize='trigram')")
        con.close()
        return True
    except sqlite3.Error:
        return False


def connect(index: Path, busy_s: float = 2.0) -> sqlite3.Connection:
    index.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(str(index), timeout=busy_s)
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA synchronous=NORMAL")
    con.execute("PRAGMA foreign_keys=ON")
    version = con.execute("PRAGMA user_version").fetchone()[0]
    if version != SCHEMA:
        drop(con)
        create(con)
    return con


def drop(con: sqlite3.Connection) -> None:
    for table in ("fts_words", "fts_tri", "chunks", "files", "meta"):
        con.execute(f"DROP TABLE IF EXISTS {table}")
    con.execute("PRAGMA user_version=0")
    con.commit()


def create(con: sqlite3.Connection) -> None:
    con.executescript(
        """
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS files (
            id INTEGER PRIMARY KEY, level TEXT NOT NULL, source TEXT NOT NULL, rel TEXT NOT NULL,
            mtime_ns INTEGER NOT NULL, size INTEGER NOT NULL, hash TEXT NOT NULL, UNIQUE (source, rel));
        CREATE TABLE IF NOT EXISTS chunks (
            id INTEGER PRIMARY KEY, file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
            level TEXT NOT NULL, tier TEXT NOT NULL, source TEXT NOT NULL, path TEXT NOT NULL,
            heading TEXT NOT NULL, line INTEGER NOT NULL, text TEXT NOT NULL, hash TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS chunks_file ON chunks(file_id);
        CREATE VIRTUAL TABLE IF NOT EXISTS fts_words USING fts5(heading, text, tokenize='porter unicode61 remove_diacritics 2');
        """
    )
    if trigram_available():
        con.execute("CREATE VIRTUAL TABLE IF NOT EXISTS fts_tri USING fts5(heading, text, tokenize='trigram')")
    con.execute(f"PRAGMA user_version={SCHEMA}")
    con.commit()


def has_trigram(con: sqlite3.Connection) -> bool:
    return con.execute("SELECT 1 FROM sqlite_master WHERE name='fts_tri'").fetchone() is not None


def set_meta(con: sqlite3.Connection, key: str, value: str) -> None:
    con.execute("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))


def get_meta(con: sqlite3.Connection, key: str) -> str | None:
    row = con.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return None if row is None else row[0]


def forget_file(con: sqlite3.Connection, file_id: int, trigram: bool) -> None:
    ids = [row[0] for row in con.execute("SELECT id FROM chunks WHERE file_id=?", (file_id,))]
    for chunk_id in ids:
        con.execute("DELETE FROM fts_words WHERE rowid=?", (chunk_id,))
        if trigram:
            con.execute("DELETE FROM fts_tri WHERE rowid=?", (chunk_id,))
    con.execute("DELETE FROM chunks WHERE file_id=?", (file_id,))
    con.execute("DELETE FROM files WHERE id=?", (file_id,))


def index_file(con: sqlite3.Connection, level: str, source: str, rel: str, data: bytes, info: os.stat_result, digest: str, trigram: bool) -> int:
    text = data.decode("utf-8", errors="replace")
    pieces = chunk_jsonl(text) if rel.endswith(".jsonl") else chunk_markdown(text, Path(rel).stem)
    cur = con.execute(
        "INSERT INTO files(level, source, rel, mtime_ns, size, hash) VALUES (?, ?, ?, ?, ?, ?)",
        (level, source, rel, info.st_mtime_ns, info.st_size, digest),
    )
    file_id = cur.lastrowid
    tier = tier_of(level, rel)
    path = shown_path(level, source, rel)
    for heading, line, body in pieces:
        chunk_hash = sha256(f"{heading}\n{body}".encode("utf-8"))[:16]
        cur = con.execute(
            "INSERT INTO chunks(file_id, level, tier, source, path, heading, line, text, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (file_id, level, tier, source, path, heading, line, body, chunk_hash),
        )
        con.execute("INSERT INTO fts_words(rowid, heading, text) VALUES (?, ?, ?)", (cur.lastrowid, heading, body))
        if trigram:
            con.execute("INSERT INTO fts_tri(rowid, heading, text) VALUES (?, ?, ?)", (cur.lastrowid, fold(heading), fold(body)))
    return len(pieces)


def refresh(con: sqlite3.Connection, project: Path | None, home: Path, deadline: float | None = None) -> dict:
    """Brings the index up to date with the files: new, changed (mtime or size, then hash) and deleted.

    With a deadline (time.perf_counter()), it stops at the first file past it and keeps what it did: each file is
    replaced whole, so the index stays consistent, and the next run goes on (`partial` says it stopped early)."""
    trigram = has_trigram(con)
    counts = {"added": 0, "changed": 0, "removed": 0, "unchanged": 0, "chunks": 0, "partial": False}
    roots = sources(project, home)
    live = {source for _, source, _ in roots}
    # Sources of this machine that are gone: a flowie or hive clone removed, a project folder deleted or moved.
    for (source, level) in con.execute("SELECT DISTINCT source, level FROM files").fetchall():
        gone = (level == "project" and not (Path(source) / ".neuroflow" / "project_config.md").is_file()) or (level != "project" and source not in live)
        if gone:
            for (file_id,) in con.execute("SELECT id FROM files WHERE source=?", (source,)).fetchall():
                forget_file(con, file_id, trigram)
                counts["removed"] += 1
    for level, source, root in roots:
        known = {rel: (file_id, mtime, size, digest) for file_id, rel, mtime, size, digest in con.execute(
            "SELECT id, rel, mtime_ns, size, hash FROM files WHERE source=?", (source,))}
        seen: set[str] = set()
        for rel, info in walk(root):
            if not is_indexed(level, rel) or info.st_size > MAX_FILE_BYTES:
                continue
            seen.add(rel)
            old = known.get(rel)
            if old is not None and old[1] == info.st_mtime_ns and old[2] == info.st_size:
                counts["unchanged"] += 1
                continue
            if deadline is not None and time.perf_counter() > deadline:
                counts["partial"] = True
                break
            try:
                data = (root / rel).read_bytes()
            except OSError:
                continue
            digest = sha256(data)
            if old is not None and old[3] == digest:
                con.execute("UPDATE files SET mtime_ns=?, size=? WHERE id=?", (info.st_mtime_ns, info.st_size, old[0]))
                counts["unchanged"] += 1
                continue
            if old is not None:
                forget_file(con, old[0], trigram)
            counts["chunks"] += index_file(con, level, source, rel, data, info, digest, trigram)
            counts["changed" if old is not None else "added"] += 1
        if counts["partial"]:
            break
        for rel, (file_id, *_rest) in known.items():
            if rel not in seen:
                forget_file(con, file_id, trigram)
                counts["removed"] += 1
    if not counts["partial"]:
        set_meta(con, "updated_at", now_iso())
    con.commit()
    return counts


def sha256(data: bytes) -> str:
    """Imported on first use: a query with nothing to re-index never pays for hashlib."""
    import hashlib

    return hashlib.sha256(data).hexdigest()


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


# ── query ────────────────────────────────────────────────────────────────────────────────────────


def scope_clause(scope: str, project: Path | None) -> tuple[str, list[str]]:
    key = project.resolve().as_posix() if project is not None else None
    if scope == "project":
        return ("c.level='project' AND c.source=?", [key or ""])
    if scope == "flowie":
        return ("c.level='flowie'", [])
    if scope == "hive":
        return ("c.level='hive'", [])
    if key is None:
        return ("c.level IN ('flowie','hive')", [])
    return ("((c.level='project' AND c.source=?) OR c.level IN ('flowie','hive'))", [key])


def quoted(term: str) -> str:
    return '"' + term.replace('"', '""') + '"'


def ranked(con: sqlite3.Connection, table: str, match: str, where: str, params: list[str]) -> list[int]:
    sql = (f"SELECT c.id FROM {table} JOIN chunks c ON c.id = {table}.rowid "
           f"WHERE {table} MATCH ? AND {where} ORDER BY bm25({table}) LIMIT ?")
    try:
        return [row[0] for row in con.execute(sql, [match, *params, CANDIDATES])]
    except sqlite3.OperationalError:
        return []


def informative(con: sqlite3.Connection, terms: list[str]) -> dict[str, float]:
    """The terms that say something about a chunk, each with its weight (inverse document frequency).

    A term in more than COMMON_SHARE of all chunks says nothing and is left out (all of them are kept when
    every term is that common); a small index (under 20 chunks) weighs every term the same."""
    total = con.execute("SELECT count(*) FROM chunks").fetchone()[0]
    if total < 20:
        return {term: 1.0 for term in terms}
    weights: dict[str, float] = {}
    for term in terms:
        try:
            df = con.execute("SELECT count(*) FROM fts_words WHERE fts_words MATCH ?", (quoted(term),)).fetchone()[0]
        except sqlite3.OperationalError:
            df = 0
        if df / total <= COMMON_SHARE:
            weights[term] = math.log((total + 1) / (df + 0.5))
    return weights or {term: 1.0 for term in terms}


def snippet(heading: str, text: str, terms: list[str], budget: int) -> str:
    flat = re.sub(r"\s+", " ", text).strip()
    if len(flat) <= budget:
        return flat
    folded, where = fold_with_map(flat)
    hits = [folded.find(stem(term)) for term in terms]
    hits = [hit for hit in hits if hit >= 0]
    start = where[min(hits)] if hits else 0
    start = max(0, start - budget // 4)
    if start > 0:
        space = flat.find(" ", start)
        start = space + 1 if 0 <= space < start + 20 else start
    piece = flat[start:start + budget - 2].rsplit(" ", 1)[0] if start + budget - 2 < len(flat) else flat[start:]
    return ("…" if start > 0 else "") + piece + ("…" if start + len(piece) < len(flat) else "")


def search(con: sqlite3.Connection, text: str, scope: str, project: Path | None, k: int, max_chars: int | None,
           min_score: float, min_terms: int) -> list[dict]:
    terms = query_terms(text)
    if not terms:
        return []
    where, params = scope_clause(scope, project)
    words = ranked(con, "fts_words", " OR ".join(quoted(term) for term in terms), where, params)
    tri = ranked(con, "fts_tri", " OR ".join(quoted(stem(term)) for term in terms if len(stem(term)) >= 3), where, params) if has_trigram(con) else []
    fused: dict[int, dict] = {}
    for via, ids in (("words", words), ("trigram", tri)):
        for rank, chunk_id in enumerate(ids, start=1):
            entry = fused.setdefault(chunk_id, {"rrf": 0.0, "via": []})
            entry["rrf"] += 1.0 / (RRF_K + rank)
            entry["via"].append(via)
    if not fused:
        return []
    useful = informative(con, terms)
    rows = {row[0]: row for row in con.execute(
        f"SELECT id, level, tier, source, path, heading, line, text FROM chunks WHERE id IN ({','.join('?' * len(fused))})", list(fused))}
    hits: list[dict] = []
    best_rrf = 2.0 / (RRF_K + 1)
    for chunk_id, entry in fused.items():
        row = rows.get(chunk_id)
        if row is None:
            continue
        _, level, tier, source, path, heading, line, body = row
        haystack = fold(f"{heading}\n{body}")
        matched = [term for term in useful if stem(term) in haystack]
        coverage = sum(useful[term] for term in matched) / sum(useful.values())
        score = round(0.7 * coverage + 0.3 * min(1.0, entry["rrf"] / best_rrf), 3)
        if score < min_score or len(matched) < min(min_terms, len(useful)):
            continue
        hits.append({"level": level, "tier": tier, "path": path, "line": line, "heading": heading,
                     "score": score, "matched": len(matched), "terms": len(useful), "via": entry["via"],
                     "_text": body, "_rrf": entry["rrf"], "_matched": matched})
    hits.sort(key=lambda hit: (-hit["score"], -hit["_rrf"], hit["path"], hit["line"]))
    # One hit per section (the parts of a long section share its line) and at most two per file.
    kept: list[dict] = []
    for hit in hits:
        same_file = [other for other in kept if other["path"] == hit["path"]]
        if len(same_file) >= 2 or any(other["line"] == hit["line"] for other in same_file):
            continue
        kept.append(hit)
        if len(kept) >= k:
            break
    hits = kept
    per = max(80, (max_chars // max(1, len(hits))) if max_chars else 400)
    for hit in hits:
        hit["snippet"] = snippet(hit["heading"], hit.pop("_text"), hit.pop("_matched"), per)
        hit.pop("_rrf")
    return hits


# ── commands ─────────────────────────────────────────────────────────────────────────────────────


def stats(con: sqlite3.Connection, index: Path) -> dict:
    size = sum(path.stat().st_size for path in (index, Path(f"{index}-wal"), Path(f"{index}-shm")) if path.exists())
    levels = {level: count for level, count in con.execute("SELECT level, count(*) FROM chunks GROUP BY level")}
    return {
        "index": str(index),
        "bytes": size,
        "files": con.execute("SELECT count(*) FROM files").fetchone()[0],
        "chunks": sum(levels.values()),
        "by_level": levels,
        "built_at": get_meta(con, "built_at"),
        "updated_at": get_meta(con, "updated_at"),
        "fts5": True,
        "trigram": has_trigram(con),
        "sqlite": sqlite3.sqlite_version,
        "backend": "fts",
    }


def utf8_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except (ValueError, OSError):
                pass


def parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--project", help="project root or a folder inside it (default: walk up from the working directory)")
    common.add_argument("--home", help="the folder that holds .neuroflow/ (default: your home folder)")
    common.add_argument("--index", help="the index file (default: <home>/.neuroflow/index/recall.sqlite)")
    common.add_argument("--backend", default="fts", help="the search backend; only fts exists so far")
    common.add_argument("--json", action="store_true", help="machine-readable output")
    top = argparse.ArgumentParser(description=__doc__.splitlines()[0], formatter_class=argparse.RawDescriptionHelpFormatter,
                                  epilog="\n".join(__doc__.splitlines()[1:]))
    sub = top.add_subparsers(dest="command", required=True)
    sub.add_parser("build", parents=[common], help="index from scratch")
    sub.add_parser("update", parents=[common], help="index what changed")
    query = sub.add_parser("query", parents=[common], help="search the index")
    query.add_argument("text")
    query.add_argument("--scope", choices=("all", "project", "flowie", "hive"), default="all")
    query.add_argument("--k", type=int, default=8, help="at most this many hits (default 8)")
    query.add_argument("--max-chars", type=int, help="snippet budget for all hits together (default 400 per hit)")
    query.add_argument("--min-score", type=float, default=0.0, help="drop hits below this merged score, 0 to 1")
    query.add_argument("--min-terms", type=int, default=1, help="drop hits that match fewer informative query words")
    query.add_argument("--no-update", action="store_true", help="search the index as it is, without updating it first")
    query.add_argument("--update-ms", type=int, help="spend at most this long updating before the search; the rest waits for the next run")
    sub.add_parser("stats", parents=[common], help="index size and state")
    return top


def main(argv: list[str] | None = None) -> int:
    utf8_stdio()
    try:
        args = parser().parse_args(argv)
    except SystemExit as exc:
        return 0 if exc.code == 0 else 2
    if args.backend not in BACKENDS:
        print(f"backend {args.backend!r} is not available; only fts exists so far", file=sys.stderr)
        return 2
    if not fts5_available():
        message = f"this Python's SQLite ({sqlite3.sqlite_version}) has no FTS5: the recall index cannot run here — fall back to flow.md and grep"
        print(json.dumps({"error": "fts5-missing", "message": message}) if args.json else message, file=sys.stdout if args.json else sys.stderr)
        return 2
    try:
        home = Path(args.home) if args.home else Path.home()
    except RuntimeError:
        print("no home folder could be determined; pass --home", file=sys.stderr)
        return 2
    index = Path(args.index) if args.index else home / ".neuroflow" / "index" / "recall.sqlite"
    start = Path(args.project) if args.project else Path.cwd()
    project = find_project(start, home) if start.exists() else None
    started = time.perf_counter()
    try:
        # A query waits only briefly for another process's update and then searches what is there.
        con = connect(index, 0.1 if args.command == "query" else 5.0)
        if args.command == "build":
            drop(con)
            create(con)
            counts = refresh(con, project, home)
            set_meta(con, "built_at", now_iso())
            con.commit()
            result = {"command": "build", "project": project.as_posix() if project else None, **counts, **stats(con, index)}
        elif args.command == "update":
            counts = refresh(con, project, home)
            result = {"command": "update", "project": project.as_posix() if project else None, **counts, **stats(con, index)}
        elif args.command == "stats":
            result = {"command": "stats", **stats(con, index)}
        else:
            updated: dict | str = "skipped"
            if not args.no_update:
                try:
                    deadline = started + args.update_ms / 1000 if args.update_ms is not None else None
                    updated = refresh(con, project, home, deadline)
                except sqlite3.OperationalError as exc:  # another process is writing: search what is there
                    con.rollback()
                    updated = f"skipped: {exc}"
            hits = search(con, args.text, args.scope, project, max(1, args.k), args.max_chars, args.min_score, max(1, args.min_terms))
            result = {"command": "query", "query": args.text, "scope": args.scope, "backend": "fts",
                      "project": project.as_posix() if project else None, "updated": updated, "hits": hits}
        con.close()
    except sqlite3.Error as exc:
        hint = "another process is updating it; try again" if "locked" in str(exc) else f"delete {index} and run build"
        print(f"recall index error: {exc} — {hint}", file=sys.stderr)
        return 2
    result["ms"] = round((time.perf_counter() - started) * 1000)
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=1))
    else:
        print_human(result)
    if args.command == "query":
        return 0 if result["hits"] else 1
    return 0


def print_human(result: dict) -> None:
    if result["command"] == "query":
        if not result["hits"]:
            print(f"no hits for {result['query']!r} (scope {result['scope']})")
        for hit in result["hits"]:
            print(f"{hit['score']:.2f}  {hit['path']}:{hit['line']}  › {hit['heading']}  [{hit['level']}, {hit['tier']}]")
            print(f"      {hit['snippet']}")
        return
    if result["command"] in ("build", "update"):
        print(f"{result['command']}: {result['added']} added, {result['changed']} changed, {result['removed']} removed, "
              f"{result['unchanged']} unchanged ({result['ms']} ms)")
    print(f"index {result['index']}: {result['chunks']} chunks from {result['files']} files, {result['bytes'] / 1024:.0f} KiB; "
          f"built {result['built_at'] or 'never'}, updated {result['updated_at'] or 'never'}; "
          f"FTS5 yes, trigram {'yes' if result['trigram'] else 'no'} (SQLite {result['sqlite']})")


if __name__ == "__main__":
    sys.exit(main())
