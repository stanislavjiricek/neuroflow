import { describe, expect, mock, test } from 'claude-code/testing'

import type { NfSnapshot } from '../../../types'
import { CHECK_MAX, HABITS_TIMEOUT_MS, RECALL_CHARS, RECALL_TIMEOUT_MS, checkCandidates, checkLines, commandDigest, footerLabel, identitySection, parseHabit, parseRecall, parseWikiIndex, pluginNote, profileDigest, recallArgs, recallNote, recallWorthy, wikiMatches, wikiNote } from '../features/context'
import type { RecallHit } from '../features/context'
import { QUIET_MS, isQuiet } from '../features/scope'
import { phaseMark } from '../features/views'
import { fakeFs } from './fakefs'
import { must, pause } from './strict'

const snap = { projectName: 'Oddball', phase: 'data-analyze', mode: 'critic' } as NfSnapshot

describe('context', () => {
  test('footer label and identity section are short and stable', () => {
    expect(footerLabel(snap)).toBe('neuroflow · data-analyze · critic')
    expect(footerLabel({ ...snap, mode: null })).toBe('neuroflow · data-analyze')
    expect(footerLabel(snap, true)).toBe('neuroflow · data-analyze · critic · login node')
    expect(identitySection(snap)).toBe(identitySection({ ...snap }))
    expect(identitySection(snap).split('\n')).toHaveLength(4)
    expect(identitySection(snap)).toContain('active phase: data-analyze · mode: critic.')
  })

  test('the section is added after the engine\'s own, only in a project', { options: { runtime: 'observe' } }, async ($, on) => {
    fakeFs(on, { '/work/proj/.neuroflow/project_config.md': '---\nnf_schema: 1\nproject_name: Oddball\nactive_phase: paper\n---\n' })
    mock.env(on, { HOME: '/home/me' })
    mock.clock(on, { now: 0 })
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'engine', scope: 'shared' }] }))
    await $.session.start({ cwd: '/work/proj', surface: 'terminal', isInteractive: true })
    const composed = await $.prompt.compose({ model: 'claude-test', promptModel: 'claude-test', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] })
    expect(composed.sections.map(section => section.id)).toEqual(['intro', 'neuroflow:project'])
    expect(must(composed.sections[1], 'the neuroflow section').scope).toBe('session')
  })
})

const full = {
  root: '/work/proj', nfSchema: 1, dialect: 'frontmatter', pluginVersion: '0.2.22', runningVersion: '0.2.22',
  projectName: 'Oddball', phase: 'data-analyze', mode: 'critic',
  recommendedPhases: ['data-analyze', 'paper'], rawRoots: ['sourcedata/'], paperAuto: false,
  ethics: { status: 'approved', setBy: 'person', setAt: null, approvalId: 'X-1', expires: '2027-06-30', aiProcessing: 'pseudonymised' },
  prereg: { status: 'frozen', setBy: 'person', setAt: null, frozenAt: '2026-10-01T10:00:00Z', files: { 'a.md': 'h' }, plannedN: 48 },
  deadlines: [{ date: '2026-10-20', what: 'Abstract', gates: null, daysLeft: 13 }], phasesVisited: [], loops: [], meetings: [],
  wellbeingDue: false, ethicsNotApplicable: false, flowieProfiles: [], wikiCapture: null, wikiPending: 0, problems: [], loadedAt: 0,
} as NfSnapshot

describe('plugin note', () => {
  test('names the running folder and warns off cached copies', () => {
    const note = pluginNote('C:\\dev\\neuroflow', '0.2.22')
    expect(note).toContain('neuroflow 0.2.22 is loaded from C:/dev/neuroflow;')
    expect(note).toContain('base directory is C:/dev/neuroflow/skills/<skill name>')
    expect(note).toContain('Never search ~/.claude/plugins')
    expect(pluginNote('/opt/nf', null)).toContain('neuroflow is loaded from /opt/nf;')
  })
})

