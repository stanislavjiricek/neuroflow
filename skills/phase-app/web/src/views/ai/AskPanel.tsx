// The Claude panel: one field and one Send. The request goes to a background run (POST /api/ai/request) that
// answers here and, when the request asks for it, acts: it changes the flowie or hive task the panel is about, makes
// a task on a board of this window (from a hive meeting's agenda item: in that hive, linked to the meeting), or hands
// real work in the project to Claude (the give path). The thread is kept in the flowie; the AI view lists every
// thread. Secondary: "Send to Claude Code" (the request waits in the person's live session), Mark done and Archive
// for a flowie or hive task (the board's own move, no run), and a glia's inbox (POST /api/glias/{name}/send).

import { useEffect, useRef, useState } from 'preact/hooks'
import { aiApi, type ThreadRow } from '../../api/ai'
import { gliasApi, type GliaSent } from '../../api/glias'
import { levelName } from '../../api/normalize'
import { sendBody, sentWords } from '../glias-model'
import { sendToGlia } from '../glias-store'
import { Glyph } from '../../design/Glyph'
import { when } from '../../lib/dates'
import { Dialog } from '../../shell/Dialog'
import { Kbd } from '../../shell/Link'
import { api } from '../../store/data'
import { answerOf, answerText, describeContext, requestNote } from './ai-model'
import { askOpen, askSession, jobs, moveObject, sendRequest, watchJob } from './ai-store'
import { KIND_WORD, boardObject, givesSlug, type AskObject } from './ask-object'

function Row({ row }: { row: ThreadRow }) {
  const live = row.job ? jobs.value[row.job] : undefined
  const text = row.role === 'assistant' && !row.text && live ? answerText(answerOf(live.rows)) : row.text
  return (
    <li class={`ap-thread__row is-${row.role}`}>
      <span class="ap-label">{row.role === 'user' ? 'You' : 'Claude'}{row.via === 'session' ? ' · in Claude Code' : ''}{row.at ? ` · ${when(row.at)}` : ''}</span>
      <p class="ap-thread__text">{text || (row.role === 'assistant' ? 'No answer text.' : '')}</p>
    </li>
  )
}

/** The rows of a thread, with a live answer under the last request while its job streams. */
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
  const streaming = live && !live.done ? answerText(answerOf(live.rows)) : ''
  return (
    <ol class="ap-thread" aria-live="polite">
      {rows.map((row, i) => <Row key={i} row={row} />)}
      {last?.role === 'user' && last.via === 'session' && (
        <li class="ap-thread__row is-wait"><Glyph name="next" /> <span>Waiting in Claude Code: start it there. The answer comes back here.</span></li>
      )}
      {last?.role === 'user' && last.via !== 'session' && (
        <li class="ap-thread__row is-assistant">
          <span class="ap-label">Claude · {live?.done ? 'done' : 'answering'}</span>
          <p class="ap-thread__text">{streaming || (live?.done ? answerText(answerOf(live.rows)) : '…')}</p>
        </li>
      )}
    </ol>
  )
}

/** The object the panel is about, as a chip: its kind and its title. */
function ObjectChip({ object }: { object: AskObject }) {
  return (
    <p class="ap-askobj" id="ap-ask-object">
      <span class="ap-label">About</span>
      <span class="ap-askobj__chip"><span class="ap-askobj__kind">{KIND_WORD[object.kind]}</span> <span class="ap-askobj__title">{object.title}</span></span>
    </p>
  )
}

