---
name: neuroflow-develop
description: Guide for developing and maintaining the neuroflow plugin. Use when adding skills, commands, agents, or hooks to neuroflow, bumping the version, or publishing updates to GitHub.
---
# neuroflow Development Guide

## Repo structure

```
neuroflow/
├── .claude-plugin/
│   ├── plugin.json        ← plugin manifest (bump version here on release)
│   └── marketplace.json   ← marketplace catalog (lists neuroflow as installable plugin)
├── .github/
│   └── workflows/
│       ├── validate.yml             ← every PR and push to main: validate_pr.py, unit tests, strict docs build;
│       │                              mod job on 2.1.292 and latest: plugin validate, mod_types.py, plugin test, mod_policy.py
│       ├── mod-canary.yml           ← daily: the same mod checks on the newest Claude Code; opens an issue on failure, closes it when green
│       ├── deploy-docs.yml          ← on push to main: fetches the intro video (release intro-video),
│       │                              then builds and deploys the MkDocs site
│       ├── daily-maintenance.yml    ← posts daily maintainer report (Discussion #167)
│       ├── research-radar.yml       ← posts weekly research radar (Discussion #169)
│       └── sentinel-dev.yml         ← daily repo-check report + version auto-fix PR (Discussion #168)
├── .githooks/pre-push     ← local version-bump check (install_hooks.py)
├── scripts/
│   └── automation/                  ← maintainer and CI scripts (stdlib)
│       ├── repo_checks.py           ← the one implementation of every repo check (V1–V19)
│       ├── validate_pr.py           ← runs repo_checks — CI on every PR, and locally
│       ├── sentinel_check.py        ← daily report on the same checks
│       ├── bump_version.py          ← bumps or syncs the four version sites
│       ├── brand_assets.py          ← writes and checks the ring images (Visual style)
│       ├── mod_policy.py, mod_types.py ← the mod's allowlist (hooks/mod/policy.json) and its type check
│       ├── release_video.py         ← the What's new video covers the release (V18) and its player markup
│       ├── pre_push_version_check.py, install_hooks.py
│       ├── daily_maintenance.py, research_radar.py, post_discussion.py
│       └── requirements.txt
├── tests/                 ← unittest suites: automation/ (repo tooling), scripts/ (skill scripts)
├── skills/                ← agent-invoked skills (SKILL.md per folder; portable checks in scripts/)
├── commands/              ← slash commands (one .md file per command)
├── agents/                ← Claude Code custom agent definitions (.md files)
├── hooks/
│   ├── hooks.json         ← event hooks (PostToolUse, PreToolUse, etc.) and the optional `modules` entry
│   └── mod/               ← the optional hooks module (docs/concepts/mods.md)
├── docs/
│   ├── assets/brand/      ← the ring images, made by brand_assets.py (Visual style)
│   └── commands/          ← MkDocs source pages (one .md per command)
├── overrides/             ← MkDocs theme overrides: home.html (landing page), main.html (docs layout)
│   └── partials/          ← nf-head.html: icons and link previews for every page
├── mkdocs.yml             ← docs site nav, theme, plugins, extra.version
├── requirements.txt       ← Python deps for the docs build (mkdocs-material)
├── .neuroflow/            ← plugin-level project memory (dev decisions, sentinel reports)
└── README.md              ← GitHub front page: logo, pitch, video, links, badges, the newest What's new, install, Commands/Skills/Agents tables
```

## Before adding anything — overlap audit

Every proposed addition (skill, command, agent, hook) must be checked against what already exists. Do this before writing a single line:

1. **Read all existing SKILL.md files** in `skills/*/SKILL.md` — extract the name, description, and key responsibilities of each.
2. **Read all existing command files** in `commands/*.md`.
3. **Read all existing agent files** in `agents/*.md`.
4. **Read `hooks/hooks.json`** for active hooks.

Then answer these questions explicitly:

