// Neuroscience verbs for Claude Code's spinner — pure functions, no `$` (features/spinner.tsx draws them).
//
// Turns alternate 1:1: one keeps Claude Code's own word, the next shows a neuroscience verb after the neuroflow
// "spike". Verbs come from shuffle bags, so none repeats within a round; the project's phase draws FAVOURED_SHARE of
// them from its own groups and the rest from the others. The spike is the ring's dot firing, frame by frame, in a theme
// colour (neuroflow-develop → Visual style: theme keys only).

/** The four groups the verbs come in. */
export type VerbGroup = 'neuron' | 'signal' | 'statistics' | 'memory'

export const VERB_GROUPS: readonly VerbGroup[] = ['neuron', 'signal', 'statistics', 'memory']

/** The verbs, by group: neuron, signal and dynamics, statistics and ML, memory. */
export const NEURO_VERBS: Readonly<Record<VerbGroup, readonly string[]>> = {
  neuron: [
    'Firing', 'Spiking', 'Bursting', 'Depolarizing', 'Hyperpolarizing', 'Myelinating', 'Synapsing', 'Potentiating',
    'Inhibiting', 'Gating', 'Pruning', 'Sprouting', 'Rewiring', 'Habituating',
  ],
  signal: [
    'Oscillating', 'Fluctuating', 'Flowing', 'Resonating', 'Entraining', 'Phase-locking', 'Synchronizing', 'Bifurcating',
    'Propagating', 'Integrating', 'Filtering', 'Epoching', 'Re-referencing', 'Detrending', 'Convolving', 'Band-passing',
  ],
  statistics: [
    'Regressing', 'Fitting', 'Overfitting', 'Bootstrapping', 'Permuting', 'Cross-validating', 'Backpropagating',
    'Sigmoiding', 'ReLU-ing', 'Softmaxing', 'Saturating', 'XORing', 'Annealing', 'Simulating', 'Decoding', 'Thresholding',
  ],
  memory: ['Consolidating', 'Replaying', 'Dreaming', 'Encoding'],
}

export const ALL_VERBS: readonly string[] = VERB_GROUPS.flatMap(group => NEURO_VERBS[group])

/** The share of verbs a phase with groups of its own draws from them; the rest come from the other groups. */
export const FAVOURED_SHARE = 0.7

/** The groups a phase (or `wiki`) favours; one regex per row, first match wins. */
const FAVOURS: readonly { match: RegExp; groups: readonly VerbGroup[] }[] = [
  { match: /^(data|data-preprocess)$/, groups: ['signal'] },
  { match: /^data-analyze$/, groups: ['statistics'] },
  { match: /^brain-(build|run|optimize)$/, groups: ['neuron', 'signal'] },
  { match: /^(ideation|paper|wiki)$/, groups: ['memory', 'neuron'] },
]

/** The groups a phase favours, or null: no project, or a phase without groups of its own (all verbs alike). */
export const favouredGroups = (phase: string | null | undefined): readonly VerbGroup[] | null =>
  phase === null || phase === undefined ? null : (FAVOURS.find(row => row.match.test(phase))?.groups ?? null)

/**
 * Which phase weights the verbs: the first of the candidates that favours groups (the running command's name — `wiki`
 * is a command, not a phase —, its phase, the project's active phase), else none.
 */
export const verbPhase = (candidates: readonly (string | null | undefined)[]): string | null =>
  candidates.find((name): name is string => favouredGroups(name) !== null) ?? null

/** Numbers in [0, 1): Math.random in the mod, a seeded generator in tests. */
export type Random = () => number

/** What is left of the current round: the favoured verbs and the others, each a shuffle bag. */
export type VerbBag = { key: string; favoured: readonly string[]; rest: readonly string[]; last: string | null }

/** Where the alternation stands: the next slot (even: Claude Code's word, odd: a neuroscience verb) and the bags. */
export type SpinnerPlan = { slot: number; bag: VerbBag }

export const newPlan = (): SpinnerPlan => ({ slot: 0, bag: { key: '', favoured: [], rest: [], last: null } })

const shuffle = (items: readonly string[], random: Random): string[] => {
  const out = [...items]
  for (let at = out.length - 1; at > 0; at -= 1) {
    const other = Math.floor(random() * (at + 1))
    const here = out[at]
    const there = out[other]
    if (here === undefined || there === undefined) continue
    out[at] = there
    out[other] = here
  }
  return out
}

