// The person's glias: a card each (alive or last seen, its machine, what it does now, its inbox, the results that need
// the person, "Send a task"), the Glias section of Home (with how to make one when there is none), and the send
// dialog, opened from a card, the board's card menu or the Claude panel. The data is GET /api/glias, read from the
// viewer clones the server fetches in the background.

import { useEffect, useState } from 'preact/hooks'
import { gliasApi, type Glia, type GliaResult } from '../api/glias'
import { Glyph } from '../design/Glyph'
import { when } from '../lib/dates'
import { href } from '../router'
import { Dialog } from '../shell/Dialog'
import { Kbd, Link } from '../shell/Link'
import { api } from '../store/data'
import { OUTCOME_WORD } from './ai/ai-model'
import { KIND_WORD } from './ai/ask-object'
import { beatWords, inboxWords, needsWords, nowWords, sendBody } from './glias-model'
import { gliaSendOpen, sendToGlia } from './glias-store'
import { Section } from './parts'

function ResultRow({ r }: { r: GliaResult }) {
  return (
    <li class="ap-gcard__result">
      <span class="ap-gcard__rtitle">{r.title}</span>
      <span class={`ap-gcard__outcome is-${r.outcome}`}>
        <Glyph name={r.outcome === 'blocked' || r.outcome === 'question' ? 'warn' : 'soon'} /> {OUTCOME_WORD[r.outcome]}
        {r.replied ? ' · answered' : r.needs_you ? ' · needs you' : ''}
      </span>
      {r.finished && <span class="ap-quiet">{when(r.finished)}</span>}
    </li>
  )
}

/** One glia: its heartbeat as a glyph and words, its machine, what it does now, its inbox and needs-you counts. */
export function GliaCard({ g, results = 0 }: { g: Glia; results?: number }) {
  const beat = beatWords(g)
  return (
    <li class={`ap-gcard${beat.alive ? ' is-alive' : ''}`} data-glia={g.name}>
      <div class="ap-gcard__head">
        <h3 class="ap-gcard__name">{g.name}</h3>
        <span class={`ap-gcard__beat${beat.alive ? ' is-alive' : ''}`}><Glyph name={beat.glyph} /> {beat.word}</span>
      </div>
      <p class="ap-gcard__meta">
        <span>{g.machine ? `on ${g.machine}` : 'machine not known yet'}</span>
        <span class="ap-mono">{g.repo}</span>
      </p>
      {g.description && <p class="ap-gcard__desc">{g.description}</p>}
      <p class="ap-gcard__now">{nowWords(g)}</p>
      <p class="ap-gcard__counts">
        <span>{g.inbox ? <><span class="ap-num">{g.inbox}</span> {inboxWords(g.inbox).replace(/^\d+ /, '')}</> : inboxWords(0)}</span>
        {g.needs_you > 0
          ? <Link to={href('/ai')} class="ap-gcard__needs"><Glyph name="warn" /> {needsWords(g.needs_you)}</Link>
          : <span class="ap-quiet">{needsWords(0)}</span>}
      </p>
      {g.warning && <p class="ap-gcard__note"><Glyph name="warn" /> {g.warning}</p>}
      {g.error && <p class="ap-gcard__note"><Glyph name="warn" /> {g.error}</p>}
      {results > 0 && g.done.length > 0 && (
        <ul class="ap-gcard__results" aria-label={`The last results of ${g.name}`}>
          {g.done.slice(0, results).map(r => <ResultRow key={r.id} r={r} />)}
        </ul>
      )}
      <div class="ap-gcard__acts">
        <button type="button" class="ap-btn is-small" onClick={() => (gliaSendOpen.value = { name: g.name })}>Send a task<span class="ap-sr"> to glia {g.name}</span></button>
      </div>
    </li>
  )
}

/** How to make a first glia, and why an entry of user.yaml is ignored. */
function NoGlia() {
  return (
    <p class="ap-empty ap-gcards__empty">
      No glia yet. A glia is an always-on agent you deploy on one of your machines, with its own repository for its
      instructions, schedule, inbox, results and heartbeat. Make one in Claude Code: <span class="ap-mono">/neuroflow:glia --new</span>
    </p>
  )
}

