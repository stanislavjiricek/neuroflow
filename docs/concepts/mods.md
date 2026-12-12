---
title: The neuroflow mod
---

# The neuroflow mod

neuroflow is a Claude Code plugin. Besides its commands, skills and agents it ships an optional **mod**: a hooks module
(`hooks/mod/neuroflow.ts`) that runs inside Claude Code itself. The mod shows project state without spending tokens,
answers a few commands instantly, fills bookkeeping gaps, and enforces a small set of rules the skills already state.

The mod is a layer, not the product. Every command works without it — slower, and with the model doing the
bookkeeping — because the prose in `skills/` and `commands/` stays the source of truth.

What became of each idea in the review behind the mod is in the [design record](design-record.md).

!!! warning "Early access"
    Claude Code function hooks are an early-access API that changes between releases. The mod is tested against a
    minimum Claude Code version and on the latest release, in every pull request and in a daily canary; when it cannot load, neuroflow keeps
    working as a plain plugin.

---

## What it looks like

The mod's views share one look: the ring mark `◌` before each view's name (the lowercase wordmark on the dashboard),
section labels in dim capitals, a rule with a heavy segment under the shown tab, quiet keys at the foot — in your
terminal's own theme colours, and laid out for the width and height they get, from a narrow dock to a wide terminal
and 24 rows over SSH.

<figure class="nf-shot">
<div class="nf-term"><span class="dim">&gt;</span> /neuroflow:dashboard phase
<div class="nf-pane">◌ neuroflow                        <span class="dim">Oddball EEG study · data-analyze · critic</span>
<span class="nf-key"><i>1:</i> now</span>   <span class="nf-key on">2: phase</span>   <span class="nf-key"><i>3:</i> deadlines</span>   <span class="nf-key"><i>4:</i> integrity</span>   <span class="nf-key"><i>5:</i> tasks</span>   <span class="nf-key"><i>6:</i> loop</span>
<span class="dim">─────────</span>━━━━━━━━<span class="dim">───────────────────────────────────────────────────────────</span>

●━━━━━━━━━━━●━━━━━━━━━━━●━━━━━━━━━━━●━━━━━━━━━━━◉<span class="dim">───────────→</span>
<span class="dim">ideation    prereg      data        preprocess  analyze     paper</span>

<span class="dim">NOW</span>    data-analyze — analysis
<span class="dim">NEXT</span>   /neuroflow:paper — manuscript

<span class="dim">◉ current  ● visited  → recommended next</span>                     <span class="nf-key act"><i>g:</i> go to phase…</span>

<span class="dim">────────────────────────────────────────────────────────────────────────────</span>
<span class="nf-key"><i>h:</i> ‹</span>  <span class="nf-key"><i>l:</i> ›</span>  <span class="nf-key"><i>r:</i> reread</span>  <span class="nf-key"><i>q:</i> close</span>                                  <span class="dim">esc: prompt</span></div></div>
<figcaption>The dashboard opens as a pane drawn in code, holding the keyboard — no model turn, no tokens. The digits pick the tabs — now, phase, deadlines, integrity, tasks and the autoresearch loop — and the heavy segment of the rule marks the one shown; <code>h</code> and <code>l</code> step between them. The phase tab unrolls the ring into a flow line, heavy as far as the current phase.</figcaption>
</figure>

<figure class="nf-shot">
<div class="nf-term"><div class="nf-pane">◌ neuroflow                        <span class="dim">Oddball EEG study · data-analyze · critic</span>
<span class="nf-key"><i>1:</i> now</span>   <span class="nf-key"><i>2:</i> phase</span>   <span class="nf-key"><i>3:</i> deadlines</span>   <span class="nf-key on">4: integrity</span>   <span class="nf-key"><i>5:</i> tasks</span>   <span class="nf-key"><i>6:</i> loop</span>
<span class="dim">───────────────────────────────────</span>━━━━━━━━━━━━<span class="dim">─────────────────────────────</span>

<span class="ok g">✔</span> ethics           approved · expires 2027-06-30             <span class="dim">set by a person</span>
                   <span class="dim">model may read: pseudonymised data</span>
<span class="ok">■</span> preregistration  frozen 2026-10-01 · 2 files               <span class="dim">set by a person</span>
                   <span class="dim">planned N: 24</span>
■ raw data         read-only: sourcedata/

<span class="nf-key act"><i>v:</i> verify hashes</span>   unfreeze…

<span class="dim">────────────────────────────────────────────────────────────────────────────</span>
<span class="nf-key"><i>h:</i> ‹</span>  <span class="nf-key"><i>l:</i> ›</span>  <span class="nf-key"><i>r:</i> reread</span>  <span class="nf-key"><i>q:</i> close</span>                <span class="dim">tab, enter: act · esc: prompt</span></div></div>
<figcaption>The integrity tab (<code>4</code>): each marker with its glyph, its state and who set it. A person freezes the preregistration here, re-checks its hashes (<code>v</code>) or unfreezes it with a reason. Freezing and unfreezing set a person's marker, so they have no letter: Tab reaches the button, Enter presses it, and an explicit yes in Claude Code's question dialog does the rest.</figcaption>
</figure>

<figure class="nf-shot">
<div class="nf-term"><span class="dim">◌</span> <span class="err"><span class="g">⚠</span> Abstract deadline — tomorrow</span>  <span class="nf-key act"><i>d:</i> dashboard</span>  <span class="nf-key act"><i>x:</i> hide today</span>  <span class="dim">^X Tab: keys</span> <span class="dim">[-]</span>
<span class="dim">────────────────────────────────────────────────────────────────────────────────</span>
<span class="b">&gt;</span> <span class="nf-caret"></span>
<span class="dim">────────────────────────────────────────────────────────────────────────────────</span>
<span class="dim">  neuroflow: <span class="g">⚠</span> Abstract deadline tomorrow</span>      <span class="dim">neuroflow · data-analyze · critic</span></div>
<figcaption>The band above the prompt names the most urgent item on one row, after the ring mark — with the default <code>band: quiet</code> one item and <code>+N more</code> for the rest (<code>normal</code> shows two where they fit) — then <code>d: dashboard</code> and <code>x: hide today</code>. Its keys work once ^X Tab has given it the keyboard, and until you have done that three times it says so wherever the row has room for the item beside it — ahead of a second item and of the keys' long words. An item's own keys, such as a meeting's <code>p: prepare</code> and <code>o: notes</code>, appear when it is first; the version notice's <code>m: migrate</code> and the update notice's <code>u: update</code> appear whenever their notice is shown. On an 80-column terminal the keys take their short words (<code>x: hide</code>, <code>+2</code>) to keep that hint, or when they would crowd the item out; beside a meeting's keys there is no room left for the hint. While a check-in still waits to sync to your flowie, a key puts its command in the prompt instead: press Esc and then Enter, and the sync runs first. The status line speaks only about exceptions; the footer names the phase and the mode.</figcaption>
</figure>

