// neuroflow live in the browser: the pure part of recording (no Web Audio here, so it runs in the unit tests).
//
// Frames come from the capture worklet (lib/pcm-worklet.js) as 100 ms blocks at the audio context's rate. Each is
// brought to 16 kHz mono (`toRate16k`), measured (`dbfs`) and fed to a `Chunker`, the same one as the terminal
// recorder's (skills/phase-meeting/scripts/meeting_audio.py → Chunker): a chunk ends at the first 0.3 s pause after
// 1.5 s, or at 20 s; a pause is a frame within 8 dB of the room's noise floor, which the chunker follows (no fixed
// level: a laptop microphone's speech sits only a few dB above any fixed threshold). A chunk with no speech is
// dropped. Each chunk becomes a 16-bit WAV, base64, for POST /api/audio/chunk.

export const RATE = 16000
export const FRAME_S = 0.1
export const CHUNK_MIN_S = 1.5
export const CHUNK_MAX_S = 20
export const PAUSE_S = 0.3
export const FLOOR_START_DBFS = -60
export const FLOOR_RISE_DB_PER_S = 0.5
export const VOICE_MARGIN_DB = 8
export const DIGITAL_SILENCE_DBFS = -90
const EPS = 1e-6

/** The level of a block in dBFS (−180 for digital silence). */
export function dbfs(samples: Float32Array): number {
  if (!samples.length) return -180
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!
  return 20 * Math.log10(Math.sqrt(sum / samples.length) + 1e-9)
}

/**
 * A block at `rate` brought to 16 kHz: each output sample is the mean of the input samples it covers (a box filter
 * against aliasing, then decimation). A 100 ms block at 48 or 44.1 kHz gives exactly 1600 samples, so blocks are
 * independent and nothing is carried over.
 */
export function toRate16k(input: Float32Array, rate: number): Float32Array {
  if (rate === RATE) return input
  const ratio = rate / RATE
  const n = Math.floor(input.length / ratio + EPS)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const from = Math.floor(i * ratio + EPS)
    const to = Math.max(from + 1, Math.min(input.length, Math.floor((i + 1) * ratio + EPS)))
    let sum = 0
    for (let j = from; j < to; j++) sum += input[j]!
    out[i] = sum / (to - from)
  }
  return out
}

export interface Chunk {
  /** seconds from the session's start */
  start: number
  samples: Float32Array
}

export class Chunker {
  private parts: Float32Array[] = []
  private length = 0
  private start = 0
  private t: number
  private quiet = 0
  private voiced = false
  /** the room's noise floor, dBFS */
  floor = FLOOR_START_DBFS
  /** the last frame's level, dBFS, for the meter */
  level = -180

  constructor(private readonly emit: (chunk: Chunk) => void, offset = 0) {
    this.t = offset
  }

  /** One frame of 16 kHz samples. */
  feed(frame: Float32Array): void {
    if (!frame.length) return
    if (!this.length) this.start = this.t
    this.parts.push(frame)
    this.length += frame.length
    const dur = frame.length / RATE
    this.t += dur
    const level = dbfs(frame)
    this.level = level
    if (level < this.floor) this.floor = Math.max(level, DIGITAL_SILENCE_DBFS)
    else this.floor = Math.min(this.floor + FLOOR_RISE_DB_PER_S * dur, -20)
    if (level <= DIGITAL_SILENCE_DBFS || level < this.floor + VOICE_MARGIN_DB) this.quiet += dur
    else {
      this.quiet = 0
      this.voiced = true
    }
    const seconds = this.length / RATE
    if ((seconds >= CHUNK_MIN_S - EPS && this.quiet >= PAUSE_S - EPS) || seconds >= CHUNK_MAX_S - EPS) this.flush()
  }

  /** Whether the last frame was speech (for the meter's colour). */
  get speaking(): boolean {
    return this.quiet === 0 && this.voiced
  }

  flush(): void {
    if (this.length && this.voiced) {
      const samples = new Float32Array(this.length)
      let at = 0
      for (const part of this.parts) {
        samples.set(part, at)
        at += part.length
      }
      this.emit({ start: Math.round(this.start * 1000) / 1000, samples })
    }
    this.parts = []
    this.length = 0
    this.quiet = 0
    this.voiced = false
  }
}

/** 16-bit mono PCM WAV of float samples in [−1, 1]. */
export function wavBytes(samples: Float32Array, rate = RATE): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2)
  const v = new DataView(out.buffer)
  const ascii = (at: number, s: string) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i) }
  ascii(0, 'RIFF')
  v.setUint32(4, 36 + samples.length * 2, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, rate, true)
  v.setUint32(28, rate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  ascii(36, 'data')
  v.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]!))
    v.setInt16(44 + i * 2, Math.round(x * 32767), true)
  }
  return out
}

export function base64(bytes: Uint8Array): string {
  let text = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) text += String.fromCharCode(...bytes.subarray(i, i + step))
  return btoa(text)
}

/** `m:ss`, or `h:mm:ss` from an hour. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

/** A meter's fill (0..1) for a level in dBFS: −70 dBFS empty, −10 full. */
export function meter(level: number): number {
  return Math.max(0, Math.min(1, (level + 70) / 60))
}
