---
title: The neuroflow app
---

# The neuroflow app

`/neuroflow:app` opens a local app beside Claude Code: your project, your boards, the team and the lab on one fast
page, in neuroflow's look. It never replaces Claude Code — the app is the cockpit, Claude Code holds the conversation
and does the work. Every command and option is on the [`/app`](../commands/app.md) page.

## What it is

- **Local.** A small server on your computer (`127.0.0.1`), started by the command in a moment, with nothing to
  install: the app's build ships inside the plugin. It stops two hours after the last window closes.
- **Signed in once.** The command opens the app with a one-time token; nothing else on your computer or your network
  can read it. On another computer, reach it only through an SSH tunnel (`/app --remote`).
- **Your other machines.** A lab server listed in `machines:` shows on Home, and Claude can work there next to the
  data, over ssh, when that server says yes ([Other machines](../commands/app.md#other-machines)).
- **Plain git.** It reads and writes the same files the commands do — your project's `.neuroflow/`, your flowie, your
  hives — and keeps them in sync over git, never through a GitHub API.

## What it shows

Opened in a project: the project, its hives and your flowie. Outside a project: your flowie and your hives. In a glia
project, the glia view comes first. On a shared screen (`--screen`), nothing private is ever drawn.

| Section | Views |
|---|---|
| Your work | Home, Project, Board, Notifications, Claude |
| Together | Meetings (live, calendar, projector), Lounge, Team |
| Knowledge | Wiki, Search, Decisions, Paper, Figures, Integrity, Release, Finance, glia |
| Lab | Lab ops: run mode, roster, slots and bookings, resources and people |
| neuroflow | News, Health, Settings |

**Notifications** (`g i`) is one page: first what waits for you — a task given to you that is still in a board's
`inbox` column (a task made in a hive meeting lands there with its owner; move it to `ready` once you have seen it
and its notice goes), mentions, finished runs, conflicts and Claude's questions, each with **Dismiss**, which hides
the notice and leaves the task where it is — then what this window noticed while it was open, and the notification
settings. Every row of level tabs shows each level with its emoji: the project, your flowie, and each hive with the
emoji its name starts or ends with, or the hive emoji when it sets none.

Everything is reachable from the keyboard: `Ctrl K` searches and runs anything, `?` lists every key, `g` and a
letter opens a view, `c` captures a task, `a` asks Claude about what is on the screen. Any object you can see, a
card, a wiki page, a figure or a decision, has its own *Claude* button (or `a` while it has the focus): one request
about it, and Claude answers or, when you ask for it, changes the task, makes a new one or takes the work on.

## How it stays in sync

Each repository has a status light: synced, syncing, behind, resolving, needs you, offline or sign-in needed. The app
checks for changes every few seconds while you look at it, pulls what changed, and sends what you changed:

- **The project** stays in your working tree; committing it is yours, with [`/git`](../commands/git.md).
- **Your flowie** is committed and synced on its own: it is yours alone.
- **A hive** waits for your yes before anything leaves — one dialog that names the files. The one exception is
  **live sync**, which you switch on per hive for yourself: then your presence, live-meeting lines, your own task
  moves and chat leave on their own — or, with **everything live** (your `app_live_all`), every change you make
  there.
- **The Sync button** in the header pulls everything and sends everything that waits, in one press; it names every
  file it sends. **Offline** (`/app --offline`) sends and pulls nothing until you go online.

Conflicts are rare by design: each person writes their own files, task files merge field by field, and what is left
goes first to Claude and only then, as a card, to you.

## What the app never does

- It never pushes to a hive without your yes (a push dialog or the Sync button, each naming the files), outside
  live sync.
- It never sends participant data to a model unless the project's `ai_processing` allows it, and the link between a
  participant code and a person never enters git.
- It never counts people: no statistics or rankings per person, anywhere.
- It never runs Claude on its own: a question, a "fix this" or a task given to Claude starts from your click.
