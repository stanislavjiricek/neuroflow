// The store: queries cache and dedupe, optimistic writes roll back with Retry, SSE events apply in
// place, the board's pure helpers, the notifications model, level labels, the router's earlier paths and the key
// registry.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { boardOf, columnsOf, LEVEL_EMOJI, levelName, levelParts, splitEmoji, syncOf } from '../api/normalize'
import { canonicalPath, routeFor, ROUTES } from '../router'
import type { Board, Card, InboxItem } from '../api/types'
import { assignments, conflicts, isPriority, visible } from '../views/inbox-model'
import { dueForArchive, filterCards, groups, moveFocus, neighbourColumn, shownColumns } from '../views/board-model'
import { readFileSync } from 'node:fs'
import { applyBoardEvent, applySyncEvent, EVENT_TYPES } from './events'
import { optimistic } from './optimistic'
import { Query } from './query'
import { moveLocal } from './tasks'
import { toasts } from './toasts'
import { bindings, dispatch, eventKey, keyLabel, register, replayHeld, type Binding } from '../shell/keys'
import { rank, score } from '../shell/palette-items'
import { parseTokens, themeRules } from '../design/theme'

const card = (c: Partial<Card> & { slug: string; column: string }): Card => ({ folder: c.column, title: c.slug, owner: null, due: null, project: null, ...c })

