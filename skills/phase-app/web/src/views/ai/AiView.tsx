// The Claude view is the command centre: every task Claude has on this machine and on every reachable other machine
// (from its last probe; an action on one goes there over ssh), and every glia's (from its repository: what it runs,
// its inbox, the results that need the person, a reply to a question or a blocked task), across their projects — what needs
// the person (a review, a question, a blocked run), what runs now (its last steps, turns and cost against its
// limits), the queue and what was done today — with a badge for each project and machine, the day's spending
// against the budget, and the live Claude Code sessions. Below it, every thread: questions answered in the
// background or in Claude Code, "fix this" handoffs and drafted health updates. ?thread= opens one beside the list.

import { useEffect, useState } from 'preact/hooks'
import { aiApi, type CentreItem, type ThreadSummary } from '../../api/ai'
import { Glyph } from '../../design/Glyph'
import { when } from '../../lib/dates'
import { href, navigate, route } from '../../router'
import { api } from '../../store/data'
import { openTask } from '../../store/tasks'
import { branchWords, gliaBadge } from '../glias-model'
import { replyToGlia } from '../glias-store'
import { PageHead, Section } from '../parts'
import { STATE, centreGroups, spendText, stateWords, usageText } from './ai-model'
import { Review } from './AgentPanel'
import { openAsk } from './AiLayer'
import { askOpen, cancelAgent, draftHealth, retryAgent, setBudget, setParallel } from './ai-store'
import { ThreadRows } from './AskPanel'

const KIND_WORD: Record<string, string> = { request: 'request', ask: 'question', board: 'board task', fix: 'fix this', health: 'health draft' }

const domId = (key: string) => `ap-cc-${key.replace(/[^A-Za-z0-9-]/g, '-')}`

/** A glia's row opened: its result (with a reply to a question or a blocked task, and where a review's branch is), or
 *  what it runs, or that the task waits in its inbox. A glia's work is acted on there, never from here. */
function GliaBody({ item }: { item: CentreItem }) {
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const name = item.glia!
  const asks = item.state === 'blocked' || item.outcome === 'question'
  if (item.state === 'running') {
    return <p class="ap-quiet">glia {name} works on it{item.glia_machine ? ` on ${item.glia_machine}` : ''}{item.started ? ` since ${when(item.started)}` : ''}. Its result comes back here.</p>
  }
  if (item.state === 'queued' || item.state === 'waiting') {
    return <p class="ap-quiet">It waits in the inbox of glia {name}{item.state === 'waiting' ? ' until the glia runs again' : ': the glia takes it when it is free'}.</p>
  }
  const send = async () => {
    if (!reply.trim() || busy) return
    setBusy(true)
    const done = await replyToGlia(name, item.slug, reply.trim())
    setBusy(false)
    if (done) setReply('')
  }
  return (
    <div class="ap-agent__review">
      {item.state === 'blocked' && <p class="ap-error"><Glyph name="warn" /> Blocked: {item.reason ?? 'no reason given'}</p>}
      {item.outcome === 'meeting' && item.meeting && <p class="ap-agent__outcome">For the next meeting ({item.meeting.item}): {item.meeting.note}</p>}
      {item.summary && <div class="ap-agent__summary">{item.summary.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}</div>}
      {(item.questions ?? []).length > 0 && (
        <>
          <h4 class="ap-label">{item.outcome === 'question' ? `glia ${name} asks you` : 'Open questions'}</h4>
          <ul class="ap-agent__questions">{item.questions!.map((q, i) => <li key={i}>{q}</li>)}</ul>
        </>
      )}
      {(item.followups ?? []).length > 0 && (
        <>
          <h4 class="ap-label">Follow-up tasks it suggests</h4>
          <ul class="ap-agent__questions">{item.followups!.map((f, i) => <li key={i}>{f.title}</li>)}</ul>
        </>
      )}
      {item.branch || item.project ? <p class="ap-quiet">{branchWords(item)}</p> : null}
      {asks && (
        <form class="ap-gcc__reply" onSubmit={e => { e.preventDefault(); void send() }}>
          <label class="ap-field">
            <span class="ap-label">{item.state === 'blocked' ? `What unblocks it (your reply to glia ${name})` : `Your answer to glia ${name}`}</span>
            <textarea rows={2} value={reply} onInput={e => setReply((e.currentTarget as HTMLTextAreaElement).value)}
              placeholder={item.state === 'blocked' ? 'The raw nights are on the lab server now, under data/raw.' : 'Keep it, but mark it in the report.'}
              onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send() } }} />
          </label>
          <div class="ap-agent__acts">
            <button type="submit" class="ap-btn" disabled={!reply.trim() || busy}>Reply<span class="ap-sr"> to glia {name}</span></button>
          </div>
        </form>
      )}
    </div>
  )
}

