---
name: phase-app
description: Guidance for /app, the neuroflow app — a local cockpit in the browser beside Claude Code. What it shows per context, how it starts and stops, its security model, its API, how it syncs (the live-sync consent, confirmed pushes, conflict tiers) and what it never does.
---

# phase-app — the neuroflow app

The app is a local web page beside Claude Code, never instead of it. Everything that is data is native in the app
(boards, meetings, wiki, search, glia, sync); everything that is work for Claude starts from the app and runs in Claude
Code — through the bridge into the live session, or a background `claude -p` run. Every duty below is also stated
somewhere a command can follow without the app: the app adds speed and visibility, never a duty of its own.

## Slash command

`/app` (`commands/app.md`): `/app`, `--status`, `--stop`, `--remote`, `--screen`.

## The scripts

All in `scripts/` of this skill, Python 3.10+, standard library only:

| File | What it holds |
|---|---|
| `app.py` | The command line: `open`, `serve`, `stop`, `status`, `mark` (`--json`, exit `0` / `1` / `2` — `commands/app.md` says what each means) |
| `app_server.py` | HTTP on `127.0.0.1`, sign-in, the API, server-sent events, the Claude jobs, the bridge |
| `app_data.py` | Every read, through neuroflow's scripts — `tasks.py`, `projects.py`, `news.py`, `recall.py`, `glia.py`, `meeting_close.py`, `nf_check.py` — never a second parser; change signatures and the warm cache |
| `app_sync.py` | The sync engine (below) |
| `app_areas.py` | Loads the areas: each `app_area_<name>.py` (meetings, team, knowledge, lab, AI) declares its own API routes, so an area never edits the server; two areas claiming one route stop the server at start |

The page itself is `assets/app/` (the committed build of `web/`). Its colours are `docs/stylesheets/nf.css`, served
as `/nf.css` — never copied (neuroflow-develop → **Visual style**). Without a build, the server shows a short
placeholder page and the API still answers.

## Starting and stopping

- `app.py open` starts a detached server when none runs (Windows: a windowless detached process; elsewhere a new
  session), then opens the browser at `/auth?t=…` for the current folder. A state file whose process is gone is
  cleared; a port in use moves the server to the next free one (from 47820); a server of another neuroflow version is
  replaced. A warm `open` takes well under a second.
- The server stops on its own **2 hours after the last window closed**. `app.py stop` stops it at once.
- Its machine-local files are in `~/.neuroflow/app/` (local tier, neuroflow-core → **Sharing tiers**): `token`,
  `state.json` (process and port), `contexts.json` (the folders windows were opened from), `cache/` (the warm cache,
  rebuildable), `requests.jsonl` (the bridge), `server.log`.

## Security

- Listens on `127.0.0.1` only; another machine reaches it only through an SSH tunnel (`/app --remote`).
- **Sign-in:** the token in `~/.neuroflow/app/token` (mode `0600` where the system has modes) is exchanged once at
  `/auth?t=…` for an `HttpOnly`, `SameSite=Strict` cookie. A local process may send `Authorization: Bearer <token>`.
- **Host** must be `127.0.0.1:{port}` or `localhost:{port}` on every request (DNS rebinding); **Origin** must be the
  app itself on every write (a browser always sends it); no CORS headers; a 1 MiB body limit.
- Every JSON answer escapes `<`, `>` and `&`, so nothing the API returns can run as markup. Markdown arrives as text;
  the page renders it.
- Path parameters (a wiki page, a meeting file, a level, a job, a thread, a task slug) are checked: relative, inside
  their level, no `..`, no hidden or raw-data folder.

## Contexts — what a window shows

The folder `/app` is opened in decides it (neuroflow-core → **Finding the project**):

| Opened in | Shows |
|---|---|
| a project | the project, its card's hive (and the `hive_repo` its config names), the flowie |
| no project | the flowie and every hive joined |
| a glia project | the same, the glia view first |
| `--screen` | a shared screen: never the flowie, settings, session logs, Claude threads or a flowie search |

