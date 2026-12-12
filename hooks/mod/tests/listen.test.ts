// neuroflow live in the terminal (commands/live.md): /neuroflow:live answered in code through live_listen.py, this
// session's presence for the listener, its inbox (a spoken prompt submitted as if typed, a stop that ends the turn),
// the answer handed back to be read aloud, and the band. Every file is the in-memory one of fakefs: the real
// ~/.neuroflow is never read, and no listener starts.
import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import {
  BEAT_MS, INBOX_MAX_AGE_MS, LISTEN_IDLE_MS, LISTEN_STALE_MS, LISTEN_TICK_MS, endedWhy, focusOf, inboxOrder, liveAnswer, liveArgs,
  liveMode, listenBand, parseItem, parseListen, presenceText, replyText,
} from '../lib/listen'
import type { ScriptRun } from '../lib/scripts'
import { lines } from './drawn'
import { fakeFs } from './fakefs'
import type { FakeFs } from './fakefs'
import { must, typed } from './strict'

const HOME = '/home/me'
const ROOT = '/work/proj'
const LIVE = `${HOME}/.neuroflow/app/live`
const SESSION = 'b3c1f0e2-1d2c-4a5b-9e8f-7a6b5c4d3e2f'
const OTHER = 'a1a1a1a1-0000-4000-8000-000000000001'
const NOW = Date.UTC(2026, 11, 10, 12, 0)
const ID = '20261210120000123-ab12'
const ID2 = '20261210120001456-cd34'

const state = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ pid: 4242, mode: 'focus', state: 'listening', level: -35, target: { session: SESSION, folder: 'proj' },
    said: '', sent: '', follow: false, started: '2026-12-10T12:00:00Z', at: NOW, ...over })
const item = (id: string, kind: string, text: string | null): string => JSON.stringify({ id, kind, text, lang: 'en', at: NOW, via: 'voice' })
const ran = (over: Partial<ScriptRun>): ScriptRun => ({ ok: false, exitCode: 0, stdout: '', stderr: '', python: 'python', ...over })

