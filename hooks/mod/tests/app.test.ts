// The neuroflow app in the mod (commands/app.md): /neuroflow:app answered in code through app.py, and the bridge —
// requests the app appends to ~/.neuroflow/app/requests.jsonl, offered on the band, taken or dismissed there.
// Every file here is the in-memory one of fakefs/memio: the real ~/.neuroflow is never read, and no server starts.
import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import { AUTO_MAX_AGE_MS, BRIDGE_POLL_MS, REQUEST_MAX_AGE_MS, SESSION_FRESH_MS, appAnswer, appArgs, appMode, autoRequest, foldRequests, heartbeatPath, heartbeatText, isAutoCommand, isSessionId, markRequest, offeredRequest, pendingRequests, requestText, sessionEndArgs, statusLine } from '../lib/app'
import type { ScriptRun } from '../lib/scripts'
import { buttons, keyProblems, lines } from './drawn'
import { fakeFs } from './fakefs'
import type { FakeFs } from './fakefs'
import { memIo } from './memio'
import { must, typed } from './strict'

const HOME = '/home/me'
const ROOT = '/work/proj'
const REQUESTS = `${HOME}/.neuroflow/app/requests.jsonl`
const SESSION = 'b3c1f0e2-1d2c-4a5b-9e8f-7a6b5c4d3e2f'
const HEARTBEAT = `${HOME}/.neuroflow/app/sessions/${SESSION}.json`
const NOW = new Date(2026, 10, 27, 10, 0).getTime()
const iso = (ms: number): string => new Date(ms).toISOString()
const MIN = 60_000

const pending = (id: string, command: string, project: string | null, at = NOW - MIN): string =>
  JSON.stringify({ id, at: iso(at), command, context: 'c-1', project, status: 'pending' })

const ran = (over: Partial<ScriptRun>): ScriptRun => ({ ok: false, exitCode: 0, stdout: '', stderr: '', python: 'python', ...over })

describe('/neuroflow:app in code', () => {
  test('no flag, --screen, --status and --stop are answered in code; --remote and anything else go to the prose', () => {
    expect(['', '  ', '--screen', '--status', '--stop', '--remote', '--status --stop', 'open', '--offline'].map(appMode)).toEqual(['open', 'open', 'screen', 'status', 'stop', null, null, null, 'offline'])
    expect(appArgs('offline', '/work/proj')).toEqual(['open', '--root', '/work/proj', '--offline', '--json'])
    expect(appArgs('open', 'C:/Work/Proj')).toEqual(['open', '--root', 'C:/Work/Proj', '--json'])
    expect(appArgs('screen', '/work/proj')).toEqual(['open', '--root', '/work/proj', '--screen', '--json'])
    expect(appArgs('status', '/x')).toEqual(['status', '--json'])
    expect(appArgs('stop', '/x')).toEqual(['stop', '--json'])
  })

  test('each state has a glyph and a word: open, running and stopped ✔, not running ○, every error ✖ with its fix', () => {
    const url = 'http://127.0.0.1:47820/auth?t=abc&ctx=c-1'
    expect(appAnswer('open', ran({ exitCode: 0, stdout: JSON.stringify({ url, port: 47820, started: true }) }))).toBe(`✔ app open (port 47820, started): ${url}`)
    expect(appAnswer('open', ran({ exitCode: 0, stdout: JSON.stringify({ url, port: 47821, started: false }) }))).toBe(`✔ app open (port 47821): ${url}`)
    expect(appAnswer('screen', ran({ exitCode: 0, stdout: JSON.stringify({ url, port: 47820, started: false }) }))).toBe(`✔ app open as a shared screen (port 47820): ${url}`)
    expect(appAnswer('offline', ran({ exitCode: 0, stdout: JSON.stringify({ url, port: 47820, started: true }) }))).toBe(`✔ app open offline: nothing is pulled or sent until you go online (port 47820, started): ${url}`)
    expect(appAnswer('open', ran({ exitCode: 2, stderr: 'app: the server did not start — see /home/me/.neuroflow/app/server.log\n' })))
      .toBe('✖ app did not start: the server did not start — see /home/me/.neuroflow/app/server.log — its last lines say why; the usual causes are Python older than 3.10 or a home folder that cannot be written')
    expect(appAnswer('open', ran({ exitCode: 2, stderr: 'app: [Errno 13] Permission denied' }))).toBe('✖ app did not open: [Errno 13] Permission denied — /neuroflow:app --status says whether a server runs')
    expect(appAnswer('open', ran({ exitCode: 2, python: null, stderr: 'no Python interpreter found' }))).toBe('✖ app: no Python found — install Python 3.10 or newer (python.org), then run /neuroflow:app again')
    expect(appAnswer('status', ran({ exitCode: 0, stdout: JSON.stringify({ running: true, pid: 4242, port: 47820, version: '0.2.32', clients: 1 }) })))
      .toBe('✔ app running on port 47820 (process 4242, neuroflow 0.2.32, 1 window open)')
    expect(appAnswer('status', ran({ exitCode: 1, stdout: JSON.stringify({ running: false }) }))).toBe('○ app not running — /neuroflow:app starts it')
    expect(appAnswer('stop', ran({ exitCode: 0, stdout: JSON.stringify({ stopped: true, pid: 4242 }) }))).toBe('✔ app stopped')
    expect(appAnswer('stop', ran({ exitCode: 1, stdout: JSON.stringify({ stopped: false, running: false }) }))).toBe('○ app was not running')
    expect(appAnswer('stop', ran({ exitCode: 2, stdout: JSON.stringify({ stopped: false, pid: 4242 }) })))
      .toBe('✖ app did not stop: process 4242 is still running — end it by hand (taskkill /PID 4242 /F on Windows, kill 4242 elsewhere)')
  })
})

