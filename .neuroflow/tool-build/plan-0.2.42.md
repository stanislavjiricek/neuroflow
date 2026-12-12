# neuroflow 0.2.42 — meetings by voice that keep up (plan, 2026-12-12)

Branch `next-version`. Source: the open issues #303, #304, #305 and the maintainer's requests in the session that
started this plan (smart naming of the people heard; changing a name or who said a line in the live transcript;
everything configurable). Each step is small, tested on its own, and checked off here when done.

**Both surfaces, always.** Every step below works in Claude Code (the terminal, with and without the mod) and in the
neuroflow app, from the same scripts and files; a step is done only when both show it.

## A. Windows: a reader never ends a recording (#304)

- [x] A1 `meeting_audio.write_json`: the replace is tried again for half a second while a reader holds the file;
      `best_effort` for the status file (`live.json`), raised for every other write; unique temporary names.
- [x] A2 The recorder's heartbeat writes best effort; the live transcriber survives a passing file error and tries
      again with the next chunk instead of stopping.
- [x] A3 The same retry where other processes read often: `app_data.write_json_atomic`, the request log compaction
      in `app_server`, `meeting_series.write_text` (the meeting file the pane reads).
- [x] A4 Tests: a held `live.json` during a whole recording; retry then success; best effort vs. raise.

## B. The terminal meeting keeps up while it records (#303)

- [x] B1 The digest reaches the meeting file as it is made: the extractor's bullets go into `## Notes` live, through
      the one writer of the meeting file, never racing a typed line.
- [x] B2 The mod's meeting pane follows the recording on its own: recording state and time, the last words, the
      digest under the current item, the proposals waiting.
- [x] B3 Proposals in the pane: accept, dismiss, owner — the same path as a typed line, so undo works.
- [x] B4 The prose (phase-meeting, By voice; commands/meeting.md) says what is written live and what waits for a yes.

## C. Meetings by voice understand requests (#305)

- [x] C1 A request said to neuroflow becomes a proposal at once (a task: text, owner from the speaker or the
      roster, due), its missing part asked for; the question path answers only real questions.
- [x] C2 Spoken answers switch off and on in the meeting view; one per-machine setting shared with `/live --voice`.
- [x] C3 No wake word needed, by choice: a per-machine `wake` setting — `name` (default) or `context` (the model
      decides from the words whether they were meant for neuroflow) — in meetings, the app's ring and `/live`;
      the consent text says that in `context` every utterance goes to the reader.
- [x] C4 Proposals stack up in Actionable and stay until handled, each with accept, edit, dismiss and owner.
- [x] C5 The agenda position explains itself (no bare "Before the agenda"; a meeting without an agenda says so) and
      follows the conversation, not only a spoken "next".
- [x] C6 A final pass before the close: the whole transcript read once more for tasks and decisions the live
      extractor missed, offered as proposals before the meeting closes.

## D. The people heard, by name

- [x] D1 Smart naming: never `S1`/`S2` on screen. A voice is named as soon as context tells — a self-introduction,
      a name said to someone and that voice answering, the roster, a voice profile; until then "a voice nobody
      named yet" with the roster's likeliest guess marked as a guess. Names follow every earlier line at once.
- [x] D2 In the live transcript: rename a person (every line of that voice), and change who said one line. Both
      written to the session (the corrections the extractor already honours), both shown everywhere at once.
- [x] D4 Ask when unsure: a voice still unnamed after it has spoken a few times gets a question in the panel —
      "Who is this? (said: '…')" with the roster's names — answered by a tap or aloud ("that is Dana"); the answer
      renames every line of that voice at once. Every name and every line stays correctable afterwards, during the
      meeting and after it, and the transcript, the digest and the proposals follow.

- [x] D3 Voice profiles easy to choose, never taken unasked: a profile is learned only with the person's own consent
      file in the hive (unchanged: it identifies a person). Today nobody finds that switch, so nothing is ever
      learned. Add it where people look: a per-hive switch in the app's Settings ("recognise my voice in this
      team's meetings", the person's own yes, one click); at the close, the people heard without a profile are
      offered it in their own app or aloud; the transcript marks a name that came from a profile.

## E. Everything configurable, in one place

- [x] E1 One per-machine voice setting file and one place to see it: answers aloud, the wake mode, the mode of
      `/live`, the microphone — in the app's Settings and through `/live`.
- [x] E2 Defaults stay private and quiet: the name required, answers aloud only where a voice is installed.

