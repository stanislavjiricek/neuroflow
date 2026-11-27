// The nineteen phases in ring order: the pipeline of neuroflow-core → Phase taxonomy, then notes,
// as on the landing page's dial. The server sends the states; this list only places the dots.

export const PHASE_IDS = [
  'ideation', 'preregistration', 'grant-proposal', 'finance', 'experiment',
  'tool-build', 'tool-validate', 'data', 'data-preprocess', 'data-analyze',
  'brain-build', 'brain-optimize', 'brain-run', 'paper', 'review', 'poster',
  'write-report', 'output', 'notes',
] as const

export type PhaseId = (typeof PHASE_IDS)[number]

/** The legend of the terminal: ◉ current, ● visited, → recommended next, ○ not started. */
export type PhaseState = 'current' | 'visited' | 'next' | 'not-started'

export const STATE_WORD: Record<PhaseState, string> = {
  current: 'current',
  visited: 'visited',
  next: 'recommended next',
  'not-started': 'not started',
}

export function phaseIndex(id: string): number {
  return (PHASE_IDS as readonly string[]).indexOf(id)
}

export function phaseCommand(id: string): string {
  return `/neuroflow:${id}`
}

/** "data-analyze" → "data analyze" for prose; the id stays the label in data views. */
export function phaseWords(id: string): string {
  return id.replace(/-/g, ' ')
}
