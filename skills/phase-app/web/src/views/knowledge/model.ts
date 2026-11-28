// Pure functions of the knowledge views: the radial wiki graph and the 24-hour glia dial (two rings of
// the ring language, drawn from the ring's own geometry), link resolution, search highlights, the
// decision filter and a small Markdown reader that never builds HTML from text.

import { DIAL, at, num } from '../../design/ring-geometry'
import type { Entry, Hit, WikiPage } from './data'

// ── the radial wiki graph ─────────────────────────────────────────────────────────────────────
export interface GraphNode {
  path: string
  title: string
  group: string
  x: number
  y: number
  turn: number
  degree: number
}
export interface GraphEdge { from: string; to: string; d: string }
export interface Graph {
  nodes: GraphNode[]
  edges: GraphEdge[]
  groups: { name: string; from: number; to: number }[]
  /** links that name no page here, per page */
  unresolved: Record<string, string[]>
}

/** The folder a page belongs to on the ring: `methods/filtering.md` → `methods`, `index.md` → `·`. */
export function groupOf(path: string): string {
  const parts = path.split('/')
  return parts.length > 1 ? parts[parts.length - 2]! : '·'
}

/** The page a `[[link]]` names: a path (with or without .md), a file stem, or a title; null when none. */
export function resolveLink(link: string, pages: WikiPage[]): string | null {
  const want = link.trim().replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase()
  if (!want) return null
  const bare = want.replace(/\.md$/, '')
  const byPath = pages.find(p => p.path.toLowerCase().replace(/\.md$/, '') === bare)
  if (byPath) return byPath.path
  const tail = pages.filter(p => p.path.toLowerCase().replace(/\.md$/, '').endsWith(`/${bare}`) || p.path.toLowerCase() === `${bare}.md`)
  if (tail.length) return tail[0]!.path
  const stem = bare.split('/').pop()!
  const byStem = pages.find(p => p.path.toLowerCase().split('/').pop()!.replace(/\.md$/, '') === stem)
  if (byStem) return byStem.path
  return pages.find(p => p.title.toLowerCase() === want)?.path ?? null
}

/** Pages on the ring grouped by folder (a small gap between groups), links as chords bent through the centre. */
export function radialGraph(pages: WikiPage[], gap = 0.6): Graph {
  // the top-level pages (the index) first, so they sit at the top of the ring; then folder by folder
  const key = (p: WikiPage) => (groupOf(p.path) === '·' ? '' : groupOf(p.path))
  const sorted = [...pages].sort((a, b) => key(a).localeCompare(key(b)) || a.title.localeCompare(b.title))
  const groupNames = [...new Set(sorted.map(p => groupOf(p.path)))]
  const slots = sorted.length + (groupNames.length > 1 ? groupNames.length * gap : 0)
  const R = DIAL
  const c = R.box / 2
  const nodes: GraphNode[] = []
  const groups: Graph['groups'] = []
  let slot = 0
  for (const name of groupNames) {
    if (groupNames.length > 1) slot += gap / 2
    const start = slot
    for (const page of sorted.filter(p => groupOf(p.path) === name)) {
      const turn = slots ? slot / slots : 0
      const [x, y] = at(R, R.r, turn)
      nodes.push({ path: page.path, title: page.title, group: name, x, y, turn, degree: 0 })
      slot += 1
    }
    // the group's arc reaches a little past its first and last page, so a one-page group is an arc too
    groups.push({ name, from: slots ? (start - 0.35) / slots : 0, to: slots ? (slot - 0.65) / slots : 0 })
    if (groupNames.length > 1) slot += gap / 2
  }
  const index = new Map(nodes.map(n => [n.path, n]))
  const edges: GraphEdge[] = []
  const unresolved: Record<string, string[]> = {}
  const seen = new Set<string>()
  for (const page of sorted) {
    for (const link of page.links) {
      const target = resolveLink(link, pages)
      if (!target) {
        (unresolved[page.path] ??= []).push(link)
        continue
      }
      if (target === page.path) continue
      const key = [page.path, target].sort().join('\u0000')
      if (seen.has(key)) continue
      seen.add(key)
      const a = index.get(page.path)!
      const b = index.get(target)!
      a.degree += 1
      b.degree += 1
      // a chord bent towards the centre: the closer the two pages on the ring, the less it bends
      const bend = 0.35
      const mx = (a.x + b.x) / 2
      const my = (a.y + b.y) / 2
      const cx = mx + (c - mx) * (1 - bend)
      const cy = my + (c - my) * (1 - bend)
      edges.push({ from: page.path, to: target, d: `M${num(a.x)} ${num(a.y)}Q${num(cx)} ${num(cy)} ${num(b.x)} ${num(b.y)}` })
    }
  }
  return { nodes, edges, groups, unresolved }
}