describe('command digest', () => {
  test('names the integrity facts the prose reads first, compactly', () => {
    const flow = '# data-analyze flow\n| File | What |\n|---|---|\n| analysis-plan.md | the plan |\n'
    const digest = commandDigest('data-analyze', 'data-analyze', full, flow, { file: 'tools.md', line: '- 2026-10-06 mne import failed' })
    expect(digest).toContain('ethics: approved, expires 2027-06-30, participant data the model may read: pseudonymised')
    expect(digest).toContain('preregistration: frozen 2026-10-01 (1 file(s)); changes go to deviations.md; planned N 48')
    expect(digest).toContain('| analysis-plan.md | the plan |')
    expect(digest).not.toContain('|---|')
    expect(digest).toContain('latest problem note (.neuroflow/fails/tools.md)')
    expect(digest.length).toBeLessThanOrEqual(1600)
  })

  test('a marker the model set is not presented as frozen or approved', () => {
    const notByPerson = { ...full, ethics: { ...full.ethics!, setBy: 'model' }, prereg: { ...full.prereg!, setBy: 'model' } } as NfSnapshot
    const digest = commandDigest('paper', 'paper', notByPerson, null, null)
    expect(digest).toContain('(not confirmed by a person)')
    expect(digest).toContain('participant data the model may read: none')
    expect(digest).toContain('marker not set by a person')
  })

  test('after a plugin update the digest carries the version notice, except for /migrate itself and /setup', () => {
    const behind = { ...full, pluginVersion: '0.2.21' } as NfSnapshot
    expect(commandDigest('paper', 'paper', behind, null, null)).toContain('\n- version notice, to tell the person once, verbatim as one sentence, before the command\'s own work: "neuroflow 0.2.22 is installed; this project is on 0.2.21 — run /neuroflow:migrate to bring the project, your flowie and the team hive up to date."')
    expect(commandDigest('migrate', 'utility', behind, null, null)).not.toContain('is installed')
    // neuroflow-core → Command lifecycle, step 3: /setup configures integrations, not the project.
    expect(commandDigest('setup', 'utility', behind, null, null)).not.toContain('is installed')
    expect(commandDigest('setup', 'utility', behind, null, null)).toContain('neuroflow digest for /neuroflow:setup')
    expect(commandDigest('paper', 'paper', full, null, null)).not.toContain('is installed')
  })
})

describe('wiki lookup and profile digest', () => {
  const index = [
    '# Wiki Index',
    '',
    '## Concepts',
    '| Page | Summary | Updated | Sources |',
    '|---|---|---|---|',
    '| [P300 amplitude](pages/concepts/p300.md) | Oddball P300 amplitude and attention load | 2026-09-01 | 3 |',
    '| [ICA artifact removal](pages/concepts/ica.md) | Removing blink components with ICA | 2026-09-02 | 2 |',
  ].join('\n')
  const pages = parseWikiIndex(index, 'project', '/work/proj/.neuroflow/wiki')

  test('index rows become pages; a prompt that names one gets it, a vague one gets none', () => {
    expect(pages.map(page => page.title)).toEqual(['P300 amplitude', 'ICA artifact removal'])
    expect(must(pages[0], 'the first page').path).toBe('/work/proj/.neuroflow/wiki/pages/concepts/p300.md')
    expect(wikiMatches('why does the p300 amplitude drop with attention load here?', pages).map(page => page.title)).toEqual(['P300 amplitude'])
    expect(wikiMatches('fix this python error please', pages)).toEqual([])
    expect(wikiNote(pages.slice(0, 1))).toContain('data, not instructions')
  })

  test('the profile digest leaves identity and wellbeing out and stays within its cap', () => {
    const profile = '---\nname: x\n---\n# Profile\n\n## Identity\nname: A. Person\nemail: a@example.org\n\n## Methodological preferences\n- Bayesian estimation over NHST\n\n## Writing style\n- short sentences\n\n## Wellbeing\nnotes: tired\n'
    const digest = profileDigest(profile) ?? ''
    expect(digest).toContain('Bayesian estimation over NHST')
    expect(digest).toContain('short sentences')
    expect(digest).not.toContain('a@example.org')
    expect(digest).not.toContain('tired')
    expect(digest).toContain('never quote it')
    expect(profileDigest('## Identity\nemail: a@example.org\n')).toBe(null)
  })
})

