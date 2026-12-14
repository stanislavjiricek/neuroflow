// One meeting: its agenda as stops on the agenda ring (Updates, Tensions, the open action items), the
// file's notes and decisions, and, for a hive meeting, the live panel: who is in it, the merged
// events of everyone, the shorthands of /meeting --live (a:, d:, t:, next), presenting and
// follow-me. Any item becomes a task (tasks.py); Close runs meeting_close.py, dry run first.
// Tensions are one list, the level's meetings/tensions.md, each for one meeting (#286, #287): a tension
// shows what it came to under it (#288). Every task of a hive meeting goes to the hive inbox, its owner
// picked from the roster (#289); an action with an owner is a task at once (#285).

import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { describeError } from '../../api/client'
import { levelName } from '../../api/normalize'
import { Glyph } from '../../design/Glyph'
import { AgendaRing, PeopleRing, Spiking } from '../../design/rings'
import { when } from '../../lib/dates'
import { href, navigate, route } from '../../router'
import { Dialog } from '../../shell/Dialog'
import { register } from '../../shell/keys'
import { Kbd, Link } from '../../shell/Link'
import { dialogOpen } from '../../shell/ui'
import { api } from '../../store/data'
import { requestPush } from '../../store/tasks'
import { toast } from '../../store/toasts'
import { Loading, PageHead, Section } from '../parts'
import { askAttr } from '../ai/ask-object'
import { closeMeeting, following, meetingPath, meetingsApi, ownStop, sendLive, setOwnStop, shareStop, taskFromItem, tensionWrite, type CloseChoice } from './data'
import { VoiceMeeting } from './Voice'
import { audioApi } from '../live/api'
import { voiceProfiles } from '../live/settings'
import { Profile } from '../live/VoiceSettings'
import { StateMark, consentText, useNow } from './Meetings'
import { agendaItems, countdownText, followedStop, normalizeAction, parseAction, parseShorthand, secondsUntil, step, whenText } from './model'
import { completeMention, mentionAt } from '../team/team-model'
import type { CloseResult, CloseTension, LiveLine, LiveState, MeetingDetail, MeetingState, Person, Round, Stop, TaskInfo, TensionOutcomeKind } from './types'
import { DateDialog, dateFor, dateOfDetail, seriesDialog } from './Series'

// ── what the view has open ────────────────────────────────────────────────────────────────────
export interface TaskDraft {
  item?: string
  title: string
  task_level: string
  owner: string
  due: string
  meeting_item: '' | 'update' | 'tension'
  meeting_note: string
  /** the tension the tasks come out of (a tension can end in several tasks) */
  from?: string
  /** how many tasks this dialog has added so far */
  made?: number
}
export const taskDraft = signal<TaskDraft | null>(null)
export const closing = signal(false)
/** True while this area's own dialogs hold the keys. */
export const meetingDialog = () => dialogOpen.value || taskDraft.value !== null || closing.value || seriesDialog()

function stateOf(detail: MeetingDetail, now: Date): MeetingState {
  if (detail.closed) return 'closed'
  if (detail.cancelled) return 'cancelled'
  const s = secondsUntil(detail.start, now)
  if (s === null) return 'undated'
  if (s > 0) return 'upcoming'
  return -s < detail.minutes * 60 ? 'now' : 'not-closed'
}

/** The levels a task from this meeting can go to: this window's, never the flowie on a shared screen. */
export function taskLevels(): string[] {
  const ctx = api.context().data.value
  const out: string[] = []
  if (ctx?.project) out.push('project')
  if (ctx?.flowie && !ctx.screen) out.push('flowie')
  for (const h of ctx?.hives ?? []) out.push(`hive:${h.key}`)
  return out
}

/** A task draft from a stop or a live line, its level the item's own when it names one; a hive meeting's always
 * its hive (#289). */
export function draftFrom(detail: MeetingDetail, source: { id?: string; kind?: string; text: string }): TaskDraft {
  const levels = taskLevels()
  const parsed = source.kind === 'action' || !source.kind ? parseAction(normalizeAction(source.text)) : null
  const text = parsed?.title ?? source.text.replace(/\s[—-]\s*@[\w.-]+.*$/, '').replace(/^\[[a-z]+:[a-z0-9-]+\]\s*/, '')
  const wanted = parsed?.level
  const level = detail.level_kind === 'hive' ? detail.level
    : wanted === 'hive' ? levels.find(l => l.startsWith('hive:'))
      : wanted && levels.includes(wanted) ? wanted : detail.level
  return {
    item: source.id, title: text.trim(), task_level: detail.level_kind === 'hive' || (level && levels.includes(level)) ? level! : levels[0] ?? detail.level,
    // a task out of a tension is one of its outcomes, not another tension: nothing to report unless chosen, and the
    // tension it came from as its note
    owner: parsed?.owner ?? '', due: parsed?.due ?? '', meeting_item: '',
    meeting_note: source.kind === 'tension' ? `from the tension: ${text.trim()}`.slice(0, 300) : '',
    ...(source.kind === 'tension' ? { from: text.trim() } : {}),
  }
}

// ── pieces ────────────────────────────────────────────────────────────────────────────────────
const KIND_WORD = { update: 'update', tension: 'tension', action: 'action item' } as const

/** One task a meeting made, as its board has it now: title, board, owner and column. */
function TaskLine({ ref_, info, hiveName, onUndo }: { ref_: string; info?: TaskInfo; hiveName: string; onUndo?: () => void }) {
  if (info?.missing) return <li class="ap-outcome is-task"><Glyph name="warn" /> <span class="ap-mono">{ref_}</span> <span class="ap-error">no such task (renamed or removed?)</span></li>
  const kind = info?.level ?? ref_.split(':')[0]
  const level = kind === 'hive' ? hiveName : kind === 'flowie' ? 'your flowie' : kind
  return (
    <li class="ap-outcome is-task">
      <span class="ap-outcome__kind">task</span>
      <span class="ap-outcome__text">{info?.title ?? ref_}</span>
      <span class="ap-quiet">{level}{info?.column ? ` · ${info.column}` : ''}{info?.owner ? ` · @${info.owner}` : ''}</span>
      {onUndo && info?.column !== 'archive' && <button type="button" class="ap-btn is-quiet is-small" onClick={onUndo} title="Made by mistake: the task goes to the archive">Take back</button>}
    </li>
  )
}

const OUTCOME_WORD: Record<TensionOutcomeKind, string> = { decision: 'decision', tasks: 'tasks', info: 'information only', open: 'stays open' }

/** Settle a tension while the team talks it through (#297): decision, information only, or stays open; tasks come
 * from Make tasks. What is settled shows under it, and --close only confirms it. */
function Settle({ stop, detail, live }: { stop: Stop; detail: MeetingDetail; live: LiveState }) {
  const [deciding, setDeciding] = useState(false)
  const [words, setWords] = useState('')
  const got = live.settled?.[stop.id]
  const send = (outcome: TensionOutcomeKind, text?: string) =>
    void sendLive(detail.level, detail.file, 'outcome', { of: stop.id, outcome, ...(text ? { text } : {}) }).then(() => {
      setDeciding(false)
      setWords('')
    })
  return (
    <div class="ap-settle">
      {got && (
        <p class={`ap-settle__now is-${got.outcome}`}>
          <Glyph name="visited" /> <span class="ap-outcome__kind">settled</span>
          <span class="ap-outcome__text">{OUTCOME_WORD[got.outcome]}{got.text ? `: ${got.text}` : ''}</span>
          <span class="ap-quiet">@{got.by}</span>
          {got.by === live.me && !got.id.startsWith('pending-') && (
            <button type="button" class="ap-btn is-quiet is-small" onClick={() => void sendLive(detail.level, detail.file, 'undo', { of: got.id })}>Take back</button>
          )}
        </p>
      )}
      {deciding
        ? (
          <form class="ap-settle__decide" onSubmit={e => { e.preventDefault(); if (words.trim()) send('decision', words.trim()) }}>
            <label class="ap-field"><span class="ap-sr">The decision on “{stop.text}”</span>
              <input type="text" maxLength={500} value={words} autoFocus placeholder="what the group decided, in one line"
                onInput={e => setWords((e.currentTarget as HTMLInputElement).value)}
                onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setDeciding(false) } }} />
            </label>
            <button type="submit" class="ap-btn is-small" disabled={!words.trim()}>Settle</button>
            <button type="button" class="ap-btn is-quiet is-small" onClick={() => setDeciding(false)}>Cancel</button>
          </form>
        )
        : (
          <span class="ap-settle__choices" role="group" aria-label={`Settle “${stop.text}”`}>
            <button type="button" class="ap-btn is-quiet is-small" aria-pressed={got?.outcome === 'decision'} onClick={() => setDeciding(true)}>Decision…</button>
            <button type="button" class="ap-btn is-quiet is-small" aria-pressed={got?.outcome === 'info'} onClick={() => send('info')}>Information only</button>
            <button type="button" class="ap-btn is-quiet is-small" aria-pressed={got?.outcome === 'open'} onClick={() => send('open')}>Stays open</button>
            {(live.outcomes?.[stop.id]?.tasks.length ?? 0) > 0 && (
              <button type="button" class="ap-btn is-quiet is-small" aria-pressed={got?.outcome === 'tasks'} onClick={() => send('tasks')}>Settled by its tasks</button>
            )}
          </span>
        )}
    </div>
  )
}

