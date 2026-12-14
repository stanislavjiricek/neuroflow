// What the meetings area of the server sends (skills/phase-app/scripts/app_area_meetings.py), key for
// key. The mock (src/mock/meetings.ts) sends exactly these shapes.

export type MeetingState = 'now' | 'next' | 'upcoming' | 'not-closed' | 'closed' | 'undated' | 'cancelled' | 'past'
export type LevelKind = 'project' | 'flowie' | 'hive'

// ── GET /api/meetings/all ─────────────────────────────────────────────────────────────────────
export interface MeetingRow {
  /** null: a series' date nobody has opened yet (POST /api/meetings/occurrence `open` writes its file) */
  file: string | null
  title: string
  date: string | null
  duration?: number | string | null
  location: string | null
  tags: string[]
  closed: string | null
  template?: string | null
  /** names only, never an email address */
  attendees: string[]
  /** a live folder exists (hive meetings) */
  live: boolean
  level: string
  level_kind: LevelKind
  level_name: string
  /** a flowie meeting: the person's own */
  private: boolean
  /** local wall time, YYYY-MM-DDTHH:MM, no zone (meeting dates have none) */
  start: string | null
  minutes: number
  starts_in: number | null
  state: MeetingState
  /** the recurring series this date belongs to (its slug), and the date (YYYY-MM-DD) */
  series: string | null
  occurrence: string | null
  cancelled: boolean
  reason: string | null
}

/** A recurring series: a template of meetings/config.json with a schedule (meeting_series.py). */
export interface Schedule {
  every: 'week'
  interval: number
  weekday: Weekday
  /** HH:MM, local wall time */
  time: string
  starts: string
  until?: string
}

export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'

export interface Series {
  level: string
  level_kind: LevelKind
  level_name: string
  private: boolean
  slug: string
  name: string
  duration: number
  location: string | null
  agenda_template: string
  tags: string[]
  schedule: Schedule
}

export interface MeetingsAll {
  now: string
  levels: { key: string; kind: LevelKind; name: string }[]
  meetings: MeetingRow[]
  series: Series[]
  next: Pick<MeetingRow, 'level' | 'file' | 'title' | 'start' | 'minutes' | 'state' | 'series' | 'occurrence'> | null
}

// ── POST /api/meetings/occurrence and /api/meetings/series ────────────────────────────────────
export type OccurrenceAction = 'open' | 'cancel' | 'restore' | 'set'

export interface Occurrence {
  series: string
  name: string
  date: string
  time: string
  start: string
  duration: number
  location: string | null
  cancelled: boolean
  reason: string | null
  moved: boolean
  room_changed: boolean
  file: string | null
}

export interface OccurrenceResult {
  level: string
  action: OccurrenceAction
  written: string[]
  occurrence: Occurrence
  /** open: the meeting file, and whether this call wrote it */
  file?: string
  created?: boolean
  sync: 'local' | 'private' | 'live' | 'pending' | 'none'
  needs_push: boolean
}

export interface SeriesFields {
  level: string
  slug?: string
  name: string
  weekday: Weekday
  time: string
  interval: number
  duration: number
  location: string
  agenda_template: string
  starts?: string
}

export interface SeriesResult {
  level: string
  action: 'define'
  created: boolean
  written: string[]
  series: Omit<Series, 'level' | 'level_kind' | 'level_name' | 'private' | 'tags'> & { default_tags?: string[] }
  sync: 'local' | 'private' | 'live' | 'pending' | 'none'
  needs_push: boolean
}

// ── GET /api/meetings/detail ──────────────────────────────────────────────────────────────────
export type StopKind = 'update' | 'tension' | 'action'

/** One point of the agenda: an update, a tension or an open action item. */
export interface Stop {
  /** u{line}, t{line} or a{line}: stable while the file does not change; t-{8 hex}: a tension of tensions.md */
  id: string
  kind: StopKind
  line: number
  text: string
  owner: string | null
  private: boolean
  /** a line that names a task: `[level:slug]` */
  ref?: string
  task_level?: string | null
  slug?: string
  /** the task's column now; null when it was renamed or removed */
  column?: string | null
  note?: string | null
  /** a tension of meetings/tensions.md (#286): who raised it, and when */
  entry?: boolean
  by?: string | null
  date?: string | null
  // action items
  done?: boolean
  title?: string
  due?: string | null
  problem?: string | null
}

/** One piece of an agenda round as the meeting file writes it (GET /api/meetings/detail → rounds). */
export interface Block {
  type: 'heading' | 'bold' | 'bullet' | 'text' | 'table'
  text: string
  line: number
  private: boolean
  /** bullets: 0 at the margin, 1 one level in, … */
  depth?: number
  /** a checkbox bullet */
  done?: boolean
  owner?: string | null
  ref?: string
  task_level?: string
  column?: string | null
  /** tables: the rows, the header first (the separator row left out) */
  rows?: string[][]
  /** a tension of tensions.md: its id (the slide's key), and who raised it */
  key?: string
  tension?: string
  by?: string | null
}

