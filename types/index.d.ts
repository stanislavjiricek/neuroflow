// neuroflow mod — the $.state contract. `claude plugin validate` holds every $.state key the
// module names to this file. Truth lives in the .neuroflow/ files; everything here is a mirror
// of them or per-session UI state, never a second source of truth.

export type NfRuntime = 'off' | 'observe' | 'on'

/** Whether the mod acts in this session, and where. */
export type NfScope = {
  /** True when a neuroflow project was found and nothing rules the mod out here. */
  isActive: boolean
  /** Why the mod is inactive ('active' when it is). */
  reason: string
  /** Absolute project root (the folder holding .neuroflow/), or null. */
  root: string | null
  /** No person at the prompt (-p, SDK): no UI, no questions; guards still deny. */
  isHeadless: boolean
}

/** Frontmatter of a .neuroflow/<phase>/status.md integrity file. */
export type NfStatusFile = {
  status: string
  setBy: string | null
  setAt: string | null
}

export type NfEthics = NfStatusFile & {
  approvalId: string | null
  expires: string | null
  aiProcessing: string | null
}

export type NfPrereg = NfStatusFile & {
  frozenAt: string | null
  /** project-relative path → sha256 recorded at freeze time */
  files: Record<string, string>
  plannedN: number | null
}

/** A dated row of timeline.md; `gates` is the phase it gates, when the row names one. */
export type NfDeadline = { date: string; what: string; gates: string | null; daysLeft: number }

/** A meeting file (.neuroflow/meetings/, the flowie's or a hive clone's meetings folder), as the band needs it. */
export type NfMeeting = {
  level: 'project' | 'flowie' | 'hive'
  /** The hive clone's folder under ~/.neuroflow/hives/ for a hive meeting. */
  hive?: string | null
  /** The recurring template it comes from (`template:`), whose `report_from` may name the levels it reports from. */
  template?: string | null
  /**
   * For the next meeting within a day: the items waiting to be reported — the tasks in the `meeting` column of the
   * levels `--prepare` reads (phase-meeting → --prepare) and its open tensions in the level's tensions.md.
   */
  toReport?: number
  slug: string
  title: string
  /** Local date-time as written (YYYY-MM-DDTHH:MM:SS, no timezone). */
  date: string
  /** Minutes from the snapshot's load time until it starts (negative once started). */
  startsIn: number
  closed: boolean
  /** Unchecked `- [ ]` action items in the file. */
  openActions: number
}

/** A running meeting's file as the nf-meeting pane draws it (phase-meeting → --live), with its level's tensions.md. */
export type NfLiveMeetingView = {
  title: string
  /** The agenda's `### Updates` lines. */
  updates: string[]
  /**
   * The agenda's `### Tensions` lines, then the meeting's open tensions in the level's tensions.md, then `t:` notes the
   * list does not hold; `isNew`: raised on the meeting's day.
   */
  tensions: { text: string; isNew: boolean }[]
  /** `linked_tasks` entries (`{level}:{slug}`): the tasks the meeting wrote so far, one per `a:` item. */
  newTasks: string[]
  /** `## Decisions` lines and `d:` notes, each once. */
  decisions: string[]
  /** How many `next` notes were taken: the agenda item under discussion, updates first, then tensions. */
  position: number
  /** `[HH:MM]` notes taken so far. */
  notes: number
}

/** The meeting `/neuroflow:meeting --live <slug>` runs, while its pane is open. */
export type NfLiveMeeting = {
  slug: string
  level: 'project' | 'flowie' | 'hive'
  /** The meeting file, absolute. */
  file: string
  /** When --live started (ms): the pane's start time and elapsed time. */
  startedAt: number
  /** The file's mtime plus its level's tensions.md's when they were last read (ms): a change is read again. */
  mtime: number
  /** The minute last drawn, so the elapsed time is redrawn once a minute. */
  minute: number
  view: NfLiveMeetingView
  /** The meeting recorded by voice in the terminal, when one runs or ran while the pane was open (#303). */
  voice?: NfMeetingVoice | null
}

/** One proposal of a terminal meeting recording waiting for a yes (meeting_live.py view.json `pending`). */
export type NfVoiceProposal = {
  id: string
  kind: string
  text: string
  owner: string | null
  due: string | null
  /** Found by the final pass over the whole transcript, after the meeting. */
  final: boolean
  /** A request said to neuroflow whose content was not said yet. */
  missing: boolean
}

