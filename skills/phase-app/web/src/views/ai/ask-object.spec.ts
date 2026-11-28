// Claude on any object: the `data-ask` shape and its checks (the same as app_area_ai.py → ask_object),
// reading it from the element in focus or under the pointer, the button's place, the body "Give a task"
// sends, the words for where it went, and the mock's POST /api/ai/give routing as the contract says.

import { describe, expect, it } from 'vitest'
import type { AgentQueue, GiveResult } from '../../api/ai'
import type { Board } from '../../api/types'
import { MockApi } from '../../mock/server'
import { giveBody, giveWords } from './ai-model'
import { placeAt } from './AskHere'
import {
  ASK_KINDS, KIND_WORD, askAttr, boardObject, askObjectProblem, chipText, givesSlug, objectText, readAsk, type AskObject,
} from './ask-object'

const json = <T>(r: { status: number; json: unknown }) => r.json as T
const post = (m: MockApi, path: string, body: unknown) => m.handle('POST', path, JSON.stringify(body))
const mock = () => new MockApi({ today: '2026-11-27', agentDelayMs: 0 })

describe('the object a question is about', () => {
  it('knows the contract\'s kinds, each with a word', () => {
    expect([...ASK_KINDS]).toEqual(['task', 'stop', 'page', 'figure', 'run', 'decision', 'person', 'item', 'finding'])
    for (const kind of ASK_KINDS) expect(KIND_WORD[kind]).toMatch(/\w/)
  })

  it('passes what the server passes', () => {
    for (const obj of [
      { kind: 'task', id: 'plot-erps', title: 'Plot the ERPs', level: 'project' },
      { kind: 'page', id: 'methods/ica.md', title: 'ICA and/or PCA', level: 'hive:example-lab' },
      { kind: 'person', id: 'sub-07', title: 'sub-07', project: 'oddball' },
      { kind: 'item', id: 'assign:project:plot-erps', title: 'See https://example.org/x' },
      { kind: 'run', id: 'r-1', title: 'Nightly QC', level: 'repo:example.org/lab/tools' },
    ]) expect(askObjectProblem(obj), JSON.stringify(obj)).toBeNull()
  })

  it('refuses what the server refuses: unknown kinds, long strings, more than one line, paths', () => {
    const good = { kind: 'task', id: 'a', title: 't' }
    for (const change of [
      { kind: 'rule' }, { kind: null }, { id: '' }, { id: 'x'.repeat(201) }, { id: '/etc/passwd' }, { id: 'C:/Users/me' },
      { id: 'a/../b' }, { id: 'a\\b' }, { id: '..:x' }, { id: 7 }, { title: '' }, { title: 'x'.repeat(301) },
      { title: 'two\nlines' }, { title: 'see /Users/me/notes' }, { title: 'C:\\Users\\me' }, { title: '~/notes' },
      { title: '\\\\server\\share' }, { level: 'hive:../x' }, { level: '/abs' }, { level: 'team' }, { project: '../x' },
      { project: '..' }, { project: 'a/b' }, { project: 'x'.repeat(101) },
    ]) expect(askObjectProblem({ ...good, ...change }), JSON.stringify(change)).not.toBeNull()
    for (const bad of [null, 'task a', ['task']]) expect(askObjectProblem(bad)).not.toBeNull()
  })

  it('makes the attribute: one line, a path in the title shown as "…", cut to fit; nothing for a path id', () => {
    expect(JSON.parse(askAttr({ kind: 'task', id: 'plot-erps', title: '  Plot\n the ERPs ', level: 'project', project: null })!))
      .toEqual({ kind: 'task', id: 'plot-erps', title: 'Plot the ERPs', level: 'project' })
    expect(JSON.parse(askAttr({ kind: 'decision', id: 'data@2026-11-20', title: 'Moved the raw files to /data/raw/eeg today' })!).title)
      .toBe('Moved the raw files to … today')
    expect(JSON.parse(askAttr({ kind: 'item', id: 'n-1', title: 'x'.repeat(400) })!).title).toHaveLength(300)
    expect(askAttr({ kind: 'figure', id: '/home/me/fig.png', title: 'fig.png' })).toBeUndefined()
  })

  it('reads the object from the element in focus, its own or an ancestor\'s; a bad one is none', () => {
    document.body.innerHTML = `
      <div data-ask='${askAttr({ kind: 'item', id: 'mention-1', title: 'Look at this' })}'><button id="inner">Open</button></div>
      <svg><circle id="dot" data-ask='${askAttr({ kind: 'page', id: 'methods/ica.md', title: 'ICA', level: 'project' })}'></circle></svg>
      <div data-ask='{"kind":"rule","id":"x","title":"x"}'><button id="bad">x</button></div>
      <div data-ask='not json'><button id="broken">x</button></div>
      <button id="none">x</button>`
    expect(readAsk(document.getElementById('inner'))?.obj).toEqual({ kind: 'item', id: 'mention-1', title: 'Look at this' })
    expect(readAsk(document.getElementById('inner'))?.el.tagName).toBe('DIV')
    expect(readAsk(document.getElementById('dot'))?.obj).toEqual({ kind: 'page', id: 'methods/ica.md', title: 'ICA', level: 'project' })
    expect(readAsk(document.getElementById('bad'))).toBeNull()
    expect(readAsk(document.getElementById('broken'))).toBeNull()
    expect(readAsk(document.getElementById('none'))).toBeNull()
    expect(readAsk(null)).toBeNull()
  })

  it('says what the object is on the chip and in a task\'s note', () => {
    const fig: AskObject = { kind: 'figure', id: 'derivatives/figures/erp.png', title: 'erp.png', level: 'project' }
    expect(chipText(fig)).toBe('figure · erp.png')
    expect(objectText(fig)).toBe('About the figure “erp.png” (figure derivatives/figures/erp.png, level project), asked from the neuroflow app.')
  })
})

