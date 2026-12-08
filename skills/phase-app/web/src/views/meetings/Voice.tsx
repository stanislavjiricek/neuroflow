// A team meeting by voice (neuroflow live, plan-live-audio phase 2). The window that records shows three columns:
// the transcript as it is heard, what is happening (a digest under each agenda stop) and what to act on (proposals
// from the extractor, each written only on a yes: a task, a decision, a tension's outcome, a new tension, the next
// item). Every other window of the meeting sees who records (REC), its own consent question, and the digest — the
// digest and every accepted line are live events, synced through the hive like a typed line. The audio, the
// transcript and the proposals not yet answered stay on the recording machine.

import { useEffect, useState } from 'preact/hooks'
import { Glyph } from '../../design/Glyph'
import { clock, turns } from '../../lib/audio'
import { register } from '../../shell/keys'
import { Kbd } from '../../shell/Link'
import { invalidate } from '../../store/query'
import { toast } from '../../store/toasts'
import { audioApi, type Proposal } from '../live/api'
import { median, rec, startRecording, stopRecording } from '../live/recorder'
import { answerInMeeting } from '../live/voice'
import { sendLive } from './data'
import type { LiveState, MeetingDetail, Stop } from './types'

const KIND_WORD: Record<Proposal['kind'], string> = {
  task: 'Task', decision: 'Decision', outcome: 'Outcome', tension: 'New tension', update: 'Update', next: 'Next item', consent: 'Consent',
}
const OUTCOME_WORD = { decision: 'a decision', tasks: 'settled by its tasks', info: 'information only', open: 'stays open' } as const

function stopTitle(stops: Stop[], id: string | null | undefined): string {
  if (!id) return 'Before the agenda'
  const stop = stops.find(s => s.id === id)
  return stop ? stop.text : id
}

