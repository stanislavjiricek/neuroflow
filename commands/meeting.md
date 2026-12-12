---
name: meeting
description: First-class meeting command — schedule meetings, prepare agendas with project context, send calendar invites, take structured notes, and auto-create tasks from action items. --live --record runs the meeting by voice — transcribed on this machine, with proposals written only on a yes and a transcript per person at the close. Supports project, flowie, and hive levels.
phase: utility
reads:
  - .neuroflow/project_config.md
  - .neuroflow/flow.md
  - .neuroflow/tasks/**
  - .neuroflow/meetings/config.json
  - .neuroflow/meetings/*.md
  - ~/.neuroflow/hives/{org-repo}/hive.md
  - ~/.neuroflow/hives/{org-repo}/members.md
  - ~/.neuroflow/flowie/profile.md
  - ~/.neuroflow/flowie/meetings/config.json
  - ~/.neuroflow/flowie/meetings/*.md
writes:
  - .neuroflow/meetings/
  - .neuroflow/meetings/config.json
  - .neuroflow/notes/.capturing              # live-capture flag the neuroflow mod reads (--notes)
  - ~/.neuroflow/flowie/meetings/
  - ~/.neuroflow/flowie/meetings/config.json
  - ~/.neuroflow/hives/{org-repo}/meetings/
  - .neuroflow/tasks/**
  - ~/.neuroflow/flowie/tasks/**
  - ~/.neuroflow/hives/{org-repo}/tasks/**
  - .neuroflow/meetings/tensions.md
  - ~/.neuroflow/flowie/meetings/tensions.md
  - ~/.neuroflow/hives/{org-repo}/meetings/tensions.md
  - ~/.neuroflow/hives/{org-repo}/meetings/transcripts/   # --close of a meeting recorded by voice: one file per person
  - ~/.neuroflow/hives/{org-repo}/consents/voice-profile/ # a person's own consent to a voice profile
  - ~/.neuroflow/app/audio/                 # --live --record: the audio and its transcript lines, this machine only
  - ~/.neuroflow/app/voices/                # voice profiles of the people who consented, this machine only
  - .neuroflow/reasoning/*.jsonl            # --close: the meeting's decisions, after one confirmation
  - .neuroflow/sessions/YYYY-MM-DD.md
lifecycle: light
produces:
  - .neuroflow/meetings/
next:
  - tasks
---

# /meeting

First-class meeting management for neuroflow. Distinct from `/notes` (which captures unstructured live input) — `/meeting` is for planned meetings with agenda, attendees, calendar integration, and action-item-to-task conversion.

Read the `neuroflow:phase-meeting` skill first. Then follow the neuroflow-core lifecycle where there is a project (Step 0) — open with its version notice when the project's `plugin_version` is missing or older than the running neuroflow's version in `${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json` (**Command lifecycle**, step 3). Action items are converted to tasks following the canonical board spec in `/tasks` (`commands/tasks.md`) — `/tasks` owns the 3-tier task model.

---

## Step 0 — With or without a project

Meetings live at three levels, and two of them are not a project's: a flowie meeting (`~/.neuroflow/flowie/meetings/`) and a hive meeting (`~/.neuroflow/hives/{org-repo}/meetings/`). So `/meeting` works from any folder: never stop because no `.neuroflow/` is found (neuroflow-core → Command lifecycle, Finding the project).

Without a project:

- **Level:** the default is the flowie if it exists, else the hive when exactly one is joined. With neither, say that a meeting needs a level, and point to `/flowie` (personal), `/hive --init` (team) or `/neuroflow` (a project here).
- **Project-level meetings:** `--level project`, and a meeting file under a project's `.neuroflow/`, need a project. Say so and offer `/neuroflow`.
- **What is skipped:** the steps that read this project's `.neuroflow/` (its phase, tasks, timeline and reasoning in `--prepare`; its collaborators in attendee resolution), and the session line.

---

## Step 1 — Parse mode flag

If no flag given: default to `--list` if any meeting files exist, otherwise `--new`.

| Flag | Action |
|------|--------|
| `--new` | Schedule a new meeting |
| `--prepare <slug>` | Prepare agenda with project context |
| `--notes <slug>` | Take live notes into the meeting file (same capture format as `/notes`) |
| `--live <slug>` | Run the meeting live: notes, the agenda item by item, action items written as tasks at once, one push at the end |
| `--live <slug> --record` | The same by voice: after everyone's yes, the room is transcribed on this machine; proposals (tasks, decisions, outcomes, the next item, what is asked of neuroflow) stay waiting until a `y` writes one; voices are named as people introduce themselves, `S2 = name` names one; at the end the whole meeting is read once more for what was missed |
| `--tension "text"` | Note something to discuss: at the next meeting, a named meeting or series, or parked (`meetings/tensions.md`, the level's one list, through `scripts/meeting_tensions.py`) |
| `--view <slug>` | Show meeting file with task status inline |
| `--list` | List meetings at current level — next upcoming and not-yet-closed first, then the coming dates of every series |
| `--cancel <series> <date> ["reason"]` | Cancel one date of a recurring series (`scripts/meeting_series.py`); `--restore <series> <date>` undoes it |
| `--room <series> <date> <room>` | Another room for one date of a series |
| `--move <series> <date> <HH:MM>` | Another time for one date of a series, on the same day |
| `--invite <slug>` | (Re)send calendar invites — only after the person confirms the recipient list |
| `--close <slug>` | Finalize the meeting: action items become tasks (`scripts/meeting_close.py`, dry run first), reported tasks move on, tensions get an outcome, decisions go to the reasoning log |
| `--init` | Set up recurring meeting templates; one with a weekday, time and every 1 or 2 weeks is a series whose dates come on their own |

Parse `--level project|flowie|hive` (default: `project` inside a project; outside one, Step 0). `--new` takes the level from the attendees unless `--level` names one, and always says which level it chose and why (`neuroflow:phase-meeting` → Meeting levels).

---

## Step 2 — Execute mode

Follow the instructions in `neuroflow:phase-meeting` for the selected mode.

---

## Step 3 — Session log

If there is a project, append to `.neuroflow/sessions/YYYY-MM-DD.md` (canonical format — neuroflow-core → Command lifecycle):

```
## HH:MM — [meeting] --{mode}: {one-line summary}
```

Examples:
```
## 08:45 — [meeting] --cancel weekly-lab 2026-12-07: cancelled (lab retreat)
## 09:00 — [meeting] --new: created Weekly Lab Meeting 2026-04-20 (hive level), sent invites to 4 attendees
## 09:30 — [meeting] --prepare weekly-lab-2026-04-20: populated agenda with 3 active tasks and 2 hive directions
## 10:00 — [meeting] --close weekly-lab-2026-04-20: created 3 project tasks from action items
```
