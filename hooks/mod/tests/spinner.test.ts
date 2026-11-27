import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import {
  ALL_VERBS,
  FAVOURED_SHARE,
  NEURO_VERBS,
  SPIKE_COLOR,
  SPIKE_FRAMES,
  SPIKE_STILL,
  VERB_GROUPS,
  drawVerb,
  elapsedLabel,
  favouredGroups,
  newPlan,
  nextTurn,
  reducedMotion,
  verbPhase,
} from '../lib/verbs'
import type { Random, SpinnerPlan, VerbBag } from '../lib/verbs'
import { lines } from './drawn'
import { fakeFs } from './fakefs'
import { must } from './strict'

/** A seeded generator (mulberry32), so the statistical checks give the same answer on every run. */
const seeded = (seed: number): Random => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const draws = (count: number, phase: string | null, seed = 7): string[] => {
  const random = seeded(seed)
  let bag: VerbBag = newPlan().bag
  const out: string[] = []
  for (let at = 0; at < count; at += 1) {
    const drawn = drawVerb(bag, phase, random)
    bag = drawn.bag
    out.push(drawn.verb)
  }
  return out
}

const THEME_KEYS = /^(text|subtle|suggestion|warning|error|success)$/

describe('the verbs', () => {
  test('fifty verbs in four groups, none twice', () => {
    expect(VERB_GROUPS.map(group => NEURO_VERBS[group].length)).toEqual([14, 16, 16, 4])
    expect(ALL_VERBS.length).toBe(50)
    expect(new Set(ALL_VERBS).size).toBe(50)
  })

  test('each phase favours its groups; the wiki is a command, a phase without groups or no project favours none', () => {
    expect(favouredGroups('data')).toEqual(['signal'])
    expect(favouredGroups('data-preprocess')).toEqual(['signal'])
    expect(favouredGroups('data-analyze')).toEqual(['statistics'])
    for (const phase of ['brain-build', 'brain-run', 'brain-optimize']) expect(favouredGroups(phase)).toEqual(['neuron', 'signal'])
    for (const phase of ['ideation', 'paper', 'wiki']) expect(favouredGroups(phase)).toEqual(['memory', 'neuron'])
    for (const phase of ['experiment', 'utility', 'data-analyzer', '', null, undefined]) expect(favouredGroups(phase)).toBe(null)
    // The running command first (its name, then its phase), then the project's active phase.
    expect(verbPhase(['wiki', 'utility', 'data'])).toBe('wiki')
    expect(verbPhase(['idk', 'utility', 'data-analyze'])).toBe('data-analyze')
    expect(verbPhase([undefined, undefined, null])).toBe(null)
  })

  test('strict 1:1 alternation: Claude Code\'s word, then a neuroscience verb', () => {
    const random = seeded(1)
    let plan: SpinnerPlan = newPlan()
    const kinds: string[] = []
    for (let at = 0; at < 40; at += 1) {
      const turn = nextTurn(plan, at < 20 ? 'data' : null, random)
      plan = turn.plan
      kinds.push(turn.verb === null ? 'built-in' : 'neuro')
      if (turn.verb !== null) expect(ALL_VERBS).toContain(turn.verb)
    }
    expect(kinds).toEqual(Array.from({ length: 40 }, (_, at) => (at % 2 === 0 ? 'built-in' : 'neuro')))
  })

  test('a shuffle bag: no verb repeats within a round, nor across the seam of two rounds', () => {
    // No project: one bag of all fifty.
    const all = draws(150, null)
    for (let round = 0; round < 3; round += 1) expect(new Set(all.slice(round * 50, round * 50 + 50)).size).toBe(50)
    // A phase: each side is its own bag; the favoured verbs' rounds hold each verb once.
    const favoured = new Set(NEURO_VERBS.statistics)
    const picks = draws(1000, 'data-analyze').filter(verb => favoured.has(verb))
    for (let start = 0; start + 16 <= picks.length; start += 16) expect(new Set(picks.slice(start, start + 16)).size).toBe(16)
    for (const sequence of [all, draws(1000, 'data-analyze'), draws(1000, 'ideation', 3)]) {
      for (let at = 1; at < sequence.length; at += 1) expect(sequence[at]).not.toBe(sequence[at - 1])
    }
  })

  test(`over 1,000 draws a phase takes about ${FAVOURED_SHARE * 100}% from its own groups`, () => {
    for (const phase of ['data', 'data-preprocess', 'data-analyze', 'brain-build', 'brain-run', 'brain-optimize', 'ideation', 'paper', 'wiki']) {
      const groups = must(favouredGroups(phase), phase)
      const own = new Set(groups.flatMap(group => NEURO_VERBS[group]))
      const share = draws(1000, phase, 11).filter(verb => own.has(verb)).length / 1000
      expect(share).toBeGreaterThan(FAVOURED_SHARE - 0.05)
      expect(share).toBeLessThan(FAVOURED_SHARE + 0.05)
    }
    // No project, or another phase: every verb alike, so every group shows up in its own measure.
    for (const phase of [null, 'experiment']) {
      const sequence = draws(1000, phase, 5)
      for (const group of VERB_GROUPS) {
        const share = sequence.filter(verb => NEURO_VERBS[group].includes(verb)).length / 1000
        expect(Math.abs(share - NEURO_VERBS[group].length / 50)).toBeLessThan(0.02)
      }
    }
  })

  test('the spike: one cell a frame, a theme colour, a still frame under reduced motion', () => {
    expect(SPIKE_FRAMES).toEqual(['◌', '○', '◎', '◉', '●', '◉', '◎', '○'])
    for (const glyph of [...SPIKE_FRAMES, SPIKE_STILL]) expect([...glyph].length).toBe(1)
    expect(SPIKE_COLOR).toMatch(THEME_KEYS)
    expect(elapsedLabel(12_400)).toBe('12s')
    expect(elapsedLabel(65_000)).toBe('1m 5s')
    expect(elapsedLabel(-5)).toBe('0s')
  })

  test('reduce motion: the last settings file that sets it wins; other keys and broken files are ignored', () => {
    expect(reducedMotion([null, null, null])).toBe(false)
    expect(reducedMotion(['{"prefersReducedMotion": true}', null, null])).toBe(true)
    expect(reducedMotion(['{"prefersReducedMotion": true}', '{"model": "x"}', '{"prefersReducedMotion": false}'])).toBe(false)
    expect(reducedMotion(['not json', '{"prefersReducedMotion": "yes"}', null])).toBe(false)
  })
})