/** One agenda round: a `###` heading under ## Agenda, with everything under it. */
export interface Round {
  /** r{line} */
  id: string
  line: number
  /** the round's name, its number, colon and time taken off */
  heading: string
  kind: 'update' | 'tension' | 'round'
  /** the minutes its heading states (`### Check-in (5 min)`) */
  minutes: number | null
  blocks: Block[]
  /** Updates only: one block per person, named from members.md */
  people: { handle: string | null; name: string; blocks: Block[] }[]
}

export interface MeetingDetail {
  /** a meeting of a series on one of its dates: the room and the time are that date's to change */
  series: string | null
  occurrence: string | null
  cancelled: boolean
  reason: string | null
  level: string
  level_kind: LevelKind
  level_name: string
  file: string
  title: string
  date: string | null
  start: string | null
  minutes: number
  location: string | null
  attendees: string[]
  tags: string[]
  closed: string | null
  template?: string | null
  live: boolean
  private: boolean
  stops: Stop[]
  agenda: { heading: string; lines: { text: string; private: boolean }[] }[]
  /** every agenda round in order, with all its content: the projector's slides (older servers send none) */
  rounds?: Round[]
  items: Stop[]
  notes: string[]
  decisions: string[]
  /** the level's parked tensions: at no meeting until someone brings one */
  parked: ParkedTension[]
  /** the roster (members.md): the owners a task can get */
  people: Person[]
  linked_tasks: string[]
  can_live: boolean
  screen: boolean
}

export interface ParkedTension { id: string; text: string; by: string | null; date: string | null }
export interface Person { handle: string; name: string }

// ── POST /api/meetings/tension ──────────────────────────────────────────────────────────────
export interface Tension {
  id: string
  line: number
  text: string
  by: string | null
  date: string | null
  done: boolean
  draft: boolean
  project: string | null
  meeting: string | null
  series: string | null
  outcome: string | null
}

export interface TensionResult {
  level: string
  action: 'add' | 'park' | 'bring'
  tension: Tension
  sync: 'local' | 'private' | 'live' | 'pending' | 'none'
  needs_push: boolean
}

// ── GET /api/meetings/live ────────────────────────────────────────────────────────────────────
export type LiveKind = 'join' | 'leave' | 'note' | 'action' | 'decision' | 'tension' | 'goto' | 'present' | 'start' | 'end' | 'task' | 'outcome' | 'undo'
  | 'digest' | 'recording' | 'consent' | 'heard'

export interface LiveEvent {
  /** {handle}:{line} of that person's file */
  id: string
  by: string
  at: string
  kind: LiveKind
  text?: string
  item?: string
  of?: string
  ref?: string
  on?: boolean
  /** an `outcome` event: what the tension (`of`) came to */
  outcome?: string
  /** a `consent` spoken for someone, or a `heard` person: their handle or name, and how */
  who?: string
  how?: string
}

export interface LiveLine {
  id: string
  by: string
  at: string
  text: string
  /** actions and tensions: the (newest) task made from it, as level:slug */
  task?: string | null
  /** tensions: every task the group made from it */
  tasks?: string[]
  /** decisions and actions: the tension (or agenda item) it was said about */
  of?: string
  /** an action with a task: the live event that recorded the task */
  task_event?: string | null
}

/** A tension settled live (#297): the newest outcome said for it; --close confirms it. */
export interface Settled {
  id: string
  by: string
  at: string
  outcome: TensionOutcomeKind
  /** a decision's words */
  text?: string
}

/** What a tension came to: the tasks made from it, the decisions and actions said about it (#288). */
export interface TensionOutcome {
  tasks: string[]
  decisions: LiveLine[]
  actions: LiveLine[]
}

/** A task a meeting names, as its board has it now. */
export interface TaskInfo {
  level: string
  title?: string
  owner?: string | null
  column?: string
  missing: boolean
}

export interface Consent {
  person: boolean
  live: boolean
  presence: boolean
}

