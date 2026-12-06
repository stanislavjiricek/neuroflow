# neuroflow 0.2.32 — release plan

Branch `release-0.2.32`. The whole plan ships as **one release with one patch bump** (0.2.31 → 0.2.32). Work goes in one commit per step; the branch merges only when CI is green.

Status: planned 2026-11-27. Item 13 (neuroflow tips under the spinner) was dropped: a mod cannot change the spinner tips, and a plugin cannot add them.

## Principles

- **This repo is the plugin.** Everything here ships to every user: English only, neutral examples, no personal data, no machine paths.
- **Prose is the source of truth.** Every duty stays in skill or command prose and works without the mod, the app or glia. Those three add speed, visibility and automation on top.
- **Plain git only.** Sync uses no host-specific API (GitHub, GitLab), so any git host works.
- **Local-first and instant.** No user-side install step (no `npm`, no `pip`). The app never waits on the network for an interaction.
- **The person confirms.** Agents draft; a person commits anything shared, except under the narrow "live sync" consent (item 10).
- **Everything tested.** Every item lists its tests; nothing is done until they pass on the pinned and the newest Claude Code.

## Items

| # | Item | Issue |
|---|---|---|
| 1 | Mod canary fix | #268, #269 |
| 2 | `/flowie`, `/hive`, `/meeting` work without a project | #267 |
| 3 | A task's `project:` is the card id | #266 (part 1) |
| 4 | Pointer tasks (a flowie pointer to a hive task) | #266 (part 2) |
| 5 | Propose moving a finished task | #270 |
| 6 | Meetings: report loop, updates and tensions, live mode | — |
| 7 | Remove the claude.ai workbench | #265 |
| 8 | Memory: recall index and consolidation | — |
| 9 | glia: folder-watching automation | — |
| 10 | `/app`: the neuroflow app | #265 |
| 11 | `/news` | — |
| 12 | Neuroscience spinner verbs in the mod | — |

### 1. Mod canary (#268, #269)

Four mod tests fail on Claude Code 2.1.325+ (reproduced on 2.1.332: 277 pass, 4 fail): `HooksError: no implementation for ui.focus`. `claude plugin validate` also reports type changes that may hide runtime breakage. Matcher arrays in `origin.kind` are no longer typed, `MultiEdit` is gone from the tool list, and indexed access is now strict.

1. Baseline on 2.1.292 (the CI pin) and 2.1.332: `claude plugin test`, `claude plugin validate`.
2. Find how the test kit wants an engine-provided call (`ui.focus`) stubbed; fix it in one shared test helper.
3. Test whether a `prompt.submit` hook with `origin.kind` as an array still fires (capture, context). If not, it is a silent runtime bug.
4. Matchers: arrays become a regex (one shared constant). Tool matchers become `/^(Write|Edit|MultiEdit|NotebookEdit)$/` so older releases keep guarding `MultiEdit`.
5. Fix the strict-index warnings with real checks, not `!`.
6. CI: the mod job runs on a matrix of the pin and `latest`, both required. The canary runs daily and closes its own issues once green.

### 2. Without a project (#267)

`commands/flowie.md`, `hive.md` and `meeting.md` each stop in Step 0 when `.neuroflow/` is missing. That contradicts neuroflow-core: utility commands degrade gracefully.

- Rewrite Step 0. Only `/flowie --link`, the phase tracking and project-level meetings need a project; they say why and offer `/neuroflow`.
- New repo check (V16): a `phase: utility` command must not stop for a missing `.neuroflow/`.

### 3. `project:` is the card id (#266, part 1)

`meeting_close.py` writes `project_name` (or the folder name) into flowie and hive tasks.

- Resolve the project through `projects.linked_id`, loaded with `importlib`, and resolve it in the dry-run plan, not only on write. Add a hidden `--home` for tests.
- No card: a flowie item gets no `project:` and a warning; a hive item is an error until `--project` names a card. Never fall back to a name: `/tasks` already says "never guess one from names".
- Prose: `/tasks --add` and `/hive --tasks --add` default to This project's card id.
- `migrate.py` offers to rewrite `project:` values that are a repo name when a card lists that repo.
- No `project_id:` key in `project_config.md`: it would be a second source of truth.

