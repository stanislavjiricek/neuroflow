// The ask panel: a question about what is on the screen, answered by a background run (streamed in
// here) or by the live Claude Code session (the request waits there for the person). The thread is
// kept in the flowie; the AI view lists every thread. Opened about one object (Claude on any object),
// it shows that object as a chip, sends it as `context.object`, and can give Claude a task about it
// instead (Give a task → POST /api/ai/give), or send it into one of the person's glias' inbox (POST
// /api/glias/{name}/send), saying where the task went.

import { useEffect, useRef, useState } from 'preact/hooks'
import { aiApi, type GiveResult, type ThreadRow } from '../../api/ai'
import { gliasApi, type GliaSent } from '../../api/glias'
import { sendBody, sentWords } from '../glias-model'
import { sendToGlia } from '../glias-store'
import { Glyph } from '../../design/Glyph'
import { when } from '../../lib/dates'
import { Dialog } from '../../shell/Dialog'
import { Kbd } from '../../shell/Link'
import { answerOf, describeContext, giveBody, giveWords } from './ai-model'
import { askBackground, askOpen, askSession, giveObject, jobs, moveObject, projectName, watchJob } from './ai-store'
import { KIND_WORD, boardObject, givesSlug, type AskObject } from './ask-object'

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

/** The object the panel is about, as a chip: its kind and its title. */
function ObjectChip({ object }: { object: AskObject }) {
  return (
    <p class="ap-askobj" id="ap-ask-object">
      <span class="ap-label">About</span>
      <span class="ap-askobj__chip"><span class="ap-askobj__kind">{KIND_WORD[object.kind]}</span> <span class="ap-askobj__title">{object.title}</span></span>
    </p>
  )
}

function AskForm({ context, object, draft }: { context: Record<string, string>; object?: AskObject; draft?: string }) {
  const [text, setText] = useState(draft ?? '')
  const [thread, setThread] = useState<string | null>(askOpen.value?.thread ?? null)
  const [pending, setPending] = useState<string | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const about = describeContext(context)
  const send = async (where: 'background' | 'session') => {
    const prompt = text.trim()
    if (!prompt) return
    const ctx = object ? { ...context, object } : context
    const result = where === 'background' ? await askBackground(prompt, ctx, thread) : await askSession(prompt, ctx, thread)
    if (!result) return
    setText('')
    setThread(result.thread)
    if ('job' in result) setPending(result.job)
    aiApi.thread(result.thread ?? '').invalidate()
    field.current?.focus()
  }
  return (
    <>
      {thread && <ThreadRows id={thread} pending={pending} />}
      <form class="ap-ask__form" onSubmit={e => { e.preventDefault(); void send('background') }}>
        <label class="ap-field">
          <span class="ap-label">Your question</span>
          <textarea
            ref={field}
            rows={3}
            value={text}
            placeholder={object ? `What do you want to know about this ${KIND_WORD[object.kind]}?` : 'Why did ICA keep so few components for sub-07?'}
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
    </>
  )
}

