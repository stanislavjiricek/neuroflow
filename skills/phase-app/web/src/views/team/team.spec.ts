// The Team area: chat lines from live events and @mentions, what becomes a notification, the pulse and the
// celebrations; the notification center and the browser's permission; and the mock's Team routes, which
// answer as app_area_team.py does.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Board, Card, Settings } from '../../api/types'
import { MockApi } from '../../mock/server'
import { api } from '../../store/data'
import {
  chatLines, chatNotices, completeMention, failedRuns, kindOn, mentionAt, mentionOptions, mentionsIn, mentionsMe,
  mergeMessages, newlyAssigned, ownedOpen, pulseDots, segments, startingSoon, toCelebrate,
} from './team-model'
import { appInBack, center, deliver, dismissed, enableNotifications, permission, unread } from './notify'
import { teamApi } from './api'
import type { ChatEvent, ChatMessage, Feed, Lounge, Pulse, Review, Room, SavedView, TeamHealth } from './types'

const msg = (id: string, at: string, by: string, text: string): ChatMessage => ({ id, at, by, text, mentions: mentionsIn(text, by), month: at.slice(0, 7) })
const room = (messages: ChatMessage[]): Room => ({ level: 'hive:lab', room: 'general', messages, older: false, handle: 'jana' })

describe('mentions', () => {
  it('reads each handle once, never the author, and not inside an address', () => {
    expect(mentionsIn('@alex and @Alex, ask @jana', 'jana')).toEqual(['alex'])
    expect(mentionsIn('mail jana@example.org')).toEqual([])
    expect(mentionsMe(msg('m', '2026-11-27T10:00:00Z', 'alex', 'hi @JANA'), 'jana')).toBe(true)
    expect(mentionsMe(msg('m', '2026-11-27T10:00:00Z', 'jana', 'note to @jana'), 'jana')).toBe(false)
  })

  it('splits a text into plain pieces and mentions, the person marked', () => {
    expect(segments('hi @jana and @alex!', 'jana')).toEqual([
      { text: 'hi ' }, { text: '@jana', mention: 'jana', me: true }, { text: ' and ' }, { text: '@alex', mention: 'alex', me: false }, { text: '!' },
    ])
    expect(segments('<b>x</b>')).toEqual([{ text: '<b>x</b>' }])
  })

  it('finds the partial at the caret and completes it', () => {
    expect(mentionAt('hello @al', 9)).toEqual({ start: 6, query: 'al' })
    expect(mentionAt('mail a@b', 8)).toBeNull()
    expect(mentionOptions(['alex', 'jana', 'kalea'], 'al', 'jana')).toEqual(['alex', 'kalea'])
    expect(completeMention('hello @al there', 6, 9, 'alex')).toEqual({ text: 'hello @alex  there', caret: 12 })
  })
})

describe('chat lines', () => {
  it('merges a live event into its room once, oldest first', () => {
    const event: ChatEvent = { type: 'chat', level: 'hive:lab', room: 'general', by: 'alex', lines: [{ id: 'm-2', at: '2026-11-27T09:00:00Z', text: 'second' }], reset: false }
    const lines = chatLines(event, 'hive:lab', 'general')!
    expect(lines[0]).toMatchObject({ by: 'alex', text: 'second' })
    const base = room([msg('m-3', '2026-11-27T10:00:00Z', 'jana', 'third')])
    const merged = mergeMessages(mergeMessages(base, lines), lines)
    expect(merged.messages.map(m => m.id)).toEqual(['m-2', 'm-3'])
    expect(chatLines({ ...event, room: 'other' }, 'hive:lab', 'general')).toEqual([])
    expect(chatLines({ ...event, level: 'hive:x' }, 'hive:lab', 'general')).toEqual([])
    expect(chatLines({ ...event, reset: true }, 'hive:lab', 'general')).toBeNull()
  })

  it('makes a mention, or a chat notice, of another person\'s line; none of the person\'s own', () => {
    const event: ChatEvent = { type: 'chat', level: 'hive:lab', room: 'methods', by: 'alex', lines: [{ id: 'm-1', at: '2026-11-27T09:00:00Z', text: '@jana the caps arrived', mentions: ['jana'] }, { id: 'm-2', at: '2026-11-27T09:01:00Z', text: 'and the gel' }] }
    const notices = chatNotices(event, 'jana', () => 'Example Lab')
    expect(notices.map(n => n.kind)).toEqual(['mention', 'chat'])
    expect(notices[0]!.title).toBe('alex mentioned you in #methods')
    expect(notices[0]!.to).toBe('/lounge?hive=hive%3Alab&room=methods')
    expect(chatNotices({ ...event, by: 'jana' }, 'jana', () => 'x')).toEqual([])
  })
})

