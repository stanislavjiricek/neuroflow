// The mock's meetings area answers as app_area_meetings.py does: the same keys, the shared screen's
// rules, live events in the person's own file, tasks from items, and a close that never pushes.

import { describe, expect, it } from 'vitest'
import type { WireRepo } from '../api/wire'
import type { CloseResult, LiveResult, LiveState, MeetingDetail, MeetingsAll, OccurrenceResult, Presence, SeriesResult, TensionResult } from '../views/meetings/types'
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
    expect(Object.keys(all).sort()).toEqual(['levels', 'meetings', 'next', 'now', 'series'])
    expect(all.meetings[0]).toMatchObject({ file: LAB.file, state: 'next', starts_in: 480, minutes: 45, level_name: 'Example Lab' })
    expect(all.meetings.map(m => m.state)).toEqual(['next', 'not-closed', 'upcoming', 'upcoming', 'closed'])
    expect(all.next).toMatchObject({ file: LAB.file, start: '2026-11-27T10:08' })
    expect(Object.keys(all.meetings[0]!).sort()).toEqual(['attendees', 'cancelled', 'closed', 'date', 'duration', 'file', 'level', 'level_kind', 'level_name', 'live', 'location', 'minutes', 'occurrence', 'private', 'reason', 'series', 'start', 'starts_in', 'state', 'tags', 'template', 'title'])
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
    expect(live.consent).toEqual({ person: false, live: false, presence: false })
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
  it('an action with an owner is a hive inbox task at once; without one, a task from the item waits for the push', () => {
    const m = api()
    const said = json<LiveResult>(post(m, '/api/meetings/live', { ...LAB, kind: 'action', text: 'Order caps → @alex' }))
    expect(said.task).toMatchObject({ ref: 'hive:order-caps', column: 'inbox', sync: 'pending' })
    expect(m.fixtures.boards['hive:example-lab']!.cards.find(c => c.slug === 'order-caps')).toMatchObject({ owner: 'alex', column: 'inbox' })
    post(m, '/api/meetings/live', { ...LAB, kind: 'action', text: 'Somebody tidies the lab' })
    const made = json<{ ref: string; sync: string; column: string }>(post(m, '/api/meetings/task', { ...LAB, item: 'jana:2', task_level: 'project', column: 'ready', title: 'Tidy the lab', owner: 'alex', meeting_item: 'update' }))
    expect(made).toMatchObject({ ref: 'hive:tidy-the-lab', sync: 'pending', column: 'inbox' })
    expect(m.fixtures.boards['hive:example-lab']!.cards.find(c => c.slug === 'tidy-the-lab')).toMatchObject({ owner: 'alex', meeting_item: 'update' })
    expect(json<LiveState>(m.handle('GET', liveUrl)).tasks).toEqual({ 'jana:1': 'hive:order-caps', 'jana:2': 'hive:tidy-the-lab' })
    expect(json<LiveResult>(post(m, '/api/meetings/live', { ...LAB, kind: 'action', text: 'Wrong → @alex due:soon' })).task_error).toContain('YYYY-MM-DD')
    expect(post(m, '/api/meetings/task', { ...LAB, title: 'x', meeting_item: 'maybe' }).status).toBe(409)
  })

  it('a project meeting’s task with an owner is ready, without one in the inbox', () => {
    const m = api()
    const file = '2026-11-20-preprocessing-check.md'
    expect(json<{ column: string }>(post(m, '/api/meetings/task', { level: 'project', file, title: 'Re-run the epochs', owner: 'alex' })).column).toBe('ready')
    expect(json<{ column: string }>(post(m, '/api/meetings/task', { level: 'project', file, title: 'Nobody yet' })).column).toBe('inbox')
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

describe('mock meetings: one list of tensions', () => {
  const tension = (m: MockApi, body: Record<string, unknown>) => post(m, '/api/meetings/tension', { level: LAB.level, ...body })
  const texts = (m: MockApi, file = LAB.file) =>
    json<MeetingDetail>(m.handle('GET', `/api/meetings/detail?level=${LAB.level}&file=${file}`)).stops.filter(s => s.kind === 'tension').map(s => s.text)
  const CLUB = '2026-12-04-journal-club.md'

  it('each tension is for one meeting; a parked one at none, brought back with one click', () => {
    const m = api()
    const d = json<MeetingDetail>(m.handle('GET', detailUrl))
    const entry = d.stops.find(s => s.entry)!
    expect(entry).toMatchObject({ kind: 'tension', text: 'Average or mastoid reference for the ERP?', by: 'jana', line: 0 })
    expect(entry.id).toMatch(/^t-[0-9a-f]{8}$/)
    expect(d.rounds!.find(r => r.kind === 'tension')!.blocks.map(b => b.key ?? null)).toEqual([null, entry.id])
    expect(d.parked.map(p => p.text)).toEqual(['Move the journal club to Thursdays?'])
    expect(d.people).toEqual([{ handle: 'alex', name: 'Alex Example' }, { handle: 'jana', name: 'Jana Example' }])
    expect(texts(m, CLUB)).toEqual([])
    const added = json<TensionResult>(tension(m, { text: 'Only for the club', file: CLUB }))
    expect(added).toMatchObject({ action: 'add', sync: 'pending', tension: { meeting: '2026-12-04-journal-club', by: 'jana', draft: false } })
    expect(pending(m)).toContain('meetings/tensions.md')
    expect(texts(m, CLUB)).toEqual(['Only for the club'])
    expect(texts(m)).not.toContain('Only for the club')
    const parked = d.parked[0]!
    expect(tension(m, { action: 'bring', id: parked.id, file: CLUB }).status).toBe(200)
    expect(texts(m, CLUB)).toEqual(['Move the journal club to Thursdays?', 'Only for the club']) // in the order of tensions.md
    expect(tension(m, { action: 'park', id: parked.id }).status).toBe(200)
    expect(texts(m, CLUB)).toEqual(['Only for the club'])
    expect(json<TensionResult>(tension(m, { text: 'Only for the club', file: CLUB })).sync).toBe('none')
  })

  it('validates like the server, and a shared screen parks nothing', () => {
    const m = api()
    const id = json<MeetingDetail>(m.handle('GET', detailUrl)).parked[0]!.id
    expect(tension(m, { text: 'two\nlines' }).status).toBe(400)
    expect(tension(m, { text: 'ends in a tag [draft]' }).status).toBe(400)
    expect(tension(m, { text: 'ends with — @alex' }).status).toBe(400)
    expect(tension(m, { action: 'park', id: 't-00000000' }).status).toBe(404)
    expect(tension(m, { action: 'park', id: 'nope' }).status).toBe(400)
    expect(tension(m, { action: 'explode', id }).status).toBe(400)
    expect(post(m, '/api/meetings/tension?screen=1', { level: LAB.level, action: 'bring', id, file: LAB.file }).status).toBe(403)
    expect(post(m, '/api/meetings/tension?screen=1', { level: LAB.level, text: 'From the shared screen' }).status).toBe(200)
  })

  it('a live t: line is a tension of this meeting; what is said about it, and its tasks, are listed under it', () => {
    const m = api()
    const t = json<LiveResult>(post(m, '/api/meetings/live', { ...LAB, kind: 'tension', text: 'Nobody owns the cap inventory' })).tension!
    expect(t).toMatchObject({ meeting: '2026-11-27-lab-meeting', by: 'jana' })
    expect(json<LiveState>(m.handle('GET', liveUrl)).tensions).toEqual([])
    expect(texts(m)).toContain('Nobody owns the cap inventory')
    post(m, '/api/meetings/live', { ...LAB, kind: 'decision', text: 'Alex keeps the list', of: t.id })
    const said = json<LiveResult>(post(m, '/api/meetings/live', { ...LAB, kind: 'action', text: 'Count the caps → @alex', of: t.id }))
    expect(said.task?.ref).toBe('hive:count-the-caps')
    expect(m.fixtures.boards['hive:example-lab']!.cards.find(c => c.slug === 'count-the-caps')!.meeting_note).toBe('from the tension: Nobody owns the cap inventory')
    const live = json<LiveState>(m.handle('GET', liveUrl))
    expect(live.outcomes[t.id]!.tasks).toEqual(['hive:count-the-caps'])
    expect(live.outcomes[t.id]!.decisions.map(d => d.text)).toEqual(['Alex keeps the list'])
    expect(live.task_info['hive:count-the-caps']).toMatchObject({ owner: 'alex', column: 'inbox', missing: false })
    expect(post(m, '/api/meetings/live', { ...LAB, kind: 'note', text: 'x', of: '../x' }).status).toBe(400)
  })

  it('the close asks each tension’s outcome: ticked in the list, or on to the next meeting', () => {
    const m = api()
    const t = json<LiveResult>(post(m, '/api/meetings/live', { ...LAB, kind: 'tension', text: 'Nobody owns the cap inventory' })).tension!
    post(m, '/api/meetings/live', { ...LAB, kind: 'action', text: 'Count the caps → @alex', of: t.id })
    const dry = json<CloseResult>(post(m, '/api/meetings/close', LAB))
    const mastoid = dry.tensions.find(x => x.text.startsWith('Average'))!
    expect(dry.tensions.map(x => [x.text, x.tasks])).toEqual([['Average or mastoid reference for the ERP?', []], ['Nobody owns the cap inventory', ['hive:count-the-caps']]])
    expect(dry.task_info['hive:count-the-caps']).toMatchObject({ column: 'inbox', missing: false })
    expect(post(m, '/api/meetings/close', { ...LAB, write: true, tensions: [{ id: t.id, outcome: 'maybe' }] }).status).toBe(400)
    expect(post(m, '/api/meetings/close', { ...LAB, write: true, tensions: [{ id: mastoid.id, outcome: 'decision' }] }).status).toBe(400)
    const done = json<CloseResult>(post(m, '/api/meetings/close', { ...LAB, write: true, tensions: [
      { id: t.id, outcome: 'tasks' }, { id: mastoid.id, outcome: 'open' },
    ] }))
    expect(done.written).toBe(true)
    expect(done.plan.linked_tasks).toContain('hive:count-the-caps')
    expect(pending(m)).toContain('meetings/tensions.md')
    const closed = json<MeetingDetail>(m.handle('GET', detailUrl))
    expect(closed.stops.filter(s => s.kind === 'tension').map(s => s.text)).toContain('Nobody owns the cap inventory — @jana → tasks: hive:count-the-caps')
    expect(texts(m, CLUB)).toEqual(['Average or mastoid reference for the ERP?'])
  })
})

describe('mock meetings: recurring series', () => {
  const HIVE = 'hive:example-lab'
  const MONDAY = {
    level: HIVE, name: 'Monday meeting', weekday: 'mon', time: '10:00', interval: 1, duration: 60, location: 'Room 301',
    starts: '2026-11-27', agenda_template: '### Updates\n### Programme\n- Paper of the week\n### Action Items',
  }
  const date = (m: MockApi, action: string, day: string, extra: Record<string, unknown> = {}) =>
    post(m, '/api/meetings/occurrence', { level: HIVE, series: 'monday-meeting', date: day, action, ...extra })
  const mondays = (m: MockApi, query = '') => json<MeetingsAll>(m.handle('GET', `/api/meetings/all${query}`)).meetings.filter(r => r.series === 'monday-meeting')

  it('a defined series shows its dates on its own, as the server lists them', () => {
    const m = api()
    const made = json<SeriesResult>(post(m, '/api/meetings/series', MONDAY))
    expect(made).toMatchObject({ created: true, written: ['meetings/config.json'], sync: 'pending', needs_push: true, series: { slug: 'monday-meeting' } })
    expect(pending(m)).toContain('meetings/config.json')
    const rows = mondays(m)
    expect(rows.map(r => r.occurrence)).toEqual(['2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28', '2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25'])
    expect(rows[0]).toMatchObject({ file: null, state: 'upcoming', start: '2026-11-30T10:00', location: 'Room 301', cancelled: false, reason: null, starts_in: 3 * 86400 })
    const all = json<MeetingsAll>(m.handle('GET', '/api/meetings/all'))
    expect(all.series.map(s => [s.slug, s.level, s.schedule.weekday])).toEqual([['monday-meeting', HIVE, 'mon']])
    const coming = all.meetings.slice(2).filter(r => r.state === 'upcoming').map(r => r.start!)
    expect(coming).toEqual([...coming].sort())
  })

  it('one date is cancelled with a reason, restored, given another room and time', () => {
    const m = api()
    post(m, '/api/meetings/series', MONDAY)
    const done = json<OccurrenceResult>(date(m, 'cancel', '2026-12-07', { reason: 'Lab retreat' }))
    expect(done).toMatchObject({ written: ['meetings/series/monday-meeting/2026-12-07.json'], sync: 'pending', occurrence: { cancelled: true, reason: 'Lab retreat' } })
    expect(mondays(m).find(r => r.occurrence === '2026-12-07')).toMatchObject({ state: 'cancelled', reason: 'Lab retreat', starts_in: null })
    date(m, 'restore', '2026-12-07')
    expect(mondays(m).find(r => r.occurrence === '2026-12-07')!.state).toBe('upcoming')
    date(m, 'set', '2026-12-14', { location: 'Room 2.14', time: '11:30' })
    expect(mondays(m).find(r => r.occurrence === '2026-12-14')).toMatchObject({ location: 'Room 2.14', start: '2026-12-14T11:30' })
    expect(mondays(m).find(r => r.occurrence === '2026-12-21')).toMatchObject({ location: 'Room 301', start: '2026-12-21T10:00' })
    expect(date(m, 'cancel', '2026-12-08').status).toBe(409)
    expect(post(m, '/api/meetings/occurrence', { level: HIVE, series: 'nope', date: '2026-12-07', action: 'cancel' }).status).toBe(404)
    expect(date(m, 'explode', '2026-12-07').status).toBe(400)
    expect(date(m, 'set', '2026-12-07', { time: '25:00' }).status).toBe(400)
    expect(date(m, 'cancel', '2026-12-07', { reason: 'two\nlines' }).status).toBe(400)
  })

  it('opening a date writes its meeting with the programme, once', () => {
    const m = api()
    post(m, '/api/meetings/series', MONDAY)
    const opened = json<OccurrenceResult>(date(m, 'open', '2026-11-30'))
    expect(opened).toMatchObject({ created: true, file: '2026-11-30-monday-meeting.md', written: ['meetings/2026-11-30-monday-meeting.md'] })
    expect(json<OccurrenceResult>(date(m, 'open', '2026-11-30'))).toMatchObject({ created: false, written: [] })
    const row = mondays(m).find(r => r.occurrence === '2026-11-30')!
    expect(row).toMatchObject({ file: '2026-11-30-monday-meeting.md', series: 'monday-meeting' })
    const d = json<MeetingDetail>(m.handle('GET', `/api/meetings/detail?level=${HIVE}&file=2026-11-30-monday-meeting.md`))
    expect(d).toMatchObject({ series: 'monday-meeting', occurrence: '2026-11-30', location: 'Room 301', cancelled: false })
    expect(d.agenda.map(b => [b.heading, b.lines.map(l => l.text)])).toEqual([['Programme', ['Paper of the week']]])
    date(m, 'set', '2026-11-30', { location: 'Room 9' })
    expect(json<MeetingDetail>(m.handle('GET', `/api/meetings/detail?level=${HIVE}&file=2026-11-30-monday-meeting.md`)).location).toBe('Room 9')
    date(m, 'cancel', '2026-12-07')
    expect(date(m, 'open', '2026-12-07').status).toBe(409)
  })

  it('a shared screen sees no flowie series and changes no date', () => {
    const m = api()
    post(m, '/api/meetings/series', MONDAY)
    post(m, '/api/meetings/series', { ...MONDAY, level: 'flowie', name: 'My Monday' })
    expect(mondays(m).length).toBeGreaterThan(0)
    const screen = json<MeetingsAll>(m.handle('GET', '/api/meetings/all?screen=1'))
    expect(screen.series.map(s => s.slug)).toEqual(['monday-meeting'])
    expect(screen.meetings.some(r => r.series === 'my-monday')).toBe(false)
    expect(post(m, '/api/meetings/occurrence?screen=1', { level: HIVE, series: 'monday-meeting', date: '2026-12-07', action: 'cancel' }).status).toBe(403)
    expect(post(m, '/api/meetings/series?screen=1', MONDAY).status).toBe(403)
    expect(post(m, '/api/meetings/occurrence?screen=1', { level: HIVE, series: 'monday-meeting', date: '2026-12-07', action: 'open' }).status).toBe(200)
  })

  it('a line pulled into a meeting shows once the meeting event is read again', () => {
    const m = api()
    const before = json<MeetingDetail>(m.handle('GET', detailUrl)).stops.length
    expect(m.meetings.addLine('hive:example-lab', LAB.file, 'tensions', 'Who books the room? — @alex')).toBe(true)
    const after = json<MeetingDetail>(m.handle('GET', detailUrl))
    expect(after.stops.length).toBe(before + 1)
    expect(after.stops.some(s => s.text === 'Who books the room? — @alex')).toBe(true)
  })
})