describe('requests.jsonl', () => {
  test('a request\'s last line is its state; a line that is not a request is skipped', () => {
    const text = [pending('r-1', '/neuroflow:tasks', ROOT), 'not json', '[1]', JSON.stringify({ id: 'r-1', status: 'taken', by: 'mod' }), pending('r-2', '/neuroflow:wiki', null)].join('\n')
    const rows = foldRequests(text)
    expect([...rows.keys()]).toEqual(['r-1', 'r-2'])
    expect(must(rows.get('r-1')).status).toBe('taken')
    expect(must(rows.get('r-1')).command).toBe('/neuroflow:tasks')
    expect(foldRequests(null).size).toBe(0)
  })

  test('offered: pending, for this project in either spelling or for none, a one-line command, within a day — newest first', () => {
    const text = [
      pending('r-old', '/neuroflow:tasks', ROOT, NOW - REQUEST_MAX_AGE_MS - MIN),
      pending('r-other', '/neuroflow:tasks', '/work/other'),
      pending('r-win', '/neuroflow:meeting --prepare lab', 'C:\\Work\\Proj', NOW - 5 * MIN),
      pending('r-none', '/neuroflow:wiki', null, NOW - 2 * MIN),
      pending('r-here', '/neuroflow:tasks --level hive', ROOT, NOW - 3 * MIN),
      pending('r-bad', 'rm -rf /', ROOT),
      pending('r-done', '/neuroflow:paper', ROOT),
      JSON.stringify({ id: 'r-done', status: 'dismissed' }),
    ].join('\n')
    expect(pendingRequests(text, ROOT, NOW).map(request => request.id)).toEqual(['r-none', 'r-here'])
    expect(pendingRequests(text, 'C:/Work/Proj', NOW).map(request => request.id)).toEqual(['r-none', 'r-win'])
    const offered = offeredRequest(pendingRequests(text, ROOT, NOW), ['r-none'])
    expect(offered.request?.id).toBe('r-here')
    expect(offered.more).toBe(0)
    expect(requestText(must(offered.request), 2)).toBe('app asks: /neuroflow:tasks --level hive (+2)')
  })

  test('the mod records the new status through app.py mark, which appends under the server\'s lock', async () => {
    const before = `${pending('r-1', '/neuroflow:tasks', ROOT)}\n`
    const io = memIo({ [REQUESTS]: before }, { home: HOME, now: NOW, run: argv => {
      // app.py mark, as the real script does: one line appended; exit 1 for a request no longer in the file.
      const id = must(argv[argv.indexOf('--id') + 1])
      const status = must(argv[argv.indexOf('--status') + 1]) as 'taken' | 'dismissed'
      if (!(io.files[REQUESTS] ?? '').includes(`"id":"${id}"`)) return { exitCode: 1, stdout: '{"marked": false}', stderr: '' }
      io.files[REQUESTS] = `${io.files[REQUESTS] ?? ''}${statusLine(id, status, NOW)}\n`
      return { exitCode: 0, stdout: '{"marked": true}', stderr: '' }
    } })
    expect(await markRequest(io, HOME, 'r-1', 'taken')).toBe('written')
    const call = must(io.ran.find(argv => argv.includes('mark')))
    expect(call.some(part => /phase-app[\\/]scripts[\\/]app\.py$/.test(part))).toBe(true)
    expect(call.slice(call.indexOf('mark'))).toEqual(['mark', '--id', 'r-1', '--status', 'taken', '--by', 'mod', '--home', HOME, '--json'])
    expect(io.files[REQUESTS]).toBe(`${before}${statusLine('r-1', 'taken', NOW)}\n`)
    expect(await markRequest(io, HOME, 'r-gone', 'dismissed')).toBe('present')
    expect(JSON.parse(statusLine('r-1', 'dismissed', NOW))).toEqual({ id: 'r-1', at: iso(NOW), status: 'dismissed', by: 'mod' })
    expect(pendingRequests(io.files[REQUESTS] ?? null, ROOT, NOW)).toEqual([])
  })
})

