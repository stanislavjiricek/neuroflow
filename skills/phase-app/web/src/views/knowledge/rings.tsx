// Two rings of the ring language (plan item 10), drawn from the ring's own geometry (DIAL):
//  - WikiGraph: a wiki's pages as dots on the ring, grouped by folder, their [[links]] as chords bent
//    through the centre; the page you read sits highlighted with its neighbours.
//  - GliaDial: the 24-hour dial of glia. Now sits at the top like the current phase; the last day's runs
//    lie on the ring counter-clockwise from it, the next day's schedule slots on an inner ring clockwise.

import { DIAL, num } from '../../design/ring-geometry'
import type { GliaDay } from './data'
import { dialPoint, dialTurn, hourTicks, neighbours, runState, type Graph } from './model'
import { askAttr } from '../ai/ask-object'

export function WikiGraph({ graph, selected, onPick, level, size = 360 }: { graph: Graph; selected: string | null; onPick: (path: string) => void; level?: string; size?: number }) {
  const R = DIAL
  const c = R.box / 2
  const near = selected ? neighbours(graph, selected) : new Set<string>()
  const label = `Wiki graph: ${graph.nodes.length} pages in ${graph.groups.length} ${graph.groups.length === 1 ? 'group' : 'groups'}, ${graph.edges.length} links`
  return (
    <svg class="kn-graph" viewBox={`0 0 ${R.box} ${R.box}`} width={size} height={size} role="img" aria-label={label}>
      <circle class="kn-graph__ring" cx={c} cy={c} r={R.r} />
      {graph.groups.length > 1 && graph.groups.map(g => {
        const [x0, y0] = dialPoint(g.from, R.r + 14)
        const [x1, y1] = dialPoint(Math.max(g.to, g.from + 0.0001), R.r + 14)
        const large = g.to - g.from > 0.5 ? 1 : 0
        return <path key={g.name} class="kn-graph__group" d={`M${num(x0)} ${num(y0)}A${R.r + 14} ${R.r + 14} 0 ${large} 1 ${num(x1)} ${num(y1)}`} />
      })}
      {graph.edges.map((e, i) => {
        const lit = selected !== null && (e.from === selected || e.to === selected)
        return <path key={i} class={`kn-graph__edge${lit ? ' is-lit' : ''}${selected && !lit ? ' is-dim' : ''}`} d={e.d} />
      })}
      {graph.nodes.map(n => {
        const state = n.path === selected ? 'is-current' : near.has(n.path) ? 'is-near' : n.degree === 0 ? 'is-alone' : ''
        return (
          <circle key={n.path} class={`kn-graph__dot ${state}`} cx={num(n.x)} cy={num(n.y)} r={n.path === selected ? R.topR * 2.2 : R.dotR * 1.4}
            data-page={n.path} data-ask={askAttr({ kind: 'page', id: n.path, title: n.title, level })} onClick={() => onPick(n.path)}>
            <title>{n.title}</title>
          </circle>
        )
      })}
    </svg>
  )
}

export function GliaDial({ day, size = 300 }: { day: GliaDay; size?: number }) {
  const R = DIAL
  const c = R.box / 2
  const now = day.now_ts
  const inner = R.r - 34
  const ticks = hourTicks(now)
  const failed = day.runs.filter(r => runState(r.status) === 'failed').length
  const label = `The last 24 hours: ${day.runs.length} ${day.runs.length === 1 ? 'run' : 'runs'}, ${failed} failed; ${day.schedule.length} scheduled in the next 24 hours`
  const [tx, ty] = dialPoint(0)
  return (
    <svg class="kn-dial" viewBox={`0 0 ${R.box} ${R.box}`} width={size} height={size} role="img" aria-label={label}>
      <circle class="kn-dial__ring" cx={c} cy={c} r={R.r} />
      <circle class="kn-dial__inner" cx={c} cy={c} r={inner} />
      {ticks.map((t, i) => {
        const [x0, y0] = dialPoint(t.turn, R.tickIn)
        const [x1, y1] = dialPoint(t.turn, t.label ? R.tickMajor + 4 : R.tickMinor)
        const [lx, ly] = dialPoint(t.turn, inner - 22)
        return (
          <g key={i}>
            <line class={`kn-dial__tick${t.label ? ' is-major' : ''}`} x1={num(x0)} y1={num(y0)} x2={num(x1)} y2={num(y1)} />
            {t.label && <text class="kn-dial__hour" x={num(lx)} y={num(ly)} text-anchor="middle" dominant-baseline="middle">{String(t.hour).padStart(2, '0')}</text>}
          </g>
        )
      })}
      {day.schedule.map((s, i) => {
        const [x, y] = dialPoint(dialTurn(s.ts, now), inner)
        return <circle key={`s${i}`} class={`kn-dial__slot${s.enabled ? '' : ' is-off'}`} cx={num(x)} cy={num(y)} r={R.dotR * 1.5}><title>{`${s.rule} at ${s.at}`}</title></circle>
      })}
      {day.runs.map((r, i) => {
        const [x, y] = dialPoint(dialTurn(r.ts, now))
        return <circle key={`r${i}`} class={`kn-dial__run is-${runState(r.status)}`} cx={num(x)} cy={num(y)} r={R.dotR * 1.8}><title>{`${r.rule} on ${r.unit}: ${r.status}`}</title></circle>
      })}
      <circle class="kn-dial__now" cx={num(tx)} cy={num(ty)} r={R.topR * 1.6} />
      <text class="kn-dial__centre" x={c} y={c - 8} text-anchor="middle">{day.runs.length}</text>
      <text class="kn-dial__sub" x={c} y={c + 18} text-anchor="middle">runs in 24 h</text>
    </svg>
  )
}
