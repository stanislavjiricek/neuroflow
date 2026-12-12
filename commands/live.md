---
name: live
description: neuroflow live in the terminal — talk to Claude Code. One listener on your machine hears you, and what you say to neuroflow ("neuroflow, rerun the ICA for subject 7") goes into the Claude in front of you as the prompt you would have typed; the answer is read back in a few sentences. --focus listens only while a Claude terminal is in front, into that one; --global always, into the Claude you used last. --voice off keeps the answers on screen only. --wake context needs no name: it takes what is plainly meant for Claude. Transcribed on your machine; no audio or transcript kept. Needs the neuroflow mod. --stop, --status, --setup.
phase: utility
reads:
  - ~/.neuroflow/app/live/config.json
writes:
  - ~/.neuroflow/app/live/                  # config.json, control.json, listen.json, ended.json, sessions/, inbox/, replies/, listen.log, env/ (machine-local, never synced)
  - ~/.neuroflow/app/models/                # the speech models and voices, only after the person's yes (--setup)
lifecycle: light
argument-hint: "[--focus | --global | --voice on|off | --wake name|context | --stop | --status | --setup]"
---

# /live

neuroflow live in the terminal: you speak, Claude Code gets the prompt. One listener runs on the machine for every
Claude Code session open there. What you say to neuroflow — its name, then the request — is read into the prompt you
would have typed and goes into one session, where the neuroflow mod submits it. The answer is read back aloud in a few
sentences — or, with `--voice off`, only shown in the session as any answer is — and for a few seconds after it a
follow-up needs no name. A long request said with pauses is read and sent once, when you stop. With `--wake context`
no name is needed at all: the reader takes what is plainly meant for Claude and lets the rest of the room's talk go.
"neuroflow, stop" stops the turn and the voice; speaking over the voice stops it — with `--wake context` a short
"mhm" does not, the name or a sentence does. The reader's model is this machine's `reader` setting (default sonnet;
`meeting_live.py settings --set reader=haiku` for a cheaper one).

The skill that owns the scripts is `neuroflow:phase-meeting` (its **neuroflow live in the terminal** section). In what
follows, `<listen>` means `python <phase-meeting skill base dir>/scripts/live_listen.py`.

## The two modes

| Mode | Listens | The words go to |
|---|---|---|
| `focus` (default) | only while a Claude Code terminal has the focus; with none in front it pauses and closes the microphone | the Claude terminal in front |
| `global` | always | the Claude in front, else the one you used last |

A terminal that does not tell Claude Code whether it has the focus (some do not: an older console, some remote
sessions) counts as in front for focus mode, the one used last among such terminals: there focus mode listens as
global mode does. Windows Terminal, the macOS terminals and most Linux terminals tell it.

Words that name another open session or its folder ("in the paper project, rerun the figures") go to that one. The
mode is this machine's own (`~/.neuroflow/app/live/config.json`); `--focus` and `--global` switch it, also while
it listens, and so does saying it ("neuroflow, listen everywhere").

## The person's yes, and what leaves the machine

- **Starting `/live` is the yes** for what follows: while it runs, what the person says to neuroflow — with its name,
  or as a follow-up within a few seconds of its answer, as the reader judges — is submitted as their prompt, without
  a preview. Nothing else said in the room is. `/neuroflow:live --stop` (or "neuroflow, stop listening") ends it.
- **Heard and dropped.** The microphone is transcribed on this machine; no audio is written, and no transcript is
  kept. Only an utterance with the name in it, or a follow-up, goes to the reader — a small model through `claude -p`,
  with no tools — together with the open sessions' folder names and the last three spoken prompts, so it can route
  and resolve "the same for subject 8". The prompt then stays in that session as a typed one does. With `--wake
  context`, every utterance goes to the reader, which drops what was not meant for Claude: switching it on is the yes
  for that.
- **What the files hold** (`~/.neuroflow/app/live/`, machine-local): the settings; while the listener runs, its state
  with the last words heard and sent (for the band), each session's presence, the prompts on their way and the answers
  waiting to be read aloud — all removed when the listener stops and again when one starts; why it last stopped; an
  error log that never holds what was said. A prompt older than 30 seconds is never submitted.

## With the neuroflow mod

`/neuroflow:live`, `--focus`, `--global`, `--voice on|off`, `--wake name|context`, `--stop` and `--status` are
answered in code, without a model turn: the mod
runs `<listen>` and says one line — with what this machine still needs and a pointer to `--setup` when it cannot start
yet. The mod also announces each session to the listener (its folder, whether its terminal has the focus, when you
last typed there), submits the prompts the listener sends it, ends a turn on a spoken stop, hands the answer back to
be read aloud, and draws the band: `◉ neuroflow live · focus · listening`, then what was heard and what was sent;
`⚠ … microphone silent — muted in the system?` when the microphone gives only silence. When the listener stops by
itself, a toast says why, once. `--setup` comes to you.

## Without the mod

