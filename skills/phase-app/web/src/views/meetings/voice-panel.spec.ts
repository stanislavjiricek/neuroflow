// The Voice panel's words (#305): where the meeting is, who said a line, a transcript's turns, and speech by sentence.
import { describe, expect, it } from 'vitest'
import type { Segment, Voice } from '../live/api'
import { sentences } from '../live/voice'
import type { Stop } from './types'
import { nowTitle, speakerWord, stopTitle, turnsOf } from './Voice'

const stops = [{ id: 'u12', kind: 'update', text: 'Updates' }, { id: 't14', kind: 'tension', text: 'Which reference?' }] as unknown as Stop[]

describe('where the meeting is, in words that explain themselves', () => {
  it('names the stop, or says what no stop means for this meeting', () => {
    expect(stopTitle(stops, 't14')).toBe('Which reference?')
    expect(stopTitle(stops, null)).toBe('Outside the agenda')
    expect(stopTitle([], null)).toBe('Open discussion')
    expect(nowTitle(stops, null)).toBe('Not started yet — first: Updates')
    expect(nowTitle([], null)).toBe('Open discussion — this meeting has no agenda')
    expect(nowTitle(stops, 'u12')).toBe('Updates')
  })
})

describe('who said a line', () => {
  const voices = new Map<string, Voice>([
    ['S1', { label: 'S1', name: 'Ana Example', handle: 'ana', how: 'introduced', lines: 4, sample: '' }],
    ['S2', { label: 'S2', name: 'Dana', handle: null, how: 'answered', lines: 2, sample: '' }],
    ['S3', { label: 'S3', name: null, handle: null, how: null, lines: 5, sample: '' }],
  ])
  it('a name, a guess marked, a voice nobody named, a voice profile, or the source', () => {
    expect(speakerWord('S1', 'mic', voices)).toEqual({ word: 'Ana Example', guess: false, known: true })
    expect(speakerWord('S2', 'mic', voices)).toEqual({ word: 'Dana', guess: true, known: true })
    expect(speakerWord('S3', 'mic', voices)).toEqual({ word: 'Voice 3', guess: false, known: false })
    expect(speakerWord('ben', 'mic', voices)).toEqual({ word: '@ben', guess: false, known: true })
    expect(speakerWord(null, 'mic', voices).word).toBe('room')
    expect(speakerWord(null, 'device', voices).word).toBe('call')
  })
})

describe('turns keep their lines', () => {
  const seg = (chunk: number, start: number, speaker: string | null, text: string): Segment =>
    ({ chunk, start, end: start + 1, speaker, source: 'mic', text, lang: 'en' }) as Segment
  it('one voice in a row is one turn; a change to the turn changes each of its lines', () => {
    const got = turnsOf([seg(1, 0, 'S1', 'So the data'), seg(2, 1.5, 'S1', 'is in.'), seg(3, 3, 'S2', 'Good.'), seg(4, 9, 'S2', 'Next.')])
    expect(got.map(t => [t.speaker, t.text])).toEqual([['S1', 'So the data is in.'], ['S2', 'Good.'], ['S2', 'Next.']])
    expect(got[0]!.parts).toEqual([{ chunk: 1, start: 0 }, { chunk: 2, start: 1.5 }])
  })
})

describe('speech, sentence by sentence', () => {
  it('splits an answer where a sentence ends, markdown gone', () => {
    expect(sentences('**The abstract** is due on Friday. Jana owns it! Anything else?')).toEqual(['The abstract is due on Friday.', 'Jana owns it!', 'Anything else?'])
    expect(sentences('One line')).toEqual(['One line.'])
  })
})
