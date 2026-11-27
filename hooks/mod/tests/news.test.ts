import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import type { NfSnapshot } from '../../../types'
import { bandActions, bandItems, newsBandItem } from '../features/views'
import { newsArgs, newsFromState, newsShows } from '../features/status'
import { VIEW_KEYS } from '../lib/keys'
import { buttons, keyProblems, lines } from './drawn'
import { fakeFs } from './fakefs'
import { must, pause, typed } from './strict'

// The what's-new notice after an update (neuroflow-core → Command lifecycle, step 3): news.py --state decides it, the
// band shows `◌ neuroflow X · what's new — /news` and its key runs /neuroflow:news, until that runs or the window ends.

const NOW = new Date(2026, 10, 27, 10, 0).getTime()
const LINE = "neuroflow 0.2.32 · what's new — /news"
const DUE = { running: '0.2.32', state: 'due', due: true, line: LINE, window: { source: 'installed', until_epoch_ms: NOW + 2 * 86_400_000 } }

const snapshot = (over: Partial<NfSnapshot> = {}): NfSnapshot => ({
  root: '/work/proj',
  nfSchema: 1,
  dialect: 'frontmatter',
  pluginVersion: '0.2.32',
  runningVersion: '0.2.32',
  projectName: 'Oddball',
  phase: 'data-analyze',
  mode: 'critic',
  recommendedPhases: ['data', 'data-analyze', 'paper'],
  rawRoots: [],
  paperAuto: false,
  ethics: null,
  prereg: null,
  deadlines: [],
  phasesVisited: ['data', 'data-analyze'],
  loops: [],
  meetings: [],
  wellbeingDue: false,
  ethicsNotApplicable: false,
  flowieProfiles: [],
  wikiCapture: null,
  wikiPending: 0,
  problems: [],
  loadedAt: 0,
  ...over,
})

describe('the notice from news.py', () => {
  test('only a due state with its line becomes a notice; the window\'s end comes along', () => {
    expect(newsFromState(DUE)).toEqual({ version: '0.2.32', line: LINE, until: NOW + 2 * 86_400_000 })
    for (const state of ['seen', 'new', 'over']) expect(newsFromState({ running: '0.2.32', state, due: false, line: null }), state).toBe(null)
    expect(newsFromState(null)).toBe(null)
    expect(newsFromState({ due: true, running: '0.2.32' })).toBe(null)
    expect(newsFromState({ ...DUE, window: null })).toEqual({ version: '0.2.32', line: LINE, until: null })
  })

  test('it shows until the window ends', () => {
    const news = must(newsFromState(DUE), 'the notice')
    expect(newsShows(news, NOW)).toBe(true)
    expect(newsShows(news, NOW + 2 * 86_400_000)).toBe(false)
    expect(newsShows({ ...news, until: null }, NOW + 365 * 86_400_000)).toBe(true)
    expect(newsShows(null, NOW)).toBe(false)
  })

  test('the mod asks with --write only where it may write, and names the project', () => {
    expect(newsArgs('/work/proj', false)).toEqual(['--state', '--json', '--project', '/work/proj'])
    expect(newsArgs('/work/proj', true)).toEqual(['--state', '--json', '--write', '--project', '/work/proj'])
    expect(newsArgs(null, false)).toEqual(['--state', '--json'])
  })
})

describe('the notice on the band', () => {
  const news = { version: '0.2.32', line: LINE, until: null }

  test('the quiet band shows it too, behind the version notice, with i for /neuroflow:news', () => {
    const quiet = bandItems(snapshot({ pluginVersion: '0.2.31' }), true, null, news)
    expect(quiet.map(item => item.text)).toEqual([
      'neuroflow 0.2.32 is installed; this project is on 0.2.31 — run /neuroflow:migrate to bring the project, your flowie and the team hive up to date',
      LINE,
    ])
    const alone = bandItems(snapshot(), true, null, news)
    expect(alone.map(item => [item.glyph, item.text])).toEqual([['', LINE]])
    expect(must(alone[0], 'the notice').actions?.map(action => [action.key, action.hotkey, action.command, action.args])).toEqual([['nf-news', 'i', 'neuroflow:news', '']])
    expect(VIEW_KEYS.band.i).toBe('news')
    expect(bandItems(snapshot(), true)).toEqual([])
  })

  test('its key comes with it wherever the band shows it, like migrate\'s', () => {
    const items = bandItems(snapshot({ deadlines: [{ date: '2026-11-28', what: 'Abstract', gates: null, daysLeft: 1 }] }), false, null, news)
    expect(bandActions(items.slice(0, 2)).map(action => `${action.key} ${action.hotkey}`)).toEqual(['nf-news i'])
    expect(bandActions(items.slice(0, 1))).toEqual([])
    expect(newsBandItem(news).quietToo).toBe(true)
  })
})

