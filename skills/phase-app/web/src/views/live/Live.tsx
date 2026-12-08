// neuroflow live, notes by voice (plan-live-audio, phase 1): record yourself, a lecture or a call on this machine and
// watch the transcript arrive line by line. The ring breathes while it listens and swells with the voice; a red dot
// is the recording; one line under it says what live is doing. The audio and the transcript stay on this machine
// until /neuroflow:notes turns them into notes. Never on a shared screen (the route is private).

import { useEffect, useRef, useState } from 'preact/hooks'
import { DIAL, PHASES, dot, num, ringArcs } from '../../design/ring-geometry'
import { clock, meter } from '../../lib/audio'
import { register } from '../../shell/keys'
import { Kbd } from '../../shell/Link'
import { PageHead, Section } from '../parts'
import { audioApi, type AudioCheck, type AudioKind, type AudioSource, type Segment } from './api'
import { addSource, canRecord, dropSource, median, noteLatency, rec, resetRecording, startRecording, stopRecording } from './recorder'

const SOURCE_WORD: Record<AudioSource, string> = { mic: 'Microphone', device: 'Call or tab sound' }

/** The big ring: the brand ring at the live view's size. `level` (0..1) swells the voice disc. */
function LiveRing({ state, level, speaking }: { state: 'idle' | 'listening' | 'working' | 'done'; level: number; speaking: boolean }) {
  const R = DIAL
  const c = R.box / 2
  return (
    <svg class={`ap-livering is-${state}${speaking ? ' is-speaking' : ''}`} viewBox={`0 0 ${R.box} ${R.box}`} role="img"
      aria-label={state === 'listening' ? 'Recording' : state === 'working' ? 'Transcribing' : 'Not recording'}>
      <circle class="ap-livering__voice" cx={c} cy={c} r={150} style={{ transform: `scale(${(0.35 + 0.65 * level).toFixed(3)})` }} />
      <g class="ap-livering__turn">
        <path class="ap-livering__line" d={ringArcs(R)} stroke-width={R.ringW * 2} />
        {Array.from({ length: PHASES }, (_, i) => {
          const [x, y] = dot(R, i)
          return <circle key={i} class="ap-livering__dot" cx={num(x)} cy={num(y)} r={i === 0 ? 7 : 4} style={{ animationDelay: `${i * 80}ms` }} />
        })}
      </g>
      {state === 'listening' && <circle class="ap-livering__rec" cx={c} cy={c - R.r} r={9} />}
    </svg>
  )
}

function Meter({ source }: { source: AudioSource }) {
  const s = rec.sources.value[source]
  if (!s.on && !s.error) return null
  return (
    <div class={`ap-livemeter${s.speaking ? ' is-speaking' : ''}`} data-source={source}>
      <span class="ap-livemeter__name">{SOURCE_WORD[source]}</span>
      {s.on
        ? <span class="ap-livemeter__bar" role="meter" aria-label={`${SOURCE_WORD[source]} level`} aria-valuemin={0} aria-valuemax={100}
            aria-valuenow={Math.round(meter(s.level) * 100)}><span style={{ transform: `scaleX(${meter(s.level).toFixed(3)})` }} /></span>
        : <span class="ap-livemeter__off">off</span>}
      {s.error && <span class="ap-livemeter__error" role="alert">{s.error}</span>}
    </div>
  )
}

function Transcript({ segments, busy }: { segments: Segment[]; busy: boolean }) {
  const end = useRef<HTMLLIElement>(null)
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [segments.length])
  return (
    <ol class="ap-livetext" aria-live="polite" aria-label="Transcript">
      {!segments.length && <li class="ap-livetext__empty">{busy ? 'Transcribing the first words…' : 'The words appear here as soon as you pause.'}</li>}
      {segments.map((s, i) => (
        <li key={`${s.chunk}-${i}`} class="ap-livetext__line" data-source={s.source}>
          <span class="ap-livetext__at">{clock(s.start)}</span>
          <span class="ap-livetext__who">{s.speaker ?? (s.source === 'mic' ? 'mic' : 'call')}</span>
          <span class="ap-livetext__text" lang={s.lang || undefined}>{s.text}</span>
          {s.lang && <span class="ap-livetext__lang">{s.lang}</span>}
        </li>
      ))}
      <li ref={end} class="ap-livetext__end" aria-hidden="true" />
    </ol>
  )
}

