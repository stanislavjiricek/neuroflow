// The mock of neuroflow live's audio area (skills/phase-app/scripts/app_area_audio.py): the same routes, shapes and
// refusals, in memory. A chunk is "transcribed" a moment after it arrives, with the next line of a short script, and
// an `audio` event follows, as the server's transcriber sends it.

import type { ApiError } from '../api/types'

export interface MockAnswer {
  status: number
  json: unknown
}

const KINDS = ['notes', 'meeting', 'lecture']
const SOURCES = ['mic', 'device']
const ID_RE = /^[0-9]{8}-[0-9]{6}-[a-z]+(?:-[a-z0-9-]{1,60})?$/
const RATE = 16000
const MAX_CHUNK_S = 20
const SCRIPT = [
  'Today we look at the oddball paradigm and why the P300 is larger for rare tones.',
  'Deviants are ten percent of the trials, standards the rest.',
  'The ICA for subject seven has to be rerun before Friday.',
  'Average reference for the main analysis, mastoids in the supplement.',
  'Look up the 2019 review on P300 latency and age.',
]

/** The meeting script: what the extractor proposes after each chunk of a meeting recording (a request said to
 *  neuroflow before its content comes as a draft that waits for its words). */
const MEETING_SCRIPT: { digest: string; proposal?: Record<string, unknown> }[] = [
  { digest: 'Updates: the preprocessing is done for all 30 subjects; subject 7 has a bad channel.' },
  { digest: 'The ICA for subject 7 is to be rerun before Friday.', proposal: { kind: 'task', text: 'Rerun the ICA for subject 7', owner: 'ana', due: '2026-12-04' } },
  { digest: 'The group agrees on the average reference; mastoids go to the supplement.', proposal: { kind: 'decision', text: 'Average reference for the main analysis; mastoids in the supplement' } },
  { digest: 'New EEG caps are needed by the end of the month.', proposal: { kind: 'task', text: 'Order 40 new EEG caps', owner: null, due: '2026-11-30', ask_owner: true } },
  { digest: 'Ana asks neuroflow for a task of her own.', proposal: { kind: 'task', text: '', owner: 'ana', request: true, missing: 'text' } },
]
/** Who speaks each line of the script: Ana introduces herself; the second voice never says who it is. */
const SPEAKERS = ['S1', 'S2', 'S2', 'S1', 'S2']
// capture: the server's default is this machine; the mock has no microphone of its own, so its windows record in the
// browser (POST /api/audio/capture answers 409, as a machine without one does)
const VOICE_DEFAULTS = { speak: 'on', wake: 'name', final: 'on', follow: 'on', model: 'haiku', final_model: 'sonnet', reader: 'sonnet', lang: 'agenda', capture: 'browser' }
const VOICE_CHOICES: Record<string, string[]> = { speak: ['on', 'off'], wake: ['name', 'context'], final: ['on', 'off'], follow: ['on', 'off'], capture: ['machine', 'browser'] }

interface MockSession {
  id: string
  kind: string
  level: string | null
  meeting: string | null
  title: string | null
  created: string
  closed: string | null
  sources: string[]
  consent: Record<string, unknown>[]
  engine: string | null
  chunks: { n: number; source: string; start: number; end: number }[]
  segments: Record<string, unknown>[]
  done: number
  proposals: Record<string, unknown>[]
  digest: { text: string; stop: string | null; tick: number }[]
  /** the person's word on who is who: voice label → name and handle; voices not to ask about */
  names: Record<string, { name: string | null; handle: string | null }>
  skipped: string[]
  final: { at: string; proposals: number } | null
  finalizing: boolean
}

function err(status: number, error: string): MockAnswer {
  const body: ApiError = { error }
  return { status, json: body }
}

function ok(json: unknown): MockAnswer {
  return { status: 200, json: JSON.parse(JSON.stringify(json)) as unknown }
}

function slug(text: string): string {
  return text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
}

const PHRASE_KEYS = ['listening', 'meeting', 'notes', 'ended', 'consent', 'who', 'write', 'written', 'undone', 'for_me', 'again', 'done']
const QUIET = { addressed: false, intent: 'none', meeting: null, series: null, new: null, text: null, answer: null, say: '', consent: '', lang: null, ms: 0, error: null }

