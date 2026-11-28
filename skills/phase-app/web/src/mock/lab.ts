// The mock of the lab routes (skills/phase-app/scripts/app_area_lab.py): the same paths, shapes, checks
// and findings, in memory. One state per fixtures object, so the mock's reset gives a fresh lab too.
// Neutral data: the University of Example's EEG lab, the handles `jana`, `alex` and `sam`, codes only.

import type { Fixtures } from './fixtures'
import { isoAt, isoDay } from './fixtures'
import type {
  Booking, Clash, Departure, LabHive, LabOverview, OnboardingPath, Run, RosterRow, RosterStatus, SignOff, Step, Template,
} from '../api/lab'

interface MockResponse { status: number; json: unknown }
type Row = Record<string, unknown>

const HIVE = 'hive:example-lab'
const ME = 'jana'
const CODE_RE = /^[A-Za-z]{0,8}[-_]?[0-9]{1,6}[A-Za-z]?$/
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/
const RUN_RE = /^\d{8}-[A-Za-z0-9_-]{1,16}-[a-z0-9-]{1,63}$/
const STAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/
const PHONE_RE = /\+\d[\d ()/-]{6,}\d|(?<![\d-])\d{3}[ .]?\d{3}[ .]?\d{3,4}(?![\d-])/
const STATUSES: RosterStatus[] = ['scheduled', 'consented', 'completed', 'no-show', 'withdrawn', 'excluded']
const COUNTED = ['consented', 'completed']
const ENDED = ['withdrawn', 'excluded']

export const EEG_TEMPLATE = `---
title: EEG session
---
# EEG session

## Before the participant arrives
- [ ] Room at 21 °C, lights dimmed, phone on silent
- [ ] Amplifier on, PsychoPy paradigm loaded, trigger test passed
- [ ] Cap and gel ready, consent form in the version in force

## With the participant
- [ ] Consent form signed and checked
- [ ] Cap fitted, impedances below 10 kOhm (10 min)
- [ ] Resting state, eyes closed (5 min)
- [ ] Oddball task, three blocks (25 min)
- [ ] Debrief and compensation form

## After
- [ ] Data copied to the lab server, file names checked
- [ ] Cap washed and hung to dry
`

const PILOT_TEMPLATE = `# Short pilot

- [ ] Trigger test with the photodiode (5 min)
- [ ] One block of the oddball task (8 min)
- [ ] Note anything the pilot volunteer found unclear
`

interface LabState {
  templates: Record<string, string>
  roster: Row[]
  runs: Record<string, Row[]>
  identity: Record<string, string>
  config: {
    resources: Row[]; consumables: Row[]; competences: Row[]; onboarding: Row[]; leaving: Row[]
  }
  bookings: Row[]
  consumables: Row[]
  competence: Row[]
  onboarding: Row[]
  members: string[]
}

const states = new WeakMap<Fixtures, LabState>()