describe('Query', () => {
  it('shares one request and serves the cache until invalidated', async () => {
    const fetcher = vi.fn(async () => ({ n: 1 })) as unknown as <T>(url: string) => Promise<T>
    const q = new Query<{ n: number }>('/api/x', raw => raw as { n: number }, fetcher)
    await Promise.all([q.load(), q.load()])
    expect(fetcher).toHaveBeenCalledTimes(1)
    await q.load()
    expect(fetcher).toHaveBeenCalledTimes(1)
    q.invalidate()
    await q.load()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('lets a local write win over an older answer', async () => {
    let resolve!: (v: unknown) => void
    const fetcher = (() => new Promise(r => { resolve = r })) as unknown as <T>(url: string) => Promise<T>
    const q = new Query<string>('/api/y', raw => raw as string, fetcher)
    const pending = q.load()
    q.set('local')
    resolve('server')
    await pending
    expect(q.data.value).toBe('local')
  })
})

describe('Query races', () => {
  it('rereads after an invalidate even while an older request is on the way', async () => {
    const answers: ((v: unknown) => void)[] = []
    const fetcher = (() => new Promise(r => { answers.push(r) })) as unknown as <T>(url: string) => Promise<T>
    const q = new Query<string>('/api/z', raw => raw as string, fetcher)
    q.set('first')
    q.invalidate() // a live event: request 1
    q.set('local') // an optimistic write lands meanwhile, so request 1's answer is stale
    q.invalidate() // the write's answer: request 2
    expect(answers).toHaveLength(2)
    answers[0]!('old')
    answers[1]!('new')
    await new Promise(r => setTimeout(r, 0))
    expect(q.data.value).toBe('new')
    expect(q.loading.value).toBe(false)
  })
})

describe('optimistic writes', () => {
  beforeEach(() => { toasts.value = [] })
  afterEach(() => { toasts.value = [] })

  it('rolls back and offers Retry when the server refuses', async () => {
    let state = 'before'
    const result = await optimistic({
      failure: 'Could not move',
      apply: () => { state = 'after'; return () => { state = 'before' } },
      request: () => Promise.reject(new Error('no such task')),
    })
    expect(result).toBeNull()
    expect(state).toBe('before')
    expect(toasts.value[0]).toMatchObject({ kind: 'error', text: 'Could not move: no such task' })
    expect(toasts.value[0]!.action?.label).toBe('Retry')
  })

  it('keeps the change when the server agrees', async () => {
    let state = 'before'
    await optimistic({ failure: 'x', apply: () => { state = 'after'; return () => { state = 'before' } }, request: async () => 1 })
    expect(state).toBe('after')
  })
})

describe('board edits and events', () => {
  const board: Board = { level: 'project', columns: ['inbox', 'ready', 'active', 'done', 'archive'], cards: [card({ slug: 'a', column: 'inbox' }), card({ slug: 'b', column: 'done', updated: '2026-07-01' })], archive_after_days: 90 }

  it('moves, upserts and removes', () => {
    expect(moveLocal(board, 'a', 'active').cards[0]!.column).toBe('active')
    // the server names changed and removed slugs: removed ones go at once, changed ones mean a reread
    expect(applyBoardEvent(board, { type: 'board', level: 'project', changed: [], removed: ['a'] })!.cards.map(c => c.slug)).toEqual(['b'])
    expect(applyBoardEvent(board, { type: 'board', level: 'project', changed: ['c'], removed: [] })).toBeNull()
  })

  it('merges a repository sync event', () => {
    const repos = [{ key: 'flowie', state: 'synced' as const, ahead: 0, behind: 0, last: null }]
    expect(applySyncEvent(repos, { key: 'flowie', state: 'syncing', ahead: 1, behind: 0, last: null })[0]!.state).toBe('syncing')
    expect(applySyncEvent(repos, { key: 'hive:x', state: 'behind', ahead: 0, behind: 2, last: null })).toHaveLength(2)
  })

  it('reads either shape of the sync list and the columns', () => {
    expect(syncOf({ repos: { flowie: { state: 'synced', ahead: 0, behind: 0, last: null } } })[0]!.key).toBe('flowie')
    expect(columnsOf(boardOf({ columns: [{ id: 'todo', label: 'To do' }] }))[0]).toEqual({ id: 'todo', label: 'To do' })
  })

  it('filters, groups, hides the archive and finds the neighbour column', () => {
    const cards = [card({ slug: 'x', column: 'inbox', owner: 'jana', tags: ['eeg'], phase: 'data' }), card({ slug: 'y', column: 'inbox', owner: 'alex' })]
    expect(filterCards(cards, { text: '', owner: '@me', tag: '', project: '' }, 'jana').map(c => c.slug)).toEqual(['x'])
    expect(filterCards(cards, { text: 'eeg', owner: '', tag: '', project: '' }, 'jana').map(c => c.slug)).toEqual(['x'])
    expect(groups(cards, 'phase')).toEqual(['data', 'no phase'])
    expect(shownColumns(board, false)).toEqual(['inbox', 'ready', 'active', 'done'])
    expect(neighbourColumn(['inbox', 'ready'], 'inbox', -1)).toBeNull()
    expect(neighbourColumn(['inbox', 'ready'], 'inbox', 1)).toBe('ready')
    expect([...dueForArchive(board, '2026-11-27')]).toEqual(['b'])
  })

  it('moves the focus like the mod: h/l skip empty columns, j/k stay in the column', () => {
    const grid = [['a', 'b'], [], ['c']]
    expect(moveFocus(grid, { col: 0, row: 1 }, 'l')).toEqual({ col: 2, row: 0 })
    expect(moveFocus(grid, { col: 2, row: 0 }, 'h')).toEqual({ col: 0, row: 0 })
    expect(moveFocus(grid, { col: 0, row: 1 }, 'j')).toEqual({ col: 0, row: 1 })
    expect(moveFocus(grid, { col: 0, row: 1 }, 'k')).toEqual({ col: 0, row: 0 })
  })
})

describe('notifications: what waits for the person', () => {
  const today = '2026-11-27'
  it('derives assignments and conflicts and splits out the priority', () => {
    const boards = { 'hive:lab': { level: 'hive:lab', columns: [], cards: [card({ slug: 's', column: 'inbox', owner: 'jana', due: '2026-11-28' }), card({ slug: 't', column: 'active', owner: 'jana' })] } }
    const items = assignments(boards, 'jana', today)
    expect(items.map(i => i.id)).toEqual(['assign:hive:lab:s'])
    expect(isPriority(items[0]!, today)).toBe(true)
    const c = conflicts([{ key: 'hive:lab', state: 'needs-you', ahead: 0, behind: 0, last: null }])
    expect(c[0]!.kind).toBe('conflict')
    expect(isPriority(c[0]!, today)).toBe(true)
  })

  it('an assignment is a task nobody triaged yet: owned, on a shared board, in inbox; moved out, its notice goes', () => {
    const lab = (column: string, owner = 'jana', slug = 'x') => ({ level: 'hive:lab', columns: [], cards: [card({ slug, column, owner })] })
    expect(assignments({ 'hive:lab': lab('inbox') }, 'jana', today).map(i => i.id)).toEqual(['assign:hive:lab:x'])
    for (const column of ['ready', 'active', 'meeting', 'review', 'done']) {
      expect(assignments({ 'hive:lab': lab(column) }, 'jana', today), column).toEqual([])
    }
    expect(assignments({ 'hive:lab': lab('inbox', 'alex') }, 'jana', today)).toEqual([])
    expect(assignments({ project: { ...lab('inbox'), level: 'project' } }, 'jana', today).map(i => i.level)).toEqual(['project'])
    // the flowie board is all the person's own: nothing there is given to them
    expect(assignments({ flowie: { ...lab('inbox'), level: 'flowie' } }, 'jana', today)).toEqual([])
    expect(assignments({ 'hive:lab': lab('inbox') }, 'jana', today)[0]!.detail).toMatch(/move it on its board/)
  })

  it('hides what is dismissed and what is snoozed until later', () => {
    const items: InboxItem[] = [{ id: 'a', kind: 'mention', title: 'a', at: '' }, { id: 'b', kind: 'job', title: 'b', at: '' }, { id: 'c', kind: 'job', title: 'c', at: '' }]
    const now = new Date('2026-11-27T10:00:00Z')
    const state = { done: ['a'], snoozed: { b: '2026-11-28T08:00:00Z', c: '2026-11-27T09:00:00Z' } }
    expect(visible(items, state, now).map(i => i.id)).toEqual(['c'])
  })
})

describe('level labels: one emoji for every level', () => {
  const hives = [
    { key: 'example-lab', name: 'Example Lab' },
    { key: 'methods-club', name: '🧠 Methods Club' },
    { key: 'reading', name: 'Reading group 📚' },
    { key: 'site-b', name: '👩‍🔬 Site B' },
  ]
  it('gives project, flowie, a hive and another repository the default of their kind', () => {
    expect(levelParts('project', hives)).toEqual({ emoji: LEVEL_EMOJI.project, name: 'Project' })
    expect(levelParts('flowie', hives)).toEqual({ emoji: LEVEL_EMOJI.flowie, name: 'flowie' })
    expect(levelParts('hive:example-lab', hives)).toEqual({ emoji: LEVEL_EMOJI.hive, name: 'Example Lab' })
    expect(levelParts('hive:unknown', hives)).toEqual({ emoji: LEVEL_EMOJI.hive, name: 'unknown' })
    expect(levelParts('repo:example-lab/stimuli', hives)).toEqual({ emoji: LEVEL_EMOJI.repo, name: 'example-lab/stimuli' })
  })

  it('keeps the emoji a hive sets in its name, first or last, and the name without it is the label', () => {
    expect(levelParts('hive:methods-club', hives)).toEqual({ emoji: '🧠', name: 'Methods Club' })
    expect(levelParts('hive:reading', hives)).toEqual({ emoji: '📚', name: 'Reading group' })
    expect(levelParts('hive:site-b', hives)).toEqual({ emoji: '👩‍🔬', name: 'Site B' })
    expect(levelName('hive:methods-club', hives)).toBe('Methods Club')
    // a name from the server (a summary of the hive) is split the same way
    expect(levelParts('hive:methods-club', [], '🧠 Methods Club')).toEqual({ emoji: '🧠', name: 'Methods Club' })
  })

  it('reads only a real emoji as one', () => {
    expect(splitEmoji('Lab 2')).toEqual({ emoji: null, name: 'Lab 2' })
    expect(splitEmoji('C-3 lab')).toEqual({ emoji: null, name: 'C-3 lab' })
    expect(splitEmoji('🇨🇿 Lab')).toEqual({ emoji: '🇨🇿', name: 'Lab' })
    expect(splitEmoji('❤️ Sleep lab')).toEqual({ emoji: '❤️', name: 'Sleep lab' })
    expect(splitEmoji('🐝')).toEqual({ emoji: '🐝', name: '🐝' })
  })
})

describe('router: earlier paths', () => {
  it('opens the Notifications page at /inbox and at /notifications, under the path it has now', () => {
    expect(routeFor('/inbox', '').name).toBe('notifications')
    expect(routeFor('/inbox/', '').name).toBe('notifications')
    expect(routeFor('/notifications', '').name).toBe('notifications')
    expect(canonicalPath('/inbox')).toBe('/notifications')
    expect(canonicalPath('/board')).toBe('/board')
  })

  it('keeps G I and G ! for it, and names one page Notifications', () => {
    const page = ROUTES.find(r => r.name === 'notifications')!
    expect([page.label, page.keys, page.oldKeys]).toEqual(['Notifications', 'g i', ['g !']])
    expect(ROUTES.filter(r => r.label === 'Notifications')).toHaveLength(1)
    expect(ROUTES.some(r => r.path === '/inbox' || r.label === 'Inbox')).toBe(false)
  })
})

describe('keys', () => {
  const ev = (key: string, init: KeyboardEventInit = {}, target?: EventTarget) => {
    const e = new KeyboardEvent('keydown', { key, cancelable: true, ...init })
    if (target) Object.defineProperty(e, 'target', { value: target })
    return e
  }

  it('names keys for people', () => {
    expect(keyLabel('ctrl+k')).toBe('Ctrl K')
    expect(keyLabel('g h')).toBe('G then H')
    expect(keyLabel('shift+h')).toBe('Shift H')
    expect(eventKey(ev('?', { shiftKey: true }))).toBe('?')
    expect(eventKey(ev('H', { shiftKey: true }))).toBe('shift+h')
    expect(eventKey(ev('k', { ctrlKey: true }))).toBe('ctrl+k')
  })

  it('runs single keys, sequences and chords, and stays quiet while typing', () => {
    const ran: string[] = []
    const list: Binding[] = [
      { id: 'c', keys: 'c', label: 'capture', group: 'Everywhere', run: () => { ran.push('c') } },
      { id: 'gh', keys: 'g h', label: 'home', group: 'Go to', run: () => { ran.push('gh') } },
      { id: 'k', keys: 'ctrl+k', label: 'palette', group: 'Everywhere', run: () => { ran.push('ctrl+k') } },
    ]
    dispatch(ev('c'), list, 0)
    dispatch(ev('g'), list, 10)
    dispatch(ev('h'), list, 20)
    const input = document.createElement('input')
    dispatch(ev('c', {}, input), list, 30)
    dispatch(ev('k', { ctrlKey: true }, input), list, 40)
    dispatch(ev('g'), list, 50)
    dispatch(ev('h'), list, 5000)
    expect(ran).toEqual(['c', 'gh', 'ctrl+k'])
  })

  it('holds a key typed before its view registered, and runs it once the view does, never later', () => {
    const ran: string[] = []
    const now = Date.now()
    bindings.value = []
    dispatch(ev('3'), bindings.value, now)
    const unregister = register([{ id: 'tab3', keys: '3', label: 'level 3', group: 'Board', run: () => { ran.push('3') } }])
    replayHeld(now + 100)
    expect(ran).toEqual(['3'])
    replayHeld(now + 200)
    expect(ran).toEqual(['3'])
    unregister()
    dispatch(ev('4'), bindings.value, now)
    register([{ id: 'tab4', keys: '4', label: 'level 4', group: 'Board', run: () => { ran.push('4') } }])
    replayHeld(now + 900)
    expect(ran).toEqual(['3'])
    const input = document.createElement('input')
    dispatch(ev('5', {}, input), bindings.value, now)
    register([{ id: 'tab5', keys: '5', label: 'level 5', group: 'Board', run: () => { ran.push('5') } }])
    replayHeld(now + 10)
    expect(ran).toEqual(['3'])
    bindings.value = []
  })
})

describe('palette ranking', () => {
  const items = [
    { id: '1', group: 'Run in Claude Code' as const, title: '/neuroflow:tasks', detail: 'kanban board', run: () => {} },
    { id: '2', group: 'Run in Claude Code' as const, title: '/neuroflow:data-analyze', detail: 'statistics on tasks', run: () => {} },
    { id: '3', group: 'Go to' as const, title: 'Board', run: () => {} },
  ]
  it('ranks name matches before description matches and drops non-matches', () => {
    expect(rank(items, 'tasks').map(i => i.id)).toEqual(['1', '2'])
    expect(rank(items, '/data').map(i => i.id)).toEqual(['2'])
    expect(score(items[2]!, 'zzz')).toBeNull()
    expect(rank(items, '').length).toBe(3)
  })
})

describe('theme', () => {
  it('reads both token sets from nf.css and pins them under data-theme', () => {
    const css = `/* --nf-bg: #123456 */ :root { --nf-bg: #06070A; --nf-fg: #E9E9E4; }
@media (prefers-color-scheme: light) { :root { --nf-bg: #F4F3EF; } }
@media (min-width: 10px) { :root { --nf-fg: #000000; } }`
    const tokens = parseTokens(css)
    expect(tokens.dark).toEqual({ '--nf-bg': '#06070A', '--nf-fg': '#E9E9E4' })
    expect(tokens.light).toEqual({ '--nf-bg': '#F4F3EF', '--nf-fg': '#E9E9E4' })
    expect(themeRules(tokens)).toContain(':root[data-theme="light"]{--nf-bg:#F4F3EF;--nf-fg:#E9E9E4;color-scheme:light}')
  })
})

describe('the event stream', () => {
  it('listens for every type applyEvent handles (an unlisted type never arrives)', () => {
    const source = readFileSync(`${process.cwd()}/src/store/events.ts`, 'utf-8') // vitest runs in the web folder
    const handled = [...source.matchAll(/^\s+case '([a-z]+)':/gm)].map(m => m[1]!)
    expect(handled).toContain('audio')
    for (const type of handled) expect(EVENT_TYPES as readonly string[]).toContain(type)
  })
})