describe('what becomes a notice', () => {
  const card = (slug: string, owner: string | null, column: string): Card => ({ slug, folder: column, column, title: slug, owner, due: null, project: null })
  const board = (cards: Card[]): Board => ({ level: 'hive:lab', columns: ['inbox', 'active', 'done', 'archive'], cards })

  it('a card newly the person\'s, not one already theirs or closed', () => {
    const before = ownedOpen(board([card('a', 'jana', 'active'), card('b', 'alex', 'inbox')]), 'jana')
    const after = ownedOpen(board([card('a', 'jana', 'active'), card('b', 'jana', 'inbox'), card('c', 'jana', 'done')]), 'jana')
    expect(newlyAssigned(before, after)).toEqual([['b', 'b']])
  })

  it('a meeting with a time that starts within ten minutes', () => {
    const now = new Date('2026-11-27T09:52:00Z')
    const meetings = [{ date: '2026-11-27T10:00:00Z' }, { date: '2026-11-27T10:30:00Z' }, { date: '2026-11-27' }, { date: '2026-11-27T09:00:00Z' }]
    expect(startingSoon(meetings, now)).toEqual([{ date: '2026-11-27T10:00:00Z' }])
  })

  it('a failed glia run not seen before', () => {
    const runs = [{ at: '1', rule: 'qc', status: 'failed' }, { at: '2', rule: 'qc', status: 'done' }, { at: '3', rule: 'qc', status: 'failed' }]
    expect(failedRuns(runs, new Set(['qc@1']))).toEqual([runs[2]])
  })

  it('every kind is on until turned off, chat off until turned on', () => {
    expect(kindOn(undefined, 'mention')).toBe(true)
    expect(kindOn(undefined, 'chat')).toBe(false)
    expect(kindOn({ kinds: { mention: false, chat: true } }, 'mention')).toBe(false)
    expect(kindOn({ kinds: { chat: true } }, 'chat')).toBe(true)
  })
})

describe('the pulse and the celebrations', () => {
  it('puts one dot a day around the ring, the first at the top', () => {
    const pulse: Pulse = { from: 'a', to: 'b', total: 3, days: [{ date: 'a', count: 0, level: 0 }, { date: 'b', count: 3, level: 4 }] }
    const dots = pulseDots(pulse)
    expect(dots[0]).toMatchObject({ x: 100, y: 22, level: 0 })
    expect(dots[1]!.r).toBeGreaterThan(dots[0]!.r)
  })

  it('celebrates a milestone reached this week, once', () => {
    const health: TeamHealth['projects'] = [{
      project: 'p', latest: null, updates: [],
      milestones: [
        { id: 'ms-1', name: 'Pilot', at: '2026-11-26T10:00:00Z', by: 'alex', due: null, state: 'reached', type: 'milestone', reached_at: '2026-11-26T10:00:00Z' },
        { id: 'ms-2', name: 'Old', at: '2026-10-01T10:00:00Z', by: 'alex', due: null, state: 'reached', type: 'paper', reached_at: '2026-10-01T10:00:00Z' },
        { id: 'ms-3', name: 'Later', at: '2026-11-26T10:00:00Z', by: 'alex', due: null, state: 'planned', type: 'milestone', reached_at: null },
      ],
    }]
    const now = new Date('2026-11-27T10:00:00Z')
    expect(toCelebrate(health, new Set(), now).map(c => c.id)).toEqual(['ms-1'])
    expect(toCelebrate(health, new Set(['ms-1']), now)).toEqual([])
  })
})

