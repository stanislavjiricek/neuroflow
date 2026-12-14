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
| `app.py` | The command line: `open`, `serve`, `stop`, `status`, `mark`, `session-end`, and `machine probe\|give\|act` (this machine's side of another machine's app, **Machines** below) (`--json`, exit `0` / `1` / `2` — `commands/app.md` says what each means) |
| `app_server.py` | HTTP on `127.0.0.1`, sign-in, the API, server-sent events, the Claude jobs, the bridge |
| `app_data.py` | Every read, through neuroflow's scripts — `tasks.py`, `projects.py`, `news.py`, `recall.py`, `glia.py`, `meeting_close.py`, `nf_check.py` — never a second parser; change signatures and the warm cache |
| `app_sync.py` | The sync engine (below) |
| `app_areas.py` | Loads the areas: each `app_area_<name>.py` (meetings, team, knowledge, lab, AI, machines, glias) declares its own API routes, so an area never edits the server; two areas claiming one route stop the server at start. An area may declare `start(app)`, which the server calls once it listens (the machines' probe loop, the glias' fetch loop) |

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
  rebuildable), `requests.jsonl` (the bridge), `sessions/` (the live sessions' heartbeats), `ai/` (the agent's queue,
  run ledger, logs and worktrees), `inbox.jsonl` (the agent's questions), `machines.json` (the last probe of each
  other machine), `server.log`. Beside it, `~/.neuroflow/glias/{name}/` holds a viewer clone of each glia's
  repository (**Glias**).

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

Every level the window shows is drawn with an emoji (`levelParts` in `web/src/api/normalize.ts`, drawn by `LevelLabel`
in `web/src/views/parts.tsx`: one helper for every row of level tabs and every level label): the project, the
flowie, and each hive — the emoji its name (in
`hive.md`: `name:` or the first heading) starts or ends with, else the hive default. The emoji is `aria-hidden`; the
name without it is the label.

## The API

JSON; errors are `{error, finding?}` with a 4xx or 5xx status. Levels are `project`, `flowie` and `hive:{folder}`.

| Route | What |
|---|---|
| `GET /api/context` | `{version, context, project: {name, card, phase, glia} \| null, flowie, hives: [{key, name, repo, linked}], hive_scope: {mode, linked, hidden, joined} \| null, handle, screen, start}` — in a project, `hives` are its own (its card's hive, every hive `hive_repo` names; `linked`), plus every other joined hive under the person's `app_hives: all`, never on a shared screen; `hive_scope` says which and how many joined hives are hidden (0 on a shared screen) |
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
| `GET /api/settings`, `POST /api/settings` | `flowie/app/settings.json` and the `user.yaml` keys the app may write: `default_mode`, `task_finish`, `wiki_auto`, `app_live`, `app_presence`, and `auto_migrate`, `update_check` (`on` \| `off`; any other value is a 400) — Settings → **Updates** writes these two, an absent key showing its default (`auto_migrate` off, `update_check` on; neuroflow-core → Personal layer); `glias` is in `user_keys` as `read-only` (a write is a 400), and the answer shows `machines` and `glias` (each `{name, repo}`, repo as org/repo) with what it ignores |
| `GET /api/sync` | `{repos, offline}`; per repository: `state`, `ahead`, `behind`, `last`, `pending`, `conflict`, `everything` (a hive under the everything-live consent) and `paused` (the app is offline) |
| `GET /api/events` | server-sent events: `ready` (with the window's `client` id), then `board`, `meeting`, `wiki`, `chat`, `project`, `glia`, `settings`, `sync`, `presence`, `job` — each naming its `level` and what changed; `machines` (a probe) and `glias` (a glia's repository moved, `glia` its name) |
| `POST /api/ai/request` `{prompt, context?, thread?}` | the Claude panel's one request: a background `claude -p` job, read-only tools, that answers and, when the request asks for it, ends with `## Actions` the app applies (**The AI area** → One request); `GET /api/jobs/{id}/stream` streams it; the thread is kept in `flowie/app/threads/`. Answers `{job, stream, thread}` |
| `POST /api/claude/ask` `{context, prompt, thread?}` | a background `claude -p` job, read-only tools, that only answers (kept for older windows; the panel uses `POST /api/ai/request`). A `context.object` is checked and named in the prompt (**The AI area** → Claude on any object) |
| `POST /api/bridge` `{command}` | appends the command to `~/.neuroflow/app/requests.jsonl` for the mod to offer in the live session |
| `GET /api/ai/sessions` | the live Claude Code sessions on this machine (the mod's heartbeats under 30 s old), one per project: `[{project, root_key, at}]` — the card id, the queue's key of its folder, the time; never a folder |
| `POST /api/ai/give` `{project?, slug \| title+notes, object?, to?, tools?, limits?, data?}` | gives a task to Claude: `to: auto` (the default) routes it to the project's live session when its heartbeat is fresh, else to the background queue; `session`, `background` choose. A `title` makes a new project task first, through `tasks.py`; `object` (`{kind, id, level?, project?, title}`) goes into its notes. A task object on the flowie or a hive board is a board run instead (**Board runs** below): no project task, no queue item, `{route: "board", job, stream, thread, slug, level}`. Answers `{route, slug, project, item}` |
| `GET /api/ai/centre` | the command centre: every queue item on this machine, open or closed today, each `{key, project, project_name, machine?, slug, title, state, outcome?, started?, finished?, usd, turns, limits, log_tail, …}`; every reachable machine's items (`machine`) and every glia's (`glia`, `glia_machine`: **Glias**); and `{spent_today, budget_today, held, parallel, sessions}` |
| `POST /api/visibility` `{client, visible}` | the window is shown or hidden (the sync engine checks less often) |
| `POST /api/sync/retry` `{level}` | after the person settled a conflict card, pull again |
| `POST /api/sync/all` `{confirm: true, files: {level: [files]}}` | the header's Sync button: every repository the window shows, at once. `files` names, per level, exactly what is pending there in `GET /api/sync` (the project never sends, so it is never named); any mismatch is a 409 `pending-mismatch` and nothing leaves anywhere. Then each repository sends what waits (its pending files, the flowie's commits, live commits) and pulls. Answers `{results: [{level, pushed, files, state, error?}], sent, errors}`. 403 on a shared screen, 409 `offline` while offline |
| `POST /api/sync/offline` `{on}` | offline on or off: while on, nothing is checked, pulled or pushed (the flowie and live sync included); what the app writes meanwhile leaves once it is off. `app.py open --offline` starts offline and turns a running server offline |
| `GET /api/machines` | the person's other machines (`machines:` in `user.yaml`) from their last probe, never ssh in the request: `{machines: [{label, ssh, state, why, checked, last_seen, version, host, agent_remote, claude, spent_today, budget_today, probing, running, needs, queued, projects: [{project, name, phase, branch, ahead, behind, dirty, tasks_open, running, needs, queued}]}], ignored, every}`; `state` is `ok`, `unreachable`, `auth`, `no-neuroflow`, `version`, `error` or `unknown` (**Machines**) |
| `POST /api/machines/check` `{label?}` | probe one machine or all now, in the background; the answer comes as a `machines` event |
| `POST /api/machines/{label}/give` `{project, slug \| title+notes, object?}` | a task to Claude on that machine (`app.py machine give` there over ssh); `POST /api/ai/give` with `to: "machine", machine: label` comes here too. Answers `{route: "machine", machine, slug, project, item}`; an unreachable machine is a 503 `unreachable`, the machine's refusal (no `agent_remote`, no such project or task) a 409 `remote` |
| `POST /api/machines/{label}/act` `{project, slug, action, comments?}` | `accept`, `changes` (with `comments`), `reject`, `cancel` or `retry` on that machine's queue item, there |
| `GET /api/glias` | the person's glias (`glias:` in `user.yaml`) from their viewer clones, never a fetch in the request: `{glias: [{name, repo, description, cloned, fetched, error, alive, machine, state, task, last_seen, warning, version, inbox, queued, needs_you, done, waiting}], ignored, every, alive_within, offline}` (**Glias**) |
| `POST /api/glias/{name}/send` `{title, body?, project?, object?, reply_to?}` | a task into the glia's inbox: `inbox/{id}.md` committed and pushed. Answers `{name, id, pushed, why?, task}`; `pushed: false` keeps the commit here until the next fetch sends it |
| `POST /api/glias/{name}/reply` `{id, text}` | the answer to a result: a new inbox task with `reply_to` its id, in the result's project |
| `GET /api/health` | without sign-in: `{ok, pid, port, version, clients}` |

## Sync

`app_sync.py`, per repository (the project, the flowie, each hive):

- **Change detection** with `git ls-remote` — every 5 s while a window is visible, every 30 s while none is, paused
  while no window is open — and a pull when the remote moved: `pull --rebase --autostash` for the flowie and the hives;
  the project only fast-forwards, and only when its working tree is clean and nothing waits to be pushed. The project
  is the person's code: the app never rebases it.
- **What leaves on its own** (a 2 s debounce): the flowie's changes (the person's private repository — the EGRESS-CONFIRM
  exception for the flowie) and, in a hive, only what the live-sync consent covers (neuroflow-core → **Live sync**):
  the narrow categories, or every change the app writes there under **everything live** (the person's `app_live_all`,
  their choice alone; a write of no live category is marked `change`). A live commit carries a
  `Neuroflow-Live: {category}` trailer, and only an unbroken run of them right above the upstream is pushed — a commit
  nobody confirmed below them holds them back.
