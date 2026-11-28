// The AI area: the agent's states read as a glyph and a word, the assign form makes the block tasks.py
// checks, streamed lines become the answer, an ask carries the screen's context and nothing more, and
// the mock answers the AI routes as app_area_ai.py does (refusals included).

import { describe, expect, it } from 'vitest'
import type { AgentItem, AgentQueue, Thread, Triage } from '../../api/ai'
import type { Board } from '../../api/types'
import { MockApi } from '../../mock/server'
import {
  AGENT, DEFAULT_FORM, STATE, answerOf, askContext, blockFrom, describeContext, formFrom, queueOrder, stepOfLine, textOfLine,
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
