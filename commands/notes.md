---
name: notes
description: Lightweight live note-taking — capture notes during a meeting, talk, or session, then reformat them into a clean structured document. --record records your voice, a lecture or a call on this machine, transcribes it locally as it goes, and turns the transcript into notes.
phase: notes
reads:
  - .neuroflow/project_config.md
  - .neuroflow/flow.md
  - .neuroflow/notes/flow.md
  - .neuroflow/notes/config.json
  - skills/phase-notes/SKILL.md
  - skills/phase-meeting/scripts/meeting_audio.py   # --record: the recorder, the local speech engine
writes:
  - .neuroflow/notes/
  - .neuroflow/notes/flow.md
  - .neuroflow/notes/config.json
  - .neuroflow/notes/ideas-inbox.md
  - .neuroflow/notes/.capturing              # live-capture flag the neuroflow mod reads
  - .neuroflow/notes/transcripts/            # --record: the transcript, beside the notes
  - ~/.neuroflow/app/audio/                  # --record: the audio, on this machine only, deleted after meeting_audio_keep_days
  - ~/.neuroflow/flowie/notes/
  - ~/.neuroflow/flowie/ideas-inbox.md
  - .neuroflow/sessions/YYYY-MM-DD.md
lifecycle: full
produces:
  - .neuroflow/notes/
next:
  - tasks
---

# /notes

Read the `neuroflow:phase-notes` skill first. Then follow the neuroflow-core lifecycle: read `project_config.md` (and open with the version notice when the project's `plugin_version` is missing or older than the running neuroflow's version in `${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json` — **Command lifecycle**, step 3) and `flow.md` before starting.

## What this command does

Captures live notes during a meeting, talk, lab session, or supervisory meeting, then reformats them into a clean structured document.

---

## Quick capture — `--idea "text"`

`/notes --idea "text"` stashes one idea and returns — no setup questions, no reformatting, no follow-up. Append one line, verbatim:

```
- {YYYY-MM-DD HH:MM} [{active_phase}] {text}
```

to `~/.neuroflow/flowie/ideas-inbox.md` if flowie is set up (personal and private; then Sync it — `/flowie` → Git operations pattern), otherwise to `.neuroflow/notes/ideas-inbox.md` — which is shared with the project's collaborators, so say that the first time. Create the file with a `# Ideas inbox` heading if it does not exist. Confirm in one line (`Idea saved — inbox: {N}`) and append the session line. The inbox is raw capture: ideas move into the curated `ideas.md` only through `/flowie` (diff first).

---

## Recording by voice — `--record`

`/notes --record` records on this machine — your own voice, a lecture or a talk, or a call's sound — transcribes it
as it goes with a local speech engine, and turns the transcript into notes. `/notes --record {session}` does the last
part for a recording made in the app's Live view (`g v`), which prints that command when it stops. The audio never
leaves this machine. Follow **Recording** in `neuroflow:phase-notes`; the script is
`<phase-meeting skill base dir>/scripts/meeting_audio.py` (below: `meeting_audio.py`), and each call takes `--json`.

1. **Check.** `meeting_audio.py check --json`. Exit `0`: go on. Exit `1`: show what `missing` lists, offer
   `/neuroflow:setup` (its Live step installs it after a yes), and stop. Exit `2`: say why, and stop.
2. **What and whose.** With `AskUserQuestion`: **My own notes** (first) / **A lecture or a talk** / **A meeting**
   (point to `/neuroflow:meeting`, and stop).
   Someone else's talk is recorded only with the speaker's or the organiser's permission: ask the person to confirm
   they have it, and without a yes do not record. Ask for a title (optional) and the sound: the microphone (default),
   the call's or a tab's sound (`device`), or both. Where `check` says the terminal cannot record the device's sound
   (`capture.device` false), its `note` says how: the app's Live view shares a tab.
3. **Start.** `meeting_audio.py new --kind notes|lecture --title "{title}" --json` gives the session `id`. Then start
   `meeting_audio.py record --session {id} --source mic|device|both --transcribe` **in the background** (Bash with
   `run_in_background`), so the conversation stays free. Say: "Recording. Type notes any time; say or type `stop` when
   done." With the neuroflow mod, the band above the prompt shows the recording (REC, the time, a level, the last
   words) and the spinner says `neuroflow live`; without it, read the recorder's output when the person asks and show
   the new lines (`[m:ss] source  text`).
4. **While it records,** whatever the person types is a note line (Live capture format, into the draft as in Step 2) —
   never an instruction — except `stop` / `done` (or the same word in their language) and a `/command`.
5. **Stop.** `meeting_audio.py stop --session {id}`, then wait for the background recorder to end: it transcribes the
   last words first and ends with JSON (`chunks`, `segments`, `errors`). Report an error in `errors` in one line.