function seed(today: string): LabState {
  const day = (n: number) => isoDay(today, n)
  const at = (n: number, hhmm: string) => isoAt(today, n, hhmm)
  const slot = (n: number, from: string, to: string) => ({ start: `${day(n)}T${from}`, end: `${day(n)}T${to}` })
  const roster: Row[] = []
  const ev = (n: number, code: string, status: RosterStatus, by = ME, extra: Row = {}) => roster.push({ at: at(n, '09:00'), code, status, by, ...extra })
  for (let i = 1; i <= 12; i++) {
    const code = `sub-${String(i).padStart(2, '0')}`
    ev(-40 + i, code, 'consented', i % 3 ? ME : 'alex', { group: i % 2 ? 'a' : 'b' })
    ev(-39 + i, code, 'completed', i % 3 ? ME : 'alex')
  }
  ev(-12, 'sub-05', 'withdrawn', ME, { note: 'withdrew after session 1' })
  ev(-3, 'sub-13', 'consented', ME, { group: 'a' })
  ev(-1, 'sub-13', 'completed', ME)
  ev(-2, 'sub-14', 'scheduled', ME, { group: 'b', slot: { booking: 'b-0000000014', hive: HIVE, resource: 'eeg-lab', ...slot(0, '13:00', '15:00') } })
  ev(-1, 'sub-15', 'scheduled', 'alex', { group: 'a', slot: { booking: 'b-0000000015', hive: HIVE, resource: 'eeg-lab', ...slot(0, '15:30', '17:30') } })
  ev(-1, 'sub-16', 'no-show', ME)
  const run = `${day(-1).replace(/-/g, '')}-sub-13-eeg-session`
  const steps = parse('eeg-session', EEG_TEMPLATE).steps
  const runs: Record<string, Row[]> = {
    [run]: [
      { kind: 'start', at: at(-1, '09:02'), by: ME, template: 'eeg-session', title: 'EEG session', code: 'sub-13', steps },
      ...steps.slice(0, 9).map((s, i) => ({ kind: 'check', at: at(-1, `09:${String(5 + i * 6).padStart(2, '0')}`), by: ME, step: s.id })),
      { kind: 'deviation', at: at(-1, '09:31'), by: ME, step: 's5', text: 'Cz at 25 kOhm after 15 min, re-gelled once' },
      { kind: 'end', at: at(-1, '10:58'), by: ME, outcome: 'completed' },
    ],
  }
  return {
    templates: { 'eeg-session': EEG_TEMPLATE, 'pilot-short': PILOT_TEMPLATE },
    roster,
    runs,
    identity: { 'sub-14': 'R. Example (pool record 2231)' },
    config: {
      resources: [
        { id: 'eeg-lab', name: 'EEG lab, room 2.14', kind: 'room', needs: ['eeg'], keeper: 'alex' },
        { id: 'amp-2', name: 'Amplifier 2 (64 ch)', kind: 'device', needs: ['eeg'] },
        { id: 'eye-tracker', name: 'Eye tracker', kind: 'device', needs: ['eyetracking'], keeper: 'sam' },
      ],
      consumables: [
        { id: 'gel', name: 'Electrode gel', unit: 'tubes', start: 24, low: 5 },
        { id: 'wipes', name: 'Skin prep wipes', unit: 'boxes', start: 10, low: 2 },
        { id: 'caps-m', name: 'Caps, size M', unit: 'caps', start: 4, low: 1 },
      ],
      competences: [
        { id: 'eeg', label: 'Run an EEG session' },
        { id: 'eyetracking', label: 'Calibrate the eye tracker' },
        { id: 'tms', label: 'Run TMS' },
      ],
      onboarding: [
        { id: 'eeg-starter', title: 'EEG starter', steps: [
          { id: 'safety', title: 'Lab safety briefing' },
          { id: 'data-rules', title: 'Read the data handling rules' },
          { id: 'shadow', title: 'Shadow two sessions', competence: 'eeg' },
          { id: 'supervised', title: 'Run one session under supervision', competence: 'eeg' },
        ] },
      ],
      leaving: [{ handle: 'alex', date: day(40) }],
    },
    bookings: [
      { id: 'b-0000000014', at: at(-2, '09:00'), by: ME, resource: 'eeg-lab', ...slot(0, '13:00', '15:00'), kind: 'session', project: 'oddball-eeg' },
      { id: 'b-0000000015', at: at(-1, '09:00'), by: 'alex', resource: 'eeg-lab', ...slot(0, '15:30', '17:30'), kind: 'session', project: 'oddball-eeg' },
      { id: 'b-0000000016', at: at(-1, '11:00'), by: 'sam', resource: 'eeg-lab', ...slot(0, '16:30', '18:00'), purpose: 'TMS pilot' },
      { id: 'b-0000000017', at: at(-4, '11:00'), by: 'sam', resource: 'eye-tracker', ...slot(-3, '14:00', '17:00'), purpose: 'calibration' },
      { id: 'b-0000000018', at: at(-1, '16:00'), by: ME, resource: 'amp-2', ...slot(4, '08:30', '12:30'), purpose: 'bench test' },
    ],
    consumables: [
      { at: at(-20, '10:00'), by: 'alex', item: 'gel', delta: -12 },
      { at: at(-1, '11:00'), by: ME, item: 'gel', delta: -8 },
      { at: at(-5, '11:00'), by: ME, item: 'wipes', delta: -3 },
    ],
    competence: [
      { at: at(-300, '10:00'), by: 'alex', who: ME, competence: 'eeg', granted: true },
      { at: at(-400, '10:00'), by: 'sam', who: 'alex', competence: 'eeg', granted: true },
      { at: at(-380, '10:00'), by: 'sam', who: 'alex', competence: 'tms', granted: true },
      { at: at(-200, '10:00'), by: 'alex', who: 'sam', competence: 'eyetracking', granted: true },
    ],
    onboarding: [
      { at: at(-310, '10:00'), by: ME, path: 'eeg-starter', step: 'safety', done: true },
      { at: at(-309, '10:00'), by: ME, path: 'eeg-starter', step: 'data-rules', done: true },
    ],
    members: [ME, 'alex', 'sam'],
  }
}

function stateOf(fx: Fixtures, today: string): LabState {
  let s = states.get(fx)
  if (!s) {
    s = seed(today)
    states.set(fx, s)
  }
  return s
}

