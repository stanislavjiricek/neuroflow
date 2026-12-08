// The nf-glia pane (/neuroflow:glia with no flags) and the band's warning when the person edits a file a running glia
// job processes (neuroflow-core → glia; skills/phase-glia).
import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import { GLIA_PANE, visitKey } from '../features/glia'
import { POLL_MS, duration, jobResult, jobRow, limitRow, logTail, parseGliaPane, parseRuleDefs, queueRow, ruleRow, touchesJob } from '../lib/glia'
import { VIEW_KEYS } from '../lib/keys'
import { buttons, keyProblems, lines } from './drawn'
import { fakeFs } from './fakefs'
import { must } from './strict'

const NOW = Date.UTC(2026, 10, 25, 12, 0)
const MIN = 60_000
const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
const hhmm = (ms: number): string => `${String(new Date(ms).getHours()).padStart(2, '0')}:${String(new Date(ms).getMinutes()).padStart(2, '0')}`

const RULES = JSON.stringify({
  glia_schema: 1,
  rules: [
    { id: 'intake-qc', enabled: true, watch: 'sourcedata', pattern: 'sub-*/ses-*/eeg/*.xdf', run: { script: 'scripts/qc/intake_qc.py', args: ['{file}'] }, limits: [{ metric: 'runs', max: 40, per: 'day' }] },
    { id: 'weekly-digest', enabled: false, schedule: { every: 'week', weekday: 'mon', at: '09:00' }, run: { command: '/neuroflow:write-report', prompt: 'digest' } },
  ],
})

/** What `glia.py status --json` prints; `over` replaces top-level keys. */
const statusOut = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    glia_status: 1,
    written_at: iso(NOW),
    host: 'lab-pc',
    machine_on: true,
    service: { installed: true, kind: 'systemd', running: true, heartbeat: iso(NOW - MIN) },
    stopped: false,
    machine_paused: null,
    project_paused: null,
    running: null,
    queue: [
      { rule: 'intake-qc', unit: 'sourcedata/sub-05/ses-01/eeg/e.xdf', ready: true },
      { rule: 'intake-qc', unit: 'sourcedata/sub-06/ses-01/eeg/f.xdf', ready: false, settles: iso(NOW + 5 * MIN) },
    ],
    queued: 1,
    settling: 1,
    rules: [
      { id: 'intake-qc', state: 'active', detail: '', runs_on: 'lab-pc', kind: 'watch', run: 'script' },
      { id: 'weekly-digest', state: 'disabled', detail: 'enabled: false', runs_on: null, kind: 'schedule', run: 'command' },
    ],
    limits: [{ metric: 'usd', max: 10, per: 'week', scope: 'project', on_hit: 'pause', used: 3.2, hit: false, rule: null, source: 'rules.json' }],
    recent: [
      { at: iso(NOW - 3 * 3_600_000), rule: 'intake-qc', unit: 'sourcedata/sub-02/ses-01/eeg/b.xdf', job: 'j1', status: 'done', usd: 0, turns: 0, minutes: 2.4 },
      { at: iso(NOW - 3_600_000), rule: 'intake-qc', unit: 'sourcedata/sub-03/ses-01/eeg/c.xdf', job: 'j3', status: 'failed', usd: 0, minutes: 0.5, error: 'ValueError: no channels' },
    ],
    seen_at: null,
    since_seen: { done: 1, failed: 1, usd: 0 },
    auth: { logged_in: true, expiring: false },
    usage_wait_until: null,
    attention: ['1 failed run(s) since you last looked — /neuroflow:glia --logs'],
    ...over,
  })