/** A terminal meeting recording, as the meeting pane shows it: the recorder (live.json) and the extractor (view.json). */
export type NfMeetingVoice = {
  session: string
  /** The recorder's heartbeat is fresh. */
  recording: boolean
  /** Seconds recorded. */
  elapsed: number
  /** The last words heard. */
  last: string
  /** The extractor has ended (after its final pass). */
  ended: boolean
  /** The agenda stop the conversation is on, as the extractor read it, and its words (from the meeting's agenda). */
  stop: string | null
  stopText?: string | null
  digest: string[]
  /** The people heard, by name: a guess ends in "?". */
  heard?: string[]
  pending: NfVoiceProposal[]
  /** Voices heard often that nobody named: who is this? */
  ask: { label: string; sample: string }[]
  /** view.json's mtime when it was read: a change is read again. */
  mtime: number
}

/** A terminal recording in progress (meeting_audio.py record → ~/.neuroflow/app/audio/live.json), for the band. */
export type NfLiveRecording = {
  session: string
  kind: string
  title: string | null
  state: 'recording' | 'transcribing'
  /** Seconds since the recording started, when the file was written. */
  elapsed: number
  /** The file's `updated`, ms since the epoch. */
  updated: number
  /** The loudest source's level, dBFS. */
  level: number
  /** The last line heard. */
  last: string
  segments: number
}

/** neuroflow live's band: the recording (null when none) and the pulse's frame. */
export type NfLiveAudio = {
  recording: NfLiveRecording | null
  frame: number
}

/** neuroflow live in the terminal: the listener's state (live_listen.py → ~/.neuroflow/app/live/listen.json). */
export type NfListenState = {
  pid: number
  mode: 'focus' | 'global'
  /** listening | hearing | reading | speaking | paused */
  state: string
  /** The microphone's level, dBFS. */
  level: number
  /** The session the words go to now (null: paused, no Claude terminal in front). */
  target: { session: string; folder: string } | null
  /** The words being read, and the last prompt sent. */
  said: string
  sent: string
  /** Neuroflow just answered or was called: the next words need no name. */
  follow: boolean
  /** The microphone gives only digital silence (muted or blocked by the system). */
  micSilent: boolean
  /** Answers are read aloud; false: only shown in the session (/neuroflow:live --voice off). */
  speak: boolean
  /** No name needed: the reader takes what is plainly meant for Claude (/neuroflow:live --wake context). */
  context: boolean
  /** When the file was written, ms since the epoch. */
  at: number
}

/** This session's side of neuroflow live in the terminal (features/listen.tsx). */
export type NfLiveListen = {
  /** The listener, while one runs on this machine. */
  listener: NfListenState | null
  frame: number
  session: string | null
  focus: 'focused' | 'blurred' | 'unknown'
  /** When this terminal last took the focus, and when the person last typed here (ms since the epoch). */
  focusedAt: number
  typedAt: number
  /** The main loop's running turn. */
  turn: string | null
  /** A spoken prompt submitted here, waiting for its turn to start. */
  asked: string | null
  /** The spoken prompt whose turn runs now: its answer goes back to be read aloud. */
  answering: { id: string; turn: string } | null
  /** Inbox items already handled here. */
  handled: string[]
  /** The presence last written: its key and when. */
  beat: { key: string; at: number } | null
  /** The chain of ticks that is this session's (a hot reload starts another). */
  chain: number
}

/** One glia rule's state on this machine (glia.py status: active, unapproved, changed, paused, other-host, …). */
export type NfGliaRule = { id: string; state: string; detail: string; runsOn: string | null }

/** One glia limit with what its current period has used (null for a per-run limit). */
export type NfGliaLimit = { metric: string; max: number; per: string; scope: string; onHit: string; used: number | null; hit: boolean; rule: string | null }

/** One glia run from status.json's recent list; times in ms since the epoch. */
export type NfGliaRun = { at: number | null; rule: string; unit: string; job: string; status: string; usd: number; error: string | null }

