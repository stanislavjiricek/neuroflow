// The glias: a heartbeat is a glyph and words, what a glia does reads as one line, a send carries the contract's
// fields, and the mock's routes keep the server's rules (app_area_glias.py): reads only, a send or a reply is one
// inbox task, bad names and ids refused, an unknown glia 404, the shared screen 403, glia rows in the command centre.

import { describe, expect, it } from 'vitest'
import type { Centre } from '../api/ai'
import type { Glia, Glias, GliaSent } from '../api/glias'
import { settingsOf } from '../api/normalize'
import { MockApi } from '../mock/server'
import { ago, beatWords, branchWords, gliaBadge, inboxWords, needsWords, nowWords, sendBody, sentWords } from './glias-model'

const api = () => new MockApi({ today: '2026-11-27', agentDelayMs: 0 })
const json = <T>(r: { status: number; json: unknown }) => r.json as T
const post = (m: MockApi, path: string, body: unknown) => m.handle('POST', path, JSON.stringify(body))
const NOW = new Date('2026-11-27T10:00:00Z')

describe('glias: the words', () => {
  it('a heartbeat is alive, or last seen some time ago, or not there yet', () => {
    expect(beatWords({ alive: true, last_seen: '2026-11-27T09:59:30Z', cloned: true }, NOW)).toEqual({ glyph: 'current', word: 'alive', alive: true })
    expect(beatWords({ alive: false, last_seen: '2026-11-27T07:55:00Z', cloned: true }, NOW).word).toBe('last seen 2 h ago')
    expect(beatWords({ alive: false, last_seen: null, cloned: true }, NOW).word).toBe('no heartbeat yet')
    expect(beatWords({ alive: false, last_seen: null, cloned: false }, NOW).word).toBe('not fetched yet')
    expect(beatWords({ alive: false, last_seen: '2026-11-27T07:55:00Z', cloned: true }, NOW).glyph).toBe('warn')
    expect(ago('2026-11-27T09:59:40Z', NOW)).toBe('just now')
    expect(ago('2026-11-27T09:46:00Z', NOW)).toBe('14 min ago')
    expect(ago('2026-11-24T09:00:00Z', NOW)).toBe('3 days ago')
    expect(ago('2026-11-26T09:00:00Z', NOW)).toBe('1 day ago')
  })

  it('what a glia does now, its inbox and what needs you read as one line each', () => {
    expect(nowWords({ alive: true, state: 'working', task: { id: 'x', title: 'Check the montage', started: null } })).toBe('Working on “Check the montage”')
    expect(nowWords({ alive: true, state: 'idle', task: null })).toBe('Idle')
    expect(nowWords({ alive: false, state: 'idle', task: null })).toBe('Was idle when last seen')
    expect(nowWords({ alive: false, state: null, task: null })).toContain('/neuroflow:glia --deploy')
    expect(inboxWords(0)).toBe('inbox empty')
    expect(inboxWords(1)).toBe('1 task in its inbox')
    expect(inboxWords(3)).toBe('3 tasks in its inbox')
    expect(needsWords(1)).toBe('1 result needs you')
    expect(needsWords(2)).toBe('2 results need you')
    expect(gliaBadge({ glia: 'glia-nightly', glia_machine: 'lab-server' })).toBe('glia glia-nightly on lab-server')
    expect(gliaBadge({ glia: 'glia-lit', glia_machine: null })).toBe('glia glia-lit')
    expect(branchWords({ branch: 'glia/20261127-080000-x', project_name: 'Oddball EEG', project: 'oddball-eeg', glia_machine: 'lab-server', slug: '20261127-080000-x' }))
      .toBe('The branch glia/20261127-080000-x is in Oddball EEG on lab-server: review and merge it there.')
    expect(sentWords('glia-lit', { pushed: true })).toBe('sent to glia glia-lit: it is in its inbox')
    expect(sentWords('glia-lit', { pushed: false, why: 'the app is offline' })).toContain('the app is offline')
  })

  it('a send carries a one-line title, the details, the project and the object', () => {
    expect(sendBody('  ', 'x')).toBeNull()
    expect(sendBody('Check  the\nmontage', '')).toEqual({ title: 'Check the montage' })
    expect(sendBody('Check it', ' Fz looks flat ', { kind: 'figure', id: 'fig-1', title: 'ERP at Fz', project: 'oddball-eeg' })).toEqual({
      title: 'Check it', body: 'Fz looks flat', project: 'oddball-eeg', object: { kind: 'figure', id: 'fig-1', title: 'ERP at Fz', project: 'oddball-eeg' },
    })
    expect(sendBody('x'.repeat(250), '', undefined, 'p')!.title).toHaveLength(200)
  })
})

