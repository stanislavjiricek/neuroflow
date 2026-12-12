---
title: /app
---

# `/neuroflow:app`

**The neuroflow app: a local cockpit in your browser, beside Claude Code. It shows the project you are in, its team
hive and your flowie — boards, meetings, wiki, search, glia and sync — and changes them through the same scripts the
commands use. Claude Code still holds the conversation and does the work.**

It starts in under a second, needs nothing installed beyond Python, listens on `127.0.0.1` only, and stops on its own
two hours after you close the last window.

---

## Modes

| Command | What it does |
|---|---|
| `/neuroflow:app` | Opens the app for the folder you are in (it starts the server when none runs) |
| `--status` | Whether the app runs, on which port, and how many windows are open |
| `--stop` | Stops it now |
| `--remote` | The app of a lab server, in your own browser, through an SSH tunnel |
| `--screen` | A window for a projector or a screen share: it never shows your flowie, settings, session logs or Claude threads |
| `--offline` | The app with your real data, sending nothing: no pull and no push anywhere until you press *Go online* |

Without Claude Code, the same from a terminal:

```bash
python <neuroflow plugin folder>/skills/phase-app/scripts/app.py open
```

## Your hives inside a project

Opened in a project, the app shows that project's hives: the one holding its card and each hive its `hive_repo` names
(`hive_repo: [org/lab, org/methods]` names several). **Show all my hives** on Home or above the board shows every
hive you joined, in the same window, and stays so until you press **Only this project's hives** (it is `app_hives` in
your `~/.neuroflow/user.yaml`). A project that names no hive says so and how to link one. A shared screen
(`--screen`) always shows only the project's hives.

## Other machines

Run projects on a laptop and on a lab server? List the server in `machines:` and Home shows it beside your own
projects: reachable or why not (*unreachable — VPN?*), when it was last seen, its projects with their git state, and
Claude's work there. *Give to Claude* on one of its projects runs the task on that server, next to the data, under
its own consent and limits; the result waits in the command centre, marked *on lab-server*, to accept or send back.

1. **An ssh alias.** In `~/.ssh/config` on your computer, a `Host` entry for the server (its `HostName`, `User`, and
   the key it takes; a jump host if you need one), and that `ssh {alias}` signs in without asking for anything. Then
   list it in `~/.neuroflow/user.yaml`: `machines: [{label: lab-server, ssh: {alias}}]`.
2. **The server's yes.** On the server, `agent_remote: on` in its own `~/.neuroflow/user.yaml`. Without it the server
   only shows what it holds and takes no task.
3. **Claude Code there.** neuroflow installed in Claude Code on the server, and Claude Code signed in there once
   (`claude`, then sign in): the tasks run with that machine's own account and limits.
4. **The VPN on.** A server reachable only through the VPN shows as *unreachable — VPN?* until it is on.

The app reaches the server only with `ssh -o BatchMode=yes -o ConnectTimeout=6` and one fixed neuroflow command:
never a password prompt, never a credential, never an open port.

## Your glias

A glia is an always-on agent you deploy on one of your machines, with its own repository for its instructions,
schedule, inbox, results and heartbeat ([glia](glia.md)). List yours in `~/.neuroflow/user.yaml` as
`glias: [{name: glia-nightly, repo: your-org/glia-nightly}]` (`/neuroflow:glia --new` makes one and adds it), and
Home gets a **Glias** section: a card per glia that says whether it is alive or when it was last seen, on which
machine, what it does now, how many tasks wait in its inbox and how many results need you, with *Send a task*. The
command centre shows each glia's running task, its inbox and its results as *glia glia-nightly on lab-server*: you
reply to a question or a blocked task there, and a result ready for review names its branch `glia/{id}` in that
project on that machine, where you review and merge it. *Give to Claude* on a board card and the Claude panel offer
*Send to glia {name}* too, and the glia view lists your glias before the project's rules.

Everything goes through git, never ssh: the app keeps a clone of each glia's repository on this machine, fetches it
every 30 seconds while a window is open, and a task you send is one new file in the glia's inbox, pushed at once —
the glia's repository is your own, like your flowie, so no push dialog asks first. A shared screen never shows a glia.

