---
name: news
description: What's new in neuroflow — the changelog entries you have not seen yet, one version's (/news 0.2.31), or all of them (--all), read from the installed plugin. Ends the what's-new notice for this version.
phase: utility
reads:
  - ~/.neuroflow/user.yaml
  - skills/neuroflow-core/scripts/news.py
  - docs/changelog.md                 # the installed plugin's own copy
writes:
  - ~/.neuroflow/user.yaml            # news_seen only, merged: every other line stays
lifecycle: light
argument-hint: "[version] [--since X.Y.Z] [--all]"
---

# /news

Shows what changed in neuroflow, from the changelog that ships with the installed plugin — no network. The same
entries are on the documentation site's Changelog page.

## Step 0 — no project needed

`/news` reads and writes only the plugin's own files and your personal layer (`~/.neuroflow/user.yaml`), so it runs the
same in a project, outside one, and before `/neuroflow`. It skips the what's-new notice of the lifecycle
(`neuroflow:neuroflow-core` → **Command lifecycle**, step 3): it is what the notice points to. The version notice still
opens the reply when the project is behind.

## Step 1 — the entries

Run the script from the plugin (`neuroflow:neuroflow-core` → **The plugin's own files**), with `--mark-seen`:

| You typed | Run |
|---|---|
| `/news` | `python "${CLAUDE_PLUGIN_ROOT}/skills/neuroflow-core/scripts/news.py" --mark-seen` — the versions newer than the last news you saw, up to the installed one; the installed version's entry the first time |
| `/news 0.2.31` | `… news.py --version 0.2.31 --mark-seen` |
| `/news --since 0.2.28` | `… news.py --since 0.2.28 --mark-seen` |
| `/news --all` | `… news.py --all --mark-seen` |

- **Exit 0:** show the output. Each entry opens with its **In short** line and, when there is one, a **Try** line —
  keep both first and word for word. A release with a What's new video has a **Watch** line with its link: keep it
  right after **In short**. Then the bullets, shortened where an entry is long, and the link to the entry on
  the site. Links already point at the documentation site.
- **Exit 1:** nothing matched. Say so in one line — "nothing new since 0.2.31" or "the changelog has no 0.1.99" — and
  offer `/neuroflow:news --all`.
- **Exit 2:** the script could not run (usually no Python 3.10+, or a damaged install). Say why in one line and point
  to the Changelog page of the documentation site.

`--mark-seen` records `news_seen` (the installed version) in `~/.neuroflow/user.yaml`, merged: every other line stays
as it is. That ends the what's-new notice — on the band and at command starts — until the next update. It writes
nothing else: no project file, no session line.

## Step 2 — one line to end

Close with one line that fits what the person may want next: `/neuroflow:news --all` for the history, or the command a
**Try** line names.
