# neuroflow live — meetings, notes and work by voice (design, 2026-12-08)

Status: Phase 0 (spike) done — results below. Phase 1 built in 0.2.38: `meeting_audio.py` (check, models, sessions,
chunks, Parakeet/Whisper through sherpa-onnx 1.13.8, the terminal recorder with `--transcribe`, `stop`, retention), the
app's audio area and Live view (AudioWorklet capture, the shared chunker, a warm engine, the `audio` event), the mod's
live band and spinner, `/notes --record`, `/setup` Step 4b, `/doctor`'s line. Measured end to end (browser → server →
Parakeet on an ARM64 laptop): text 0.3 s after a pause, chunks of 3–7 s. Foundation shipped in 0.2.37 (tension
outcomes settled live, take-back of live lines).

Phase 2 built in 0.2.39: `meeting_live.py` (the persistent extractor, proposals on a yes), `meeting_voices.py` (speaker
labels, `heard` participants, opt-in voice profiles with the person's consent file, `learn`, the transcript per person
at the close after pii_scan), the app's Voice panel and close, `/meeting --live --record` in the terminal.

Phase 3 built in 0.2.40: the ring over the app (`Orb.tsx`, `voice.ts`), spoken commands read against what exists
(`meeting_live.py command`, `CommandReader`; measured on haiku: correct on start / new / mention / question, 3–5 s
cold, a warm session in the app), the wake phrase's first stage as the name-like match plus the model's addressed
judgement, `meeting_series.py new`, the local voice (`voice:` models, `voice --say|--prepare`, Web Audio playback,
the browser's local voice as fallback), questions answered read-only and spoken, work to the live session.
After the maintainer's first trial: a warm answering session (`meeting_live.py ask`, `Answerer`, Read/Glob/Grep only;
1–4 s warm, plain spoken sentences, `speakable` strips markdown), meeting questions answered aloud from the meeting's
lines, barge-in (the name said while it speaks stops it; echo ignored), commands end at a 1.4 s stop (`UTTERANCE`),
the name alone opens the ring, transcripts as turns, the extractor reading the lines before each tick, participants
by who named whom with corrections, and the mod running the person's own app requests at once (`app_requests: run`,
claimed with `mark --if-pending`). Scenarios against haiku (scratch harness): 28 of 28 after two prompt fixes, three
runs in a row.
Live in the terminal built in 0.2.41 (missed in 0.2.40, logged in fails/core.md): `/neuroflow:live` —
`live_listen.py` (one listener per machine, focus and global modes, the sessions' presence, inboxes and replies under
`~/.neuroflow/app/live/`, the energy and VAD segmenters, echo and follow-up, `install` for the machine), the reader
(`meeting_live.py read`, `PromptReader`, the name heard within 3 edits for a neur- start or a -flow end), and the mod
(`features/listen.tsx`: presence from the engine's focus, the inbox to `$.prompt.submit` or `$.turn.abort`, replies on
turn.complete, the band, the command in code). One speech Python per machine: `install` keeps a Python with the
packages or makes `~/.neuroflow/app/live/env` from the best native Python; `meeting_audio.py` and the app's server
hand over to it. Tested end to end on a synthesized non-English WAV (routing by folder, mention ignored, stop) and started
from a real session; the live microphone test is still open (the system muted the microphone that day).
Not built yet: the keyword spotter as a second wake detector on clips (3.2b), roster names rendered alone in the
phrase bank, `voices --check|--export|--import` (3.6), the meeting pane in the terminal (2.7), the second pass on a
GPU server through glia and display names from calls (3.7).

## What the maintainer asked for

- Record a meeting, transcribe it per person, cut into chunks of tens of seconds, and write tasks, tensions,
  decisions and updates live.
- Keep the transcript per person, so Claude can orient later.
- Start it as simply as possible on any device that runs neuroflow: from the terminal and from the app.
- In the app, three live columns:
  - the transcript;
  - what is happening, in bullets;
  - what is actionable now: this round, this update, this tension → these tasks.

  A tension added before the meeting gets the talk about it attached.
- Every item written by mistake can be taken back.
- Reliable, and free: no paid service.
- "neuroflow live": a big ring in the app that animates while it listens or works.
  - "We start the meeting" → meeting mode. It finds the meeting (or makes a new one) from the spoken words, writes
    the minutes, and ends with the meeting.
  - When something is unclear (whom a task belongs to), it asks out loud.
- The same for notes: a talk or a dictation, its key points captured.
- Any language, often more than one in a meeting. Live answers in the language it was spoken to.
- Both the microphone and the device's own sound: a laptop is often in an online call.
- Decided by the maintainer (2026-12-08):
  - **The audio stays on the machine.** The transcripts go to the repository of the meeting's level (project,
    flowie or hive), like every other meeting file.
  - **Everyone present agrees to the recording and the transcript, for the whole meeting.** Live asks a newcomer
    out loud.
  - **neuroflow live is a voice mode for any work.** Only a meeting (and notes) transcribes and tells voices apart.
    Opened in a project, live is the person's voice prompting Claude: no transcript, nothing stored.
  - **A phrase bank of the usual sentences is prepared ahead, locally.** A sentence not in it is spoken live by
    the same local voice.

## Overlap audit (neuroflow-develop)

No new command. These already cover more than half of it:

- `/meeting --live`: the agenda walk, the shorthands, tasks at once;
- `/notes`: live capture;
- `/app`: live hive meetings, the projector, the Spiking ring, the bridge into the live session;
- glia: always-on runs on a lab server.