## What it shows

| Opened in | Shows |
|---|---|
| a project | the project, its team hive, your flowie |
| no project | your flowie and every hive you joined |
| a project with [glia](../concepts/glia.md) | the same, with glia first |

## What leaves your machine

The app syncs with plain git, so any git host works. It checks for changes every few seconds while a window is open
and pulls them in.

- **Your flowie** is your own private repository: what you change there syncs on its own, as it always has.
- **A hive** is the team's: a change you make there waits until you confirm the push in the app, which lists exactly
  the files that will leave.
- **Live sync** is the one exception, and you switch it on, per hive, for yourself: your own task moves and edits,
  chat, live-meeting events and (if you want) your presence go out on their own, a couple of seconds after you make
  them. Nothing else does. It is your choice alone: no team setting is needed.
- **Everything live** goes further: add the hive to `app_live_all` in your `~/.neuroflow/user.yaml` (or tick it in
  the app's Settings). Then every change you make
  there in the app — new tasks, tasks out of a meeting's tension, the wiki, meeting notes and the close — leaves on its
  own within seconds, with no dialog.
- **The project** stays in your working tree: committing and pushing it is yours, with [`/git`](git.md).

**The Sync button** in the header (`Shift+S`) pulls everything at once and sends everything that waits in your
flowie and your hives. It shows how many files wait and names each of them (point at it, or read it with a screen
reader); pressing it is your yes for exactly those files. **Offline** (`/neuroflow:app --offline`, or *Go offline* in
`Ctrl+K`) stops every pull and push until you press *Go online*: the way to try the app on your real data while
nothing leaves.

When two people change the same thing, the data's shape settles most of it — everyone appends to their own files,
and a task's fields merge one by one, the later edit winning where both changed the same field. What is left goes to
Claude, and what Claude cannot settle comes to you as a conflict card; your work is never lost on the way.

## Safe by design

- Only `127.0.0.1`; another computer reaches it only through an SSH tunnel you open.
- A sign-in token on your machine, exchanged once for a browser cookie no other site can use.
- Every request is checked for where it comes from; nothing the app answers can run as code in a page.

## Related

- [`/tasks`](tasks.md), [`/meeting`](meeting.md), [`/hive`](hive.md), [`/flowie`](flowie.md) — what the app shows,
  as commands
- The [`phase-app` skill](../skills/phase-app/SKILL.md) — the API, the sync rules and the conflict tiers in full

## What the core views read

- **Home** shows each project's ring with the phases you have worked on: a phase folder, the card's visited phases
  and the phases your session lines name.
- **Board** cards show their tags, phase and meeting keys. The other repositories on the project's card appear as
  read-only boards: from a copy on this machine, or from a small cache the app refreshes while a window is open.
- **The task drawer** shows the task's notes and the commits that touched it.
- **Notifications** (the Inbox until 0.2.35: `/inbox` and `g i` still open it) reads your flowie's `app/inbox.jsonl`
  (never on a shared screen) beside what it gathers from the boards, the sync and finished runs. A task given to you
  shows there while it waits in its board's `inbox` column; move it out (to `ready`) once you have seen it and the
  notice goes. **Dismiss** (`e`) hides a notice and nothing else: the task stays where it is on its board. Below:
  what this window noticed while it was open, and the notification settings.
- **Level tabs** (Board, Wiki, Lounge, Team and the other rows of levels) show each level with its emoji: the
  project, your flowie, and each hive — the emoji its name in `hive.md` starts or ends with, or the hive emoji when it
  sets none. The name stays the label screen readers read.
- **Health** lists the newest commits waiting to come in and to go out for each repository; its messages name the
  repository, never a folder on your disk.
- **Settings** keeps the app's look, aliases and notifications in your flowie, and under **Updates** two choices of
  this machine's `~/.neuroflow/user.yaml`: *Migrate on its own when a project is behind* (`auto_migrate`, off by
  default: when on, [`/neuroflow:migrate`](migrate.md) starts first in a project on an older neuroflow — with the
  neuroflow mod as a terminal session starts, otherwise at your first neuroflow command; it shows its plan first) and
  *Check for a newer neuroflow* (`update_check`, on by default: at the first neuroflow command of a session, and with
  the neuroflow mod as a terminal session starts, neuroflow asks GitHub which version is published; it sends nothing
  about you or your projects). Settings shows your consents and other preferences read-only, each with how to change
  it. On a shared screen nothing of `user.yaml` shows, and nothing is written to it.