- **Everything else waits** in `pending` — a hive change the consent does not cover stays uncommitted, a project change
  stays in the working tree for `/git` — until the person confirms the push in the app (`POST /api/push`) or presses
  the header's **Sync** button (`POST /api/sync/all`), which names every waiting file and sends exactly those, then
  pulls every repository.
- **Offline** (`app.py open --offline`, `POST /api/sync/offline`): no check, no pull, no push — the flowie and live
  sync included — until the person goes online; each repository's `paused` says so and the header shows *offline* with
  a *Go online* button.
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

## Machines

The person's other machines — a lab server with the data, reachable only with the VPN on — are `machines:` in
`~/.neuroflow/user.yaml`, each `{label, ssh}` with `ssh` a host alias from `~/.ssh/config` (neuroflow-core →
**Personal layer**). `scripts/app_area_machines.py` reaches them; nothing else in the app runs ssh.

- **The one command line:** `ssh -o BatchMode=yes -o ConnectTimeout=6 {alias} {REMOTE}`, where `REMOTE` is a fixed
  POSIX line: it finds the newest neuroflow under `~/.claude/plugins/cache/*/neuroflow/{version}/` there (exit 3 and
  `neuroflow-machine: no-neuroflow` without one) and runs `python3 "$f" machine {probe|give|act} --json` with its
  arguments, each a `--name=value` checked first (card id, slug and action by pattern; free text bounded, no control
  character) and quoted with `shlex.quote`. An alias that is not a plain name is refused, so it is never read as an
  option. Never a password prompt (BatchMode), a credential or an open port.
- **The remote side** (`app.py machine`, Python 3.10 there): `probe` reads only — `{protocol, version, host,
  agent_remote, claude, worker, spent_today, budget_today, projects: [{project, name, phase, branch, ahead, behind,
  dirty, tasks_open}], queue: [command-centre items]}`, every folder of that machine scrubbed from the answer; `give`
  queues a task for the agent there with `via: machine` and starts the worker; `act` accepts (the merge happens
  there), asks for changes, rejects, cancels or retries. `give` and `act` run only with `agent_remote: on` in that
  machine's own `user.yaml` (exit 1 with the finding otherwise).
- **The worker** (`app_area_ai.py worker`, started detached in a new session): runs the queue's `via: machine` tasks
  of that machine one at a time — the given project's first — within each task's limits, the machine's daily budget
  and its `ai_processing`, while `agent_remote` stays on, then exits. It holds `~/.neuroflow/app/ai/worker.json`
  (made with `O_EXCL`; a dead worker's lock is taken over), so two workers never run at once, and the app on that
  machine neither starts nor stops such a task. A run's stream lines go to its log as they come, so a probe shows its
  last steps; `cancel` from the other machine stops it within seconds.
- **Probing:** the server probes every machine every 60 s while a window is open, and on *Check now*, keeping the last
  state with its time in `~/.neuroflow/app/machines.json`. A failure keeps the last projects (shown as last seen) and
  names its kind: `unreachable` (a timeout, no route, a name that does not resolve: the VPN?), `auth` (`Permission
  denied`, `Host key verification failed`), `no-neuroflow` (none installed, or no `python3`), `version` (another
  `protocol` there, or a neuroflow without `machine`), `error`.
- **In the app:** Home has a card per machine (reachable or why not, last seen, its projects with their git state,
  Claude's work there); the command centre lists every reachable machine's queue items with *on {label}*, and their
  accept, changes, reject, cancel and retry go through `act`; *Give to Claude* on a project that a reachable machine
  with `agent_remote` holds offers *on {label}*. Settings shows `machines` and this machine's `agent_remote`, read
  only.

## Glias

A glia is an always-on agent the person deploys on one of their machines, with its own repository: `glia.md`,
`schedule.json`, `inbox/{id}.md`, `done/{id}.md`, `journal/`, `memory.md` and the heartbeat ref
`refs/glia/heartbeat` (neuroflow-core → **glia** holds the contract). The person lists theirs in `user.yaml` as
`glias: [{name, repo}]` — a name of `a-z`, `0-9` and `-` (at most 40), `repo` as org/repo or a git URL (https or ssh),
never a folder; an entry that breaks this is ignored and shown with why. `scripts/app_area_glias.py` is the area; the
app reaches a glia only through git — no ssh, no open port.

- **Viewer clones:** `~/.neuroflow/glias/{name}/` (local tier), cloned on first need. While a window is open the
  server fetches each one every 30 s — the branch and `refs/glia/heartbeat` — and fast-forwards; a GET only reads.
  Offline (`POST /api/sync/offline`) nothing is fetched or pushed.
- **Alive:** a heartbeat under 3 minutes old. `machine` is the heartbeat's label (never a path), `state` is `idle`,
  `working`, `paused`, `stopped` or `error`, `task` what it runs now.
- **A task** is one file, `inbox/{id}.md` with the id `YYYYMMDD-HHMMSS-{slug}` (UTC, the slug from the title) and the
  frontmatter `id`, `title`, `from` (the person's handle), `at`, and `project`, `reply_to` and `object` when given; the
  body is the instruction. It is committed (`glia: task {id}`, that one file) and pushed at once, without a dialog: the
  glia's repository is the person's own private repository, set up explicitly, so it has the flowie's EGRESS-CONFIRM
  exception. When the glia pushed meanwhile, the task goes on top and is pushed again; when the push cannot leave,
  the commit stays in the viewer clone and the next fetch sends it. Nothing else is ever written there.
- **Results:** `done/{id}.md` is read with the agent's `parse_report` (the frontmatter's `outcome` first, so the same
  rules hold). A result **needs the person** until a later task answers it (`reply_to` its id): a `question` or a
  `blocked` task for as long as it takes, any other result for seven days after it finished.
- **In the app:** Home's **Glias** section has a card per glia (alive or *last seen 2 h ago*, its machine, what it
  does now, its inbox, what needs the person, *Send a task*), or `/neuroflow:glia --new` when there is none. The
  command centre lists each glia's running task (*running*), its inbox (*queued*, or *waiting* while the glia is not
  alive) and the results that need the person (*review* with its outcome, or *blocked*), each marked *glia {name} on
  {machine}*: a question or a blocked task gets *Reply* (`POST /api/glias/{name}/reply`); a review names its branch
  `glia/{id}`, which sits in that project on the glia's machine and is reviewed and merged there. *Give to Claude* on a
  board card and the Claude panel offer *Send to glia {name}*. The glia view lists the glias before
  the project's rules; Settings shows `glias` read only. Every route answers 403 on a shared screen, and no answer
  carries a folder path.

