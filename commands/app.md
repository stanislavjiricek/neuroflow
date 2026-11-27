---
name: app
description: The neuroflow app — a local cockpit in your browser beside Claude Code, for the project you are in, its team hive and your flowie. Boards, meetings, wiki, search, glia and sync at a glance; moves and edits go through the same scripts as the commands. Starts in under a second, runs on 127.0.0.1 only, and stops on its own. --status, --stop, --remote (over an SSH tunnel), --screen (a shared screen that never shows your flowie).
phase: utility
reads:
  - .neuroflow/project_config.md
  - .neuroflow/flow.md
  - ~/.neuroflow/user.yaml
  - ~/.neuroflow/app/state.json
writes:
  - ~/.neuroflow/app/                       # token, state.json, contexts.json, cache/, requests.jsonl, server.log (machine-local)
  - .neuroflow/tasks/                       # only what you change in the app, through tasks.py
  - ~/.neuroflow/flowie/tasks/
  - ~/.neuroflow/flowie/app/                # settings.json, threads/
  - ~/.neuroflow/hives/{org-repo}/tasks/
  - ~/.neuroflow/hives/{org-repo}/app/      # lounge/, live/ — your own files only
  - .neuroflow/sessions/YYYY-MM-DD.md
lifecycle: light
argument-hint: "[--status | --stop | --remote | --screen]"
next:
  - tasks
  - meeting
---

# /app

The app is a local web page beside Claude Code, never instead of it: the app shows and moves things, Claude Code holds
the conversation and does the work. Read the `neuroflow:phase-app` skill for what the app shows, how it syncs and what
it never does; neuroflow-core → **Sharing tiers** → **Live sync** holds the one consent the app adds.

**With the neuroflow mod**, `/neuroflow:app` runs `app.py open` itself, without a model turn.

## Step 0 — no project needed

`/app` works in a project, outside one and before `/neuroflow`: outside a project it shows your flowie and every hive
you joined. It writes only `~/.neuroflow/app/` on its own; everything else changes only when you change it in the app.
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

- **Exit 0:** the browser opens on the app for this folder. Say one line: *"The app is open (port {port})."* — and,
  because a browser may not open from every terminal, the `url` from the JSON as a link to click. The link holds the
  app's sign-in token for this machine: show it to the person here, never paste it anywhere else.
- **Exit 2:** say the message. `the server did not start` names `~/.neuroflow/app/server.log`: show its last lines.
  The usual causes: Python older than 3.10, or a home folder that cannot be written.

Nothing to install: the app is part of the plugin and needs only Python.

### `/app --status`

`app.py status --json`. Exit `0`: the port, the process, the neuroflow version and how many windows are open. Exit
`1`: it is not running — `/app` starts it.

### `/app --stop`

`app.py stop --json`. Exit `0`: stopped. Exit `1`: nothing was running. Exit `2`: the process did not stop — say its
`pid`. The server also stops on its own 2 hours after the last window closed.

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

### `/app --screen` — a shared screen

For a projector or a screen share: `app.py open --screen --json`. The window it opens never shows the flowie, your
settings, session logs or a Claude thread, and its search never reaches the flowie. Exit codes as in `/app`.

## At end

When the app changed nothing for the person in this turn, write nothing. Changes made in the app are not this
command's: they went through `tasks.py` and the sync rules of the `neuroflow:phase-app` skill.
