---
title: Changelog
---

# Changelog

Every neuroflow release, newest first. The README on GitHub shows only the newest one.

## 0.2.47

**In short:** a recorded team meeting comes out whole: this machine records the microphone itself, so no minutes are lost when the window is hidden, and the final pass writes minutes with an outcome for every tension, each update under its person and one language throughout.
**Try:** `/neuroflow:app`, record a team meeting in the Voice panel, and look at its Notes and Updates after the close.

- **Nothing lost when the window is hidden** — a 43-minute test meeting lost about 3.5 minutes of sound, up to a third of the tension round, because the browser stopped handing it over; the app's server now records the meeting's microphone itself (Settings → Voice → Record with: this machine), and a browser recording fills what it lost with silence, so the times stay true, and says how much ([meetings by voice](commands/meeting.md))
- **Minutes, not a paraphrased transcript** — the final pass reads the whole meeting at once and writes a few lines per agenda stop, which replace the tick-by-tick digest in the Notes at the close; it also proposes what the live ticks missed, a test meeting's final pass had returned nothing
- **Every tension gets an outcome** — the extractor knows which item comes next and which tensions were talked through without one, and proposes the outcome as the talk moves on; the final pass proposes one for every tension still without
- **An update is someone's** — an update proposal names whose it is (a member, or a guest by name), never the person recording; the app asks when it does not know, and the close writes it under that person's block in the Updates, or in a new block for a guest
- **One person, one voice** — voices that are one person are merged as the meeting goes and at its end, by how alike their lines sound together and by voice profiles; a short line never starts a voice of its own; the test meeting went from 132 voices to 8, with a fifth of its lines unnamed instead of two thirds, and a transcript set that is still mostly unnamed says so
- **One language** — the digest, the proposals and the minutes are in the agenda's language, whatever was spoken (Settings → Voice; `meeting_live.py settings --set lang=…`)
- **A skipped meeting is cancelled** — "no meeting next week" said in the room is proposed as a decision; a yes also cancels that date of the series
- **A team task needs no project** — a task said in a hive meeting is the team's task at once, with or without an owner and a project card, and the CLI close no longer blocks on a missing card ([`/meeting`](commands/meeting.md)); a task from an update no longer reads "from the tension", and `— from the tension: …` after an action item is the task's note, not part of its title
- **One close for a live meeting** — `/neuroflow:meeting --close` on a hive meeting the app ran live says to close it in the app, which merges the live notes, updates and outcomes; `--ignore-live` closes it without them
- **Attendees filled in** — a team meeting closed with an empty attendee list gets the people the recording heard and those who were in the meeting in the app
- **By person** — the meeting view groups updates and tensions under each person, with a filter: everyone, me, or one person; the close names a project card in place when a task needs one
- **No error while a recording is written** — on Windows, a window asking about a recording the moment its `session.json` was being replaced got an error; the read now waits that moment out

## 0.2.46

**In short:** a meeting recorded by voice keeps a cleaner record — nothing it already has is proposed twice, the check-in and the closing have a place of their own, one person stays one voice, the newest is on top, and closing the meeting ends the recording.
**Try:** `/neuroflow:app`, open a team meeting with a prepared update and record it in the Voice panel.

- **Nothing proposed twice** — a tension or an update that is already on the agenda, or was proposed before in other words, is no longer proposed again; a test meeting got its one new tension twice and its prepared update back as a new one ([meetings by voice](commands/meeting.md))
- **Every round has its place** — the extractor sees the agenda's rounds (a check-in, the updates, the tensions, a closing) as well as their items, so talk in a round without an item is no longer "outside the agenda", and the rest of the updates round no longer lands under its first prepared update
- **An update said in the room joins the Updates** — written beside the prepared ones in the agenda, one level with them, instead of as a line of the notes
- **Closing ends the recording** — a meeting closed while it records stops its recording on that machine first; before, the microphone ran on and what was said after the close reached the team's live file
- **Notes in the order said** — one minute's notes were sorted A–Z at the close; now they keep the order they were said in
- **One voice stays one** — a line shorter than 2.5 s joins the nearest voice heard in the meeting (a person named by their own voice profile included) instead of starting a new one, so one person's "and another thing" is no longer three more voices
- **Who said it, before it is read** — the extractor reads a line only after its voice is labelled, and never writes a line it cannot place as "an unknown voice"
- **Newest on top** — in the Voice panel's three columns (Transcript, What is happening, Actionable) the newest is on top, so what happens now is in view without scrolling; `y` and `n` answer the proposal at the top
- **A meeting's tension is the meeting's** — a tension added during a team meeting is no longer tagged with the project the window happened to be open in

## 0.2.45

**In short:** neuroflow live hears its name said on its own — "neuroflow", a pause, then the question — even when the recogniser turns the name into other words, and it takes an instruction the recogniser heard as "I rename…" as the instruction.
**Try:** `/neuroflow:live`, then say "neuroflow", wait a second, and ask "what's new?"

