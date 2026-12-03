#!/usr/bin/env python3
"""neuroflow news — what changed in each release, from the plugin's own docs/changelog.md.

Reads the changelog that ships with the running plugin, never the network. Every entry is a `## X.Y.Z` heading;
from 0.2.32 on, its first line is `**In short:** …` and may be followed by `**Try:** …` (repo check V17).
Versions compare number by number (0.2.10 is newer than 0.2.9).

Modes (one at a time):
    (none)            the entries the person has not seen: newer than `news_seen` in ~/.neuroflow/user.yaml, up to
                      the running version; without `news_seen`, the running version's entry
    --version X.Y.Z   one entry
    --since X.Y.Z     every entry newer than X.Y.Z, up to the running version
    --all             every entry
    --state           the what's-new notice (neuroflow-core → Command lifecycle): whether it is due and its line.
                      It is due for 3 days from the installation (the mtime of the plugin's .claude-plugin/plugin.json;
                      without a usable mtime, the day in `news_since`), until the person has seen this version's news
                      (`news_seen`). A person new to neuroflow gets no notice.
                      With --write it records what the state needs: `news_seen` for a new person (so the next update
                      shows), `news_since` when the notice starts without a usable installation time.

    --mark-seen       also record `news_seen` = the running version (what /news does after showing the news)

`--write` and `--mark-seen` write only `news_seen` and `news_since` into ~/.neuroflow/user.yaml, merged: every other
line of the file stays as it is.

Exit codes: listing: 0 entries shown, 1 none matched (an unknown version, nothing new), 2 usage or runtime error.
--state: 0 no notice, 1 the notice is due, 2 usage or runtime error.
Standard library only.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parents[2]

WINDOW = timedelta(days=3)
#: The first version whose changelog entry must open with an **In short:** line (repo check V17).
IN_SHORT_FROM = "0.2.32"

_HEADING_RE = re.compile(r"^##[ \t]+(.*?)[ \t]*#*[ \t]*$")
_VERSION_RE = re.compile(r"^v?(\d+(?:\.\d+)+)\b")
_IN_SHORT_RE = re.compile(r"^\*\*In short:\*\*[ \t]*(.*)$")
_TRY_RE = re.compile(r"^\*\*Try:\*\*[ \t]*(.*)$")
_BULLET_RE = re.compile(r"^[-*][ \t]+(.*)$")
_LINK_RE = re.compile(r"\]\((?!https?:|mailto:|#|/)([^)\s]+?\.md)(#[^)\s]*)?\)")
_KEY_RE = re.compile(r"^([A-Za-z_][\w-]*):(?:[ \t]+(.*?))?[ \t]*$")
_DATE_RE = re.compile(r"\b(\d{4}-\d{2}-\d{2})\b")


# ── versions ────────────────────────────────────────────────────────────────────────────────────

def version_key(version: str) -> tuple[int, ...]:
    """`0.2.10` → (0, 2, 10): versions compare number by number, never as text."""
    return tuple(int(part) if part.isdigit() else 0 for part in re.split(r"[.\-+]", str(version).strip().lstrip("v")))


def compare(a: str, b: str) -> int:
    ka, kb = version_key(a), version_key(b)
    width = max(len(ka), len(kb))
    ka, kb = ka + (0,) * (width - len(ka)), kb + (0,) * (width - len(kb))
    return (ka > kb) - (ka < kb)


def is_version(text: str) -> bool:
    return bool(re.fullmatch(r"v?\d+(?:\.\d+)+", str(text).strip()))


# ── the changelog ───────────────────────────────────────────────────────────────────────────────

def parse_changelog(text: str) -> list[dict]:
    """Every `## X.Y.Z` entry, newest first as written: version, in_short, try, intro, bullets, body.

    `intro` is the prose before the first bullet (other than the In short and Try lines); a bullet's wrapped lines are
    joined to it. A `##` heading that names no version ends the entry before it and starts none.
    """
    entries: list[dict] = []
    current: dict | None = None
    lines: list[str] = []

    def close() -> None:
        if current is not None:
            fill(current, lines)
            entries.append(current)

    in_code = False
    for raw in text.replace("\r\n", "\n").split("\n"):
        if raw.lstrip().startswith("```"):
            in_code = not in_code
        heading = None if in_code else _HEADING_RE.match(raw)
        if heading and not raw.startswith("###"):
            close()
            current, lines = None, []
            found = _VERSION_RE.match(heading.group(1))
            if found:
                current = {"version": found.group(1)}
            continue
        if current is not None:
            lines.append(raw)
    close()
    return entries


def fill(entry: dict, lines: list[str]) -> None:
    body = "\n".join(lines).strip("\n")
    entry.update({"in_short": None, "try": None, "intro": "", "bullets": [], "body": body})
    intro: list[str] = []
    bullets: list[str] = []
    first = True
    for line in lines:
        stripped = line.strip()
        if not stripped:
            continue
        in_short = _IN_SHORT_RE.match(stripped)
        tried = _TRY_RE.match(stripped)
        bullet = _BULLET_RE.match(line)
        if first and in_short:
            entry["in_short"] = in_short.group(1).strip()
        elif tried and not bullets and entry["try"] is None:
            entry["try"] = tried.group(1).strip()
        elif bullet:
            bullets.append(bullet.group(1).strip())
        elif bullets and line[:1] in (" ", "\t"):
            bullets[-1] = f"{bullets[-1]} {stripped}"
        elif not bullets:
            intro.append(stripped)
        else:
            bullets.append(stripped)
        first = False
    entry["intro"] = " ".join(intro)
    entry["bullets"] = bullets


def in_short_problem(entry: dict | None) -> str | None:
    """Why an entry breaks the In short rule, or None (repo check V17 runs this)."""
    if entry is None:
        return None
    first = next((line.strip() for line in entry["body"].split("\n") if line.strip()), "")
    if not _IN_SHORT_RE.match(first):
        return "its first line is not `**In short:** …`"
    if not entry["in_short"]:
        return "its `**In short:**` line is empty"
    tries = [line for line in entry["body"].split("\n") if _TRY_RE.match(line.strip())]
    if tries and not entry["try"]:
        return "its `**Try:**` line is empty or comes after the bullets"
    return None


def site_url(root: Path) -> str | None:
    try:
        text = (root / "mkdocs.yml").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    match = re.search(r"(?m)^site_url:[ \t]*[\"']?([^\"'\s]+)", text)
    if not match:
        return None
    url = match.group(1)
    return url if url.endswith("/") else url + "/"


def anchor(version: str) -> str:
    """The changelog heading's anchor on the docs site (Python-Markdown's slug: `0.2.31` → `0231`)."""
    return re.sub(r"[^\w-]", "", version).lower()


def absolute_links(text: str, site: str | None) -> str:
    """Links relative to docs/ (`commands/x.md#y`) as the site's addresses, so they work in a terminal."""
    if not site:
        return text

    def repl(match: re.Match) -> str:
        path = match.group(1)
        page = "" if path == "index.md" else path[:-3] + "/"
        return f"]({site}{page}{match.group(2) or ''})"

    return _LINK_RE.sub(repl, text)


