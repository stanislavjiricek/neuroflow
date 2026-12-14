// neuroflow live's recorder in the browser: the microphone (getUserMedia) and a call's or a tab's sound
// (getDisplayMedia), each through the capture worklet into its own Chunker (lib/audio.ts), never mixed. Each chunk
// is POSTed in order with retries; the server keeps it on this machine and transcribes it at once. The state is a set
// of signals the live view draws.
//
// The microphone of a meeting is recorded by this machine itself when it can (`capture: machine`, POST
// /api/audio/capture): the app's server reads it natively, so a browser that stops handing the sound over (a hidden
// window, a busy or power-saving machine) loses nothing (#313: 3.5 minutes of one meeting were lost that way). A
// browser recording says what it lost, and how far behind the clock its sound arrives, while it records.

import { signal } from '@preact/signals'
import { HttpError, describeError } from '../../api/client'
import { Chunker, base64, toRate16k, wavBytes, type Chunk } from '../../lib/audio'
import { audioApi, type AudioKind, type AudioSource } from './api'

export type RecState = 'idle' | 'starting' | 'recording' | 'stopping' | 'done'

export interface SourceState {
  on: boolean
  level: number
  speaking: boolean
  error: string | null
}

const OFF: SourceState = { on: false, level: -180, speaking: false, error: null }

export const rec = {
  state: signal<RecState>('idle'),
  session: signal<string | null>(null),
  /** Date.now() at the start, for the elapsed time */
  started: signal(0),
  sources: signal<Record<AudioSource, SourceState>>({ mic: OFF, device: OFF }),
  /** chunks sent, and waiting to be sent */
  sent: signal(0),
  waiting: signal(0),
  /** seconds from a chunk's end (its POST answered) to its text on screen: the last few */
  latencies: signal<number[]>([]),
  /** performance.now() when the last chunk's POST was answered */
  lastSent: signal(0),
  error: signal<string | null>(null),
  /** `level|file` of the meeting this window records, or null */
  meeting: signal<string | null>(null),
  /** the microphone is recorded by this machine (the app's server), not by this browser */
  machine: signal(false),
  /** why this machine could not record it (the browser does instead), or null */
  machineNote: signal<string | null>(null),
  /** seconds of sound the browser never handed over (filled with silence, so the times stay true) */
  lost: signal(0),
  /** how far behind the clock the browser's sound arrives, in seconds */
  late: signal(0),
}

interface Capture {
  stop: () => void
  chunker: Chunker
}

const captures = new Map<AudioSource, Capture>()
const queue: { source: AudioSource; chunk: Chunk }[] = []
let pumping = false
let meterTimer = 0

const WORKLET = new URL('../../lib/pcm-worklet.js', import.meta.url)

/** This machine's own recording, as the server reports it (GET /api/audio/session → capture): its meter and the
 * seconds a stalled device lost. */
export function machineCapture(capture: { running?: boolean; level?: number | null; lost?: number } | null | undefined): void {
  if (!rec.machine.value || !capture) return
  const level = typeof capture.level === 'number' ? capture.level : -180
  setSource('mic', { on: capture.running !== false, level, speaking: level > -45 })
  rec.lost.value = Math.round((capture.lost ?? 0) * 10) / 10
}

function setSource(source: AudioSource, patch: Partial<SourceState>): void {
  rec.sources.value = { ...rec.sources.value, [source]: { ...rec.sources.value[source], ...patch } }
}

async function openStream(source: AudioSource): Promise<MediaStream> {
  const media = navigator.mediaDevices
  if (!media) throw new Error('this browser gives no access to sound here')
  if (source === 'mic') {
    // echo cancellation keeps a call played through the speakers out of the microphone; gain control and noise
    // suppression stay off: they pump the pauses up (the chunker then cuts late) and blur words for the recogniser
    return media.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false, channelCount: 1 } })
  }
  const stream = await media.getDisplayMedia({
    video: true,
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    systemAudio: 'include',
  } as DisplayMediaStreamOptions)
  for (const track of stream.getVideoTracks()) track.enabled = false // only the sound is used; the track keeps the share alive
  if (!stream.getAudioTracks().length) {
    for (const track of stream.getTracks()) track.stop()
    throw new Error('no sound was shared: share the call\'s tab (or the screen) and turn on its audio')
  }
  return stream
}

