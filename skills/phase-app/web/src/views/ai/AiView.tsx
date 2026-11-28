// The AI view: Claude's work on this project's tasks (the queue, what waits for review), and every
// thread — questions answered in the background or in Claude Code, "fix this" handoffs and drafted
// health updates. ?thread= opens one beside the list.

import { useEffect } from 'preact/hooks'
import { aiApi, type AgentItem, type ThreadSummary } from '../../api/ai'
import { Glyph } from '../../design/Glyph'
import { when } from '../../lib/dates'
import { href, navigate, route } from '../../router'
import { api } from '../../store/data'
import { openTask } from '../../store/tasks'
import { PageHead, Section } from '../parts'
import { queueOrder } from './ai-model'
import { AgentState } from './AgentPanel'
import { openAsk } from './AiLayer'
import { askOpen, draftHealth, setParallel } from './ai-store'
import { ThreadRows } from './AskPanel'

const KIND_WORD: Record<string, string> = { ask: 'question', fix: 'fix this', health: 'health draft' }

function QueueRow({ item }: { item: AgentItem }) {
  return (
    <li class="ap-queue__row">
      <button type="button" class="ap-queue__main" onClick={() => {
        navigate(href('/board', { level: 'project' }))
        openTask.value = { level: 'project', slug: item.slug }
      }}>
        <span class="ap-queue__title">{item.title}</span>
        <span class="ap-queue__meta">
          <AgentState item={item} />
          <span class="ap-quiet">{item.mode === 'session' ? 'in Claude Code' : 'in the background'}</span>
          {item.run && item.run > 1 ? <span class="ap-quiet">run {item.run}</span> : null}
          {item.updated && <span class="ap-quiet">{when(item.updated)}</span>}
        </span>
        {item.state === 'waiting' && item.reason && <span class="ap-error">{item.reason}</span>}
        {item.state === 'review' && (item.questions?.length ?? 0) > 0 && <span class="ap-quiet">{item.questions!.length} open {item.questions!.length === 1 ? 'question' : 'questions'}</span>}
      </button>
    </li>
  )
}

function ThreadLink({ t, current }: { t: ThreadSummary; current: boolean }) {
  return (
    <li>
      <a
        href={href('/ai', { thread: t.id })}
        class={`ap-threadlink${current ? ' is-current' : ''}`}
        aria-current={current ? 'true' : undefined}
        onClick={e => { if (e.button === 0 && !e.ctrlKey && !e.metaKey) { e.preventDefault(); navigate(href('/ai', { thread: t.id }), { replace: true }) } }}
      >
        <span class="ap-threadlink__title">{t.title}</span>
        <span class="ap-quiet">
          {KIND_WORD[t.kind] ?? t.kind} · {t.via === 'session' ? 'Claude Code' : 'background'}
          {t.waiting ? <> · <Glyph name="next" /> waiting</> : null} · {when(t.updated || t.at)}
        </span>
      </a>
    </li>
  )
}

export function AiView(_: { peek?: boolean }) {
  const ctx = api.context().data.value
  const threads = aiApi.threads()
  const agent = aiApi.agent()
  useEffect(() => {
    if (ctx && !ctx.screen) {
      void threads.load()
      void agent.load()
    }
  }, [ctx?.screen])
  if (ctx?.screen) {
    return <div class="ap-view"><PageHead title="Claude" /><p class="ap-empty">Claude's threads and work are private: they stay hidden on a shared screen.</p></div>
  }
  const selected = route.value.query.get('thread')
  const list = threads.data.value?.threads ?? []
  const queue = agent.data.value
  const items = queueOrder(queue?.items ?? [])
  return (
    <div class="ap-view ap-ai">
      <PageHead title="Claude" sub={queue?.project ? `${items.length} ${items.length === 1 ? 'task' : 'tasks'} with Claude · ${list.length} ${list.length === 1 ? 'thread' : 'threads'}` : `${list.length} ${list.length === 1 ? 'thread' : 'threads'}`}>
        <button type="button" class="ap-btn" onClick={() => openAsk()}>Ask Claude <kbd class="ap-kbd" aria-hidden="true">A</kbd></button>
        {queue?.project && <button type="button" class="ap-btn is-quiet" onClick={() => void draftHealth()}>Draft a health update</button>}
      </PageHead>
      {queue?.project && (
        <Section label="Tasks with Claude" aside={
          <label class="ap-inline">
            <span class="ap-quiet">At a time</span>
            <select value={String(queue.parallel)} onChange={e => void setParallel(Number((e.currentTarget as HTMLSelectElement).value))}>
              {[1, 2, 3].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        }>
          {items.length
            ? <ul class="ap-queue">{items.map(i => <QueueRow key={i.slug} item={i} />)}</ul>
            : <p class="ap-quiet">No task is with Claude. Give one from the board (Shift A on a card), the task drawer, or quick capture with @agent.</p>}
        </Section>
      )}
      <div class="ap-ai__threads">
        <Section label="Threads" aside={<span class="ap-num">{list.length}</span>}>
          {threads.data.value === undefined && !threads.error.value
            ? <p class="ap-quiet">Reading the threads…</p>
            : list.length
              ? <ul class="ap-threadlist">{list.map(t => <ThreadLink key={t.id} t={t} current={t.id === selected} />)}</ul>
              : <p class="ap-quiet">No thread yet. Ask Claude about any view with A.</p>}
        </Section>
        {selected && (
          <Section label="Thread">
            <ThreadRows id={selected} />
            <button type="button" class="ap-btn is-quiet is-small" onClick={() => (askOpen.value = { thread: selected, context: { view: 'ai' } })}>Ask a follow-up</button>
          </Section>
        )}
      </div>
    </div>
  )
}

