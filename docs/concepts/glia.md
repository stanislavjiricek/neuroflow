---
title: glia — background runs
---

# glia — background runs

**glia is an optional service on one machine that watches a project's folders and runs fixed recipes when new data
settles — a QC script when a recording lands, a weekly digest on Monday morning. It runs only rules you approved on
that machine, inside limits you set, and it never commits and never pushes.**

Like glial cells beside neurons, it does the upkeep in the background: it does not think up the work. The recipes are
yours; the phase commands and [`/pipeline`](../commands/pipeline.md) still define what the work is. glia only decides
*when* to start it.

---

## What it is

- **Per machine.** You install it for your user on the machine that holds the data (`/neuroflow:glia --install`):
  on Windows your user's `Run` key (it starts at logon under `pythonw`, with no window and without administrator
  rights), a systemd user unit on Linux, a launchd agent on macOS. Install starts it at once and uninstall ends it
  within seconds. A small launcher in `~/.neuroflow/glia/` finds the installed neuroflow plugin each time it starts,
  so a plugin update does not strand it.
- **Per project.** Rules live in the project, in `.neuroflow/glia/rules.json`, shared with the team through git. What
  one machine did with them — approvals, state, runs, logs, `status.json` — stays in `.neuroflow/glia/local/`, which is
  never committed.
- **Two kinds of recipe.** A *script rule* runs a script from the project: no model reads anything, nothing is paid
  for. A *command rule* runs Claude Code headless (`claude -p`) with a fixed prompt, a fixed list of tools and hard
  limits.
- **Separate.** glia is not part of any other neuroflow command, and none of them needs it.

`/neuroflow:glia` shows its state; with the [neuroflow mod](mods.md), a card above the prompt shows it when a session
starts in a glia project (what ran since your last visit, the queue, the running job, rules and limits), a band line
while a job runs, and a toast when one fails. [`/doctor`](../commands/doctor.md) reports whether it is installed and
running, the login and the last error.

## Signing in

glia runs **your own Claude Code CLI with your login** — nothing is shared, and no key is stored by neuroflow.

- A Pro, Max or Team login works for `claude -p`, so a machine where you are logged in to Claude Code can
  run command rules.
- On a machine nobody logs in to interactively (a lab server, a recording PC), `claude setup-token` creates a long-lived
  token (valid for one year) for headless use. Set it as `CLAUDE_CODE_OAUTH_TOKEN` in the environment the service
  starts with.
- glia never uses `--bare`: bare mode ignores the login and `CLAUDE_CODE_OAUTH_TOKEN`.
- glia checks `claude auth status` once a day and warns, in `/glia`, in the mod's card and in `/doctor`, when the login
  expires within a week.

!!! warning "Check your plan's terms"
    glia runs your own Claude Code CLI with your login — check your plan's terms for scheduled use before you set up
    command rules on a machine that runs unattended. Script rules do not use Claude at all.

## Safety

- **Your switch, the rule's switch, this machine's approval.** Nothing runs without `glia: on` in your
  `~/.neuroflow/user.yaml`, `"enabled": true` on the rule, and the rule's fingerprint (sha256) approved on this machine.
  When a teammate changes a rule and you pull, it pauses here until you read it and approve it again.
- **Ethics decides what a model reads.** A command rule follows the project's `ai_processing` approval: on participant
  data it waits until [`/ethics`](../commands/ethics.md) records that the model may read it. Script rules run either
  way. Files under the project's raw-data folders always count as participant data.
- **No commits, no pushes, no network.** Every run is denied `git commit` and `git push`; a rule that allows them is
  refused. Web and MCP tools are off unless a rule says otherwise. Results stay in the working tree for you to review
  and commit.
- **A kill switch.** `/neuroflow:glia --stop` (or a file named `STOP` in `~/.neuroflow/glia/`) ends the running job
  within seconds and starts no new one, until you resume.
- **Once per file.** glia records what it finished; a restart never runs it again, and a job a crash cut short is
  recorded as failed instead of being repeated.
- **Never participants.** glia never contacts participants and never stores their contact details.

## Limits

Any number of limits, each `{metric, max, per, scope, on_hit}`:

| Part | Values |
|---|---|
| metric | `runs`, `turns`, `tokens`, `usd`, `minutes`, `files` |
| per | `run`; `day`, `week`, `month` (calendar, local time); rolling `5h`, `24h`, `7d` |
| scope | `rule`, `project`, `machine` |
| on_hit | `wait` (until the period frees up), `pause` (until you resume), `warn` (run, and tell you) |

You can set them in your `user.yaml` (`glia_limits`, for this machine), in `rules.json` (for the project) or on one
rule — all of them apply. Turns, dollars and minutes are enforced during a run (`--max-turns`, `--max-budget-usd`, a
timeout); the rest between runs. When your plan's own usage limit is reached, glia waits for its reset and keeps the
job queued.

## Related

- [`/neuroflow:glia`](../commands/glia.md) — the command
- [`phase-glia`](../skills/phase-glia/SKILL.md) — the rule format, the limits model and example rules
- [The neuroflow mod](mods.md) — the card, band and toast