/** .neuroflow/glia/local/status.json as the mod reads it (written by glia.py; the mod never writes it). Times in ms. */
export type NfGliaStatus = {
  host: string | null
  machineOn: boolean
  installed: boolean
  heartbeat: number | null
  stopped: boolean
  paused: boolean
  running: { rule: string; unit: string; since: number | null; job?: string | null } | null
  queued: number
  settling: number
  rules: NfGliaRule[]
  limits: NfGliaLimit[]
  recent: NfGliaRun[]
  seenAt: number | null
  sinceSeen: { done: number; failed: number; usd: number }
  login: { loggedIn: boolean | null; expiresAt: number | null; expiring: boolean }
  usageWaitUntil: number | null
  writtenAt: number | null
}

/** What the glia feature keeps: the status, whether the session's start card still shows, and what was toasted. */
export type NfGliaView = {
  status: NfGliaStatus
  /** The card above the prompt shows until the person sends a prompt. */
  card: boolean
  /** Runs after this time count as "since your last visit" (ms; null: never visited). */
  since: number | null
  /** When this session started watching (ms): only runs that fail after it are toasted. */
  watchingSince: number
  /** Jobs already toasted as failed this session. */
  toasted: string[]
  /**
   * The person edited (Write, Edit) a file the running job processes — its input or its recipe's script — while it
   * ran: the band warns until that job is over. Project-relative path.
   */
  editWarning?: { file: string; rule: string; job: string } | null
}

/** One glia rule as the nf-glia pane shows it: on or off, its state, what starts it, what it runs, its own limits. */
export type NfGliaRuleRow = { id: string; on: boolean; state: string; detail: string; trigger: string; recipe: string; limits: string[] }

/** One queued unit (glia.py status → queue): ready, or settling until a time (ms). */
export type NfGliaQueued = { rule: string; unit: string; ready: boolean; settles: number | null }

/** One recent job (glia.py status → recent): when, which rule and unit, the result, how long and what it cost. */
export type NfGliaJob = { at: number | null; rule: string; unit: string; job: string; status: string; minutes: number | null; usd: number; turns: number | null; error: string | null }

/** The nf-glia pane, from `glia.py status --json` and the rules in .neuroflow/glia/rules.json. */
export type NfGliaPane = {
  status: NfGliaStatus
  rules: NfGliaRuleRow[]
  queue: NfGliaQueued[]
  runs: NfGliaJob[]
  /** What needs a person, each with its fix (glia.py status → attention). */
  attention: string[]
  /** The job whose details show (Enter on its row), with the last lines of its log once read. */
  detail: { job: string; log: string[] | null } | null
  /** The recent job j and k last moved to (its row's key), null before they moved. */
  at: string | null
  loadedAt: number
}

/** One row of a phase's autoresearch pointer registry. */
export type NfLoop = { phase: string; name: string; location: string; iterations: string; best: string; status: string }

/** A typed mirror of the project's .neuroflow/ files, reloaded when they change. */
export type NfSnapshot = {
  root: string
  nfSchema: number | null
  /** 'frontmatter' for the current contract, 'legacy' for older config dialects */
  dialect: 'frontmatter' | 'legacy'
  /** The neuroflow version the project was last brought up to date to (`plugin_version`), null when it names none. */
  pluginVersion: string | null
  /** The running plugin's version (.claude-plugin/plugin.json in the plugin's folder), null when unreadable. */
  runningVersion: string | null
  projectName: string | null
  phase: string | null
  mode: string | null
  recommendedPhases: string[]
  rawRoots: string[]
  paperAuto: boolean
  ethics: NfEthics | null
  prereg: NfPrereg | null
  deadlines: NfDeadline[]
  /** Phases that have a .neuroflow/<phase>/ folder. */
  phasesVisited: string[]
  /** Autoresearch loops listed in the phases' pointer registries. */
  loops: NfLoop[]
  /** Meetings from 2 days ago to 2 days ahead, soonest first. */
  meetings: NfMeeting[]
  /** Self-reported wellbeing is switched on in flowie and today's entry is missing (no scores are ever kept here). */
  wellbeingDue: boolean
  /** `ethics: not-applicable` in the config: no participants needing a tracked approval. */
  ethicsNotApplicable: boolean
  /** Flowie profiles this project is linked to (`flowie_profiles`); empty when not linked. */
  flowieProfiles: string[]
  /** The project's wiki capture policy (`wiki_capture: allow | forbid`), null when unset (allow). */
  wikiCapture: string | null
  /** Auto-capture cards waiting in .neuroflow/wiki/.pending/ for the person's review. */
  wikiPending: number
  /** Things the loader could not read or understand, in plain words. */
  problems: string[]
  loadedAt: number
  /**
   * Why a consolidation of the project wiki is due (neuroflow-core → Command lifecycle, Consolidation check), in plain
   * words; null when it is not, or the project has no wiki.
   */
  consolidation?: string | null
}