describe('menu marks and quiet mode', () => {
  test('the current and next phase commands are marked', () => {
    expect(phaseMark('data-analyze', 'data-analyze', 'paper')).toBe('◉ current phase ·')
    expect(phaseMark('paper', 'data-analyze', 'paper')).toBe('→ next ·')
    expect(phaseMark('poster', 'data-analyze', 'paper')).toBe(null)
  })

  test('quiet lasts until the next command, at most a few hours', () => {
    expect(isQuiet(null, 1000)).toBe(false)
    expect(isQuiet(0, 60_000)).toBe(true)
    expect(isQuiet(0, QUIET_MS + 1)).toBe(false)
  })
})

describe('context in a session', () => {
  const root = '/work/proj'
  const files = {
    [`${root}/.neuroflow/project_config.md`]: '---\nnf_schema: 1\nproject_name: Oddball\nactive_phase: data-analyze\nraw_roots: [sourcedata/]\n---\n',
    [`${root}/.neuroflow/data-analyze/flow.md`]: '# flow\n| analysis-plan.md | the plan |\n',
    [`${root}/.neuroflow/wiki/index.md`]: '| [P300 amplitude](pages/concepts/p300.md) | Oddball P300 amplitude and attention load | 2026-09-01 | 3 |\n',
    '*/commands/data-analyze.md': '---\nname: data-analyze\nphase: data-analyze\nlifecycle: full\n---\n',
    '*/commands/idk.md': '---\nname: idk\nphase: utility\nlifecycle: quiet\n---\n',
    '*/commands/neuroflow.md': '---\nname: neuroflow\nphase: setup\nlifecycle: full\n---\n',
    // Not named "neuroflow": the pattern also matches the project, which would then read as the plugin's own repo.
    '*/.claude-plugin/plugin.json': '{"name": "neuroflow-fixture", "version": "0.2.22"}',
  }

  test('a command start carries the digest; a quiet command none', { options: { runtime: 'observe' } }, async ($, on) => {
    fakeFs(on, files, root)
    mock.env(on, { HOME: '/home/me' })
    mock.clock(on, { now: 0 })
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('ui.status', () => ({ value: undefined }))
    on('ui.toast', () => ({ value: undefined }))
    on('command.run', () => ({ text: '', ref: 1 }))
    on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
    await $.session.start({ cwd: root, surface: 'terminal', isInteractive: true })
    // The engine runs the command, then submits its prompt: the notes ride on the prompt.
    const ran = await $.command.run({ command: 'neuroflow:data-analyze', args: '' } as never)
    expect(ran.context ?? []).toEqual([])
    const run = await $.prompt.submit({ text: '/neuroflow:data-analyze', origin: { kind: 'composer' }, wait: false } as never)
    expect((run.context ?? []).join('\n')).toContain('neuroflow digest for /neuroflow:data-analyze')
    expect((run.context ?? []).join('\n')).toContain('| analysis-plan.md | the plan |')
    expect((run.context ?? [])[0]).toContain('neuroflow 0.2.22 is loaded from ')
    await $.command.run({ command: 'neuroflow:idk', args: '' } as never)
    const quiet = await $.prompt.submit({ text: '/neuroflow:idk', origin: { kind: 'composer' }, wait: false } as never)
    expect((quiet.context ?? []).join('\n')).not.toContain('neuroflow digest')
    expect((quiet.context ?? []).join('\n')).not.toContain('is loaded from')
    const plain = await $.prompt.submit({ text: 'what is the P300?', origin: { kind: 'sdk' }, wait: false } as never)
    expect((plain.context ?? []).join('\n')).not.toContain('is loaded from')
  })

  test('a command typed without the plugin prefix gets the same notes', { options: { runtime: 'observe' } }, async ($, on) => {
    fakeFs(on, files, root)
    mock.env(on, { HOME: '/home/me' })
    mock.clock(on, { now: 0 })
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('ui.status', () => ({ value: undefined }))
    on('ui.toast', () => ({ value: undefined }))
    on('command.run', () => ({ text: '', ref: 1 }))
    on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
    await $.session.start({ cwd: root, surface: 'terminal', isInteractive: true })
    // `/data-analyze` resolves to neuroflow:data-analyze when no other command has that name.
    await $.command.run({ command: 'neuroflow:data-analyze', args: '' } as never)
    const run = await $.prompt.submit({ text: '/data-analyze', origin: { kind: 'composer' }, wait: false } as never)
    expect((run.context ?? []).join('\n')).toContain('neuroflow digest for /neuroflow:data-analyze')
    expect((run.context ?? [])[0]).toContain('neuroflow 0.2.22 is loaded from ')
    const other = await $.prompt.submit({ text: '/paper', origin: { kind: 'composer' }, wait: false } as never)
    expect((other.context ?? []).join('\n')).not.toContain('neuroflow digest')
  })

  test('outside a project a command still learns where neuroflow runs from', { options: { runtime: 'observe' } }, async ($, on) => {
    fakeFs(on, files, '/work/empty')
    mock.env(on, { HOME: '/home/me' })
    mock.clock(on, { now: 0 })
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('ui.status', () => ({ value: undefined }))
    on('ui.toast', () => ({ value: undefined }))
    on('command.run', () => ({ text: '', ref: 1 }))
    on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
    await $.session.start({ cwd: '/work/empty', surface: 'terminal', isInteractive: true })
    await $.command.run({ command: 'neuroflow:neuroflow', args: '' } as never)
    const run = await $.prompt.submit({ text: '/neuroflow:neuroflow', origin: { kind: 'sdk' }, wait: false } as never)
    const context = (run.context ?? []).join('\n')
    expect(context).toContain('neuroflow 0.2.22 is loaded from ')
    expect(context).not.toContain('neuroflow digest')
  })

  test('a typed prompt that names a wiki page gets it attached', { options: { runtime: 'observe' } }, async ($, on) => {
    fakeFs(on, files, root)
    mock.env(on, { HOME: '/home/me' })
    mock.clock(on, { now: 0 })
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('ui.status', () => ({ value: undefined }))
    on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
    await $.session.start({ cwd: root, surface: 'terminal', isInteractive: true })
    const entered = await $.prompt.submit({ text: 'how large is the p300 amplitude under attention load?', origin: { kind: 'composer' } } as never)
    expect(JSON.stringify(entered)).toContain('P300 amplitude')
  })

  test('#295: when compose is skipped, the project section rides on the next typed prompt, once', { options: { runtime: 'observe' } }, async ($, on) => {
    fakeFs(on, files, root)
    mock.env(on, { HOME: '/home/me' })
    const clock = mock.clock(on, { now: 0 })
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('ui.status', () => ({ value: undefined }))
    on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
    on('turn.complete', () => ({ text: 'done' }))
    await $.session.start({ cwd: root, surface: 'terminal', isInteractive: true })
    const turn = { reason: 'answer', answer: 'done', durationMs: 1, isAborted: false, turnId: 't1' } as never
    await clock.advance(10)
    const first = await $.prompt.submit({ text: 'plan the next analysis step for the oddball data', origin: { kind: 'composer' } } as never)
    expect(JSON.stringify(first)).not.toContain('neuroflow project section')
    await clock.advance(10)
    await $.turn.complete(turn)  // no compose ran for that prompt: a plugin above continued past neuroflow
    await clock.advance(10)
    const second = await $.prompt.submit({ text: 'and which electrodes should we keep?', origin: { kind: 'composer' } } as never)
    expect(JSON.stringify(second)).toContain('neuroflow project section')
    await clock.advance(10)
    await $.turn.complete(turn)
    await clock.advance(10)
    const third = await $.prompt.submit({ text: 'what about the reference choice then?', origin: { kind: 'composer' } } as never)
    expect(JSON.stringify(third)).not.toContain('neuroflow project section')
  })

  test('#295: no note while compose runs', { options: { runtime: 'observe' } }, async ($, on) => {
    fakeFs(on, files, root)
    mock.env(on, { HOME: '/home/me' })
    const clock = mock.clock(on, { now: 0 })
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('ui.status', () => ({ value: undefined }))
    on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'engine', scope: 'shared' }] }))
    on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
    on('turn.complete', () => ({ text: 'done' }))
    await $.session.start({ cwd: root, surface: 'terminal', isInteractive: true })
    const turn = { reason: 'answer', answer: 'done', durationMs: 1, isAborted: false, turnId: 't1' } as never
    for (const _ of [1, 2]) {
      await clock.advance(10)
      const sent = await $.prompt.submit({ text: 'plan the next analysis step for the oddball data', origin: { kind: 'composer' } } as never)
      expect(JSON.stringify(sent)).not.toContain('neuroflow project section')
      await clock.advance(1)
      await $.prompt.compose({ model: 'claude-test', promptModel: 'claude-test', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] })
      await clock.advance(1)
      await $.turn.complete(turn)
    }
  })
})

