import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import {
  ALL_VERBS,
  FAVOURED_SHARE,
  NEURO_VERBS,
  VERB_GROUPS,
  VERB_SUFFIX,
  drawVerb,
  favouredGroups,
  neuroWord,
  newPlan,
  nextTurn,
  verbPhase,
} from '../lib/verbs'
import type { Random, SpinnerPlan, VerbBag } from '../lib/verbs'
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

/** Each chunk of `size` consecutive picks holds `size` different verbs: one round of a shuffle bag. */
const roundsHoldNoRepeat = (picks: readonly string[], size: number): void => {
  for (let start = 0; start + size <= picks.length; start += size) expect(new Set(picks.slice(start, start + size)).size).toBe(size)
}

describe('the verbs', () => {
  test('fifty verbs in four groups, none twice', () => {
    expect(VERB_GROUPS.map(group => NEURO_VERBS[group].length)).toEqual([14, 16, 16, 4])
    expect(ALL_VERBS.length).toBe(50)
    expect(new Set(ALL_VERBS).size).toBe(50)
  })

  test('each phase favours its groups; the wiki is a command; a phase without groups, or none, favours none', () => {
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

  test('shuffle bags: no verb repeats within a round, nor across the seam of two rounds', () => {
    // No phase: each group is its own bag.
    const all = draws(2000, null)
    for (const group of VERB_GROUPS) roundsHoldNoRepeat(all.filter(verb => NEURO_VERBS[group].includes(verb)), NEURO_VERBS[group].length)
    // A phase: the favoured verbs are one bag, the others another.
    const analyze = draws(1000, 'data-analyze')
    roundsHoldNoRepeat(analyze.filter(verb => NEURO_VERBS.statistics.includes(verb)), 16)
    roundsHoldNoRepeat(analyze.filter(verb => !NEURO_VERBS.statistics.includes(verb)), 34)
    for (const sequence of [all, analyze, draws(1000, 'ideation', 3)]) {
      for (let at = 1; at < sequence.length; at += 1) expect(sequence[at]).not.toBe(sequence[at - 1])
    }
  })

  test(`over 1,000 draws a phase takes about ${FAVOURED_SHARE * 100}% from its own groups; without one each group 25%`, () => {
    for (const phase of ['data', 'data-preprocess', 'data-analyze', 'brain-build', 'brain-run', 'brain-optimize', 'ideation', 'paper', 'wiki']) {
      const own = new Set(must(favouredGroups(phase), phase).flatMap(group => NEURO_VERBS[group]))
      const share = draws(1000, phase, 11).filter(verb => own.has(verb)).length / 1000
      expect(share).toBeGreaterThan(FAVOURED_SHARE - 0.05)
      expect(share).toBeLessThan(FAVOURED_SHARE + 0.05)
    }
    for (const phase of [null, 'experiment']) {
      const sequence = draws(1000, phase, 5)
      for (const group of VERB_GROUPS) {
        const share = sequence.filter(verb => NEURO_VERBS[group].includes(verb)).length / 1000
        expect(share).toBeGreaterThan(0.2)
        expect(share).toBeLessThan(0.3)
      }
    }
  })

  test('the look: a lowercase verb (an acronym keeps its capitals) and a static one-cell wave for the ellipsis', () => {
    for (const verb of ALL_VERBS) if (!/[A-Z]{2,}/.test(verb)) expect(verb).toBe(verb.toLowerCase())
    expect(ALL_VERBS).toContain('spiking')
    expect(ALL_VERBS).toContain('ReLU-ing')
    expect(VERB_SUFFIX).toBe(' ~')
    expect([...VERB_SUFFIX.trim()].length).toBe(1)
    expect(neuroWord('spiking')).toEqual({ word: 'spiking', suffix: ' ~' })
  })
})

// In a session: Claude Code's spinner as a mounted Spinner site, with the engine's own drawing stubbed beneath the
// plugins; the stub records the props it was asked to draw.

const ROOT = '/work/proj'
const SPIN = { word: 'Sauteing', message: null, suffix: '…', mode: 'requesting' } as const
type Seen = { props: Record<string, unknown>[] }

const project = (phase: string, root = ROOT): Record<string, string> => ({
  [`${root}/.neuroflow/project_config.md`]: `---\nnf_schema: 1\nproject_name: Oddball\nactive_phase: ${phase}\n---\n`,
  [`${root}/.neuroflow/flow.md`]: '# flow\n',
})

const COMMANDS: Record<string, string> = {
  '*/commands/idk.md': '---\nname: idk\nphase: utility\nlifecycle: quiet\n---\n',
  '*/commands/data-analyze.md': '---\nname: data-analyze\nphase: data-analyze\nlifecycle: full\n---\n',
  '*/.claude-plugin/plugin.json': '{"name": "neuroflow-fixture", "version": "0.2.22"}',
}

const setUp = (on: On, files: Record<string, string>, cwd = ROOT): Seen => {
  const seen: Seen = { props: [] }
  fakeFs(on, { ...COMMANDS, ...files }, cwd)
  mock.env(on, { HOME: '/home/me' })
  mock.store(on)
  mock.clock(on, { now: 0 })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.notice', () => ({ value: undefined }))
  on('command.run', () => ({ text: '', ref: 1 }))
  on('turn.complete', () => ({ text: 'done' }) as never)
  on('ui.render', ($, e) => {
    if (e.component === 'Spinner') seen.props.push({ ...(e.props as Record<string, unknown>) })
    return { type: 'engine', ref: 7 } as never
  })
  return seen
}

/** One turn's spinner: mounted, drawn twice (a redraw as the turn's mode changes), let go, and the turn closed. */
const turn = async ($: Engine, seen: Seen, surface: 'terminal' | 'desktop' = 'terminal', props: Record<string, unknown> = SPIN): Promise<{ words: string[]; tree: unknown }> => {
  const from = seen.props.length
  const ui = await $.ui.mount({ plugin: 'neuroflow', surface, component: 'Spinner', requestId: 'main', props } as never)
  await ui.redraw({ ...props, mode: 'tool-use' } as never)
  const tree: unknown = await ui.drawn()
  await ui.unmount()
  await $.turn.complete({ reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false, turnId: 't' } as never)
  return { words: seen.props.slice(from).map(item => String(item.word)), tree }
}

/** The words of several turns, one per turn (both drawings of a turn say the same). */
const turns = async ($: Engine, seen: Seen, count: number): Promise<string[]> => {
  const out: string[] = []
  for (let at = 0; at < count; at += 1) {
    const { words } = await turn($, seen)
    expect(new Set(words).size).toBe(1)
    out.push(must(words[0], 'the word'))
  }
  return out
}

describe('the spinner in a session', () => {
  test('turns alternate; a neuroscience turn rewrites only the word, so the engine keeps its star and stats', { options: { runtime: 'observe' } }, async ($, on) => {
    const seen = setUp(on, project('data-analyze'))
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    for (let at = 0; at < 6; at += 1) {
      const { words, tree } = await turn($, seen)
      const word = must(words[0], 'the word')
      // The engine draws the line every turn: nothing of the mod's own, so no colour of its own either.
      expect(tree).toMatchObject({ type: 'engine' })
      if (at % 2 === 0) expect(word).toBe('Sauteing')
      else expect(ALL_VERBS).toContain(word)
    }
    // Only the word and the suffix change: Claude Code's turns keep its ellipsis, neuroflow's have the wave; the
    // message and the mode reach the engine as they came.
    for (const props of seen.props) {
      expect(props).toMatchObject({ message: null, suffix: props.word === 'Sauteing' ? '…' : VERB_SUFFIX })
    }
    expect(seen.props.map(props => props.mode)).toEqual(Array.from({ length: 12 }, (_, at) => (at % 2 === 0 ? 'requesting' : 'tool-use')))
  })

  test('a neuroscience verb always has neuroflow\'s look, Claude Code\'s word never does', { options: { runtime: 'observe' } }, async ($, on) => {
    const seen = setUp(on, project('brain-run'))
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    const words = await turns($, seen, 20)
    for (const word of words) expect(word === 'Sauteing' || ALL_VERBS.includes(word)).toBe(true)
    expect(words.filter(word => ALL_VERBS.includes(word)).length).toBe(10)
    for (const props of seen.props) expect(props.suffix).toBe(props.word === 'Sauteing' ? '…' : VERB_SUFFIX)
    expect(words.filter(word => word === 'Sauteing').length).toBe(10)
  })

  test('neuro_verbs: off leaves the spinner untouched', { options: { runtime: 'observe', neuro_verbs: 'off' } }, async ($, on) => {
    const seen = setUp(on, project('data'))
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    expect(await turns($, seen, 4)).toEqual(['Sauteing', 'Sauteing', 'Sauteing', 'Sauteing'])
  })

  test('a quiet command (/idk) leaves it untouched, and so does the quiet that follows it', { options: { runtime: 'observe' } }, async ($, on) => {
    const seen = setUp(on, project('data'))
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    for (let at = 0; at < 4; at += 1) {
      await $.command.run({ command: 'neuroflow:idk', args: '' } as never)
      expect(await turns($, seen, 1)).toEqual(['Sauteing'])
    }
    // The next neuroflow command ends the quiet; the alternation starts where it stood.
    await $.command.run({ command: 'neuroflow:data-analyze', args: '' } as never)
    expect(await turns($, seen, 1)).toEqual(['Sauteing'])
    await $.command.run({ command: 'neuroflow:data-analyze', args: '' } as never)
    expect(ALL_VERBS.includes(must((await turns($, seen, 1))[0], 'the word'))).toBe(true)
  })

  test('only where the mod is active: no project, the home folder and the plugin\'s own repository are left alone', { options: { runtime: 'observe' } }, async ($, on) => {
    const seen = setUp(on, {
      ...project('data', '/home/me'),
      ...project('data', '/work/neuroflow'),
      '/work/neuroflow/.claude-plugin/plugin.json': '{"name": "neuroflow", "version": "0.2.32"}',
    }, '/work/elsewhere')
    for (const cwd of ['/work/elsewhere', '/home/me', '/work/neuroflow']) {
      await $.session.start({ cwd, surface: 'terminal', isInteractive: true })
      expect(await turns($, seen, 4)).toEqual(['Sauteing', 'Sauteing', 'Sauteing', 'Sauteing'])
    }
  })

  test('a word a state overrides (message) and the desktop\'s step row are left alone', { options: { runtime: 'observe' } }, async ($, on) => {
    const seen = setUp(on, project('data'))
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await turns($, seen, 1)
    expect((await turn($, seen, 'terminal', { ...SPIN, message: 'Compacting conversation' })).words).toEqual(['Sauteing', 'Sauteing'])
    expect((await turn($, seen, 'desktop', { ...SPIN, word: 'Creating notes.md' })).words).toEqual(['Creating notes.md', 'Creating notes.md'])
    // Neither took the neuroscience turn: the next terminal turn still has it.
    expect(ALL_VERBS.includes(must((await turns($, seen, 1))[0], 'the word'))).toBe(true)
  })
})