async function openSource(source: AudioSource, offset: number): Promise<Capture> {
  const stream = await openStream(source)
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
  node.connect(mute).connect(ctx.destination) // pulled by the graph, heard by nobody
  const chunker = new Chunker(chunk => enqueue(source, chunk), offset)
  node.port.onmessage = (event: MessageEvent<Float32Array | { lost: number; empty: number }>) => {
    const data = event.data
    if (data instanceof Float32Array) chunker.feed(toRate16k(data, ctx.sampleRate))
    else if (data && typeof data === 'object') rec.lost.value = Math.round((data.lost + data.empty) * 10) / 10
  }
  const stop = () => {
    node.port.onmessage = null
    chunker.flush()
    for (const track of stream.getTracks()) track.stop()
    void ctx.close()
  }
  for (const track of stream.getAudioTracks()) {
    track.addEventListener('ended', () => {
      if (captures.get(source)?.stop === stop) {
        captures.delete(source)
        stop()
        setSource(source, { on: false, speaking: false, level: -180, error: source === 'device' ? 'the sharing ended' : 'the microphone stopped' })
      }
    })
  }
  return { stop, chunker }
}

function enqueue(source: AudioSource, chunk: Chunk): void {
  queue.push({ source, chunk })
  rec.waiting.value = queue.length
  void pump()
}

/** Sends the queue in order; a failure waits and tries again (up to a minute), so a hiccup loses nothing. */
async function pump(): Promise<void> {
  if (pumping) return
  pumping = true
  try {
    while (queue.length) {
      const sid = rec.session.value
      const next = queue[0]!
      if (!sid) break
      let delay = 500
      for (;;) {
        try {
          await audioApi.chunk({ session: sid, source: next.source, start: next.chunk.start, wav: base64(wavBytes(next.chunk.samples)) })
          rec.lastSent.value = performance.now()
          rec.sent.value += 1
          break
        } catch (error) {
          if (error instanceof HttpError && error.status === 409) {
            // the recording was closed on the machine (its meeting was closed): the microphone stops here too, so
            // nothing said afterwards is sent (#310)
            endClosed()
            return
          }
          if (error instanceof HttpError && error.status >= 400 && error.status < 500) {
            rec.error.value = `A chunk was refused: ${describeError(error)}`
            break
          }
          if (delay > 60_000) {
            rec.error.value = `Could not send the audio: ${describeError(error)}`
            break
          }
          await new Promise(resolve => setTimeout(resolve, delay))
          delay *= 2
        }
      }
      queue.shift()
      rec.waiting.value = queue.length
    }
  } finally {
    pumping = false
  }
}

/** The session was closed on the machine: every source closes, nothing waiting is sent, and the state is done. */
function endClosed(): void {
  window.clearInterval(meterTimer)
  for (const source of [...captures.keys()]) dropSource(source)
  queue.length = 0
  rec.waiting.value = 0
  rec.state.value = 'done'
  rec.error.value = 'The recording ended: its meeting was closed.'
}

function startMeters(): void {
  window.clearInterval(meterTimer)
  meterTimer = window.setInterval(() => {
    const now = (Date.now() - rec.started.value) / 1000
    let late = 0
    for (const [source, cap] of captures) {
      setSource(source, { level: cap.chunker.level, speaking: cap.chunker.speaking })
      late = Math.max(late, now - cap.chunker.time)
    }
    rec.late.value = Math.max(0, Math.round(late))
  }, 100)
}

/** Whether this browser can record here at all (a secure origin, Web Audio with worklets). */
export function canRecord(): boolean {
  return typeof window !== 'undefined' && !!navigator.mediaDevices && typeof AudioWorkletNode !== 'undefined'
}