describe('live in the terminal: the files', () => {
  test('the listener file: fresh is running, stale, broken or missing is none', () => {
    const s = must(parseListen(state(), NOW + 1000))
    expect(s.mode).toBe('focus')
    expect(s.target).toEqual({ session: SESSION, folder: 'proj' })
    expect(parseListen(state({ mode: 'global', target: null }), NOW)?.target).toBeNull()
    expect(parseListen(state(), NOW + LISTEN_STALE_MS + 1)).toBeNull()
    expect(parseListen('{not json', NOW)).toBeNull()
    expect(parseListen(null, NOW)).toBeNull()
    expect(parseListen(JSON.stringify({ at: NOW }), NOW)).toBeNull()
  })

  test('the focus is the engine\'s word, anything else unknown', () => {
    expect(['focused', 'blurred', 'unknown', undefined, 3, 'FOCUSED'].map(focusOf)).toEqual(['focused', 'blurred', 'unknown', 'unknown', 'unknown', 'unknown'])
  })

  test('the presence: the session, its folder, the focus and the last use', () => {
    const text = presenceText({ session: SESSION, cwd: 'C:\\Work\\Paper Project\\', focus: 'focused', focusedAt: NOW - 5, typedAt: NOW - 9, busy: true }, NOW)
    expect(JSON.parse(text)).toEqual({ session: SESSION, cwd: 'C:/Work/Paper Project', folder: 'Paper Project', focus: 'focused', focusedAt: NOW - 5, typedAt: NOW - 9, busy: true, at: NOW })
    expect(text.endsWith('\n')).toBe(true)
  })

  test('an inbox item is held to its name and kind; the items go oldest first', () => {
    expect(parseItem(`${ID}.json`, item(ID, 'prompt', '  rerun the ICA  '), NOW)).toEqual({ id: ID, kind: 'prompt', text: 'rerun the ICA' })
    expect(parseItem(`${ID}.json`, item(ID, 'stop', null), NOW)).toEqual({ id: ID, kind: 'stop', text: null })
    expect(parseItem(`${ID}.json`, item(ID2, 'prompt', 'x'), NOW)).toBeNull()
    expect(parseItem(`${ID}.json`, item(ID, 'prompt', '  '), NOW)).toBeNull()
    expect(parseItem(`${ID}.json`, item(ID, 'shell', 'rm -rf /'), NOW)).toBeNull()
    expect(parseItem('../x.json', item('../x', 'prompt', 'x'), NOW)).toBeNull()
    expect(parseItem(`${ID}.json`, null, NOW)).toBeNull()
    expect(parseItem(`${ID}.json`, item(ID, 'prompt', 'old'), NOW + INBOX_MAX_AGE_MS + 1)).toBeNull()
    expect(inboxOrder([`${ID2}.json`, 'note.txt', `${ID}.json`])).toEqual([`${ID}.json`, `${ID2}.json`])
  })

  test('the answer goes back cut to its length; why the listener stopped is said once, never for a stop asked', () => {
    const reply = JSON.parse(replyText(ID, SESSION, 'x'.repeat(5000), 'answer', NOW))
    expect(reply).toMatchObject({ id: ID, session: SESSION, reason: 'answer', at: NOW })
    expect(reply.text).toHaveLength(4000)
    expect(endedWhy(JSON.stringify({ at: NOW, why: 'no Claude Code session is open' }), NOW + 1000)).toBe('no Claude Code session is open')
    expect(endedWhy(JSON.stringify({ at: NOW, why: 'stopped' }), NOW)).toBeNull()
    expect(endedWhy(JSON.stringify({ at: NOW - 60_000, why: 'turned off by voice' }), NOW)).toBeNull()
    expect(endedWhy(null, NOW)).toBeNull()
  })

  test('the band: here the pulse, the mode, the word and the meter; elsewhere where the words go', () => {
    const mine = listenBand(must(parseListen(state(), NOW)), SESSION, 3, 120)
    expect(mine.isMine).toBe(true)
    expect(mine.mark).toBe('◉')
    expect(mine.head).toBe('neuroflow live · focus · listening')
    expect(mine.rest).toContain('▮')
    const reading = listenBand(must(parseListen(state({ state: 'reading', said: 'neuroflow, rerun the ICA' }), NOW)), SESSION, 0, 120)
    expect(reading.mark).toBe('◉')
    expect(reading.rest).toContain('“neuroflow, rerun the ICA”')
    const sent = listenBand(must(parseListen(state({ sent: 'rerun the ICA', follow: true }), NOW)), SESSION, 0, 120)
    expect(sent.head).toBe('neuroflow live · focus · go on')
    expect(sent.rest).toContain('→ “rerun the ICA”')
    const narrow = listenBand(must(parseListen(state({ sent: 'x'.repeat(300) }), NOW)), SESSION, 0, 60)
    expect(narrow.mark.length + narrow.head.length + narrow.rest.length + 3).toBeLessThanOrEqual(60)
    const deaf = listenBand(must(parseListen(state({ mic: 'silent' }), NOW)), SESSION, 0, 120)
    expect(deaf).toMatchObject({ mark: '⚠', head: 'neuroflow live · focus · microphone silent — muted in the system?' })
    expect(deaf.rest).not.toContain('▮')
    expect(listenBand(must(parseListen(state({ speak: 'off' }), NOW)), SESSION, 0, 120).head).toBe('neuroflow live · focus · no voice · listening')
    expect(listenBand(must(parseListen(state({ wake: 'context' }), NOW)), SESSION, 0, 120).head).toBe('neuroflow live · focus · no name needed · listening')
    const other = listenBand(must(parseListen(state({ mode: 'global' }), NOW)), OTHER, 0, 120)
    expect(other).toMatchObject({ isMine: false, mark: '○', head: 'neuroflow live · global', rest: '→ proj' })
    expect(listenBand(must(parseListen(state({ target: null, state: 'paused' }), NOW)), OTHER, 0, 120).rest).toBe('paused · no Claude terminal in front')
  })
})

