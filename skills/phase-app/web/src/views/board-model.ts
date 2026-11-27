// The board's pure parts (tested): filters, grouping, the auto-archive display and moving the focus
// between cards with h/j/k/l.

import type { Board, Card } from '../api/types'
import { columnsOf } from '../api/normalize'
import { daysBetween } from '../lib/dates'

export interface BoardFilter {
  text: string
  owner: string
  tag: string
  project: string
}

export type GroupBy = 'none' | 'owner' | 'project' | 'phase'

export function filterCards(cards: Card[], f: BoardFilter, me: string): Card[] {
  const text = f.text.trim().toLowerCase()
  return cards.filter(c => {
    if (text && !`${c.title} ${c.slug} ${(c.tags ?? []).join(' ')}`.toLowerCase().includes(text)) return false
    if (f.owner === '@me' && c.owner !== me) return false
    if (f.owner === '@none' && c.owner) return false
    if (f.owner && !f.owner.startsWith('@') && c.owner !== f.owner) return false
    if (f.tag && !(c.tags ?? []).includes(f.tag)) return false
    if (f.project && c.project !== f.project) return false
    return true
  })
}

export function groupKey(card: Card, by: GroupBy): string {
  if (by === 'owner') return card.owner ? `@${card.owner}` : 'no owner'
  if (by === 'project') return card.project ?? 'no project'
  if (by === 'phase') return card.phase ?? 'no phase'
  return ''
}

export function groups(cards: Card[], by: GroupBy): string[] {
  if (by === 'none') return ['']
  const keys = [...new Set(cards.map(c => groupKey(c, by)))]
  return keys.sort((a, b) => (a.startsWith('no ') ? 1 : 0) - (b.startsWith('no ') ? 1 : 0) || a.localeCompare(b))
}

/** Done cards that the next archive sweep (/tasks --archive) will move: older than archive_after_days. */
export function dueForArchive(board: Board, today: string): Set<string> {
  const days = board.archive_after_days ?? 90
  return new Set(board.cards
    .filter(c => c.column === 'done' && c.updated && daysBetween(c.updated, today) > days)
    .map(c => c.slug))
}

export function archivesIn(card: Card, board: Board, today: string): number | null {
  if (card.column !== 'done' || !card.updated) return null
  return (board.archive_after_days ?? 90) - daysBetween(card.updated, today)
}

/** The columns a board shows: archive only on request. */
export function shownColumns(board: Board, showArchive: boolean): string[] {
  return columnsOf(board).filter(c => showArchive || !c.archive).map(c => c.id)
}

/** The neighbour column for Shift+H / Shift+L, or null at the edge. */
export function neighbourColumn(columns: string[], current: string, step: 1 | -1): string | null {
  const i = columns.indexOf(current)
  const j = i + step
  return i < 0 || j < 0 || j >= columns.length ? null : columns[j]!
}

/** Focus movement on a grid of columns: h/l change column (keeping the row as near as it goes), j/k the row. */
export function moveFocus(grid: string[][], at: { col: number; row: number }, key: 'h' | 'j' | 'k' | 'l'): { col: number; row: number } {
  if (!grid.length) return at
  let { col, row } = at
  if (key === 'j') row += 1
  if (key === 'k') row -= 1
  if (key === 'h' || key === 'l') {
    const step = key === 'l' ? 1 : -1
    let c = col + step
    while (c >= 0 && c < grid.length && grid[c]!.length === 0) c += step
    if (c >= 0 && c < grid.length) col = c
  }
  const len = grid[col]?.length ?? 0
  row = Math.max(0, Math.min(row, len - 1))
  return { col, row }
}
