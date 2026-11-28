// The Team area's shapes, key for key as skills/phase-app/scripts/app_area_team.py sends them (the mock sends
// the same, src/mock/team.ts). The views read these directly: the server already answers in the views' terms.

export interface ChatMessage {
  id: string
  at: string
  /** the file's owner: a line never names its author */
  by: string
  text: string
  mentions: string[]
  month: string
  reply_to?: string
}

/** GET /api/lounge?level= */
export interface Lounge {
  level: string
  name: string
  rooms: { room: string; last: string | null; months: number }[]
  people: string[]
  handle: string | null
}

/** GET /api/lounge/{room}?level=&months= */
export interface Room {
  level: string
  room: string
  messages: ChatMessage[]
  older: boolean
  handle: string | null
}

/** POST /api/lounge/{room} */
export interface PostResult {
  level: string
  room: string
  message: ChatMessage
  sync: 'local' | 'private' | 'live' | 'pending'
  needs_push: boolean
  committed: string | null
}

/** The `chat` event: new lines of one person's file (app_data.Watcher). */
export interface ChatEvent {
  type: 'chat'
  level: string
  room?: string | null
  by?: string
  lines?: Partial<ChatMessage>[]
  reset?: boolean
  changed?: string[]
  removed?: string[]
}

export interface FeedSource {
  name: string
  level: string | null
  kind: 'hive' | 'project'
}

export interface FeedEntry {
  sha: string
  at: string
  author: string
  subject: string
  kind: 'task' | 'health' | 'milestone' | 'commit'
  source: FeedSource
}

/** GET /api/team/feed?days=&level= */
export interface Feed {
  days: number
  /** the hive the feed covers (with its projects); null for every hive and project of the context */
  level?: string | null
  entries: FeedEntry[]
  sources: FeedSource[]
}

/** GET /api/team/pulse?days=&level= */
export interface Pulse {
  from: string
  to: string
  level?: string | null
  days: { date: string; count: number; level: 0 | 1 | 2 | 3 | 4 }[]
  total: number
}

export type HealthStatus = 'on-track' | 'at-risk' | 'blocked' | 'done'

export interface HealthUpdate {
  at: string
  by: string | null
  status: HealthStatus
  text: string
}

export interface Milestone {
  id: string
  name: string
  at: string
  by: string | null
  due: string | null
  state: 'planned' | 'reached'
  type: 'milestone' | 'paper'
  reached_at: string | null
}

export interface ProjectHealth {
  project: string
  latest: HealthUpdate | null
  updates: HealthUpdate[]
  milestones: Milestone[]
}

/** GET /api/team/health?level= */
export interface TeamHealth {
  level: string
  name: string
  projects: ProjectHealth[]
}

/** GET /api/team/review?days=&level= */
export interface Review {
  from: string
  to: string
  level?: string | null
  done: { title: string; slug: string; level: string; source: string }[]
  milestones: (Milestone & { project: string; source: string })[]
  health: (HealthUpdate & { project: string; source: string })[]
  meetings: { title: string; date: string; level: string; source: string }[]
  next: { what: string; date: string; kind: 'meeting' | 'deadline' | 'milestone'; source: string }[]
  due: { title: string; slug: string; level: string; source: string; due: string }[]
  activity: { commits: number; active_days: number }
}

export interface SavedView {
  level: string
  slug: string
  name: string
  path: string
  by: string | null
  at: string | null
}

/** GET /api/team/invite?level= */
export interface Invite {
  level: string
  name: string
  repo: string
  text: string
}

/** flowie/app/settings.json → notifications */
export type NotifyKind = 'assigned' | 'mention' | 'meeting' | 'glia' | 'conflict' | 'chat'

export interface NotifySettings {
  /** the person switched desktop notifications on (the browser's permission is separate) */
  enabled?: boolean
  kinds?: Partial<Record<NotifyKind, boolean>>
}