## What the app never does

- Push to a hive or a project without the person's confirmation (a push dialog or the Sync button, each naming the
  files), beyond the live-sync consent.
- Read or show the flowie on a shared screen.
- Write a task file except through `tasks.py`, or another person's lounge or live file.
- Keep productivity statistics: presence (`refs/presence/{handle}`, opt-in with `app_presence: on`) is one commit
  replaced each time, with no history.
- Listen on anything but `127.0.0.1`.

## Core views: what the server adds beyond contract v1

The core views (Home, Project, Board, Notifications, the task drawer, Health) read a few things contract v1 does not
list. The mock API (`web/src/mock/`) answers them the same way.

| Route or field | What |
|---|---|
| `GET /api/inbox` | `{items}` from the flowie's `app/inbox.jsonl` and the machine-local `~/.neuroflow/app/inbox.jsonl` (the agent's questions): one item per `id`, its last line wins, `status: done \| dismissed \| archived` closes it, newest first; `kind` is `assignment`, `mention`, `job`, `conflict` or `question` (anything else reads as a mention). Never on a shared screen. The Notifications page adds the items it derives (an assignment is a task the person owns on the project's or a hive's board that still waits in the `inbox` column, untriaged: once its owner moves it out its notice goes; conflicts from `/api/sync`; finished jobs from the events) and keeps the dismissed (saved as `done`) and snoozed ones in `flowie/app/settings.json`. Dismiss hides a notice and never moves a task |
| `GET /api/task?level=&slug=` | `{level, card, notes, history}`: the board card, the notes below the task's frontmatter, and the last 20 commits that touched the task file in any column (`{sha, at, author, subject}`; empty without git). The slug is checked; the file is the board's, never a path parameter |
| `visited` on each `GET /api/home` project | the phases worked on, in pipeline order: a `.neuroflow/{phase}/` folder (as `/phase` reads it), the card's `visited_phases` (names or `{phase, entered}`), and the phase of a session line |
| task fields on board cards | `tags` and `blocked_by` (always lists), and when the task file has them `phase`, `meeting_item` (`update` \| `tension`), `meeting_note`, `created`, `updated`; a pointer card shows its hive task's fields and `team_state` |
| `repos` in `GET /api/project`, `GET /api/board?level=repo:{host/owner/repo}` | the card's other repositories as read-only boards: the local copy `local-projects.json` names, else the board cache in `~/.neuroflow/boards/` (`source`, `fetched`, `error`). The server fetches the cache every 10 minutes while a window is open, never during a GET; a task write there answers 409 |
| `incoming`, `outgoing` in `GET /api/sync` | the newest five commits waiting to be pulled and to be pushed, `{sha, subject, author, at}` |
| `GET /api/glia` outside a project | `{set_up: false, project: null, attention: []}` (Health asks everywhere), not a 404 |

