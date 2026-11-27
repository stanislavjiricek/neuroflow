---
name: hive
description: Connect neuroflow to a shared team GitHub org repo for research direction coordination, explicit knowledge sharing, and team-aware recommendations. Use --init to connect, --sync to pull updates, --view to see team state, --wiki-ingest to explicitly push a finding to the team wiki, --recommend to get team-aware suggestions for the current phase. Never auto-shares personal project data.
phase: utility
reads:
  - .neuroflow/project_config.md
  - .neuroflow/flow.md
  - ~/.neuroflow/hives/{org-repo}/hive.md
  - ~/.neuroflow/hives/{org-repo}/members.md
  - ~/.neuroflow/hives/{org-repo}/.git/neuroflow-sync.json
  - ~/.neuroflow/hives/{org-repo}/errata/
  - ~/.neuroflow/hives/{org-repo}/review_checklist.md
writes:
  - ~/.neuroflow/hives/{org-repo}/
  - ~/.neuroflow/hives/{org-repo}/.git/neuroflow-sync.json
  - .neuroflow/sessions/YYYY-MM-DD.md
lifecycle: light
---

# /hive

Read the `neuroflow:phase-hive` skill first. Then follow the neuroflow-core lifecycle where there is a project (Step 0) — open with its version notice when the project's `plugin_version` is missing or older than the running neuroflow's version in `${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json` (**Command lifecycle**, step 3).

---

## Step 0 — With or without a project

A hive is the team's and lives at `~/.neuroflow/hives/{org-repo}/`, so `/hive` works from any folder: never stop because no `.neuroflow/` is found (neuroflow-core → Command lifecycle, Finding the project). Every mode runs without a project. Only the steps that read or write this project's `.neuroflow/` are skipped: the project's config and `flow.md` after `--init`, the errata check against this project's data after `--sync`, and the session line. `--recommend` then recommends from the hive alone and says that it had no project phase to go on.

---

## Step 1 — Parse the mode flag

Parse the command for a mode flag. If no flag is given, default to `--view` if `~/.neuroflow/hives/` contains at least one cached hive, or `--init` if not.

| Flag | Action |
|---|---|
| `--init` | Connect to a Hive repo for the first time |
| `--sync` | Pull the latest state + show change digest |
| `--view` | Display current Hive state without syncing |
| `--members` | View and edit the team roster |
| `--projects` | View and manage the lab project registry |
| `--ideas` | View and append to lab-wide cross-project ideas |
| `--tasks` | Show and manage the team Kanban board (follows the canonical `/tasks` board spec at hive level) |
| `--errata` | View known problems in shared datasets, or add one (`--errata --add`) |
| `--doctor` | Check this member's setup (GitHub auth, hive clone, roster, flowie, ignored secrets) — read-only |
| `--recommend` | Get team-aware recommendations for the current phase |
| `--wiki` | Show team wiki overview |
| `--wiki-ingest` | Add a source to the team wiki (replaces --share) |
| `--wiki-query` | Query the team wiki |
| `--wiki-lint` | Health check the team wiki |
| `--wiki-add` | Add a page to the team wiki manually |
| `--wiki-schema` | View/edit team wiki conventions |

---

## Step 2 — Execute mode

Follow the instructions for the selected mode exactly as defined in `neuroflow:phase-hive`.

---

## Step 3 — Session log

If there is a project, append a brief entry to `.neuroflow/sessions/YYYY-MM-DD.md` (canonical format — neuroflow-core → Command lifecycle):

```
## HH:MM — [hive] --{mode}: {one-line summary of what was done}
```

Examples:
```
## 14:23 — [hive] --init: connected to acme-neuroscience/hive-lab. Team: ACME Neuro Lab. 3 active directions loaded.
## 15:01 — [hive] --wiki-ingest: shared finding "ICA-cleaned EEG pipeline for auditory MMN" to the team wiki.
## 09:45 — [hive] --sync: pulled 2 new directions, 1 new erratum for oddball-eeg-2024.
```
