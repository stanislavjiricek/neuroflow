// neuroflow live, spoken (plan-live-audio phase 3): press the ring (or `m`), or say "neuroflow, …" with the wake phrase
// on, and speak a command — start a meeting (one that exists, a series' date, or a new one), start notes, the next
// item, end, take back, a question, or work for Claude in this project. The clip goes only to the app server on this
// machine, which transcribes it in memory and drops it; a small model reads it against the meetings that exist. Live
// repeats the command in the speaker's language and acts only on a yes (said or tapped). Questions are answered
// read-only and out loud; work goes to the live Claude Code session. Nothing of a command is kept.

import { signal } from '@preact/signals'
import { describeError } from '../../api/client'
import { Chunker, UTTERANCE, base64, meter, toRate16k, wavBytes, type ChunkRule } from '../../lib/audio'
import { navigate } from '../../router'
import { isTyping } from '../../shell/keys'
import { askSession } from '../ai/ai-store'
import { sendLive } from '../meetings/data'
import { audioApi, type CommandMode, type CommandReading, type PhraseKey } from './api'
import { rec, startRecording, stopRecording } from './recorder'
import { speakOn, voiceSettings } from './settings'

export type VoiceState = 'off' | 'command' | 'reading' | 'confirm' | 'acting' | 'speaking'

const WAKE_KEY = 'nf.live.wake'
const COMMAND_S = 14 // a command is at most this long; the speaker's stop (UTTERANCE's pause) ends it sooner
const CONFIRM_S = 5
const FOR_ME_MS = 6000

function readWake(): boolean {
  try {
    return localStorage.getItem(WAKE_KEY) === 'on'
  } catch {
    return false
  }
}

export const voice = {
  state: signal<VoiceState>('off'),
  /** the overlay is open */
  open: signal(false),
  /** the words live heard last */
  said: signal(''),
  /** what live says or shows now (its own sentence, in the speaker's language when the model wrote it) */
  line: signal(''),
  reading: signal<CommandReading | null>(null),
  /** a question's answer, on screen in full */
  answer: signal(''),
  /** listening for "neuroflow" on this machine (this browser), off by default */
  wake: signal(readWake()),
  /** the wake loop has the microphone */
  wakeOn: signal(false),
  /** the microphone's level while live listens, 0..1 */
  level: signal(0),
  speaking: signal(false),
  error: signal<string | null>(null),
  /** the name was said, but not to neuroflow: a quiet "was that for me?" */
  forMe: signal(false),
  /** false starts of the wake phrase this session (a candidate the model judged not addressed), to tune it */
  falseStarts: signal(0),
}

// ── the microphone ─────────────────────────────────────────────────────────────────────────────────
const WORKLET = new URL('../../lib/pcm-worklet.js', import.meta.url)

interface Mic {
  stop: () => void
  chunker: Chunker
}

async function openMic(onChunk: (samples: Float32Array) => void, rule: ChunkRule = UTTERANCE): Promise<Mic> {
  const media = navigator.mediaDevices
  if (!media) throw new Error('this browser gives no access to the microphone here')
  const stream = await media.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false, channelCount: 1 } })
  const ctx = new AudioContext()
  try {
    await ctx.audioWorklet.addModule(WORKLET)
  } catch (error) {
    for (const track of stream.getTracks()) track.stop()
    void ctx.close()
    throw error
  }
  const input = ctx.createMediaStreamSource(stream)
  const node = new AudioWorkletNode(ctx, 'nf-pcm-blocks')
  const mute = ctx.createGain()
  mute.gain.value = 0
  input.connect(node)
  node.connect(mute).connect(ctx.destination)
  const chunker = new Chunker(chunk => onChunk(chunk.samples), 0, rule)
  node.port.onmessage = (event: MessageEvent<Float32Array>) => {
    chunker.feed(toRate16k(event.data, ctx.sampleRate))
    voice.level.value = meter(chunker.level)
  }
  return {
    chunker,
    stop: () => {
      node.port.onmessage = null
      for (const track of stream.getTracks()) track.stop()
      void ctx.close()
      voice.level.value = 0
    },
  }
}

const clip = (samples: Float32Array) => base64(wavBytes(samples))

/** The listen under way: cancelled at once by Esc, also while its microphone is still opening (`mic` null). */
let listening: { mic: Mic | null; cancel: () => void } | null = null
/** Raised by Esc: a listen, a reading or a command begun before it ends without acting, wherever it was. */
let generation = 0