function Missing({ check }: { check: AudioCheck }) {
  return (
    <Section label="Set up live on this machine" class="ap-livesetup">
      <p>Live transcribes on this machine with a free local speech engine. Missing here:</p>
      <ul>
        {check.missing.map(m => (
          <li key={m.what}><strong>{m.what}</strong>{m.mb ? ` · about ${m.mb} MB` : ''}<code>{m.how}</code></li>
        ))}
      </ul>
      <p class="ap-quiet">Run these in a terminal, or let <code>/neuroflow:setup</code> offer them one by one. Nothing is installed without your yes.</p>
    </Section>
  )
}

function elapsedNow(): number {
  return rec.started.value ? (Date.now() - rec.started.value) / 1000 : 0
}

export function Live() {
  const checkQ = audioApi.check()
  const check = checkQ.data.value
  const state = rec.state.value
  const sid = rec.session.value
  const sessionQ = sid ? audioApi.session(sid) : null
  const data = sessionQ?.data.value
  const [kind, setKind] = useState<AudioKind>('notes')
  const [title, setTitle] = useState('')
  const [want, setWant] = useState<Record<AudioSource, boolean>>({ mic: true, device: false })
  const [permission, setPermission] = useState(false)
  const [, tick] = useState(0)
  const seen = useRef(0)

  useEffect(() => { void checkQ.load() }, [])
  useEffect(() => { if (sessionQ) void sessionQ.load() }, [sid])
  useEffect(() => {
    if (state !== 'recording') return undefined
    const timer = window.setInterval(() => tick(n => n + 1), 1000)
    return () => window.clearInterval(timer)
  }, [state])
  useEffect(() => {
    const n = data?.segments.length ?? 0
    if (n > seen.current && state === 'recording') noteLatency()
    seen.current = n
  }, [data?.segments.length])

  const ready = !!check?.ready && canRecord()
  const lecture = kind === 'lecture'
  const canStart = ready && (want.mic || want.device) && (!lecture || permission) && state === 'idle'
  const start = () => { if (canStart) void startRecording({ kind, title: title.trim(), sources: (['mic', 'device'] as const).filter(s => want[s]), permission: lecture }) }

  useEffect(() => register([
    { id: 'live.start', keys: 'r', label: 'Start recording', group: 'Live', run: () => start(), when: () => rec.state.value === 'idle' },
    { id: 'live.stop', keys: 's', label: 'Stop recording', group: 'Live', run: () => { void stopRecording() }, when: () => rec.state.value === 'recording' },
    { id: 'live.new', keys: 'n', label: 'A new recording', group: 'Live', run: () => resetRecording(), when: () => rec.state.value === 'done' },
  ]), [canStart, kind, title, want, permission])

  const sources = rec.sources.value
  const level = Math.max(meter(sources.mic.on ? sources.mic.level : -180), meter(sources.device.on ? sources.device.level : -180))
  const speaking = sources.mic.speaking || sources.device.speaking
  const behind = data?.behind ?? 0
  const ringState = state === 'recording' ? 'listening' : state === 'stopping' || (state === 'done' && behind) ? 'working' : state === 'done' ? 'done' : 'idle'
  const lat = median(rec.latencies.value)
  const doing = state === 'recording'
    ? (data?.busy || behind ? `listening · transcribing ${clock(elapsedNow())}` : speaking ? 'listening · hearing you' : 'listening')
    : state === 'stopping' ? 'sending the last words'
    : state === 'done' ? (behind ? `transcribing the rest · ${behind} left` : data?.session.closed ? 'done · saved on this machine' : 'finishing')
    : state === 'starting' ? 'opening the sound' : 'ready'

  return (
    <div class="ap-view ap-live">
      <PageHead title="Live" sub="Speak, and the words appear. Audio and transcript stay on this machine." />
      {check && !check.ready && <Missing check={check} />}
      {check && check.ready && !canRecord() && <p class="ap-quiet" role="alert">This browser cannot record here. Open the app in Chrome, Edge or Firefox on this machine.</p>}
      <div class="ap-live__stage">
        <div class="ap-live__left">
          <LiveRing state={ringState} level={state === 'recording' ? level : 0} speaking={state === 'recording' && speaking} />
          <p class="ap-live__doing" role="status"><span class={`ap-live__dot is-${ringState}`} aria-hidden="true" />{doing}</p>
          {state === 'recording' && <p class="ap-live__clock" aria-label="Elapsed">{clock(elapsedNow())}</p>}
          {(state === 'recording' || state === 'stopping') && (
            <div class="ap-live__meters">
              <Meter source="mic" />
              <Meter source="device" />
            </div>
          )}
          {lat !== null && <p class="ap-live__latency" data-latency={lat.toFixed(2)}>text {lat < 1 ? `${Math.round(lat * 10) / 10} s` : `${lat.toFixed(1)} s`} after a pause</p>}
          {rec.error.value && <p class="ap-live__error" role="alert">{rec.error.value}</p>}

          {state === 'idle' && (
            <form class="ap-live__form" onSubmit={e => { e.preventDefault(); start() }}>
              <fieldset>
                <legend>What</legend>
                <label><input type="radio" name="kind" checked={kind === 'notes'} onChange={() => setKind('notes')} /> My own notes</label>
                <label><input type="radio" name="kind" checked={lecture} onChange={() => setKind('lecture')} /> A lecture or a talk</label>
              </fieldset>
              <label class="ap-live__title">Title <input type="text" value={title} maxLength={120} placeholder={lecture ? 'Who and what' : 'Optional'} onInput={e => setTitle((e.target as HTMLInputElement).value)} /></label>
              <fieldset>
                <legend>Sound</legend>
                <label><input type="checkbox" checked={want.mic} onChange={() => setWant({ ...want, mic: !want.mic })} /> Microphone</label>
                <label><input type="checkbox" checked={want.device} onChange={() => setWant({ ...want, device: !want.device })} /> A call's or a tab's sound <span class="ap-quiet">(you pick the tab next)</span></label>
              </fieldset>
              {lecture && <label class="ap-live__permission"><input type="checkbox" checked={permission} onChange={() => setPermission(!permission)} /> I have the speaker's (or the organiser's) permission to record</label>}
              <button type="submit" class="ap-btn is-strong ap-live__start" disabled={!canStart}>Start recording <Kbd keys="r" /></button>
            </form>
          )}
          {state === 'recording' && (
            <div class="ap-live__tools">
              <button type="button" class="ap-btn is-strong" onClick={() => void stopRecording()}>Stop <Kbd keys="s" /></button>
              {(['mic', 'device'] as const).map(s => sources[s].on
                ? <button key={s} type="button" class="ap-btn is-quiet" onClick={() => dropSource(s)}>Mute {SOURCE_WORD[s].toLowerCase()}</button>
                : <button key={s} type="button" class="ap-btn is-quiet" onClick={() => void addSource(s)}>Add {SOURCE_WORD[s].toLowerCase()}</button>)}
            </div>
          )}
          {state === 'done' && sid && (
            <div class="ap-live__done">
              <p>{data?.segments.length ?? 0} lines, kept on this machine as <code>{sid}</code>.</p>
              <p>Turn them into notes: <code>/neuroflow:notes --record {sid}</code></p>
              <button type="button" class="ap-btn is-quiet" onClick={() => resetRecording()}>A new recording <Kbd keys="n" /></button>
            </div>
          )}
        </div>
        <div class="ap-live__right">
          <Transcript segments={data?.segments ?? []} busy={!!data?.busy} />
        </div>
      </div>
    </div>
  )
}
