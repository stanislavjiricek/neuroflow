import { describe, expect, it } from 'vitest'
import { Chunker, RATE, UTTERANCE, turns, type Chunk } from './audio'
import { isEcho, plain } from '../views/live/voice'

const tone = (seconds: number, level = 0.2) =>
  Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => level * Math.sin(2 * Math.PI * 220 * i / RATE))
const silence = (seconds: number) => new Float32Array(Math.round(seconds * RATE))

describe('a spoken command ends when the speaker stops, not at a breath', () => {
  const feed = (c: Chunker, kind: 'tone' | 'silence', seconds: number) => {
    for (let i = 0; i < Math.round(seconds * 10); i++) c.feed(kind === 'tone' ? tone(0.1) : silence(0.1))
  }

  it('a thinking pause of a second does not end it; a stop of 1.4 s does', () => {
    const got: number[] = []
    const c = new Chunker((ch: Chunk) => got.push(Math.round(ch.samples.length / RATE * 10) / 10), 0, UTTERANCE)
    feed(c, 'silence', 2) // waiting for the first word sends nothing
    expect(got).toEqual([])
    feed(c, 'tone', 1)
    feed(c, 'silence', 1) // "neuroflow, … um"
    feed(c, 'tone', 1.5)
    expect(got).toEqual([])
    feed(c, 'silence', 1.4)
    expect(got).toHaveLength(1)
    expect(got[0]).toBeGreaterThanOrEqual(4.8)
  })

  it('a meeting keeps its short chunks', () => {
    const got: number[] = []
    const c = new Chunker((ch: Chunk) => got.push(Math.round(ch.samples.length / RATE * 10) / 10))
    feed(c, 'tone', 2)
    feed(c, 'silence', 0.3)
    expect(got).toEqual([2.3])
  })
})

describe('the transcript reads as turns', () => {
  it('joins one voice across short gaps, never two voices', () => {
    const row = (start: number, end: number, text: string, speaker: string | null) => ({ start, end, text, speaker, source: 'mic' as const, chunk: 0, lang: '' })
    const got = turns([row(0, 1, 'So the data', 'S1'), row(2.5, 3, 'from the pilot.', 'S1'), row(3.2, 4, 'Good.', 'S2'),
      row(9, 9.5, 'And then?', 'S2'), row(10.6, 11, 'unlabelled', null), row(11.3, 11.6, 'split', null), row(13, 13.4, 'later', null)])
    expect(got.map(t => [t.speaker, t.text])).toEqual([['S1', 'So the data from the pilot.'], ['S2', 'Good.'], ['S2', 'And then?'],
      [null, 'unlabelled split'], [null, 'later']])
  })
})

describe('what the voice reads', () => {
  it('reads no markdown', () => {
    expect(plain('## Tasks\n\n**Three** tasks wait:\n- *Write* the abstract (`paper/abstract.md`)\n- [Hive meeting](https://example.org/x) on Tuesday\n\n| a | b |\n|---|---|'))
      .toBe('Tasks. Three tasks wait: Write the abstract (paper/abstract.md). Hive meeting on Tuesday. a, b.')
  })

  it('knows its own echo from the person', () => {
    const said = 'Neuroflow je plugin pro Claude Code pro neurovědecký výzkum.'
    expect(isEcho('neuroflow je plugin pro claude code', said)).toBe(true)
    expect(isEcho('neuroflow', said)).toBe(false) // the name alone is the person
    expect(isEcho('neuroflow stop', said)).toBe(false)
    expect(isEcho('Neuroflow, a kdo to vlastní?', said)).toBe(false)
  })
})
