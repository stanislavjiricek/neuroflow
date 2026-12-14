// This machine's voice settings (GET/POST /api/voice/settings → meeting_live.py settings): one file shared by the
// app, meetings and /neuroflow:live in Claude Code. Answers read aloud, how neuroflow knows it is spoken to, the
// final pass, whether the agenda follows the talk, the models. And the person's own voice profile, per team.

import { postJson } from '../../api/client'
import { query, type Query } from '../../store/query'

export type OnOff = 'on' | 'off'

export interface VoiceSettings {
  /** answers read aloud (on) or only on the screen (off) */
  speak: OnOff
  /** name: say neuroflow first; context: no name needed — the reader takes what is plainly meant for neuroflow */
  wake: 'name' | 'context'
  /** the final pass over the whole transcript when a recording ends */
  final: OnOff
  /** the agenda position follows the conversation */
  follow: OnOff
  model: string
  final_model: string
  reader: string
  /** the one language of a meeting's notes and proposals: the agenda's, as said, or a language tag (en, cs) */
  lang: string
  /** who records the microphone: this machine (the app's server: nothing lost when the browser stalls) or the browser */
  capture: 'machine' | 'browser'
}

export interface VoiceProfiles {
  handle: string | null
  hives: { level: string; name: string; on: boolean; profile: boolean; at?: string | null }[]
}

export const VOICE_DEFAULTS: VoiceSettings = { speak: 'on', wake: 'name', final: 'on', follow: 'on', model: 'haiku', final_model: 'sonnet', reader: 'sonnet', lang: 'agenda', capture: 'machine' }

export const voiceSettings = (): Query<{ settings: VoiceSettings }> => query('/api/voice/settings')
export const voiceProfiles = (): Query<VoiceProfiles> => query('/api/voice/profiles')

/** The settings as known now: the defaults until the server answered. */
export function currentVoice(): VoiceSettings {
  return voiceSettings().data.value?.settings ?? VOICE_DEFAULTS
}

/** Whether answers are read aloud on this machine. */
export const speakOn = (): boolean => currentVoice().speak !== 'off'

/** Changes some settings: the screen shows it at once, a refusal puts it back. */
export async function setVoice(changes: Partial<VoiceSettings>): Promise<VoiceSettings> {
  const q = voiceSettings()
  const before = q.data.value
  q.set({ settings: { ...(before?.settings ?? VOICE_DEFAULTS), ...changes } })
  try {
    const out = await postJson<{ settings: VoiceSettings }>('/api/voice/settings', changes)
    q.set(out)
    return out.settings
  } catch (error) {
    if (before) q.set(before)
    else q.invalidate()
    throw error
  }
}

/** The person's own yes or no to a voice profile in one team: their consent file in that hive. */
export async function setVoiceProfile(level: string, on: boolean): Promise<void> {
  await postJson('/api/voice/profile', { level, on })
  voiceProfiles().invalidate()
}