describe('/neuroflow:live in code', () => {
  test('no flag, --focus, --global, --stop and --status in code; --setup and anything else to the prose', () => {
    expect(['', ' ', '--focus', '--global', '--stop', '--status', '--setup', 'on', '--focus --global', '--voice off', '--voice  on', '--voice', '--voice loud'].map(liveMode))
      .toEqual(['start', 'start', 'focus', 'global', 'stop', 'status', null, null, null, 'voice-off', 'voice-on', null, null])
    expect(['--wake context', '--wake name', '--wake', '--wake always'].map(liveMode)).toEqual(['wake-context', 'wake-name', null, null])
    expect(liveArgs('wake-context')).toEqual(['wake', 'context', '--json'])
    expect(liveArgs('voice-off')).toEqual(['voice', 'off', '--json'])
    expect(liveArgs('start')).toEqual(['start', '--json'])
    expect(liveArgs('global')).toEqual(['start', '--mode', 'global', '--json'])
    expect(liveArgs('stop')).toEqual(['stop', '--json'])
    expect(liveArgs('status')).toEqual(['status', '--json'])
  })

  test('each answer has a glyph and a word, and what is missing names the setup', () => {
    const started = JSON.stringify({ running: true, mode: 'focus', started: true, target: { session: SESSION, folder: 'proj' } })
    expect(liveAnswer('start', ran({ stdout: started }))).toBe('✔ neuroflow live is listening (focus mode: in the Claude terminal in front) — say "neuroflow, …"; /neuroflow:live --stop ends it')
    expect(liveAnswer('global', ran({ stdout: JSON.stringify({ running: true, mode: 'global', switched: true, target: { folder: 'proj' } }) }))).toBe('✔ neuroflow live: global mode, into proj')
    expect(liveAnswer('start', ran({ stdout: JSON.stringify({ running: true, mode: 'global', started: false }) }))).toMatch(/^◉ neuroflow live was already listening \(global mode/)
    const missing = JSON.stringify({ finding: 'live cannot run on this machine yet', missing: [{ what: 'the speech engine (sherpa-onnx, numpy)' }, { what: 'the microphone recorder (sounddevice)' }] })
    expect(liveAnswer('start', ran({ exitCode: 1, stdout: missing }))).toBe('✖ neuroflow live needs on this machine: the speech engine (sherpa-onnx, numpy); the microphone recorder (sounddevice) — /neuroflow:live --setup installs it (it asks first)')
    expect(liveAnswer('start', ran({ exitCode: 1, stdout: JSON.stringify({ finding: 'the listener did not start within 20 s' }) }))).toBe('✖ neuroflow live: the listener did not start within 20 s')
    expect(liveAnswer('voice-off', ran({ stdout: '{}' }))).toBe('✔ neuroflow live: answers only on screen, no voice — /neuroflow:live --voice on reads them aloud again')
    expect(liveAnswer('voice-on', ran({ stdout: '{}' }))).toMatch(/^✔ neuroflow live: answers read aloud again/)
    expect(liveAnswer('wake-context', ran({ stdout: '{}' }))).toMatch(/^✔ neuroflow live: no name needed/)
    expect(liveAnswer('wake-name', ran({ stdout: '{}' }))).toMatch(/^✔ neuroflow live: say neuroflow first/)
    expect(liveAnswer('stop', ran({}))).toBe('✔ neuroflow live stopped')
    expect(liveAnswer('stop', ran({ exitCode: 1 }))).toBe('○ neuroflow live was not running')
    expect(liveAnswer('status', ran({ stdout: JSON.stringify({ running: true, mode: 'focus', target: null }) }))).toBe('◉ neuroflow live: listening, focus mode, paused until a Claude terminal is in front')
    expect(liveAnswer('status', ran({ exitCode: 1, stdout: JSON.stringify({ running: false, mode: 'global' }) }))).toBe('○ neuroflow live is off (global mode) — /neuroflow:live starts it')
    expect(liveAnswer('start', ran({ exitCode: 2, stderr: 'Traceback…\nOSError: no audio' }))).toBe('✖ neuroflow live: OSError: no audio')
    expect(liveAnswer('start', ran({ python: null }))).toMatch(/^✖ neuroflow live: no Python found/)
  })
})

// ── in a session ─────────────────────────────────────────────────────────────────────────────────

type Seen = { fs: FakeFs; clock: ReturnType<typeof mock.clock>; submitted: string[]; aborted: string[]; toasts: string[]; scripts: string[][] }

const BAND = { plugin: 'neuroflow', surface: 'terminal', component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, maxRows: 4, bodyColumns: 120, scroll: { offset: 0, bodyRows: 4 }, view: {} } }

