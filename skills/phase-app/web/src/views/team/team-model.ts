// The Team area's logic, without a DOM: chat lines merged from live events, @mentions, what becomes a
// notification, the pulse ring's geometry and which reached milestones still get their celebration.

import type { GlyphName } from '../../design/Glyph'
import type { Board } from '../../api/types'
import type { ChatEvent, ChatMessage, HealthStatus, NotifyKind, NotifySettings, ProjectHealth, Pulse, Room } from './types'

const MENTION_RE = /(?<![\w@])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))/g

/** The handles a text mentions, as the server reads them: each once, never the author. */
export function mentionsIn(text: string, author?: string | null): string[] {
  const out: string[] = []
  for (const m of text.matchAll(MENTION_RE)) {
    const name = m[1]!
    if (author && name.toLowerCase() === author.toLowerCase()) continue
    if (!out.some(o => o.toLowerCase() === name.toLowerCase())) out.push(name)
  }
  return out.slice(0, 20)
}

export function mentionsMe(message: Pick<ChatMessage, 'mentions' | 'text' | 'by'>, handle: string | null | undefined): boolean {
  if (!handle || message.by.toLowerCase() === handle.toLowerCase()) return false
  const me = handle.toLowerCase()
  return (message.mentions ?? []).some(m => m.toLowerCase() === me) || mentionsIn(message.text).some(m => m.toLowerCase() === me)
}

/** A message's text in pieces, the @mentions marked, for rendering as text (never as markup). */
export function segments(text: string, handle?: string | null): { text: string; mention?: string; me?: boolean }[] {
  const out: { text: string; mention?: string; me?: boolean }[] = []
  let last = 0
  for (const m of text.matchAll(MENTION_RE)) {
    const start = m.index!
    if (start > last) out.push({ text: text.slice(last, start) })
    out.push({ text: m[0], mention: m[1]!, me: !!handle && m[1]!.toLowerCase() === handle.toLowerCase() })
    last = start + m[0].length
  }
  if (last < text.length) out.push({ text: text.slice(last) })
  return out
}

/** The `@partial` being typed at the caret, if any: where it starts and what it says so far. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret)
  const m = /(?:^|[^\w@])@([A-Za-z0-9-]{0,39})$/.exec(before)
  if (!m) return null
  return { start: caret - m[1]!.length - 1, query: m[1]! }
}

/** The people to offer for a partial mention: prefix matches first, never the person themself. */
export function mentionOptions(people: string[], query: string, handle?: string | null, limit = 6): string[] {
  const q = query.toLowerCase()
  const others = people.filter(p => !handle || p.toLowerCase() !== handle.toLowerCase())
  return [...others.filter(p => p.toLowerCase().startsWith(q)), ...others.filter(p => !p.toLowerCase().startsWith(q) && p.toLowerCase().includes(q))].slice(0, limit)
}

export function completeMention(text: string, start: number, caret: number, name: string): { text: string; caret: number } {
  const insert = `@${name} `
  return { text: text.slice(0, start) + insert + text.slice(caret), caret: start + insert.length }
}

function lineOf(line: Partial<ChatMessage>, by: string): ChatMessage | null {
  if (typeof line.text !== 'string' || !line.text.trim()) return null
  const at = typeof line.at === 'string' ? line.at : ''
  return {
    id: typeof line.id === 'string' ? line.id : `${by}-${at}`,
    at, by, text: line.text,
    mentions: Array.isArray(line.mentions) ? line.mentions.filter((m): m is string => typeof m === 'string') : mentionsIn(line.text, by),
    month: at.slice(0, 7),
    ...(typeof line.reply_to === 'string' ? { reply_to: line.reply_to } : {}),
  }
}

/** The messages a chat event brings for a room; [] when it is about another room, null when the room must be reread. */
export function chatLines(event: ChatEvent, level: string, room: string): ChatMessage[] | null {
  if (event.level !== level) return []
  if (!event.lines) return event.changed?.length || event.removed?.length ? null : []
  if (event.room !== room) return []
  if (event.reset) return null
  return event.lines.map(l => lineOf(l, event.by ?? '?')).filter((m): m is ChatMessage => m !== null)
}

/** Adds messages to a room once each (by id), oldest first. */
export function mergeMessages(room: Room, add: ChatMessage[]): Room {
  if (!add.length) return room
  const seen = new Set(room.messages.map(m => m.id))
  const fresh = add.filter(m => !seen.has(m.id))
  if (!fresh.length) return room
  const messages = [...room.messages, ...fresh].sort((a, b) => a.at.localeCompare(b.at) || a.by.localeCompare(b.by) || a.id.localeCompare(b.id))
  return { ...room, messages }
}

// ── notifications ────────────────────────────────────────────────────────────────────────────────

export interface Notice {
  id: string
  kind: NotifyKind
  title: string
  body: string
  /** where the notice leads in the app */
  to: string
  at: string
}

export const KIND_LABEL: Record<NotifyKind, string> = {
  assigned: 'Assigned to you',
  mention: 'You were mentioned',
  meeting: 'A meeting starts in 10 minutes',
  glia: 'A glia run failed',
  conflict: 'A conflict needs you',
  chat: 'Chat in the lounge',
}