describe('the button and Give a task', () => {
  it('sits on the object\'s top edge at its right end, inside the window, and not for an object off screen', () => {
    const view = { w: 1000, h: 800 }
    expect(placeAt({ top: 100, right: 600, bottom: 140 }, { w: 80, h: 24 }, view)).toEqual({ top: 88, left: 512 })
    expect(placeAt({ top: 0, right: 1000, bottom: 40 }, { w: 80, h: 24 }, view)).toEqual({ top: 4, left: 912 })
    expect(placeAt({ top: 100, right: 40, bottom: 140 }, { w: 80, h: 24 }, view)).toEqual({ top: 88, left: 4 })
    expect(placeAt({ top: -200, right: 600, bottom: -10 }, { w: 80, h: 24 }, view)).toBeNull()
    expect(placeAt({ top: 900, right: 600, bottom: 940 }, { w: 80, h: 24 }, view)).toBeNull()
  })

  it('gives a project task as itself, and anything else as a new task with the object as its note', () => {
    const task: AskObject = { kind: 'task', id: 'plot-erps', title: 'Plot the ERPs', level: 'project', project: 'oddball-eeg' }
    expect(givesSlug(task)).toBe(true)
    expect(giveBody('', task, { view: 'board' })).toEqual({ project: 'oddball-eeg', slug: 'plot-erps', to: 'auto' })
    const flowie: AskObject = { kind: 'task', id: 'teaching-slides', title: 'Slides', level: 'flowie' }
    expect(givesSlug(flowie)).toBe(false)
    expect(boardObject(flowie)).toBe(true)
    expect(boardObject({ ...flowie, level: 'hive:example-lab' })).toBe(true)
    expect(boardObject(task)).toBe(false)
    // a flowie or hive task: the words are the request, changed on its own board (no project, no note)
    expect(giveBody(' Move it  to the archive ', flowie, {})).toEqual({ title: 'Move it to the archive', object: flowie, to: 'auto' })
    const stop: AskObject = { kind: 'stop', id: 'u12', title: 'Pilot update', level: 'hive:example-lab' }
    expect(giveBody('  ', stop, {})).toBeNull()
    expect(giveBody(' Summarise  this\nupdate ', stop, {})).toEqual({
      title: 'Summarise this update', notes: objectText(stop), object: stop, to: 'auto',
    })
    expect(giveBody('Tidy the board', undefined, { view: 'board', level: 'project' })).toEqual({
      title: 'Tidy the board', notes: 'Given from the board · project view of the neuroflow app.', to: 'auto',
    })
  })

  it('says where the task went', () => {
    const r = (route: GiveResult['route'], machine?: string): GiveResult => ({ route, slug: 's', project: 'oddball-eeg',
      item: machine ? { slug: 's', title: 'T', state: 'queued', mode: 'background', machine } as GiveResult['item'] : null })
    expect(giveWords(r('session'), 'oddball-eeg')).toBe('to your Claude Code session in oddball-eeg')
    expect(giveWords(r('background'), 'oddball-eeg')).toBe('queued in the background')
    expect(giveWords(r('machine', 'lab-workstation'), 'oddball-eeg')).toBe('sent to lab-workstation')
    expect(giveWords({ ...r('board'), level: 'flowie' }, '')).toBe('changing it on your flowie')
    expect(giveWords({ ...r('board'), level: 'hive:example-lab' }, '')).toBe('changing it on its hive board')
  })
})