const err = (status: number, error: string, finding?: string): MockResponse => ({ status, json: finding ? { error, finding } : { error } })
const ok = (json: unknown): MockResponse => ({ status: 200, json: JSON.parse(JSON.stringify(json)) as unknown })

class Refused extends Error {
  constructor(readonly status: number, message: string, readonly finding?: string) { super(message) }
}

function oneLine(value: unknown, name: string, limit = 500, required = false): string | null {
  if (value === null || value === undefined || value === '') {
    if (required) throw new Refused(400, `${name} is required`)
    return null
  }
  if (typeof value !== 'string') throw new Refused(400, `${name} must be text`)
  const text = value.trim()
  // eslint-disable-next-line no-control-regex
  if (text.length > limit || /[\u0000-\u001f]/.test(text)) throw new Refused(400, `${name} must be one line of at most ${limit} characters`)
  if (EMAIL_RE.test(text) || PHONE_RE.test(text)) throw new Refused(400, `${name} looks like contact details: neuroflow never stores them (participants appear by code)`, 'contact-details')
  return text || null
}

function codeOf(value: unknown): string {
  if (typeof value !== 'string' || !CODE_RE.test(value) || value.length > 16) throw new Refused(400, 'a participant code is letters then digits (sub-07, P012): never a name', 'code')
  return value
}

function need(value: unknown, re: RegExp, name: string): string {
  if (typeof value !== 'string' || !re.test(value)) throw new Refused(400, `${name} is not valid`)
  return value
}

