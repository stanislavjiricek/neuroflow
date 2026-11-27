---
name: phase-search
description: Lightweight search skill for the /search command. Instructs the agent to ask the recall index first for memory searches, fall back to flow.md files as a fast index, scope the search by tag (project or memory), and return a concise summary to the main agent.
user-invocable: false
---

# phase-search

Fast, minimal search of the project. Use this skill when running `/search`. Do not do deep exploration — read the index first, search only what is needed, and return a brief summary.

---

## Tag-based scoping

Every search invocation carries a scope tag. Recognise these two tags:

| Tag | Scope | What to search |
|---|---|---|
| `memory` | Inside `.neuroflow/` only | All `.neuroflow/` files: `project_config.md`, `flow.md`, phase subfolders, sessions, reasoning |
| `project` | Outside `.neuroflow/` | Source files, scripts, notebooks, data files, config files in the repo root and subdirectories — everything except `.neuroflow/` |

If no tag is provided, default to `memory` and inform the user.

---

## Search strategy — recall first, flow.md as the index

### For `memory` searches

**Recall first.** Query the recall index (`neuroflow:neuroflow-core` → **Recall index**):

```bash
python <neuroflow-core skill base dir>/scripts/recall.py query "<query>" --scope project --k 8 --json
```

- Exit `0`: the hits are the candidates, best first — each names a `path` (relative to the project root) and a `line`, with its `heading` and a `snippet`. Read the named section of the top hits to confirm each one says what the snippet suggests before you report it; a snippet alone is not a finding. A hit in `reasoning/*.jsonl` is one decision line: quote its statement, not the whole log.
- Exit `1`: the index found nothing. Say so, then run the `flow.md` steps below once — a word the person used may simply not be in the files.
- Exit `2`, or no Python: the index cannot run here (the JSON or the error says why — usually a SQLite without FTS5). Use the `flow.md` steps below.

`--scope project` keeps the search inside this project's memory, as the `memory` tag means. Use `--scope all` only when the person asks about their own notes too (flowie, hive), and never put a flowie hit into a shared file.

**Fallback — the flow.md index:**

1. Read `.neuroflow/flow.md` — this is the root index. Note which phase subfolders exist and their descriptions.
2. For each phase subfolder relevant to the query, read its `flow.md` — this lists the files and their one-line descriptions.
3. If the query term appears in a description or filename in the index, open that specific file for a targeted read.
4. Only read the full content of files that the index points to as relevant — do not read every file.

### For `project` searches

1. Read `.neuroflow/flow.md` first — it lists `output_path` values for each phase, pointing to where scripts, results, and manuscripts live.
2. Use the `output_path` entries to quickly locate the relevant directories.
3. Search those directories for files matching the query (by filename or targeted content search).
4. Do not recurse into directories that are clearly unrelated.

---

## Response format

Return a compact summary, not a full report. Structure:

```
🔍 Search: "<query>" [scope: memory | project]

Found in:
  • <file-path> — <one-line reason why it matches>
  • <file-path> — <one-line reason why it matches>

Summary: <2–4 sentences synthesising what was found>
```

If nothing is found:

```
🔍 Search: "<query>" [scope: memory | project]

No matches found. Checked: <list of flow.md files consulted>

Suggestion: <one-line suggestion — try a different tag, different term, or check if the phase has been started>
```

---

## Rules

- **Be fast**: consult an index — the recall index, else flow.md — before opening any other file. Never open a file that the index does not point to as relevant.
- **Be brief**: the summary is for the main agent, not the user. Keep it to the essential finding.
- **Do not modify anything**: this skill is read-only. Never write to `.neuroflow/` or any project file.
- **Do not recurse blindly**: if the query matches nothing in the recall index or the flow.md indices, report not-found rather than scanning all files.


