---
name: app
description: The neuroflow app — a local cockpit in your browser beside Claude Code, for the project you are in, its team hive and your flowie. Boards, meetings, wiki, search, glia and sync at a glance; moves and edits go through the same scripts as the commands. Starts in under a second, runs on 127.0.0.1 only, and stops on its own. --status, --stop, --remote (over an SSH tunnel), --screen (a shared screen that never shows your flowie), --offline (pull and send nothing: try it with real data).
phase: utility
reads:
  - .neuroflow/project_config.md
  - .neuroflow/flow.md
  - ~/.neuroflow/user.yaml
  - ~/.neuroflow/app/state.json
writes:
  - ~/.neuroflow/app/                       # token, state.json, contexts.json, cache/, requests.jsonl, sessions/, ai/, inbox.jsonl, machines.json, server.log (machine-local)
  - ~/.neuroflow/glias/                     # a viewer clone of each glia's repository (machine-local); a task is one inbox/{id}.md pushed there
  - .neuroflow/tasks/                       # only what you change in the app, through tasks.py
  - ~/.neuroflow/flowie/tasks/
  - ~/.neuroflow/flowie/app/                # settings.json, threads/
  - ~/.neuroflow/hives/{org-repo}/tasks/
  - ~/.neuroflow/hives/{org-repo}/app/      # lounge/, live/ — your own files only
  - .neuroflow/sessions/YYYY-MM-DD.md
lifecycle: light
argument-hint: "[--status | --stop | --remote | --screen | --offline | --ask {thread}]"
next:
  - tasks
  - meeting
---

# /app

The app is a local web page beside Claude Code, never instead of it: the app shows and moves things, Claude Code holds
the conversation and does the work. Read the `neuroflow:phase-app` skill for what the app shows, how it syncs and what
it never does; neuroflow-core → **Sharing tiers** → **Live sync** holds the one consent the app adds.

**With the neuroflow mod**, `/neuroflow:app`, `--status`, `--stop`, `--screen` and `--offline` are answered in code, without a
model turn: the mod runs the same `app.py` mode as below, from the session's working folder, and says the one line its
step names. `--remote` comes to you. The mod also brings the app's requests into this session (**The bridge**, below).

## Step 0 — no project needed

`/app` works in a project, outside one and before `/neuroflow`: outside a project it shows your flowie and every hive
you joined. In a project it shows the project's own hives (the one holding its card, and each hive its `hive_repo`
names); *Show all my hives* on Home or the board switches to every hive you joined, in the same window (`app_hives:
all` in `user.yaml`), and says why a project shows none. It writes only `~/.neuroflow/app/` on its own; everything else changes only when you change it in the app.
Skip the lifecycle's other steps — `/app` reads no phase and writes no session line unless one of its modes changed
something you asked for.

## Step 1 — the mode