| Question                                                           | If YES →                                                             |
| ------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Does an existing skill cover more than 50% of the proposed scope?  | Extend that skill instead                                             |
| Does the proposed skill duplicate a command's instructions?        | Merge into the command or drop the skill                              |
| Does the proposed agent repeat logic already in a skill?           | The skill is enough — agents add autonomous execution, not knowledge |
| Does the proposed hook fire on the same event as an existing hook? | Combine into one hook command                                         |
| Is the proposed addition genuinely new territory?                  | Proceed with adding it                                                |

**Write your conclusion before proceeding.** Example:

> "The proposed `eeg-analysis` skill overlaps with the `eeg-preprocessing` skill (filtering, ICA) and the `feature-extraction` skill (band power). The unique contribution is connectivity analysis. Recommendation: extend `eeg-preprocessing` with a connectivity section rather than adding a new skill."

Only if the contribution is clearly new and non-overlapping should you create a new file.

## Adding a new skill

1. Create a folder under `skills/` — the folder name becomes the skill name
2. Add a `SKILL.md` with frontmatter and instructions:

```markdown
---
name: my-skill
description: One-line description Claude uses to decide when to invoke this skill.
---

Instructions for Claude to follow when this skill is invoked...
```

Skills are namespaced as `neuroflow:my-skill` after installation.

3. **Never reuse a command's name for a skill folder.** A command and a skill with the same name share `neuroflow:<name>`, and the command wins: "read the `neuroflow:<name>` skill" then loads the command. `validate_pr.py` V9 fails on it.
4. Add the skill to the Skills table in `README.md` and to the `mkdocs.yml` nav (V10).
5. A deterministic check the skill needs goes in `skills/<skill>/scripts/<name>.py`: Python 3.10+, stdlib first, `argparse` with `--json`, exit 0 = clean / 1 = findings / 2 = usage or runtime error. Add `tests/scripts/test_<name>.py` (stdlib `unittest`, temp dirs, no network). The prose says how to run it — `python <skill base dir>/scripts/<name>.py …` — and what to do with each exit code. One executable home per check: the prose, CI and the hooks module all run that file, never a copy.

## Adding a new command

Create a `.md` file in `commands/`. The filename becomes the command name. Every command must include the standard frontmatter defined in `neuroflow:neuroflow-core`:

```markdown
---
name: my-command
description: What this command does
phase: <phase-name>        # matches command name, or "utility" for stateless commands
reads:
  - .neuroflow/project_config.md
  - .neuroflow/flow.md
  - .neuroflow/{phase}/flow.md    # only if command has a phase subfolder
writes:
  - .neuroflow/sessions/YYYY-MM-DD.md
  - .neuroflow/{phase}/           # only if command has a phase subfolder
  - .neuroflow/{phase}/flow.md    # only if command has a phase subfolder
lifecycle: full                   # full | light | quiet
requires:                         # optional — memory paths it expects (warn-only)
  - .neuroflow/{phase}/plan.md
produces:                         # optional — main outputs
  - .neuroflow/{phase}/summary.md
next:                             # optional — commands that usually follow (bare names)
  - paper
---

Instructions Claude follows when the user runs /neuroflow:my-command...
```

Valid phase values: see the **Phase taxonomy** section in `neuroflow:neuroflow-core` (`skills/neuroflow-core/SKILL.md`) — the one canonical list. Do not copy it here or into any command. What `lifecycle`, `requires`, `produces` and `next` mean is defined there too (Command frontmatter standard).

Every command must also follow the lifecycle defined in `neuroflow:neuroflow-core` — read `project_config.md` + `flow.md` at the start, write to `sessions/` and update `flow.md` at the end.

A new command is finished only when every propagation site exists:

- `docs/commands/<name>.md` (V4)
- a `mkdocs.yml` nav entry in its section of the docs index (Phases, Memory & team or Commands) and a row in the README Commands table (V10)
- for a phase command: the phase skill `skills/phase-<name>/SKILL.md` with its `## Slash command` section, and the phase in neuroflow-core's taxonomy

Run `python scripts/automation/validate_pr.py` — V3, V4 and V10 name any site still missing.

## Project memory — .neuroflow/

Project state lives in the **user's working directory**, not inside the plugin. The `/neuroflow` command creates `.neuroflow/` there by interviewing the user.

