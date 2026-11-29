#!/usr/bin/env python3
"""repo_checks - the one implementation of every mechanical check on the neuroflow plugin repo.

validate_pr.py runs this registry on every PR (CI) and locally; sentinel_check.py runs it
daily and posts the report; agents/sentinel-dev.md cites the same ids and adds only the
judgement checks. Stdlib only. Every check takes the repo root from a Context, so the tests
in tests/automation/ run them on fixture repos.

Ids are stable: never renumber or reuse one - retire it instead.

  V1   manifests are valid JSON (plugin.json, marketplace.json, hooks/hooks.json)
  V2   version sync: plugin.json = marketplace.json plugins[].version = mkdocs.yml extra.version
       = .neuroflow/project_config.md plugin_version (the four sites bump_version.py writes)
  V3   command frontmatter: name (= filename), description, phase (canonical), reads, writes,
       lifecycle (full | light | quiet); optional requires / produces / next lists, where
       next names existing commands; optional argument-hint
  V4   every command has a docs page docs/commands/<name>.md
  V5   skill folder = SKILL.md name; agent filename = agent name; boolean skill flags
  V6   hooks/hooks.json: hook structure; every command hook ends with `; true` or `|| true`;
       an optional `modules` key names exactly one existing hooks-module file
  V7   (needs a base ref) substantive changes bump the plugin.json version
  V8   rule markers: every <!-- nf-rule: ID --> uses an id from neuroflow-core's rule table,
       and every id a mod guard cites (hooks/mod/) has a marker in skills/ or commands/
  V9   name collisions: no skill folder shares a command's name (the command shadows it)
  V10  propagation: every command, skill and agent appears in README.md and the mkdocs nav;
       every relative link and image in README.md resolves (Markdown targets, HTML src, href
       and srcset; a link into the docs site names a page in docs/; an in-page #anchor that no
       heading or id defines warns); the mkdocs.yml theme logo and favicon and the plugin.json
       icon exist; the nav has no dead links and lists each page once
  V11  dead neuroflow:<name> references inside SKILL.md files
  V12  release notes: README.md has one What's new section (two or more fail; none, or one
       for another version than plugin.json, warns); docs/changelog.md lists that version
       first (warn)
  V13  plugin-repo memory (warn): the repo's own .neuroflow/ holds only reasoning/ and sessions/
  V14  sensitive info: PEM private keys (fail); emails and hardcoded secrets (warn, human review)
  V15  path hygiene (warn): stale flowie/hive paths and legacy field names
  V16  project-optional commands: a utility command that writes a personal or team level (a path
       under ~/.neuroflow/ other than user.yaml) never stops just because .neuroflow/ is missing
  V17  In short: from 0.2.32 on, the docs/changelog.md entry for plugin.json's version opens with an
       `**In short:** ...` line (an optional `**Try:** ...` line may follow) - /news and the what's-new
       notice show it; parsed by skills/neuroflow-core/scripts/news.py
  V18  What's new video: a release (0.2.32 on) that has a video has its chapters file, poster and player, and a
       chapter covers every bullet of its changelog entry; a release without one passes (release_video.py)
  V19  mod tests only in the mod: `claude plugin test .` runs every *.test.ts / *.test.tsx in the plugin
       as a mod test, so one anywhere but hooks/mod/ (the /app's Vitest files, say) breaks it - name
       those *.spec.ts(x)
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import subprocess
import sys
import urllib.parse
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

ROOT = Path(__file__).resolve().parents[2]
CORE_SKILL = "skills/neuroflow-core/SKILL.md"
FAIL, WARN = "fail", "warn"
FIX_VERSION_SYNC = "version-sync"
# Never read by a check: caches and installed toolchains (skills/phase-app/web/node_modules is a dev-only npm install).
_SKIP_PARTS = {"__pycache__", "node_modules"}


def _load_nf_check():
    """Reuse the frontmatter parser and phase reader of nf_check.py (one parser, not three)."""
    path = Path(__file__).resolve().parents[2] / "skills" / "neuroflow-core" / "scripts" / "nf_check.py"
    name = "neuroflow_nf_check"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


nf = _load_nf_check()


def _load_news():
    """news.py is the one home of the changelog parser (/news, the what's-new notice, V17)."""
    path = Path(__file__).resolve().parents[2] / "skills" / "neuroflow-core" / "scripts" / "news.py"
    name = "neuroflow_news"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


@dataclass(frozen=True)
class Finding:
    check: str
    message: str
    severity: str = FAIL
    fix: str = ""  # FIX_VERSION_SYNC when sentinel_check.py may apply it


@dataclass
class Context:
    root: Path
    base: str | None = None


@dataclass(frozen=True)
class Check:
    id: str
    title: str
    func: Callable[[Context], list[Finding]]
    needs_base: bool = False


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _read(path: Path) -> str:
    return nf._read(path)


def read_raw(path: Path) -> str:
    """Read keeping line endings as they are (writers must not turn LF into CRLF)."""
    with open(path, encoding="utf-8", newline="") as fh:
        return fh.read()


def write_raw(path: Path, text: str) -> None:
    with open(path, "w", encoding="utf-8", newline="") as fh:
        fh.write(text)


def read_frontmatter(path: Path) -> dict | None:
    return nf.split_frontmatter(_read(path))[0]


def command_names(root: Path) -> set[str]:
    return {p.stem for p in (root / "commands").glob("*.md")}


def skill_names(root: Path) -> set[str]:
    return {p.parent.name for p in (root / "skills").glob("*/SKILL.md")}


def agent_names(root: Path) -> set[str]:
    return {p.stem for p in (root / "agents").glob("*.md")}


def _git(root: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=root, capture_output=True, text=True, check=False).stdout.strip()


# ---------------------------------------------------------------------------
# Version sites (V2, bump_version.py, sentinel_check.py auto-fix)
# ---------------------------------------------------------------------------

PLUGIN_JSON = ".claude-plugin/plugin.json"
MARKETPLACE_JSON = ".claude-plugin/marketplace.json"
MKDOCS_YML = "mkdocs.yml"
REPO_CONFIG = ".neuroflow/project_config.md"
VERSION_SITES = (PLUGIN_JSON, MARKETPLACE_JSON, MKDOCS_YML, REPO_CONFIG)
_SITE_FIELD = {
    PLUGIN_JSON: "version",
    MARKETPLACE_JSON: "plugins[].version",
    MKDOCS_YML: "extra.version",
    REPO_CONFIG: "plugin_version",
}
_JSON_VERSION_RE = re.compile(r'("version"\s*:\s*")([^"]*)(")')
_CONFIG_VERSION_RES = (
    re.compile(r"(?m)^(plugin_version:[ \t]*[\"']?)([^\"'\s#]+)"),
    re.compile(r"(\*\*Plugin version:\*\*[ \t]*)(\S+)"),
)


def _yaml_child_span(text: str, block: str, key: str) -> tuple[int, int] | None:
    """Character span of the scalar `block:` -> `key:` in a YAML file read as text (stdlib only).

    Only a direct child of the top-level `block:` counts, never a deeper key of the same name
    (`theme: icon: logo:` is not `theme: logo:`)."""
    m = re.search(rf"(?m)^{re.escape(block)}:[ \t]*(?:#[^\n]*)?\r?$", text)
    if not m:
        return None
    start = m.end()
    nxt = re.search(r"(?m)^(?=\S)", text[start + 1:])
    end = start + 1 + nxt.start() if nxt else len(text)
    indents = [len(i) for i in re.findall(r"(?m)^([ \t]+)[^\s#]", text[start:end])]
    if not indents:
        return None
    for vm in re.finditer(rf"(?m)^([ \t]+){re.escape(key)}:[ \t]*[\"']?([^\"'\s#]+)", text[start:end]):
        if len(vm.group(1)) == min(indents):
            return start + vm.start(2), start + vm.end(2)
    return None


def _mkdocs_extra_version_span(text: str) -> tuple[int, int] | None:
    """Character span of the `extra:` -> `version:` value (never another `version:` key)."""
    return _yaml_child_span(text, "extra", "version")


def site_versions(root: Path, rel: str) -> list[str] | None:
    """Versions recorded at one site; None when the file is absent, [] when none is found."""
    path = root / rel
    if not path.is_file():
        return None
    text = read_raw(path)
    if rel in (PLUGIN_JSON, MARKETPLACE_JSON):
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            return []
        if rel == PLUGIN_JSON:
            v = data.get("version") if isinstance(data, dict) else None
            return [v] if isinstance(v, str) and v else []
        plugins = data.get("plugins") if isinstance(data, dict) else None
        return [str(e.get("version") or "") for e in plugins or [] if isinstance(e, dict)]
    if rel == MKDOCS_YML:
        span = _mkdocs_extra_version_span(text)
        return [text[span[0]:span[1]]] if span else []
    for rx in _CONFIG_VERSION_RES:
        m = rx.search(text)
        if m:
            return [m.group(2)]
    return []


def set_site_version(root: Path, rel: str, version: str) -> bool:
    """Rewrite only the version string at one site, keeping formatting. True if changed."""
    path = root / rel
    if not path.is_file():
        return False
    text = read_raw(path)
    if rel == PLUGIN_JSON:
        new = _JSON_VERSION_RE.sub(lambda m: m.group(1) + version + m.group(3), text, count=1)
    elif rel == MARKETPLACE_JSON:
        i = text.find('"plugins"')
        if i == -1:
            return False
        new = text[:i] + _JSON_VERSION_RE.sub(lambda m: m.group(1) + version + m.group(3), text[i:])
    elif rel == MKDOCS_YML:
        span = _mkdocs_extra_version_span(text)
        if not span:
            return False
        new = text[:span[0]] + version + text[span[1]:]
    else:
        new = text
        for rx in _CONFIG_VERSION_RES:
            if rx.search(text):
                new = rx.sub(lambda m: m.group(1) + version, text, count=1)
                break
    if new == text:
        return False
    write_raw(path, new)
    return True


def sync_versions(root: Path, version: str | None = None) -> list[str]:
    """Write `version` (default: plugin.json's) to every site that differs; return the changed sites."""
    if version is None:
        current = site_versions(root, PLUGIN_JSON) or []
        if not current:
            return []
        version = current[0]
    changed = []
    for rel in VERSION_SITES:
        found = site_versions(root, rel)
        if found is not None and any(v != version for v in found) and set_site_version(root, rel, version):
            changed.append(rel)
    return changed


# ---------------------------------------------------------------------------
# V1 - V7: structure, frontmatter, manifests, hooks, versions
# ---------------------------------------------------------------------------

MANIFESTS = (PLUGIN_JSON, MARKETPLACE_JSON, "hooks/hooks.json")
LIFECYCLES = ("full", "light", "quiet")
REQUIRED_COMMAND_KEYS = ("name", "description", "phase", "reads", "writes", "lifecycle")
OPTIONAL_LIST_KEYS = ("requires", "produces", "next")
BOOLEAN_SKILL_FLAGS = ("user-invocable", "disable-model-invocation")


def v1_json(ctx: Context) -> list[Finding]:
    out = []
    for rel in MANIFESTS:
        path = ctx.root / rel
        if not path.is_file():
            out.append(Finding("V1", f"{rel} is missing"))
            continue
        try:
            json.loads(_read(path))
        except json.JSONDecodeError as exc:
            out.append(Finding("V1", f"{rel} is not valid JSON: {exc}"))
    return out


def v2_versions(ctx: Context) -> list[Finding]:
    found = site_versions(ctx.root, PLUGIN_JSON)
    if found is None:
        return []  # V1 reports the missing manifest
    if not found:
        return [Finding("V2", f"{PLUGIN_JSON} has no version field")]
    want = found[0]
    out = []
    for rel in (MARKETPLACE_JSON, MKDOCS_YML, REPO_CONFIG):
        got = site_versions(ctx.root, rel)
        if got is None:
            if rel == MKDOCS_YML:
                out.append(Finding("V2", f"{rel} is missing"))
            continue  # V1 reports marketplace.json; the repo memory file is optional
        if not got:
            out.append(Finding("V2", f"{rel} records no {_SITE_FIELD[rel]}"))
        for v in got:
            if v != want:
                out.append(Finding("V2", f"{rel} {_SITE_FIELD[rel]} {v!r} != plugin.json {want!r} "
                                         "(python scripts/automation/bump_version.py --sync)", fix=FIX_VERSION_SYNC))
    return out


def v3_commands(ctx: Context) -> list[Finding]:
    out = []
    phases = nf.canonical_phases(ctx.root)
    if not phases:
        out.append(Finding("V3", f"could not find the canonical phase list (**Valid `phase:` frontmatter values:**) in {CORE_SKILL}"))
    commands = command_names(ctx.root)
    for cmd in sorted((ctx.root / "commands").glob("*.md")):
        rel = f"commands/{cmd.name}"
        fm = read_frontmatter(cmd)
        if fm is None:
            out.append(Finding("V3", f"{rel} has no frontmatter block"))
            continue
        for key in REQUIRED_COMMAND_KEYS:
            if key not in fm:
                hint = " (full | light | quiet - see neuroflow-core, Command frontmatter standard)" if key == "lifecycle" else ""
                out.append(Finding("V3", f"{rel} frontmatter is missing `{key}:`{hint}"))
        name = fm.get("name")
        if name and name != cmd.stem:
            out.append(Finding("V3", f"{rel} frontmatter name `{name}` != filename `{cmd.stem}`"))
        phase = fm.get("phase")
        if phases and phase and phase not in phases:
            out.append(Finding("V3", f"{rel} declares phase `{phase}` - not in the canonical taxonomy "
                                     f"({', '.join(sorted(phases))})"))
        lifecycle = fm.get("lifecycle")
        if "lifecycle" in fm and lifecycle not in LIFECYCLES:
            out.append(Finding("V3", f"{rel} has `lifecycle: {lifecycle}` - must be one of {', '.join(LIFECYCLES)}"))
        for key in OPTIONAL_LIST_KEYS:
            value = fm.get(key)
            if key not in fm or value is None:
                continue
            if not isinstance(value, list):
                out.append(Finding("V3", f"{rel} `{key}:` must be a list"))
            elif any(not isinstance(v, str) or not v.strip() for v in value):
                out.append(Finding("V3", f"{rel} `{key}:` entries must be non-empty strings"))
        next_list = fm.get("next") if isinstance(fm.get("next"), list) else []
        for target in next_list:
            if not isinstance(target, str) or not target.strip():
                continue
            bare = target.strip()
            if bare.startswith("/") or ":" in bare:
                out.append(Finding("V3", f"{rel} `next:` entry `{bare}` - use bare command names (no slash, no namespace)"))
            elif bare not in commands:
                out.append(Finding("V3", f"{rel} `next:` names `{bare}`, which is not a command"))
        hint = fm.get("argument-hint")
        if "argument-hint" in fm and (not isinstance(hint, str) or not hint.strip()):
            out.append(Finding("V3", f"{rel} `argument-hint:` must be a non-empty string"))
    return out


def v4_docs_pages(ctx: Context) -> list[Finding]:
    return [
        Finding("V4", f"commands/{name}.md has no docs page at docs/commands/{name}.md")
        for name in sorted(command_names(ctx.root))
        if not (ctx.root / "docs" / "commands" / f"{name}.md").is_file()
    ]


def v5_names(ctx: Context) -> list[Finding]:
    out = []
    for skill_md in sorted((ctx.root / "skills").glob("*/SKILL.md")):
        folder = skill_md.parent.name
        rel = f"skills/{folder}/SKILL.md"
        fm = read_frontmatter(skill_md)
        if fm is None:
            out.append(Finding("V5", f"{rel} has no frontmatter block"))
            continue
        name = fm.get("name")
        if not name:
            out.append(Finding("V5", f"{rel} frontmatter is missing `name:`"))
        elif name != folder:
            out.append(Finding("V5", f"{rel} frontmatter name `{name}` != folder `{folder}`"))
        for flag in BOOLEAN_SKILL_FLAGS:
            if flag in fm and str(fm[flag]).lower() not in ("true", "false"):
                out.append(Finding("V5", f"{rel} `{flag}: {fm[flag]}` must be true or false"))
    for agent in sorted((ctx.root / "agents").glob("*.md")):
        fm = read_frontmatter(agent) or {}
        name = fm.get("name")
        if not name:
            out.append(Finding("V5", f"agents/{agent.name} frontmatter is missing `name:`"))
        elif name != agent.stem:
            out.append(Finding("V5", f"agents/{agent.name} frontmatter name `{name}` != filename `{agent.stem}`"))
    return out


_SUPPRESSED_RE = re.compile(r"(;|\|\|)\s*true\s*$")
_MODULE_SUFFIXES = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"}


def v6_hooks(ctx: Context) -> list[Finding]:
    path = ctx.root / "hooks" / "hooks.json"
    try:
        data = json.loads(_read(path)) if path.is_file() else None
    except json.JSONDecodeError:
        return []  # V1 reports it
    if data is None:
        return []
    if not isinstance(data, dict):
        return [Finding("V6", "hooks/hooks.json must be a JSON object")]
    out = []
    unknown = sorted(set(data) - {"description", "hooks", "modules"})
    if unknown:
        out.append(Finding("V6", f"hooks/hooks.json has unknown top-level key(s): {', '.join(unknown)}", WARN))
    if "hooks" not in data and "modules" not in data:
        out.append(Finding("V6", "hooks/hooks.json needs `hooks`, `modules`, or both"))
    hooks = data.get("hooks") or {}
    if not isinstance(hooks, dict):
        out.append(Finding("V6", "`hooks` must map event names to lists"))
        hooks = {}
    for event, groups in hooks.items():
        if not isinstance(groups, list):
            out.append(Finding("V6", f"`{event}` must be a list of hook groups"))
            continue
        for group in groups:
            if not isinstance(group, dict):
                out.append(Finding("V6", f"`{event}` has a hook group that is not an object"))
                continue
            if "matcher" in group and not isinstance(group["matcher"], str):
                out.append(Finding("V6", f"`{event}` matcher must be a string"))
            entries = group.get("hooks")
            if not isinstance(entries, list) or not entries:
                out.append(Finding("V6", f"`{event}` (matcher {group.get('matcher', '-')}) has an empty `hooks` list"))
                continue
            for hook in entries:
                if not isinstance(hook, dict) or "type" not in hook:
                    out.append(Finding("V6", f"`{event}` has a hook without `type`"))
                    continue
                if hook["type"] != "command":
                    continue
                cmd = hook.get("command")
                if not isinstance(cmd, str) or not cmd.strip():
                    out.append(Finding("V6", f"`{event}` command hook has no `command`"))
                elif not _SUPPRESSED_RE.search(cmd):
                    out.append(Finding("V6", f"`{event}` hook command does not end with `; true` or `|| true` "
                                             f"(hooks must fail silently): {cmd[:60]}..."))
    if "modules" in data:
        mods = data["modules"]
        if not isinstance(mods, list) or len(mods) != 1 or not isinstance(mods[0], str) or not mods[0].strip():
            out.append(Finding("V6", "`modules` must be a list with exactly one module path "
                                     "(Claude Code loads one hooks module per plugin and refuses a second entry)"))
        else:
            rel = mods[0].strip()
            candidates = (path.parent / rel, ctx.root / rel)
            target = next((c for c in candidates if c.is_file()), None)
            if target is None:
                out.append(Finding("V6", f"`modules` entry `{rel}` does not resolve to a file (relative to hooks/)"))
            elif target.suffix not in _MODULE_SUFFIXES:
                out.append(Finding("V6", f"`modules` entry `{rel}` is not a .ts/.tsx/.js module file", WARN))
    return out


NO_BUMP_FILES = frozenset({PLUGIN_JSON, MARKETPLACE_JSON, MKDOCS_YML, "README.md", "docs/changelog.md"})
NO_BUMP_PREFIXES = (".github/", "scripts/automation/", ".githooks/", ".neuroflow/", "tests/")


def substantive_changes(paths) -> list[str]:
    """Changed paths that need a version bump (shared with .githooks/pre-push)."""
    return [p for p in paths if p and p not in NO_BUMP_FILES and not p.startswith(NO_BUMP_PREFIXES)]


def v7_version_bump(ctx: Context) -> list[Finding]:
    changed = _git(ctx.root, "diff", "--name-only", f"{ctx.base}...HEAD").splitlines()
    substantive = substantive_changes(changed)
    if not substantive:
        return []
    try:
        old = json.loads(_git(ctx.root, "show", f"{ctx.base}:{PLUGIN_JSON}") or "{}").get("version")
    except (json.JSONDecodeError, AttributeError):
        old = None
    new = (site_versions(ctx.root, PLUGIN_JSON) or [None])[0]
    if old and new and old == new:
        return [Finding("V7", f"{len(substantive)} substantive file(s) changed vs {ctx.base} but plugin.json is still "
                              f"{new} - bump the patch version (python scripts/automation/bump_version.py)")]
    return []


# ---------------------------------------------------------------------------
# V8 - V11: rule markers, collisions, propagation, references
# ---------------------------------------------------------------------------

RULE_ID_RE = re.compile(r"^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$")
MARKER_RE = re.compile(r"<!--\s*nf-rule:\s*([A-Za-z0-9_-]+)\s*-->")
# A guard cites its rule as the literal `nf-rule: RULE-ID` (comment or reason string);
# placeholders such as `nf-rule: ID` in documentation are not ids.
GUARD_CITE_RE = re.compile(r"nf-rule:\s*([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+)\b")
# The initial rule set of the contracts; used only while neuroflow-core has no rule table.
C7_INITIAL_IDS = frozenset({
    "PREREG-FROZEN", "RAW-READONLY", "MEMORY-PURITY", "GIT-NO-SECRETS", "GIT-ALIAS-SCOPE",
    "ETHICS-GATE", "EGRESS-CONFIRM", "PARTICIPANT-ROUTE", "LOGIN-NODE",
})
_GUARD_SUFFIXES = _MODULE_SUFFIXES | {".json"}


def _heading_section(text: str, pattern: str) -> str:
    lines = text.splitlines()
    for i, line in enumerate(lines):
        m = re.match(r"^(#{2,6})\s+(.*)$", line)
        if m and re.search(pattern, m.group(2), re.I):
            level = len(m.group(1))
            for j in range(i + 1, len(lines)):
                h = re.match(r"^(#{1,6})\s", lines[j])
                if h and len(h.group(1)) <= level:
                    return "\n".join(lines[i:j])
            return "\n".join(lines[i:])
    return ""


def rule_ids(root: Path) -> tuple[set[str], bool]:
    """Rule ids from neuroflow-core's rule-marker table: (ids, read_from_core)."""
    core = _read(root / CORE_SKILL)
    for text in (_heading_section(core, r"rule marker|nf-rule"), core):
        ids = {c.strip().strip("`*").strip() for c in nf.table_first_cells(text)}
        ids = {c for c in ids if RULE_ID_RE.match(c)}
        if ids:
            return ids, True
    return set(C7_INITIAL_IDS), False


def _prose_files(root: Path) -> list[Path]:
    files = sorted(p for p in (root / "skills").rglob("*.md") if not _SKIP_PARTS & set(p.parts))
    files += sorted((root / "commands").glob("*.md"))
    return files + sorted((root / "agents").glob("*.md"))


def _markers(line: str) -> list[str]:
    """Marker ids on a prose line, skipping examples inside `inline code`."""
    return [m.group(1) for m in MARKER_RE.finditer(line) if line[:m.start()].count("`") % 2 == 0]


def v8_rule_markers(ctx: Context) -> list[Finding]:
    out = []
    ids, from_core = rule_ids(ctx.root)
    if not from_core:
        out.append(Finding("V8", f"no rule-marker table found in {CORE_SKILL}; checked against the initial rule set", WARN))
    marked: set[str] = set()
    for path in _prose_files(ctx.root):
        rel = path.relative_to(ctx.root).as_posix()
        lines = _read(path).splitlines()
        fenced = False
        for i, line in enumerate(lines):
            if line.lstrip().startswith(("```", "~~~")):
                fenced = not fenced
            if fenced:
                continue
            for rid in _markers(line):
                if rid not in ids:
                    out.append(Finding("V8", f"{rel}:{i + 1} marker uses unknown rule id `{rid}` "
                                             f"(known: {', '.join(sorted(ids))})"))
                    continue
                if not rel.startswith("agents/"):
                    marked.add(rid)
                if MARKER_RE.fullmatch(line.strip()) and (i + 1 >= len(lines) or not lines[i + 1].strip()):
                    out.append(Finding("V8", f"{rel}:{i + 1} marker `{rid}` must sit on the line before its rule", WARN))
    mod_dir = ctx.root / "hooks" / "mod"
    if mod_dir.is_dir():
        guard_files = (p for p in mod_dir.rglob("*") if p.is_file() and p.suffix in _GUARD_SUFFIXES
                       and "tests" not in p.relative_to(mod_dir).parts and ".test." not in p.name)
        for path in sorted(guard_files):
            rel = path.relative_to(ctx.root).as_posix()
            for rid in sorted(set(GUARD_CITE_RE.findall(_read(path)))):
                if rid not in ids:
                    out.append(Finding("V8", f"{rel} cites unknown rule id `{rid}`"))
                elif rid not in marked:
                    out.append(Finding("V8", f"{rel} enforces `{rid}`, but no `<!-- nf-rule: {rid} -->` marker exists in "
                                             "skills/ or commands/ (a guard may only enforce a rule the prose states)"))
    for rid in sorted(ids - marked):
        out.append(Finding("V8", f"rule `{rid}` has no marker in skills/ or commands/ yet", WARN))
    return out


def v9_collisions(ctx: Context) -> list[Finding]:
    skills, commands, agents = skill_names(ctx.root), command_names(ctx.root), agent_names(ctx.root)
    out = [
        Finding("V9", f"skills/{name}/ has the same name as commands/{name}.md - the command shadows the skill, so "
                      f"'read the neuroflow:{name} skill' loads the command (rename the skill folder)")
        for name in sorted(skills & commands)
    ]
    out += [
        Finding("V9", f"agents/{name}.md and skills/{name}/ share a name - confusing in references", WARN)
        for name in sorted(agents & skills)
    ]
    return out


def mkdocs_nav_paths(mkdocs_text: str) -> list[str]:
    lines = mkdocs_text.splitlines()
    try:
        start = next(i for i, line in enumerate(lines) if re.match(r"^nav:\s*$", line))
    except StopIteration:
        return []
    paths = []
    for line in lines[start + 1:]:
        if line and not line[0].isspace() and not line.startswith("-"):
            break
        m = re.search(r"([A-Za-z0-9_./-]+\.md)[\"']?\s*$", line)
        if m:
            paths.append(m.group(1))
    return paths


_FENCE_RE = re.compile(r"(?ms)^[ \t]*(`{3,}|~{3,})[^\n`]*$.*?^[ \t]*\1[`~]*[ \t]*$")
_HTML_COMMENT_RE = re.compile(r"(?s)<!--.*?-->")
_CODE_SPAN_RE = re.compile(r"(`+)(?!`)(?:(?!\1).)+?(?<!`)\1(?!`)")
_MD_TARGET_RE = re.compile(r"\]\(\s*(?:<([^>\n]*)>|([^)\s]+))")
_MD_REF_DEF_RE = re.compile(r"(?m)^[ \t]{0,3}\[(?!\^)[^\]\n]+\]:[ \t]*(?:<([^>\n]*)>|([^\s<]\S*))")  # not footnotes [^1]:
_HTML_TARGET_RE = re.compile(r"""(?i)\b(srcset|src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')""")
_HTML_ID_RE = re.compile(r"""(?i)\b(?:id|name)\s*=\s*(?:"([^"]*)"|'([^']*)')""")
_HEADING_RE = re.compile(r"(?m)^[ \t]{0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$")
_SCHEME_RE = re.compile(r"(?i)^(?:[a-z][a-z0-9+.-]*:|//)")


def _strip_code(text: str) -> str:
    """Markdown without fenced code and HTML comments - what GitHub renders as content."""
    return _HTML_COMMENT_RE.sub("", _FENCE_RE.sub("", text))


def github_slug(heading: str) -> str:
    """The anchor GitHub gives a heading: rendered text, lower case, punctuation dropped, spaces to -."""
    text = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", heading)  # links and images -> their text
    text = re.sub(r"<[^>]+>", "", text).replace("`", "")
    return re.sub(r"[^\w\- ]", "", text.strip().lower()).replace(" ", "-")


def readme_anchors(text: str) -> set[str]:
    """In-page anchors of a README: heading slugs (repeats get -1, -2, as on GitHub) and id/name attributes."""
    body = _strip_code(text)
    anchors: set[str] = set()
    seen: dict[str, int] = {}
    for heading in _HEADING_RE.findall(body):
        slug = github_slug(heading)
        n = seen.get(slug, 0)
        seen[slug] = n + 1
        anchors.add(slug if n == 0 else f"{slug}-{n}")
    anchors.update(a or b for a, b in _HTML_ID_RE.findall(body))
    return anchors


def readme_targets(text: str) -> list[str]:
    """Every link and image target in a README, outside code: Markdown links, images and
    reference definitions, and HTML src, href and srcset (each candidate of a srcset list)."""
    body = _CODE_SPAN_RE.sub("", _strip_code(text))
    targets = [a or b for a, b in _MD_TARGET_RE.findall(body)]
    targets += [a or b for a, b in _MD_REF_DEF_RE.findall(body)]
    for attr, dq, sq in _HTML_TARGET_RE.findall(body):
        value = dq or sq
        if attr.lower() == "srcset":
            targets += [part.split()[0] for part in value.split(",") if part.split()]
        else:
            targets.append(value)
    return [t.strip() for t in dict.fromkeys(targets) if t.strip()]


def _mkdocs_top(text: str, key: str) -> str | None:
    """A top-level scalar of mkdocs.yml (site_url, docs_dir)."""
    m = re.search(rf"(?m)^{re.escape(key)}:[ \t]*[\"']?([^\"'\s#]+)", text)
    return m.group(1) if m else None


def _mkdocs_excluded(text: str) -> list[str]:
    """The names in mkdocs.yml `exclude_docs: |` (one per line; the build serves none of them)."""
    m = re.search(r"(?m)^exclude_docs:[ \t]*\|[^\n]*\n((?:[ \t]+[^\n]*\n?)*)", text)
    if not m:
        return []
    return [line.strip().rstrip("/") for line in m.group(1).splitlines()
            if line.strip() and not line.strip().startswith("#")]


def site_page_exists(root: Path, docs_dir: str, page: str, excluded: tuple[str, ...] = ()) -> bool:
    """Whether a path on the docs site (directory URLs) is served: a page built from
    <docs_dir>/<page>.md or <page>/index.md (or a skills/ or agents/ page that docs/hooks.py copies
    in), or a static file the build copies (any suffix but .md). A folder, a Markdown source and a
    name in exclude_docs are not served; `x/index.html` is the page `x/`, and `x.html` is no page."""
    page = urllib.parse.unquote(page.split("#", 1)[0].split("?", 1)[0]).strip("/")
    if page == "index.html" or page.endswith("/index.html"):
        page = page[:-len("index.html")].rstrip("/")
    page = page or "index"
    if any(name in page.split("/") for name in excluded):
        return False
    bases = [root / docs_dir] + ([root] if page.startswith(("skills/", "agents/")) else [])
    candidates = [f"{page}.md", f"{page}/index.md"]
    suffix = Path(page).suffix.lower()
    if suffix and suffix not in (".md", ".html"):
        candidates.append(page)
    return any((b / c).is_file() for b in bases for c in candidates)


def readme_link_findings(root: Path, text: str, rel: str = "README.md") -> list[Finding]:
    """Dead relative links and images in a README (fail) and in-page anchors nothing defines (warn).
    A link into the docs site (mkdocs.yml site_url) must name a page the docs build from (fail);
    other URLs are not fetched, and an anchor in another file is not checked."""
    out = []
    anchors = readme_anchors(text)
    base = root.resolve()
    mkdocs = _read(root / MKDOCS_YML)
    site = (_mkdocs_top(mkdocs, "site_url") or "").rstrip("/")
    docs_dir = _mkdocs_top(mkdocs, "docs_dir") or "docs"
    excluded = tuple(_mkdocs_excluded(mkdocs))
    for target in readme_targets(text):
        if site and (target == site or target.startswith(site + "/")):
            if not site_page_exists(root, docs_dir, target[len(site):], excluded):
                out.append(Finding("V10", f"{rel} links to `{target}`, a site page with no source in {docs_dir}/"))
            continue
        if _SCHEME_RE.match(target):
            continue
        path, _, fragment = target.partition("#")
        path = urllib.parse.unquote(path.split("?", 1)[0]).lstrip("/")
        if not path:
            frag = urllib.parse.unquote(fragment)
            frag = frag[len("user-content-"):] if frag.startswith("user-content-") else frag
            if frag and frag not in anchors and frag.lower() not in anchors:
                out.append(Finding("V10", f"{rel} links to `#{fragment}`, which no heading or id in it defines", WARN))
            continue
        full = (root / path).resolve()
        if full != base and base not in full.parents:
            out.append(Finding("V10", f"{rel} links to `{path}`, outside the repository"))
        elif not full.exists():
            out.append(Finding("V10", f"{rel} links to non-existent file `{path}`"))
    return out


def icon_findings(root: Path) -> list[Finding]:
    """The images the site and the plugin listing name: mkdocs.yml theme logo and favicon
    (in docs_dir, or in the theme's custom_dir) and the plugin.json icon (from the repo root)."""
    out = []
    mkdocs = root / MKDOCS_YML
    if mkdocs.is_file():
        text = _read(mkdocs)
        docs_dir = _mkdocs_top(text, "docs_dir") or "docs"
        custom = _yaml_child_span(text, "theme", "custom_dir")
        bases = [root / docs_dir] + ([root / text[custom[0]:custom[1]]] if custom else [])
        for key in ("logo", "favicon"):
            span = _yaml_child_span(text, "theme", key)
            value = text[span[0]:span[1]] if span else ""
            if value and not _SCHEME_RE.match(value) and not any((b / value).is_file() for b in bases):
                out.append(Finding("V10", f"{MKDOCS_YML} theme {key} `{value}` does not exist in {docs_dir}/"))
    plugin = root / PLUGIN_JSON
    try:
        data = json.loads(_read(plugin)) if plugin.is_file() else {}
    except json.JSONDecodeError:
        data = {}  # V1 reports it
    icon = data.get("icon") if isinstance(data, dict) else None
    if isinstance(icon, str) and icon.strip() and not _SCHEME_RE.match(icon.strip()):
        if not (root / icon.strip()).is_file():
            out.append(Finding("V10", f"{PLUGIN_JSON} icon `{icon.strip()}` does not exist"))
    return out


def v10_propagation(ctx: Context) -> list[Finding]:
    out = []
    root = ctx.root
    commands, skills, agents = sorted(command_names(root)), sorted(skill_names(root)), sorted(agent_names(root))
    readme = _read(root / "README.md")
    for name in commands:
        if f"](commands/{name}.md)" not in readme:
            out.append(Finding("V10", f"commands/{name}.md has no link in README.md (Commands table row missing?)"))
    for name in skills:
        if f"](skills/{name}/SKILL.md)" not in readme:
            out.append(Finding("V10", f"skills/{name}/ has no link in README.md (Skills table row missing?)"))
    for name in agents:
        if f"](agents/{name}.md)" not in readme:
            out.append(Finding("V10", f"agents/{name}.md has no link in README.md (Agents table row missing?)"))
    # The whole README: it keeps one What's new section, and the history lives in docs/changelog.md.
    out += readme_link_findings(root, readme)
    out += icon_findings(root)

    nav = mkdocs_nav_paths(_read(root / MKDOCS_YML))
    navset = set(nav)
    for name in commands:
        if f"commands/{name}.md" not in navset:
            out.append(Finding("V10", f"commands/{name}.md is not in the mkdocs.yml nav"))
    for name in skills:
        if f"skills/{name}/SKILL.md" not in navset:
            out.append(Finding("V10", f"skills/{name}/SKILL.md is not in the mkdocs.yml nav"))
    for name in agents:
        if f"agents/{name}.md" not in navset:
            out.append(Finding("V10", f"agents/{name}.md is not in the mkdocs.yml nav"))
    for path in sorted(navset):
        if nav.count(path) > 1:
            out.append(Finding("V10", f"mkdocs.yml nav lists `{path}` {nav.count(path)} times - the sidebar repeats "
                                      f"its contents under every entry (toc.integrate); list each page once"))
    for path in sorted(navset):
        # skills/ and agents/ are copied into docs/ at build time (docs/hooks.py)
        full = root / path if path.startswith(("skills/", "agents/")) else root / "docs" / path
        if not full.exists():
            out.append(Finding("V10", f"mkdocs.yml nav references non-existent file `{path}`"))
    return out


_REF_RE = re.compile(r"neuroflow:([a-z0-9_-]+)")
_PLACEHOLDER_REFS = {"my-skill", "my-command", "skill-name", "command-name", "my-agent", "phase-"}


def v11_dead_refs(ctx: Context) -> list[Finding]:
    out = []
    known = skill_names(ctx.root) | command_names(ctx.root)
    for skill_md in sorted((ctx.root / "skills").glob("*/SKILL.md")):
        seen: set[str] = set()
        for ref in _REF_RE.findall(_read(skill_md)):
            if ref in seen or ref in _PLACEHOLDER_REFS:
                continue
            seen.add(ref)
            if ref not in known:
                out.append(Finding("V11", f"skills/{skill_md.parent.name}/SKILL.md references unknown skill/command "
                                          f"`neuroflow:{ref}`"))
    return out


# ---------------------------------------------------------------------------
# V12 - V15: release chores, repo memory, sensitive info, path hygiene
# ---------------------------------------------------------------------------


_WHATS_NEW_RE = re.compile(r"(?i)\bwhat['’]s\s+new\s+in\s+v?(\d+\.\d+\.\d+)\b")
_CHANGELOG_VERSION_RE = re.compile(r"(?m)^##[ \t]+v?(\d+\.\d+\.\d+)\b")


def readme_whats_new(text: str) -> list[str]:
    """Versions of the `What's new in X.Y.Z` mentions in a README, outside code (straight or curly apostrophe)."""
    return _WHATS_NEW_RE.findall(_CODE_SPAN_RE.sub("", _strip_code(text)))


def v12_release_notes(ctx: Context) -> list[Finding]:
    found = site_versions(ctx.root, PLUGIN_JSON) or []
    if not found:
        return []
    v = found[0]
    out = []
    readme = ctx.root / "README.md"
    if readme.is_file():
        shown = list(dict.fromkeys(readme_whats_new(_read(readme))))  # one version named twice is one section
        if len(shown) > 1:
            out.append(Finding("V12", f"README.md has {len(shown)} What's new sections ({', '.join(shown)}) - keep only "
                                      "the newest; the earlier notes live in docs/changelog.md"))
        elif not shown:
            out.append(Finding("V12", f"README.md has no `## What's new in {v}` section", WARN))
        elif shown[0] != v:
            out.append(Finding("V12", f"README.md What's new is for {shown[0]}, plugin.json is {v} - replace the "
                                      f"section with `## What's new in {v}`", WARN))
    changelog = ctx.root / "docs" / "changelog.md"
    if changelog.is_file():
        versions = _CHANGELOG_VERSION_RE.findall(_read(changelog))
        if v not in versions:
            out.append(Finding("V12", f"docs/changelog.md has no `## {v}` entry", WARN))
        elif versions[0] != v:
            out.append(Finding("V12", f"docs/changelog.md lists {versions[0]} first - the newest entry (`## {v}`) "
                                      "goes on top", WARN))
    return out


def v13_repo_memory(ctx: Context) -> list[Finding]:
    memory = ctx.root / ".neuroflow"
    if not memory.is_dir():
        return []
    skills = skill_names(ctx.root)
    out = []
    for sub in sorted(p for p in memory.iterdir() if p.is_dir() and not p.name.startswith(".")):
        if sub.name in {"reasoning", "sessions"}:
            continue
        why = "matches a skill name - skills never create their own folders" if sub.name in skills else \
            "is not reasoning/ or sessions/ - is it intentional?"
        out.append(Finding("V13", f".neuroflow/{sub.name}/ {why}", WARN))
    return out


_EMAIL_RE = re.compile(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}")
_SYNTHETIC_EMAIL_DOMAINS = (
    "example.com", "example.org", "test.com", "domain.com", "localhost",
    "users.noreply.github.com", "anthropic.com",
    "institution.edu", "university.edu", "inst.edu", "email.com",
)
# Files that DESCRIBE the patterns (the sentinel specs and the dev report) - self-referential noise.
_SELF_REFERENTIAL = {"agents/sentinel.md", "agents/sentinel-dev.md", ".neuroflow/sentinel-dev.md"}
# docs/agents/ and docs/skills/ are gitignored build-time copies made by docs/hooks.py.
_GENERATED_PREFIXES = ("docs/agents/", "docs/skills/")
_SECRET_KEY_RE = re.compile(r"(?i)\b(password|passwd|secret|api_key|token|private_key)\b\s*[:=]\s*(\S+)")
_PLACEHOLDER_VALUE_RE = re.compile(
    r"(?i)^[`\"'<{\[]*(?:[A-Z0-9_.-]+|.*(?:placeholder|example|changeme|your[_-]?|\.\.\.|…).*|\$\{?\w+\}?|dummy|none|null"
    r"|true|false|\*+)[`\"'>}\]]*[,;]?$"
)
_PEM_HEADER_RE = re.compile(r"^[\"'`]?-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")
_PEM_INLINE_RE = re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:\\n|\s)+[A-Za-z0-9+/=]{40,}")
_BASE64_LINE_RE = re.compile(r"^[\"'`]?[A-Za-z0-9+/=]{40,}")
_SCAN_DIRS = ("agents", "commands", "skills", "docs", "hooks", "scripts", ".neuroflow")
_SCAN_SUFFIXES = {".md", ".json", ".py", ".yml", ".yaml", ".js", ".sh", ".ps1", ".mjs", ".html"}


