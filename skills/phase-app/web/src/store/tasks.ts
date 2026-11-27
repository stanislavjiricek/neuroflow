// Task writes from the app, each through the server's tasks.py: move, add, edit and take. All are
// optimistic with Undo; a write that leaves a commit waiting for a shared repository opens the push
// dialog, whose button is the person's explicit yes (EGRESS-CONFIRM).

import { signal } from '@preact/signals'
import { postJson } from '../api/client'
import type { Board, Card, Context, MoveResult, WriteResult } from '../api/types'
import { api, boardUrl } from './data'
import { optimistic } from './optimistic'
import { query } from './query'
import { toast } from './toasts'

// ── pure board edits (tested) ─────────────────────────────────────────────────────────────────
export function moveLocal(board: Board, slug: string, to: string): Board {
  return {
    ...board,
    cards: board.cards.map(c => (c.slug === slug ? { ...c, column: to, folder: to, ...(c.pointer ? { team_state: to } : {}) } : c)),
  }
}

export function upsertLocal(board: Board, card: Card): Board {
  const exists = board.cards.some(c => c.slug === card.slug)
  return { ...board, cards: exists ? board.cards.map(c => (c.slug === card.slug ? { ...c, ...card } : c)) : [...board.cards, card] }
}

export function removeLocal(board: Board, slug: string): Board {
  return { ...board, cards: board.cards.filter(c => c.slug !== slug) }
}

// ── the push dialog's queue ───────────────────────────────────────────────────────────────────
/** Levels with commits waiting for the person's yes, oldest first. */
export const pushQueue = signal<string[]>([])

export function requestPush(level: string): void {
  if (!pushQueue.value.includes(level)) pushQueue.value = [...pushQueue.value, level]
}

export function closePush(level: string): void {
  pushQueue.value = pushQueue.value.filter(l => l !== level)
}

/** tasks.py names a hive by its repository; the app's level key is hive:{key}. */
export function hiveLevel(ctx: Context | undefined, hive: string): string {
  const found = ctx?.hives.find(h => h.repo === hive || h.key === hive || `hive:${h.key}` === hive)
  return found ? `hive:${found.key}` : hive.startsWith('hive:') ? hive : `hive:${hive.split('/')[0]}`
}

function boardQuery(level: string) {
  return query<Board>(boardUrl(level))
}

function title(level: string, slug: string): string {
  return boardQuery(level).data.value?.cards.find(c => c.slug === slug)?.title ?? slug
}

/**
 * Whether a write waits for the person's yes before it leaves: the server says `sync: pending`
 * (a hive write outside live sync). `local` (a project), `private` (the flowie) and `live` (a hive
 * under the person's and the team's consent) need no dialog. Without `sync`, `needs_push` decides.
 */
export function asksForPush(result: { sync?: string; needs_push?: boolean }): boolean {
  return result.sync !== undefined ? result.sync === 'pending' : !!result.needs_push
}

function afterWrite(level: string, result: { sync?: string; needs_push?: boolean }): void {
  api.sync().invalidate()
  if (asksForPush(result)) requestPush(level)
}

// ── move ──────────────────────────────────────────────────────────────────────────────────────
export function moveCard(level: string, slug: string, to: string, options: { undo?: boolean } = {}): Promise<MoveResult | null> {
  const q = boardQuery(level)
  const name = title(level, slug)
  const card = q.data.value?.cards.find(c => c.slug === slug)
  const from = card?.column
  const pointerHive = card?.pointer?.hive
  if (!from || from === to) return Promise.resolve(null)
  return optimistic<MoveResult>({
    failure: `Could not move “${name}”`,
    apply: () => {
      const before = q.data.value
      q.update(b => moveLocal(b, slug, to))
      return () => {
        if (before) q.set(before)
      }
    },
    request: () => postJson<MoveResult>('/api/tasks/move', { level, slug, to }),
    done: result => {
      const ctx = api.context().data.value
      afterWrite(level, result)
      if (result.pointer || result.hive_sync) {
        const hive = hiveLevel(ctx, pointerHive ?? result.pointer?.hive.level ?? '')
        boardQuery(hive).invalidate()
        if (result.hive_sync ? asksForPush(result.hive_sync) : result.pointer?.hive.needs_push) requestPush(hive)
      }
      api.home().invalidate()
      if (options.undo === false) return
      toast(`Moved “${name}” to ${to}${result.sync === 'live' ? ': shared live' : ''}`, {
        action: { label: 'Undo', key: 'Ctrl+Z', run: () => void moveCard(level, slug, from, { undo: false }).then(r => r && toast(`Moved “${name}” back to ${from}`)) },
      })
    },
  })
}

