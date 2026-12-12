// The views' types: the /app contract v1 (.neuroflow/plan-0.2.32.md → 10a) as the views read it.
// What the server sends is in wire.ts; normalize.ts turns one into the other. Shapes that come from a
// script keep that script's keys (tasks.py board and move, news.py, glia.py status). Fields marked
// "beyond v1" are optional extras the views use when a server sends them and do without otherwise.

import type { PhaseState } from '../design/phases'
import type { AgentBlock } from './ai'

export type Level = 'project' | 'flowie' | `hive:${string}` | `repo:${string}`

export interface ApiError {
  error: string
  finding?: string
}

// ── GET /api/context ──────────────────────────────────────────────────────────────────────────
export interface Context {
  version: string
  /** the server's context id (the folder /app was opened in) */
  context?: string
  project: { name: string; card: string | null; phase: string; glia: boolean } | null
  flowie: boolean
  /** `key` without the `hive:` prefix: the level is `hive:{key}` */
  hives: { key: string; name: string; repo: string; linked: boolean }[]
  /** inside a project: which hives it shows (see WireHiveScope); null outside one */
  hiveScope?: { mode: 'project' | 'all'; linked: number; hidden: number; joined: number } | null
  handle: string
  screen: boolean
  /** the view the server says to open first */
  start?: 'glia' | 'project' | 'home'
}

// ── GET /api/home ─────────────────────────────────────────────────────────────────────────────
export type GliaState = 'off' | 'idle' | 'running' | 'paused' | 'attention'

export interface HomeProject {
  card: string
  name: string
  phase: string
  /** beyond v1: the card's visited phases, so the mini ring can show them */
  visited?: string[]
  next_deadline: { date: string; title: string } | null
  open_tasks: number
  glia: GliaState | null
  /** beyond v1: the project /app was opened in */
  here?: boolean
}

export interface HomeLevel {
  key: string
  name: string
  open_tasks: number
  next_deadline?: { date: string; title: string } | null
  /** beyond v1: hives only */
  next_meeting?: { date: string; title: string } | null
}

export interface Home {
  projects: HomeProject[]
  /** beyond v1: the flowie and hive summaries; the frontend falls back to the boards */
  flowie?: HomeLevel | null
  hives?: HomeLevel[]
}

// ── GET /api/project ──────────────────────────────────────────────────────────────────────────
export interface ProjectPhase {
  id: string
  state: PhaseState
  outputs?: string[]
  sessions?: { at: string; text: string }[]
  decisions?: number
}

export interface IntegrityItem {
  id: string
  label: string
  state: 'ok' | 'warn' | 'fail' | 'info'
  detail: string
}

export interface Deadline {
  date: string
  title: string
  kind?: string
  level?: Level
}

export interface Attention {
  text: string
  severity?: 'warn' | 'fail' | 'info'
  level?: Level
  ref?: string
}

/** A reasoning-log line (neuroflow-core → reasoning logs), plus the phase it was read from. */
export interface Decision {
  statement: string
  source: string
  reasoning?: string
  at: string
  phase?: string
  drafted_by?: 'model' | 'mod'
  approved_by?: 'person'
}

export interface Session {
  at: string
  phase: string
  text: string
}

export interface Project {
  name: string
  card: string | null
  phase: string
  phases: ProjectPhase[]
  integrity: IntegrityItem[]
  deadlines: Deadline[]
  attention: Attention[]
  decisions: Decision[]
  sessions: Session[]
  /** beyond v1: the recommended next step, run through the bridge */
  next?: { phase: string; command: string; why: string } | null
  /** beyond v1: the card's other repositories, as board levels `repo:{key}` */
  repos?: { key: string; name: string }[]
}

// ── GET /api/reasoning?phase= ─────────────────────────────────────────────────────────────────
export interface Reasoning {
  phase: string
  entries: Decision[]
}

// ── GET /api/board?level= (tasks.py board --json plus columns) ────────────────────────────────
export interface PointerInfo {
  ref: string
  hive: string
  hive_slug: string
  state: 'ok' | 'closed' | 'unresolved' | 'dangling'
  column?: string | null
  title?: string
  owner?: string | null
  due?: string | null
  project?: string | null
}