# ── the person's layer ──────────────────────────────────────────────────────────────────────────

def user_yaml_path(home: Path) -> Path:
    return home / ".neuroflow" / "user.yaml"


def clean(raw: str) -> str:
    value = re.split(r"\s+#", raw.strip(), maxsplit=1)[0].strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        value = value[1:-1]
    return value.strip()


def read_user(home: Path) -> dict[str, str]:
    """The top-level scalar keys of user.yaml (lists and maps come back as their raw text).

    A byte order mark (an editor's 'UTF-8 with BOM') is dropped, so the first key reads like every other.
    """
    try:
        text = user_yaml_path(home).read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        return {}
    out: dict[str, str] = {}
    for line in text.replace("\r\n", "\n").split("\n"):
        match = _KEY_RE.match(line)
        if match:
            out[match.group(1)] = clean(match.group(2) or "")
    return out


def set_user_keys(home: Path, values: dict[str, str]) -> bool:
    """Writes top-level keys into user.yaml, keeping every other line (merge, never replace). True when it changed.

    A byte order mark is read past, so a key on the first line is replaced in place; a rewrite leaves the mark out,
    and a file that would not change is not written.
    """
    path = user_yaml_path(home)
    try:
        original = path.read_bytes().decode("utf-8-sig", errors="replace")
    except OSError:
        original = ""
    newline = "\r\n" if "\r\n" in original else "\n"
    lines = original.replace("\r\n", "\n").split("\n")
    if lines and lines[-1] == "":
        lines = lines[:-1]
    for key, value in values.items():
        line = f"{key}: {value}"
        for i, current in enumerate(lines):
            if re.match(rf"^{re.escape(key)}:(?:\s|$)", current):
                lines[i] = line
                break
        else:
            lines.append(line)
    text = "\n".join(lines) + "\n"
    if text == original.replace("\r\n", "\n"):
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.replace("\n", newline).encode("utf-8"))
    return True


