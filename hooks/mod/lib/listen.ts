// neuroflow live in the terminal (/neuroflow:live) — pure functions, no `$` (features/listen.tsx holds the `$`).
//
// One listener per machine (skills/phase-meeting/scripts/live_listen.py) hears the person and writes what they said
// to neuroflow as a prompt into one session's inbox. Each session's mod:
//  - announces the session while the listener runs: ~/.neuroflow/app/live/sessions/{session}.json, with the folder,
//    whether its terminal has the focus, when it last had it and when the person last typed here;
//  - takes its inbox (~/.neuroflow/app/live/inbox/{session}/{id}.json): a prompt is submitted as if typed, a stop
//    ends the running turn;
//  - hands the answer to a spoken prompt back (~/.neuroflow/app/live/replies/{id}.json), for the voice;
//  - draws the band from ~/.neuroflow/app/live/listen.json: where the words go, and what live is doing.
import type { NfListenState } from '../../../types'
import { join, toSlash } from './paths'
import { parseJson } from './scripts'
import type { ScriptRun } from './scripts'

export const LISTEN_SCRIPT = 'skills/phase-meeting/scripts/live_listen.py'
export const LISTEN_COMMAND = 'neuroflow:live'
const LIVE_DIR = '.neuroflow/app/live'
/** A listener's state older than this is a listener that died. */
export const LISTEN_STALE_MS = 10_000
/** With no listener running, its file is looked for this often (one existence check: nothing is read). A session
 * looks at once as it starts and on /neuroflow:live, and every LISTEN_TICK_MS once it found one. */
export const LISTEN_IDLE_MS = 10_000
/** While it runs: the focus, the inbox and the band, this often. */
export const LISTEN_TICK_MS = 250
/** The listener's state is read every this many ticks. */
export const READ_LISTEN_EVERY = 2
/** This session's presence is written at least this often while the listener runs (and at once on a change). */
export const BEAT_MS = 1_000
/** An answer read aloud: at most this much of it goes back to the listener. */
export const REPLY_MAX = 4_000
/** How long each live_listen.py mode may take: start checks the machine and waits for the models to load. */
export const LISTEN_TIMEOUT_MS = { start: 90_000, mode: 15_000, stop: 15_000, status: 15_000 } as const
/** An inbox item older than this is not submitted: it is no longer what was just said. */
export const INBOX_MAX_AGE_MS = 30_000

const PULSE = ['◌', '○', '◎', '◉', '●', '◉', '◎', '○'] as const
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const str = (value: unknown): string => (typeof value === 'string' ? value : '')
const num = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)

export const listenPath = (home: string): string => join(toSlash(home), `${LIVE_DIR}/listen.json`)
export const endedPath = (home: string): string => join(toSlash(home), `${LIVE_DIR}/ended.json`)
export const presencePath = (home: string, session: string): string => join(toSlash(home), `${LIVE_DIR}/sessions/${session}.json`)
export const inboxDir = (home: string, session: string): string => join(toSlash(home), `${LIVE_DIR}/inbox/${session}`)
export const replyPath = (home: string, id: string): string => join(toSlash(home), `${LIVE_DIR}/replies/${id}.json`)

/** The listener's state file, or null when it is missing, unreadable or stale (the listener stopped or died). */
export const parseListen = (text: string | null, now: number): NfListenState | null => {
  const raw = text === null ? null : parseJson(text)
  if (!isRecord(raw) || typeof raw['pid'] !== 'number') return null
  const at = num(raw['at'], 0)
  if (now - at > LISTEN_STALE_MS) return null
  const target = isRecord(raw['target']) && typeof raw['target']['session'] === 'string'
    ? { session: raw['target']['session'], folder: str(raw['target']['folder']) }
    : null
  return {
    pid: raw['pid'],
    mode: raw['mode'] === 'global' ? 'global' : 'focus',
    state: str(raw['state']) || 'listening',
    level: num(raw['level'], -120),
    target,
    said: str(raw['said']),
    sent: str(raw['sent']),
    follow: raw['follow'] === true,
    micSilent: raw['mic'] === 'silent',
    speak: raw['speak'] !== 'off',
    context: raw['wake'] === 'context',
    at,
  }
}

/** The engine's word for the terminal's focus (`engine.focus`); `unknown` where the engine or the terminal says none. */
export const focusOf = (value: unknown): 'focused' | 'blurred' | 'unknown' =>
  value === 'focused' || value === 'blurred' ? value : 'unknown'

export type Presence = {
  session: string
  cwd: string
  focus: 'focused' | 'blurred' | 'unknown'
  focusedAt: number
  typedAt: number
  busy: boolean
}