function GiveForm({ context, object }: { context: Record<string, string>; object?: AskObject }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<GiveResult | null>(null)
  const [sent, setSent] = useState<GliaSent | null>(null)
  const gliasQ = gliasApi.list()
  useEffect(() => { void gliasQ.load() }, [])
  const glias = gliasQ.data.value?.glias ?? []
  const itself = !!object && givesSlug(object)
  const onBoard = boardObject(object)
  const [moved, setMoved] = useState<string | null>(null)
  const body = giveBody(text, object, context)
  // a glia gets the words as its title, or the task itself; the object goes along
  const toGlia = sendBody(itself ? object!.title : text, itself ? `The project task ${object!.id}: its notes are in the task file.` : '', object)
  const send = async () => {
    if (!body || busy) return
    setBusy(true)
    const result = await giveObject(body)
    setBusy(false)
    if (!result) return
    setDone(result)
    setSent(null)
    setText('')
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
    setDone(null)
    setText('')
  }
  return (
    <form class="ap-ask__form" onSubmit={e => { e.preventDefault(); void send() }}>
      {itself ? (
        <p class="ap-ask__give">Claude takes this task as it stands: its title and notes say what to do. It works where it can start now, in your Claude Code session when one is open in the project, otherwise in the background.</p>
      ) : (
        <>
          <label class="ap-field">
            <span class="ap-label">What Claude should do</span>
            <textarea
              rows={3}
              maxLength={200}
              value={text}
              placeholder={object ? `Check this ${KIND_WORD[object.kind]} against the analysis plan` : 'Draft the methods paragraph on the ICA'}
              onInput={e => setText((e.currentTarget as HTMLTextAreaElement).value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send() }
              }}
            />
          </label>
          {onBoard ? (
            <p class="ap-quiet ap-ask__note">
              Claude changes this task on {object!.level === 'flowie' ? 'your flowie' : 'its hive board'}: it can move or
              archive it, set its fields, add a note or split it into new tasks there. No project task is made and nothing
              in a project changes.
            </p>
          ) : (
            <p class="ap-quiet ap-ask__note">
              {object
                ? `A new project task with your words as its title and this ${KIND_WORD[object.kind]} as its note. `
                : 'A new project task with your words as its title. '}
              It goes to your Claude Code session when one is open in the project, otherwise to the background queue.
            </p>
          )}
        </>
      )}
      <div class="ap-ask__foot">
        {onBoard && (
          <>
            <button type="button" class="ap-btn is-quiet" disabled={busy || moved === 'done'} onClick={() => void move('done')}>Mark done</button>
            <button type="button" class="ap-btn is-quiet" disabled={busy || moved === 'archive'} onClick={() => void move('archive')}>Archive</button>
          </>
        )}
        <button type="submit" class="ap-btn" disabled={!body || busy}>
          {itself ? 'Give this task to Claude' : onBoard ? 'Ask Claude to do it' : 'Give the task to Claude'}{!itself && <> <Kbd keys="ctrl+enter" /></>}
        </button>
      </div>
      {glias.length > 0 && (
        <div class="ap-ask__foot ap-ask__glias">
          <span class="ap-quiet">Or into a glia's inbox, on its machine:</span>
          {glias.map(g => (
            <button key={g.name} type="button" class="ap-btn is-quiet" disabled={!toGlia || busy} onClick={() => void sendGlia(g.name)}>Send to glia {g.name}</button>
          ))}
        </div>
      )}
      {done?.route === 'board' && done.thread && <ThreadRows id={done.thread} pending={done.job ?? null} />}
      <p class="ap-ask__where" role="status">
        {moved && <><Glyph name="next" /> Moved to {moved}.</>}
        {done && done.route !== 'board' && <><Glyph name="next" /> Given to Claude: {giveWords(done, projectName(done.project))}.</>}
        {done?.route === 'board' && <><Glyph name="next" /> Claude is {giveWords(done, '')}.</>}
        {sent && <><Glyph name="next" /> {sentWords(sent.name, sent)}.</>}
      </p>
    </form>
  )
}

function AskBody() {
  const state = askOpen.value!
  const [mode, setMode] = useState<'ask' | 'give'>('ask')
  const object = state.object
  return (
    <div class="ap-ask">
      <div class="ap-drawer__bar">
        <h2 class="ap-label" id="ap-ask-title">Ask Claude</h2>
        <button type="button" class="ap-btn is-quiet is-small" onClick={() => (askOpen.value = null)}>Close <Kbd keys="escape" /></button>
      </div>
      {object && <ObjectChip object={object} />}
      {!state.thread && (
        <fieldset class="ap-choice ap-ask__modes">
          <legend class="ap-sr">What Claude does</legend>
          <div class="ap-choice__row">
            {(['ask', 'give'] as const).map(m => (
              <label key={m} class={`ap-choice__opt${mode === m ? ' is-on' : ''}`}>
                <input type="radio" name="ap-ask-mode" value={m} checked={mode === m} onChange={() => setMode(m)} />
                <span>{m === 'ask' ? 'Ask' : 'Give a task'}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {mode === 'ask'
        ? <AskForm context={state.context} object={object} draft={state.draft} />
        : <GiveForm context={state.context} object={object} />}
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