def _scan_files(root: Path, dirs: tuple[str, ...]) -> list[Path]:
    files = sorted(root.glob("*.md"))
    for d in dirs:
        base = root / d
        if base.is_dir():
            files.extend(sorted(p for p in base.rglob("*")
                                if p.is_file() and p.suffix in _SCAN_SUFFIXES and not _SKIP_PARTS & set(p.parts)))
    return files


def _mask_email(addr: str) -> str:
    local, _, domain = addr.partition("@")
    return f"{local[:1]}***@{domain[:3]}***"


def v14_sensitive(ctx: Context) -> list[Finding]:
    """CI subset of the sensitive-info audit. Real names and institutions need judgement and
    stay with the sentinel-dev agent."""
    out = []
    self_path = Path(__file__).resolve()
    for path in _scan_files(ctx.root, _SCAN_DIRS):
        if path.resolve() == self_path:
            continue
        rel = path.relative_to(ctx.root).as_posix()
        if rel in _SELF_REFERENTIAL or rel.startswith(_GENERATED_PREFIXES):
            continue
        lines = _read(path).splitlines()
        for lineno, line in enumerate(lines, 1):
            for m in _EMAIL_RE.finditer(line):
                if not m.group(0).lower().endswith(_SYNTHETIC_EMAIL_DOMAINS):
                    out.append(Finding("V14", f"{rel}:{lineno} contains an email address ({_mask_email(m.group(0))}) "
                                              "[needs human review]", WARN))
            sm = _SECRET_KEY_RE.search(line)
            value = sm.group(2) if sm else ""
            # Values with ( or { are code (os.environ.get(...), f-strings, dicts), not secrets,
            # and a secret has some substance (four or more letters or digits).
            if (sm and "(" not in value and "{" not in value and len(re.findall(r"[A-Za-z0-9]", value)) >= 4
                    and not _PLACEHOLDER_VALUE_RE.match(value)):
                out.append(Finding("V14", f"{rel}:{lineno} sets `{sm.group(1)}` to a non-placeholder value (***) "
                                          "[needs human review]", WARN))
            following = lines[lineno].strip() if lineno < len(lines) else ""
            # Key material, not a mention of the header (scanners hold the header in a regex).
            if _PEM_INLINE_RE.search(line) or (_PEM_HEADER_RE.match(line.strip()) and _BASE64_LINE_RE.match(following)):
                out.append(Finding("V14", f"{rel}:{lineno} contains PEM private-key material"))
    return out