## G. Speed: every live reaction as fast as it can be

- [x] G1 A latency audit of every live path (terminal `/live`, the app's ring, a meeting in the app, a meeting in the
      terminal, the model sessions): each wait, poll, chunk and model call, with its cost.
- [x] G1 done 2026-12-12 (audit: state() + lines 0.3 s at 60 min, 0.54 s at 120 min; labelling 0.56 / 1.35 s;
      proposals in the app refreshed only by a new line, never after 500 lines; every session cold on first use).
- Measured 2026-12-12 on the maintainer's machine, a synthetic 120-minute meeting (about 1400 lines, 700 ticks), before
  → after the G2 steps: `state()` 254 → 13.3 ms; the tick's "is one due" check 540 → 28.8 ms; labelling with nothing
  new 1353 → 20.4 ms; transcribing with nothing new 232 → 9 ms (a throwaway benchmark outside the repo; the changelog
  quotes these numbers).
- [x] G2a JSONL read once: a cache by size and time that reads only what was appended (state, segments, labels).
- [x] G2b The app's Actionable refreshed by the tick's own event (not by a new line), and never frozen at 500 lines.
- [x] G2c Sessions warm before they are needed: the extractor at a meeting's start, the reader, the answerer and
      the voice when the ring is shown; a restart swaps to a standby process instead of waiting for a cold one.
- [x] G2d The readers run with their own small system prompt (no Claude Code default prompt, no tools).
- [x] G2e A line with the name ticks at once; a lone line waits 3 s, not 6.
- [x] G2f Publish first, slow work after (a line before its voice label, proposals before the digest's commit).
- [x] G2g Speech sentence by sentence: the first sentence plays while the next is made; the voice loaded ahead.
- [x] G2h The labeller keeps its voice clusters in memory instead of rebuilding them from every vector.
- [x] G3 Feedback at once: every action shows that it was heard before its result comes.

## F. Release

- [x] F1 Docs: commands, skills, docs pages, mods page.
- [x] F2 Changelog 0.2.42, README What's new, version bump.
- [ ] F3 Python suite, mod tests on latest and 2.1.292, app unit and end-to-end tests, validate_pr, sentinel-dev.
- [ ] F4 PR, CI green, merge after the maintainer's yes.

## Design (decided 2026-12-12, before the code)

One data model under `~/.neuroflow/app/audio/{session}/`, read and written by the same functions in both surfaces:

| File | New in 0.2.42 |
|---|---|
| `extract.jsonl` | a proposal may carry `request` (asked of neuroflow), `missing` (`text` / `owner`), `fills` (the id of an open proposal it completes or corrects), `final` (from the final pass); a tick row may be `final` |
| `people.jsonl` | the person's corrections, which beat the model: `{kind: voice, label, name, handle}` names a voice; `{kind: skip, label}` stops asking about it |
| `speakers.jsonl` | a line's speaker changed by hand: `{chunk, start, label, manual: true}` (the last row of a line wins, so the transcript and the close follow) |
| `view.json` | written by the terminal extractor after each tick and each answer: what the mod's pane draws (one Python implementation of the state, no TypeScript copy) |

- `state()` also returns `voices` (each label: its name, how it is known, lines, a sample), `ask` (voices heard a few
  times that nobody named, minus those skipped) and drafts merged with what `fills` them.
- Per-machine voice settings in `~/.neuroflow/app/live/config.json` (already the listener's file): `speak`,
  `wake` (`name` | `context`), `final` (on | off), `follow` (on | off: the agenda position follows the conversation),
  `model`, `final_model`. `meeting_live.py settings` reads and writes them; the app's Settings, the meeting view, `/live`
  and `live_listen.py` all use that one writer.
- The terminal: `meeting_live.py run --meeting {file}` writes the digest into `## Notes` itself (compare-and-swap on
  the file's size and time, then a check two seconds later that heals a line a racing writer dropped; a line the person
  removed later stays removed); `meeting_live.py follow` prints each new proposal and question as one line, for Claude
  Code's Monitor tool, so proposals reach the conversation as they are made, also without the mod.
- The mod lets `y`, `n`, `y p-…`, `stop` and `? …` through to the model while a recording runs (today the note capture
  swallows them).
- The final pass: `meeting_live.py final` reads the whole transcript once more (a stronger model, in windows) and
  appends what was missed as `final` proposals; it runs on its own when the recording ends (`final: on`), and the close
  shows every proposal still waiting before it writes.