/** One proposal: what it is, its words (editable), the owner from the team and a due date for a task; yes or no. */
function ProposalCard({ p, detail, sid, first }: { p: Proposal; detail: MeetingDetail; sid: string; first: boolean }) {
  const [text, setText] = useState(p.text)
  const [owner, setOwner] = useState<string>(p.owner ?? '')
  const [due, setDue] = useState<string>(p.due ?? '')
  const [busy, setBusy] = useState(false)
  const act = async (action: 'accept' | 'dismiss') => {
    setBusy(true)
    try {
      const out = await audioApi.proposal({ session: sid, id: p.id, action, ...(action === 'accept' ? { text, owner: owner || null, due: due || null } : {}) })
      if (out.task_error) toast(`Written, but no task: ${out.task_error}`)
      invalidate(`/api/audio/live?id=${encodeURIComponent(sid)}`)
      invalidate('/api/meetings/live')
    } catch (error) {
      toast(`Could not ${action === 'accept' ? 'write' : 'dismiss'} it: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }
  return (
    <li class={`ap-vprop is-${p.kind}${first ? ' is-first' : ''}`} data-proposal={p.id}>
      <p class="ap-vprop__kind">{KIND_WORD[p.kind]}{p.kind === 'outcome' && p.outcome ? ` · ${OUTCOME_WORD[p.outcome]}` : ''}{p.of && p.kind !== 'next' ? <span class="ap-quiet"> · {stopTitle(detail.stops, p.of)}</span> : null}</p>
      {p.kind === 'next'
        ? <p class="ap-vprop__text">Move on to: {stopTitle(detail.stops, p.of)}</p>
        : <input class="ap-vprop__text" type="text" value={text} maxLength={300} aria-label={`${KIND_WORD[p.kind]}: words`} onInput={e => setText((e.target as HTMLInputElement).value)} />}
      {p.kind === 'task' && (
        <div class="ap-vprop__fields">
          <label>Owner <select value={owner} onChange={e => setOwner((e.target as HTMLSelectElement).value)}>
            <option value="">{p.ask_owner ? 'who? (a name was heard)' : 'nobody yet'}</option>
            {detail.people.map(person => <option key={person.handle} value={person.handle}>{person.name} (@{person.handle})</option>)}
          </select></label>
          <label>Due <input type="date" value={due} onInput={e => setDue((e.target as HTMLInputElement).value)} /></label>
        </div>
      )}
      {p.kind === 'consent' && <p class="ap-quiet">{p.who ?? 'Someone'} said {p.answer === 'no' ? 'no' : 'yes'} to the recording.</p>}
      <div class="ap-vprop__act">
        <button type="button" class="ap-btn is-small" disabled={busy} onClick={() => void act('accept')}>Write it{first ? <Kbd keys="y" /> : null}</button>
        <button type="button" class="ap-btn is-quiet is-small" disabled={busy} onClick={() => void act('dismiss')}>Not this{first ? <Kbd keys="n" /> : null}</button>
      </div>
    </li>
  )
}

/** The recording window's three columns. */
/** The last question answered out loud, per recording (a re-render or a remount never answers it twice). */
const answered = new Map<string, number>()

function Columns({ detail, live, sid, current }: { detail: MeetingDetail; live: LiveState; sid: string; current: string | null }) {
  const sq = audioApi.session(sid)
  const lq = audioApi.live(sid)
  useEffect(() => { void sq.load(); void lq.load() }, [sid])
  const segments = sq.data.value?.segments ?? []
  const shown = turns(segments.slice(-120)).slice(-60)
  const extract = lq.data.value
  useEffect(() => { void lq.load(true) }, [segments.length])
  const pending = (extract?.state.proposals ?? []).filter(p => p.status === 'pending').reverse()
  const done = (extract?.state.proposals ?? []).filter(p => p.status === 'accepted').slice(-6).reverse()
  // a question asked to neuroflow here is answered out loud, once; one asked before this window opened is not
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
  const byStop = new Map<string, typeof digest>()
  for (const d of digest) {
    const key = d.of ?? ''
    byStop.set(key, [...(byStop.get(key) ?? []), d])
  }
  useEffect(() => {
    const top = () => document.querySelector<HTMLElement>('.ap-vprop.is-first')
    // the live ring's own question (Yes / No) takes y and n while it is open
    const typing = () => ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName ?? '') || !!document.querySelector('.ap-liveover')
    return register([
      { id: 'voice.y', keys: 'y', label: 'Write the first proposal', group: 'Meetings', when: () => !!top() && !typing(),
        run: () => { top()?.querySelector<HTMLButtonElement>('.ap-vprop__act .ap-btn:not(.is-quiet)')?.click() } },
      { id: 'voice.n', keys: 'n', label: 'Dismiss the first proposal', group: 'Meetings', when: () => !!top() && !typing(),
        run: () => { top()?.querySelector<HTMLButtonElement>('.ap-vprop__act .ap-btn.is-quiet')?.click() } },
    ])
  }, [])
  return (
    <div class="ap-voice__cols">
      <section class="ap-voice__col" aria-label="Transcript">
        <h3 class="ap-voice__head">Transcript</h3>
        <ol class="ap-voice__lines" aria-live="polite">
          {!segments.length && <li class="ap-quiet">The words appear here as soon as someone pauses.</li>}
          {shown.map((s, i) => (
            <li key={`${s.chunk}-${i}`} class="ap-voice__line">
              <span class="ap-voice__at">{clock(s.start)}</span>
              <span class="ap-voice__who">{s.speaker ?? (s.source === 'mic' ? 'room' : 'call')}</span>
              <span lang={s.lang || undefined}>{s.text}</span>
            </li>
          ))}
        </ol>
      </section>
      <section class="ap-voice__col" aria-label="What is happening">
        <h3 class="ap-voice__head">What is happening{extract?.busy ? <span class="ap-quiet"> · listening…</span> : null}</h3>
        {!digest.length && <p class="ap-quiet">A few bullets under each item, as the talk goes.</p>}
        {[...byStop.entries()].map(([stop, rows]) => (
          <div key={stop} class={`ap-voice__stop${stop === current ? ' is-now' : ''}`}>
            <p class="ap-voice__stoptitle">{stopTitle(detail.stops, stop || null)}</p>
            <ul>{rows.map(r => <li key={r.id}>{r.text}</li>)}</ul>
          </div>
        ))}
        {extract?.error && <p class="ap-error" role="alert">The extractor: {extract.error}</p>}
      </section>
      <section class="ap-voice__col" aria-label="Actionable">
        <h3 class="ap-voice__head">Actionable</h3>
        <p class="ap-voice__now"><Glyph name="current" /> {stopTitle(detail.stops, current)}</p>
        {extract?.state.question?.addressed && extract.state.question.text && (
          <p class="ap-voice__question"><Glyph name="next" /> Asked: “{extract.state.question.text}”</p>
        )}
        {answer && answer.tick === question?.tick && (
          <p class="ap-voice__answer" aria-live="polite">{answer.text ?? 'Looking it up…'}</p>
        )}
        {!pending.length && <p class="ap-quiet">Proposals appear here: nothing is written until you say yes.</p>}
        <ul class="ap-voice__props">{pending.map((p, i) => <ProposalCard key={p.id} p={p} detail={detail} sid={sid} first={i === 0} />)}</ul>
        {(extract?.state.points ?? []).length > 0 && (
          <ul class="ap-voice__points">{extract!.state.points.slice(-3).map(pt => <li key={pt.id}><span class="ap-chip">{pt.action}</span> {pt.text}</li>)}</ul>
        )}
        {done.length > 0 && <ul class="ap-voice__done">{done.map(p => <li key={p.id}><Glyph name="visited" /> {KIND_WORD[p.kind]}: {p.text || stopTitle(detail.stops, p.of)}</li>)}</ul>}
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
    const ok = await startRecording({ kind: 'meeting', title: detail.title, sources: ['mic'], level: detail.level, meeting: detail.file })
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
            <ul>{(live.digest ?? []).slice(-8).map(d => <li key={d.id}>{d.text}</li>)}</ul>
          </div>
        )}
    </section>
  )
}