/** What a tension came to, listed under it (#288): the tasks made from it, the decisions and actions said about it. */
function Outcomes({ stop, live, hiveName, detail }: { stop: Stop; live: LiveState | undefined; hiveName: string; detail?: MeetingDetail }) {
  const got = live?.outcomes?.[stop.id]
  const tasks = got?.tasks ?? live?.made?.[stop.id] ?? []
  const decisions = got?.decisions ?? []
  const actions = (got?.actions ?? []).filter(a => !a.task)
  if (!tasks.length && !decisions.length && !actions.length) return null
  return (
    <ul class="ap-outcomes" aria-label={`What “${stop.text}” came to`}>
      {decisions.map(d => <li key={d.id} class="ap-outcome is-decision"><span class="ap-outcome__kind">decision</span> <span class="ap-outcome__text">{d.text}</span> <span class="ap-quiet">@{d.by}</span></li>)}
      {tasks.map(ref => {
        const mine = live?.made_by?.[ref]
        const undo = detail && !detail.closed && mine && mine.by === live?.me ? () => void sendLive(detail.level, detail.file, 'undo', { of: mine.event }) : undefined
        return <TaskLine key={ref} ref_={ref} info={live?.task_info?.[ref]} hiveName={hiveName} onUndo={undo} />
      })}
      {actions.map(a => <li key={a.id} class="ap-outcome is-action"><span class="ap-outcome__kind">action</span> <span class="ap-outcome__text">{a.text}</span> <span class="ap-quiet">no task yet</span></li>)}
    </ul>
  )
}

function StopRow({ stop, level, current, onPick, onTask, canTask, live, onPark, hiveName = 'hive', detail }: {
  stop: Stop; level: string; current: boolean; onPick: () => void; onTask: () => void; canTask: boolean
  live?: LiveState; onPark?: () => void; hiveName?: string; detail?: MeetingDetail
}) {
  const made = stop.kind === 'tension' && ((live?.outcomes?.[stop.id]?.tasks.length ?? 0) > 0)
  return (
    <li class={`ap-stop is-${stop.kind}${current ? ' is-now' : ''}`} data-stop={stop.id}
      data-ask={askAttr({ kind: 'stop', id: stop.id, title: stop.kind === 'action' ? stop.title ?? stop.text : stop.text, level })}>
      <button type="button" class="ap-stop__pick" aria-current={current ? 'step' : undefined} onClick={onPick}>
        <Glyph name={current ? 'current' : 'not-started'} />
        <span class="ap-stop__kind">{KIND_WORD[stop.kind]}</span>
        <span class="ap-stop__text">{stop.kind === 'action' ? stop.title ?? stop.text : stop.text}</span>
      </button>
      <span class="ap-stop__meta">
        {stop.ref && <span class="ap-mono ap-stop__ref">{stop.ref}</span>}
        {stop.ref && (stop.column ? <span class="ap-chip">in {stop.column}</span> : <span class="ap-chip is-tension"><Glyph name="warn" /> {stop.note ?? 'not found'}</span>)}
        {stop.owner && <span class="ap-stop__owner">@{stop.owner}</span>}
        {stop.entry && stop.by && <span class="ap-stop__owner">raised by @{stop.by}</span>}
        {stop.due && <span class="ap-mono">due {stop.due}</span>}
        {stop.private && <span class="ap-chip is-private">only you</span>}
        {stop.problem && <span class="ap-error">{stop.problem}</span>}
        {canTask && (!stop.ref || stop.kind === 'tension') && <button type="button" class="ap-btn is-quiet is-small" onClick={onTask}>{stop.kind === 'tension' ? (made ? 'Another task' : 'Make tasks') : 'Make a task'}</button>}
        {onPark && <button type="button" class="ap-btn is-quiet is-small" onClick={onPark} title="Not at this meeting: it waits, parked, until someone brings it to one">Park</button>}
      </span>
      {stop.kind === 'tension' && <Outcomes stop={stop} live={live} hiveName={hiveName} detail={detail} />}
      {stop.kind === 'tension' && detail && live?.available && !detail.closed && !detail.screen && <Settle stop={stop} detail={detail} live={live} />}
    </li>
  )
}

function Timer({ detail, live, now }: { detail: MeetingDetail; live: LiveState | undefined; now: Date }) {
  const state = stateOf(detail, now)
  if (state === 'upcoming') {
    const s = secondsUntil(detail.start, now)!
    return <span class="ap-mtimer" role="timer" aria-live="off"><Glyph name={s <= 600 ? 'warn' : 'soon'} /> starts {countdownText(s)}</span>
  }
  const since = live?.started ? new Date(live.started) : null
  if (state === 'now' || live?.state === 'running') {
    const from = since ?? new Date(now.getTime() - (-(secondsUntil(detail.start, now) ?? 0)) * 1000)
    const passed = Math.max(0, Math.floor((now.getTime() - from.getTime()) / 60000))
    return <span class="ap-mtimer is-now" role="timer" aria-live="off"><Glyph name="current" /> {passed} min in · {Math.max(0, detail.minutes - passed)} min left</span>
  }
  return null
}

/** Whether a live line belongs under a tension of the agenda (#288): then it is listed there, not here. */
function underTension(line: LiveLine, tensions: Set<string>): boolean {
  return !!line.of && tensions.has(line.of)
}

function LiveStream({ live, onTask, tensions, onUndo }: { live: LiveState; onTask: (line: LiveLine, kind: 'action' | 'tension') => void; tensions: Set<string>; onUndo: (line: LiveLine) => void }) {
  const lines = [
    ...live.notes.map(l => ({ ...l, kind: 'note' as const })),
    ...live.actions.filter(l => !underTension(l, tensions)).map(l => ({ ...l, kind: 'action' as const })),
    ...live.decisions.filter(l => !underTension(l, tensions)).map(l => ({ ...l, kind: 'decision' as const })),
    ...live.tensions.map(l => ({ ...l, kind: 'tension' as const })),
  ].sort((a, b) => a.at.localeCompare(b.at))
  if (!lines.length) return <p class="ap-quiet">Nothing said yet. Type a line: a note, or a: an action item, d: a decision, t: a tension. What you say at a tension is listed under it.</p>
  return (
    <ol class="ap-livestream" aria-label="Everyone’s lines">
      {lines.map(l => (
        <li key={l.id} class={`is-${l.kind}${l.id.startsWith('pending-') ? ' is-pending' : ''}`}>
          <span class="ap-livestream__at ap-mono">{when(l.at)}</span>
          <span class="ap-livestream__kind">{l.kind === 'action' ? 'action' : l.kind}</span>
          <span class="ap-livestream__text">{l.text}</span>
          <span class="ap-livestream__by">@{l.by}</span>
          <span class="ap-livestream__acts">
            {l.kind === 'action' && (l.task
              ? <span class="ap-chip"><Glyph name="visited" /> task {l.task}</span>
              : !l.id.startsWith('pending-') && <button type="button" class="ap-btn is-quiet is-small" onClick={() => onTask(l, 'action')}>Make a task</button>)}
            {l.kind === 'tension' && <>
              {(l.tasks ?? []).map(ref => <span key={ref} class="ap-chip"><Glyph name="visited" /> task {ref}</span>)}
              {!l.id.startsWith('pending-') && <button type="button" class="ap-btn is-quiet is-small" onClick={() => onTask(l, 'tension')}>{l.tasks?.length ? 'Another task' : 'Make tasks'}</button>}
            </>}
            {l.kind !== 'tension' && l.by === live.me && !l.id.startsWith('pending-') && (
              <button type="button" class="ap-btn is-quiet is-small" onClick={() => onUndo(l)}
                title={l.kind === 'action' && l.task ? 'Said by mistake: the line goes, and its task goes to the archive' : 'Said by mistake: the line goes'}>Take back</button>
            )}
          </span>
        </li>
      ))}
    </ol>
  )
}

