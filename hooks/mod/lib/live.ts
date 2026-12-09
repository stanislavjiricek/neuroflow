// neuroflow live in the terminal — pure functions, no `$` (features/live.tsx reads the file and draws).
//
// The terminal recorder (skills/phase-meeting/scripts/meeting_audio.py record) writes
// ~/.neuroflow/app/audio/live.json every half second while it records and removes it at its end. The band shows it as
// one line above the prompt — the spike pulsing (◌ ○ ◎ ◉ ● ◉ ◎ ○), REC, the elapsed time, a level bar and the last
// words heard — and Claude Code's spinner says `neuroflow live · listening` while a turn runs during the recording.
// A file not updated for STALE_MS is a recorder that died: nothing is shown.
import type { NfLiveRecording } from '../../../types'

/** The recorder's heartbeat file, relative to the home folder. */
export const LIVE_FILE = ['.neuroflow', 'app', 'audio', 'live.json'] as const
/** Older than this, the file is a recorder that died. */
export const STALE_MS = 10_000
/** The band's frames while recording, as the app's Spiking loader and the terminal's spike. */
export const PULSE = ['◌', '○', '◎', '◉', '●', '◉', '◎', '○'] as const
/** The band redraws this often while recording (the pulse), and reads the file every READ_EVERY frames. */
export const FRAME_MS = 250
export const READ_EVERY = 4
/** With nothing recording, the file is looked for this often. */
export const IDLE_POLL_MS = 3_000

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The recorder's file, or null when it is missing, unreadable, or older than STALE_MS. */
export const parseLive = (text: string | null, now: number): NfLiveRecording | null => {
  if (text === null) return null
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(raw) || typeof raw['session'] !== 'string') return null
  const updated = typeof raw['updated'] === 'string' ? Date.parse(raw['updated']) : NaN
  if (!Number.isFinite(updated) || now - updated > STALE_MS) return null
  const levels = isRecord(raw['levels']) ? Object.values(raw['levels']).filter((v): v is number => typeof v === 'number') : []
  return {
    session: raw['session'],
    kind: typeof raw['kind'] === 'string' ? raw['kind'] : 'notes',
    title: typeof raw['title'] === 'string' ? raw['title'] : null,
    state: raw['state'] === 'transcribing' ? 'transcribing' : 'recording',
    elapsed: typeof raw['elapsed'] === 'number' ? raw['elapsed'] : 0,
    updated,
    level: levels.length ? Math.max(...levels) : -120,
    last: typeof raw['last'] === 'string' ? raw['last'] : '',
    segments: typeof raw['segments'] === 'number' ? raw['segments'] : 0,
  }
}

/** `m:ss`, or `h:mm:ss` from an hour. */
export const liveClock = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

/** A five-cell level bar: −70 dBFS empty, −20 full. */
export const levelBar = (dbfs: number): string => {
  const cells = Math.max(0, Math.min(5, Math.round(((dbfs + 70) / 50) * 5)))
  return '▮'.repeat(cells) + '▯'.repeat(5 - cells)
}

/** What live is doing, in words. */
export const liveWord = (live: NfLiveRecording): string =>
  live.state === 'transcribing' ? 'transcribing the rest' : live.level > -45 ? 'hearing you' : 'listening'

export type LiveBand = { pulse: string; rec: string; rest: string }

/**
 * The band's line, in three parts the feature colours: the pulse, `REC 0:42` (warning colour) and the rest
 * (`neuroflow live · listening ▮▮▮▯▯ "last words…"`), cut to the body's width.
 */
export const liveBand = (live: NfLiveRecording, now: number, frame: number, columns: number): LiveBand => {
  const pulse = live.state === 'recording' ? PULSE[frame % PULSE.length]! : '◉'
  const elapsed = live.elapsed + Math.max(0, now - live.updated) / 1000
  const rec = live.state === 'recording' ? `REC ${liveClock(elapsed)}` : `${liveClock(live.elapsed)}`
  const head = `neuroflow live · ${liveWord(live)}`
  const meter = live.state === 'recording' ? `  ${levelBar(live.level)}` : ''
  const room = columns - pulse.length - rec.length - head.length - meter.length - 6
  const words = live.last && room > 8 ? `  “${live.last.length > room - 4 ? `…${live.last.slice(-(room - 5))}` : live.last}”` : ''
  return { pulse, rec, rest: `${head}${meter}${words}` }
}

/** The spinner's word and suffix while a turn runs during a recording. */
/** The spinner's word while a terminal recording runs (features/spinner.ts leaves it alone). */
export const LIVE_WORD = 'neuroflow live'

export const liveSpinner = (live: NfLiveRecording): { word: string; suffix: string } => ({
  word: LIVE_WORD,
  suffix: ` · ${live.state === 'transcribing' ? 'transcribing' : 'listening'}`,
})
