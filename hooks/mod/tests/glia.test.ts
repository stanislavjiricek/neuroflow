import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import type { NfGliaStatus } from '../../../types'
import { visitKey } from '../features/glia'
import { ALIVE_MS, CARD_ROWS, POLL_MS, failureToast, gliaBandLine, gliaCard, gliaWarnings, newFailures, parseGliaStatus } from '../lib/glia'
import { cells } from '../lib/layout'
import { lines } from './drawn'
import { fakeFs } from './fakefs'
import { must } from './strict'

const NOW = Date.UTC(2026, 10, 25, 12, 0)
const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
const MIN = 60_000

/** A status.json as glia.py writes it; `over` replaces top-level keys. */
const statusJson = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    glia_status: 1,
    written_at: iso(NOW - MIN),
    host: 'lab-pc',
    machine_on: true,
    service: { installed: true, kind: 'systemd', running: true, heartbeat: iso(NOW - MIN) },
    stopped: false,
    machine_paused: null,
    project_paused: null,
    running: null,
    queue: [],
    queued: 2,
    settling: 1,
    rules: [
      { id: 'intake-qc', state: 'active', detail: '', runs_on: 'lab-pc' },
      { id: 'weekly-digest', state: 'active', detail: '', runs_on: null },
    ],
    limits: [
      { metric: 'usd', max: 10, per: 'week', scope: 'project', on_hit: 'pause', used: 3.2, hit: false, rule: null, source: 'rules.json' },
      { metric: 'turns', max: 30, per: 'run', scope: 'rule', on_hit: 'wait', used: null, hit: false, rule: 'weekly-digest', source: 'rule weekly-digest' },
    ],
    recent: [
      { at: iso(NOW - 3 * 86_400_000), rule: 'intake-qc', unit: 'sourcedata/sub-01/eeg/a.xdf', job: 'j0', status: 'done', usd: 0 },
      { at: iso(NOW - 3 * 3_600_000), rule: 'intake-qc', unit: 'sourcedata/sub-02/eeg/b.xdf', job: 'j1', status: 'done', usd: 0 },
      { at: iso(NOW - 2 * 3_600_000), rule: 'weekly-digest', unit: 'week-2026-11-23', job: 'j2', status: 'done', usd: 0.42 },
      { at: iso(NOW - 3_600_000), rule: 'intake-qc', unit: 'sourcedata/sub-03/eeg/c.xdf', job: 'j3', status: 'failed', usd: 0, error: 'ValueError: no channels' },
    ],
    seen_at: iso(NOW - 86_400_000),
    since_seen: { done: 2, failed: 1, usd: 0.42 },
    auth: { checked_at: iso(NOW - MIN), logged_in: true, method: 'claude.ai', expires_at: iso(NOW + 60 * 86_400_000), expiring: false },
    usage_wait_until: null,
    last_error: null,
    ...over,
  })

const parsed = (over: Record<string, unknown> = {}): NfGliaStatus => must(parseGliaStatus(statusJson(over)), 'a parsed status')
const texts = (status: NfGliaStatus, columns = 120, since: number | null = NOW - 86_400_000): string[] => gliaCard(status, NOW, since, columns).map(row => row.text)

describe('reading status.json', () => {
  test('the fields the mod needs, in milliseconds', () => {
    const status = parsed()
    expect(status.host).toBe('lab-pc')
    expect(status.rules.map(rule => [rule.id, rule.runsOn])).toEqual([['intake-qc', 'lab-pc'], ['weekly-digest', null]])
    expect(status.limits[0]).toEqual({ metric: 'usd', max: 10, per: 'week', scope: 'project', onHit: 'pause', used: 3.2, hit: false, rule: null })
    expect(status.recent[3]?.error).toBe('ValueError: no channels')
    expect(status.heartbeat).toBe(NOW - MIN)
  })

  test('a missing, broken or newer file reads as nothing', () => {
    expect(parseGliaStatus(null)).toBe(null)
    expect(parseGliaStatus('{not json')).toBe(null)
    expect(parseGliaStatus(statusJson({ glia_status: 2 }))).toBe(null)
    expect(parseGliaStatus('[]')).toBe(null)
  })
})