/** `@` in a live line offers the roster (members.md); Tab or Enter takes the first, as in the lounge. */
function useMention(people: Person[]) {
  const [caret, setCaret] = useState(0)
  const [pick, setPick] = useState(0)
  const options = (text: string) => {
    const partial = mentionAt(text, caret)
    if (!partial) return { partial: null, list: [] as Person[] }
    const q = partial.query.toLowerCase()
    const list = people.filter(p => p.handle.toLowerCase().startsWith(q) || p.name.toLowerCase().split(/\s+/).some(w => w.startsWith(q))).slice(0, 6)
    return { partial, list }
  }
  return { caret, setCaret, pick, setPick, options }
}

function LivePanel({ detail, live, stops, current, onStep }: {
  detail: MeetingDetail; live: LiveState; stops: Stop[]; current: string | null; onStep: (by: 1 | -1) => void
}) {
  const [text, setText] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const mention = useMention(detail.people ?? [])
  const { partial, list: offered } = mention.options(text)
  const me = live.me
  const joined = !!me && live.here.includes(me)
  const presenting = !!me && live.presenter === me
  const at = stops.find(s => s.id === current)
  const complete = (handle: string) => {
    if (!partial) return
    const next = completeMention(text, partial.start, mention.caret, handle)
    const el = field.current
    if (el) {
      el.value = next.text
      el.focus()
      el.setSelectionRange(next.caret, next.caret)
    }
    setText(next.text)
    mention.setCaret(next.caret)
  }
  const submit = (e: Event) => {
    e.preventDefault()
    const parsed = parseShorthand(text)
    if (!parsed) return
    setText('')
    if (!('text' in parsed)) return onStep(parsed.kind === 'next' ? 1 : -1)
    const said = parsed.kind === 'action' ? normalizeAction(parsed.text) : parsed.text
    // a decision or an action said while a tension is the current item is that tension's (#288)
    const of = (parsed.kind === 'action' || parsed.kind === 'decision') && at?.kind === 'tension' ? at.id : undefined
    void sendLive(detail.level, detail.file, parsed.kind, { text: said, ...(of ? { of } : {}) }).then(r => {
      if (!r) return
      if (r.sync === 'pending') toast('Saved here: live sync is off, so it waits for a push you confirm', { action: { label: 'Push now', run: () => requestPush(detail.level) } })
      if (parsed.kind === 'action' && r.event && !r.task && !r.task_error) {
        // no owner named: the action is a task as soon as someone owns it (#285), so the form asks who
        taskDraft.value = { ...draftFrom(detail, { id: r.event.id, kind: 'action', text: said }), ...(of && at ? { meeting_note: `from the tension: ${at.text}`.slice(0, 300) } : {}) }
      }
    })
  }
  const people = [...new Set([...live.here, ...live.events.map(e => e.by)])].sort()
  return (
    <Section label="Live" class="ap-live" aside={<span class={`ap-mstate is-${live.state}`}><Glyph name={live.state === 'running' ? 'current' : live.state === 'ended' ? 'visited' : 'not-started'} /> {live.state === 'running' ? 'running' : live.state === 'ended' ? 'ended' : 'not started'}</span>}>
      <p class="ap-quiet ap-live__consent">{consentText(live.consent)}</p>
      <div class="ap-live__people">
        <PeopleRing people={people.map(h => ({ handle: h, present: live.here.includes(h) }))} size={84} label="Who is in the meeting" />
        <div>
          <p class="ap-live__here">{live.here.length ? <>In the meeting now: {live.here.map(h => <span key={h} class="ap-live__who">@{h}{h === live.presenter ? ' (presenting)' : ''}</span>)}</> : 'Nobody has joined yet.'}</p>
          <div class="ap-live__buttons">
            {!joined
              ? <button type="button" class="ap-btn is-small" onClick={() => void sendLive(detail.level, detail.file, 'join')}>Join</button>
              : <button type="button" class="ap-btn is-quiet is-small" onClick={() => void sendLive(detail.level, detail.file, 'leave')}>Leave</button>}
            {live.state === 'idle' && joined && <button type="button" class="ap-btn is-quiet is-small" onClick={() => void sendLive(detail.level, detail.file, 'start')}>Start the meeting</button>}
            <button type="button" class="ap-btn is-quiet is-small" aria-pressed={presenting}
              onClick={() => {
                void sendLive(detail.level, detail.file, 'present', { on: !presenting })
                if (!presenting && current) shareStop(detail.level, detail.file, current, 0)
              }}>{presenting ? 'Stop presenting' : 'Present'}</button>
            {live.presenter && live.presenter !== me && (
              <button type="button" class="ap-btn is-quiet is-small" aria-pressed={following.value} onClick={() => (following.value = !following.value)}>
                {following.value ? `Following @${live.presenter}` : `Follow @${live.presenter}`} <Kbd keys="f" />
              </button>
            )}
          </div>
        </div>
      </div>
      <form class="ap-live__form" onSubmit={submit}>
        <label class="ap-field ap-live__field">
          <span class="ap-label">Say it <Kbd keys="i" /> · a: action · d: decision · t: tension · next</span>
          <input id="ap-live-input" ref={field} type="text" value={text} maxLength={1000} autoComplete="off"
            placeholder={`a: Book the room @${me ?? 'handle'} due:${new Date().getFullYear()}-12-05`}
            onInput={e => {
              const el = e.currentTarget as HTMLInputElement
              setText(el.value)
              mention.setCaret(el.selectionStart ?? el.value.length)
              mention.setPick(0)
            }}
            onKeyUp={e => mention.setCaret((e.currentTarget as HTMLInputElement).selectionStart ?? 0)}
            onClick={e => mention.setCaret((e.currentTarget as HTMLInputElement).selectionStart ?? 0)}
            onKeyDown={e => {
              if (offered.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                e.preventDefault()
                mention.setPick(p => (p + (e.key === 'ArrowDown' ? 1 : offered.length - 1)) % offered.length)
                return
              }
              // Tab takes the first person offered; Enter too, unless the handle is typed out already: then it sends
              const typed = !!partial && offered.some(p => p.handle.toLowerCase() === partial.query.toLowerCase())
              if (offered.length && (e.key === 'Tab' || (e.key === 'Enter' && !typed))) {
                e.preventDefault()
                complete(offered[Math.min(mention.pick, offered.length - 1)]!.handle)
                return
              }
              if (e.key === 'Escape') (e.currentTarget as HTMLInputElement).blur()
            }} />
        </label>
        <button type="submit" class="ap-btn is-small" disabled={!text.trim()}>Add <Kbd keys="enter" /></button>
      </form>
      {offered.length > 0 && (
        <ul class="ap-composer__people ap-live__people-offer" aria-label="Owner">
          {offered.map((p, i) => (
            <li key={p.handle}>
              <button type="button" class={`ap-chip is-button${i === mention.pick ? ' is-on' : ''}`} onMouseDown={e => e.preventDefault()} onClick={() => complete(p.handle)}>
                @{p.handle}{p.name !== p.handle ? ` · ${p.name}` : ''}
              </button>
            </li>
          ))}
        </ul>
      )}
      <LiveStream live={live} tensions={new Set(stops.filter(s => s.kind === 'tension').map(s => s.id))}
        onUndo={line => void sendLive(detail.level, detail.file, 'undo', { of: line.id })}
        onTask={(line, kind) => (taskDraft.value = { ...draftFrom(detail, { id: line.id, kind, text: line.text }) })} />
      {stops.length > 0 && <p class="ap-quiet">{presenting ? 'You present: your position is shared as you move.' : live.presenter ? `@${live.presenter} presents.` : 'Nobody presents.'}</p>}
    </Section>
  )
}