// ── in a session ─────────────────────────────────────────────────────────────────────────────────

const FILES: Record<string, string> = {
  [`${ROOT}/.neuroflow/project_config.md`]: '---\nnf_schema: 1\nproject_name: Oddball\nactive_phase: data\n---\n',
}
const BAND = { plugin: 'neuroflow', surface: 'terminal', component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, maxRows: 4, bodyColumns: 140, scroll: { offset: 0, bodyRows: 4 }, view: {} } }
const TURN = { reason: 'answer', answer: 'done', durationMs: 1, isAborted: false, turnId: 't1' }

type Seen = { fs: FakeFs; clock: ReturnType<typeof mock.clock>; toasts: string[]; filled: string[]; prose: string[]; scripts: string[][]; submitted: string[] }

/** A project, requests.jsonl as given, app.py answering `answer`, and what goes into the prompt, the prose and the toasts. */
const setUp = (on: On, requests: string | null, answer: { exitCode: number; stdout: string; stderr?: string } = { exitCode: 0, stdout: '{}' }, store: Record<string, unknown> = {}): Seen => {
  const fs = fakeFs(on, requests === null ? FILES : { ...FILES, [REQUESTS]: requests }, ROOT)
  mock.env(on, { HOME })
  mock.store(on, store)
  const seen: Seen = { fs, clock: mock.clock(on, { now: NOW }), toasts: [], filled: [], prose: [], scripts: [], submitted: [] }
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: SESSION }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.focus', () => ({}))
  on('ui.toast', ($, e) => {
    seen.toasts.push(String((e as unknown as { text: string }).text))
    return { value: undefined }
  })
  on('prompt.fill', ($, e) => {
    seen.filled.push(e.text)
    return { isFilled: true, text: e.text, cursor: e.text.length }
  })
  on('prompt.submit', ($, e) => {
    seen.submitted.push(e.text)
    return { text: e.text }
  })
  on('command.run', ($, e) => {
    seen.prose.push(`${e.command} ${e.args}`.trim())
    return { text: 'prose' }
  })
  on('process.run', ($, e) => {
    const argv = [...(e as unknown as { argv: string[] }).argv]
    seen.scripts.push(argv)
    const isApp = argv.some(part => /phase-app[\\/]scripts[\\/]app\.py$/.test(part))
    if (isApp && argv.includes('session-end')) {
      // app.py session-end: the heartbeat goes, as the real script removes it.
      delete fs.files[HEARTBEAT]
      return { value: { exitCode: 0, stdout: '{"removed": true}', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (isApp && argv.includes('mark')) {
      // app.py mark: the status line appended under the server's lock, as the real script does.
      const id = must(argv[argv.indexOf('--id') + 1])
      const status = must(argv[argv.indexOf('--status') + 1]) as 'taken' | 'dismissed'
      // --if-pending: only while the request's last line is still pending (another session may have claimed it)
      if (argv.includes('--if-pending') && foldRequests(fs.files[REQUESTS] ?? null).get(id)?.status !== 'pending') {
        return { value: { exitCode: 1, stdout: '{"marked": false, "why": "settled"}', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
      }
      fs.files[REQUESTS] = `${fs.files[REQUESTS] ?? ''}${statusLine(id, status, NOW)}\n`
      return { value: { exitCode: 0, stdout: '{"marked": true}', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    return { value: isApp ? { exitCode: answer.exitCode, stdout: answer.stdout, stderr: answer.stderr ?? '', isStdoutTruncated: false, isStderrTruncated: false } : { exitCode: 2, stdout: '', stderr: 'no such script', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'done' }))
  // What the engine draws where the mod's band draws nothing.
  on('ui.render', () => ({ type: 'Text', children: ['(the engine draws its own band)'] }) as never)
  return seen
}

/** The band's rows and keys as drawn now. */
const band = async ($: { ui: { mount: (input: never) => Promise<{ drawn: () => Promise<unknown>; unmount: () => Promise<void> }> } }) => {
  const ui = await $.ui.mount(BAND as never)
  const tree = await ui.drawn()
  await ui.unmount()
  return { rows: lines(tree), keys: buttons(tree), tree }
}

describe('/neuroflow:app in a session', () => {
  test('a bare /neuroflow:app runs app.py open for the working folder and answers with the URL: no model turn', { options: { runtime: 'observe' } }, async ($, on) => {
    const url = 'http://127.0.0.1:47820/auth?t=abc&ctx=c-1'
    const seen = setUp(on, null, { exitCode: 0, stdout: JSON.stringify({ url, port: 47820, pid: 7, started: true }) })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    const answer = await $.command.run({ command: 'neuroflow:app', args: '', ...typed } as never)
    expect(answer.text).toBe(`✔ app open (port 47820, started): ${url}`)
    expect(seen.prose).toEqual([])
    const call = must(seen.scripts.find(argv => argv.some(part => /app\.py$/.test(part))), 'the app.py call')
    expect(call.slice(-4)).toEqual(['open', '--root', ROOT, '--json'])
  })

  test('--status, --stop and --screen are answered in code; --remote reaches the prose', { options: { runtime: 'observe' } }, async ($, on) => {
    const seen = setUp(on, null, { exitCode: 1, stdout: JSON.stringify({ running: false }) })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    expect((await $.command.run({ command: 'neuroflow:app', args: '--status', ...typed } as never)).text).toBe('○ app not running — /neuroflow:app starts it')
    expect((await $.command.run({ command: 'neuroflow:app', args: '--stop', ...typed } as never)).text).toBe('○ app was not running')
    expect((await $.command.run({ command: 'neuroflow:app', args: '--screen', ...typed } as never)).text).toMatch(/^✖ app did not open/)
    expect((await $.command.run({ command: 'neuroflow:app', args: '--remote', ...typed } as never)).text).toBe('prose')
    expect(seen.prose).toEqual(['neuroflow:app --remote'])
    const modes = seen.scripts.filter(argv => argv.some(part => /app\.py$/.test(part))).map(argv => argv.slice(argv.findIndex(part => /app\.py$/.test(part)) + 1).join(' '))
    expect(modes).toEqual(['status --json', 'stop --json', `open --root ${ROOT} --screen --json`])
  })
})

describe('the bridge on the band', () => {
  test('the newest request for this project shows as the session starts; Enter puts it in the prompt and marks it taken', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const text = `${pending('r-1', '/neuroflow:wiki', null, NOW - 4 * MIN)}\n${pending('r-2', '/neuroflow:tasks --level hive', ROOT)}\n`
    const seen = setUp(on, text)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    const ui = await $.ui.mount(BAND as never)
    const tree = await ui.drawn()
    expect(lines(tree).slice(0, 2)).toEqual(['◌', 'app asks: /neuroflow:tasks --level hive (+1)'])
    expect(buttons(tree).map(button => (button.hotkey === undefined ? button.label : `${button.hotkey}: ${button.label}`))).toEqual(['Enter: run', 'x: dismiss'])
    // The ring starts on Enter when the band takes the keys: it only fills the prompt.
    expect(buttons(tree).filter(button => button.autoFocus).map(button => button.key)).toEqual(['nf-app-take'])
    expect(keyProblems(tree, 'band')).toEqual([])
    await ui.press({ key: 'nf-app-take' })
    expect(seen.filled).toEqual(['/neuroflow:tasks --level hive'])
    expect(seen.prose).toEqual([])
    expect(seen.toasts).toEqual(['neuroflow: /neuroflow:tasks --level hive from the app is in the prompt — Esc, then Enter sends it'])
    const last = must((seen.fs.files[REQUESTS] ?? '').trim().split('\n').pop())
    expect(JSON.parse(last)).toMatchObject({ id: 'r-2', status: 'taken', by: 'mod' })
    // The next one waits behind it; x dismisses it, with nothing in the prompt.
    expect(lines(await ui.drawn())[1]).toBe('app asks: /neuroflow:wiki')
    await ui.press({ key: 'nf-app-dismiss' })
    expect(seen.filled).toEqual(['/neuroflow:tasks --level hive'])
    expect(JSON.parse(must((seen.fs.files[REQUESTS] ?? '').trim().split('\n').pop()))).toMatchObject({ id: 'r-1', status: 'dismissed' })
    expect(lines(await ui.drawn()).some(row => row.startsWith('app asks'))).toBe(false)
    await ui.unmount()
  })

  test('a request the app sends later appears within 5 s with nobody typing, and not while a turn runs', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, null)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    expect((await band($)).rows.some(row => row.startsWith('app asks'))).toBe(false)
    seen.fs.files[REQUESTS] = `${pending('r-1', '/neuroflow:meeting --prepare lab', ROOT, NOW)}\n`
    await seen.clock.advance(BRIDGE_POLL_MS)
    expect((await band($)).rows).toContain('app asks: /neuroflow:meeting --prepare lab')
    // While a model turn runs, the look waits; the turn's end looks at once.
    await $.turn.start({ text: 'hello', turnId: 't1' } as never)
    seen.fs.files[REQUESTS] += `${pending('r-2', '/neuroflow:tasks', ROOT, NOW + BRIDGE_POLL_MS)}\n`
    await seen.clock.advance(BRIDGE_POLL_MS * 2)
    expect((await band($)).rows).toContain('app asks: /neuroflow:meeting --prepare lab')
    await $.turn.complete(TURN as never)
    expect((await band($)).rows).toContain('app asks: /neuroflow:tasks (+1)')
  })

  test('a request taken in another session is not offered here once its line arrives', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, `${pending('r-1', '/neuroflow:tasks', ROOT)}\n`)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    expect((await band($)).rows).toContain('app asks: /neuroflow:tasks')
    seen.fs.files[REQUESTS] += `${JSON.stringify({ id: 'r-1', at: iso(NOW), status: 'taken', by: 'mod' })}\n`
    await seen.clock.advance(BRIDGE_POLL_MS)
    expect((await band($)).rows.some(row => row.startsWith('app asks'))).toBe(false)
  })

  test('shown on a band hidden for today; another project\'s request is not; the band off shows none', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const today = `${new Date(NOW).getFullYear()}-${String(new Date(NOW).getMonth() + 1).padStart(2, '0')}-${String(new Date(NOW).getDate()).padStart(2, '0')}`
    setUp(on, `${pending('r-1', '/neuroflow:tasks', '/work/other')}\n${pending('r-2', '/neuroflow:wiki', ROOT, NOW - 2 * MIN)}\n`, undefined, { 'band.hiddenOn': today })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    const { rows } = await band($)
    expect(rows).toContain('app asks: /neuroflow:wiki')
    expect(rows.some(row => row.includes('/neuroflow:tasks'))).toBe(false)
  })

  test('with the band off, nothing is read or offered', { options: { runtime: 'observe', band: 'off' } }, async ($, on) => {
    const seen = setUp(on, `${pending('r-1', '/neuroflow:tasks', ROOT)}\n`)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await seen.clock.advance(BRIDGE_POLL_MS)
    expect(JSON.stringify((await band($)).tree)).not.toContain('app asks')
    expect(seen.fs.writes).toEqual([])
  })
})

describe('the person\'s own question or task runs on its own', () => {
  test('only a question or a task given to the session, for this project, under ten minutes old, oldest first', () => {
    expect(['/neuroflow:app --ask t-20261208-6660d7', '/neuroflow:tasks --agent rerun-ica', '/neuroflow:app --ask t-1; rm -rf /',
      '/neuroflow:app --ask ../x', '/neuroflow:tasks --level hive', '/neuroflow:app --status', '/neuroflow:tasks --agent Rerun'].map(isAutoCommand))
      .toEqual([true, true, false, false, false, false, false])
    const req = (id: string, command: string, project: string | null, at: number) => ({ id, command, project, at })
    const list = [req('r-3', '/neuroflow:app --ask t-3', ROOT, NOW - MIN), req('r-2', '/neuroflow:app --ask t-2', ROOT, NOW - 2 * MIN),
      req('r-1', '/neuroflow:wiki', ROOT, NOW - 3 * MIN), req('r-0', '/neuroflow:app --ask t-0', ROOT, NOW - AUTO_MAX_AGE_MS - 1),
      req('r-x', '/neuroflow:app --ask t-x', null, NOW), req('r-o', '/neuroflow:app --ask t-o', '/work/other', NOW)]
    expect(autoRequest(list, [], ROOT, NOW)?.id).toBe('r-2')
    expect(autoRequest(list, ['r-2'], ROOT, NOW)?.id).toBe('r-3')
    expect(autoRequest(list, ['r-2', 'r-3'], ROOT, NOW)).toBeNull()
    expect(autoRequest(list, [], null, NOW)).toBeNull()
  })

  test('a question from the app runs as its own turn, claimed first, with a toast; the band never offers it', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, null)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    seen.fs.files[REQUESTS] = `${pending('r-1', '/neuroflow:app --ask t-20261208-6660d7', ROOT, NOW)}\n`
    await seen.clock.advance(BRIDGE_POLL_MS)
    // submitted as a turn of its own once the session is idle ($.prompt.submit; the kit keeps it queued)
    expect(seen.toasts).toEqual(['neuroflow: running /neuroflow:app --ask t-20261208-6660d7 from the app'])
    const mark = must(seen.scripts.find(argv => argv.includes('mark')))
    expect(mark.slice(mark.indexOf('mark'))).toEqual(['mark', '--id', 'r-1', '--status', 'taken', '--by', 'mod', '--if-pending', '--home', HOME, '--json'])
    expect(JSON.parse(must((seen.fs.files[REQUESTS] ?? '').trim().split('\n').pop()))).toMatchObject({ id: 'r-1', status: 'taken' })
    expect((await band($)).rows.some(row => row.startsWith('app asks'))).toBe(false)
    // looked at again: it never runs twice
    await seen.clock.advance(BRIDGE_POLL_MS * 2)
    expect(seen.toasts).toHaveLength(1)
    expect(seen.scripts.filter(argv => argv.includes('mark'))).toHaveLength(1)
  })

  test('not while a turn runs: it waits for the turn to end', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, null)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await $.turn.start({ text: 'hello', turnId: 't1' } as never)
    seen.fs.files[REQUESTS] = `${pending('r-1', '/neuroflow:tasks --agent rerun-ica', ROOT, NOW)}\n`
    await seen.clock.advance(BRIDGE_POLL_MS * 2)
    expect(seen.toasts).toEqual([])
    expect(seen.scripts.some(argv => argv.includes('mark'))).toBe(false)
    await $.turn.complete(TURN as never)
    expect(seen.toasts).toEqual(['neuroflow: running /neuroflow:tasks --agent rerun-ica from the app'])
  })

  test('claimed by another session first: nothing runs here', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, null)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    // the other session's claim lands between this session's read and its own claim
    seen.fs.files[REQUESTS] = `${pending('r-1', '/neuroflow:app --ask t-1', ROOT, NOW)}\n${JSON.stringify({ id: 'r-1', at: iso(NOW), status: 'taken', by: 'mod' })}\n`
    await seen.clock.advance(BRIDGE_POLL_MS)
    expect(seen.toasts).toEqual([])
    expect(seen.submitted).toEqual([])
  })

  test('another command, an old request and app_requests: offer go to the band', { options: { runtime: 'observe', band: 'quiet', app_requests: 'offer' } }, async ($, on) => {
    const seen = setUp(on, `${pending('r-1', '/neuroflow:app --ask t-1', ROOT, NOW)}\n`)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await seen.clock.advance(BRIDGE_POLL_MS)
    expect(seen.toasts).toEqual([])
    expect((await band($)).rows).toContain('app asks: /neuroflow:app --ask t-1')
  })

  test('with run, an old question and another command wait on the band', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, `${pending('r-1', '/neuroflow:app --ask t-1', ROOT, NOW - AUTO_MAX_AGE_MS - MIN)}\n${pending('r-2', '/neuroflow:wiki', ROOT, NOW)}\n`)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await seen.clock.advance(BRIDGE_POLL_MS)
    expect(seen.toasts).toEqual([])
    expect((await band($)).rows).toContain('app asks: /neuroflow:wiki (+1)')
  })
})