A window carries its context id (`?ctx=…`); the page sends it as the `X-NF-Context` header (or `ctx=`) on every call.
A shared screen's id ends in `-s`; `screen=1` on a call only ever narrows, never widens.

## The API

JSON; errors are `{error, finding?}` with a 4xx or 5xx status. Levels are `project`, `flowie` and `hive:{folder}`.

| Route | What |
|---|---|
| `GET /api/context` | `{version, context, project: {name, card, phase, glia} \| null, flowie, hives: [{key, name, repo}], handle, screen, start}` |
| `GET /api/home` | the projects on this machine: phase, card, next deadline, open tasks, glia state |
| `GET /api/project` | the 19 phases with their legend state, integrity, deadlines, needs attention, recent decisions and sessions |
| `GET /api/board?level=` | `tasks.py board` plus the columns (`id`, `label`, `closed`, `archive`) and `own` per card |
| `POST /api/tasks/move` `{level, slug, to}` · `take` `{hive, slug}` · `add` `{level, title, …}` · `edit` `{level, slug, fields, notes?}` | through `tasks.py`; the answer carries `sync` (`local`, `private`, `live`, `pending`) and `needs_push` |
| `POST /api/push` `{level, confirm: true, files}` | refused without `confirm: true`; `files` must be exactly the `pending` of `GET /api/sync` |
| `GET /api/meetings?level=`, `GET /api/meeting?level=&file=` | meetings (attendee names, never an email address), one meeting with its action items and live events |
| `GET /api/wiki?level=`, `GET /api/wiki/page?level=&path=` | pages with their `[[links]]`; one page |
| `GET /api/search?q=&scope=` | `recall.py` (`project`, `hive`, `flowie`, `all`) |
| `GET /api/glia` | `glia.py status` and what needs attention |
| `GET /api/reasoning?phase=` | the decision log |
| `GET /api/commands`, `GET /api/news` | every command's name, description and phase; `news.py` |
| `GET /api/settings`, `POST /api/settings` | `flowie/app/settings.json` and the `user.yaml` keys the app may write: `default_mode`, `task_finish`, `wiki_auto`, `app_live`, `app_presence` |
| `GET /api/sync` | per repository: `state`, `ahead`, `behind`, `last`, `pending`, `conflict` |
| `GET /api/events` | server-sent events: `ready` (with the window's `client` id), then `board`, `meeting`, `wiki`, `chat`, `project`, `glia`, `settings`, `sync`, `presence`, `job` — each naming its `level` and what changed |
| `POST /api/claude/ask` `{context, prompt, thread?}` | a background `claude -p` job, read-only tools; `GET /api/jobs/{id}/stream` streams it; the thread is kept in `flowie/app/threads/` |
| `POST /api/bridge` `{command}` | appends the command to `~/.neuroflow/app/requests.jsonl` for the mod to offer in the live session |
| `POST /api/visibility` `{client, visible}` | the window is shown or hidden (the sync engine checks less often) |
| `POST /api/sync/retry` `{level}` | after the person settled a conflict card, pull again |
| `GET /api/health` | without sign-in: `{ok, pid, port, version, clients}` |

## Sync

`app_sync.py`, per repository (the project, the flowie, each hive):

- **Change detection** with `git ls-remote` — every 5 s while a window is visible, every 30 s while none is, paused
  while no window is open — and a pull when the remote moved: `pull --rebase --autostash` for the flowie and the hives;
  the project only fast-forwards, and only when its working tree is clean and nothing waits to be pushed. The project
  is the person's code: the app never rebases it.
- **What leaves on its own** (a 2 s debounce): the flowie's changes (the person's private repository — the EGRESS-CONFIRM
  exception for the flowie) and, in a hive, only what the live-sync consent covers (neuroflow-core → **Live sync**).
  A live commit carries a `Neuroflow-Live: {category}` trailer, and only an unbroken run of them right above the
  upstream is pushed — a commit nobody confirmed below them holds them back.
- **Everything else waits** in `pending` — a hive change the consent does not cover stays uncommitted, a project change
  stays in the working tree for `/git` — until the person confirms the push in the app (`POST /api/push`).
