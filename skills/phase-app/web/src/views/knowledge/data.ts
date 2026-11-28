// The knowledge area's read model (A7): its routes (skills/phase-app/scripts/app_area_knowledge.py) and
// the core ones it reads (/api/wiki, /api/wiki/page, /api/search, /api/glia), key for key as the server
// sends them. The mock (src/mock/knowledge.ts) answers the same shapes.

import { describeError, postJson } from '../../api/client'
import type { GliaStatus } from '../../api/types'
import { invalidate, query, type Query } from '../../store/query'
import { toast } from '../../store/toasts'

const enc = encodeURIComponent

// ── wiki ──────────────────────────────────────────────────────────────────────────────────────
export interface WikiPage {
  path: string
  title: string
  links: string[]
  updated: string
  bytes: number
}
export interface Wiki { level: string; pages: WikiPage[] }
export interface WikiPageBody { level: string; path: string; frontmatter: Record<string, unknown>; body: string; links: string[] }

export interface ReviewCard {
  file: string
  title: string
  type: string
  evidence: string | null
  captured: string | null
  by: string | null
  status: 'pending' | 'accepted' | 'skipped'
  body: string
}
export interface Review {
  level: string
  consolidates: boolean
  mark: string | null
  since: { decisions: number; sessions: number; oldest: string | null } | null
  due: string | null
  cards: ReviewCard[]
  draft_queue?: boolean
  note?: string
  commands?: { consolidate: string; draft: string | null }
}

// ── search (recall.py) ────────────────────────────────────────────────────────────────────────
export interface Hit {
  level: string
  tier: string
  path: string
  line: number
  heading: string
  score: number
  snippet: string
}
export interface SearchResult { query: string; scope: string; hits: Hit[]; ms: number }

// ── decisions ─────────────────────────────────────────────────────────────────────────────────
export type Who = 'person' | 'model-approved' | 'model'
export interface Entry {
  phase: string
  statement: string
  source: string | null
  reasoning: string | null
  at: string | null
  drafted_by: 'model' | 'mod' | null
  approved_by: 'person' | null
  who: Who
}
export interface Attribution { person: number; model_approved: number; model: number }
export interface Decisions {
  phase: string | null
  entries: Entry[]
  total: number
  phases: { id: string; count: number }[]
  attribution: Attribution
}

// ── paper ─────────────────────────────────────────────────────────────────────────────────────
export interface Citation {
  doi: string
  status: 'ok' | 'flag' | 'note' | 'unchecked'
  label: string
  title: string | null
  year: string | null
  container: string | null
  checked_at: string | null
  age_days: number | null
  notices: string[]
}
export interface XrayFile {
  file: string
  manuscript: string
  date: string
  findings: number
  red_open: number
  orange_open: number
  open: number
  accepted: number
  rejected: number
  by_model: number
  by_script: number
}
export interface XrayFinding {
  id: string
  scope?: string
  sentence?: string
  line?: number
  severity?: string
  area?: number
  basis?: string
  finding?: string
  fix?: string
  status?: string
  reason?: string
}
export interface Paper {
  auto: boolean
  skeleton: { exists: boolean; synced: string | null; open_slots: string[]; frozen: boolean }
  ledger: { keys: number; final: number; rows: { key: string; value: string; source: string; date: string; status: string }[] }
  gaps: { gap: string; item: string; fill: string }[]
  citations: Citation[]
  attribution: {
    decisions: Attribution
    facts: { final_by_person: number; draft: number }
    ai_use_statement: boolean
    xray?: { by_model: number; by_script: number; accepted: number; rejected: number } | null
  }
  xray: { files: XrayFile[]; findings: XrayFinding[] } | null
  commands: { sync: string; status: string; xray: string }
}

// ── figures ───────────────────────────────────────────────────────────────────────────────────
export interface Figure {
  path: string
  state: 'match' | 'changed' | 'missing' | 'not-hashed'
  record: string
  script: string | null
  finished_at: string | null
  status: string | null
  commit: string | null
  dirty: boolean | null
  notes: { finding: string; kind: string; status: string }[]
}
export interface Figures { figures: Figure[]; records: number; checked: string; test: string }

// ── integrity ─────────────────────────────────────────────────────────────────────────────────
export interface Integrity {
  ethics: {
    status: string | null
    approval_id: string | null
    expires: string | null
    ai_processing: string | null
    set_by: string | null
    set_at: string | null
    effective: string | null
    ai_effective: string | null
    days_left?: number | null
  }
  preregistration: {
    status: string | null
    frozen_at: string | null
    registry: string | null
    doi: string | null
    planned_n: string | null
    set_by: string | null
    verify: {
      files: { path: string; ok: boolean; expected: string; actual: string | null }[]
      findings: { kind: string; path: string; detail: string }[]
      error: string | null
      test: string
      checked: string
    }
    deviations: string[]
  }
  raw_data: { folders: { path: string; declared: boolean; exists: boolean }[]; ai_processing: string | null; rule: string }
  commands: Record<string, string>
}

