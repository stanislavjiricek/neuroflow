// The mock of the knowledge area (A7): the routes of skills/phase-app/scripts/app_area_knowledge.py and
// the core reads the knowledge views use (/api/wiki, /api/wiki/page, /api/search), in the server's
// shapes, with the same guards: a shared screen never sees the review queue, finance or the X-ray;
// switching on an opt-in that reaches a network needs confirm; glia approve needs confirm.

import type { WireDecision } from '../api/wire'
import type { Fixtures } from './fixtures'
import { isoAt, isoDay } from './fixtures'

export interface KnowledgeReply {
  status: number
  json: unknown
}

interface Page { path: string; title: string; body: string }

const err = (status: number, error: string, finding?: string): KnowledgeReply => ({ status, json: finding ? { error, finding } : { error } })
const ok = (json: unknown): KnowledgeReply => ({ status: 200, json: JSON.parse(JSON.stringify(json)) as unknown })
const LINK = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g
const CARD = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]{0,80}\.md$/
const RULE = /^[a-z0-9][a-z0-9-]{0,62}$/

function wikis(): Record<string, Page[]> {
  return {
    project: [
      { path: 'index.md', title: 'Oddball EEG wiki', body: '# Oddball EEG wiki\n\nStart with [[concepts/p3b|the P3b]], then [[methods/filtering]] and [[methods/ica]].\n\n- Decisions: [[synthesis/preprocessing-choices]]\n- Open questions: [[questions/load-effect]]' },
      { path: 'concepts/p3b.md', title: 'P3b', body: '# P3b\n\nA positive deflection at about 300–500 ms over parietal sites, larger for rare targets.\n\nWe measure it at Pz, as the [[synthesis/preprocessing-choices|preprocessing choices]] fix.' },
      { path: 'concepts/oddball.md', title: 'Oddball paradigm', body: '# Oddball paradigm\n\nRare targets among frequent standards. See [[concepts/p3b]].' },
      { path: 'concepts/divided-attention.md', title: 'Divided attention', body: '# Divided attention\n\nTwo concurrent streams, auditory and visual. Related: [[questions/load-effect]].' },
      { path: 'methods/filtering.md', title: 'Filtering', body: '# Filtering\n\nBand-pass **0.1–40 Hz**; a `1 Hz` copy for ICA fitting only ([[methods/ica]]).\n\n```\nraw.filter(0.1, 40)\n```' },
      { path: 'methods/ica.md', title: 'ICA', body: '# ICA\n\n1. Fit on the 1 Hz copy\n2. Label components with the lab checklist\n3. Apply to the 0.1 Hz data\n\nSee [[methods/filtering]] and [[methods/epoch-rejection]].' },
      { path: 'methods/epoch-rejection.md', title: 'Epoch rejection', body: '# Epoch rejection\n\n150 µV peak to peak (see [[synthesis/preprocessing-choices]]).' },
      { path: 'synthesis/preprocessing-choices.md', title: 'Preprocessing choices', body: '# Preprocessing choices\n\n- ~~100 µV threshold~~ *superseded → 150 µV (source: reasoning/data-preprocess.jsonl)*\n- High-pass 0.1 Hz before ICA.\n\n> Each claim names its source.' },
      { path: 'questions/load-effect.md', title: 'Does load shrink the P3b?', body: '# Does load shrink the P3b?\n\nOpen. Depends on [[concepts/divided-attention]] and [[concepts/oddball]]; a [[methods/source-model]] page is planned.' },
    ],
    flowie: [
      { path: 'index.md', title: 'My wiki', body: '# My wiki\n\n[[methods/writing-routine]] · [[concepts/effect-sizes]]' },
      { path: 'methods/writing-routine.md', title: 'Writing routine', body: '# Writing routine\n\nTwo mornings a week, results first.' },
      { path: 'concepts/effect-sizes.md', title: 'Effect sizes', body: '# Effect sizes\n\nReport d with its interval. See [[methods/writing-routine]].' },
    ],
    'hive:example-lab': [
      { path: 'index.md', title: 'Example Lab wiki', body: '# Example Lab wiki\n\n[[methods/eeg-setup]] · [[methods/booking]] · [[concepts/onboarding]]' },
      { path: 'methods/eeg-setup.md', title: 'EEG setup', body: '# EEG setup\n\n64 channels, impedance under 10 kΩ. See [[methods/booking]].' },
      { path: 'methods/booking.md', title: 'Booking the lab', body: '# Booking the lab\n\nTwo-hour slots.' },
      { path: 'concepts/onboarding.md', title: 'Onboarding', body: '# Onboarding\n\nRead [[methods/eeg-setup]] first.' },
    ],
  }
}