describe('mock API: the glias', () => {
  it('lists one glia alive and working and one last seen hours ago, each with a result of every outcome', () => {
    const m = api()
    const data = json<Glias>(m.handle('GET', '/api/glias'))
    expect(data.glias.map(g => [g.name, g.alive, g.machine, g.state])).toEqual([['glia-nightly', true, 'lab-server', 'working'], ['glia-lit', false, 'hpc', 'idle']])
    for (const g of data.glias) expect(new Set(g.done.map(d => d.outcome))).toEqual(new Set(['review', 'meeting', 'followup', 'blocked', 'question']))
    const [nightly, lit] = data.glias as [Glia, Glia]
    expect([nightly.inbox, nightly.needs_you]).toEqual([2, 5])
    expect([lit.inbox, lit.needs_you]).toEqual([1, 2])
    expect(nightly.task?.title).toBe('Check the montage of last night’s recordings')
    expect(JSON.stringify(data)).not.toMatch(/[A-Za-z]:\\|\/home\/|\/Users\//)
    expect(m.handle('GET', '/api/glias?screen=1').status).toBe(403)
  })

  it('a send is one inbox task; bad input, unknown glias and the shared screen are refused', () => {
    const m = api()
    const sent = post(m, '/api/glias/glia-lit/send', { title: 'Read the new spindle preprints', body: 'Only bioRxiv.', project: 'oddball-eeg' })
    expect(sent.status).toBe(200)
    const out = json<GliaSent>(sent)
    expect(out).toMatchObject({ name: 'glia-lit', pushed: true, task: { title: 'Read the new spindle preprints', project: 'oddball-eeg', reply_to: null } })
    expect(out.id).toMatch(/^20261127-\d{6}-read-the-new-spindle-preprints$/)
    expect(json<Glias>(m.handle('GET', '/api/glias')).glias[1]!.inbox).toBe(2)
    expect(post(m, '/api/glias/Bad_Name/send', { title: 'x' }).status).toBe(400)
    expect(post(m, '/api/glias/glia-unknown/send', { title: 'x' }).status).toBe(404)
    expect(post(m, '/api/glias/glia-lit/send', { title: '' }).status).toBe(400)
    expect(post(m, '/api/glias/glia-lit/send', { title: 'two\nlines' }).status).toBe(400)
    expect(post(m, '/api/glias/glia-lit/send', { title: 'x', project: '../p' }).status).toBe(400)
    expect(post(m, '/api/glias/glia-lit/send', { title: 'x', reply_to: 'nope' }).status).toBe(400)
    expect(post(m, '/api/glias/glia-lit/send', { title: 'x', object: { kind: 'folder', id: 'a', title: 'b' } }).status).toBe(400)
    expect(post(m, '/api/glias/glia-lit/send?screen=1', { title: 'x' }).status).toBe(403)
  })

  it('a reply answers the question: it carries reply_to and the result no longer needs you', () => {
    const m = api()
    const question = json<Glias>(m.handle('GET', '/api/glias')).glias[0]!.done.find(d => d.outcome === 'question')!
    expect(question.needs_you).toBe(true)
    const replied = post(m, '/api/glias/glia-nightly/reply', { id: question.id, text: 'Keep sub-11, but mark it.' })
    expect(replied.status).toBe(200)
    expect(json<GliaSent>(replied).task).toMatchObject({ title: 'Re: Score the questionnaires', reply_to: question.id, project: 'oddball-eeg' })
    const after = json<Glias>(m.handle('GET', '/api/glias')).glias[0]!
    expect(after.needs_you).toBe(4)
    expect(after.done.find(d => d.id === question.id)).toMatchObject({ replied: true, needs_you: false })
    expect(post(m, '/api/glias/glia-nightly/reply', { id: '20261127-000000-no-such', text: 'x' }).status).toBe(404)
    expect(post(m, '/api/glias/glia-nightly/reply', { id: '../x', text: 'x' }).status).toBe(400)
    expect(post(m, '/api/glias/glia-nightly/reply', { id: question.id, text: ' ' }).status).toBe(400)
  })

  it('the command centre shows the running task, the inboxes and what needs you, each with its glia', () => {
    const m = api()
    const rows = json<Centre>(m.handle('GET', '/api/ai/centre')).items.filter(i => i.glia)
    const of = (glia: string, state: string) => rows.filter(i => i.glia === glia && i.state === state).map(i => i.title)
    expect(of('glia-nightly', 'running')).toEqual(['Check the montage of last night’s recordings'])
    expect(of('glia-nightly', 'queued')).toEqual(['Recount the trials per condition'])
    expect(of('glia-lit', 'waiting')).toEqual(['Read the new preprints on spindles'])
    expect(rows.filter(i => i.glia === 'glia-nightly' && ['review', 'blocked'].includes(i.state))).toHaveLength(5)
    expect(rows.filter(i => i.glia === 'glia-lit' && ['review', 'blocked'].includes(i.state)).map(i => i.outcome)).toEqual(['question', 'blocked'])
    expect(rows.every(i => i.key.startsWith(`glia/${i.glia}/`) && !i.machine)).toBe(true)
    expect(rows.find(i => i.state === 'waiting')!.reason).toContain('glia glia-lit is not running')
  })

  it('settings show the glias, read only', () => {
    const m = api()
    const s = settingsOf(m.handle('GET', '/api/settings').json)
    expect(s.glias).toEqual([{ name: 'glia-nightly', repo: 'ana/glia-nightly' }, { name: 'glia-lit', repo: 'ana/glia-lit' }])
    expect(s.userKeys?.['glias']).toBe('read-only')
    expect(post(m, '/api/settings', { user: { glias: ['x'] } }).status).toBe(400)
  })
})