function RequestForm({ context, object, draft }: { context: Record<string, string>; object?: AskObject; draft?: string }) {
  const [text, setText] = useState(draft ?? '')
  const [thread, setThread] = useState<string | null>(askOpen.value?.thread ?? null)
  const [pending, setPending] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [moved, setMoved] = useState<string | null>(null)
  const [sent, setSent] = useState<GliaSent | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const gliasQ = gliasApi.list()
  useEffect(() => { void gliasQ.load() }, [])
  const glias = gliasQ.data.value?.glias ?? []
  const about = describeContext(context)
  const onBoard = boardObject(object)
  const hive = object?.level?.startsWith('hive:') ? levelName(object.level, api.context().data.value?.hives) : undefined
  const words = text.trim()
  // a glia gets the words as its title, or a project task as itself; the object goes along
  const itself = !words && !!object && givesSlug(object)
  const toGlia = sendBody(itself ? object!.title : words, itself ? `The project task ${object!.id}: its notes are in the task file.` : '', object)
  const send = async (where: 'background' | 'session') => {
    if (!words || busy) return
    setBusy(true)
    const ctx = object ? { ...context, object } : context
    const result = where === 'background' ? await sendRequest(words, ctx, thread) : await askSession(words, ctx, thread)
    setBusy(false)
    if (!result) return
    setText('')
    setThread(result.thread)
    setPending('job' in result ? result.job : null)
    setSent(null)
    aiApi.thread(result.thread ?? '').invalidate()
    field.current?.focus()
  }
  const move = async (to: 'done' | 'archive') => {
    if (!object || busy) return
    setBusy(true)
    const ok = await moveObject(object.level!, object.id, to, object.title)
    setBusy(false)
    if (ok) setMoved(to)
  }
  const sendGlia = async (name: string) => {
    if (!toGlia || busy) return
    setBusy(true)
    const result = await sendToGlia(name, toGlia)
    setBusy(false)
    if (!result) return
    setSent(result)
    setText('')
  }
  return (
    <>
      {thread && <ThreadRows id={thread} pending={pending} />}
      <form class="ap-ask__form" onSubmit={e => { e.preventDefault(); void send('background') }}>
        <label class="ap-field">
          <span class="ap-label">Your request</span>
          <textarea
            ref={field}
            rows={3}
            value={text}
            placeholder={object ? `Ask about this ${KIND_WORD[object.kind]}, or say what Claude should do with it` : 'Why did ICA keep so few components for sub-07?'}
            onInput={e => setText((e.currentTarget as HTMLTextAreaElement).value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send('background') }
            }}
          />
        </label>
        {about && <p class="ap-quiet ap-ask__about">About: {about}</p>}
        <p class="ap-quiet ap-ask__note">{requestNote(object, hive)}</p>
        <div class="ap-ask__foot">
          <button type="button" class="ap-btn is-quiet" disabled={!words || busy} onClick={() => void send('session')}
            title="The request waits in your live Claude Code session until you start it there">Send to Claude Code</button>
          <button type="submit" class="ap-btn" disabled={!words || busy}>Send <Kbd keys="ctrl+enter" /></button>
        </div>
        {(onBoard || glias.length > 0) && (
          <div class="ap-ask__foot ap-ask__more">
            {onBoard && (
              <>
                <button type="button" class="ap-btn is-quiet" disabled={busy || moved === 'done'} onClick={() => void move('done')}>Mark done</button>
                <button type="button" class="ap-btn is-quiet" disabled={busy || moved === 'archive'} onClick={() => void move('archive')}>Archive</button>
              </>
            )}
            {glias.length > 0 && <span class="ap-quiet">Or into a glia's inbox, on its machine:</span>}
            {glias.map(g => (
              <button key={g.name} type="button" class="ap-btn is-quiet" disabled={!toGlia || busy} onClick={() => void sendGlia(g.name)}>Send to glia {g.name}</button>
            ))}
          </div>
        )}
        <p class="ap-ask__where" role="status">
          {moved && <><Glyph name="next" /> Moved to {moved}.</>}
          {sent && <><Glyph name="next" /> {sentWords(sent.name, sent)}.</>}
        </p>
      </form>
    </>
  )
}

function AskBody() {
  const state = askOpen.value!
  const object = state.object
  return (
    <div class="ap-ask">
      <div class="ap-drawer__bar">
        <h2 class="ap-label" id="ap-ask-title">Ask Claude</h2>
        <button type="button" class="ap-btn is-quiet is-small" onClick={() => (askOpen.value = null)}>Close <Kbd keys="escape" /></button>
      </div>
      {object && <ObjectChip object={object} />}
      <RequestForm context={state.context} object={object} draft={state.draft} />
    </div>
  )
}

export function AskPanel() {
  const open = askOpen.value
  return (
    <Dialog open={!!open} onClose={() => (askOpen.value = null)} label="Ask Claude" placement="side" class="ap-drawerdlg" focus="textarea">
      {open && <AskBody key={`${open.thread ?? 'new'}:${open.object ? `${open.object.kind}:${open.object.id}` : ''}`} />}
    </Dialog>
  )
}