describe('the heartbeat: which projects have a live session', () => {
  test('its file, text and app.py call: the session id, folder, time and version; an id with a path in it is never used', () => {
    expect(heartbeatPath('C:\\Users\\me', 's-1')).toBe('C:/Users/me/.neuroflow/app/sessions/s-1.json')
    expect(JSON.parse(heartbeatText('s-1', 'C:\\work\\proj', NOW, '0.2.32'))).toEqual({ session: 's-1', cwd: 'C:/work/proj', at: iso(NOW), version: '0.2.32' })
    expect(heartbeatText('s-1', ROOT, NOW, null).endsWith('}\n')).toBe(true)
    expect([SESSION, 's_1', '', '../x', 'a/b', 'x'.repeat(101)].map(isSessionId)).toEqual([true, true, false, false, false, false])
    expect(sessionEndArgs(HOME, 's-1')).toEqual(['session-end', '--session', 's-1', '--home', HOME, '--json'])
    expect(SESSION_FRESH_MS).toBe(30_000)
  })

  test('written as the session starts and on every tick, also while a turn runs, and removed at session end', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, null)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    const first = JSON.parse(must(seen.fs.files[HEARTBEAT], 'the heartbeat')) as { session: string; cwd: string; at: string; version: unknown }
    expect({ session: first.session, cwd: first.cwd, at: first.at }).toEqual({ session: SESSION, cwd: ROOT, at: iso(NOW) })
    await seen.clock.advance(BRIDGE_POLL_MS)
    expect(JSON.parse(must(seen.fs.files[HEARTBEAT])).at).toBe(iso(NOW + BRIDGE_POLL_MS))
    await $.turn.start({ text: 'hello', turnId: 't1' } as never)
    await seen.clock.advance(BRIDGE_POLL_MS)
    expect(JSON.parse(must(seen.fs.files[HEARTBEAT])).at).toBe(iso(NOW + 2 * BRIDGE_POLL_MS))
    expect(seen.fs.writes.every(path => path === HEARTBEAT)).toBe(true)
    await $.session.end({ reason: 'prompt_input_exit', sessionId: SESSION, resume: { id: SESSION } } as never)
    expect(seen.fs.files[HEARTBEAT]).toBeUndefined()
    const end = must(seen.scripts.find(argv => argv.includes('session-end')), 'the app.py session-end call')
    expect(end.slice(end.indexOf('session-end'))).toEqual(sessionEndArgs(HOME, SESSION))
  })

  test('none with the band off, so no session is offered tasks it cannot show', { options: { runtime: 'observe', band: 'off' } }, async ($, on) => {
    const seen = setUp(on, null)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await seen.clock.advance(BRIDGE_POLL_MS)
    await $.session.end({ reason: 'other', sessionId: SESSION, resume: { id: SESSION } } as never)
    expect(seen.fs.files[HEARTBEAT]).toBeUndefined()
    expect(seen.scripts.some(argv => argv.includes('session-end'))).toBe(false)
  })
})
