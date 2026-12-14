// Settings → Voice: this machine's voice settings, one file shared by the app, meetings and /neuroflow:live in Claude
// Code (meeting_live.py settings), and the person's own voice profile per team — their consent file in that hive,
// given here only after they read what it allows, and withdrawn with one press.

import { useEffect, useState } from 'preact/hooks'
import { toast } from '../../store/toasts'
import { currentVoice, setVoice, setVoiceProfile, voiceProfiles, voiceSettings, type VoiceSettings } from './settings'

type Option<T extends string> = { id: T; label: string }

function Pick<T extends string>({ name, label, value, options, onPick, note }: {
  name: string; label: string; value: T; options: Option<T>[]; onPick: (v: T) => void; note: string
}) {
  return (
    <>
      <fieldset class="ap-choice">
        <legend class="ap-label">{label}</legend>
        <div class="ap-choice__row">
          {options.map(o => (
            <label key={o.id} class={`ap-choice__opt${o.id === value ? ' is-on' : ''}`}>
              <input type="radio" name={name} value={o.id} checked={o.id === value} onChange={() => onPick(o.id)} />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <p class="ap-quiet">{note}</p>
    </>
  )
}

const save = (changes: Partial<VoiceSettings>) =>
  void setVoice(changes).catch(e => toast(`Not saved: ${e instanceof Error ? e.message : String(e)}`))

/** One team's voice profile: on, off, or the consent text waiting for the person's own yes. */
export function Profile({ hive }: { hive: { level: string; name: string; on: boolean; profile: boolean } }) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const set = async (on: boolean) => {
    setBusy(true)
    try {
      await setVoiceProfile(hive.level, on)
      toast(on ? `Your voice will be recognised in ${hive.name}'s meetings (it leaves with the next sync)` : `Withdrawn: ${hive.name} no longer keeps a voice profile of you`)
      setAsking(false)
    } catch (error) {
      toast(`Not changed: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div class="ap-prefs__row ap-voiceprof">
      <dt>Recognise my voice in {hive.name}'s meetings</dt>
      <dd class="ap-prefs__value">{hive.on ? `on${hive.profile ? ' · a profile is kept here' : ' · learned at the next close'}` : 'off'}</dd>
      <dd class="ap-prefs__how">
        {hive.on
          ? <button type="button" class="ap-btn is-quiet is-small" disabled={busy} onClick={() => void set(false)}>Withdraw</button>
          : asking
            ? (
              <span class="ap-voiceprof__ask">
                neuroflow live keeps a voice profile of you — averaged voice embeddings, never audio — on the machines that
                record {hive.name}'s meetings, and uses it only to name your voice in that team's transcripts. Only you give
                or withdraw it; withdrawing deletes it.{' '}
                <button type="button" class="ap-btn is-small" disabled={busy} onClick={() => void set(true)}>I agree</button>{' '}
                <button type="button" class="ap-btn is-quiet is-small" onClick={() => setAsking(false)}>Not now</button>
              </span>
            )
            : <button type="button" class="ap-btn is-small" onClick={() => setAsking(true)}>Switch on…</button>}
      </dd>
    </div>
  )
}

export function VoiceSettingsSection() {
  const q = voiceSettings()
  const pq = voiceProfiles()
  useEffect(() => { void q.load(); void pq.load() }, [])
  const v = currentVoice()
  const profiles = pq.data.value
  return (
    <>
      <p class="ap-quiet">This machine's voice settings, shared by the app, meetings by voice and <span class="ap-mono">/neuroflow:live</span> in Claude Code.</p>
      <Pick name="speak" label="Answers" value={v.speak} onPick={speak => save({ speak })}
        options={[{ id: 'on', label: 'Read aloud (default)' }, { id: 'off', label: 'Only on the screen' }]}
        note="Off keeps every answer on the screen, in a meeting and at the ring; the same switch as /neuroflow:live --voice off." />
      <Pick name="wake" label="How neuroflow knows you speak to it" value={v.wake} onPick={wake => save({ wake })}
        options={[{ id: 'name', label: 'Say “neuroflow” first (default)' }, { id: 'context', label: 'No name needed' }]}
        note="With no name needed, everything said near the microphone while neuroflow listens goes to a small model that decides whether it was meant for neuroflow; only what plainly is gets acted on, and nothing is kept. In a meeting, a request to neuroflow (“make that a task”) becomes a proposal either way." />
      <Pick name="final" label="After a recorded meeting" value={v.final} onPick={final => save({ final })}
        options={[{ id: 'on', label: 'Read it once more for what was missed (default)' }, { id: 'off', label: 'No final pass' }]}
        note={`The whole transcript is read again with a stronger model (${v.final_model}); what it finds waits for your yes before the close.`} />
      <Pick name="follow" label="The agenda during a recorded meeting" value={v.follow} onPick={follow => save({ follow })}
        options={[{ id: 'on', label: 'Follows the talk (default)' }, { id: 'off', label: 'Moved by hand (j, k)' }]}
        note="Following the talk, the current item moves when the conversation does, not only on a spoken “next”." />
      <Pick name="capture" label="Record a meeting's microphone with" value={v.capture} onPick={capture => save({ capture })}
        options={[{ id: 'machine', label: 'This machine (default)' }, { id: 'browser', label: 'The browser' }]}
        note="This machine records it natively, so nothing is lost when the app's window is hidden or the browser is busy; the browser is for an app reached from another computer (over an SSH tunnel), where this machine's microphone is not yours. When this machine cannot, the browser records instead and says so." />
      <Pick name="lang" label="The language of a meeting's notes" value={['agenda', 'said'].includes(v.lang) ? v.lang : 'tag'}
        onPick={lang => { if (lang !== 'tag') save({ lang }) }}
        options={[{ id: 'agenda', label: 'The agenda’s (default)' }, { id: 'said', label: 'As it was said' }, { id: 'tag', label: `Another: ${['agenda', 'said'].includes(v.lang) ? '…' : v.lang}` }]}
        note="One language for the digest, the proposals and the minutes, whatever was spoken: the agenda’s, so a Czech agenda talked through in English still gets Czech notes. Another language: meeting_live.py settings --set lang=en (a language tag)." />
      <dl class="ap-prefs">
        <div class="ap-prefs__row">
          <dt>Models<span class="ap-mono ap-quiet"> reader, model, final_model</span></dt>
          <dd class="ap-prefs__value">{v.reader} reads what you say to neuroflow · {v.model} while a meeting records · {v.final_model} for the final pass</dd>
          <dd class="ap-prefs__how">Change: <span class="ap-mono">meeting_live.py settings --set reader=… --set model=…</span></dd>
        </div>
        {(profiles?.hives ?? []).map(h => <Profile key={h.level} hive={h} />)}
        {profiles && !profiles.hives.length && (
          <div class="ap-prefs__row">
            <dt>Voice profiles</dt>
            <dd class="ap-prefs__value">no team here</dd>
            <dd class="ap-prefs__how">A voice profile belongs to a team: join one with /neuroflow:hive --init.</dd>
          </div>
        )}
      </dl>
    </>
  )
}