/** A command the person sent from the neuroflow app to the live session (~/.neuroflow/app/requests.jsonl), still pending. */
export type NfAppRequest = {
  id: string
  /** When the app asked, ms since the epoch. */
  at: number
  /** One line starting with `/`, as the person sent it. */
  command: string
  /** The project folder the app window was opened in; null for a window opened outside a project. */
  project: string | null
}

/**
 * The bridge from the app as this session sees it: the pending requests for this project, newest first, and the ids
 * taken or dismissed here (also appended to requests.jsonl as their last line, which every session reads). A mirror
 * of that file and per-session bookkeeping, never a second truth.
 */
export type NfAppBridge = {
  pending: NfAppRequest[]
  handled: string[]
  /** `{size}:{mtimeMs}` of requests.jsonl when it was last read: an unchanged file is not read again. */
  seen: string | null
  /** The model turn running now (turn.start's id); null while idle, when the 5 s look runs. */
  turn: string | null
  /** The look's chain (the session start's time): a chain whose id is no longer this one stops. */
  chain: number | null
  /** When the look last ran (ms): a chain a hot reload cancelled is started again when a turn ends. */
  lookedAt: number | null
  /**
   * This session's id, the name of its heartbeat `~/.neuroflow/app/sessions/{session}.json`, written on every look
   * and removed at session end (the app gives a project's task to its live session while the heartbeat is fresh);
   * null or absent when the id was not known.
   */
  session?: string | null
  /** The running neuroflow version, as the heartbeat names it. */
  version?: string | null
}

/** One row of a wiki's index.md: which wiki, the page title, its file and one-line summary. */
export type NfWikiPage = { level: string; title: string; path: string; summary: string }

/** One auto-wiki card waiting for review (wiki-protocol skill → Auto capture). */
export type NfWikiCard = { file: string; title: string; type: string; evidence: string; body: string; by: string }

/** The living paper pane (phase-paper → Living paper skeleton). */
export type NfPaperView = {
  status: string
  gaps: { gap: string; item: string; fill: string }[]
  /** Results slots (H1, H2…) the skeleton still shows without a final result. */
  slots: string[]
  /** Allow-listed source files changed since skeleton.md was written. */
  stale: string[]
  /** A submission or revision exists: sync rewrites nothing. */
  frozen: boolean
}

/** One X-ray finding (phase-paper → X-ray files). */
export type NfXrayFinding = {
  id: string
  scope: string
  sentence?: string
  line?: number
  severity: string
  area?: number
  basis?: string
  finding: string
  fix?: string
  status: string
  reason?: string
}

/** The X-ray pane: which files, and their findings. */
export type NfXrayView = { jsonl: string; md: string | null; title: string; findings: NfXrayFinding[] }

/** What the dashboard's loop tab shows for one autoresearch loop. */
export type NfLoopView = {
  name: string
  phase: string
  status: string
  iterations: string
  best: string
  /** The results.md "Running" column, oldest first. */
  running: number[]
  /** Open questions from the top of report.md. */
  questions: string[]
}

/** The dashboard's tabs, in their digit order (1–6); `now` lists every band item with its action. */
export type NfDashboardTab = 'now' | 'phase' | 'deadlines' | 'integrity' | 'tasks' | 'loop'

export type NfCard = {
  slug: string
  title: string
  owner: string | null
  due: string | null
  overdue: boolean
  /** The task's `project:` (flowie and hive levels), null when it names none. */
  project: string | null
  /** The task belongs to this project: every task at project level, a matching `project:` elsewhere. */
  isMine: boolean
  /**
   * A pointer task on the flowie board (commands/tasks.md → Pointer tasks), drawn `⬡`: the hive (`org/repo` as its
   * `ref:` names it), the clone's folder under ~/.neuroflow/hives/ and the hive task's slug. Every other field of the
   * card is the hive task's.
   */
  team?: { hive: string; folder: string; slug: string }
}

