// The agent in the task drawer, the board and the AI view: its state (a glyph and a word), the live
// progress of a run, and the review — summary, diff, open questions — with Accept, Ask for changes
// and Reject. A project task that is not Claude's offers "Give it to Claude".

import { useEffect, useState } from 'preact/hooks'
import { aiApi, type AgentItem } from '../../api/ai'
import type { Card } from '../../api/types'
import { Glyph } from '../../design/Glyph'
import { when } from '../../lib/dates'
import { AGENT, OPEN, STATE, answerOf, formFrom, stepOfLine } from './ai-model'
import { accept, askChanges, assignOpen, cancelAgent, jobs, reject, retryAgent, watchJob } from './ai-store'

export function AgentState({ item }: { item: Pick<AgentItem, 'state'> }) {
  const s = STATE[item.state]
  return <span class={`ap-agent__state is-${item.state}`}><Glyph name={s.glyph} /> {s.word}</span>
}

/** On a board card: Claude's state for a task it owns. */
export function AgentChip({ slug }: { slug: string }) {
  const q = aiApi.agent()
  useEffect(() => { void q.load() }, [])
  const item = q.data.value?.items.find(i => i.slug === slug)
  return <span class="ap-card__agent">{item ? <AgentState item={item} /> : <><Glyph name="mark" /> Claude</>}</span>
}

function Progress({ item }: { item: AgentItem }) {
  const job = item.job ?? null
  useEffect(() => {
    if (job && item.state === 'running') watchJob(job, undefined, () => aiApi.agent().invalidate())
  }, [job, item.state])
  const live = job ? jobs.value[job] : undefined
  const steps = (live?.rows ?? []).map(stepOfLine).filter(Boolean).slice(-6)
  const said = live ? answerOf(live.rows) : ''
  return (
    <div class="ap-agent__progress" aria-live="polite">
      {steps.length > 0 && <ul class="ap-agent__steps">{steps.map((s, i) => <li key={i} class="ap-mono">{s}</li>)}</ul>}
      <p class="ap-quiet">{said ? said.slice(-400) : 'Claude is starting on its branch.'}</p>
    </div>
  )
}

function Diff({ slug, project }: { slug: string; project?: string | null }) {
  const q = aiApi.diff(slug, project)
  useEffect(() => { void q.load() }, [slug, project])
  const diff = q.data.value
  if (!diff) return <p class="ap-quiet">{q.error.value ?? 'Reading the diff…'}</p>
  if (!diff.patch) return <p class="ap-quiet">No changes on {diff.branch}.</p>
  return (
    <div class="ap-agent__diff">
      <p class="ap-quiet">{diff.branch} against {diff.base ?? 'where it started'}{diff.truncated ? ' (shortened: see it in full with git diff)' : ''}</p>
      <pre class="ap-agent__patch" tabIndex={0} aria-label={`The diff of ${diff.branch}`}>{diff.patch}</pre>
    </div>
  )
}

/** The review of a run (state review) or of a run that could not go on (state blocked): its outcome, summary,
 *  questions, changed files and diff, with Accept, Ask for changes (Run again for a blocked one), Retry and Reject. */