### 4. Pointer tasks (#266, part 2)

A pointer is a flowie task file that holds `ref: hive:{org}/{repo}#{slug}`, `created`, and private notes in its body. It has no status, title, due or owner of its own.

- **Placement:** it sits in a column folder like any task and is recognized by `ref:`. The hive task's column always wins. A move from the flowie board moves the hive task first (commit, push after the person's yes), then `git mv` the pointer. A pointer left in a stale folder is realigned by the next `/tasks` or `/flowie --sync`.
- **Taking a task:** `/tasks --level flowie --take {slug} [--hive …]`, and a "take" key on a hive card in the mod.
- **States:** a closed hive task shows as done. A missing hive clone is a footer note. A vanished hive task is a `projects.py check` finding (`dangling-ref`).
- **Readers that must know pointers:** mod board, completion, keys and guards; `projects.py`; `workbench.py` (until item 7); `migrate.py`; `nf_check.py`; `meeting_close.py`; `handoff.py`; `erasure_sweep.py` (include pointer bodies: they may name participants).
- **Migration:** `migrate.py` turns a flowie copy of a hive task into a pointer after the person's yes, keeping its body as notes.
- **Glyph:** `⬡` (team task) goes into the glyph legend after a width check.

### 5. Finished task check (#270)

- **neuroflow-core → At end** gets a new step: match the session's finished work against open tasks of This project at every level (pointers included; not `meeting`, `done` or `archive`). Ask at most once per command, with at most 3 tasks, through AskUserQuestion. Skip it for `quiet` commands and `/tasks`.
- **Static line in the project instruction block**, so plain sessions propose moves too. `scaffold.py` and `migrate.py` write it.
- **Target column:** `task_habits.py` reads git renames per level (the person's own for flowie, the team's for hive) over the last 30 finished tasks or 180 days. Fewer than 5 samples, or under 50% through `meeting`, means `done`.
- **Override:** `task_finish: learn | meeting | done | ask` in `user.yaml`, per level or global.
- **Hive option:** the answer names the push ("→ meeting and push to example-lab"), so one click covers EGRESS-CONFIRM.
- **Meeting note:** when a task moves to `meeting`, propose a `meeting_note` line from the session's work.

### 6. Meetings