// In a session: Claude Code's spinner as a mounted Spinner site, with the engine's own drawing stubbed beneath the
// plugins (it records the word it was asked to draw).

const ROOT = '/work/proj'
const SPIN = { word: 'Sauteing', message: null, suffix: '…', mode: 'requesting' } as const
type Seen = { words: string[] }

const project = (phase: string): Record<string, string> => ({
  [`${ROOT}/.neuroflow/project_config.md`]: `---\nnf_schema: 1\nproject_name: Oddball\nactive_phase: ${phase}\n---\n`,
  [`${ROOT}/.neuroflow/flow.md`]: '# flow\n',
})

const COMMANDS: Record<string, string> = {
  '*/commands/idk.md': '---\nname: idk\nphase: utility\nlifecycle: quiet\n---\n',
  '*/commands/data-analyze.md': '---\nname: data-analyze\nphase: data-analyze\nlifecycle: full\n---\n',
  '*/.claude-plugin/plugin.json': '{"name": "neuroflow-fixture", "version": "0.2.22"}',
}

const setUp = (on: On, files: Record<string, string>, cwd = ROOT): Seen => {
  const seen: Seen = { words: [] }
  fakeFs(on, { ...COMMANDS, ...files }, cwd)
  mock.env(on, { HOME: '/home/me' })
  mock.store(on)
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.notice', () => ({ value: undefined }))
  on('command.run', () => ({ text: '', ref: 1 }))
  on('turn.complete', () => ({ text: 'done' }) as never)
  on('ui.render', ($, e) => {
    if (e.component === 'Spinner') seen.words.push((e.props as { word: string }).word)
    return { type: 'engine', ref: 7 } as never
  })
  return seen
}

