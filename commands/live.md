---
name: live
description: neuroflow live in the terminal — talk to Claude Code. One listener on your machine hears you, and what you say to neuroflow ("neuroflow, rerun the ICA for subject 7") goes into the Claude in front of you as the prompt you would have typed; the answer is read back in a few sentences. --focus listens only while a Claude terminal is in front, into that one; --global always, into the Claude you used last. Transcribed on your machine; nothing kept. --stop, --status, --setup.
phase: utility
reads:
  - ~/.neuroflow/app/live/config.json
writes:
  - ~/.neuroflow/app/live/                  # config.json, listen.json, sessions/, inbox/, replies/, listen.log (machine-local, never synced)
lifecycle: light
argument-hint: "[--focus | --global | --stop | --status | --setup]"
---

# /live

neuroflow live in the terminal: you speak, Claude Code gets the prompt. One listener runs on the machine for every
Claude Code session open there. What you say to neuroflow — its name, then the request — is read into the prompt you
would have typed and goes into one session, where the neuroflow mod submits it. The answer is read back aloud in a few
sentences, and for a few seconds after it a follow-up needs no name. Say "neuroflow, stop" (or only "neuroflow")
while it speaks or works, and it stops.

The skill that owns the scripts is `neuroflow:phase-meeting` (its **neuroflow live in the terminal** section). In what
follows, `<listen>` means `python <phase-meeting skill base dir>/scripts/live_listen.py`.

## The two modes

| Mode | Listens | The words go to |
|---|---|---|
| `focus` (default) | only while a Claude Code terminal has the focus; with none in front it pauses and closes the microphone | the Claude terminal in front |
| `global` | always | the Claude in front, else the one you used last |

Words that name another open session or its folder ("in the paper project, rerun the figures") go to that one. The
mode is this machine's own (`~/.neuroflow/app/live/config.json`); `--focus` and `--global` switch it, also while
it listens, and so does saying it ("neuroflow, listen everywhere").

## What leaves the machine

- The microphone is transcribed on this machine; no audio and no transcript is written anywhere.
- Only an utterance with the name in it, or one said right after neuroflow answered or was called, goes to the model
  that reads it into a prompt (a small model through `claude -p`, no tools) — and the prompt goes into your session,
  as any typed prompt does. Everything else said in the room is dropped where it was heard.
- `~/.neuroflow/app/live/` is machine-local: the settings, the listener's state, each session's presence and inbox,
  the answers waiting to be read aloud, and an error log that never holds what was said.

## With the neuroflow mod

`/neuroflow:live`, `--focus`, `--global`, `--stop` and `--status` are answered in code, without a model turn: the mod
runs `<listen>` and says one line. The mod also announces each session to the listener (its folder, whether its
terminal has the focus, when you last typed there), submits the prompts the listener sends it, ends a turn on a spoken
stop, hands the answer back to be read aloud, and draws the band: `◉ neuroflow live · focus · listening`, then what was
heard and what was sent. `--setup` comes to you.

## Without the mod

The listener has no session to prompt: the mod is what puts the words into Claude Code. Say so in one line, and offer
the app's ring (`/neuroflow:app`, then `m`, where questions and work by voice run without the mod's band) or
`/neuroflow:notes --record` to record and transcribe. `--status`, `--stop` and `--setup` still work as below.

## Step 1 — the mode

### `/live`, `--focus`, `--global` — start it, or switch the mode

`<listen> start [--mode focus|global] --json`.

- **Exit 0:** *"✔ neuroflow live is listening ({mode} mode) — say "neuroflow, …"; /neuroflow:live --stop ends it"*;
  with `switched`, *"✔ neuroflow live: {mode} mode"*.
- **Exit 1** with `missing`: this machine cannot run it yet. Name each missing part in one line and go on with
  `--setup` below (its one question asks first).
- **Exit 1** otherwise, or **exit 2**: the message, and that `~/.neuroflow/app/live/listen.log` says why.

### `--stop`, `--status`

`<listen> stop --json`: exit 0 *"✔ neuroflow live stopped"*, exit 1 *"○ neuroflow live was not running"*.
`<listen> status --json`: exit 0 where it listens, in which mode and into which session (or paused); exit 1 *"○
neuroflow live is off — /neuroflow:live starts it"*. A listener also stops by itself two minutes after the last
Claude Code session on the machine closed, and when you say "neuroflow, stop listening".

### `--setup` — this machine, in one step

Every machine sets itself up, its own way: which Python, which architecture, which microphone, which voice.
`<listen> install` decides it here and installs nothing without `--yes`.

1. **The plan.** `<listen> install --json`.
   - **Exit 0:** ready (`python` is where live runs). Go to 4.
   - **Exit 1:** `plan` lists what this machine needs, each with `what` and `mb`, and `mb` the total; `native` is
     its architecture. The plan keeps a Python that already has the packages; otherwise it makes neuroflow's own
     Python environment in `~/.neuroflow/app/live/env`, from the best Python here — of this machine's own
     architecture, since an x64 Python emulated on an ARM64 machine transcribes about five times slower — so the
     person's own Python is never changed.
   - **Exit 2:** say why.
2. **The voice.** Answers are read aloud in the person's language. When the installed voices (`<listen> check
   --json` → `voices`) have none for it, add the Piper voice for that language and region from sherpa-onnx's
   `tts-models` release (`{lang_REGION-name-quality}`, about 64 MB) to the question below as `--voice {name}`. No
   voice: no speech; the band still shows the answer.
3. **One question.** Show the plan in short form (each line, then the total size) and ask with `AskUserQuestion`:
   **Install it** / **Not now**. It downloads from PyPI and from the sherpa-onnx releases on GitHub, so the person's
   yes comes first. On yes: `<listen> install --yes [--voice {name}] --json` (a few minutes; it never runs `sudo`).
   - **Exit 0:** ready. Say what was installed (`done`) and where live runs.
   - **Exit 1** with `manual`: a part only the person can add — on Linux the PortAudio library, from the system's
     package manager. Give its `how` and say to run `/neuroflow:live --setup` again afterwards.
   - **Exit 1** with `finding` (pip, the environment): show it with its `log`, and stop.
4. **The microphone.** The system's default is used. `<listen> devices --json` lists this machine's microphones;
   when the person names another, `<listen> setup --device {index or name} --json`. On macOS the system asks once
   whether the terminal may use the microphone; on Windows, *Settings → Privacy → Microphone* must let desktop apps
   use it (an empty level bar while speaking means it does not).
5. Then `/neuroflow:live` starts it.

The same Python serves `/neuroflow:notes --record` and the app's Live view on this machine: `meeting_audio.py` and
the app's server run in it when their own Python has no speech engine.

## At end

Nothing in the project changes; write no session line. Only `~/.neuroflow/app/live/` on this machine is written.
