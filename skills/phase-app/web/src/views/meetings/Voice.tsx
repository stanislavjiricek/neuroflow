// A team meeting by voice (neuroflow live, plan-live-audio phase 2). The window that records shows three columns:
// the transcript as it is heard, with who said each line by name; what is happening (a digest under each agenda stop);
// in all three the newest is on top, so what happens now is in view without scrolling (#310)
// and what to act on — every proposal from the extractor, newest on top, each staying until it is answered
// (a task, a decision, a tension's outcome, a new tension, the next item; a request said to neuroflow, waiting for its
// text when only the request was said; and, after the recording, what the final pass over the whole meeting found).
// Who is who is the person's word: a name to a voice (every line of it follows, before and after), a guess
// confirmed or refused, one line given to someone else; a voice heard often that nobody named is asked about.
// Every other window of the meeting sees who records (REC), its own consent question, and the digest — the digest and
// every accepted line are live events, synced through the hive like a typed line. The audio, the transcript and the
// proposals not yet answered stay on the recording machine.

import { useEffect, useRef, useState } from 'preact/hooks'
import { Glyph } from '../../design/Glyph'
import { Spiking } from '../../design/rings'
import { clock } from '../../lib/audio'
import { register } from '../../shell/keys'
import { Kbd } from '../../shell/Link'
import { invalidate } from '../../store/query'
import { toast } from '../../store/toasts'
import { audioApi, type PeopleChange, type Proposal, type Segment, type Voice } from '../live/api'
import { machineCapture, median, rec, startRecording, stopRecording } from '../live/recorder'
import { currentVoice, setVoice, voiceSettings } from '../live/settings'
import { answerInMeeting } from '../live/voice'
import { following, sendLive, setOwnStop, shareStop } from './data'
import type { LiveState, MeetingDetail, Round, Stop } from './types'

const KIND_WORD: Record<Proposal['kind'], string> = {
  task: 'Task', decision: 'Decision', outcome: 'Outcome', tension: 'New tension', update: 'Update', next: 'Next item', consent: 'Consent',
}
const OUTCOME_WORD = { decision: 'a decision', tasks: 'settled by its tasks', info: 'information only', open: 'stays open' } as const

/** A digest group's or a proposal's stop, in words: with no stop, what that means for this meeting. */
export function stopTitle(stops: Stop[], id: string | null | undefined, rounds: Round[] = []): string {
  if (!id) return stops.length ? 'Outside the agenda' : 'Open discussion'
  const stop = stops.find(s => s.id === id)
  if (stop) return stop.text
  const round = rounds.find(r => r.id === id) // talk about a round with no item of its own (#310)
  return round ? round.heading : id
}

/** Where the meeting is now, in words that explain themselves (#305: never a bare "Before the agenda"). */
export function nowTitle(stops: Stop[], current: string | null): string {
  if (current) return stopTitle(stops, current)
  return stops.length ? `Not started yet — first: ${stops[0]!.text}` : 'Open discussion — this meeting has no agenda'
}

/** S2 → "Voice 2": a voice nobody named yet, said as one. */
const voiceWord = (label: string) => (/^S\d+$/.test(label) ? `Voice ${label.slice(1)}` : `@${label}`)

/** Who said a line, as the transcript shows it: the name (a guess marked with ?), else the voice, else the source. */
export function speakerWord(label: string | null, source: string, voices: Map<string, Voice>): { word: string; guess: boolean; known: boolean } {
  if (!label) return { word: source === 'mic' ? 'room' : 'call', guess: false, known: false }
  const v = voices.get(label)
  if (v?.name) return { word: v.name, guess: v.how === 'answered', known: true }
  if (v?.handle) return { word: `@${v.handle}`, guess: false, known: true }
  return { word: voiceWord(label), guess: false, known: !/^S\d+$/.test(label) }
}

interface Turn {
  speaker: string | null
  source: string
  start: number
  end: number
  text: string
  lang: string
  parts: { chunk: number; start: number }[]
}