export async function addSource(source: AudioSource): Promise<void> {
  if (captures.has(source) || !rec.session.value) return
  setSource(source, { error: null })
  try {
    const offset = (Date.now() - rec.started.value) / 1000
    captures.set(source, await openSource(source, offset))
    setSource(source, { on: true })
  } catch (error) {
    setSource(source, { on: false, error: error instanceof DOMException && error.name === 'NotAllowedError' ? 'not allowed: the browser asked, and the answer was no' : describeError(error) })
  }
}

export function dropSource(source: AudioSource): void {
  const cap = captures.get(source)
  if (!cap) return
  captures.delete(source)
  cap.stop()
  setSource(source, { on: false, speaking: false, level: -180 })
}

export async function startRecording(opts: { kind: AudioKind; title: string; sources: AudioSource[]; permission?: boolean; level?: string; meeting?: string; capture?: 'machine' | 'browser' }): Promise<boolean> {
  if (rec.state.value === 'starting' || rec.state.value === 'recording') return false
  rec.state.value = 'starting'
  rec.error.value = null
  rec.sent.value = 0
  rec.latencies.value = []
  rec.sources.value = { mic: OFF, device: OFF }
  rec.machine.value = false
  rec.machineNote.value = null
  rec.lost.value = 0
  rec.late.value = 0
  try {
    const session = await audioApi.start({ kind: opts.kind, ...(opts.title ? { title: opts.title } : {}), ...(opts.level ? { level: opts.level } : {}), ...(opts.meeting ? { meeting: opts.meeting } : {}) })
    rec.meeting.value = opts.meeting && opts.level ? `${opts.level}|${opts.meeting}` : null
    rec.session.value = session.id
    rec.started.value = Date.now()
    if (opts.permission) await audioApi.consent({ session: session.id, how: 'recording-start', answer: 'yes' })
  } catch (error) {
    rec.state.value = 'idle'
    rec.error.value = `Could not start: ${describeError(error)}`
    return false
  }
  for (const source of opts.sources) {
    if (source === 'mic' && opts.capture === 'machine') {
      try { // this machine records its own microphone: nothing is lost when this window is hidden or busy
        await audioApi.capture({ session: rec.session.value!, source: 'mic', on: true })
        rec.machine.value = true
        setSource('mic', { on: true, error: null })
        continue
      } catch (error) {
        rec.machineNote.value = `This machine could not record its microphone (${describeError(error)}): this browser records it instead.`
      }
    }
    await addSource(source)
  }
  if (![...captures.keys()].length && !rec.machine.value) {
    rec.error.value = 'No sound source could be opened.'
    await audioApi.stop(rec.session.value!).catch(() => undefined)
    rec.state.value = 'idle'
    return false
  }
  startMeters()
  rec.state.value = 'recording'
  return true
}

export async function stopRecording(): Promise<void> {
  if (rec.state.value !== 'recording') return
  rec.state.value = 'stopping'
  window.clearInterval(meterTimer)
  for (const source of [...captures.keys()]) dropSource(source) // each flushes its last chunk into the queue
  while (queue.length || pumping) await new Promise(resolve => setTimeout(resolve, 50))
  const sid = rec.session.value
  // the stop also ends this machine's own recording of the microphone, after its last words
  if (sid) await audioApi.stop(sid).catch(error => { rec.error.value = `Could not stop: ${describeError(error)}` })
  if (rec.machine.value) setSource('mic', { on: false, speaking: false, level: -180 })
  rec.state.value = 'done'
}

/** Back to the start form (the session stays on this machine). */
export function resetRecording(): void {
  if (rec.state.value === 'recording') return
  rec.state.value = 'idle'
  rec.session.value = null
  rec.error.value = null
  rec.meeting.value = null
}

/** A new piece of text arrived: how long after its chunk was sent. */
export function noteLatency(): void {
  const sent = rec.lastSent.value
  if (!sent) return
  const seconds = (performance.now() - sent) / 1000
  rec.latencies.value = [...rec.latencies.value.slice(-9), seconds]
}

export function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}
