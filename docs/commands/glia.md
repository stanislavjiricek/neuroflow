---
title: /glia
---

# `/neuroflow:glia`

**glia: always-on agents you deploy on your machines. Each has its own repository with its instructions, schedule,
inbox, results and heartbeat. The same per-machine service runs a project's approved rules — a script, or a capped
Claude Code run — when new data settles or on a schedule.**

glia is optional. Nothing else in neuroflow needs it. What it is, how it signs in and how it stays safe:
[glia — always-on agents](../concepts/glia.md).

---

## Set up a glia in four steps

1. **Make its repository:** `/neuroflow:glia --new` — an empty private repository on your git host becomes the glia's:
   `glia.md` with its standing instructions, `schedule.json`, `inbox/`, `done/`, `journal/`, `memory.md`.
2. **Deploy it on the machine:** `/neuroflow:glia --deploy` on the machine where it should run, with the projects it may
   work in there. The glia service (`--install`) picks it up within a minute.
3. **Register it in `user.yaml`:** `glias: [{name, repo}]` in your `~/.neuroflow/user.yaml`, so the
   [app](app.md) shows it and sends it tasks.
4. **Send it a task:** from the app, or `/neuroflow:glia --send`. Its result comes back as `done/{id}.md`;
   `/neuroflow:glia --agents` shows it.

## Modes

| Command | What it does |
|---|---|
| `/neuroflow:glia` | Status: what ran since you last looked (done, failed, cost), the running job, the queue, each rule's state, the limits and what they have used, the login, and anything that needs you; with glias, their summary too |
| `--new` | Make a glia: its repository, its standing instructions, its schedule — and offer to register it in `user.yaml` |
| `--deploy` | Run a glia on this machine, with the projects it may work in here (and take it off again) |
| `--send {glia} {task}` | Give a glia a task: a file in its inbox, pushed to its repository |
| `--agents` | Your glias: alive or last seen, on which machine, what each does now, its inbox, and the results that need you |
| `--add` | An interview for a new project rule — what to watch, when data is complete, what runs, on which machine, with which limits — then the approval and a test run on one existing file |
| `--edit {rule}` | Change a rule; it runs again only after you approve it again |
| `--disable {rule}` | Keep a rule in the file but stop it everywhere |
| `--approve [rule]` | Approve a new or changed rule on this machine, after reading it |
| `--pause` / `--resume [rule]` | Pause or resume a rule, the project, or (`--machine`) every project and glia on this machine |
| `--budget` | The limits, where each is set, and what they have used |
| `--logs [job]` | The last runs, or one job's log |
| `--stop` | The kill switch: the running job or task ends within seconds, no new one starts |
| `--install` / `--uninstall` | Register or remove the service for your user, no administrator rights needed: the `Run` key at logon (Windows, no window), a systemd user unit (Linux), a launchd agent (macOS). Install starts it at once; uninstall ends it within seconds |

## A glia

A glia's `glia.md` says who it is and what it does; its body is plain English, read into every run:

```markdown
---
name: glia-nightly
description: Keeps the lab server's QC folder tidy and answers questions about it
data: none
projects:
  - study-a
---

Every night, read results/qc/ of study-a and write a short QC digest.
Never delete anything. When you are unsure, ask.
```

Its jobs are in `schedule.json`: `{"jobs": [{"id": "nightly-digest", "every": "day", "at": "02:30", "prompt": "…",
"project": "study-a"}]}`. In a project it works on a branch of its own, `glia/{id}`, never on yours, and it never
pushes the project. The full format and examples: the [`phase-glia` skill](../skills/phase-glia/SKILL.md).

## A rule

Rules live in `.neuroflow/glia/rules.json`, shared with the team through git. Each machine keeps its own approvals,
state, runs and logs in `.neuroflow/glia/local/`, which never leaves it.

```json
{
  "id": "intake-qc",
  "enabled": true,
  "watch": "sourcedata",
  "pattern": "sub-*/ses-*/eeg/*.xdf",
  "settle": {"seconds": 300},
  "run": {"script": "scripts/qc/intake_qc.py", "args": ["{file}"]},
  "runs_on": "lab-pc"
}
```

A script rule can also hand a failed run to Claude Code: add `"on_failure": {"prompt": "…", "allowed_tools": [...]}` to its `run`. Claude gets the exit code, the end of stderr and the log, works under the rule's limits and the same safety rules (no commit, no push, the ethics gate), and a run it finishes is marked `recovered` for you to review ([phase-glia skill](../skills/phase-glia/SKILL.md)).

## Who decides

- **You turn it on** for yourself: `glia: on` in `~/.neuroflow/user.yaml`.
- **You deploy your glias**, machine by machine, and write their instructions in their own repositories.
- **The team writes the rules**, in the shared file, and **each machine approves each rule**. A rule someone changed and
  you pulled pauses until you approve it again.
- **Ethics decides what a model may read.** A glia's task in a project, or a rule that runs Claude Code, on participant
  data waits for the project's `ai_processing` approval ([`/ethics`](ethics.md)); a script rule runs either way.

## Related

- [glia — always-on agents](../concepts/glia.md) — the setup, the login, plan terms, safety and limits
- [`/app`](app.md) — sends tasks to your glias and shows their heartbeat and results
- [`/pipeline`](pipeline.md) — a planned sequence of commands, run with you in a session
- [`/doctor`](doctor.md) — reports whether glia is installed and running, the login and the last error