describe('the mock\'s POST /api/ai/give, as the contract says', () => {
  it('queues a project task in the background when no session is live', () => {
    const m = mock()
    const answer = post(m, '/api/ai/give', { slug: 'erp-plan', to: 'auto' })
    expect(answer.status).toBe(200)
    expect(json<GiveResult>(answer)).toMatchObject({ route: 'background', slug: 'erp-plan', project: 'oddball-eeg', item: { slug: 'erp-plan', mode: 'background' } })
    expect(json<AgentQueue>(m.handle('GET', '/api/ai/agent')).items.find(i => i.slug === 'erp-plan')?.state).toBe('review')
  })

  it('goes to the live session of the project when the mock says one is live, through the bridge', () => {
    const m = mock()
    m.ai.liveSessions.add('oddball-eeg')
    const answer = json<GiveResult>(post(m, '/api/ai/give', { project: 'oddball-eeg', slug: 'erp-plan', to: 'auto' }))
    expect(answer).toMatchObject({ route: 'session', slug: 'erp-plan', project: 'oddball-eeg', item: { state: 'sent' } })
    expect(m.ai.requests.at(-1)?.command).toBe('/neuroflow:tasks --agent erp-plan')
    expect(json<GiveResult>(post(m, '/api/ai/give', { title: 'Check it', to: 'background' })).route).toBe('background')
  })

  it('makes a new project task from a title, the object as its note', () => {
    const m = mock()
    const object = { kind: 'figure', id: 'derivatives/figures/erp.png', title: 'erp.png', level: 'project' }
    const answer = json<GiveResult>(post(m, '/api/ai/give', { title: 'Check the baseline of this figure', notes: 'About the figure “erp.png”.', object, to: 'auto' }))
    expect(answer.route).toBe('background')
    const card = json<Board>(m.handle('GET', '/api/board?level=project')).cards.find(c => c.slug === answer.slug)
    expect(card?.title).toBe('Check the baseline of this figure')
    expect(card?.owner).toBe('agent')
    expect(m.fixtures.notes[answer.slug]).toContain('erp.png')
  })

  it('refuses what the server refuses', () => {
    const m = mock()
    expect(post(m, '/api/ai/give', { slug: 'erp-plan', to: 'somewhere' }).status).toBe(400)
    expect(post(m, '/api/ai/give', { slug: 'erp-plan', project: '../x' }).status).toBe(400)
    expect(post(m, '/api/ai/give', { slug: 'erp-plan', project: 'not-here' }).status).toBe(404)
    expect(post(m, '/api/ai/give', { title: '' }).status).toBe(400)
    expect(post(m, '/api/ai/give', { title: 'x', object: { kind: 'rule', id: 'x', title: 'x' } }).status).toBe(400)
    expect(post(m, '/api/ai/give', { slug: 'erp-plan', to: 'session' }).status).toBe(409)
    expect(post(m, '/api/ai/give', { slug: 'no-such-task' }).status).toBe(409)
    expect(m.handle('POST', '/api/ai/give?screen=1', JSON.stringify({ slug: 'erp-plan' })).status).toBe(403)
  })

  it('checks context.object on an ask, in the background and for the session', () => {
    const m = mock()
    const object = { kind: 'decision', id: 'data@2026-11-20', title: 'Keep 20 ICA components', level: 'project' }
    expect(post(m, '/api/claude/ask', { prompt: 'Why?', context: { view: 'decisions', object } }).status).toBe(200)
    expect(post(m, '/api/ai/session', { prompt: 'Why?', context: { object } }).status).toBe(200)
    expect(post(m, '/api/claude/ask', { prompt: 'Why?', context: { object: { ...object, id: '/etc/passwd' } } }).status).toBe(400)
    expect(post(m, '/api/ai/session', { prompt: 'Why?', context: { object: { ...object, kind: 'rule' } } }).status).toBe(400)
  })
})