## Lab ops

`Lab ops` (G then O) runs the lab side of a study:

- **Run mode** fills the window with one participant's session: the checklist of a session template, a timer on
  each timed step, a line for notes and a button that marks a deviation. Every press is logged with its time in the
  project, so the session can be reviewed later. Participants never see this page; they see only the validated
  paradigm software.
- **Session templates** are Markdown checklists in `.neuroflow/experiment/session-templates/`: `##` sections,
  `- [ ]` steps, and `(10 min)` at the end of a step for a timer.
- **The roster** lists participants by code only (`sub-07`). The link between a code and a person stays on your
  machine, outside every repository, and never reaches a model unless the project's `ai_processing` allows it
  ([`/ethics`](ethics.md)). Scheduling, consenting and completing a code need the ethics gate open; a consent beyond
  the approval's cap (`participant_cap`, with its history) is refused.
- **Slots and bookings** come from the hive: a week per resource, double bookings marked, a participant slot that
  books the room and schedules the code. Each person writes their own booking file, so bookings made at the same
  time merge, and every booking waits for your push.
- **Resources and people:** consumables with their stock, who is signed off to run what (a sign-off always comes
  from someone else), onboarding paths, and a departure radar: who leaves in the next 90 days, with their open tasks,
  what only they are signed off for, and what they keep. No statistics per person.

## Knowledge and research

The app reads your project's knowledge the way the commands write it, and starts the work in Claude Code:

- **Wiki** — the project, flowie and hive wikis as a ring: every page a dot, grouped by folder, its links as lines
  through the middle. Pick a page to read it; its links light up. Below it, the consolidation review: when the next
  consolidation is due, and the drafts and capture cards waiting for you. *Accept* asks Claude Code to write the page
  (`/neuroflow:wiki --add --from-pending`); *Skip* marks the card skipped. A hive wiki never consolidates.
- **Search** — your memory through the recall index, as you type; a wiki hit opens in the wiki.
- **glia** — a 24-hour dial: now at the top, the last day's runs counter-clockwise, the next day's scheduled runs on
  the inner ring. The rules with their state, every limit with what it used, and pause, resume, approve (after you
  read the rule) and the kill switch.
- **Decisions** — every phase's reasoning log, with who wrote each line: a person, or the model (approved or not).
- **Paper** — the living paper skeleton and its reporting gaps, the X-ray of your manuscript (on this machine only),
  who wrote what, and a card for each cited DOI from the last citation check.
- **Figures** — each figure against the run record that made it: unchanged, changed or missing.
- **Integrity** — ethics approval, the frozen preregistration with each file's hash checked, deviations, raw data.
- **Finance** — your expense logs totalled by `ledger.py`, read on this machine only: never on a shared screen,
  never cached, synced or exported by the app.
- **Release** — what a submission or data release needs, each check naming its test and date (never a score), and the
  DOI register.

**Opt-in items**, all off until you switch them on: retraction alerts (checks your cited DOIs with Crossref), a
trusted timestamp of the frozen hashes, a witness sign-off, and a reviewer bundle. Anything that would reach a network
service says which, and asks you before it switches on and again before each run.

## Meetings and presence

