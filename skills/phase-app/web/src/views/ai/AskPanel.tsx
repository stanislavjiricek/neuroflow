// The ask panel: a question about what is on the screen, answered by a background run (streamed in
// here) or by the live Claude Code session (the request waits there for the person). The thread is
// kept in the flowie; the AI view lists every thread.

import { useEffect, useRef, useState } from 'preact/hooks'
import { aiApi, type ThreadRow } from '../../api/ai'
import { Glyph } from '../../design/Glyph'
import { when } from '../../lib/dates'
import { Dialog } from '../../shell/Dialog'
import { Kbd } from '../../shell/Link'
import { answerOf, describeContext } from './ai-model'
import { askBackground, askOpen, askSession, jobs, watchJob } from './ai-store'

function Row({ row }: { row: ThreadRow }) {
  const live = row.job ? jobs.value[row.job] : undefined
  const text = row.role === 'assistant' && !row.text && live ? answerOf(live.rows) : row.text
  return (
    <li class={`ap-thread__row is-${row.role}`}>
      <span class="ap-label">{row.role === 'user' ? 'You' : 'Claude'}{row.via === 'session' ? ' · in Claude Code' : ''}{row.at ? ` · ${when(row.at)}` : ''}</span>
      <p class="ap-thread__text">{text || (row.role === 'assistant' ? 'No answer text.' : '')}</p>
    </li>
  )
}

/** The rows of a thread, with a live answer under the last question while its job streams. */
export function ThreadRows({ id, pending }: { id: string; pending?: string | null }) {
  const q = aiApi.thread(id)
  useEffect(() => { void q.load() }, [id])
  const rows = q.data.value?.rows ?? []
  const last = rows[rows.length - 1]
  const job = pending ?? (last?.role === 'user' ? last.job : undefined)
  const live = job ? jobs.value[job] : undefined
  useEffect(() => {
    if (job && last?.role === 'user' && last.via !== 'session') watchJob(job, undefined, () => q.invalidate())
  }, [job])
  const streaming = live && !live.done ? answerOf(live.rows) : ''
  return (
    <ol class="ap-thread" aria-live="polite">
      {rows.map((row, i) => <Row key={i} row={row} />)}
      {last?.role === 'user' && last.via === 'session' && (
        <li class="ap-thread__row is-wait"><Glyph name="next" /> <span>Waiting in Claude Code: start it there. The answer comes back here.</span></li>
      )}
      {last?.role === 'user' && last.via !== 'session' && (
        <li class="ap-thread__row is-assistant">
          <span class="ap-label">Claude · {live?.done ? 'done' : 'answering'}</span>
          <p class="ap-thread__text">{streaming || (live?.done ? answerOf(live.rows) : '…')}</p>
        </li>
      )}
    </ol>
  )
}

function AskBody() {
  const state = askOpen.value!
  const [text, setText] = useState(state.draft ?? '')
  const [thread, setThread] = useState<string | null>(state.thread)
  const [pending, setPending] = useState<string | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const about = describeContext(state.context)
  const send = async (where: 'background' | 'session') => {
    const prompt = text.trim()
    if (!prompt) return
    const result = where === 'background' ? await askBackground(prompt, state.context, thread) : await askSession(prompt, state.context, thread)
    if (!result) return
    setText('')
    setThread(result.thread)
    if ('job' in result) setPending(result.job)
    aiApi.thread(result.thread ?? '').invalidate()
    field.current?.focus()
  }
  return (
    <div class="ap-ask">
      <div class="ap-drawer__bar">
        <h2 class="ap-label" id="ap-ask-title">Ask Claude</h2>
        <button type="button" class="ap-btn is-quiet is-small" onClick={() => (askOpen.value = null)}>Close <Kbd keys="escape" /></button>
      </div>
      {thread && <ThreadRows id={thread} pending={pending} />}
      <form class="ap-ask__form" onSubmit={e => { e.preventDefault(); void send('background') }}>
        <label class="ap-field">
          <span class="ap-label">Your question</span>
          <textarea
            ref={field}
            rows={3}
            value={text}
            placeholder="Why did ICA keep so few components for sub-07?"
            onInput={e => setText((e.currentTarget as HTMLTextAreaElement).value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send('background') }
            }}
          />
        </label>
        {about && <p class="ap-quiet ap-ask__about">About: {about}</p>}
        <div class="ap-ask__foot">
          <button type="button" class="ap-btn is-quiet" disabled={!text.trim()} onClick={() => void send('session')}>Ask in Claude Code</button>
          <button type="submit" class="ap-btn" disabled={!text.trim()}>Ask in the background <Kbd keys="ctrl+enter" /></button>
        </div>
        <p class="ap-quiet ap-ask__note">In the background, Claude reads the project and answers here. In Claude Code, the question waits in your live session until you start it.</p>
      </form>
    </div>
  )
}

export function AskPanel() {
  const open = askOpen.value
  return (
    <Dialog open={!!open} onClose={() => (askOpen.value = null)} label="Ask Claude" placement="side" class="ap-drawerdlg" focus="textarea">
      {open && <AskBody key={open.thread ?? 'new'} />}
    </Dialog>
  )
}