export interface LiveState {
  level: string
  file: string
  meeting?: string
  available: boolean
  me: string | null
  consent: Consent
  events: LiveEvent[]
  here: string[]
  presenter: string | null
  position: { item: string; at: string } | null
  positions: Record<string, { item: string; at: string }>
  state: 'idle' | 'running' | 'ended'
  started: string | null
  ended: string | null
  notes: LiveLine[]
  actions: LiveLine[]
  decisions: LiveLine[]
  /** an older app's live `t:` lines; tensions are in meetings/tensions.md now */
  tensions: LiveLine[]
  tasks: Record<string, string>
  /** item id → every task made from it */
  made: Record<string, string[]>
  outcomes: Record<string, TensionOutcome>
  /** tension id → the outcome settled for it live (#297) */
  settled: Record<string, Settled>
  /** task ref → the live event that recorded it and who made it: its maker can take it back */
  made_by: Record<string, { event: string; by: string }>
  /** how many lines were taken back */
  undone: number
  task_info: Record<string, TaskInfo>
  /** neuroflow live: what is happening, a bullet at a time, from the person recording (each with its stop, `of`) */
  digest?: LiveLine[]
  /** who records this meeting now, since when (null: nobody) */
  recording?: { by: string; since: string } | null
  /** each person's own answer to the recording (`tap`: their own line), and a spoken yes recorded for them (`voice`) */
  consents?: VoiceConsent[]
  /** the people the recording heard: by their own voice profile, or a name they introduced themselves with or were addressed by */
  heard?: Heard[]
}

export interface Heard {
  /** a handle, or the name of a guest */
  who: string
  how: 'voice-profile' | 'introduced' | 'addressed'
  /** the person recording */
  by: string
  since: string
}

export interface VoiceConsent {
  who: string
  by: string
  answer: 'yes' | 'no'
  how: 'tap' | 'voice'
  at: string
}

export interface LiveResult {
  /** absent for a tension: that is a line of tensions.md (`tension`) */
  event?: LiveEvent
  tension?: Tension
  /** an action with an owner: its task, made at once in the hive inbox */
  task?: TaskResult
  task_error?: string
  /** an undo: the tasks it moved to the archive */
  archived?: string[]
  sync: 'live' | 'pending' | 'private' | 'local' | 'none'
  needs_push: boolean
}

// ── POST /api/meetings/task ───────────────────────────────────────────────────────────────────
export interface TaskFromItem {
  level: string
  file: string
  item?: string
  task_level: string
  title: string
  owner?: string
  due?: string
  column?: string
  meeting_item?: 'update' | 'tension'
  meeting_note?: string
}

export interface TaskResult {
  ref: string
  task_level: string
  slug: string
  path: string
  column: string
  sync: 'local' | 'private' | 'live' | 'pending'
  needs_push: boolean
}

// ── POST /api/meetings/close ──────────────────────────────────────────────────────────────────
export interface PlanItem {
  line: number
  text: string
  title: string
  level: string
  column: string
  owner: string | null
  due: string | null
  slug: string
  path: string
  action: 'create' | 'exists' | 'error'
  message: string
}

export interface Reported {
  section: string
  line: number
  level: string
  slug: string
  text: string
  column: string | null
  message: string
}

export interface ClosePlan {
  meeting: string
  meeting_level: string
  items: PlanItem[]
  reported: Reported[]
  created: string[]
  linked_tasks: string[]
  warnings: string[]
  project: string | null
  project_source: string
  errors: number
}

export type TensionOutcomeKind = 'decision' | 'tasks' | 'info' | 'open'

/** A tension the close gives its outcome. */
export interface CloseTension {
  id: string
  text: string
  by: string | null
  /** an older app's live `t:` line */
  legacy: boolean
  tasks: string[]
  decisions: string[]
  /** the outcome settled live (#297), which the close confirms */
  settled?: Settled | null
}

export interface CloseResult {
  level: string
  file: string
  /** updates: those said in the room, which join the agenda's Updates (#310) */
  merge: { notes: number; updates?: number; minutes?: number; decisions: number; actions: number; tensions: number }
  decisions: string[]
  written: boolean
  can_log_decisions: boolean
  /** levels with files waiting for the person's confirmed push */
  push: string[]
  moves: { ref: string; level?: string; to?: string; moved: boolean; sync?: string; needs_push?: boolean; note?: string }[]
  logged: number
  plan: ClosePlan
  tensions: CloseTension[]
  task_info: Record<string, TaskInfo>
  /** what this meeting's recordings on this machine still propose: nobody answered them yet (#305) */
  waiting?: { id: string; kind: string; text?: string; owner?: string; due?: string; of?: string; final?: boolean; request?: boolean; missing?: string; session: string }[]
  /** a final pass over a recording of this meeting still runs */
  finalizing?: boolean
  /** this machine recorded the meeting: the close offers the person their own voice profile */
  recorded?: boolean
}

// ── GET /api/presence ─────────────────────────────────────────────────────────────────────────
export interface PresencePerson {
  level: string
  handle: string
  state: 'online' | 'away' | 'offline'
  at: string
}

export interface Presence {
  me: string | null
  opt_in: boolean
  hives: ({ level: string; name: string } & Consent)[]
  people: PresencePerson[]
}