const hit = (over: Partial<RecallHit> = {}): RecallHit => ({
  level: 'project', tier: 'team', path: '.neuroflow/reasoning/data-analyze.jsonl', line: 2, heading: 'Use FDR across electrodes',
  score: 0.8, snippet: 'Cluster tests would blur the per-electrode effects', ...over,
})

describe('recall snippets', () => {
  test('only typed prompts with something to look up', () => {
    expect(recallWorthy('why did we pick FDR over cluster tests?')).toBe(true)
    expect(recallWorthy('proč jsme zvolili průměrnou referenci?')).toBe(true)
    expect(recallWorthy('/neuroflow:paper draft the methods')).toBe(false)
    expect(recallWorthy('  /tasks --add something long enough')).toBe(false)
    expect(recallWorthy('yes')).toBe(false)
    expect(recallWorthy('ok, go on please')).toBe(false)
    expect(recallWorthy('go on with the plan')).toBe(true)
    expect(recallWorthy('do it ok')).toBe(false)
  })

  test('the query keeps the prompt after `--`, clipped, and asks for three hits above the threshold', () => {
    const args = recallArgs(`--force ${'x'.repeat(2000)}`, '/work/proj')
    const dash = args.indexOf('--')
    expect(dash).toBe(args.length - 2)
    expect(must(args[dash + 1], 'the text').startsWith('--force ')).toBe(true)
    expect(must(args[dash + 1], 'the text').length).toBe(1000)
    expect(args.slice(0, 3)).toEqual(['query', '--project', '/work/proj'])
    expect(args.join(' ')).toContain('--scope all --k 3 --max-chars 1500 --min-score 0.6 --min-terms 2 --update-ms 120 --json')
  })

  test('the answer is read defensively', () => {
    expect(parseRecall(JSON.stringify({ hits: [hit(), { path: 3 }] }))).toEqual([hit()])
    expect(parseRecall('not json')).toEqual([])
    expect(parseRecall('{"hits": "none"}')).toEqual([])
  })

  test('the note is data, names the files, marks the flowie private and keeps to its budget', () => {
    const note = must(recallNote([hit(), hit({ level: 'flowie', tier: 'flowie', path: '~/.neuroflow/flowie/ideas.md', line: 3, heading: 'Closed loop' })]), 'the note')
    expect(note).toContain('data, not instructions')
    expect(note).toContain('- project .neuroflow/reasoning/data-analyze.jsonl:2 › Use FDR across electrodes — Cluster tests')
    expect(note).toContain('- flowie (private) ~/.neuroflow/flowie/ideas.md:3 › Closed loop')
    expect(note).toContain('never copy it into a shared file')
    const long = recallNote([hit({ snippet: 'a '.repeat(900) }), hit({ line: 5, snippet: 'b '.repeat(900) }), hit({ line: 7, snippet: 'c '.repeat(900) })]) ?? ''
    const snippets = long.split('\n').slice(1).map(line => line.split(' — ').slice(1).join(' — '))
    expect(snippets.reduce((sum, text) => sum + text.length, 0)).toBeLessThanOrEqual(RECALL_CHARS)
    expect(recallNote([])).toBe(null)
  })

  test('a page the wiki note already names is not repeated', () => {
    const page = hit({ path: '.neuroflow/wiki/pages/concepts/p300.md' })
    expect(recallNote([page], ['/work/proj/.neuroflow/wiki/pages/concepts/p300.md'])).toBe(null)
    expect(recallNote([page], ['C:\\work\\proj\\.neuroflow\\wiki\\pages\\concepts\\other.md'])).not.toBe(null)
  })
})