// ── the agenda by rounds (#297) ───────────────────────────────────────────────────────────────
/** Room view: the agenda in large type for the room, remembered on this machine. */
export const roomView = signal(typeof localStorage !== 'undefined' && localStorage.getItem('nf.meeting.room') === '1')
export function setRoomView(on: boolean): void {
  roomView.value = on
  try { localStorage.setItem('nf.meeting.room', on ? '1' : '0') } catch { /* a private window keeps it for now */ }
}

/** Each round of the agenda with the stops under it, in order; the open action items last. A tension of tensions.md
 * (no line) belongs to the first Tensions round. Without rounds: Updates, Tensions and Action items. */
export function roundsOf(rounds: Round[], stops: Stop[]): { id: string; title: string; minutes: number | null; kind: Round['kind'] | 'action'; stops: Stop[]; blocks: Round['blocks']; people?: Round['people'] }[] {
  const items = stops.filter(s => s.kind !== 'action')
  const actions = stops.filter(s => s.kind === 'action')
  const out: ReturnType<typeof roundsOf> = []
  const sorted = [...rounds].sort((a, b) => a.line - b.line)
  if (!sorted.length) {
    for (const kind of ['update', 'tension'] as const) {
      const list = items.filter(s => s.kind === kind)
      if (list.length) out.push({ id: kind, title: kind === 'update' ? 'Updates' : 'Tensions', minutes: null, kind, stops: list, blocks: [] })
    }
  } else {
    const tensionRound = sorted.find(r => r.kind === 'tension')
    sorted.forEach((r, i) => {
      const end = sorted[i + 1]?.line ?? Infinity
      const mine = items.filter(s => (s.line === 0 ? r === tensionRound : r.line > 0 && s.line > r.line && s.line < end))
      out.push({ id: r.id, title: `${i + 1}. ${r.heading}`, minutes: r.minutes, kind: r.kind, stops: mine, blocks: r.kind === 'round' && !mine.length ? r.blocks : [], people: r.people })
    })
    const placed = new Set(out.flatMap(r => r.stops.map(s => s.id)))
    const left = items.filter(s => !placed.has(s.id))
    if (left.length) out.push({ id: 'more', title: 'More on the agenda', minutes: null, kind: 'round', stops: left, blocks: [] })
  }
  if (actions.length) out.push({ id: 'actions', title: 'Action items', minutes: null, kind: 'action', stops: actions, blocks: [] })
  return out
}

/** Whose an update or a tension is (#311): an update's person block (`**@ana**`) or its `— @ana`; a tension's author. */
export function personOf(stop: Stop, people: Round['people'] = []): { key: string; name: string } | null {
  if (stop.kind === 'update') {
    const block = people.find(p => p.blocks.some(b => b.line === stop.line))
    if (block) return { key: (block.handle ?? block.name).toLowerCase(), name: block.name }
  }
  const handle = stop.kind === 'tension' ? stop.by ?? stop.owner : stop.owner
  return handle ? { key: handle.toLowerCase(), name: handle } : null
}

/** A round's updates or tensions grouped by person, in the order they first come; one with no person last. */
export function byPerson(stops: Stop[], people: Round['people'] = [], names: Map<string, string> = new Map()): { key: string; name: string; stops: Stop[] }[] {
  const out: { key: string; name: string; stops: Stop[] }[] = []
  for (const s of stops) {
    const who = personOf(s, people)
    const key = who?.key ?? ''
    let group = out.find(g => g.key === key)
    if (!group) {
      group = { key, name: who ? names.get(key) ?? who.name : 'Nobody named', stops: [] }
      out.push(group)
    }
    group.stops.push(s)
  }
  return [...out.filter(g => g.key), ...out.filter(g => !g.key)]
}

/** Whose updates and tensions are shown (#311): everyone's, only mine, or one person's. */
export const personFilter = signal<string>('all')

function PersonFilter({ detail, me }: { detail: MeetingDetail; me: string | null }) {
  const people = detail.people ?? []
  if (!people.length) return null
  return (
    <label class="ap-rounds__filter">Show{' '}
      <select value={personFilter.value} onChange={e => (personFilter.value = (e.target as HTMLSelectElement).value)}
        aria-label="Whose updates and tensions are shown">
        <option value="all">everyone</option>
        {me && <option value="me">me (@{me})</option>}
        {people.map(p => <option key={p.handle} value={p.handle.toLowerCase()}>{p.name}</option>)}
      </select>
    </label>
  )
}

// ── the task form ─────────────────────────────────────────────────────────────────────────────
/** The owner select's last option: a handle that is not on the roster, typed. */
const OTHER = '…other'