- **`--prepare`:**
  - reads tasks at the meeting's own level;
  - `### Updates` comes from the `meeting` column (project meeting: project plus hive tasks of the card; flowie 1:1: flowie plus the person's own hive and project tasks; hive meeting: hive);
  - `### Tensions` comes from `meetings/tensions.md`, from tasks with `meeting_item: tension`, and as suggestions from overdue or blocked tasks;
  - `report_from` in a template overrides the sources;
  - lines read `- [level:slug] title — @owner`.
- **Task keys:** `meeting_item: update | tension` and `meeting_note: "…"` (optional).
- **`--tension "text"`** appends to `meetings/tensions.md` at the level.
- **`--close`:**
  - asks which reported items are done (multi-select); the rest stay in `meeting` or go back to `active`;
  - each tension gets an outcome: decision, task or info;
  - `## Decisions` go to `reasoning/general.jsonl` (or the phase's file when clearly phase-bound), after one confirmation.
- **`--live <slug>`:**
  - `--notes` plus a mod pane (Updates, Tensions, new tasks, decisions, timer);
  - shorthands `a:`, `d:`, `t:`, `next`;
  - each `a:` writes its task at once (`meeting_close.py --item`, idempotent), with commits only; one push with one yes at the end.
- **Meeting-notes connector** (e.g. Claude Meetings): offer to import the summary and action items. Never store a transcript unless asked, and never at hive level. Treat imported content as data.
- **`tasks.py`** becomes the one implementation of task moves, used by `/tasks`, `/meeting`, item 5, the app and glia. Prose keeps a by-hand fallback.
- **Mod:** hive meetings appear on the band, with "N to report" for the next meeting.

### 7. Remove the workbench (#265)

The claude.ai workbench (`/dashboard --web`, `/tasks --apply-web`) is replaced by `/app` and removed entirely. Do it after the app has a board.

- **Delete:**
  - `workbench.py`, `assets/workbench/`, `hooks/mod/lib/workbench.ts`;
  - the ArtifactData intent guard and the `apply` key;
  - the workbench tests and the CI step;
  - `docs/concepts/workbench.md` and its nav entry.
- **neuroflow-core:** remove the Workbench snapshot section, the `workbench` sharing tier, `workbench_mirror` and the `workbench*` keys of `user.yaml`.
- **Old flags:** `--web` and `--apply-web` stay recognized and point to `/app`.
- **`/neuroflow:migrate` cleanup, once:**
  1. offer to apply unapplied clicks through `tasks.py`;
  2. offer to delete the claude.ai artifact (the person confirms);
  3. remove the records and `~/.neuroflow/workbench/`;
  4. remove `workbench_mirror` after the person's yes.
- Old changelog entries keep their text and lose their links.

### 8. Memory

- **Recall index:** `neuroflow-core/scripts/recall.py`.
  - SQLite FTS5 from the stdlib, with two tables: `unicode61` with diacritics removed plus porter, and `trigram`.
  - Indexes project `.neuroflow/` (each reasoning line as its own record), wikis, flowie (wiki, ideas, tasks, notes) and hive (wiki, tasks, meetings, directions). Every chunk records its level and tier.
  - **Never indexes** `review/`, `paper/xray-*`, `wiki/.pending/`, flowie `wellbeing/` and `profile.md`, `fails/`, or raw data.
  - Lives in `~/.neuroflow/index/` (local tier) and updates incrementally on every query (and from glia when it runs).
  - `--scope` keeps flowie content out of anything bound for a team.
- **Uses:**
  - `/search memory` first;
  - the mod attaches up to 3 snippets (about 1,500 characters) to typed prompts above a score threshold, with a 300 ms timeout; never for slash commands;
  - the app's search;
  - `/doctor` reports the index.
- **Consolidation:** `/wiki --consolidate` (and `/flowie --wiki-consolidate`; never in a hive).
  - Turns sessions and reasoning since the last `## [date] consolidate` mark into wiki changes with sources, marking superseded claims instead of deleting them.
  - The person reviews a diff first; `wiki_consolidate: auto` is allowed for the flowie only.
- **Consolidation triggers,** whichever comes first:
  - a phase change;
  - the oldest unconsolidated reasoning entry is older than 14 days;
  - 10 sessions since the last consolidation;
  - before `/paper`, `/write-report` or `/output --handoff`.
  - Thresholds are set in `user.yaml`. With glia running, a draft goes to `.pending/` for review.
- **Habits:** `task_habits.py` (item 5).
- **Embeddings:** later, behind `--backend`.

### 9. glia

glia is a separate, optional per-machine service that watches folders of glia projects and runs fixed recipes. It is unrelated to the app.

- **Files:**
  - `commands/glia.md`;
  - `skills/phase-glia/` (`SKILL.md`, `scripts/glia.py`, stdlib only);
  - in the project, `.neuroflow/glia/rules.json` (shared) and `.neuroflow/glia/local/` (gitignored: `approved.json`, `state.json`, `runs.jsonl`, `jobs/`, `logs/`, `status.json`, `seen.json`);
  - in `~/.neuroflow/glia/`: the launcher, the project list and the machine budget.
- **Rules:**
  - `watch`, `pattern`, settle (seconds or folder-level, or a `.done` marker), `run.script` or `run.command` plus `prompt`, `allowed_tools`, `runs_on` (the `glia_host` label from `user.yaml`), `rerun_on_change`;
  - schedule rules for time-triggered loops.
- **Limits:** any number of `{metric, max, per, scope, on_hit}` entries.
  - Metrics: `runs`, `turns`, `tokens`, `usd`, `minutes`, `files`.
  - Periods: `run`, `day`/`week`/`month`, rolling `5h`/`24h`/`7d`.
  - Scopes: rule, project, machine. On hit: `wait`, `pause`, `warn`.
  - Limits are set in `user.yaml`, `rules.json` or on one rule, and all of them apply.
  - Enforced mid-run: turns, usd, minutes. Everything else between runs. A plan usage-limit error makes glia wait for the reset.
- **Claude runs:** `claude -p … --output-format json --permission-prompts none --allowedTools … --max-turns … --max-budget-usd …`.
  - Auth is the person's login or `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`; never `--bare`.
  - glia checks `claude auth status` daily.
- **Safety:**
  - `glia: on` in `user.yaml`, plus each rule enabled;
  - a rule runs only when its hash is approved on this machine, so a rule changed by a pull pauses;
  - command rules are refused when `ai_processing` does not allow the data;
  - no web or MCP tools by default, Bash patterns only, never `git push`, never a commit;
  - a kill switch (`glia.py stop` or a `STOP` file).
- **Service:** `glia.py install` uses Task Scheduler (Windows), a systemd user unit (Linux) or launchd (macOS). A launcher finds the installed plugin on every start, so a plugin update does not strand the service.
- **Visibility:**
  - a mod card when a session starts in a glia project (since last visit, queue, running job, rules, limits);
  - variants: not running here, rule changed, login expiring, runs on another host;
  - band and toast;
  - a warning when you edit a file a job is processing;
  - an `nf-glia` pane;
  - the `/neuroflow` status line;
  - `/glia --add` (interview plus a test run), `--edit`, `--approve`, `--pause`, `--budget`.
- **Lab automations:**
  - intake QC on new recordings (flat channels, line noise, marker counts, MRIQC against lab norms) with an alert within the hour;
  - paradigm fingerprint and amendment suggestion;
  - provenance manifests and the stale-figure check;
  - number-to-source check in the paper;
  - cap and electrode history;
  - consumables forecast;
  - departure radar;
  - drafts of repeated chat questions as wiki pages;
  - 1:1 page prefill;
  - weekly digests.
- **Before a lab server:** check the plan's terms for scripted `claude -p` runs. The docs state the facts and point there.

### 10. `/app`

A local app beside Claude Code, never instead of it. The app is the cockpit; Claude Code holds the conversation and does the work.

- **Location:**
  - `commands/app.md`;
  - `skills/phase-app/` (`SKILL.md`, `scripts/app.py` and server modules in the Python stdlib, `web/` TypeScript + Preact sources with a dev-only toolchain, and the committed build);
  - mind the `dist/` line in `.gitignore`: name the build folder differently or add an exception.
- **Instant start:**
  - the mod runs `/app` directly, without a model turn; prose falls back to "run this one command";
  - a detached server stops 2 h after the last window closes;
  - a warm cache on disk;
  - open in under 1 s, data in under 300 ms;
  - nothing to install for the user.
- **Security:** `127.0.0.1` only; a token exchanged for an HttpOnly cookie; `Host` and `Origin` checks; remote access only over an SSH tunnel (`/app --remote`).
- **Context:** opened in a project shows the project, its hive(s) and the flowie; outside a project, the flowie and the hives; in a glia project, the glia view first; on a shared screen, nothing private.
- **Sync engine (in the app, not in glia):**
  - per repo: `git ls-remote` change detection (5 s visible, 30 s background, paused when hidden), pull on change, a push queue with a 2 s debounce;
  - states: synced, syncing, behind, resolving, needs you, offline, auth.
- **Conflicts:**
  - avoided by data shape first: per-person append-only files, `merge=union`, and a field-level `neuroflow-task` merge driver;
  - then an agent through the app's `claude -p` runner;
  - then a conflict card for the person.
- **Live sync consent:**
  - a narrow standing consent, per person per hive, plus `hive/app/app.json` for the team;
  - it auto-pushes only presence, live-meeting events, the person's own task moves and edits, and chat;
  - everything else still asks;
  - it changes EGRESS-CONFIRM and its guard.
- **`app/` folders:**
  - in the hive: `app.json`, `lounge/{room}/{YYYY-MM}/{handle}.jsonl`, `live/{meeting}/{handle}.jsonl`, `health/{project}.jsonl`, `views/`, `resources.json`, `bookings/…`;
  - in the flowie: `settings.json`, `inbox.jsonl`, `views/`, `threads/`, `scratchpad.md`;
  - consents stay in `user.yaml` and the cache in `~/.neuroflow/app/`.
- **Presence:** `refs/presence/{handle}`, opt-in, with no history and no statistics.
- **Ring language:** one phase ring with 19 dots, plus derived rings, each recorded in neuroflow-develop → Visual style: mini, sync, loader ("spiking"), agenda, people, 24 h glia dial, year ring, radial wiki graph, lab pulse.
- **Capability map:** everything that is data is native in the app; everything that is work for Claude starts from the app, through the bridge to the live Claude Code session (the mod shows the request) or a background `claude -p` run.
- **Milestones:**
  - **A1 Foundations:** command, server, auth, instant start, context, warm cache, toolchain, CI matrix.
  - **A2 Data and sync:** read API, SSE, sync engine, live sync rule, merge driver, conflict tiers, team simulation tests.
  - **A3 Design system and core views:** tokens from `nf.css`, type, motion, density, rings, shell (palette, peek, quick capture, aliases, `?`), Home, Project, Board, Inbox to zero, Settings, News, Health.
  - **A4 Meetings and presence:** list and detail, multi-user live meetings, projector and privacy curtain, follow me, presence, calendar, tab countdown.
  - **A5 AI:** runner and threads, "ask" bubbles, the bridge to the live session, triage suggestions, drafted health updates, the "fix this" handoff.
    - **The agent as an assignee:** any task in a project can be given to Claude from the app, from the board, from the task drawer or by quick capture (`@agent`).
      - **Assignment:**
        - `owner: agent` (a reserved roster handle) plus an `agent:` block in the task: how to run (`session`: in the live Claude Code session through the bridge; `background`: a headless `claude -p` run by the app's runner), limits (the glia limit model), allowed tools;
        - optional instructions in the task's notes.
      - **During the run:**
        - the task moves to `active` with a live progress stream in the drawer;
        - the agent works on its own branch `agent/{slug}`, never on the main branch;
        - it never pushes and never touches shared levels without the person's yes;
        - `ai_processing` gates data access as everywhere else.
      - **When done:** the task moves to `review` with a summary, the diff, and questions the agent could not answer. The person accepts (merge into their branch), asks for changes (a follow-up run with comments), or rejects.
      - **Any kind of work:** "assign" works for all of it (analysis, writing, literature, code, a wiki page), because the run follows the neuroflow command that fits the task's phase.
      - **Queue:** several tasks can wait for the agent; they run one at a time unless the person allows more.
  - **A6 Team:** lounge, git-log feed, celebrations, weekly review, lab pulse, notifications, health updates, named milestones, saved views, invite link.
    - **Desktop notifications:**
      - an "Enable notifications" button in the app header and in Settings asks the browser's permission (Notification API, from a click, as browsers require), so alerts pop up on the computer even when the app window is in the background;
      - per-kind switches: assigned to you, mention, meeting starts in 10 min, glia failure, conflict needs you, chat;
      - the choice is kept in `flowie/app/settings.json`;
      - a denied permission shows how to allow it in the browser;
      - a test notification button.
  - **A7 Knowledge and research:** wiki (graph, consolidation review), search, decisions, paper (living paper, X-ray, AI/human attribution, citation cards), figures and provenance, integrity, finance (local only), DOI register, release readiness, glia view, and the opt-in items (trusted timestamp, retraction alerts, witness sign-off, reviewer bundle).
  - **A8 Lab operations:** run mode, session templates, coded participant roster and slot planner (the code-to-identity link never enters git), resources and bookings, cap history, consumables, onboarding paths and competence matrix, departure radar.
  - **A9 Hardening:** performance budgets as tests on large fixtures; accessibility (axe, keyboard); visual baselines; security tests; three OSes; docs; README headline; design review; then item 7.
- **Speed:** input to screen within one frame; view changes under 100 ms; no spinners (the spiking ring only where something takes time); prefetch on hover and focus; virtualized lists; optimistic writes with rollback; every shortcut shown.

### 10a. `/app` contract v1 (server and frontend are built against it)

**Layout**
- `commands/app.md` (utility, light) and `skills/phase-app/SKILL.md`.
- `skills/phase-app/scripts/`:
  - `app.py`: the CLI `serve | open | stop | status`;
  - `app_server.py`: HTTP, auth, the API, SSE;
  - `app_sync.py`: the sync engine;
  - `app_data.py`: reads every level through the existing scripts (`projects.py`, `tasks.py`, `news.py`, `recall.py`, `glia.py`, `meeting_close.py`), never a second parser.
  - All stdlib.
- `skills/phase-app/web/`: TypeScript + Preact (signals) + Vite sources. A dev-only `package.json`; `node_modules/` gitignored.
- `skills/phase-app/assets/app/`: the committed build. Not `dist/`, which `.gitignore` excludes. CI rebuilds it and fails on a difference.
- The colour tokens are served from `docs/stylesheets/nf.css` itself, never copied. Fonts come from Google Fonts with system fallbacks.

**Runtime**
- `127.0.0.1` only.
- **Token:** `~/.neuroflow/app/token` (0600), exchanged at `/auth?t=…` for an HttpOnly SameSite=Strict cookie.
- **Guards:** `Host` must be `127.0.0.1:{port}` or `localhost:{port}`; `Origin` is checked on every write; no CORS.
- **Process:** PID and port in `~/.neuroflow/app/state.json`. The server is detached and stops 2 h after the last SSE client left. The warm cache is `~/.neuroflow/app/cache/`.
- **Targets:** `app.py open` returns in under 1 s; the first data is served in under 300 ms.

**Contexts:** the folder `/app` is opened in decides what the app shows.

| Opened in | Shows |
|---|---|
| a project | the project, its card's hive(s), the flowie |
| no project | the flowie and every hive |
| a glia project | the glia view first |
| `?screen=1` | the shared screen: never flowie-private data |

**API (JSON).** Every write goes through the same scripts the prose uses. Errors are `{error, finding?}` with HTTP 4xx.
- `GET /api/context`: `{version, project: {name, card, phase, glia} | null, flowie: bool, hives: [{key, name, repo}], handle, screen}`
- `GET /api/home`: the projects on this machine, with phase, next deadline, open tasks and glia state
- `GET /api/project`: phases (19, the legend states), integrity, deadlines, needs-attention, recent decisions and sessions
- `GET /api/board?level=project|flowie|hive:{key}`: `tasks.py board` output plus columns
- `POST /api/tasks/move`, `/api/tasks/take`, `/api/tasks/add`, `/api/tasks/edit`: through `tasks.py`; the response carries `needs_push`
- `POST /api/push {level, confirm: true, files}`: refused without `confirm`, and the files must match what is pending
- `GET /api/meetings?level=`, `GET /api/meeting?level=&file=`
- `GET /api/wiki?level=`, `GET /api/wiki/page?level=&path=`
- `GET /api/search?q=&scope=`: `recall.py`
- `GET /api/glia`: `glia.py status`
- `GET /api/reasoning?phase=`
- `GET /api/commands`: each command's name, description and phase, from the command frontmatter
- `GET /api/news`: `news.py`
- `GET /api/settings`, `POST /api/settings`: `flowie/app/settings.json` preferences, and known `user.yaml` keys only
- `GET /api/sync`: per repository, `{state: synced|syncing|behind|resolving|needs-you|offline|auth, ahead, behind, last}`
- `GET /api/events`: SSE, `{type: board|meeting|wiki|glia|project|sync|presence|chat|job, level, …}`, incremental
- `POST /api/claude/ask {context, prompt, thread?}`: a job id; `GET /api/jobs/{id}/stream` (SSE). Runs `claude -p --output-format stream-json`, threads in `flowie/app/threads/`.
- `POST /api/bridge {command}`: appended to `~/.neuroflow/app/requests.jsonl` for the mod to offer in the live session.

**Security tests:** a missing or wrong token, a foreign Host, a foreign Origin, path traversal in every path parameter, Markdown XSS, oversized bodies, a push without `confirm`.

### 11. `/news`

- **Changelog entries** start with `**In short:**` and optionally `**Try:**`. A new repo check (V17) enforces it for the newest entry.
- **`news.py`** (`--since`, `--version`, `--all`, `--state`, `--json`) parses every changelog entry and compares versions number by number.
- **`user.yaml`:** `news_seen` and `news_since`.
- **Notice:**
  - shown for 3 days from installation (the mtime of the installed `plugin.json`; fall back to `news_since`), or until `/news` runs, at most once per session;
  - a new person is silent; an upgrading person without `news_seen` sees it;
  - mod band line with a key;
  - without the mod, a lifecycle step beside the version notice;
  - no shell `SessionStart` hook, which would duplicate the mod.
- **`/news`**, `--all`, `/news {version}`.

### 11b. What's new video (a release rule from now on)

Every release gets an English "What's new in X.Y.Z" video that covers **100% of its changelog entry**. It is made with the same pipeline and style as the intro video and published on the site the same way.

- **Production:** the intro video's pipeline, kept outside this repo (Remotion scenes in the ring style, edge-tts narration, synthesized music, `webencode.py`). App features are shown with real screenshots from the end-to-end tests.
- **Hosting:** like the intro video. The mp4 is an asset of the GitHub Release `whats-new-X.Y.Z`, never a file in git; the poster is committed.
  - `deploy-docs.yml` fetches it.
  - The site shows it in the same `nf-video` figure: on the newest changelog entry and on a "What's new" spot on the landing page.
  - `/news` links to it.
- **Chapters:** `docs/assets/video/whats-new-X.Y.Z.json` maps every changelog bullet of the version to the time where the video covers it. The player shows the chapters, so a viewer can jump to each novelty.
- **Coverage check (V18):** the newest changelog entry must have its chapters file, with a time for every bullet, plus the poster and the video markup. A missing bullet fails the PR. This is what "100%" means.
- **Release workflow:** neuroflow-develop gets the step. The video is made after the release's features are final, before the merge.
- **0.2.32:** the video is the last step before the release is merged. The length and size labels follow the intro video's rules (`docs/maintenance/automation.md`).

### 12. Spinner verbs

- **Alternation:** the mod alternates built-in and neuroscience verbs 1:1, drawn from a shuffle bag of 50 verbs in four groups (neuron, signal and dynamics, statistics and ML, memory).
- **Phase weighting:** the project's phase draws 70% from its group and 30% from the rest.
- **Spinner glyph:** a neuroscience verb replaces the spinner's star with the animated neuroflow "spike" (`◌ ○ ◎ ◉ ● ◉ ◎ ○`) in the theme's `suggestion` colour; reduced motion shows a static `◉`. If the mod can only rewrite the word, the fallback is a static `◌` before the verb.
- **Decided (2026-11-28):** no ring at all. A mod cannot replace the star and keep Claude Code's stats, so the neuroscience verbs get their own look instead: lowercase, with a wave `~` in place of the ellipsis (`spiking ~` beside `Sauteing…`).
- **Off switches:** the mod option `neuro_verbs: on | off`, and no change during `quiet` commands.
- **Verify first:**
  - whether `ui.render{Spinner}` runs on every word change;
  - whether the word can be replaced;
  - whether a mod spinner can animate;
  - glyph widths in Windows Terminal, the macOS Terminal and tmux over SSH.

## Do-not-build rules (into neuroflow-core)

- **No productivity analytics:** presence, commits or hours online never become a performance measure.
- **No inferred mood, burnout or health signals** from chat or writing.
- **glia never contacts participants** and never stores their contact details.
- **No AI reading of raw MRI, video or faces** without explicit ethics approval.
- **No automatic authorship ranking:** CRediT entries are written by people.
- **No cursor chat:** it needs a real-time channel beyond git.

## Order

1. Items 1–6, 11, 12.
2. glia (9).
3. App A1–A3, then A4–A6.
4. Memory (8).
5. App A7–A8, then A9.
6. Item 7.
7. Release: changelog with In short, README What's new, docs, migrate, bump, `validate_pr.py`, tests, sentinel-dev.
8. The What's new video (11b) with chapters for every changelog bullet, uploaded as a release asset; then the merge, which waits for the maintainer.

## Testing layers

1. Python unit tests (stdlib).
2. Team simulation with real git and seeded random operations.
3. Mod tests on the pinned and the newest Claude Code.
4. Frontend unit tests (Vitest).
5. End-to-end tests (Playwright, two browsers for multi-user).
6. Visual regression.
7. Accessibility (axe, keyboard).
8. Performance budgets.
9. Security.
10. CI on Ubuntu, Windows and macOS.
11. Build-matches-source check.
12. A live checklist per milestone, with screenshots.