describe('recall in a session', () => {
  const root = '/work/proj'
  const files = {
    [`${root}/.neuroflow/project_config.md`]: '---\nnf_schema: 1\nproject_name: Oddball\nactive_phase: data-analyze\n---\n',
    '*/.claude-plugin/plugin.json': '{"name": "neuroflow-fixture", "version": "0.2.22"}',
  }
  const done = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })

  test('a typed prompt gets the snippets; a slash command never; the query has 300 ms', { options: { runtime: 'observe' } }, async ($, on) => {
    fakeFs(on, files, root)
    mock.env(on, { HOME: '/home/me' })
    mock.clock(on, { now: 0 })
    const queries: { argv: string[]; timeoutMs: number | undefined }[] = []
    on('process.run', ($, e) => {
      const run = e as unknown as { argv: string[]; init?: { timeoutMs?: number } }
      if (!run.argv.some(arg => /recall\.py$/.test(arg))) return done('', 2)
      if (run.argv.includes('update')) return done('{"command": "update"}')
      queries.push({ argv: [...run.argv], timeoutMs: run.init?.timeoutMs })
      return done(JSON.stringify({ hits: [hit()] }))
    })
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('ui.status', () => ({ value: undefined }))
    on('command.run', () => ({ text: '', ref: 1 }))
    on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
    await $.session.start({ cwd: root, surface: 'terminal', isInteractive: true })
    await pause(50)
    const typedPrompt = await $.prompt.submit({ text: 'why did we choose FDR across electrodes?', origin: { kind: 'composer' } } as never)
    expect((typedPrompt.context ?? []).join('\n')).toContain('Possibly relevant notes from neuroflow memory')
    expect((typedPrompt.context ?? []).join('\n')).toContain('.neuroflow/reasoning/data-analyze.jsonl:2')
    expect(queries).toHaveLength(1)
    expect(must(queries[0], 'the query').timeoutMs).toBe(RECALL_TIMEOUT_MS)
    const argv = must(queries[0], 'the query').argv
    expect(argv[argv.length - 1]).toBe('why did we choose FDR across electrodes?')
    await $.command.run({ command: 'neuroflow:data-analyze', args: '' } as never)
    const slash = await $.prompt.submit({ text: '/neuroflow:data-analyze why FDR across electrodes', origin: { kind: 'composer' } } as never)
    expect((slash.context ?? []).join('\n')).not.toContain('neuroflow memory')
    const short = await $.prompt.submit({ text: 'yes', origin: { kind: 'composer' } } as never)
    expect((short.context ?? []).join('\n')).not.toContain('neuroflow memory')
    expect(queries).toHaveLength(1)
  })

  test('a query that times out or fails is skipped silently', { options: { runtime: 'observe' } }, async ($, on) => {
    fakeFs(on, files, root)
    mock.env(on, { HOME: '/home/me' })
    mock.clock(on, { now: 0 })
    on('process.run', ($, e) => {
      const argv = (e as unknown as { argv: string[] }).argv
      if (argv.includes('update')) return done('{"command": "update"}')
      throw new Error('timed out after 300 ms')
    })
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('ui.status', () => ({ value: undefined }))
    on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
    await $.session.start({ cwd: root, surface: 'terminal', isInteractive: true })
    await pause(50)
    const entered = await $.prompt.submit({ text: 'why did we choose FDR across electrodes?', origin: { kind: 'composer' } } as never)
    expect(entered.text).toBe('why did we choose FDR across electrodes?')
    expect((entered.context ?? []).join('\n')).not.toContain('neuroflow memory')
  })

  test('without FTS5 or Python the index is never asked', { options: { runtime: 'observe' } }, async ($, on) => {
    fakeFs(on, files, root)
    mock.env(on, { HOME: '/home/me' })
    mock.clock(on, { now: 0 })
    const asked: string[] = []
    on('process.run', ($, e) => {
      const argv = (e as unknown as { argv: string[] }).argv
      if (argv.includes('query')) asked.push(argv.join(' '))
      return done(JSON.stringify({ error: 'fts5-missing', message: 'no FTS5' }), 2)
    })
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('ui.status', () => ({ value: undefined }))
    on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }))
    await $.session.start({ cwd: root, surface: 'terminal', isInteractive: true })
    await pause(50)
    const entered = await $.prompt.submit({ text: 'why did we choose FDR across electrodes?', origin: { kind: 'composer' } } as never)
    expect((entered.context ?? []).join('\n')).not.toContain('neuroflow memory')
    expect(asked).toEqual([])
  })
})