/** The pages one page links to and the pages that link to it. */
export function neighbours(graph: Graph, path: string): Set<string> {
  const out = new Set<string>()
  for (const e of graph.edges) {
    if (e.from === path) out.add(e.to)
    if (e.to === path) out.add(e.from)
  }
  return out
}

// ── the 24-hour dial ──────────────────────────────────────────────────────────────────────────
export const DAY_MS = 86400000

/** Where a moment sits on the dial: now at the top, the coming hours clockwise, the past day counter-clockwise. */
export function dialTurn(ts: number, now: number): number {
  const t = ((ts - now) / (DAY_MS / 1000)) % 1
  return t < 0 ? t + 1 : t
}

/** The 24 hour ticks of the dial with their local clock hour (labelled every six hours). */
export function hourTicks(now: number): { turn: number; hour: number; label: boolean }[] {
  const start = new Date(now * 1000)
  start.setMinutes(0, 0, 0)
  return Array.from({ length: 24 }, (_, i) => {
    const ts = start.getTime() / 1000 + (i + 1) * 3600
    const hour = new Date(ts * 1000).getHours()
    return { turn: dialTurn(ts, now), hour, label: hour % 6 === 0 }
  })
}

export type RunState = 'done' | 'failed' | 'running' | 'other'
export function runState(status: string): RunState {
  if (status === 'done') return 'done'
  if (status === 'failed' || status === 'limit') return 'failed'
  if (status === 'running') return 'running'
  return 'other'
}

/** A limit as one line: `usd 0.25 / 5 per day (machine, wait)`. */
export function limitLine(l: { metric: string; max: number; per: string; scope: string; on_hit: string; used: number | null }): string {
  const used = l.used === null ? '–' : String(Math.round(l.used * 100) / 100)
  return `${l.metric} ${used} / ${l.max} per ${l.per} (${l.scope}, ${l.on_hit})`
}

export function dialPoint(turn: number, radius = DIAL.r): [number, number] {
  return at(DIAL, radius, turn)
}

// ── search ────────────────────────────────────────────────────────────────────────────────────
/** The words of a query worth marking in a snippet (two letters or more, no duplicates). */
export function queryTerms(q: string): string[] {
  return [...new Set(q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(t => t.length >= 2))]
}

/** A snippet cut into marked and plain runs, for <mark> without any HTML. */
export function marks(text: string, q: string): { text: string; hit: boolean }[] {
  const terms = queryTerms(q)
  if (!terms.length || !text) return [{ text, hit: false }]
  const escaped = terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length)
  const re = new RegExp(`(${escaped.join('|')})`, 'giu')
  return text.split(re).filter(s => s !== '').map(s => ({ text: s, hit: terms.includes(s.toLowerCase()) }))
}

/** While a new answer is on its way, the last answer's hits that still match every typed term. */
export function stillMatching(hits: Hit[], q: string): Hit[] {
  const terms = queryTerms(q)
  if (!terms.length) return []
  return hits.filter(h => {
    const hay = `${h.heading} ${h.snippet} ${h.path}`.toLowerCase()
    return terms.every(t => hay.includes(t) || t.length > 3 && hay.includes(t.slice(0, -1)))
  })
}