export class KnowledgeMock {
  private pages: Record<string, Page[]> = {}
  private cards: { file: string; title: string; type: string; evidence: string; captured: string; by: string; status: string; body: string }[] = []
  private optins: Record<string, boolean> = {}
  private decisions: (WireDecision & { phase: string })[] = []
  private job = 0

  constructor(private fx: () => Fixtures, private today: string) {
    this.reset()
  }

  reset(): void {
    const day = (n: number) => isoDay(this.today, n)
    this.pages = wikis()
    this.optins = {}
    this.job = 0
    this.cards = [
      { file: `${day(-1)}-consolidate.md`, title: `Consolidation since ${day(-20)}`, type: 'consolidation', evidence: `sessions and reasoning since ${day(-20)}`,
        captured: `${day(-1)}T07:00`, by: 'glia', status: 'pending',
        body: '3 pages: 1 new, 2 updated; 1 claim superseded\n\n```diff\n+ ## Epoch rejection\n+ 150 µV peak to peak (source: reasoning/data-preprocess.jsonl)\n- 100 µV peak to peak\n```' },
      { file: `${day(-2)}-high-pass-before-ica.md`, title: 'High-pass before ICA', type: 'decision', evidence: 'reasoning/data-preprocess.jsonl',
        captured: `${day(-2)}T15:20`, by: 'mod', status: 'pending', body: 'A 1 Hz copy gives stable components; the 0.1 Hz data keeps the slow ERP components.' },
      { file: `${day(-9)}-keep-sub-13.md`, title: 'Keep sub-13', type: 'decision', evidence: 'reasoning/data.jsonl', captured: `${day(-9)}T11:00`, by: 'mod', status: 'skipped', body: 'Routine.' },
    ]
    const fx = this.fx()
    this.decisions = Object.entries(fx.reasoning).flatMap(([phase, rows]) => rows.map(r => ({ ...r, phase })))
    this.decisions.push({ phase: 'general', statement: 'Target the Example Neuroscience Meeting for the first abstract', reasoning: 'The deadline fits the preprocessing plan.',
      source: 'command:meeting', at: isoAt(this.today, -6, '11:00'), drafted_by: 'mod' })
    Object.assign(fx.glia, {
      limits: [
        { metric: 'usd', max: 5, per: 'day', scope: 'machine', on_hit: 'wait', source: 'user.yaml', rule: null, used: 0.25, hit: false },
        { metric: 'runs', max: 20, per: '24h', scope: 'project', on_hit: 'pause', source: 'rules.json', rule: null, used: 3, hit: false },
        { metric: 'minutes', max: 30, per: 'run', scope: 'rule', on_hit: 'wait', source: 'rule intake-qc', rule: 'intake-qc', used: null, hit: false },
      ],
      since_seen: { done: 3, failed: 0, usd: 0.25 },
      machine_paused: null, project_paused: null,
    })
  }

  private wikiLevel(level: string, screen: boolean): Page[] | KnowledgeReply {
    if (screen && level === 'flowie') return err(403, 'the flowie is private: not on a shared screen')
    return this.pages[level] ?? err(404, `no level ${level} here`)
  }

