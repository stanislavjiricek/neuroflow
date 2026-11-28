---
name: glia
description: glia — always-on agents you deploy on your machines, each with its own repository with its instructions, schedule, inbox, results and heartbeat; makes, deploys and lists them and sends them tasks. The same per-machine service runs a project's approved folder rules (a script or a capped Claude Code run when new data settles or on a schedule). A glia pushes only to its own repository; glia never pushes a project.
phase: utility
reads:
  - .neuroflow/project_config.md
  - .neuroflow/flow.md
  - .neuroflow/ethics/status.md
  - .neuroflow/glia/rules.json
  - .neuroflow/glia/local/status.json
  - ~/.neuroflow/user.yaml
  - ~/.neuroflow/glia/agents.json
  - ~/.neuroflow/glias/
writes:
  - .neuroflow/glia/rules.json
  - .neuroflow/glia/local/
  - .neuroflow/flow.md
  - .neuroflow/sessions/YYYY-MM-DD.md
  - ~/.neuroflow/glia/
  - ~/.neuroflow/glias/
  - ~/.neuroflow/user.yaml
lifecycle: light
next:
  - doctor
  - ethics
---

# /glia

Read the `neuroflow:phase-glia` skill first: it holds the glias' repository and runtime, the rule format, the limits model, the safety rules and examples. The contract (files, `user.yaml` keys, approval, the ethics gate) is in `neuroflow:neuroflow-core` → **glia**. Then follow the neuroflow-core lifecycle: read `project_config.md` (and open with the version notice when the project's `plugin_version` is missing or older than the running neuroflow's version in `${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json` — **Command lifecycle**, step 3) and `flow.md`.

glia: always-on agents you deploy on your machines. Each has its own repository with its instructions, schedule, inbox, results and heartbeat. The same service also runs a project's folder rules. glia is optional and separate from everything else in neuroflow: without it, every command works as before. It runs on one machine for one person, with that person's own Claude Code login, and only the glias that person deployed and the rules they approved on that machine.