In every mode, `app.py` means `python "${CLAUDE_PLUGIN_ROOT}/skills/phase-app/scripts/app.py"` (neuroflow-core →
**The plugin's own files**), run from the folder the person is in.

### `/app` — open it

**Run this one command and nothing else:**

```bash
python "${CLAUDE_PLUGIN_ROOT}/skills/phase-app/scripts/app.py" open --json
```

- **Exit 0:** the browser opens on the app for this folder. Say one line, with the `url` from the JSON as a link to
  click, because a browser may not open from every terminal: *"✔ app open (port {port}): {url}"* (*"(port {port},
  started)"* when `started` is true). The link holds the app's sign-in token for this machine: show it to the person
  here, never paste it anywhere else.
- **Exit 2:** *"✖ app did not open: {message} — /neuroflow:app --status says whether a server runs"*. When the message
  is `the server did not start`, it names `~/.neuroflow/app/server.log`: *"✖ app did not start: {message} — its last
  lines say why; the usual causes are Python older than 3.10 or a home folder that cannot be written"*, then show
  those last lines (the mod's one line only names the file). With no Python at all: *"✖ app: no Python found —
  install Python 3.10 or newer (python.org), then run /neuroflow:app again"*.

Nothing to install: the app is part of the plugin and needs only Python.

### `/app --status`

`app.py status --json`. Exit `0`: the port, the process, the neuroflow version and how many windows are open —
*"✔ app running on port {port} (process {pid}, neuroflow {version}, {clients} windows open)"*. Exit `1`: *"○ app not
running — /neuroflow:app starts it"*.

### `/app --stop`

`app.py stop --json`. Exit `0`: *"✔ app stopped"*. Exit `1`: *"○ app was not running"*. Exit `2`: the process did not
stop — *"✖ app did not stop: process {pid} is still running"*, and how to end it by hand (`taskkill /PID {pid} /F` on
Windows, `kill {pid}` elsewhere). The server also stops on its own 2 hours after the last window closed.

### `/app --remote` — the app of a lab server, in your browser

The server only ever listens on `127.0.0.1`. To use the app of another machine (a lab server where the data and the
project live), tunnel its port over SSH; nothing else is exposed:

1. On the lab server, in the project folder: `python <neuroflow plugin folder>/skills/phase-app/scripts/app.py open --no-browser --json`.
   Note its `port` and `url`.
2. On your own computer: `ssh -N -L {port}:127.0.0.1:{port} {you}@{lab server}` — the same port on both ends, since
   the app answers only to `127.0.0.1:{port}` and `localhost:{port}`.
3. Open the `url` from step 1 in your own browser.

Give the person these three steps with the values filled in where you know them, and say that closing the `ssh`
command closes the tunnel.

### Other machines — Claude next to the data on a lab server

Home shows every machine listed in `machines:` of `~/.neuroflow/user.yaml` (neuroflow-core → **Personal layer**): its
projects with their git state, and Claude's work there; one that does not answer says why (*unreachable — VPN?*, the
ssh sign-in, no neuroflow there, another version). *Give to Claude* on a project that machine holds offers *on
{label}*: the task runs there, next to the data, under that machine's own consent and limits, and its result waits in
the command centre (`/ai`) with *on {label}*, where accept, changes, reject and take back act on it there. The app
reaches the machine only with `ssh -o BatchMode=yes -o ConnectTimeout=6 {alias}` and one fixed command
(`app.py machine probe|give|act`; the `neuroflow:phase-app` skill → **Machines**). When the person asks how to set
it up, give them these four steps:

1. **An ssh alias.** In `~/.ssh/config` on your computer, a `Host` entry for the server (its `HostName`, `User`, and
   the key it takes; a jump host if you need one), and that `ssh {alias}` signs in without asking for anything. Then
   list it in `~/.neuroflow/user.yaml`: `machines: [{label: lab-server, ssh: {alias}}]`.
2. **The server's yes.** On the server, `agent_remote: on` in its own `~/.neuroflow/user.yaml`. Without it the server
   only shows what it holds and takes no task.
3. **Claude Code there.** neuroflow installed in Claude Code on the server, and Claude Code signed in there once
   (`claude`, then sign in): the tasks run with that machine's own account and limits.
4. **The VPN on.** A server reachable only through the VPN shows as *unreachable — VPN?* until it is on.

`app.py machine probe --json` (exit 0) shows, on any machine, what the app sees of it; `give` and `act` exit 1 with
the finding when `agent_remote` is not on there.

### Your glias — always-on agents in the app

Home shows every glia listed in `glias:` of `~/.neuroflow/user.yaml` (`[{name, repo}]`, neuroflow-core → **glia**):
alive or last seen, its machine, what it does now, its inbox and the results that need the person, with *Send a
task*; with none, it names `/neuroflow:glia --new`. The command centre (`/ai`) shows each glia's running task, inbox
and results as *glia {name} on {machine}*: a question or a blocked task gets *Reply*, a result ready for review names
its branch `glia/{id}` in that project on that machine. *Give to Claude* and the Claude panel offer
*Send to glia {name}*; the glia view lists the glias before the project's rules; Settings shows `glias` read only.
The app talks to a glia only through git: a viewer clone in `~/.neuroflow/glias/{name}/`, fetched every 30 s while a
window is open, and a task is one `inbox/{id}.md` committed and pushed without a dialog (the glia's repository is the
person's own: the EGRESS-CONFIRM exception, as for the flowie). The `neuroflow:phase-app` skill → **Glias** has the
routes.

### `/app --screen` — a shared screen

For a projector or a screen share: `app.py open --screen --json`. The window it opens never shows the flowie, your
settings, session logs or a Claude thread, and its search never reaches the flowie. Exit codes and lines as in `/app`,
the first one *"✔ app open as a shared screen (port {port}): {url}"*.

### `/app --offline` — try it with real data, send nothing

`app.py open --offline --json`: the app opens as in `/app`, but nothing is checked, pulled or pushed — not the flowie,
not a hive, not live sync — until the person presses *Go online* in the app's header. What they change meanwhile is
written on this machine and leaves afterwards under the usual rules. A server that runs already goes offline too; a
later plain `/app` never switches it back online. The first line: *"✔ app open offline: nothing is pulled or sent until
you go online (port {port}): {url}"*.

## The bridge — the app's requests in this session

A command the person sends from the app to the live session (`POST /api/bridge`) is appended to
`~/.neuroflow/app/requests.jsonl` as `{id, at, command, context, project, status: "pending"}`. The file is
append-only, and a request's state is its **last line**: a later `{id, at, status: "taken" | "dismissed", by}` line
settles it. Nothing edits a line in place: every line goes in through one lock, the server's own appends and
`python <phase-app skill base dir>/scripts/app.py mark --id {id} --status taken|dismissed --json` for everyone else
(exit 0 written; 1 the request is no longer in the file; 2 an error). Handled requests older than a week leave the file
when it grows past 256 KB.

- **With the mod**, the band offers the newest pending request for this project (its `project` is this project's
  folder, or none) asked within the last day: `◌ app asks: {command}`, with `(+N)` when more wait. It looks as the
  session starts, when a turn ends, and every 5 seconds while no turn runs. **Enter** (after `^X Tab`, which gives the
  band the keys) puts the command in the prompt for the person to send — it never runs it — and records the request
  `taken` through `app.py mark`; **x** records `dismissed`. Either way no other session offers it again.
- **The person's own question or task runs on its own** with the mod's `app_requests: run` (the default): a
  `/neuroflow:app --ask {thread}` or `/neuroflow:tasks --agent {slug}` request whose `project` is this project's folder,
  asked within the last ten minutes, runs as its own turn once no turn runs, as if the person had typed it. The mod
  claims it first with `app.py mark --id {id} --status taken --if-pending --json` (exit 0 claimed; 1 another session or
  the app settled it first, or it is gone: run nothing; 2 an error: the band offers it instead), so one session runs
  it. Every other request is offered as above; with `app_requests: offer`, all of them are.
- **Without the mod**, nothing reads the file on its own. When the person says the app asked for something, read the
  file's pending requests for this project and offer them; once one is run or turned down, record it with
  `app.py mark` as above.
- **The heartbeat:** with the mod and its bridge on, the session also writes `~/.neuroflow/app/sessions/{session}.json`
  (`{session, cwd, at, version}`) as it starts, when a turn ends and every 5 seconds, and
  `python <phase-app skill base dir>/scripts/app.py session-end --session {session} --json` removes it when the session
  ends (exit 0 removed, 1 there was none, 2 an error; it also clears heartbeats a crash left a day ago). The app reads a
  heartbeat under 30 seconds old as a live session of that project and gives a project's task to it (*Give to Claude*,
  `auto`); without one — no mod, the band off, a headless session — the task goes to the background queue. Liveness,
  not a record: nothing else reads these files, and a stale one simply stops counting.

## At end

When the app changed nothing for the person in this turn, write nothing. Changes made in the app are not this
command's: they went through `tasks.py` and the sync rules of the `neuroflow:phase-app` skill.

## The AI area: `/app --ask {thread}`

The app keeps every question a person asks Claude as a thread in `~/.neuroflow/flowie/app/threads/{thread}.jsonl`
(one file per thread; the shared screen never shows them). A question goes one of two ways: a background `claude -p`
run, whose answer streams into the app, or this live session, through the bridge. The second way arrives here as
`/neuroflow:app --ask {thread}`. A "fix this" handoff of a finding or a sync conflict arrives the same way, with
`kind: fix`. In what follows, `<ai>` means `python <phase-app skill base dir>/scripts/app_area_ai.py`.

1. Read the thread file. The question is its last line with `role: user`: its `prompt` and its `context` (the view
   the person was on; `object`, `{kind, id, level?, project?, title}`, when they asked about one card, page, figure
   or other object: look it up and answer about it; and for a fix the files). Without the mod, record the request as taken first with
   `app.py mark --id {request} --status taken --json` (**The bridge**); the mod already did when the person took it.
2. Answer it here, as any question in this session: the project's rules hold. For a fix, find the cause and fix it
   as neuroflow's rules say. Anything that leaves the machine (a push, an upload) still needs the person's yes in
   this turn (EGRESS-CONFIRM), and participant data only as `ai_processing` allows.
3. Keep the answer in the thread, so the app shows it too:
   `<ai> reply --thread {thread} --text "{the answer, in a few paragraphs at most}" --json`. Exit `0`: kept (and
   committed in the flowie). Exit `1`: no such thread; say so in one line. Exit `2`: show the error.

A task assigned to Claude with `mode: session` arrives as `/neuroflow:tasks --agent {slug}` instead
(commands/tasks.md → **The agent as an assignee**).
