// The person's glias (skills/phase-app/scripts/app_area_glias.py), key for key: always-on agents deployed on their
// machines, each with its own repository (instructions, schedule, inbox, results, heartbeat). The server fetches the
// viewer clones in the background every 30 s while a window is open; GET /api/glias only reads them. A task goes
// into the glia's inbox as one file, committed and pushed. Every route answers 403 on a shared screen.

import { query, type Query } from '../store/query'
import type { Outcome } from './ai'

/** What the heartbeat says the glia does (heartbeat.json `state`). */
export type GliaRunState = 'idle' | 'working' | 'paused' | 'stopped' | 'error'

/** A task waiting in the glia's inbox (inbox/{id}.md). */
export interface GliaTask {
  id: string
  title: string
  at: string | null
  from: string | null
  /** a project's card id, the glia works in that project on its machine */
  project: string | null
  reply_to: string | null
}

/** A result (done/{id}.md): its frontmatter and its sections, read as the agent's report is read. */
export interface GliaResult {
  id: string
  title: string
  outcome: Outcome
  started: string | null
  finished: string | null
  turns: number
  usd: number
  project: string | null
  /** `glia/{id}`: the branch the work sits on, in the project on the glia's machine (never pushed) */
  branch: string | null
  reply_to: string | null
  summary: string
  questions: string[]
  followups: { title: string }[]
  meeting: { item: 'update' | 'tension' | 'question'; note: string } | null
  reason: string | null
  /** a later task answers it (its reply_to is this id) */
  replied: boolean
  /** a question or a blocked task nobody answered yet, or another result of the last seven days */
  needs_you: boolean
}

export interface Glia {
  name: string
  /** org/repo, never a folder */
  repo: string
  description: string | null
  /** the viewer clone exists on this machine */
  cloned: boolean
  /** when the server last fetched it, null before the first fetch */
  fetched: string | null
  /** why the last fetch, clone or push failed */
  error: string | null
  refreshing: boolean
  /** its heartbeat is under three minutes old */
  alive: boolean
  /** the label of the machine it runs on, from its heartbeat */
  machine: string | null
  state: GliaRunState | null
  /** what it works on now */
  task: { id: string; title: string; started: string | null } | null
  /** the time of its last heartbeat */
  last_seen: string | null
  warning: string | null
  version: string | null
  /** tasks in its inbox */
  inbox: number
  queued: GliaTask[]
  /** results that need the person */
  needs_you: number
  /** the last twenty results, newest first */
  done: GliaResult[]
  /** every result that needs the person, newest first */
  waiting: GliaResult[]
}

export interface GliaIgnored {
  name: string
  repo: string
  why: string
}

export interface Glias {
  glias: Glia[]
  /** entries of `glias:` the app cannot use, each with why */
  ignored: GliaIgnored[]
  /** seconds between fetches while a window is open */
  every: number
  /** seconds a heartbeat counts as alive */
  alive_within: number
  offline: boolean
}

/** POST /api/glias/{name}/send and /reply. */
export interface GliaSendBody {
  title: string
  body?: string
  project?: string
  object?: { kind: string; id: string; title: string; level?: string; project?: string }
  reply_to?: string
}

export interface GliaSent {
  name: string
  id: string
  /** false: committed on this machine, it leaves with the next fetch (offline, or the repository unreachable) */
  pushed: boolean
  why?: string
  task: { id: string; title: string; at: string | null; project: string | null; reply_to: string | null }
}

export const GLIAS = '/api/glias'

export const gliasApi = {
  list: (): Query<Glias> => query(GLIAS),
}
