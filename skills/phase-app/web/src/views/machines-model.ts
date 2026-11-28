// The other machines' pure pieces (tested): a machine's state as a glyph and words (never colour alone), a project's
// git state as one line, and which reachable machines hold a project, for "Give to Claude on {machine}".

import type { Machine, MachineProject, MachineState } from '../api/machines'
import type { GlyphName } from '../design/Glyph'

export const MACHINE_STATE: Record<MachineState, { glyph: GlyphName; word: string }> = {
  ok: { glyph: 'current', word: 'reachable' },
  unreachable: { glyph: 'warn', word: 'unreachable' },
  auth: { glyph: 'warn', word: 'ssh sign-in refused' },
  'no-neuroflow': { glyph: 'warn', word: 'no neuroflow there' },
  version: { glyph: 'warn', word: 'another neuroflow version' },
  error: { glyph: 'warn', word: 'the check failed' },
  unknown: { glyph: 'not-started', word: 'not checked yet' },
}

/** "reachable", "unreachable — no connection: VPN? (…)", "not checked yet". */
export function machineWords(m: Pick<Machine, 'state' | 'why' | 'probing'>): string {
  const word = MACHINE_STATE[m.state].word
  if (m.state === 'unknown' && m.probing) return 'checking…'
  return m.state === 'ok' || !m.why ? word : `${word} — ${m.why}`
}

/** "main · 2 behind · uncommitted changes", "main · up to date", "not a git repository". */
export function gitWords(p: Pick<MachineProject, 'branch' | 'ahead' | 'behind' | 'dirty'>): string {
  if (p.dirty === null && p.branch === null) return 'not a git repository'
  const parts = [p.branch ?? 'no branch']
  if (p.ahead) parts.push(`${p.ahead} ahead`)
  if (p.behind) parts.push(`${p.behind} behind`)
  if (p.ahead === null && p.behind === null) parts.push('no upstream')
  else if (!p.ahead && !p.behind) parts.push('up to date')
  if (p.dirty) parts.push('uncommitted changes')
  return parts.join(' · ')
}

/** "2 running · 1 needs you · 3 queued", or "nothing for Claude" when all are zero. */
export function workWords(c: { running: number; needs: number; queued: number }): string {
  const parts = [
    c.running ? `${c.running} running` : '',
    c.needs ? `${c.needs} ${c.needs === 1 ? 'needs' : 'need'} you` : '',
    c.queued ? `${c.queued} queued` : '',
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : 'nothing for Claude'
}

/** The reachable machines that hold the project `card` and run the agent for this person (agent_remote on there). */
export function machinesFor(card: string | null | undefined, machines: Machine[] | undefined): Machine[] {
  if (!card) return []
  return (machines ?? []).filter(m => m.state === 'ok' && m.agent_remote && m.projects.some(p => p.project === card))
}
