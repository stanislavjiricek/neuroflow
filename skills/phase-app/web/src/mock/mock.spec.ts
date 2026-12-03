// The mock answers in the app server's shapes (api/wire.ts, from app_server.py and app_data.py), keeps
// the server's rules (a push names exactly the pending files with confirm: true, paths stay inside a
// level, bodies are bounded), and the adapters turn every answer into the views' types.

import { describe, expect, it } from 'vitest'
import { boardOf, contextOf, homeOf, inboxOf, newsOf, projectOf, reasoningOf, settingsOf, syncOf } from '../api/normalize'
import type { WireContext, WireProject, WireRepo, WireSettings, WireTask } from '../api/wire'
import { PHASE_IDS } from '../design/phases'
import { describeSync, isOffline, waiting, waitingCount } from '../store/syncnow'
import { pendingFor } from '../views/PushDialog'
import { MockApi, safePath } from './server'

const api = () => new MockApi({ today: '2026-11-27' })
const json = <T>(r: { status: number; json: unknown }) => r.json as T
const post = (m: MockApi, path: string, body: unknown) => m.handle('POST', path, JSON.stringify(body))
const pending = (m: MockApi, level: string) => json<{ repos: WireRepo[] }>(m.handle('GET', '/api/sync')).repos.find(r => r.level === level)!

describe('mock API: the server\'s read shapes', () => {
  it('serves the context with level keys for hives', () => {
    const ctx = json<WireContext>(api().handle('GET', '/api/context'))
    expect(Object.keys(ctx).sort()).toEqual(['context', 'flowie', 'handle', 'hive_scope', 'hives', 'project', 'screen', 'start', 'version'])
    expect(ctx.hives[0]).toEqual({ key: 'hive:example-lab', name: 'Example Lab', repo: 'example-lab/hive', linked: true })
    expect(contextOf(ctx).hives[0]!.key).toBe('example-lab')
    expect(json<WireContext>(api().handle('GET', '/api/context?screen=1')).screen).toBe(true)
  })

  it('shows the project hives, and every joined hive after app_hives: all (never on a shared screen)', () => {
    const m = api()
    const before = json<WireContext>(m.handle('GET', '/api/context'))
    expect(before.hives.map(h => h.key)).toEqual(['hive:example-lab'])
    expect(before.hive_scope).toEqual({ mode: 'project', linked: 1, hidden: 1, joined: 2 })
    expect(post(m, '/api/settings', { user: { app_hives: 'all' } }).status).toBe(200)
    const after = json<WireContext>(m.handle('GET', '/api/context'))
    expect(after.hives.map(h => [h.key, h.linked])).toEqual([['hive:example-lab', true], ['hive:methods-club', false]])
    expect(after.hive_scope).toMatchObject({ mode: 'all', hidden: 0 })
    const screen = json<WireContext>(m.handle('GET', '/api/context?screen=1'))
    expect(screen.hives.map(h => h.key)).toEqual(['hive:example-lab'])
    expect(screen.hive_scope).toMatchObject({ hidden: 0, joined: 0 })
  })

  it('serves nineteen phases with one current, and the adapter reads the legend states', () => {
    const wire = json<WireProject>(api().handle('GET', '/api/project'))
    expect(wire.phases.map(p => p.id)).toEqual([...PHASE_IDS])
    expect(new Set(wire.phases.map(p => p.state))).toEqual(new Set(['current', 'visited', 'recommended', 'other']))
    const project = projectOf(wire)
    expect(project.phases.find(p => p.id === 'data-analyze')!.state).toBe('next')
    expect(project.phases.find(p => p.id === 'notes')!.state).toBe('not-started')
    expect(project.integrity.map(i => [i.id, i.state])).toEqual([['ethics', 'ok'], ['preregistration', 'ok']])
    expect(project.attention[0]).toMatchObject({ severity: 'fail', ref: 'share-channel-map' })
    expect(project.deadlines[0]).toMatchObject({ title: 'Share the channel map with the lab' })
    expect(project.next?.command).toBe('/neuroflow:data-analyze')
    expect(project.phases.find(p => p.id === 'data-preprocess')!.sessions).toHaveLength(3)
  })

  it('serves boards in the tasks.py board shape, columns as objects', () => {
    const board = boardOf(json(api().handle('GET', '/api/board?level=flowie')))
    expect(board.columns[0]).toEqual({ id: 'inbox', label: 'inbox', closed: false, archive: false })
    for (const card of board.cards) {
      for (const key of ['slug', 'folder', 'column', 'title', 'owner', 'due', 'project']) expect(card).toHaveProperty(key)
    }
    expect(board.cards.find(c => c.pointer)!.pointer).toMatchObject({ ref: 'hive:example-lab/hive#share-channel-map', state: 'ok' })
  })

  it('keeps the flowie and the settings off a shared screen', () => {
    expect(api().handle('GET', '/api/board?level=flowie&screen=1').status).toBe(403)
    expect(api().handle('GET', '/api/settings?screen=1').status).toBe(403)
  })

  it('serves home, sync, news, commands, reasoning and settings, and the adapters read them', () => {
    const m = api()
    const home = homeOf(json(m.handle('GET', '/api/home')))
    expect(home.projects[0]).toMatchObject({ name: 'oddball-eeg', here: true, glia: 'idle', next_deadline: { title: 'QC report to Alex' } })
    expect(home.projects.map(p => p.glia)).toEqual(['idle', null, 'running', 'off'])
    const repos = syncOf(json(m.handle('GET', '/api/sync')))
    expect(repos.map(r => r.key)).toEqual(['project', 'flowie', 'hive:example-lab'])
    expect(repos[2]).toMatchObject({ name: 'example-lab/hive', state: 'behind', pending: [] })
    const news = newsOf(json(m.handle('GET', '/api/news')))
    expect(news.entries.map(e => e.version)).toEqual(['0.2.32', '0.2.31'])
    expect(news.unseen).toEqual(['0.2.32'])
    expect(json<{ commands: unknown[] }>(m.handle('GET', '/api/commands')).commands.length).toBeGreaterThan(3)
    expect(reasoningOf(json(m.handle('GET', '/api/reasoning?phase=data'))).entries[0]!.at).toBe('2026-11-18')
    const settings = settingsOf(json<WireSettings>(m.handle('GET', '/api/settings')))
    expect(settings.app.theme).toBe('system')
    expect(Object.keys(settings.user)).toEqual(['default_mode', 'task_finish', 'wiki_auto', 'app_presence', 'app_live', 'auto_migrate', 'update_check', 'glias'])
    expect(settings.userKeys).toMatchObject({ auto_migrate: ['on', 'off'], update_check: ['on', 'off'] })
  })

  it('answers /api/health without data', () => {
    expect(json(api().handle('GET', '/api/health'))).toMatchObject({ ok: true, clients: 0 })
  })
})

