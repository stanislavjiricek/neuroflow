---
title: Upgrading
---

# Upgrading

When a new version of neuroflow is installed, run one command in each project:

```
/neuroflow:migrate
```

It brings everything neuroflow keeps up to the version you run, level by level:

1. **The project** — `.neuroflow/` to the current memory contract: the `project_config.md` frontmatter, reasoning logs as JSON Lines, the merge-safe `.gitattributes` and local-only `.gitignore` lines, the instruction block in `.claude/CLAUDE.md`, and the neuroflow version the project is now up to date with.
2. **Your flowie** — your private repository is pulled and checked against the current formats; what is out of date (task files in an older form, a task whose `project:` names a repository instead of the project's card, a copy of a team task that becomes a [pointer](commands/tasks.md#pointer-tasks), a missing `.gitignore` line) is updated, committed and pushed to your repository. Changes you have not synced yet do not hold it back: it offers to sync them first, or leaves them uncommitted and out of the migration (if the plan has to change one of those files, it asks first).
3. **The team hive** — the hive is pulled and checked the same way, around any changes still waiting in your copy, which it never commits unless you agree. Anything that would change the shared hive is pushed only after your yes.

It shows the plan first and writes nothing until you agree. Running it a second time finds nothing to do.

Everyone who updates runs it once, even when a teammate has already brought the project up to date: then it finds the project current and checks only your flowie and the hive.

## How you find out

`project_config.md` records the neuroflow version the project was last brought up to date to (`plugin_version`). Only the setup of a new project and `/neuroflow:migrate` write it — switching phases or any other command leaves it alone, and it never goes down. When the installed version is newer, the first neuroflow command in each session says so in one line, until the project is migrated:

> neuroflow 0.2.22 is installed; this project is on 0.2.21 — run /neuroflow:migrate to bring the project, your flowie and the team hive up to date.

With the [neuroflow mod](concepts/mods.md), the same line stays in the band above the prompt until the project is migrated.

The notice reads the shared `project_config.md`, so once a teammate has migrated the project and pushed it, it no longer appears for you. Run `/neuroflow:migrate` once after your own update anyway: your flowie is yours to bring up to date.

What changed is one command away: for three days after an update, neuroflow says so once per session, and [`/news`](commands/news.md) shows every change since the version you last saw, with a link to the release's What's new video.

### When a newer neuroflow is out

neuroflow also tells you when a newer version is published than the one you run. At the first neuroflow command in each session it asks GitHub for the version in neuroflow's public `plugin.json` — one read; nothing about you or your project is sent — and, when that version is newer, says so in one line, after the line above when both apply:

> neuroflow 0.2.36 is out; you run 0.2.35 — /neuroflow:migrate --update installs it, then reload and migrate.

With the [neuroflow mod](concepts/mods.md#updating-neuroflow-from-the-band), which also checks as a terminal session starts, the band above the prompt shows `↑ neuroflow 0.2.36 is out — you run 0.2.35`, and `u` takes you through the update ([below](#updating-the-plugin)). Offline, or when GitHub does not answer in a few seconds, it says nothing. `update_check: off` in your `~/.neuroflow/user.yaml` turns the check off, and so do Claude Code's own `DISABLE_UPDATES`, `DISABLE_AUTOUPDATER` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`. A development copy (neuroflow loaded from a git checkout) is never checked: you update it with `git pull`.

### Migrating on its own

If you would rather not type `/neuroflow:migrate` yourself, set `auto_migrate: on` in your `~/.neuroflow/user.yaml`. In a project on an older neuroflow, `/neuroflow:migrate` then starts first — with the mod as a terminal session starts, otherwise at your first neuroflow command — and still shows its plan and asks before it writes anything. It is off by default: `/neuroflow:migrate` asks you once at its end whether you want it, and the [app](commands/app.md)'s Settings has the same switch. It never starts in a run nobody watches (`claude -p`, CI, a glia, a schedule).

## Updating the plugin

**With the neuroflow mod**, it is one key. When the band shows that a newer neuroflow is out, press ^X Tab, then `u`. Claude Code's question dialog asks first, with *Not now* on top; on *Update*:

1. Claude Code installs the new version (`claude plugin update neuroflow@neuroflow`), while the band shows `↻ updating neuroflow to 0.2.36…`;
2. the plugins reload: the mod runs `/reload-plugins`; when Claude Code does not let it, a message asks you to press `u` on the band, which puts `/reload-plugins` in the prompt, or to type it (restarting Claude Code does the same);
3. `/neuroflow:migrate` starts with the new version, in the project where you said yes, and shows its plan before it writes anything.

If the update does not run, a short message says why and the notice stays. If the marketplace you installed neuroflow from does not offer the new version yet, nothing is installed: the band says so and does not offer that version again (a newer one shows again). While the band is on, the dashboard's now tab has the same update row (Enter, then your yes); with `band: off` the mod does not check.

**Without the mod**, or whenever you like, type:

```
/neuroflow:migrate --update
```

It installs the newest version through Claude Code, then asks you to run `/reload-plugins` (or restart Claude Code) and `/neuroflow:migrate`, so the migration runs with the new version's rules. When the update cannot run — the `claude` command is not on your PATH, you are offline, or the marketplace asks you to approve a command — it says why and migrates with the version you run. When the marketplace you installed neuroflow from does not offer the new version yet, it says so and does the same.

neuroflow 0.2.22 and later need Claude Code 2.1.271 or later: older versions cannot load the plugin, because its settings offer fixed choices (`userConfig` options). If yours is older, update Claude Code first — see [System requirements](installation.md#system-requirements).

Claude Code updates a plugin by itself only when auto-update is on for its marketplace, and for a marketplace you added yourself, such as neuroflow's, it is off by default. Turn it on in `/plugin` → **Marketplaces** → `neuroflow` → **Enable auto-update**: a new version is then fetched after a session starts and loads in the next one. When Claude Code has already installed the new version this way, the band's `u` goes straight on to the reload and the migration.

**By hand**, open `/plugin` → **Installed** → `neuroflow` → **Update now**, or run in your shell:

```
claude plugin marketplace update neuroflow
claude plugin update neuroflow@neuroflow
```

`/plugin marketplace update neuroflow` on its own only refreshes the catalog; the installed plugin stays as it was. Then run `/reload-plugins` (or restart Claude Code) and `/neuroflow:migrate` in your projects. What changed in each version is in the [changelog](changelog.md).
