// The mock's meetings area answers as app_area_meetings.py does: the same keys, the shared screen's
// rules, live events in the person's own file, tasks from items, and a close that never pushes.

import { describe, expect, it } from 'vitest'
import type { WireRepo } from '../api/wire'
import type { CloseResult, LiveState, MeetingDetail, MeetingsAll, Presence } from '../views/meetings/types'
import { MockApi } from './server'

const api = () => new MockApi({ today: '2026-11-27' })
const json = <T>(r: { status: number; json: unknown }) => r.json as T
const post = (m: MockApi, path: string, body: unknown) => m.handle('POST', path, JSON.stringify(body))
const LAB = { level: 'hive:example-lab', file: '2026-11-27-lab-meeting.md' }
const detailUrl = `/api/meetings/detail?level=hive:example-lab&file=${LAB.file}`
const liveUrl = `/api/meetings/live?level=hive:example-lab&file=${LAB.file}`
const pending = (m: MockApi) => json<{ repos: WireRepo[] }>(m.handle('GET', '/api/sync')).repos.find(r => r.level === 'hive:example-lab')!.pending

describe('mock meetings: reads', () => {
  it('lists every level with states, the next meeting first', () => {
    const all = json<MeetingsAll>(api().handle('GET', '/api/meetings/all'))
    expect(Object.keys(all).sort()).toEqual(['levels', 'meetings', 'next', 'now'])
    expect(all.meetings[0]).toMatchObject({ file: LAB.file, state: 'next', starts_in: 480, minutes: 45, level_name: 'Example Lab' })
    expect(all.meetings.map(m => m.state)).toEqual(['next', 'not-closed', 'upcoming', 'upcoming', 'closed'])
    expect(all.next).toMatchObject({ file: LAB.file, start: '2026-11-27T10:08' })
    expect(Object.keys(all.meetings[0]!).sort()).toEqual(['attendees', 'closed', 'date', 'duration', 'file', 'level', 'level_kind', 'level_name', 'live', 'location', 'minutes', 'private', 'start', 'starts_in', 'state', 'tags', 'template', 'title'])
  })

  it('a shared screen sees no flowie meeting and no private item', () => {
    const m = api()
    const all = json<MeetingsAll>(m.handle('GET', '/api/meetings/all?screen=1'))
    expect(all.meetings.some(r => r.private)).toBe(false)
    expect(all.levels.map(l => l.key)).toEqual(['project', 'hive:example-lab'])
    expect(json<MeetingDetail>(m.handle('GET', detailUrl)).stops.some(s => s.private)).toBe(true)
    expect(json<MeetingDetail>(m.handle('GET', `${detailUrl}&screen=1`)).stops.some(s => s.private)).toBe(false)
    expect(m.handle('GET', '/api/meetings/detail?level=flowie&file=2026-12-01-one-to-one-alex.md&screen=1').status).toBe(403)
    expect(post(m, '/api/meetings/close?screen=1', LAB).status).toBe(403)
  })

  it('reads the agenda as stops with each task’s column', () => {
    const d = json<MeetingDetail>(api().handle('GET', detailUrl))
    const update = d.stops.find(s => s.slug === 'ethics-amendment')!
    expect(update).toMatchObject({ kind: 'update', column: 'meeting', owner: 'alex', private: false })
    expect(d.stops.find(s => s.kind === 'action')).toMatchObject({ title: 'Book the EEG room for January', owner: 'alex', task_level: 'hive' })
    expect(d.can_live).toBe(true)
  })

  it('refuses a path outside the level', () => {
    const m = api()
    for (const bad of ['../x.md', 'tensions.md', 'x.txt', '<b>.md']) {
      expect(m.handle('GET', `/api/meetings/detail?level=hive:example-lab&file=${encodeURIComponent(bad)}`).status).toBe(400)
    }
    expect(m.handle('GET', `/api/meetings/detail?level=hive:nope&file=${LAB.file}`).status).toBe(404)
  })
})

