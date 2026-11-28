// What the app server (skills/phase-app/scripts/app_server.py and app_data.py) sends, key for key.
// The mock sends exactly these shapes; normalize.ts turns them into the view types of types.ts, so
// a server change touches one adapter, never a view.

export interface WireContext {
  version: string
  context: string
  project: { name: string; card: string | null; phase: string | null; glia: boolean } | null
  flowie: boolean
  /** key is the level key itself: `hive:{folder}` */
  hives: { key: string; name: string; repo: string | null; linked?: boolean }[]
  /** inside a project: `project` shows its own hives (its card's, its hive_repo's), `all` every joined hive;
   * `hidden` counts the joined hives not shown (0 on a shared screen). null outside a project. */
  hive_scope?: WireHiveScope | null
  handle: string | null
  screen: boolean
  start: 'glia' | 'project' | 'home'
}

export interface WireHiveScope {
  mode: 'project' | 'all'
  linked: number
  hidden: number
  joined: number
}

export interface WireDeadline {
  date: string
  what: string
  gates: string | null
  days_left: number
}

export interface WireGlia {
  set_up: boolean
  on?: boolean
  running?: boolean
  queued?: number
  failed_since_seen?: number
  written_at?: string | null
}

export interface WireHome {
  projects: {
    name: string
    card: string | null
    card_level: string | null
    status: string | null
    phase: string | null
    /** the phases worked on, in pipeline order (phase folders, the card's visited_phases, session lines) */
    visited: string[]
    next_deadline: WireDeadline | null
    open_tasks: number
    glia: WireGlia
    current: boolean
    path?: string
  }[]
}

export interface WireIntegrity {
  status: string | null
  effective: string | null
  set_by?: string | null
  expires?: string | null
  ai_processing?: string | null
  frozen_at?: string | null
  approval_id?: string | null
}

export interface WireDecision {
  phase: string
  statement?: string
  source?: string
  reasoning?: string
  date?: string
  at?: string
  drafted_by?: 'model' | 'mod'
  approved_by?: 'person'
}

export interface WireProject {
  name: string
  phase: string | null
  phases: { id: string; state: 'current' | 'visited' | 'recommended' | 'other' }[]
  integrity: { ethics: WireIntegrity; preregistration: WireIntegrity }
  deadlines: WireDeadline[]
  needs_attention: { kind: 'ethics' | 'deadline' | 'overdue' | 'glia' | 'sync'; text: string; slug?: string; level?: string }[]
  decisions: WireDecision[]
  sessions: { date: string; time: string; phase: string; text: string }[]
  /** the card's other repositories: read-only board levels `repo:{key}` (key = host/owner/repo) */
  repos: { key: string; name: string }[]
}

/** One commit in GET /api/sync's `incoming` / `outgoing` and GET /api/task's `history`. */
export interface WireCommit {
  sha: string
  subject: string
  author: string
  at: string
}

/** GET /api/task?level=&slug= */
export interface WireTask {
  level: string
  card: Record<string, unknown>
  notes: string
  history: WireCommit[]
}

/** GET /api/inbox: flowie app/inbox.jsonl, one item per id (its last line wins), newest first */
export interface WireInbox {
  items: {
    id: string
    kind: 'assignment' | 'mention' | 'job' | 'conflict' | 'question'
    title: string
    at: string
    detail?: string
    level?: string
    ref?: string
    from?: string
    due?: string
    priority?: true
  }[]
}

export interface WireRepo {
  level: string
  kind: 'project' | 'flowie' | 'hive'
  repo: string | null
  state: 'synced' | 'syncing' | 'behind' | 'resolving' | 'needs-you' | 'offline' | 'auth'
  ahead: number
  behind: number
  last: string | null
  remote: boolean
  branch: string | null
  error: string | null
  conflict: null | { files: string[]; reason: string; tier: 'autostash' | 'agent' | 'rules'; at: string }
  pending: string[]
  queued: boolean
  /** the newest commits (at most 5) on the remote not pulled yet, and here not pushed yet, newest first */
  incoming: WireCommit[]
  outgoing: WireCommit[]
  /** a hive under the everything-live consent (the person's app_live_all: their choice alone) */
  everything?: boolean
  /** the app is offline: nothing is checked, pulled or sent until it goes online */
  paused?: boolean
}

export interface WireSettings {
  settings: Record<string, unknown>
  user: Record<string, string | string[] | null>
  flowie: boolean
  user_keys: Record<string, string[] | 'list' | 'read-only'>
  machines?: { label: string; ssh: string }[]
  machines_ignored?: { label: string; ssh: string; why: string }[]
  agent_remote?: string | null
  glias?: { name: string; repo: string }[]
  glias_ignored?: { name: string; repo: string; why: string }[]
}

export interface WireNewsEntry {
  version: string
  in_short: string | null
  try: string | null
  intro: string
  bullets: string[]
  url: string | null
}

export interface WireNews {
  running: string
  news_seen: string | null
  unseen: WireNewsEntry[]
  recent: WireNewsEntry[]
}

/** The sync fields every task write carries. */
export type WriteSync = 'local' | 'private' | 'live' | 'pending' | 'none'

export interface WirePushResult {
  pushed: string | null
  files: string[]
  error?: string
  note?: string
}

export interface WireHealth {
  ok: boolean
  pid: number
  port: number
  version: string | null
  clients: number
}