/** Consecutive lines of one voice read as one turn, keeping each line's place (a change to the turn changes them all). */
export function turnsOf(rows: readonly Segment[]): Turn[] {
  const out: Turn[] = []
  for (const r of rows) {
    const text = r.text.trim()
    if (!text) continue
    const last = out[out.length - 1]
    const gap = r.speaker ? 2.0 : 0.8
    if (last && last.speaker === r.speaker && last.source === r.source && r.start - last.end <= gap && r.end - last.start <= 90) {
      last.text = `${last.text} ${text}`
      last.end = Math.max(last.end, r.end)
      last.parts.push({ chunk: r.chunk, start: r.start })
    } else {
      out.push({ speaker: r.speaker, source: r.source, start: r.start, end: r.end, text, lang: r.lang, parts: [{ chunk: r.chunk, start: r.start }] })
    }
  }
  return out
}

async function change(sid: string, body: PeopleChange): Promise<boolean> {
  try {
    await audioApi.people(sid, body)
    invalidate(`/api/audio/session?id=${encodeURIComponent(sid)}`)
    invalidate(`/api/audio/live?id=${encodeURIComponent(sid)}`)
    return true
  } catch (error) {
    toast(`Not changed: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

/**
 * Who is this? The team's people as buttons, any other name typed, a guess confirmed or refused, and — opened on a line —
 * whether only that line changes. A name given to a voice renames every line of it, before and after.
 */
function WhoPicker({ sid, label, voice, turn, detail, voices, onDone }: {
  sid: string; label: string | null; voice: Voice | undefined; turn: Turn | null; detail: MeetingDetail; voices: Voice[]; onDone: () => void
}) {
  const [name, setName] = useState('')
  const [only, setOnly] = useState(!label)
  const pick = async (person: { name: string; handle: string | null }) => {
    let ok = true
    if (only && turn) {
      // a line goes to a voice or a handle: the person's voice when known, else their handle
      const theirs = voices.find(v => (person.handle && v.handle === person.handle) || (!person.handle && v.name === person.name))
      const speaker = theirs?.label ?? person.handle
      if (!speaker) {
        toast('A guest has no voice here yet: name their voice instead (untick “only this line”).')
        return
      }
      for (const part of turn.parts) ok = (await change(sid, { kind: 'line', chunk: part.chunk, start: part.start, speaker })) && ok
    } else if (label) {
      ok = await change(sid, { kind: 'voice', label, name: person.name, handle: person.handle })
    }
    if (ok) onDone()
  }
  const guess = voice?.how === 'answered' && voice.name ? voice.name : null
  return (
    <div class="ap-who" role="group" aria-label={`Who is ${label ? voiceWord(label) : 'this'}?`}>
      <p class="ap-who__q">Who is {label ? speakerWord(label, '', new Map(voices.map(v => [v.label, v]))).word : 'this'}?{turn ? <span class="ap-quiet"> “{turn.text.slice(0, 80)}”</span> : null}</p>
      {guess && label && (
        <p class="ap-who__guess">
          <button type="button" class="ap-btn is-small" onClick={() => void change(sid, { kind: 'voice', label, name: guess, handle: voice?.handle ?? null }).then(ok => ok && onDone())}>Yes, {guess}</button>{' '}
          <button type="button" class="ap-btn is-quiet is-small" onClick={() => void change(sid, { kind: 'not', label, name: guess }).then(ok => ok && onDone())}>Not {guess}</button>
        </p>
      )}
      <div class="ap-who__people">
        {detail.people.map(p => (
          <button key={p.handle} type="button" class="ap-btn is-quiet is-small" onClick={() => void pick({ name: p.name, handle: p.handle })}>{p.name}</button>
        ))}
      </div>
      <form class="ap-who__other" onSubmit={e => { e.preventDefault(); if (name.trim()) void pick({ name: name.trim(), handle: null }) }}>
        <input type="text" value={name} maxLength={80} placeholder="Another name" aria-label="Another name" onInput={e => setName((e.currentTarget as HTMLInputElement).value)} />
        <button type="submit" class="ap-btn is-small" disabled={!name.trim()}>Name</button>
        {turn && label && (
          <label class="ap-check"><input type="checkbox" checked={only} onChange={() => setOnly(!only)} /> only this line</label>
        )}
        <button type="button" class="ap-btn is-quiet is-small" onClick={onDone}>Cancel</button>
      </form>
    </div>
  )
}

/** One proposal: what it is, its words (editable), the owner from the team and a due date for a task; yes or no. A
 *  request said before its content waits for its text; one found after the meeting says so. */
function ProposalCard({ p, detail, sid, first, fresh, onGone }: {
  p: Proposal; detail: MeetingDetail; sid: string; first: boolean; fresh: boolean; onGone: (id: string, back: boolean) => void
}) {
  const [text, setText] = useState(p.text)
  const [owner, setOwner] = useState<string>(p.owner ?? '')
  // an update is someone's (#313): a member picked, or a guest's name typed — never the recorder's by default
  const [guest, setGuest] = useState<string>(p.kind === 'update' && !p.owner ? (p.who ?? '') : '')
  const [due, setDue] = useState<string>(p.due ?? '')
  const [busy, setBusy] = useState(false)
  // a later line filled or corrected it: the new words show, unless the person is editing them
  const seen = useRef(p.filled ?? 0)
  useEffect(() => {
    if ((p.filled ?? 0) === seen.current) return
    seen.current = p.filled ?? 0
    setText(p.text)
    if (p.owner) setOwner(p.owner)
    if (p.who && !p.owner) setGuest(p.who)
    if (p.due) setDue(p.due)
  }, [p.filled])
  const needsText = p.kind !== 'next' && !text.trim()
  const needsOwner = p.kind === 'update' && !owner && !guest.trim()
  const act = async (action: 'accept' | 'dismiss') => {
    setBusy(true)
    onGone(p.id, false) // gone from the stack at once; back with the reason if it fails
    try {
      const whose = p.kind === 'update' ? (owner ? { owner } : { who: guest.trim() }) : { owner: owner || null }
      const out = await audioApi.proposal({ session: sid, id: p.id, action, ...(action === 'accept' ? { text, ...whose, due: due || null } : {}) })
      if (out.task_error) toast(`Written, but no task: ${out.task_error}`)
      if (out.skipped?.date) toast(`The next meeting (${out.skipped.date}) is cancelled.`)
      if (action === 'accept' && p.kind === 'next' && p.of) setOwnStop(detail.level, detail.file, p.of)
      invalidate(`/api/audio/live?id=${encodeURIComponent(sid)}`)
      invalidate('/api/meetings/live')
    } catch (error) {
      onGone(p.id, true)
      toast(`Could not ${action === 'accept' ? 'write' : 'dismiss'} it: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }
  const badge = p.final ? 'after the meeting' : p.request ? 'asked for' : null
  return (
    <li class={`ap-vprop is-${p.kind}${first ? ' is-first' : ''}${fresh ? ' is-new' : ''}${p.final ? ' is-final' : ''}`} data-proposal={p.id}>
      <p class="ap-vprop__kind">
        {KIND_WORD[p.kind]}{p.kind === 'outcome' && p.outcome ? ` · ${OUTCOME_WORD[p.outcome]}` : ''}
        {p.of && p.kind !== 'next' ? <span class="ap-quiet"> · {stopTitle(detail.stops, p.of, detail.rounds)}</span> : null}
        {badge ? <span class="ap-chip ap-vprop__badge">{badge}</span> : null}
      </p>
      {p.kind === 'next'
        ? <p class="ap-vprop__text">Move on to: {stopTitle(detail.stops, p.of)}</p>
        : <input class="ap-vprop__text" type="text" value={text} maxLength={300} placeholder={p.missing === 'text' ? 'What should it say? (it waits for the words)' : ''}
            aria-label={`${KIND_WORD[p.kind]}: words`} onInput={e => setText((e.target as HTMLInputElement).value)} />}
      {p.kind === 'task' && (
        <div class="ap-vprop__fields">
          <label>Owner <select value={owner} onChange={e => setOwner((e.target as HTMLSelectElement).value)}>
            <option value="">{p.ask_owner ? 'who? (a name was heard)' : 'nobody yet'}</option>
            {detail.people.map(person => <option key={person.handle} value={person.handle}>{person.name} (@{person.handle})</option>)}
          </select></label>
          <label>Due <input type="date" value={due} onInput={e => setDue((e.target as HTMLInputElement).value)} /></label>
        </div>
      )}
      {p.kind === 'update' && (
        <div class="ap-vprop__fields">
          <label>Whose <select value={owner} onChange={e => setOwner((e.target as HTMLSelectElement).value)}>
            <option value="">{guest.trim() ? 'a guest' : 'who? pick the person'}</option>
            {detail.people.map(person => <option key={person.handle} value={person.handle}>{person.name} (@{person.handle})</option>)}
          </select></label>
          {!owner && <label>Guest <input type="text" value={guest} maxLength={80} placeholder="a guest's name"
            onInput={e => setGuest((e.target as HTMLInputElement).value)} /></label>}
        </div>
      )}
      {p.kind === 'decision' && p.series === 'skip-next' && <p class="ap-quiet">A yes also cancels the next meeting of this series.</p>}
      {p.kind === 'consent' && <p class="ap-quiet">{p.who ?? 'Someone'} said {p.answer === 'no' ? 'no' : 'yes'} to the recording.</p>}
      <div class="ap-vprop__act">
        <button type="button" class="ap-btn is-small" disabled={busy || needsText || needsOwner}
          title={needsText ? 'Write what it should say first' : needsOwner ? 'Whose update is it? Pick the person first' : undefined}
          onClick={() => void act('accept')}>Write it{first ? <Kbd keys="y" /> : null}</button>
        <button type="button" class="ap-btn is-quiet is-small" disabled={busy} onClick={() => void act('dismiss')}>Not this{first ? <Kbd keys="n" /> : null}</button>
      </div>
    </li>
  )
}

/** A voice heard often that nobody named: who is it? Answered here, or aloud ("that was Dana"). */
function AskCard({ sid, ask, detail, voices }: { sid: string; ask: { label: string; lines: number; sample: string }; detail: MeetingDetail; voices: Voice[] }) {
  const [open, setOpen] = useState(false)
  return (
    <li class="ap-vask" data-ask={ask.label}>
      {open
        ? <WhoPicker sid={sid} label={ask.label} voice={voices.find(v => v.label === ask.label)} turn={null} detail={detail} voices={voices} onDone={() => setOpen(false)} />
        : (
          <>
            <p class="ap-vask__q"><Glyph name="next" /> Who is {voiceWord(ask.label)}? <span class="ap-quiet">“{ask.sample}” · {ask.lines} lines</span></p>
            <p class="ap-vask__act">
              <button type="button" class="ap-btn is-small" onClick={() => setOpen(true)}>Name them</button>{' '}
              <button type="button" class="ap-btn is-quiet is-small" onClick={() => void change(sid, { kind: 'skip', label: ask.label })}>Not now</button>
              <span class="ap-quiet"> · or say it: “that was Dana”</span>
            </p>
          </>
        )}
    </li>
  )
}

/** The last question answered out loud, per recording (a re-render or a remount never answers it twice). */
const answered = new Map<string, number>()

/** The recording window's three columns. */
function Columns({ detail, live, sid, current }: { detail: MeetingDetail; live: LiveState; sid: string; current: string | null }) {
  const sq = audioApi.session(sid)
  const lq = audioApi.live(sid)
  const vq = voiceSettings()
  useEffect(() => { void sq.load(); void lq.load(); void vq.load() }, [sid])
  const segments = sq.data.value?.segments ?? []
  const capture = sq.data.value?.capture
  useEffect(() => machineCapture(capture), [capture?.level, capture?.lost, capture?.running])
  const extract = lq.data.value
  const voices = extract?.state.voices ?? []
  const byLabel = new Map(voices.map(v => [v.label, v]))
  const shown = turnsOf(segments.slice(-160)).slice(-60)
  const [picking, setPicking] = useState<number | null>(null)
  // every proposal still waiting, newest first (#310): each stays until it is answered (#305); y and n take the top one
  const [gone, setGone] = useState<Set<string>>(new Set())
  const pending = (extract?.state.proposals ?? []).filter(p => p.status === 'pending' && !gone.has(p.id)).reverse()
  // when each proposal was first seen here: a new one is marked for a moment (those already there when the panel
  // opened are not)
  const firstSeen = useRef<Map<string, number> | null>(null)
  if (extract) {
    if (!firstSeen.current) firstSeen.current = new Map(extract.state.proposals.map(p => [p.id, 0]))
    for (const p of extract.state.proposals) if (!firstSeen.current.has(p.id)) firstSeen.current.set(p.id, Date.now())
  }
  const fresh = new Set(pending.filter(p => Date.now() - (firstSeen.current?.get(p.id) ?? 0) < 2400).map(p => p.id))
  const onGone = (id: string, back: boolean) => setGone(prev => {
    const next = new Set(prev)
    if (back) next.delete(id)
    else next.add(id)
    return next
  })
  const done = (extract?.state.proposals ?? []).filter(p => p.status === 'accepted').slice(-6).reverse()
  const asks = extract?.state.ask ?? []
  const conf = currentVoice()
  // the agenda follows the conversation: when the talk moves to another stop, this window moves with it (#305); a
  // step of the person's own stays until the talk moves again; a window following a presenter follows them
  const followed = useRef<string | null>(null)
  const talkStop = extract?.state.stop ?? null
  useEffect(() => {
    if (!talkStop || conf.follow === 'off' || talkStop === followed.current) return
    followed.current = talkStop
    if (following.value || !detail.stops.some(s => s.id === talkStop)) return
    setOwnStop(detail.level, detail.file, talkStop)
    if (live.me && live.presenter === live.me) shareStop(detail.level, detail.file, talkStop)
  }, [talkStop, conf.follow])
  // a question asked to neuroflow here is answered (out loud when answers are aloud), once; one asked before this
  // window opened is not
  const question = extract?.state.question ?? null
  const [answer, setAnswer] = useState<{ tick: number; text: string | null } | null>(null)
  useEffect(() => {
    if (!extract) return
    const tick = question?.addressed && question.text ? question.tick : 0
    const seen = answered.get(sid)
    if (seen === undefined) { answered.set(sid, tick); return } // asked before this window opened
    if (!question?.text || tick <= seen) return
    answered.set(sid, tick)
    setAnswer({ tick, text: null })
    void answerInMeeting(sid, question.text, question.lang).then(text => setAnswer({ tick, text }))
  }, [sid, !!extract, question?.tick])
  const digest = live.digest ?? []
  // newest on top in every column (#310): the item talked about last comes first, its newest bullet first, so what
  // happens now is in view without scrolling
  const byStop = new Map<string, typeof digest>()
  for (const d of [...digest].reverse()) {
    const key = d.of ?? ''
    byStop.set(key, [...(byStop.get(key) ?? []), d])
  }
  useEffect(() => {
    const top = () => document.querySelector<HTMLElement>('.ap-vprop.is-first')
    // the live ring's own question (Yes / No) takes y and n while it is open
    const typing = () => ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName ?? '') || !!document.querySelector('.ap-liveover')
    return register([
      { id: 'voice.y', keys: 'y', label: 'Write the proposal at the top', group: 'Meetings', when: () => !!top() && !typing(),
        run: () => { top()?.querySelector<HTMLButtonElement>('.ap-vprop__act .ap-btn:not(.is-quiet)')?.click() } },
      { id: 'voice.n', keys: 'n', label: 'Dismiss the proposal at the top', group: 'Meetings', when: () => !!top() && !typing(),
        run: () => { top()?.querySelector<HTMLButtonElement>('.ap-vprop__act .ap-btn.is-quiet')?.click() } },
    ])
  }, [])
  const finalRow = extract?.state.final ?? null
  return (
    <div class="ap-voice__cols">
      <section class="ap-voice__col" aria-label="Transcript">
        <h3 class="ap-voice__head">Transcript</h3>
        <ol class="ap-voice__lines" aria-live="polite">
          {!segments.length && <li class="ap-quiet">The words appear here as soon as someone pauses.</li>}
          {shown.map((s, i) => [s, i] as const).reverse().map(([s, i]) => {
            const who = speakerWord(s.speaker, s.source, byLabel)
            return (
              <li key={`${s.parts[0]!.chunk}-${s.parts[0]!.start}`} class="ap-voice__line">
                <span class="ap-voice__at">{clock(s.start)}</span>
                <button type="button" class={`ap-voice__who${who.known ? '' : ' is-unnamed'}${who.guess ? ' is-guess' : ''}`}
                  title={who.guess ? 'A guess from the talk: press to confirm or change'
                    : s.speaker && byLabel.get(s.speaker)?.how === 'voice-profile' ? 'Named by their own voice profile: press to change'
                    : 'Who said this? Press to name or change'}
                  onClick={() => setPicking(picking === i ? null : i)}>{who.word}{who.guess ? '?' : ''}</button>
                <span lang={s.lang || undefined}>{s.text}</span>
                {picking === i && (
                  <WhoPicker sid={sid} label={s.speaker} voice={s.speaker ? byLabel.get(s.speaker) : undefined} turn={s} detail={detail}
                    voices={voices} onDone={() => setPicking(null)} />
                )}
              </li>
            )
          })}
        </ol>
      </section>
      <section class="ap-voice__col" aria-label="What is happening">
        <h3 class="ap-voice__head">What is happening{extract?.busy ? <span class="ap-quiet"> · listening…</span> : null}</h3>
        {!digest.length && <p class="ap-quiet">A few bullets under each item, as the talk goes.</p>}
        {[...byStop.entries()].map(([stop, rows]) => (
          <div key={stop} class={`ap-voice__stop${stop === (current ?? '') ? ' is-now' : ''}`}>
            <p class="ap-voice__stoptitle">{stopTitle(detail.stops, stop || null, detail.rounds)}</p>
            <ul>{rows.map(r => <li key={r.id}>{r.text}</li>)}</ul>
          </div>
        ))}
        {extract?.error && <p class="ap-error" role="alert">The extractor: {extract.error}</p>}
      </section>
      <section class="ap-voice__col" aria-label="Actionable">
        <h3 class="ap-voice__head">
          Actionable
          <button type="button" class="ap-btn is-quiet is-small ap-voice__speak" aria-pressed={conf.speak === 'on'}
            title="Answers read aloud on this machine, or only shown (Settings → Voice)"
            onClick={() => void setVoice({ speak: conf.speak === 'on' ? 'off' : 'on' }).catch(e => toast(`Not changed: ${e instanceof Error ? e.message : String(e)}`))}>
            {conf.speak === 'on' ? 'Answers aloud' : 'Answers on screen'}
          </button>
        </h3>
        <p class="ap-voice__now"><Glyph name="current" /> {nowTitle(detail.stops, current)}
          {detail.stops.length > 0 && <span class="ap-quiet"> · {conf.follow === 'on' ? 'follows the talk' : 'you move it (j, k)'}</span>}
        </p>
        {extract?.state.question?.addressed && extract.state.question.text && (
          <p class="ap-voice__question"><Glyph name="next" /> Asked: “{extract.state.question.text}”</p>
        )}
        {answer && answer.tick === question?.tick && (
          <p class="ap-voice__answer" aria-live="polite">{answer.text ?? 'Looking it up…'}</p>
        )}
        {asks.length > 0 && <ul class="ap-voice__asks">{asks.map(a => <AskCard key={a.label} sid={sid} ask={a} detail={detail} voices={voices} />)}</ul>}
        {extract?.finalizing && <p class="ap-voice__final" role="status"><Spiking label="Reading the whole meeting" /> Reading the whole meeting once more for what was missed…</p>}
        {!pending.length && !extract?.finalizing && <p class="ap-quiet">{finalRow ? 'Nothing waits: every proposal was answered.' : 'Proposals appear here and stay until you answer: nothing is written until you say yes.'}</p>}
        {pending.length > 0 && <p class="ap-voice__count">{pending.length} waiting for your yes</p>}
        <ul class="ap-voice__props">{pending.map((p, i) => <ProposalCard key={p.id} p={p} detail={detail} sid={sid} first={i === 0} fresh={fresh.has(p.id)} onGone={onGone} />)}</ul>
        {finalRow && !extract?.finalizing && (finalRow.errors ?? []).length > 0 && (
          <p class="ap-error" role="alert">The final pass did not read all of it: {finalRow.errors!.join('; ')}</p>
        )}
        {finalRow && !extract?.finalizing && (
          <p class="ap-quiet ap-voice__finaldone">
            After the meeting, the whole transcript{finalRow.lines ? ` (${finalRow.lines} lines)` : ''} was read once more: {finalRow.proposals ? `${finalRow.proposals} more found` : 'nothing more found'}{(finalRow.minutes ?? []).length ? `, and the minutes of ${finalRow.minutes!.length} items written for the close` : ''}.{' '}
            <button type="button" class="ap-btn is-quiet is-small" onClick={() => void audioApi.final(sid, true).catch(e => toast(String(e)))}>Read it again</button>
          </p>
        )}
        {(extract?.state.points ?? []).length > 0 && (
          <ul class="ap-voice__points">{extract!.state.points.slice(-3).map(pt => <li key={pt.id}><span class="ap-chip">{pt.action}</span> {pt.text}</li>)}</ul>
        )}
        {done.length > 0 && <ul class="ap-voice__done">{done.map(p => <li key={p.id}><Glyph name="visited" /> {KIND_WORD[p.kind]}: {p.text || stopTitle(detail.stops, p.of, detail.rounds)}</li>)}</ul>}
      </section>
    </div>
  )
}

