#!/usr/bin/env python3
"""Turn the open action items of a neuroflow meeting note into task files.

Reads the meeting's action-items section, parses each unchecked checkbox

    - [ ] Description -> @owner due:YYYY-MM-DD [level/column]

(the arrow may be "->" or the Unicode arrow; owner, due and the [level/column]
annotation are optional; [level] or [column] alone also work) and plans one
task file per item in the /tasks schema. Without an annotation an item goes to
the meeting's own level, into `ready` when it has an owner (the meeting decided
who does it) and `inbox` when it has none. A hive meeting's items all go to the
hive's `inbox`, whatever their owner: another level or column is a finding.

    <level root>/tasks/<column>/<slug>.md

Dry run by default: prints the plan and writes nothing. With --write it
creates the task files, adds them to the meeting's `linked_tasks` and stamps
`closed:` in the meeting frontmatter. Items already converted from this
meeting are reported as "exists" and never duplicated.

The agenda's `### Updates` and `### Tensions` lines that name a task
(`- [level:slug] title`) are listed under "reported" with the column each
task is in now, so /meeting --close can ask which of them are done; the
script never moves a task (tasks.py does). On --write they join
`linked_tasks` too.

--item LINE (the live mode, /meeting --live) plans and writes only the
action item on that line of the meeting file, and leaves `closed:` alone:
the meeting is still running. A later --close finds the task as "exists".

It never sends invites or emails, never pushes, and never touches the network.

Level roots: project = <project root>/.neuroflow, flowie = ~/.neuroflow/flowie,
hive = the hive cache folder (pass --hive-root). The meeting's own level root
is derived from its path (<root>/meetings/<file>).

A flowie or hive task names its project by the project card's id (neuroflow-core
-> Project registry), resolved the way /tasks resolves This project (projects.py
linked_id): this folder's entry in ~/.neuroflow/local-projects.json, else the
card whose repos list this repository's origin. Never a repository or folder
name: without a card a flowie task gets no project and the plan says so, and a
hive task is an error until --project names a card.

Exit codes: 0 = plan is clean (or written); 1 = findings (items that need a
person's decision; with --write nothing is written); 2 = usage or runtime error.
"""

import argparse
import codecs
import importlib.util
import json
import os
import re
import sys
import unicodedata
from dataclasses import asdict, dataclass, field
from datetime import date, datetime
from pathlib import Path

LEVELS = ("project", "flowie", "hive")
DEFAULT_COLUMNS = ("inbox", "ready", "active", "review", "meeting", "done", "archive")
DEFAULT_LEVEL = "project"
DEFAULT_COLUMN = "inbox"
SLUG_MAX = 40

BULLET = r"(?:[-*+]|\d+[.)])"
CHECKBOX_RE = re.compile(rf"^\s*{BULLET}\s+\[([ xX])\]\s*(.*?)\s*$")
PLAIN_BULLET_RE = re.compile(rf"^\s*{BULLET}\s+(?!\[[ xX]\])(\S.*?)\s*$")
HEADING_RE = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
ANNOT_RE = re.compile(r"\[\s*([A-Za-z][\w-]*)\s*(?:/\s*([A-Za-z][\w-]*)\s*)?\]\s*$")
DUE_RE = re.compile(r"(?<!\S)due:\s*(\S+)", re.IGNORECASE)
REPORTED_RE = re.compile(
    rf"^\s*{BULLET}\s+(?:\[[ xX]\]\s*)?\[(project|flowie|hive):([a-z0-9][a-z0-9-]*)\]\s*(.*?)\s*$"
)
REPORT_SECTIONS = ("Updates", "Tensions")
OWNER_RE = re.compile(r"\s*(?:→|->)\s*@([A-Za-z0-9][\w.-]*)\s*$")
# `— from the tension: …` (or `— from the update: …`), neuroflow's own fixed wording after a task that came out of a
# tension: up to an owner's arrow, a due date or the end
NOTE_RE = re.compile(r"\s+[—–-]{1,2}\s+(from the (?:tension|update):.*?)\s*(?=(?:→|->)\s*@|(?<!\S)due:|$)", re.IGNORECASE)
FM_KEY_RE = re.compile(r"^([A-Za-z_][\w-]*):\s*(.*?)\s*$")
PROJECTS_PY = Path(__file__).resolve().parents[2] / "neuroflow-core" / "scripts" / "projects.py"
SETUP_HINT = {
    "project": "run /neuroflow first",
    "flowie": "run /flowie first",
    "hive": "run /hive --init first",
}