/** The level of a hit as the app names levels: a hive's from its folder in the path (recall.py shown_path). */
export function hitLevel(hit: Hit): string {
  const m = /^~\/\.neuroflow\/hives\/([^/]+)\//.exec(hit.path.replace(/\\/g, '/'))
  if (hit.level === 'hive' && m) return `hive:${m[1]}`
  return hit.level
}

/** A search hit's wiki page, when it is one: `.neuroflow/wiki/methods/filtering.md` → `methods/filtering.md`. */
export function wikiPathOf(hit: Hit): string | null {
  const m = /(?:^|\/)wiki\/(.+\.md)$/.exec(hit.path.replace(/\\/g, '/'))
  return m ? m[1]! : null
}

// ── decisions ─────────────────────────────────────────────────────────────────────────────────
export const WHO_WORD = { person: 'by a person', 'model-approved': 'drafted by the model, approved by a person', model: 'drafted by the model, not approved' } as const

export function filterEntries(entries: Entry[], text: string, phase: string | null, who: Entry['who'] | null): Entry[] {
  const terms = queryTerms(text)
  return entries.filter(e => (!phase || e.phase === phase) && (!who || e.who === who)
    && terms.every(t => `${e.statement} ${e.reasoning ?? ''} ${e.source ?? ''}`.toLowerCase().includes(t)))
}

// ── Markdown, read as text ────────────────────────────────────────────────────────────────────
export type Inline = { kind: 'text' | 'code' | 'strong' | 'em' | 'link'; text: string; target?: string }
export type Block =
  | { kind: 'heading'; level: number; inline: Inline[] }
  | { kind: 'para'; inline: Inline[] }
  | { kind: 'list'; ordered: boolean; items: Inline[][] }
  | { kind: 'code'; text: string }
  | { kind: 'quote'; inline: Inline[] }
  | { kind: 'rule' }

/** `[[target|label]]`, `` `code` ``, `**strong**`, `*em*` and plain text. Nothing becomes markup. */
export function inline(text: string): Inline[] {
  const out: Inline[] = []
  const re = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*/g
  let last = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ kind: 'text', text: text.slice(last, m.index) })
    if (m[1] !== undefined) out.push({ kind: 'link', text: (m[2] ?? m[1]).trim(), target: m[1].trim() })
    else if (m[3] !== undefined) out.push({ kind: 'code', text: m[3] })
    else if (m[4] !== undefined) out.push({ kind: 'strong', text: m[4] })
    else out.push({ kind: 'em', text: m[5]! })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) })
  return out
}

export function blocks(body: string): Block[] {
  const lines = body.replace(/\r\n/g, '\n').split('\n')
  const out: Block[] = []
  let para: string[] = []
  const flush = () => {
    if (para.length) out.push({ kind: 'para', inline: inline(para.join(' ')) })
    para = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const fence = /^\s*(```|~~~)/.exec(line)
    if (fence) {
      flush()
      const code: string[] = []
      for (i++; i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!); i++) code.push(lines[i]!)
      out.push({ kind: 'code', text: code.join('\n') })
      continue
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (heading) {
      flush()
      out.push({ kind: 'heading', level: heading[1]!.length, inline: inline(heading[2]!) })
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush()
      out.push({ kind: 'rule' })
      continue
    }
    const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (item) {
      flush()
      const ordered = /\d/.test(item[1]!)
      const prev = out[out.length - 1]
      const content = inline(item[2]!.replace(/^\[[ xX]\]\s*/, ''))
      if (prev?.kind === 'list' && prev.ordered === ordered) prev.items.push(content)
      else out.push({ kind: 'list', ordered, items: [content] })
      continue
    }
    const quote = /^\s*>\s?(.*)$/.exec(line)
    if (quote) {
      flush()
      out.push({ kind: 'quote', inline: inline(quote[1]!) })
      continue
    }
    if (!line.trim()) flush()
    else para.push(line.trim())
  }
  flush()
  return out
}
