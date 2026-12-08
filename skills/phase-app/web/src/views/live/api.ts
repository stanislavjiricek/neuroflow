// neuroflow live's API (skills/phase-app/scripts/app_area_audio.py): the check, a session, its chunks, the stop and
// each person's consent. The audio never leaves this machine: the server keeps it in ~/.neuroflow/app/audio/.

import { postJson } from '../../api/client'
import { query, type Query } from '../../store/query'

export type AudioSource = 'mic' | 'device'
export type AudioKind = 'notes' | 'lecture' | 'meeting'

export interface CheckItem {
  what: string
  how: string
  mb?: number
}

export interface AudioCheck {
  ready: boolean
  engine: string | null
  missing: CheckItem[]
  optional: CheckItem[]
  advice: string
  sherpa_onnx: string | null
  machine: { system: string; python: string; python_arch: string; arm_host: boolean; emulated: boolean }
  capture: { mic: boolean; device: boolean; note: string }
}

export interface AudioSession {
  id: string
  kind: AudioKind
  level: string | null
  meeting: string | null
  title: string | null
  created: string
  closed: string | null
  sources: AudioSource[]
  consent: { who: string; how: string; answer: 'yes' | 'no'; at: string; recorded_by: string }[]
  engine: string | null
}

export interface Segment {
  chunk: number
  source: AudioSource
  start: number
  end: number
  text: string
  lang: string
  speaker: string | null
}

export type ProposalKind = 'task' | 'decision' | 'outcome' | 'tension' | 'update' | 'next' | 'consent'

/** One thing the extractor proposes (skills/phase-meeting/scripts/meeting_live.py); nothing is written until a yes. */
export interface Proposal {
  id: string
  kind: ProposalKind
  text: string
  owner: string | null
  due: string | null
  of: string | null
  outcome?: 'decision' | 'tasks' | 'info' | 'open'
  who?: string | null
  answer?: 'yes' | 'no'
  /** the owner was named but is not in the roster: ask, never guess */
  ask_owner?: boolean
  confidence: number
  evidence: number[]
  status: 'pending' | 'accepted' | 'dismissed'
  event?: string | null
  at?: string
}

export interface Point {
  id: string
  text: string
  action: 'idea' | 'task' | 'wiki' | 'read' | 'timeline' | 'tension'
}

export interface ExtractState {
  digest: { text: string; stop: string | null; tick: number }[]
  proposals: Proposal[]
  points: Point[]
  question: { addressed: boolean; text: string | null; lang: string | null; tick: number } | null
  participants: { label: string; name: string; handle: string | null; how: string }[]
  upto: number
  stop: string | null
  ticks: number
}

export interface LiveExtract {
  state: ExtractState
  busy: boolean
  error: string | null
  meeting: { level: string | null; file: string | null }
}

export interface SessionState {
  session: AudioSession
  chunks: number
  behind: number
  busy: boolean
  error: string | null
  stopping: boolean
  segments: Segment[]
}

const enc = encodeURIComponent

export const audioApi = {
  check: (): Query<AudioCheck> => query('/api/audio/check'),
  session: (id: string): Query<SessionState> => query(`/api/audio/session?id=${enc(id)}`),
  start: (body: { kind: AudioKind; title?: string; level?: string; meeting?: string }) => postJson<AudioSession>('/api/audio/session', body),
  live: (id: string): Query<LiveExtract> => query(`/api/audio/live?id=${enc(id)}`),
  proposal: (body: { session: string; id: string; action: 'accept' | 'dismiss'; text?: string; owner?: string | null; due?: string | null }) =>
    postJson<{ proposal: string; event?: string | null; task?: unknown; task_error?: string }>('/api/audio/proposal', body),
  chunk: (body: { session: string; source: AudioSource; start: number; wav: string }) => postJson<{ chunk: { n: number } }>('/api/audio/chunk', body),
  stop: (session: string) => postJson<{ session: string; stopping: boolean }>('/api/audio/stop', { session }),
  consent: (body: { session: string; how: 'tap' | 'voice' | 'recording-start'; answer: 'yes' | 'no'; who?: string }) =>
    postJson<{ consent: unknown }>('/api/audio/consent', body),
}
