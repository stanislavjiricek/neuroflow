#!/usr/bin/env python3
"""release_video.py: a release's "What's new" video covers 100% of its changelog entry.

A video is optional: the maintainer offers one for each release and makes it on a yes. A release from 0.2.32 on that
has one (its chapters file, its poster or its player in the changelog) is checked whole; one with none of them
passes. Each video is in English, made like the intro video and published the same way: the mp4 is
the asset `whats-new-X.Y.Z.mp4` of the GitHub Release `whats-new-X.Y.Z` (never a file in git), the poster
`docs/assets/video/whats-new-X.Y.Z.jpg` is committed, and `docs/assets/video/whats-new-X.Y.Z.json` maps every
bullet of the changelog entry to the moment the video covers it:

    {"version": "0.2.32", "duration": "6:40", "size_mb": 19.4,
     "chapters": [{"at": "0:00", "title": "What's new"},
                  {"at": "0:31", "title": "The neuroflow app", "covers": "The neuroflow app: /app opens"}]}

`covers` is the start of the bullet it covers (Markdown links and code marks dropped, case and spacing ignored),
at least 20 characters or the whole bullet. A bullet no chapter covers fails the check; "100%" means exactly that.
The changelog entry embeds the player (`markup` prints it); the site's script lists the chapters under it.

Usage:
    python scripts/automation/release_video.py check [--version X.Y.Z] [--json]   # what repo check V18 runs
    python scripts/automation/release_video.py markup --version X.Y.Z             # the <figure> for the changelog

Exit codes: 0 = covered (or no video for that version); 1 = findings; 2 = usage or runtime error.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VIDEO_DIR = Path("docs") / "assets" / "video"
VIDEO_FROM = "0.2.32"  # the first release under the rule
MIN_COVERS = 20
TIME_RE = re.compile(r"^(\d+):([0-5]\d)$")


def _news():
    path = ROOT / "skills" / "neuroflow-core" / "scripts" / "news.py"
    name = "neuroflow_news"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def plain(text: str) -> str:
    """Bullet text as compared: links to their words, code marks and emphasis gone, spacing and case folded."""
    text = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"[`*_]", "", text)
    return re.sub(r"\s+", " ", text).strip().lower()


def seconds(value: str) -> int | None:
    m = TIME_RE.match(str(value).strip())
    return int(m.group(1)) * 60 + int(m.group(2)) if m else None


def names(version: str) -> dict[str, str]:
    stem = f"whats-new-{version}"
    return {"stem": stem, "json": f"{stem}.json", "poster": f"{stem}.jpg", "mp4": f"{stem}.mp4", "release": stem}


def plugin_version(root: Path) -> str | None:
    try:
        return str(json.loads((root / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8"))["version"])
    except (OSError, ValueError, KeyError):
        return None


def check(root: Path, version: str | None = None) -> list[str]:
    """Why the version's video does not cover its changelog entry; [] when it does, or when the release has no video
    (no chapters file, no poster and no player: a video is offered, not required)."""
    news = _news()
    version = version or plugin_version(root)
    if not version or news.compare(version, VIDEO_FROM) < 0:
        return []
    changelog = root / "docs" / "changelog.md"
    if not changelog.is_file():
        return []
    text = changelog.read_text(encoding="utf-8", errors="replace")
    entry = next((e for e in news.parse_changelog(text) if news.compare(e["version"], version) == 0), None)
    if entry is None:
        return []  # a missing entry is V12's finding
    n = names(version)
    problems: list[str] = []
    chapters_path = root / VIDEO_DIR / n["json"]
    player = f'id="{n["stem"]}"' in entry["body"] or f'{n["mp4"]}' in entry["body"]
    if not (chapters_path.is_file() or (root / VIDEO_DIR / n["poster"]).is_file() or player):
        return []  # this release has no video
    if not (root / VIDEO_DIR / n["poster"]).is_file():
        problems.append(f"{(VIDEO_DIR / n['poster']).as_posix()} is missing - render the poster from the video and commit it")
    if f'id="{n["stem"]}"' not in entry["body"] or f'{n["mp4"]}' not in entry["body"]:
        problems.append(f"the `## {version}` entry has no player for {n['mp4']} - paste the output of "
                        f"`release_video.py markup --version {version}` under its In short line")
    try:
        data = json.loads(chapters_path.read_text(encoding="utf-8"))
    except OSError:
        return problems + [f"{(VIDEO_DIR / n['json']).as_posix()} is missing - a release with a What's new video has the "
                           "chapters file that maps each changelog bullet to it"]
    except ValueError as exc:
        return problems + [f"{(VIDEO_DIR / n['json']).as_posix()} is not valid JSON ({exc})"]
    chapters = data.get("chapters") if isinstance(data, dict) else None
    if not isinstance(chapters, list) or not chapters:
        return problems + [f"{n['json']} has no chapters"]
    if str(data.get("version")) != version:
        problems.append(f"{n['json']} names version {data.get('version')!r}, not {version}")
    total = seconds(str(data.get("duration", "")))
    if total is None:
        problems.append(f"{n['json']}: duration {data.get('duration')!r} is not m:ss")
    last = -1
    covers: list[str] = []
    for i, chapter in enumerate(chapters, 1):
        at = seconds(str(chapter.get("at", ""))) if isinstance(chapter, dict) else None
        if at is None:
            problems.append(f"{n['json']}: chapter {i} has no m:ss `at`")
            continue
        if at <= last:
            problems.append(f"{n['json']}: chapter {i} ({chapter.get('at')}) does not come after the one before it")
        if total is not None and at >= total:
            problems.append(f"{n['json']}: chapter {i} starts at {chapter.get('at')}, past the end ({data.get('duration')})")
        last = at
        if not str(chapter.get("title", "")).strip():
            problems.append(f"{n['json']}: chapter {i} has no title")
        if chapter.get("covers"):
            covers.append(plain(str(chapter["covers"])))
    for bullet in entry["bullets"]:
        target = plain(bullet)
        if not any(c and target.startswith(c) and (len(c) >= MIN_COVERS or c == target) for c in covers):
            problems.append(f"no chapter covers the bullet \"{bullet[:80]}\" - add one whose `covers` starts the bullet")
    for c in covers:
        if not any(plain(b).startswith(c) for b in entry["bullets"]):
            problems.append(f"{n['json']}: a chapter covers \"{c[:60]}\", which starts no bullet of `## {version}`")
    return problems


def markup(root: Path, version: str) -> str:
    """The player for the changelog entry. Paths are relative to the built page, changelog/index.html."""
    n = names(version)
    data = json.loads((root / VIDEO_DIR / n["json"]).read_text(encoding="utf-8"))
    repo = re.search(r"(?m)^repo_url:[ \t]*[\"']?([^\"'\s]+)", (root / "mkdocs.yml").read_text(encoding="utf-8"))
    base = repo.group(1).rstrip("/") if repo else ""
    download = f"{base}/releases/download/{n['release']}/{n['mp4']}"
    duration, size = data["duration"], data.get("size_mb")
    mins, secs = duration.split(":")
    spoken = f"{int(mins)} minutes {int(secs)} seconds"
    sized = isinstance(size, (int, float))
    size_text = f" ({size:g} MB)" if sized else ""
    return "\n".join([
        f'<figure class="nf-video" id="{n["stem"]}" data-chapters="../assets/video/{n["json"]}">',
        f'<video controls preload="none" playsinline width="1920" height="1080" poster="../assets/video/{n["poster"]}" '
        f'aria-label="What\'s new in neuroflow {version}, {spoken}">',
        f'<source src="../assets/video/{n["mp4"]}" type="video/mp4">',
        f'<a href="{download}">Download the video (MP4{f", {size:g} MB" if sized else ""})</a>',
        "</video>",
        f"<figcaption>What's new in {version}, {duration}: every change below, chapter by chapter. The voice is "
        f'synthetic. <a href="{download}">Download the MP4</a>{size_text}.</figcaption>',
        "</figure>",
    ])


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
    parser = argparse.ArgumentParser(description="The What's new video of a release covers its whole changelog entry.")
    sub = parser.add_subparsers(dest="command", required=True)
    p_check = sub.add_parser("check", help="every changelog bullet has a chapter (repo check V18)")
    p_check.add_argument("--version", help="default: plugin.json's version")
    p_check.add_argument("--json", action="store_true")
    p_markup = sub.add_parser("markup", help="the player for the changelog entry")
    p_markup.add_argument("--version", required=True)
    try:
        args = parser.parse_args(argv)
    except SystemExit as exc:
        return 0 if exc.code == 0 else 2
    if args.command == "markup":
        try:
            print(markup(ROOT, args.version))
        except (OSError, ValueError, KeyError) as exc:
            print(f"release_video: cannot build the player: {exc}", file=sys.stderr)
            return 2
        return 0
    problems = check(ROOT, args.version)
    if args.json:
        print(json.dumps({"problems": problems}, indent=2, ensure_ascii=False))
    else:
        print("release_video: OK" if not problems else "\n".join(["release_video: the video does not cover the release:",
                                                                  *(f"  - {p}" for p in problems)]))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