export function Review({ item }: { item: AgentItem }) {
  const [changes, setChanges] = useState('')
  const [showDiff, setShowDiff] = useState(false)
  const files = item.files ?? []
  const blocked = item.state === 'blocked'
  return (
    <div class="ap-agent__review">
      {blocked && <p class="ap-error"><Glyph name="warn" /> Blocked: {item.reason ?? 'no reason given'}</p>}
      {item.outcome === 'meeting' && item.meeting && <p class="ap-agent__outcome">For the next meeting ({item.meeting.item}): {item.meeting.note}</p>}
      {item.summary && <div class="ap-agent__summary">{item.summary.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}</div>}
      {(item.questions ?? []).length > 0 && (
        <>
          <h4 class="ap-label">{item.outcome === 'question' ? 'Claude asks you' : 'Open questions'}</h4>
          <ul class="ap-agent__questions">{item.questions!.map((q, i) => <li key={i}>{q}</li>)}</ul>
        </>
      )}
      {(item.followups ?? []).length > 0 && (
        <>
          <h4 class="ap-label">Follow-up tasks, drafts in inbox</h4>
          <ul class="ap-agent__questions">{item.followups!.map(f => <li key={f.slug}>{f.title}</li>)}</ul>
        </>
      )}
      <h4 class="ap-label">Changed on {item.branch ?? `agent/${item.slug}`}</h4>
      {files.length
        ? <ul class="ap-agent__files">{files.map(f => <li key={f.path}><span class="ap-mono">{f.path}</span> <span class="ap-quiet">+{f.added ?? '?'} −{f.removed ?? '?'}</span></li>)}</ul>
        : <p class="ap-quiet">No file changed.</p>}
      {item.machine
        ? <p class="ap-quiet">The branch is on {item.machine}: git diff there shows it in full.</p>
        : <button type="button" class="ap-btn is-quiet is-small" aria-expanded={showDiff} onClick={() => setShowDiff(!showDiff)}>{showDiff ? 'Hide the diff' : 'Show the diff'}</button>}
      {showDiff && !item.machine && <Diff slug={item.slug} project={item.project} />}
      <label class="ap-field">
        <span class="ap-label">{blocked ? 'What unblocks it (for Run again)' : 'What to change (for Ask for changes)'}</span>
        <textarea rows={2} value={changes} onInput={e => setChanges((e.currentTarget as HTMLTextAreaElement).value)} placeholder={blocked ? 'The cleaned epochs are in derivatives/epochs/ now.' : 'Baseline −200 to 0 ms, please.'} />
      </label>
      <div class="ap-agent__acts">
        {!blocked && <button type="button" class="ap-btn" onClick={() => void accept(item)}>{item.machine ? `Accept and merge on ${item.machine}` : 'Accept and merge'}</button>}
        <button type="button" class={`ap-btn${blocked ? '' : ' is-quiet'}`} disabled={!changes.trim()} onClick={() => void askChanges(item, changes.trim()).then(ok => ok && setChanges(''))}>{blocked ? 'Run again' : 'Ask for changes'}</button>
        {blocked && <button type="button" class="ap-btn is-quiet" onClick={() => void retryAgent(item)}>Retry as it is</button>}
        <button type="button" class="ap-btn is-quiet" onClick={() => void reject(item)}>Reject</button>
      </div>
    </div>
  )
}

/** The agent's part of a task: everything about Claude's work on it. */
export function AgentPanel({ level, card }: { level: string; card: Card }) {
  const q = aiApi.agent()
  useEffect(() => { if (level === 'project') void q.load() }, [level])
  if (level !== 'project' || card.pointer) return null
  const item = q.data.value?.items.find(i => i.slug === card.slug)
  if (card.owner !== AGENT) {
    return (
      <section class="ap-agent" aria-labelledby="ap-agent-head">
        <h3 class="ap-label" id="ap-agent-head">Claude</h3>
        <p class="ap-quiet">Claude can work on this task on its own branch, and you review it before anything is merged.</p>
        <button type="button" class="ap-btn is-quiet is-small" onClick={() => (assignOpen.value = { slug: card.slug })}>Give it to Claude <kbd class="ap-kbd" aria-hidden="true">Shift A</kbd></button>
      </section>
    )
  }
  const open = item && OPEN.includes(item.state) ? item : undefined
  return (
    <section class="ap-agent" aria-labelledby="ap-agent-head">
      <h3 class="ap-label" id="ap-agent-head">Claude{card.agent ? ` · ${card.agent.mode === 'session' ? 'in Claude Code' : 'in the background'}` : ''}</h3>
      {!open && (
        <>
          <p class="ap-quiet">Assigned to Claude, not in this machine's queue{item ? ` (last: ${STATE[item.state].word})` : ''}.</p>
          <button type="button" class="ap-btn is-quiet is-small" onClick={() => (assignOpen.value = { slug: card.slug, form: formFrom(card.agent) })}>Start it here</button>
        </>
      )}
      {open && (
        <>
          <p><AgentState item={open} />{open.run && open.run > 1 ? <span class="ap-quiet"> · run {open.run}</span> : null}{open.updated ? <span class="ap-quiet"> · {when(open.updated)}</span> : null}</p>
          {open.state === 'sent' && <p class="ap-quiet">Waiting in Claude Code: start /neuroflow:tasks --agent {open.slug} there.</p>}
          {open.state === 'waiting' && <p class="ap-error">{open.reason ?? 'It waits.'}</p>}
          {open.state === 'running' && <Progress item={open} />}
          {(open.state === 'review' || open.state === 'blocked') && <Review item={open} />}
          {open.state !== 'review' && open.state !== 'blocked' && (
            <div class="ap-agent__acts">
              {open.state === 'waiting' && <button type="button" class="ap-btn is-small" onClick={() => void retryAgent(open)}>Retry</button>}
              <button type="button" class="ap-btn is-quiet is-small" onClick={() => void cancelAgent(open)}>Take it back</button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