class UsageError(Exception):
    """Bad input or an unreadable/unwritable file (exit 2)."""


@dataclass
class Item:
    line: int
    text: str
    title: str = ""
    level: str = ""
    column: str = ""
    owner: str | None = None
    due: str | None = None
    slug: str = ""
    path: str = ""
    action: str = "create"  # create | exists | error
    message: str = ""
    note: str = ""  # `— from the tension: …` written after the task: the task's meeting_note, not its title


@dataclass
class Plan:
    meeting: str
    meeting_level: str
    source: str
    write: bool
    items: list[Item] = field(default_factory=list)
    skipped: list[dict] = field(default_factory=list)
    linked_tasks: list[str] = field(default_factory=list)
    created: list[str] = field(default_factory=list)
    meeting_updated: bool = False
    project: str | None = None  # the card id flowie and hive tasks name
    project_source: str = ""  # "--project", "card" or "none"; empty when no item needs a project
    warnings: list[str] = field(default_factory=list)
    reported: list[dict] = field(default_factory=list)  # agenda Updates/Tensions lines naming a task
    item_mode: bool = False  # --item: one action item, the meeting still running

    @property
    def errors(self) -> int:
        return sum(1 for i in self.items if i.action == "error")


@dataclass
class Meeting:
    path: Path
    lines: list[str]
    newline: str
    bom: bool
    level: str
    roots: dict[str, Path | None]
    project_root: Path
    home: Path


# --- small parsers -----------------------------------------------------------


def split_comment(value: str) -> tuple[str, str]:
    """Split a YAML scalar into (value, trailing '# comment'); a '#' inside quotes is kept."""
    quote = None
    for idx, ch in enumerate(value):
        if quote:
            if ch == quote:
                quote = None
        elif ch in "\"'":
            quote = ch
        elif ch == "#" and (idx == 0 or value[idx - 1] in " \t"):
            return value[:idx].strip(), value[idx:]
    return value.strip(), ""


def unquote(value: str) -> str:
    value = split_comment(value)[0]
    if len(value) >= 2 and value[0] == value[-1] == '"':
        try:
            return json.loads(value)
        except json.JSONDecodeError:
            return value[1:-1]
    if len(value) >= 2 and value[0] == value[-1] == "'":
        return value[1:-1].replace("''", "'")
    return value


def split_frontmatter(lines: list[str]) -> tuple[int, int] | None:
    """Return (start, end) line indexes of the frontmatter delimiters, or None."""
    if not lines or lines[0].strip() != "---":
        return None
    for idx in range(1, len(lines)):
        if lines[idx].strip() == "---":
            return 0, idx
    return None


def frontmatter_scalars(lines: list[str]) -> dict[str, str]:
    bounds = split_frontmatter(lines)
    if not bounds:
        return {}
    out: dict[str, str] = {}
    for line in lines[bounds[0] + 1 : bounds[1]]:
        m = FM_KEY_RE.match(line)
        if m and not line.startswith((" ", "\t")):
            out[m.group(1)] = unquote(m.group(2)) if m.group(2) else ""
    return out