describe('mock API: writes as the server makes them', () => {
  it('moves a project task locally, with no push', () => {
    const r = json<{ sync: string; needs_push: boolean; level: string }>(post(api(), '/api/tasks/move', { level: 'project', slug: 'qc-report', to: 'review' }))
    expect(r).toMatchObject({ level: 'project', moved: true, source: 'active', to: 'review', sync: 'local', needs_push: false })
  })

  it('keeps a flowie write private', () => {
    expect(json(post(api(), '/api/tasks/move', { level: 'flowie', slug: 'read-ica-paper', to: 'active' }))).toMatchObject({ sync: 'private', needs_push: false })
  })

  it('leaves a hive move pending, and pushes only the pending files with the person\'s yes', () => {
    const m = api()
    const r = json<{ sync: string; needs_push: boolean }>(post(m, '/api/tasks/move', { level: 'hive:example-lab', slug: 'cap-sizes', to: 'done' }))
    expect(r).toMatchObject({ sync: 'pending', needs_push: true })
    const repo = pending(m, 'hive:example-lab')
    expect(repo.pending).toEqual(['tasks/active/cap-sizes.md', 'tasks/done/cap-sizes.md'])
    const shown = pendingFor(syncOf({ repos: [repo] }), 'hive:example-lab')!
    expect(shown).toEqual({ level: 'hive:example-lab', remote: 'example-lab/hive', ahead: 1, files: repo.pending })
    expect(post(m, '/api/push', { level: 'hive:example-lab', files: repo.pending }).status).toBe(400)
    expect(json(post(m, '/api/push', { level: 'hive:example-lab', confirm: true, files: ['other.md'] }))).toEqual({ error: 'the files differ from what is pending', finding: 'pending-mismatch' })
    const pushed = json<{ pushed: string; files: string[] }>(post(m, '/api/push', { level: 'hive:example-lab', confirm: true, files: repo.pending }))
    expect(pushed.files).toEqual(repo.pending)
    expect(pending(m, 'hive:example-lab').pending).toEqual([])
    expect(json(post(m, '/api/push', { level: 'hive:example-lab', confirm: true, files: [] }))).toMatchObject({ pushed: null, note: 'nothing is pending' })
  })

  it('the Sync button: every level at once, its files exactly what waits, nothing while offline', () => {
    const m = api()
    post(m, '/api/tasks/move', { level: 'hive:example-lab', slug: 'cap-sizes', to: 'done' })
    const repos = syncOf(json(m.handle('GET', '/api/sync')))
    const files = waiting(repos)
    expect(files).toEqual({ 'hive:example-lab': ['tasks/active/cap-sizes.md', 'tasks/done/cap-sizes.md'] })
    expect(waitingCount(repos)).toBe(2)
    expect(describeSync(repos)).toBe('Sync now: pulls everything and sends 2 files: hive:example-lab: tasks/active/cap-sizes.md, hive:example-lab: tasks/done/cap-sizes.md')
    expect(post(m, '/api/sync/all', { files }).status).toBe(400)
    expect(json(post(m, '/api/sync/all', { confirm: true, files: {} }))).toMatchObject({ finding: 'pending-mismatch' })
    expect(post(m, '/api/sync/all', { confirm: true, files: { 'hive:nowhere': [] } }).status).toBe(409)
    expect(m.handle('POST', '/api/sync/all?screen=1', JSON.stringify({ confirm: true, files })).status).toBe(403)
    expect(json(post(m, '/api/sync/offline', { on: true }))).toEqual({ offline: true })
    expect(isOffline(syncOf(json(m.handle('GET', '/api/sync'))))).toBe(true)
    expect(json(post(m, '/api/sync/all', { confirm: true, files }))).toMatchObject({ finding: 'offline' })
    post(m, '/api/sync/offline', { on: false })
    const done = json<{ sent: number; errors: unknown[] }>(post(m, '/api/sync/all', { confirm: true, files }))
    expect(done).toMatchObject({ sent: 2, errors: [] })
    expect(waitingCount(syncOf(json(m.handle('GET', '/api/sync'))))).toBe(0)
    expect(describeSync(syncOf(json(m.handle('GET', '/api/sync'))))).toBe('Sync now: pulls everything; nothing waits to be sent')
  })

  it('moves the hive task first when a pointer moves', () => {
    const m = api()
    const r = json<{ hive_sync: { sync: string } }>(post(m, '/api/tasks/move', { level: 'flowie', slug: 'share-channel-map', to: 'active' }))
    expect(r.hive_sync.sync).toBe('pending')
    expect(boardOf(json(m.handle('GET', '/api/board?level=hive:example-lab'))).cards.find(c => c.slug === 'share-channel-map')?.column).toBe('active')
  })

  it('adds with the fields at the top level, edits under fields, and takes', () => {
    const m = api()
    expect(json(post(m, '/api/tasks/add', { level: 'project', title: 'Check ICA', tags: ['eeg'], notes: 'at 14:00' }))).toMatchObject({ slug: 'check-ica', sync: 'local' })
    expect(post(m, '/api/tasks/add', { level: 'project', title: 'x', due_time: '14:00' }).status).toBe(400)
    expect(json(post(m, '/api/tasks/edit', { level: 'project', slug: 'check-ica', fields: { owner: 'alex' } }))).toMatchObject({ owner: 'alex', sync: 'local' })
    expect(json(post(m, '/api/tasks/edit', { level: 'project', slug: 'check-ica', fields: { owner: 'alex' } }))).toMatchObject({ sync: 'none' })
    expect(post(m, '/api/tasks/edit', { level: 'project', slug: 'check-ica', fields: { status: 'done' } }).status).toBe(400)
    expect(json(post(m, '/api/tasks/take', { hive: 'hive:example-lab', slug: 'cap-sizes' }))).toMatchObject({ sync: 'private', ref: 'hive:example-lab/hive#cap-sizes' })
  })

  it('saves app settings and only the known user.yaml keys', () => {
    const m = api()
    expect(json(post(m, '/api/settings', { settings: { theme: 'light' } }))).toEqual({ settings: true, user: [] })
    expect(post(m, '/api/settings', { user: { auto_issue_reporting: 'yes' } }).status).toBe(400)
  })

  it('writes auto_migrate and update_check as on or off, and never from a shared screen', () => {
    const m = api()
    expect(json(post(m, '/api/settings', { user: { update_check: 'off', auto_migrate: 'on' } }))).toEqual({ settings: false, user: ['auto_migrate', 'update_check'] })
    expect(settingsOf(json<WireSettings>(m.handle('GET', '/api/settings'))).user).toMatchObject({ auto_migrate: 'on', update_check: 'off' })
    for (const bad of ['yes', 'true', '', null, true]) expect(post(m, '/api/settings', { user: { auto_migrate: bad } }).status).toBe(400)
    expect(post(m, '/api/settings', { user: { update_check: 'never' } }).status).toBe(400)
    expect(m.handle('POST', '/api/settings?screen=1', JSON.stringify({ user: { auto_migrate: 'off' } })).status).toBe(403)
    expect(settingsOf(json<WireSettings>(m.handle('GET', '/api/settings'))).user).toMatchObject({ auto_migrate: 'on', update_check: 'off' })
  })

  it('records visibility, retries a sync and stops', () => {
    const m = api()
    const client = m.newClient()
    m.visibility.set(client, true)
    expect(json(post(m, '/api/visibility', { client, visible: false }))).toEqual({ ok: true })
    expect(m.visibility.get(client)).toBe(false)
    expect(json(post(m, '/api/visibility', { client: 'c-unknown', visible: false }))).toEqual({ ok: false })
    expect(json(post(m, '/api/sync/retry', { level: 'hive:example-lab' }))).toEqual({ ok: true })
    expect(pending(m, 'hive:example-lab').state).toBe('synced')
    expect(json(post(m, '/api/stop', {}))).toEqual({ ok: true, stopping: true })
  })

  it('remembers the window\'s context header', () => {
    const m = api()
    m.handle('GET', '/api/home', undefined, { 'x-nf-context': 'abc123' })
    expect(m.lastContext).toBe('abc123')
  })

  it('refuses oversized and malformed bodies, and paths that leave the level', () => {
    expect(api().handle('POST', '/api/tasks/add', 'x'.repeat(1_100_000)).status).toBe(413)
    expect(api().handle('POST', '/api/tasks/add', '{nope').status).toBe(400)
    expect(api().handle('GET', '/api/wiki/page?level=project&path=../../etc/passwd').status).toBe(400)
    expect(safePath('wiki/ica.md')).toBe(true)
    for (const bad of ['../x', '/etc/passwd', 'C:/x', 'a/../../b', 'a\\..\\b', '']) expect(safePath(bad)).toBe(false)
  })
})