function TaskForm({ detail }: { detail: MeetingDetail }) {
  const draft = taskDraft.value
  const ctx = api.context().data.value
  const [busy, setBusy] = useState(false)
  const [other, setOther] = useState(false)
  useEffect(() => setOther(false), [draft?.item, draft?.from])
  const close = () => (taskDraft.value = null)
  const set = (patch: Partial<TaskDraft>) => (taskDraft.value = { ...draft!, ...patch })
  // a hive meeting's tasks all go to its inbox (#289); the owner is one of the roster, or someone typed
  const hive = detail.level_kind === 'hive'
  const people = detail.people ?? []
  const me = ctx?.handle ?? null
  const owner = (draft?.owner ?? '').replace(/^@/, '')
  const typing = other || (!!owner && !people.some(p => p.handle.toLowerCase() === owner.toLowerCase()))
  const submit = async (e: Event, another = false) => {
    e.preventDefault()
    if (!draft || !draft.title.trim()) return
    setBusy(true)
    const done = await taskFromItem({
      level: detail.level, file: detail.file, task_level: draft.task_level, title: draft.title.trim(),
      ...(draft.item ? { item: draft.item } : {}), ...(draft.owner ? { owner: draft.owner.replace(/^@/, '') } : {}),
      ...(draft.due ? { due: draft.due } : {}), ...(draft.meeting_item ? { meeting_item: draft.meeting_item } : {}),
      ...(draft.meeting_note.trim() ? { meeting_note: draft.meeting_note.trim() } : {}),
    })
    setBusy(false)
    if (!done) return
    if (!another) return close()
    // the next outcome: same board, item and note; a fresh title, owner and due
    taskDraft.value = { ...draft, title: '', owner: '', due: '', made: (draft.made ?? 0) + 1 }
    requestAnimationFrame(() => document.getElementById('ap-mtask-title')?.focus())
  }
  return (
    <Dialog open={draft !== null} onClose={close} label="A task from this meeting" class="ap-mtask" focus="#ap-mtask-title">
      {draft && (
        <form class="ap-mtask__body" onSubmit={e => void submit(e)}>
          <h2 class="ap-h2">{draft.from ? 'Tasks from a tension' : 'A task from this meeting'}</h2>
          {draft.from && <p class="ap-quiet">“{draft.from}” — what the group decided to do about it, one task each{draft.made ? ` · ${draft.made} added` : ''}.</p>}
          <label class="ap-field"><span class="ap-label">Title</span>
            <input id="ap-mtask-title" type="text" required maxLength={200} value={draft.title} onInput={e => set({ title: (e.currentTarget as HTMLInputElement).value })} />
          </label>
          <div class="ap-mtask__row">
            {hive
              ? <p class="ap-field ap-mtask__board"><span class="ap-label">Board</span><span>Hive inbox · {detail.level_name}</span></p>
              : (
                <label class="ap-field"><span class="ap-label">Board</span>
                  <select value={draft.task_level} onChange={e => set({ task_level: (e.currentTarget as HTMLSelectElement).value })}>
                    {taskLevels().map(l => <option key={l} value={l}>{levelName(l, ctx?.hives)}</option>)}
                  </select>
                </label>
              )}
            {people.length > 0 && !typing
              ? (
                <label class="ap-field"><span class="ap-label">Owner</span>
                  <select id="ap-mtask-owner" value={owner} onChange={e => {
                    const v = (e.currentTarget as HTMLSelectElement).value
                    if (v === OTHER) {
                      setOther(true)
                      set({ owner: '' })
                      requestAnimationFrame(() => document.getElementById('ap-mtask-owner')?.focus())
                    } else set({ owner: v })
                  }}>
                    <option value="">nobody yet</option>
                    {people.map(p => <option key={p.handle} value={p.handle}>{p.name !== p.handle ? `${p.name} (@${p.handle})` : `@${p.handle}`}{p.handle === me ? ' · you' : ''}</option>)}
                    <option value={OTHER}>someone else…</option>
                  </select>
                </label>
              )
              : (
                <label class="ap-field"><span class="ap-label">Owner</span>
                  <input id="ap-mtask-owner" type="text" value={draft.owner} placeholder="handle" onInput={e => set({ owner: (e.currentTarget as HTMLInputElement).value })} />
                </label>
              )}
            <label class="ap-field"><span class="ap-label">Due</span>
              <input type="date" value={draft.due} onInput={e => set({ due: (e.currentTarget as HTMLInputElement).value })} />
            </label>
          </div>
          <div class="ap-mtask__row">
            <label class="ap-field"><span class="ap-label">At the next meeting</span>
              <select value={draft.meeting_item} onChange={e => set({ meeting_item: (e.currentTarget as HTMLSelectElement).value as TaskDraft['meeting_item'] })}>
                <option value="">nothing to report</option>
                <option value="update">an update to report</option>
                <option value="tension">a tension to discuss</option>
              </select>
            </label>
            <label class="ap-field ap-mtask__note"><span class="ap-label">Meeting note</span>
              <input type="text" maxLength={300} value={draft.meeting_note} placeholder="one line for the agenda" onInput={e => set({ meeting_note: (e.currentTarget as HTMLInputElement).value })} />
            </label>
          </div>
          {hive
            ? <p class="ap-quiet">Every task of a team meeting goes to the hive inbox: its owner sees it there and moves it on. It is committed here and pushed once, when the meeting closes, after you confirm the files.</p>
            : draft.task_level.startsWith('hive:') && <p class="ap-quiet">A team task is committed here and waits: the push happens once, when the meeting closes, after you confirm the files.</p>}
          <div class="ap-push__foot">
            <button type="button" class="ap-btn is-quiet" onClick={close}>Not now <Kbd keys="escape" /></button>
            {draft.from && <button type="button" class="ap-btn" disabled={busy || !draft.title.trim()} onClick={e => void submit(e, true)}>Add, then another</button>}
            <button type="submit" class="ap-btn is-strong" disabled={busy || !draft.title.trim()}>{busy ? 'Adding…' : draft.made ? 'Add the last one' : 'Add the task'}</button>
          </div>
        </form>
      )}
    </Dialog>
  )
}

// ── tensions: parked ones, and a new one ─────────────────────────────────────────────────────
/** The level's parked tensions, each brought to this meeting with one click, and a form for a new tension: for this
 * meeting, or parked until someone brings it to one (meetings/tensions.md, #286, #287). */
function TensionsHere({ detail }: { detail: MeetingDetail }) {
  const [text, setText] = useState('')
  const [park, setPark] = useState(false)
  const [busy, setBusy] = useState(false)
  const add = async (e: Event) => {
    e.preventDefault()
    const said = text.trim()
    if (!said || busy) return
    setBusy(true)
    const done = await tensionWrite({ level: detail.level, text: said, ...(park ? { draft: true } : { file: detail.file }) })
    setBusy(false)
    if (done) setText('')
  }
  return (
    <Section label="Tensions to bring" class="ap-mtensions">
      {detail.parked.length > 0
        ? (
          <ul class="ap-meeting__lines" aria-label="Parked tensions">
            {detail.parked.map(t => (
              <li key={t.id}>
                <span>{t.text}</span>
                {t.by && <span class="ap-quiet"> · @{t.by}</span>}
                {t.date && <span class="ap-quiet ap-mono"> · {t.date}</span>}
                {' '}<button type="button" class="ap-btn is-quiet is-small" onClick={() => void tensionWrite({ level: detail.level, action: 'bring', id: t.id, file: detail.file })}>Bring here</button>
              </li>
            ))}
          </ul>
        )
        : <p class="ap-quiet">No parked tensions at this level.</p>}
      <form class="ap-mtensions__add" onSubmit={e => void add(e)}>
        <label class="ap-field"><span class="ap-label">A new tension</span>
          <input id="ap-mtension-text" type="text" maxLength={300} value={text} placeholder="what is in the way, in one line" autoComplete="off"
            onInput={e => setText((e.currentTarget as HTMLInputElement).value)} />
        </label>
        <label class="ap-check">
          <input type="checkbox" checked={park} onChange={e => setPark((e.currentTarget as HTMLInputElement).checked)} />
          <span>Park it: not for this meeting yet</span>
        </label>
        <button type="submit" class="ap-btn is-small" disabled={busy || !text.trim()}>{park ? 'Park it' : 'Add to this meeting'}</button>
      </form>
    </Section>
  )
}

// ── the close ─────────────────────────────────────────────────────────────────────────────────
function CloseDialog({ detail }: { detail: MeetingDetail }) {
  return (
    <Dialog open={closing.value} onClose={() => (closing.value = false)} label="Close the meeting" class="ap-mclose" focus=".ap-mclose__later">
      {closing.value && <CloseBody detail={detail} />}
    </Dialog>
  )
}

/** What a close offers first for a tension: a decision said about it live, else its tasks, else nothing picked. */
export function firstOutcome(t: Pick<CloseTension, 'tasks' | 'decisions' | 'settled'>): { kind: TensionOutcomeKind | ''; text: string } {
  // what the team settled live (#297) comes first: the close only confirms it
  const got = t.settled
  if (got && !(got.outcome === 'tasks' && !t.tasks.length)) return { kind: got.outcome, text: got.text ?? (got.outcome === 'decision' ? t.decisions.join('; ') : '') }
  if (t.decisions.length) return { kind: 'decision', text: t.decisions.join('; ') }
  if (t.tasks.length) return { kind: 'tasks', text: '' }
  return { kind: '', text: '' }
}

function CloseTensionRow({ tension, info, hiveName, value, onChange }: {
  tension: CloseTension; info: Record<string, TaskInfo>; hiveName: string
  value: { kind: TensionOutcomeKind | ''; text: string }; onChange: (v: { kind: TensionOutcomeKind | ''; text: string }) => void
}) {
  const id = `ap-mclose-t-${tension.id.replace(/[^\w-]/g, '-')}`
  return (
    <li class="ap-mclose__tension">
      <span class="ap-mclose__ttext">{tension.text}{tension.by ? <span class="ap-quiet"> · @{tension.by}</span> : null}{tension.settled ? <span class="ap-chip">settled live</span> : null}</span>
      <label class="ap-field ap-mclose__pick"><span class="ap-sr">What “{tension.text}” came to: </span>
        <select id={id} value={value.kind} onChange={e => onChange({ ...value, kind: (e.currentTarget as HTMLSelectElement).value as TensionOutcomeKind | '' })}>
          <option value="" disabled>pick an outcome…</option>
          <option value="decision">a decision</option>
          <option value="tasks" disabled={!tension.tasks.length}>{tension.tasks.length ? `tasks (${tension.tasks.length})` : 'tasks (none made)'}</option>
          <option value="info">information only</option>
          <option value="open">stays open: the next meeting</option>
        </select>
      </label>
      {value.kind === 'decision' && (
        <label class="ap-field ap-mclose__decision"><span class="ap-label">The decision</span>
          <input type="text" maxLength={500} value={value.text} placeholder="what the group decided, in one line"
            onInput={e => onChange({ ...value, text: (e.currentTarget as HTMLInputElement).value })} />
        </label>
      )}
      {tension.tasks.length > 0 && (
        <ul class="ap-outcomes">{tension.tasks.map(ref => <TaskLine key={ref} ref_={ref} info={info[ref]} hiveName={hiveName} />)}</ul>
      )}
    </li>
  )
}

