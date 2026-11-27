---
title: /news
---

# `/neuroflow:news`

**What's new in neuroflow: the changes you have not seen yet, read from the installed plugin.**

---

## Usage

| You type | You get |
|---|---|
| `/neuroflow:news` | every version newer than the last news you saw, up to the one installed; the first time, the installed version |
| `/neuroflow:news 0.2.31` | one version |
| `/neuroflow:news --since 0.2.28` | every version after 0.2.28 |
| `/neuroflow:news --all` | the whole [changelog](../changelog.md) |

Each version opens with its **In short** line, and a **Try** line when it has one: the one thing to try first. The
bullets and a link to the version on this site follow. It works anywhere: in a project, outside one, before
[`/neuroflow`](neuroflow.md). It needs no network, because the changelog ships with the plugin.

## The what's-new notice

After an update, neuroflow tells you once that there is news:

- **With the [neuroflow mod](../concepts/mods.md)**, the band above the prompt shows `◌ neuroflow 0.2.32 · what's new — /news`,
  and its `i` key runs `/neuroflow:news`.
- **Without it**, the first neuroflow command of a session opens with one line, the version's **In short**, which
  points to `/neuroflow:news`. When the [version notice](migrate.md) also applies, that comes first.

The notice shows for three days from the installation, at most once per session, and stops as soon as you run
`/neuroflow:news`. Someone new to neuroflow gets no notice: everything is new to them, and the first update after it
shows as usual. Quiet commands such as [`/idk`](idk.md) never show it.

## What it writes

Only your personal layer, `~/.neuroflow/user.yaml`, merged with what is there:

| Key | Written by | Holds |
|---|---|---|
| `news_seen` | `/neuroflow:news`, and once at a new person's first command | the newest version whose news you have seen |
| `news_since` | the notice, only when the installation time cannot be read | the version and the day its notice started (`0.2.32 2026-11-27`) |

No project file changes, and there is no session line.

One script does the work everywhere, for the command, the notice and the mod: `skills/neuroflow-core/scripts/news.py`
(`--json` for machine output; `--state` exits 1 when the notice is due).

## Related

- [Changelog](../changelog.md) — every release on one page
- [`/migrate`](migrate.md) — bring a project, your flowie and the team hive up to date after an update