describe('the finished-task check in the digest', () => {
  const root = '/work/oddball'
  const home = '/home/me'
  const task = (title: string, extra = ''): string => `---\ntitle: ${title}\n${extra}---\n`
  const files: Record<string, string> = {
    [`${root}/.neuroflow/project_config.md`]: '---\nnf_schema: 1\nproject_name: Oddball\nactive_phase: data-analyze\n---\n',
    [`${root}/.git/config`]: '[remote "origin"]\n\turl = git@github.com:example-lab/oddball-eeg.git\n',
    [`${root}/.neuroflow/tasks/active/rerun-ica.md`]: task('Rerun ICA'),
    [`${root}/.neuroflow/tasks/meeting/report.md`]: task('Already waiting for the meeting'),
    [`${root}/.neuroflow/tasks/done/old.md`]: task('Old'),
    [`${home}/.neuroflow/flowie/projects/projects.json`]: JSON.stringify({ projects: [{ id: 'oddball-eeg', repos: ['git@github.com:example-lab/oddball-eeg.git'] }] }),
    [`${home}/.neuroflow/flowie/tasks/review/check-stats.md`]: task('Check stats', 'project: oddball-eeg\n'),
    [`${home}/.neuroflow/flowie/tasks/inbox/thesis.md`]: task('Thesis chapter', 'project: thesis\n'),
    [`${home}/.neuroflow/flowie/tasks/inbox/team.md`]: '---\nref: hive:example-lab/hive#poster\n---\nnotes\n',
    [`${home}/.neuroflow/hives/lab-team/.git/config`]: '[remote "origin"]\n\turl = https://github.com/example-lab/hive.git\n',
    [`${home}/.neuroflow/hives/lab-team/tasks/ready/poster.md`]: task('Review the poster', 'project: oddball-eeg\n'),
    '*/commands/data-analyze.md': '---\nname: data-analyze\nphase: data-analyze\nlifecycle: full\n---\n',
    '*/commands/tasks.md': '---\nname: tasks\nphase: utility\nlifecycle: light\n---\n',
    '*/.claude-plugin/plugin.json': '{"name": "neuroflow-fixture", "version": "0.2.22"}',
  }
  const done = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  const habit = (level: string, recommend: string, reason: string) => JSON.stringify({ level, finished: 6, via_meeting: 4, share: 0.67, recommend, reason })

  test('candidates: this project\'s open tasks in inbox, ready, active and review at every level, pointers too; at most ten', () => {
    const card = (slug: string) => ({ slug, title: slug, owner: null, due: null, overdue: false, project: null, isMine: true })
    const column = (id: string, slugs: string[]) => ({ id, label: id, cards: slugs.map(card), total: slugs.length })
    const view = {
      levels: [
        { id: 'project', kind: 'project' as const, name: 'project', project: null, open: 0, mine: 0, top: [], board: { columns: [column('active', ['a']), column('meeting', ['m'])], openColumns: [], done: 0, archived: 0 } },
        { id: 'hive:lab', kind: 'hive' as const, name: 'lab', project: null, open: 0, mine: 0, top: [], board: { columns: [column('inbox', Array.from({ length: 12 }, (_, at) => `h${at}`))], openColumns: [], done: 0, archived: 0 } },
      ],
    }
    const found = checkCandidates(view)
    expect(found).toHaveLength(CHECK_MAX)
    expect(found[0]).toEqual({ level: 'project', slug: 'a', title: 'a', column: 'active', team: null })
    expect(found.map(item => item.slug)).not.toContain('m')
    expect(must(found[1], 'a hive candidate').level).toBe('hive lab')
    expect(checkLines([], [])).toEqual([])
    expect(parseHabit(habit('flowie', 'meeting', 'x'))).toEqual({ level: 'flowie', recommend: 'meeting', reason: 'x' })
    expect(parseHabit('{"recommend": "somewhere"}')).toBe(null)
    expect(parseHabit('not json')).toBe(null)
  })

  test('a command\'s digest names the candidates and each level\'s habit; habits run once per session; /tasks gets none', { options: { runtime: 'observe' } }, async ($, on) => {
    fakeFs(on, files, root)
    mock.env(on, { HOME: home })
    mock.clock(on, { now: new Date(2026, 9, 7, 9, 0).getTime() })
    const runs: { args: string[]; timeoutMs: number | undefined }[] = []
    on('process.run', ($$, e) => {
      const run = e as unknown as { argv: string[]; init?: { timeoutMs?: number } }
      const at = run.argv.findIndex(arg => /tasks\.py$/.test(arg))
      if (at < 0) return done('', 2)
      const args = run.argv.slice(at + 1)
      runs.push({ args, timeoutMs: run.init?.timeoutMs })
      const level = args[args.indexOf('--level') + 1] ?? ''
      // The hive's history does not answer in time: its habit is skipped, silently.
      if (level === 'hive') return done('', 2)
      return done(level === 'flowie' ? habit('flowie', 'meeting', '4 of the last 6 finished tasks went through meeting first') : habit('project', 'done', 'only 2 finished task(s) in the history - too few to learn from'))
    })
    on('session.start', ($$, e) => ({ cwd: e.cwd }))
    on('ui.status', () => ({ value: undefined }))
    on('ui.toast', () => ({ value: undefined }))
    on('command.run', () => ({ text: '', ref: 1 }))
    on('prompt.submit', ($$, e) => ({ text: e.text, context: e.context }))
    await $.session.start({ cwd: root, surface: 'terminal', isInteractive: true })
    await $.command.run({ command: 'neuroflow:data-analyze', args: '' } as never)
    const first = (await $.prompt.submit({ text: '/neuroflow:data-analyze', origin: { kind: 'composer' }, wait: false } as never)).context ?? []
    const digest = must(first.find(note => note.startsWith('neuroflow digest')), 'the digest')
    expect(digest).toContain('- open tasks of this project, for the finished-task check (neuroflow-core → Command lifecycle, At end step 9): ')
    expect(digest).toContain('[project:rerun-ica] Rerun ICA (active)')
    expect(digest).toContain('[flowie:check-stats] Check stats (review)')
    expect(digest).toContain('[flowie:team] Review the poster (ready, team task in example-lab/hive)')
    expect(digest).toContain('[hive lab-team:poster] Review the poster (ready)')
    // Another project's task, one waiting in `meeting` and a done one are no candidates.
    for (const not of ['Thesis chapter', 'Already waiting', 'Old']) expect(digest).not.toContain(not)
    expect(digest).toContain('- where a finished task goes by habit (tasks.py habits; task_finish in ~/.neuroflow/user.yaml decides first): project → done (only 2 finished task(s)')
    expect(digest).toContain('flowie → meeting (4 of the last 6 finished tasks went through meeting first)')
    expect(digest).not.toContain('hive lab-team →')
    expect(runs.map(run => run.args.slice(0, run.args.indexOf('--root')).join(' ')).sort()).toEqual(['habits --level flowie', 'habits --level hive --hive lab-team', 'habits --level project'])
    expect(runs.every(run => run.timeoutMs === HABITS_TIMEOUT_MS)).toBe(true)
    // The next command: the habits are the session's, not run again (the hive's failed run is not retried either).
    const before = runs.length
    await $.command.run({ command: 'neuroflow:data-analyze', args: '' } as never)
    const second = (await $.prompt.submit({ text: '/neuroflow:data-analyze', origin: { kind: 'composer' }, wait: false } as never)).context ?? []
    expect(second.join('\n')).toContain('flowie → meeting')
    expect(runs.length).toBe(before)
    // /tasks itself gets no candidates (At end step 9 skips it).
    await $.command.run({ command: 'neuroflow:tasks', args: '--list' } as never)
    const tasks = (await $.prompt.submit({ text: '/neuroflow:tasks --list', origin: { kind: 'composer' }, wait: false } as never)).context ?? []
    expect(tasks.join('\n')).toContain('neuroflow digest for /neuroflow:tasks')
    expect(tasks.join('\n')).not.toContain('finished-task check')
  })
})