/** One utterance from the microphone (it ends when the speaker stops, or after `seconds`), read as a command. */
async function listenOnce(mode: CommandMode, asked?: string, seconds = COMMAND_S): Promise<CommandReading | null> {
  stopListening()
  const gen = generation
  voice.state.value = mode === 'confirm' ? 'confirm' : 'command'
  let samples: Float32Array | null = null
  try {
    samples = await new Promise<Float32Array | null>((resolve, reject) => {
      let done = false
      const finish = (s: Float32Array | null) => {
        if (done) return
        done = true
        window.clearTimeout(timer)
        resolve(s)
      }
      // at the time limit, what was heard is the command; nothing heard at all ends it a moment later
      const timer = window.setTimeout(() => {
        listening?.mic?.chunker.flush()
        window.setTimeout(() => finish(null), 300)
      }, seconds * 1000)
      const pending: { mic: Mic | null; cancel: () => void } = { mic: null, cancel: () => finish(null) }
      listening = pending // Esc ends it now, even while the microphone still opens (that can take seconds)
      openMic(s => finish(s)).then(mic => {
        if (done || gen !== generation) { mic.stop(); finish(null); return }
        pending.mic = mic
      }, error => { if (!done) reject(error) })
    })
  } catch (error) {
    voice.error.value = error instanceof DOMException && error.name === 'NotAllowedError' ? 'The microphone is not allowed here.' : describeError(error)
    return null
  } finally {
    stopListening()
  }
  if (!samples || gen !== generation) return null
  voice.state.value = 'reading'
  try {
    const reading = await audioApi.command({ wav: clip(samples), mode, ...(asked ? { asked } : {}) })
    return gen === generation ? reading : null // Esc while it was read: nothing is done with it
  } catch (error) {
    voice.error.value = `Could not read it: ${describeError(error)}`
    return null
  }
}

function stopListening(): void {
  const l = listening
  listening = null
  if (l) {
    l.mic?.stop()
    l.cancel()
  }
}

// ── the voice ──────────────────────────────────────────────────────────────────────────────────────
let player: AudioContext | null = null
/** Stops what the voice says now (set while it speaks). */
let hushNow: (() => void) | null = null
let hushed = false

async function playWav(b64: string): Promise<void> {
  const bytes = Uint8Array.from(atob(b64), ch => ch.charCodeAt(0))
  player ??= new AudioContext()
  const buffer = await player.decodeAudioData(bytes.buffer)
  if (hushed) return
  const source = player.createBufferSource()
  source.buffer = buffer
  source.connect(player.destination)
  await new Promise<void>(resolve => {
    source.onended = () => resolve()
    hushNow = () => {
      try {
        source.stop()
      } catch {
        // it had ended
      }
      resolve()
    }
    source.start()
  })
  hushNow = null
}

/** The voice stops at once (Esc, the ring pressed, or the name said again while it speaks). */
export function hush(): void {
  hushed = true
  hushNow?.()
  hushNow = null
}

/** While an answer is spoken, the microphone listens for the name: short pieces, so it stops within a second. */
const BARGE: ChunkRule = { minS: 0.4, pauseS: 0.6, maxS: 6 }

const words = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').split(' ').filter(w => w.length > 2)

/** Words the microphone heard that are mostly the voice's own sentence: its echo, not the person. */
export function isEcho(heard: string, spoken: string): boolean {
  const own = new Set(words(spoken))
  const got = words(heard)
  if (got.length < 2) return false
  return got.filter(w => own.has(w)).length / got.length >= 0.6
}

/** Barge-in: the name said while the voice speaks stops it; what was said with it is read as the next command. */
function bargeIn(spoken: string): { stop: () => void; reading: () => CommandReading | null } {
  let mic: Mic | null = null
  let stopped = false
  let got: CommandReading | null = null
  const heard = async (samples: Float32Array) => {
    if (stopped || got) return
    let r: CommandReading & { candidate?: boolean }
    try {
      r = await audioApi.command({ wav: clip(samples), mode: 'wake' })
    } catch {
      return
    }
    if (stopped || got || !r.candidate || isEcho(r.said ?? '', spoken)) return
    got = r
    hush()
  }
  openMic(samples => void heard(samples), BARGE).then(m => {
    if (stopped) m.stop()
    else mic = m
  }, () => undefined)
  return {
    stop: () => {
      stopped = true
      mic?.stop()
    },
    reading: () => got,
  }
}