const HEARD_HOW: Record<string, string> = {
  'voice-profile': 'named by their own voice profile (their consent is in the hive)',
  introduced: 'introduced themselves',
  addressed: 'was addressed by name',
}

/** Voice for a team meeting: REC for everyone, each person's own yes, and the recording window's columns. */
export function VoiceMeeting({ detail, live, current }: { detail: MeetingDetail; live: LiveState; current: string | null }) {
  const me = live.me
  const key = `${detail.level}|${detail.file}`
  const mine = rec.meeting.value === key
  const state = rec.state.value
  const sid = mine ? rec.session.value : null
  const recording = live.recording ?? null
  const myAnswer = [...(live.consents ?? [])].reverse().find(c => c.who === me && c.how === 'tap')
  const [asked, setAsked] = useState(false)
  const [, tick] = useState(0)
  useEffect(() => {
    if (state !== 'recording') return undefined
    const timer = window.setInterval(() => tick(n => n + 1), 1000)
    return () => window.clearInterval(timer)
  }, [state])
  if (detail.screen) {
    return recording ? <p class="ap-voice__rec" role="status"><span class="ap-voice__dot" aria-hidden="true" /> REC · recorded by @{recording.by}</p> : null
  }
  const start = async () => {
    await sendLive(detail.level, detail.file, 'consent', { text: 'yes' })
    const ok = await startRecording({ kind: 'meeting', title: detail.title, sources: ['mic'], level: detail.level, meeting: detail.file,
      capture: currentVoice().capture })
    if (ok) await sendLive(detail.level, detail.file, 'recording', { on: true })
  }
  const stop = async () => {
    await stopRecording()
    await sendLive(detail.level, detail.file, 'recording', { on: false })
  }
  const lat = median(rec.latencies.value)
  return (
    <section class={`ap-voice${mine && sid ? ' is-recording' : ''}`} aria-label="The meeting by voice">
      <div class="ap-voice__bar">
        {recording
          ? <p class="ap-voice__rec" role="status"><span class="ap-voice__dot" aria-hidden="true" /> REC · @{recording.by}{mine && state === 'recording' ? ` · ${clock((Date.now() - rec.started.value) / 1000)}` : ''}{mine && lat !== null ? ` · text ${lat.toFixed(1)} s after a pause` : ''}</p>
          : <p class="ap-quiet">Not recorded. Voice turns what is said into the minutes' proposals; nothing is written without a yes.</p>}
        {recording && me && recording.by !== me && !myAnswer && (
          <p class="ap-voice__ask" role="alert">
            @{recording.by} records this meeting and its transcript, kept in this hive.{' '}
            <button type="button" class="ap-btn is-small" onClick={() => void sendLive(detail.level, detail.file, 'consent', { text: 'yes' })}>I agree</button>{' '}
            <button type="button" class="ap-btn is-quiet is-small" onClick={() => void sendLive(detail.level, detail.file, 'consent', { text: 'no' })}>Not me</button>
          </p>
        )}
        {myAnswer && recording && recording.by !== me && <p class="ap-quiet">You answered {myAnswer.answer}.</p>}
        {!recording && state === 'idle' && (
          <p class="ap-voice__start">
            <label><input type="checkbox" checked={asked} onChange={() => setAsked(!asked)} /> Everyone here was asked and agrees to the recording and its transcript</label>{' '}
            <button type="button" class="ap-btn is-small" disabled={!asked} onClick={() => void start()}>Record this meeting</button>
          </p>
        )}
        {mine && state === 'recording' && <button type="button" class="ap-btn is-small" onClick={() => void stop()}>Stop recording</button>}
        {mine && state === 'done' && sid && <p class="ap-quiet">Stopped. The transcript stays on this machine until the close writes each person's part to the hive.</p>}
        {mine && state === 'recording' && rec.machine.value && <p class="ap-quiet">The microphone is recorded by this machine: nothing is lost when this window is hidden.</p>}
        {mine && rec.machineNote.value && <p class="ap-warn" role="status">{rec.machineNote.value}</p>}
        {mine && rec.machine.value && rec.lost.value >= 2 && (
          <p class="ap-warn" role="alert">The microphone gave no sound for {Math.round(rec.lost.value)} s (a device that stalled): the times after it stay true. Check that it is not muted.</p>
        )}
        {mine && !rec.machine.value && rec.lost.value >= 2 && (
          <p class="ap-warn" role="alert">This browser lost {Math.round(rec.lost.value)} s of sound (kept as silence, so the times stay true). Recording on this machine loses none: Settings → Voice → Record with.</p>
        )}
        {mine && !rec.machine.value && rec.late.value >= 10 && (
          <p class="ap-warn" role="alert">The sound reaches the recorder {rec.late.value} s late: keep this window in front, or record on this machine (Settings → Voice).</p>
        )}
        {rec.error.value && mine && <p class="ap-error" role="alert">{rec.error.value}</p>}
      </div>
      {(live.heard ?? []).length > 0 && (
        <p class="ap-voice__heard" aria-label="Heard in the recording">
          <span class="ap-voice__label">HEARD</span>
          {(live.heard ?? []).map(h => (
            <span key={h.who} class="ap-voice__person" title={HEARD_HOW[h.how]}>
              {detail.people?.some(p => p.handle === h.who) ? `@${h.who}` : h.who}
              <span class="ap-quiet"> · {h.how === 'voice-profile' ? 'voice' : h.how}</span>
            </span>
          ))}
        </p>
      )}
      {mine && sid ? <Columns detail={detail} live={live} sid={sid} current={current} />
        : (live.digest ?? []).length > 0 && (
          <div class="ap-voice__digest">
            <h3 class="ap-voice__head">What is happening</h3>
            <ul>{(live.digest ?? []).slice(-8).reverse().map(d => <li key={d.id}>{d.text}</li>)}</ul>
          </div>
        )}
    </section>
  )
}
