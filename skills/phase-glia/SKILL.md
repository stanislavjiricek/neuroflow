---
name: phase-glia
description: Phase guidance for the neuroflow /glia command — glias, always-on agents you deploy on your machines, each with its own repository (glia.md, schedule.json, inbox, done, journal, memory, heartbeat) and the runtime that runs them; the project rules of .neuroflow/glia/rules.json (settle modes, schedules), the limits model, rule states, the safety rules and examples. Loaded when /glia runs.
user-invocable: false
---

# phase-glia

glia: always-on agents you deploy on your machines. Each has its own repository with its instructions, schedule, inbox, results and heartbeat. One optional service per machine runs every glia deployed there, and in the same loop the folder rules of the projects registered there — a project script, or a capped `claude -p` run, when new data settles or on a schedule. The contract it keeps (the glia repository, `agents.json`, the heartbeat, `user.yaml` keys, approval, the ethics gate, what it pushes) is in `neuroflow:neuroflow-core` → **glia**; this skill is the working detail. The one executable home of every rule below is `scripts/glia.py` (`--help` lists its subcommands; `glia.py agent …` runs the glias, whose code is `scripts/glia_agent.py`); `/glia` (`commands/glia.md`) says how to run each mode.

## Overlap audit

Recorded when glia was added (neuroflow-develop → overlap audit):

- **`/pipeline`** runs a planned sequence of neuroflow commands, one step per invocation, in a session with a person. **The phase commands** define the work itself. glia defines neither: it is a **trigger** — "when this data has settled, run that recipe" — outside any session. A glia command rule usually starts a phase command (`/neuroflow:data …`) with a fixed prompt.
- **`/autoresearch`** improves one artifact in a loop inside a session; glia does not iterate on a result.
- **`/loop` and cloud scheduled tasks** (Claude Code's own) run a prompt on a timer in a session or in the cloud; glia runs on the machine that holds the data, starts on data arriving, keeps state per file, and applies neuroflow's ethics gate and limits.
- **The mod** shows glia's state; it never runs jobs.

Conclusion: no existing command, skill or agent covers more than half of glia's scope (watching folders, settle detection, per-machine approval, limits across runs), so it is its own command and skill.

Recorded when glias (always-on agents) were added in 0.2.32: the app's agent (`/tasks` → The agent as an assignee) runs one project task in the app on this machine; a glia is a standing agent with its own repository, its own instructions, schedule and memory, deployed on any of the person's machines and reached through git. It reuses the agent's run (worktree, report sections, limits, ethics gate) rather than forking it, and lives in glia because glia already is the per-machine service with limits, pause, kill switch and login checks. No new command: `/glia` gets the modes `--new`, `--deploy`, `--send` and `--agents`.

## Glias — always-on agents

A glia is a universal agent that stays on: it does what its standing instructions say, runs its schedule jobs, and works the tasks sent to it. Every glia has its own private git repository, and all talk goes through it — no SSH, no open port. A person can have many glias, spread over their machines.

### Its repository

```
glia.md               who it is and its standing instructions
schedule.json         its jobs
inbox/{id}.md         a task sent to it (written by the sender, removed by the glia when done)
done/{id}.md          the result (the glia only)
journal/{YYYY-MM}.md  "- YYYY-MM-DDTHH:MMZ {what it did}" lines (the glia only; merge=union)
memory.md             its own long-lived notes (the glia only)
.gitattributes        journal/*.md merge=union
refs/glia/heartbeat   heartbeat.json in one parentless commit, force-pushed every 60 s and on every change
```

`glia.py agent new --name glia-nightly --dir <empty folder> --remote <its private repository>` makes this layout, commits it and pushes it. Field by field, the formats are neuroflow-core → **glia**.

**An example `glia.md`:**

```markdown
---
name: glia-nightly
description: Keeps the lab server's QC folder tidy and answers questions about it
created: 2026-11-28
tools:
  - Read
  - Glob
  - Grep
  - Edit
  - Write
  - Bash(python scripts/qc/*)
limits:
  - metric: turns
    max: 30
    per: run
  - metric: usd
    max: 2
    per: run
  - metric: usd
    max: 10
    per: week
    on_hit: pause
data: none
projects:
  - study-a
---

# glia-nightly

You run on the lab server, next to the data of study-a.

- Every night, read results/qc/ of study-a and write a short QC digest; say which recordings look wrong and why.
- When a task asks about a recording, look at its QC report, never at the raw file.
- Keep memory.md short: the folder layout, the thresholds the person chose, what you learned about this machine.
- Never delete anything. When you are unsure, end with the outcome question.
```

Lists are block lists (one `- item` per line, maps indented below their `-`), as above: the frontmatter reader takes no inline `{…}` maps. `tools` follows the rules of a command rule's `allowed_tools` (each Bash tool with a pattern; no commit, push or network tools); `data` and `projects` decide what it may read and where it may work.

**An example `schedule.json`:**

```json
{"jobs": [
  {"id": "nightly-digest", "every": "day", "at": "02:30", "prompt": "Write tonight's QC digest to reports/qc-digest.md.", "project": "study-a"},
  {"id": "weekly-cleanup", "every": "week", "weekday": "mon", "at": "07:00", "prompt": "List scratch files older than 30 days in your scratch folder and say which to delete."}
]}
```

`every` is `hour`, `day`, `week` or `month`; `at` is local time on the glia's machine (for `hour`, only its minutes count); `weekday` and `day` (1–28) as in a schedule rule. One run per slot, the current one only: a machine that was off does not catch up. Unknown keys make a job invalid (it is skipped, and the heartbeat's `warning` names it).