<figure class="nf-shot">
<div class="nf-term"><span class="b">●</span> Edit(.neuroflow/preregistration/analysis-plan.md)
<span class="dim">  ⎿</span>  <span class="warn">neuroflow: .neuroflow/preregistration/analysis-plan.md belongs to the frozen preregistration — record the change in .neuroflow/preregistration/deviations.md instead (/neuroflow:preregistration → Deviation log) [nf-rule: PREREG-FROZEN]</span></div>
<figcaption>A guard. With <code>guards: enforce</code> the edit is refused with the rule and the way forward; with <code>warn</code> the same sentence is a warning.</figcaption>
</figure>

<figure class="nf-shot">
<div class="nf-term"><span class="dim">&gt;</span> /neuroflow:tasks
<div class="nf-pane">◌ tasks   <span class="nf-key on">1: project 4</span>   <span class="nf-key"><i>2:</i> flowie 1 (◆ 1)</span>

<span class="dim">╭──────────────────────╮ ╭──────────────────────╮ ╭──────────────────────╮</span>
<span class="dim">│ </span><span class="dim">INBOX</span>              <span class="dim">1</span><span class="dim"> │</span> <span class="dim">│ </span><span class="dim">ACTIVE</span>             <span class="dim">2</span><span class="dim"> │</span> <span class="dim">│ </span><span class="dim">REVIEW</span>             <span class="dim">1</span><span class="dim"> │</span>
<span class="dim">│ </span>  Fix marker channe…<span class="dim"> │</span> <span class="dim">│ </span>▸ <span class="g">⚠</span> Rerun ICA @li d…<span class="dim"> │</span> <span class="dim">│ </span>  QC report         <span class="dim"> │</span>
<span class="dim">│ </span>                    <span class="dim"> │</span> <span class="dim">│ </span>  Spin tests        <span class="dim"> │</span> <span class="dim">│ </span>                    <span class="dim"> │</span>
<span class="dim">╰──────────────────────╯ ╰──────────────────────╯ ╰──────────────────────╯</span>

move "Rerun ICA" →  inbox  ready  <span class="nf-ring">review</span>  meeting  done  <span class="nf-key"><i>x:</i> cancel</span>

<span class="dim">done 3 · archived 0 · level: project · <span class="g">⚠</span> overdue</span>
<span class="dim">────────────────────────────────────────────────────────────────────────────</span>
<span class="nf-key"><i>h:</i> ◂</span>  <span class="nf-key"><i>l:</i> ▸</span>  <span class="nf-key"><i>j:</i> ▾</span>  <span class="nf-key"><i>k:</i> ▴</span>  <span class="nf-key"><i>r:</i> reread</span>  <span class="nf-key"><i>q:</i> close</span>  <span class="dim">enter: move there · esc: prompt</span></div></div>
<figcaption>The task boards: the project's, your flowie's and each hive's, read from the local copies, each column a round box with its name and count. The digits pick the level; on flowie and hive boards this project's tasks come first, marked ◆. Tab or <code>h</code> <code>j</code> <code>k</code> <code>l</code> reach a card — <code>j</code> past a column's fifth shows its next five — Enter picks it (▸) and Enter on a column moves it: at project and flowie level after your yes in Claude Code's question dialog, whose safe answer comes first; at a hive's as one command in the prompt for you to send. Where a column would get under 18 cells — a narrow dock, or five columns on an 80-column terminal — they stand one under the other. On your flowie's board a team task you took (a pointer, <code>/tasks</code> → Pointer tasks) is drawn as the hive task it points to, in that task's column, marked ⬡ and named <em>team</em> in the foot; moving it only puts the command in the prompt, because it moves the team's task. On a hive's board, a picked card offers <code>t: take</code>, which puts <code>/neuroflow:tasks --level flowie --take {slug} --hive {org-repo}</code> in the prompt.</figcaption>
</figure>

<figure class="nf-shot">
<div class="nf-term"><span class="dim">&gt;</span> /neuroflow:meeting --live 2026-10-07-lab
<div class="nf-pane">◌ meeting  Lab meeting · 14:00 · 12 min
<span class="dim">──────────────────────────────────────────────────────────────────────────────────────────────</span>
<span class="dim">UPDATES 2</span>                                           <span class="dim">NEW TASKS 1</span>
<span class="dim">● [hive:rerun-ica] Re-run ICA on sub-07 — @jana</span>     · project:send-qc-table
● [project:qc-report] QC report — @li
<span class="dim">TENSIONS 3</span>                                          <span class="dim">DECISIONS 1</span>
▸ Average or mastoid reference for the ERP? — @jana · Keep the 0.1 Hz high-pass
○ Who books the scanner?
○ Do we need a second pilot? (new)

<span class="dim">▸ now · ● reported · ○ not yet · 9 notes</span>
<span class="dim">────────────────────────────────────────────────────────────────────────────────────────────────</span>
<span class="dim">/neuroflow:meeting --live 2026-10-07-lab gives it the keys</span></div></div>
<figcaption>A meeting while it runs. <code>/neuroflow:meeting --live</code> opens this pane beside the prompt without taking the keys, so what you type keeps going into the meeting's notes. It reads the meeting file and the level's list of tensions and follows both as they change: the updates of the agenda, the tensions for this meeting (one raised that day is marked new), the item under discussion (▸, one step on with each <code>next</code> you type), the tasks the meeting has written so far and its decisions. The same command again gives the pane the keys: Tab to <em>next</em> or <em>resolved</em> and Enter puts that note in the prompt (<code>next</code>, or <code>d: {the tension} — </code> for you to finish); <code>r</code> reads the file again, <code>q</code> closes the pane. While the meeting is recorded by voice (<code>--record</code>), the pane follows the recording each second: REC with the time and the last words, the agenda item the talk is on now, the people heard by name (a guess marked <code>?</code>), every proposal waiting for your yes (the first with <em>yes</em> and <em>no</em>, which put <code>y p-…</code> or <code>n p-…</code> in the prompt), a voice nobody named yet (<code>? who is S3</code>, answered by typing <code>S3 = name</code>), and the last digest bullets. Those short answers, a question to neuroflow typed as <code>? …</code>, and <code>stop</code> go to the session, not into the meeting's notes.</figcaption>
</figure>

