// The mock's lab routes answer as app_area_lab.py does: the same paths, shapes, checks and findings.

import { beforeEach, describe, expect, it } from 'vitest'
import type { LabHive, LabOverview, Run } from '../api/lab'
import { MockApi } from './server'

const TODAY = '2026-11-27'
let mock: MockApi
const get = <T>(url: string) => mock.handle('GET', url) as { status: number; json: T }
const post = <T>(url: string, body: unknown) => mock.handle('POST', url, JSON.stringify(body)) as { status: number; json: T & { error?: string; finding?: string } }

beforeEach(() => {
  mock = new MockApi({ today: TODAY })
})

describe('mock lab routes', () => {
  it('serves the overview with the gate, the cap and the coded roster, never an identity', () => {
    const { status, json } = get<LabOverview>('/api/lab')
    expect(status).toBe(200)
    expect(json.project!.gate.open).toBe(true)
    expect(json.project!.cap).toMatchObject({ cap: 40, counted: 13, left: 27 })
    expect(json.project!.roster.every(r => /^sub-\d+$/.test(r.code))).toBe(true)
    expect(JSON.stringify(json)).not.toContain('R. Example')
    expect(get<LabOverview>('/api/lab?screen=1').json.project!.roster[0]!.identity).toBeNull()
  })

  it('keeps identities off a shared screen and refuses contact details', () => {
    expect(get('/api/lab/identity?screen=1').status).toBe(403)
    expect(get<{ codes: Record<string, string> }>('/api/lab/identity').json.codes['sub-14']).toBe('R. Example (pool record 2231)')
    expect(post('/api/lab/identity', { code: 'sub-14', label: 'r@example.org' }).json.finding).toBe('contact-details')
    expect(post('/api/lab/roster', { code: 'Jana Example', status: 'scheduled' }).json.finding).toBe('code')
  })

  it('runs a session from start to end and closes the log', () => {
    expect(post('/api/lab/run/start', { template: 'eeg-session', code: 'sub-99' }).json.finding).toBe('roster')
    const run = post<Run>('/api/lab/run/start', { template: 'eeg-session', code: 'sub-14' }).json
    expect(run.id).toBe('20261127-sub-14-eeg-session')
    expect(run.total).toBe(10)
    expect(post<Run>('/api/lab/run/log', { id: run.id, kind: 'check', step: 's1' }).json.done).toBe(1)
    expect(post('/api/lab/run/log', { id: run.id, kind: 'check', step: 's42' }).status).toBe(400)
    expect(post<Run>('/api/lab/run/log', { id: run.id, kind: 'end', outcome: 'completed' }).json.ended!.outcome).toBe('completed')
    expect(post('/api/lab/run/log', { id: run.id, kind: 'note', text: 'late' }).json.finding).toBe('ended')
    expect(get<LabOverview>('/api/lab').json.project!.roster.find(r => r.code === 'sub-14')!.status).toBe('completed')
  })

  it('flags the double booking, refuses a known overlap and a missing sign-off, and leaves writes pending', () => {
    const hive = get<LabHive>('/api/lab/hive?level=hive:example-lab').json
    expect(hive.conflicts).toHaveLength(1)
    expect(hive.bookings.filter(b => b.conflict).map(b => b.by).sort()).toEqual(['alex', 'sam'])
    expect(post('/api/lab/book', { level: 'hive:example-lab', resource: 'eeg-lab', start: `${TODAY}T14:00`, end: `${TODAY}T16:00` }).json.finding).toBe('double-booking')
    expect(post('/api/lab/book', { level: 'hive:example-lab', resource: 'eye-tracker', start: `${TODAY}T14:00`, end: `${TODAY}T16:00` }).json.finding).toBe('competence')
    const booked = post<{ sync: string; file: string }>('/api/lab/book', { level: 'hive:example-lab', resource: 'amp-2', start: `${TODAY}T14:00`, end: `${TODAY}T16:00` }).json
    expect(booked).toMatchObject({ sync: 'pending', needs_push: true, file: 'app/bookings/2026-11/jana.jsonl' })
    expect(mock.fixtures.sync.find(r => r.level === 'hive:example-lab')!.pending).toContain('app/bookings/2026-11/jana.jsonl')
    expect(post('/api/lab/book/cancel', { level: 'hive:example-lab', id: 'b-0000000016' }).json.finding).toBe('not-yours')
    expect(post('/api/lab/competence', { level: 'hive:example-lab', who: 'jana', competence: 'eeg', granted: true }).json.finding).toBe('self')
    expect(get('/api/lab/hive?level=flowie').status).toBe(400)
  })

  it('shows stock, the matrix and the departure radar', () => {
    const hive = get<LabHive>('/api/lab/hive?level=hive:example-lab').json
    expect(hive.consumables[0]).toMatchObject({ id: 'gel', stock: 4, is_low: true })
    const [alex] = hive.departures
    expect(alex).toMatchObject({ handle: 'alex', days: 40, sole: ['Run TMS'], keeps: ['EEG lab, room 2.14'] })
    expect(alex!.tasks.map(t => t.slug)).toContain('cap-sizes')
  })

  it('starts fresh after a reset', () => {
    post('/api/lab/roster', { code: 'sub-30', status: 'withdrawn' })
    mock.reset()
    expect(get<LabOverview>('/api/lab').json.project!.roster.some(r => r.code === 'sub-30')).toBe(false)
  })
})