def project_version(project: Path | None) -> tuple[bool, str | None]:
    """(whether the project has a neuroflow config, its plugin_version) — frontmatter or the legacy bold label."""
    if project is None:
        return False, None
    config = project / ".neuroflow" / "project_config.md"
    try:
        text = config.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False, None
    match = re.search(r"(?mi)^(?:plugin_version:|\*\*plugin version:\*\*)[ \t]*[\"']?v?(\d+(?:\.\d+)+)", text)
    return True, match.group(1) if match else None


def has_history(home: Path, project: Path | None, running: str) -> bool:
    """Whether this person used neuroflow before this version: anything in ~/.neuroflow/ beyond the news keys, or a
    project on an older version (its plugin_version older or missing)."""
    base = home / ".neuroflow"
    try:
        entries = [entry.name for entry in base.iterdir()] if base.is_dir() else []
    except OSError:
        entries = []
    if any(name != "user.yaml" for name in entries):
        return True
    if any(not key.startswith("news_") for key in read_user(home)):
        return True
    exists, recorded = project_version(project)
    return exists and (recorded is None or compare(recorded, running) < 0)


# ── the notice ──────────────────────────────────────────────────────────────────────────────────

def parse_since(value: str | None, running: str) -> date | None:
    """The day in `news_since` when it is for the running version (`0.2.32 2026-11-27`; a bare date counts too)."""
    if not value:
        return None
    found = _DATE_RE.search(value)
    if not found:
        return None
    named = value.replace(found.group(1), "").strip()
    if named and (not is_version(named) or compare(named, running) != 0):
        return None
    try:
        return date.fromisoformat(found.group(1))
    except ValueError:
        return None


def notice_line(running: str) -> str:
    """The band's line (the neuroflow mod draws its mark before it)."""
    return f"neuroflow {running} · what's new — /news"


def notice_sentence(running: str, entry: dict | None) -> str:
    """The one line the prose opens with, verbatim."""
    short = (entry or {}).get("in_short")
    if short:
        return f"What's new in neuroflow {running}: {short.rstrip('.')} — /neuroflow:news shows the rest."
    return f"neuroflow {running} is new here — /neuroflow:news shows what changed."


def notice_state(running: str, user: dict[str, str], installed: float | None, now: datetime, upgrading: bool) -> dict:
    """Whether the what's-new notice is due, and what to record. `installed` is plugin.json's mtime (epoch seconds)."""
    seen = user.get("news_seen") or None
    out: dict = {"running": running, "news_seen": seen, "due": False, "writes": {}, "window": None}
    if seen and is_version(seen) and compare(seen, running) >= 0:
        out["state"] = "seen"
        return out
    if not seen and not upgrading:
        out["state"] = "new"
        out["writes"] = {"news_seen": running}
        return out
    stamp = now.timestamp()
    if installed is not None and 0 < installed <= stamp + 86400:
        start, source = datetime.fromtimestamp(min(installed, stamp)), "installed"
    else:
        since = parse_since(user.get("news_since"), running)
        if since is not None:
            start, source = datetime.combine(since, datetime.min.time()), "news_since"
        else:
            start, source = now, "today"
            out["writes"] = {"news_since": f"{running} {now.date().isoformat()}"}
    until = start + WINDOW
    out["window"] = {"from": start.isoformat(timespec="minutes"), "until": until.isoformat(timespec="minutes"),
                     "source": source, "until_epoch_ms": int(until.timestamp() * 1000)}
    if now >= until:
        out["state"] = "over"
        out["writes"] = {}
        return out
    out["state"] = "due"
    out["due"] = True
    return out