A sync message (an `error`, a conflict's `reason`, a needs-attention line) names the repository — the project's name,
`flowie`, the hive's name, `~` for the home folder — never a folder path. Static files have fixed types (`.js` is
`text/javascript`, never the system's MIME table); content-hashed build files are cached for a year, everything else
(`index.html`, `sw.js`, `manifest.webmanifest`, the brand files, `nf.css`) is revalidated on every load.

## Lab operations

`scripts/app_area_lab.py`, the view `Lab ops` (`/lab`, its tabs `?tab=roster|slots|resources|people`, run mode
`?tab=run&run={id}`). Participants appear only by code; nothing here computes a statistic per person.

| Where | What |
|---|---|
| project `.neuroflow/experiment/session-templates/{slug}.md` | a session template: `##` sections, `- [ ]` steps, `(N min)` at a step's end for a timer |
| project `.neuroflow/experiment/runs/{YYYYMMDD}-{code}-{template}.jsonl` | one run, append-only: `start` (with the template's steps), `check`, `uncheck`, `timer`, `note`, `deviation`, `end` (its outcome also goes to the roster) |
| project `.neuroflow/experiment/roster/{handle}.jsonl` | the coded roster, each person's own events (`scheduled`, `consented`, `completed`, `no-show`, `withdrawn`, `excluded`); the last event per code wins |
| project `.neuroflow/ethics/status.md` `participant_cap` | the approval's cap, written by `/ethics`; its history is read from the file's git log |
| hive `app/resources.json` | `resources` (the competences each needs, a keeper), `consumables`, `competences`, `onboarding` paths, `leaving` dates |
| hive `app/bookings/{YYYY-MM}/{handle}.jsonl`, `app/consumables/{handle}.jsonl`, `app/competence/{handle}.jsonl`, `app/onboarding/{handle}.jsonl` | each person's own append-only lines (`merge=union`): bookings and their cancellations, use and restock, the sign-offs they gave, their own onboarding progress |
| `~/.neuroflow/private/participants/{project}.json` | code → identity, `local` tier, outside every repository |

- **The ethics gate** (`/ethics` → The gate) closes starting a run and scheduling, consenting or completing a code;
  a withdrawal, an exclusion and a no-show are always recorded. A consent beyond `participant_cap` is refused
  (finding `cap`).
- **The identity key** never lands in a tracked path: the write is refused when the file would sit inside a git work
  tree that does not ignore it (`identity-tracked`). It never shows on a shared screen or in the overview, and a
  prompt to a model carries it only through `for_model`, which adds it only under `ai_processing: identifiable` set by
  a person. A label or note that looks like an email address or a phone number is refused (`contact-details`).
- **Bookings:** a known overlap on one resource is refused (`double-booking`); overlaps that arrive through a merge
  show as a conflict on both bookings, and only the person who booked cancels their own (`not-yours`). A resource that
  needs a competence books only for a person with a sign-off (`competence`); nobody signs themselves off (`self`). A
  participant slot writes the booking (naming the project, never the code) and a `scheduled` roster event with the
  slot.
- **Sync:** project writes stay in the working tree (`local`); hive writes wait for the confirmed push (`pending`):
  none of them is a live-sync category.

| Route | What |
|---|---|
| `GET /api/lab` | `{handle, screen, hives, project: {name, gate, cap: {cap, counted, left, history}, templates, roster, runs} \| null}` |
| `GET /api/lab/template?slug=`, `POST /api/lab/template` `{slug, text}` | one template, parsed, with its text; save one |
| `GET /api/lab/run?id=`, `POST /api/lab/run/start` `{template, code}`, `POST /api/lab/run/log` `{id, kind, step?, text?, action?, outcome?}` | a run's state; start one; log one entry |
| `POST /api/lab/roster` `{code, status, group?, note?, start?, end?}` | one roster event |
| `GET /api/lab/identity`, `POST /api/lab/identity` `{code, label}` | this machine's identity key (`label: null` removes one) |
| `GET /api/lab/hive?level=&from=&to=` | resources, bookings, conflicts, consumables, competences, people, the sign-off matrix, onboarding, departures |
| `POST /api/lab/book` `{level, resource, start, end, purpose?, code?}`, `/book/cancel` `{level, id}`, `/consumable` `{level, item, delta, note?}`, `/competence` `{level, who, competence, granted}`, `/onboarding` `{level, path, step, done}`, `/resources` `{level, resources?, consumables?, competences?, onboarding?, leaving?}` | the hive writes |

## Knowledge and research (A7)

`app_area_knowledge.py` (an area, `app_areas.py`) adds the knowledge routes. Every read goes through neuroflow's own
scripts — `nf_check.py`'s frontmatter reader, `freeze.py verify`, `ledger.py`'s tables and totals, `cite_check.py`'s
cache and verdicts (offline), `nf_provenance.py`'s hashes, `glia.py`'s status, ledgers and commands; the core routes
keep `/api/wiki`, `/api/wiki/page`, `/api/search` and `/api/glia`.

| Route | What |
|---|---|
| `GET /api/wiki/review?level=` | the last `consolidate` mark, what came after it, whether a consolidation is due (the `user.yaml` thresholds), and the cards in `wiki/.pending/` (project level); a hive answers `consolidates: false` |
| `POST /api/wiki/review` `{file, action: "skip"}` | marks a pending card `skipped`; accepting is `/neuroflow:wiki --add --from-pending <card>` in Claude Code, through the bridge |
| `GET /api/knowledge/decisions?phase=` | every reasoning line with `who`: `person`, `model-approved` or `model` (from `drafted_by`, `approved_by`), and the counts |
| `GET /api/knowledge/paper` | the skeleton (synced, open Results slots, frozen), the ledger's latest row per key, `gaps.md`, citation cards, attribution, and the X-ray (never on a shared screen) |
| `GET /api/knowledge/figures` | each figure a run record lists: `match`, `changed`, `missing` or `not-hashed`, with its `figure-notes.md` rows |
| `GET /api/knowledge/integrity` | ethics (`effective`, `ai_effective`: a `set_by: model` value counts as not set), `freeze.py verify`, deviations, raw-data folders |
| `GET /api/knowledge/finance` | `ledger.py` totals and the budget comparison; 403 on a shared screen, never in the warm cache |
| `GET /api/knowledge/release` | the readiness checks, each with its test and date and no overall score, and the DOI register |
| `GET`, `POST /api/knowledge/optins` `{id, on, confirm?}` | the opt-ins (`knowledge_optins` in `flowie/app/settings.json`), all off by default; switching on one that reaches a network needs `confirm: true` |
| `POST /api/knowledge/citations/check` `{confirm: true}` | retraction alerts, run now: `cite_check.py` online through the runner, only with the opt-in on; a `project` event when done |
| `GET /api/glia/day` | the last 24 hours of runs (`runs.jsonl`), the next 24 hours of schedule slots, and the day's usage |
| `GET /api/glia/rule?id=` | one rule as `rules.json` holds it, its sha256, and whether this machine approved it |
| `POST /api/glia/action` `{action, rule?, machine?, retry_failed?, confirm?}` | `pause`, `resume`, `approve` or `stop` through `glia.py`; `approve` needs `confirm: true` after the person read the rule |

A shared screen never gets the review queue, the X-ray, finance, the opt-ins or any write. The views are `/wiki`,
`/search`, `/glia`, `/decisions`, `/paper`, `/figures`, `/integrity`, `/finance` and `/release`. The wiki graph and the
24-hour glia dial are rings of the ring language, drawn from its geometry (`web/src/views/knowledge/rings.tsx`): the
graph puts each page on the ring, grouped by folder, its links as chords through the centre; the dial puts now at the
top like the current phase, the last day's runs counter-clockwise and the next day's schedule on an inner ring.

## Meetings and presence (area A4)

`scripts/app_area_meetings.py` adds the meetings view; every write goes through `tasks.py`, `meeting_close.py`,
`meeting_series.py` or the sync engine, and the prose of `/meeting` (`neuroflow:phase-meeting`) stays the source of truth.

| Route | What |
|---|---|
| `GET /api/meetings/all` | every meeting this window may see, each with `state` (`now`, `next`, `upcoming`, `not-closed`, `closed`, `undated`, `cancelled`, `past`), `start` (local wall time), `minutes`, `starts_in`; and the dates of every series (`meeting_series.py occurrences`, 14 days back and 60 ahead) as rows with `file: null`, `series`, `occurrence` (the date), `cancelled`, `reason`. A date with a meeting file is that file's row, which carries `series` and `occurrence`. `series` lists every series (slug, name, schedule, duration, room, programme); a shared screen never gets a flowie one |
| `POST /api/meetings/occurrence` `{level, series, date, action, reason?, location?, time?}` | one date of a series: `open` writes its meeting file from the template once (`created`, `file`), `cancel` (with a reason), `restore`, `set` (another room or time for that date, and the file's frontmatter when it exists). Every file goes through the sync rules: a hive's waits for a confirmed push, or leaves at once under everything-live. A cancelled date refuses `open` (409); a shared screen may only `open` |
| `POST /api/meetings/series` `{level, slug?, name, weekday, time, interval, duration, location, agenda_template, starts?, until?}` | a series added to `meetings/config.json` or one updated (`meeting_series.py define`): only the keys it names change |
| `GET /api/meetings/detail?level=&file=` | the agenda as stops (`u{line}` updates, `t{line}` tensions, `a{line}` open action items) read with `meeting_close.py`'s parsers, each named task with its column now; this meeting's tensions from the level's one list (`meeting_tensions.py for_meeting`: stops `t-xxxxxxxx`, `entry: true`, in the agenda's Tensions round or a round of their own when the agenda has none), the level's `parked` tensions, `people` (the hive's `members.md`: handle and name, for the owner select); notes, decisions |
| `GET /api/meetings/live?level=&file=` | a hive meeting's live events, merged: who is in it (`here`), the `presenter` and their `position`, notes, actions (with the task made from each), decisions, an older app's live tensions, `made` (every task made from an item: a tension can end in several), `outcomes` (per tension: its tasks, and the decisions and actions said about it, `of`), `settled` (per tension: the outcome settled live), `made_by` (per task: the event that recorded it and its maker, who may take it back), `undone` (how many lines were taken back; a taken-back line and its task record are left out of everything else), `task_info` (each made task as its board has it now: level, title, owner, column, or `missing`), and the live-sync consent |
| `POST /api/meetings/live` `{level, file, kind, text?, of?, item?, on?, outcome?}` | one event (`join`, `leave`, `note`, `action`, `decision`, `goto`, `present`, `start`, `end`, `outcome`, `undo`; by voice: `digest`, `recording`, `consent` with `text: yes|no` and an optional `who`, `heard` with `who` and `how: voice-profile|introduced|addressed`) in the person's own `app/live/{meeting}/{handle}.jsonl`, through the sync engine (category `live`). `outcome` settles the tension `of` (`decision` with its `text`, `tasks`, `info`, `open`): the newest one counts, and the close confirms it (#297). `undo` takes back one of the person's own lines (`of`: its event id; 403 for another's, 409 twice); a task the line made moves to the hive's `archive` through `tasks.py move`, never deleted (`archived`). `of`: the tension (or agenda stop) an action or decision was said about. An `action` with an owner (`→ @handle`) becomes that person's task at once, in the hive's inbox (`task`, or `task_error`); a `tension` is a line of the level's list, as `POST /api/meetings/tension` |
| `POST /api/meetings/tension` `{level, file?, text?, series?, draft?, action?, id?}` | the level's one list of tensions, through `meeting_tensions.py` (`neuroflow:phase-meeting` → Tensions: one list): `add` (default) for the meeting `file`, a `series`, or parked (`draft: true`); `park` and `bring` (to `file`) a tension by its `id`. A shared screen may only add |
| `POST /api/meetings/task` `{level, file, item?, task_level, title, owner?, due?, column?, meeting_item?, meeting_note?}` | a task from a meeting item, through `tasks.py add`, with `source: {level}:meetings/{file}` so the close finds it. A hive meeting's task goes to that hive's inbox whatever `task_level` and `column` say; elsewhere to `ready` when it has an owner, else `inbox`. A new hive task waits for the push |
| `POST /api/meetings/close` `{level, file, write?, done?, back?, decisions?, project?, tensions?}` | a dry run by default, with `tensions`: every tension of this meeting with the tasks and decisions it came to, and their `task_info`. `tensions: [{id, outcome, text?}]` gives each an outcome (`decision` with its words unless one was said live, `tasks`, `info`, `open`); a tension the request leaves out keeps the outcome settled live, each tension carries it as `settled`. An older app's live `t:` line joins the level's `tensions.md` at the write, as its author's, and is ticked or carried like the others (#298). With `write: true`: the live events go into the file, `meeting_close.py` writes the action items as tasks and stamps `closed:`, each tension's outcome is ticked in the level's list (`open` carries it to the series' next meeting), `tasks.py` moves the reported tasks the person picked (`done`, `back` to active), and with `decisions: true` the decisions become new lines of the project's `reasoning/general.jsonl`. It never pushes: `push` lists the levels whose files wait for `POST /api/push` with `confirm: true` |
| `GET /api/presence` | per hive, the newest `refs/presence/{handle}` the sync engine fetched (a GET never fetches): `online`, `away` or `offline`; the consents and whether the person opted in |

- **Live meetings are hive meetings.** Each person writes only their own file; the app merges everyone's. Under the
  live-sync consent the events leave on their own; without it they wait in the pending list like any other hive change.
- **The close is one push.** Tasks written during the meeting, the meeting file and the moves wait together; the push
  dialog lists exactly those files and pushes only on the person's yes (EGRESS-CONFIRM).
- **The agenda by rounds, readable in the room.**
  - The meeting view lists every agenda round as its own numbered section (with its minutes), and the items under
    it: each person's updates, the tensions (one of `tensions.md` under the first Tensions round), the open action
    items last.
  - **Room view** (`b`) sets the list in large type, to read at a distance; the choice is kept per machine.
  - Each tension has its outcome at hand (Decision…, Information only, Stays open, and Settled by its tasks once
    it has tasks), and every line, settled outcome or task you made has **Take back**.
- **Projector and curtain.** The projector is one presentation of the whole meeting for the team: every agenda round
  (`GET /api/meetings/detail` → `rounds`: each top heading under `## Agenda`, numbered or not, with everything under
  it — bullets, bold lines, text, tables) is a slide, Updates a title slide and then one slide per person (a `**@handle**`
  or `**Name**` line opens a person's updates; the name comes from the hive's `members.md`), Tensions one slide per
  tension, what does not fit continues on the next slide, and the open action items come last. The agenda ring shows the
  rounds with the minutes their headings state (`### Check-in (5 min)`); rounds without share the rest. Its Claude
  button (`i`) takes `a:`, `d:` and `t:` lines as live events (the same writes as `/meeting --live`) or asks Claude about
  the slide. Follow-me moves everyone who opted in (`f`) with the presenter's `goto` events (a stop or a slide id). The privacy curtain (`p`) hides the person's own items (a flowie task named in a
  team meeting) and starts closed; on a shared screen (`--screen`) the server never sends them.
- **Presence** is opt-in (`app_presence: on`), one commit replaced each time, never history or statistics. The tab
  title counts down a meeting that starts within ten minutes.
- **Live updates.** The projector and the meeting view reread on every `meeting` event: the watcher sees `meetings/`
  and `app/live/` change after a pull. While a hive's meeting runs (ten minutes before its start to half an hour after
  its end, a series' date included), the sync engine checks that hive every 2 s instead of 5 (`App.meeting_pace`,
  `app_sync.MEETING_EVERY`), so a line someone pushes reaches the projector within seconds.