Skills, commands, and agents that need project context must explicitly `Read` `.neuroflow/project_config.md` from the working directory at runtime. It is never auto-injected.

**When building a new skill/command/agent that needs project context:**
1. Read `neuroflow:neuroflow-core` to understand the full `.neuroflow/` structure
2. Declare what you read and write in the frontmatter `reads` / `writes` fields
3. Handle the case where `.neuroflow/` doesn't exist — prompt the user to run `/neuroflow` first, or proceed with sensible defaults

There is no config folder in the plugin — project state is always per-project, in the user's repo.

## Adding a new agent

Create a `.md` file in `agents/`. Define the agent's role, focus, and any tool restrictions in the body. The frontmatter `name:` equals the filename (V5). Add a row to the README Agents table and a `mkdocs.yml` nav entry under Agents (V10).

## Adding or modifying hooks

Hooks are defined in `hooks/hooks.json` as shell commands triggered by tool-use events.

**Every hook command MUST fail silently.** Hook failures that surface to the user create noise during sessions. Enforce this by always ending hook commands with one of:
- `; true` — guarantees exit code 0 regardless of what preceded it
- `|| true` — falls back gracefully on any error

`2>/dev/null` alone is not enough: it hides stderr, not the exit code — use it alongside `; true`. `validate_pr.py` V6 fails on a command hook that does not end with `; true` or `|| true`.

Use plain shell commands where possible (they are simpler and avoid Python import/quoting issues). Redirect both stdout and stderr of any tool invocation (`>/dev/null 2>&1`).

Example of a well-formed hook:
```bash
# Hook input arrives as JSON on stdin — the edited file path is in
# tool_input.file_path. There is NO env var carrying the path (the old
# CLAUDE_TOOL_RESULT_FILE_PATH pattern silently never fired). Parse with jq,
# fall back to python if jq is missing, normalize Windows backslashes, and
# check extension AND existence (the file may be gone by the time the hook runs).
in=$(cat); f=$(printf '%s' "$in" | jq -r '.tool_input.file_path // empty' 2>/dev/null); [ -n "$f" ] || f=$(printf '%s' "$in" | python -c "import sys,json;print(json.load(sys.stdin).get('tool_input',{}).get('file_path',''))" 2>/dev/null); f=$(printf '%s' "$f" | tr '\\' '/'); case "$f" in *.py) [ -f "$f" ] && ruff format "$f" >/dev/null 2>&1;; esac; true
```

**Never invent hook env vars.** The documented ones are `CLAUDE_PROJECT_DIR` (and `CLAUDE_PLUGIN_ROOT` in plugins); everything else must come from the stdin JSON. After changing a hook, verify it actually fires. Silent-fail wrappers make a broken hook indistinguishable from a working one, so `tests/automation/test_hooks_json.py` pipes a simulated PostToolUse event into every command hook and checks the outcome (ruff ran on the `.py` file; the flowie edit, made with Write or with a Bash command that names the flowie, was committed and pushed without `integrations.json`; a Bash command that does not name it ran no git). A hook whose logic outgrows one line runs a script in its owner skill's `scripts/` (the flowie auto-sync runs `skills/phase-flowie/scripts/flowie_autosync.py`), with a cheap shell test in front so it starts nothing on events it does not handle. Extend it when you add or change a hook, and run it with `python -m unittest discover -s tests -p "test_hooks_json.py" -v`. `claude --debug` shows which hooks ran and why one was skipped.

**The hooks module.** `hooks.json` may also name one hooks module next to the shell hooks — `"modules": ["./mod/neuroflow.ts"]`, path relative to `hooks/`; Claude Code loads both and refuses a second module entry. V6 checks that the entry resolves. The module is optional: many sessions run without it (rollout flag off, hooks disabled, older builds, headless runs), so **no duty moves into code** — every rule and every bookkeeping step stays in the prose, and the module only adds speed, visibility and guards on top. If a duty ever has to move into the module, add a check that the prose path still meets it with the module off before shipping it.

## Rule markers