/** The verbs of the favoured groups and of the others; with no favoured groups, every verb is favoured. */
const pools = (groups: readonly VerbGroup[] | null): { favoured: readonly string[]; rest: readonly string[] } =>
  groups === null
    ? { favoured: ALL_VERBS, rest: [] }
    : {
        favoured: groups.flatMap(group => NEURO_VERBS[group]),
        rest: VERB_GROUPS.filter(group => !groups.includes(group)).flatMap(group => NEURO_VERBS[group]),
      }

/**
 * Draws one verb for the phase. Each side is a shuffle bag: no verb comes twice before the side's round is over, and a
 * new round never starts with the verb that ended the last one. A phase change starts new bags.
 */
export const drawVerb = (bag: VerbBag, phase: string | null, random: Random): { verb: string; bag: VerbBag } => {
  const groups = favouredGroups(phase)
  const key = groups === null ? 'all' : groups.join('+')
  const current: VerbBag = bag.key === key ? bag : { key, favoured: [], rest: [], last: bag.last }
  const pool = pools(groups)
  const side: 'favoured' | 'rest' = pool.rest.length === 0 || random() < FAVOURED_SHARE ? 'favoured' : 'rest'
  let round = current[side].length > 0 ? [...current[side]] : shuffle(pool[side], random)
  if (current[side].length === 0 && round.length > 1 && round[0] === current.last) round = [...round.slice(1), ...round.slice(0, 1)]
  const [verb, ...left] = round
  const chosen = verb ?? ALL_VERBS[0] ?? 'Firing'
  return { verb: chosen, bag: { ...current, [side]: left, last: chosen } }
}

/** The next turn's spinner: null keeps Claude Code's word, a string is the neuroscience verb to show. Strictly 1:1. */
export const nextTurn = (plan: SpinnerPlan, phase: string | null, random: Random): { plan: SpinnerPlan; verb: string | null } => {
  if (plan.slot % 2 === 0) return { plan: { ...plan, slot: plan.slot + 1 }, verb: null }
  const drawn = drawVerb(plan.bag, phase, random)
  return { plan: { slot: plan.slot + 1, bag: drawn.bag }, verb: drawn.verb }
}

/** The spike's frames: the ring's dot charging, firing and falling back. Each is one cell wide. */
export const SPIKE_FRAMES: readonly string[] = ['◌', '○', '◎', '◉', '●', '◉', '◎', '○']

/** The spike under reduced motion: one still frame. */
export const SPIKE_STILL = '◉'

/** How long each frame shows; with reduced motion the line still ticks once a second for its elapsed time. */
export const SPIKE_FRAME_MS = 120
export const STILL_TICK_MS = 1000

/** The spike's colour: a theme key, never a hex value. */
export const SPIKE_COLOR = 'suggestion' as const

/** The glyph for a frame count. */
export const spikeGlyph = (frame: number, still: boolean): string =>
  still ? SPIKE_STILL : (SPIKE_FRAMES[((Math.floor(frame) % SPIKE_FRAMES.length) + SPIKE_FRAMES.length) % SPIKE_FRAMES.length] ?? SPIKE_STILL)

/** Elapsed time as the spinner says it: `12s`, `1m 5s`. */
export const elapsedLabel = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

/**
 * Claude Code's "Reduce motion" setting (`prefersReducedMotion`), from the settings files' texts in increasing
 * precedence (user, project, local): the last file that sets it wins. Only that key is read; a file that is missing
 * or not JSON counts as unset.
 */
export const reducedMotion = (texts: readonly (string | null)[]): boolean => {
  let value = false
  for (const text of texts) {
    if (text === null) continue
    try {
      const parsed: unknown = JSON.parse(text)
      if (parsed !== null && typeof parsed === 'object' && 'prefersReducedMotion' in parsed) {
        const setting = (parsed as { prefersReducedMotion?: unknown }).prefersReducedMotion
        if (typeof setting === 'boolean') value = setting
      }
    } catch {
      // not JSON: unset
    }
  }
  return value
}

/** What the spike's surface module (surfaces/spike.tsx) is handed. */
export type SpikeProps = { verb: string; suffix: string; still: boolean; elapsedMs: number }