describe('the notice in a session', () => {
  const project = '/work/proj'
  const band = (bodyColumns = 120) => ({
    plugin: 'neuroflow', surface: 'terminal', component: 'AbovePrompt',
    props: { hasSurvey: false, isWorking: false, maxRows: 4, bodyColumns, scroll: { offset: 0, bodyRows: 4 }, view: {} },
  })
  const isNews = (argv: readonly string[]): boolean => argv.some(part => /news\.py$/.test(part))
  /**
   * A project on the running version. news.py prints each state `answers` gives, one per run (the last one again
   * after that); `undefined` stands for a run that printed nothing (no Python, a broken install).
   */
  const setUp = (on: On, answers: readonly unknown[]) => {
    fakeFs(on, {
      [`${project}/.neuroflow/project_config.md`]: '---\nnf_schema: 1\nproject_name: Oddball\nactive_phase: data\nplugin_version: 0.2.32\n---\n',
      '*/.claude-plugin/plugin.json': '{"name": "neuroflow-fixture", "version": "0.2.32"}',
      '*/commands/idk.md': '---\nname: idk\nphase: utility\nlifecycle: quiet\n---\n',
    }, project)
    mock.env(on, { HOME: '/home/me' })
    mock.clock(on, { now: NOW })
    mock.store(on)
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('ui.status', () => ({ value: undefined }))
    // Beneath the mod: what the engine draws when the band has nothing to say.
    on('ui.render', () => ({ type: 'Text', children: ['(the engine draws its own band)'] }) as never)
    const ran: string[][] = []
    let at = 0
    on('process.run', ($, e) => {
      const argv = [...(e as unknown as { argv: string[] }).argv]
      ran.push(argv)
      const answer = isNews(argv) ? answers[Math.min(at++, answers.length - 1)] : undefined
      const due = (answer as { due?: unknown } | undefined)?.due === true
      return {
        value: answer === undefined
          ? { exitCode: 2, stdout: '', stderr: 'no such script', isStdoutTruncated: false, isStderrTruncated: false }
          : { exitCode: due ? 1 : 0, stdout: JSON.stringify(answer), stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
      }
    })
    const commands: string[] = []
    on('command.run', ($, e) => {
      commands.push(e.command)
      return { text: '' }
    })
    return { ran, commands }
  }
  const drawnBand = async ($: Engine): Promise<unknown> => {
    const ui = await $.ui.mount(band() as never)
    const tree = await ui.drawn()
    await ui.unmount()
    return tree
  }
  const start = async ($: Engine, cwd = project, isInteractive = true): Promise<void> => {
    await $.session.start({ cwd, surface: 'terminal', isInteractive })
    // news.py runs after the session started, not awaited by it.
    await pause(20)
  }

  test('due: the band reads `◌ neuroflow 0.2.32 · what\'s new — /news`, and i runs /neuroflow:news and drops it', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const { ran, commands } = setUp(on, [DUE])
    await start($)
    // Observe mode writes nothing: news.py runs without --write, for this project.
    expect(must(ran.find(isNews), 'the news.py run').slice(-4)).toEqual(['--state', '--json', '--project', project])
    const ui = await $.ui.mount(band() as never)
    const tree = await ui.drawn()
    expect(lines(tree).slice(0, 2)).toEqual(['◌', LINE])
    expect(buttons(tree).map(button => `${button.hotkey}: ${button.label}`)).toEqual(["i: what's new", 'd: dashboard', 'x: hide today'])
    expect(keyProblems(tree, 'band')).toEqual([])
    await ui.press({ key: 'nf-news' })
    expect(commands).toEqual(['neuroflow:news'])
    await ui.unmount()
    expect(lines(await drawnBand($))).not.toContain(LINE)
  })

  test('typing /neuroflow:news drops it too', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    setUp(on, [DUE])
    await start($)
    expect(lines(await drawnBand($))).toContain(LINE)
    await $.command.run({ command: 'neuroflow:news', args: '', ...typed } as never)
    expect(lines(await drawnBand($))).not.toContain(LINE)
  })

  test('not due — seen, a new person, the window over — or no answer at all: no line', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const answers: unknown[] = [
      { running: '0.2.32', state: 'seen', due: false, line: null },
      { running: '0.2.32', state: 'new', due: false, line: null, writes: { news_seen: '0.2.32' } },
      { running: '0.2.32', state: 'over', due: false, line: null },
      undefined,
    ]
    const { ran } = setUp(on, answers)
    for (const answer of answers) {
      await start($)
      expect(JSON.stringify(await drawnBand($)), JSON.stringify(answer ?? 'no answer')).not.toContain("what's new")
    }
    expect(ran.filter(isNews).length).toBeGreaterThanOrEqual(answers.length)
  })

  test('the window ends during the session: the line goes', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const { ran } = setUp(on, [{ ...DUE, window: { source: 'installed', until_epoch_ms: NOW - 1 } }])
    await start($)
    expect(ran.filter(isNews).length).toBe(1)
    expect(lines(await drawnBand($))).not.toContain(LINE)
  })

  test('with runtime on, news.py records what the state needs (--write)', { options: { runtime: 'on', band: 'quiet' } }, async ($, on) => {
    const { ran } = setUp(on, [DUE])
    await start($)
    expect(must(ran.find(isNews), 'the news.py run')).toContain('--write')
    expect(lines(await drawnBand($))).toContain(LINE)
  })

  test('a headless session and a folder without a project never ask; a quiet command silences the line', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const { ran } = setUp(on, [DUE])
    await start($, project, false)
    await start($, '/elsewhere')
    expect(ran.filter(isNews)).toEqual([])
    await start($)
    expect(lines(await drawnBand($))).toContain(LINE)
    await $.command.run({ command: 'neuroflow:idk', args: '', ...typed } as never)
    expect(lines(await drawnBand($))).not.toContain(LINE)
  })

  test('the band off: news.py is not run', { options: { runtime: 'observe', band: 'off' } }, async ($, on) => {
    const { ran } = setUp(on, [DUE])
    await start($)
    expect(ran.filter(isNews)).toEqual([])
  })
})