describe('notifications', () => {
  const shown: { title: string; body?: string }[] = []
  class FakeNotification {
    static permission: NotificationPermission = 'default'
    static answer: NotificationPermission = 'granted'
    static requestPermission = vi.fn(async () => FakeNotification.answer)
    onclick: (() => void) | null = null
    constructor(title: string, options?: NotificationOptions) {
      shown.push({ title, body: options?.body })
    }
    close() {}
  }

  beforeEach(() => {
    shown.length = 0
    center.value = []
    vi.stubGlobal('Notification', FakeNotification)
    api.context().set({ version: 'x', project: null, flowie: true, hives: [], handle: 'jana', screen: false })
    api.settings().set({ app: { notifications: { enabled: true } }, user: {} } as Settings)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"settings":true}', { status: 200 }))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('asks the browser and turns notifications on when it allows them', async () => {
    api.settings().set({ app: {}, user: {} } as Settings)
    permission.value = 'default'
    FakeNotification.answer = 'granted'
    expect(await enableNotifications()).toBe('granted')
    expect(FakeNotification.requestPermission).toHaveBeenCalled()
    expect(permission.value).toBe('granted')
    expect(api.settings().data.value!.app.notifications).toMatchObject({ enabled: true })
  })

  it('a refusal or a closed question is said, and nothing turns on', async () => {
    api.settings().set({ app: {}, user: {} } as Settings)
    permission.value = 'default'
    FakeNotification.answer = 'denied'
    expect(await enableNotifications()).toBe('denied')
    expect(api.settings().data.value!.app.notifications).toBeUndefined()
    FakeNotification.answer = 'default'
    permission.value = 'default'
    expect(await enableNotifications()).toBe('default')
    expect(dismissed.value).toBe(true)
  })

  it('pops up only while the app is in the back; the center keeps every notice once', () => {
    permission.value = 'granted'
    const front = { visibilityState: 'visible', hasFocus: () => true } as unknown as Document
    const back = { visibilityState: 'hidden', hasFocus: () => false } as unknown as Document
    expect(appInBack(front)).toBe(false)
    const notice = { id: 'n1', kind: 'mention' as const, title: 'alex mentioned you', body: 'hi', to: '/lounge', at: '2026-11-27T10:00:00Z' }
    deliver(notice, front)
    expect(shown).toEqual([])
    deliver({ ...notice, id: 'n2' }, back)
    deliver({ ...notice, id: 'n2' }, back)
    expect(shown).toEqual([{ title: 'alex mentioned you', body: 'hi' }])
    expect(center.value.map(n => n.id)).toEqual(['n2', 'n1'])
    expect(unread.value).toBe(2)
  })

  it('a kind switched off neither pops up nor lands in the center; a shared screen gets nothing', () => {
    permission.value = 'granted'
    api.settings().set({ app: { notifications: { enabled: true, kinds: { mention: false } } }, user: {} } as Settings)
    const back = { visibilityState: 'hidden', hasFocus: () => false } as unknown as Document
    deliver({ id: 'n3', kind: 'mention', title: 't', body: 'b', to: '/', at: '' }, back)
    expect([shown.length, center.value.length]).toEqual([0, 0])
    api.settings().set({ app: { notifications: { enabled: true } }, user: {} } as Settings)
    api.context().set({ version: 'x', project: null, flowie: false, hives: [], handle: 'jana', screen: true })
    deliver({ id: 'n4', kind: 'mention', title: 't', body: 'b', to: '/', at: '' }, back)
    expect(center.value).toEqual([])
  })
})

describe('mock: the Team routes', () => {
  const mock = () => new MockApi({ today: '2026-11-27' })
  const post = (m: MockApi, path: string, body: unknown) => m.handle('POST', path, JSON.stringify(body))

  it('lists rooms, posts a line to the person\'s own file and announces it', () => {
    const m = mock()
    const events: Record<string, unknown>[] = []
    m.subscribe(e => events.push(e))
    const lounge = m.handle('GET', '/api/lounge?level=hive:example-lab').json as Lounge
    expect(lounge.rooms[0]!.room).toBe('general')
    expect(lounge.people).toContain('alex')
    const sent = post(m, '/api/lounge/general', { level: 'hive:example-lab', text: 'Hi @alex' })
    expect(sent.status).toBe(200)
    expect(sent.json).toMatchObject({ sync: 'pending', needs_push: true, message: { by: 'jana', mentions: ['alex'] } })
    expect(events.find(e => e['type'] === 'chat')).toMatchObject({ room: 'general', by: 'jana' })
    const sync = (m.handle('GET', '/api/sync').json as { repos: { level: string; pending: string[] }[] }).repos.find(r => r.level === 'hive:example-lab')!
    expect(sync.pending).toContain('app/lounge/general/2026-11/jana.jsonl')
    expect((m.handle('GET', '/api/lounge/general?level=hive:example-lab').json as Room).messages.at(-1)!.text).toBe('Hi @alex')
  })

  it('refuses what the server refuses', () => {
    const m = mock()
    expect(post(m, '/api/lounge/general', { level: 'hive:example-lab', text: '  ' }).status).toBe(400)
    expect(post(m, '/api/lounge/general', { level: 'flowie', text: 'x' }).status).toBe(400)
    expect(m.handle('POST', '/api/lounge/general?screen=1', JSON.stringify({ level: 'hive:example-lab', text: 'x' })).status).toBe(403)
    expect(m.handle('GET', '/api/lounge/Bad?level=hive:example-lab').status).toBe(404)
    expect(post(m, '/api/team/health', { level: 'hive:example-lab', project: '../x', status: 'on-track', text: 'x' }).status).toBe(400)
    expect(post(m, '/api/views', { level: 'flowie', name: 'x', path: 'https://evil.example' }).status).toBe(400)
    expect(m.handle('GET', '/api/team/pulse?days=3').status).toBe(400)
  })

  it('keeps a milestone\'s last state and resets with the fixtures', () => {
    const m = mock()
    const first = post(m, '/api/team/milestone', { level: 'hive:example-lab', project: 'pilot', name: 'Pilot', state: 'planned' }).json as { milestone: { id: string } }
    const done = post(m, '/api/team/milestone', { level: 'hive:example-lab', project: 'pilot', name: 'Pilot', id: first.milestone.id, state: 'reached' }).json as { celebrate: boolean }
    expect(done.celebrate).toBe(true)
    const health = m.handle('GET', '/api/team/health?level=hive:example-lab').json as TeamHealth
    expect(health.projects.find(p => p.project === 'pilot')!.milestones.map(x => x.state)).toEqual(['reached'])
    m.reset()
    expect((m.handle('GET', '/api/team/health?level=hive:example-lab').json as TeamHealth).projects.some(p => p.project === 'pilot')).toBe(false)
  })

  it('serves the pulse without people and the feed without the flowie', () => {
    const m = mock()
    const pulse = m.handle('GET', '/api/team/pulse').json as Pulse
    expect(pulse.days).toHaveLength(28)
    expect(JSON.stringify(pulse)).not.toMatch(/author|jana|alex/)
    const views = m.handle('GET', '/api/views?screen=1').json as { views: { level: string }[] }
    expect(views.views.every(v => v.level !== 'flowie')).toBe(true)
    expect((m.handle('GET', '/api/team/invite?level=hive:example-lab').json as { text: string }).text).toContain('example-lab/hive')
  })
})

