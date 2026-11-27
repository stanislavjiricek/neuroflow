---
name: glia
description: Background automation for a project — glia, an optional per-machine service, watches the project's folders and runs fixed, approved recipes (a script or a capped Claude Code run) when new data settles or on a schedule. Shows status; adds, edits, approves, pauses and limits rules; installs the service. It never commits and never pushes.
phase: utility
reads:
  - .neuroflow/project_config.md
  - .neuroflow/flow.md
  - .neuroflow/ethics/status.md
  - .neuroflow/glia/rules.json
  - .neuroflow/glia/local/status.json
  - ~/.neuroflow/user.yaml
writes:
  - .neuroflow/glia/rules.json
  - .neuroflow/glia/local/
  - .neuroflow/flow.md
  - .neuroflow/sessions/YYYY-MM-DD.md
  - ~/.neuroflow/glia/
  - ~/.neuroflow/user.yaml
lifecycle: light
next:
  - doctor
  - ethics
---

# /glia

Read the `neuroflow:phase-glia` skill first: it holds the rule format, the limits model, the safety rules and example rules. The contract (files, `user.yaml` keys, approval, the ethics gate) is in `neuroflow:neuroflow-core` → **glia**. Then follow the neuroflow-core lifecycle: read `project_config.md` (and open with the version notice when the project's `plugin_version` is missing or older than the running neuroflow's version in `${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json` — **Command lifecycle**, step 3) and `flow.md`.

glia is optional and separate from everything else in neuroflow: without it, every command works as before. It runs on one machine for one person, with that person's own Claude Code login, and only rules that person approved on that machine.

In every step below, `glia.py` means `python <phase-glia skill base dir>/scripts/glia.py` (the `skills/phase-glia/` folder of the running neuroflow plugin — neuroflow-core → **The plugin's own files**). Pass `--project <project root>` and `--json`, and read the JSON. Exit codes everywhere: `0` clean, `1` findings (say each one and its fix), `2` usage or runtime error (say the message; usually no project, or Python older than 3.10).

**No `.neuroflow/` here:** `--install`, `--uninstall` and `--pause --machine` / `--resume --machine` work without a project; every other mode needs one — say so and offer `/neuroflow`.

## Modes

### `/glia` — status (no flag)

With the neuroflow mod active, a bare `/neuroflow:glia` is answered in code: the mod opens the glia pane (rules, queue, recent jobs, limits; its buttons fill the prompt with the matching `/glia` flag) and the steps below do not run. Without the mod:

1. Run `glia.py status --since-seen --project <root> --json`. It writes `.neuroflow/glia/local/status.json`, reports the runs since the person last looked, and marks them seen.
2. No `rules.json` yet (`rule_errors` names it): say glia is not set up in this project and offer `--add`.
3. Otherwise show, in this order: since last visit (`since_seen`: done, failed, cost in USD), the running job, the queue (`queued` ready, `settling` still settling), each rule with its state, each limit as `used / max per period (scope, on_hit)`, the login (`auth`), and every line of `attention`, each with its fix.
4. Exit `1` means `attention` is not empty: the states and their fixes are in the skill (**Rule states**). Never approve, resume or install unasked to make a line go away.

### `/glia --add` — a new rule (interview plus a test run)

1. Read `rules.json` if it exists. Interview the person, one question at a time, fixed choices through `AskUserQuestion`:
   - **What starts it:** new data in a folder (`watch` + `pattern`), or a time (`schedule`).
   - **When the data is complete:** quiet for N seconds per file, quiet for N seconds per folder, or a marker file such as `.done` that the recording software or the person writes.
   - **What runs:** a script in the project (preferred — deterministic, no model, no cost), or a Claude Code run: a command or prompt and the tools it may use, each Bash tool with a pattern.
   - **Which data it reads** (`data`: `participant`, `pseudonymised` or `none`) — and check the ethics gate now (step 3).
   - **Which machine** (`runs_on`): this machine's `glia_host` from `~/.neuroflow/user.yaml`. When it has none, propose a short label (`lab-pc`, never a person's name) and write it there after the person's yes (merge, never replace).
   - **Limits:** propose the skill's defaults (**Limits** → Defaults) and let the person change them.
   - **Rerun when the data changes** (`rerun_on_change`), default no.
