---
title: glia — always-on agents
---

# glia — always-on agents

**glia: always-on agents you deploy on your machines. Each has its own repository with its instructions, schedule,
inbox, results and heartbeat.** A glia does what its standing instructions say, runs its jobs on a schedule and works
the tasks you send it — on the machine that holds the data, inside limits you set. You talk to it through git: no SSH,
no open port.

Like glial cells beside neurons, a glia does the upkeep in the background. You can have many, spread over your
machines. The same service also runs a project's **rules** — a QC script when a recording lands, a weekly digest on
Monday morning — which work as before.

---

## Set up a glia in four steps

1. **Make its repository.** Create an empty private repository on your git host, then run
   [`/neuroflow:glia --new`](../commands/glia.md). It writes `glia.md` (who it is and its standing instructions),
   `schedule.json`, `inbox/`, `done/`, `journal/` and `memory.md`, and pushes them. Write its instructions in plain
   English with Claude.
2. **Deploy it on the machine.** On the machine where it should run (a lab server, a recording PC), run
   `/neuroflow:glia --deploy`: it clones the repository there, with the projects it may work in, and the glia service
   picks it up (`glia: on` in your `~/.neuroflow/user.yaml` and `/neuroflow:glia --install`, as for rules).
3. **Register it in `user.yaml`.** Add it to `glias:` in your `~/.neuroflow/user.yaml` on the machines you work from,
   so the [app](../commands/app.md) shows it and sends it tasks:

    ```yaml
    glias:
      - name: glia-nightly
        repo: alice/glia-nightly
    ```