/** This session's presence for the listener: the folder, the focus, when it had the focus and when the person typed. */
export const presenceText = (p: Presence, now: number): string => {
  const cwd = toSlash(p.cwd)
  const folder = cwd.replace(/\/+$/, '').split('/').pop() ?? cwd
  return `${JSON.stringify({ session: p.session, cwd, folder, focus: p.focus, focusedAt: p.focusedAt, typedAt: p.typedAt, busy: p.busy, at: now })}\n`
}

/** What changes the presence: written at once when this changes, else every BEAT_MS. */
export const presenceKey = (p: Presence): string => `${p.focus}|${p.focusedAt}|${p.typedAt}|${p.busy}`

/** An inbox item's id: the listener's time-ordered id (live_listen.py new_id). */
const ITEM_ID = /^[0-9]{17}-[0-9a-f]{4}$/

export type InboxItem = { id: string; kind: 'prompt' | 'stop'; text: string | null }

/** One inbox file, held to its name, its kind and its age: a prompt has text, a stop none. Anything else is null. */
export const parseItem = (name: string, text: string | null, now: number): InboxItem | null => {
  const id = name.replace(/\.json$/, '')
  if (!ITEM_ID.test(id) || text === null) return null
  const raw = parseJson(text)
  if (!isRecord(raw) || raw['id'] !== id) return null
  const at = num(raw['at'], 0)
  if (now - at > INBOX_MAX_AGE_MS || at - now > INBOX_MAX_AGE_MS) return null
  if (raw['kind'] === 'stop') return { id, kind: 'stop', text: null }
  const prompt = str(raw['text']).trim()
  return raw['kind'] === 'prompt' && prompt !== '' ? { id, kind: 'prompt', text: prompt.slice(0, 4_000) } : null
}

/** The inbox's file names in the order to handle them (the ids sort by time). */
export const inboxOrder = (names: readonly string[]): string[] => names.filter(name => name.endsWith('.json')).sort()

/** The answer to a spoken prompt, for the listener to read aloud. */
export const replyText = (id: string, session: string, text: string, reason: string, now: number): string =>
  `${JSON.stringify({ id, session, text: text.slice(0, REPLY_MAX), reason, at: now })}\n`

/** Why the listener stopped, when it says so and it is fresh (shown once); null for a stop the person asked for. */
export const endedWhy = (text: string | null, now: number): string | null => {
  const raw = text === null ? null : parseJson(text)
  if (!isRecord(raw)) return null
  const why = str(raw['why'])
  return why && why !== 'stopped' && now - num(raw['at'], 0) <= 30_000 ? why : null
}

/** A five-cell level bar: −70 dBFS empty, −20 full. */
const levelBar = (dbfs: number): string => {
  const cells = Math.max(0, Math.min(5, Math.round(((dbfs + 70) / 50) * 5)))
  return '▮'.repeat(cells) + '▯'.repeat(5 - cells)
}

const WORDS: Record<string, string> = {
  listening: 'listening',
  hearing: 'hearing you',
  reading: 'reading what you said',
  speaking: 'speaking · speak to stop it',
  paused: 'paused',
}

export type ListenBand = { mark: string; head: string; rest: string; isMine: boolean }

/** What differs from the defaults, on the band: no voice, no name needed. */
const flags = (s: NfListenState): string => `${s.speak ? '' : ' · no voice'}${s.context ? ' · no name needed' : ''}`

/**
 * The band's line. In the session the words go to: the pulse, `neuroflow live · focus · listening`, a level bar,
 * and what was said or sent. In any other: where the words go now (dim), or that live pauses with no Claude terminal
 * in front.
 */
export const listenBand = (s: NfListenState, me: string | null, frame: number, columns: number): ListenBand => {
  const isMine = me !== null && s.target?.session === me
  if (!isMine) {
    const where = s.target === null ? 'paused · no Claude terminal in front' : `→ ${s.target.folder || 'another session'}`
    return { mark: '○', head: `neuroflow live · ${s.mode}${flags(s)}`, rest: where, isMine }
  }
  const moving = (s.state === 'listening' || s.state === 'hearing') && !s.micSilent
  const mark = s.micSilent && s.state === 'listening' ? '⚠' : moving ? PULSE[frame % PULSE.length]! : '◉'
  const silent = s.micSilent && (s.state === 'listening' || s.state === 'hearing')
  const word = silent ? 'microphone silent — muted in the system?' : s.state === 'listening' && s.follow ? 'go on' : (WORDS[s.state] ?? s.state)
  const head = `neuroflow live · ${s.mode}${flags(s)} · ${word}`
  const meter = moving ? `  ${levelBar(s.level)}` : ''
  const words = s.state === 'reading' && s.said ? `“${s.said}”` : s.sent ? `→ “${s.sent}”` : ''
  const room = columns - mark.length - head.length - meter.length - 6
  const cut = words && room > 10 ? (words.length > room ? `${words.slice(0, room - 2)}…”` : words) : ''
  return { mark, head, rest: `${meter}${cut ? `  ${cut}` : ''}`, isMine }
}

