---
title: /glia
---

# `/neuroflow:glia`

**Background automation for one project on one machine: glia watches the project's folders and runs fixed, approved
recipes — a script, or a capped Claude Code run — when new data settles or on a schedule. It never commits and never
pushes.**

glia is optional. Nothing else in neuroflow needs it. What it is, how it signs in and how it stays safe:
[glia — background runs](../concepts/glia.md).

---

## Modes

| Command | What it does |
|---|---|
| `/neuroflow:glia` | Status: what ran since you last looked (done, failed, cost), the running job, the queue, each rule's state, the limits and what they have used, the login, and anything that needs you |
| `--add` | An interview for a new rule — what to watch, when data is complete, what runs, on which machine, with which limits — then the approval and a test run on one existing file |
| `--edit {rule}` | Change a rule; it runs again only after you approve it again |
| `--disable {rule}` | Keep a rule in the file but stop it everywhere |
| `--approve [rule]` | Approve a new or changed rule on this machine, after reading it |
| `--pause` / `--resume [rule]` | Pause or resume a rule, the project, or (`--machine`) every project on this machine |
| `--budget` | The limits, where each is set, and what they have used |
| `--logs [job]` | The last runs, or one job's log |
| `--stop` | The kill switch: the running job ends within seconds, no new one starts |
| `--install` / `--uninstall` | Register or remove the service for your user, no administrator rights needed: the `Run` key at logon (Windows, no window), a systemd user unit (Linux), a launchd agent (macOS). Install starts it at once; uninstall ends it within seconds |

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

The full format, the limits and example rules: the [`phase-glia` skill](../skills/phase-glia/SKILL.md).

## Who decides

- **You turn it on** for yourself: `glia: on` in `~/.neuroflow/user.yaml`.
- **The team writes the rules**, in the shared file.
- **Each machine approves each rule.** A rule someone changed and you pulled pauses until you approve it again.
- **Ethics decides what a model may read.** A rule that runs Claude Code on participant data waits for the project's
  `ai_processing` approval ([`/ethics`](ethics.md)); a script rule runs either way.

## Related

- [glia — background runs](../concepts/glia.md) — the login, plan terms, safety and limits
- [`/pipeline`](pipeline.md) — a planned sequence of commands, run with you in a session
- [`/doctor`](doctor.md) — reports whether glia is installed and running, the login and the last error