def slugify(title: str) -> str:
    text = unicodedata.normalize("NFKD", title)
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).lower()
    slug = re.sub(r"[^a-z0-9]+", "-", text).strip("-")
    if len(slug) > SLUG_MAX:
        cut = slug[:SLUG_MAX]
        if "-" in cut[SLUG_MAX // 2 :]:
            cut = cut[: cut.rfind("-")]
        slug = cut.strip("-")
    return slug or "task"


def read_columns(root: Path) -> tuple[str, ...]:
    """Column ids from <root>/tasks/config.json, or the default set."""
    try:
        data = json.loads((root / "tasks" / "config.json").read_text(encoding="utf-8"))
        ids = tuple(
            str(c["id"]).lower() for c in data.get("columns", []) if c.get("id")
        )
        return ids or DEFAULT_COLUMNS
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        return DEFAULT_COLUMNS


def existing_tasks(root: Path) -> list[dict]:
    """Every task file at a level: slug, column, title and source."""
    tasks_dir = root / "tasks"
    found: list[dict] = []
    if not tasks_dir.is_dir():
        return found
    for column_dir in sorted(p for p in tasks_dir.iterdir() if p.is_dir()):
        for task in sorted(column_dir.glob("*.md")):
            try:
                lines = task.read_text(
                    encoding="utf-8-sig", errors="replace"
                ).splitlines()
            except OSError:
                continue
            fm = frontmatter_scalars(lines)
            found.append(
                {
                    "slug": task.stem,
                    "column": column_dir.name,
                    "title": fm.get("title", ""),
                    "source": fm.get("source", ""),
                }
            )
    return found


def load_projects():
    """neuroflow-core's projects.py: the one resolver of This project and of cards (loaded by path)."""
    spec = importlib.util.spec_from_file_location("nf_projects_for_meeting_close", PROJECTS_PY)
    if spec is None or spec.loader is None:
        raise UsageError(f"cannot load {PROJECTS_PY}")
    module = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(module)
    except (OSError, SyntaxError) as exc:
        raise UsageError(f"cannot load {PROJECTS_PY}: {exc}") from exc
    return module


def registry_levels(projects, meeting: Meeting) -> list:
    """The flowie and the hives under the home folder, plus a --hive-root clone kept elsewhere."""
    levels = projects.all_levels(meeting.home)
    hive = meeting.roots.get("hive")
    if hive is not None and hive.is_dir() and all(level.root.resolve() != hive.resolve() for level in levels):
        key = projects.repo_key(projects.origin_url(hive) or "")
        repo = "/".join(key.split("/")[1:]) if key else None
        levels.append(projects.Level("hive", hive, hive.name, repo))
    return levels


def resolve_project(plan: Plan, meeting: Meeting, wanted: str | None) -> None:
    """The card id flowie and hive tasks name (--project, else This project's card); findings on the items."""
    needing = [i for i in plan.items if i.action != "error" and i.level in ("flowie", "hive")]
    if not needing:
        return
    projects = load_projects()
    levels = registry_levels(projects, meeting)
    if wanted:
        plan.project, plan.project_source = wanted, "--project"
        if projects.find_card(levels, wanted)[1] is None:
            note = f"project {wanted} has no card in the flowie or a hive here"
            for item in needing:
                if item.level == "hive":
                    item.action, item.message = "error", f"{note} - pass the id of a registered card (/hive --projects)"
            if any(item.level == "flowie" for item in needing):
                plan.warnings.append(f"{note}; the flowie task names it all the same")
        return
    card = projects.linked_id(meeting.home, levels, meeting.project_root)
    if card:
        plan.project, plan.project_source = card, "card"
        return
    plan.project_source = "none"
    if meeting.level == "hive":
        # a hive meeting's task with no project is the team's own (booking a room): the same rule as a task made
        # live in the app, which names no project either when no card is found (#312)
        if any(item.level == "hive" for item in needing):
            plan.warnings.append("no registered project card for this folder - the hive tasks are the team's, with no project: "
                                 "(pass --project <card id> to name one)")
    else:
        for item in needing:
            if item.level == "hive":
                item.action = "error"
                item.message = "no registered project card for this folder - pass --project <card id> (/hive --projects lists them)"
    if any(item.level == "flowie" for item in needing):
        plan.warnings.append("no registered project card for this folder - flowie tasks get no project: (pass --project <card id> to set one)")


# --- loading -----------------------------------------------------------------


def infer_level(path: Path, fm: dict[str, str]) -> str:
    level = fm.get("level", "").strip().lower()
    if level in LEVELS:
        return level
    parts = [p.lower() for p in path.parts]
    if len(parts) >= 3:
        if parts[-3] == ".neuroflow":
            return "project"
        if parts[-3] == "flowie":
            return "flowie"
        if len(parts) >= 4 and parts[-4] == "hives":
            return "hive"
    return DEFAULT_LEVEL


def load_meeting(args: argparse.Namespace) -> Meeting:
    path = Path(args.meeting).resolve()
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise UsageError(
            f"cannot read meeting file {args.meeting}: {exc.strerror or exc}"
        ) from exc
    bom = raw.startswith(codecs.BOM_UTF8)
    newline = "\r\n" if b"\r\n" in raw else "\n"
    lines = raw.decode("utf-8-sig", errors="replace").splitlines()
    level = infer_level(path, frontmatter_scalars(lines))
    own_root = path.parent.parent
    home = Path(args.home).expanduser().resolve() if args.home else Path.home()
    if args.project_root:
        project_root = Path(args.project_root).expanduser().resolve()
    elif level == "project" and own_root.name.lower() == ".neuroflow":
        project_root = own_root.parent
    else:
        project_root = Path.cwd()
    roots: dict[str, Path | None] = {
        "project": project_root / ".neuroflow",
        "flowie": Path(args.flowie_root).expanduser().resolve()
        if args.flowie_root
        else home / ".neuroflow" / "flowie",
        "hive": Path(args.hive_root).expanduser().resolve() if args.hive_root else None,
    }
    if level == "flowie" and not args.flowie_root:
        roots["flowie"] = own_root
    if level == "hive" and not args.hive_root:
        roots["hive"] = own_root
    return Meeting(path, lines, newline, bom, level, roots, project_root, home)


def source_ref(meeting: Meeting) -> str:
    root = meeting.roots.get(meeting.level)
    if root is not None:
        try:
            return (
                f"{meeting.level}:{meeting.path.relative_to(root.resolve()).as_posix()}"
            )
        except ValueError:
            pass
    return f"{meeting.level}:{meeting.path.name}"


# --- planning ----------------------------------------------------------------


def parse_item(item: Item, columns_of, meeting_level: str | None = None) -> None:
    """One action item's title, owner, due date, level and column. Without an annotation the task goes to the
    meeting's own level (the project when the level is not known); its column is `inbox`, or `ready` when it has an
    owner, since the meeting already decided who does it. A hive meeting's tasks go to the hive's inbox and nowhere
    else: the owner sees the task there and moves it on."""
    text = item.text
    level = column = None
    m = ANNOT_RE.search(text)
    if m:
        first, second = m.group(1).lower(), (m.group(2) or "").lower()
        text = text[: m.start()].rstrip()
        if second:
            level, column = first, second
        elif first in LEVELS:
            level = first
        elif first in columns_of(DEFAULT_LEVEL) or first in DEFAULT_COLUMNS:
            column = first
        else:
            item.action, item.message = (
                "error",
                f"unknown level or column '{m.group(1)}'",
            )
            return
    note_m = NOTE_RE.search(text)
    if note_m:  # the tension or update a task came from (phase-meeting --close, step 7): its note, not its title
        item.note = note_m.group(1).strip()[:300]
        text = (text[: note_m.start()] + " " + text[note_m.end():]).strip()
    due_m = DUE_RE.search(text)
    if due_m:
        raw_due = due_m.group(1).rstrip(".,;")
        try:
            item.due = date.fromisoformat(raw_due).isoformat()
        except ValueError:
            item.action, item.message = (
                "error",
                f"due date '{raw_due}' is not YYYY-MM-DD",
            )
            return
        text = re.sub(
            r"\s{2,}", " ", (text[: due_m.start()] + text[due_m.end() :]).strip()
        )
    owner_m = OWNER_RE.search(text)
    if owner_m:
        item.owner = owner_m.group(1)
        text = text[: owner_m.start()].rstrip()
    item.title = text.strip().rstrip(" -–—:;,").strip()
    item.level = level or (meeting_level if meeting_level in LEVELS else DEFAULT_LEVEL)
    if item.level not in LEVELS:
        item.action, item.message = (
            "error",
            f"unknown level '{item.level}' (use project, flowie or hive)",
        )
        return
    if meeting_level == "hive" and (item.level != "hive" or (column and column != DEFAULT_COLUMN)):
        item.action, item.message = (
            "error",
            "a hive meeting's tasks go to the hive inbox: drop the annotation (the owner moves the task on)",
        )
        return
    if column:
        item.column = column
    elif item.owner and meeting_level != "hive" and "ready" in columns_of(item.level):
        item.column = "ready"
    else:
        item.column = DEFAULT_COLUMN
    if item.column not in columns_of(item.level):
        item.action = "error"
        item.message = f"unknown column '{item.column}' for {item.level} (use {', '.join(columns_of(item.level))})"
        return
    if not item.title:
        item.action, item.message = "error", "empty action item"


# A round heading as a template may write it: a number before it (`4. Updates`, `4) Updates`), a colon after it, and
# its time at the end (`Check-in (5 min)`, `Check-in - 5 min`, `Check-in [5 min]`).
ROUND_NUMBER_RE = re.compile(r"^\s*\d{1,2}\s*[.)]\s*")
ROUND_TIME_RE = re.compile(r"\s*(?:[-–—·|]\s*|[(\[]\s*)?(\d{1,3})\s*(?:min|mins|minutes|m)\.?\s*[)\]]?\s*$", re.I)


def round_parts(heading: str) -> tuple[str, int | None]:
    """A heading's round name as written (number, colon and time taken off) and its minutes, if it states them."""
    text = ROUND_NUMBER_RE.sub("", heading.strip())
    minutes = None
    m = ROUND_TIME_RE.search(text)
    if m and m.start() > 0:
        minutes = int(m.group(1))
        text = text[:m.start()]
    return text.strip().rstrip(":").strip(), minutes


def round_name(heading: str) -> str:
    """The name a heading is compared by: `### 4. Updates (10 min)` is the Updates round."""
    return round_parts(heading)[0].lower()


def find_section(lines: list[str], heading: str) -> tuple[int, int] | None:
    want = round_name(heading)
    for idx, line in enumerate(lines):
        m = HEADING_RE.match(line)
        if m and round_name(m.group(2)) == want:
            depth = len(m.group(1))
            for end in range(idx + 1, len(lines)):
                h = HEADING_RE.match(lines[end])
                if h and len(h.group(1)) <= depth:
                    return idx + 1, end
            return idx + 1, len(lines)
    return None


def build_plan(args: argparse.Namespace, meeting: Meeting) -> Plan:
    plan = Plan(
        meeting=args.meeting,
        meeting_level=meeting.level,
        source=source_ref(meeting),
        write=args.write,
    )
    columns_cache: dict[str, tuple[str, ...]] = {}

    def columns_of(lvl: str) -> tuple[str, ...]:
        if lvl not in columns_cache:
            root = meeting.roots.get(lvl)
            columns_cache[lvl] = (
                read_columns(root)
                if root is not None and root.is_dir()
                else DEFAULT_COLUMNS
            )
        return columns_cache[lvl]

    plan.item_mode = args.item is not None
    if not plan.item_mode:
        plan.reported = reported_tasks(meeting)
    section = find_section(meeting.lines, args.section)
    if section is None:
        plan.items.append(
            Item(
                line=0,
                text="",
                action="error",
                message=f"no '{args.section}' heading found (use --section for another heading)",
            )
        )
        return plan
    for idx in range(*section):
        line = meeting.lines[idx]
        cb = CHECKBOX_RE.match(line)
        if cb:
            if cb.group(1).lower() == "x":
                plan.skipped.append(
                    {"line": idx + 1, "text": cb.group(2), "reason": "checked"}
                )
                continue
            item = Item(line=idx + 1, text=cb.group(2))
            parse_item(item, columns_of, meeting.level)
            plan.items.append(item)
            continue
        bullet = PLAIN_BULLET_RE.match(line)
        if bullet:
            plan.skipped.append(
                {"line": idx + 1, "text": bullet.group(1), "reason": "not a checkbox"}
            )

    if plan.item_mode:
        chosen = [item for item in plan.items if item.line == args.item]
        if not chosen:
            chosen = [Item(line=args.item, text="", action="error",
                           message=f"line {args.item} is no open action item under '{args.section}'")]
        plan.items, plan.skipped = chosen, []

    existing: dict[str, list[dict]] = {}
    taken: dict[str, set[str]] = {}
    claimed: set[tuple[str, str]] = set()
    ready: list[Item] = []
    for item in plan.items:
        if item.action == "error":
            continue
        root = meeting.roots.get(item.level)
        if root is None:
            item.action, item.message = (
                "error",
                "no hive root - pass --hive-root ~/.neuroflow/hives/<org-repo>",
            )
            continue
        if not root.is_dir():
            item.action = "error"
            item.message = f"{item.level} level not set up ({root} not found) - {SETUP_HINT[item.level]} or pick another level"
            continue
        if item.level not in existing:
            existing[item.level] = [
                t for t in existing_tasks(root) if t["source"] == plan.source
            ]
            taken[item.level] = {t["slug"] for t in existing_tasks(root)}
        ready.append(item)

    # The project flowie and hive tasks name: only once their level is known to be there.
    resolve_project(plan, meeting, args.project)
    ready = [item for item in ready if item.action != "error"]

    # Already converted from this meeting? Match by title first, then by slug.
    for by_title in (True, False):
        for item in ready:
            if item.action == "exists":
                continue
            base = slugify(item.title)
            for task in existing[item.level]:
                key = (item.level, task["slug"])
                if key in claimed:
                    continue
                same = (
                    task["title"] == item.title
                    if by_title
                    else re.fullmatch(re.escape(base) + r"(-\d+)?", task["slug"])
                )
                if same:
                    claimed.add(key)
                    item.action, item.slug, item.column = (
                        "exists",
                        task["slug"],
                        task["column"],
                    )
                    item.message = "already created from this meeting"
                    break

    for item in ready:
        root = meeting.roots[item.level]
        if item.action == "create":
            base = slugify(item.title)
            slug, n = base, 2
            while slug in taken[item.level]:
                slug, n = f"{base}-{n}", n + 1
            taken[item.level].add(slug)
            item.slug = slug
        item.path = str(root / "tasks" / item.column / f"{item.slug}.md")
        ref = f"{item.level}:{item.slug}"
        if ref not in plan.linked_tasks:
            plan.linked_tasks.append(ref)
    for entry in plan.reported:
        ref = f"{entry['level']}:{entry['slug']}"
        if entry["column"] is not None and ref not in plan.linked_tasks:
            plan.linked_tasks.append(ref)
    return plan


def reported_tasks(meeting: Meeting) -> list[dict]:
    """The agenda's Updates and Tensions lines that name a task, each with the column it is in now (None: not found)."""
    out: list[dict] = []
    boards: dict[str, dict[str, str]] = {}
    for heading in REPORT_SECTIONS:
        section = find_section(meeting.lines, heading)
        if section is None:
            continue
        for idx in range(*section):
            m = REPORTED_RE.match(meeting.lines[idx])
            if not m:
                continue
            level, slug = m.group(1), m.group(2)
            entry = {"section": heading.lower(), "line": idx + 1, "level": level, "slug": slug,
                     "text": m.group(3), "column": None, "message": ""}
            root = meeting.roots.get(level)
            if root is None:
                entry["message"] = "no hive root - pass --hive-root ~/.neuroflow/hives/<org-repo>"
            else:
                if level not in boards:
                    boards[level] = {t["slug"]: t["column"] for t in existing_tasks(root)}
                entry["column"] = boards[level].get(slug)
                if entry["column"] is None:
                    entry["message"] = f"no task {slug} at {level} level (renamed or removed?)"
            out.append(entry)
    return out


# --- writing -----------------------------------------------------------------


def task_text(
    item: Item, plan: Plan, meeting_fm: dict[str, str], today: str
) -> str:
    out = [
        "---",
        f"title: {json.dumps(item.title, ensure_ascii=False)}",
        f"status: {item.column}",
    ]
    if item.owner:
        out.append(f"owner: {item.owner}")
    if item.due:
        out.append(f"due: {item.due}")
    out += [f"created: {today}", f"updated: {today}"]
    if item.level != "project" and plan.project:
        out.append(f"project: {json.dumps(plan.project, ensure_ascii=False)}")
    out.append(f"source: {plan.source}")
    if item.note:
        out.append(f"meeting_note: {json.dumps(item.note, ensure_ascii=False)}")
    out += ["---", ""]
    title = meeting_fm.get("title") or Path(plan.meeting).stem
    when = (meeting_fm.get("date") or "")[:10]
    out.append(
        f"From meeting {json.dumps(title, ensure_ascii=False)}"
        + (f" ({when})." if when else ".")
    )
    return "\n".join(out) + "\n"


def parse_list_value(value: str) -> list[str]:
    value = split_comment(value)[0]
    if not value:
        return []
    if value.startswith("[") and value.endswith("]"):
        inner = value[1:-1].strip()
        return [unquote(v) for v in inner.split(",") if v.strip()] if inner else []
    return [unquote(value)]


def update_meeting(lines: list[str], refs: list[str], today: str, stamp_closed: bool = True) -> list[str]:
    """Merge refs into linked_tasks (flow style) and, unless the meeting is still running, stamp closed: if empty or
    missing."""
    lines = list(lines)
    bounds = split_frontmatter(lines)
    if not bounds:
        return [
            "---",
            f"linked_tasks: [{', '.join(refs)}]",
            *([f"closed: {today}"] if stamp_closed else []),
            "---",
            *lines,
        ]
    start, end = bounds
    current: list[str] = []
    for idx in range(start + 1, end):
        m = FM_KEY_RE.match(lines[idx])
        if (
            m
            and m.group(1) == "linked_tasks"
            and not lines[idx].startswith((" ", "\t"))
        ):
            value, comment = split_comment(m.group(2))
            current = parse_list_value(value)
            stop = idx + 1
            if not value:
                while stop < end and re.match(r"^\s+-\s+", lines[stop]):
                    current.append(unquote(re.sub(r"^\s+-\s+", "", lines[stop])))
                    stop += 1
            merged = list(dict.fromkeys([*current, *refs]))
            lines[idx:stop] = [
                f"linked_tasks: [{', '.join(merged)}]"
                + (f"  {comment}" if comment else "")
            ]
            end -= stop - idx - 1
            break
    else:
        lines.insert(end, f"linked_tasks: [{', '.join(refs)}]")
        end += 1
    if not stamp_closed:
        return lines
    for idx in range(start + 1, end):
        m = FM_KEY_RE.match(lines[idx])
        if m and m.group(1) == "closed" and not lines[idx].startswith((" ", "\t")):
            value, comment = split_comment(m.group(2))
            if not unquote(value):
                lines[idx] = f"closed: {today}" + (f"  {comment}" if comment else "")
            break
    else:
        lines.insert(end, f"closed: {today}")
    return lines


def write_plan(plan: Plan, meeting: Meeting, today: str) -> None:
    meeting_fm = frontmatter_scalars(meeting.lines)
    for item in plan.items:
        if item.action != "create":
            continue
        path = Path(item.path)
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("x", encoding="utf-8", newline="\n") as fh:
                fh.write(task_text(item, plan, meeting_fm, today))
        except FileExistsError as exc:
            raise UsageError(f"{path} appeared while writing - run again") from exc
        except OSError as exc:
            raise UsageError(f"cannot write {path}: {exc.strerror or exc}") from exc
        plan.created.append(str(path))
    text = (
        meeting.newline.join(update_meeting(meeting.lines, plan.linked_tasks, today, stamp_closed=not plan.item_mode))
        + meeting.newline
    )
    data = (codecs.BOM_UTF8 if meeting.bom else b"") + text.encode("utf-8")
    try:
        meeting.path.write_bytes(data)
    except OSError as exc:
        raise UsageError(
            f"cannot update {plan.meeting}: {exc.strerror or exc}"
        ) from exc
    plan.meeting_updated = True


# --- output ------------------------------------------------------------------


def display(path: str) -> str:
    try:
        return os.path.relpath(path)
    except ValueError:
        return path


def render_text(plan: Plan) -> str:
    out = [f"Meeting: {display(plan.meeting)} ({plan.meeting_level})"]
    if plan.project_source == "card":
        out.append(f"Project: {plan.project} (the card this folder belongs to)")
    elif plan.project_source == "--project":
        out.append(f"Project: {plan.project} (--project)")
    elif plan.project_source == "none":
        out.append("Project: none - no registered card for this folder")
    out.append(
        "Written:" if plan.meeting_updated else "Plan (dry run - nothing written):"
    )
    for item in plan.items:
        if item.action == "error":
            where = f"line {item.line}: " if item.line else ""
            snippet = f'  "{item.text}"' if item.text else ""
            out.append(f"  ERROR   {where}{item.message}{snippet}")
            continue
        extra = ", ".join(
            x
            for x in (
                f"owner @{item.owner}" if item.owner else "",
                f"due {item.due}" if item.due else "",
            )
            if x
        )
        label = (
            "created"
            if item.action == "create" and plan.meeting_updated
            else item.action
        )
        where = f"{item.level}/{item.column}"
        out.append(
            f"  {label:<7} {where:<16} {item.slug:<28} {item.title}"
            + (f"  [{extra}]" if extra else "")
        )
    if not plan.items:
        out.append("  (no open action items)")
    if plan.reported:
        out.append("Reported (agenda Updates and Tensions):")
        for entry in plan.reported:
            where = f"in {entry['column']}" if entry["column"] else entry["message"]
            out.append(f"  {entry['section']:<8} {entry['level']}:{entry['slug']:<28} {where}")
    out += [f"Warning: {w}" for w in plan.warnings]
    if plan.skipped:
        checked = sum(1 for s in plan.skipped if s["reason"] == "checked")
        plain = [s for s in plan.skipped if s["reason"] == "not a checkbox"]
        out.append(f"Skipped: {checked} checked, {len(plain)} not a checkbox")
        out += [f"  line {s['line']}: {s['text']}" for s in plain]
    to_create = sum(1 for i in plan.items if i.action == "create")
    if plan.errors:
        out.append(
            f"{plan.errors} error(s) - fix the meeting note or ask the person, then run again. Nothing was written."
        )
    elif plan.meeting_updated:
        out.append(
            f"Created {len(plan.created)} task file(s); linked_tasks"
            + (" updated (the meeting is still running)." if plan.item_mode else " and closed: updated in the meeting file.")
        )
    else:
        out.append(
            f"Run again with --write to create {to_create} task file(s) and update linked_tasks."
        )
    return "\n".join(out)


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        prog="meeting_close.py",
        description="Turn a meeting note's open action items into /tasks task files. Dry run unless --write. "
        "Never sends invites or emails and never pushes.",
    )
    ap.add_argument(
        "meeting",
        help="path to the meeting file (e.g. .neuroflow/meetings/2026-04-20-weekly-lab.md)",
    )
    ap.add_argument(
        "--project-root",
        help="project root holding .neuroflow/ (default: derived from a project meeting, else cwd)",
    )
    ap.add_argument("--flowie-root", help="flowie repo (default: ~/.neuroflow/flowie)")
    ap.add_argument(
        "--hive-root",
        help="hive cache folder (~/.neuroflow/hives/<org-repo>); needed for [hive/...] items",
    )
    ap.add_argument(
        "--project",
        help="the project card id flowie/hive tasks name (default: this folder's card, as /tasks resolves it)",
    )
    ap.add_argument("--home", help=argparse.SUPPRESS)  # stands in for the home folder (tests)
    ap.add_argument(
        "--item",
        type=int,
        metavar="LINE",
        help="only the action item on this line of the meeting file; closed: stays empty (/meeting --live)",
    )
    ap.add_argument(
        "--section",
        default="Action Items",
        help="heading of the action-items section (default: %(default)s)",
    )
    ap.add_argument(
        "--today",
        help="date to stamp as created/updated/closed (YYYY-MM-DD, default: today)",
    )
    ap.add_argument(
        "--write",
        action="store_true",
        help="create the task files and update the meeting (default: dry run)",
    )
    ap.add_argument("--json", action="store_true", help="print the plan as JSON")
    ap.add_argument(
        "--ignore-live",
        action="store_true",
        help="close a hive meeting that has live events from the app here, without merging them",
    )
    return ap


