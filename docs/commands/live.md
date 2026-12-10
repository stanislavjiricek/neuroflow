---
title: /live
---

# `/neuroflow:live`

**Talk to Claude Code. One listener on your machine hears you, and what you say to neuroflow — "neuroflow, rerun the
ICA for subject 7" — goes into the Claude in front of you as the prompt you would have typed. The answer is read back
in a few sentences, and for a few seconds after it a follow-up needs no name.**

Speech is transcribed on your machine; no audio and no transcript is kept. It needs the neuroflow mod, which puts the
words into Claude Code.

---

## Modes

| Command | What it does |
|---|---|
| `/neuroflow:live` | Starts listening in this machine's mode (focus, unless you chose global) |
| `--focus` | Listens only while a Claude Code terminal has the focus, into that one; with none in front it pauses and closes the microphone |
| `--global` | Always listens, into the Claude in front, else the one you used last |
| `--stop` | Stops listening |
| `--status` | Whether it listens, in which mode, and into which session |
| `--setup` | Sets this machine up in one step: asks once, then installs what live needs |

Many Claude Code sessions open at once? In **focus** mode the words go where you clicked last; in **global** mode
they go to the one you typed into or clicked last, even while you are in another window. Name another session's
folder ("in the paper project, rerun the figures") and they go there. You can switch the mode aloud too: "neuroflow,
listen everywhere".

## What you see

One line above the prompt. In the session your words go to:

```
◉ neuroflow live · focus · listening  ▮▮▮▯▯
◉ neuroflow live · focus · reading what you said  “neuroflow, run the tests”
● neuroflow live · focus · go on  ▮▯▯▯▯  → “run the tests”
◉ neuroflow live · focus · speaking · say neuroflow to stop
```

The mark pulses while it listens, and the bar is the microphone's level. In every other session the line is dim and
says where the words go (`○ neuroflow live · focus  → paper`). The prompt appears in the chat as if you typed it.

## What you can say

| You say | What happens |
|---|---|
| "neuroflow, …" and a request | The request, cleaned of fillers and with every detail kept, is submitted as your prompt |
| a follow-up right after the answer | It needs no name for a few seconds |
| "neuroflow, stop" or only "neuroflow" while it works or speaks | The turn stops; the voice stops |
| "neuroflow, open the tasks" | A command said aloud is written as the command (`/neuroflow:tasks`) |
| "neuroflow, listen only here" / "everywhere" | Switches focus or global mode |
| "neuroflow, stop listening" | Ends live |
| a sentence that only mentions neuroflow | Nothing: it is not a request |

## Setup, once per machine

`/neuroflow:live --setup` looks at the machine and installs what it needs after one yes: the local speech engine and
microphone recorder (about 60 MB), the speech models (about 490 MB) and a voice in your language (about 64 MB).

- **Your own Python is never changed.** A Python that already has the packages is used; otherwise neuroflow makes its
  own environment in `~/.neuroflow/app/live/env`, from the best Python on the machine — of the machine's own
  architecture, so an ARM64 laptop gets a native ARM64 engine, about five times faster than an emulated one.
- **Windows, macOS and Linux**, x64 and ARM64. On Linux the PortAudio library comes from your package manager; on
  macOS the system asks once whether the terminal may use the microphone; on Windows, *Settings → Privacy →
  Microphone* must let desktop apps use it.
- The same engine then serves `/neuroflow:notes --record` and the app's Live view.

## What leaves your machine

Only an utterance with the name in it, or one said right after neuroflow answered, goes to a small model (through
`claude -p`, with no tools) that reads it into a prompt — and the prompt goes into your session like a typed one.
Everything else said in the room is dropped where it was heard. `~/.neuroflow/app/live/` holds the settings, the
listener's state and each session's presence; it is never synced.

## Without Claude Code

```bash
python <neuroflow plugin folder>/skills/phase-meeting/scripts/live_listen.py install          # what this machine needs
python <neuroflow plugin folder>/skills/phase-meeting/scripts/live_listen.py start --mode global
python <neuroflow plugin folder>/skills/phase-meeting/scripts/live_listen.py stop
```

The listener runs without the mod, but then nothing puts its prompts into a session.