describe('the pane\'s rows', () => {
  test('rules from rules.json: on or off, the watch and pattern or schedule, the recipe, the rule\'s limits', () => {
    const defs = parseRuleDefs(RULES)
    expect(defs['intake-qc']).toEqual({ enabled: true, trigger: 'watch sourcedata · sub-*/ses-*/eeg/*.xdf', recipe: 'script scripts/qc/intake_qc.py', script: 'scripts/qc/intake_qc.py', limits: ['runs 40 per day'] })
    expect(defs['weekly-digest']?.trigger).toBe('every week mon at 09:00')
    expect(defs['weekly-digest']?.recipe).toBe('claude /neuroflow:write-report')
    expect(parseRuleDefs('not json')).toEqual({})
    const pane = must(parseGliaPane(statusOut(), RULES, NOW), 'the pane')
    const [qc, digest] = pane.rules
    expect(ruleRow(must(qc, 'a rule'), false)).toEqual({ head: '● on  intake-qc · active · watch sourcedata · sub-*/ses-*/eeg/*.xdf → script scripts/qc/intake_qc.py · runs 40 per day', more: '' })
    expect(ruleRow(must(digest, 'a rule'), true)).toEqual({ head: '○ off weekly-digest · disabled (enabled: false)', more: 'every week mon at 09:00 → claude /neuroflow:write-report' })
  })

  test('queue, recent jobs newest first, limits in numbers, what needs a person', () => {
    const pane = must(parseGliaPane(statusOut(), RULES, NOW), 'the pane')
    expect(pane.queue.map(queueRow)).toEqual(['· intake-qc  e.xdf  ready', `· intake-qc  f.xdf  settling until ${hhmm(NOW + 5 * MIN)}`])
    expect(pane.runs.map(job => job.job)).toEqual(['j3', 'j1'])
    expect(jobRow(must(pane.runs[0], 'a job'))).toBe(`${hhmm(NOW - 3_600_000)}  c.xdf  ✖ failed  under 1 min`)
    expect(jobRow(must(pane.runs[1], 'a job'))).toBe(`${hhmm(NOW - 3 * 3_600_000)}  b.xdf  ✔ done  2 min`)
    expect(limitRow(must(pane.status.limits[0], 'a limit'))).toBe('usd 3.20/10 per week · 32% · project, pause')
    expect(limitRow({ metric: 'runs', max: 40, per: 'day', scope: 'rule', onHit: 'wait', used: 40, hit: true, rule: 'intake-qc' })).toBe('⚠ runs 40/40 per day · 100% · rule intake-qc, wait · hit')
    expect(pane.attention).toEqual(['1 failed run(s) since you last looked — /neuroflow:glia --logs'])
    expect([jobResult('limit').word, jobResult('usage-limit').word, jobResult('waiting').glyph]).toEqual(['limit', 'usage limit', '·'])
    expect(jobResult('recovered')).toEqual({ glyph: '⚠', word: 'recovered by Claude · review', tone: 'warning' })  // #299
    expect([duration(null), duration(75)]).toEqual(['', '1 h 15 min'])
    // Not a glia project (no rules.json): glia.py answers without a status, and the prose says so.
    expect(parseGliaPane(JSON.stringify({ rule_errors: ['no .neuroflow/glia/rules.json'] }), null, NOW)).toBe(null)
    expect(logTail(JSON.stringify({ job: 'j3', log: 'a\n\nb\r\nc\n' }), 2)).toEqual(['b', 'c'])
    expect(logTail('nope')).toBe(null)
  })

  test('an edit touches a job: its file, a file in its folder, its recipe\'s script', () => {
    const running = { unit: 'sourcedata/sub-04/ses-01/eeg' }
    expect(touchesJob('sourcedata/sub-04/ses-01/eeg/d.xdf', running, null)).toBe(true)
    expect(touchesJob('sourcedata/sub-04/ses-01/eeg', running, null)).toBe(true)
    expect(touchesJob('sourcedata/sub-04/ses-01/eeg2/d.xdf', running, null)).toBe(false)
    expect(touchesJob('scripts/qc/intake_qc.py', running, './scripts/qc/intake_qc.py')).toBe(true)
    expect(touchesJob('analysis/plan.md', running, 'scripts/qc/intake_qc.py')).toBe(false)
  })
})

const ROOT = '/work/proj'
const STATUS = `${ROOT}/.neuroflow/glia/local/status.json`
const FILES: Record<string, string> = {
  [`${ROOT}/.neuroflow/project_config.md`]: '---\nnf_schema: 1\nproject_name: Oddball\nactive_phase: data\n---\n',
  [`${ROOT}/.neuroflow/glia/rules.json`]: RULES,
}
const done = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
const BAND = {
  plugin: 'neuroflow', surface: 'terminal', component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 160, scroll: { offset: 0, bodyRows: 12 }, view: {} },
}
const pane = (bodyColumns: number, isFocused = true, rows = 40) => ({
  plugin: 'neuroflow', surface: 'terminal', component: 'Pane', requestId: GLIA_PANE,
  props: { title: 'glia', isFocused, bodyColumns, placement: 'inline', scroll: { offset: 0, bodyRows: 30 }, view: {} },
  viewport: { rows, columns: bodyColumns + 4 },
})