// ── finance ───────────────────────────────────────────────────────────────────────────────────
export interface Total { grant?: string; category?: string; budget_line?: string; currency: string; total: string }
export interface Finance {
  local_only: true
  note: string
  command: string
  files: string[]
  rows: number
  totals: { by_grant: Total[]; by_grant_category: Total[]; by_grant_budget_line: Total[] } | null
  budget: { grant: string; budget_line: string; currency: string; budget: string | null; spent: string; remaining: string | null; overspent: boolean }[] | null
  budget_file?: string | null
  findings: { file?: string; line?: number; message: string }[]
  test?: string
}

// ── release readiness, DOIs, opt-ins ──────────────────────────────────────────────────────────
export interface Check { id: string; label: string; state: 'ok' | 'warn' | 'fail' | 'info'; detail: string; fix: string | null }
export interface Doi { kind: string; doi: string; where: string; check: string; checked_at: string | null }
export interface Release { checks: Check[]; dois: Doi[]; checked: string; note: string }
export interface OptIn {
  id: string
  label: string
  what: string
  network: string | null
  run: 'app' | 'bridge'
  command?: string
  on: boolean
}
export interface OptIns { items: OptIn[]; screen: boolean; flowie: boolean; note: string }

// ── glia ──────────────────────────────────────────────────────────────────────────────────────
export interface GliaRun {
  at: string
  ts: number
  rule: string
  unit: string
  status: string
  minutes: number | null
  usd: number | null
  turns: number | null
  error: string | null
}
export interface GliaDay {
  now: string
  now_ts: number
  runs: GliaRun[]
  schedule: { rule: string; at: string; ts: number; enabled: boolean }[]
  usage_24h: { runs: number; turns: number; tokens: number; usd: number; minutes: number; failed: number }
}
export interface GliaLimit {
  metric: string
  max: number
  per: string
  scope: string
  on_hit: string
  source: string
  rule: string | null
  used: number | null
  hit: boolean
}
/** /api/glia (glia.py status --json) with the parts the glia view reads beyond the Health view. */
export type GliaFull = GliaStatus & {
  set_up?: boolean
  host?: string | null
  machine_paused?: string | null
  project_paused?: string | null
  limits?: GliaLimit[]
  queue?: { rule: string; unit: string; ready: boolean; settles?: string | null }[]
  settling?: number
  since_seen?: { done: number; failed: number; usd: number }
  rule_errors?: string[]
  usage_wait_until?: string | null
  auth?: { logged_in?: boolean; expires_at?: string; expiring?: boolean }
}
export interface GliaRule {
  id: string
  rule: Record<string, unknown>
  file_limits: unknown[]
  sha256: string
  approved: boolean
  approved_hash: string | null
  errors: string[]
}

export const kapi = {
  wiki: (level: string): Query<Wiki> => query(`/api/wiki?level=${enc(level)}`),
  page: (level: string, path: string): Query<WikiPageBody> => query(`/api/wiki/page?level=${enc(level)}&path=${enc(path)}`),
  review: (level: string): Query<Review> => query(`/api/wiki/review?level=${enc(level)}`),
  search: (q: string, scope: string): Query<SearchResult> => query(`/api/search?q=${enc(q)}&scope=${enc(scope)}`),
  decisions: (): Query<Decisions> => query('/api/knowledge/decisions'),
  paper: (): Query<Paper> => query('/api/knowledge/paper'),
  figures: (): Query<Figures> => query('/api/knowledge/figures'),
  integrity: (): Query<Integrity> => query('/api/knowledge/integrity'),
  finance: (): Query<Finance> => query('/api/knowledge/finance'),
  release: (): Query<Release> => query('/api/knowledge/release'),
  optins: (): Query<OptIns> => query('/api/knowledge/optins'),
  glia: (): Query<GliaFull> => query('/api/glia'),
  gliaDay: (): Query<GliaDay> => query('/api/glia/day'),
  gliaRule: (id: string): Query<GliaRule> => query(`/api/glia/rule?id=${enc(id)}`),
}

/** A write of this area: the answer, or a toast that says what went wrong (null). */
export async function write<T>(path: string, body: unknown, done?: string): Promise<T | null> {
  try {
    const result = await postJson<T>(path, body)
    if (done) toast(done)
    return result
  } catch (error) {
    toast(`${done ? `${done.replace(/\.$/, '')}: failed` : 'Failed'}: ${describeError(error)}`, { kind: 'error' })
    return null
  }
}

/** What an SSE event means for this area's cached reads. */
export function refreshAfter(type: string): void {
  if (type === 'wiki') {
    invalidate('/api/wiki')
  } else if (type === 'glia') {
    invalidate('/api/glia/') // the day and the rules; /api/glia itself the core handler rereads
  } else if (type === 'project') {
    invalidate('/api/knowledge')
    invalidate('/api/wiki/review')
  } else if (type === 'settings') {
    invalidate('/api/knowledge/optins')
  }
}