export const KINDS: NotifyKind[] = ['assigned', 'mention', 'meeting', 'glia', 'conflict', 'chat']

/** Every kind is on until the person turns it off; chat is off until they turn it on (it is the noisiest). */
export function kindOn(settings: NotifySettings | undefined, kind: NotifyKind): boolean {
  const value = settings?.kinds?.[kind]
  return value ?? kind !== 'chat'
}

function short(text: string, limit = 140): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > limit ? `${one.slice(0, limit - 1)}…` : one
}

/** The notices a chat event brings: a mention of the person, or another person's line. Their own lines bring none. */
export function chatNotices(event: ChatEvent, handle: string | null | undefined, hiveName: (level: string) => string): Notice[] {
  if (!event.lines?.length || !event.by || (handle && event.by.toLowerCase() === handle.toLowerCase())) return []
  const out: Notice[] = []
  for (const raw of event.lines) {
    const line = lineOf(raw, event.by)
    if (!line) continue
    const me = mentionsMe(line, handle)
    const room = event.room ?? 'general'
    out.push({
      id: `chat:${event.level}:${line.id}`,
      kind: me ? 'mention' : 'chat',
      title: me ? `${event.by} mentioned you in #${room}` : `${event.by} in #${room} · ${hiveName(event.level)}`,
      body: short(line.text),
      to: `/lounge?hive=${encodeURIComponent(event.level)}&room=${encodeURIComponent(room)}`,
      at: line.at,
    })
  }
  return out
}

/** The open cards a person owns on a board (not done, not archived): slug → title. */
export function ownedOpen(board: Board | undefined, handle: string | null | undefined): Map<string, string> {
  const out = new Map<string, string>()
  if (!board || !handle) return out
  const closed = new Set(board.columns.map(c => (typeof c === 'string' ? { id: c } : c)).filter(c => ('closed' in c && c.closed) || ['done', 'archive'].includes(c.id)).map(c => c.id))
  for (const card of board.cards) if (card.owner === handle && !closed.has(card.column)) out.set(card.slug, card.title)
  return out
}

export function newlyAssigned(before: Map<string, string>, after: Map<string, string>): [string, string][] {
  return [...after.entries()].filter(([slug]) => !before.has(slug))
}

/** Meetings that start within the next `minutes` minutes (only those with a time of day). */
export function startingSoon<T extends { date: string | null }>(meetings: T[], now: Date, minutes = 10): T[] {
  return meetings.filter(m => {
    if (!m.date || !/T\d{2}:\d{2}/.test(m.date)) return false
    const start = new Date(m.date).getTime()
    if (Number.isNaN(start)) return false
    const left = start - now.getTime()
    return left > 0 && left <= minutes * 60_000
  })
}

/** glia runs that failed and were not seen before. */
export function failedRuns<T extends { at: string; rule: string; status: string }>(recent: T[] | undefined, seen: Set<string>): T[] {
  return (recent ?? []).filter(r => ['failed', 'error'].includes(r.status) && !seen.has(`${r.rule}@${r.at}`))
}

// ── the pulse ring and the health legend ─────────────────────────────────────────────────────────

/** The pulse as dots around a ring, the oldest day at the top going clockwise; today is the last. */
export function pulseDots(pulse: Pulse, box = 200, radius = 78): { x: number; y: number; r: number; level: number; date: string; count: number }[] {
  const n = Math.max(pulse.days.length, 1)
  const c = box / 2
  return pulse.days.map((d, i) => {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2
    return {
      x: Math.round((c + radius * Math.cos(a)) * 100) / 100,
      y: Math.round((c + radius * Math.sin(a)) * 100) / 100,
      r: 2.2 + d.level * 1.4,
      level: d.level, date: d.date, count: d.count,
    }
  })
}

export const PULSE_WORD = ['quiet', 'a little', 'steady', 'busy', 'very busy'] as const

export const STATUS: Record<HealthStatus, { word: string; glyph: GlyphName }> = {
  'on-track': { word: 'on track', glyph: 'visited' },
  'at-risk': { word: 'at risk', glyph: 'soon' },
  blocked: { word: 'blocked', glyph: 'warn' },
  done: { word: 'done', glyph: 'current' },
}

/** Reached milestones of the last `days` days this browser has not celebrated yet, newest first. */
export function toCelebrate(projects: ProjectHealth[], seen: Set<string>, now: Date, days = 7): { project: string; id: string; name: string; type: 'milestone' | 'paper'; by: string | null; at: string }[] {
  const since = now.getTime() - days * 86_400_000
  const out = []
  for (const p of projects) {
    for (const m of p.milestones) {
      if (m.state !== 'reached' || seen.has(m.id)) continue
      const at = new Date(m.reached_at ?? m.at).getTime()
      if (Number.isNaN(at) || at < since) continue
      out.push({ project: p.project, id: m.id, name: m.name, type: m.type, by: m.by, at: m.reached_at ?? m.at })
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at))
}