/** One level's task board as the board pane draws it (commands/tasks.md format). */
export type NfBoard = {
  /** The drawn columns, each with every open card in board order (the pane shows five at a time and pages on). */
  columns: { id: string; label: string; cards: NfCard[]; total: number }[]
  /** Every open column of the board's config in board order, drawn or not (an empty one is not): where a card can move. */
  openColumns: string[]
  done: number
  archived: number
}

/** One task board level (commands/tasks.md → Levels), read from the local files as they are. */
export type NfTaskLevel = {
  /** `project`, `flowie`, `hive:{folder}` or `remote:{host/owner/repo}`: what the board pane switches by. */
  id: string
  /**
   * `remote`: the board of another repository of this project's card, read from the machine-local cache
   * projects.py keeps in ~/.neuroflow/boards/ (neuroflow-core → Project registry) — read-only here.
   */
  kind: 'project' | 'flowie' | 'hive' | 'remote'
  /** What the views call it: `project`, `flowie`, the hive's folder under ~/.neuroflow/hives/, or `owner/repo`. */
  name: string
  /** For a remote board: when its cache was last fetched (ISO time), null when unknown. */
  fetched?: string | null
  /**
   * This project's name at this level, the `project:` its tasks carry (commands/tasks.md → Levels): the flowie
   * project this repo is linked to, or the lab project of the hive's own registry; null at project level or unlinked.
   */
  project: string | null
  /** Open tasks: every column but done and the archive ones. */
  open: number
  /** Open tasks that belong to this project (all of them at project level). */
  mine: number
  board: NfBoard
  /** The level's first open cards: this project's first, overdue first, then by due date. */
  top: NfCard[]
  /** Flowie pointers whose hive is not cloned on this machine (not drawn; the foot counts them). */
  unreachable?: number
  /** Flowie pointers whose hive task is gone (not drawn; the foot counts them, `projects.py check`: dangling-ref). */
  dangling?: number
}

/** The task boards of every level, for the dashboard's tasks tab and the board pane. */
export type NfTaskView = {
  /** Project first, then flowie, then the hives (those user.yaml lists first, the rest alphabetically), then remote boards. */
  levels: NfTaskLevel[]
  /** The id of this project's card (neuroflow-core → Project registry), null when this repo is linked to none. */
  card?: string | null
  /** Whether the card lists other repositories, whose boards the cache can hold. */
  hasRemote?: boolean
}

/** A flowie sync the mod queued (in $.store): the files it wrote there and the commit message. */
export type NfFlowieSyncEntry = {
  /** Paths inside the flowie repository, forward slashes. */
  paths: string[]
  message: string
  /** When it was last queued; a sync that ran from an older copy of the queue leaves it queued. */
  at: number
}

/** What the band shows about the mod's flowie syncs. */
export type NfFlowieSync = {
  /** Commit messages of the syncs still waiting, oldest first. */
  pending: string[]
  /** The last attempt's outcome when it did not go through (`push failed — …`); null after a clean sync. */
  failure: string | null
  /**
   * After a failure no new attempt runs until something new is queued or the next session; meanwhile each flush
   * point only checks, locally, whether a sync elsewhere (/neuroflow:flowie --sync) settled it.
   */
  isHeld: boolean
}

/**
 * The band's check of the flowie remote before it asks for today's wellbeing entry (#253): `pending` while it runs,
 * `present` when the entry is already on the remote (made on another machine), `absent`, or `unknown` when it could
 * not tell (offline, no upstream) — then the band asks as it always did.
 */
export type NfWellbeingCheck = {
  /** The day checked, YYYY-MM-DD (local time). */
  date: string
  state: 'pending' | 'present' | 'absent' | 'unknown'
}

export type NfReasoningBaseline = { path: string; lines: number }

export type NfDraftedDecision = {
  /** The reasoning log the entry goes to, absolute. */
  path: string
  phase: string
  command: string
  statement: string
  reasoning: string
  at: number
}

export type NfDrive = {
  name: string
  phase: string
  /** The loop folder, absolute. */
  folder: string
  /** Its location as the registry writes it (project-relative). */
  location: string
  startedAt: number
  /** Turns this drive submitted. */
  turns: number
  /** Turns in a row that ended in an error. */
  errors: number
  maxErrors: number
  /** The run's cost cap in USD, when program.md sets one this session can measure. */
  maxCostUsd: number | null
  costAtStart: number | null
}