/** What the mock "hears" in a clip: the fake microphone says nothing the mock can read, so a command is the lab
 *  meeting, a confirmation is a yes, and a wake clip is no name. */
function heardIn(mode: string): string {
  return mode === 'command' ? 'neuroflow, start the lab meeting' : mode === 'confirm' ? 'yes' : ''
}

export class AudioMock {
  sessions = new Map<string, MockSession>()
  /** false: the check says the speech engine and its models are missing (Settings, the live view's setup) */
  ready = true
  /** how long a chunk takes to "transcribe", ms */
  delayMs = 120

  /** POST /api/meetings/live as this window's person (mock/meetings.ts), set by the mock server */
  liveAppend: ((body: Record<string, unknown>) => MockAnswer) | null = null
  /** this machine's voice settings (GET/POST /api/voice/settings) and the person's voice profiles per team */
  voice: Record<string, string> = { ...VOICE_DEFAULTS }
  profiles: Record<string, boolean> = {}

  /** What a meeting's recordings still propose, for the close. */
  waitingFor(level: string, file: string): { waiting: unknown[]; finalizing: boolean; recorded: boolean } {
    const mine = [...this.sessions.values()].filter(s => s.level === level && s.meeting === file)
    return {
      waiting: mine.flatMap(s => s.proposals.filter(p => p['status'] === 'pending').map(p => ({ ...p, session: s.id }))),
      finalizing: mine.some(s => s.finalizing),
      recorded: mine.length > 0,
    }
  }

  /** Every voice heard and who it is: the person's word, else Ana's own introduction (S1). */
  private voices(s: MockSession) {
    const lines: Record<string, { lines: number; sample: string }> = {}
    for (const seg of s.segments) {
      const label = seg['speaker'] as string | null
      if (!label) continue
      lines[label] = { lines: (lines[label]?.lines ?? 0) + 1, sample: String(seg['text']).slice(-120) }
    }
    return Object.entries(lines).map(([label, v]) => {
      const set = s.names[label]
      const own = label === 'S1' && s.digest.length >= 1 ? { name: 'Ana Example', handle: 'ana', how: 'introduced' } : null
      const who = set ? { ...set, how: set.name || set.handle ? 'set' : null } : own ?? { name: null, handle: null, how: null }
      return { label, ...v, ...who }
    })
  }

  constructor(private readonly emit: (event: Record<string, unknown>) => void, private readonly me = 'ana') {}

  /** POST /api/audio/command: read with a few rules, as the model would (the real reader is tested in Python). */
  private command(data: Record<string, unknown>): MockAnswer {
    if (data['warm'] === true) return ok({ warm: true })
    let mode = String(data['mode'] ?? 'command')
    if (!['wake', 'command', 'context', 'confirm'].includes(mode)) return err(400, 'mode is one of wake, command, context, confirm')
    if (mode === 'wake' && this.voice['wake'] === 'context') mode = 'context' // this machine needs no name
    const said = typeof data['text'] === 'string' ? data['text'] : typeof data['wav'] === 'string' ? heardIn(mode) : null
    if (said === null) return err(400, 'text is what was said, or send wav')
    const words = said.toLowerCase()
    const named = /neuro ?flow/.test(words)
    const base = { ...QUIET, said, heard: typeof data['wav'] === 'string' ? { text: said, lang: 'en', seconds: 1.5 } : null, candidate: mode !== 'wake' || named }
    if (!said.trim() || (mode === 'wake' && !named)) return ok({ ...base, candidate: false })
    if (mode === 'confirm') {
      const answer = /\b(yes|yeah|go|do it)\b/.test(words) ? 'yes' : /\b(no|stop|cancel)\b/.test(words) ? 'no' : null
      return ok(answer ? { ...base, addressed: true, intent: 'confirm', answer, lang: 'en' } : base)
    }
    const addressed = mode === 'command' || mode === 'context' || /^\W*(hey )?neuro ?flow\b/.test(words)
    if (!addressed) return ok(base)
    if (/start.*lab meeting/.test(words)) {
      return ok({ ...base, addressed, intent: 'start_meeting', meeting: { level: 'hive:example-lab', file: '2026-11-27-lab-meeting.md' },
                  say: 'Start the lab meeting now?', consent: 'Does everyone here agree to the recording and its transcript?', lang: 'en' })
    }
    if (/\bnext\b/.test(words)) return ok({ ...base, addressed, intent: 'next', say: 'Next item?', lang: 'en' })
    if (/\?|when|what|who/.test(words)) return ok({ ...base, addressed, intent: 'question', text: said.replace(/^\W*neuro ?flow,?\s*/i, ''), lang: 'en' })
    return ok({ ...base, addressed })
  }