describe('the hive tabs', () => {
  const SECOND = 'hive:second-lab'
  const mock = () => {
    const m = new MockApi({ today: '2026-11-27' })
    m.fixtures.context.hives.push({ key: SECOND, name: 'Second Lab', repo: 'second-lab/hive' })
    return m
  }
  const get = <T>(m: MockApi, path: string) => m.handle('GET', path).json as T

  it("asks for the tab's hive, and for the whole context without one", () => {
    expect(teamApi.feed(SECOND).url).toBe('/api/team/feed?level=hive%3Asecond-lab')
    expect(teamApi.pulse(SECOND).url).toBe('/api/team/pulse?level=hive%3Asecond-lab')
    expect(teamApi.review(SECOND).url).toBe('/api/team/review?level=hive%3Asecond-lab')
    expect(teamApi.views(SECOND).url).toBe('/api/views?level=hive%3Asecond-lab')
    expect(teamApi.feed().url).toBe('/api/team/feed')
    expect(teamApi.feed(SECOND)).not.toBe(teamApi.feed('hive:example-lab'))
  })

  it('narrows the pulse, the week, the feed, health and the saved views to that hive', () => {
    const m = mock()
    const lab = 'hive:example-lab'
    expect(get<Feed>(m, `/api/team/feed?level=${lab}`).entries.length).toBeGreaterThan(0)
    expect(get<Feed>(m, `/api/team/feed?level=${SECOND}`)).toMatchObject({ level: SECOND, entries: [] })
    expect(get<Pulse>(m, `/api/team/pulse?level=${lab}`).total).toBe(get<Pulse>(m, '/api/team/pulse').total)
    expect(get<Pulse>(m, `/api/team/pulse?level=${SECOND}`).total).toBe(0)
    expect(get<Review>(m, `/api/team/review?level=${lab}`).done.length).toBeGreaterThan(0)
    expect(get<Review>(m, `/api/team/review?level=${SECOND}`).done).toEqual([])
    expect(get<TeamHealth>(m, `/api/team/health?level=${SECOND}`)).toMatchObject({ name: 'Second Lab', projects: [] })
    const levels = (q: string) => new Set(get<{ views: SavedView[] }>(m, `/api/views${q}`).views.map(v => v.level))
    expect(levels(`?level=${SECOND}`)).toEqual(new Set(['flowie']))
    expect(levels(`?level=${lab}`)).toEqual(new Set(['flowie', lab]))
  })

  it("refuses a level that is not one of the context's hives", () => {
    const m = mock()
    for (const route of ['/api/team/feed', '/api/team/pulse', '/api/team/review', '/api/views']) {
      expect(m.handle('GET', `${route}?level=hive:nowhere`).status).toBe(404)
      expect(m.handle('GET', `${route}?level=flowie`).status).toBe(400)
    }
  })
})