LIVE_KINDS = ("note", "action", "decision", "outcome", "tension", "digest", "minutes")


def live_events(meeting: Meeting) -> int:
    """How many lines the app's live meeting wrote for this hive meeting (app/live/{meeting}/*.jsonl): notes, actions,
    decisions, outcomes, tensions, the digest. Only the app's close merges them into the file (#312)."""
    root = meeting.roots.get("hive") if meeting.level == "hive" else None
    folder = root / "app" / "live" / meeting.path.stem if root is not None else None
    count = 0
    for log in sorted(folder.glob("*.jsonl")) if folder is not None and folder.is_dir() else []:
        try:
            text = log.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        for line in text.splitlines():
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if isinstance(row, dict) and row.get("kind") in LIVE_KINDS:
                count += 1
    return count


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except (ValueError, OSError):
            pass
    try:
        args = build_parser().parse_args(argv)
    except SystemExit as exc:
        return 0 if exc.code == 0 else 2
    try:
        today = (
            date.fromisoformat(args.today).isoformat()
            if args.today
            else datetime.now().astimezone().date().isoformat()
        )
    except ValueError:
        print(
            f"meeting_close: --today '{args.today}' is not YYYY-MM-DD", file=sys.stderr
        )
        return 2
    try:
        meeting = load_meeting(args)
        live = live_events(meeting) if args.item is None and not args.ignore_live else 0
        if live:
            message = (f"this meeting has {live} live lines from the app (app/live/{meeting.path.stem}/): close it in "
                       "the app (Meetings → Close), which merges them with the notes, updates, tension outcomes and "
                       "transcripts; --ignore-live closes it here without them")
            print(json.dumps({"finding": message, "live_events": live}) if args.json else f"meeting_close: {message}")
            return 1
        plan = build_plan(args, meeting)
        if args.write and plan.errors == 0:
            write_plan(plan, meeting, today)
    except UsageError as exc:
        print(f"meeting_close: {exc}", file=sys.stderr)
        return 2
    if args.json:
        payload = asdict(plan)
        payload["errors"] = plan.errors
        print(json.dumps(payload, indent=2, ensure_ascii=False))
    else:
        print(render_text(plan))
    return 1 if plan.errors else 0


if __name__ == "__main__":
    sys.exit(main())
