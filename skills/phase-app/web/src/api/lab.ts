// Lab operations (A8): the shapes of skills/phase-app/scripts/app_area_lab.py's routes, one query per
// read and one function per write. Participants appear by code only; the identity key is read from
// this machine only (GET /api/lab/identity), never on a shared screen and never in the overview.

import { postJson } from './client'
import { query, type Query } from '../store/query'

export type WriteSync = 'local' | 'private' | 'live' | 'pending' | 'none'
export interface Written { sync: WriteSync; needs_push: boolean }

export type RosterStatus = 'scheduled' | 'consented' | 'completed' | 'no-show' | 'withdrawn' | 'excluded'
export const ROSTER_STATUSES: RosterStatus[] = ['scheduled', 'consented', 'completed', 'no-show', 'withdrawn', 'excluded']

export interface Gate {
  open: boolean
  /** approved | none | pending | expired | withdrawn | unconfirmed | not-applicable */
  state: string
  reason: string
  expires: string | null
  approval_id?: string | null
  ai_processing: string
}

export interface CapChange { cap: number | null; from: number | null; at: string | null; approval_id?: string | null; commit: string | null }
export interface Cap { cap: number | null; counted: number; left: number | null; history: CapChange[] }

export interface TemplateInfo { slug: string; title: string; steps: number; minutes: number | null }
export interface Step { id: string; text: string; section: string | null; minutes: number | null }
export interface Template { slug: string; title: string; steps: Step[]; minutes: number | null; text: string }

export interface Slot { booking?: string; hive?: string; resource?: string; start: string; end: string }
export interface RosterRow {
  code: string
  status: RosterStatus
  at: string | null
  by: string
  group: string | null
  slot: Slot | null
  counted: boolean
  history: { status: RosterStatus; at: string | null; by: string; note?: string }[]
  /** whether this machine holds an identity for the code (null on a shared screen) */
  identity: boolean | null
}

export interface RunSummary {
  id: string; code: string; template: string; title: string; by: string; started: string
  ended: { at: string; outcome: string | null } | null; done: number; total: number; deviations: number
}
export interface RunNote { at: string; text: string; step?: string | null }
export interface Run extends Omit<RunSummary, 'deviations'> {
  steps: Step[]
  checked: Record<string, string>
  timers: Record<string, { started: string | null; stopped: string | null }>
  notes: RunNote[]
  deviations: RunNote[]
}

export interface LabProject {
  name: string
  gate: Gate
  cap: Cap
  templates: TemplateInfo[]
  roster: RosterRow[]
  runs: RunSummary[]
}
export interface LabOverview {
  handle: string | null
  screen: boolean
  hives: { key: string; name: string }[]
  project: LabProject | null
}

export interface Resource { id: string; name: string; kind?: string | null; needs: string[]; keeper?: string | null }
export interface Booking {
  id: string; resource: string; start: string; end: string; by: string; project?: string | null
  purpose?: string | null; kind: 'booking' | 'session'; conflict: boolean; mine: boolean
}
export interface Clash { resource: string; ids: string[]; start: string; end: string }
export interface Consumable { id: string; name: string; unit?: string | null; stock: number; low: number | null; is_low: boolean }
export interface Competence { id: string; label: string }
export interface SignOff { granted: boolean; by: string; at: string }
export interface OnboardingPath { id: string; title: string; steps: { id: string; title: string; competence?: string | null; done: boolean }[] }
export interface Departure {
  handle: string; date: string; days: number
  tasks: { level: string; slug: string; title: string; due: string | null }[]
  sole: string[]; keeps: string[]
}
export interface LabHive {
  level: string; name: string; handle: string | null; from: string; to: string
  resources: Resource[]; bookings: Booking[]; conflicts: Clash[]; consumables: Consumable[]
  competences: Competence[]; people: string[]; matrix: Record<string, Record<string, SignOff>>
  onboarding: OnboardingPath[]; departures: Departure[]
}

const enc = encodeURIComponent

export const lab = {
  overview: (): Query<LabOverview> => query('/api/lab'),
  hive: (level: string, from?: string, to?: string): Query<LabHive> =>
    query(`/api/lab/hive?level=${enc(level)}${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}`),
  run: (id: string): Query<Run> => query(`/api/lab/run?id=${enc(id)}`),
  template: (slug: string): Query<Template> => query(`/api/lab/template?slug=${enc(slug)}`),
  identity: (): Query<{ codes: Record<string, string>; where: string }> => query('/api/lab/identity'),
}

export const labWrite = {
  template: (slug: string, text: string) => postJson<Written & { slug: string }>('/api/lab/template', { slug, text }),
  startRun: (template: string, code: string) => postJson<Run & Written>('/api/lab/run/start', { template, code }),
  logRun: (id: string, entry: { kind: 'check' | 'uncheck' | 'note' | 'deviation' | 'timer' | 'end'; step?: string; text?: string; action?: 'start' | 'stop'; outcome?: string | null }) =>
    postJson<Run & Written>('/api/lab/run/log', { id, ...entry }),
  roster: (entry: { code: string; status: RosterStatus; group?: string | null; note?: string | null; start?: string; end?: string }) =>
    postJson<Written & { code: string; status: RosterStatus }>('/api/lab/roster', entry),
  identity: (code: string, label: string | null) => postJson<Written & { code: string; stored: boolean }>('/api/lab/identity', { code, label }),
  book: (entry: { level: string; resource: string; start: string; end: string; purpose?: string; code?: string }) =>
    postJson<Written & { id: string; level: string; file: string }>('/api/lab/book', entry),
  cancel: (level: string, id: string) => postJson<Written & { id: string }>('/api/lab/book/cancel', { level, id }),
  consumable: (level: string, item: string, delta: number, note?: string) => postJson<Written>('/api/lab/consumable', { level, item, delta, note }),
  competence: (level: string, who: string, competence: string, granted: boolean) => postJson<Written>('/api/lab/competence', { level, who, competence, granted }),
  onboarding: (level: string, path: string, step: string, done: boolean) => postJson<Written>('/api/lab/onboarding', { level, path, step, done }),
}