Audio is one new capability that extends them:

- `/meeting --record <slug>` and `/notes --record` start it from the terminal.
- The app's **Live** mode: the big ring, the three columns, voice commands.
- One script home, `skills/phase-meeting/scripts/meeting_audio.py`: `check`, `record`, `transcribe`, `extract`,
  `finalize`, `voice`, `purge`. `/notes` runs the same file.
- The app area `app_area_meetings.py` gets the audio routes; the mod's meeting pane gets the columns.

## What the research found (Dec 2026)

- **Claude does not take audio:**
  - The Messages API has no audio input.
  - Claude Code's `/voice` is dictation into the prompt, not a recorder.
  - A meeting-notes connector (`/meeting --notes` already offers one) is an optional source for an online call
    on a platform it supports, never for a room.
- **Speech-to-text, local and free:**

  | Model | Languages | Word error rate (FLEURS, European languages) | Speed per 30 s of audio | Notes |
  |---|---|---|---|---|
  | Parakeet-TDT-0.6B-v3 | 25 European | about 11 % | about 0.8 s on a fast desktop CPU | detects the language itself |
  | Canary-1B-v2 | 25 European | about 8 % | about 4 s on a CPU | the language can be set |
  | Whisper large-v3 / turbo | about 99 | about 11 % | — | whisper.cpp ships prebuilt Windows ARM64, Metal and CUDA builds |

  - `sherpa-onnx` is one wheel for every platform, Windows ARM64 included. It runs Parakeet, diarization, speaker
    embeddings and TTS.
  - Unmeasured: the speed on an ARM64 laptop's CPU. `check` measures it on each machine.
- **Diarization is the weak link, and the design does not depend on it.**
  - One room microphone with 4–8 people gives a speaker error rate (DER) of 13–28 %, even with the best models.
  - Live diarization is good only on an NVIDIA GPU.
- **Law (EU; national law adds to it):**
  - Recording colleagues needs a clear notice and everyone's agreement. Monitoring at work is limited by labour
    law.
  - A voice profile that identifies a person is biometric data (GDPR Art. 9, EDPB Guidelines 02/2021). It needs
    the person's explicit consent, and at work that consent counts only when saying no costs nothing.
    Systematic biometric processing usually also needs a data-protection impact assessment, which is the team's
    to do with its data-protection officer. Voice profiles are therefore opt-in per person (§3b).
  - Inferring emotion from the voice at work is banned (AI Act Art. 5(1)(f)). A tension comes from the words,
    never from the tone.
  - Raw audio is kept briefly.

## Responsiveness targets (the maintainer: "it must answer fast")

| From | To | Target | How |
|---|---|---|---|
| the end of an utterance | its text on screen | ≤ 1.5 s | a chunk ends at each pause (0.3 s after at least 1.5 s of speech, 20 s at most), and is transcribed at once: measured end to end, the text is there 0.18 s (median) and 0.3 s (at most) after the chunk ends |
| "neuroflow" said | the ring reacts | ≤ 0.3 s after the spotter fires, ≤ 0.5 s after the utterance ends otherwise | the keyword spotter runs on 100 ms frames; the name-like match runs on each utterance's text (S0.8); a phrase-bank clip ("yes?") plays at once |
| a question to neuroflow | the first spoken words of the answer | ≤ 3 s | a warm persistent session on a small model, the answer spoken sentence by sentence as it streams |
| what was said | its digest and proposals | ≤ 5 s | a tick after every few utterances (debounced), not every half minute |

Each one is measured in S0 and shown in the app's live view while it runs (a small latency readout), so a slow
machine says so instead of lagging silently.

## Spike results (S0, 2026-12-08)

One machine (Windows on ARM64, laptop microphone), one 150 s recording of one speaker reading a script in two
languages that switch mid-sentence. First numbers, to be re-measured on real meetings; the full report stays in the
maintainer's workspace.