/**
 * The what's-new notice after an update (skills/neuroflow-core/scripts/news.py --state): the band shows `line` until
 * /neuroflow:news runs or `until` (epoch ms; null when unknown) has passed.
 */
export type NfNews = { version: string; line: string; until: number | null }

/**
 * The update notice (skills/neuroflow-core/scripts/plugin_update.py), as the band shows it: `notice` while a newer
 * neuroflow is published (`u` updates it), `updating` while Claude Code installs it (no key), `installed` once it is
 * installed and waits for a reload (`u` puts /reload-plugins in the prompt). `running` is the version this session
 * runs, `to` the published or installed one.
 */
export type NfUpdate = { step: 'notice' | 'updating' | 'installed'; running: string; to: string }

/**
 * The recall index as the mod uses it (neuroflow-core → Recall index): `warming` while the session's first update
 * runs, `ready` once it answered (with the Python that ran it), `off` when it cannot run here (no Python, no FTS5).
 */
export type NfRecall = { state: 'warming' | 'ready' | 'off'; python: string[] | null; reason: string | null }

/** neuroflow's prompt.compose hook as the session saw it run (#295); times from $.clock. */
export type NfCompose = { ran: number | null; sent: number | null; skipped: boolean; carried: boolean; told: boolean }

/** The neuroflow command running in this turn, if any. */
export type NfActiveCommand = { name: string; phase: string; lifecycle: string; startedAt: number }

