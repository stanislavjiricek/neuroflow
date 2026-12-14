# /meeting

First-class meeting management for neuroflow — schedule, prepare, invite, and close meetings at project, personal (flowie), or team (hive) level.

Distinct from [`/notes`](notes.md), which captures unstructured live input. `/meeting` is for planned meetings with agenda, attendees, calendar integration, and action-item-to-task conversion.

**Works without a project.** Flowie and hive meetings are not a project's, so `/meeting` runs from any folder. Outside a project the level defaults to your flowie (or your hive, when you joined exactly one); project-level meetings need a project folder and say so.

---

## Modes

| Flag | What it does |
|------|-------------|
| `--new` | Schedule a new meeting (from template or custom) |
| `--prepare <slug>` | Build the agenda at the meeting's level: **Updates** from the `meeting` column, **Tensions** to discuss, follow-ups from earlier meetings of the same series, deadlines and context |
| `--tension "text"` | Note something to discuss: at the next meeting, a meeting or series you name, or parked for later |
| `--notes <slug>` | Take live notes straight into the meeting file (`a:` action items, `d:` decisions, `t:` tensions); optionally import the summary and action items from a meeting-notes connector |
| `--live <slug>` | Run the meeting live: notes, the agenda item by item (`next`), and action items written as tasks at once; one push question at the end |
| `--live <slug> --record` | The same by voice: the room is transcribed on this machine, and what was said comes back as proposals you accept with `y` ([By voice](#a-meeting-by-voice)) |
| `--view <slug>` | Display meeting file with linked task statuses inline |
| `--list` | List meetings at the current level — next upcoming and not-yet-closed first, then the coming dates of every series |
| `--cancel <series> <date> ["reason"]` | Cancel one date of a recurring series; `--restore` brings it back |
| `--room <series> <date> <room>` | Another room for one date of a series |
| `--move <series> <date> <HH:MM>` | Another time for one date of a series |
| `--invite <slug>` | Send or re-send Google Calendar invites, after you confirm the recipient list |
| `--close <slug>` | Finalize the meeting: tasks from action items (dry run first), the reported tasks moved on, an outcome for every tension, decisions into the reasoning log |
| `--init` | Create recurring meeting templates, and with a weekday and time a series whose dates come on their own |

---

## The meeting loop

```
work finished → its task goes to `meeting` (neuroflow proposes it, with a one-line note)
→ /meeting --prepare: Updates (that column) and Tensions (what to discuss)
→ the meeting (--notes or --live)
→ /meeting --close: reported tasks to done, action items to new tasks, tensions resolved, decisions logged
```

**Updates** are news in one line each, read quickly. **Tensions** are what someone needs to discuss: a blocker, a decision, something unclear. Note one at any time with `--tension "text"`, or mark a task `meeting_item: tension`; overdue and blocked tasks are offered as tensions too.

### Tensions: one list per level

Every tension of a level is one line of its `meetings/tensions.md`, whoever added it and however: `--tension`, a `t:` line during the meeting, or the app. The meeting, `--prepare`, `--close` and the app all read that one list, so a tension added during the meeting shows at once, and nothing is listed twice.

```markdown
- [ ] Average or mastoid reference for the ERP? — @jana 2026-11-27 [meeting:2026-12-03-lab]
```

- **Each tension is for one meeting:** the one you name (`[meeting:…]`), a series' next date (`[series:…]`), or, with neither, the level's next meeting. It shows in that meeting only.
- **Parked** (`[draft]`): waits for no meeting until someone brings it to one (in the app: **Bring here**).
- **At the close** every tension gets its outcome: a decision, tasks, information only, or *stays open*, which carries it to the next meeting. A meeting closed without an outcome for a tension passes it on the same way.
- Two people adding a tension at once never conflict: the file merges line by line (`merge=union`).

## A meeting by voice

`/meeting --live <slug> --record`, or **Record this meeting** in the app's meeting view, runs the meeting with neuroflow
live listening. In the app you can also just say it: press the ring above *Ask Claude* (or `m`) and say "start the
lab meeting" — it finds that meeting (or a series' date), or creates a new one with an empty agenda, asks everyone's
consent and starts recording ([`/app`](app.md#talk-to-neuroflow)).

- **Everyone agrees first.** Nothing is recorded until everyone in the room has said yes. Each person's answer is a
  line of the meeting (in the app, a tap in their own window, or a yes said aloud); a person who says no is left out
  of the transcript and still counts as present.
- **Transcribed here.** The speech is transcribed on the recording machine by a local engine
  ([`/setup`](setup.md) installs it); the audio never leaves it and is deleted a week after the meeting (your
  `meeting_audio_keep_days`).
- **Proposals, never silent writes.** Every few seconds a small, fast model reads the new lines with the agenda, the
  roster and the tensions, and proposes what to write: a task with an owner and a date, a decision, a tension's outcome,
  a new tension, the next item. Nothing is written until someone says yes (`y` on the first, `n` to drop it); an
  accepted line is the same as a typed one, so **undo** takes it back. A task without a clear owner asks who.
- **They wait for you.** Proposals stack up, oldest first, and each stays until it is answered — none is replaced by
  the next. A later sentence that completes or corrects one ("…by Friday", "no, Ben takes it") updates it in place.
- **Ask neuroflow in the room.** "neuroflow, make that a task for me" becomes a proposal like any other, already
  marked as asked for. Said before its content ("make a task — rerun the ICA for subject 7"), it waits for the words
  and fills itself when they come. A question ("neuroflow, when is the abstract due?") is answered from the meeting,
  the level's tasks and wiki, out loud or on screen only (Settings → Voice).
- **The agenda follows the talk.** In the app, when the conversation moves on to another item, the meeting's current
  item moves with it, not only on a spoken "next" (switch it off in Settings → Voice to move it by hand); in the
  terminal, the meeting pane shows the item the talk is on. With no agenda the panel says *Open discussion*.
- **Read once more at the end.** When the recording stops, a stronger model reads the whole transcript again and
  writes the minutes: a few lines per agenda item, which take the place of the quick bullets in the meeting's notes
  at the close. What the quick reads missed — an outcome for every tension that has none, each person's updates, a
  decision such as "no meeting next week" — waits as *after the meeting* proposals, and the close shows every
  proposal still waiting, to write or drop.
- **Nothing lost.** In the app, this machine records the meeting's microphone itself (Settings → Voice → Record with),
  so a hidden window or a busy browser loses nothing. Recording in the browser instead (an app reached from another
  computer), what the browser did not hand over is kept as silence, so the times stay true, and the panel says how
  many seconds were lost.
- **Updates are someone's.** An update proposal names whose it is — a member, or a guest by name — never the person
  recording; when it is not clear, the app asks. At the close it goes under that person's block in the Updates.
- **One language.** The quick bullets, the proposals and the minutes are in the agenda's language, whatever language
  is spoken (Settings → Voice: the agenda's, as it was said, or another).
- **Three columns in the app:** the transcript as it is heard, *what is happening* (a few bullets under each agenda
  item), and *actionable* (the proposals). The bullets and every accepted line sync through the hive like a typed
  line, so the others see the tasks and decisions in their own app a little later. In the terminal, the digest goes
  into the meeting's notes as it is made, and with the neuroflow mod the meeting pane shows the proposals and the
  voices to name as they come.
- **Who spoke, by name.** Voices are told apart within the meeting, and named as soon as the talk says who they are:
  a person who introduces themselves, someone answering to their name (shown with a `?` until it is sure). A voice
  heard often that nobody named is asked about — *Who is Voice 2?* — and you answer with a tap, by typing `S2 = Dana`
  in the terminal, or by saying "that was Dana". Press a name in the transcript to change it: for that voice (every
  line, earlier ones too) or for one line only. The people heard join the meeting's participants, and a team
  meeting closed with no attendees gets them as its attendees. As the meeting goes, voices that sound like one person
  are merged into one, so one person is not split across several voices.
- **Voice profiles, only if you ask.** Your voice is recognised across meetings only with your own consent file in the
  hive (`consents/voice-profile/{you}.md`), which you switch on per team in the app's Settings → Voice (after reading
  what it allows), or give with your own spoken yes. The profile — voice embeddings, never audio — is learned at the
  close, stays on the machines that record, and is deleted when you withdraw.
- **At the close,** the transcript is written per person into `meetings/transcripts/{meeting}/` at the meeting's level,
  after a check for personal data (a line with an email or a participant ID reads `[removed: …]`), and joins the
  meeting's one push question.

## Meeting levels

Use `--level` to specify where the meeting lives:

| Level | Storage | Who sees it |
|-------|---------|-------------|
| `project` (default) | `.neuroflow/meetings/` | All project collaborators |
| `flowie` | `~/.neuroflow/flowie/meetings/` | You only |
| `hive` | `{hive-repo}/meetings/` | Whole team |

**Who attends decides the level.** `--new` picks it from the attendees: someone in a hive's `members.md` means that hive (people from several hives: it asks which), a linked hive task means its hive, and your flowie is for meetings with nobody else. It always says the level it chose and why before writing the file.

---

## Recurring templates

Define templates once in `config.json` — reuse on every `/meeting --new`:

```json
{
  "recurring": [
    {
      "name": "Weekly Lab Meeting",
      "slug": "weekly-lab",
      "duration": 60,
      "location": "Room 301",
      "level": "hive",
      "default_attendees": ["all-hive-members"],
      "agenda_template": "## Updates\n\n## Papers\n\n## Action Items"
    }
  ]
}
```

`default_attendees` can be:
- An explicit email string
- `"all-hive-members"` — resolved from `hive.md` members table
- `"all-project-collaborators"` — resolved from `project_config.md`

### A recurring meeting (a series)

Give a template a `schedule` and its dates come on their own — in `/meeting --list` and in the app's Meetings view — without anyone creating a meeting first:

```json
"schedule": {"every": "week", "interval": 1, "weekday": "mon", "time": "10:00", "starts": "2026-11-30"}
```

`interval: 2` is every two weeks; `until: "YYYY-MM-DD"` ends the series. Times are local wall time.

- **One date** can be cancelled with a reason (`--cancel weekly-lab 2026-12-07 "Lab retreat"`), get another room (`--room`) or another time (`--move`). Each date's change is a small file of its own (`meetings/series/{slug}/{date}.json`), so two people changing two dates never touch the same file.
- **Opening a date** writes its meeting file once (`meetings/{date}-{slug}.md`) with the series' programme as its agenda, that date's room and time. `--prepare` then fills Updates and Tensions as for any meeting.
- One script does all of this the same way every time (`meeting_series.py`), for `/meeting` and the app alike; it never pushes. A team (hive) series and its dates wait for a push you confirm.

**Setting up a team's Monday meeting:**

1. Open the app's **Meetings** view (`/neuroflow:app`, then `g m`) and choose **New series** (`n`) — or run `/neuroflow:meeting --init` at hive level.
2. Name it, keep it at the team's hive, pick Monday, 10:00, every week, the room, and paste the programme (for example `### Updates`, `### Papers`, `### Tensions`).
3. Push when the app asks (the Sync button): the series reaches everyone, and every Monday shows up on its own.
4. A week off: open that date in the list and **Cancel this date** with a reason; another room for one week: **Room on this date**.
5. On the day, open the date (it writes the meeting with the programme) and start the projector (`Shift+P`); what people add during the meeting shows up on it within seconds after their push.

---

## Calendar integration

`--new` optionally calls the Google Calendar MCP to create an event with all attendees, returning an event link stored in the meeting file's frontmatter. Invites email real people, so Claude lists every recipient address and sends only after you say yes.

Email addresses come only from the roster (the hive's `members.md`, `collaborators:` in `project_config.md`, your flowie profile) or from you — Claude never guesses or constructs one. Attendees without an address are left out of invites.

---

## Action items → tasks

`--close` turns the open checkboxes in `## Action Items` into task files in the [`/tasks`](tasks.md) format:

```markdown
- [ ] Fix RT pipeline → @alex [project/active]
- [ ] Review grant draft -> @sam due:2026-10-20 [flowie]
- [ ] Update ethics form
```

Owner (`→ @handle`), `due:` and `[level/column]` are optional. Without an annotation a task goes to the meeting's own level:

- **a team (hive) meeting:** its hive inbox, always: the owner sees it there and moves it on. An annotation naming another board is an error;
- **a project or flowie meeting:** `ready` when it has an owner (the meeting decided who does it), else `inbox`.

A task that came out of a tension can say so after a dash — `- [ ] Book the EEG room — from the tension: Room booking` — and that part becomes the task's note for the next meeting, not part of its title. A team meeting's task with no project card is the team's own (booking a room): it is written without a project, and the plan says so.

During `--live` (and in the app's live meeting) an action becomes its task at once; in the app, a team meeting's task needs no owner first (the owner takes it from the hive inbox). A team meeting run live in the app is closed in the app, which merges its live notes, updates, tension outcomes and minutes: `--close` in Claude Code says so and writes nothing, unless you pass `--ignore-live` to close it without them. The conversion is done by a small script (`meeting_close.py`) so it is the same every time: it first shows a dry-run plan, writes only after you confirm, records the new tasks in the meeting's `linked_tasks`, stamps `closed:`, and never creates a task twice. It never sends invites or emails and never pushes.

---

## Related

- [`neuroflow:phase-meeting`](../skills/phase-meeting/SKILL.md) — full skill with mode-by-mode implementation
- [`/hive`](hive.md) — team Hive for shared directions and hive-level meetings
- [`/notes`](notes.md) — unstructured live note capture (use this for talks, seminars)
- [`/tasks`](tasks.md) — the 3-tier Kanban task board (task file format)