# ── output ──────────────────────────────────────────────────────────────────────────────────────

def video_url(root: Path, version: str, site: str | None) -> str | None:
    """The release's What's new video on the site (its chapters file says it exists; scripts/automation/release_video.py)."""
    if not site or not (root / "docs" / "assets" / "video" / f"whats-new-{version}.json").is_file():
        return None
    return f"{site}changelog/#whats-new-{version}"


def entry_text(entry: dict, site: str | None, video: str | None = None) -> str:
    lines = [f"## neuroflow {entry['version']}"]
    if entry["in_short"]:
        lines.append(f"In short: {entry['in_short']}")
    if video:
        lines.append(f"Watch: {video} (every change, chapter by chapter)")
    if entry["try"]:
        lines.append(f"Try: {entry['try']}")
    if entry["intro"]:
        lines.append("")
        lines.append(entry["intro"])
    if entry["bullets"]:
        lines.append("")
        lines.extend(f"- {bullet}" for bullet in entry["bullets"])
    if site:
        lines.append("")
        lines.append(f"{site}changelog/#{anchor(entry['version'])}")
    return absolute_links("\n".join(lines), site)


def entry_json(entry: dict, site: str | None, video: str | None = None) -> dict:
    return {
        "version": entry["version"],
        "in_short": entry["in_short"],
        "video": video,
        "try": entry["try"],
        "intro": absolute_links(entry["intro"], site),
        "bullets": [absolute_links(bullet, site) for bullet in entry["bullets"]],
        "url": f"{site}changelog/#{anchor(entry['version'])}" if site else None,
    }


def utf8_stdio() -> None:
    """Make stdout and stderr UTF-8, so the changelog's dashes and glyphs survive a Windows pipe."""
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except (ValueError, OSError):
                pass


def running_version(root: Path) -> tuple[str | None, float | None]:
    manifest = root / ".claude-plugin" / "plugin.json"
    try:
        version = json.loads(manifest.read_text(encoding="utf-8")).get("version")
    except (OSError, ValueError):
        return None, None
    try:
        mtime: float | None = manifest.stat().st_mtime
    except OSError:
        mtime = None
    return (str(version) if version else None), mtime