- **Import from a meeting-notes connector** (Claude Meetings) stays in the prose (`/meeting --notes`): the app has no
  connector of its own.

## Live: notes by voice (area `audio`)

`scripts/app_area_audio.py` adds the Live view (`g v`, never on a shared screen): the browser records the microphone
(`getUserMedia`, echo cancellation on, gain control and noise suppression off) and a call's or a tab's sound
(`getDisplayMedia`), each through an AudioWorklet (a same-origin file: the CSP allows no `blob:` script) into its own
chunker — the same one as `meeting_audio.py`'s: a chunk ends at the first 0.3 s pause after 1.5 s, or at 20 s, a pause
being a frame within 8 dB of the room's noise floor — brought to 16 kHz and POSTed as a WAV. The server keeps every
chunk on this machine through `meeting_audio.py` (`neuroflow:phase-meeting` → Audio) and a background transcriber
turns it into text at once with the local engine `check` found (warmed when a session starts); each transcribed chunk
raises an `audio` event, and the view shows the line. Nothing leaves the machine; `/neuroflow:notes --record {session}`
turns a recording into notes.

| Route | What |
|---|---|
| `GET /api/audio/check` | `meeting_audio.py check`: ready, the engine, what is missing with its command and size, the capture backends, advice. Never a download |
| `POST /api/audio/session` `{kind: notes\|lecture\|meeting, title?, level?, meeting?}` | a new session (`id`); the engine starts loading. A `meeting` names a hive meeting (`level`, `meeting`: its file; 400 without, 404 for no such file): its recording gets the extractor and the speaker labels |
| `POST /api/audio/chunk` `{session, source: mic\|device, start, wav}` | one chunk, `wav` the base64 of a 16 kHz mono 16-bit WAV of at most 20 s (413 beyond); 404 an unknown session, 409 a closed one |
| `POST /api/audio/capture` `{session, source: mic, on}` | this machine records its own microphone into the session (`meeting_audio.py record` in a thread of the server; each chunk wakes the transcriber, and a device that stalls never shifts the times after it): the meeting's default (`capture: machine`), so a hidden or busy window loses nothing. `on: false` stops it; `POST /api/audio/stop` stops it too, after its last words. 409 `no-capture` when it cannot record here (no input device, no recorder): the window records in the browser instead and says why. 400 for a `source` other than `mic`: a call's sound comes from the browser |
| `GET /api/audio/session?id=` | the session, its chunk count, `behind` (chunks waiting), `busy`, the engine's last `error`, `stopping`, its last 500 lines, and `capture` (`{source, running, level, lost}`) while this machine records it |
| `POST /api/audio/stop` `{session}` | the session closes once its last chunk is transcribed (an `audio` event with `closed`) |
| `POST /api/audio/consent` `{session, how: tap\|voice\|recording-start, answer: yes\|no, who?}` | one person's own answer, kept in `session.json`; a `tap` is always the person at this window, whatever `who` says |
| `GET /api/audio/live?id=` | a meeting recording's extractor state (`meeting_live.py state`): the digest, the proposals with their status (a `request` said to neuroflow, `missing: text` while its words are not said yet, `final` from the final pass, `filled` when a later line completed it), the points, the last question addressed to neuroflow, the participants named, every `voices` row (label, name, handle, how, lines, sample), the voices to `ask` about, the final pass's `final` (`{at, proposals, minutes, lines, errors}`: when it ran, how many it added, the minutes per agenda stop, the lines it read and a part it could not read); the extractor's `busy`, `finalizing`, `recording` and last `error`; and this machine's voice `settings` |
| `POST /api/audio/proposal` `{session, id, action: accept\|dismiss, text?, owner?, who?, due?}` | a person's answer on a proposal. An `update` needs whose it is — `owner` (a roster handle) or `who` (a guest's name), from the body or the proposal — else 400 `missing-owner`, and the close writes it under that person's block in the Updates; a `decision` with `series: skip-next` also cancels the series' next date (`skipped: {date}` in the answer). `accept` writes it as the live line it stands for, through `POST /api/meetings/live` (a task as an `action` with `→ @owner due:`, which makes the task at once; a decision; a tension's `outcome`; a new tension; the next item as `goto`; a spoken consent as `consent` with `who`), so `undo` works for it; 409 when it was answered already; 400 `missing-text` for a request whose words were never said and none given |
| `POST /api/audio/people` `{session, kind: voice\|not\|skip\|line, label?, name?, handle?, chunk?, start?, speaker?}` | who is who, in the person's own word, which beats the model's (`meeting_live.py name` / `line`): `voice` names a voice (every line of it, before and after), `not` refuses a suggested name for good, `skip` stops asking about a voice, `line` gives one line to another speaker. Answers the `voices`; an `audio` event with `people` follows |
| `POST /api/audio/final` `{session, force?}` | the final pass over a recording's whole transcript (again, with `force`): `{started}`, then `audio` events with `finalizing` and `final` |
| `GET /api/voice/settings` | this machine's voice settings (`meeting_live.py settings`, the file `/neuroflow:live` uses too): `speak` on\|off, `wake` name\|context, `final` on\|off, `follow` on\|off, `capture` machine\|browser, `lang` (agenda, said or a language tag), `model`, `final_model`, `reader`, with the `choices` |
| `POST /api/voice/settings` `{speak?, wake?, final?, follow?, capture?, lang?, model?, final_model?, reader?}` | changes some of them (`null` takes one back to its default); a `voice` event follows, so every window and a running listener take it |
| `GET /api/voice/profiles` | per team this window shows: whether the person's own voice-profile consent is in that hive (`on`) and whether a profile is kept on this machine (`profile`) |
| `POST /api/voice/profile` `{level, on}` | the person's own yes or no to a voice profile in one team: their consent file in that hive, written or withdrawn for the person at this window only (`meeting_voices.py`), recorded like any change to the hive; a no deletes this machine's profile at once. 409 without a flowie handle; 404 a withdrawal with no consent to withdraw |
| `POST /api/audio/command` `{wav \| text, mode: wake\|command\|confirm\|context, asked?}` or `{warm: true, lang?}` | one spoken command: the clip is transcribed in memory and dropped (nothing is written), then read by the app's command reader (`meeting_live.py`'s `CommandReader`, a small model, no tools, each command in a process of its own booted while the one before answered, so no earlier command sways it) against the meetings that can be started, the series' dates of the next two weeks, the levels and whether a project is open. In `wake` mode a clip without a name that sounds like "neuroflow" answers at once with no model call; `candidate` with `addressed: false` is a mere mention. Answers the reading (`intent`, `meeting` / `series` / `new`, `text`, `answer`, `say`, `consent`, `lang`) and what was `said`; a meeting the model names that is not listed is refused. `warm` starts the reader's process and loads the speech engine |
| `POST /api/audio/answer` `{text, lang?, session?}` | a question asked aloud, answered by one warm answering session per app and project folder (`meeting_live.py`'s `Answerer`: a small model with Read, Glob and Grep only, in the project, the flowie and this window's hives; it writes nothing). With `session` (the recording it was asked in) the meeting's last lines, its participants and who records go with it. `{answer, say, ms, thread}`: `answer` for the screen, `say` its first sentences without markdown (`meeting_audio.speakable`); the question and answer are kept as a flowie thread (`via: voice`). `warm` on `/api/audio/command` starts this session too. 409 `model` when the model failed |
| `POST /api/audio/say` `{key? \| text?, lang?}` | a sentence in a local voice: a prepared phrase (`key`, from the bank: at once) or any sentence (`text`, rendered now) by the installed Piper voice for the language; `{wav: base64, voice, from}`. 404 `no-voice` when none speaks that language: the browser's own local voice speaks it then |
| `POST /api/meetings/new` `{level, title, date?, time?}` | a one-off meeting with an empty agenda (`meeting_series.py new`); one of that name there already is opened, never overwritten |