2. Write the rule into `.neuroflow/glia/rules.json` with `"enabled": true` (create the file with `"glia_schema": 1` when it is new). Run `glia.py validate`. Exit `1`: fix each named error with the person and validate again.
3. For a Claude Code run, `glia.py status` shows the rule as `refused` when the project's `ai_processing` does not let the model read that data (neuroflow-core → **glia**, the ethics gate). Then offer a script rule instead, or `/ethics` to record the approval — never change `data` to get past the gate.
4. Show the whole rule as JSON and ask for the approval on this machine. After the person's yes: `glia.py approve --rule <id>`. Exit `1`: the file has errors, nothing was approved.
5. **Test run** on one existing file: list candidates with `glia.py scan --dry-run` (or any file the pattern matches), let the person pick one, then `glia.py run --rule <id> --unit <project-relative path>`. It runs now, settled or not, on this machine even when `runs_on` names another, and marks that unit done. Exit `0`: show the outcome and the log (`glia.py logs <job>`). Exit `1`: show the error from `glia.py logs <job>`, adjust the rule with the person, validate and approve again, and offer another test run.
6. If `user.yaml` has no `glia: on`, offer to set it (after a yes); if `status` shows the service is not installed, offer `--install`.
7. Add a `glia/` row to `.neuroflow/flow.md` if it has none, and a session line.
8. `rules.json` is shared: say that it reaches collaborators only when the person commits it (`/git`), and that every other machine runs it only after its own approval there.

### `/glia --edit {rule}`

Show the rule, change what the person asks for, run `glia.py validate` (exit `1`: fix and repeat), then ask for the approval again and run `glia.py approve --rule <rule>` after the yes. An edited rule does not run until it is approved again; say so. Offer a test run as in `--add` step 5.

### `/glia --disable {rule}`

Set `"enabled": false` on the rule in `rules.json` and run `glia.py validate`. A disabled rule stays in the file for the team; to delete it, remove it from the file after the person's yes. Committing the change is the person's (`/git`).

### `/glia --approve [rule]`

For a rule `status` shows as `changed` or `unapproved`: show the rule as JSON, and for `changed` what differs from what was approved (`git log -p -- .neuroflow/glia/rules.json` shows who changed it). Approve only after the person's yes in this turn: `glia.py approve --rule <rule>` (or `--all` after a yes to the whole list). Exit `1`: the file has errors and nothing was approved.

### `/glia --pause [rule]` and `/glia --resume [rule]`

`glia.py pause --rule <rule>` pauses one rule; without `--rule` the whole project; `--machine` every project on this machine. `glia.py resume` takes the same arguments; `resume` without `--rule` also lifts the project's kill switch, and `resume --machine` the machine's and a usage-limit wait. `--retry-failed` lets failed units run again. Exit `0`: say what changed.

### `/glia --budget`

Run `glia.py status --json` and show `limits` (used, max, period, scope, `on_hit`, and where each limit is set). To change one, edit it where it lives — `glia_limits` in `~/.neuroflow/user.yaml` (this person, every project on this machine), `limits` in `rules.json` (the project, shared) or a rule's own `limits` — then `glia.py validate`. A change in `rules.json` changes the approval hash of every rule: approve them again after the person's yes.

### `/glia --logs [job]`

`glia.py logs` lists the last 20 runs; `glia.py logs <job>` prints one job's log. Exit `2`: no such job. Logs stay on this machine.

### `/glia --stop`

The kill switch: `glia.py stop` (every project on this machine) or `glia.py stop --project <root>` (this one). A running job is ended within seconds and no new one starts until `/glia --resume` (`--machine` for the machine's). Run it at once when the person asks — no confirmation needed to stop.

### `/glia --install` and `/glia --uninstall`

1. Show what will happen first: `glia.py install --dry-run` prints the registration (on Windows the per-user `Run` key, started at logon under `pythonw` with no window and no administrator rights; a systemd `--user` unit on Linux; a launchd agent on macOS) and the files it writes. Install only after the person's yes: `glia.py install`; it also starts the service at once. Exit `1`: say which step failed and its message.
2. Say that the service runs the person's own Claude Code with their login, that scheduled use is subject to their plan's terms, and point to `docs/concepts/glia.md` (login, `claude setup-token`, limits).
3. `glia.py uninstall` removes the registration and the launcher (after a yes); the running service ends within seconds; `glia.py uninstall --project <root>` only stops watching this project on this machine.

## What glia never does

- It never commits, pushes, opens a pull request or posts anything; its runs cannot (`--disallowedTools` on every run).
- It never runs a rule that is not enabled, not approved on this machine, or refused by the ethics gate, and never uses `--bare`.
- It never contacts participants and never stores their contact details.

This command writes a session line only when it wrote something (`lifecycle: light`).
