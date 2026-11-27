// The derived rings (neuroflow-develop → Visual style; plan item 10, the ring language). All are the
// one ring at another job, drawn from the same geometry:
//  - MiniRing: a project's phases at icon size (the ICON geometry, which holds down to about 48 px);
//  - SyncRing: one dot per repository; it breathes while a repository syncs;
//  - Spiking: the loader, the terminal's spike ◌ ○ ◎ ◉ ● ◉ ◎ ○, shown only where something takes time;
//  - AgendaRing: a meeting's agenda as arcs of the ring, with the clock hand;
//  - PeopleRing: the people of a level as dots, those present filled.

import { DIAL, MINI, PHASES, at, dot, num, ringArcs, turnToTop, type Ring } from './ring-geometry'
import { PHASE_IDS } from './phases'
import type { RepoSync, SyncState } from '../api/types'

// ── MiniRing ──────────────────────────────────────────────────────────────────────────────────
export function MiniRing({ phase, visited = [], size = 44, label }: { phase: string; visited?: string[]; size?: number; label?: string }) {
  const R = MINI
  const k = Math.max(0, PHASE_IDS.indexOf(phase as (typeof PHASE_IDS)[number]))
  const c = R.box / 2
  return (
    <svg
      class="ap-mini"
      viewBox={`0 0 ${R.box} ${R.box}`}
      width={size}
      height={size}
      role="img"
      aria-label={label ?? `phase ${phase}, ${k + 1} of ${PHASES}`}
    >
      <g style={{ transform: `rotate(${turnToTop(k)}deg)`, transformOrigin: `${c}px ${c}px` }}>
        <path class="ap-mini__line" d={ringArcs({ ...R, topR: R.dotR })} stroke-width={R.ringW} />
        {PHASE_IDS.map((id, i) => {
          const [x, y] = dot(R, i)
          const state = i === k ? 'current' : visited.includes(id) ? 'visited' : 'open'
          return <circle key={id} class={`ap-mini__dot is-${state}`} cx={num(x)} cy={num(y)} r={i === k ? R.topR : R.dotR} />
        })}
      </g>
    </svg>
  )
}

// ── SyncRing ──────────────────────────────────────────────────────────────────────────────────
export const SYNC_WORD: Record<SyncState, string> = {
  synced: 'synced',
  syncing: 'syncing',
  behind: 'behind',
  resolving: 'resolving',
  'needs-you': 'needs you',
  offline: 'offline',
  auth: 'sign-in needed',
}

/** The one word for several repositories: the state that most needs the person wins. */
export function overallSync(repos: RepoSync[]): SyncState {
  const order: SyncState[] = ['needs-you', 'auth', 'offline', 'resolving', 'syncing', 'behind', 'synced']
  for (const state of order) if (repos.some(r => r.state === state)) return state
  return 'synced'
}

export function SyncRing({ repos, size = 22 }: { repos: RepoSync[]; size?: number }) {
  const R: Ring = { ...MINI, dotR: 64, topR: 64 }
  const n = Math.max(repos.length, 1)
  const c = R.box / 2
  const state = overallSync(repos)
  const busy = repos.some(r => r.state === 'syncing' || r.state === 'resolving')
  return (
    <svg
      class={`ap-sync is-${state}${busy ? ' is-busy' : ''}`}
      viewBox={`0 0 ${R.box} ${R.box}`}
      width={size}
      height={size}
      aria-hidden="true"
      data-state={state}
    >
      <circle class="ap-sync__line" cx={c} cy={c} r={R.r} />
      {repos.map((repo, i) => {
        const [x, y] = at(R, R.r, i / n)
        return <circle key={repo.key} class={`ap-sync__dot is-${repo.state}`} cx={num(x)} cy={num(y)} r={R.dotR} />
      })}
    </svg>
  )
}

// ── Spiking ───────────────────────────────────────────────────────────────────────────────────
/** The spike's frames, as in the terminal. */
export const SPIKE = ['◌', '○', '◎', '◉', '●', '◉', '◎', '○'] as const