| Step | Measured | Decision |
|---|---|---|
| Capture | PortAudio (`sounddevice`) microphone works on every build; the WASAPI loopback library crashes on native Windows ARM64 Python and works under x64. Speech on a laptop microphone sits only 3–6 dB above −45 dBFS. | No fixed silence threshold: a chunk is silent when the VAD finds no speech (or below an adaptive floor). An all-zero device chunk is dropped. |
| Parakeet v3 int8 | Real-time factor 0.03 on the ARM64 CPU, load 1.5 s. Short utterances (0.25 s pause, 8 s at most) cut the errors from 40 % to 27 %; 0.3 s of padding around each utterance keeps word onsets. | Default engine, short utterances, padding 0.3 s. |
| Whisper turbo int8 | Real-time factor 0.33; drops the other language's sentence in a mixed segment. | Second engine: languages Parakeet lacks, the second pass. |
| Claude | Persistent `claude -p` stream-json session on a small model: first tick 5.8 s, then 2–3.7 s, valid JSON every time; told addressing from mention; asked when the owner was unclear. | As designed (§4, §5). |
| Who spoke | Speaker embeddings at real-time factor 0.025: the same person 0.67–0.93 cosine, other voices below 0.15. Offline diarization split a two-voice mix perfectly at real-time factor 0.19. | Live: an embedding per utterance matched online (profiles, then the meeting's own clusters). Offline diarization only at the close, to refine. |
| Voices | Piper voices through sherpa-onnx: a short clip in 0.1 s, a sentence in 0.35–0.6 s. | Phrase bank plus live TTS meets the 3 s target. |
| Wake phrase | The English keyword spotter (the word as the model's own BPE tokens) caught 1 of 3 "neuroflow" (a mid-sentence mention), missed both sentence-initial addresses, no false hits, 1.4 % CPU. The speech-to-text heard the name as near misses ("neuralflow", "euroflow", "your flow"). | Two detectors (step 3.2b); the click and the key stay the sure way. |
| End to end | The recording fed through `meeting_audio.py`'s chunker as if live, each chunk transcribed as it ends: chunks of 3–7 s, text 0.18 s (median) and 0.3 s (at most) after a chunk ends. A 0.5 s pause let chunks run to 17 s; 0.2 s split sentences. | Chunks end at a 0.3 s pause. |
| Echo | Not measured. | Measure on the first online meeting. |
| Versions | sherpa-onnx 1.13.8 runs all of it (2.0.3 lost the Piper voices' text front end). | Pin `sherpa-onnx==1.13.8`. |

## Design

### 1. Audio first, everything restartable

- **Capture:**
  - In the app, an AudioWorklet turns each source into 16 kHz PCM, cut at pauses into chunks of 10–30 s with
    about 1 s overlap. Each chunk is POSTed as WAV to the local server.
  - MediaRecorder slices are not used: a slice cannot be decoded on its own.
  - From the terminal, ffmpeg or a loopback recorder when it is installed (§1b).
- **Chunks** are written atomically to `~/.neuroflow/app/audio/{level}/{meeting}/{source}/NNNN.wav`.
  - They stay on the machine and are never committed or synced.
  - They are deleted `meeting_audio_keep_days` after the close (default 7, `purge`).
- **Stages:** chunk → transcript segments → digest and proposals.
  - Each stage is a queue of files, like glia: idempotent, and it resumes after a crash.
  - When Claude is unavailable, recording and transcription go on, and extraction catches up later.
- **Indicator:** a REC mark and a level meter per source.
  - Sixty seconds of silence warn that the microphone may be muted.
  - A disk-space check runs before the start.

### 1b. Two sources at once: the microphone and the device's sound

- **The microphone:** the people in the room, or you.
- **The device's sound:** the call.
  - In the app: `getDisplayMedia` with audio.
    - A tab's audio works in Chrome everywhere.
    - The whole system's sound works on Windows when the screen is shared.
    - On recent macOS it may work: to verify in the spike.
  - From the terminal:
    - WASAPI loopback on Windows;
    - the PulseAudio/PipeWire monitor on Linux;
    - on macOS, the browser path or a free virtual audio device.
- **Two channels, never mixed:**
  - The device channel holds the remote speakers, diarized among themselves; the microphone channel holds the
    local ones.
  - When the call plays through the speakers, the microphone hears it again. A microphone segment that matches the
    device channel at the same time (energy and timing) is dropped. Headphones avoid this altogether.
  - Whether the browser's echo cancellation removes another app's playback is measured in the spike.

### 1c. Every platform: Windows, Linux and macOS (the maintainer's requirement)

Everything live does runs on all three, on x64 and ARM64. Where a platform lacks a piece, `check` says so and names
the way that works there; nothing silently does less.

| Piece | Windows | Linux | macOS |
|---|---|---|---|
| Speech engine, VAD, spotter, embeddings, TTS | sherpa-onnx 1.13.8 wheels (x64, ARM64) | wheels (x86_64, aarch64) | wheels (arm64, x86_64) |
| Microphone, app | `getUserMedia` (Chrome, Edge, Firefox, Safari) | the same | the same |
| Microphone, terminal | `sounddevice` (PortAudio) | `sounddevice` (PortAudio; PipeWire or PulseAudio) | `sounddevice` (CoreAudio); the terminal app needs the microphone permission once |
| Device sound, app | `getDisplayMedia`: a tab, or the whole system when the screen is shared (Chromium) | a tab (Chromium) | a tab (Chromium); the whole system where the browser offers it |
| Device sound, terminal | WASAPI loopback (x64 Python; on ARM64 the x64 build or the app) | the PipeWire/PulseAudio monitor source | none built in: the app's tab capture, or a free virtual audio device the person installs themselves |
| Playback (phrase bank, answers) | the app's audio, or `sounddevice` | the same | the same |

- **Paths** come from `Path.home()`; files are written with `\n` line endings on every platform.
- **Python** is found as `python3`, then `python`; on Windows ARM64 a native ARM64 Python is preferred (the speech
  engine runs about five times slower under x64 emulation), and `check` says which one runs.
- **CI** runs the tests on Linux, macOS and Windows: they use stub engines and need no audio device.
- **A device-specific fallback** (the x64 loopback on Windows ARM64, a virtual device on macOS) is offered by
  `check` with its exact command; neuroflow never installs a driver.

### 2. Speech-to-text, chosen per machine

- **`meeting_audio.py check`:**
  - lists the engines, their languages and the audio sources;
  - times a 20 s sample with each engine, and picks the fastest one that keeps up;
  - installs nothing on its own: it prints the one command (`pip install sherpa-onnx`, a model download of about
    0.6–1 GB) for the person's yes.
- **Default:** Parakeet v3 int8 (sherpa-onnx). **Quality:** Canary-1B-v2, or whisper.cpp large-v3-turbo.
- **A lab GPU server:** after the meeting, a glia run on that server can re-transcribe the whole recording with the
  best model. This needs the person's yes to move the audio there: their own machine, over their own ssh alias.

### 2b. Any language, and the answer in the same language

- **The language is detected per segment,** and each segment carries its `lang`.
  - Parakeet v3 and Whisper detect it themselves; Canary is given the detected language.
  - A segment in a language the fast engine does not cover goes through Whisper.
- **The extractor keeps each item in the language it was said in.**
- **Live answers in the language of what it answers:** a command, a question to it, a newcomer's consent.
- **Live's own questions** use the meeting's language so far: the majority of its recent segments.
- **Voices:**
  - The phrase bank (§5) is prepared in the languages the person picks; Piper has voices for about 40.
  - A language without a local voice is answered on screen only, and live says so once.

### 3. Who spoke, for everyone (with or without a voice profile)

- **The agenda labels voices.** During the Updates round the current slide is `@ana`, so the voice that dominates
  it is proposed as Ana's.
- **A new voice** elsewhere gets a one-tap "who is this?" with a 5 s clip.
- **The mapping** of a voice to a person who has no voice profile lives only as long as the meeting's audio. With
  a profile, see §3b.
- **Guests introduce themselves.** "Hi, I'm Dana from the imaging core" at the start, or whenever a new voice says
  who it is, names that voice for this meeting.
  - The extractor reads the introduction from the words and checks the name against the attendees.
  - The voice is then labelled `Dana (guest)` in the transcript and the minutes.
  - The newcomer's consent question (§7) is asked by name.
  - A guest gets no voice profile, unless they opt in explicitly, the same way as in §3b (kept under `guests/`).
- **An online call:** the microphone is you, and the call's channel is diarized. A call's display names (when the
  platform's captions or the participant list give them) are another hint for who speaks.
- **Later, optional:** each person's own device records their close microphone, and the loudest device per time
  slice wins. The device identifies the speaker, so no voice profile is needed.
- **A task's owner** comes from what was said ("Ben, could you …") and the roster, not from a speaker label alone.
  When unsure, live asks (§5).

### 3a. Who is here: participants appear as live hears them

As live hears people, they appear as the meeting's participants (the maintainer's requirement).

- **How a person appears:**
  - Each voice live names (a profile, an introduction, the agenda, a tap) joins the participants at once: in the
    app the People ring lights that person up with a short animation, and in the terminal the pane's participant
    line adds the name.
  - A voice not named yet appears as "voice 3" with a pulsing outline. One tap, or the person saying their name,
    turns it into a person.
  - A guest appears as "Dana (guest)".
- **Each participant shows its state:**
  - heard first at what time;
  - speaking now (the dot under their name moves with their voice);
  - their transcript consent: yes, asked, or no.
- **At the close,** the people heard join the meeting file's `attendees`: roster members by their name and handle,
  guests by name only, never an email. Anyone the facilitator removes is left out. Someone who said no to the
  transcript still counts as present: attendance is not the transcript.
- **The People ring** is the app's presence ring (PeopleRing): heard voices join the app's opt-in presence of the
  people who opened the meeting, with no history beyond the meeting file.

### 3b. Voice profiles: recognising people across meetings (opt-in)

The maintainer wants the meetings to build voice profiles, so that live recognises people reliably. It does,
for everyone who opts in.

- **Opt-in per person, recorded in the hive by that person** (the maintainer's requirement):
  - **The consent** is the person's own file, `consents/voice-profile/{handle}.md` in the hive. It holds what they
    agree to (a voice profile for naming speakers in this hive's meetings, kept on the machines that record them,
    never in git), the date, and their handle.
  - **Only that person writes it:**
    - the app and the script write a consent file only for the handle of the person running them (`flowie_handle`);
    - it is committed under their own git identity and pushed after their yes, so the hive's history shows who
      agreed and when;
    - nobody can agree for someone else, the facilitator included: a spoken yes is the person's own word,
      recorded by live (below).
  - **A spoken yes counts too** (the maintainer's decision). In a meeting, live may ask a person it has named
    ("Ana, may I keep a voice profile of you for this team's meetings?"), and a clear yes from that voice is
    their consent; live goes on with it at once.
    - **Only a named voice:** live asks only a voice it has named with confidence (an introduction, a tap, the
      agenda), and repeats the name in the question, so the right person answers.
    - **The record:** the recording machine writes that person's consent file with `given: spoken`, the meeting,
      the time, the words of the yes, and who recorded it. It is committed in the hive with the meeting's files
      (the facilitator confirms the push as for every hive write). The few seconds of the yes are kept with the
      profile as its proof, machine-local.
    - **The person is told:**
      - their own app and board show "you agreed to a voice profile in {meeting} — keep or withdraw";
      - nothing waits for that, and the profile is used from the yes on;
      - withdrawing deletes it as below.
    - **A no, a hesitation or an unclear answer** is no consent. Live does not ask that person again in the same
      meeting.
  - **No file, no profile:**
    - live builds or uses a profile only while the hive holds that person's consent file, unwithdrawn;
    - `meeting_audio.py voices --check` lists, for every profile on the machine, the consent it rests on.
  - **Withdrawal:** the person adds `withdrawn: YYYY-MM-DD` to their file (or `/meeting --voice-profile off`).
    Every recording machine deletes that profile at its next start or pull, and says so.
  - **Without a consent file**, a person is named as in §3 (the agenda, the device, one tap, an introduction).
    Nobody is pressed, and saying no changes nothing else.
- **What a profile is:**
  - a few speaker embeddings (sherpa-onnx speaker models): vectors, never audio;
  - built from segments the person or the facilitator confirmed as theirs, and refined after each meeting from
    confirmed segments only.
- **Where it lives:**
  - machine-local, on the machines that record the team's meetings:
    `~/.neuroflow/app/voices/{hive}/{handle}.json`, never synced and never in git (git keeps history, so a
    withdrawal could not be honoured);
  - moved to another recording machine only by an explicit export and import (`meeting_audio.py voices
    --export/--import`), with the person's yes.
- **Recognition:**
  - Each diarized speaker is matched against the profiles. Above a threshold it is named at once; between the
    thresholds it is proposed (one tap); below it stays "voice 3".
  - The profile match, the agenda (whose update is on), the channel (microphone or call) and the device are
    combined. With profiles and a decent microphone that is close to perfect.
  - "Perfect" is never assumed: overlapping speech and a far microphone still err, so a low-confidence name is
    always shown as a proposal, and a task's owner still comes from what was said.
- **Never:** a profile of someone who did not opt in, a profile used for anything but naming speakers in this
  team's meetings, or a profile kept after a withdrawal.

### 4. Extraction: the three columns

- **One persistent Claude Code session per meeting,** under the person's own subscription:
  `claude -p --input-format stream-json --output-format stream-json`, with a small model by default. No API key
  and no paid API. The spike checks the start-up time and that it keeps up with a tick every 20–40 s.
- **Each tick's input:**
  - the agenda: rounds, updates, and the tensions with their ids from `tensions.md`;
  - the roster;
  - the current stop;
  - the new transcript segments;
  - the digest so far;
  - the open proposals.

  The roster and the task titles let Claude correct the speech-to-text's mistakes in names.
- **Each tick's output** is strict JSON, checked in Python. Anything invalid is dropped and logged.
  - `stop`: the item being talked about, so a pre-added tension gets its talk;
  - `digest`: bullets for that stop;
  - `proposals`: each one a task (title, owner, due, `of`), a decision, a tension outcome, a new tension, an
    update to a reported task, or "move on to the next item". Each has an `evidence` time span and a stable id (a
    hash of kind, text and `of`), so a re-run never duplicates.
- **The app's three columns:**
  - **Transcript:** speaker labels, with each person's lines.
  - **What is happening:** the digest per agenda item.
  - **Actionable:** the current round, update or tension, and its proposals, each with ✓ / ✗ and a play button
    for its clip.
- **A ✓ writes the existing live event,** with the same paths as typing today:
  - an action becomes a task in the hive inbox;
  - a decision is recorded;
  - an outcome settles a tension (0.2.37);
  - a new tension goes to `meetings/tensions.md`.
- **Every write can be taken back:** an `undo` event; a task it made goes to the archive (0.2.37).
- **Auto mode** (the facilitator's switch) writes high-confidence proposals at once, each with Undo. The digest
  is always automatic.

### 4b. Actionable points that pop up

Beyond what was said, live notices what is worth acting on, in meetings, notes and lectures alike (the
maintainer's requirement).

- **What it connects:** the person's projects, boards, ideas, wiki, the hive's directions and recall.
- **What can pop up:**
  - "This method fits the open task 'artifact rejection for sub-07'."
  - "The deadline they mention is in two weeks; the project timeline has no entry."
  - "This paper, cited in the talk, is not in the wiki."
  - "Two people promised the same thing."
  - "The decision contradicts one in reasoning/."
- **Each point is a card** in the Actionable column (in the terminal, a line in the pane), with one action at
  hand: add an idea, add a task, link it in the wiki, read later, add a timeline entry, or raise it as a tension.
  ✓ writes it through the usual script; ✗ dismisses it for the rest of the session.
- **Quiet by design:**
  - at most a few points per ten minutes;
  - only above a relevance threshold;
  - never read out loud unless the person turned that on;
  - never written without a yes.
- **What it reads:** only memory this person may read. Points from their flowie are shown only on their own
  screen, never on the projector or a shared screen.
- **The extractor** fills `points` beside `proposals`, each with the source it connects to (file and line), so
  every point can be checked.

### 5. neuroflow live: the ring, voice commands, questions out loud

- **The ring:** a large phase ring over the app. Each state has a word beside it:
  - still: off;
  - slow pulse: listening for a command;
  - the Spiking animation: working;
  - a red dot: recording.
- **Commands.** To start: the wake phrase "neuroflow, …" (step 3.2b), a click on the ring, or a key. The click and
  the key always work; the wake phrase is switched on per machine.
  - While it listens for a command, nothing is stored: a rolling 10 s buffer is transcribed and dropped.
  - A command goes through the extractor with a small intent schema: start a meeting (which one, matched against
    `--list` and the series' dates, or a new one), start notes, next item, end the meeting, take back the last
    item.
  - Before acting, it repeats the command and waits for a yes.
- **Questions out loud,** with the local TTS (the browser's `speechSynthesis`, or Piper / sherpa-onnx where the
  system has no voice for the language):
  - only between utterances, and at most once every few minutes;
  - always on screen too, and the answer can be a tap;
  - for example, "Task: order the caps. Who takes it? Ben or Ana?"
- **A phrase bank, prepared ahead:** the usual sentences, rendered once by the local TTS into
  `~/.neuroflow/app/voice/{language}/{voice}/` (machine-local, never synced), so live usually only plays a clip.
  - What it holds: meeting mode, notes mode, the end of the meeting, the newcomer's consent question, "who takes
    it?", "shall I write it?", written, taken back.
  - Each roster member's name is rendered alone, so no inflected form is composed live.
  - Only a task title or a decision is made live, and it may be shown instead of spoken.
  - A sentence not in the bank is spoken by the same local TTS on the spot.
  - The bank is regenerated when the roster, the voice or the languages change (`meeting_audio.py voice
    --prepare`).
- **Questions to neuroflow during a meeting:**
  - Anyone may ask neuroflow something: "neuroflow, when is the grant deadline?", "what did we decide about the
    reference last month?", "who owns the cap inventory?".
  - neuroflow answers only when it is **addressed**: "neuroflow, when is …?". Its name merely said in a sentence
    ("we put that in neuroflow last week") is not a question to it. Telling the two apart is the model's
    judgement, not a keyword match:
    - the name only opens a candidate;
    - the extractor decides from the sentence and its context whether it is spoken *to* neuroflow and asks
      something;
    - when in doubt it stays silent and puts a quiet "was that for me?" on screen;
    - a press on the ring always counts as addressing it.
  - It is answered read-only from the hive, the project, the boards, the meeting history and recall, out loud in
    the language it was asked in, and on screen with its sources.
  - A question never writes anything. A follow-up like "then make it a task" becomes a proposal.
- **The end:** "end of the meeting", the meeting's end plus a grace period, or the button.
  - The recording stops and a final extraction runs.
  - `--close` opens with everything settled live already filled in (0.2.37).

### 5a. How live looks: animated in the app, animated in the terminal

- **The app:** the live view is a showpiece in the app's own look (the tokens of `docs/stylesheets/nf.css`, the
  one ring).
  - The ring breathes while it listens and spikes while it works, and the level meters move with the voices.
  - New transcript lines fade in, a digest bullet settles under its item, and a proposal slides into the
    Actionable column.
  - Live always says what it is doing, in one line under the ring: "listening", "transcribing 0:42",
    "reading the tension 'Which reference?'", "writing the task for Ben".
  - Under reduced motion, everything is still and the words remain.
- **The terminal:** no app window opens. The mod animates Claude Code itself, with theme colours only (Visual
  style):
  - the spinner's verb is "neuroflow live" with the current step ("neuroflow live · transcribing",
    "· listening", "· writing a task");
  - the band above the prompt carries the ring mark pulsing (`◌ ○ ◎ ◉ ● ◉ ◎ ○`), REC and the elapsed time;
  - the meeting pane shows the last transcript lines, the digest and the proposals with y/n keys;
  - a status line entry and a toast appear when something waits for the person.

### 5b. Live for any work: the voice prompts Claude

Opened in a project, live is not a recorder: it is the person's voice as Claude Code's prompt.

- **The words** are transcribed locally. The ring repeats them, and they go into the running session through the
  bridge (`POST /api/bridge`), as if typed.
- **Nothing is kept:** no audio, no transcript. Only the person at the machine speaks; no voices are told apart.
- **Claude's short answers and questions** may be spoken (the TTS of §5), and the person may answer by voice.
- **Common requests** use the routes the app already has, each a proposal the person confirms:
  - "hand it to the glia on the server" → `/api/ai/give` or a glia;
  - "add a task …" → `tasks.py`, with Undo;
  - "idea: …" → `ideas.md`;
  - "tension for Monday: …" → `meetings/tensions.md`.
- **Reading needs no yes:** "what is on today?" is answered out loud from the dashboard and the boards.

### 6. What is kept where (sharing tiers)

| What | Where | Tier |
|---|---|---|
| Raw audio | `~/.neuroflow/app/audio/…` on the recording machine | machine-local, deleted N days after the close |
| Transcript, per person | `meetings/transcripts/{meeting}/{handle}.md`, one file per person (`_unmapped.md` for voices nobody named) | the meeting's level, committed and synced like the meeting file (the maintainer's decision) |
| Digest bullets, confirmed items | live events, then the meeting file | the meeting's level |
| Proposals not yet answered | `extract.jsonl` beside the audio | machine-local until a person accepts one |
| Per person: their update, their commitments | the Updates lines by person, the tasks' `meeting_note` | the meeting's level |
| What I said and was asked | optionally in the person's own flowie | private |
| Work mode | nothing: the words become a prompt | not stored |

- **The transcript rule changes.** The transcript at the meeting's level replaces the phase-meeting rule "never
  store a transcript at hive level", but only for a transcript made with everyone's recorded consent (§7).
- **Synced in the background, like every live line** (the maintainer's requirement): an accepted proposal is the
  same live event a typed line is (`app/live/{meeting}/{handle}.jsonl`, under the person's `app_live` consent), a task
  it makes lands in the hive's inbox, and the digest is a `digest` live event of the person recording. The app's sync
  engine pushes them as it does every live line, so the others see the tasks, decisions and outcomes in their own app,
  in the projector and in `--close`, a few seconds or minutes later — whoever was not at the recording machine.
- **Git keeps history:** a pushed transcript goes away only by rewriting history, and the consent says so.
- **`pii_scan.py`** runs on the transcript, the digest and the proposals before they reach a shared repository,
  for participant ids said aloud.

### 7. Consent

- **At the start,** live asks whether everyone here agrees to the recording and the transcript. Each yes is a
  line in the meeting file (`recording: @ana agreed 10:02`).
- **For the whole meeting,** every person present agrees.
  - A voice with no consent yet (a newcomer, a new speaker label) is asked at the next pause, out loud and on
    screen.
  - Until that person says yes, their voice is not transcribed and its chunks are dropped. A no keeps it that way
    for the rest of the meeting.
- **While it records,** a `recording` live event shows a REC mark in every participant's app and on the projector.
- **Opting out:** a person can say "don't record me", and their label is then not transcribed.
- **What the consent says:** the transcript goes to the meeting's repository (everyone who reads that level reads
  it), and git keeps its history.
- **Each person's own yes.** For the transcript, each person present says yes themselves: by voice (live names the
  voice) or with a tap in their own app. The facilitator cannot agree for anyone. For a voice profile, it is the
  person's own consent file in the hive (§3b).
- **Never kept:** a voice profile without that person's consent file (§3b), and any reading of emotion.

### 8. Notes mode

- `/notes --record` covers one speaker or a talk (the microphone, or a tab for an online talk), so it needs no
  diarization.
- The extractor writes the key points, the action items, the open questions and the references ("look up X")
  into the notes file.
- **Listening to a lecture:** started by voice ("notes from this lecture") or from the ring.
  - In the room, it records the microphone; online, the device's sound.
  - Live shows the transcript and the key points as they come.
  - The notes go to the person's own place: the project, or the flowie when there is no project.
- **Recording someone else's talk needs their permission** (the speaker's, or the organiser's), and live asks the
  person to confirm they have it before it starts.
- It is the easiest place to start, and the best one to measure quality on.

## Implementation steps

Each step is small, testable on its own and leaves `main` releasable: its own tests (no model, no network, no
claude in CI: stub engines and a fake claude), its prose and docs. A step marked **[app]** includes the mock server
(`web/src/mock/`) and an e2e test; **[mod]** includes a `claude plugin test`.

### Phase 0 — spike (measure, ship nothing; in the maintainer's workspace, not in the repo)

- **S0.1 Capture.** Record 60 s of the microphone and the device's sound on each machine: from the browser, and from
  Python loopback.
- **S0.2 Speech-to-text.** Parakeet v3 int8 (sherpa-onnx): speed (real-time factor) and errors on a recorded team
  meeting in two languages, recorded with everyone's consent.
- **S0.3 Whisper.** whisper.cpp large-v3-turbo: the same numbers, plus language detection per segment.
- **S0.4 Claude.** A persistent `claude -p --input-format stream-json` session: start-up time, latency per tick with
  about 2k tokens of context, and how a usage limit shows.
- **S0.5 Who spoke.** sherpa-onnx diarization and speaker embeddings: a count of the errors by hand, and how well a
  profile matches after enrolment.
- **S0.6 Voices.** `speechSynthesis` voices, and Piper / sherpa-onnx TTS voices, per language; their latency.
- **S0.7 Echo.** A call through the speakers and through headphones: does dropping the echo by correlation work?
- **S0.8 Wake phrase.** "neuroflow" spotted on a rolling buffer: misses, false starts per hour of meeting talk, and
  CPU use.
- **Output:** a short report with the numbers, and the default engine per machine type.

### Phase 1 — 0.2.38: notes by voice (capture and transcription)

- **1.1 `meeting_audio.py` skeleton.**
  - `check`: Python, sherpa-onnx, the models folder, ffmpeg, the audio devices; `--json`; exit codes 0, 1, 2.
  - Tests with stubs.
- **1.2 Models.**
  - `models --list`.
  - `models --get <name>`: a download to `~/.neuroflow/app/models/`, only after the person's yes; `check` prints the
    exact command.
- **1.2b Setup offers it** (the maintainer's requirement).
  - `/setup` gets a **Live (voice)** section. It runs `meeting_audio.py check`, says what is there and what is
    missing (the speech engine, the models, a loopback recorder), and offers to install each missing piece with its
    exact command and size.
  - Installing is optional: live is a capability, not a requirement, and nothing else in neuroflow needs it.
  - `/doctor` reports the same in one line.
  - The app's Settings has the same check and an Install button per piece, which asks first.
- **1.3 The chunk store.**
  - Atomic WAV writes and `index.jsonl` (source, start, end, rms).
  - `purge` by `meeting_audio_keep_days`.
  - Tests: crash mid-write, a resume, purge.
- **1.4 Engines.**
  - One interface `transcribe(chunk) → segments [{start, end, text, lang, source}]`.
  - A stub engine, Parakeet (sherpa-onnx) and whisper.cpp.
  - The `transcribe` worker: a queue over the chunk store, idempotent, writing `segments.jsonl`.
- **1.5 [app] Microphone capture.**
  - An AudioWorklet: 16 kHz mono PCM, cut at pauses (energy), WAV.
  - `POST /api/audio/chunk` (a new area `app_area_audio.py`), which wakes the worker.
  - e2e with Chrome's fake audio device fed a fixture WAV.
- **1.6 [app] The device's sound.**
  - `getDisplayMedia` audio as a second source, never mixed.
  - The source picker; a level meter per source.
- **1.7 Terminal capture.**
  - `record --source mic|device|both` through ffmpeg or a loopback library, into the same chunk store.
  - `/notes --record` runs it.
- **1.8 [app][mod] The transcript live.**
  - An `audio` server event; lines fade in.
  - REC with elapsed time; a warning after 60 s of silence.
  - In the terminal: the band shows the pulsing ring and REC; the spinner verb is "neuroflow live · transcribing".
- **1.9 Notes.**
  - When the recording stops, one Claude run writes the key points, actions, questions and references into the
    notes file.
  - The transcript goes to `notes/transcripts/` at the notes' level.
- **1.10 Consent and retention.**
  - A lecture: confirm permission before the start. Your own dictation: nothing to ask.
  - Settings for retention.
  - Docs, changelog.

### Phase 2 — 0.2.39: meetings by voice (extraction, the three columns)

- **2.1 The extraction schema.**
  - JSON schema, validator and stable ids (a hash of kind, text and `of`).
  - Tests on text-only transcript fixtures.
- **2.2 The session runner.**
  - A persistent claude session per meeting: start, one tick, parse, restart after a crash with the state from
    files.
  - Tests against a fake claude.
- **2.3 The tick input.**
  - The agenda, roster, tensions with their ids, current stop, new segments, digest so far and open proposals.
  - A budget per tick.
- **2.4 [app] Proposals.**
  - ✓ writes the existing live event (action, decision, outcome, tension), ✗ dismisses, and Undo works as in
    0.2.37.
  - An auto mode switch.
- **2.5 The digest.**
  - A live event `digest` per stop, merged into the meeting file's Notes at close.
- **2.6 [app] The three columns.**
  - Transcript, What is happening, Actionable; animations; y/n keys.
  - A play button streams a proposal's evidence span from the local audio.
- **2.7 [mod] The meeting pane in the terminal.**
  - Transcript tail, digest, proposals with y/n.
  - The spinner verb and the band show the current step.
- **2.8 Transcripts per person.**
  - At close, `meetings/transcripts/{meeting}/{handle}.md` at the meeting's level, after `pii_scan.py`.
  - phase-meeting and neuroflow-core (sharing tiers) are updated with the new rule.
- **2.9 [app] Transcript consent per person.**
  - Each person's own yes, by voice or a tap in their app; a `recording` live event; REC on every screen.
  - Chunks of a voice that has not agreed are dropped.
- **2.10 [app] Naming voices v1.**
  - Diarization within the meeting.
  - Proposals from the agenda; one tap; introductions; guests.
  - Participants appear as they are heard (§3a); attendees written at close.
- **2.11 [app] Actionable points v1 (§4b).**
  - `points` in the schema, cards with one action each, rate limit.

### Phase 3 — 0.2.40: neuroflow live

- **3.1 [app] The ring overlay.**
  - States: off, listening, working, recording; a word for each; still under reduced motion.
  - The step line under the ring.
- **3.2 Commands.**
  - Click or key; a rolling buffer that is never stored.
  - An intent schema: start a meeting (matched against `--list` and the series' dates, or a new one), notes, next,
    end, take back.
  - It repeats the command and waits for a yes.
- **3.2b The wake phrase "neuroflow"** (in 0.2.40, the maintainer's decision). Two stages, both local:
  - **Spotting the word:** two detectors, and either one opens a candidate (S0.8: the spotter alone missed
    sentence-initial addresses):
    - a light keyword spotter (sherpa-onnx keyword spotting) on a rolling buffer of 2 s held in memory only. The
      keyword's tokens are made from the model's own `bpe.model` at `models --get`, never written by hand. It never
      writes audio, and spends about 1.5 % of a CPU;
    - a name-like match on each utterance's text (the speech-to-text already runs on short utterances at a real-time
      factor of 0.03): one or two joined words within a small edit distance of "neuroflow". It catches the near
      misses the recogniser makes of a name it does not know. It is the product's own name, matched by sound, not a
      list of words in any language.
  - **Deciding:** on a candidate, the utterance and its neighbours go to the model, which decides whether it is
    spoken *to* neuroflow (§5) or only mentions it. A mention is ignored; when in doubt, a quiet "was that for me?"
    on screen.
  - **Switching it:**
    - off by default, switched on per machine (`live_wake: on`), and shown as its own ring state ("listening for
      'neuroflow'");
    - paused while the person types, and when the app or the session is not in front;
    - false starts are counted, so the threshold can be tuned.
  - **Measured in S0.8:** the spotter 1 of 3, no false start, 1.4 % CPU; re-measured with both detectors on real
    meetings.
- **3.3 The voice.**
  - `voice --prepare`: the phrase bank per language, local.
  - Playback, with live TTS for any other sentence.
  - It answers in the language it was spoken to.
- **3.4 Questions to neuroflow.**
  - Whether it is addressed is the model's judgement, not a keyword; when in doubt, a quiet "was that for me?".
  - Answers are read-only, from the hive, the project, the boards and recall, with sources.
- **3.5 Work mode.**
  - In a project, the voice is the prompt of the live session through the bridge: nothing stored.
  - Short answers spoken.
- **3.6 Voice profiles (§3b).**
  - The person's consent file in the hive, written or spoken.
  - The embeddings store; matching with thresholds.
  - A withdrawal deletes the profile on every machine.
  - `voices --check|--export|--import`.
- **3.7 Online calls and the second pass.**
  - Display names as hints.
  - A full re-transcription and the final minutes on a GPU server through glia, after the person's yes.
- **3.8 Later.** A device per person with crosstalk removal.

## Tests

- **Unit tests:** chunking, merging, consent gating and proposal validation, against a stub engine (no model, no
  network, no claude).
- **End to end:** a short recorded fixture in two languages with known items. The expected proposals are checked
  by kind and owner, not by wording.
- **`check`** is the doctor for audio.

## Do not build

- No paid speech-to-text, and no API key.
- No audio in git.
- No voice profile without the person's own consent file in the hive, no profile in git, and none kept after a
  withdrawal.
- No emotion reading.
- No transcript without everyone's recorded consent, and none at all in work mode.
- No task written without a way to take it back.