In every step below, `glia.py` means `python <phase-glia skill base dir>/scripts/glia.py` (the `skills/phase-glia/` folder of the running neuroflow plugin — neuroflow-core → **The plugin's own files**). Pass `--project <project root>` and `--json`, and read the JSON. Exit codes everywhere: `0` clean, `1` findings (say each one and its fix), `2` usage or runtime error (say the message; usually no project, or Python older than 3.10).

**No `.neuroflow/` here:** the glia modes (`--new`, `--deploy`, `--send`, `--agents`), `--install`, `--uninstall` and `--pause --machine` / `--resume --machine` work without a project; every other mode needs one — say so and offer `/neuroflow`.

`glia.py agent …` takes no `--project`: pass `--json` and read the JSON. Its exit codes: `0` done, `1` a finding (say it and its fix), `2` a usage error — a bad name or id, no such glia, not a glia repository (say the message, fix the argument with the person and run it again).

## Modes

### `/glia` — status (no flag)

With the neuroflow mod active, a bare `/neuroflow:glia` is answered in code: the mod opens the glia pane (rules, queue, recent jobs, limits; its buttons fill the prompt with the matching `/glia` flag) and the steps below do not run. Without the mod:

1. Run `glia.py status --since-seen --project <root> --json`. It writes `.neuroflow/glia/local/status.json`, reports the runs since the person last looked, and marks them seen.
2. No `rules.json` yet (`rule_errors` names it): say this project has no rules and offer `--add`. When the person has glias (`user.yaml` `glias:`, or `glia.py agent list` shows some), add the `--agents` summary; outside a project, show only that.
3. Otherwise show, in this order: since last visit (`since_seen`: done, failed, cost in USD), the running job, the queue (`queued` ready, `settling` still settling), each rule with its state, each limit as `used / max per period (scope, on_hit)`, the login (`auth`), and every line of `attention`, each with its fix.
4. Exit `1` means `attention` is not empty: the states and their fixes are in the skill (**Rule states**). Never approve, resume or install unasked to make a line go away.

### `/glia --new` — a new glia (its repository)

1. Interview the person, one question at a time: its **name** (lower-case letters, digits and hyphens, at most 40, e.g. `glia-nightly`; never a person's name), a one-line **description**, and the **private repository** it gets — they create an empty private repository on their git host first (the glia pushes its results, journal, memory and heartbeat there; neuroflow-core → **Sharing tiers** → Egress). Propose a folder for the source, e.g. `~/glias/{name}`.
2. Run `glia.py agent new --name {name} --dir {folder} --description "{description}" --remote {url}`. It makes `glia.md` (with the default tools and limits — phase-glia → **Glias**), `schedule.json`, `inbox/`, `done/`, `journal/`, `memory.md` and `.gitattributes`, commits and pushes. Exit `0`: go on. Exit `1`: the push failed (`error`) — the repository is made; say why (usually the remote does not exist yet or needs a login), and push it with `/git` once it does. Exit `2`: a bad name, or the folder is not empty — ask again.
3. Write its standing instructions with the person: the body of `glia.md`, in plain English (what it does on its own, how, and what it must never do), its `tools`, `limits`, `data` and `projects`, and its `schedule.json` jobs — the examples in phase-glia → **Glias**. Commit and push them from that folder (`/git`, after their yes).
4. Offer to register it in `~/.neuroflow/user.yaml` `glias:` (`- name: {name}` / `repo: {org/repo or URL}`), merged, never replaced, after the person's yes; the app then shows it and sends it tasks.
5. Offer `--deploy` on the machine where it should run.

### `/glia --deploy` — run a glia on this machine

1. Ask which glia (from `user.yaml` `glias:` or a URL) and which projects it may work in here: for each, its card id (it must also be in the glia's `glia.md` `projects`) and its folder on this machine.
2. After the person's yes: `glia.py agent deploy --name {name} --repo {url} [--project {card}={folder} …]`. Exit `0`: deployed; show `notes` (glia off, the service not installed, a project its `glia.md` does not list) and offer each fix — `glia: on` in `user.yaml`, `--install`. Exit `1`: show each of `errors` (a `glia.md` that does not validate, or a repository of another name) and fix it in the glia's repository with the person. Exit `2`: say the message (a bad name or `--project`, a clone that failed, a folder already in use).
3. To take it off this machine: `glia.py agent undeploy --name {name}` after a yes. Exit `1`: it runs a task now (wait, or `--stop`), or its results could not be pushed and its clone is kept — say which.

### `/glia --send {glia} {task}` — give a glia a task

1. Find the glia's clone: the app's viewer clone `~/.neuroflow/glias/{name}/` when it exists, else its working clone on this machine (`~/.neuroflow/glia/agents/{name}/`). Without either, offer to clone its repository from `user.yaml` `glias:` to `~/.neuroflow/glias/{name}/` (after a yes).
2. Write the task with the person: a one-line title, the instruction, and optionally the project card it is about and an earlier result it answers (`--reply-to {id}`).
3. Run `glia.py agent send --dir {clone} --title "{title}" --body-file {file with the instruction} [--project {card}] [--reply-to {id}]`. The task file goes to the person's own glia repository, so it leaves without a further question (neuroflow-core → **Sharing tiers** → Egress). Exit `0`: say its `id` and that the glia picks it up within a minute when it is alive. Exit `1`: committed but not pushed (`error`); it leaves with the next send or push. Exit `2`: fix the argument.

### `/glia --agents` — the glias and what they do

1. `glia.py agent list` shows the glias deployed on this machine (state, inbox, the running task).
2. For each glia in `user.yaml` `glias:` with a clone here, run `glia.py agent status --dir {clone}` and show: alive or last seen (`heartbeat.at`), its machine, its state and `warning`, what it works on, the inbox, and the newest results with their outcome — the ones that need the person first (`question`, `blocked`), each with its open questions or reason. Exit `1`: the heartbeat could not be fetched (`fetch_error`) — the answer is what the clone already had.
3. A result in a project: its `branch` (`glia/{id}`) waits for review in that project on the glia's machine. To answer a question or unblock a task, offer `--send` with `--reply-to {id}`.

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

- A rule never commits, pushes, opens a pull request or posts anything; its runs cannot (`--disallowedTools` on every run). A glia commits and pushes only in its own repository, and commits a project task's changes only to `glia/{id}`; it never pushes a project or a hive and never commits on the person's branch.
- It never runs a rule that is not enabled, not approved on this machine, or refused by the ethics gate, and never uses `--bare`.
- It never contacts participants and never stores their contact details.

This command writes a session line only when it wrote something (`lifecycle: light`).