  handle(method: string, path: string, q: URLSearchParams, data: Record<string, unknown>, screen: boolean): KnowledgeReply | null {
    const route = `${method} ${path}`
    const fx = this.fx()
    const nowTs = Date.parse(`${this.today}T10:00:00Z`) / 1000
    switch (route) {
      case 'GET /api/wiki': {
        const level = q.get('level') ?? 'project'
        const pages = this.wikiLevel(level, screen)
        if (!Array.isArray(pages)) return pages
        return ok({ level, pages: pages.map(p => ({ path: p.path, title: p.title, links: [...new Set([...p.body.matchAll(LINK)].map(m => m[1]!.trim()))].sort(), updated: isoAt(this.today, -1, '09:00'), bytes: p.body.length })) })
      }
      case 'GET /api/wiki/page': {
        const level = q.get('level') ?? 'project'
        const path = q.get('path') ?? ''
        if (!path || path.includes('..') || /^[\\/]|^[a-zA-Z]:|\\/.test(path) || path.split('/').some(s => s.startsWith('.')) || !path.endsWith('.md')) {
          return err(400, 'path must be a relative path inside the level')
        }
        const pages = this.wikiLevel(level, screen)
        if (!Array.isArray(pages)) return pages
        const page = pages.find(p => p.path === path)
        return page ? ok({ level, path, frontmatter: {}, body: page.body, links: [...new Set([...page.body.matchAll(LINK)].map(m => m[1]!.trim()))].sort() }) : err(404, `no wiki page ${path}`)
      }
      case 'GET /api/wiki/review': {
        const level = q.get('level') ?? 'project'
        if (level.startsWith('hive:')) return ok({ level, consolidates: false, cards: [], mark: null, since: null, due: null, note: 'a hive wiki never consolidates: what reaches the team is shared on purpose (/hive --wiki-ingest)' })
        if (screen) return err(403, 'the review queue and your sessions: not on a shared screen')
        const project = level === 'project'
        return ok({
          level, consolidates: true, mark: isoDay(this.today, -20), since: { decisions: 4, sessions: 6, oldest: isoAt(this.today, -16, '10:00') },
          due: project ? 'the oldest decision since the last consolidation is more than 14 days old' : null,
          cards: project ? this.cards : [], draft_queue: project,
          commands: { consolidate: project ? '/neuroflow:wiki --consolidate' : '/neuroflow:flowie --wiki-consolidate', draft: project ? '/neuroflow:wiki --consolidate --draft' : null },
        })
      }
      case 'POST /api/wiki/review': {
        if (screen) return err(403, 'the review queue: not on a shared screen')
        const file = data['file']
        if (typeof file !== 'string' || !CARD.test(file)) return err(400, 'file must be a card file name in wiki/.pending/ (YYYY-MM-DD-slug.md)')
        if (data['action'] !== 'skip') return err(400, 'action must be skip; accepting runs /neuroflow:wiki --add --from-pending in Claude Code')
        const card = this.cards.find(c => c.file === file)
        if (!card) return err(404, `no card ${file}`)
        if (card.status !== 'pending') return err(409, `${file} is already ${card.status}`, 'not-pending')
        card.status = 'skipped'
        return ok({ file, status: 'skipped' })
      }
      case 'GET /api/search': {
        const text = (q.get('q') ?? '').trim()
        if (!text || text.length > 200) return err(400, 'q must be 1-200 characters')
        const scope = q.get('scope') ?? 'project'
        const allowed = screen ? ['project', 'hive'] : ['project', 'hive', 'flowie', 'all']
        if (!allowed.includes(scope)) return err(screen ? 403 : 400, `scope must be one of ${allowed.join(', ')}`)
        return ok({ query: text, scope, hits: this.search(text, scope), ms: 4 })
      }
      case 'GET /api/knowledge/decisions': {
        const phase = q.get('phase')
        const rows = [...this.decisions].map(d => {
          const drafted = d.drafted_by ?? null
          const who = drafted === null ? 'person' : d.approved_by === 'person' ? 'model-approved' : 'model'
          return { phase: d.phase, statement: d.statement ?? '', source: d.source ?? null, reasoning: d.reasoning ?? null, at: d.at ?? d.date ?? null, drafted_by: drafted, approved_by: d.approved_by ?? null, who }
        }).sort((a, b) => String(b.at).localeCompare(String(a.at)))
        const phases: Record<string, number> = {}
        for (const r of rows) phases[r.phase] = (phases[r.phase] ?? 0) + 1
        const shown = rows.filter(r => !phase || r.phase === phase)
        return ok({
          phase, entries: shown, total: shown.length, phases: Object.entries(phases).sort().map(([id, count]) => ({ id, count })),
          attribution: { person: rows.filter(r => r.who === 'person').length, model_approved: rows.filter(r => r.who === 'model-approved').length, model: rows.filter(r => r.who === 'model').length },
        })
      }
      case 'GET /api/knowledge/paper':
        return ok(this.paper(screen))
      case 'GET /api/knowledge/figures':
        return ok({
          figures: [
            { path: 'figures/erp-pz.png', state: 'match', record: 'scripts/analysis/provenance/erp.json', script: 'scripts/analysis/erp.py', finished_at: isoAt(this.today, -1, '16:40'), status: 'ok', commit: '4f2a9c1e7b3d', dirty: false, notes: [{ finding: 'y-axis unit missing (µV)', kind: 'cosmetic', status: 'claimed-fixed' }] },
            { path: 'figures/topomap-p3b.png', state: 'changed', record: 'scripts/analysis/provenance/topo.json', script: 'scripts/analysis/topo.py', finished_at: isoAt(this.today, -6, '10:05'), status: 'ok', commit: '91be03d2aa10', dirty: true, notes: [] },
            { path: 'figures/qc-summary.pdf', state: 'missing', record: 'scripts/preprocessing/provenance/qc.json', script: 'scripts/preprocessing/qc.py', finished_at: isoAt(this.today, -12, '09:00'), status: 'ok', commit: null, dirty: null, notes: [] },
          ],
          records: 3, checked: this.today, test: 'sha256 of each figure against the run record nf_provenance.py wrote',
        })
      case 'GET /api/knowledge/integrity':
        return ok({
          ethics: { status: 'approved', approval_id: 'EX-2026-114', expires: isoDay(this.today, 41), ai_processing: 'pseudonymised', set_by: 'person', set_at: isoAt(this.today, -200, '09:00'), effective: 'approved', ai_effective: 'pseudonymised', days_left: 41 },
          preregistration: {
            status: 'frozen', frozen_at: isoAt(this.today, -118, '09:00'), registry: 'OSF', doi: '10.17605/OSF.IO/EXAMP', planned_n: '48', set_by: 'person',
            verify: { files: [{ path: '.neuroflow/preregistration/prereg-osf.md', ok: true, expected: '3f5a9e0c1b2d', actual: '3f5a9e0c1b2d' }], findings: [], error: null, test: 'freeze.py verify: sha256 of each frozen file against status.md', checked: this.today },
            deviations: [`${isoDay(this.today, -30)} epoch threshold 150 µV instead of 100 µV`],
          },
          raw_data: { folders: [{ path: 'sourcedata/', declared: true, exists: true }], ai_processing: 'pseudonymised', rule: 'files under raw_roots are never modified (RAW-READONLY); the app never opens them' },
          commands: { ethics: '/neuroflow:ethics', preregistration: '/neuroflow:preregistration', sentinel: '/neuroflow:sentinel' },
        })
      case 'GET /api/knowledge/finance':
        if (screen) return err(403, 'finance: not on a shared screen')
        return ok({
          local_only: true, note: 'read on this machine only: the app never caches, syncs or exports finance', command: '/neuroflow:finance',
          files: ['expenses-2026.md'], rows: 6,
          totals: {
            by_grant: [{ grant: 'GR-2025-001', currency: 'EUR', total: '6420.50' }],
            by_grant_category: [{ grant: 'GR-2025-001', category: 'consumables', currency: 'EUR', total: '2480.00' }, { grant: 'GR-2025-001', category: 'equipment', currency: 'EUR', total: '3200.00' }, { grant: 'GR-2025-001', category: 'travel', currency: 'EUR', total: '740.50' }],
            by_grant_budget_line: [{ grant: 'GR-2025-001', budget_line: 'consumables', currency: 'EUR', total: '2480.00' }, { grant: 'GR-2025-001', budget_line: 'equipment', currency: 'EUR', total: '3200.00' }, { grant: 'GR-2025-001', budget_line: 'travel', currency: 'EUR', total: '740.50' }],
          },
          budget: [
            { grant: 'GR-2025-001', budget_line: 'consumables', currency: 'EUR', budget: '2000.00', spent: '2480.00', remaining: '-480.00', overspent: true },
            { grant: 'GR-2025-001', budget_line: 'equipment', currency: 'EUR', budget: '5000.00', spent: '3200.00', remaining: '1800.00', overspent: false },
            { grant: 'GR-2025-001', budget_line: 'travel', currency: 'EUR', budget: '3000.00', spent: '740.50', remaining: '2259.50', overspent: false },
          ],
          budget_file: 'budget-example-funder-2026-01-15.md',
          findings: [{ file: 'budget-example-funder-2026-01-15.md', line: 0, message: 'GR-2025-001 / consumables (EUR) overspent by 480.00' }],
          test: 'ledger.py totals per currency; no currency conversion',
        })
      case 'GET /api/knowledge/release':
        return ok(this.release(screen))
      case 'GET /api/knowledge/optins':
        return ok(this.optinList(screen))
      case 'POST /api/knowledge/optins': {
        if (screen) return err(403, 'the opt-ins: not on a shared screen')
        const item = OPTINS.find(i => i.id === data['id'])
        if (!item || typeof data['on'] !== 'boolean') return err(400, 'unknown opt-in')
        if (data['on'] && item.network && data['confirm'] !== true) return err(400, `switching on ${item.label} needs confirm: true`, 'confirm')
        if (data['on']) this.optins[item.id] = true
        else delete this.optins[item.id]
        return ok({ id: item.id, on: data['on'], sync: 'private', needs_push: false })
      }
      case 'POST /api/knowledge/citations/check':
        if (screen) return err(403, 'checking citations: not on a shared screen')
        if (!this.optins['retraction_alerts']) return err(409, 'retraction alerts are off: switch them on first', 'optin-off')
        if (data['confirm'] !== true) return err(400, 'a check contacts api.crossref.org and doi.org: it needs confirm: true', 'confirm')
        return ok({ job: `cite-${++this.job}`, running: true })
      case 'GET /api/glia/day':
        return ok({
          now: new Date(nowTs * 1000).toISOString().replace('.000', ''), now_ts: nowTs,
          runs: [
            { h: -20.5, rule: 'intake-qc', unit: 'sub-22', status: 'done', minutes: 2, usd: 0 },
            { h: -16, rule: 'intake-qc', unit: 'sub-23', status: 'done', minutes: 3, usd: 0 },
            { h: -9.25, rule: 'weekly-digest', unit: 'week', status: 'failed', minutes: 1, usd: 0.25, error: 'usage limit' },
            { h: -2, rule: 'intake-qc', unit: 'sub-24', status: 'done', minutes: 2, usd: 0 },
          ].map(r => ({ at: new Date((nowTs + r.h * 3600) * 1000).toISOString().replace('.000', ''), ts: nowTs + r.h * 3600, rule: r.rule, unit: r.unit, status: r.status, minutes: r.minutes, usd: r.usd, turns: r.usd ? 4 : null, tokens: null, error: r.error ?? null })),
          schedule: [3, 9, 15, 21].map(h => ({ rule: 'hourly-sync-check', at: new Date((nowTs + h * 3600) * 1000).toISOString().replace('.000', ''), ts: nowTs + h * 3600, enabled: true })),
          usage_24h: { runs: 4, turns: 4, tokens: 0, usd: 0.25, minutes: 8, failed: 1 },
        })
      case 'GET /api/glia/rule': {
        const id = q.get('id') ?? ''
        if (!RULE.test(id)) return err(400, 'id must be a rule id (a-z, 0-9, -)')
        const rule = ((fx.glia['rules'] as { id: string; state: string }[]) ?? []).find(r => r.id === id)
        if (!rule) return err(404, `no rule ${id}`)
        return ok({ id, rule: { id, enabled: true, watch: 'sourcedata', pattern: 'sub-*/eeg/*.vhdr', settle: { seconds: 120 }, run: { script: 'scripts/qc/intake.py', args: ['{file}'] } },
          file_limits: [], sha256: '9c1e'.repeat(16), approved: rule.state !== 'unapproved' && rule.state !== 'changed', approved_hash: null, errors: [] })
      }
      case 'POST /api/glia/action': {
        if (screen) return err(403, 'changing glia: not on a shared screen')
        const action = data['action']
        const rule = data['rule']
        if (!['pause', 'resume', 'approve', 'stop'].includes(String(action))) return err(400, 'action must be pause, resume, approve or stop')
        if (rule !== undefined && (typeof rule !== 'string' || !RULE.test(rule))) return err(400, 'rule must be a rule id (a-z, 0-9, -)')
        if (action === 'approve' && data['confirm'] !== true) return err(400, 'approving runs a rule on this machine: it needs confirm: true', 'confirm')
        const g = fx.glia as Record<string, unknown> & { rules: { id: string; state: string; detail: string }[] }
        const target = g.rules.find(r => r.id === rule)
        if (rule && !target) return err(409, `no rule ${String(rule)} in rules.json`)
        if (action === 'stop') g['stopped'] = true
        else if (data['machine'] === true) g['machine_paused'] = action === 'pause' ? 'paused by the person' : null
        else if (target) Object.assign(target, action === 'pause' ? { state: 'paused', detail: 'paused by the person' } : { state: 'active', detail: '' })
        else if (action === 'pause') g['project_paused'] = 'paused by the person'
        else Object.assign(g, { project_paused: null, stopped: false })
        return ok({ action, rule: rule ?? null, machine: data['machine'] === true, code: 0, result: {} })
      }
      default:
        return null
    }
  }