# Files where legacy flowie/hive strings are historical or describe the patterns. README.md is
# checked: it keeps only the newest release notes, and the history lives in docs/changelog.md.
_PATH_HYGIENE_EXEMPT = {
    "docs/changelog.md", "agents/sentinel-dev.md", ".neuroflow/sentinel-dev.md",
    "scripts/automation/repo_checks.py", "hooks/hooks.json",
}
_LEGACY_FIELDS = (
    (".neuroflow/.flowie/", "old dotted path - canonical is `~/.neuroflow/flowie/`"),
    ("flowie_profile:", "old scalar field - canonical is the `flowie_profiles:` list"),
    ("flowie_project:", "legacy scalar field - replaced by the `flowie_profiles:` list"),
    ("hive_member:", "legacy scalar field - removed"),
)
# A line that names a stale path to guard against it (.gitignore entries, migration notes).
_GUARD_CONTEXT_RE = re.compile(r"(?i)legacy|migrat|deprecated|gitignore|never commit")


def v15_path_hygiene(ctx: Context) -> list[Finding]:
    out = []
    for path in _scan_files(ctx.root, _SCAN_DIRS + (".github",)):
        rel = path.relative_to(ctx.root).as_posix()
        if rel in _PATH_HYGIENE_EXEMPT or rel in _SELF_REFERENTIAL or rel.startswith(_GENERATED_PREFIXES):
            continue
        for lineno, line in enumerate(_read(path).splitlines(), 1):
            guarded = bool(_GUARD_CONTEXT_RE.search(line))
            for pattern, note in _LEGACY_FIELDS:
                if pattern in line and not guarded:
                    out.append(Finding("V15", f"{rel}:{lineno} contains stale `{pattern}` - {note}", WARN))
            for stale in (".neuroflow/flowie/", ".neuroflow/hive/"):
                if guarded:
                    continue
                idx = 0
                while (idx := line.find(stale, idx)) != -1:
                    prefix = line[max(0, idx - 1):idx]
                    context = line[max(0, idx - 40):idx]
                    # Only a path INTO the folder is a stale instruction; a bare mention of the
                    # folder is a guard (.gitignore entries, export exclusion lists).
                    inside = re.match(r"[A-Za-z0-9_{.-]", line[idx + len(stale):idx + len(stale) + 1])
                    if inside and prefix not in ("/", "\\", "~") and "USERPROFILE" not in context and "$HOME" not in context:
                        canonical = "~/.neuroflow/flowie/" if "flowie" in stale else "~/.neuroflow/hives/{org-repo}/"
                        out.append(Finding("V15", f"{rel}:{lineno} uses project-level `{stale}` - canonical is "
                                                  f"`{canonical}`", WARN))
                    idx += len(stale)
    return out