describe('the card', () => {
  test('since the last visit, the queue, the rules and the limits', () => {
    const rows = texts(parsed())
    expect(rows[0]).toBe('◌ glia · lab-pc · idle')
    expect(rows).toContain('since your last visit: 2 done · 1 failed · $0.42')
    expect(rows).toContain('queue: 2 ready · 1 settling')
    expect(rows).toContain('rules: 2 active')
    expect(rows).toContain('limits: usd 3.20/10 per week')
    expect(gliaCard(parsed(), NOW, NOW - 86_400_000, 120).find(row => row.text.startsWith('since'))?.tone).toBe('error')
  })

  test('the running job', () => {
    const rows = texts(parsed({ running: { rule: 'intake-qc', unit: 'sourcedata/sub-04/eeg/d.xdf', since: iso(NOW - 12 * MIN), job: 'j4' } }))
    expect(rows[0]).toBe('◌ glia · lab-pc · running')
    expect(rows).toContain('↻ intake-qc on d.xdf · 12 min')
  })

  test('no visit yet counts every recent run; a quiet stretch says so', () => {
    expect(texts(parsed(), 120, null)).toContain('recent runs: 3 done · 1 failed · $0.42')
    expect(texts(parsed(), 120, NOW)).toContain('since your last visit: nothing ran')
  })

  test('variant: not running on this machine', () => {
    const stale = texts(parsed({ service: { installed: true, heartbeat: iso(NOW - ALIVE_MS - 1) } }))
    expect(stale[0]).toBe('◌ glia · lab-pc · not running here')
    expect(stale[1]).toBe('⚠ not running on this machine (installed, no heartbeat) — /neuroflow:glia --install')
    expect(texts(parsed({ service: { installed: false } }))[1]).toBe('⚠ not running on this machine — /neuroflow:glia --install')
    expect(texts(parsed({ machine_on: false }))[1]).toBe('⚠ glia is off on this machine — glia: on in ~/.neuroflow/user.yaml')
  })

  test('variant: a rule changed and paused', () => {
    const rows = texts(parsed({ rules: [{ id: 'intake-qc', state: 'changed', detail: 'x', runs_on: 'lab-pc' }, { id: 'weekly-digest', state: 'active' }] }))
    expect(rows).toContain('⚠ rule intake-qc changed — paused until /neuroflow:glia --approve')
    expect(rows).toContain('rules: 1 changed · 1 active')
  })

  test('variant: the login expires soon, or is gone', () => {
    const soon = texts(parsed({ auth: { logged_in: true, expires_at: iso(NOW + 3 * 86_400_000), expiring: true } }))
    expect(soon).toContain('⚠ login expires in 3 days — claude auth login, or claude setup-token')
    expect(texts(parsed({ auth: { logged_in: false } }))).toContain('⚠ Claude Code is not logged in here — command rules cannot run')
  })

  test('variant: the rules run on another host, so no "not running" warning here', () => {
    const elsewhere = parsed({
      host: 'laptop',
      service: { installed: false },
      rules: [{ id: 'intake-qc', state: 'other-host', detail: 'runs on lab-pc', runs_on: 'lab-pc' }, { id: 'old', state: 'disabled' }],
    })
    const rows = texts(elsewhere)
    expect(rows[0]).toBe('◌ glia · laptop · watching')
    expect(rows).toContain('· runs on lab-pc, not on this machine')
    expect(rows.some(row => row.includes('not running'))).toBe(false)
  })

  test('the kill switch and a usage-limit wait', () => {
    const rows = texts(parsed({ stopped: true, usage_wait_until: iso(NOW + 2 * 3_600_000) }))
    expect(rows[0]).toBe('◌ glia · lab-pc · stopped')
    expect(rows).toContain('⚠ stopped by the kill switch — /neuroflow:glia --resume')
    expect(rows.some(row => row.startsWith("· waiting for the plan's usage limit to reset at "))).toBe(true)
  })

  test('a hit limit is marked', () => {
    const rows = gliaCard(parsed({ limits: [{ metric: 'runs', max: 40, per: 'day', scope: 'rule', on_hit: 'wait', used: 40, hit: true, rule: 'intake-qc' }] }), NOW, null, 120)
    const limit = must(rows.find(row => row.text.startsWith('limits:')), 'the limits row')
    expect(limit).toEqual({ text: 'limits: ⚠ runs 40/40 per day', tone: 'warning' })
  })

  test('every row fits a narrow body, and the card stays short', () => {
    const busy = parsed({
      running: { rule: 'intake-qc', unit: 'sourcedata/sub-04/eeg/a-very-long-recording-name-run-01.xdf', since: iso(NOW) },
      stopped: true,
      machine_on: true,
      rules: [{ id: 'a', state: 'changed' }, { id: 'b', state: 'changed' }, { id: 'c', state: 'active' }],
      auth: { logged_in: true, expires_at: iso(NOW + 86_400_000), expiring: true },
    })
    const narrow = gliaCard(busy, NOW, null, 40)
    expect(narrow.length).toBeLessThanOrEqual(CARD_ROWS)
    for (const row of narrow) expect(cells(row.text)).toBeLessThanOrEqual(40)
    expect(must(narrow[0], 'the header').text).toBe('◌ glia · stopped')
  })

  test('the warnings alone are the variants, in order', () => {
    expect(gliaWarnings(parsed(), NOW)).toEqual([])
  })
})

