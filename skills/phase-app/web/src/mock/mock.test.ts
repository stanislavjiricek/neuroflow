// The mock answers the contract v1 in its shapes, and keeps the rules the server must keep: a push
// needs confirm and the pending files, path parameters stay inside a level, bodies are bounded.

import { describe, expect, it } from 'vitest'
import type { Board, Context, MoveResult, PendingPush, Project } from '../api/types'
import { PHASE_IDS } from '../design/phases'
import { MockApi, safePath } from './server'

const api = () => new MockApi({ today: '2026-11-27' })
const json = <T>(r: { status: number; json: unknown }) => r.json as T

describe('mock API: reads', () => {
  it('serves the context', () => {
    const ctx = json<Context>(api().handle('GET', '/api/context'))
    expect(Object.keys(ctx).sort()).toEqual(['flowie', 'handle', 'hives', 'project', 'screen', 'version'])
    expect(ctx.project).toMatchObject({ name: 'oddball-eeg', card: 'oddball-eeg', phase: 'data-preprocess', glia: true })
    expect(ctx.hives[0]).toEqual({ key: 'example-lab', name: 'Example Lab', repo: 'example-lab/hive' })
    expect(json<Context>(api().handle('GET', '/api/context?screen=1')).screen).toBe(true)
  })

  it('serves nineteen phases in ring order with one current', () => {
    const project = json<Project>(api().handle('GET', '/api/project'))
    expect(project.phases.map(p => p.id)).toEqual([...PHASE_IDS])
    expect(project.phases.filter(p => p.state === 'current')).toHaveLength(1)
  })

  it('serves boards in the tasks.py board shape', () => {
    const board = json<Board>(api().handle('GET', '/api/board?level=flowie'))
    expect(board.columns).toEqual(['inbox', 'ready', 'active', 'review', 'meeting', 'done', 'archive'])
    for (const card of board.cards) {
      for (const key of ['slug', 'folder', 'column', 'title', 'owner', 'due', 'project']) expect(card).toHaveProperty(key)
    }
    const pointer = board.cards.find(c => c.pointer)!
    expect(pointer.pointer).toMatchObject({ ref: 'hive:example-lab/hive#share-channel-map', state: 'ok' })
  })

  it('keeps the flowie off a shared screen', () => {
    expect(api().handle('GET', '/api/board?level=flowie&screen=1').status).toBe(403)
  })

  it('serves sync, news, commands, settings and glia', () => {
    const m = api()
    expect(json<{ repos: unknown[] }>(m.handle('GET', '/api/sync')).repos).toHaveLength(3)
    expect(json<{ entries: unknown[] }>(m.handle('GET', '/api/news')).entries[0]).toHaveProperty('in_short')
    expect(json<unknown[]>(m.handle('GET', '/api/commands')).length).toBeGreaterThan(3)
    expect(json<{ app: unknown; user: unknown }>(m.handle('GET', '/api/settings'))).toHaveProperty('user')
    expect(json<{ attention: unknown[] }>(m.handle('GET', '/api/glia')).attention).toEqual([])
  })
})

describe('mock API: writes', () => {
  it('moves a project task without a commit', () => {
    const r = json<MoveResult>(api().handle('POST', '/api/tasks/move', JSON.stringify({ level: 'project', slug: 'qc-report', to: 'review' })))
    expect(r).toMatchObject({ moved: true, source: 'active', to: 'review', committed: null, needs_push: false })
  })

  it('commits a hive move and pushes only with the person\'s yes and the pending files', () => {
    const m = api()
    const r = json<MoveResult>(m.handle('POST', '/api/tasks/move', JSON.stringify({ level: 'hive:example-lab', slug: 'cap-sizes', to: 'done' })))
    expect(r.needs_push).toBe(true)
    const pending = json<PendingPush>(m.handle('GET', '/api/push?level=hive:example-lab'))
    expect(pending.remote).toBe('example-lab/hive')
    expect(pending.files).toEqual(['tasks/done/cap-sizes.md', 'tasks/active/cap-sizes.md'])
    expect(m.handle('POST', '/api/push', JSON.stringify({ level: 'hive:example-lab', files: pending.files })).status).toBe(400)
    expect(m.handle('POST', '/api/push', JSON.stringify({ level: 'hive:example-lab', confirm: true, files: ['other.md'] })).status).toBe(409)
    const ok = m.handle('POST', '/api/push', JSON.stringify({ level: 'hive:example-lab', confirm: true, files: pending.files }))
    expect(ok.status).toBe(200)
    expect(json<PendingPush>(m.handle('GET', '/api/push?level=hive:example-lab')).commits).toEqual([])
  })

  it('moves the hive task first when a pointer moves', () => {
    const m = api()
    const r = json<MoveResult>(m.handle('POST', '/api/tasks/move', JSON.stringify({ level: 'flowie', slug: 'share-channel-map', to: 'active' })))
    expect(r.pointer?.hive).toMatchObject({ slug: 'share-channel-map', to: 'active', needs_push: true })
    const hive = json<Board>(m.handle('GET', '/api/board?level=hive:example-lab'))
    expect(hive.cards.find(c => c.slug === 'share-channel-map')?.column).toBe('active')
  })

  it('adds, edits and takes tasks', () => {
    const m = api()
    const added = json<{ slug: string; card: { title: string } }>(m.handle('POST', '/api/tasks/add', JSON.stringify({ level: 'project', title: 'Check ICA', tags: ['eeg'] })))
    expect(added.slug).toBe('check-ica')
    expect(m.handle('POST', '/api/tasks/edit', JSON.stringify({ level: 'project', slug: 'check-ica', fields: { owner: 'alex' } })).status).toBe(200)
    expect(m.handle('POST', '/api/tasks/edit', JSON.stringify({ level: 'project', slug: 'check-ica', fields: { status: 'done' } })).status).toBe(400)
    expect(json<{ needs_push: boolean }>(m.handle('POST', '/api/tasks/take', JSON.stringify({ hive: 'example-lab', slug: 'cap-sizes' }))).needs_push).toBe(true)
  })

  it('never writes a consent', () => {
    expect(api().handle('POST', '/api/settings', JSON.stringify({ user: { auto_issue_reporting: 'yes' } })).status).toBe(403)
    expect(api().handle('POST', '/api/settings', JSON.stringify({ app: { theme: 'light' } })).status).toBe(200)
  })

  it('refuses oversized and malformed bodies, and paths that leave the level', () => {
    expect(api().handle('POST', '/api/tasks/add', 'x'.repeat(70_000)).status).toBe(413)
    expect(api().handle('POST', '/api/tasks/add', '{nope').status).toBe(400)
    expect(api().handle('GET', '/api/wiki/page?level=project&path=../../etc/passwd').status).toBe(400)
    expect(safePath('wiki/ica.md')).toBe(true)
    for (const bad of ['../x', '/etc/passwd', 'C:/x', 'a/../../b', 'a\\..\\b', '']) expect(safePath(bad)).toBe(false)
  })
})
