// Small readers that accept each contract shape in the forms the server may reasonably send (a list
// or an object keyed by id), so the views always get one shape.

import type { Board, Card, ColumnSpec, CommandInfo, InboxItem, RepoSync } from './types'

export const DEFAULT_COLUMNS = ['inbox', 'ready', 'active', 'review', 'meeting', 'done', 'archive']
export const CLOSED = ['done', 'archive']

export function columnsOf(board: Pick<Board, 'columns'> | undefined): ColumnSpec[] {
  const raw = board?.columns?.length ? board.columns : DEFAULT_COLUMNS
  return raw.map(c => (typeof c === 'string' ? { id: c, label: c, archive: c === 'archive' } : { label: c.id, ...c }))
}

export function boardOf(raw: unknown): Board {
  const b = (raw ?? {}) as Partial<Board>
  return {
    level: b.level ?? 'project',
    columns: b.columns ?? DEFAULT_COLUMNS,
    cards: Array.isArray(b.cards) ? b.cards.map(cardOf) : [],
    archive_after_days: b.archive_after_days ?? 90,
  }
}

export function cardOf(raw: Card): Card {
  return {
    ...raw,
    column: raw.column ?? raw.folder,
    folder: raw.folder ?? raw.column,
    owner: raw.owner ?? null,
    due: raw.due ?? null,
    project: raw.project ?? null,
  }
}

export function syncOf(raw: unknown): RepoSync[] {
  const value = (raw as { repos?: unknown } | null)?.repos ?? raw
  if (Array.isArray(value)) return value as RepoSync[]
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, Omit<RepoSync, 'key'>>).map(([key, repo]) => ({ ...repo, key }))
  }
  return []
}

export function commandsOf(raw: unknown): CommandInfo[] {
  const list = Array.isArray(raw) ? raw : (raw as { commands?: unknown } | null)?.commands
  return Array.isArray(list) ? (list as CommandInfo[]).filter(c => c && typeof c.name === 'string') : []
}

export function inboxOf(raw: unknown): InboxItem[] {
  const list = Array.isArray(raw) ? raw : (raw as { items?: unknown } | null)?.items
  return Array.isArray(list) ? (list as InboxItem[]) : []
}

/** A level key as people read it: `hive:example-lab` → the hive's name. */
export function levelName(level: string, hives: { key: string; name: string }[] = []): string {
  if (level === 'project') return 'Project'
  if (level === 'flowie') return 'flowie'
  if (level.startsWith('hive:')) return hives.find(h => `hive:${h.key}` === level)?.name ?? level.slice(5)
  if (level.startsWith('repo:')) return level.slice(5)
  return level
}