export function parse(slug: string, text: string): Omit<Template, 'text'> {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let i = 0
  let title = ''
  if (lines[0]?.trim() === '---') {
    const close = lines.findIndex((l, n) => n > 0 && (l.trim() === '---' || l.trim() === '...'))
    if (close > 0) {
      for (const l of lines.slice(1, close)) {
        const m = /^title:\s*(.+?)\s*$/.exec(l)
        if (m) title = m[1]!.replace(/^(['"])(.*)\1$/, '$2')
      }
      i = close + 1
    }
  }
  let section: string | null = null
  const steps: Step[] = []
  for (const line of lines.slice(i)) {
    const heading = /^#{1,3}\s+(.+?)\s*$/.exec(line)
    if (heading) {
      if (line.startsWith('# ') && !title) title = heading[1]!
      else section = heading[1]!
      continue
    }
    const item = /^\s*[-*]\s+\[[ xX]\]\s+(.+?)\s*$/.exec(line)
    if (item) {
      const words = item[1]!
      const min = /\s*\((\d{1,3})\s*min\)\s*$/.exec(words)
      steps.push({ id: `s${steps.length + 1}`, text: min ? words.slice(0, min.index) : words, section, minutes: min ? Number(min[1]) : null })
    }
  }
  const total = steps.reduce((a, s) => a + (s.minutes ?? 0), 0)
  return { slug, title: title || slug, steps, minutes: total || null }
}

function sortByAt(rows: Row[]): Row[] {
  return rows.map((r, i) => ({ r, i })).sort((a, b) => String(a.r['at']).localeCompare(String(b.r['at'])) || String(a.r['by']).localeCompare(String(b.r['by'])) || a.i - b.i).map(x => x.r)
}

function rosterOf(s: LabState): Map<string, Omit<RosterRow, 'identity'>> {
  const out = new Map<string, Omit<RosterRow, 'identity'>>()
  for (const e of sortByAt(s.roster)) {
    const code = String(e['code'])
    const status = e['status'] as RosterStatus
    const row = out.get(code) ?? { code, status, at: null, by: '', group: null, slot: null, counted: false, history: [] }
    row.status = status
    row.at = String(e['at'])
    row.by = String(e['by'])
    if (typeof e['group'] === 'string') row.group = e['group']
    row.slot = status === 'scheduled' && e['slot'] ? e['slot'] as RosterRow['slot'] : null
    row.counted = row.counted || COUNTED.includes(status)
    row.history.push({ status, at: String(e['at']), by: String(e['by']), ...(typeof e['note'] === 'string' ? { note: e['note'] } : {}) })
    out.set(code, row)
  }
  return out
}

function runState(id: string, rows: Row[]): Run | null {
  const start = rows.find(r => r['kind'] === 'start')
  if (!start) return null
  const steps = (start['steps'] as Step[]) ?? []
  const checked: Record<string, string> = {}
  const timers: Run['timers'] = {}
  const notes: Run['notes'] = []
  const deviations: Run['deviations'] = []
  let ended: Run['ended'] = null
  for (const r of rows) {
    const step = String(r['step'])
    switch (r['kind']) {
      case 'check': checked[step] = String(r['at']); break
      case 'uncheck': delete checked[step]; break
      case 'note': notes.push({ at: String(r['at']), text: String(r['text']), step: (r['step'] as string) ?? null }); break
      case 'deviation': deviations.push({ at: String(r['at']), text: String(r['text']), step: (r['step'] as string) ?? null }); break
      case 'timer': {
        const t = timers[step] ?? { started: null, stopped: null }
        if (r['action'] === 'start') { t.started = String(r['at']); t.stopped = null } else t.stopped = String(r['at'])
        timers[step] = t
        break
      }
      case 'end': ended = { at: String(r['at']), outcome: (r['outcome'] as string) ?? null }; break
    }
  }
  return {
    id, code: String(start['code']), template: String(start['template']), title: String(start['title']), by: String(start['by']),
    started: String(start['at']), ended, steps, checked, timers, notes, deviations,
    done: steps.filter(s => s.id in checked).length, total: steps.length,
  }
}

function activeBookings(s: LabState): Booking[] {
  const found = new Map<string, Booking>()
  for (const r of sortByAt(s.bookings)) {
    const id = String(r['id'])
    if (r['cancel']) {
      if (found.get(id)?.by === r['by']) found.delete(id)
      continue
    }
    found.set(id, {
      id, resource: String(r['resource']), start: String(r['start']), end: String(r['end']), by: String(r['by']),
      project: (r['project'] as string) ?? null, purpose: (r['purpose'] as string) ?? null,
      kind: (r['kind'] as Booking['kind']) ?? 'booking', conflict: false, mine: r['by'] === ME,
    })
  }
  return [...found.values()].sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id))
}

export function clashes(list: Booking[]): Clash[] {
  const out: Clash[] = []
  const by = new Map<string, Booking[]>()
  for (const b of list) by.set(b.resource, [...(by.get(b.resource) ?? []), b])
  for (const [resource, rows] of by) {
    rows.sort((a, b) => a.start.localeCompare(b.start))
    rows.forEach((a, i) => {
      for (const b of rows.slice(i + 1)) {
        if (b.start >= a.end) break
        out.push({ resource, ids: [a.id, b.id], start: a.start > b.start ? a.start : b.start, end: a.end < b.end ? a.end : b.end })
      }
    })
  }
  return out
}

function matrixOf(s: LabState): Record<string, Record<string, SignOff>> {
  const out: Record<string, Record<string, SignOff>> = {}
  const known = new Set(s.config.competences.map(c => c['id']))
  for (const r of sortByAt(s.competence)) {
    if (!known.has(r['competence']) || r['who'] === r['by']) continue
    const who = String(r['who'])
    out[who] = { ...out[who], [String(r['competence'])]: { granted: !!r['granted'], by: String(r['by']), at: String(r['at']) } }
  }
  return out
}

function dayNum(iso: string): number {
  return Date.parse(`${iso.slice(0, 10)}T12:00:00Z`) / 86400000
}

function gateOf(today: string) {
  return { open: true, state: 'approved', reason: 'approved', expires: isoDay(today, 180), approval_id: 'EC-2026-014', ai_processing: 'none' }
}

export class LabMock {
  constructor(private readonly fx: Fixtures, private readonly today: string, private readonly emit: (e: Record<string, unknown>) => void) {}

  private get s(): LabState {
    return stateOf(this.fx, this.today)
  }

  private now(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  }

  private hive(level: unknown): string {
    if (level === undefined || level === null || level === HIVE) return HIVE
    if (level === 'project' || level === 'flowie') throw new Refused(400, 'resources and bookings live in a hive: name a level hive:{key}')
    throw new Refused(404, `no level ${String(level)} here`)
  }

  private pending(level: string, files: string[]): { sync: 'pending'; needs_push: true } {
    const repo = this.fx.sync.find(r => r.level === level)
    if (repo) repo.pending = [...new Set([...repo.pending, ...files])].sort()
    this.emit({ type: 'lab', level, changed: files })
    return { sync: 'pending', needs_push: true }
  }

  private local(files: string[]): { sync: 'local'; needs_push: false } {
    this.emit({ type: 'lab', level: 'project', changed: files })
    return { sync: 'local', needs_push: false }
  }

  handle(method: string, path: string, q: URLSearchParams, data: Row, screen: boolean): MockResponse {
    try {
      if (method === 'POST' && screen) {
        throw new Refused(403, path.includes('identity') ? 'identities never show on a shared screen' : 'not on a shared screen')
      }
      const out = this.route(`${method} ${path}`, q, data, screen)
      return out ?? err(404, `no route ${path}`)
    } catch (e) {
      if (e instanceof Refused) return err(e.status, e.message, e.finding)
      throw e
    }
  }

  private route(route: string, q: URLSearchParams, d: Row, screen: boolean): MockResponse | null {
    const s = this.s
    switch (route) {
      case 'GET /api/lab': return ok(this.overview(screen))
      case 'GET /api/lab/template': {
        const slug = need(q.get('slug'), SLUG_RE, 'slug')
        const text = s.templates[slug]
        if (text === undefined) throw new Refused(404, `no session template ${slug}`)
        return ok({ ...parse(slug, text), text })
      }
      case 'POST /api/lab/template': {
        const slug = need(d['slug'], SLUG_RE, 'slug')
        const text = d['text']
        if (typeof text !== 'string' || !text.trim() || text.length > 32 * 1024) throw new Refused(400, 'text must be the template\'s Markdown, at most 32 KB')
        const parsed = parse(slug, text)
        if (!parsed.steps.length) throw new Refused(400, 'a session template needs at least one checklist step (- [ ] …)')
        s.templates[slug] = text
        return ok({ ...parsed, ...this.local([`experiment/session-templates/${slug}.md`]) })
      }
      case 'GET /api/lab/run': {
        const id = need(q.get('id'), RUN_RE, 'id')
        const run = runState(id, s.runs[id] ?? [])
        if (!run) throw new Refused(404, `no run ${id}`)
        return ok(run)
      }
      case 'POST /api/lab/run/start': return ok(this.startRun(d))
      case 'POST /api/lab/run/log': return ok(this.logRun(d))
      case 'POST /api/lab/roster': {
        const code = codeOf(d['code'])
        const status = d['status'] as RosterStatus
        if (!STATUSES.includes(status)) throw new Refused(400, `status is one of ${STATUSES.join(', ')}`)
        const group = d['group']
        if (group !== undefined && group !== null && !(typeof group === 'string' && ID_RE.test(group))) throw new Refused(400, 'group is a short id (a-z, 0-9, -)')
        let slot: Row | null = null
        if (d['start'] || d['end']) {
          if (status !== 'scheduled') throw new Refused(400, 'a slot goes with status scheduled')
          const start = need(d['start'], STAMP_RE, 'start'), end = need(d['end'], STAMP_RE, 'end')
          if (!(start < end)) throw new Refused(400, 'end must be after start, within 14 days')
          slot = { start, end }
        }
        return ok(this.rosterEvent(code, status, { group: group ?? null, note: oneLine(d['note'], 'note', 200), slot }))
      }
      case 'GET /api/lab/identity':
        if (screen) throw new Refused(403, 'identities never show on a shared screen')
        return ok({ codes: { ...s.identity }, where: '~/.neuroflow/private/participants/ (this machine only)' })
      case 'POST /api/lab/identity': {
        const code = codeOf(d['code'])
        const label = oneLine(d['label'], 'label', 80)
        if (label) s.identity[code] = label
        else delete s.identity[code]
        return ok({ code, stored: !!label, sync: 'local', needs_push: false })
      }
      case 'GET /api/lab/hive': return ok(this.hiveView(q))
      case 'POST /api/lab/book': return ok(this.book(d))
      case 'POST /api/lab/book/cancel': {
        const level = this.hive(d['level'])
        const id = need(d['id'], /^b-[a-z0-9]{10}$/, 'id')
        const found = activeBookings(s).find(b => b.id === id)
        if (!found) throw new Refused(404, `no active booking ${id}`)
        if (found.by !== ME) throw new Refused(403, `${id} is ${found.by}'s booking: only they cancel it`, 'not-yours')
        s.bookings.push({ at: this.now(), by: ME, id, cancel: true })
        const file = `app/bookings/${found.start.slice(0, 7)}/${ME}.jsonl`
        return ok({ id, ...this.pending(level, [file]), file })
      }
      case 'POST /api/lab/consumable': {
        const level = this.hive(d['level'])
        const item = need(d['item'], ID_RE, 'item')
        if (!s.config.consumables.some(c => c['id'] === item)) throw new Refused(404, `no consumable ${item}`)
        const delta = d['delta']
        if (typeof delta !== 'number' || !Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 10000) throw new Refused(400, 'delta is a whole number, not 0: negative for use, positive for a restock')
        s.consumables.push({ at: this.now(), by: ME, item, delta, note: oneLine(d['note'], 'note', 200) })
        const file = `app/consumables/${ME}.jsonl`
        return ok({ ...this.pending(level, [file]), file })
      }
      case 'POST /api/lab/competence': {
        const level = this.hive(d['level'])
        const who = need(d['who'], /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/, 'who')
        const competence = need(d['competence'], ID_RE, 'competence')
        if (!s.config.competences.some(c => c['id'] === competence)) throw new Refused(404, `no competence ${competence}`)
        if (who === ME) throw new Refused(409, 'a sign-off comes from someone else: nobody signs themselves off', 'self')
        if (typeof d['granted'] !== 'boolean') throw new Refused(400, 'granted is true or false')
        s.competence.push({ at: this.now(), by: ME, who, competence, granted: d['granted'] })
        const file = `app/competence/${ME}.jsonl`
        return ok({ ...this.pending(level, [file]), file })
      }
      case 'POST /api/lab/onboarding': {
        const level = this.hive(d['level'])
        const pathId = need(d['path'], ID_RE, 'path'), step = need(d['step'], ID_RE, 'step')
        const found = s.config.onboarding.find(p => p['id'] === pathId)
        if (!found || !(found['steps'] as Row[]).some(x => x['id'] === step)) throw new Refused(404, `no onboarding step ${pathId}/${step}`)
        if (typeof d['done'] !== 'boolean') throw new Refused(400, 'done is true or false')
        s.onboarding.push({ at: this.now(), by: ME, path: pathId, step, done: d['done'] })
        const file = `app/onboarding/${ME}.jsonl`
        return ok({ ...this.pending(level, [file]), file })
      }
      case 'POST /api/lab/resources': {
        const level = this.hive(d['level'])
        const keys = (['resources', 'consumables', 'competences', 'onboarding', 'leaving'] as const).filter(k => k in d)
        if (!keys.length) throw new Refused(400, 'name at least one of resources, consumables, competences, onboarding, leaving')
        for (const k of keys) {
          if (!Array.isArray(d[k])) throw new Refused(400, `${k} must be a list of at most 200 entries`)
          s.config[k] = d[k] as Row[]
        }
        return ok({ changed: [...keys].sort(), ...this.pending(level, ['app/resources.json']) })
      }
      default: return null
    }
  }

  private overview(screen: boolean): LabOverview {
    const s = this.s
    const rows = [...rosterOf(s).values()].sort((a, b) => a.code.localeCompare(b.code))
    const counted = rows.filter(r => r.counted).length
    return {
      handle: ME, screen, hives: [{ key: HIVE, name: 'Example Lab' }],
      project: {
        name: this.fx.context.project?.name ?? 'oddball-eeg',
        gate: gateOf(this.today),
        cap: {
          cap: 40, counted, left: 40 - counted,
          history: [
            { cap: 40, from: 32, at: isoDay(this.today, -60), approval_id: 'EC-2026-014-A1', commit: 'a1b2c3d' },
            { cap: 32, from: null, at: isoDay(this.today, -200), approval_id: 'EC-2026-014', commit: '9f8e7d6' },
          ],
        },
        templates: Object.keys(s.templates).sort().map(slug => {
          const t = parse(slug, s.templates[slug]!)
          return { slug, title: t.title, steps: t.steps.length, minutes: t.minutes }
        }),
        roster: rows.map(r => ({ ...r, history: r.history.slice(-6), identity: screen ? null : r.code in s.identity })),
        runs: Object.keys(s.runs).sort().reverse().map(id => {
          const r = runState(id, s.runs[id]!)!
          return { id, code: r.code, template: r.template, title: r.title, by: r.by, started: r.started, ended: r.ended, done: r.done, total: r.total, deviations: r.deviations.length }
        }),
      },
    }
  }

  private rosterEvent(code: string, status: RosterStatus, extra: Row): { code: string; status: RosterStatus; sync: 'local'; needs_push: false } {
    const rows = rosterOf(this.s)
    if (status === 'consented' || status === 'completed') {
      const counted = [...rows.values()].filter(r => r.counted).length
      if (!rows.get(code)?.counted && counted >= 40) throw new Refused(409, `the approval allows 40 participants and ${counted} have consented: /neuroflow:ethics records an amendment first`, 'cap')
    }
    const row: Row = { at: this.now(), code, status, by: ME }
    for (const [k, v] of Object.entries(extra)) if (v !== null && v !== undefined) row[k] = v
    this.s.roster.push(row)
    return { code, status, ...this.local([`experiment/roster/${ME}.jsonl`]) }
  }

  private startRun(d: Row): Run & { sync: 'local'; needs_push: false } {
    const s = this.s
    const slug = need(d['template'], SLUG_RE, 'template')
    const code = codeOf(d['code'])
    const text = s.templates[slug]
    if (text === undefined) throw new Refused(404, `no session template ${slug}`)
    const row = rosterOf(s).get(code)
    if (!row) throw new Refused(409, `${code} is not on the roster: add the code first`, 'roster')
    if (ENDED.includes(row.status)) throw new Refused(409, `${code} is ${row.status}: no new run`, 'roster')
    const base = `${this.today.replace(/-/g, '')}-${code}-${slug}`
    let id = base
    for (let n = 2; s.runs[id]; n++) id = `${base}-${n}`
    const t = parse(slug, text)
    s.runs[id] = [{ kind: 'start', at: this.now(), by: ME, template: slug, title: t.title, code, steps: t.steps }]
    return { ...runState(id, s.runs[id]!)!, ...this.local([`experiment/runs/${id}.jsonl`]) }
  }

  private logRun(d: Row): Run & { sync: 'local'; needs_push: false } {
    const s = this.s
    const id = need(d['id'], RUN_RE, 'id')
    const rows = s.runs[id]
    const state = rows ? runState(id, rows) : null
    if (!rows || !state) throw new Refused(404, `no run ${id}`)
    if (state.ended) throw new Refused(409, 'this run has ended: its log is closed', 'ended')
    const kind = d['kind']
    if (!['check', 'uncheck', 'note', 'deviation', 'timer', 'end'].includes(String(kind))) throw new Refused(400, 'kind is one of check, uncheck, note, deviation, timer, end')
    const row: Row = { kind, at: this.now(), by: ME }
    const step = d['step']
    if ((step !== undefined && step !== null) || ['check', 'uncheck', 'timer'].includes(String(kind))) {
      if (!state.steps.some(x => x.id === step)) throw new Refused(400, 'step is not a step of this run')
      row['step'] = step
    }
    if (kind === 'note' || kind === 'deviation') row['text'] = oneLine(d['text'], 'text', 500, true)
    if (kind === 'timer') {
      if (d['action'] !== 'start' && d['action'] !== 'stop') throw new Refused(400, 'a timer action is start or stop')
      row['action'] = d['action']
    }
    let outcome: string | null = null
    if (kind === 'end') {
      outcome = (d['outcome'] as string | null | undefined) ?? null
      if (outcome !== null && !['completed', 'no-show', 'withdrawn'].includes(outcome)) throw new Refused(400, 'outcome is one of completed, no-show, withdrawn')
      row['outcome'] = outcome
    }
    rows.push(row)
    if (outcome) this.rosterEvent(state.code, outcome as RosterStatus, { run: id })
    return { ...runState(id, rows)!, ...this.local([`experiment/runs/${id}.jsonl`]) }
  }

  private hiveView(q: URLSearchParams): LabHive {
    const s = this.s
    const level = this.hive(q.get('level'))
    const from = q.get('from') ?? isoDay(this.today, -7)
    const to = q.get('to') ?? isoDay(this.today, 56)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw new Refused(400, 'the window is from ≤ to, at most a year')
    const all = activeBookings(s)
    const clash = clashes(all)
    const flagged = new Set(clash.flatMap(c => c.ids))
    const hi = isoDay(to, 1)
    const grid = matrixOf(s)
    const labels = Object.fromEntries(s.config.competences.map(c => [String(c['id']), String(c['label'] ?? c['id'])]))
    const mine = new Map<string, boolean>()
    for (const r of sortByAt(s.onboarding)) if (r['by'] === ME) mine.set(`${String(r['path'])}/${String(r['step'])}`, !!r['done'])
    const onboarding: OnboardingPath[] = s.config.onboarding.map(p => ({
      id: String(p['id']), title: String(p['title'] ?? p['id']),
      steps: (p['steps'] as Row[]).map(x => ({ id: String(x['id']), title: String(x['title'] ?? x['id']), competence: (x['competence'] as string) ?? null, done: !!mine.get(`${String(p['id'])}/${String(x['id'])}`) })),
    }))
    const used = new Map<string, number>()
    for (const r of s.consumables) used.set(String(r['item']), (used.get(String(r['item'])) ?? 0) + Number(r['delta']))
    const departures: Departure[] = []
    for (const e of s.config.leaving) {
      const who = String(e['handle'])
      const days = Math.round(dayNum(String(e['date'])) - dayNum(this.today))
      if (days < 0 || days > 90) continue
      const tasks = Object.entries(this.fx.boards).filter(([key]) => key === level || key === 'project')
        .flatMap(([key, board]) => board.cards.filter(c => c.owner === who && !['done', 'archive'].includes(c.column)).map(c => ({ level: key, slug: c.slug, title: c.title, due: c.due ?? null })))
      const sole = Object.keys(labels).filter(comp => {
        const holders = Object.entries(grid).filter(([, comps]) => comps[comp]?.granted).map(([p]) => p)
        return holders.length === 1 && holders[0] === who
      }).map(c => labels[c]!)
      const keeps = s.config.resources.filter(r => r['keeper'] === who).map(r => String(r['name'] ?? r['id']))
      departures.push({ handle: who, date: String(e['date']), days, tasks, sole, keeps })
    }
    const people = [...new Set([...s.members, ...Object.keys(grid), ...s.config.leaving.map(e => String(e['handle']))])].sort()
    return {
      level, name: 'Example Lab', handle: ME, from, to,
      resources: s.config.resources.map(r => ({ id: String(r['id']), name: String(r['name'] ?? r['id']), kind: (r['kind'] as string) ?? null, needs: (r['needs'] as string[]) ?? [], keeper: (r['keeper'] as string) ?? null })),
      bookings: all.filter(b => b.end > from && b.start < hi).map(b => ({ ...b, conflict: flagged.has(b.id) })),
      conflicts: clash.filter(c => c.end > from && c.start < hi),
      consumables: s.config.consumables.map(c => {
        const stock = Number(c['start'] ?? 0) + (used.get(String(c['id'])) ?? 0)
        const low = typeof c['low'] === 'number' ? c['low'] : null
        return { id: String(c['id']), name: String(c['name'] ?? c['id']), unit: (c['unit'] as string) ?? null, stock, low, is_low: low !== null && stock <= low }
      }),
      competences: s.config.competences.map(c => ({ id: String(c['id']), label: String(c['label'] ?? c['id']) })),
      people, matrix: grid, onboarding, departures: departures.sort((a, b) => a.days - b.days),
    }
  }

  private book(d: Row): Record<string, unknown> {
    const s = this.s
    const level = this.hive(d['level'])
    const rid = need(d['resource'], ID_RE, 'resource')
    const resource = s.config.resources.find(r => r['id'] === rid)
    if (!resource) throw new Refused(404, `no resource ${rid} in Example Lab's app/resources.json`)
    const start = need(d['start'], STAMP_RE, 'start'), end = need(d['end'], STAMP_RE, 'end')
    if (!(start < end) || dayNum(end) - dayNum(start) > 14) throw new Refused(400, 'end must be after start, within 14 days')
    const mine = matrixOf(s)[ME] ?? {}
    const missing = ((resource['needs'] as string[]) ?? []).filter(n => !mine[n]?.granted)
    if (missing.length) throw new Refused(409, `${rid} needs a sign-off you do not have yet: ${missing.join(', ')}`, 'competence')
    const overlap = activeBookings(s).find(b => b.resource === rid && b.start < end && b.end > start)
    if (overlap) throw new Refused(409, `${rid} is booked ${overlap.start}–${overlap.end.slice(11)} by ${overlap.by}`, 'double-booking')
    let code: string | null = null
    if (d['code'] !== undefined && d['code'] !== null) {
      code = codeOf(d['code'])
      const row = rosterOf(s).get(code)
      if (row && ENDED.includes(row.status)) throw new Refused(409, `${code} is ${row.status}: no new slot`, 'roster')
    }
    const id = `b-${(0x5a1700000 + s.bookings.length * 7919).toString(36).padStart(10, '0').slice(-10)}`
    const row: Row = { id, at: this.now(), by: ME, resource: rid, start, end, kind: code ? 'session' : 'booking' }
    const project = code ? this.fx.context.project?.name ?? null : oneLine(d['project'], 'project', 80)
    if (project) row['project'] = project
    const purpose = oneLine(d['purpose'], 'purpose', 120)
    if (purpose) row['purpose'] = purpose
    s.bookings.push(row)
    const file = `app/bookings/${start.slice(0, 7)}/${ME}.jsonl`
    const out: Record<string, unknown> = { id, level, ...this.pending(level, [file]), file }
    if (code) out['roster'] = this.rosterEvent(code, 'scheduled', { slot: { booking: id, hive: level, resource: rid, start, end } })
    return out
  }
}

/** The lab's answer to one request, or null when the path is not a lab route. */
export function labRoute(fx: Fixtures, today: string, emit: (e: Record<string, unknown>) => void, method: string, path: string, q: URLSearchParams, data: Row, screen: boolean): MockResponse | null {
  if (path !== '/api/lab' && !path.startsWith('/api/lab/')) return null
  return new LabMock(fx, today, emit).handle(method, path, q, data, screen)
}
