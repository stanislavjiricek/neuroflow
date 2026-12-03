// The AI area: the agent's states read as a glyph and a word, the assign form makes the block tasks.py
// checks, streamed lines become the answer, an ask carries the screen's context and nothing more, and
// the mock answers the AI routes as app_area_ai.py does (refusals included).

import { describe, expect, it } from 'vitest'
import type { AgentItem, AgentQueue, Centre, CentreItem, GiveResult, LiveSession, Thread, Triage } from '../../api/ai'
import type { Board } from '../../api/types'
import { MockApi } from '../../mock/server'
import {
  AGENT, DEFAULT_FORM, OUTCOME_WORD, STATE, answerOf, askContext, autoRoute, blockFrom, centreGroups, describeContext, formFrom, queueOrder,
  routeText, spendText, stateWords, stepOfLine, textOfLine, usageText,
} from './ai-model'

const json = <T>(r: { status: number; json: unknown }) => r.json as T
const post = (m: MockApi, path: string, body: unknown) => m.handle('POST', path, JSON.stringify(body))
const mock = () => new MockApi({ today: '2026-11-27', agentDelayMs: 0 })

describe('the agent model', () => {
  it('gives every state a glyph and a word', () => {
    for (const [state, s] of Object.entries(STATE)) {
      expect(s.word, state).toMatch(/\w/)
      expect(s.glyph, state).toBeTruthy()
    }
    expect(AGENT).toBe('agent')
  })

  it('orders the queue by what needs the person first, closed entries out', () => {
    const item = (slug: string, state: AgentItem['state']): AgentItem => ({ slug, title: slug, state, mode: 'background' })
    expect(queueOrder([item('a', 'queued'), item('b', 'review'), item('c', 'accepted'), item('d', 'running'), item('e', 'waiting')]).map(i => i.slug))
      .toEqual(['b', 'e', 'd', 'a'])
  })

  it('makes the block from the form and reads it back', () => {
    const block = blockFrom({ ...DEFAULT_FORM, bash: 'Bash(python scripts/qc/*)', usd: 2.5, data: 'pseudonymised' })
    expect(block).toEqual({
      mode: 'background', tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash(python scripts/qc/*)'],
      limits: [{ metric: 'turns', max: 40, per: 'run' }, { metric: 'minutes', max: 30, per: 'run' }, { metric: 'usd', max: 2.5, per: 'run' }],
      data: 'pseudonymised',
    })
    expect(blockFrom({ ...DEFAULT_FORM, edits: false, turns: 0, minutes: 0 })).toEqual({ mode: 'background', tools: ['Read', 'Glob', 'Grep'], limits: [], data: 'none' })
    expect(formFrom(block)).toEqual({ ...DEFAULT_FORM, bash: 'python scripts/qc/*', usd: 2.5, data: 'pseudonymised' })
    expect(formFrom(undefined)).toEqual(DEFAULT_FORM)
  })

  it('reads stream-json lines: text, tool steps, and the final result winning', () => {
    const rows = [
      { type: 'system', subtype: 'init' },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Reading the board.' }, { type: 'tool_use', name: 'Read', input: { file_path: 'tasks/active/x.md' } }] } },
      { type: 'error', error: 'slow disk' },
    ]
    expect(textOfLine(rows[1]!)).toBe('Reading the board.')
    expect(stepOfLine(rows[1]!)).toBe('Read tasks/active/x.md')
    expect(stepOfLine(rows[2]!)).toBe('error: slow disk')
    expect(answerOf(rows)).toBe('Reading the board.')
    expect(answerOf([...rows, { type: 'result', result: 'All done.' }])).toBe('All done.')
  })

  it('carries the view, its level and the open task, never more', () => {
    const ctx = askContext({ name: 'board', query: new URLSearchParams('level=project&x=1') }, { level: 'project', slug: 'erp-plan', title: 'Draft the ERP script' })
    expect(ctx).toEqual({ view: 'board', level: 'project', task: 'erp-plan', task_level: 'project', task_title: 'Draft the ERP script' })
    expect(describeContext(ctx)).toBe('board · project · task erp-plan')
    // a meeting's file goes along from the meeting and the projector, so a task asked for there is linked to it
    const file = 'level=hive:example-lab&file=2026-11-27-lab-meeting.md'
    expect(askContext({ name: 'meeting', query: new URLSearchParams(file) }, null)).toEqual({ view: 'meeting', level: 'hive:example-lab', meeting: '2026-11-27-lab-meeting.md' })
    expect(askContext({ name: 'projector', query: new URLSearchParams(file) }, null)['meeting']).toBe('2026-11-27-lab-meeting.md')
    expect(askContext({ name: 'wiki', query: new URLSearchParams('file=x.md') }, null)).toEqual({ view: 'wiki' })
  })
})

describe('mock API: the AI area', () => {
  it('keeps threads: a background ask streams a job, a session ask goes through the bridge', () => {
    const m = mock()
    const asked = json<{ job: string; thread: string; stream: string }>(post(m, '/api/claude/ask', { prompt: 'What is overdue?', context: { view: 'project' } }))
    expect(asked.stream).toBe(`/api/jobs/${asked.job}/stream`)
    expect(m.ai.stream(asked.job)!.lines.at(-1)).toMatchObject({ type: 'result' })
    const thread = json<Thread>(m.handle('GET', `/api/ai/thread?id=${asked.thread}`))
    expect(thread.rows.map(r => r.role)).toEqual(['user', 'assistant'])
    const session = json<{ thread: string; request: string }>(post(m, '/api/ai/session', { prompt: 'Why is sub-07 noisy?' }))
    expect(m.ai.requests.at(-1)).toEqual({ id: session.request, command: `/neuroflow:app --ask ${session.thread}` })
    const list = json<{ threads: { id: string; waiting: boolean }[] }>(m.handle('GET', '/api/ai/threads')).threads
    expect(list.find(t => t.id === session.thread)!.waiting).toBe(true)
    expect(m.handle('GET', '/api/ai/thread?id=../x').status).toBe(400)
    expect(m.handle('GET', '/api/ai/threads?screen=1').status).toBe(403)
    expect(post(m, '/api/ai/fix', { kind: 'nope', text: 'x' }).status).toBe(400)
  })

  it('runs an assigned card to review, then accept moves it to done', () => {
    const m = mock()
    const result = json<{ state: string; mode: string }>(post(m, '/api/ai/agent/assign', { slug: 'erp-plan', mode: 'background' }))
    expect(result.mode).toBe('background')
    const queue = json<AgentQueue>(m.handle('GET', '/api/ai/agent'))
    expect(queue.items[0]).toMatchObject({ slug: 'erp-plan', state: 'review', questions: ['Which baseline window: −200 to 0 ms or −100 to 0 ms?'] })
    const card = json<Board>(m.handle('GET', '/api/board?level=project')).cards.find(c => c.slug === 'erp-plan')!
    expect([card.column, card.owner, card.agent?.mode]).toEqual(['review', 'agent', 'background'])
    expect(json<{ patch: string }>(m.handle('GET', '/api/ai/agent/diff?slug=erp-plan')).patch).toContain('+import mne')
    expect(post(m, '/api/ai/agent/assign', { slug: 'erp-plan' }).status).toBe(409)
    expect(json<{ merged_into: string }>(post(m, '/api/ai/agent/accept', { slug: 'erp-plan' })).merged_into).toBe('main')
    expect(json<Board>(m.handle('GET', '/api/board?level=project')).cards.find(c => c.slug === 'erp-plan')!.column).toBe('done')
  })

  it('refuses participant data, a bare Bash and a bad slug; reject gives the card back', () => {
    const m = mock()
    expect(json<{ finding: string }>(post(m, '/api/ai/agent/assign', { slug: 'erp-plan', data: 'participant' })).finding).toBe('ai-processing')
    expect(post(m, '/api/ai/agent/assign', { slug: 'erp-plan', tools: ['Bash'] }).status).toBe(409)
    expect(post(m, '/api/ai/agent/assign', { slug: '../x' }).status).toBe(400)
    post(m, '/api/ai/agent/assign', { slug: 'erp-plan' })
    post(m, '/api/ai/agent/reject', { slug: 'erp-plan' })
    const card = json<Board>(m.handle('GET', '/api/board?level=project')).cards.find(c => c.slug === 'erp-plan')!
    expect([card.column, card.owner, card.agent]).toEqual(['inbox', null, undefined])
  })

  it('sends a session task to Claude Code and makes a new task from a title', () => {
    const m = mock()
    const result = json<{ slug: string; state: string }>(post(m, '/api/ai/agent/assign', { title: 'Plot the topographies', mode: 'session' }))
    expect(result).toMatchObject({ slug: 'plot-the-topographies', state: 'sent' })
    expect(m.ai.requests.at(-1)!.command).toBe('/neuroflow:tasks --agent plot-the-topographies')
  })

  it('suggests triage only for the items it was given', () => {
    const m = mock()
    post(m, '/api/ai/triage', { items: [{ id: 'conflict:hive', kind: 'conflict', title: 'Hive needs you' }, { id: 'job-1', kind: 'job', title: 'A run finished' }] })
    expect(json<Triage>(m.handle('GET', '/api/ai/triage')).suggestions.map(s => [s.id, s.action])).toEqual([['conflict:hive', 'now'], ['job-1', 'done']])
    expect(post(m, '/api/ai/triage', { items: [] }).status).toBe(400)
  })
})

describe('the command centre', () => {
  const item = (slug: string, state: AgentItem['state'], extra: Partial<CentreItem> = {}): CentreItem => ({
    key: `k:${slug}`, slug, title: slug, state, mode: 'background', project: 'p', project_name: 'P', usd: 0, turns: 0, limits: [], log_tail: [], ...extra,
  })

  it('groups what needs the person first: a question or a blocked run before a plain review', () => {
    const groups = centreGroups([
      item('a', 'review', { finished: '2026-11-27T08:00:00Z' }), item('b', 'blocked'), item('c', 'running'), item('d', 'queued', { created: '2' }),
      item('e', 'waiting', { created: '3' }), item('f', 'sent', { created: '1' }), item('g', 'accepted', { updated: '1' }), item('h', 'rejected', { updated: '2' }),
      item('i', 'review', { outcome: 'question', finished: '2026-11-27T09:00:00Z' }),
    ])
    expect(groups.needs.map(i => i.slug)).toEqual(['b', 'i', 'a'])
    expect(groups.running.map(i => i.slug)).toEqual(['c'])
    expect(groups.queue.map(i => i.slug)).toEqual(['e', 'f', 'd'])
    expect(groups.done.map(i => i.slug)).toEqual(['h', 'g'])
  })

  it('says each outcome in words, the usage against the limits and where a task goes', () => {
    expect(stateWords({ state: 'review', outcome: 'question' })).toBe('ready for review · asks you')
    expect(stateWords({ state: 'review', outcome: 'followup', followups: [{ slug: 'x', title: 'X' }, { slug: 'y', title: 'Y' }] })).toBe('ready for review · 2 follow-up tasks')
    expect(stateWords({ state: 'review', outcome: 'review' })).toBe('ready for review')
    expect(stateWords({ state: 'blocked', outcome: 'blocked' })).toBe('blocked')
    for (const word of Object.values(OUTCOME_WORD)) expect(word).toMatch(/\w/)
    expect(usageText({ turns: 3, usd: 0.12, limits: [{ metric: 'turns', max: 40, per: 'run' }, { metric: 'usd', max: 2, per: 'run' }] })).toBe('3 / 40 turns · $0.12 / $2.00')
    expect(usageText({ turns: 1, usd: 0, limits: [] })).toBe('1 turn · $0.00')
    expect(spendText(0.24, 5)).toBe('$0.24 today of $5.00')
    expect(spendText(0, null)).toBe('$0.00 today')
    expect(routeText('session', 'Oddball EEG')).toBe('to your session in Oddball EEG')
    expect(routeText('background')).toBe('in the background')
    expect(routeText('machine', null, 'lab-server')).toBe('on lab-server')
    expect([autoRoute(true), autoRoute(false), autoRoute(undefined)]).toEqual(['session', 'background', 'background'])
    expect(STATE.blocked.glyph).toBe('warn')
    expect(queueOrder([item('q', 'queued'), item('b', 'blocked')]).map(i => i.slug)).toEqual(['b', 'q'])
  })
})

describe('mock API: the command centre', () => {
  it('lists every project on this machine with usage, limits, sessions and the day spent; no folder anywhere', () => {
    const m = mock()
    const centre = json<Centre>(m.handle('GET', '/api/ai/centre'))
    expect(centre.items.filter(i => !i.machine && !i.glia).map(i => [i.slug, i.project, i.state])).toEqual([
      ['score-questionnaires', 'second-study', 'review'], ['epoch-sleep-data', 'second-study', 'blocked'], ['rename-channels', 'second-study', 'accepted'],
    ])
    expect(centre.sessions).toEqual([{ project: 'second-study', root_key: 'b7e2a9c40d11', at: '2026-11-27T09:59:00Z' }])
    expect([centre.spent_today, centre.budget_today, centre.held, centre.parallel]).toEqual([0.68, null, null, 1])
    expect(JSON.stringify(centre)).not.toMatch(/[A-Za-z]:\\|\/home\/|\/Users\//)
    expect(json<AgentQueue>(m.handle('GET', '/api/ai/agent')).items).toEqual([])
    expect(json<AgentQueue>(m.handle('GET', '/api/ai/agent?all=1')).items).toHaveLength(3)
    expect(json<AgentQueue>(m.handle('GET', '/api/ai/agent?project=second-study')).live_session).toBe(true)
    expect(json<{ finding: string }>(m.handle('GET', '/api/ai/agent?project=nope')).finding).toBe('unknown-project')
    expect(json<LiveSession[]>(m.handle('GET', '/api/ai/sessions'))).toHaveLength(1)
    expect(m.handle('GET', '/api/ai/centre?screen=1').status).toBe(403)
  })

  it('gives a task where it fits: the background without a live session, the session with one', () => {
    const m = mock()
    const given = json<GiveResult>(post(m, '/api/ai/give', { slug: 'erp-plan' }))
    expect([given.route, given.slug, given.project, given.item?.state]).toEqual(['background', 'erp-plan', 'oddball-eeg', 'review'])
    m.ai.sessions.push({ project: 'oddball-eeg', root_key: 'a1f0c3e5b2d4', at: '2026-11-27T09:59:30Z' })
    const titled = json<GiveResult>(post(m, '/api/ai/give', { title: 'Check the y axis', object: { kind: 'figure', id: 'fig-1', title: 'Grand average' } }))
    expect([titled.route, titled.item?.state]).toEqual(['session', 'sent'])
    expect(m.ai.requests.at(-1)!.command).toBe(`/neuroflow:tasks --agent ${titled.slug}`)
    expect(post(m, '/api/ai/give', { title: 'x', to: 'machine' }).status).toBe(400)
    expect(post(m, '/api/ai/give', { title: 'x', object: { kind: 'spaceship', id: 'x', title: 'y' } }).status).toBe(400)
    expect(post(m, '/api/ai/give', {}).status).toBe(400)
    expect(post(m, '/api/ai/give', { slug: 'erp-plan', project: 'nope' }).status).toBe(404)
  })

  it('holds the background once the day is spent, and acts on another project by its card id', () => {
    const m = mock()
    expect(json<{ agent_budget_usd_day: number }>(post(m, '/api/ai/agent/settings', { agent_budget_usd_day: 0.5 })).agent_budget_usd_day).toBe(0.5)
    post(m, '/api/ai/give', { slug: 'erp-plan', to: 'background' })
    expect(json<Centre>(m.handle('GET', '/api/ai/centre')).held).toBe('budget')
    expect(json<AgentQueue>(m.handle('GET', '/api/ai/agent')).items[0]!.state).toBe('queued')
    post(m, '/api/ai/agent/settings', { agent_budget_usd_day: null })
    expect(json<AgentQueue>(m.handle('GET', '/api/ai/agent')).items[0]!.state).toBe('review')
    expect(post(m, '/api/ai/agent/settings', { agent_budget_usd_day: -1 }).status).toBe(400)
    expect(post(m, '/api/ai/agent/retry', { slug: 'epoch-sleep-data' }).status).toBe(404)
    expect(json<{ state: string }>(post(m, '/api/ai/agent/retry', { slug: 'epoch-sleep-data', project: 'second-study' })).state).toBe('queued')
    const again = json<Centre>(m.handle('GET', '/api/ai/centre')).items.find(i => i.slug === 'epoch-sleep-data')!
    expect([again.state, again.run, again.outcome]).toEqual(['review', 2, 'review'])
    expect(json<{ state: string }>(post(m, '/api/ai/agent/reject', { slug: 'score-questionnaires', project: 'second-study' })).state).toBe('rejected')
  })
})
