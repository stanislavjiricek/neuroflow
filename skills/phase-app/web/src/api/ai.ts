// The AI area's routes (skills/phase-app/scripts/app_area_ai.py), key for key, and their queries.
// Threads live in the flowie (app/threads/), the agent's queue on this machine (~/.neuroflow/app/ai/).
// Every route answers 403 on a shared screen; the views stay away from them there.

import { query, type Query } from '../store/query'

/** The `agent:` block of a task (commands/tasks.md → The agent as an assignee), as tasks.py board sends it. */
export interface AgentBlock {
  mode: 'session' | 'background'
  tools: string[]
  limits: { metric: string; max: number; per: string; scope?: string; on_hit?: string }[]
  data: 'none' | 'pseudonymised' | 'participant'
}

export interface ThreadSummary {
  id: string
  title: string
  at: string
  updated: string
  turns: number
  kind: 'request' | 'ask' | 'board' | 'fix' | 'health' | string
  via: 'background' | 'session' | string
  /** the last row is the question: an answer is still to come (the live session, or a run) */
  waiting: boolean
}

export interface ThreadRow {
  at: string
  role: 'user' | 'assistant'
  text: string
  via: string
  job?: string
  code?: number
  kind?: string
  request?: string
}

export interface Thread {
  id: string
  rows: ThreadRow[]
}

export type AgentState = 'queued' | 'sent' | 'running' | 'waiting' | 'review' | 'blocked' | 'accepted' | 'rejected' | 'cancelled'

/** How a run ended (commands/tasks.md → The agent as an assignee, Outcomes). */
export type Outcome = 'review' | 'meeting' | 'followup' | 'blocked' | 'question'

export type AgentLimit = AgentBlock['limits'][number]

export interface AgentItem {
  slug: string
  title: string
  state: AgentState
  mode: 'session' | 'background'
  run?: number
  job?: string | null
  branch?: string
  created?: string
  updated?: string
  summary?: string | null
  questions?: string[]
  files?: { path: string; added: number | null; removed: number | null }[]
  error?: string | null
  until?: number | null
  reason?: string | null
  request?: string | null
  status?: string
  from_column?: string
  /** the queue's key: `{project folder's id}:{slug}` (never a folder) */
  key?: string
  /** the project's card id on this machine (local-projects.json), null when it is not registered */
  project?: string | null
  project_name?: string | null
  /** the machine it runs on (its label in machines: of user.yaml), absent for this machine */
  machine?: string
  /** `machine`: another machine gave it (that machine's worker runs it) */
  via?: string
  /** a glia's task or result (GET /api/ai/centre): the glia's name */
  glia?: string
  /** with glia: the machine it runs on, from its heartbeat */
  glia_machine?: string | null
  outcome?: Outcome
  followups?: { slug: string; title: string }[]
  meeting?: { item: 'update' | 'tension' | 'question'; note: string } | null
  started?: string | null
  finished?: string | null
}

/** A queue item as the command centre shows it (GET /api/ai/centre). */
export interface CentreItem extends AgentItem {
  key: string
  project: string | null
  project_name: string | null
  usd: number
  turns: number
  limits: AgentLimit[]
  log_tail: string[]
}

/** A live Claude Code session (the mod's heartbeat), per project: never a folder. */
export interface LiveSession {
  project: string | null
  root_key: string
  at: string
}

export interface Spend {
  spent_today: number
  budget_today: number | null
  /** `budget` while the day's budget is spent: nothing new starts in the background */
  held: 'budget' | null
}

export interface AgentQueue extends Partial<Spend> {
  project: boolean
  parallel: number
  items: AgentItem[]
  all?: boolean
  /** the project has a live Claude Code session now: `auto` gives a task to it */
  live_session?: boolean
}

export interface Centre extends Spend {
  items: CentreItem[]
  parallel: number
  sessions: LiveSession[]
}

/** POST /api/ai/give: where the task went. */
export interface GiveResult {
  /** board: a task on the flowie or a hive board, changed there by a short run (no project task, no queue item) */
  route: 'session' | 'background' | 'machine' | 'board'
  /** with route machine: the machine's label */
  machine?: string
  /** with route board: the run, its stream, the thread that keeps it and the task's level */
  job?: string
  stream?: string
  thread?: string | null
  level?: string
  slug: string
  project: string | null
  item: AgentItem | null
}

export interface AgentDiff {
  slug: string
  branch: string
  base?: string
  files: { path: string; added: number | null; removed: number | null }[]
  patch: string
  truncated: boolean
}

export type TriageAction = 'now' | 'snooze' | 'done' | 'board' | 'agent'

export interface TriageSuggestion {
  id: string
  action: TriageAction
  why: string
}

export interface Triage {
  at: string | null
  suggestions: TriageSuggestion[]
  running: string | null
}

/** POST /api/ai/request (the Claude panel's one request), /api/claude/ask, /api/ai/triage and /api/ai/health-draft:
 *  a job whose lines stream. */
export interface JobStart {
  job: string
  stream: string
  thread: string | null
}

export interface SessionAsk {
  thread: string
  request: string
  queued: boolean
}

export interface AssignResult {
  slug: string
  state: AgentState
  mode: 'session' | 'background'
  request?: string | null
}

/** POST /api/ai/give: a project task (its slug), or a new one (title and notes), to Claude, wherever Claude can take
 *  it now: `auto` is the live Claude Code session of that project when one is fresh, else the background queue. */
export interface GiveBody {
  project?: string
  slug?: string
  title?: string
  notes?: string
  object?: { kind: string; id: string; title: string; level?: string; project?: string }
  to?: 'auto' | 'session' | 'background' | 'machine'
  /** with to machine: the machine's label (POST /api/machines/{label}/give) */
  machine?: string
}


const enc = encodeURIComponent

export const AI = {
  threads: '/api/ai/threads',
  agent: '/api/ai/agent',
  triage: '/api/ai/triage',
  centre: '/api/ai/centre',
  sessions: '/api/ai/sessions',
}

/** `&project=` for an item of another project on this machine (its card id); nothing for the window's own. */
const inProject = (project?: string | null) => (project ? `&project=${enc(project)}` : '')

export const aiApi = {
  threads: (): Query<{ threads: ThreadSummary[] }> => query(AI.threads),
  thread: (id: string): Query<Thread> => query(`/api/ai/thread?id=${enc(id)}`),
  agent: (): Query<AgentQueue> => query(AI.agent),
  triage: (): Query<Triage> => query(AI.triage),
  centre: (): Query<Centre> => query(AI.centre),
  sessions: (): Query<LiveSession[]> => query(AI.sessions),
  diff: (slug: string, project?: string | null): Query<AgentDiff> => query(`/api/ai/agent/diff?slug=${enc(slug)}${inProject(project)}`),
  log: (slug: string, project?: string | null): Query<{ slug: string; job: string | null; running: boolean; lines: Record<string, unknown>[] }> =>
    query(`/api/ai/agent/log?slug=${enc(slug)}${inProject(project)}`),
}
