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

## Knowledge and research

The app reads your project's knowledge the way the commands write it, and starts the work in Claude Code:

- **Wiki** — the project, flowie and hive wikis as a ring: every page a dot, grouped by folder, its links as lines
  through the middle. Pick a page to read it; its links light up. Below it, the consolidation review: when the next
  consolidation is due, and the drafts and capture cards waiting for you. *Accept* asks Claude Code to write the page
  (`/neuroflow:wiki --add --from-pending`); *Skip* marks the card skipped. A hive wiki never consolidates.
- **Search** — your memory through the recall index, as you type; a wiki hit opens in the wiki.
- **glia** — a 24-hour dial: now at the top, the last day's runs counter-clockwise, the next day's scheduled runs on
  the inner ring. The rules with their state, every limit with what it used, and pause, resume, approve (after you
  read the rule) and the kill switch.
- **Decisions** — every phase's reasoning log, with who wrote each line: a person, or the model (approved or not).
- **Paper** — the living paper skeleton and its reporting gaps, the X-ray of your manuscript (on this machine only),
  who wrote what, and a card for each cited DOI from the last citation check.
- **Figures** — each figure against the run record that made it: unchanged, changed or missing.
- **Integrity** — ethics approval, the frozen preregistration with each file's hash checked, deviations, raw data.
- **Finance** — your expense logs totalled by `ledger.py`, read on this machine only: never on a shared screen,
  never cached, synced or exported by the app.
- **Release** — what a submission or data release needs, each check naming its test and date (never a score), and the
  DOI register.

**Opt-in items**, all off until you switch them on: retraction alerts (checks your cited DOIs with Crossref), a
trusted timestamp of the frozen hashes, a witness sign-off, and a reviewer bundle. Anything that would reach a network
service says which, and asks you before it switches on and again before each run.