const setUp = (on: On, files: Record<string, string>, script = '{}'): Seen => {
  const fs = fakeFs(on, { [`${ROOT}/.neuroflow/project_config.md`]: '---\nnf_schema: 1\nproject_name: P\nactive_phase: data\n---\n', ...files }, ROOT)
  mock.env(on, { HOME })
  mock.store(on, {})
  const seen: Seen = { fs, clock: mock.clock(on, { now: NOW }), submitted: [], aborted: [], toasts: [], scripts: [] }
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: SESSION }))
  on('ui.toast', ($, e) => {
    seen.toasts.push(String((e as unknown as { text: string }).text))
    return { value: undefined }
  })
  on('prompt.submit', ($, e) => {
    seen.submitted.push(e.text)
    return { text: e.text }
  })
  on('turn.abort', ($, e) => {
    seen.aborted.push(String((e as unknown as { turnId: string }).turnId))
    return { value: undefined }
  })
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'The ICA ran on 24 subjects. Two failed.' }))
  on('process.run', ($, e) => {
    const argv = [...(e as unknown as { argv: string[] }).argv]
    seen.scripts.push(argv)
    const isListen = argv.some(part => /phase-meeting[\\/]scripts[\\/]live_listen\.py$/.test(part))
    return { value: { exitCode: isListen ? 0 : 2, stdout: isListen ? script : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.render', () => ({ type: 'Text', children: ['(the engine draws its own band)'] }) as never)
  return seen
}

const presence = (seen: Seen): Record<string, unknown> | null => {
  const text = seen.fs.files[`${LIVE}/sessions/${SESSION}.json`]
  return text === undefined ? null : JSON.parse(text) as Record<string, unknown>
}

describe('live in the terminal: in a session', () => {
  test('with no listener, nothing is written; once one runs, the session announces itself and the band shows', { options: { runtime: 'observe' } }, async ($, on) => {
    const seen = setUp(on, {})
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await seen.clock.advance(LISTEN_IDLE_MS)
    expect(presence(seen)).toBeNull()
    // the listener writes its state every quarter second: here, as of the moment it is looked at
    seen.fs.files[`${LIVE}/listen.json`] = state({ at: NOW + 2 * LISTEN_IDLE_MS })
    await seen.clock.advance(LISTEN_IDLE_MS)
    const p = must(presence(seen))
    expect(p).toMatchObject({ session: SESSION, folder: 'proj', at: NOW + 2 * LISTEN_IDLE_MS })
    const ui = await $.ui.mount<'terminal', 'AbovePrompt'>(BAND as never)
    expect(lines(await ui.drawn())[0]).toContain('neuroflow live · focus · listening')
    // it beats again while the listener runs
    await seen.clock.advance(BEAT_MS + LISTEN_TICK_MS)
    expect(must(presence(seen))['at']).toBeGreaterThan(NOW + 2 * LISTEN_IDLE_MS)
  })

  test('a spoken prompt is submitted as if typed, once, and its answer goes back to be read aloud', { options: { runtime: 'observe' } }, async ($, on) => {
    const inbox = `${LIVE}/inbox/${SESSION}`
    const seen = setUp(on, { [`${LIVE}/listen.json`]: state(), [`${inbox}/${ID}.json`]: item(ID, 'prompt', 'rerun the ICA') })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await seen.clock.advance(LISTEN_TICK_MS)
    expect(seen.submitted).toEqual(['rerun the ICA'])
    expect(seen.fs.files[`${inbox}/${ID}.json`]).toBe('')
    await seen.clock.advance(LISTEN_TICK_MS * 4)
    expect(seen.submitted).toHaveLength(1)
    await $.turn.start({ text: 'rerun the ICA', turnId: 't1' } as never)
    await $.turn.complete({ reason: 'answer', answer: 'x', durationMs: 1, isAborted: false, turnId: 't1' } as never)
    const reply = JSON.parse(must(seen.fs.files[`${LIVE}/replies/${ID}.json`]))
    expect(reply).toMatchObject({ id: ID, session: SESSION, text: 'The ICA ran on 24 subjects. Two failed.', reason: 'answer' })
    // a typed turn's answer is never read aloud
    await $.turn.start({ text: 'typed', turnId: 't2' } as never)
    await $.turn.complete({ reason: 'answer', answer: 'x', durationMs: 1, isAborted: false, turnId: 't2' } as never)
    expect(Object.keys(seen.fs.files).filter(path => path.includes('/replies/'))).toHaveLength(1)
  })

  test('a spoken stop ends the running turn', { options: { runtime: 'observe' } }, async ($, on) => {
    const inbox = `${LIVE}/inbox/${SESSION}`
    const seen = setUp(on, { [`${LIVE}/listen.json`]: state() })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await $.turn.start({ text: 'a long one', turnId: 't9' } as never)
    seen.fs.files[`${inbox}/${ID2}.json`] = item(ID2, 'stop', null)
    await seen.clock.advance(LISTEN_TICK_MS * 2)
    expect(seen.aborted).toEqual(['t9'])
    expect(seen.submitted).toEqual([])
  })

  test('another session\'s inbox and the band elsewhere: nothing here runs, the band says where the words go', { options: { runtime: 'observe' } }, async ($, on) => {
    const seen = setUp(on, { [`${LIVE}/listen.json`]: state({ target: { session: OTHER, folder: 'paper' } }), [`${LIVE}/inbox/${OTHER}/${ID}.json`]: item(ID, 'prompt', 'not for me') })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await seen.clock.advance(LISTEN_TICK_MS * 2)
    expect(seen.submitted).toEqual([])
    const ui = await $.ui.mount<'terminal', 'AbovePrompt'>(BAND as never)
    expect(lines(await ui.drawn())[0]).toContain('neuroflow live · focus  → paper')
  })

  test('the line stacks above the neuroflow band when the band has an item of its own', { options: { runtime: 'observe' } }, async ($, on) => {
    const seen = setUp(on, {
      [`${LIVE}/listen.json`]: state(),
      [`${ROOT}/.neuroflow/timeline.md`]: '| Date | What | Gates |\n|---|---|---|\n| 2026-12-11 | Abstract deadline | paper |\n',
    })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await seen.clock.advance(LISTEN_TICK_MS)
    const ui = await $.ui.mount<'terminal', 'AbovePrompt'>(BAND as never)
    const drawn = lines(await ui.drawn())
    expect(drawn[0]).toContain('neuroflow live · focus · listening')
    expect(drawn.some(line => line.includes('Abstract deadline'))).toBe(true)
  })

  test('the listener stops: the band goes, and why is said once', { options: { runtime: 'observe' } }, async ($, on) => {
    const seen = setUp(on, { [`${LIVE}/listen.json`]: state() })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await seen.clock.advance(LISTEN_TICK_MS)
    delete seen.fs.files[`${LIVE}/listen.json`]
    seen.fs.files[`${LIVE}/ended.json`] = JSON.stringify({ at: NOW, why: 'no Claude Code session is open' })
    await seen.clock.advance(LISTEN_TICK_MS * 2)
    expect(seen.toasts).toEqual(['neuroflow live stopped: no Claude Code session is open'])
    const ui = await $.ui.mount<'terminal', 'AbovePrompt'>(BAND as never)
    expect(lines(await ui.drawn())[0]).toBe('(the engine draws its own band)')
  })

  test('/neuroflow:live runs live_listen.py and answers in one line; --setup goes to the prose', { options: { runtime: 'observe' } }, async ($, on) => {
    const seen = setUp(on, {}, JSON.stringify({ running: true, mode: 'global', started: true, target: null }))
    on('command.run', () => ({ text: 'prose' }))
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    const answer = await $.command.run({ command: 'neuroflow:live', args: '--global', ...typed } as never)
    expect(answer.text).toMatch(/^✔ neuroflow live is listening \(global mode/)
    const call = must(seen.scripts.find(argv => argv.some(part => part.endsWith('live_listen.py'))))
    expect(call.slice(-4)).toEqual(['start', '--mode', 'global', '--json'])
    expect((await $.command.run({ command: 'neuroflow:live', args: '--setup', ...typed } as never)).text).toBe('prose')
  })
})