- **The name said apart** — the recogniser does not know the name, and said on its own it may come out as ordinary words ("never of love", "near a flow"); a few words heard without the name, followed within a few seconds by a request, now go to the reader together, which takes them as a call only when they sound like "neuroflow" — "hi." or "okay." before a question stay in the room ([`/live`](commands/live.md#what-you-can-say))
- **An instruction heard as a statement** — a concrete change with its names said as if about oneself ("I rename the folder results to outputs") is read as the instruction the recogniser turned it from; a plan or an opinion ("I'll do it tomorrow", "I think the tests fail because…") stays a remark
- **A steadier reader, your choice** — the model that reads what you say to neuroflow is now its own setting, `reader`, default sonnet: on the borderline sentences (a question to a colleague, a remark about the work) it decided the same every time where haiku wavered, and it answered faster; `meeting_live.py settings --set reader=haiku` takes the cheaper one; Settings → Voice shows it
- **Checked** — 152 spoken scenarios (the 149 of 0.2.43 and three that guard the new call), spoken by the local voice into the listener's own pipeline with the released defaults: all 152 pass

## 0.2.44

**In short:** neuroflow live sends a spoken request where you meant it — to another session only when you name it — and never drops a request because its session blinked for a moment.
**Try:** `/neuroflow:live --wake context`, then "in the paper project, check the citations"

- **Routed only when named** — the reader could send a request to another open session because its topic fitted that project ("when is the abstract due?" to the paper); now a session other than the one in front is chosen only when the words name its folder (within a few letters, as the recogniser splits names) ([`/live`](commands/live.md#what-you-can-say))
- **Never dropped for a blink** — a request heard while a session was in front goes to it even when that session's presence vanished for a moment while the request was read (a busy machine, a presence being rewritten)
- **Checked again** — the 149 spoken scenarios of 0.2.43 run on the released code found two real misses, fixed here; on this release 147 of 149 pass — the two left are an instruction the recogniser turned into a statement about oneself, and the name said alone in the synthetic voice

## 0.2.43

**In short:** neuroflow live hears you out — every request is judged on its own (no more "it works a few times, then nothing"), a long request said with pauses reaches Claude once and whole, the first word is no longer lost, and without the name it tells a request from a remark more reliably.
**Try:** `/neuroflow:live --wake context`, then ask for something long, with a pause to think in the middle

- **Every request judged on its own** — the small model that reads what you said kept the last dozen utterances in its context, and a request said again, or after a few others, could be taken as already done and dropped; now each utterance is read by a fresh process, booted while the one before answered, in `/live` and in the app's voice commands alike
- **One request, however long** — the recogniser still splits speech at a pause, but while you speak on, each piece waits for the next and the whole request is read and sent once when you stop (a pause of a second or two keeps it whole; after a longer one the rest follows as a second prompt), up to 4,000 characters (was 2,000); a follow-up right after it needs no name ([`/live`](commands/live.md#what-you-can-say))
- **Nothing lost at the start or the middle** — half a second before the speech is kept, so a soft first word (one starting with "s" or "f") is heard; a session's presence being rewritten, or a window switch, no longer resets the words in progress (the cause of "it works a few times, then hears nothing"): the target is kept for 2 seconds
- **The name, however it is heard** — the name is also matched by rough sound, so "nojroflou", "eurofloff" or "niraflo" still count, while "never follow", "no reply" or "your follow-up" do not
- **Called, then misheard** — "neuroflow" followed by a request the recogniser garbled is read as its likeliest short request instead of being dropped; the name followed by a statement ("in neuroflow we sorted that") stays a mention; a remark or a complaint with no request in it ("that's an interesting plot") stays in the room; a remark and a clear request in one breath send only the request; words that begin with a session's name are an instruction to it even when the verb was misheard; the prompt keeps the language you spoke, never translated
- **Tested with 149 spoken scenarios** — requests, remarks, calls to colleagues, phone talk, commands, routing, stop, long dictation and follow-ups, in two languages, with and without the name, spoken by the local voice into the listener's own pipeline: 148 pass; the misses they found are what this release fixes
- **Routing that holds** — words that begin with another open session's folder go to it even when the reader named no session or the one in front, and a folder name the recogniser split or misheard by a letter still counts
- **Fixed** — a failing reader is logged in `listen.log` (never the words), so a request that did nothing is explained; in the app, Esc while the ring's microphone is still opening or a command is being read stops it at once, and nothing is done with what was heard
- **Not yet:** the name said alone, with the request only after a pause, is heard less surely than the name in a sentence — say it with the request

## 0.2.42

**In short:** meetings by voice keep up and understand you: what is said is written and shown while the meeting runs, "neuroflow, make that a task" becomes a task to accept, the people heard are named as they introduce themselves, and every live reaction is several times faster — in the terminal and in the app.
**Try:** `/neuroflow:meeting --live <slug> --record`, then say "neuroflow, make a task for me: rerun the ICA for subject 7"

- **Written while it records** — in the terminal the digest goes into the meeting's notes as it is made, and the proposals, questions and voices to name reach the session as they come (Claude Code's Monitor tool runs `meeting_live.py follow`), with nobody typing; the mod's meeting pane follows the recording each second: REC and the time, the last words, the proposals waiting with *yes* and *no*, who was heard ([#303](https://github.com/stanislavjiricek/neuroflow/issues/303), [`/meeting`](commands/meeting.md#a-meeting-by-voice))
- **Ask neuroflow to do it** — "neuroflow, make a task for me" in a recorded meeting becomes a task proposal, owner and date filled from who said it and what; said before its content, it waits for the words and fills itself when they come; a later "…by Friday" or "no, Ben takes it" updates the proposal in place; only a real question is answered ([#305](https://github.com/stanislavjiricek/neuroflow/issues/305))
- **Proposals wait for you** — they stack up oldest first and each stays until it is answered; `y` and `n` take the oldest, the close lists every one still waiting and writes or drops it in place
- **Read once more at the end** — when the recording stops, a stronger model reads the whole transcript for what the quick reads missed; its finds wait as *after the meeting* proposals (Settings → Voice switches it off)
- **The agenda follows the talk** — in the app the current item moves when the conversation does, not only on "next", and the terminal's meeting pane shows the item the talk is on; a meeting without an agenda says *Open discussion*, one not yet started names its first item — never a bare "Before the agenda"
- **People by name** — voices are named as soon as the talk says who they are: a self-introduction, someone answering to their name (shown with `?` until sure); a voice heard often that nobody named is asked about (*Who is Voice 2?*), answered with a tap, `S2 = Dana` in the terminal, or aloud; every name and every line stays correctable — press a name to rename that voice everywhere, earlier lines too, or to give one line to someone else
- **Your voice profile, one click away** — Settings → Voice switches on, per team, that neuroflow may recognise your voice in that team's meetings (its consent text first, your own press; withdrawing deletes it), and the close of a meeting you recorded offers it once
- **No name needed, by choice** — `wake: context` (Settings → Voice, or `/neuroflow:live --wake context`) sends every utterance, as text, to the small reader, which judges whether it was meant for neuroflow and drops the rest; answers aloud or on screen only from the meeting panel too; one settings file per machine for the app, meetings and `/live`
- **Fast** — the model sessions start before they are needed and a fresh one stands by before a restart; the readers run with their own short prompt; a line naming neuroflow is read at once, a lone line after 3 s instead of 6; answers are spoken sentence by sentence; a 2-hour meeting's state is read in 13 ms instead of 254, the speaker labels in 20 ms instead of 1.35 s; the app redraws proposals on the extractor's own event
- **Fixed** — on Windows, a reader holding `live.json` no longer ends a recording with WinError 5: the write is tried again, the status file is written best effort, and the transcriber survives a passing file error ([#304](https://github.com/stanislavjiricek/neuroflow/issues/304)); `meeting_live.py` takes `--json` after the subcommand and prints UTF-8, so a Windows console no longer stops the terminal extractor at its first `→`
- **Not yet:** a speculative transcript before the speaker's pause ends, moving voice profiles between machines

## 0.2.41

**In short:** neuroflow live in the terminal — talk to Claude Code. What you say to neuroflow goes into the Claude in front of you as the prompt you would have typed, or into the one you used last while you are elsewhere, and the answer is read back in a few sentences. One step sets each machine up, its own way.
**Try:** `/neuroflow:live --setup`, then `/neuroflow:live`, and say "neuroflow, what changed in this project today?"

- **Talk to Claude Code** — [`/live`](commands/live.md) starts one listener for the machine; "neuroflow, rerun the ICA for subject 7" becomes that prompt in your session, fillers dropped and every detail kept, a command said aloud written as the command (`/neuroflow:tasks`); a sentence that only mentions neuroflow does nothing
- **Many Claudes open** — `--focus` listens only while a Claude Code terminal is in front, into that one, and closes the microphone otherwise; `--global` always listens, into the one in front or the one you used last; name another session's folder and the words go there; switch it aloud too ("neuroflow, listen everywhere")
- **Hands-free, or on screen only** — the answer is read back in a few sentences, or with `/neuroflow:live --voice off` only shown in the session (switched at once, also aloud); a follow-up right after needs no name; "neuroflow, stop" stops the turn and the voice
- **One line on the band** — `◉ neuroflow live · focus · listening` with the microphone's level, what was heard and what was sent; the other sessions say where the words go, and a microphone the system mutes is named (`microphone silent — muted in the system?`)
- **One step per machine** — `/neuroflow:live --setup` asks once, then installs the speech engine, the microphone recorder, the models and a voice; a Python that has them is kept, otherwise neuroflow makes its own environment from the best Python of the machine's own architecture — your Python is never changed, nothing runs with `sudo`; Windows, macOS and Linux, x64 and ARM64
- **One speech Python per machine** — `/neuroflow:notes --record` and the app's Live view use the Python that setup chose, so the engine is installed once; [`/setup`](commands/setup.md) installs the same way
- **Fixed** — `meeting_audio.py check --json`, as the prose writes it, works (it took `--json` only before the command); an x64 Python emulated on an ARM64 Windows machine is recognised again (Python 3.12 reports the machine's architecture), so the five-times-slower warning shows
- **Not yet:** live in the terminal without the mod, a wake-word spotter that runs before the speech engine

## 0.2.40

**In short:** neuroflow live listens: press the ring above Ask Claude (or `m`), or say "neuroflow, …" with the wake phrase on, and speak — start a meeting, start notes, move to the next item, end, take a line back, ask the team's memory a question, or hand work to Claude in the project. It says the command back in your language and acts only on your yes; the clip is heard on your machine and dropped.
**Try:** `/neuroflow:app`, press `m`, and say "start the lab meeting"

- **Talk to neuroflow** — a ring above *Ask Claude* in every window of yours; the large ring opens over the view, listens, says back what it understood and waits for a yes (said, or `y`), then does it through the app's own routes ([`/app`](commands/app.md#talk-to-neuroflow))
- **Start a meeting by voice** — "start the lab meeting" finds the meeting, a series' date ("Monday's journal club") or creates a new one with an empty agenda; it asks whether everyone here agrees before it records, and that yes is a line of the meeting ([`/meeting`](commands/meeting.md#a-meeting-by-voice))
- **Read against what exists** — a small, fast model reads the words with the meetings, series and levels you have; a meeting it names that does not exist is refused, and nothing happens without a yes
- **"neuroflow, …" hands-free** — off by default, switched per machine; a name that sounds like "neuroflow" (also "neural flow", "neuro flow") only opens a candidate, and the model decides whether it was spoken *to* neuroflow — a mention is no command, at most a quiet *Was that for me?*; paused while you type and while the window is hidden
- **Questions out loud, quickly** — "when is the grant deadline?" is answered by a warm, read-only session in a few plain spoken sentences in your language (the screen shows it all, the AI area keeps it as a thread), and a follow-up keeps the context; in a meeting, "neuroflow, who is speaking?" is answered out loud from what was said
- **Stop it by its name** — say "neuroflow" while it answers (or press the ring, or `Esc`) and it stops talking and listens; a command ends when you stop speaking, not at a pause to think
- **Work by voice, and app requests run on their own** — in a project, a spoken request, a question sent from the app and a task given to the session run in your Claude Code session at once, as if typed; one session claims each, and the mod's `app_requests: offer` brings back the offer on the band
- **Meetings read better** — the transcript joins one voice's pieces into turns, the extractor reads each new line with the lines before it, and the people heard follow who named whom: your own name gives your voice, a name said by someone else does not, and "S3 is not Robert" corrects it
- **A local voice** — live speaks with a Piper voice for your language when [`/setup`](commands/setup.md) added one (its phrase bank rendered ahead, so the usual sentences play at once), else your browser's own local voice, else it only shows the sentence
- **New meetings from scripts too** — `meeting_series.py new` writes a one-off meeting with an empty agenda and never overwrites one that is there
- **Not yet:** the keyword spotter as a second wake detector, names in the phrase bank, moving voice profiles between machines, the meeting pane in the terminal

## 0.2.39

**In short:** a team meeting by voice — once everyone agrees, the room is transcribed on the recording machine and every few seconds neuroflow proposes the tasks, decisions and outcomes it heard; nothing is written until someone says yes. The people heard join the meeting, voice profiles exist only for those who ask for one, and the close writes the transcript per person.
**Try:** `/neuroflow:app`, open a team meeting, tick that everyone agreed and press **Record this meeting** — or `/neuroflow:meeting --live <slug> --record`

- **Meetings by voice** — the meeting's Voice panel in the [app](commands/app.md#meetings-by-voice) and `--live --record` in [`/meeting`](commands/meeting.md#a-meeting-by-voice) record the room after everyone agrees; each person answers for themselves (a tap in their own app, or a yes said aloud), and `REC` shows on every screen of the meeting
- **Proposals, never silent writes** — a small, fast model reads the new lines with the agenda, the roster and the tensions and proposes a task with an owner and a due date, a decision, a tension's outcome, a new tension or the next item; `y` writes it as the same live line a typed one is (so undo works), `n` drops it, and a task with no clear owner asks who
- **Three columns** — the transcript as it is heard, what is happening under each agenda item, and what to act on; the bullets and every accepted line sync through the hive like typed lines, so the others see the new tasks and decisions in their own app a little later
- **Who spoke** — voices are told apart within the meeting (S1, S2) and named by a name said in the room; the people heard appear under the panel
- **Voice profiles only with your consent** — your voice is recognised across meetings only with your own consent file in the hive (`consents/voice-profile/{you}.md`); a profile is voice embeddings, never audio, stays on the machines that record and is deleted when you withdraw
- **The transcript per person** — the close writes `meetings/transcripts/{meeting}/{handle}.md` at the meeting's level after a check for personal data; a person who said no is not in it, and once anyone said no, neither are the voices nobody named
- **The digest in the minutes** — the bullets of what happened join the meeting file's Notes at the close
- **Setup offers the voice model** — [`/setup`](commands/setup.md) lists the optional speaker model (about 26 MB) with the other extras

## 0.2.38

**In short:** neuroflow live begins — speak, and the words appear: record yourself, a lecture or a call on your own machine, watch the transcript arrive line by line in the app or above the prompt, and turn it into notes. Speech is transcribed locally, free, in 25 European languages; the audio never leaves the machine.
**Try:** `/neuroflow:setup` (its Live step), then `/neuroflow:notes --record`, or `/neuroflow:app` and `g v`

- **Notes by voice** — [`/notes --record`](commands/notes.md#recording-by-voice-record) records the microphone, a call's sound or both, transcribes as it records, and writes the notes (key points, decisions, action items, questions, references) with the transcript beside them in `notes/transcripts/`; typed lines join the recording by time, a misheard word is marked `[?]`, and someone else's talk needs their permission first
- **The Live view in the app** — `g v` opens a large breathing ring, `REC` and the time, a level meter per source, and the transcript arriving line by line, usually within half a second of a pause, with a readout of how fast; the microphone and a call's tab are captured in the browser and sent only to the app server on this machine ([`/app`](commands/app.md#live-notes-by-voice))
- **Live in the terminal** — while a terminal recording runs, the [mod](concepts/mods.md)'s band shows a pulsing ring, `REC`, the time, a level and the last words heard, and Claude Code's spinner says `neuroflow live`
- **Local speech-to-text, set up when you want it** — [`/setup`](commands/setup.md) checks the machine, lists what is missing with its size and installs it one piece at a time after your yes (the `sherpa-onnx` engine and the Parakeet v3 model); [`/doctor`](commands/doctor.md) and the `/neuroflow` welcome say whether it is ready; nothing else needs it
- **Windows, Linux and macOS** — one script, `skills/phase-meeting/scripts/meeting_audio.py`, checks the machine, downloads models, records (PortAudio for the microphone; WASAPI or the PulseAudio/PipeWire monitor for a call's sound), transcribes and deletes old audio; it says on each platform how to capture what it cannot
- **The audio is kept briefly** — recordings stay in `~/.neuroflow/app/audio/` on the recording machine and are deleted 7 days after they end (`meeting_audio_keep_days` in `~/.neuroflow/user.yaml`)
- **Fixed: the app missed three kinds of live update** — the event stream now also listens for `machines`, `glias` and `audio` events, so another machine's state and a glia's results refresh without a reload

## 0.2.37

**In short:** in a team meeting the group settles each tension the moment it agrees, any line said by mistake can be taken back (its task goes to the archive), the agenda reads round by round in large type for the room, and a glia script that fails can hand its job to Claude Code.
**Try:** `/neuroflow:app`, open a team meeting, and press `b`

- **Settle a tension live** — in the [app](commands/app.md)'s live meeting each tension offers *Decision…*, *Information only*, *Stays open* (and *Settled by its tasks* once it has tasks); [`/meeting --live`](commands/meeting.md) takes `info` and `open` while a tension is the current item; the close offers what was settled first and only confirms it (#297)
- **Take back a line said by mistake** — *Take back* on your own live lines, settled outcomes and the tasks you made at the meeting, and `undo` in `/meeting --live`; a task the line made moves to the hive's `archive` (never deleted), and nothing taken back reaches the meeting file (#297)
- **The agenda by rounds, readable in the room** — the meeting view shows every round as its own numbered section with its minutes and its items under it, and *Room view* (`b`) sets it in large type to read at a distance (#297)
- **Every live tension joins the one list** — a tension a participant's older app wrote into its own live file is added to the hive's `meetings/tensions.md` as its author's at the close, and ticked or carried like every other (#298)
- **When a glia script fails, Claude can finish the job** — a script rule's `run.on_failure` (`{prompt, allowed_tools}`) starts one capped Claude Code run with the exit code, the end of stderr and the log; it keeps the rule's limits, the ethics gate and the no-commit, no-push rules, and a job it finishes is `recovered`, for you to review ([`/glia`](commands/glia.md), #299)
- **neuroflow's project section survives another plugin** — where a plugin of an organization's managed tier continues past every person's own hook on the system prompt, the [mod](concepts/mods.md) notices after the first prompt, says so once, and sends the same section with your next prompt instead (#295)

## 0.2.36

**In short:** neuroflow now tells you when a newer version is out and takes you through the whole update with one key — Claude Code installs it, the plugins reload and `/neuroflow:migrate` brings your project up to date — and, if you like, `/neuroflow:migrate` starts on its own whenever a project is behind.
**Try:** `/neuroflow:migrate --update`

- **A notice when a newer neuroflow is out** — at the first neuroflow command of a session, neuroflow reads which version is published (one read of its public `plugin.json` on GitHub; nothing about you or your project is sent) and, when it is newer than the one you run, says so in one line after the version notice; offline it says nothing, `update_check: off` in `~/.neuroflow/user.yaml` or Claude Code's `DISABLE_UPDATES`, `DISABLE_AUTOUPDATER` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` turn it off, and a development copy is never checked ([Upgrading](upgrading.md#when-a-newer-neuroflow-is-out))
- **One key: update, reload, migrate** — the [mod](concepts/mods.md#updating-neuroflow-from-the-band)'s band shows `↑ neuroflow X is out — you run Y`; ^X Tab, then `u`, asks first (*Not now* on top), then Claude Code installs the update (`claude plugin update`), the plugins reload (`/reload-plugins`, run by the mod; when Claude Code does not let it, `u` puts it in the prompt) and [`/neuroflow:migrate`](commands/migrate.md) starts and shows its plan; the dashboard's now tab has the same row
- **`/neuroflow:migrate --update`** — the same without the mod: it installs the newest neuroflow through Claude Code's own CLI, then asks you to reload and run `/neuroflow:migrate`, so the migration runs with the new version's rules; when the update cannot run, it says why, gives the manual steps and migrates with the version you run
- **`auto_migrate`, off by default** — with `auto_migrate: on` in your `~/.neuroflow/user.yaml`, `/neuroflow:migrate` starts first in a session whose project is on an older neuroflow (with the mod as a terminal session starts, otherwise at your first neuroflow command); its plan and every yes stay as always, and it never starts in a run nobody watches; `/neuroflow:migrate` asks you once at its end, and the [app](commands/app.md)'s Settings has both switches under Updates
- **One script for the check and the update** — `skills/neuroflow-core/scripts/plugin_update.py` checks (`--json`), installs (`--apply`) and records the two settings (`--set`), for the commands and the mod alike

## 0.2.35

**In short:** meetings keep their promises: every tension is one line of one list and comes up at the one meeting it is for, every task a team meeting makes lands in that team's hive with its owner picked from the team, and the app's Claude panel is a single field that answers or does what you asked.
**Try:** `/neuroflow:app`, open a team meeting, join, and type `a: Check the coffee supply @dana`

- **A meeting with colleagues goes to their hive** — [`/meeting --new`](commands/meeting.md) takes the level from who attends (someone in a hive's `members.md`, a linked hive task; people from several hives: it asks) and always says which level it chose and why; your flowie is for meetings with nobody else
- **One list of tensions, each for one meeting** — every tension of a level is one line of its `meetings/tensions.md`, however it was added (`--tension`, a `t:` line, the app), for the meeting you name, a series' next date or the level's next meeting, and it shows only there; a tension can be parked and brought back, and two people adding one at once never conflict (`merge=union`, added by [`/migrate`](commands/migrate.md))
- **Every tension gets its outcome at the close** — the app's close asks what each tension came to (a decision, its tasks, information only, or *stays open* for the next meeting) and records it in the list; a meeting closed without one passes it on to the next meeting
- **Tasks land where the meeting decided** — every task of a team (hive) meeting goes to that hive's inbox, from an action, a tension, *Make a task* or `--close`, never to a project board; a project or flowie meeting's goes to `ready` when it has an owner; in the app the owner is a list of the team's people, or someone else
- **An action is a task at once** — in the app's live meeting, `a: … @dana` becomes Dana's task as you send it (`@` completes names with Tab), linked to the meeting and never made twice at the close; without an owner the app asks who
- **What a tension came to, under it** — the tasks made from a tension (board, column, owner) and the decisions and actions said while it was discussed are listed right under it, and the *Another task* label fits its button
- **One Claude window** — the app's Claude panel has one field and one *Send*: Claude answers, or does what you asked (moves or edits the task, adds tasks for the people you name, hands project work to Claude Code); asked from a team meeting, the task goes to that hive, linked to the meeting
- **Notifications instead of a second Inbox** — the app's Inbox view is now Notifications, *Dismiss* says what it does, and an assignment goes away once the task leaves `inbox`; every level tab shows its emoji, hives without their own get the hive one
- **Flowie changes made through Bash are synced too** — the flowie auto-sync hook also follows a Bash command that names your flowie, by path and with the same guards; a script that writes the flowie on its own is followed by the flowie's Sync step
- **The mod follows the same list** — the band's `· N to report` and the live meeting pane count only the tensions for that meeting (a tension added during the meeting shows as new), and a cancelled date is no longer named as the next meeting

## 0.2.34

**In short:** the app's meeting projector (beta) is now one presentation of the whole meeting for the team: every round of the agenda with everything under it, each person's updates on their own slide with their name, and a Claude button to add tasks, decisions and tensions without leaving it.
**Try:** `/neuroflow:app`, open a meeting, `Shift+P`

- **The projector shows the whole agenda** — every agenda round is a slide (or several, when it does not fit) with all of its content: bullets, bold lines, text and tables; Updates show one slide per person with the name from the team's `members.md`, Tensions one per tension, and the open action items come last; numbered rounds (`### 4. Updates`) work everywhere, the close included
- **Round times from the template** — a round's heading may state its time (`### Check-in (5 min)`), and the agenda ring shows the real rounds with those minutes
- **Claude in the projector** — the Claude button (`i`) takes `a:` an action item, `d:` a decision or `t:` a tension during the meeting, the same writes as `/meeting --live`, or a question to Claude about the slide on screen
- **Steadier on every system** — the header's notification button keeps its look before the Team views load (it lost its contrast in dark mode on macOS), a mention completed with Tab in the lounge never sends the caret back mid-text, search has the focus as it opens, and the command centre never shows a run that just ended as interrupted
- **The What's new video is offered, not required** — a release gets one when it is worth it; repo check V18 checks a video only when the release has one

## 0.2.33

**In short:** the app (beta) now follows how you work across teams: in a project it shows that project's hives and, with one click, every hive you joined; live sync is your own choice per hive; the Claude button acts on the very task you asked about; and the Team view's hive tabs switch everything on the page.
**Try:** `/neuroflow:app`, then *Show all my hives* on Home

<figure class="nf-video" id="whats-new-0.2.33" data-chapters="../assets/video/whats-new-0.2.33.json">
<video controls preload="none" playsinline width="1920" height="1080" poster="../assets/video/whats-new-0.2.33.jpg" aria-label="What's new in neuroflow 0.2.33, 2 minutes 5 seconds">
<source src="../assets/video/whats-new-0.2.33.mp4" type="video/mp4">
<a href="https://github.com/stanislavjiricek/neuroflow/releases/download/whats-new-0.2.33/whats-new-0.2.33.mp4">Download the video (MP4, 12.1 MB)</a>
</video>
<figcaption>What's new in 0.2.33, 2:05: every change below, chapter by chapter. The voice is synthetic. <a href="https://github.com/stanislavjiricek/neuroflow/releases/download/whats-new-0.2.33/whats-new-0.2.33.mp4">Download the MP4</a> (12.1 MB).</figcaption>
</figure>

- **Your hives inside a project** — the app opened in a project shows the hive holding its card and every hive its `hive_repo` names (`hive_repo` may now list several); *Show all my hives* on Home, above the board and in the Team view shows every hive you joined, in the same window, until you switch back (`app_hives` in `user.yaml`); a project that names no hive says so and how to link one; a shared screen still shows only the project's hives
- **Live sync is your choice** — your own changes to a hive leave on their own once you list the hive in `app_live` (or `app_live_all` for everything you change there): no team setting is needed any more, and the hive's `app/app.json` switch is no longer read
- **Claude acts on the task you asked about** — the Claude button on a flowie or hive task changes that task on its own board (move, archive, edit fields, add a note or a subtask), with hive changes under the usual push rules; *Mark done* and *Archive* need no Claude at all; nothing is left behind: no stray project task, and a run that changed no file removes its branch and worktree
- **The Team view per hive** — each hive tab now switches the lab pulse, this week's review, what happened and the saved views, not only the health updates

## 0.2.32

**In short:** neuroflow gets its own app beside Claude Code, a beta to try with your team: the whole lab on one fast page, your recurring meetings, and Claude taking tasks from any project, on this computer or a lab server. Plus glia, an always-on agent you deploy on your machines to do the work you give it while you are away, and a memory that finds what you decided months ago.
**Try:** `/neuroflow:app`

<figure class="nf-video" id="whats-new-0.2.32" data-chapters="../assets/video/whats-new-0.2.32.json">
<video controls preload="none" playsinline width="1920" height="1080" poster="../assets/video/whats-new-0.2.32.jpg" aria-label="What's new in neuroflow 0.2.32, 7 minutes 48 seconds">
<source src="../assets/video/whats-new-0.2.32.mp4" type="video/mp4">
<a href="https://github.com/stanislavjiricek/neuroflow/releases/download/whats-new-0.2.32/whats-new-0.2.32.mp4">Download the video (MP4, 24.8 MB)</a>
</video>
<figcaption>What's new in 0.2.32, 7:48: every change below, chapter by chapter. The voice is synthetic. <a href="https://github.com/stanislavjiricek/neuroflow/releases/download/whats-new-0.2.32/whats-new-0.2.32.mp4">Download the MP4</a> (24.8 MB).</figcaption>
</figure>

- **[`/app`](commands/app.md), the neuroflow app (beta)** — a local app beside Claude Code, opened in a moment with nothing to install: Home, Project, Board, Inbox, the task drawer, News, Health and Settings in neuroflow's look, with the ring in every view. It runs on `127.0.0.1` behind a one-time sign-in and works over plain git (no GitHub API): a status light per repository, one Sync button (`Shift+S`) that pulls everything and names every file it sends, live sync per hive (narrow, or everything when you and your team both want it), and `--offline` to try it on your real data while nothing leaves. Conflicts are settled by the files' shape, a field-level merge driver, then Claude, then you. It is a beta: try it with your team and tell us what breaks ([`/fails`](commands/fails.md))
- **Meetings** — recurring series whose dates appear on their own, a single date cancelled, moved to another time or given another room, the programme from the series; every meeting at every level, a calendar, a countdown in the tab; live meetings several people join at once, with tasks straight from an agenda item (several from one tension, as the group decides) and a projector that shows what others add within seconds; closing with one confirmed push. In Claude Code, [`/meeting`](commands/meeting.md) does the same: it collects updates and tensions from the tasks (`meeting_item`, `meeting_note`), runs a live meeting, imports a Claude Meetings meeting and logs its decisions
- **Claude takes tasks** — give any task to Claude from the app: it goes to your live Claude Code session in that project when one is open, else it runs in the background on its own `agent/{slug}` branch inside the limits you set, and never pushes. Each run ends ready for review (summary, diff, questions), for the next meeting, with draft follow-up tasks, blocked with its reason, or with a question in your inbox. The command centre shows every run across your projects (what needs you, what runs, the queue, a budget per day), and every object in the app (a card, an agenda item, a wiki page, a figure, a run) has a Claude button to ask about it or hand it over. Ask about any view from the Ask bubble (`a`), triage the inbox, draft health updates, "fix this" on any finding or conflict
- **Other machines** — list your lab servers in `user.yaml` (`machines:`, an SSH alias each): Home shows each machine with its projects and runs, says when one cannot be reached (VPN off?), and a task given to a project there runs on that machine, next to its data, under its own consent (`agent_remote: on`) and limits
- **The team in the app** — a lounge with rooms (files in the hive, one per person), a feed of the team's commits, a weekly review, the lab pulse ring (team totals, never per person), health updates and named milestones, saved views, an invite text, and desktop notifications you switch on with one button and tune per kind
- **Knowledge in the app** — the wiki as a ring with its consolidation review, search across every level, decisions, the paper (living paper, X-ray, citation cards), figures with their provenance, integrity, finance (never synced), the DOI register, release readiness, and the glia view with its 24-hour dial; the opt-ins that would reach a network stay off until you say yes
- **Lab operations in the app** — run mode for a participant's session (a checklist from a session template, timers, notes, deviations, every press logged), a roster by code only (the code-to-identity link never enters git or a model unless `ai_processing` allows it), slots and bookings with double bookings marked, the consent cap and its history, consumables, sign-offs, onboarding paths and a departure radar
- **[`/glia`](commands/glia.md)** — always-on agents you deploy on your machines (a laptop, a lab server, a recording PC) to do things. Each glia has its own repository: its standing instructions, a schedule, an inbox for the tasks you send it, its results, a journal and a memory, and a heartbeat that shows from anywhere that it is alive and what it does. It works on its own branch in a project, inside limits you define on any metric, period and scope (runs, files, tokens, turns, cost, minutes), and pushes only to its own repository; Home lists your glias, and any task in the app can be sent to one. The project rules run on that machine too: a script, a command or a Claude prompt when new data settles or on a schedule. One small per-user service, installed without administrator rights and without a window on Windows, macOS and Linux; with the mod, a session in a glia project says so at once, with what glia did
- **Memory that finds things** — a recall index over all of neuroflow's memory (`recall.py`, SQLite FTS5): `/search memory` and, with the mod, a few snippets beside a typed prompt; old reasoning logs are offered for consolidation into the wiki ([`/wiki`](commands/wiki.md) `--consolidate`); [`/doctor`](commands/doctor.md) reports the index
- **[`/news`](commands/news.md)** — after an update, the band says what's new for three days from the install, and `i` (or `/news`) shows it, read from the installed changelog; every release from now on opens with **In short** and **Try**, and has a What's new video covering all of it
- **Tasks** — [pointer tasks](commands/tasks.md): a hive task on your flowie board without a copy; a task's `project:` is always the project's card id; neuroflow proposes moving a task when the work behind it is finished (`task_finish`), and learns where your team's finished tasks go; every task write goes through `tasks.py`
- **[`/flowie`](commands/flowie.md), [`/hive`](commands/hive.md) and [`/meeting`](commands/meeting.md) work outside a project**, and finding the project stops at the git root, never at or above your home folder
- **The mod** — runs on the newest Claude Code (CI checks both ends; a daily canary opens an issue when a new release breaks it); the spinner alternates Claude Code's words with neuroscience verbs in neuroflow's own look (`spiking ~`, weighted by your phase, `neuro_verbs: off` to stop); new panes for glia and live meetings, pointer cards and a take key on hive boards, `N` to report to the next meeting, and `/neuroflow:app` without a model turn. The tests run on Linux, Windows and macOS, with new repo checks V16 to V19 and `mod_types.py`
- **The claude.ai workbench is gone** — `/app` replaces it; `/dashboard --web` and `/tasks --apply-web` say so, and [`/migrate`](commands/migrate.md) clears what the workbench left, once, after your yes

## 0.2.31

From a check of the mod over SSH (OpenSSH 9.6, inside tmux at 80×24, Claude Code 2.1.306):

- Over SSH the views work from the keys alone, as in a local terminal: the dashboard and the boards open holding the keys, Esc gives them back, a board move asks with *Not now* first and the board keeps the keys after it, and the project's files stay as they were
- Correction to 0.2.30: `d` on the band shows the dashboard but does not give it the keys — Claude Code gives a pane the keys only from the prompt, and the band keeps them after `d`. Running `/neuroflow:dashboard` again, typed or with [one chord per view](concepts/mods.md#one-chord-per-view), gives an open dashboard the keys; the [mods](concepts/mods.md) page, [`/dashboard`](commands/dashboard.md) and the live check say so

## 0.2.30

From a live check of the mod in Claude Code 2.1.306, in a plain console and inside tmux at 80×24:

- A pane that does not hold the keys names only the way back: running its command again (`… gives it the keys`); it no longer says ^X Tab reaches it after the band, because ^X Tab moves the keys between the prompt and the band but not into an open pane
- The [mods](concepts/mods.md) page and the live check say so; for the dashboard, `d` on the band (after ^X Tab) also gives it the keys

## 0.2.29

Fixes from a live check of the mod in a terminal (Claude Code 2.1.306):

- Claude Code's question dialog hands the keys to the prompt when it closes, so after *Not now* the next key of a pane went into the prompt; the board, the dashboard, the phase picker and the wiki, X-ray and living-paper panes now take the keys back after a no
- The mod's status line text no longer starts with `neuroflow:`, which Claude Code already prints before a plugin's status entry
- The [mods](concepts/mods.md) page and the live check say what the check saw: a letter that is no key of a pane gives the keys back to the prompt and lands there

## 0.2.28

Fixes from a review of 0.2.27's mod views:

- Wide text fits: `cells`, `fit` and `pad` count East Asian wide characters and emoji as two cells, and a label cut to its column keeps a blank cell before its value (the loop tab, the X-ray, wiki and living-paper panes)
- The task board's footer says what `⚠` means; the phase picker and the typeahead give each phase the same mark and word (`◉ current`, `→ next`, `→ recommended`, `● visited · next`, `○ not started`), and the workbench page marks recommended phases `→`
- [`/phase`](commands/phase.md) and meeting agendas mark dates like the dashboard (`⚠` within three days or overdue, `▸` within 14 days, `·` later); the glyph legend gains `▸`
- The typeahead: `--level hive` without `--hive` uses your only hive's board, and `/neuroflow:migrate` is no longer offered `--hive`
- The dashboard's integrity tab names what the model may read in words; the text form of every tab is tested on what the pane draws; the docs' figures draw symbols one cell wide, and the layout and live-check pages state the widths the views use ([mods](concepts/mods.md))

## 0.2.27

The mod from the keyboard, its new look, and the claude.ai workbench:

- The neuroflow mod is usable from the keyboard alone, for example over SSH: the dashboard, the task boards, the phase picker and the wiki, X-ray and living-paper panes open holding the keys, and one key registry (`hooks/mod/lib/keys.ts`) gives every key one meaning — digits pick a tab or a level, `h` `j` `k` `l` move, Enter acts, `q` closes, Esc gives the keys back to the prompt; the band keeps its letters and teaches `^X Tab`
- Typing never acts: a pane that holds the keys ignores the keys typed right after it opens, and keeping or dropping a drafted decision, migrating, syncing, a meeting action, a board move, a phase switch from the picker or a review decision is confirmed with a question whose safe answer comes first
- The views in the new look: the `◌` mark, a phase flow line in the glyph legend (`◉` current, `●` visited, `→` recommended, `○` not started), a dates ruler with week ticks, rounded board columns with pages past five cards and a list layout for narrow docks, a `now` tab with every band item, theme colours only; [`/dashboard`](commands/dashboard.md), [`/tasks`](commands/tasks.md) and [`/phase`](commands/phase.md) describe the keys, and the mod's figures are redrawn ([mods](concepts/mods.md))
- Typeahead for phases, dashboard tabs, hives, levels and card names after a neuroflow command
- The claude.ai workbench: one private page per person with a tab for the flowie, each hive and each project; `/dashboard --web` exports an allowlisted snapshot after a preview and a yes (hive and project data only with the team's `workbench_mirror` opt-in), and `/tasks --apply-web` checks the moves and new tasks queued on the page against git, applies them with the `/tasks` rules and commits them with a `Neuroflow-Intent` trailer; a mod guard asks before ArtifactData writes anywhere else and never lets Claude create an intent

## 0.2.26

A new front page and one look:

- The ring replaces the old logos everywhere: the site logo and favicon, link previews (a 1280×640 card), the README lockups and the plugin icon all come from one generator, `scripts/automation/brand_assets.py`. The old `logo.png` and the brain SVGs are gone, so every installed version is 5.5 MB lighter, and [`/neuroflow`](commands/neuroflow.md) greets with a ring of nineteen dots instead of the ASCII logo
- The 4:33 intro video plays on the landing page and on the [Overview](overview.md#intro-video); the docs deploy fetches it from the `intro-video` release, so it never enters git or a plugin install
- The README shows only the newest release, with links to the website, the documentation and this changelog, which now holds every release (0.1.7 to 0.2.3 backfilled). `validate_pr.py` V12 fails on a second What's new section, and V10 checks the whole README: links, images, anchors and the pages its site links point to
- The docs now hold what only the README said: the flowie hook's hold-back of machine-local paths and its `--autostash` pulls, the Google Workspace CLI install, and the mod's paper, X-ray and wiki-review panes; `research_radar.py` reads this changelog
- The plugin and marketplace descriptions open with "Your team's shared memory, inside Claude Code"; `plugin.json` names an icon and the documentation site

## 0.2.25

Fixes from a final review of 0.2.24:

- `projects.py fold` never puts a machine-local folder on the team's card: such entries of the flowie card come back as `local_repos`, and `/neuroflow:migrate` 5.7 writes them into `~/.neuroflow/local-projects.json` before folding; it skips the fold when the flowie or every hive did not pull cleanly. Anything in `repos` that is no remote URL counts as a local folder (`$HOME/…`, `../…`, a relative path), and the local rows of a flowie note's `Repos` table are listed too
- Sentinel S9 shows the registry findings in the session only; `.neuroflow/sentinel.md`, which is committed with the project, gets one count line — the messages name private flowie projects, task files and folders
- `/flowie --sync` resolves an autostash conflict with the person (both versions shown, nothing with conflict markers committed, the autostash entry dropped after); the auto-sync hook and the mod skip while git marks a file as conflicted and log `autostash conflict` when their own pull leaves one
- `/neuroflow:migrate` moves only this member's own values out of a tracked hive `sync.json` (the keys that differ from the committed copy)
- `projects.py`: a `repos` string is one repository everywhere; a task's `project:` may name a card of another level; a repository key part never ends in a dot; the cache's git keeps a person's own ssh setup (`GIT_SSH`, `GIT_SSH_COMMAND`, `core.sshCommand`)
- `/flowie` never stages a file git marks as conflicted, and `--sync` resolves such files before it pulls; the hook's log names them
- `/phase` step 7 runs for `--sync` too (without repeating a timeline row); `/tasks --project` shows the script's problems; the mod reads `name`-keyed cards and `repos` strings like the script

## 0.2.24

**One project, one card ([#256](https://github.com/stanislavjiricek/neuroflow/issues/256))**

- A project is described once: a team project's card (status, phase, description, repositories) lives in its hive, a personal project's in the flowie, and the other level keeps only a pointer (`{"id", "ref": "hive:{org}/{repo}"}`) with the person's notes — neuroflow-core → Project registry
- Changes go to the card wherever they start: `/phase` offers to record a new phase on a team project's hive card and pushes after the person's yes; `/flowie --projects --add` asks whose project it is and registers a team project in its hive with a pointer in the flowie
- `/tasks` gains Placement — a task goes on the narrowest board everyone who must see it can read (flowie, hive, or the repository's board), and `--add` proposes it — and `--project {id}`, which shows one project's open tasks from every board, including the boards of its other repositories, read through a shallow, sparse cache in `~/.neuroflow/boards/` that is refreshed each time
- New `skills/neuroflow-core/scripts/projects.py` (`list`, `check`, `view`, `refresh`, `fold`): `/neuroflow:migrate` folds two cards of one project into one (the person picks each differing value; the hive is written only after their yes), and `/sentinel` reports two cards, pointers that lead nowhere or copy card fields, `blocked_by` entries that name no task, and open tasks whose project is not registered
- With the mod, the tasks tab and the board pane name the project by its card id at every level and show the boards of its other repositories, read-only, from that cache (refreshed in the background when the boards open)

**Fixes**

- [#252](https://github.com/stanislavjiricek/neuroflow/issues/252): the mod's flowie sync skipped every sync as "git hooks or LFS", because Claude Code runs git with `-c core.hooksPath=<null device>`; only the repository's, the person's and the system's config count now (the last value wins), only real hook names in `.git/hooks`, and the log line names what fired
- [#253](https://github.com/stanislavjiricek/neuroflow/issues/253): the wellbeing band asks only once it knows today's entry is not already on the flowie remote — a background fetch as a session starts in a neuroflow project, never holding the first prompt and never touching the work tree; offline, or with git hooks or LFS in the flowie, it asks as before
- [#251](https://github.com/stanislavjiricek/neuroflow/issues/251): machine-local paths stay off the flowie remote — `skills/phase-flowie/scripts/local_paths.py` finds them (system and web paths, link targets and examples are not paths; a line marked `nf: local-path-ok` is kept), the auto-sync hook holds such a file back and logs it, the `/flowie` Sync step checks before staging and offers to move each path into `~/.neuroflow/local-projects.json`, and `/neuroflow:migrate` reports the ones already in the flowie; every flowie pull runs with `--autostash`, so a held-back file never stops a later sync
- [#254](https://github.com/stanislavjiricek/neuroflow/issues/254): a hive member's sync state is `.git/neuroflow-sync.json` in the clone, which git can never track or publish; `/neuroflow:migrate` moves an untracked `sync.json` there, heals a tracked one an older neuroflow wrote into (its values move out, the file goes back to its committed text), and still reports a tracked one as the team's call
- [#255](https://github.com/stanislavjiricek/neuroflow/issues/255): the X-ray pane lists the open findings red first, 64 at a time (8 on mobile), and `n` / `p` move between pages; above 64 the engine refused the whole pane

## 0.2.23

- Tasks at every level in the mod: the dashboard's tasks tab sums up the project board, your flowie and each hive you joined (this project's share where a level links it), and the bare `/neuroflow:tasks` pane switches between their boards with `v`, this project's cards first and marked; a move fills the prompt with one `/tasks` command, which gains `--hive {org-repo}`. Read-only: the mod never pulls or moves task files
- Fix: the mod read every folder as a file (the engine lists folders as `kind: 'dir'`), so in real sessions it found no task board, visited phases, loop registries or hive wikis
- `/neuroflow:migrate` brings a level with uncommitted changes along instead of leaving it out: for your flowie it offers to sync them first, for a hive it pulls with `--autostash` and leaves them as they are; a planned change to a file with local edits is named in the plan and included only with your yes. `migrate.py --json` lists each level's `uncommitted` paths
- `/doctor` reports uncommitted changes in your flowie and lists the version check
- The mod's flowie syncs (the wellbeing check-in on the band, `idea: …`) are queued and run before your next neuroflow command or when a turn ends, never from the band's own field; every attempt is logged in `~/.neuroflow/flowie-sync.log`, and a sync that did not go through stays on the band
- The version notice is said verbatim, as one sentence; `/setup` skips it with the mod too, and the band offers `m` whenever it shows the notice
- Site: the search field stays at the top of the index on every page (`/` focuses it), content tabs and command titles fit on phones, no empty bands while filtering, the landing fits the smallest phones, About agents links each agent, and the old addresses of the renamed skills redirect
- CI runs Claude Code on Node 22; the upgrade notes say neuroflow 0.2.22 and later need Claude Code 2.1.271 or later

## 0.2.22

**Site, docs and upgrading**

- A one-screen landing page: scrolling turns the cycle of nineteen phases, then a memory chapter (you, the project, the team) and the next study
- Documentation without a top bar or tabs: one index on the left with search across every page (it filters the index and lists matching sections), sections for the phases, memory and team, commands, the harness, agents, skills and reference; the page outline on the right; light and dark colours from the system setting
- New pages: [Overview](overview.md), [Three levels](concepts/memory.md) and [Upgrading](upgrading.md); [the mod page](concepts/mods.md) shows the harness as Claude Code draws it; the mind map and the self-assessment bar are gone, with their checks
- The upgrade path: the first neuroflow command after an update says which version the project is on and names `/neuroflow:migrate`, which brings the project, your flowie and the team hive up to date and records the version (`plugin_version` is written only there and by the scaffold, and never goes down) — legacy task files move to the current format with `git mv`, machine-local files stay out of git, a file it cannot decode is reported and never rewritten, and a hive is written and pushed only after your yes, with everything that would leave shown first ([Upgrading](upgrading.md)); with the mod, the same line waits in the band and in the dashboard
- Skill renames, so no skill hides behind a command of the same name: `autoresearch-protocol`, `wiki-protocol`, `setup-guide`; internal skills leave the slash menu
- Fixes: neuroflow commands use the running plugin's folder (`${CLAUDE_PLUGIN_ROOT}`) and never a cached copy; `doctor.py`, `nf_check.py`, `scaffold.py` and `migrate.py` no longer fail on Windows pipes with a legacy code page; the handoff dossier lists open tasks by owner; the mod's guards no longer flag read-only `/git` steps, a `.gitignore` that ignores `.neuroflow/` as a whole, paths that merely contain a raw folder's name, or a new recording moved into it; a command typed without the `neuroflow:` prefix gets the same notes from the mod; `/doctor` reports the flowie's unpushed commits and sync failures; `nf_check` flags a `wiki_auto` key left in the shared config; the wiki-card judge never raises a skipped card again

**The neuroflow mod** (optional Claude Code hooks module — see [The neuroflow mod](concepts/mods.md))

- Views drawn by code at zero tokens: a dashboard pane (phase map, deadlines, integrity, tasks, autoresearch loop with a quality sparkline and open questions), a phase picker for `/neuroflow:phase`, a task board for `/neuroflow:tasks`, a one-line band above the prompt that speaks only when something needs attention (deadlines, expired approvals, meetings with prepare/notes/close keys, an opt-in wellbeing check-in), an exception-only status line, a footer label, and one stable identity section in the system prompt
- `/neuroflow:doctor` answered instantly when the mod is live; bookkeeping gaps (missing session lines, flow.md rows) filled and marked `(auto)`; a decision drafter that proposes one reasoning entry after a command that logged none, written only after a keep press
- Zero-turn capture: `idea: …` and `/notes --idea` go straight to the inbox; live note capture writes each message verbatim without reaching the model
- An autoresearch driver: `/autoresearch drive {name}` runs one iteration per turn and checks the caps with `ar.py status` between turns, with a visible stop control
- Guards with an observe → warn → ask → deny ladder: frozen preregistrations, read-only raw data, local-only files and `git clean -x`, git alias scope, participant data the ethics record keeps from the model, heavy compute on HPC login nodes, model-forged integrity markers, uploads to outside services
- Integrity in the dashboard: freeze, verify and unfreeze the preregistration on a key press and an explicit yes (the same `freeze.py` calls, recorded as the person's action); frozen files re-hashed at start, with a change on the status line
- Checks triggered by what the model did: new DOIs in a manuscript, grant, poster or report looked up after the turn (`cite_check.py --max-age`), the manuscript's notices re-checked weekly, and documents from outside scanned for hidden text when read
- Context without bloat: a capped digest of a command's integrity facts as it starts, wiki pages a prompt names attached as data, a capped digest of a linked flowie profile, the current and next phase marked in the slash menu; a `quiet` command such as `/idk` silences the mod's own UI
- Panes for the person's ideas: the living paper (`/paper --auto status`, `y` to sync), the paper X-ray (`/paper --xray view`: accept or reject findings by key; `--xray check` runs the scripts only) and the auto-wiki review queue (cards drafted after a logged decision, accepted into the normal `/wiki --add` flow or skipped)
- A 30-rule charter, settings (`runtime`, `guards`, `band`, `citations`), the list of doors guards cannot close, a capability allowlist checked in CI (`hooks/mod/policy.json`), a weekly canary on the newest Claude Code release, and a [design record](concepts/design-record.md) of all 270 ideas behind the mod

**Research integrity**

- Autoresearch: an integrity gate for loops that touch analysis code (confirmatory on blind inputs with outcome-blind criteria, or exploratory with forked scripts and a multiverse ledger); caps and stop conditions (`max_iterations`, `max_wall_clock`, `max_cost`, `max_consecutive_errors`); `ar.py` transaction bookkeeping with tests
- `/preregistration` Freeze mode (hashes via `freeze.py`, banner, append-only deviations, `planned_n`, a machine-readable parameters block); `/data` and `/experiment` check the ethics status before data collection; `/ethics` records whether the AI model may read participant data and handles erasure requests
- `/paper --submit` drafts an AI-use statement from evidence plus an acknowledgements line and runs citation (`cite_check.py`: DOI resolves, retraction notices), statistics (`statcheck.py`) and figure checks; `--revise` audits every change against reviewer comments; `--coauthor` round-trips Word comments; `--xray` gives a per-sentence analysis; `--auto` keeps a living paper skeleton
- `/review` asks about the journal's AI policy first, keeps manuscripts local, and scans for hidden instructions (`hidden_text_scan.py`); the humanizer is style editing on request, never a way to hide AI use

**Project memory contracts**

- `project_config.md` frontmatter with `nf_schema`; integrity status files with `set_by`; reasoning logs as JSON Lines; union-merge lines and a conflict tripwire; sharing tiers with confirmed egress; command `lifecycle` / `requires` / `produces` / `next` keys; rule markers
- New `/neuroflow:migrate` (with `migrate.py`) for older projects, an idempotent `scaffold.py`, personal preferences and consents in `~/.neuroflow/user.yaml`, and a read-only project checker `nf_check.py` used by `/sentinel`

**Science scripts** (portable Python, each with unit tests)

- Data and analysis: `nf_provenance.py`, `qc_table.py`, `multiverse.py`, `cleanroom.py`, `blind_labels.py`, `bids_digest.py`, `erasure_sweep.py`
- Experiments and tools: `psychopy_audit.py`, `allocation.py`, `timing_check.py`, `xdf_check.py`, `lsl_check.py`
- Modelling and HPC: `smoke_test.py`, `sweep_run.py`, `runs.py`, SLURM and PBS job templates, a long-run convention
- Sharing: `export.py`, `header_scan.py`, `history_audit.py`, `handoff.py`, `pii_scan.py`; collaboration: `meeting_close.py`, `ledger.py`; health: `doctor.py`

**Literature and collaboration**

- Search protocol and scholar rewritten against the bundled server's current tools; open-access downloads only, Sci-Hub blocked by a hook and in the server; DOI labels name the check done; a standing-query watch list
- One task format at every level; `/meeting --notes` and `--close`; flowie sync by path with pull before push and a failure log; hive dataset errata, review checklist and `--doctor`

**Platform**

- neuroflow targets Claude Code only: one static project instruction block in `.claude/CLAUDE.md` (never the global file); Copilot and other-host files removed
- Provider-neutral custom gateway guide; Miro moved out of the manifest and added by the user with `claude mcp add`; MCP servers pinned
- One implementation per repository check (`repo_checks.py`, V1–V15) for CI and sentinel-dev; `bump_version.py`; fixed YAML frontmatter of two critic agents whose fields were silently dropped
- New commands: `/dashboard`, `/doctor`, `/migrate`

## 0.2.21

- **Consistency overhaul from a full plugin review** — hooks rewritten against the real stdin-JSON contract (both were silently dead); one canonical credentials scheme (global `~/.neuroflow/integrations.json` + per-project override, flowie non-secrets only); one canonical phase taxonomy in `neuroflow-core` replacing four divergent copies; eight-area review methodology everywhere; `/setup` step numbering fixed; dead references purged (`linked_flows.md`, ghost agents, `/export`, `--share`); custom gateway guide rewritten for native Anthropic-compatible gateways (no proxy needed)
- **Lifecycle enforcement** — missing-`.neuroflow/` global rule + one canonical session-log format in core; new PR-time CI (`validate.yml` + `validate_pr.py`: JSON validity, frontmatter schema, phase values against the canonical taxonomy, docs pages, version-bump gate); sentinel-dev checks 2/5/7/10/12 implemented in `sentinel_check.py`; mind-map check aligned to the concept-map design; audit agents (`paper-critic`, `poster-critic`, `sentinel`, `sentinel-dev`, `literature-review`) get `tools:` allowlists
- **Science-PM surface** — new `/ethics` and `/tasks` commands; `/paper --submit` / `--revise` (strict minimal-change rebuttal discipline) / `--abstract`; `/output --archive` with de-identification checklist and DOI recording; DMP drafting in `/grant-proposal`; `objectives.md`/`timeline.md` created by `/neuroflow` and rendered by `/phase`; reproducibility manifests in data phases; deliverables moved out of `.neuroflow/` (poster/slides/tests/reports); wikis guaranteed Obsidian-vault-compatible; optional Zotero-first literature search in `/ideation`

## 0.2.20

- **autoresearch rebuilt around a per-loop wiki** — a single managing agent (no worker/evaluator subagent fan-out) runs the loop and uses a scoped `wiki/` as its brain: reads it before every move, records every attempt (wins *and* failures) after. Lets an infinite single-agent loop compound instead of re-treading dead ends.
- **Loop folder moves next to the artifact** — named `{name}_autoresearch/`, located beside the tracked files (overridable); a pointer registry in `.neuroflow/{phase}/autoresearch-loops.md` keeps project memory aware. Multiple loops per phase now supported.
- **New capabilities, all configurable** — agent-decided branching, literature search when stuck, self vs fresh-eval, a human `report.md` with a non-blocking stacked Q&A channel (answer via session or `answers.md`), and a dashboard that now renders the report + open questions alongside the trend charts.

## 0.2.19

- **New `neuroflow:bids` skill** — comprehensive BIDS reference covering all modalities (MRI/EEG/MEG/iEEG/PET/DWI/NIRS/motion), entity ordering, JSON sidecar fields, derivatives structure, bids-validator, pybids, MNE-BIDS, fMRIPrep, dcm2niix/HeuDiConv conversion examples
- **BIDS integrated into data phases** — `phase-data`, `phase-data-preprocess`, `phase-data-analyze` now reference `neuroflow:bids`; `mind.js` updated with `sk-bids` node

## 0.2.18

- **`/wiki` docs page** — `docs/commands/wiki.md` now tracked and reachable via mkdocs nav under Team Integration

## 0.2.17

- **Global `~/.neuroflow/` structure** — flowie and hive caches move to global `~/.neuroflow/flowie/` and `~/.neuroflow/hive/{org-repo}/`; `integrations.json` global; `team.md` and `linked_flows.md` removed; collaborators in `project_config.md`
- **Global auto-sync on session start** — neuroflow-core pulls flowie + all hive caches at session start
- **Cross-wiki ambient search** — ambient pre-query searches all wikis (flowie, all hive caches, project); answers cite source level
- **Wiki crystallization hook** — neuroflow-core detects insights at command end, offers smart-routed wiki ingest; per-command wiki nudges removed
- **Docs mirrors created** — `/wiki`, `neuroflow:wiki`, `neuroflow:setup`, `neuroflow:phase-meeting`, `autoresearch` agent docs pages added
- **Dead agent rows removed** — 16 stale phase agent rows removed from README; `mind.js` updated with `sk-flowie`, `sk-hive`, `sk-slideshow`, `ag-scholar`

## 0.2.16

- **`flowie_profiles` list** — replaces `flowie_project` + `hive_member` scalars in `project_config.md` with a single `flowie_profiles:` list (`handle` + `repo` per entry); first entry = project owner; additional entries added by collaborators via `/flowie --link`; backward-compatible
- **Global user identity config** — `/setup` Step 6 writes `~/.neuroflow/user.yaml` with `flowie_handle`, `flowie_repo`, and `hives`; `/neuroflow` Step 1b reads it to pre-fill the GitHub username on new projects
- **Sentinel migration guard** — flags legacy `flowie_project:` and `hive_member:` scalar fields; suggests `/neuroflow` to migrate

## 0.2.15

- **[`/meeting`](commands/meeting.md)** — first-class meeting command with recurring templates, Google Calendar invites, agenda preparation from project context, and action-item-to-task conversion at project/flowie/hive level
- **3-tier task model** — tasks at personal (flowie), project (shared), and hive (team) levels; `--level` flag on `/flowie --tasks`; mandatory ASCII kanban rendering on all displays
- **Collaboration model** — `.neuroflow/flowie/` gitignored from project repos; `.neuroflow/tasks/` git-tracked and shared; collaborator join flow added to `phase-hive`; `collaborators:` list in `project_config.md` for meeting invite resolution

## 0.2.14

- **Personal wiki** ([`/flowie --wiki-*`](commands/flowie.md)) — Karpathy-style LLM-maintained knowledge base inside your flowie repo; ingest sources, query accumulated knowledge, lint for orphans/contradictions/stale pages; every page is tagged to flowie projects; closing prompts in `/notes`, `/ideation`, `/data-analyze`, and `/paper`
- **New [`neuroflow:wiki`](skills/wiki-protocol/SKILL.md) skill** — page types/frontmatter schema, ingest/query/lint/add/schema workflows, project tagging (always prompted), ideas.md and profile.md sync, fails integration for method pages, sentinel Check 12 for wiki health

## 0.2.13

- **`/autoresearch`** — infinite worker-evaluator loop for any research artifact; per-phase criteria auto-loaded; live dashboard at localhost:8765; triggers via `/autoresearch` or any phase command + `autoresearch` keyword
- **Agent cleanup** — removed 16 unused phase agent files; 8 confirmed-spawned agents remain; orchestrator protocol merged into worker-critic skill

## 0.2.12

- **Notes → flowie sync** ([`/notes`](commands/notes.md)) — after every notes session, Claude offers to copy the formatted note to `.neuroflow/flowie/notes/` for GitHub sync (default: yes); a local `config.json` stores per-project defaults for type, speaker, and project relation
- **Daily wellbeing tracking** ([`/flowie --assess`](commands/flowie.md)) — opt-in daily self-assessment for anxiety, energy, and happiness on a 1–10 scale (5=neutral); stored in `flowie/wellbeing/`; Claude prompts on any sync operation if today's entry is missing; enabled via `/flowie --init` or `/flowie --assess`

## 0.2.11

- **Removed broken `pubmed-mcp-server`** — `pubmed-mcp-server@1.0.0` on npm has an empty `dist/index.js` (TypeScript was never compiled before publishing); removed from `plugin.json`; PubMed search is now handled by `paper-search-mcp-nodejs` (the biorxiv server) which already includes `search_pubmed` and requires no credentials; `PUBMED_EMAIL` is no longer needed and has been removed from the setup wizard, skills, commands, and docs

## 0.2.10

- **Global device config** ([`/setup`](commands/setup.md)) — credentials can now be saved once to `~/.neuroflow/integrations.json` (global, all projects) or per-project; per-project takes precedence; Step 0 of the wizard asks which scope to use; per-project config still gitignored as before
- **Windows support** — [`/setup`](commands/setup.md), [`neuroflow:setup`](skills/setup-guide/SKILL.md), and the [custom gateway guide](skills/setup-guide/references/custom-gateway.md) now cover Windows paths (`%USERPROFILE%`), PowerShell env var syntax, and `where gws` detection throughout
- **Proxy model-name fix** ([`proxy.mjs`](skills/setup-guide/scripts/gateway/proxy.mjs)) — proxy now patches `model` field in every response chunk back to the original `claude-*` name, preventing Claude Code's *"unexpected model"* error when using custom LLM providers via Mode B
- **`integrations.json` gitignore in flowie** — [`flowie`](agents/flowie.md) agent now requires `integrations.json` to be gitignored in the flowie sync repo; warns before any push if it is missing; added to plugin `.gitignore` as well

## 0.2.9

- **New [`neuroflow:setup`](skills/setup-guide/SKILL.md) skill** — agent-facing knowledge for all neuroflow integrations (PubMed, Miro, Google Workspace, custom LLM providers); mirrors the `/setup` wizard logic so agents can guide credential setup without running the command
- **Custom LLM gateway integration** — a [gateway guide](skills/setup-guide/references/custom-gateway.md) documents connecting Claude Code to an Anthropic-compatible gateway; covers direct mode, proxy mode (with the `proxy.mjs` script), model aliases, and the full terminal workflow
- **`/setup` Step 5** — new optional custom LLM provider wizard; saves non-secret settings to `integrations.json` and optionally to the linked flowie profile for cross-machine sync; an Anthropic-compatible gateway is documented as the example
- **Sequential search pipeline** — the `scholar` agent now searches PubMed first, then bioRxiv, then fallbacks one at a time; was previously firing all sources simultaneously; reduces API contention and makes individual source failures easier to diagnose
- **Batch-2 downloads** — paper downloads are now processed in batches of 2 rather than all at once; limits concurrent network requests and improves reliability on slow or rate-limited connections
- **Ideation workflow note** — `/ideation` command and `neuroflow:phase-ideation` skill now document the sequential search approach in their workflow guidance
- **Personal research OS** — `flowie` upgraded from identity layer to full cross-project personal OS: private GitHub repo now holds a Kanban task board (`tasks/`) and a project registry (`projects/`) alongside the existing `profile.md` and `ideas.md`
- **Kanban board** — `/flowie --tasks` renders an ASCII Kanban view; `--tasks --add` runs a mini interview (title → project suggestion from registry → phase, due); `--tasks --move`, `--tasks --done`, `--tasks --archive` for column management; 7 configurable columns in `tasks/config.json`
- **Project registry** — `/flowie --projects` lists all registered projects with ASCII phase timelines; `--projects --add` registers a new project with description and GitHub repo list; stored in `projects/projects.json` + per-project `projects/{name}.md`
- **Phase auto-sync** — whenever `/phase` switches the active phase, if the project has a `flowie_project` binding it silently updates `projects.json` + `{name}.md` in the flowie repo and pushes
- **Auto-sync hook** — any write to `.neuroflow/flowie/**` triggers `git add -A && commit && push` silently (PostToolUse hook)
- **Path rename** — local path changed from `.neuroflow/.flowie/` to `.neuroflow/flowie/`; `flowie_profile:` field in `project_config.md` renamed to `flowie_project:`
- **Sentinel checks** — `sentinel` gains Check 11 (flowie structure validation); `sentinel-dev` gains Check 12 (stale path / field name scan)

## 0.2.8

- **Session logging overhaul** — removed the noisy `[tool]` PostToolUse hook; Claude now owns all session logging and writes entries broadly after most actions; `neuroflow-core` logging rules are marked MUST and non-negotiable; `flow.md` purity rule added (pure index table only, no narrative content)
- **mind.js consistency check** — `sentinel-dev` Check 11 audits that every skill, command, and agent has a node in `mind.js`; missing `humanizer` node added; `neuroflow-develop` release workflow now marks the mind.js update step as blocking

## 0.2.7

- **Grant-proposal overhaul** — interview-first workflow (10-question conversational interview, objectives saved to `.neuroflow/objectives.md`); inspiration map from previous grants (cross-reference table saved to `.neuroflow/grant-proposal/inspiration-map-[date].md`); optional panel research (WebFetch + WebSearch, panel profiles saved to `.neuroflow/grant-proposal/panels/`); objectives tracked as cornerstones throughout the session; `sequentialthinking` MCP invoked before Innovation and Approach sections
- **Humanizer replaces stop-slop** — new `neuroflow:humanizer` skill: AI word blacklist, structural pattern removal, rhythm checks, register calibration, voice preservation; applied across `/grant-proposal`, `/paper`, `/poster`, `/write-report`; `stop-slop` skill removed
- **Memory quality improvements** — sessions use `##` milestone headers (commands) + `- HH:MM [tool]` audit lines (hook); reasoning mandate raised to 3–5 decisions/session with mandatory trigger list; `objectives.md` added as a root file read at the start of every command; `@modelcontextprotocol/server-sequential-thinking` MCP server added; review output moved from `reviews/` to `.neuroflow/review/`

## 0.2.6

- **Scholar agent: download reporting fixes** — `.pdf`/`.txt` now correctly marked `⏭️ already downloaded`; `.md`-only stubs re-attempt download unless `reason: unavailable`; `✅ downloaded` gated on confirmed `.pdf`/`.txt` write; summary counter labelled `✅ [n] downloaded (PDF/text)` + new `⏭️ [n] unavailable (metadata cached)` bucket
- **Scholar agent: search coverage fixes** — Semantic Scholar 429 rate-limit → 3 s wait + retry → falls back to CrossRef/arXiv with inline warning; PubMed query-overlap detection auto-generates 2–3 diversified queries when < 15 unique results or > 80% overlap; arXiv keyword fallback added when bioRxiv returns 0 results; mandatory per-source coverage summary table printed before results; any ⚠️/❌ row also surfaces as an inline warning block

## 0.2.5

- **`/poster`** — generate a LaTeX conference poster from project memory; five templates (A0/A1 portrait, A0 landscape, 90×120 cm, 48×36 in); QR code via `qrcode` package; iterative `poster-critic` review loop (up to 3 cycles) before `.tex` is saved
- **New `poster-critic` agent** — five-area poster auditor (content, layout, scientific communication, QR code, LaTeX correctness); returns `[STATUS: APPROVED]`/`[STATUS: REJECTED]` with specific fixes; never rewrites content
- **New `neuroflow:phase-poster` skill** — full LaTeX template catalogue, template selection guide, content extraction from `.neuroflow/`, QR code blocks, compilation instructions

## 0.2.4

- **Sentinel Check 3b** — sentinel now validates that `.claude-plugin/marketplace.json` version matches `plugin.json`; marketplace version was silently stuck at `0.1.0`
- **Hardened release checklist** — both dev agents now require `docs/changelog.md` entry, one-liner review, and `marketplace.json` bump on every release; `neuroflow-develop/SKILL.md` synced to match `neuroflow-developer.md` (was missing `mkdocs.yml` and sentinel-dev steps)
- **Internal consistency fixes** — dead `neuroflow:scholar` ref in `phase-paper` fixed; `/hive` docs page created; `neuroflow-developer.md` and `orchestrator` synced to full repo structure (22 phases, all 4 workflows)

## 0.2.3

- **Scholar downloads resume and retry** — the [`scholar`](agents/scholar.md) agent skips papers already in `.neuroflow/ideation/papers/`, so an interrupted run can be repeated without duplicate work; each download tries Unpaywall → PubMed Central → bioRxiv → the journal's open-access page in turn, and the whole chain once more after 2 seconds; a transient failure (`⚠️ failed`, listed by name to retry) is reported apart from a paper with no open-access copy (`❌ unavailable`)
- **`/paper-write` and `/paper-review` removed** — superseded by [`/paper`](commands/paper.md), which covers the full write→critique loop
- **New [`/review`](commands/review.md)** — for when you referee a colleague's paper: a structured referee report calibrated to the target journal, delegating to `neuroflow:review-neuro`; with a `review` agent (since removed) and the [`neuroflow:phase-review`](skills/phase-review/SKILL.md) skill

## 0.2.2

- **Unified [`/paper`](commands/paper.md)** — writing and reviewing a manuscript in one command and phase: every section draft goes through a `paper-writer` → `paper-critic` loop (up to 3 iterations per section) and reaches disk only with the critic's approval or the user's explicit acceptance
- **New [`paper-writer`](agents/paper-writer.md) and [`paper-critic`](agents/paper-critic.md) agents** — the writer drafts section by section from upstream project memory; the critic applies the full six-area `neuroflow:review-neuro` methodology to every draft, with zero tolerance for overclaims, statistical errors and underreported methods
- **New [`neuroflow:phase-paper`](skills/phase-paper/SKILL.md) skill** — journal recommendation, the write→critique loop protocol, critic standards and output paths for the paper phase

## 0.2.1

- **ASCII welcome logo in [`/neuroflow`](commands/neuroflow.md)** — the entry command greets with an ASCII logo of "neuroflow", the current version and the tagline *agentic neuroscience research, from hypothesis to publication*, followed by one of three one-liners

## 0.2.0

- **Consent before issue reports** — project setup in [`/neuroflow`](commands/neuroflow.md) asks whether anonymous issue reports to the developers are allowed and saves the answer as `auto_issue_reporting: yes/no` in `project_config.md`; `auto-issue` files issues only when the answer was yes, and a missing or `no` value suppresses all automatic filing
- **Cognitive probe on the home page** (since retired) — a simple static self-assessment block replaced the separate probe page

## 0.1.9

- **Worker-critic loop** — new `orchestrator` and `critic` agents (both since removed; the protocol lives on in the skill below) ran up to 3 revision cycles on any phase output: the orchestrator picked the worker for the active phase from `project_config.md` among the 15 phase agents of the time (18 phases covered), and the critic returned `[STATUS: APPROVED]` or `[STATUS: REJECTED]` with specific, actionable feedback; without approval the loop stopped cleanly with a logged critique
- **New [`neuroflow:worker-critic`](skills/worker-critic/SKILL.md) skill** — the loop protocol: worker modes (initial draft, revision), rubric construction, the critic's output format and `critic-log.md` state tracking

## 0.1.8

- **New [`/slideshow`](commands/slideshow.md)** — build a structured slide deck from selected project phases, figures and key findings, with the [`neuroflow:phase-slideshow`](skills/phase-slideshow/SKILL.md) skill: audience calibration, slide-count heuristics, and Markdown/reveal.js and outline formats
- **New [`/flowie`](commands/flowie.md)** — a personal identity layer: link a private GitHub repository that holds your research profile (stances, writing style, methodological preferences, key beliefs), which Claude reads to personalise every phase (`--init`, `--sync`, `--link`, `--view`, `--identify`); with the [`neuroflow:phase-flowie`](skills/phase-flowie/SKILL.md) skill (how to read and apply the profile, write rules, a sync protocol that always pulls before it pushes and shows conflicts side by side) and the [`flowie`](agents/flowie.md) agent, which reads the profile at session start and never exposes it in external-facing outputs
- **Target journal in [`/neuroflow`](commands/neuroflow.md)** — when `paper-write` or `paper-review` is the active or a recommended phase and no target journal is set, neuroflow offers a recommendation: a `scholar` search of PubMed and bioRxiv, 3–5 candidate journals ranked by scope, paper type, open-access requirements, length and prestige versus speed, and the chosen journal saved to `project_config.md`; the same workflow in the `neuroflow:phase-paper-write` skill (since replaced by `neuroflow:phase-paper`), with recency (past 3 years) and recurrence (≥3 of the top 20 results) thresholds
- **[`/output`](commands/output.md)** — `/export` renamed, because Claude Code's built-in `/export` exports conversations; the behaviour is unchanged and the skill is renamed to [`neuroflow:phase-output`](skills/phase-output/SKILL.md)
- **[`/grant-proposal`](commands/grant-proposal.md) rebuilt** — discovers ideation outputs, fetches funder calls from URLs, knows the review criteria of major international and national funders, and drafts section by section with word-count tracking and quality checklists; the `grant-proposal` agent (since removed) parsed funder calls and drafted a neuroscience-aware Approach (EEG, fMRI, iEEG, eye tracking) with a confirmation after each section; the [`neuroflow:phase-grant-proposal`](skills/phase-grant-proposal/SKILL.md) skill gains a funder knowledge base, a review-criteria alignment table, a guide to common fatal weaknesses, and power-analysis and preprocessing standards
- **`auto-issue` skill** (since removed; neuroflow-core took over its passive issue monitoring in 0.2.4) — passive frustration detection that filed a GitHub issue when the user expressed dissatisfaction, without being invoked
- **Cognitive Development Probe** (since retired) — an interactive page of seven neuroscience-inspired yes/no questions (prediction error, model update, uncertainty, decision monitoring, self-model, global integration, subjective experience), the last one locked until the first six were yes, with status colours, a "Cognitive Level" progress bar and a read-only section in which the model answered each question about itself
- **Homepage quotes** (since retired with the redesigned site in 0.2.22) — four new quotes in the hero rotation (`overrides/main.html`): *I will jump to version 1.0.0 once I manage to publish the first paper*, *We will probably be the first ones to understand the brain.*, *When I said we, I meant you as well, are you in?* and *Can you collect some brain data for me?*

## 0.1.7

- **`neuroflow-developer` agent** (since removed; the plugin targets Claude Code only) — a GitHub agent for developing and maintaining the plugin: it merged the `neuroflow-core` lifecycle rules and the `neuroflow-develop` guidance into one repo-aware agent and read the live state of every skill, command, agent and hook at the start of each session

## 0.1.6

- **Neuroflow Mind** (since retired with the redesigned site in 0.2.22) — an interactive mind map of every command, skill, agent and concept as a force-directed graph with phase clusters; a click on a node showed its connections and opened its docs, and coloured dots on each node showed its domain tags (EEG, fMRI, brain-sim, stats, ML, writing, literature, memory, code, human); reached from the homepage hero
- **Visual phase map in [`/phase`](commands/phase.md)** — four markers: `◉` current phase, `●` visited (its `.neuroflow/{phase}/` folder exists), `→` recommended after the interview, `○` not started; active and visited phases come first, then the recommended ones, then the rest
- **Phase sequence in [`/neuroflow`](commands/neuroflow.md)** — after the interview (new Step 2b) neuroflow suggests an ordered sequence of phases for the project and saves it as `recommended_phases` in `project_config.md`, which `/phase` reads for its `→` markers
- **Phase outlook in [`/interview`](commands/interview.md)** — at the end of an interview session, neuroflow suggests the phases most relevant to where the user is heading, from the session and the project config
- **Version bump** — website and header badge updated to v0.1.6
- **Mind map back button** — the back-to-docs link on the mind map page is now a full-width prominent button, easy to spot and reach
- **Fails-folder awareness in core** — `neuroflow:neuroflow-core` now instructs every command to read `.neuroflow/fails/` at start (if it exists), so past logged dissatisfaction is always in context
- **Removed AI-slop feature claims** — the "Built-in stats auditing" feature card removed from the homepage; the `/data-analyze` command page and skill are unchanged

## 0.1.5

- **`/git`** — context-aware git utility with smart shorthand aliases (`p`, `pl`, `ps`, `a`, `c`, `ac`, `acp`, `b`, `pr`); reads repo state to decide push vs pull, suggests commit messages, and can open PRs via `gh` CLI; new `neuroflow:phase-git` skill
- **`/export`** — export project memory or the whole project as a zip archive or folder copy; always excludes sessions and credentials; logs each export run to `.neuroflow/export/`; new `neuroflow:phase-export` skill
- **`/preregistration`** — draft OSF, AsPredicted, or registered-report pre-registrations; review for completeness; log deviations; link registered reports; new `neuroflow:phase-preregistration` skill
- **`/finance`** — budget planning, expense logging, funder-facing financial reports, and grant compliance checks; new `neuroflow:phase-finance` skill
- **`/pipeline`** — define and run a multi-step research pipeline across any sequence of neuroflow phases; interactive by default (pauses for approval between steps), or pass `--executor` for brutal mode; supports resuming from a saved plan; new `neuroflow:phase-pipeline` skill
- **`/search`** — lightweight scoped search using `memory:` (searches `.neuroflow/`) or `project:` (searches the codebase); uses `flow.md` as a fast index; read-only; new `neuroflow:phase-search` skill
- **Slash command availability in all skills** — when any phase skill is invoked directly without its slash command, it now runs the full workflow and mentions the corresponding `/neuroflow:<command>` at the end; behavior defined in `neuroflow:neuroflow-core`
- **15 phase agents** — `ideation`, `grant-proposal`, `experiment`, `tool-build`, `tool-validate`, `data`, `data-preprocess`, `data-analyze`, `paper-write`, `paper-review`, `notes`, `write-report`, `brain-build`, `brain-optimize`, `brain-run` — each agent is a specialist autonomous subprocess scoped to its phase, with a plan-first / confirm-before-executing discipline
- **`neuroflow:neuroflow-core`** — added **Default agent behavior** section: scientific honesty (no sugar-coating), dry English humor, and conservative-by-default mode
- **`/neuroflow` greeting** — on start, neuroflow greets with `Hi, neuroflow here (v0.1.5)` followed by a randomly chosen line
- **Behavioral flags** — three prompt-level personality modes added to `neuroflow:neuroflow-core`: `executor` (aggressive evaluation loop — reruns and self-critiques until high-quality threshold is met), `teacher` (clarify-first mode — asks targeted questions before each step, proceeds incrementally), and `critic` (interrogates assumptions, surfaces hard questions first)

## 0.1.4

- **`/quiz`** — neuroscience quiz command with three modes: flashcards (saveable A4 printable layout), pub quiz (with neuroscience-themed house rules), and rapid-fire throw questions (default)
- **`/fails`** — log dissatisfaction (core behavior, science quality, or interaction UX) to `.neuroflow/fails/`, with optional one-click GitHub issue reporting; new `neuroflow:phase-fails` skill
- **`/idk`** — personal support companion for when you're burned out, overwhelmed, or need to think out loud; breaks down impossible task lists and lets you decompress mid-research
- **`/interview`** — interview preparation from either side of the table; generates tailored questions grounded in your research context, runs practice Q&A, and optionally evaluates readiness
- **Brain simulation commands** — `/brain-build`, `/brain-optimize`, and `/brain-run` for assembling, fitting, and running computational brain models (NEURON, Brian2, NetPyNE, NEST, tvb-library); three new phase skills: `neuroflow:phase-brain-build`, `neuroflow:phase-brain-optimize`, `neuroflow:phase-brain-run`
- **`neuroflow:phase-quiz`** — phase skill for `/quiz` covering mode behaviour, question quality standards, and mode-specific workflow

## 0.1.3

- **`/start` renamed to `/neuroflow`** — the main entry point is now `/neuroflow` (run as `/neuroflow:neuroflow`); all command references and documentation updated
- **Behavioral improvements** — end-of-command lifecycle hardened based on real-session feedback: continuous session logging at each milestone, live `flow.md` updates on every file write, phase transition prompts when outputs outpace the active phase, utility scripts routed to `.neuroflow/{phase}/tools/` instead of the project root, explicit `.claude/CLAUDE.md` creation in the project root, `decisions.md` removed from scaffold (superseded by `reasoning/general.json`), `.neuroflow/` now explicitly restricted to workflow state only

## 0.1.2

- **12 phase skills** — `neuroflow:phase-ideation` through `neuroflow:phase-write-report`, each loaded automatically by its corresponding command to orient agent approach, relevant skills, and workflow hints

## 0.1.1

- **Full research pipeline** — 15 commands from `/neuroflow` through `/paper-review`, each writing to `.neuroflow/` project memory
- **`neuroflow:neuroflow-core`** — shared lifecycle and `.neuroflow/` folder spec that every command and agent follows; commands now automatically append significant decisions to `.neuroflow/reasoning/{phase}.json`
- **`scholar`**, **`sentinel`**, **`sentinel-dev`** agents
- `sentinel` checks plugin version against `project_config.md` and flags when the plugin has been updated; both sentinels clear their report to "All clear" after fixing issues
- `project_config.md` now tracks `plugin_version` — kept in sync with `plugin.json` by `/neuroflow` and `/sentinel`
- MCP servers declared in `plugin.json`: PubMed, bioRxiv, Miro, Context7

## 0.1.0

- Initial release