def main(argv: list[str] | None = None) -> int:
    utf8_stdio()
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--version", dest="one", metavar="X.Y.Z", help="show one version's entry")
    mode.add_argument("--since", metavar="X.Y.Z", help="show every entry newer than this version")
    mode.add_argument("--all", action="store_true", help="show every entry")
    mode.add_argument("--state", action="store_true", help="whether the what's-new notice is due (exit 1) or not (0)")
    parser.add_argument("--write", action="store_true", help="with --state: record news_seen or news_since as needed")
    parser.add_argument("--mark-seen", action="store_true", help="record news_seen = the running version")
    parser.add_argument("--project", help="the project root, if any (a project on an older version marks an update)")
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    parser.add_argument("--home", help=argparse.SUPPRESS)  # tests only: stands in for the home directory
    parser.add_argument("--now", help=argparse.SUPPRESS)  # tests only: the clock, ISO
    parser.add_argument("--plugin-root", help=argparse.SUPPRESS)  # tests only: a plugin folder
    parser.add_argument("--installed", help=argparse.SUPPRESS)  # tests only: plugin.json's mtime, ISO or "none"
    args = parser.parse_args(argv)
    if args.write and not args.state:
        parser.error("--write goes with --state")
    if args.mark_seen and args.state:
        parser.error("--mark-seen does not go with --state")

    root = Path(args.plugin_root).resolve() if args.plugin_root else PLUGIN
    try:
        home = Path(args.home) if args.home else Path.home()
    except RuntimeError:
        print("no home folder: cannot read ~/.neuroflow/user.yaml", file=sys.stderr)
        return 2
    try:
        now = datetime.fromisoformat(args.now) if args.now else datetime.now()
    except ValueError:
        print(f"--now is not an ISO time: {args.now}", file=sys.stderr)
        return 2
    if now.tzinfo is not None:
        now = now.astimezone().replace(tzinfo=None)
    running, mtime = running_version(root)
    if running is None:
        print(f"no version in {root / '.claude-plugin' / 'plugin.json'}", file=sys.stderr)
        return 2
    if args.installed is not None:
        mtime = None if args.installed == "none" else datetime.fromisoformat(args.installed).timestamp()
    try:
        entries = parse_changelog((root / "docs" / "changelog.md").read_text(encoding="utf-8", errors="replace"))
    except OSError:
        entries = []
    site = site_url(root)
    user = read_user(home)
    by_version = {entry["version"]: entry for entry in entries}
    current = next((entry for version, entry in by_version.items() if compare(version, running) == 0), None)

    if args.state:
        project = Path(args.project).resolve() if args.project else None
        state = notice_state(running, user, mtime, now, has_history(home, project, running))
        state["line"] = notice_line(running) if state["due"] else None
        state["sentence"] = notice_sentence(running, current) if state["due"] else None
        state["in_short"] = (current or {}).get("in_short")
        written = False
        if args.write and state["writes"]:
            try:
                written = set_user_keys(home, state["writes"])
            except OSError as exc:
                print(f"could not write {user_yaml_path(home)}: {exc}", file=sys.stderr)
        state["written"] = written
        if args.json:
            print(json.dumps(state, indent=1, ensure_ascii=False))
        elif state["due"]:
            print(state["sentence"])
        return 1 if state["due"] else 0

    for flag, value in (("--version", args.one), ("--since", args.since)):
        if value is not None and not is_version(value):
            print(f"{flag} needs a version such as 0.2.31, not {value!r}", file=sys.stderr)
            return 2
    if not entries:
        print(f"no changelog entries in {root / 'docs' / 'changelog.md'}", file=sys.stderr)
        return 2
    seen = user.get("news_seen") if is_version(user.get("news_seen") or "") else None
    if args.all:
        shown = list(entries)
    elif args.one is not None:
        shown = [entry for entry in entries if compare(entry["version"], args.one) == 0]
    elif args.since is not None:
        shown = [entry for entry in entries if compare(entry["version"], args.since) > 0 and compare(entry["version"], running) <= 0]
    elif seen is not None:
        shown = [entry for entry in entries if compare(entry["version"], seen) > 0 and compare(entry["version"], running) <= 0]
    else:
        shown = [] if current is None else [current]
    marked = False
    if args.mark_seen:
        try:
            marked = set_user_keys(home, {"news_seen": running}) or user.get("news_seen") == running
        except OSError as exc:
            print(f"could not write {user_yaml_path(home)}: {exc}", file=sys.stderr)
    if args.json:
        print(json.dumps({
            "running": running,
            "news_seen": user.get("news_seen") or None,
            "marked_seen": marked,
            "changelog": f"{site}changelog/" if site else None,
            "entries": [entry_json(entry, site, video_url(root, entry["version"], site)) for entry in shown],
        }, indent=1, ensure_ascii=False))
    elif shown:
        print("\n\n".join(entry_text(entry, site, video_url(root, entry["version"], site)) for entry in shown))
    elif args.one is not None:
        print(f"the changelog has no entry for {args.one}")
    else:
        print(f"nothing new since {seen or running}: neuroflow {running} is the newest you have seen")
    return 0 if shown else 1


if __name__ == "__main__":
    sys.exit(main())