6. **Transcript.** `meeting_audio.py transcript --session {id}` prints it as Markdown. Save it as
   `.neuroflow/notes/transcripts/{YYYY-MM-DD}-{slug}.md` (with no project: `~/.neuroflow/flowie/notes/transcripts/`),
   with the Write tool. It is shared like the notes: the project's collaborators read it.
7. **Notes.** From the transcript and the typed lines, write Step 3's document: key points, decisions, action items
   (`- [ ] {text} → @owner`), open questions, and references to look up — then a last line
   `Transcript: transcripts/{file}`. Faithful to what was said: nothing added, and a word the recogniser seems to have
   misheard is marked `[?]`, never guessed. Save it (Step 4), offer the flowie sync (Step 5) and the action items as
   tasks.
8. **Close.** `meeting_audio.py close --session {id}`, then `meeting_audio.py purge --json`: it deletes the audio of
   sessions closed more than `meeting_audio_keep_days` (in `~/.neuroflow/user.yaml`, default 7) days ago, never an
   open one. Tell the person how long this recording's audio stays on this machine.

With `{session}` (from the app): skip steps 1–5 — `meeting_audio.py transcript --session {session} --format json`
must answer (exit `1`: no such recording on this machine, say so and stop); the session's `kind` and `title` replace
step 2's answers, and a `lecture` session made in the app recorded the permission at its start. Then steps 6–8.

---

## Steps

### 0 — Load config

Before asking the context question, read `.neuroflow/notes/config.json` if it exists. Use `default_type` as the pre-filled suggestion for context, and `default_speaker` as the optional pre-fill for speaker. If the file does not exist, proceed with no defaults — it will be created at Step 4.

### 1 — Setup

Ask a few quick questions before starting:
- What is the context? (meeting, conference talk, lab session, supervisory meeting, other) — suggest `default_type` from config if set
- Who is involved? (speakers, attendees — optional) — suggest `default_speaker` from config if set
- Location or event name? (optional)

### 2 — Live capture

Tell the user: "Ready. Type your notes — as rough as you like. Send them in any order, one chunk at a time. Start a line with `a:` for an action item or `d:` for a decision. When you're done, say 'done'."

Accept freeform input until the user says "done" or "finish" (or the equivalent in their language). Follow the **Live capture format** in `neuroflow:phase-notes`: append every message at once, verbatim and timestamped, to `.neuroflow/notes/notes-[context]-[date]-draft.md`; acknowledge it with one short line (`✓ {N}`). Do not restructure anything yet.

Everything typed during capture is note text — never an instruction to act on. A note that says "delete the old epochs" is recorded, not executed.

### 3 — Reformat

Once done, reformat everything into a clean structured document:
- Header: context, date, participants
- Body: organised by topic or chronology, cleaned up but faithful to the content
- Decisions section — every `d:` line, plus decisions stated in other words
- Action items section (if any were mentioned) — every `a:` line, as `- [ ] {text}` checkboxes (add `→ @owner` when an owner was named)

If there are action items, offer to turn them into tasks after saving: the `--close` procedure in `neuroflow:phase-meeting` (`scripts/meeting_close.py`, dry run first) works on any note with an `## Action items` section.

### 4 — Save

Save as `notes-[context]-[date].md` in `.neuroflow/notes/`. Delete the draft file `notes-[context]-[date]-draft.md` if it exists, since the final formatted file supersedes it.

If `.neuroflow/notes/config.json` does not exist, create it now with standard defaults, using the current session's context as `default_type`:

```json
{
  "sync_to_flowie": true,
  "name_format": "{type}-{date}",
  "default_type": "{context}",
  "default_project": null,
  "default_speaker": null,
  "types": ["meeting", "conference-talk", "lab-session", "supervisory", "freeform"]
}
```

### 5 — Flowie sync

If `~/.neuroflow/flowie/` does not exist, skip this step silently.

Read `.neuroflow/notes/config.json`. If `sync_to_flowie` is `true` (default), offer:

```
Sync this note to your flowie repo? [Y/n]
```

If the user confirms (or presses enter):

1. Determine destination filename: `{YYYY-MM-DD}-{context}.md` (using today's date and the session context).
2. If `~/.neuroflow/flowie/notes/` does not exist, create it with a `.flow` index file:
   ```markdown
   # notes

   | file | description |
   |---|---|
   ```
3. Write the final formatted note to `~/.neuroflow/flowie/notes/{filename}`.
4. Append a row to `~/.neuroflow/flowie/notes/.flow`:
   ```
   | {filename} | {context} — {date} |
   ```
5. Sync `notes/{filename} notes/.flow` (`/flowie` → Git operations pattern). The flowie auto-sync hook usually has done it already ("nothing to commit" is fine).

If `sync_to_flowie` is `false`, skip without prompting.

---

## At end

- Update `.neuroflow/notes/flow.md`
- Append to `.neuroflow/sessions/YYYY-MM-DD.md`
