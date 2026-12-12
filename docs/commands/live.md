---
title: /live
---

# `/neuroflow:live`

**Talk to Claude Code. One listener on your machine hears you, and what you say to neuroflow — "neuroflow, rerun the
ICA for subject 7" — goes into the Claude in front of you as the prompt you would have typed. The answer is read back
in a few sentences, and for a few seconds after it a follow-up needs no name.**

Speech is transcribed on your machine; no audio and no transcript is kept. It needs the [neuroflow
mod](../concepts/mods.md), which puts the words into Claude Code.

---

## Modes

| Command | What it does |
|---|---|
| `/neuroflow:live` | Starts listening in this machine's mode (focus, unless you chose global) |
| `--focus` | Listens only while a Claude Code terminal has the focus, into that one; with none in front it pauses and closes the microphone |
| `--global` | Always listens, into the Claude in front, else the one you used last |
| `--voice off` | Answers only on screen, as any answer in the session — no voice, no tone (`--voice on` reads them aloud again); takes effect at once |
| `--wake context` | No name needed: everything you say goes to the small reader, which takes only what is plainly meant for Claude (`--wake name` asks for the name again); the same switch as Settings → Voice in the app |
| `--stop` | Stops listening |
| `--status` | Whether it listens, in which mode, and into which session |
| `--setup` | Sets this machine up in one step: asks once, then installs what live needs |

Many Claude Code sessions open at once? In **focus** mode the words go where you clicked last; in **global** mode
they go to the one you typed into or clicked last, even while you are in another window. Name another session's
folder ("in the paper project, rerun the figures") and they go there. You can switch the mode aloud too: "neuroflow,
listen everywhere". A terminal that does not tell Claude Code whether it has the focus (an older console, some remote
sessions) counts as in front, so focus mode listens there as global mode does; Windows Terminal, the macOS terminals
and most Linux terminals tell it.

## What you see

One line above the prompt. In the session your words go to:

```
◉ neuroflow live · focus · listening  ▮▮▮▯▯
◉ neuroflow live · focus · reading what you said  “neuroflow, run the tests”
● neuroflow live · focus · go on  ▮▯▯▯▯  → “run the tests”
◉ neuroflow live · focus · speaking · speak to stop it
```

The mark pulses while it listens, and the bar is the microphone's level; `⚠ … microphone silent — muted in the
system?` means the system gives it only silence. In every other session the line is dim and says where the words go
(`○ neuroflow live · focus  → paper`). The prompt appears in the chat as if you typed it.

## What you can say

| You say | What happens |
|---|---|
| "neuroflow, …" and a request | The request, cleaned of fillers and with every detail kept, is submitted as your prompt; the name is heard best in the same breath as the request |
| a follow-up right after the answer | It needs no name for a few seconds |
| "neuroflow", a pause, then the request | Taken as one call, even when the recogniser misheard the name said on its own |
| a long request, with pauses to think | Read and sent once, as one prompt, when you stop: a pause of a second or two does not cut it in two (after a longer one, the rest follows as a second prompt) |
| "neuroflow, stop" while it works or speaks | The turn stops, in the session answering you, and the voice stops |
| only "neuroflow" while it speaks | The voice stops and it listens |
| "neuroflow, open the tasks" | A command said aloud is written as the command (`/neuroflow:tasks`) |
| "neuroflow, listen only here" / "everywhere" | Switches focus or global mode |
| "neuroflow, don't talk, just show it" / "read it aloud again" | Switches the voice off or on |
| "neuroflow, stop listening" | Ends live |
| a sentence that only mentions neuroflow | Nothing: it is not a request ("in neuroflow we put that in the tasks") |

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

## Your yes, and what leaves your machine

Starting `/neuroflow:live` is your yes: while it runs, what you say to neuroflow is submitted as your prompt, without
a preview. Only an utterance with the name in it, or one said right after neuroflow answered, goes to a small model
(through `claude -p`, with no tools) that reads it into a prompt — with the open sessions' folder names and your last
three spoken prompts, so it can route and resolve "the same for subject 8". The prompt then stays in your session like
a typed one. Everything else said in the room is dropped where it was heard. With **no name needed** (`--wake
context`, or Settings → Voice in the app) every utterance goes to that small model, which drops what was not meant for
Claude: switching it on is your yes for that, and `--wake name` takes it back.

`~/.neuroflow/app/live/` is machine-local and never synced: the settings, and while the listener runs its state (the
last words heard and sent, for the band), each session's presence, the prompts on their way and the answers to read
aloud — removed when it stops. A prompt older than 30 seconds is never submitted.

## From a shell

```bash
python <neuroflow plugin folder>/skills/phase-meeting/scripts/live_listen.py install          # what this machine needs
python <neuroflow plugin folder>/skills/phase-meeting/scripts/live_listen.py start --mode global
python <neuroflow plugin folder>/skills/phase-meeting/scripts/live_listen.py stop
```

The listener needs `claude` on the `PATH` (it reads what you say through it), and a Claude Code session with the
neuroflow mod to put the prompts in: with no session it stops by itself after two minutes.