**neuroflow live's ring.** `views/live/Orb.tsx` puts a small ring above *Ask Claude* in every private window; a press
or `m` opens the large ring over the view and listens for one command (`views/live/voice.ts`). Live repeats the
reading's `say` sentence out loud (sentence by sentence: the first plays while the next is made; only shown with
`speak: off`) and waits for a yes (said: a `confirm` clip; or tapped: Yes / No, `y` / `n`), then
the room's consent for a recording, and acts through the routes the app already has: a meeting opened (or written)
and recorded, notes started, `next` and take-back sent to the meeting view, the recording ended. A question goes to
`POST /api/audio/answer` and its `say` is spoken while the whole answer is shown; work in a project goes to the live
session (`POST /api/ai/session`), where the mod runs it at once (commands/app.md → The bridge). A command ends when
the speaker has stopped (`lib/audio.ts` `UTTERANCE`: a 1.4 s pause, not the meeting chunks' 0.3 s); the name alone
and a pause opens the ring and listens for the rest. While an answer is spoken the microphone listens for the name in
short pieces (wake mode, no model call without a candidate); the name said, the ring pressed or `Esc` stops the voice
at once, and what came with the name is the next command — words that are mostly the voice's own sentence are its
echo and ignored. In a meeting this window records, a question the extractor marks as put to neuroflow is answered
out loud once (`POST /api/audio/answer` with the recording's `session`). The transcript column joins one voice's
pieces into turns (`turns`, as `meeting_audio.py` does for the transcript files). The wake phrase is a per-machine
switch kept by the browser (`nf.live.wake`), off by default, paused while the person types, while the window is
hidden and while it records a meeting (whose extractor reads every line); mentions that were not commands are
counted. With the machine's `wake: context` no name is needed: the reader judges whether what was said was meant for
neuroflow. The readers, the answering session and the voice start when the wake loop starts and when the pointer
comes near the ring (`warm`, at most once a minute), so the first command is as quick as the next.
The audio is played through Web Audio (`decodeAudioData`), so the CSP needs no `blob:` or `data:` media.

**A meeting by voice.** The meeting's Voice panel records the room through the same chunker; for a `meeting` session
the server runs `meeting_live.py`'s extractor in a background thread (one persistent `claude -p` session per
recording, a small model, no tools, started as the recording starts and replaced by a standby one before it grows
slow) after each transcribed chunk — at once for a line that names neuroflow — and `meeting_voices.py` labels who spoke
when the speaker model is installed — a person's handle where their own consented voice profile matches, else `S1`,
`S2`. The model names a voice from the talk, checked against the lines it cites (a self-introduction is `introduced`,
a name answered to only `answered`, shown with `?`); the person's own word (`POST /api/audio/people`) beats both. The
panel (`views/meetings/Voice.tsx`) keeps every pending proposal, oldest first, until it is answered; asks *Who is
Voice 2?* for a voice heard often that nobody named; lets the person press a speaker's name to rename the voice or
give one line to someone else; moves the meeting's current item when the talk moves (`follow`); and, when the
recording stops, shows the final pass (a stronger model over the whole transcript, `final_model`) and what it found.
Each tick's digest bullets become `digest` live events of the person recording, and a person named by their profile
or by a name said in the room becomes a `heard` event: both sync through the hive like every live line (`app_live`).
`recording` (on/off) shows REC on every screen of the meeting; `consent` is each person's own yes or no (a tap in
their own app, or a spoken answer the recording window heard, with `who`). The close writes the transcript per person
(`meetings/transcripts/{meeting}/`, after `pii_scan.py`; `transcripts` in its answer) and grows the voice profiles of
the people who consented (`learned`). The audio and the proposals nobody answered stay on the recording machine.
`POST /api/meetings/close` also answers the proposals still `waiting` on this machine's recordings of that meeting,
whether a final pass is `finalizing`, and whether this machine `recorded` the meeting (the close then offers the person
their own voice profile when it is off); the close dialog writes or drops each in place. Settings → Voice
(`views/live/VoiceSettings.tsx`) switches this machine's voice settings and, per team, the person's own voice profile
— its consent text shown first, written only on their own press.