  private state(s: MockSession) {
    const { chunks, segments, done, proposals: _p, digest: _d, names: _n, skipped: _k, final: _f, finalizing: _z, ...session } = s
    return { session, chunks: chunks.length, behind: chunks.length - done, busy: done < chunks.length, error: null,
             stopping: false, segments }
  }

  handle(method: string, path: string, q: URLSearchParams, data: Record<string, unknown>, screen: boolean): MockAnswer | null {
    if (!path.startsWith('/api/audio/') && !path.startsWith('/api/voice/')) return null
    const route = `${method} ${path}`
    const writes = ['POST /api/audio/session', 'POST /api/audio/chunk', 'POST /api/audio/stop', 'POST /api/audio/consent', 'POST /api/audio/command', 'POST /api/audio/say', 'POST /api/audio/answer',
      'POST /api/audio/people', 'POST /api/audio/final', 'POST /api/voice/settings', 'POST /api/voice/profile', 'GET /api/voice/profiles']
    if (screen && writes.includes(route)) return err(403, 'not on a shared screen: record from your own window')
    switch (route) {
      case 'GET /api/audio/check':
        return ok({
          ready: this.ready, engine: this.ready ? 'parakeet' : null, sherpa_onnx: this.ready ? '1.13.8' : null, advice: '',
          missing: this.ready ? [] : [
            { what: 'the speech engine (sherpa-onnx, numpy)', how: 'python -m pip install sherpa-onnx==1.13.8 numpy', mb: 30 },
            { what: 'model parakeet: speech-to-text, 25 European languages, fast on a CPU', how: 'meeting_audio.py models --get parakeet --yes', mb: 487 },
          ],
          optional: [],
          machine: { system: 'Linux', python: '3.12.3', python_arch: 'x86_64', arm_host: false, emulated: false },
          capture: { mic: true, device: true, note: '' },
        })
      case 'POST /api/audio/session': {
        const kind = String(data['kind'] ?? '')
        if (!KINDS.includes(kind)) return err(400, `kind is one of ${KINDS.join(', ')}`)
        const now = new Date()
        const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
        const tail = slug(String(data['meeting'] ?? data['title'] ?? ''))
        let id = tail ? `${stamp}-${kind}-${tail}` : `${stamp}-${kind}`
        for (let n = 2; this.sessions.has(id); n++) id = `${stamp}-${kind}${tail ? `-${tail}` : ''}-${n}`
        const s: MockSession = { id, kind, level: (data['level'] as string) ?? null, meeting: (data['meeting'] as string) ?? null,
          title: (data['title'] as string) ?? null, created: now.toISOString().slice(0, 19) + 'Z', closed: null, sources: [],
          consent: [], engine: null, chunks: [], segments: [], done: 0, proposals: [], digest: [], names: {}, skipped: [], final: null, finalizing: false }
        this.sessions.set(id, s)
        const { chunks: _c, segments: _s, done: _d, proposals: _p, digest: _g, names: _n, skipped: _k, final: _f, finalizing: _z, ...info } = s
        return ok(info)
      }
      case 'POST /api/audio/chunk': {
        const id = String(data['session'] ?? '')
        const source = String(data['source'] ?? '')
        const start = data['start']
        const wav = data['wav']
        if (typeof wav !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(wav)) return err(400, 'wav is the base64 of a 16 kHz mono WAV')
        if (wav.length * 3 / 4 > MAX_CHUNK_S * RATE * 2 + 1024) return err(413, `a chunk is at most ${MAX_CHUNK_S} s`)
        if (typeof start !== 'number') return err(400, "start is seconds from the session's start")
        if (!ID_RE.test(id)) return err(400, `not a session id: '${id}'`)
        if (!SOURCES.includes(source)) return err(400, 'source is one of mic, device')
        const s = this.sessions.get(id)
        if (!s) return err(404, `no session ${id} on this machine`)
        if (s.closed) return err(409, `session ${id} is closed`)
        const seconds = Math.max(0, (wav.length * 3 / 4 - 44) / (RATE * 2))
        const row = { n: s.chunks.length + 1, source, start, end: Math.round((start + seconds) * 1000) / 1000 }
        s.chunks.push(row)
        if (!s.sources.includes(source)) s.sources.push(source)
        setTimeout(() => {
          s.segments.push({ chunk: row.n, source, start, end: row.end, text: SCRIPT[(row.n - 1) % SCRIPT.length], lang: 'en',
            speaker: s.kind === 'meeting' ? SPEAKERS[(row.n - 1) % SPEAKERS.length] : null })
          s.done += 1
          s.engine = 'parakeet'
          this.emit({ type: 'audio', session: id, segments: 1, behind: s.chunks.length - s.done })
          if (s.kind === 'meeting') this.tick(s)
        }, this.delayMs)
        return ok({ chunk: row })
      }
      case 'GET /api/audio/session': {
        const id = q.get('id') ?? ''
        if (!ID_RE.test(id)) return err(400, `not a session id: '${id}'`)
        const s = this.sessions.get(id)
        return s ? ok(this.state(s)) : err(404, `no session ${id} on this machine`)
      }
      case 'GET /api/audio/live': {
        const id = q.get('id') ?? ''
        const s = this.sessions.get(id)
        if (!s) return err(404, `no session ${id} on this machine`)
        const voices = this.voices(s)
        const ask = voices.filter(v => /^S\d+$/.test(v.label) && !v.name && v.lines >= 3 && !s.skipped.includes(v.label))
          .map(v => ({ label: v.label, lines: v.lines, sample: v.sample }))
        return ok({ state: { digest: s.digest, proposals: s.proposals, points: [], question: null, participants: [], upto: s.segments.length,
          voices, ask, refused: [], final: s.final, stop: null, ticks: s.digest.length }, busy: false, error: null,
          meeting: { level: s.level, file: s.meeting }, finalizing: s.finalizing, recording: !s.closed,
          settings: { speak: this.voice['speak'], wake: this.voice['wake'], final: this.voice['final'], follow: this.voice['follow'] } })
      }
      case 'POST /api/audio/people': {
        const s = this.sessions.get(String(data['session'] ?? ''))
        if (!s) return err(404, 'no such recording on this machine')
        const kind = String(data['kind'] ?? '')
        if (!['voice', 'not', 'skip', 'line'].includes(kind)) return err(400, 'kind is voice, not, skip or line')
        if (kind === 'line') {
          const seg = s.segments.find(x => x['chunk'] === data['chunk'] && x['start'] === data['start'])
          if (!seg) return err(404, 'no line there in this recording')
          seg['speaker'] = String(data['speaker'] ?? '').replace(/^@/, '')
        } else {
          const label = String(data['label'] ?? '')
          if (!/^(S\d{1,3}|[A-Za-z0-9][A-Za-z0-9-]{0,38})$/.test(label)) return err(400, 'label is a voice (S1, S2 …) or a handle')
          if (kind === 'skip') s.skipped.push(label)
          if (kind === 'not') s.names[label] = { name: null, handle: null }
          if (kind === 'voice') {
            for (const [other, who] of Object.entries(s.names)) {
              if (other !== label && ((data['handle'] && who.handle === data['handle']) || who.name === data['name'])) s.names[other] = { name: null, handle: null }
            }
            s.names[label] = { name: (data['name'] as string) ?? null, handle: ((data['handle'] as string) ?? null)?.replace(/^@/, '') ?? null }
          }
        }
        this.emit({ type: 'audio', session: s.id, people: kind })
        return ok({ session: s.id, voices: this.voices(s) })
      }
      case 'POST /api/audio/final': {
        const s = this.sessions.get(String(data['session'] ?? ''))
        if (!s) return err(404, 'no such recording on this machine')
        if (s.finalizing) return ok({ session: s.id, started: false })
        this.finalPass(s)
        return ok({ session: s.id, started: true })
      }
      case 'GET /api/voice/settings':
        return ok({ settings: this.voice, choices: VOICE_CHOICES })
      case 'POST /api/voice/settings': {
        const keys = Object.keys(data)
        if (!keys.length || keys.some(k => !(k in VOICE_DEFAULTS))) return err(400, `send one or more of ${Object.keys(VOICE_DEFAULTS).join(', ')}`)
        for (const k of keys) {
          const v = data[k]
          if (v !== null && VOICE_CHOICES[k] && !VOICE_CHOICES[k]!.includes(String(v))) return err(400, `${k} is one of ${VOICE_CHOICES[k]!.join(', ')}`)
        }
        for (const k of keys) this.voice[k] = data[k] === null ? VOICE_DEFAULTS[k as keyof typeof VOICE_DEFAULTS] : String(data[k])
        this.emit({ type: 'voice', settings: this.voice })
        return ok({ settings: this.voice })
      }
      case 'GET /api/voice/profiles':
        return ok({ handle: this.me, hives: [{ level: 'hive:example-lab', name: 'Example Lab', on: !!this.profiles['hive:example-lab'], profile: false, at: null }] })
      case 'POST /api/voice/profile': {
        if (typeof data['on'] !== 'boolean' || typeof data['level'] !== 'string') return err(400, 'level is a hive and on is true or false')
        if (!String(data['level']).startsWith('hive:')) return err(400, 'a voice profile belongs to a team (hive)')
        this.profiles[String(data['level'])] = data['on']
        return ok({ level: data['level'], on: data['on'], sync: 'committed', needs_push: true })
      }
      case 'POST /api/audio/proposal': {
        const s = this.sessions.get(String(data['session'] ?? ''))
        if (!s) return err(404, 'no such recording on this machine')
        const p = s.proposals.find(x => x['id'] === data['id'])
        if (!p) return err(404, 'no such proposal')
        if (p['status'] !== 'pending') return err(409, 'that proposal was answered already')
        if (data['action'] === 'dismiss') {
          p['status'] = 'dismissed'
          return ok({ proposal: p['id'] })
        }
        if (data['action'] !== 'accept') return err(400, 'action is accept or dismiss')
        const text = typeof data['text'] === 'string' && data['text'].trim() ? data['text'].trim() : String(p['text'])
        if (!text.trim() && p['kind'] !== 'next') return { status: 400, json: { error: 'say what it should be first: the proposal has no text yet', finding: 'missing-text' } }
        const owner = typeof data['owner'] === 'string' && data['owner'] ? data['owner'] : null
        const who = typeof data['who'] === 'string' && data['who'].trim() ? data['who'].trim() : null
        if (p['kind'] === 'update' && !owner && !who && !p['owner'] && !p['who']) {
          return { status: 400, json: { error: "whose update is it? pick the person (or type a guest's name) first", finding: 'missing-owner' } }
        }
        const due = typeof data['due'] === 'string' && data['due'] ? data['due'] : null
        const line = p['kind'] === 'task' ? `${text}${owner ? ` → @${owner}` : ''}${due ? ` due:${due}` : ''}` : text
        const kind = p['kind'] === 'task' ? 'action' : p['kind'] === 'decision' ? 'decision' : 'note'
        const answer = this.liveAppend?.({ level: s.level, file: s.meeting, kind, text: line })
        if (!answer || answer.status !== 200) return answer ?? err(409, 'no meeting to write to')
        const body = answer.json as { event?: { id: string }; task?: unknown; task_error?: string }
        p['status'] = 'accepted'
        p['event'] = body.event?.id ?? null
        return ok({ proposal: p['id'], event: body.event?.id ?? null, ...(body.task ? { task: body.task } : {}), ...(body.task_error ? { task_error: body.task_error } : {}) })
      }
      case 'POST /api/audio/capture':
        return { status: 409, json: { error: 'this machine cannot record its mic here: the mock has no microphone', finding: 'no-capture' } }
      case 'POST /api/audio/stop': {
        const id = String(data['session'] ?? '')
        if (!ID_RE.test(id)) return err(400, `not a session id: '${id}'`)
        const s = this.sessions.get(id)
        if (!s) return err(404, `no session ${id} on this machine`)
        setTimeout(() => {
          s.closed = new Date().toISOString().slice(0, 19) + 'Z'
          this.emit({ type: 'audio', session: id, closed: true, behind: 0 })
          if (s.kind === 'meeting' && this.voice['final'] === 'on') this.finalPass(s)
        }, this.delayMs * 2)
        return ok({ session: id, stopping: true })
      }
      case 'POST /api/audio/command': return this.command(data)
      case 'POST /api/audio/answer': {
        const text = String(data['text'] ?? '').trim()
        if (!text || text.length > 600) return err(400, 'text is the question (at most 600 characters)')
        const answer = '**The abstract** is due on Friday. Jana owns it.'
        return ok({ answer, say: 'The abstract is due on Friday. Jana owns it.', ms: 900, thread: null })
      }
      case 'POST /api/audio/say':
        if (data['key'] !== undefined && !PHRASE_KEYS.includes(String(data['key']))) return err(400, `key is one of ${PHRASE_KEYS.join(', ')}`)
        return err(404, 'no local voice for that language: the browser\'s own voice speaks it')
      case 'POST /api/audio/consent': {
        const id = String(data['session'] ?? '')
        const how = String(data['how'] ?? '')
        const answer = String(data['answer'] ?? '')
        if (!['tap', 'voice', 'recording-start'].includes(how) || !['yes', 'no'].includes(answer)) {
          return err(400, 'how is one of tap, voice, recording-start and answer is yes or no')
        }
        const s = this.sessions.get(id)
        if (!s) return err(404, `no session ${id} on this machine`)
        const who = how === 'tap' ? this.me : String(data['who'] ?? this.me)
        const entry = { who, how, answer, at: new Date().toISOString().slice(0, 19) + 'Z', recorded_by: this.me }
        s.consent.push(entry)
        this.emit({ type: 'audio', session: id, consent: entry })
        return ok({ session: id, consent: entry })
      }
      default:
        return err(404, `no route ${route}`)
    }
  }