function spikeFrame(ch: (typeof SPIKE)[number]) {
  switch (ch) {
    case '◌': return <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.2 1.9" />
    case '○': return <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.4" />
    case '◎': return <><circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.4" /><circle cx="8" cy="8" r="2.4" fill="none" stroke="currentColor" stroke-width="1.2" /></>
    case '◉': return <><circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.4" /><circle cx="8" cy="8" r="3" fill="currentColor" /></>
    case '●': return <circle cx="8" cy="8" r="6" fill="currentColor" />
  }
}

export function Spiking({ label = 'Loading', size = 16 }: { label?: string; size?: number }) {
  return (
    <span class="ap-spike" role="status" aria-label={label}>
      <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true">
        {SPIKE.map((ch, i) => (
          <g key={i} class="ap-spike__frame" style={{ animationDelay: `${i * 120 - SPIKE.length * 120}ms` }} data-frame={ch}>
            {spikeFrame(ch)}
          </g>
        ))}
        <g class="ap-spike__still">{spikeFrame('◉')}</g>
      </svg>
    </span>
  )
}

// ── AgendaRing ────────────────────────────────────────────────────────────────────────────────
export interface AgendaItem {
  title: string
  minutes: number
  state: 'done' | 'now' | 'next'
}

/** The angle-sweep of each item: its share of the meeting, with a small gap between items. */
export function agendaArcs(items: AgendaItem[], gapTurn = 0.008): { from: number; to: number }[] {
  const total = items.reduce((sum, item) => sum + Math.max(item.minutes, 0), 0) || 1
  let start = 0
  return items.map(item => {
    const share = Math.max(item.minutes, 0) / total
    const arc = { from: start + gapTurn / 2, to: start + share - gapTurn / 2 }
    start += share
    return arc
  })
}

function arcPath(R: Ring, from: number, to: number): string {
  const [x0, y0] = at(R, R.r, from)
  const [x1, y1] = at(R, R.r, to)
  const large = to - from > 0.5 ? 1 : 0
  return `M${num(x0, 2)} ${num(y0, 2)}A${R.r} ${R.r} 0 ${large} 1 ${num(x1, 2)} ${num(y1, 2)}`
}

export function AgendaRing({ items, elapsed = 0, size = 160, label = 'Agenda' }: { items: AgendaItem[]; elapsed?: number; size?: number; label?: string }) {
  const R = DIAL
  const arcs = agendaArcs(items)
  const total = items.reduce((sum, item) => sum + item.minutes, 0) || 1
  const [hx, hy] = at(R, R.r + 14, Math.min(elapsed / total, 1))
  const c = R.box / 2
  return (
    <svg class="ap-agenda" viewBox={`0 0 ${R.box} ${R.box}`} width={size} height={size} role="img" aria-label={`${label}: ${items.map(i => `${i.title} ${i.minutes} min ${i.state}`).join('; ')}`}>
      <circle class="ap-agenda__base" cx={c} cy={c} r={R.r} />
      {items.map((item, i) => <path key={i} class={`ap-agenda__arc is-${item.state}`} d={arcPath(R, arcs[i]!.from, arcs[i]!.to)} />)}
      <line class="ap-agenda__hand" x1={c} y1={c} x2={num(hx)} y2={num(hy)} />
    </svg>
  )
}

// ── PeopleRing ────────────────────────────────────────────────────────────────────────────────
export interface Person {
  handle: string
  present: boolean
}

export function PeopleRing({ people, size = 120, label = 'People' }: { people: Person[]; size?: number; label?: string }) {
  const R = DIAL
  const n = Math.max(people.length, 1)
  const c = R.box / 2
  return (
    <svg class="ap-people" viewBox={`0 0 ${R.box} ${R.box}`} width={size} height={size} role="img" aria-label={`${label}: ${people.map(p => `${p.handle} ${p.present ? 'here' : 'away'}`).join(', ')}`}>
      <circle class="ap-people__line" cx={c} cy={c} r={R.r} />
      {people.map((p, i) => {
        const [x, y] = at(R, R.r, i / n)
        return <circle key={p.handle} class={`ap-people__dot${p.present ? ' is-here' : ''}`} cx={num(x)} cy={num(y)} r="14" />
      })}
    </svg>
  )
}