/** What a voice reads: the text without markdown (the server's voice cleans it the same way, meeting_audio.speakable). */
export function plain(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\b(?:https?:\/\/|www\.)\S+/g, ' ')
    .replace(/^[ \t]*(?:[-*_=|:][ \t]*){3,}$/gm, ' ')
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+•][ \t]+|\d{1,3}[.)][ \t]+)/gm, '')
    .replace(/(\*{1,3}|_{2,3}|~~|`+)/g, '')
    .replace(/[ \t]*\|[ \t]*/g, ', ')
    .split(/\r?\n/)
    .map(line => line.replace(/^[, ]+|[, ]+$/g, '').trim())
    .filter(Boolean)
    .map(line => (/[.!?:;…]$/.test(line) ? line : `${line}.`))
    .join(' ')
}

/** The browser's own voice, only a local one for the language (never one that sends the text away). */
function browserSay(text: string, lang: string | null): Promise<void> {
  const synth = typeof speechSynthesis === 'undefined' ? null : speechSynthesis
  if (!synth || !text) return Promise.resolve()
  const want = (lang ?? document.documentElement.lang ?? 'en').toLowerCase()
  const local = synth.getVoices().filter(v => v.localService)
  const pick = local.find(v => v.lang.toLowerCase() === want) ?? local.find(v => v.lang.toLowerCase().split('-')[0] === want.split('-')[0])
  if (!pick) return Promise.resolve()
  return new Promise<void>(resolve => {
    const u = new SpeechSynthesisUtterance(plain(text))
    u.voice = pick
    u.lang = pick.lang
    u.onend = () => resolve()
    u.onerror = () => resolve()
    hushNow = () => {
      synth.cancel()
      resolve()
    }
    synth.speak(u)
  }).then(() => { hushNow = null })
}

/** The sentences of a text, each spoken on its own. */
export function sentences(text: string): string[] {
  return plain(text).split(/(?<=[.!?…])\s+/).map(s => s.trim()).filter(Boolean)
}

/** Says a sentence out loud in a local voice (the app server's, or the browser's own), and shows it. A longer text is
 *  spoken sentence by sentence: the first plays as soon as it is made while the next is made, so the answer starts in
 *  a fraction of the time the whole takes. With answers aloud off on this machine (Settings → Voice) it is only
 *  shown. With `barge`, the name said meanwhile stops it: answers the reading of what was said then (null when it was
 *  not stopped so). */
export async function speak(text: string, lang: string | null, key?: PhraseKey, barge = false): Promise<CommandReading | null> {
  if (text) voice.line.value = text
  if (!text && !key) return null
  if (!speakOn()) return null
  voice.speaking.value = true
  hushed = false
  const ear = barge ? bargeIn(text) : null
  const parts = !key && text ? sentences(text) : []
  try {
    if (parts.length > 1) {
      let next = audioApi.say({ text: parts[0]!, lang })
      for (let i = 0; i < parts.length && !hushed; i++) {
        const out = await next
        if (i + 1 < parts.length) next = audioApi.say({ text: parts[i + 1]!, lang })
        if (!hushed) await playWav(out.wav)
      }
      next.catch(() => undefined)
    } else {
      const out = await audioApi.say({ ...(key ? { key } : {}), ...(text ? { text } : {}), lang })
      if (!hushed) await playWav(out.wav)
    }
  } catch {
    if (!hushed) await browserSay(text, lang)
  } finally {
    voice.speaking.value = false
    ear?.stop()
  }
  return ear?.reading() ?? null
}

/** The answer was stopped by the name: what was said with it runs, or live listens for it. */
async function interrupted(r: CommandReading): Promise<void> {
  if (r.addressed && r.intent !== 'none') return handle(r)
  await speak('', r.lang, 'listening')
  const next = await listenOnce('command')
  if (next) await handle(next)
}

// ── a yes ──────────────────────────────────────────────────────────────────────────────────────────
let tapped: ((yes: boolean) => void) | null = null

/** The overlay's Yes and No. */
export function answerTap(yes: boolean): void {
  tapped?.(yes)
}

function waitYes(asked: string): Promise<boolean> {
  return new Promise(resolve => {
    let done = false
    const finish = (yes: boolean) => {
      if (done) return
      done = true
      tapped = null
      window.clearTimeout(timer)
      stopListening()
      resolve(yes)
    }
    tapped = finish
    const timer = window.setTimeout(() => finish(false), 30_000)
    void (async () => {
      for (let i = 0; i < 2 && !done; i++) {
        const r = await listenOnce('confirm', asked, CONFIRM_S)
        if (done) return
        if (r?.intent === 'confirm' && r.answer) { finish(r.answer === 'yes'); return }
        voice.state.value = 'confirm'
      }
    })()
  })
}

// ── doing it ───────────────────────────────────────────────────────────────────────────────────────
const enc = encodeURIComponent

function meetingPath(level: string, file: string): string {
  return `/meetings/view?level=${enc(level)}&file=${enc(file)}`
}

async function meetingFile(r: CommandReading): Promise<{ level: string; file: string } | null> {
  if (r.meeting) return r.meeting
  if (r.series) return { level: r.series.level, file: (await audioApi.openDate(r.series)).file }
  if (r.new) return { level: r.new.level, file: (await audioApi.newMeeting(r.new)).file }
  return null
}

async function act(r: CommandReading): Promise<void> {
  voice.state.value = 'acting'
  const meeting = rec.meeting.value?.split('|') as [string, string] | undefined
  switch (r.intent) {
    case 'start_meeting': {
      const m = await meetingFile(r)
      if (!m) return
      navigate(meetingPath(m.level, m.file))
      await sendLive(m.level, m.file, 'consent', { text: 'yes' })
      await sendLive(m.level, m.file, 'note', { text: 'recording: everyone here agreed (asked by neuroflow live)' })
      const title = r.new?.title ?? m.file.replace(/\.md$/, '')
      if (await startRecording({ kind: 'meeting', title, sources: ['mic'], level: m.level, meeting: m.file })) {
        await sendLive(m.level, m.file, 'recording', { on: true })
      }
      return
    }
    case 'start_notes':
      navigate('/live')
      await startRecording({ kind: 'notes', title: '', sources: ['mic'] })
      return
    case 'end':
      await stopRecording()
      if (meeting) await sendLive(meeting[0], meeting[1], 'recording', { on: false })
      return
    case 'next':
    case 'undo':
      if (meeting && !location.pathname.endsWith('/meetings/view')) navigate(meetingPath(meeting[0], meeting[1]))
      window.setTimeout(() => window.dispatchEvent(new CustomEvent('nf-voice', { detail: { intent: r.intent } })), 50)
      return
    default:
  }
}

async function ask(r: CommandReading): Promise<void> {
  voice.state.value = 'acting'
  voice.line.value = r.text ?? ''
  let out: { answer: string; say: string }
  try {
    out = await audioApi.answer({ text: r.text ?? '', lang: r.lang })
  } catch (error) {
    voice.error.value = `No answer: ${describeError(error)}`
    return
  }
  // the screen has it all; out loud, its first sentences as plain speech
  voice.answer.value = out.answer
  const cut = await speak(out.say || plain(out.answer), r.lang, undefined, true)
  if (cut) await interrupted(cut)
}

/** A question asked to neuroflow in the meeting this window records (the extractor heard it): answered out loud,
 *  from the meeting's own lines first. Answers the full text for the screen, or null when there is none. */
export async function answerInMeeting(session: string, text: string, lang: string | null): Promise<string | null> {
  try {
    const out = await audioApi.answer({ text, lang, session })
    // the name said meanwhile only stops it: the meeting's extractor reads what came with it
    await speak(out.say || plain(out.answer), lang, undefined, true)
    return out.answer
  } catch (error) {
    voice.error.value = `No answer: ${describeError(error)}`
    return null
  }
}

const WORD: Record<string, string> = {
  start_meeting: 'Start the meeting?', start_notes: 'Start recording notes?', next: 'Next item?', end: 'End the recording?',
  undo: 'Take back the last line?',
}

/** What to do with a reading: a question is answered, work goes to Claude, anything else is repeated and waits for a
 *  yes (the room's consent too, before a recording). */
async function handle(r: CommandReading): Promise<void> {
  const gen = generation
  voice.reading.value = r
  voice.said.value = r.said
  if (r.error) { voice.error.value = `The model: ${r.error}`; return }
  if (r.intent === 'none') {
    voice.line.value = r.said ? 'That was no command I know.' : 'I heard nothing.'
    return
  }
  if (r.intent === 'question') return ask(r)
  if (r.intent === 'work') {
    voice.state.value = 'acting'
    await askSession(r.text ?? '', { view: 'live', voice: 'said aloud at the app' }, null)
    voice.line.value = 'Sent to Claude Code.'
    await speak('', r.lang, 'done')
    return
  }
  if (r.intent === 'confirm') return
  const asked = r.say || WORD[r.intent] || ''
  voice.state.value = 'confirm'
  await speak(asked, r.lang)
  if (!(await waitYes(asked))) { voice.line.value = 'Cancelled: nothing was done.'; return }
  if ((r.intent === 'start_meeting' || r.intent === 'start_notes') && r.consent) {
    voice.state.value = 'confirm'
    await speak(r.consent, r.lang)
    if (!(await waitYes(r.consent))) { voice.line.value = 'Not recorded: not everyone agreed.'; return }
  }
  if (gen !== generation) { voice.line.value = 'Cancelled: nothing was done.'; return }
  try {
    await act(r)
    voice.line.value = r.intent === 'start_meeting' ? 'Recording the meeting.' : 'Done.'
  } catch (error) {
    voice.error.value = describeError(error)
  }
}

let busy = false
const SETTLE_MS = 1600

/** After a command: the ring closes on its own a moment later, unless an answer or an error is there to read. */
function settle(): void {
  window.setTimeout(() => {
    if (voice.state.value === 'off' && !voice.answer.value && !voice.error.value) voice.open.value = false
  }, SETTLE_MS)
}

/** The ring was pressed (or `m`): listen for one command and do it. */
export async function talk(): Promise<void> {
  if (busy) {
    if (voice.speaking.value) hush() // the ring pressed while it speaks: quiet
    return
  }
  busy = true
  voice.open.value = true
  voice.error.value = null
  voice.answer.value = ''
  voice.forMe.value = false
  voice.line.value = ''
  pauseWake()
  const gen = generation
  try {
    const r = await listenOnce('command')
    if (r && gen === generation) await handle(r)
  } finally {
    busy = false
    voice.state.value = 'off'
    resumeWake()
    settle()
  }
}

/** Esc: stop listening and close; nothing done. */
export function cancel(): void {
  generation += 1
  hush()
  answerTap(false)
  stopListening()
  voice.open.value = false
}

// ── the wake phrase ────────────────────────────────────────────────────────────────────────────────
let wakeMic: Mic | null = null
let typedAt = 0
let paused = false

function onKey(e: KeyboardEvent): void {
  if (isTyping(e.target)) typedAt = Date.now()
}

async function heardOnWake(samples: Float32Array): Promise<void> {
  // paused while the person types, while the window is hidden, and while a command runs; and while this window
  // records a meeting, whose extractor reads every line (a request said there becomes a proposal, never twice)
  if (paused || busy || document.hidden || Date.now() - typedAt < 2000 || recordingMeeting()) return
  let r: CommandReading
  try {
    r = await audioApi.command({ wav: clip(samples), mode: 'wake' })
  } catch {
    return
  }
  if (r.addressed && !busy) {
    busy = true
    voice.open.value = true
    voice.error.value = null
    voice.answer.value = ''
    pauseWake()
    try {
      if (r.intent === 'none') {
        // only the name, then a pause: answer, and listen for the rest
        await speak('', r.lang, 'listening')
        const next = await listenOnce('command')
        if (next) await handle(next)
      } else await handle(r)
    } finally {
      busy = false
      voice.state.value = 'off'
      resumeWake()
      settle()
    }
  } else if ((r as CommandReading & { candidate?: boolean }).candidate) {
    voice.falseStarts.value += 1
    voice.forMe.value = true
    window.setTimeout(() => { voice.forMe.value = false }, FOR_ME_MS)
  }
}

async function startWake(): Promise<void> {
  if (wakeMic) return
  try {
    wakeMic = await openMic(s => void heardOnWake(s))
    voice.wakeOn.value = true
    document.addEventListener('keydown', onKey, true)
    warmUp()
  } catch (error) {
    voice.error.value = `The wake phrase needs the microphone: ${describeError(error)}`
    setWake(false)
  }
}

function stopWake(): void {
  wakeMic?.stop()
  wakeMic = null
  voice.wakeOn.value = false
  document.removeEventListener('keydown', onKey, true)
}

function pauseWake(): void {
  paused = true
  stopWake()
}

function resumeWake(): void {
  paused = false
  if (voice.wake.value) void startWake()
}

/** The wake phrase on or off on this machine (this browser keeps it). */
export function setWake(on: boolean): void {
  voice.wake.value = on
  try {
    localStorage.setItem(WAKE_KEY, on ? 'on' : 'off')
  } catch {
    // a browser that keeps nothing keeps it for this window
  }
  if (on && !paused) void startWake()
  else stopWake()
}

let warmedAt = 0

/** The readers, the answering session and the voice boot ahead (the first command and answer are then as quick as
 *  the next): when the wake loop starts, and when the person comes near the ring. At most once a minute. */
export function warmUp(): void {
  if (Date.now() - warmedAt < 60_000) return
  warmedAt = Date.now()
  void audioApi.warm(document.documentElement.lang || null).catch(() => undefined)
}

/** The orb mounted: the wake loop starts when it is on; this machine's voice settings are read. */
export function initWake(): () => void {
  void voiceSettings().load()
  if (voice.wake.value) void startWake()
  return () => stopWake()
}

/** For a recording meeting window: a voice command uses the same microphone, never the meeting's own chunks. */
export function recordingMeeting(): boolean {
  return rec.state.value === 'recording' && !!rec.meeting.value
}