// ── add (quick capture) ───────────────────────────────────────────────────────────────────────
export interface NewTask {
  title: string
  due?: string | null
  tags?: string[]
  owner?: string | null
  column?: string
  /** the task file's body; quick capture puts a time of day here ("at 14:00"), as a due is a date */
  notes?: string
}

export function addTask(level: string, task: NewTask): Promise<WriteResult | null> {
  const q = boardQuery(level)
  const temp = `new-${Date.now().toString(36)}`
  const column = task.column ?? 'inbox'
  return optimistic<WriteResult>({
    failure: `Could not add “${task.title}”`,
    apply: () => {
      q.update(b => upsertLocal(b, {
        slug: temp, folder: column, column, title: task.title, owner: task.owner ?? null, due: task.due ?? null,
        project: null, tags: task.tags ?? [],
      }))
      return () => q.update(b => removeLocal(b, temp))
    },
    request: () => postJson<WriteResult>('/api/tasks/add', { level, ...task, column }),
    done: result => {
      q.update(b => removeLocal(b, temp))
      if (result.card) q.update(b => upsertLocal(b, result.card!))
      else q.invalidate()
      afterWrite(level, result)
      api.home().invalidate()
      const slug = result.slug ?? result.card?.slug
      toast(`Added “${task.title}”`, slug ? { action: { label: 'Open', run: () => openTask.value = { level, slug } } } : {})
    },
  })
}

// ── edit (the drawer) ─────────────────────────────────────────────────────────────────────────
export type EditableField = 'title' | 'owner' | 'due' | 'tags' | 'meeting_item' | 'meeting_note' | 'phase'

export function editTask(level: string, slug: string, fields: Partial<Pick<Card, EditableField>>, options: { undo?: boolean } = {}): Promise<WriteResult | null> {
  const q = boardQuery(level)
  const card = q.data.value?.cards.find(c => c.slug === slug)
  if (!card) return Promise.resolve(null)
  const previous = Object.fromEntries(Object.keys(fields).map(k => [k, card[k as EditableField] ?? null])) as Partial<Card>
  return optimistic<WriteResult>({
    failure: `Could not save “${card.title}”`,
    apply: () => {
      q.update(b => upsertLocal(b, { ...card, ...fields }))
      return () => q.update(b => upsertLocal(b, card))
    },
    request: () => postJson<WriteResult>('/api/tasks/edit', { level, slug, fields }),
    done: result => {
      if (result.card) q.update(b => upsertLocal(b, result.card!))
      afterWrite(level, result)
      if (options.undo === false) return
      toast(`Saved “${card.title}”`, {
        action: { label: 'Undo', key: 'Ctrl+Z', run: () => void editTask(level, slug, previous, { undo: false }) },
      })
    },
  })
}

// ── take (a hive task onto the flowie board as a pointer) ─────────────────────────────────────
export async function takeTask(hiveKey: string, slug: string): Promise<void> {
  try {
    const result = await postJson<WriteResult & { ref: string }>('/api/tasks/take', { hive: hiveKey, slug })
    boardQuery('flowie').invalidate()
    afterWrite('flowie', result)
    toast('Taken: it is on your flowie board as a team task')
  } catch (error) {
    toast(`Could not take the task: ${error instanceof Error ? error.message : String(error)}`, { kind: 'error' })
  }
}

/** The task open in the drawer. */
export const openTask = signal<{ level: string; slug: string } | null>(null)