<figure class="nf-shot">
<div class="nf-term"><span class="dim">&gt;</span> /neuroflow:glia
<div class="nf-pane">◌ glia  <span class="dim">lab-pc · idle</span>
<span class="warn"><span class="g">⚠</span> 1 failed run(s) since you last looked — /neuroflow:glia --logs</span>
<span class="dim">────────────────────────────────────────────────────────────────────────────</span>
<span class="dim">RULES 2</span>
● on  intake-qc · active · watch sourcedata · sub-*/ses-*/eeg/*.xdf → script scripts/qc/intake_qc.py · runs 40 per day
<span class="dim">○ off weekly-digest · disabled · every week mon at 09:00 → claude /neuroflow:write-report</span>
<span class="dim">QUEUE 2</span>
<span class="dim">· intake-qc  e.xdf  ready</span>
<span class="dim">· intake-qc  f.xdf  settling until 12:05</span>
<span class="dim">RECENT 2</span>
▸ 11:00  c.xdf  ✖ failed  under 1 min
  09:00  b.xdf  ✔ done  2 min
<span class="dim">JOB j3</span>
  intake-qc on sourcedata/sub-03/ses-01/eeg/c.xdf
  <span class="err">error: ValueError: no channels</span>
<span class="dim">LIMITS 1</span>
  usd 3.20/10 per week · 32% · project, pause
<span class="dim">────────────────────────────────────────────────────────────────────────────</span>
pause  logs  <span class="nf-key"><i>j:</i> ▾</span>  <span class="nf-key"><i>k:</i> ▴</span>  <span class="nf-key"><i>x:</i> hide</span>  <span class="nf-key"><i>r:</i> reread</span>  <span class="nf-key"><i>q:</i> close</span>      <span class="dim">enter: details · esc: prompt</span></div></div>
<figcaption>The glia pane in a project that uses glia: <code>/neuroflow:glia</code> with no flags asks <code>glia.py status</code>, as the command does, and reads the rules beside it — each rule on or off with its state, what starts it, what it runs and its limits; the queue; the recent jobs with their time, file, result and duration (Enter shows one, with the last lines of its log); the limits in numbers; and what needs you. <em>pause</em> (or <em>resume</em>), <em>approve</em> (when a rule waits for your approval) and <em>logs</em> only put their <code>/neuroflow:glia</code> command in the prompt: the mod never runs, approves or pauses anything itself.</figcaption>
</figure>

---

## What it does

| Feature | What you see | Needs |
|---|---|---|
| Views | `/neuroflow:dashboard` opens a pane (now — every band item with its action —, phase map, deadlines, integrity, open tasks at every level, the autoresearch loop); `/neuroflow:phase` opens a picker (arrows and Enter, or a click); `/neuroflow:tasks` the task boards of the project, your flowie and each hive, the digits picking the level (team tasks you took marked ⬡); `/neuroflow:glia` the glia pane (rules, queue, recent jobs, limits); `/neuroflow:meeting --live` a pane beside the prompt for the running meeting; `/neuroflow:paper --auto status`, `/neuroflow:paper --xray view` and `/neuroflow:wiki --review` open panes for the living paper, the paper X-ray and the wiki review queue. Each opens holding the keyboard ([Keyboard and SSH](#keyboard-and-ssh)) — the live meeting pane beside the prompt, so your notes go on — and lays itself out for the width and height it gets | — |
| Band, status line, footer | One line above the prompt when something needs attention (a deadline, a meeting of the project, your flowie or a hive — the next one within a day with `· N to report`: the tasks in the `meeting` column of the levels its `--prepare` reads and the tensions waiting for it —, a drafted decision, a loop being driven, a request from the [app](../commands/app.md), a newer neuroflow published than the one you run (`↑ neuroflow X is out — you run Y`, [`u` updates it](#updating-neuroflow-from-the-band)), a plugin update the project has not been [migrated](../upgrading.md) to, what's new for three days after an update (`◌ neuroflow X · what's new — /news`, until you run [`/news`](../commands/news.md)), a flowie sync of the mod's that is pending or did not go through, a [wiki consolidation](memory.md#consolidation) that is due); a status line that speaks only about exceptions; `neuroflow · phase · mode` in the footer | `band` |
| Instant answers | `/neuroflow:doctor`, `/neuroflow:phase <name>`, `/neuroflow:app` (with `--status`, `--stop` or `--screen`), `/neuroflow:live` (with `--focus`, `--global`, `--voice on|off`, `--wake name|context`, `--stop` or `--status`), `idea: …` and live note capture answered in code, with no model turn | — |
| Bookkeeping | Missing session lines and `flow.md` rows filled after a command's turn and marked `(auto)`; a decision drafted when a command logged none, kept only on your key press | `runtime: on` |
| Integrity | The guards below; freezing, verifying and unfreezing the preregistration from the dashboard; frozen files re-hashed at start | `guards: enforce` to deny |
| Checks | Text hidden from human readers in documents from outside, reported after the model reads them; DOIs checked after manuscript writes and weekly for notices | `citations` and `runtime: on` for DOIs |
| Context | A digest of the project's integrity facts as a neuroflow command starts — with this project's open tasks at every level (up to ten, team tasks included) and each level's habit from `tasks.py habits`, for the [finished-task check](../skills/neuroflow-core/SKILL.md) at the command's end (read once a session, never for `/neuroflow:tasks`); wiki pages a prompt names; up to three snippets from the [recall index](memory.md#recall) for a prompt you type (never a slash command), above a score threshold — the index is asked once per prompt with a 300 ms limit, and the prompt goes on without snippets past it; a capped digest of a linked flowie profile (no identity or wellbeing); the current and next phase marked in the slash menu. The project's few stable facts (name, phase, mode) and the profile digest are a section of the system prompt; where a plugin of an organization's managed tier (a sec-default, say) continues past every person's own hook there, which no setting can reorder, neuroflow notices after the first prompt, says so once, and sends the same section with the next prompt you type instead (again after a compaction) | — |
| Live in the terminal | While a [`/neuroflow:live`](../commands/live.md) listener runs on the machine: each session tells it its folder, whether its terminal has the focus and when you last typed there (`~/.neuroflow/app/live/sessions/`), submits the prompts it sends as if typed, ends the turn on a spoken stop and hands the answer back to be read aloud; one line above the prompt — `◉ neuroflow live · focus · listening` with the microphone's level, what was heard and sent, in the other sessions where the words go. With no listener, one existence check every ten seconds and nothing written | `band` not `off` for the line |
| Quiet | A `quiet` command such as `/idk` silences the band, status line and footer label until the next neuroflow command | — |
| Spinner | In a project, every other turn a neuroscience verb in neuroflow's look (`spiking ~`) in place of Claude Code's own word, its stats kept ([Spinner](#spinner)) | `neuro_verbs` |
| Autoresearch driver | `/neuroflow:autoresearch drive <name>`: one iteration per turn, caps checked between turns, a stop key | `runtime: on` |
| glia | In a project that uses [glia](glia.md): a card above the prompt as a session starts (what ran since your last visit, the queue, the running job, rules and limits, and why glia is not running here, a rule waiting for your approval, a login about to expire or rules that run on another machine), a line while a job runs, a toast when one fails, a warning when you edit a file the running job processes (its input or its recipe's script) — read from `.neuroflow/glia/local/status.json`; `/neuroflow:glia` with no flags opens the glia pane from `glia.py status` | `band` not `off` |

`/neuroflow:app` runs `app.py` from the [app's skill](../skills/phase-app/SKILL.md) with your working folder, as the
command's own steps do, and answers in one line: `✔ app open (port 47820): http://127.0.0.1:47820/auth?t=…` — the link
holds the app's sign-in token for this machine, so keep it here — or `✖` with the error and its fix (`○` when the app
is not running). `--status`, `--stop` and `--screen` are answered the same way; `--remote` goes to the model, which
gives you the SSH tunnel's steps.

When you send a command from the app to the live session, the app appends it to `~/.neuroflow/app/requests.jsonl`
and the band offers it: `◌ app asks: /neuroflow:tasks --level hive`, with `(+N)` when more wait — the newest request
for this project, or for none, from the last day. It shows on a band hidden for today and in quiet mode too, since you
just asked for it. The mod looks as a session starts, when a turn ends and every 5 seconds while no turn runs (it reads
the file only when its size or time changed), so a request appears without you typing. Enter on `Enter: run` (after
^X Tab; the ring starts there) puts the command in the prompt for you to send — it never runs it — and `x` dismisses
it. Either records the request's `taken` or `dismissed` line through `app.py mark`, which appends it under the lock
the app's own writes take: its new last line and the state every session reads. Nothing edits a line in place.

Your own question or task runs without that step (`app_requests: run`, the default): a question you ask in the app
or aloud (`/neuroflow:app --ask {thread}`) and a project task you give to the session (`/neuroflow:tasks --agent
{slug}`), sent from a window of this project within the last ten minutes, runs here as its own turn as soon as no
turn runs, as if you had typed it, with a toast that says so. The mod claims it first with `app.py mark --if-pending`,
which writes `taken` only while the request is still pending, so of two sessions of one project only one runs it.
Any other command, and a request from a window opened outside a project, waits on the band as above. With
`app_requests: offer` every request waits there.

While the bridge is on, the mod also keeps a heartbeat for the session, `~/.neuroflow/app/sessions/{session}.json`
(`{session, cwd, at, version}`), written as the session starts, when a turn ends and every 5 seconds; at session end
`app.py session-end` removes it. The app reads a heartbeat under 30 seconds old as a live session of that project, so
*Give to Claude* sends a task there instead of the background queue. It is liveness, not a record: a heartbeat a crash
leaves behind stops counting after 30 seconds.

When you open the boards (`/neuroflow:tasks`, the dashboard's tasks tab) or press `r` there, the mod refreshes the cache of the project's other repositories' boards in `~/.neuroflow/boards/` in the background — a shallow, sparse fetch of their `.neuroflow/tasks/` only, with git hooks off and no password prompt; nothing leaves — at most once a minute, and ten minutes after a fetch that failed. Those boards are read-only in the pane.

The band asks for the wellbeing check-in only once it knows today's entry is not already on your flowie's remote — made on another machine: as a session starts in a neuroflow project the mod fetches your flowie in the background (it reads the remote's refs: nothing leaves, your files are not touched, the first prompt never waits), and when the entry is there it does not ask — the next pull brings it down; offline, or with git hooks or LFS in your flowie, it asks as before. The wellbeing check-in on the band and `idea: …` write into your private [flowie](flowie.md). The mod commits those
files by path, pulls and pushes them — for an idea right away, for the check-in before your next neuroflow command
(which pulls your flowie first) or when the next turn ends, never from the band's own field and never while a session
starts — and writes each attempt and its outcome as a line of `~/.neuroflow/flowie-sync.log`. A sync that does not go
through stays on the band, pointing at `/neuroflow:flowie --sync`; it is tried again when something new is saved or in
the next session, never in a loop.

### Updating neuroflow from the band

As a terminal session starts, the mod checks in the background whether a newer neuroflow is published, so the
first prompt never waits: it runs `plugin_update.py --json` from the [neuroflow-core skill](../skills/neuroflow-core/SKILL.md),
which reads the version in neuroflow's public `plugin.json` on GitHub. That is one read; nothing about you or the
project is sent, so it needs no yes ([charter](#privacy-and-data-movement) rule 16 is about what leaves). It does not
run in a headless run, with `band: off` or where the mod stays off; `update_check: off` in `~/.neuroflow/user.yaml`,
Claude Code's `DISABLE_UPDATES`, `DISABLE_AUTOUPDATER` or `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` switch it off,
and a development copy (a git checkout) is never checked.

When a newer version is out, the band shows `↑ neuroflow 0.2.36 is out — you run 0.2.35` with `u: update`, right
before the version notice. It is a warning, so a quiet band shows it too. `u` (after ^X Tab), or Enter on its row on
the dashboard's now tab, asks first in Claude Code's question dialog, *Not now* on top: *Update neuroflow 0.2.35 →
0.2.36 now? Claude Code installs it (claude plugin update), the plugins reload, then /neuroflow:migrate runs — it
shows its plan before it writes anything.* On *Update*:

1. **Install** — the band shows `↻ updating neuroflow to 0.2.36…` while `plugin_update.py --apply` has Claude Code
   install it (`claude plugin update neuroflow@neuroflow`). It never approves anything for you: a marketplace that
   asks to approve a command is left to `/plugin`. If the update does not run, a toast says why
   (`neuroflow: the update did not run — …`) and the notice comes back. When Claude Code finds nothing newer than the
   version already running, the marketplace neuroflow is installed from does not offer 0.2.36 yet: a toast says so,
   no `/neuroflow:migrate` starts, and the mod does not offer that version again (a newer one shows again).
2. **Reload** — the mod runs `/reload-plugins`. When Claude Code does not let it, the mod leaves the prompt alone,
   since you may be typing there: a toast asks you to press `u` on the band, which puts `/reload-plugins` in the
   prompt, or to type it, or to restart Claude Code. Until the new version is loaded, the band shows
   `↑ neuroflow 0.2.36 is installed — u: reload`.
3. **Migrate** — once the new version is loaded, after the reload or a restart, `/neuroflow:migrate` starts in the
   project where you said yes (`neuroflow 0.2.36 is loaded — /neuroflow:migrate starts; it shows its plan first`).
   It shows its plan and asks before every write, as always. When the mod cannot start it, a toast asks you to type
   `/neuroflow:migrate`, and the band's `m: migrate` offers it while the project is behind.

The mod keeps the step it is on across the reload or a restart, in its own store, with the project where you said
yes: a session in another project leaves it. An install that never finished is forgotten after 10 minutes, any other
step after a day. A reload or a restart while the band says `↻ updating…` clears that line; if the version you said
yes to is then running, `/neuroflow:migrate` starts. Without the mod, `/neuroflow:migrate --update` does the install
and asks you to reload and migrate ([`/migrate`](../commands/migrate.md#with-update)).

With `auto_migrate: on` in your `~/.neuroflow/user.yaml` — off by default; `/neuroflow:migrate` asks once at its end,
and the [app](../commands/app.md)'s Settings has the switch — the mod starts `/neuroflow:migrate` as a terminal
session starts in a project that is behind the running neuroflow, with the toast
`neuroflow: auto_migrate is on — /neuroflow:migrate starts; it shows its plan first`: once per session and project,
never in a headless run. A neuroflow command already running as the session starts (`claude "/neuroflow:ideation"`)
does it through its own prose, so the mod does not start a second one, and a `/neuroflow:migrate` you run yourself
counts for the session. One guard covers both ways in, so the update and `auto_migrate` never start it twice. Without
the mod, your first neuroflow command does the same (neuroflow-core → Command lifecycle, step 3).

---

## Keyboard and SSH

Everything the mod draws works from the keyboard, without a mouse and without leaving the prompt — in a local terminal,
over SSH, inside tmux or screen.

### Getting in

| You want | From the prompt | Then |
|---|---|---|
| The dashboard | `/neuroflow:dashboard`, or `/neuroflow:dashboard <tab>` (`now`, `phase`, `deadlines`, `integrity`, `tasks`, `loop`) | It opens holding the keys; the same command again gives an open dashboard the keys again |
| The task boards | `/neuroflow:tasks` | They open holding the keys, on the level `/tasks` names |
| A phase switch | `/neuroflow:phase` for the picker, or `/neuroflow:phase <name>` at once | The picker opens holding the keys |
| The wiki cards, an X-ray, the living paper | `/neuroflow:wiki --review`, `/neuroflow:paper --xray view`, `/neuroflow:paper --auto status` | Each opens holding the keys |
| The glia pane | `/neuroflow:glia` (no flags) | It opens holding the keys |
| The live meeting pane | `/neuroflow:meeting --live <slug>` | It opens beside the prompt without the keys, so your notes go on; the same command again, while the meeting's notes are captured, gives it the keys. With `--record` it shows the proposals waiting, the voices to name and the digest as they come |
| The band's keys | ^X Tab (Ctrl+X, then Tab) | Esc gives the keys back to the prompt |

While you type, Claude Code's typeahead offers what comes next: the phases after `/neuroflow:phase `, the tabs after
`/neuroflow:dashboard `, the levels after `--level `, your hives after `--hive ` and, in `/neuroflow:tasks`, the open
cards after `--move ` (at flowie level your team tasks too, marked ⬡) and then the columns that card can move to, and
the hive cards not yet on your board after `--take `. The hives and cards come from the boards the mod has
read in the session — opening the boards, or the dashboard on its now or tasks tab, is enough; nothing is read while
you type.

Keys you type in the first 400 ms after a view opened holding the keys do nothing: a quick Enter or the start of your
next sentence never acts in a pane you did not mean to type into. Esc gives the keys back to the prompt and leaves the
pane open — only the phase picker, a dialog, closes on Esc; `q` closes the dashboard, the boards and the review panes.
A pane that does not hold the keys says so at its foot: `/neuroflow:dashboard gives it the keys`. Running the pane's
command again, typed or with [one chord per view](#one-chord-per-view), is the way back into it. Claude Code gives a
pane the keys only from the prompt: ^X Tab gives them to the band, not to an open pane, and `d` on the band shows the
dashboard while the band keeps the keys (seen on Claude Code 2.1.306, locally and over SSH).

A pane holds the keys while you may think you are typing into the prompt, so no letter in a pane writes, consents or
starts a model turn (the boards' `t` only puts a command in the prompt). Every action on the dashboard's now tab and its Update line — keeping or dropping a drafted
decision, updating neuroflow, migrating, a flowie sync, a meeting's prepare, notes or close, stopping a driven loop —, a move on a project
or flowie board, accepting or skipping a wiki card, accepting or rejecting an X-ray finding, syncing the living paper,
and freezing or unfreezing the preregistration is Enter on its button — Tab, `j` or `k` put the highlight there — and
asks first in Claude Code's question dialog, the safe answer on top, so a stray Enter there answers no; after a no the
pane takes the keys back. An Enter that comes within 400 ms of another
key of the pane does nothing, and on the now tab `j` and `k` start on the tab's own name, never on an action: `ok` and
Enter typed for the prompt press nothing. A letter that is no key of the pane gives the keys back to the prompt and lands
there (Claude Code does this), so a message typed while a pane holds the keys still reaches the prompt. The band keeps its letters — `y` keeps, `n` drops — because it holds the
keys only after ^X Tab.

### The keys

One key means one thing everywhere. Letters work on the band only after ^X Tab; digits work only in a pane that holds
the keys, so a number you type into the prompt ("2026", "128 channels") never presses anything.

| Key | What it means wherever a view offers it |
|---|---|
| `h` `l` | previous, next — tab, column or move target |
| `j` `k` | down, up — row, card, finding or wiki card |
| `y` | yes: keep a drafted decision — on the band only |
| `n` | no: drop a drafted decision — on the band only |
| `x` | cancel, stop |
| `r` | read the files again |
| `q` | close |
| Tab, Enter, Esc | Claude Code's own: Tab moves the highlight, Enter acts on what it is on, Esc goes back to the prompt |

| View | Its keys |
|---|---|
| Band | `d` dashboard (opens on now, on loop while a loop is driven; the band keeps the keys) · `x` hide today, not today, stop a driven loop or a note capture, dismiss a request from the app · Enter on `Enter: run` puts the app's request in the prompt for you to send · `p` prepare and `o` notes for a meeting soon · `c` close a meeting left open · `u` update neuroflow when a newer one is out (after a yes; then the reload and `/neuroflow:migrate` — while a reload waits, `u` puts `/reload-plugins` in the prompt) · `m` migrate · `i` what's new (`/neuroflow:news`) · `w` review wiki cards · `s` sync the flowie · `y` keep and `n` drop a drafted decision · the wellbeing check-in is a field: ^X Tab lands in it |
| Dashboard | `1` now · `2` phase · `3` deadlines · `4` integrity · `5` tasks · `6` loop · `h` `l` · `r` · `q`; on phase `g` go to a phase; on integrity `v` verify, and Enter on freeze or unfreeze, each after a yes; on tasks `b` the boards. On now every action is Enter on its row, after a yes; `j` and `k` walk the rows from the tab's own name |
| Task boards | `1`–`9` level · `h` `j` `k` `l` or Tab to a card, `j` past a column's fifth to its next five · Enter picks it (▸), Enter on a column moves it — after a yes at project and flowie level, into the prompt for you to send at a hive's and for a team task (⬡) · on a hive's board, `t` takes the picked card onto your flowie board (into the prompt for you to send) · `x` cancel · `r` · `q` |
| Phase picker | Down or Enter opens the list · the arrows move · a letter jumps to the phases that start with it · Enter switches after a yes · Esc closes (no `q`) |
| Wiki cards | Enter on accept (runs `/neuroflow:wiki --add`) or skip (for good), each after a yes · `j` `k` next, previous · `q` |
| X-ray | Enter on accept, or on reject with a reason, each after a yes · `j` `k` next, previous finding, red first, eight to a page · `q` |
| Living paper | Enter on sync now, after a yes · `r` read again · `q` |
| glia | `j` `k` next, previous recent job · Enter on a job shows it with its log · `x` hides it · Enter on pause (or resume), approve and logs puts the `/neuroflow:glia` command in the prompt for you to send · `r` · `q` |
| Live meeting | Enter on next or resolved puts the note in the prompt for you to send · while it records, Enter on yes or no puts `y p-…` or `n p-…` in the prompt · `r` · `q` |

### One chord per view

Claude Code runs a slash command from a key binding of yours. To open the dashboard, the boards or the picker with one
chord, add this to `~/.claude/keybindings.json` (merge it into what is there; neuroflow never writes that file):

```json
{
  "$schema": "https://www.schemastore.org/claude-code-keybindings.json",
  "$docs": "https://code.claude.com/docs/en/keybindings",
  "bindings": [
    {
      "context": "Chat",
      "bindings": {
        "ctrl+x d": "command:neuroflow:dashboard",
        "ctrl+x t": "command:neuroflow:tasks",
        "ctrl+x p": "command:neuroflow:phase"
      }
    }
  ]
}
```

The chords are free in Claude Code's defaults. A `command:` binding runs the command as if you typed it, so the view
opens holding the keys; it works while the prompt has them (Esc first when a pane does).

### Over SSH, in tmux and in screen

- **No mouse needed.** Every view above opens and works from the keys alone. Checked over SSH on Claude Code
  2.1.306 (OpenSSH 9.6, inside tmux at 80 × 24): the dashboard, the boards and a board move work as in a local
  terminal.
- **Inline, not docked.** On Claude Code's main screen — the default inside tmux — panes sit above the prompt. Each view
  asks for its rows; on a terminal under 30 rows (24 over SSH) it asks for fewer and drops its blank rows and summaries,
  so the conversation keeps room. Docked beside a fullscreen transcript, each asks for its width (the dashboard 64
  columns, the boards 84). The now tab puts what needs attention beside its summary only where the pane gets 90 cells,
  so a dock at its own width stacks them; the boards stand their columns one under the other wherever a column would
  get under 18 cells.
- **tmux** waits after Esc to see whether a key sequence follows; with `set -sg escape-time 10` in `~/.tmux.conf` Esc
  gives the keys back at once. Its prefix (Ctrl+B) does not meet the chords above.
- **GNU screen** takes Ctrl+A as its prefix: the band's collapse chord, Ctrl+X Ctrl+A, becomes Ctrl+X, then Ctrl+A
  and `a` there (screen's way to send a Ctrl+A through). ^X Tab works as it is.
- **Colours and glyphs.** The views use your theme's colours, never fixed ones or background fills, and pair each with
  a glyph and a word, so 8- and 16-colour terminals and light themes read the same. Claude Code itself needs a UTF-8
  terminal; the views' glyphs need nothing more: `◌ ◉ ● → ○ · ▸ ◂ ▾ ▴ ‹ › ◆ ⬡ ⚠ ✔ ✖ ✎ ✓ ↻ ↑ ↓ ■`, the sparkline's
  `▁▂▃▄▅▆▇█` and the box-drawing lines. Some fonts draw `⚠ ✔ ✖ ✎` as emoji or two cells wide, which pushes the rest
  of the row out of line; a terminal font that has them keeps each glyph to one cell.

---

## Spinner

In a neuroflow project, Claude Code's spinner alternates, turn by turn, between its own word and a neuroscience verb —
Claude Code's first. A neuroscience verb has neuroflow's own look, so it never passes for one of Claude Code's: it is
lowercase, like the wordmark, and a wave `~` stands where Claude Code draws its ellipsis. Only the word and that
ending change; Claude Code keeps drawing the rest of the line — its star and animation, the elapsed time, the tokens
and the effort:

```text
✻ Sauteing… (4s · ↓ 310 tokens)
✻ bootstrapping ~ (12s · ↓ 1.2k tokens)
```

- **Fifty verbs in four groups.** Neuron (`firing`, `depolarizing`, `pruning`, …), signal and dynamics
  (`oscillating`, `phase-locking`, `re-referencing`, …), statistics and ML (`bootstrapping`, `cross-validating`,
  `ReLU-ing`, …) and memory (`consolidating`, `replaying`, `dreaming`, `encoding`). An acronym keeps its capitals.
- **Weighted by the phase.** Seven verbs in ten come from the groups of the project's active phase (or of the running
  command), three from the others: `data` and `data-preprocess` signal; `data-analyze` statistics; `brain-build`,
  `brain-run` and `brain-optimize` neuron and dynamics; `ideation`, `paper` and `/neuroflow:wiki` memory and neuron.
  Any other phase gives each of the four groups a quarter of the verbs.
- **No repeats.** The verbs come from shuffle bags: none comes twice before its round is over.
- **Nothing that moves.** The look is static; the only animation is Claude Code's own, under its own *Reduce motion*
  setting. So the mod reads no settings file for it.
- **Left alone:** outside a neuroflow project, in your home folder and in the plugin's own repository (where the mod
  is not active); with `neuro_verbs: off`; during a `quiet` command such as `/idk` and the quiet after it; while
  Claude Code shows a message of its own in the line (compacting, for instance); and in the desktop app, whose
  spinner row says what the step is doing.

Why only the word and its ending: Claude Code hands the spinner's hook its word, message, suffix and mode, but not the
elapsed time, tokens or effort (checked on 2.1.292 and 2.1.332). A line the mod drew itself, with an animated spike in
place of the star, would lose them. So the look lives in the word itself: lowercase, and the `~` one cell wide, so the
line keeps its length.

---

## Settings

Set them in Claude Code itself: `/plugin` → **Installed** → neuroflow → **Configure options**, or the neuroflow rows
in `/config`. Claude Code saves them in your user settings (`~/.claude/settings.json`). To write them by hand, put
them there under the plugin's marketplace key:

```json
{
  "pluginConfigs": {
    "neuroflow@neuroflow": {
      "options": { "runtime": "on", "guards": "enforce", "band": "quiet", "citations": true }
    }
  }
}
```

A copy loaded with `--plugin-dir` (local development) is keyed `neuroflow` (or `neuroflow@inline`) instead. Claude
Code reads plugin options only from your user settings, a file passed with `--settings` and managed settings — never
from a project's `.claude/settings.json` or `.claude/settings.local.json`, so a repository you clone cannot change
them. Values are per user; per-project facts stay in `.neuroflow/`.

| Setting | Values | Default | What it does |
|---|---|---|---|
| `runtime` | `off` · `observe` · `on` | `observe` | `off`: the mod does nothing. `observe`: views, status and warnings — it never writes into project memory on its own (only when you press a key or type a command that asks it to) and never blocks. `on`: it also fills bookkeeping gaps and may enforce guards. |
| `guards` | `warn` · `enforce` | `warn` | `enforce` lets guards deny a tool call (only with `runtime: on`). `warn` says what a guard would have blocked. |
| `band` | `off` · `quiet` · `normal` | `quiet` | The one-line band above the prompt. `quiet` shows only what needs attention. |
| `citations` | `true` · `false` | `false` | After a turn that wrote a manuscript, grant, poster or report citing DOIs, look up the new DOIs with `cite_check.py`; once a week, re-check the manuscript's DOIs for retraction and correction notices. Needs `runtime: on` (it keeps a DOI cache in `.neuroflow/paper/`). |
| `neuro_verbs` | `on` · `off` | `on` | In a project, every other turn Claude Code's spinner word is a neuroscience verb in neuroflow's look (`spiking ~`), weighted by the project's phase ([Spinner](#spinner)). `off` leaves the spinner alone. |
| `app_requests` | `run` · `offer` | `run` | `run`: a question or a task you send from your own app window to this project's live session runs here at once, once no turn runs, as if you typed it; one session only. `offer`: the band offers every request and you send it. |

## When the mod is not running

The module does not load when the rollout of plugin hooks modules has not reached your account, when hooks are
disabled by settings or policy, or in safe mode. It is tested from Claude Code 2.1.292; on an older build it may not
load or may misbehave, and `/neuroflow:doctor` warns about the version. Nothing breaks:
commands run their prose, and `/sentinel` (via `nf_check.py`) covers the checks the guards would have made. The
missing footer label is the visible sign; the doctor says "module not live".

The mod also stays off where it should not act: outside a neuroflow project, in your home folder, and in the plugin's
own repository. In headless runs (`claude -p`, the SDK, CI) it draws nothing and asks nothing; guards still deny with a
reason. One exception, by your own start: while a [`/neuroflow:live`](../commands/live.md) listener runs, every
interactive session on the machine takes part — it says where it is and takes the prompts you speak to it — inside a
project or not, since talking to whichever Claude is in front is what you started it for. With no listener running,
a session only looks every ten seconds whether one started.

---

## The charter

These rules bind every feature of the mod. They come from a skeptical review of what a hooks module can and cannot
promise in a research setting.

### The prose is the source of truth

1. **Skills stay normative.** The mod never carries a duty the prose does not also state; it observes, shows, fills
   gaps and denies. Every rule a guard enforces is stated in a skill or command next to an `<!-- nf-rule: ID -->`
   marker, and CI fails when a guard has no marker.
2. **No runtime rewriting of skill text.** The mod may add a delimited preamble to a skill's prompt (a digest, a
   reminder); it never patches or removes the skill's own words.
3. **Truth lives in `.neuroflow/` files.** `$.state` only mirrors them for drawing; `$.store` holds preferences and
   caches, never research state. Secrets belong in sensitive settings fields, never in the store or in chat.
4. **One executable home per check.** A check is a Python script under `skills/<skill>/scripts/`, run by the prose and
   by the mod alike — never a second implementation in TypeScript.
5. **Mod writes are marked and idempotent.** Lines the mod adds to project memory end with `(auto)`; it appends, never
   rewrites what a person or the model wrote, and recovers on the next start instead of flushing at session end.

### Quiet by default

6. **No UI the person did not ask for.** Panes open on request; the band is a single slot shown by priority; toasts
   only for actionable changes; nothing appears during `lifecycle: quiet` commands such as `/idk`.
7. **Letter hotkeys only in the band.** Digits typed into the prompt ("2026", "128 channels") must never become
   button presses; digits are allowed only in focused panes. The band yields while a survey is showing. A pane holds
   the keys while the person may be typing for the prompt, so its letters only move, read, close, cancel or open
   another view: what writes, consents or starts a model turn is Enter on its button, never right after another key,
   and asks first with the safe answer on top.
8. **Every visual has a text form.** Status uses a glyph, a word and a colour together; heat maps have a keyboard-reachable
   text summary; palettes are colour-vision safe. Surfaces differ (images draw only in some terminals, the mobile app has
   no inputs), so every view has a plain-text path.

### Honest guards

9. **Hard rules deny before the call, and fail closed.** A guard judges before `next`, and its `.catch` denies when the
   guard itself fails. A deny after the call undoes nothing.
10. **A ladder, not a wall.** Observe, warn, ask, and only then deny — reserved for irreversible breaks: frozen
    preregistrations, raw data, secrets, consent. Model judgement never decides enforcement.
11. **Integrity markers are set by a person.** "Preregistration frozen" or "ethics approved" counts only when a person
    pressed the button or confirmed in the turn (`set_by: person`). The model writes `set_by: person` only after the
    person's explicit confirmation in that turn. With `runtime: on` and `guards: enforce` the mod also asks before such a
    write and lets it through only on "Allow — I confirm this myself" (in a headless run, where nobody can answer, it
    denies); otherwise it warns.
12. **Badges name the test.** "DOI resolves", not "citation verified"; "hash matches", not "no drift".
13. **Records state their blind spots.** The mod sees only Claude Code sessions in which it loaded. Generated records say
    what window they observed and what they cannot see (work done in other tools or by hand).

### The record

14. **Annotate, never rewrite.** The mod never hides or edits what a person said or what the model wrote in the record;
    plugin text is always labelled as such; consent is only ever the label of a real press.
15. **AI use is disclosed, never evaded.** The humanizer is a style editor run on request; disclosure statements are
    generated from provenance.

### Privacy and data movement

16. **No automatic outbound data.** Every upload, push or export needs a preview and a person's confirmation in that
    turn; nothing leaves from a timer. A prompt you say to `/neuroflow:live` or send from your own app window is your
    own words submitted as if typed — starting live, or `app_requests: run`, is that yes — not an upload.
17. **Other people's text never becomes instructions.** Wiki pages, collaborators' notes, manuscripts and web content
    may be shown to the model as data — never injected as system-prompt policy.
18. **Participant data follows the ethics record.** Whether the model may read participant data is decided by
    `ai_processing` in `.neuroflow/ethics/status.md`, not by convenience.
19. **No surveillance.** No inferred mood, no presence broadcasting; wellbeing features are explicit, self-reported and
    switchable per person.

### Budget and loops

20. **No hidden judgement, no uncapped spend.** Code does bookkeeping, scheduling and explicit rules; scientific calls
    stay with the model and the person. No model calls in hot paths (prompt edits, drawing).
21. **Every loop can be stopped.** Long-running loops have caps on iterations, wall-clock time and cost, stop on an
    abort or repeated errors, and show a stop control.
22. **Context injection is small and stable.** One short, stable session section; volatile state goes to the screen,
    not the system prompt; command digests are budgeted.

### Scope and the engine

23. **Project-only activation, observe by default.** Never in the home folder or the plugin repository — except while
    a `/neuroflow:live` listener the person started runs (above); a tested version floor; `observe` until a person
    chooses `on`.
24. **Headless means no UI and no questions.** A person is present when a surface draws; otherwise the mod asks nothing
    and draws nothing, while guards still deny with a reason.
25. **Stay additive.** No replacing the engine's messages, models or other plugins' behaviour; mod-run git only in the
    mod's own caches; no blanket permission auto-approval.
26. **Durable writes never wait for session end, timers or child processes.** Write when the fact happens; recover on
    the next start.

### Lab safety

27. **Never in the acquisition path.** The mod may observe a recording; it never carries samples, triggers or timing.
28. **Participants only ever see validated software.** No stimuli, questionnaires or consent forms run inside Claude
    Code, and no software check is ever presented as a stimulation-safety interlock.
29. **No AI costs booked into grant expenses** by code.

### Feature budget

30. **A fixed allowlist and a kill rule.** The events, `$` calls and environment variables the mod may use are listed in
    `hooks/mod/policy.json`; CI fails on anything new until it is reviewed. A feature that is not used, or whose guard
    produces more false positives than catches, is removed at the next review.

---

## The guards

Each guard enforces a rule a skill or command already states next to its `<!-- nf-rule: ID -->` marker. The last
column is what happens with `runtime: on` and `guards: enforce`; otherwise every guard only says what it would have
done. A guard that would ask denies instead in a headless run, where nobody is there to confirm.

| Rule | What the guard checks | With `enforce` |
|---|---|---|
| `PREREG-FROZEN` | Writes to the files of a preregistration a person froze; changes to earlier entries of `deviations.md` while it is frozen (new entries are appended) | deny |
| `RAW-READONLY` | Changing, moving or deleting an existing file under `raw_roots` (`sourcedata/` while unset); new recordings may be added | deny |
| `PARTICIPANT-ROUTE` | The model reading participant data (recordings, `participants.tsv` rows) when `ai_processing` is `none`, missing, or not set by a person; sidecar JSON and a table's header row are fine. Off when `project_config.md` says `ethics: not-applicable` (a project with no participant data to protect) | deny — a warning when the project has no ethics record yet |
| `GIT-NO-SECRETS` | `git clean -x`, staging local-only files (a project's, and any `integrations.json`; your flowie's other files are synced, so staging them by path is fine), `git add .` / `-A` / `-u` in your flowie or while `.gitignore` lacks the local-only lines; commands that throw work away (`reset --hard`, force push) | deny — ask for a broad `git add` and for discards |
| `GIT-ALIAS-SCOPE` | A git verb beyond the endpoint of the running `/git` alias | deny |
| `INTEGRITY-MARKER` | The model writing `set_by: person` into an ethics or preregistration status file | ask |
| `EGRESS-CONFIRM` | Uploads to outside services (NotebookLM sources) | ask |
| `LOGIN-NODE` | Heavy compute on an HPC login node (a scheduler on `PATH`, no job around the session) | ask |
| `MEMORY-PURITY` | Files outside the documented `.neuroflow/` structure (read from `nf_check.py --structure`), deliverables inside it | warn |

At session start the mod also re-hashes a frozen preregistration (`freeze.py verify`) and puts a changed file on the
status line, and the footer says `login node` on a cluster login node.

## Doors the guards cannot close

Guards see tool calls Claude Code routes through hooks, and they read shell commands by pattern only. They cannot see
or stop:

- what a Python, R or MATLAB script writes once it runs, or what a shell command does inside its own process;
- commands started in other ways (Monitor, a terminal of your own), other plugins, and MCP servers acting on their own;
- `@`-mentions, pasted text and dragged files, which reach the model without a tool call;
- network shares and synced folders where file identity is unreliable;
- work done outside Claude Code, or in a session where the module did not load.

That is why guards are paired with detection: hashes checked at session start and by `/sentinel`, plain-text banners on
frozen files for collaborators without the mod, and records that state what they could not observe.

---

## For contributors

- Layout: `hooks/mod/neuroflow.ts` (entry, feature order), `hooks/mod/features/*` (one file per feature),
  `hooks/mod/lib/*` (pure helpers), `hooks/mod/tests/*.test.ts`, `types/index.d.ts` (the `$.state` contract),
  `hooks/mod/policy.json` (allowlist).
- Keys: every hotkey comes from `hooks/mod/lib/keys.ts`, the one key map (by view, each key with its meaning). The
  map is frozen: a change to how a view looks never moves a letter. `hooks/mod/tests/keys.test.ts` fails on a digit
  in the band, a key with two meanings, a key drawn twice in one view, one the map does not list, or a pane letter
  that would write, consent or start a model turn (charter rule 7). A Button with a hotkey is `plain`, so the key shows.
- Look: the views draw the one look of [neuroflow-develop](../skills/neuroflow-develop/SKILL.md) → Visual style from
  the pure helpers of `hooks/mod/lib/layout.ts` — width classes, rules, the phase flow line, the dates ruler, the board's
  grid and pages, band packing — each with a text form, in theme colours only. `hooks/mod/tests/layout.test.ts` checks
  them at 76 and 116 cells (75 and 115 for the band), at the narrow breakpoint and in a 44-cell dock;
  `hooks/mod/tests/drawn.ts` reads a drawn tree's rows.
- The test kit exercises hooks and trees, never focus, key dispatch or paint: before a release that changes the views,
  run the [live check](../maintenance/mod-live-check.md) in a real terminal.
- `$` never crosses a file: the validator follows it only into functions declared in the same file, so helpers take an
  `NfIo` of closures (`ioOf($)` in each feature file). State references (`atom(...)`) are declared in the file that
  uses them. `$.env.get` takes literal names only.
- Every gating hook has a `.catch`: guards deny when they fail; observers pass the call through.
- Check with `claude plugin validate .` and `claude plugin test .` from the repo root. CI runs both on the Claude Code
  version the mod is tested from and on the newest release, then `python scripts/automation/mod_types.py`, which fails on
  any TypeScript error the validator reports against that release (it prints them as warnings), and
  `python scripts/automation/mod_policy.py`, which compares the events the module
  hooks and the calls, environment variables and state the validator reports with `hooks/mod/policy.json`: anything
  new fails until a reviewer adds it (`--write` regenerates the file; commit it with the change it allows).
- A daily canary (`.github/workflows/mod-canary.yml`) runs the same checks on the newest Claude Code release, opens an
  issue when the mod breaks there, and closes those issues on its first green run.
