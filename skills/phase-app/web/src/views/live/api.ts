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
  /** an update: a guest's name when it is theirs; a consent: who answered */
  who?: string | null
  /** a decision that skips the next meeting of the series: its date is cancelled on a yes */
  series?: 'skip-next'
  answer?: 'yes' | 'no'
  /** the owner was named but is not in the roster: ask, never guess */
  ask_owner?: boolean
  /** asked of neuroflow ("make a task for me") */
  request?: boolean
  /** a request whose content was not said yet: its text is asked for */
  missing?: 'text' | null
  /** found by the final pass over the whole transcript, after the meeting */
  final?: boolean
  /** how many times a later line completed or corrected it */
  filled?: number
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

/** A voice heard in the recording and who it is: introduced, answered (a guess), addressed, set (a person said so),
 *  voice-profile (their own profile matched), or null (nobody named it yet). */
export interface Voice {
  label: string
  name: string | null
  handle: string | null
  how: 'introduced' | 'answered' | 'addressed' | 'set' | 'voice-profile' | null
  lines: number
  sample: string
}

export interface ExtractState {
  digest: { text: string; stop: string | null; tick: number }[]
  proposals: Proposal[]
  points: Point[]
  question: { addressed: boolean; text: string | null; lang: string | null; tick: number } | null
  participants: { label: string; name: string; handle: string | null; how: string }[]
  voices?: Voice[]
  /** voices heard often that nobody named: who is this? */
  ask?: { label: string; lines: number; sample: string }[]
  refused?: { label: string; name: string }[]
  /** the final pass ran: when, how many it added, the minutes it wrote, how many lines it read, what failed */
  final?: { at: string; proposals: number; minutes?: { stop: string; summary: string[] }[]; lines?: number | null; errors?: string[] } | null
  upto: number
  stop: string | null
  ticks: number
}

export interface LiveExtract {
  state: ExtractState
  busy: boolean
  error: string | null
  meeting: { level: string | null; file: string | null }
  /** the final pass runs now */
  finalizing?: boolean
  /** the extractor still follows the recording */
  recording?: boolean
  settings?: { speak: 'on' | 'off'; wake: 'name' | 'context'; final: 'on' | 'off'; follow: 'on' | 'off' }
}

/** Who is who, in the person's own word (POST /api/audio/people). */
export type PeopleChange =
  | { kind: 'voice'; label: string; name?: string | null; handle?: string | null }
  | { kind: 'not'; label: string; name: string }
  | { kind: 'skip'; label: string }
  | { kind: 'line'; chunk: number; start: number; speaker: string }

export interface SessionState {
  session: AudioSession
  chunks: number
  behind: number
  busy: boolean
  error: string | null
  stopping: boolean
  segments: Segment[]
  /** this machine records its own microphone (capture: machine): its level and the sound lost to a stalled device */
  capture?: { source: AudioSource; running: boolean; level?: number | null; lost?: number } | null
}

/** What a spoken command was read as (POST /api/audio/command): nothing of it is kept on the server. */
export type Intent = 'start_meeting' | 'start_notes' | 'next' | 'end' | 'undo' | 'question' | 'work' | 'confirm' | 'none'
export type CommandMode = 'wake' | 'command' | 'confirm' | 'context'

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
  /** this machine's setting: the name needed (name) or not (context) */
  wake?: 'name' | 'context'
}

export type PhraseKey = 'listening' | 'meeting' | 'notes' | 'ended' | 'consent' | 'who' | 'write' | 'written' | 'undone' | 'for_me' | 'again' | 'done'

const enc = encodeURIComponent

export const audioApi = {
  check: (): Query<AudioCheck> => query('/api/audio/check'),
  session: (id: string): Query<SessionState> => query(`/api/audio/session?id=${enc(id)}`),
  start: (body: { kind: AudioKind; title?: string; level?: string; meeting?: string }) => postJson<AudioSession>('/api/audio/session', body),
  live: (id: string): Query<LiveExtract> => query(`/api/audio/live?id=${enc(id)}`),
  proposal: (body: { session: string; id: string; action: 'accept' | 'dismiss'; text?: string; owner?: string | null; who?: string | null; due?: string | null }) =>
    postJson<{ proposal: string; event?: string | null; task?: unknown; task_error?: string; skipped?: { date: string } }>('/api/audio/proposal', body),
  /** This machine records its own microphone into the session (or stops): no sound lost in the browser (#313). */
  capture: (body: { session: string; source: 'mic'; on: boolean }) =>
    postJson<{ session: string; running?: boolean }>('/api/audio/capture', body),
  chunk: (body: { session: string; source: AudioSource; start: number; wav: string }) => postJson<{ chunk: { n: number } }>('/api/audio/chunk', body),
  /** Who is who: a voice named, a name refused, a voice not asked about again, a line given to another speaker. */
  people: (session: string, change: PeopleChange) => postJson<{ voices: Voice[] }>('/api/audio/people', { session, ...change }),
  /** The final pass again (or for the first time). */
  final: (session: string, force = false) => postJson<{ started: boolean }>('/api/audio/final', { session, force }),
  stop: (session: string) => postJson<{ session: string; stopping: boolean }>('/api/audio/stop', { session }),
  consent: (body: { session: string; how: 'tap' | 'voice' | 'recording-start'; answer: 'yes' | 'no'; who?: string }) =>
    postJson<{ consent: unknown }>('/api/audio/consent', body),
  command: (body: { wav?: string; text?: string; mode: CommandMode; asked?: string }) => postJson<CommandReading>('/api/audio/command', body),
  warm: (lang?: string | null) => postJson<{ warm: boolean }>('/api/audio/command', { warm: true, ...(lang ? { lang } : {}) }),
  say: (body: { key?: PhraseKey; text?: string; lang?: string | null }) => postJson<{ wav: string; voice: string; from: string }>('/api/audio/say', body),
  /** A question asked aloud: the warm answering session reads and answers (`say` is the plain spoken part). */
  answer: (body: { text: string; lang?: string | null; session?: string }) => postJson<{ answer: string; say: string; ms: number; thread: string | null }>('/api/audio/answer', body),
  newMeeting: (body: { level: string; title: string; date?: string }) => postJson<{ file: string; created: boolean; level: string }>('/api/meetings/new', body),
  openDate: (body: { level: string; series: string; date: string }) =>
    postJson<{ file: string; created: boolean; level: string }>('/api/meetings/occurrence', { action: 'open', ...body }),
}
