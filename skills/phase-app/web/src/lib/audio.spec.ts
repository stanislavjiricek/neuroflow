import { describe, expect, it } from 'vitest'
import { Chunker, RATE, base64, clock, dbfs, meter, toRate16k, wavBytes, type Chunk } from './audio'

const tone = (seconds: number, level = 0.2, rate = RATE) =>
  Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => level * Math.sin(2 * Math.PI * 220 * i / rate))
const silence = (seconds: number) => new Float32Array(Math.round(seconds * RATE))

function chunker() {
  const got: [number, number][] = []
  const c = new Chunker((ch: Chunk) => got.push([Math.round(ch.start * 10) / 10, Math.round(ch.samples.length / RATE * 10) / 10]))
  return { got, c }
}

describe('the chunker (the same as meeting_audio.py)', () => {
  it('cuts at a pause after the minimum and at the maximum', () => {
    const { got, c } = chunker()
    for (let i = 0; i < 90; i++) c.feed(tone(0.1))
    for (let i = 0; i < 7; i++) c.feed(silence(0.1))
    expect(got).toEqual([[0, 9.3]])
    for (let i = 0; i < 310; i++) c.feed(tone(0.1))
    expect(got[1]).toEqual([9.3, 20])
    for (let i = 0; i < 50; i++) c.feed(silence(0.1))
    c.flush()
    expect(got[2]).toEqual([29.3, 11.7])
    expect(got).toHaveLength(3)
  })

  it('keeps a short utterance short, so its text shows at once', () => {
    const { got, c } = chunker()
    for (let i = 0; i < 15; i++) c.feed(tone(0.1))
    for (let i = 0; i < 5; i++) c.feed(silence(0.1))
    expect(got).toEqual([[0, 1.8]])
  })

  it('follows a quiet microphone: speech at −50 dBFS over a room at −80', () => {
    const { got, c } = chunker()
    for (let i = 0; i < 10; i++) c.feed(tone(0.1, 0.00014))
    for (let i = 0; i < 30; i++) c.feed(tone(0.1, 0.0045))
    for (let i = 0; i < 6; i++) c.feed(tone(0.1, 0.00014))
    expect(got).toEqual([[0, 4.3]])
  })

  it('makes nothing of a silent call channel', () => {
    const { got, c } = chunker()
    for (let i = 0; i < 300; i++) c.feed(silence(0.1))
    c.flush()
    expect(got).toEqual([])
  })

  it('counts from the offset a source joined at', () => {
    const got: number[] = []
    const c = new Chunker(ch => got.push(ch.start), 12.5)
    for (let i = 0; i < 20; i++) c.feed(tone(0.1))
    c.flush()
    expect(got).toEqual([12.5])
  })
})

describe('16 kHz', () => {
  it('brings 100 ms at 48 and 44.1 kHz to exactly 1600 samples, keeping the level', () => {
    for (const rate of [48000, 44100, 16000]) {
      const out = toRate16k(tone(0.1, 0.2, rate), rate)
      expect(out.length).toBe(1600)
      expect(Math.abs(dbfs(out) - dbfs(tone(0.1)))).toBeLessThan(0.5)
    }
  })
})

describe('the WAV', () => {
  it('is a 16-bit mono 16 kHz RIFF file with the samples', () => {
    const bytes = wavBytes(Float32Array.from([0, 1, -1, 0.5]))
    const v = new DataView(bytes.buffer)
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('RIFF')
    expect(v.getUint16(22, true)).toBe(1)
    expect(v.getUint32(24, true)).toBe(16000)
    expect(v.getUint16(34, true)).toBe(16)
    expect([0, 1, 2, 3].map(i => v.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32767, 16384])
    expect(atob(base64(bytes)).length).toBe(bytes.length)
  })
})

describe('the readouts', () => {
  it('reads a clock and a meter', () => {
    expect(clock(0)).toBe('0:00')
    expect(clock(83.9)).toBe('1:23')
    expect(clock(3725)).toBe('1:02:05')
    expect(meter(-180)).toBe(0)
    expect(meter(-40)).toBe(0.5)
    expect(meter(0)).toBe(1)
  })
})