/** Home's Glias section: every glia, or how to make one. */
export function GliasSection({ results = 0, label = 'Glias' }: { results?: number; label?: string }) {
  const q = gliasApi.list()
  useEffect(() => { void q.load() }, [])
  const data = q.data.value
  return (
    <Section label={label} aside={data ? <span class="ap-num">{data.glias.length}</span> : undefined}>
      {!data
        ? <p class="ap-quiet">{q.error.value ? `Could not read the glias: ${q.error.value}` : 'Reading the glias…'}</p>
        : (
          <>
            {data.glias.length > 0 ? <ul class="ap-gcards">{data.glias.map(g => <GliaCard key={g.name} g={g} results={results} />)}</ul> : <NoGlia />}
            {data.ignored.map(i => <p key={`${i.name}-${i.repo}`} class="ap-gcard__note"><Glyph name="warn" /> glias: in user.yaml, “{i.name || i.repo}” is ignored: {i.why}.</p>)}
            {data.offline && data.glias.length > 0 && <p class="ap-quiet">The app is offline: the glias are as last fetched, and a task you send leaves once you go online.</p>}
          </>
        )}
    </Section>
  )
}

function SendBody() {
  const state = gliaSendOpen.value!
  const glias = gliasApi.list()
  useEffect(() => { void glias.load() }, [])
  const list = glias.data.value?.glias ?? []
  const ctx = api.context().data.value
  const projects = api.home().data.value?.projects ?? []
  const [name, setName] = useState<string | null>(state.name)
  const [title, setTitle] = useState(state.title ?? '')
  const [text, setText] = useState(state.body ?? '')
  const [project, setProject] = useState<string>(state.project ?? state.object?.project ?? ctx?.project?.card ?? '')
  const [busy, setBusy] = useState(false)
  const target = name ?? (list.length === 1 ? list[0]!.name : null)
  const body = sendBody(title, text, state.object, project || null)
  const send = async () => {
    if (!body || !target || busy) return
    setBusy(true)
    const result = await sendToGlia(target, body)
    setBusy(false)
    if (result) gliaSendOpen.value = null
  }
  const cards = [...new Set([...(project ? [project] : []), ...projects.map(p => p.card)])]
  return (
    <form class="ap-gsend" onSubmit={e => { e.preventDefault(); void send() }}>
      <h2 class="ap-assign__title">{target ? `Send a task to glia ${target}` : 'Send a task to a glia'}</h2>
      {state.object && (
        <p class="ap-askobj">
          <span class="ap-label">About</span>
          <span class="ap-askobj__chip"><span class="ap-askobj__kind">{KIND_WORD[state.object.kind]}</span> <span class="ap-askobj__title">{state.object.title}</span></span>
        </p>
      )}
      {!state.name && list.length > 1 && (
        <fieldset class="ap-choice">
          <legend class="ap-label">Glia</legend>
          <div class="ap-choice__row">
            {list.map(g => (
              <label key={g.name} class={`ap-choice__opt${g.name === name ? ' is-on' : ''}`}>
                <input type="radio" name="ap-glia-target" value={g.name} checked={g.name === name} onChange={() => setName(g.name)} />
                <span>{g.name}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <label class="ap-field">
        <span class="ap-label">What the glia should do</span>
        <input name="ap-glia-title" type="text" maxLength={200} value={title} placeholder="Check last night’s recordings for flat channels"
          onInput={e => setTitle((e.currentTarget as HTMLInputElement).value)} />
      </label>
      <label class="ap-field">
        <span class="ap-label">Details (optional)</span>
        <textarea rows={3} value={text} placeholder="Which files, what counts as flat, where the result goes."
          onInput={e => setText((e.currentTarget as HTMLTextAreaElement).value)}
          onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send() } }} />
      </label>
      <label class="ap-field">
        <span class="ap-label">Project (optional)</span>
        <select value={project} onChange={e => setProject((e.currentTarget as HTMLSelectElement).value)}>
          <option value="">No project: the glia's own scratch folder</option>
          {cards.map(c => <option key={c} value={c}>{projects.find(p => p.card === c)?.name ?? c}</option>)}
        </select>
      </label>
      <p class="ap-quiet ap-gsend__note">The task goes into the glia's inbox, in its own repository. The glia takes it on its machine when it is free; a project task works on the branch glia/… in that project there.</p>
      <div class="ap-ask__foot">
        <button type="button" class="ap-btn is-quiet" onClick={() => (gliaSendOpen.value = null)}>Cancel</button>
        <button type="submit" class="ap-btn" disabled={!body || !target || busy}>{target ? `Send to glia ${target}` : 'Pick a glia'} <Kbd keys="ctrl+enter" /></button>
      </div>
    </form>
  )
}

/** The send dialog, wherever it was opened from. */
export function GliaSendDialog() {
  const open = gliaSendOpen.value
  return (
    <Dialog open={!!open} onClose={() => (gliaSendOpen.value = null)} label="Send a task to a glia" class="ap-givedlg" focus="input[name=ap-glia-title]">
      {open && <SendBody key={`${open.name ?? ''}:${open.object?.id ?? ''}`} />}
    </Dialog>
  )
}