describe('the band line and the toasts', () => {
  test('a line only while a job runs', () => {
    expect(gliaBandLine(parsed(), NOW, 100)).toBe(null)
    const line = gliaBandLine(parsed({ running: { rule: 'intake-qc', unit: 'sourcedata/sub-04/eeg/d.xdf', since: iso(NOW - 3 * MIN) } }), NOW, 100)
    expect(line).toEqual({ text: '↻ glia: intake-qc on d.xdf · 3 min', tone: 'suggestion' })
  })

  test('each failure once, only after the session started watching', () => {
    const status = parsed()
    expect(newFailures(status, NOW - 2 * 3_600_000, []).map(run => run.job)).toEqual(['j3'])
    expect(newFailures(status, NOW - 2 * 3_600_000, ['j3'])).toEqual([])
    expect(newFailures(status, NOW, [])).toEqual([])
    expect(failureToast(must(status.recent[3], 'the failed run'))).toBe('neuroflow: glia job failed — intake-qc on c.xdf: ValueError: no channels — /neuroflow:glia --logs')
  })
})

// ── in a session ──────────────────────────────────────────────────────────────────────────────

const ROOT = '/work/proj'
const STATUS = `${ROOT}/.neuroflow/glia/local/status.json`
const CONFIG = { [`${ROOT}/.neuroflow/project_config.md`]: '---\nnf_schema: 1\nproject_name: Oddball\nactive_phase: data\n---\n' }
const BAND = {
  plugin: 'neuroflow',
  surface: 'terminal',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 120, scroll: { offset: 0, bodyRows: 12 }, view: {} },
}
const TURN = { reason: 'answer', answer: 'done', durationMs: 1, isAborted: false, turnId: 't1' }

