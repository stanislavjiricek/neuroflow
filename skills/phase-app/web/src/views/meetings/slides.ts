// The projector's slides: one team presentation of the whole agenda, clicked through round by round. Every agenda
// round (a `###` heading under ## Agenda) is a slide, or several: Updates has a title slide and then one slide per
// person (their name from the roster), Tensions a title slide and then one per tension, every other round all its
// content. What does not fit on one slide goes on the next. The open action items come last. Pure and tested.

import type { AgendaItem } from '../../design/rings'
import type { Block, MeetingDetail, Round, Stop } from './types'

export interface Slide {
  /** stable while the file does not change: what follow-me shares */
  id: string
  kind: 'round' | 'person' | 'tension' | 'action'
  /** the round it belongs to (its id), and that round's heading */
  round: string
  heading: string
  /** what the slide is about: the round's name, `Updates — Ana Example`, the tension's text */
  title: string
  blocks: Block[]
  /** 1-based: a slide continued from the one before has part 2 */
  part: number
  parts: number
  owner?: string | null
  ref?: string
  column?: string | null
}

/** How many lines a slide holds before it continues on the next one. */
export const SLIDE_BUDGET = 9

export function weight(b: Block): number {
  if (b.type === 'table') return Math.max(1, b.rows?.length ?? 1)
  return 1 + Math.floor((b.text?.length ?? 0) / 110)
}

/** Blocks cut into slides of at most `budget` lines; never an empty list (an empty round is one slide). */
export function chunk(blocks: Block[], budget = SLIDE_BUDGET): Block[][] {
  const out: Block[][] = []
  let page: Block[] = []
  let used = 0
  for (const b of blocks) {
    const w = weight(b)
    if (page.length && used + w > budget) {
      out.push(page)
      page = []
      used = 0
    }
    page.push(b)
    used += w
  }
  if (page.length || !out.length) out.push(page)
  return out
}

/** A tension round's items: each top bullet with what is indented under it; anything before the first stays. */
function tensions(blocks: Block[]): { lead: Block[]; items: Block[][] } {
  const lead: Block[] = []
  const items: Block[][] = []
  for (const b of blocks) {
    if (b.type === 'bullet' && (b.depth ?? 0) === 0) items.push([b])
    else if (items.length) items[items.length - 1]!.push(b)
    else lead.push(b)
  }
  return { lead, items }
}

function pages(base: Omit<Slide, 'id' | 'blocks' | 'part' | 'parts'>, id: string, blocks: Block[], budget: number): Slide[] {
  const parts = chunk(blocks, budget)
  return parts.map((page, i) => ({ ...base, id: i ? `${id}-${i + 1}` : id, blocks: page, part: i + 1, parts: parts.length }))
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x'

/** The whole presentation. `curtain` hides the person's own (private) lines. */
export function slidesOf(detail: Pick<MeetingDetail, 'rounds' | 'stops' | 'items'>, curtain: boolean, budget = SLIDE_BUDGET): Slide[] {
  const shown = (blocks: Block[]) => (curtain ? blocks.filter(b => !b.private) : blocks)
  const rounds = detail.rounds ?? []
  const out: Slide[] = []
  for (const r of rounds) {
    const base = { round: r.id, heading: r.heading }
    if (r.kind === 'update' && r.people.length) {
      out.push({ ...base, id: r.id, kind: 'round', title: r.heading, blocks: [], part: 1, parts: 1 })
      for (const p of r.people) {
        const blocks = shown(p.blocks)
        if (!blocks.length && !p.handle) continue
        if (!blocks.length && p.blocks.length) continue // only private lines, curtain closed
        const title = p.name ? `${r.heading} — ${p.name}` : r.heading
        out.push(...pages({ ...base, kind: 'person', title, owner: p.handle }, `${r.id}-${slug(p.handle ?? p.name)}`, blocks, budget))
      }
      continue
    }
    if (r.kind === 'tension') {
      const { lead, items } = tensions(shown(r.blocks))
      out.push(...pages({ ...base, kind: 'round', title: r.heading }, r.id, lead, budget))
      for (const item of items) {
        const first = item[0]!
        // a tension of tensions.md has no line in the file: its id (t-…) keys its slide; who raised it is its person
        out.push(...pages({ ...base, kind: 'tension', title: first.text, owner: first.owner ?? first.by ?? null, ref: first.ref, column: first.column },
          first.key ? `${r.id}-${first.key}` : `${r.id}-t${first.line}`, item.slice(1), budget))
      }
      continue
    }
    out.push(...pages({ ...base, kind: 'round', title: r.heading }, r.id, shown(r.blocks), budget))
  }
  if (!rounds.length) {
    // an older server, or a file with no headings: the stops as before, one slide each
    for (const s of detail.stops.filter(s => s.kind !== 'action' && !(curtain && s.private))) {
      out.push({ id: s.id, kind: s.kind === 'tension' ? 'tension' : 'person', round: s.kind, heading: s.kind === 'update' ? 'Updates' : 'Tensions',
        title: s.text, blocks: [], part: 1, parts: 1, owner: s.owner, ref: s.ref, column: s.column })
    }
  }
  const actions = detail.items.filter(i => !i.done && !(curtain && i.private))
  if (actions.length) out.push(...pages({ round: 'actions', heading: 'Action items', kind: 'action', title: 'Action items' }, 'actions', actions.map(actionBlock), budget))
  return out
}

function actionBlock(i: Stop): Block {
  const tail = [i.owner && `@${i.owner}`, i.due && `due ${i.due}`].filter(Boolean).join(' · ')
  return { type: 'bullet', text: tail ? `${i.title ?? i.text} — ${tail}` : (i.title ?? i.text), line: i.line, private: i.private, depth: 0, done: false }
}

/**
 * The agenda ring: one arc per round, its minutes from its heading; the rounds that state none share what is left
 * of the meeting. The current slide's round is now, the rounds before it done.
 */
export function roundRing(slides: Slide[], rounds: Pick<Round, 'id' | 'heading' | 'minutes'>[], minutes: number, current: string | null): AgendaItem[] {
  const order: { id: string; heading: string; minutes: number | null }[] = []
  for (const s of slides) if (!order.some(o => o.id === s.round)) order.push({ id: s.round, heading: s.heading, minutes: rounds.find(r => r.id === s.round)?.minutes ?? null })
  if (!order.length) return []
  const stated = order.reduce((n, o) => n + (o.minutes ?? 0), 0)
  const open = order.filter(o => o.minutes === null).length
  const share = open ? Math.max(1, (minutes - stated) / open) : 0
  const at = current ? order.findIndex(o => o.id === slides.find(s => s.id === current)?.round) : -1
  return order.map((o, i) => ({
    title: o.heading,
    minutes: o.minutes ?? share,
    state: at < 0 ? 'next' : i < at ? 'done' : i === at ? 'now' : 'next',
  }))
}

/** "Round 3 of 6": where a slide's round stands among the rounds. */
export function roundPlace(slides: Slide[], slide: Slide): { at: number; of: number } {
  const ids = [...new Set(slides.map(s => s.round))]
  return { at: ids.indexOf(slide.round) + 1, of: ids.length }
}