export interface Card {
  slug: string
  folder: string
  column: string
  title: string
  owner: string | null
  due: string | null
  project: string | null
  pointer?: PointerInfo
  // beyond v1: task frontmatter the drawer shows (commands/tasks.md → task files)
  tags?: string[]
  phase?: string
  meeting_item?: 'update' | 'tension'
  meeting_note?: string
  blocked_by?: string[]
  created?: string
  updated?: string
  /** a hive task's team state, for `⬡` on the flowie board */
  team_state?: string
  /** `owner: agent`: how Claude works on it (commands/tasks.md → The agent as an assignee) */
  agent?: AgentBlock
}

export interface ColumnSpec {
  id: string
  label?: string
  closed?: boolean
  archive?: boolean
}

export interface Board {
  level: string
  columns: (string | ColumnSpec)[]
  cards: Card[]
  /** beyond v1: tasks/config.json archive_after_days (default 90) */
  archive_after_days?: number
  /** a `repo:` board (another repository on the card): read-only, from a local copy or the board cache */
  read_only?: boolean
  source?: 'local copy' | 'cache'
  /** when the cache was fetched (ISO), or null */
  fetched?: string | null
  /** why the cache could not be fetched */
  error?: string
}

// ── task writes (tasks.py) ────────────────────────────────────────────────────────────────────
/** tasks.py move --json */
export interface MoveResult {
  level: string
  slug: string
  source: string
  to: string
  path_from?: string
  path_to?: string
  moved: boolean
  committed: string | null
  needs_push: boolean
  notes: string[]
  pointer: { ref: string; hive: MoveResult } | null
  /** where the write went: local, private (flowie), live (consented hive), pending (asks for a push) */
  sync?: 'local' | 'private' | 'live' | 'pending' | 'none'
  /** a pointer's hive task, moved first */
  hive_sync?: { sync: string; needs_push: boolean; committed?: string | null }
}

export interface WriteResult {
  sync?: 'local' | 'private' | 'live' | 'pending' | 'none'
  level?: string
  slug?: string
  path?: string
  column?: string
  committed: string | null
  needs_push: boolean
  notes?: string[]
  card?: Card
}

// ── push (EGRESS-CONFIRM) ─────────────────────────────────────────────────────────────────────
/** What a push would send: the level's repository from /api/sync, its `pending` files and how far it is ahead. */
export interface PendingPush {
  level: string
  remote: string
  ahead: number
  files: string[]
}

/** POST /api/push: the commit pushed, or an error (a git failure answers 200 with `error`). */
export interface PushResult {
  pushed: string | null
  files: string[]
  error?: string
  note?: string
}

// ── GET /api/sync ─────────────────────────────────────────────────────────────────────────────
export type SyncState = 'synced' | 'syncing' | 'behind' | 'resolving' | 'needs-you' | 'offline' | 'auth'

export interface RepoSync {
  /** the level key (`project`, `flowie`, `hive:{folder}`) */
  key: string
  name?: string
  level?: string
  state: SyncState
  ahead: number
  behind: number
  last: string | null
  /** files committed here and waiting for a push: exactly what POST /api/push must name */
  pending?: string[]
  error?: string | null
  conflict?: { files: string[]; reason: string; tier: string; at: string } | null
  remote?: boolean
  /** the newest commits waiting to be pulled and to be pushed, newest first */
  incoming?: { sha: string; subject: string; author: string; at: string }[]
  outgoing?: { sha: string; subject: string; author: string; at: string }[]
  /** a hive under the everything-live consent: every change leaves on its own */
  everything?: boolean
  /** the app is offline: nothing is checked, pulled or sent */
  paused?: boolean
}

// ── GET /api/news (news.py --json) ────────────────────────────────────────────────────────────
export interface NewsEntry {
  version: string
  in_short: string | null
  try: string | null
  intro: string
  bullets: string[]
  url: string | null
}

export interface News {
  running: string
  news_seen: string | null
  /** the versions not seen yet (news.py's unseen), newest first */
  unseen: string[]
  entries: NewsEntry[]
}

