// The meetings area's reads and writes: one query per route of app_area_meetings.py, live events
// written optimistically, tasks from a meeting item, and the close. A push never starts here: what
// waits for a shared repository goes to the push dialog, whose button is the person's yes
// (EGRESS-CONFIRM). Live events under the live-sync consent leave on their own (the server's rule).

import { signal } from '@preact/signals'
import { postJson } from '../../api/client'
import { rec, stopRecording } from '../live/recorder'
import { boardUrl } from '../../store/data'
import { optimistic } from '../../store/optimistic'
import { invalidate, query, type Query } from '../../store/query'
import { requestPush } from '../../store/tasks'
import { toast } from '../../store/toasts'
import type {
  CloseResult, LiveKind, LiveResult, LiveState, MeetingDetail, MeetingsAll, OccurrenceAction, OccurrenceResult, Presence,
  SeriesFields, SeriesResult, TaskFromItem, TaskResult, TensionOutcomeKind, TensionResult,
} from './types'

const enc = encodeURIComponent

export const meetingsApi = {
  all: (): Query<MeetingsAll> => query('/api/meetings/all'),
  detail: (level: string, file: string): Query<MeetingDetail> => query(`/api/meetings/detail?level=${enc(level)}&file=${enc(file)}`),
  live: (level: string, file: string): Query<LiveState> => query(`/api/meetings/live?level=${enc(level)}&file=${enc(file)}`),
  presence: (): Query<Presence> => query('/api/presence'),
}

/** The URL of a meeting's page, and of its projector. */
export function meetingPath(level: string, file: string, projector = false): string {
  return `/meetings/${projector ? 'projector' : 'view'}?level=${enc(level)}&file=${enc(file)}`
}

/** Whether this window follows the presenter (opt-in, per window). */
export const following = signal(false)
/** Each meeting's own position in this window: level|file → stop id. */
export const ownStop = signal<Record<string, string | null>>({})

export function setOwnStop(level: string, file: string, stop: string | null): void {
  ownStop.value = { ...ownStop.value, [`${level}|${file}`]: stop }
}

const LIST: Record<string, keyof Pick<LiveState, 'notes' | 'actions' | 'decisions'>> = {
  note: 'notes', action: 'actions', decision: 'decisions',
}

/**
 * One live event: shown at once, written to the person's own file; Undo is not offered (append-only). A tension is
 * a line of the level's meetings/tensions.md for this meeting (the one list, #286); an action with an owner comes
 * back with its task, made at once in the hive inbox (#285).
 */
export function sendLive(level: string, file: string, kind: Exclude<LiveKind, 'task'>, extra: { text?: string; item?: string; on?: boolean; of?: string; outcome?: TensionOutcomeKind } = {}): Promise<LiveResult | null> {
  const q = meetingsApi.live(level, file)
  return optimistic<LiveResult>({
    failure: kind === 'goto' ? 'Could not share your position' : kind === 'undo' ? 'Could not take the line back' : kind === 'outcome' ? 'Could not settle the tension' : `Could not add the ${kind}`,
    apply: () => {
      const before = q.data.value
      if (!before) return () => undefined
      const me = before.me ?? 'you'
      const at = new Date().toISOString()
      const next: LiveState = { ...before }
      const list = LIST[kind]
      if (kind === 'outcome' && extra.of && extra.outcome) {
        next.settled = { ...before.settled, [extra.of]: { id: `pending-${Date.now()}`, by: me, at, outcome: extra.outcome, ...(extra.text ? { text: extra.text } : {}) } }
      }
      if (kind === 'undo' && extra.of) {
        const gone = (l: { id: string }) => l.id !== extra.of
        next.notes = before.notes.filter(gone)
        next.actions = before.actions.filter(gone)
        next.decisions = before.decisions.filter(gone)
        next.settled = Object.fromEntries(Object.entries(before.settled ?? {}).filter(([, v]) => v.id !== extra.of))
      }
      if (list && extra.text) next[list] = [...before[list], { id: `pending-${Date.now()}`, by: me, at, text: extra.text, task: null, ...(extra.of ? { of: extra.of } : {}) }]
      if (kind === 'join') next.here = [...new Set([...before.here, me])].sort()
      if (kind === 'leave') next.here = before.here.filter(h => h !== me)
      if (kind === 'present') next.presenter = extra.on === false ? (before.presenter === me ? null : before.presenter) : me
      if (kind === 'goto' && extra.item && before.presenter === me) next.position = { item: extra.item, at }
      if (kind === 'start') next.state = 'running'
      q.set(next)
      return () => q.set(before)
    },
    request: () => postJson<LiveResult>('/api/meetings/live', { level, file, kind, ...extra }),
    done: result => {
      q.invalidate()
      if (kind === 'tension') meetingsApi.detail(level, file).invalidate()
      if (result?.task) {
        query(boardUrl(result.task.task_level)).invalidate()
        query('/api/sync').invalidate()
      }
      if (result?.task_error) toast(`The action is noted, but no task: ${result.task_error}`, { kind: 'error' })
      if (kind === 'undo') {
        const archived = result?.archived ?? []
        toast(archived.length ? `Taken back: ${archived.join(', ')} moved to the archive` : 'Taken back')
        for (const ref of archived) query(boardUrl(ref.startsWith('hive:') ? level : ref.split(':')[0]!)).invalidate()
        if (archived.length) query('/api/sync').invalidate()
      }
    },
  })
}

