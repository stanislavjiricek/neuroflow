---
title: Three levels
---

# You, the project, the team

neuroflow keeps memory at three levels. Each level is a git repository of plain files, so it travels, merges and keeps its history like code.

| Level | Where | Who sees it | Holds |
|---|---|---|---|
| **You** | `~/.neuroflow/flowie/`, your private flowie repository | you | profile and writing style, ideas, your task board across projects, project registry, notes, meetings, personal wiki |
| **The project** | `.neuroflow/` in the project's repository | everyone on the project | configuration, objectives, timeline, task board, meetings, decisions with their reasons, wiki, phase folders |
| **The team** | a hive repository for the lab, cloned to `~/.neuroflow/hives/` | the lab | members, projects, research directions and ideas, team board, known problems in shared datasets, team wiki |

Personal settings and consents stay outside every repository, in `~/.neuroflow/user.yaml`.

## What lives at each level

| | You | The project | The team |
|---|---|---|---|
| Tasks | `/flowie --tasks` | [`/tasks`](../commands/tasks.md) | `/hive --tasks` |
| Wiki | `/flowie --wiki-*` | [`/wiki`](../commands/wiki.md) | `/hive --wiki-*` |
| Meetings | `/meeting` at flowie level | [`/meeting`](../commands/meeting.md) | `/meeting` at hive level |
| Overview | [`/flowie`](../commands/flowie.md) | [`/dashboard`](../commands/dashboard.md) | [`/hive --view`](../commands/hive.md) |

One task format serves all three boards, so an action item from a meeting can land on any of them.

## One project, one card

A project is described once. A team project's card — status, phase, description, repositories — lives in the team's hive; a personal project's lives in your flowie. Your flowie keeps only a pointer to a team project, with your own notes, so the two can never disagree. A phase change or a new status is written on the card, wherever you make it; for a hive card you see the change and confirm before it is pushed. Registries from before this rule hold two cards for some projects: [`/neuroflow:migrate`](../commands/migrate.md) folds them, asking which value wins where they differ, and [`/sentinel`](../commands/sentinel.md) reports what is left.

Tasks stay on three boards, and each goes on the narrowest one everyone who must see it can read: only you — your flowie; the team — the hive (the default for a team project); the people working in one repository, about its code — that repository's board. [`/tasks --project {id}`](../commands/tasks.md) shows one project's open tasks from every board at once, including the boards of its repositories that are not checked out on this machine, fetched into a local cache each time.

## What crosses between levels

- **Into the project** — nothing personal. Your profile shapes how Claude helps you; it is never written into papers, reports, grants or slides.
- **Into the team** — only what you share explicitly, such as a finding pushed to the team wiki. Pushes to a shared hive happen only after your yes in that turn.
- **Out of your machine** — daily session logs, review copies of confidential manuscripts and the wiki capture queue never leave it.

The exact rules are the sharing tiers in [project memory](project-memory.md).

## How neuroflow remembers

Plain files are the memory. Three layers on top of them help Claude find and keep what matters, and none of them is a second source of truth.

| Layer | What it does | Where it lives |
|---|---|---|
| **Recall** | finds past context fast: a full-text index over your project memory, wikis, flowie notes and hive files | `~/.neuroflow/index/`, on your machine only |
| **Consolidation** | turns sessions and decisions into wiki pages, each claim with its source, after you review a diff | the project wiki, or your flowie wiki |
| **Habits** | learns how a level works from its history, such as where finished tasks usually go | the level's git history |

### Recall

The recall index lets Claude look things up instead of opening every file. It covers the current project's `.neuroflow/` (every decision in the reasoning logs is its own record), the project, flowie and hive wikis, your flowie's ideas, tasks and notes, and each hive's tasks, meetings and directions. Confidential review copies, X-ray critiques, the wiki capture queue, the problem log, your wellbeing check-ins and profile, and raw data are never indexed.

- It updates itself on every query, so it is never stale, and it can be deleted at any time: `recall.py build` makes it again.
- It works in any language: one table matches word forms (English stemming, diacritics ignored) and one matches parts of words, so an inflected word still finds its other forms.
- [`/search memory`](../commands/search.md) asks it first. With the [neuroflow mod](mods.md), a prompt you type may arrive with up to three short snippets from it, as data; slash commands never do.
- A search for anything that goes to a team (a shared file, the hive) leaves your flowie out. The index itself never leaves your machine.
- [`/doctor`](../commands/doctor.md) shows its size, its last update and whether your Python can run it (it needs SQLite with FTS5, which current Python builds include). Without it, `/search` reads the `flow.md` indexes as before.

### Consolidation

Session logs and reasoning entries pile up; the wiki is where they become knowledge. [`/wiki --consolidate`](../commands/wiki.md) reads what was recorded since the last consolidation and proposes wiki changes: decisions with their reasons go to synthesis pages, procedures to method pages, and every claim names its source — a reasoning entry or a session date. A claim that a newer decision replaces is struck through and marked superseded, never deleted. You see the diff first, and nothing is written until you agree. `--draft` saves the proposal for later review instead.

[`/flowie --wiki-consolidate`](../commands/flowie.md) does the same for your personal wiki. Hive wikis never consolidate: the team wiki holds only what a member shares on purpose.

Consolidation is due on whichever comes first: a phase change; the oldest unconsolidated decision is older than 14 days; 10 session days have passed since the last one; or you are about to start [`/paper`](../commands/paper.md), [`/write-report`](../commands/write-report.md) or [`/output --handoff`](../commands/output.md). Claude mentions it at most once a day and never runs it unasked; the mod's band shows the same reminder. The thresholds are yours, in `~/.neuroflow/user.yaml`:

```yaml
consolidate_after_days: 14
consolidate_after_sessions: 10
wiki_consolidate: review    # or auto: your flowie wiki only, without the review step
```

### Habits

Some answers come from how a level has worked so far rather than from a rule — for example, which column a finished task usually moves to. `task_habits.py` reads that from the level's git history (yours for the flowie, the team's for a hive) and proposes; you decide.

## Keeping the levels up to date

After neuroflow updates, run [`/neuroflow:migrate`](../commands/migrate.md) once per project. It brings the project, your flowie and the team hive to the current version, shows the plan first and changes nothing until you agree. → [Upgrading](../upgrading.md)