A shared screen may read a session but gets 403 on every write.

## Team (area A6)

`scripts/app_area_team.py` and `web/src/views/team/`: the lounge (`/lounge`), the Team view (`/team`) and
notifications (the header's "Enable notifications", a section in Settings, and the Notifications page's *In this
window* and *Settings* sections below what waits for the person).

| Route | What |
|---|---|
| `GET /api/lounge?level=hive:{key}` | the hive's rooms (`general` first, then by last message) and the handles to offer after `@` |
| `GET /api/lounge/{room}?level=&months=` | a room's messages of its last `months` months (default 2), oldest first, at most 500; each message's author is its file's owner |
| `POST /api/lounge/{room}` `{level, text, reply_to?}` | one line in the person's own `app/lounge/{room}/{YYYY-MM}/{handle}.jsonl`, through the sync engine's `append` (live-sync category `chat`); the answer carries `sync` and the line arrives as a `chat` event at once |
| `GET /api/team/feed?days=` | `git log` of the context's hives and project and the person's other projects on this machine (never the flowie, never a path): task moves, health, milestones and commits; chat and the app's bookkeeping left out |
| `GET /api/team/pulse?days=` | the whole team's changes per day (count and a level 0-4) — never per person |
| `GET /api/team/review?days=7` | the week: tasks done, milestones reached, health updates, meetings held, and the next seven days; team totals only |
| `GET /api/team/health?level=`, `POST /api/team/health` `{level, project, status, text}` | health updates in `app/health/{project}.jsonl` (`on-track`, `at-risk`, `blocked`, `done`) |
| `POST /api/team/milestone` `{level, project, name, due?, state, type, id?}` | a named milestone in the same file; a new line with the same `id` changes its state; `reached` is celebrated, type `paper` is a paper submitted |
| `GET /api/views`, `POST /api/views` `{level, name, path}`, `POST /api/views/delete` `{level, slug}` | saved views, `app/views/{slug}.json` in the flowie or a hive |
| `GET /api/team/invite?level=` | the invite: a text to copy, naming the hive's repository; no link service, no token |

- **What leaves:** chat follows the live-sync consent (without it, a message waits for the push like any hive
  change, and the lounge says so); a health update, a milestone and a team view always wait for the person's
  confirmed push; the flowie's views sync privately.
- **Celebrations** are a small ring whose nineteen dots light up one after another (all lit at once with reduced
  motion), for a milestone reached or a paper submitted in the last seven days; each browser remembers what it
  celebrated. The **lab pulse** is one dot per day around the ring, its size the team's activity that day.
- **Notifications:** "Enable notifications" asks the browser's permission from the click (`Notification.requestPermission()`);
  the person's choice and a switch per kind (assigned to you, mention, meeting starts in 10 min, glia failure,
  conflict needs you, chat; chat starts off) are kept in `flowie/app/settings.json` under `notifications`. Notices
  come from the event stream while a window is open, in a background tab too, and from a once-a-minute meeting check;
  a desktop notification pops up only while the app is in the background, and the Notifications page keeps every
  notice of the window. A refused permission shows how to allow it in the browser; "Send a test notification"
  proves it works. A shared screen shows no notices and has no message box.

## The AI area (A5)

`scripts/app_area_ai.py` is an area module (`app_areas.py`): its routes live under `/api/ai/`, and it is also the
script the live session runs (`agent-start`, `agent-done`, `reply`; `--help` lists them).

- **Threads:** `GET /api/ai/threads`, `GET /api/ai/thread?id=`. One file per thread in the flowie's `app/threads/`,
  kept by the server's `POST /api/ai/request` (a background `claude -p` run, read-only tools, the answer streamed on
  `/api/jobs/{id}/stream`; a thread's next request resumes its Claude session) and by `POST /api/ai/session`, which
  asks the live session instead: it appends `/neuroflow:app --ask {thread}` to the bridge, and the session's answer
  comes back through `reply`. `POST /api/claude/ask` (answer only) stays for older windows.