describe('mock API: the core views\' routes beyond v1, as app_data answers them', () => {
  it('serves the inbox items and keeps them off a shared screen', () => {
    const items = inboxOf(json(api().handle('GET', '/api/inbox')))
    expect(items.map(i => i.kind)).toEqual(['mention', 'job', 'conflict'])
    expect(api().handle('GET', '/api/inbox?screen=1').status).toBe(403)
  })

  it('serves a task with its card, notes and history; refuses bad slugs', () => {
    const task = json<WireTask>(api().handle('GET', '/api/task?level=project&slug=ica-remaining'))
    expect(Object.keys(task).sort()).toEqual(['card', 'history', 'level', 'notes'])
    expect(task.notes).toContain('1 Hz copy')
    expect(Object.keys(task.history[0]!).sort()).toEqual(['at', 'author', 'sha', 'subject'])
    expect(api().handle('GET', '/api/task?level=project&slug=../x').status).toBe(400)
    expect(api().handle('GET', '/api/task?level=project&slug=nothing').status).toBe(404)
    expect(api().handle('GET', '/api/task?level=flowie&slug=qc-report&screen=1').status).toBe(403)
  })

  it('sends the visited phases, the task fields, the card repos and the commit subjects', () => {
    const m = api()
    const home = homeOf(json(m.handle('GET', '/api/home')))
    expect(home.projects[0]!.visited).toContain('ideation')
    const cards = boardOf(json(m.handle('GET', '/api/board?level=project'))).cards
    for (const card of cards) expect(Array.isArray(card.tags) && Array.isArray(card.blocked_by)).toBe(true)
    expect(cards.find(c => c.slug === 'ica-remaining')).toMatchObject({ tags: ['eeg', 'ica'], phase: 'data-preprocess' })
    const hiveCards = boardOf(json(m.handle('GET', '/api/board?level=hive:example-lab'))).cards
    expect(hiveCards.find(c => c.meeting_item)?.meeting_item).toBe('tension')
    expect(projectOf(json(m.handle('GET', '/api/project'))).repos).toEqual([])
    const hive = syncOf(json(m.handle('GET', '/api/sync'))).find(r => r.key === 'hive:example-lab')!
    expect(hive.incoming!.map(c => c.subject)).toHaveLength(hive.behind)
    expect(hive.outgoing).toEqual([])
  })
})