/** A tension at a level: for this meeting, parked (`draft`), or a parked one brought back or one parked. */
export async function tensionWrite(body: { level: string; file?: string; text?: string; draft?: boolean; action?: 'add' | 'park' | 'bring'; id?: string }, quiet = false): Promise<TensionResult | null> {
  try {
    const result = await postJson<TensionResult>('/api/meetings/tension', body)
    invalidate('/api/meetings')
    query('/api/sync').invalidate()
    if (!quiet) {
      const what = body.action === 'park' ? 'Parked' : body.action === 'bring' ? 'Brought to this meeting' : body.draft ? 'Parked a new tension' : 'Added the tension'
      if (result.sync === 'pending') toast(`${what}: it waits for a push you confirm`, { action: { label: 'Push now', run: () => requestPush(body.level) } })
      else toast(what)
    }
    return result
  } catch (error) {
    toast(`Could not change the tension: ${error instanceof Error ? error.message : String(error)}`, { kind: 'error' })
    return null
  }
}

let gotoTimer: ReturnType<typeof setTimeout> | null = null

/** The presenter's position, sent once the person stops stepping (each event is a commit). */
export function shareStop(level: string, file: string, item: string, wait = 500): void {
  if (gotoTimer) clearTimeout(gotoTimer)
  gotoTimer = setTimeout(() => {
    gotoTimer = null
    void sendLive(level, file, 'goto', { item })
  }, wait)
}

/** A task from a meeting item, through tasks.py; a hive task waits for the one push at the end. */
export async function taskFromItem(body: TaskFromItem): Promise<TaskResult | null> {
  try {
    const result = await postJson<TaskResult>('/api/meetings/task', body)
    query(boardUrl(result.task_level)).invalidate()
    meetingsApi.live(body.level, body.file).invalidate()
    query('/api/sync').invalidate()
    toast(`Added “${body.title}” to ${result.task_level === 'flowie' ? 'your flowie' : result.task_level}${result.sync === 'pending' ? ': it waits for the push when the meeting closes' : ''}`)
    return result
  } catch (error) {
    toast(`Could not add “${body.title}”: ${error instanceof Error ? error.message : String(error)}`, { kind: 'error' })
    return null
  }
}

export interface CloseChoice {
  write: boolean
  done?: string[]
  back?: string[]
  decisions?: boolean
  /** each tension's outcome (#286): its decision's words, or the tasks made from it, or information only; `open`
   * carries it on to the next meeting */
  tensions?: { id: string; outcome: TensionOutcomeKind; text?: string }[]
  /** the project card the tasks name when this folder has none (#312) */
  project?: string
}

/** The close: a dry run first, then the write; every level left waiting for a push opens the push dialog. */
export async function closeMeeting(level: string, file: string, choice: CloseChoice): Promise<CloseResult> {
  // closing a meeting this window records ends the recording first: its last words are sent, nothing after (#310)
  if (choice.write && rec.meeting.value === `${level}|${file}` && rec.state.value === 'recording') await stopRecording()
  const result = await postJson<CloseResult>('/api/meetings/close', { level, file, ...choice })
  if (result.written) {
    meetingsApi.detail(level, file).invalidate()
    meetingsApi.live(level, file).invalidate()
    meetingsApi.all().invalidate()
    query('/api/sync').invalidate()
    for (const l of new Set([level, ...result.push, ...result.moves.map(m => m.level).filter((x): x is string => !!x)])) query(boardUrl(l)).invalidate()
    for (const l of result.push) requestPush(l)
  }
  return result
}

// ── recurring series ──────────────────────────────────────────────────────────────────────────
/** After a series write: the meetings reread, and a hive change that waits offers its push (the person's yes). */
function saved(level: string, sync: string, what: string): void {
  invalidate('/api/meetings')
  query('/api/sync').invalidate()
  if (sync === 'pending') toast(`${what}: it waits for a push you confirm`, { action: { label: 'Push now', run: () => requestPush(level) } })
  else toast(what)
}

export interface DateChange {
  level: string
  series: string
  date: string
  action: OccurrenceAction
  reason?: string
  location?: string
  time?: string
}

const DONE: Record<OccurrenceAction, string> = { open: 'Opened', cancel: 'Cancelled', restore: 'Back on', set: 'Changed' }

/** One date of a series: open (writes its meeting file once), cancel, restore, or another room or time. */
export async function changeDate(body: DateChange, title: string): Promise<OccurrenceResult | null> {
  try {
    const result = await postJson<OccurrenceResult>('/api/meetings/occurrence', body)
    if (result.written.length) saved(body.level, result.sync, `${DONE[body.action]}: ${title}, ${body.date}`)
    return result
  } catch (error) {
    toast(`Could not change ${title} on ${body.date}: ${error instanceof Error ? error.message : String(error)}`, { kind: 'error' })
    return null
  }
}

/** A series added, or one changed: only what the form names changes in meetings/config.json. */
export async function saveSeries(body: SeriesFields): Promise<SeriesResult | null> {
  try {
    const result = await postJson<SeriesResult>('/api/meetings/series', body)
    saved(body.level, result.sync, `${result.created ? 'Added the series' : 'Saved the series'} “${result.series.name}”`)
    return result
  } catch (error) {
    toast(`Could not save the series: ${error instanceof Error ? error.message : String(error)}`, { kind: 'error' })
    return null
  }
}