function CentreBody({ item, mine }: { item: CentreItem; mine: boolean }) {
  if (item.glia) return <GliaBody item={item} />
  const openIt = mine && (
    <button type="button" class="ap-btn is-quiet is-small" onClick={() => {
      navigate(href('/board', { level: 'project' }))
      openTask.value = { level: 'project', slug: item.slug }
    }}>Open the task</button>
  )
  if (item.state === 'review' || item.state === 'blocked') return <>{<Review item={item} />}{openIt}</>
  if (item.state === 'running') {
    return (
      <div class="ap-agent__progress" aria-live="polite">
        {item.log_tail.length
          ? <ul class="ap-agent__steps">{item.log_tail.map((s, i) => <li key={i} class="ap-mono">{s}</li>)}</ul>
          : <p class="ap-quiet">Claude is starting on its branch.</p>}
        <div class="ap-agent__acts"><button type="button" class="ap-btn is-quiet is-small" onClick={() => void cancelAgent(item)}>Take it back</button>{openIt}</div>
      </div>
    )
  }
  if (['queued', 'sent', 'waiting'].includes(item.state)) {
    return (
      <div class="ap-agent__progress">
        {item.state === 'sent' && <p class="ap-quiet">Waiting in Claude Code: start /neuroflow:tasks --agent {item.slug} there.</p>}
        {item.state === 'queued' && <p class="ap-quiet">{item.machine ? `Waiting for its turn on ${item.machine}.` : 'Waiting for its turn in the background.'}</p>}
        <div class="ap-agent__acts">
          {item.state === 'waiting' && <button type="button" class="ap-btn is-small" onClick={() => void retryAgent(item)}>Retry</button>}
          <button type="button" class="ap-btn is-quiet is-small" onClick={() => void cancelAgent(item)}>Take it back</button>
          {openIt}
        </div>
      </div>
    )
  }
  return (
    <div class="ap-agent__progress">
      {item.summary && <p class="ap-quiet">{item.summary.split(/\n{2,}/)[0]}</p>}
      {openIt}
    </div>
  )
}

function CentreRow({ item, mine }: { item: CentreItem; mine: boolean }) {
  const [open, setOpen] = useState(false)
  const id = domId(item.key)
  const s = STATE[item.state]
  return (
    <li class={`ap-cc__row is-${item.state}`} data-agent={item.slug}>
      <button type="button" class="ap-queue__main" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span class="ap-queue__title">{item.title}</span>
        <span class="ap-queue__meta">
          <span class={`ap-agent__state is-${item.state}`}><Glyph name={s.glyph} /> {stateWords(item)}</span>
          {item.project_name && <span class="ap-cc__badge" title="The project"><Glyph name="card" /> {item.project_name}</span>}
          {item.machine && <span class="ap-cc__badge is-machine" title="The machine it runs on">on {item.machine}</span>}
          {item.glia && <span class="ap-cc__badge is-glia" title="The glia that has it, and its machine"><Glyph name="team" /> {gliaBadge(item)}</span>}
          {!item.glia && <span class="ap-quiet">{item.machine ? 'next to the data there' : item.mode === 'session' ? 'in Claude Code' : 'in the background'}</span>}
          {item.run && item.run > 1 ? <span class="ap-quiet">run {item.run}</span> : null}
          {((item.state === 'running' && !item.glia) || item.turns > 0 || item.usd > 0) &&<span class="ap-quiet ap-mono">{usageText(item)}</span>}
          {(item.finished ?? item.updated) && <span class="ap-quiet">{when((item.finished ?? item.updated)!)}</span>}
        </span>
        {item.state === 'waiting' && item.reason && <span class="ap-error">{item.reason}</span>}
        {item.state === 'blocked' && item.reason && <span class="ap-error">{item.reason}</span>}
      </button>
      {open && <div class="ap-cc__body" id={id}><CentreBody item={item} mine={mine} /></div>}
    </li>
  )
}