- **States:** `synced`, `syncing`, `behind`, `resolving`, `needs-you`, `offline`, `auth`; each change is a `sync` event.

## Conflicts

1. **The rules first** — the data's shape keeps most conflicts away: per-person append-only files
   (`app/lounge/{room}/{YYYY-MM}/{handle}.jsonl`, `app/live/{meeting}/{handle}.jsonl`), `merge=union` for them, and the
   field-level `neuroflow-task` driver for task files (neuroflow-core → **Merge safety**). The app sets the driver in
   every repository it syncs.
2. **Then an agent:** a rebase that still stops goes to a `claude -p` run that may only read and edit the conflicted
   files, never run git.
3. **Then the person:** what the agent cannot settle is aborted — the person's commits stay as they were — and becomes
   a conflict card (`needs-you`, with the files and the reason) in `GET /api/sync` and as an event.

## What the app never does

- Push to a hive or a project without the person's confirmation, beyond the live-sync consent.
- Read or show the flowie on a shared screen.
- Write a task file except through `tasks.py`, or another person's lounge or live file.
- Keep productivity statistics: presence (`refs/presence/{handle}`, opt-in with `app_presence: on`) is one commit
  replaced each time, with no history.
- Listen on anything but `127.0.0.1`.

## The AI area (A5)

`scripts/app_area_ai.py` is an area module (`app_areas.py`): its routes live under `/api/ai/`, and it is also the
script the live session runs (`agent-start`, `agent-done`, `reply`; `--help` lists them).

- **Threads:** `GET /api/ai/threads`, `GET /api/ai/thread?id=`. One file per thread in the flowie's `app/threads/`,
  kept by the server's `POST /api/claude/ask` (a background `claude -p` run, read-only tools, the answer streamed on
  `/api/jobs/{id}/stream`) and by `POST /api/ai/session`, which asks the live session instead: it appends
  `/neuroflow:app --ask {thread}` to the bridge, and the session's answer comes back through `reply`.
- **Ask bubbles:** the app's Ask button (`a`) sends what the person is looking at (the view, the open task) as the
  question's `context`.
- **Fix this:** `POST /api/ai/fix {kind, text, files?, level?}` hands a finding, a needs-attention line or a sync
  conflict to the live session the same way.
- **Triage and health drafts:** `POST /api/ai/triage {items}` asks a background run to suggest an action for each
  inbox item (`now`, `snooze`, `done`, `board`, `agent`); `GET /api/ai/triage` returns them, unknown ids and actions
  dropped. `POST /api/ai/health-draft` drafts a project health update from the project's own facts, kept as a thread.
  The person decides what to apply or post; nothing is sent on its own.
- **The agent as an assignee** (commands/tasks.md → **The agent as an assignee**): `POST /api/ai/agent/assign`
  sets `owner: agent` and the `agent:` block through `tasks.py` and queues the task; `accept`, `changes`, `reject`,
  `cancel`, `retry` and `settings {parallel}` follow; `GET /api/ai/agent`, `/agent/diff?slug=` and `/agent/log?slug=`
  read. The queue, the run ledger (glia's limit model), the logs and the worktrees are machine-local, in
  `~/.neuroflow/app/ai/`. A background run gets glia's command line (`--allowedTools` from the block, glia's
  denials, `--max-turns` and `--max-budget-usd` from the limits, a minutes cap that stops it) with `stream-json`
  output, in a worktree on `agent/{slug}`; read rules keep it out of `raw_roots` unless `ai_processing` allows
  participant data. The app commits the worktree as `neuroflow agent`. Accept merges the branch into the person's
  checked-out branch: the merge commit is built from trees and checked out with a two-way read-tree, so the board's
  staged moves and every other local change stay as they were, and a conflict changes nothing.
- **Never:** a run on the person's branch, a push, a commit by the model, a write to the flowie or a hive, an agent
  run that starts on its own from a task that arrived by pull. Every AI route answers 403 on a shared screen, and every
  GET only reads.