# ---------------------------------------------------------------------------
# V16: commands that work without a project
# ---------------------------------------------------------------------------

# The unconditional stop: "If `.neuroflow/` does not exist, stop ..." with no condition between the two.
_STOPS_WITHOUT_PROJECT_RE = re.compile(r"If `\.neuroflow/` does not exist, stop\b")


def _home_level_writes(frontmatter: dict) -> list[str]:
    """The command's writes under ~/.neuroflow/ (the flowie, hives, boards...), user.yaml aside."""
    writes = frontmatter.get("writes") or []
    if isinstance(writes, str):
        writes = [writes]
    paths = [str(w).strip() for w in writes]
    return [p for p in paths if p.startswith("~/.neuroflow/") and not p.startswith("~/.neuroflow/user.yaml")]


def v16_project_optional(ctx: Context) -> list[Finding]:
    out = []
    for path in sorted((ctx.root / "commands").glob("*.md")):
        fm = read_frontmatter(path) or {}
        if fm.get("phase") != "utility":
            continue
        levels = _home_level_writes(fm)
        if not levels:
            continue
        for lineno, line in enumerate(_read(path).splitlines(), 1):
            if _STOPS_WITHOUT_PROJECT_RE.search(line):
                out.append(Finding("V16", f"commands/{path.name}:{lineno} stops when `.neuroflow/` is missing, but the "
                                          f"command works at a personal or team level (`{levels[0]}`) - go on without a "
                                          f"project and gate only the steps that need one"))
    return out