/** At the close of a meeting this machine recorded: the person's own voice profile in that team, offered when it is
 *  off — its consent text first, written only on their own press (Settings → Voice has the same switch). */
function OwnVoiceOffer({ level }: { level: string }) {
  const pq = voiceProfiles()
  useEffect(() => { void pq.load() }, [])
  const hive = pq.data.value?.hives.find(h => h.level === level)
  if (!hive || hive.on) return null
  return (
    <>
      <h3 class="ap-label">Your voice in this team's meetings</h3>
      <dl class="ap-prefs">
        <Profile hive={hive} />
      </dl>
    </>
  )
}

function CloseBody({ detail }: { detail: MeetingDetail }) {
  const [plan, setPlan] = useState<CloseResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [choice, setChoice] = useState<Record<string, 'stay' | 'done' | 'back'>>({})
  const [log, setLog] = useState(detail.level_kind === 'project')
  // each tension's outcome (#286): picked before the close, never guessed
  const [outcome, setOutcome] = useState<Record<string, { kind: TensionOutcomeKind | ''; text: string }>>({})
  // the project the tasks name when this folder has no card (#312): picked here, the plan read again with it
  const [project, setProject] = useState('')
  const withProject = project.trim() ? { project: project.trim() } : {}
  useEffect(() => {
    closeMeeting(detail.level, detail.file, { write: false }).then(result => {
      setPlan(result)
      setOutcome(Object.fromEntries(result.tensions.map(t => [t.id, firstOutcome(t)])))
    }, e => setError(describeError(e)))
  }, [])
  const tensions = plan?.tensions ?? []
  const unanswered = tensions.filter(t => {
    const o = outcome[t.id]
    return !o?.kind || (o.kind === 'decision' && !o.text.trim())
  })
  const write = async () => {
    if (!plan || unanswered.length) return
    setBusy(true)
    const refs = (want: string) => Object.entries(choice).filter(([, v]) => v === want).map(([k]) => k)
    const body: CloseChoice = {
      write: true, ...withProject, done: refs('done'), back: refs('back'), decisions: log && plan.can_log_decisions,
      tensions: tensions.map(t => {
        const o = outcome[t.id]!
        return { id: t.id, outcome: o.kind as TensionOutcomeKind, ...(o.kind === 'decision' ? { text: o.text.trim() } : {}) }
      }),
    }
    try {
      const result = await closeMeeting(detail.level, detail.file, body)
      if (!result.written) {
        setPlan(result)
        setError('Something changed since the dry run: read the plan again.')
        setBusy(false)
        return
      }
      closing.value = false
      const made = result.plan.created.length
      toast(`Closed “${detail.title}”: ${made} ${made === 1 ? 'task' : 'tasks'} written${result.logged ? `, ${result.logged} decisions logged` : ''}${result.push.length ? '; confirm the push' : ''}`)
    } catch (e) {
      setError(describeError(e))
      setBusy(false)
    }
  }
  /** A proposal still waiting, answered at the close: written as in the Voice panel, then the plan is read again. */
  const answerWaiting = async (session: string, id: string, action: 'accept' | 'dismiss') => {
    setBusy(true)
    try {
      await audioApi.proposal({ session, id, action })
      setPlan(await closeMeeting(detail.level, detail.file, { write: false, ...withProject }))
    } catch (e) {
      setError(describeError(e))
    } finally {
      setBusy(false)
    }
  }
  const items = plan?.plan.items ?? []
  const needsProject = items.some(i => i.action === 'error' && /project/i.test(i.message ?? ''))
  const cards = (api.home().data.value?.projects ?? []).map(p => p.card).filter(Boolean)
  const reread = async () => {
    setBusy(true)
    try {
      setPlan(await closeMeeting(detail.level, detail.file, { write: false, ...withProject }))
      setError(null)
    } catch (e) {
      setError(describeError(e))
    } finally {
      setBusy(false)
    }
  }
  const reported = (plan?.plan.reported ?? []).filter(r => r.column)
  const merge = plan?.merge
  return (
    <div class="ap-mclose__body">
      <h2 class="ap-h2">Close “{detail.title}”?</h2>
      <p class="ap-push__lead">meeting_close.py writes the open action items as tasks and stamps the meeting closed. Nothing is pushed here: what a shared repository would receive is listed afterwards, for your yes.</p>
      {!plan && !error && <div class="ap-loading"><Spiking label="Reading the plan" /> Reading the plan (dry run)…</div>}
      {merge && (merge.notes + merge.decisions + merge.actions + merge.tensions > 0) && (
        <p>From the live meeting into the file: {merge.notes} notes, {merge.decisions} decisions, {merge.actions} action items, {merge.tensions} tensions.</p>
      )}
      {plan && (
        <>
          {tensions.length > 0 && (
            <>
              <h3 class="ap-label">Tensions: what did each come to?</h3>
              <ul class="ap-mclose__tensions">
                {tensions.map(t => (
                  <CloseTensionRow key={t.id} tension={t} info={plan.task_info} hiveName={detail.level_name}
                    value={outcome[t.id] ?? { kind: '', text: '' }} onChange={v => setOutcome({ ...outcome, [t.id]: v })} />
                ))}
              </ul>
            </>
          )}
          {(plan.waiting ?? []).length > 0 && (
            <>
              <h3 class="ap-label">Still waiting for a yes</h3>
              <p class="ap-quiet">What the recording proposed and nobody answered yet{plan.waiting!.some(w => w.final) ? ', with what the final pass found after the meeting' : ''}. Write or drop each here (edit one in the Voice panel), or close without them.</p>
              <ul class="ap-mclose__waiting">
                {plan.waiting!.map(w => (
                  <li key={w.id}>
                    <span class="ap-chip">{w.kind}{w.final ? ' · after the meeting' : ''}</span> {w.text || '(no words yet)'}{w.owner ? <span class="ap-mono"> @{w.owner}</span> : null}
                    {' '}<button type="button" class="ap-btn is-small" disabled={busy || !w.text} onClick={() => void answerWaiting(w.session, w.id, 'accept')}>Write it</button>
                    {' '}<button type="button" class="ap-btn is-quiet is-small" disabled={busy} onClick={() => void answerWaiting(w.session, w.id, 'dismiss')}>Not this</button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {plan.finalizing && <p class="ap-quiet"><Spiking label="Reading the whole meeting" /> The final pass is still reading the whole meeting: what it finds shows up above in a minute.</p>}
          {plan.recorded && <OwnVoiceOffer level={detail.level} />}
          <h3 class="ap-label">Action items</h3>
          {items.length ? (
            <ul class="ap-mclose__items">
              {items.map(i => (
                <li key={i.line} class={`is-${i.action}`}>
                  <Glyph name={i.action === 'error' ? 'warn' : i.action === 'exists' ? 'visited' : 'next'} />
                  <span class="ap-mclose__what">{i.action === 'create' ? 'new task' : i.action === 'exists' ? 'already a task' : 'needs you'}</span>
                  <span>{i.title || i.text}</span>
                  {i.action !== 'error' ? <span class="ap-mono">{i.level}/{i.column}{i.owner ? ` @${i.owner}` : ''}</span> : <span class="ap-error">{i.message}</span>}
                </li>
              ))}
            </ul>
          ) : <p class="ap-quiet">No open action items.</p>}
          {reported.length > 0 && (
            <>
              <h3 class="ap-label">Reported tasks: done?</h3>
              <ul class="ap-mclose__reported">
                {reported.map(r => {
                  const ref = `${r.level}:${r.slug}`
                  return (
                    <li key={ref}>
                      <span class="ap-mono">{ref}</span>
                      <span>{r.text}</span>
                      <label class="ap-field ap-mclose__pick"><span class="ap-sr">{r.text}: </span>
                        <select value={choice[ref] ?? 'stay'} onChange={e => setChoice({ ...choice, [ref]: (e.currentTarget as HTMLSelectElement).value as 'stay' | 'done' | 'back' })}>
                          <option value="stay">stays in {r.column}</option>
                          <option value="done">done</option>
                          <option value="back">back to active</option>
                        </select>
                      </label>
                    </li>
                  )
                })}
              </ul>
            </>
          )}
          {plan.decisions.length > 0 && (
            <>
              <h3 class="ap-label">Decisions</h3>
              <ul class="ap-mclose__decisions">{plan.decisions.map(d => <li key={d}>{d}</li>)}</ul>
              {plan.can_log_decisions
                ? (
                  <label class="ap-check">
                    <input type="checkbox" checked={log} onChange={e => setLog((e.currentTarget as HTMLInputElement).checked)} />
                    <span>{detail.level_kind === 'project' ? 'Write them to this project’s reasoning/general.jsonl' : 'They concern this project: write them to its reasoning/general.jsonl'}</span>
                  </label>
                )
                : <p class="ap-quiet">No project here: the decisions stay in the meeting file.</p>}
            </>
          )}
          {plan.plan.warnings.map(w => <p key={w} class="ap-quiet"><Glyph name="warn" /> {w}</p>)}
          {needsProject && (
            <form class="ap-mclose__project" onSubmit={e => { e.preventDefault(); void reread() }}>
              <label>The project these tasks are for{' '}
                <input type="text" list="ap-mclose-cards" value={project} maxLength={80} placeholder="a project card id"
                  onInput={e => setProject((e.target as HTMLInputElement).value)} />
              </label>
              <datalist id="ap-mclose-cards">{cards.map(c => <option key={c} value={c} />)}</datalist>{' '}
              <button type="submit" class="ap-btn is-small" disabled={busy || !project.trim()}>Use it</button>
            </form>
          )}
          {plan.plan.errors > 0 && <p class="ap-error" role="alert">{plan.plan.errors} {plan.plan.errors === 1 ? 'item needs' : 'items need'} you{needsProject ? ': name its project above, or' : ':'} fix the meeting note and close again.</p>}
          {unanswered.length > 0 && <p class="ap-quiet"><Glyph name="warn" /> {unanswered.length === 1 ? 'One tension needs' : `${unanswered.length} tensions need`} an outcome before the close{unanswered.some(t => outcome[t.id]?.kind === 'decision') ? ' (a decision needs its words)' : ''}.</p>}
        </>
      )}
      {error && <p class="ap-error" role="alert">{error}</p>}
      <div class="ap-push__foot">
        <button type="button" class="ap-btn is-quiet ap-mclose__later" onClick={() => (closing.value = false)}>Not now <Kbd keys="escape" /></button>
        <button type="button" class="ap-btn is-strong" disabled={!plan || busy || plan.plan.errors > 0 || unanswered.length > 0} onClick={() => void write()}>{busy ? 'Closing…' : 'Close the meeting'}</button>
      </div>
    </div>
  )
}

// ── the view ──────────────────────────────────────────────────────────────────────────────────
export function useMeeting() {
  const params = route.value.query
  const level = params.get('level') ?? ''
  const file = params.get('file') ?? ''
  const q = meetingsApi.detail(level, file)
  const lq = meetingsApi.live(level, file)
  useEffect(() => {
    void q.load()
  }, [q.url])
  const detail = q.data.value
  useEffect(() => {
    if (detail?.can_live) void lq.load()
  }, [lq.url, detail?.can_live])
  const live = detail?.can_live ? lq.data.value : undefined
  return { level, file, q, detail, live }
}

/** The stops shown, the current one (own or followed) and a step that shares it while presenting. */
export function useStops(detail: MeetingDetail | undefined, live: LiveState | undefined, curtain: boolean) {
  return useSteps(detail, live, (detail?.stops ?? []).filter(s => !(curtain && s.private)))
}

/** The same over any list with ids (the projector walks its slides): own position, follow-me, sharing. */
export function useSteps<T extends { id: string }>(detail: MeetingDetail | undefined, live: LiveState | undefined, stops: T[]) {
  const key = detail ? `${detail.level}|${detail.file}` : ''
  const own = ownStop.value[key] ?? null
  const followed = followedStop(live, following.value, own, stops)
  const current = followed.stop ?? null
  const move = (by: 1 | -1) => {
    if (!detail) return
    const next = step(stops, current, by)
    setOwnStop(detail.level, detail.file, next)
    // moving on your own stops following, unless you present: also before the live state has arrived, so a
    // presenter who shows up a moment later does not pull you back
    if (following.value && !(live?.me && live.presenter === live.me)) following.value = false
    if (next && live?.me && live.presenter === live.me) shareStop(detail.level, detail.file, next)
  }
  const pick = (id: string) => {
    if (!detail) return
    setOwnStop(detail.level, detail.file, id)
    if (following.value && !(live?.me && live.presenter === live.me)) following.value = false
    if (live?.me && live.presenter === live.me) shareStop(detail.level, detail.file, id)
  }
  return { stops, current, following: followed.following, move, pick }
}

export function Meeting({ peek = false }: { peek?: boolean }) {
  const { level, file, q, detail, live } = useMeeting()
  const ctx = api.context().data.value
  const now = useNow(1000)
  const { stops, current, following: isFollowing, move, pick } = useStops(detail, live, false)
  const latest = useRef({ detail, stops, current, move })
  latest.current = { detail, stops, current, move }
  const liveRef = useRef(live)
  liveRef.current = live

  // neuroflow live's spoken "next" and "take that back" (views/live/voice.ts), after the person's yes
  useEffect(() => {
    if (peek) return undefined
    const onVoice = (e: Event) => {
      const intent = (e as CustomEvent<{ intent: string }>).detail?.intent
      const { detail: d, move: step } = latest.current
      const l = liveRef.current
      if (!d || d.closed) return
      if (intent === 'next') step(1)
      if (intent === 'undo' && l?.me) {
        const mine = [...l.events].reverse().find(ev => ev.by === l.me && ['note', 'action', 'decision', 'outcome', 'digest'].includes(ev.kind))
        if (mine) void sendLive(d.level, d.file, 'undo', { of: mine.id })
      }
    }
    window.addEventListener('nf-voice', onVoice)
    return () => window.removeEventListener('nf-voice', onVoice)
  }, [peek])

  useEffect(() => {
    if (peek) return
    const active = () => !meetingDialog() && route.value.name === 'meeting'
    const task = () => {
      const { detail: d, stops: s, current: c } = latest.current
      const stop = s.find(x => x.id === c)
      if (!d || !stop || (stop.ref && stop.kind !== 'tension') || d.closed) return false
      taskDraft.value = draftFrom(d, { id: stop.id, kind: stop.kind, text: stop.kind === 'action' ? stop.text : stop.text })
      return true
    }
    return register([
      { id: 'meeting.j', keys: 'j', label: 'Next agenda item', group: 'Meetings', when: active, run: () => latest.current.move(1) },
      { id: 'meeting.k', keys: 'k', label: 'Previous agenda item', group: 'Meetings', when: active, run: () => latest.current.move(-1) },
      { id: 'meeting.t', keys: 't', label: 'Make a task from the current item', group: 'Meetings', when: active, run: task },
      { id: 'meeting.i', keys: 'i', label: 'Type a live line', group: 'Meetings', when: () => active() && !!document.getElementById('ap-live-input'), run: () => document.getElementById('ap-live-input')?.focus() },
      { id: 'meeting.f', keys: 'f', label: 'Follow the presenter', group: 'Meetings', when: active, run: () => { following.value = !following.value } },
      { id: 'meeting.P', keys: 'shift+p', label: 'Open the projector', group: 'Meetings', when: active, run: () => { const d = latest.current.detail; if (d) navigate(href(meetingPath(d.level, d.file, true))) } },
      { id: 'meeting.C', keys: 'shift+c', label: 'Close the meeting', group: 'Meetings', when: () => active() && !!latest.current.detail && !latest.current.detail.closed && !latest.current.detail.screen, run: () => { closing.value = true } },
      { id: 'meeting.back', keys: 'u', label: 'Back to all meetings', group: 'Meetings', when: active, run: () => navigate(href('/meetings')) },
      { id: 'meeting.b', keys: 'b', label: 'Room view: the agenda in large type', group: 'Meetings', when: active, run: () => setRoomView(!roomView.value) },
    ])
  }, [])

  if (!level || !file) {
    return (
      <div class="ap-view ap-meeting">
        <PageHead title="Meeting" />
        <p class="ap-quiet">No meeting named. <Link to={href('/meetings')}>All meetings</Link></p>
      </div>
    )
  }
  const items = detail ? agendaItems(stops, detail.minutes, current) : []
  const startedAt = live?.started ? new Date(live.started) : null
  const elapsed = startedAt ? Math.max(0, (now.getTime() - startedAt.getTime()) / 60000) : 0
  return (
    <div class="ap-view ap-meeting">
      <Loading q={q} what="the meeting">
        {d => (
          <>
            <PageHead
              title={d.title}
              sub={<>{whenText(d.start)} · {d.minutes} min · {d.level_name}{d.location ? ` · ${d.location}` : ''} · <StateMark row={{ state: stateOf(d, now), start: d.start }} now={now} /></>}
            >
              <Link to={href('/meetings')} class="ap-btn is-quiet is-small">All meetings <Kbd keys="u" /></Link>
              <Link to={href(meetingPath(d.level, d.file, true))} class="ap-btn is-quiet is-small">Projector <Kbd keys="shift+p" /></Link>
              {d.series && !d.closed && !d.screen && <button type="button" class="ap-btn is-quiet is-small" aria-haspopup="dialog" onClick={() => (dateFor.value = dateOfDetail(d))}>Room and time</button>}
              {!d.closed && !d.screen && <button type="button" class="ap-btn is-small" onClick={() => (closing.value = true)}>Close the meeting <Kbd keys="shift+c" /></button>}
            </PageHead>
            <div class="ap-meeting__top">
              <div class="ap-meeting__ring">
                {items.length > 0 ? <AgendaRing items={items} elapsed={elapsed} size={220} label="Agenda" /> : <p class="ap-quiet">No agenda yet: /neuroflow:meeting --prepare fills it from the meeting column.</p>}
                <Timer detail={d} live={live} now={now} />
                {isFollowing && <p class="ap-chip"><Glyph name="next" /> following @{live?.presenter}</p>}
                {d.attendees.length > 0 && <p class="ap-quiet ap-meeting__who">{d.attendees.join(', ')}</p>}
              </div>
              <div class={`ap-meeting__agenda ap-rounds${roomView.value ? ' is-room' : ''}`}>
                <p class="ap-rounds__switch">
                  <PersonFilter detail={d} me={live?.me ?? null} />
                  <button type="button" class="ap-btn is-quiet is-small" aria-pressed={roomView.value} onClick={() => setRoomView(!roomView.value)}>
                    {roomView.value ? 'Normal type' : 'Room view: large type'} <Kbd keys="b" />
                  </button>
                </p>
                {roundsOf(d.rounds ?? [], stops).map(r => {
                  const row = (s: Stop) => (
                    <StopRow key={s.id} stop={s} level={d.level} current={s.id === current} canTask={!d.closed && (s.kind !== 'update')}
                      live={live} hiveName={d.level_name} detail={d}
                      onPark={s.entry && !d.closed && !d.screen ? () => void tensionWrite({ level: d.level, action: 'park', id: s.id }) : undefined}
                      onPick={() => pick(s.id)} onTask={() => (taskDraft.value = draftFrom(d, { id: s.id, kind: s.kind, text: s.text }))} />
                  )
                  // updates and tensions grouped by person, filtered to everyone, me or one person (#311)
                  const want = personFilter.value === 'me' ? (live?.me ?? '').toLowerCase() : personFilter.value
                  const groups = r.kind === 'update' || r.kind === 'tension'
                    ? byPerson(r.stops, r.people ?? [], new Map((d.people ?? []).map(p => [p.handle.toLowerCase(), p.name])))
                        .filter(g => want === 'all' || g.key === want)
                    : null
                  return (
                    <section key={r.id} class={`ap-round is-${r.kind}${r.stops.some(s => s.id === current) ? ' is-now' : ''}`} aria-label={r.title}>
                      <h3 class="ap-round__title">{r.title}{r.minutes ? <span class="ap-round__min"> · {r.minutes} min</span> : null}</h3>
                      {groups
                        ? groups.map(g => (
                          <div key={g.key || 'nobody'} class="ap-round__person" data-person={g.key || undefined}>
                            <h4 class="ap-round__who">{g.key && (d.people ?? []).some(p => p.handle.toLowerCase() === g.key) ? `${g.name} · @${g.key}` : g.name}</h4>
                            <ol class="ap-stops">{g.stops.map(row)}</ol>
                          </div>
                        ))
                        : r.stops.length > 0 && <ol class="ap-stops">{r.stops.map(row)}</ol>}
                      {groups && !groups.length && r.stops.length > 0 && <p class="ap-quiet">Nothing of {personFilter.value === 'me' ? 'yours' : 'theirs'} here.</p>}
                      {r.blocks.length > 0 && <ul class="ap-round__lines">{r.blocks.slice(0, 12).map((b, i) => <li key={i}>{b.text}</li>)}</ul>}
                      {!r.stops.length && !r.blocks.length && <p class="ap-quiet">Nothing under it yet.</p>}
                    </section>
                  )
                })}
                {!stops.length && !(d.rounds ?? []).length && <p class="ap-quiet">The agenda has no updates, tensions or open action items.</p>}
              </div>
            </div>
            {live?.available && !d.closed && <VoiceMeeting detail={d} live={live} current={current} />}
            {live?.available && !d.closed && <LivePanel detail={d} live={live} stops={stops} current={current} onStep={move} />}
            {!d.can_live && !d.closed && <p class="ap-quiet">Live mode in the app is for team (hive) meetings, where everyone writes their own file. For this one, /neuroflow:meeting --live {d.file.replace(/\.md$/, '')} in Claude Code.</p>}
            <div class="ap-project__grid ap-meeting__grid">
              {d.agenda.map(block => (
                <Section key={block.heading} label={block.heading}>
                  <ul class="ap-meeting__lines">{block.lines.map((l, i) => <li key={i}>{l.text}{l.private && <span class="ap-chip is-private">only you</span>}</li>)}</ul>
                </Section>
              ))}
              <Section label="Notes">
                {d.notes.length ? <ul class="ap-meeting__lines">{d.notes.map((n, i) => <li key={i}>{n}</li>)}</ul> : <p class="ap-quiet">No notes in the file yet.</p>}
              </Section>
              <Section label="Decisions">
                {d.decisions.length ? <ul class="ap-meeting__lines">{d.decisions.map((n, i) => <li key={i}>{n}</li>)}</ul> : <p class="ap-quiet">No decisions in the file yet.</p>}
              </Section>
              {!d.closed && !d.screen && <TensionsHere detail={d} />}
              {d.linked_tasks.length > 0 && (
                <Section label="Linked tasks">
                  <ul class="ap-meeting__lines">{d.linked_tasks.map(t => <li key={t} class="ap-mono">{t}</li>)}</ul>
                </Section>
              )}
            </div>
            <TaskForm detail={d} />
            <CloseDialog detail={d} />
            <DateDialog />
            <p class="ap-legend">
              <Kbd keys="j" /><Kbd keys="k" /> agenda · <Kbd keys="b" /> room view · <Kbd keys="t" /> make a task · <Kbd keys="i" /> type a live line · <Kbd keys="f" /> follow · <Kbd keys="shift+p" /> projector · <Kbd keys="shift+c" /> close ·
              <Glyph name="current" /> current item {ctx?.screen ? '· shared screen: nothing private shown' : ''}
            </p>
          </>
        )}
      </Loading>
    </div>
  )
}
