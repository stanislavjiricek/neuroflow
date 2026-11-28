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
  kind: 'ask' | 'fix' | 'health' | string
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

export type AgentState = 'queued' | 'sent' | 'running' | 'waiting' | 'review' | 'accepted' | 'rejected' | 'cancelled'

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
}

export interface AgentQueue {
  project: boolean
  parallel: number
  items: AgentItem[]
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

/** POST /api/claude/ask, /api/ai/triage and /api/ai/health-draft: a job whose lines stream. */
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
  to?: 'auto' | 'session' | 'background'
}

export interface GiveResult {
  route: 'session' | 'background' | 'machine'
  slug: string
  /** the project's card id, never a path */
  project: string
  item?: Partial<AgentItem> & { machine?: string }
}

const enc = encodeURIComponent

export const AI = {
  threads: '/api/ai/threads',
  agent: '/api/ai/agent',
  triage: '/api/ai/triage',
}

export const aiApi = {
  threads: (): Query<{ threads: ThreadSummary[] }> => query(AI.threads),
  thread: (id: string): Query<Thread> => query(`/api/ai/thread?id=${enc(id)}`),
  agent: (): Query<AgentQueue> => query(AI.agent),
  triage: (): Query<Triage> => query(AI.triage),
  diff: (slug: string): Query<AgentDiff> => query(`/api/ai/agent/diff?slug=${enc(slug)}`),
  log: (slug: string): Query<{ slug: string; job: string | null; running: boolean; lines: Record<string, unknown>[] }> =>
    query(`/api/ai/agent/log?slug=${enc(slug)}`),
}