4. **Send it a task.** From the app, or with `/neuroflow:glia --send glia-nightly "Summarise last night's QC"`. Within a
   minute it starts; the result comes back as `done/{id}.md` in its repository, and `/neuroflow:glia --agents` (or the
   app's **Glias**) shows it.

## What a glia is

| In its repository | What |
|---|---|
| `glia.md` | its name, description, tools, limits, the data it may read and the projects it may work in; the body is its standing instructions, read into every run |
| `schedule.json` | jobs by the hour, day, week or month (`"every": "day", "at": "02:30"`) |
| `inbox/` | one file per task you send; the glia removes it when it is done |
| `done/` | one result per task: the outcome (`review`, `meeting`, `followup`, `blocked`, `question`), a summary, open questions, follow-up tasks |
| `journal/` | one line per thing it did, by month |
| `memory.md` | its own long-lived notes |
| heartbeat | a small file it pushes every minute: alive, on which machine, idle or working on what, how many tasks wait |

A glia is **alive** while its heartbeat is under three minutes old. Its repository is yours and private; examples of a
`glia.md` and a `schedule.json` are in the [`phase-glia` skill](../skills/phase-glia/SKILL.md).

## How it runs

Every minute (it pulls every 30 seconds), the glia service on each machine goes through the glias deployed there:
it pulls, sends the heartbeat, runs the schedule jobs that are due — one run per slot; a machine that was off does not
catch up — and then the oldest task in the inbox, one at a time. A run is your own Claude Code (`claude -p`) with the
glia's instructions, its memory, its last journal lines and the task. The result, a journal line and the finished task
go back to its repository in one commit.

- **Without a project**, it works in a scratch folder of its own on that machine.
- **In a project** (one its `glia.md` lists and the deployment maps to a folder), it works in a separate git worktree
  on the branch `glia/{id}`, never on your branch. The glia commits its changes there and never pushes the project:
  you review the branch on that machine.

## Project rules

A project's rules live in `.neuroflow/glia/rules.json`, shared with the team through git: what to watch, when the data
is complete, and what runs. What one machine did with them — approvals, state, runs, logs, `status.json` — stays in
`.neuroflow/glia/local/`, which is never committed.

- **Two kinds of recipe.** A *script rule* runs a script from the project: no model reads anything, nothing is paid
  for. A *command rule* runs Claude Code headless (`claude -p`) with a fixed prompt, a fixed list of tools and hard
  limits.
- **Per machine.** Each machine approves each rule; a rule someone changed and you pulled pauses until you approve it
  again there.

## The service

You install it for your user on each machine that runs glias or rules (`/neuroflow:glia --install`): on Windows your
user's `Run` key (it starts at logon under `pythonw`, with no window and without administrator rights), a systemd user
unit on Linux, a launchd agent on macOS. Install starts it at once and uninstall ends it within seconds. A small
launcher in `~/.neuroflow/glia/` finds the installed neuroflow plugin each time it starts, so a plugin update does not
strand it. glia is separate: no other neuroflow command needs it.

`/neuroflow:glia` shows its state; with the [neuroflow mod](mods.md), a card above the prompt shows a project's rules
when a session starts in a glia project, a band line while a job runs, and a toast when one fails.
[`/doctor`](../commands/doctor.md) reports whether it is installed and running, the login and the last error.

## Signing in

glia runs **your own Claude Code CLI with your login** — nothing is shared, and no key is stored by neuroflow.

- A Pro, Max or Team login works for `claude -p`, so a machine where you are logged in to Claude Code can run glias
  and command rules.
- On a machine nobody logs in to interactively (a lab server, a recording PC), `claude setup-token` creates a long-lived
  token (valid for one year) for headless use. Set it as `CLAUDE_CODE_OAUTH_TOKEN` in the environment the service
  starts with.
- glia never uses `--bare`: bare mode ignores the login and `CLAUDE_CODE_OAUTH_TOKEN`.
- glia checks `claude auth status` once a day and warns — in `/glia`, in a glia's heartbeat, in the mod's card and in
  `/doctor` — when the login expires within a week.

!!! warning "Check your plan's terms"
    glia runs your own Claude Code CLI with your login — check your plan's terms for scheduled use before you deploy a
    glia or set up command rules on a machine that runs unattended. Script rules do not use Claude at all.

## Safety

- **Your switch, and your deployment or approval.** Nothing runs without `glia: on` in your `~/.neuroflow/user.yaml`.
  A glia runs only on a machine where you deployed it; a rule only when it is enabled and approved on that machine.
- **Ethics decides what a model reads.** In a project, a glia's task and a command rule follow the project's
  `ai_processing` approval: on participant data they wait until [`/ethics`](../commands/ethics.md) records that the
  model may read it (a glia's task ends `blocked` and says why). Script rules run either way. Files under the project's
  raw-data folders always count as participant data.
- **What leaves.** A glia pushes only to its own repository — results, journal, memory and heartbeat — and it never
  pushes a project or a hive and never commits on your branch. Your app pushes task files into it. That repository is
  your own private one, set up on purpose, so this needs no question each time, like your flowie. Rules never commit
  or push at all.
- **No commits by the model, no network.** Every run is denied `git commit` and `git push`; a rule or `glia.md` that
  allows them is refused. Web and MCP tools are off for glias, and for rules unless a rule says otherwise.
- **A kill switch.** `/neuroflow:glia --stop` (or a file named `STOP` in `~/.neuroflow/glia/`) ends the running job or
  task within seconds and starts no new one, until you resume; a glia's heartbeat then says `stopped`.
- **Once.** glia records what it finished; a restart never runs it again, and a run a crash cut short is recorded as
  failed (for a glia: `blocked`, interrupted) instead of being repeated.
- **Never participants.** glia never contacts participants and never stores their contact details. Keep participant
  data out of a glia's answers and memory: both are pushed to its repository.

## Limits

Any number of limits, each `{metric, max, per, scope, on_hit}`:

| Part | Values |
|---|---|
| metric | `runs`, `turns`, `tokens`, `usd`, `minutes`, `files` |
| per | `run`; `day`, `week`, `month` (calendar, local time); rolling `5h`, `24h`, `7d` |
| scope | `rule`, `project`, `machine` |
| on_hit | `wait` (until the period frees up), `pause` (until you resume), `warn` (run, and tell you) |

You can set them in your `user.yaml` (`glia_limits`, for this machine — they bind glias too), in a glia's `glia.md`,
in `rules.json` (for the project) or on one rule — all that bind a run apply. Turns, dollars and minutes are enforced
during a run (`--max-turns`, `--max-budget-usd`, a timeout); the rest between runs. When your plan's own usage limit
is reached, glia waits for its reset and keeps the task or job queued.

## Related

- [`/neuroflow:glia`](../commands/glia.md) — the command
- [`phase-glia`](../skills/phase-glia/SKILL.md) — a glia's repository and runtime, the rule format, the limits model and examples
- [The neuroflow app](../commands/app.md) — sends tasks to your glias and shows their heartbeat and results
- [The neuroflow mod](mods.md) — the card, band and toast