// ── /neuroflow:live in code ──────────────────────────────────────────────────────────────────────

export type LiveMode = 'start' | 'focus' | 'global' | 'stop' | 'status' | 'voice-on' | 'voice-off' | 'wake-name' | 'wake-context'

/** The modes the mod answers itself; null hands the command to the prose (--setup, anything else). */
export const liveMode = (args: string): LiveMode | null => {
  const flag = args.trim()
  if (flag === '') return 'start'
  const voice = /^--voice\s+(on|off)$/.exec(flag)
  if (voice !== null) return voice[1] === 'on' ? 'voice-on' : 'voice-off'
  const wake = /^--wake\s+(name|context)$/.exec(flag)
  if (wake !== null) return wake[1] === 'name' ? 'wake-name' : 'wake-context'
  const match = /^--(focus|global|stop|status)$/.exec(flag)
  return match === null ? null : (match[1] as LiveMode)
}

/** live_listen.py's arguments for a mode. */
export const liveArgs = (mode: LiveMode): string[] =>
  mode === 'start' ? ['start', '--json']
    : mode === 'focus' || mode === 'global' ? ['start', '--mode', mode, '--json']
      : mode === 'voice-on' || mode === 'voice-off' ? ['voice', mode === 'voice-on' ? 'on' : 'off', '--json']
        : mode === 'wake-name' || mode === 'wake-context' ? ['wake', mode === 'wake-name' ? 'name' : 'context', '--json']
          : [mode, '--json']

/** The one line /neuroflow:live answers with: a glyph and a word for each state, and the fix when something is missing. */
export const liveAnswer = (mode: LiveMode, run: ScriptRun): string => {
  if (run.python === null) return '✖ neuroflow live: no Python found — install Python 3.10 or newer (python.org), then run /neuroflow:live again'
  const data = parseJson(run.stdout)
  const json = isRecord(data) ? data : {}
  const target = isRecord(json['target']) ? str(json['target']['folder']) : ''
  const where = target ? `, into ${target}` : json['running'] === true ? ', paused until a Claude terminal is in front' : ''
  if (mode === 'voice-on' || mode === 'voice-off') {
    if (run.exitCode === 0) {
      return mode === 'voice-off'
        ? '✔ neuroflow live: answers only on screen, no voice — /neuroflow:live --voice on reads them aloud again'
        : '✔ neuroflow live: answers read aloud again — /neuroflow:live --voice off keeps them on screen only'
    }
  } else if (mode === 'wake-name' || mode === 'wake-context') {
    if (run.exitCode === 0) {
      return mode === 'wake-context'
        ? '✔ neuroflow live: no name needed — it takes what is plainly meant for Claude; /neuroflow:live --wake name asks for the name again'
        : '✔ neuroflow live: say neuroflow first — /neuroflow:live --wake context needs no name'
    }
  } else if (mode === 'stop') {
    if (run.exitCode === 0) return '✔ neuroflow live stopped'
    if (run.exitCode === 1) return '○ neuroflow live was not running'
  } else if (mode === 'status') {
    if (run.exitCode === 0) return `◉ neuroflow live: listening, ${str(json['mode'])} mode${where}`
    if (run.exitCode === 1) return `○ neuroflow live is off (${str(json['mode']) || 'focus'} mode) — /neuroflow:live starts it`
  } else if (run.exitCode === 0) {
    const mode_ = str(json['mode']) || 'focus'
    if (json['switched'] === true) return `✔ neuroflow live: ${mode_} mode${where}`
    const how = mode_ === 'global' ? 'everywhere, into the Claude you used last' : 'in the Claude terminal in front'
    const lead = json['started'] === true ? '✔ neuroflow live is listening' : '◉ neuroflow live was already listening'
    return `${lead} (${mode_} mode: ${how}) — say "neuroflow, …"; /neuroflow:live --stop ends it`
  } else if (run.exitCode === 1) {
    const missing = Array.isArray(json['missing']) ? json['missing'].filter(isRecord).map(item => str(item['what'])).filter(Boolean) : []
    if (missing.length) return `✖ neuroflow live needs on this machine: ${missing.join('; ')} — /neuroflow:live --setup installs it (it asks first)`
    return `✖ neuroflow live: ${str(json['finding']) || 'did not start'}`
  }
  const why = (run.stderr.trim().split(/\r?\n/).pop() ?? '').trim()
  return `✖ neuroflow live: ${why || `live_listen.py ended with ${run.exitCode}`}`
}