  private search(text: string, scope: string): unknown[] {
    const terms = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(t => t.length >= 2)
    if (!terms.length) return []
    const sources: { level: string; tier: string; path: string; heading: string; body: string }[] = []
    const levelOf = (key: string) => (key.startsWith('hive:') ? 'hive' : key)
    for (const [key, pages] of Object.entries(this.pages)) {
      const level = levelOf(key)
      if (!(scope === 'all' || scope === level)) continue
      const base = key === 'project' ? '.neuroflow/wiki' : key === 'flowie' ? '~/.neuroflow/flowie/wiki' : `~/.neuroflow/hives/${key.slice(5)}/wiki`
      for (const p of pages) sources.push({ level, tier: level === 'flowie' ? 'flowie' : 'team', path: `${base}/${p.path}`, heading: p.title, body: p.body.replace(/[#*`[\]]/g, '') })
    }
    if (scope === 'all' || scope === 'project') {
      for (const d of this.decisions) sources.push({ level: 'project', tier: 'team', path: `.neuroflow/reasoning/${d.phase}.jsonl`, heading: d.statement ?? '', body: `${d.statement} — ${d.reasoning ?? ''}` })
    }
    return sources
      .map(s => {
        const hay = `${s.heading} ${s.body}`.toLowerCase()
        const matched = terms.filter(t => hay.includes(t)).length
        return { s, score: matched / terms.length }
      })
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score || a.s.path.localeCompare(b.s.path))
      .slice(0, 12)
      .map(({ s, score }) => ({ level: s.level, tier: s.tier, path: s.path, line: 1, heading: s.heading, score: Math.round(score * 1000) / 1000, snippet: s.body.replace(/\s+/g, ' ').slice(0, 180) }))
  }

  private paper(screen: boolean): unknown {
    const xray = {
      files: [{ file: `xray-results-${isoDay(this.today, -3)}.jsonl`, manuscript: 'results', date: isoDay(this.today, -3), findings: 4, red_open: 1, orange_open: 1, open: 2, accepted: 1, rejected: 1, by_model: 2, by_script: 2 }],
      findings: [
        { id: 'S3.2-1', scope: 'sentence', sentence: 'S3.2', line: 42, severity: 'red', area: 4, basis: 'script:statcheck', finding: 'reported p does not match t and df (recomputed p = .022)', fix: 'NEEDS-SOURCE: the p-value from the analysis output', status: 'open' },
        { id: 'S3-1', scope: 'section', severity: 'orange', area: 4, basis: 'model', finding: 'six ERP comparisons; no correction for multiple comparisons is stated', status: 'open' },
        { id: 'S2.4-1', scope: 'sentence', sentence: 'S2.4', line: 30, severity: 'orange', area: 2, basis: 'script:cite_check', finding: 'cited DOI has a correction notice', status: 'accepted' },
        { id: 'S4.1-1', scope: 'sentence', sentence: 'S4.1', line: 55, severity: 'orange', area: 6, basis: 'model', finding: 'causal wording for a correlational result', status: 'rejected', reason: 'the design is experimental' },
      ],
    }
    return {
      auto: true,
      skeleton: { exists: true, synced: isoDay(this.today, -2), open_slots: ['H2'], frozen: false },
      ledger: { keys: 4, final: 1, rows: [
        { key: 'participants.n_final', value: '24 (12 female, 18–35 years)', source: 'data/data-inventory.md#participants', date: isoDay(this.today, -30), status: 'draft' },
        { key: 'preprocessing.filter', value: '0.1–40 Hz band-pass', source: 'data-preprocess/pipeline.md#filter', date: isoDay(this.today, -1), status: 'draft' },
        { key: 'result.H1', value: 'P3b larger in the oddball condition, t(23) = 2.45, p = .022, d = 0.50', source: 'data-analyze/analysis-summary.md#h1', date: isoDay(this.today, -4), status: 'final' },
        { key: 'ethics.approval', value: 'EX-2026-114', source: 'ethics/status.md', date: isoDay(this.today, -200), status: 'draft' },
      ] },
      gaps: [{ gap: 'electrode positions', item: 'COBIDAS-MEEG 3.2', fill: '/neuroflow:data' }, { gap: 'reference electrode', item: 'COBIDAS-MEEG 4.1', fill: '/neuroflow:data-preprocess' }],
      citations: [
        { doi: '10.1000/example.2019.001', status: 'ok', label: 'DOI resolves (crossref); no retraction notice found in Crossref as of ' + isoDay(this.today, -5), title: 'The P3b as a marker of context updating', year: '2019', container: 'Journal of Example Neuroscience', checked_at: isoDay(this.today, -5), age_days: 5, notices: [] },
        { doi: '10.1000/example.2016.042', status: 'flag', label: 'DOI resolves (crossref); retraction notice 10.1000/example.2021.900 (2021-03-01)', title: 'Attention splits the oddball response', year: '2016', container: 'Example Brain Letters', checked_at: isoDay(this.today, -5), age_days: 5, notices: ['retraction'] },
        { doi: '10.17605/osf.io/examp', status: 'ok', label: 'DOI resolves (doi.org); not registered with Crossref, so notices were not checked', title: null, year: null, container: null, checked_at: isoDay(this.today, -5), age_days: 5, notices: [] },
      ],
      attribution: {
        decisions: { person: 4, model_approved: 1, model: 1 }, facts: { final_by_person: 1, draft: 3 }, ai_use_statement: false,
        ...(screen ? {} : { xray: { by_model: 2, by_script: 2, accepted: 1, rejected: 1 } }),
      },
      xray: screen ? null : xray,
      commands: { sync: '/neuroflow:paper --auto sync', status: '/neuroflow:paper --auto status', xray: '/neuroflow:paper --xray' },
    }
  }

  private release(screen: boolean): unknown {
    const checks = [
      { id: 'ethics', label: 'Ethics approval', state: 'ok', detail: `approved, set by a person, expires ${isoDay(this.today, 41)}`, fix: '/neuroflow:ethics' },
      { id: 'prereg', label: 'Frozen preregistration', state: 'ok', detail: `freeze.py verify ${this.today}: 1 file(s) match their frozen sha256`, fix: '/neuroflow:preregistration' },
      { id: 'skeleton', label: 'Reporting gaps (living paper)', state: 'warn', detail: 'gaps.md lists 2 gap(s); 1 Results slot(s) without a final result (H2)', fix: '/neuroflow:paper --auto sync' },
      ...(screen ? [] : [{ id: 'xray', label: 'X-ray findings', state: 'warn', detail: `xray-results-${isoDay(this.today, -3)}.jsonl: 1 red and 1 orange finding(s) open`, fix: '/neuroflow:paper --xray' }]),
      { id: 'citations', label: 'Cited DOIs', state: 'fail', detail: `cite_check.py cache (oldest lookup ${isoDay(this.today, -5)}): 3 DOI(s), 1 flagged, 0 not checked`, fix: '/neuroflow:paper --xray check' },
      { id: 'figures', label: 'Figures against their run records', state: 'warn', detail: `sha256 of each figure against the run record nf_provenance.py wrote (${this.today}): 3 figure(s), 2 changed or missing`, fix: '/neuroflow:data-analyze' },
      { id: 'doi-dataset', label: 'Dataset DOI', state: 'info', detail: 'no dataset_doi in project_config.md', fix: '/neuroflow:output --archive' },
      { id: 'doi-code', label: 'Code DOI', state: 'info', detail: 'no code_doi in project_config.md', fix: '/neuroflow:output --archive' },
      { id: 'ai-use', label: 'AI-use statement', state: 'info', detail: 'not drafted yet (/paper --submit drafts it from the session and critic logs)', fix: '/neuroflow:paper --submit' },
    ]
    return {
      checks, checked: this.today, note: 'each check stands alone and names its test; there is no overall score',
      dois: [{ kind: 'preregistration', doi: '10.17605/OSF.IO/EXAMP', where: 'preregistration/status.md', check: 'DOI resolves (doi.org); not registered with Crossref, so notices were not checked', checked_at: isoDay(this.today, -5) }],
    }
  }

  private optinList(screen: boolean): unknown {
    return {
      items: OPTINS.map(i => ({ ...i, on: !screen && this.optins[i.id] === true })), screen, flowie: true,
      note: 'every item is off until you switch it on; whatever reaches a network service asks you again first',
    }
  }
}

/** The opt-in items as app_area_knowledge.py lists them. */
export const OPTINS = [
  { id: 'retraction_alerts', label: 'Retraction alerts', what: 'Checks the paper\'s cited DOIs for retraction, withdrawal and expression-of-concern notices (cite_check.py). Only the DOI strings leave this machine.', network: 'api.crossref.org and doi.org', run: 'app' },
  { id: 'trusted_timestamp', label: 'Trusted timestamp', what: 'Asks Claude Code to have the frozen preregistration hashes timestamped by a timestamp authority, so anyone can check they existed on that day. Only the hashes leave this machine.', network: 'a timestamp authority you choose', run: 'bridge', command: '/neuroflow:preregistration timestamp the frozen hashes with a trusted timestamp authority' },
  { id: 'witness_signoff', label: 'Witness sign-off', what: 'Asks Claude Code to prepare a sign-off a colleague confirms for the frozen preregistration: a commit the team sees, pushed only after your yes.', network: 'your team\'s git remote', run: 'bridge', command: '/neuroflow:preregistration prepare a witness sign-off of the frozen hashes for a colleague' },
  { id: 'reviewer_bundle', label: 'Reviewer bundle', what: 'Asks Claude Code to pack what a reviewer needs (frozen preregistration, analysis code, provenance records) through the export\'s sharing rules; nothing is sent anywhere by the app.', network: null, run: 'bridge', command: '/neuroflow:output a reviewer bundle: frozen preregistration, analysis code and provenance records' },
] as const
