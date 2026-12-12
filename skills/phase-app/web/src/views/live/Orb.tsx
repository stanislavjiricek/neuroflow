// neuroflow live's ring over the app: a small ring above Ask Claude in every private window (press it, or `m`, and
// speak a command), and while live listens, reads, asks or answers, the large ring over the view with one line of what
// it does, the words it heard, its question with Yes and No, and a question's answer. The wake phrase is switched
// here, per machine. Never on a shared screen.

import { useEffect } from 'preact/hooks'
import './orb.css'
import { register } from '../../shell/keys'
import { Kbd } from '../../shell/Link'
import { dialogOpen } from '../../shell/ui'
import { api } from '../../store/data'
import { rec } from './recorder'
import { LiveRing, type RingState } from './Ring'
import { currentVoice } from './settings'
import { answerTap, cancel, initWake, setWake, talk, voice, warmUp } from './voice'

const DOING: Record<string, string> = {
  command: 'listening — say a command', reading: 'reading what you said', confirm: 'waiting for your yes',
  acting: 'working on it', speaking: 'speaking', off: 'ready',
}

function ringState(): RingState {
  if (voice.speaking.value) return 'talking'
  const s = voice.state.value
  if (s === 'command' || s === 'confirm') return 'command'
  if (s === 'reading' || s === 'acting') return 'working'
  return rec.state.value === 'recording' ? 'listening' : 'idle'
}

export function LiveOrb() {
  const ctx = api.context().data.value
  const hidden = !ctx || ctx.screen
  useEffect(() => (hidden ? undefined : initWake()), [hidden])
  useEffect(() => {
    document.documentElement.classList.toggle('ap-has-orb', !hidden)
    return () => document.documentElement.classList.remove('ap-has-orb')
  }, [hidden])
  useEffect(() => register([
    { id: 'live.talk', keys: 'm', label: 'Talk to neuroflow (a spoken command)', group: 'Everywhere', when: () => !dialogOpen.value && !api.context().data.value?.screen, run: () => void talk() },
    { id: 'live.cancel', keys: 'escape', label: 'Stop listening', group: 'Live', when: () => voice.open.value, run: () => cancel() },
    { id: 'live.yes', keys: 'y', label: 'Yes, do it', group: 'Live', when: () => voice.open.value && voice.state.value === 'confirm', run: () => answerTap(true) },
    { id: 'live.no', keys: 'n', label: 'No', group: 'Live', when: () => voice.open.value && voice.state.value === 'confirm', run: () => answerTap(false) },
  ]), [])
  if (hidden) return null
  const state = voice.state.value
  const open = voice.open.value
  const busy = state !== 'off'
  const r = voice.reading.value
  const context = currentVoice().wake === 'context'
  return (
    <>
      <button type="button" class={`ap-orb${busy ? ' is-busy' : ''}${voice.wakeOn.value ? ' is-wake' : ''}`} onClick={() => void talk()}
        onPointerEnter={warmUp} onFocus={warmUp}
        aria-keyshortcuts="M" title={voice.wakeOn.value ? (context ? 'neuroflow live: just speak — no name needed — or press (M)' : 'neuroflow live: say "neuroflow, …" or press (M)') : 'neuroflow live: press and speak (M)'}>
        <LiveRing state={ringState()} level={voice.level.value} speaking={voice.level.value > 0.25} rec={rec.state.value === 'recording'} small />
        <span class="ap-orb__word">neuroflow live</span>
        <Kbd keys="m" />
      </button>
      {voice.forMe.value && !open && (
        <button type="button" class="ap-orb__forme" onClick={() => void talk()}>Was that for me? <span class="ap-quiet">press to answer</span></button>
      )}
      {open && (
        <div class="ap-liveover" role="dialog" aria-modal="false" aria-label="neuroflow live">
          <div class="ap-liveover__card">
            <LiveRing state={ringState()} level={voice.level.value} speaking={voice.level.value > 0.25 || voice.speaking.value} rec={rec.state.value === 'recording'} />
            <p class="ap-liveover__doing" role="status">{DOING[voice.speaking.value ? 'speaking' : state]}</p>
            {voice.said.value && <p class="ap-liveover__said" lang={r?.lang ?? undefined}>“{voice.said.value}”</p>}
            {voice.line.value && <p class="ap-liveover__line" lang={r?.lang ?? undefined}>{voice.line.value}</p>}
            {voice.answer.value && <div class="ap-liveover__answer" lang={r?.lang ?? undefined}>{voice.answer.value}</div>}
            {voice.error.value && <p class="ap-error" role="alert">{voice.error.value}</p>}
            {state === 'confirm' && (
              <p class="ap-liveover__act">
                <button type="button" class="ap-btn is-strong" onClick={() => answerTap(true)}>Yes <Kbd keys="y" /></button>
                <button type="button" class="ap-btn is-quiet" onClick={() => answerTap(false)}>No <Kbd keys="n" /></button>
              </p>
            )}
            <div class="ap-liveover__foot">
              <label class="ap-liveover__wake">
                <input type="checkbox" checked={voice.wake.value} onChange={() => setWake(!voice.wake.value)} /> {context ? 'Listen on this machine — no name needed (Settings → Voice)' : 'Listen for “neuroflow” on this machine'}
              </label>
              {voice.falseStarts.value > 0 && <span class="ap-quiet">{voice.falseStarts.value} mention{voice.falseStarts.value === 1 ? '' : 's'} not taken as a command</span>}
              <button type="button" class="ap-btn is-quiet is-small" onClick={() => cancel()}>Close <Kbd keys="escape" /></button>
            </div>
            <p class="ap-liveover__note">Heard on this machine and dropped; nothing is done without your yes.</p>
          </div>
        </div>
      )}
    </>
  )
}