const session = (on: On, out: () => string, files: Record<string, string> = FILES) => {
  const fs = fakeFs(on, files, ROOT)
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { HOME: '/home/me' })
  mock.store(on, { [visitKey(ROOT)]: NOW - 86_400_000 })
  const seen = { scripts: [] as string[][], filled: [] as string[], ran: [] as string[], opens: [] as { id: string; focus?: boolean }[] }
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('ui.open', ($, e) => {
    seen.opens.push(e as never)
    return { value: { isPlaced: true } }
  })
  on('ui.close', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.focus', () => ({}))
  on('ui.focus', { plugin: '*' } as never, () => ({}))
  on('ui.render', () => ({ type: 'Text', children: ['(the engine draws its own band)'] }) as never)
  on('turn.complete', () => ({ text: 'done' }))
  on('tool.call', () => ({ result: 'written', text: 'ok' }))
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
  on('command.run', ($, e) => {
    seen.ran.push(`${e.command} ${e.args}`.trim())
    return { text: '', ref: 1 }
  })
  on('prompt.fill', ($, e) => {
    seen.filled.push(e.text)
    return { isFilled: true, text: e.text, cursor: e.text.length }
  })
  on('process.run', ($, e) => {
    const argv = (e as unknown as { argv: string[] }).argv
    const at = argv.findIndex(arg => /glia\.py$/.test(arg))
    if (at < 0) return done('', 2)
    const args = argv.slice(at + 1)
    seen.scripts.push(args)
    if (args[0] === 'logs') return done(JSON.stringify({ job: args[1], log: 'loading c.xdf\nTraceback (most recent call last):\nValueError: no channels\n' }))
    return done(out(), 1)
  })
  return { ...seen, fs, clock }
}