describe('mock meetings: live', () => {
  it('merges everyone’s events; without the person’s consent their file waits for a push', () => {
    const m = api()
    expect(post(m, '/api/meetings/live', { ...LAB, kind: 'join' }).status).toBe(200)
    const note = json<{ event: { id: string }; sync: string }>(post(m, '/api/meetings/live', { ...LAB, kind: 'note', text: 'ICA looks clean' }))
    expect(note).toMatchObject({ event: { id: 'jana:2' }, sync: 'pending' })
    expect(pending(m)).toContain('app/live/2026-11-27-lab-meeting/jana.jsonl')
    m.meetings.postLive({ ...LAB, kind: 'present', on: true }, false, 'alex')
    m.meetings.postLive({ ...LAB, kind: 'goto', item: 't23' }, false, 'alex')
    const live = json<LiveState>(m.handle('GET', liveUrl))
    expect(live.here).toEqual(['alex', 'jana'])
    expect(live.presenter).toBe('alex')
    expect(live.position?.item).toBe('t23')
    expect(live.notes.map(n => n.text)).toEqual(['Room 2.14 is ours until 11:00', 'ICA looks clean'])
    expect(live.consent).toEqual({ person: false, team: true, live: false, presence: false })
  })

  it('validates like the server', () => {
    const m = api()
    expect(post(m, '/api/meetings/live', { ...LAB, kind: 'note', text: 'two\nlines' }).status).toBe(400)
    expect(post(m, '/api/meetings/live', { ...LAB, kind: 'goto', item: '../x' }).status).toBe(400)
    expect(post(m, '/api/meetings/live', { ...LAB, kind: 'task' }).status).toBe(400)
    expect(post(m, '/api/meetings/live', { level: 'project', file: '2026-11-20-preprocessing-check.md', kind: 'join' }).status).toBe(400)
  })
})

describe('mock meetings: tasks and the close', () => {
  it('a task from an item lands on its board and waits for the push', () => {
    const m = api()
    post(m, '/api/meetings/live', { ...LAB, kind: 'action', text: 'Order caps → @alex' })
    const made = json<{ ref: string; sync: string }>(post(m, '/api/meetings/task', { ...LAB, item: 'jana:1', task_level: 'hive:example-lab', title: 'Order caps', owner: 'alex', meeting_item: 'update' }))
    expect(made).toMatchObject({ ref: 'hive:order-caps', sync: 'pending' })
    expect(m.fixtures.boards['hive:example-lab']!.cards.find(c => c.slug === 'order-caps')).toMatchObject({ owner: 'alex', meeting_item: 'update' })
    expect(json<LiveState>(m.handle('GET', liveUrl)).tasks).toEqual({ 'jana:1': 'hive:order-caps' })
    expect(post(m, '/api/meetings/task', { ...LAB, title: 'x', meeting_item: 'maybe' }).status).toBe(409)
  })

  it('a dry run writes nothing; the write closes, moves and asks for one push', () => {
    const m = api()
    post(m, '/api/meetings/live', { ...LAB, kind: 'decision', text: 'Average reference' })
    const dry = json<CloseResult>(post(m, '/api/meetings/close', LAB))
    expect(dry.written).toBe(false)
    expect(dry.merge).toEqual({ notes: 1, decisions: 1, actions: 0, tensions: 0 })
    expect(dry.plan.items.map(i => [i.title, i.action])).toEqual([['Book the EEG room for January', 'create']])
    expect(dry.plan.reported.map(r => r.slug)).toEqual(['ethics-amendment', 'preproc-review', 'one-to-one', 'cap-sizes'])
    expect(m.fixtures.boards['hive:example-lab']!.cards.some(c => c.slug === 'book-the-eeg-room-for-january')).toBe(false)
    const done = json<CloseResult>(post(m, '/api/meetings/close', { ...LAB, write: true, done: ['hive:preproc-review'], decisions: true }))
    expect(done.written).toBe(true)
    expect(done.push).toEqual(['hive:example-lab'])
    expect(done.logged).toBe(1)
    expect(m.fixtures.boards['hive:example-lab']!.cards.find(c => c.slug === 'preproc-review')!.column).toBe('done')
    expect(pending(m)).toEqual(expect.arrayContaining(['meetings/2026-11-27-lab-meeting.md', 'tasks/inbox/book-the-eeg-room-for-january.md']))
    expect(json<MeetingsAll>(m.handle('GET', '/api/meetings/all')).meetings.find(r => r.file === LAB.file)!.state).toBe('closed')
    expect(post(m, '/api/meetings/live', { ...LAB, kind: 'join' }).status).toBe(409)
  })

  it('presence is opt-in and has no history', () => {
    const m = api()
    const off = json<Presence>(m.handle('GET', '/api/presence'))
    expect(off.opt_in).toBe(false)
    expect(off.people.map(p => p.handle)).toEqual(['alex'])
    post(m, '/api/settings', { user: { app_presence: 'on' } })
    const on = json<Presence>(m.handle('GET', '/api/presence'))
    expect(on.people.map(p => p.handle)).toEqual(['alex', 'jana'])
    expect(Object.keys(on.people[0]!).sort()).toEqual(['at', 'handle', 'level', 'state'])
    expect(m.handle('GET', '/api/presence?level=hive:nope').status).toBe(404)
  })
})