const session = (on: On, store: Record<string, unknown> = {}) => {
  const toasts: string[] = []
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { HOME: '/home/me' })
  mock.store(on, store)
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('ui.toast', ($, e) => {
    toasts.push(JSON.stringify(e))
    return { value: undefined }
  })
  on('ui.status', () => ({ value: undefined }))
  on('ui.render', () => ({ type: 'Text', children: ['(the engine draws its own band)'] }) as never)
  on('turn.complete', () => ({ text: 'done' }))
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
  on('process.run', () => ({ value: { exitCode: 2, stdout: '', stderr: 'not here', isStdoutTruncated: false, isStderrTruncated: false } }))
  return { toasts, clock }
}

describe('glia in a session', () => {
  test('the card shows at the start, above the band, and closes with the first prompt', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    fakeFs(on, { ...CONFIG, [STATUS]: statusJson() }, ROOT)
    session(on, { [visitKey(ROOT)]: NOW - 2 * 3_600_000 - MIN })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    const ui = await $.ui.mount<'terminal', 'AbovePrompt'>(BAND as never)
    const card = lines(await ui.drawn())
    expect(card[0]).toBe('◌ glia · lab-pc · idle')
    // The last visit this machine remembers is later than the seen mark: only the digest and the failure count.
    expect(card).toContain('since your last visit: 1 done · 1 failed · $0.42')
    expect(card[card.length - 1]).toBe('(the engine draws its own band)')
    await $.prompt.submit({ text: 'hello', origin: { kind: 'composer' }, wait: false } as never)
    expect(lines(await ui.drawn())).toEqual(['(the engine draws its own band)'])
    await ui.unmount()
  })

  test('a running job is a band line; a failure while the session is open is a toast, once', { options: { runtime: 'observe' } }, async ($, on) => {
    const running = { running: { rule: 'intake-qc', unit: 'sourcedata/sub-04/eeg/d.xdf', since: iso(NOW - 5 * MIN), job: 'j4' } }
    const fs = fakeFs(on, { ...CONFIG, [STATUS]: statusJson(running) }, ROOT)
    const { toasts, clock } = session(on)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await $.prompt.submit({ text: 'hello', origin: { kind: 'composer' }, wait: false } as never)
    const ui = await $.ui.mount<'terminal', 'AbovePrompt'>(BAND as never)
    expect(lines(await ui.drawn())[0]).toBe('↻ glia: intake-qc on d.xdf · 5 min')
    expect(toasts).toEqual([])
    // The job fails; the next poll reads it.
    const failed = JSON.parse(statusJson()) as { recent: unknown[] }
    failed.recent.push({ at: iso(NOW + MIN), rule: 'intake-qc', unit: 'sourcedata/sub-04/eeg/d.xdf', job: 'j4', status: 'failed', usd: 0, error: 'exit code 1' })
    fs.files[STATUS] = JSON.stringify(failed)
    await clock.advance(POLL_MS)
    expect(toasts.join(' ')).toContain('glia job failed — intake-qc on d.xdf: exit code 1')
    expect(lines(await ui.drawn())).toEqual(['(the engine draws its own band)'])
    await $.turn.complete(TURN as never)
    await clock.advance(POLL_MS)
    expect(toasts.filter(t => t.includes('glia')).length).toBe(1)  // the test raises no prompt.compose (#295's toast)
    await ui.unmount()
  })

  test('without status.json, with the band off, or headless: nothing', { options: { runtime: 'observe', band: 'off' } }, async ($, on) => {
    fakeFs(on, { ...CONFIG, [STATUS]: statusJson() }, ROOT)
    session(on)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    const ui = await $.ui.mount<'terminal', 'AbovePrompt'>(BAND as never)
    expect(lines(await ui.drawn()).some(line => line.includes('glia'))).toBe(false)
    await ui.unmount()
  })

  test('a project without glia draws only the band', { options: { runtime: 'observe' } }, async ($, on) => {
    fakeFs(on, CONFIG, ROOT)
    session(on)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    const ui = await $.ui.mount<'terminal', 'AbovePrompt'>(BAND as never)
    expect(lines(await ui.drawn()).some(line => line.includes('glia'))).toBe(false)
    await ui.unmount()
  })
})