// ── GET /api/glia (glia.py status --json, the parts the app reads) ────────────────────────────
export interface GliaStatus {
  project: string
  machine_on?: boolean
  service?: { installed: boolean; kind: string; running: boolean; heartbeat: string | null }
  stopped?: boolean
  running?: { rule: string; unit: string; since: string; job: string } | null
  queued?: number
  rules?: { id: string; state: string; detail: string; kind: string }[]
  warnings?: string[]
  attention: string[]
  recent?: { at: string; rule: string; status: string; error: string | null }[]
}

// ── GET /api/commands ─────────────────────────────────────────────────────────────────────────
export interface CommandInfo {
  name: string
  description: string
  phase: string
}

// ── GET/POST /api/settings ────────────────────────────────────────────────────────────────────
export type ThemePref = 'system' | 'light' | 'dark'
export type Density = 'comfortable' | 'compact'

/** flowie/app/settings.json */
export interface AppSettings {
  theme?: ThemePref
  density?: Density
  /** quick-capture and palette aliases: `ica` → a title prefix or a command */
  aliases?: Record<string, string>
  /** The Notifications page: what is dismissed (`done`, the saved name) and what is snoozed until when (ISO) */
  inbox?: { done: string[]; snoozed: Record<string, string> }
  /** the Team area's notification switches (views/team/types.ts NotifySettings) */
  notifications?: { enabled?: boolean; kinds?: Partial<Record<'assigned' | 'mention' | 'meeting' | 'glia' | 'conflict' | 'chat', boolean>> }
}

export interface Settings {
  app: AppSettings
  /** known user.yaml keys only; consents are shown read-only */
  user: Record<string, string | number | boolean | string[] | null>
  /** the user.yaml keys the server accepts, with their allowed values */
  userKeys?: Record<string, string[] | 'list' | 'read-only'>
  /** `machines:` of user.yaml, read only: the machines this person reaches over ssh */
  machines?: { label: string; ssh: string }[]
  /** entries of `machines:` the app cannot use, each with why */
  machinesIgnored?: { label: string; ssh: string; why: string }[]
  /** this machine's own consent to run the agent for a person who reaches it over ssh */
  agentRemote?: string | null
  /** `glias:` of user.yaml, read only: the person's glias, each with its repository as org/repo */
  glias?: { name: string; repo: string }[]
  /** entries of `glias:` the app cannot use, each with why */
  gliasIgnored?: { name: string; repo: string; why: string }[]
}

// ── beyond v1: GET /api/inbox (flowie/app/inbox.jsonl, {items}) ───────────────────────────────
export type InboxKind = 'assignment' | 'mention' | 'job' | 'conflict' | 'question'

export interface InboxItem {
  id: string
  kind: InboxKind
  title: string
  detail?: string
  level?: string
  ref?: string
  at: string
  from?: string
  priority?: boolean
  due?: string | null
}

// ── GET /api/events (SSE) ─────────────────────────────────────────────────────────────────────
/**
 * The server names what changed; the app rereads it. `board` lists changed and removed slugs; `sync`
 * carries the whole repository (as in /api/sync); `job` reports a background run.
 */
export type AppEvent =
  | { type: 'board'; level: string; changed?: string[]; removed?: string[] }
  | ({ type: 'sync' } & Partial<RepoSync> & { level: string })
  | { type: 'project' | 'glia' | 'wiki'; level?: string; changed?: string[]; removed?: string[] }
  | { type: 'settings'; level?: string }
  | { type: 'job'; job: string; state: 'running' | 'done'; thread?: string; code?: number }
  | { type: 'meeting' | 'presence' | 'chat'; level?: string }
  | { type: 'machines'; machine?: string; state?: string }
  | { type: 'glias'; glia?: string }
  | { type: 'audio'; session: string; segments?: number; behind?: number; closed?: boolean; error?: string; consent?: unknown
      extract?: number; proposals?: number; question?: string; answered?: string; speakers?: number; people?: string
      digest?: number; finalizing?: boolean; final?: number }
  | { type: 'voice'; settings?: unknown }

// ── POST /api/bridge ──────────────────────────────────────────────────────────────────────────
export interface BridgeResult {
  queued: boolean
  id?: string
}