# ---------------------------------------------------------------------------
# V17: the newest changelog entry opens with In short
# ---------------------------------------------------------------------------


def v17_in_short(ctx: Context) -> list[Finding]:
    found = site_versions(ctx.root, PLUGIN_JSON) or []
    changelog = ctx.root / "docs" / "changelog.md"
    if not found or not changelog.is_file():
        return []
    news = _load_news()
    version = found[0]
    if news.compare(version, news.IN_SHORT_FROM) < 0:
        return []
    entries = news.parse_changelog(_read(changelog))
    # A missing entry is V12's finding.
    entry = next((e for e in entries if news.compare(e["version"], version) == 0), None)
    problem = news.in_short_problem(entry)
    if problem is None:
        return []
    return [Finding("V17", f"docs/changelog.md `## {version}`: {problem} - open the entry with `**In short:** <one "
                           f"sentence>` (a `**Try:** ...` line may follow); /news and the what's-new notice show it")]


# ---------------------------------------------------------------------------
# V18: the release's What's new video covers its whole changelog entry
# ---------------------------------------------------------------------------


def _load_release_video():
    """release_video.py is the one home of the video coverage check."""
    name = "neuroflow_release_video"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name("release_video.py"))
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def v18_release_video(ctx: Context) -> list[Finding]:
    return [Finding("V18", problem) for problem in _load_release_video().check(ctx.root)]


