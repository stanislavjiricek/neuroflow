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

/** What a spoken command was read as (POST /api/audio/command): nothing of it is kept on the server. */
export type Intent = 'start_meeting' | 'start_notes' | 'next' | 'end' | 'undo' | 'question' | 'work' | 'confirm' | 'none'
export type CommandMode = 'wake' | 'command' | 'confirm'

export interface CommandReading {
  said: string
  heard: { text: string; lang: string; seconds: number } | null
  addressed: boolean
  intent: Intent
  meeting: { level: string; file: string } | null
  series: { level: string; series: string; date: string } | null
  new: { title: string; level: string; date: string } | null
  /** question and work: the request */
  text: string | null
  answer: 'yes' | 'no' | null
  /** the sentence live repeats the command with, in the speaker's language */
  say: string
  /** start_meeting, start_notes: the question to everyone here about the recording */
  consent: string
  lang: string | null
  ms: number
  error: string | null
}

export type PhraseKey = 'listening' | 'meeting' | 'notes' | 'ended' | 'consent' | 'who' | 'write' | 'written' | 'undone' | 'for_me' | 'again' | 'done'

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
  command: (body: { wav?: string; text?: string; mode: CommandMode; asked?: string }) => postJson<CommandReading>('/api/audio/command', body),
  warm: () => postJson<{ warm: boolean }>('/api/audio/command', { warm: true }),
  say: (body: { key?: PhraseKey; text?: string; lang?: string | null }) => postJson<{ wav: string; voice: string; from: string }>('/api/audio/say', body),
  /** A question asked aloud: the warm answering session reads and answers (`say` is the plain spoken part). */
  answer: (body: { text: string; lang?: string | null; session?: string }) => postJson<{ answer: string; say: string; ms: number; thread: string | null }>('/api/audio/answer', body),
  newMeeting: (body: { level: string; title: string; date?: string }) => postJson<{ file: string; created: boolean; level: string }>('/api/meetings/new', body),
  openDate: (body: { level: string; series: string; date: string }) =>
    postJson<{ file: string; created: boolean; level: string }>('/api/meetings/occurrence', { action: 'open', ...body }),
}