- **The Claude panel:** the app's *Ask Claude* button (`a`) opens one field and one *Send* (`ctrl+enter`); there is no
  choice between asking and giving a task. The request carries what the person is looking at (the view, the open
  task, a meeting's file) as its `context`, and Claude decides what it needs (**One request** below). *Send to Claude
  Code* puts the same request in the live session (`POST /api/ai/session`); *Send to glia {name}* puts it in a glia's
  inbox; for a flowie or hive task, *Mark done* and *Archive* are the board's own `POST /api/tasks/move`, no run.
- **Claude on any object:** every object element carries `data-ask`, the JSON `{kind, id, level?, project?, title}`
  with `kind` one of `task`, `stop`, `page`, `figure`, `run`, `decision`, `person`, `item`, `finding` (`project` is a
  local project's card id, never a path). Its hover or focus *Claude* button, or `a` on the focused object, opens the
  Claude panel about it, and the request sends it as `context.object`. Every route that takes it checks it
  (`ask_object`: a known kind, an id of at most 200 characters, a one-line title of at most 300, no file path
  anywhere; 400 otherwise) and the background run's prompt names it.
- **One request:** `POST /api/ai/request {prompt, context?, thread?}` starts a read-only run (`start_job`: Read, Glob
  and Grep, no worktree, at most 12 turns) whose prompt names the boards of this window (`project`, `flowie`,
  `hive:{folder}`), each hive's roster from `members.md`, the task file and columns of a flowie or hive task it is
  about, and the meeting of an agenda item. Claude answers in the person's language and, only when the request asks
  for a change, ends with `## Actions`, one line each, at most 10 (`parse_actions`; anything else is dropped):
  `add [level] <title> [@owner] [due:YYYY-MM-DD]` (a new task in the board's `inbox`), `give <title>` (real work in
  the project for Claude, at most 2), and for a flowie or hive task it is about `move <column>`, `archive`,
  `set <field>=<value>`, `unset <field>`, `note <line>`. The app applies them in order (`apply_actions`), each through
  the board's own write path (`app_server.task_write`: `tasks.py`, the commit, the sync and its push rules) or the
  give path (`give`: a project task as itself, anything else as a new project task with the request in its notes, to
  the live session or the background queue). An owner must be a handle or a unique name on the hive's roster;
  `@agent` is never an `add`. Each line answers *done* (where) or *not done* (why), and the thread keeps the answer
  (the `## Actions` section shown as *Done in the app*).
- **Requests from a hive meeting:** a request about an agenda item of a hive meeting (`kind: stop`, `level:
  hive:{folder}`, `context.meeting` the file) puts a task it asks for in that hive's `inbox`, never on a project or a
  flowie board (any other level is *not done*); the owner comes from the roster, and the task gets `source:
  hive:meetings/{file}` while the meeting's `linked_tasks` gets the task (`task_from_item`, then `link_task` of
  `app_area_meetings.py`). A `give` from a meeting is project work for Claude, not a meeting task.
- **Board runs:** `POST /api/ai/give` with a task on the flowie or a hive board as its `object` (the older path; the
  panel now sends one request) changes that task on its own board. A short
  read-only run (`start_job`: Read, Glob and Grep, no worktree, no project task, no queue item) gets the task's file,
  the board's columns and the request, and ends with `## Summary` and `## Board actions`, one line each: `move
  <column>`, `archive`, `set <field>=<value>`, `unset <field>`, `note <line>`, `add <title>` (a new task on the same
  board). `parse_board_actions` keeps only those (at most 10; never the `agent` block), and `apply_board_actions`
  applies them to that one task, on that board only, through the board's own write path (`app_server.task_write`:
  `tasks.py`, the commit, the sync and its push rules, so a hive change waits for the person's push as any other).
  The request and the answer, with each action done or not done and why, are kept as a thread.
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
  staged moves and every other local change stay as they were, and a conflict changes nothing. A run that changed no
  file leaves nothing behind: its worktree and branch go as soon as it ends (`cleaned` on the queue item), and Accept
  then only moves the task to `done` (`merged_into: null`).
- **Outcomes** (commands/tasks.md → **The agent as an assignee**, Outcomes): the prompt asks for `## Outcome`
  (`review`, `meeting`, `followup`, `blocked`, `question`) and its sections; `parse_report` reads
  `{kind, summary, questions, followups, meeting?, reason?}` (anything malformed reads as `review`), and
  `apply_outcome` writes it through `tasks.py` — `meeting_item` and `meeting_note`; draft follow-up tasks in `inbox`;
  a blocked task kept `active` with its reason (queue state `blocked`: `changes` runs it again with the person's words,
  `retry` as it is, `reject` and `cancel` as before); a question as a line `kind: question` of the machine-local
  `~/.neuroflow/app/inbox.jsonl`, which `GET /api/inbox` merges with the flowie's. `agent-done` takes the same
  outcome as flags. Nothing of it is committed on the person's branch or pushed.
- **Projects across the machine:** the queue already holds every project's tasks; a call names another project with
  `project`, a card id that `~/.neuroflow/local-projects.json` registers — resolved only to that folder (404
  `unknown-project` otherwise) — on `assign`, the actions, `diff` and `log` (`?project=`). `GET /api/ai/agent?all=1`
  lists every project's items, each with `key`, `project` and `project_name`; `?project=` one project, with
  `live_session`. No answer carries a folder path.
- **Live sessions:** the mod writes `~/.neuroflow/app/sessions/{session}.json` `{session, cwd, at, version}` on every
  look at the bridge and `app.py session-end` removes it when the session ends (commands/app.md → The bridge). The
  server reads the folder of `cwd` up to its project; a heartbeat older than 30 s does not count.
- **Give:** `POST /api/ai/give` is the one way the app's *Give to Claude* sends a task (the board's `Shift+A`, the card
  menu, the task drawer) and the path a request's `give` lines take: it says where the task went, and the dialog and
  the menu say it before sending. A task the agent has open answers 409 `queued`, as `assign` does.
- **The daily budget:** `POST /api/ai/agent/settings {parallel?, agent_budget_usd_day?}` keeps both in the
  machine-local queue file (`null` or `0`: no budget). While the runs of the local day (runs.jsonl) cost the budget or
  more, the pump starts nothing in the background (`held: budget` in the answers) and a run gets `--max-budget-usd`
  at most what is left of the day. Session tasks are the person's own and are not held.
- **The command centre:** the Claude view (`/ai`) reads `GET /api/ai/centre`: *Needs you* (review, a question,
  blocked), *Running* (the last steps, turns and cost against the run's limits), *Queue* and *Done today*, each item
  with its project's badge (and its machine's, for an item of another machine), the live sessions, the day's spending and the
  controls for `parallel` and the budget. A row of another project acts with its `project`.
- **Never:** a run on the person's branch, a push, a commit by the model, a write by the model to the flowie or a
  hive (a request's or a board run's actions are the app's writes, checked line by line), an agent run that starts on its own
  from a task that arrived by pull. Every AI route answers 403 on a shared screen, and every
  GET only reads.