# ---------------------------------------------------------------------------
# V19: mod tests only in the mod
# ---------------------------------------------------------------------------

# Folders no plugin install ships, or that hold other checkouts: installed packages, git, worktrees, the docs build.
V19_SKIP = {"node_modules", ".git", ".claude", "site", "__pycache__"}


def v19_mod_tests(ctx: Context) -> list[Finding]:
    out = []
    for folder, dirs, files in os.walk(ctx.root):
        dirs[:] = sorted(d for d in dirs if d not in V19_SKIP)
        rel = Path(folder).relative_to(ctx.root)
        if rel.parts[:2] == ("hooks", "mod"):
            continue
        for name in sorted(files):
            if name.endswith((".test.ts", ".test.tsx")):
                out.append(Finding("V19", f"{(rel / name).as_posix()}: `claude plugin test .` runs every *.test.ts(x) "
                                          f"in the plugin as a mod test - outside hooks/mod/ name it *.spec.ts(x)"))
    return out


# ---------------------------------------------------------------------------
# Registry
# ---------------------------------------------------------------------------

CHECKS: tuple[Check, ...] = (
    Check("V1", "Manifests are valid JSON", v1_json),
    Check("V2", "Version sync (four sites)", v2_versions),
    Check("V3", "Command frontmatter", v3_commands),
    Check("V4", "Command docs pages", v4_docs_pages),
    Check("V5", "Skill and agent names", v5_names),
    Check("V6", "hooks.json", v6_hooks),
    Check("V7", "Version bump vs base", v7_version_bump, needs_base=True),
    Check("V8", "Rule markers", v8_rule_markers),
    Check("V9", "Name collisions", v9_collisions),
    Check("V10", "Propagation and links (README, nav, icons)", v10_propagation),
    Check("V11", "Dead skill/command references", v11_dead_refs),
    Check("V12", "Release notes (one What's new, changelog on top)", v12_release_notes),
    Check("V13", "Plugin-repo memory", v13_repo_memory),
    Check("V14", "Sensitive info", v14_sensitive),
    Check("V15", "Path hygiene", v15_path_hygiene),
    Check("V16", "Project-optional commands", v16_project_optional),
    Check("V17", "Changelog In short line", v17_in_short),
    Check("V18", "What's new video covers the release", v18_release_video),
    Check("V19", "Mod tests only in the mod", v19_mod_tests),
)
CHECK_IDS = tuple(c.id for c in CHECKS)


def run(root: Path = ROOT, base: str | None = None, only: set[str] | None = None) -> list[Finding]:
    """Run the registry (V7 only with a base ref) and return every finding."""
    ctx = Context(root=root, base=base)
    findings: list[Finding] = []
    for check in CHECKS:
        if only and check.id not in only:
            continue
        if check.needs_base and not base:
            continue
        findings.extend(check.func(ctx))
    return findings
