# neuroflow 0.2.42 — meetings by voice that keep up (plan, 2026-12-12)

Branch `next-version`. Source: the open issues #303, #304, #305 and the maintainer's requests in the session that
started this plan (smart naming of the people heard; changing a name or who said a line in the live transcript;
everything configurable). Each step is small, tested on its own, and checked off here when done.

## A. Windows: a reader never ends a recording (#304)

- [x] A1 `meeting_audio.write_json`: the replace is tried again for half a second while a reader holds the file;
      `best_effort` for the status file (`live.json`), raised for every other write; unique temporary names.
- [x] A2 The recorder's heartbeat writes best effort; the live transcriber survives a passing file error and tries
      again with the next chunk instead of stopping.
- [x] A3 The same retry where other processes read often: `app_data.write_json_atomic`, the request log compaction
      in `app_server`, `meeting_series.write_text` (the meeting file the pane reads).
- [x] A4 Tests: a held `live.json` during a whole recording; retry then success; best effort vs. raise.

## B. The terminal meeting keeps up while it records (#303)

- [ ] B1 The digest reaches the meeting file as it is made: the extractor's bullets go into `## Notes` live, through
      the one writer of the meeting file, never racing a typed line.
- [ ] B2 The mod's meeting pane follows the recording on its own: recording state and time, the last words, the
      digest under the current item, the proposals waiting.
- [ ] B3 Proposals in the pane: accept, dismiss, owner — the same path as a typed line, so undo works.
- [ ] B4 The prose (phase-meeting, By voice; commands/meeting.md) says what is written live and what waits for a yes.

## C. Meetings by voice understand requests (#305)

- [ ] C1 A request said to neuroflow becomes a proposal at once (a task: text, owner from the speaker or the
      roster, due), its missing part asked for; the question path answers only real questions.
- [ ] C2 Spoken answers switch off and on in the meeting view; one per-machine setting shared with `/live --voice`.
- [ ] C3 No wake word needed, by choice: a per-machine `wake` setting — `name` (default) or `context` (the model
      decides from the words whether they were meant for neuroflow) — in meetings, the app's ring and `/live`;
      the consent text says that in `context` every utterance goes to the reader.
- [ ] C4 Proposals stack up in Actionable and stay until handled, each with accept, edit, dismiss and owner.
- [ ] C5 The agenda position explains itself (no bare "Before the agenda"; a meeting without an agenda says so) and
      follows the conversation, not only a spoken "next".
- [ ] C6 A final pass before the close: the whole transcript read once more for tasks and decisions the live
      extractor missed, offered as proposals before the meeting closes.

## D. The people heard, by name

- [ ] D1 Smart naming: never `S1`/`S2` on screen. A voice is named as soon as context tells — a self-introduction,
      a name said to someone and that voice answering, the roster, a voice profile; until then "a voice nobody
      named yet" with the roster's likeliest guess marked as a guess. Names follow every earlier line at once.
- [ ] D2 In the live transcript: rename a person (every line of that voice), and change who said one line. Both
      written to the session (the corrections the extractor already honours), both shown everywhere at once.

- [ ] D3 Voice profiles easy to choose, never taken unasked: a profile is learned only with the person's own consent
      file in the hive (unchanged: it identifies a person). Today nobody finds that switch, so nothing is ever
      learned. Add it where people look: a per-hive switch in the app's Settings ("recognise my voice in this
      team's meetings", the person's own yes, one click); at the close, the people heard without a profile are
      offered it in their own app or aloud; the transcript marks a name that came from a profile.

## E. Everything configurable, in one place

- [ ] E1 One per-machine voice setting file and one place to see it: answers aloud, the wake mode, the mode of
      `/live`, the microphone — in the app's Settings and through `/live`.
- [ ] E2 Defaults stay private and quiet: the name required, answers aloud only where a voice is installed.

## F. Release

- [ ] F1 Docs: commands, skills, docs pages, mods page.
- [ ] F2 Changelog 0.2.42, README What's new, version bump.
- [ ] F3 Python suite, mod tests on latest and 2.1.292, app unit and end-to-end tests, validate_pr, sentinel-dev.
- [ ] F4 PR, CI green, merge after the maintainer's yes.