Talking to Claude Code needs the mod: it is what puts the words into a session, and nothing in the prose can. When
`/live`, `--focus` or `--global` reaches you, the mod is not running: say so in one line, start no listener (it would
have no session to prompt and stop by itself), and offer the app's ring (`/neuroflow:app`, then `m`, where questions
and work by voice go to the session through the app) or `/neuroflow:notes --record` to record and transcribe.
`/neuroflow:doctor` says why the mod is not live. `--status`, `--stop`, `--voice`, `--wake` and `--setup` work as below
(the two settings are kept for the next start, and the app's ring and meetings by voice read them too).

## Step 1 — the mode

### `/live`, `--focus`, `--global` — start it, or switch the mode

With the mod only (above). `<listen> start [--mode focus|global] --json`:

- **Exit 0:** *"✔ neuroflow live is listening ({mode} mode) — say "neuroflow, …"; /neuroflow:live --stop ends it"*;
  with `switched`, *"✔ neuroflow live: {mode} mode"*.
- **Exit 1** with `missing`: this machine cannot run it yet. Name each missing part in one line and go on with
  `--setup` below (its one question asks first).
- **Exit 1** otherwise (the listener stopped at once, or did not start within 20 seconds), or **exit 2**: the message,
  and that `~/.neuroflow/app/live/listen.log` says why.

### `--voice off`, `--voice on` — answers on screen only, or read aloud

`<listen> voice off|on --json` (exit 0): this machine's setting, taken at once by a running listener and kept for the
next start. Off: no answer is read aloud and no tone plays; the answer shows in the session as any answer does, and
the band says `· no voice`. Said aloud too ("neuroflow, don't talk, just show it"). Answer *"✔ neuroflow live: answers
only on screen, no voice — /neuroflow:live --voice on reads them aloud again"*, or *"✔ neuroflow live: answers read
aloud again"*.

### `--wake context`, `--wake name` — no name needed, or the name first

`<listen> wake context|name --json` (exit 0): this machine's setting (`wake` in `~/.neuroflow/app/live/config.json`,
shared with the app's ring and meetings by voice — the app's Settings → Voice switches it too), taken by a running
listener at once. `context`: no name needed — every utterance goes to the reader, which judges from the words and the
sessions whether it was meant for Claude, and drops the rest; the band says `· no name needed`. `name` (the default):
the name first, as above. Answer *"✔ neuroflow live: no name needed — it takes what is plainly meant for Claude;
/neuroflow:live --wake name asks for the name again"*, or *"✔ neuroflow live: say neuroflow first —
/neuroflow:live --wake context needs no name"*.

### `--stop`, `--status`

`<listen> stop --json`: exit 0 *"✔ neuroflow live stopped"*, exit 1 *"○ neuroflow live was not running"*.
`<listen> status --json`: exit 0 where it listens, in which mode and into which session (or paused); exit 1 *"○
neuroflow live is off — /neuroflow:live starts it"*. A listener also stops by itself two minutes after the last
Claude Code session on the machine closed, and when you say "neuroflow, stop listening".

### `--setup` — this machine, in one step

Every machine sets itself up, its own way: which Python, which architecture, which microphone, which voice.
`<listen> install` decides it here and installs nothing without `--yes`; without it, it writes only this machine's
setting of which Python live runs in, when that Python is ready.

1. **The plan.** `<listen> install --json`.
   - **Exit 0:** ready (`python` is where live runs). Go to 2.
   - **Exit 1** with `plan`: what this machine needs, each with `what` and `mb`, and `mb` the total; `native` is
     its architecture. The plan keeps a Python that already has the packages; otherwise it makes neuroflow's own
     Python environment in `~/.neuroflow/app/live/env`, from the best Python here — of this machine's own
     architecture, since an x64 Python emulated on an ARM64 machine transcribes about five times slower — so the
     person's own Python is never changed.
   - **Exit 1** with `finding` and `manual`: no Python here can make an environment. Give each `manual` item's `how`
     (install Python 3.12, or the system's venv module) and stop.
   - **Exit 2:** say why.
2. **The voice.** Answers are read aloud in the person's language. When the installed voices (`<listen> check
   --json` → `voices`) have none for it, add the Piper voice for that language and region from sherpa-onnx's
   `tts-models` release (`{lang_REGION-name-quality}`, about 64 MB) to the plan as `--voice {name}`. No voice: no
   speech; the band still shows the answer. When step 1 was ready and a voice is there, go to 4.
3. **One question.** Show the plan in short form (each line, then the total size) and ask with `AskUserQuestion`:
   **Install it** / **Not now**. It downloads from PyPI and from the sherpa-onnx releases on GitHub, so the person's
   yes comes first. On yes: `<listen> install --yes [--voice {name}] --json` (a few minutes; it never runs `sudo`).
   - **Exit 0:** ready. Say what was installed (`done`) and where live runs.
   - **Exit 1** with `manual`: a part only the person can add — on Linux the PortAudio library, from the system's
     package manager. Give its `how` and say to run `/neuroflow:live --setup` again afterwards.
   - **Exit 1** with `finding` (pip, the environment): show it with its `log`, and stop.
   - **Exit 1** otherwise: the check after installing still misses something — show `check.missing`.
4. **The microphone.** The system's default is used. `<listen> devices --json` lists this machine's microphones (exit
   1 with `finding` when the recorder is not installed yet: go back to 1); when the person names another,
   `<listen> setup --device {index or name} --json`. On macOS the system asks once whether the terminal may use the
   microphone; on Windows, *Settings → Privacy → Microphone* must let desktop apps use it (the band says
   *microphone silent* when the system gives only silence).
5. Then `/neuroflow:live` starts it.

The Python `install` chose is this machine's speech Python: `meeting_audio.py`, run from a Python without the speech
engine, hands its command to it, and the app's server starts in it — so `/neuroflow:notes --record` and the app's
Live view use the same engine.

## At end

Nothing in the project changes; write no session line. Only `~/.neuroflow/app/live/` and `~/.neuroflow/app/models/`
on this machine are written.
