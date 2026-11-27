---
title: /app
---

# `/neuroflow:app`

**The neuroflow app: a local cockpit in your browser, beside Claude Code. It shows the project you are in, its team
hive and your flowie — boards, meetings, wiki, search, glia and sync — and changes them through the same scripts the
commands use. Claude Code still holds the conversation and does the work.**

It starts in under a second, needs nothing installed beyond Python, listens on `127.0.0.1` only, and stops on its own
two hours after you close the last window.

---

## Modes

| Command | What it does |
|---|---|
| `/neuroflow:app` | Opens the app for the folder you are in (it starts the server when none runs) |
| `--status` | Whether the app runs, on which port, and how many windows are open |
| `--stop` | Stops it now |
| `--remote` | The app of a lab server, in your own browser, through an SSH tunnel |
| `--screen` | A window for a projector or a screen share: it never shows your flowie, settings, session logs or Claude threads |

Without Claude Code, the same from a terminal:

```bash
python <neuroflow plugin folder>/skills/phase-app/scripts/app.py open
```

## What it shows

| Opened in | Shows |
|---|---|
| a project | the project, its team hive, your flowie |
| no project | your flowie and every hive you joined |
| a project with [glia](../concepts/glia.md) | the same, with glia first |

## What leaves your machine

The app syncs with plain git, so any git host works. It checks for changes every few seconds while a window is open
and pulls them in.

- **Your flowie** is your own private repository: what you change there syncs on its own, as it always has.
- **A hive** is the team's: a change you make there waits until you confirm the push in the app, which lists exactly
  the files that will leave.
- **Live sync** is the one exception, and you switch it on: for a hive whose team turned it on too, your own task
  moves and edits, chat, live-meeting events and (if you want) your presence go out on their own, a couple of seconds
  after you make them. Nothing else does.
- **The project** stays in your working tree: committing and pushing it is yours, with [`/git`](git.md).

When two people change the same thing, the data's shape settles most of it — everyone appends to their own files,
and a task's fields merge one by one, the later edit winning where both changed the same field. What is left goes to
Claude, and what Claude cannot settle comes to you as a conflict card; your work is never lost on the way.

## Safe by design

- Only `127.0.0.1`; another computer reaches it only through an SSH tunnel you open.
- A sign-in token on your machine, exchanged once for a browser cookie no other site can use.
- Every request is checked for where it comes from; nothing the app answers can run as code in a page.

## Related

- [`/tasks`](tasks.md), [`/meeting`](meeting.md), [`/hive`](hive.md), [`/flowie`](flowie.md) — what the app shows,
  as commands
- The [`phase-app` skill](../skills/phase-app/SKILL.md) — the API, the sync rules and the conflict tiers in full

## What the core views read

- **Home** shows each project's ring with the phases you have worked on: a phase folder, the card's visited phases
  and the phases your session lines name.
- **Board** cards show their tags, phase and meeting keys. The other repositories on the project's card appear as
  read-only boards: from a copy on this machine, or from a small cache the app refreshes while a window is open.
- **The task drawer** shows the task's notes and the commits that touched it.
- **Inbox** reads your flowie's `app/inbox.jsonl` (never on a shared screen) beside what it gathers from the boards,
  the sync and finished runs.
- **Health** lists the newest commits waiting to come in and to go out for each repository; its messages name the
  repository, never a folder on your disk.