describe('the nf-glia pane', () => {
  test('/neuroflow:glia opens it from glia.py status: rules, queue, recent jobs, limits; Enter shows a job with its log', { options: { runtime: 'observe' } }, async ($, on) => {
    const { scripts, filled, ran, opens, clock } = session(on, () => statusOut())
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    const answer = await $.command.run({ command: 'neuroflow:glia', args: '' } as never)
    expect(answer.text).toContain('glia open')
    expect(ran).toEqual([])
    // As the prose's status does: the runs since the person last looked, then marked seen.
    expect(scripts).toEqual([['status', '--since-seen', '--project', ROOT, '--json']])
    expect(opens.at(-1)).toMatchObject({ id: GLIA_PANE, focus: true })
    await clock.advance(500)
    const ui = await $.ui.mount(pane(120) as never)
    const tree = await ui.drawn()
    const drawn = lines(tree)
    expect(keyProblems(tree, 'glia')).toEqual([])
    expect(drawn[0]).toBe('◌ glia')
    expect(drawn).toContain('lab-pc · idle')
    expect(drawn).toContain('⚠ 1 failed run(s) since you last looked — /neuroflow:glia --logs')
    for (const label of ['RULES 2', 'QUEUE 2', 'RECENT 2', 'LIMITS 1']) expect(drawn).toContain(label)
    expect(drawn).toContain('● on  intake-qc · active · watch sourcedata · sub-*/ses-*/eeg/*.xdf → script scripts/qc/intake_qc.py · runs 40 per day')
    expect(drawn).toContain('· intake-qc  e.xdf  ready')
    expect(drawn).toContain('  usd 3.20/10 per week · 32% · project, pause')
    const jobs = buttons(tree).filter(button => button.key.startsWith('nf-glia-job-'))
    expect(jobs.map(button => button.label)).toEqual([`  ${hhmm(NOW - 3_600_000)}  c.xdf  ✖ failed  under 1 min`, `  ${hhmm(NOW - 3 * 3_600_000)}  b.xdf  ✔ done  2 min`])
    // No rule waits for an approval: pause and logs, no approve.
    expect(buttons(tree).filter(button => button.hotkey === undefined && !button.key.startsWith('nf-glia-job-')).map(button => button.label)).toEqual(['pause', 'logs'])
    await ui.press({ key: 'nf-glia-down' })
    await ui.press({ key: 'nf-glia-job-j3' })
    const shown = lines(await ui.drawn())
    expect(shown).toContain('JOB j3')
    expect(shown).toContain('  intake-qc on sourcedata/sub-03/ses-01/eeg/c.xdf')
    expect(shown).toContain('  error: ValueError: no channels')
    expect(shown).toContain('  ValueError: no channels')
    expect(scripts.at(-1)).toEqual(['logs', 'j3', '--project', ROOT, '--json'])
    expect(buttons(await ui.drawn()).find(button => button.key === 'nf-glia-job-j3')?.label.startsWith('▸')).toBe(true)
    await ui.press({ key: 'nf-glia-hide' })
    expect(lines(await ui.drawn())).not.toContain('JOB j3')
    // Pause and logs only put the /neuroflow:glia command in the prompt; the person sends it.
    await clock.advance(500)
    await ui.press({ key: 'nf-glia-pause' })
    await clock.advance(500)
    await ui.press({ key: 'nf-glia-logs' })
    expect(filled).toEqual(['/neuroflow:glia --pause', '/neuroflow:glia --logs'])
    // r asks glia.py again, without marking anything seen.
    await clock.advance(500)
    await ui.press({ key: 'nf-glia-reread' })
    expect(scripts.at(-1)).toEqual(['status', '--project', ROOT, '--json'])
    expect(ran).toEqual([])
    await ui.unmount()
  })

  test('a changed rule offers approve; a paused project offers resume; narrow and short it still fits', { options: { runtime: 'observe' } }, async ($, on) => {
    const { filled, clock } = session(on, () => statusOut({ project_paused: 'by the person', rules: [{ id: 'intake-qc', state: 'changed', detail: 'rules.json changed' }] }))
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await $.command.run({ command: 'neuroflow:glia', args: '' } as never)
    await clock.advance(500)
    const ui = await $.ui.mount(pane(48, true, 24) as never)
    const tree = await ui.drawn()
    expect(buttons(tree).filter(button => button.hotkey === undefined && !button.key.startsWith('nf-glia-job-')).map(button => button.label)).toEqual(['resume', 'approve', 'logs'])
    for (const text of lines(tree)) expect(text.length).toBeLessThanOrEqual(48)
    await ui.press({ key: 'nf-glia-approve' })
    expect(filled).toEqual(['/neuroflow:glia --approve'])
    expect(VIEW_KEYS.glia).toEqual({ j: 'down', k: 'up', r: 'reread', q: 'close', x: 'cancel' })
    await ui.unmount()
  })

  test('any flag, or a project without glia, runs the prose', { options: { runtime: 'observe' } }, async ($, on) => {
    const { ran, opens } = session(on, () => JSON.stringify({ rule_errors: ['no .neuroflow/glia/rules.json'], attention: ['glia is not set up in this project — /neuroflow:glia --add'] }))
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await $.command.run({ command: 'neuroflow:glia', args: '--logs' } as never)
    await $.command.run({ command: 'neuroflow:glia', args: '' } as never)
    expect(ran).toEqual(['neuroflow:glia --logs', 'neuroflow:glia'])
    expect(opens).toEqual([])
  })
})

describe('an edit of what a running job processes', () => {
  const running = { rule: 'intake-qc', unit: 'sourcedata/sub-04/ses-01/eeg/d.xdf', since: iso(NOW - 2 * MIN), job: 'j4' }

  test('the band warns while that job runs; an edit elsewhere says nothing', { options: { runtime: 'observe' } }, async ($, on) => {
    const { fs, clock } = session(on, () => statusOut(), { ...FILES, [STATUS]: statusOut({ running }) })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await $.prompt.submit({ text: 'hello', origin: { kind: 'composer' }, wait: false } as never)
    const ui = await $.ui.mount(BAND as never)
    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/analysis/plan.md`, content: 'x' } as never)
    expect(lines(await ui.drawn()).some(line => line.startsWith('⚠ you edited'))).toBe(false)
    await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/scripts/qc/intake_qc.py`, old_string: 'a', new_string: 'b' } as never)
    expect(lines(await ui.drawn())[0]).toBe("⚠ you edited scripts/qc/intake_qc.py while glia's intake-qc job processes it — check its result: /neuroflow:glia")
    await $.tool.call({ tool: 'Write', file_path: `${ROOT}/sourcedata/sub-04/ses-01/eeg/d.xdf`, content: 'x' } as never)
    expect(lines(await ui.drawn())[0]).toContain('you edited sourcedata/sub-04/ses-01/eeg/d.xdf')
    // The job ends: the next read of status.json takes the warning away.
    fs.files[STATUS] = statusOut()
    await clock.advance(POLL_MS)
    expect(lines(await ui.drawn()).some(line => line.startsWith('⚠ you edited'))).toBe(false)
    await ui.unmount()
  })
})
