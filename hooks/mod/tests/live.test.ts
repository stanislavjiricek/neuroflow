import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import { FRAME_MS, IDLE_POLL_MS, PULSE, STALE_MS, levelBar, liveBand, liveClock, liveSpinner, parseLive } from '../lib/live'
import { lines } from './drawn'
import { fakeFs } from './fakefs'
import { must } from './strict'

const NOW = Date.UTC(2026, 11, 8, 14, 0)
const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
const LIVE = '/home/me/.neuroflow/app/audio/live.json'
const ROOT = '/work/proj'
const CONFIG = { [`${ROOT}/.neuroflow/project_config.md`]: '---\nnf_schema: 1\nproject_name: Oddball\nactive_phase: data\n---\n' }

const liveJson = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ session: '20261208-140000-notes-lecture', kind: 'lecture', title: 'Lecture', pid: 4242, state: 'recording',
    elapsed: 42, sources: ['mic'], levels: { mic: -38 }, chunks: 7, segments: 9, last: 'Deviants are rare.', updated: iso(NOW), ...over })

const BAND = {
  plugin: 'neuroflow',
  surface: 'terminal',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 120, scroll: { offset: 0, bodyRows: 12 }, view: {} },
}

describe('live: the recorder file', () => {
  test('a fresh file is a recording; a stale, broken or missing one is none', () => {
    const live = must(parseLive(liveJson(), NOW + 1000))
    expect(live.session).toBe('20261208-140000-notes-lecture')
    expect(live.level).toBe(-38)
    expect(parseLive(liveJson(), NOW + STALE_MS + 1)).toBe(null)
    expect(parseLive('{not json', NOW)).toBe(null)
    expect(parseLive(null, NOW)).toBe(null)
    expect(parseLive(JSON.stringify({ updated: iso(NOW) }), NOW)).toBe(null)
  })

  test('the band: the pulse, REC with the time, the words and the last line, within the width', () => {
    const live = must(parseLive(liveJson(), NOW))
    const band = liveBand(live, NOW + 3000, 2, 120)
    expect(band.pulse).toBe(PULSE[2])
    expect(band.rec).toBe('REC 0:45')
    expect(band.rest).toBe('neuroflow live · hearing you  ▮▮▮▯▯  “Deviants are rare.”')
    const narrow = liveBand(live, NOW, 0, 50)
    expect(narrow.pulse.length + narrow.rec.length + narrow.rest.length + 3).toBeLessThanOrEqual(50)
    const done = liveBand(must(parseLive(liveJson({ state: 'transcribing' }), NOW)), NOW, 5, 120)
    expect(done.pulse).toBe('◉')
    expect(done.rest.startsWith('neuroflow live · transcribing the rest')).toBe(true)
  })

  test('clock, level bar and spinner words', () => {
    expect(liveClock(65)).toBe('1:05')
    expect(liveClock(3725)).toBe('1:02:05')
    expect(levelBar(-120)).toBe('▯▯▯▯▯')
    expect(levelBar(-20)).toBe('▮▮▮▮▮')
    expect(liveSpinner(must(parseLive(liveJson(), NOW)))).toEqual({ word: 'neuroflow live', suffix: ' · listening' })
  })
})

const session = (on: On) => {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { HOME: '/home/me' })
  mock.store(on, {})
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  return { clock }
}

describe('live: the band', () => {
  test('a recording shows above the prompt, pulses, and goes when the recorder ends', { options: { runtime: 'observe' } }, async ($, on) => {
    const fs = fakeFs(on, { ...CONFIG, [LIVE]: liveJson() }, ROOT)
    const { clock } = session(on)
    // what the engine draws beneath the plugins (an older engine's kit has no bottom of its own)
    on('ui.render', () => ({ type: 'Text', children: [''] }) as never)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    const ui = await $.ui.mount<'terminal', 'AbovePrompt'>(BAND as never)
    const first = lines(await ui.drawn())
    expect(first[0]).toContain('REC 0:42')
    expect(first[0]).toContain('neuroflow live · hearing you')
    expect(first[0]).toContain('“Deviants are rare.”')
    await clock.advance(FRAME_MS)
    const second = lines(await ui.drawn())[0]
    expect(must(second).slice(0, 1)).not.toBe(must(first[0]).slice(0, 1))
    delete fs.files[LIVE]
    for (let at = 0; at < 4; at += 1) await clock.advance(FRAME_MS)
    expect(lines(await ui.drawn()).some(line => line.includes('neuroflow live'))).toBe(false)
    await clock.advance(IDLE_POLL_MS)
    await ui.unmount()
  })

  test('the spinner says neuroflow live while a recording runs', { options: { runtime: 'observe' } }, async ($, on) => {
    fakeFs(on, { ...CONFIG, [LIVE]: liveJson() }, ROOT)
    session(on)
    // the engine's own drawing, stubbed beneath the plugins: it records the words it was asked to draw
    const words: string[] = []
    on('ui.status', () => ({ value: undefined }))
    on('ui.render', ($, e) => {
      if (e.component === 'Spinner') words.push(`${String((e.props as Record<string, unknown>)['word'])}${String((e.props as Record<string, unknown>)['suffix'])}`)
      return { type: 'engine', ref: 7 } as never
    })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    const spinner = await $.ui.mount({ plugin: 'neuroflow', surface: 'terminal', component: 'Spinner', requestId: 'main',
      props: { word: 'Thinking', message: null, suffix: '…', mode: 'requesting' } } as never)
    await spinner.drawn()
    expect(words).toContain('neuroflow live · listening')
    await spinner.unmount()
  })
})