declare module 'claude-code' {
  interface PluginState {
    neuroflow: {
      scope: NfScope | null
      snapshot: NfSnapshot | null
      activeCommand: NfActiveCommand | null
      /** Files the model wrote through Write/Edit in the current turn. */
      turnWrites: string[]
      /** Features that could not do their job this session, for the status line and doctor. */
      degraded: string[]
      /** Short alerts features raise for the status line (a frozen file changed, a DOI does not resolve…). */
      statusAlerts: string[]
      /** Since when a quiet command (`lifecycle: quiet`, e.g. /idk) holds the mod's own UI silent; null when not. */
      quietSince: number | null
      /** The mod's own flowie syncs: queued by the wellbeing band (views) and the idea capture, run by capture. */
      flowieSync: NfFlowieSync
      /**
       * When each pane (by id) last opened asking for the keyboard, in `$.clock` time: keys typed within
       * TYPE_THROUGH_MS after it (lib/keys.ts) are dropped as typed through (views and user panes).
       */
      openedAt: Record<string, number>
      /**
       * When each pane (by id) last saw one of its keys pressed, or its ring moved by the mod, in `$.clock` time: an
       * Enter on an action (a row, a card, a move target, accept, sync) within TYPE_THROUGH_MS after it is dropped as
       * typed through, so a word typed for the prompt never presses what its `j` or `k` moved the ring onto.
       */
      keyAt: Record<string, number>
      // Feature slices: each feature file owns the keys between its markers.
      // <feature:context>
      /** Page titles and one-line summaries of the initialized wikis (index.md rows), for prompt-time lookups. */
      wikiIndex: NfWikiPage[]
      /** The flowie profile digest for the system prompt (identity and wellbeing left out), or null. */
      profileDigest: string | null
      /** The recall index for prompt-time snippets: null until the session started it. */
      recall: NfRecall | null
      /**
       * Whether neuroflow's prompt.compose hook runs (#295): when it last ran, when the last typed prompt was sent,
       * whether a turn ended with no compose since its prompt (a plugin of a managed tier continued past neuroflow),
       * and whether the project section rode on a prompt since then (cleared by a compaction).
       */
      compose: NfCompose
      // </feature:context>
      // <feature:bookkeeping>
      /** Lines in the command's reasoning log when it started (to see whether a decision was logged). */
      reasoningBaseline: NfReasoningBaseline | null
      /** A decision the mod drafted after a command turn that logged none; kept only if a person presses keep. */
      draftedDecision: NfDraftedDecision | null
      // </feature:bookkeeping>
      // <feature:status>
      /** The what's-new notice the band shows this session (null when none is due, or once /neuroflow:news ran). */
      news: NfNews | null
      /** The update notice the band shows this session (null when the running neuroflow is the newest, or unknown). */
      update: NfUpdate | null
      /**
       * Project roots (folded, forward slashes) where the mod started /neuroflow:migrate this session — after an
       * update's reload or for auto_migrate — so it starts there at most once.
       */
      autoMigrated: string[]
      // </feature:status>
      // <feature:guards>
      /** Whether this machine is an HPC login node (null until the first shell call checks). */
      loginNode: boolean | null
      /** The /git alias running in this turn (a, c, ac, acp, p, pl, ps, b, pr), for GIT-ALIAS-SCOPE. */
      gitAlias: string | null
      /** The documented .neuroflow/ structure from nf_check.py --structure (null until read). */
      memoryStructure: { rootFiles: string[]; rootFolders: string[] } | null
      // </feature:guards>
      // <feature:views>
      dashboardTab: NfDashboardTab
      /** The band is hidden for the rest of the day (the preference is kept in $.store). */
      bandHidden: boolean
      loopView: NfLoopView | null
      /** A line the phase picker shows (e.g. why it could not switch). */
      pickerNote: string | null
      /** Every level's task board, read when the dashboard's tasks tab or the board pane opens (null until then). */
      taskView: NfTaskView | null
      /** The level the board pane shows (an NfTaskLevel id); null picks one as the pane opens. */
      boardLevel: string | null
      /** Whether today's wellbeing entry is already on the flowie remote (#253); null before a check started. */
      wellbeingCheck: NfWellbeingCheck | null
      /** The task card picked on the board, to move it. */
      boardPick: string | null
      /**
       * How often the band took the keys (^X Tab or a click): a mirror of the `$.store` key `keys.learned`,
       * which stays the truth across sessions; null until the session read it. The band teaches the chord
       * until it reaches three.
       */
      keysLearned: number | null
      /**
       * Per pane id, the element the focus ring was last moved onto (a card, a move target, a now-tab action, a
       * key). Absent while the ring is on none of the pane's elements: since the pane opened, its tab changed or
       * the ring went to one of the engine's own stops.
       */
      paneRing: Record<string, string>
      // </feature:views>
      // <feature:loop>
      /** The autoresearch loop the mod is driving, one iteration per turn (null when none). */
      drive: NfDrive | null
      // </feature:loop>
      // <feature:capture>
      /** Live note capture in progress (the flag .neuroflow/notes/.capturing names the target). */
      capture: { target: string; count: number } | null
      // </feature:capture>
      // <feature:checks>
      /** Citable files written in this turn (any agent), checked by cite_check.py when the turn ends. */
      citeQueue: string[]
      // </feature:checks>
      // <feature:user>
      /** The living paper pane: the status line, gaps, open Results slots and changed sources (U1). */
      paperView: NfPaperView | null
      /** The X-ray pane: the newest X-ray's findings (U3). */
      xrayView: NfXrayView | null
      /** The X-ray finding picked in the pane. */
      xrayPick: string | null
      /** The auto-wiki cards waiting for review, as the review pane shows them (U2). */
      wikiCards: NfWikiCard[]
      /** The card picked in the review pane (its file name). */
      wikiPick: string | null
      // </feature:user>
      // <feature:glia>
      /** glia's state in this project, from .neuroflow/glia/local/status.json (null: the project does not use glia). */
      glia: NfGliaView | null
      /** The nf-glia pane's data, from glia.py status --json (null until /neuroflow:glia opened it). */
      gliaPane: NfGliaPane | null
      // </feature:glia>
      // <feature:live>
      /** A terminal recording in progress, for the band and the spinner (features/live.tsx). */
      liveAudio: NfLiveAudio
      /** neuroflow live in the terminal: the listener, this session's presence and its spoken prompt (features/listen.tsx). */
      liveListen: NfLiveListen
      // </feature:live>
      // <feature:meeting>
      /** The meeting /neuroflow:meeting --live runs, while its nf-meeting pane is open (null otherwise). */
      liveMeeting: NfLiveMeeting | null
      // </feature:meeting>
      // <feature:app>
      /** The bridge from the neuroflow app: requests the band offers (null outside an interactive project session). */
      appBridge: NfAppBridge | null
      // </feature:app>
    }
  }
}