### On a machine

`glia.py agent deploy --name glia-nightly --repo <url> --project study-a=<folder>` clones the repository to `~/.neuroflow/glia/agents/glia-nightly/` and registers it in `~/.neuroflow/glia/agents.json`, with the projects it may work in mapped to their folders on that machine. The service picks it up on its next tick; it needs `glia: on` and the installed service (`/glia --install`), like the rules. `glia.py agent undeploy --name glia-nightly` takes it off the machine (its results are pushed first, and a stopped heartbeat says so); `glia.py agent list` shows what is deployed here.

### The runtime

Each tick (and between the service's sleeps), for each deployed glia:

1. **Pull** with rebase, every 30 s; commits waiting to leave are pushed.
2. **Heartbeat**, every 60 s and on every change: `state` is `stopped` (the kill switch), `error` (`glia.md` does not validate), `paused` (`glia` is off in `user.yaml`, the machine or this glia is paused, a plan usage-limit wait), `working` (with `task`), or `idle`; `warning` names the reason, a limit wait, or a login that expires or is missing.
3. **Schedule jobs** that are due, each as a run whose result id is `{YYYYMMDD-HHMMSS}-{job id}`.
4. **The oldest inbox task**, when nothing of this glia runs and it is within its limits.
5. **The result:** `done/{id}.md` from the run's closing sections (the app agent's `parse_report`), a journal line, the inbox file removed, one commit `glia: done {id}`, and a push that retries with a pull-rebase (journal lines merge by union).

**A run** is `claude -p` on glia's command line (`--permission-prompts none`, the tools from `glia.md`, `git commit` and `git push` denied, no web or MCP tools, never `--bare`), with its standing instructions, its memory, the last journal lines, the task (and, for a `reply_to`, its earlier result) and the closing sections `## Outcome`, `## Summary`, `## Open questions`, `## Follow-up tasks`, `## For the meeting`, `## Blocked because`. Without a project it works in its scratch folder `~/.neuroflow/glia/agents/{name}-work/`. With one, it works in a worktree of the project on `glia/{id}`, never on the person's branch: the project must be in `glia.md` `projects` and mapped on this machine, and the project's `ai_processing` must allow `glia.md`'s `data` — otherwise the task ends `blocked` with the reason, without a run. After the run the glia commits its changes to `glia/{id}` (no changes, no branch), removes the worktree, and never pushes the project: the person reviews the branch there. Its memory is a copy of `memory.md` in the scratch folder; what the run writes there goes back into the repository with the result.