The **Meetings** view (`g m`) lists every meeting the window may see (the project's, your flowie's, each hive's) with
the next one first and its countdown; the browser tab counts down too when a meeting starts within ten minutes. `v`
switches to a month calendar with the agenda ring of the meeting you pick.

- **One meeting:** its Updates and Tensions (the `[level:slug]` lines `/meeting --prepare` writes, with each task's
  column now, and the tensions for this meeting from the level's one list, `meetings/tensions.md`), the open action
  items, notes and decisions. `j`/`k` walk the agenda; `t` makes a task from the current item, with `meeting_item` and
  `meeting_note` when you want it back on the next agenda.
- **Tensions to bring:** add a tension to this meeting, or tick *Park it* to keep it for later; the level's parked
  tensions are listed with *Bring here*, and until the close each tension on the agenda has *Park*.
  A tension is for one meeting only ([`/meeting`](meeting.md) → Tensions: one list per level).
- **Tasks out of a tension:** a tension is talked through by the group and can end in several tasks. Its *Make tasks*
  button opens the form with the tension as the tasks' note; *Add, then another* keeps the form open for the next one.
  What a tension came to is listed right under it: its tasks (level, owner, column) and the decisions and actions said
  while it was the one discussed. The owner is a list of the people (the hive's `members.md`), or someone else. A team
  (hive) meeting's tasks all go to that hive's inbox; a project or flowie meeting's go to `ready` when they have an
  owner, else `inbox`.
- **Live, for team meetings:** join, then type lines as in `/meeting --live`: `a:` an action item, `d:` a decision,
  `t:` a tension, `next`; `@` and a name or handle completes from the people (Tab). An action with an owner
  (`a: Check the coffee supply @dana`) becomes Dana's task at once; without one, the app asks who. Everyone writes
  their own file in the hive's `app/live/`; the app shows them merged. With live sync on (your `app_live`) the lines
  leave on their own; otherwise they wait for a push you confirm.
- **Close** (`Shift+C`) shows the dry run of `meeting_close.py` first: the tasks it would write, the reported tasks to
  mark done, the decisions to log, and every tension of the meeting with what it came to. Each tension needs its
  outcome before the close: a decision, its tasks, information only, or *stays open* (on to the next meeting). After
  you close, one push dialog lists everything the meeting wrote to the hive.
- **Projector** (`Shift+P`): one presentation of the whole meeting for the room, clicked through round by round.
  Every agenda round is a slide with everything under it (bullets, bold lines, text, tables); Updates show one slide
  per person with their name, Tensions one per tension, and what does not fit goes on the next slide. A round's time
  comes from its heading (`### Check-in (5 min)`), and numbered rounds (`### 4. Updates`) work. **Claude** (`i`) takes
  an action item, a decision or a tension during the meeting (`a:`, `d:`, `t:`), or a question about the slide.
  Whoever presents moves everyone who follows (`f`).
  The privacy curtain (`p`) hides your own items, and on a shared screen (`/app --screen`) they are never sent at all.
- **Presence** is off until you switch it on; it shows who is online now, never when or for how long.

**Recurring meetings.** A series (*New series*, `n`: name, weekday, time, every one or two weeks, room, programme)
puts its dates in the list and the calendar on its own. Click a date for its dialog: *Open the meeting* writes the
meeting with the series' programme, *Room on this date* and *Time on this date* change that date only, *Cancel this
date* takes a reason and strikes it through, *Restore this date* brings it back. An opened meeting shows its room and
changes it with *Room and time*. While a team meeting runs, the app checks its hive every 2 seconds, so what others add
shows on the projector within seconds of their push. The same script does this for `/meeting` ([`/meeting`](meeting.md)
→ A recurring meeting).

## Live: notes by voice

The **Live** view (`g v`, never on a shared screen) records from the browser — the microphone, a call's or a tab's
sound, or both, never mixed — and shows the transcript line by line as you speak. The audio goes only to the app server
on this machine, which transcribes it with the local speech engine ([`/setup`](setup.md) installs it); the large ring
breathes while it listens and swells with the voice, `REC` and the time run under it, each source has a level meter,
and a readout says how soon text follows a pause. `r` starts, `s` stops, `n` starts again. A lecture or a talk starts
only after you tick that you have the speaker's permission. When you stop, the view shows the command that turns the
recording into notes: [`/neuroflow:notes --record {session}`](notes.md#recording-by-voice-record).

## Talk to neuroflow

A small ring sits above **Ask Claude** in every window of yours. Press it (or `m`) and speak; the large ring opens over
the view, listens, and says back what it understood in your language — then does it after your **yes** (said, or
`y`). What you can say:

- **"Start the lab meeting"** — a meeting that exists, a series' date ("Monday's journal club") or a new one, which it
  creates with an empty agenda. Before recording it asks whether everyone here agrees; then the meeting opens and
  records, as in [Meetings by voice](#meetings-by-voice).
- **"Notes"**, **"next item"**, **"end the recording"**, **"take that back"**.
- **A question** — "when is the grant deadline?", "who owns the cap inventory?" — answered in a few spoken sentences
  from the project, your flowie and the team's memory, read-only, in the language you asked in; the screen shows the
  whole answer, and the question and answer are kept as a thread in the AI area. A follow-up question keeps the
  context.
- **Work** in the open project — "rerun the ICA for subject 7" — runs in your Claude Code session at once, as if you
  had typed it (with the neuroflow mod; `app_requests: offer` makes it wait on the band instead).

A command ends when you stop speaking, not at a short pause to think. Say **"neuroflow"** while it answers, press the
ring or `Esc`, and it stops talking; what you say next is the new command.

**"neuroflow, …"** works hands-free once you tick *Listen for "neuroflow"* in the ring (per machine, off by default).
It answers only when it is spoken to: "we put that in neuroflow" is a mention, not a command, and at most shows a
quiet *Was that for me?*. With **no name needed** (Settings → Voice) you need not say "neuroflow" at all: the words of
every clip it hears (transcribed on this machine; the audio never leaves it) then go to the small model that reads
commands (through `claude -p`), which acts only on what was plainly meant for neuroflow. The clip of a command goes only to the app server on this machine, which transcribes it and
drops it; nothing of it is kept. It speaks with a local voice — one [`/setup`](setup.md) adds for your language, or
your browser's own local voice — and shows every sentence too.

## Meetings by voice

A hive meeting's **Voice** panel records the meeting from this window after you tick that everyone in the room agreed.
Every screen of the meeting shows `REC` and who records; anyone who has not answered yet is asked in their own window
(**I agree** / **Not me**). The recording window shows three columns:

- **Transcript** — the words as they are heard, as turns, each with who said it by name: a person who introduced
  themselves, a guess marked with `?` (someone answering to a name), or *Voice 2* while nobody said. Press a name to
  rename that voice — every line of it follows, earlier ones too — to confirm or refuse a guess (*Not Robert* is never
  suggested again), or to give one line to someone else.
- **What is happening** — a few bullets under each agenda item.
- **Actionable** — the proposals, oldest first, each staying until you answer it: a task (with an owner and a due date
  to check), a decision, a tension's outcome, a new tension, the next item; one said to neuroflow ("neuroflow, make that
  a task") is marked *asked for*, and one said before its content waits for its words (*What should it say?*).
  **Write it** (`y`) writes the oldest as the live line it stands for, **Not this** (`n`) drops it; nothing is written
  without a yes, and **undo** takes an accepted line back. A voice heard often that nobody named is asked about here —
  *Who is Voice 2?* — answered with a tap, a typed name, or aloud ("that was Dana"). The current item moves when the
  talk does (Settings → Voice: *Follows the talk*), and **Answers aloud** / **Answers on screen** switches how a
  question to neuroflow is answered.

When you stop, the whole meeting is read once more by a stronger model for what the quick reads missed; what it finds
waits as *after the meeting* proposals, and **Read it again** runs it anew. The close lists every proposal still
waiting, to write or drop there, and — when this machine recorded the meeting and your voice profile is off in that
team — offers it once. The bullets and the accepted lines sync through the hive like typed lines, and the people heard
appear under the panel. The close writes the transcript per person to `meetings/transcripts/{meeting}/`. The audio and
the proposals nobody answered stay on this machine. More: [`/meeting`](meeting.md#a-meeting-by-voice).

**Settings → Voice** holds this machine's voice settings, shared with meetings and `/neuroflow:live` in Claude Code:
answers read aloud or only shown; whether you say "neuroflow" first or need no name (then every utterance's words go to
the small reader, which acts only on what was meant for it); the final pass after a recorded meeting; whether the
agenda follows the talk. Below them, per team, **Recognise my voice in this team's meetings**: its consent text first,
switched on only by your own press, withdrawn with one — withdrawing deletes the profile.

## The team

- **Lounge:** your hive's chat, in rooms. Write `@` and a handle to mention someone: they get a notification.
  Every message is a line in your own file in the hive, so two people never write the same file. With live sync
  on, a message goes out a couple of seconds after you send it; without it, it waits for your push.
- **Team:** milestones just reached and papers just submitted get a small celebration; the lab pulse shows how busy
  the whole team was each day (never one person, never a ranking); the weekly review lists what was finished and
  what comes next; projects post health updates and name their milestones; "What happened" is the git log of the
  hive and your projects; saved views keep an address in the app for you or the team; the invite is a text you
  copy and send a colleague.
- **Notifications:** press **Enable notifications** in the header or in Settings and allow them in the browser.
  You choose which kinds pop up: a card assigned to you, a mention, a meeting starting in ten minutes, a glia
  failure, a conflict that needs you, chat. They pop up while the app is in the background; the Notifications
  page (`g i`) keeps them all, below what waits for you. **Send a test notification** checks that they reach you; if the browser blocks them, the
  page says how to allow them.

## Claude in the app

- **One Claude window, anywhere:** the Ask Claude button (or `a`) opens one field about what you are looking at.
  Type a question or say what you want done, and *Send* (`ctrl+enter`): Claude answers in the background, streamed
  into the app, and when you ask for it, does it. It changes the flowie or hive task you asked about (move, a field,
  a note), makes a new task on a board of this window with an owner and a due date, or hands real work in the project
  to Claude as a project task. The app makes each change itself, checked, and lists under the answer what it did and
  what it could not do, and why. *Send to Claude Code* puts the request in your live Claude Code session instead,
  where it waits for you to start it. Every request and answer is kept as a thread in your flowie; the AI view lists
  them.
- **From a team meeting:** a request about an agenda item of a hive meeting ("give Alex a task to book the room")
  makes the task in that hive's inbox, with the owner taken from the hive's roster, and links it to the meeting; it
  never lands on your project board.
- **Fix this:** a finding on the project page or a sync conflict goes to your live session in one click.
- **Triage and health drafts:** Claude suggests what to do with each inbox item, and drafts a short health update
  for the project. You decide what to apply or share.
- **Give a task to Claude:** from the board (`Shift+A` on a card, or the card's menu: right click, the context-menu
  key or `Shift+F10`), the task drawer, or quick capture with `@agent`. Before you send it, the app says where it
  goes: to your live Claude Code session in that project when one is open (the neuroflow mod tells the app), else in
  the background. Claude works on its own branch, never on yours, never pushes, and stays within the limits you set
  and what your project's `ai_processing` allows. When it is done, the task waits in review with a summary, the diff
  and its open questions: accept (merged into your branch), ask for changes, or reject. A run can also end for the
  next meeting, with draft follow-up tasks in your inbox column, blocked (it says why, and runs again when you answer),
  or with a question for you on the app's Notifications page; none of these leaves your computer on its own. See
  [`/tasks`](tasks.md#claude-as-the-assignee).
- **The command centre:** the Claude view shows every task Claude has on this computer, across your projects: what
  needs you (a review, a question, a blocked run), what runs now (its last steps, turns and cost against its limits),
  the queue and what was done today, each with its project. Set how many run at a time and a budget per day for the
  background runs: once the day's budget is spent, nothing new starts until tomorrow or until you raise it.
- **Claude on anything:** every object the app shows (a card, an inbox item, an agenda item, a wiki page or a dot
  of the wiki graph, a figure, a glia run or rule, a decision, a roster row, a notification, a finding on the project
  page) has a *Claude* button that appears when you rest the pointer on it or move the keyboard focus to it, and `a`
  on a focused object does the same (with nothing in focus, `a` still asks about the whole view). The panel shows
  the object as a chip and sends it with your request. When Claude hands work over, a project task goes as itself
  and anything else becomes a new project task with the object as its note; the answer says where the work went: to
  your Claude Code session in that project when one is open, otherwise queued in the background. For a task on your
  flowie or a hive board, *Mark done* and *Archive* need no Claude at all.
