---
name: phase-glia
description: Phase guidance for the neuroflow /glia command — the rule format of .neuroflow/glia/rules.json, settle modes, schedule rules, the limits model, rule states, the safety rules and example rules for glia, the optional per-machine background service. Loaded when /glia runs.
user-invocable: false
---

# phase-glia

glia is an optional, per-machine background service. It watches the folders of the projects registered on this machine and runs fixed recipes — a project script, or a capped `claude -p` run — when new data settles, or on a schedule. The contract it keeps (files, `user.yaml` keys, approval, the ethics gate, never commit or push) is in `neuroflow:neuroflow-core` → **glia**; this skill is the working detail. The one executable home of every rule below is `scripts/glia.py` (`--help` lists its subcommands); `/glia` (`commands/glia.md`) says how to run each mode.

## Overlap audit

Recorded when glia was added (neuroflow-develop → overlap audit):

- **`/pipeline`** runs a planned sequence of neuroflow commands, one step per invocation, in a session with a person. **The phase commands** define the work itself. glia defines neither: it is a **trigger** — "when this data has settled, run that recipe" — outside any session. A glia command rule usually starts a phase command (`/neuroflow:data …`) with a fixed prompt.
- **`/autoresearch`** improves one artifact in a loop inside a session; glia does not iterate on a result.
- **`/loop` and cloud scheduled tasks** (Claude Code's own) run a prompt on a timer in a session or in the cloud; glia runs on the machine that holds the data, starts on data arriving, keeps state per file, and applies neuroflow's ethics gate and limits.
- **The mod** shows glia's state; it never runs jobs.

Conclusion: no existing command, skill or agent covers more than half of glia's scope (watching folders, settle detection, per-machine approval, limits across runs), so it is its own command and skill.

## Rules — `.neuroflow/glia/rules.json`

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
| `run.command` + `prompt` + `allowed_tools` | a Claude Code run: `claude -p "<command> <prompt>"` with exactly these tools; each Bash entry has a pattern (`Bash(python scripts/qc/*)`), never bare `Bash`, `Bash(*)` or `Bash(git:*)` |
| `allow_network` | `true` lets a command rule list web or MCP tools; absent, glia allows none |
| `runs_on` | the `glia_host` label of the one machine that runs it; absent, any machine where the rule is approved |
| `rerun_on_change` | run again when a done file or folder changes; default `false` |
| `data` | what the run reads: `participant` (default for watch rules), `pseudonymised`, or `none` (default for schedule rules) — the ethics gate reads it |
| `timeout_minutes` | a hard stop for one run (default 60) |
| `limits` | this rule's own limits (below) |

`glia.py validate` checks all of it; unknown keys are errors (a typo would otherwise be ignored silently). A file with `glia_schema` above 1 was written by a newer neuroflow: do not edit it — update neuroflow.

**Idempotence.** `.neuroflow/glia/local/state.json` records each file or folder (by a fingerprint of its paths, sizes and times) and each schedule slot once its job finished — `done`, `failed` or `limit`. A restart never runs them again; a failed one waits for `glia.py resume --retry-failed`. A job a crash interrupted is recorded as failed, never silently rerun: its side effects are unknown.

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