/** One turn's spinner: mounted, read, let go, and the turn closed. What the person saw, as plain data. */
const turn = async ($: Engine, surface: 'terminal' | 'desktop' = 'terminal', props: Record<string, unknown> = SPIN) => {
  const ui = await $.ui.mount({ plugin: 'neuroflow', surface, component: 'Spinner', requestId: 'main', props } as never)
  const tree = (await ui.drawn()) as unknown as { type: string; props?: Record<string, unknown> }
  const inner = tree.type === 'Client' ? await ui.drawn({ in: 'nf-spike' } as never) : null
  await ui.unmount()
  await $.turn.complete({ reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false, turnId: 't' } as never)
  return { tree, inner, rows: inner === null ? [] : lines(inner) }
}

/** Every `color` prop in a drawn tree. */
const colours = (node: unknown): string[] => {
  if (node === null || typeof node !== 'object') return []
  if (Array.isArray(node)) return node.flatMap(colours)
  const element = node as { props?: { color?: unknown }; children?: unknown }
  const own = typeof element.props?.color === 'string' ? [element.props.color] : []
  return [...own, ...colours(element.children)]
}

describe('the spinner in a session', () => {
  test('turns alternate; a neuroscience turn draws the spike before its verb, the other is Claude Code\'s own line', { options: { runtime: 'observe' } }, async ($, on) => {
    const seen = setUp(on, project('data-analyze'))
    mock.clock(on, { now: 0 })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    const kinds: string[] = []
    for (let at = 0; at < 6; at += 1) {
      const drawn = await turn($)
      if (drawn.tree.type === 'Client') {
        kinds.push('neuro')
        expect(String(drawn.tree.props?.module)).toMatch(/surfaces\/spike\.tsx$/)
        expect([...SPIKE_FRAMES, SPIKE_STILL]).toContain(must(drawn.rows[0], 'the spike'))
        expect(ALL_VERBS).toContain(must(drawn.rows[1], 'the verb').trim().replace(/…$/, ''))
      } else {
        kinds.push('built-in')
        expect(drawn.tree).toMatchObject({ type: 'engine' })
        expect(drawn.inner).toBe(null)
      }
    }
    expect(kinds).toEqual(['built-in', 'neuro', 'built-in', 'neuro', 'built-in', 'neuro'])
    // Claude Code's own turns reach the engine with its word as it came; a neuroscience turn never asks it to draw.
    expect(seen.words).toEqual(['Sauteing', 'Sauteing', 'Sauteing'])
  })

  test('the spike animates in the theme\'s suggestion colour; a frame never changes the line\'s width; the time runs on', { options: { runtime: 'observe' } }, async ($, on) => {
    setUp(on, project('paper'))
    const clock = mock.clock(on, { now: 0 })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await turn($)
    const ui = await $.ui.mount({ plugin: 'neuroflow', surface: 'terminal', component: 'Spinner', requestId: 'main', props: SPIN })
    const glyphs: string[] = []
    const widths = new Set<number>()
    for (let at = 0; at < SPIKE_FRAMES.length; at += 1) {
      const inner = await ui.drawn({ in: 'nf-spike' } as never)
      const rows = lines(inner)
      glyphs.push(must(rows[0], 'the spike'))
      widths.add([...rows.join('')].length)
      for (const colour of colours(inner)) expect(colour).toMatch(THEME_KEYS)
      expect(colours(inner)[0]).toBe('suggestion')
      await ui.advance(120)
    }
    expect(glyphs).toEqual([...SPIKE_FRAMES])
    expect(widths.size).toBe(1)
    expect(colours(await ui.drawn())).toEqual([])
    expect(lines(await ui.drawn({ in: 'nf-spike' } as never)).join('')).toContain('(0s)')
    // A redraw (the turn's mode changes) re-bases the time on the clock, keeping the verb.
    const verb = must(lines(await ui.drawn({ in: 'nf-spike' } as never))[1], 'the verb')
    await clock.advance(42_000)
    await ui.redraw({ ...SPIN, mode: 'tool-use' } as never)
    const after = lines(await ui.drawn({ in: 'nf-spike' } as never))
    expect(after[1]).toBe(verb)
    expect(after.join('')).toContain('(42s)')
    await ui.unmount()
  })

  test('reduce motion in Claude Code\'s settings: a still ◉', { options: { runtime: 'observe' } }, async ($, on) => {
    setUp(on, { ...project('data'), '/home/me/.claude/settings.json': '{"prefersReducedMotion": true}' })
    mock.clock(on, { now: 0 })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await turn($)
    const ui = await $.ui.mount({ plugin: 'neuroflow', surface: 'terminal', component: 'Spinner', requestId: 'main', props: SPIN })
    for (let at = 0; at < 4; at += 1) {
      expect(lines(await ui.drawn({ in: 'nf-spike' } as never))[0]).toBe('◉')
      await ui.advance(120)
    }
    await ui.unmount()
  })

  test('neuro_verbs: off leaves the spinner untouched', { options: { runtime: 'observe', neuro_verbs: 'off' } }, async ($, on) => {
    const seen = setUp(on, project('data'))
    mock.clock(on, { now: 0 })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    for (let at = 0; at < 4; at += 1) expect((await turn($)).tree).toMatchObject({ type: 'engine' })
    expect(seen.words).toEqual(['Sauteing', 'Sauteing', 'Sauteing', 'Sauteing'])
  })

  test('a quiet command (/idk) leaves it untouched, and so does the quiet that follows it', { options: { runtime: 'observe' } }, async ($, on) => {
    setUp(on, project('data'))
    mock.clock(on, { now: 0 })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    for (let at = 0; at < 4; at += 1) {
      await $.command.run({ command: 'neuroflow:idk', args: '' } as never)
      expect((await turn($)).tree).toMatchObject({ type: 'engine' })
    }
    // The next neuroflow command ends the quiet; the alternation starts where it stood.
    await $.command.run({ command: 'neuroflow:data-analyze', args: '' } as never)
    expect((await turn($)).tree).toMatchObject({ type: 'engine' })
    await $.command.run({ command: 'neuroflow:data-analyze', args: '' } as never)
    expect((await turn($)).tree.type).toBe('Client')
  })

  test('no project: no crash, verbs from every group', { options: { runtime: 'observe' } }, async ($, on) => {
    setUp(on, {}, '/work/elsewhere')
    mock.clock(on, { now: 0 })
    await $.session.start({ cwd: '/work/elsewhere', surface: 'terminal', isInteractive: true })
    expect((await turn($)).tree).toMatchObject({ type: 'engine' })
    const drawn = await turn($)
    expect(drawn.tree.type).toBe('Client')
    expect(ALL_VERBS).toContain(must(drawn.rows[1], 'the verb').trim().replace(/…$/, ''))
  })

  test('a word a state overrides (message) and the desktop\'s step row are left alone', { options: { runtime: 'observe' } }, async ($, on) => {
    setUp(on, project('data'))
    mock.clock(on, { now: 0 })
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await turn($)
    expect((await turn($, 'terminal', { ...SPIN, message: 'Compacting conversation' })).tree).toMatchObject({ type: 'engine' })
    expect((await turn($, 'desktop', { ...SPIN, word: 'Creating notes.md' })).tree).toMatchObject({ type: 'engine' })
    // Neither took the neuroscience turn: the next terminal turn still has it.
    expect((await turn($)).tree.type).toBe('Client')
  })
})