**Limits** are `glia.md`'s (scope `rule` or `project`: this glia's runs, in `agent-local/{name}/runs.jsonl`) and this person's `glia_limits` (scope `machine`: every rule's and glia's runs on the machine, in `usage.jsonl`). Turns and dollars cap the run; minutes are its timeout (60 by default). `wait` holds new runs until the period frees up; `pause` pauses this glia — or the machine, for a machine limit — until `glia.py resume --machine`.

**One task at a time per glia.** Glias run beside each other, each in its own thread, at most three at once on a machine (the app agent's cap), and every start checks the machine's limits. A run the service lost mid-way (the machine restarted) is recorded as `blocked` (interrupted), never rerun. A plan usage limit leaves the task in the inbox until the reset.

**Sending a task** is a file, a commit and a push into the glia's repository: `glia.py agent send --dir <a clone> --title … [--body …] [--project <card>] [--reply-to <id>] [--from <handle>] [--object '{"kind","id","title"}']`. `glia.py agent status --dir <a clone>` fetches the heartbeat and reads the inbox and the results: `{name, alive, heartbeat, inbox, done}`. Senders write different files, so two senders never conflict; a rejected push pulls with rebase and tries again. A glia never writes `inbox/` except to remove the task it finished.

## Project rules — `.neuroflow/glia/rules.json`

```json
{
  "glia_schema": 1,
  "limits": [{"metric": "usd", "max": 10, "per": "week", "scope": "project", "on_hit": "pause"}],
  "rules": [
    {
      "id": "intake-qc",
      "description": "QC every new EEG recording",
      "enabled": true,
      "watch": "sourcedata",
      "pattern": "sub-*/ses-*/eeg/*.xdf",
      "settle": {"seconds": 300, "scope": "file"},
      "run": {"script": "scripts/qc/intake_qc.py", "args": ["{file}", "--out", "results/qc"]},
      "runs_on": "lab-pc",
      "rerun_on_change": false,
      "data": "participant",
      "timeout_minutes": 20,
      "limits": [{"metric": "runs", "max": 40, "per": "day"}]
    }
  ]
}
```

| Key | Meaning |
|---|---|
| `id` | lower-case letters, digits and hyphens; unique in the file |
| `enabled` | `true` to run; missing or `false` means the rule is kept but never runs |
| `watch` + `pattern` | a project-relative folder (not `.git`, not `.neuroflow/glia`) and a glob below it (`**` allowed); hidden files never match |
| `settle` | when a match is complete: `{"seconds": N, "scope": "file"}` (the file unchanged for N seconds — default 120), `{"seconds": N, "scope": "folder"}` (nothing in the file's folder changed for N seconds; one job per folder), or `{"marker": ".done"}` (the folder holds that file; one job per folder) |
| `schedule` | instead of `watch`: `{"every": "hour" \| "day" \| "week" \| "month", "at": "HH:MM", "weekday": "mon", "day": 1}`, local time; one run per period, the current one only (a machine that was off does not catch up every missed slot) |
| `run.script` + `args` | a script inside the project (`.py` runs with the service's Python); placeholders `{file}`, `{folder}`, `{name}`, `{rule}` |
| `run.on_failure` | a script rule only: `{prompt, allowed_tools, command?}`, one Claude Code run when the script fails (below) |
| `run.command` + `prompt` + `allowed_tools` | a Claude Code run: `claude -p "<command> <prompt>"` with exactly these tools; each Bash entry has a pattern (`Bash(python scripts/qc/*)`), never bare `Bash`, `Bash(*)` or `Bash(git:*)` |
| `allow_network` | `true` lets a command rule list web or MCP tools; absent, glia allows none |
| `runs_on` | the `glia_host` label of the one machine that runs it; absent, any machine where the rule is approved |
| `rerun_on_change` | run again when a done file or folder changes; default `false` |
| `data` | what the run reads: `participant` (default for watch rules), `pseudonymised`, or `none` (default for schedule rules) — the ethics gate reads it |
| `timeout_minutes` | a hard stop for one run (default 60) |
| `limits` | this rule's own limits (below) |

`glia.py validate` checks all of it; unknown keys are errors (a typo would otherwise be ignored silently). A file with `glia_schema` above 1 was written by a newer neuroflow: do not edit it — update neuroflow.

**When the script fails: `on_failure`.** A script rule may hand a failed run to Claude Code: routine work stays a script, and Claude steps in only when it breaks.

```json
"run": {
  "script": "scripts/qc/intake_qc.py", "args": ["{file}"],
  "on_failure": {"prompt": "Find why QC failed on {file} and finish the report in results/qc/.",
                 "allowed_tools": ["Read", "Grep", "Edit", "Bash(python scripts/qc/*)"]}
}
```

- **When:** only after the script exits with an error. A timeout, the kill switch or an interrupted job starts no fallback.
- **What it is told:** the prompt (its `command` first, when there is one), then the facts: the rule, the unit, the exit code, the last 40 lines of stderr and the job's log.
- **Its limits:**
  - one run per failed job;
  - the rule's per-run caps and the time left of `timeout_minutes`;
  - the same tool rules as a command rule: no commit, no push, no network unless `allow_network`.
- **The ethics gate:** the fallback is a model run, so the gate decides as for a command rule, from the rule's `data`. A refusal leaves the job failed, with the reason in the run.
- **Approval:** `on_failure` is part of the rule, so of its approval hash. A changed fallback pauses the rule until it is approved again.
- **The result:**
  - When Claude finishes, the run is `recovered`. It is not run again, and `status`, the mod and the app ask the person to review it: what was wrong and what Claude changed is the end of the job's log.
  - When it does not, the run stays `failed`, its `fallback` says why, and it waits for `resume --retry-failed` like any failed run.

**Idempotence.** `.neuroflow/glia/local/state.json` records each file or folder (by a fingerprint of its paths, sizes and times) and each schedule slot once its job finished — `done`, `recovered`, `failed` or `limit`. A restart never runs them again; a failed one waits for `glia.py resume --retry-failed`. A job a crash interrupted is recorded as failed, never silently rerun: its side effects are unknown.

## Limits

Any number of `{metric, max, per, scope, on_hit}` entries. They are set in three places and **all of them apply**:

| Where | Default scope | Who it binds |
|---|---|---|
| `glia_limits` in `~/.neuroflow/user.yaml` | `machine` | this person's runs, every project on this machine |
| `limits` in `rules.json` | `project` | every rule of the project, on every machine (it is part of each rule's approval hash) |
| a rule's `limits` | `rule` | that rule |

- **metric:** `runs`, `turns`, `tokens`, `usd`, `minutes`, `files` (files in the unit a job processes).
- **per:** `run` (one job), `day`, `week`, `month` (calendar, local time; weeks start on Monday), or rolling `5h`, `24h`, `7d`.
- **scope:** `rule`, `project` or `machine` — whose past runs count (`.neuroflow/glia/local/runs.jsonl` for rule and project, `~/.neuroflow/glia/usage.jsonl` for the machine).
- **on_hit:** `wait` (skip until the period frees up — the next calendar period, or when enough rolling runs age out), `pause` (pause the rule, the project or the machine, matching the scope, until a person resumes it), `warn` (run anyway and show a warning).

**Mid-run.** Turns go to `--max-turns`, USD to `--max-budget-usd` and minutes to the process timeout, each the smallest of the per-run limit and what the period limits have left. Everything else is checked between runs: tokens per run after the run (`pause` or `warn`; `wait` is refused there, as for files per run).

**Defaults to propose** in `/glia --add` for a command rule: `{"metric": "turns", "max": 30, "per": "run"}`, `{"metric": "usd", "max": 2, "per": "run"}` and, in `rules.json`, `{"metric": "usd", "max": 10, "per": "week", "scope": "project", "on_hit": "pause"}`. For a script rule: `{"metric": "minutes", "max": 30, "per": "run"}`. The person decides; say that a plan's own usage limits apply on top.

**A plan usage limit** (the person's Claude subscription ran out for now) is not a glia limit: glia stops starting command runs on the whole machine until the reset the error names, and the job stays queued. How Claude Code words that error in `-p` output is not verified yet; `usage_limit_reset()` in `glia.py` is the one place that reads it, with tests for the shapes it knows and an hour's wait for any other.

## Rule states

What `glia.py status` reports per rule, and what to tell the person:

| State | Meaning | Fix |
|---|---|---|
| `active` | runs on this machine | — |
| `unapproved` | never approved here | `/glia --approve` after reading it |
| `changed` | its hash (the rule plus the file-wide limits) differs from the one approved here — usually a pull | `/glia --approve`, after showing what changed |
| `disabled` | `enabled` is not `true` | edit the rule |
| `other-host` | `runs_on` names another machine | nothing: it runs there |
| `paused` | a person or an `on_hit: pause` limit paused it (or the project) | `/glia --resume` |
| `limit-wait` | a `wait` limit is hit; `detail` says until when | wait, or change the limit (`--budget`) |
| `refused` | a command rule the ethics gate refuses | a script rule, or `/ethics` |
| `invalid` | the rule does not validate | fix it, `glia.py validate` |

Machine-wide: `glia: on` missing from `user.yaml` (nothing runs), a `STOP` file (the kill switch), a usage-limit wait, the service not installed or not running (no heartbeat for three passes), and the Claude Code login (checked once a day with `claude auth status`; `expiring` within 7 days).

## Safety

These are the project rules' safety rules; a glia keeps the same switches, denials, gate and kill switch (**Glias** → The runtime).

- **Two switches and an approval:** `glia: on` in the person's `user.yaml`, `"enabled": true` on the rule, and the rule's sha256 in this machine's `.neuroflow/glia/local/approved.json`. A rule changed by a pull pauses until approved again here. Approve only after showing the rule and the person's yes in that turn.
- **The ethics gate:** command rules follow `ai_processing` (neuroflow-core → **Integrity markers**). `data: participant` needs `identifiable`, `data: pseudonymised` needs `pseudonymised` or `identifiable`, `data: none` passes unless the watched folder is inside `raw_roots`; a value with `set_by: model` counts as `none`; `ethics: not-applicable` passes. Script rules always run: no model reads the data. Never change `data` to pass the gate.
- **No commits, no pushes:** every run gets `--disallowedTools` for `git push` and `git commit`, rules that allow them do not validate, and glia itself never runs git. Results stay in the working tree for the person to review and commit.
- **No network by default:** no web or MCP tools (`--strict-mcp-config`) unless a rule sets `allow_network`.
- **The kill switch:** `glia.py stop` (or a `STOP` file in `~/.neuroflow/glia/` or `.neuroflow/glia/local/`) ends the running job within seconds and starts no new one.
- **Never** `--bare` (it ignores the login and `CLAUDE_CODE_OAUTH_TOKEN`), never `--dangerously-skip-permissions`, never contacting participants or storing their contact details.

## Example rules

**Intake QC with a script** — the shape above. `scripts/qc/intake_qc.py` is the lab's own script (flat channels, line noise, marker counts) writing a small report to `results/qc/`; glia only starts it when a recording has not changed for five minutes. No model reads the recording, so the ethics gate does not apply.

**A weekly digest with Claude Code:**

```json
{
  "id": "weekly-digest",
  "enabled": true,
  "schedule": {"every": "week", "weekday": "mon", "at": "07:30"},
  "run": {
    "command": "/neuroflow:write-report",
    "prompt": "Write a one-page digest of last week's sessions and decisions to report/digest-latest.md. Do not commit.",
    "allowed_tools": ["Read", "Glob", "Grep", "Write"]
  },
  "data": "none",
  "limits": [{"metric": "turns", "max": 25, "per": "run"}, {"metric": "usd", "max": 1, "per": "run"}]
}
```

## Slash command

`/neuroflow:glia`