A rule that a guard in the hooks module may enforce is stated in a skill or command, with a marker on the line before it:

```markdown
<!-- nf-rule: PREREG-FROZEN -->
Frozen preregistration files are never edited; record changes in deviations.md.
```

The ids come from the rule table in neuroflow-core. A guard cites the id it enforces as the literal text `nf-rule: <ID>` — a comment above its registration, or inside its deny reason. `validate_pr.py` V8 fails on a marker with an unknown id and on a guard whose rule has no marker in `skills/` or `commands/`: a guard may only enforce what the prose states. The marker proves the prose exists, not that guard and prose agree — sentinel-dev J4 reads both.

## Visual style

neuroflow has one look: the ring — nineteen phase dots on a thin circle, the current phase at the top — in the colours of the docs site, with the wordmark `neuroflow` in lowercase Albert Sans. Two files hold it; point to them, never copy their values:

- **Colours:** the tokens in `docs/stylesheets/nf.css` — `:root` for dark, the `prefers-color-scheme: light` block for light.
- **Shapes:** `scripts/automation/brand_assets.py` — the ring's geometry, which is the dial on the landing page (`overrides/home.html`; `tests/automation/test_brand_assets.py` keeps the two equal), and the wordmark's size and tracking.

Every image in `docs/assets/brand/` is made by that script:

| File | Used by |
|---|---|
| `neuroflow-mark.svg` | the ring alone, following light and dark: `mkdocs.yml` `theme.logo`, the vector master |
| `favicon.svg`, `favicon-32.png` | the browser tab: `theme.favicon`, and the PNG fallback in `overrides/partials/nf-head.html` |
| `apple-touch-icon.png` | the home-screen icon (180×180) |
| `icon-512.png` | `plugin.json` `icon`: the plugin directory listing |
| `neuroflow-lockup-dark.png`, `neuroflow-lockup-light.png` | ring and wordmark, light ink for dark backgrounds and dark ink for light ones: the README header |
| `social-card.png` | link previews (`og:image` in `nf-head.html`) and the GitHub social preview |

To change an image, change the generator or the tokens, never the image, then regenerate:

```bash
python scripts/automation/brand_assets.py --write   # the SVGs
python scripts/automation/brand_assets.py --png     # the PNGs: headless Chrome or Edge, network for the fonts
python scripts/automation/brand_assets.py           # --check: the same check the unit tests run in CI
```

`--png` finds Chrome or Edge on its own; `--browser PATH` names another. `--check` exits `1` when an SVG no longer matches the generator, a PNG is missing or has the wrong size, an SVG holds `<text>`, an external `url(...)`, an `@import` or an external `href`, a file in the folder is not in the asset table, or an image passes 512 KB (1 MB for the folder): fix what it names. `2` is a usage or runtime error — a missing colour token, no browser found, fonts that did not load — and its message says which. Before committing, look at every PNG: the ring crisp, no text clipped, each lockup legible on its own background.

- **No version and no URL in an image**, so a release never needs new ones.
- **The GitHub social preview is uploaded by hand**, in the repository's Settings → General → Social preview: after a change to `social-card.png` is merged, the maintainer uploads the new file there. Nothing in CI can check it.
- **Type:** Albert Sans and DM Mono, both under the SIL Open Font License. The site and the generator load them from Google Fonts; no font file is kept in the repo.
- **Neutral:** no Claude Code orange and no vendor marks in neuroflow's images; the words "Claude Code" are fine.
- **Research outputs keep their own styles.** Posters, slides, reports and figures that the commands make for a person are that person's work, not neuroflow images: `/poster`, `/slideshow` and the others do not take this look.

**In the terminal** the hex palette does not apply: the mod draws with Claude Code's theme colours. Marks for phases and dates follow one legend, the one `/phase`, `/dashboard` and the `/neuroflow` welcome ring use, so a glyph that marks a phase or a date means the same thing everywhere:

| Glyph | Means |
|---|---|
| `◌` | neuroflow's mark in the terminal: first on the band, and at the top of each of the mod's views, before the view's name |
| `◉` | current phase |
| `●` | visited phase |
| `→` | recommended next |
| `○` | not started |
| `·` | a phase drawn without a state (the welcome ring's other dots); a date more than two weeks away |
| `⚠` | overdue, or due within three days |
| `▸` | due within two weeks |

Two marks belong to the task boards, always with their word in the footer: `◆` a card of this project, `⬡` a team task on your flowie board (a pointer task, `/tasks` → Pointer tasks).

Outside phases and dates a view may give one of these glyphs another job — `▸` marks the picked card or finding, `·` a row with no state to mark — always with a word beside it. A file that still draws other marks — `/flowie`'s project timeline (`✓`) — moves to this legend when it is next changed.

The mod's views (`hooks/mod/features/views.tsx`, `user.tsx`) draw this look with what every terminal has:

- **Colours:** theme keys only — `text`, dim (`dimColor`, `subtle`), `suggestion`, `warning`, `error`, `success` — never a hex value or a background fill, so light themes and 8- and 16-colour terminals read the same. Every state also has a glyph and a word.
- **Type:** the mark heads each view before its name, in the text colour and never bold — the wordmark on the dashboard (`◌ neuroflow`), then `◌ tasks`, `◌ switch phase`, `◌ wiki cards`, `◌ X-ray`, `◌ living paper`; section labels are UPPERCASE and dim (`PHASE`, `NEEDS ATTENTION`, `INBOX 2`); a rule (`─`) sets off the body, with a heavy segment (`━`) under the shown tab; board columns have round corners (`╭╮╰╯`); text cut to its room ends in `…`; key legends are dim.
- **Layout:** from the body's width — narrow under 56 cells, medium to 89, wide from 90 — and the terminal's height (compact under 30 rows): `hooks/mod/lib/layout.ts` holds the breakpoints, the phase flow line, the dates ruler and the board's grid and pages, each with its plain-text form.

**In the app** (`/app`, `skills/phase-app/web/`) the hex palette applies again: its tokens are made from `docs/stylesheets/nf.css`, and `tests/automation/test_brand_assets.py` keeps the app's ring geometry equal to the generator's. Every ring the app draws comes from the one ring, and each is listed here — a new one is added to this table before it ships:

| Ring | Where | What it shows |
|---|---|---|
| The phase ring (`Mark`) | header, empty states | nineteen phase dots, the current one at the top |
| Mini ring (`MiniRing`) | Home's project cards | a project's current and visited phases |
| Sync ring (`SyncRing`) | header | every repository's sync state; the word beside it says which |
| Spiking loader (`Spiking`) | wherever something takes time | the spike `◌ ○ ◎ ◉ ● ◉ ◎ ○`; a still `◉` under reduced motion. No other spinner |
| Agenda ring (`AgendaRing`) | a meeting | its agenda as arcs, the time used as the turning dot |
| People ring (`PeopleRing`) | a meeting, presence | who is here, opt-in, no history |
| 24-hour dial (`GliaDial`) | the glia view | the day's runs around the clock, failures marked |
| Radial wiki graph (`WikiGraph`) | the wiki | every page a dot, grouped by folder, links through the middle |
| Lab pulse (`PulseRing`) | the team view | the team's activity per day — totals only, never a person |
| Celebration ring (`CelebrationRing`) | a milestone reached | a short burst of the ring's dots; none under reduced motion |

Every ring has a text equivalent (`aria-label` or a word beside it), and every state it marks has a glyph and a word, as in the terminal.

**README badges** sit under the header links: the checks on `main` and the mod canary (live from GitHub Actions), the version (read from `plugin.json`), and two static ones: the Claude Code range the mod job tests (`2.1.292 to latest`, the `claude` matrix in `.github/workflows/validate.yml`) and the systems the tests run on. When the pinned Claude Code version or the matrix of systems changes, change those two badges with it.

## Release workflow

1. Make your changes
   - If you added, renamed, or removed a **command, skill, or agent**: place it in the docs index (`mkdocs.yml` nav, each page once) — `validate_pr.py` V10 fails the PR otherwise. A new phase also belongs on the landing page's ring (`overrides/home.html`) and in the Phases list of `docs/overview.md`.
2. **Add the `docs/changelog.md` entry first** — a `## X.Y.Z` heading on top (newest first), then an `**In short:** …` line, optionally a `**Try:** …` line, and one-line summaries of everything that changed. **In short** is one plain sentence on what the release means for a researcher; **Try** names one thing to try first, usually a command. Both come before the bullets, one per line. `/news` and the what's-new notice (`skills/neuroflow-core/scripts/news.py`) show them first, word for word, and `validate_pr.py` V17 fails an entry from 0.2.32 on that does not open with **In short**. The changelog is the permanent record of every release; the README and the docs link to it. Links are relative to `docs/`: `commands/<name>.md` is the command's docs page, and `skills/…` and `agents/…` are copied in at build time. Write anything else in the repo (`hooks/`, `scripts/`, `.github/`, `overrides/`) as code, or link it with its full GitHub URL: `mkdocs build --strict` fails on a link it cannot resolve. When a command, skill or agent is removed later, the same build names the entries that link to its page — keep their text and drop the link.
3. **Replace the README's single What's new section** — `README.md` keeps one section, for the newest release. Rename its heading to `## What's new in X.Y.Z` and rewrite the bullets: up to 3, each linking to the relevant file. This is the first thing people see after the header — keep it tight. Never add a second section: the earlier notes are already in `docs/changelog.md`, and `validate_pr.py` V12 fails on two. Keep the `<a id="whats-new"></a>` line right above the heading. For a small fix release, keep the previous release's headline bullet, marked with its version, so the README still shows what is new. Add a new command, skill or agent to its README table, with a link to the file (V10).
4. **`mkdocs.yml` `extra.version`** must match the new version — `bump_version.py` writes it in step 7.
5. If the release changes a format that existing projects keep (`project_config.md`, task files, reasoning logs, git files), make sure `/neuroflow:migrate` converts it — the first command after the update points every person there (`docs/upgrading.md`).
6. Review **`commands/neuroflow.md` one-liners** — add, remove, or rotate the random lines printed below the welcome ring if any feel stale for this release.
7. Bump the patch version in **all four places** (always patch: `0.1.0` → `0.1.1` → `0.1.2`, regardless of how large the change is) with `python scripts/automation/bump_version.py` (`--dry-run` shows the change first; `--sync` repairs drift without bumping). It rewrites only the version strings:
   - `.claude-plugin/plugin.json` → `version` field
   - `.claude-plugin/marketplace.json` → `plugins[].version` field
   - `.neuroflow/project_config.md` → `plugin_version` (the plugin's own project memory; the `Plugin version:` line in the legacy dialect). This is the one writer besides the scaffold and `/neuroflow:migrate` (neuroflow-core → the config contract): when a memory format changed in the release, run `/neuroflow:migrate` on the repo first
   - `mkdocs.yml` → `extra.version` field
8. **Offer a What's new video** for every release; make it only when the maintainer says yes (a video is offered, not required). When made, make it after the release's features are final and before the merge.
   - **What:** an English video that covers 100% of the changelog entry, in the style and pipeline of the intro video (the video project kept outside this repo: scenes in the ring style, synthetic narration, synthesized music, a web encode under 20 MB).
   - **The chapters file:** `docs/assets/video/whats-new-X.Y.Z.json`, with `version`, `duration` (`m:ss`), `size_mb`, and `chapters` (`at`, `title`, and `covers`: the start of the bullet the chapter covers).
   - **The poster:** `docs/assets/video/whats-new-X.Y.Z.jpg`.
   - **The player:** paste the output of `python scripts/automation/release_video.py markup --version X.Y.Z` under the entry's In short and Try lines.
   - **The upload:** `gh release create whats-new-X.Y.Z whats-new-X.Y.Z.mp4` (never commit the mp4).
   - `release_video.py check` (repo check V18) fails while a bullet has no chapter; a release without a video (no chapters file, poster or player) passes.
9. Run `python scripts/automation/validate_pr.py --base origin/main` and `python -m unittest discover -s tests -p "test_*.py"` — CI runs both on the PR (`validate.yml`). Run sentinel-dev for the checks that need judgement.
10. Commit and push to GitHub:

```bash
git add -A
git commit -m "feat: describe what changed"
git push
```

11. Users update their local install. From a shell:

```bash
claude plugin marketplace update neuroflow
claude plugin update neuroflow@neuroflow
```

In a session, `/plugin` → **Installed** → neuroflow → **Update now** does the same (so does **Marketplaces** → neuroflow → **Update marketplace**, which refreshes the listing and updates its plugins). `/plugin marketplace update neuroflow` on its own only refreshes the listing; the installed plugin stays at its version. A running session keeps the version it loaded: run `/reload-plugins` or restart Claude Code, then `/neuroflow:migrate` in each project. Auto-update is off by default for third-party marketplaces like this one; each person can switch it on in `/plugin` → **Marketplaces** → neuroflow → **Enable auto-update**.

> Claude Code detects updates by comparing version numbers. If the version is not bumped, the update will not be pulled even if files changed.

## Local development (test before pushing)

Load the local repo directly without installing:

```bash
claude --plugin-dir ./neuroflow
```

Skills and commands will be available as `/neuroflow:skill-name`. Run `/reload-plugins` after an edit to pick it up without restarting; restart only if a change still does not show.

To work in your normal sessions instead, install from the working copy: remove the GitHub-sourced marketplace (`/plugin marketplace remove neuroflow`), then `/plugin marketplace add <path to your clone>` and `/plugin install neuroflow@neuroflow`. `marketplace.json` uses `source: "./"`, so the installed plugin is the working copy itself — one copy, and `/reload-plugins` picks up edits. Never load `--plugin-dir` and an installed copy together: every skill, command, agent and MCP server would load twice.

**Tests:** `python -m unittest discover -s tests -p "test_*.py" -v` — `tests/automation/` covers the repo checks, `bump_version.py`, the pre-push hook and a smoke test of the `hooks.json` commands; `tests/scripts/` covers the skill scripts.

**One-time hook setup** (required after every fresh clone):

```bash
uv run python scripts/automation/install_hooks.py
```

This sets `core.hooksPath = .githooks`, enabling the pre-push version check. Like CI (V7), the hook compares the pushed commits with their merge base on origin's default branch and uses the same exempt list (`repo_checks.py`), so a bumped branch passes on every later push. It rejects pushes where substantive files changed but the `plugin.json` version was not bumped. Override with `git push --no-verify` if needed.

**Optional: validate at the end of every turn.** To have Claude fix a red repo before it stops, add a Stop hook to your own `.claude/settings.local.json` (per machine, never committed — a mid-work red state such as a docs page not yet written re-prompts once per stop):

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "in=$(cat); printf '%s' \"$in\" | python -c \"import sys,json; sys.exit(0 if json.load(sys.stdin).get('stop_hook_active') else 1)\" && exit 0; python \"$CLAUDE_PROJECT_DIR/scripts/automation/validate_pr.py\" >&2; [ $? -eq 1 ] && exit 2; exit 0"
          }
        ]
      }
    ]
  }
}
```

Exit 2 hands the failures to Claude; `stop_hook_active` lets the next stop through, so it blocks at most once in a row.

## Reviewing a contributor PR

Check the branch out in a separate worktree so your own work stays untouched, then run what CI runs:

```bash
git fetch origin pull/<n>/head:pr-<n>
git worktree add ../neuroflow-pr-<n> pr-<n>
cd ../neuroflow-pr-<n>
python scripts/automation/validate_pr.py --base origin/main
python -m unittest discover -s tests -p "test_*.py"
```

Then read the diff for what the checks cannot see: overlap with existing skills (the audit above), prose that contradicts neuroflow-core, and any change under `hooks/mod/` (sentinel-dev J4). Remove the worktree when done (`git worktree remove ../neuroflow-pr-<n>`). Merge by hand on GitHub — never from a script.

## Installation (for new users)

```
/plugin marketplace add stanislavjiricek/neuroflow
/plugin install neuroflow@neuroflow
```