  /** The final pass: the whole transcript once more, a moment later one more proposal found after the meeting. */
  private finalPass(s: MockSession): void {
    s.finalizing = true
    this.emit({ type: 'audio', session: s.id, finalizing: true })
    setTimeout(() => {
      const id = 'p-f1a1f1a1f1'
      if (!s.proposals.some(p => p['id'] === id)) {
        s.proposals.push({ id, kind: 'decision', text: 'Keep the 0.1 Hz high-pass for every subject', owner: null, due: null, of: null,
                           confidence: 0.8, evidence: [1], status: 'pending', final: true })
      }
      s.final = { at: new Date().toISOString().slice(0, 19) + 'Z', proposals: 1 }
      s.finalizing = false
      this.emit({ type: 'audio', session: s.id, final: 1 })
    }, this.delayMs * 3)
  }

  /** One extractor tick of a meeting recording: a digest bullet (a live event, as the server writes it) and maybe a
   *  proposal, from the script. */
  private tick(s: MockSession): void {
    const step = MEETING_SCRIPT[(s.digest.length) % MEETING_SCRIPT.length]!
    const tick = s.digest.length + 1
    s.digest.push({ text: step.digest, stop: null, tick })
    this.liveAppend?.({ level: s.level, file: s.meeting, kind: 'digest', text: step.digest })
    if (tick === 1) this.liveAppend?.({ level: s.level, file: s.meeting, kind: 'heard', who: 'alex', how: 'voice-profile' })
    if (tick === 2) this.liveAppend?.({ level: s.level, file: s.meeting, kind: 'heard', who: 'Dana Guest', how: 'introduced' })
    if (step.proposal) {
      const id = `p-${(tick * 7919).toString(16).padStart(10, '0')}`
      if (!s.proposals.some(p => p['id'] === id)) {
        s.proposals.push({ id, of: null, confidence: 0.8, evidence: [s.segments.length], status: 'pending', owner: null, due: null, ...step.proposal })
      }
    }
    this.emit({ type: 'audio', session: s.id, extract: tick })
  }
}