function Group({ label, items, empty, mine }: { label: string; items: CentreItem[]; empty: string; mine: (i: CentreItem) => boolean }) {
  return (
    <Section label={label} aside={<span class="ap-num">{items.length}</span>}>
      {items.length
        ? <ul class="ap-queue">{items.map(i => <CentreRow key={i.key} item={i} mine={mine(i)} />)}</ul>
        : <p class="ap-quiet">{empty}</p>}
    </Section>
  )
}

function Budget({ budget }: { budget: number | null }) {
  const [value, setValue] = useState(budget ? String(budget) : '')
  useEffect(() => setValue(budget ? String(budget) : ''), [budget])
  return (
    <form class="ap-inline" onSubmit={e => { e.preventDefault(); void setBudget(Number(value) || null) }}>
      <label class="ap-inline">
        <span class="ap-quiet">Budget a day, USD</span>
        <input class="ap-cc__budget" type="number" min={0} step="0.5" value={value} placeholder="none" onInput={e => setValue((e.currentTarget as HTMLInputElement).value)} />
      </label>
      <button type="submit" class="ap-btn is-quiet is-small">Set</button>
    </form>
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
  const centre = aiApi.centre()
  useEffect(() => {
    if (ctx && !ctx.screen) {
      void threads.load()
      void centre.load()
    }
  }, [ctx?.screen])
  if (ctx?.screen) {
    return <div class="ap-view"><PageHead title="Claude" /><p class="ap-empty">Claude's threads and work are private: they stay hidden on a shared screen.</p></div>
  }
  const selected = route.value.query.get('thread')
  const list = threads.data.value?.threads ?? []
  const data = centre.data.value
  const groups = centreGroups(data?.items ?? [])
  const open = groups.needs.length + groups.running.length + groups.queue.length
  const card = ctx?.project?.card ?? null
  const mine = (i: CentreItem) => !i.machine && !i.glia && !!ctx?.project && (i.project === null ? false : i.project === card)
  const live = (data?.sessions ?? []).map(s => data?.items.find(i => i.project !== null && i.project === s.project)?.project_name
    ?? (s.project !== null && s.project === card ? ctx?.project?.name : null) ?? s.project ?? 'a project not registered here')
  return (
    <div class="ap-view ap-ai">
      <PageHead title="Claude" sub={`${open} ${open === 1 ? 'task' : 'tasks'} with Claude · ${spendText(data?.spent_today ?? 0, data?.budget_today ?? null)} · ${list.length} ${list.length === 1 ? 'thread' : 'threads'}`}>
        <button type="button" class="ap-btn" onClick={() => openAsk()}>Ask Claude <kbd class="ap-kbd" aria-hidden="true">A</kbd></button>
        {ctx?.project && <button type="button" class="ap-btn is-quiet" onClick={() => void draftHealth()}>Draft a health update</button>}
      </PageHead>
      <div class="ap-cc__bar">
        <p class="ap-quiet ap-cc__sessions">
          <Glyph name={live.length ? 'current' : 'none'} /> {live.length ? `Live in Claude Code: ${[...new Set(live)].join(', ')}` : 'No live Claude Code session: a task you give goes to the background'}
        </p>
        <div class="ap-cc__controls">
          <label class="ap-inline">
            <span class="ap-quiet">At a time</span>
            <select value={String(data?.parallel ?? 1)} onChange={e => void setParallel(Number((e.currentTarget as HTMLSelectElement).value))}>
              {[1, 2, 3].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <Budget budget={data?.budget_today ?? null} />
        </div>
      </div>
      {data?.held === 'budget' && <p class="ap-error"><Glyph name="warn" /> Today's budget is spent: nothing new starts in the background until tomorrow, or until you raise it.</p>}
      {centre.error.value && !data && <p class="ap-error">{centre.error.value}</p>}
      <div class="ap-cc">
        <Group label="Needs you" items={groups.needs} mine={mine} empty="Nothing waits for you: no review, no question, nothing blocked." />
        <Group label="Running" items={groups.running} mine={mine} empty="Nothing runs now." />
        <Group label="Queue" items={groups.queue} mine={mine} empty="No task waits. Give one from the board (Shift A or the card's menu), the task drawer, or quick capture with @agent." />
        {groups.done.length > 0 && <Group label="Done today" items={groups.done} mine={mine} empty="" />}
      </div>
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
