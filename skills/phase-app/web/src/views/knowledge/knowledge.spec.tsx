// The knowledge area: the ring geometry of the wiki graph and the glia dial, link resolution, search
// highlights, the decision filter, Markdown read as text, the two rings rendered, and the mock keeping
// the server's guards (shared screen, confirm, path checks) and its opt-in list.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { DIAL } from '../../design/ring-geometry'
import { MockApi } from '../../mock/server'
import { OPTINS } from '../../mock/knowledge'
import type { Entry, GliaDay, Hit, WikiPage } from './data'
import {
  blocks, dialTurn, filterEntries, groupOf, hitLevel, hourTicks, inline, marks, neighbours, radialGraph, resolveLink,
  stillMatching, wikiPathOf,
} from './model'
import { Markdown } from './parts'
import { GliaDial, WikiGraph } from './rings'

const page = (path: string, links: string[] = [], title = path.replace(/\.md$/, '').split('/').pop()!): WikiPage =>
  ({ path, title, links, updated: '2026-11-27T09:00:00Z', bytes: 10 })

const PAGES = [
  page('index.md', ['concepts/p3b', 'methods/filtering']),
  page('concepts/p3b.md', ['filtering', 'nowhere']),
  page('methods/filtering.md', ['methods/ica.md']),
  page('methods/ica.md', ['Filtering']),
]

let host: HTMLDivElement
const mount = (node: preact.VNode) => {
  host = document.createElement('div')
  document.body.appendChild(host)
  act(() => render(node, host))
  return host
}
afterEach(() => {
  if (host) {
    render(null, host)
    host.remove()
  }
})

describe('the radial wiki graph', () => {
  it('resolves a link by path, stem or title, and leaves an unknown one unresolved', () => {
    expect(resolveLink('methods/filtering', PAGES)).toBe('methods/filtering.md')
    expect(resolveLink('methods/ica.md', PAGES)).toBe('methods/ica.md')
    expect(resolveLink('filtering', PAGES)).toBe('methods/filtering.md')
    expect(resolveLink('ica', PAGES)).toBe('methods/ica.md')
    expect(resolveLink('nowhere', PAGES)).toBeNull()
    expect(groupOf('index.md')).toBe('·')
    expect(groupOf('methods/ica.md')).toBe('methods')
  })

  it('puts every page on the ring, groups them, and draws each link once', () => {
    const g = radialGraph(PAGES)
    expect(g.nodes).toHaveLength(4)
    const c = DIAL.box / 2
    for (const n of g.nodes) expect(Math.hypot(n.x - c, n.y - c)).toBeCloseTo(DIAL.r, 5)
    expect(g.groups.map(x => x.name)).toEqual(['·', 'concepts', 'methods'])
    // index→p3b, index→filtering, p3b→filtering, filtering↔ica (once)
    expect(g.edges).toHaveLength(4)
    expect(g.unresolved).toEqual({ 'concepts/p3b.md': ['nowhere'] })
    expect([...neighbours(g, 'methods/filtering.md')].sort()).toEqual(['concepts/p3b.md', 'index.md', 'methods/ica.md'])
    expect(g.nodes.find(n => n.path === 'methods/filtering.md')!.degree).toBe(3)
    for (const e of g.edges) expect(e.d).toMatch(/^M[\d.]+ [\d.]+Q[\d.]+ [\d.]+ [\d.]+ [\d.]+$/)
  })

  it('renders the dots and lights the picked page with its links', () => {
    const g = radialGraph(PAGES)
    const el = mount(<WikiGraph graph={g} selected="methods/ica.md" onPick={() => {}} />)
    expect(el.querySelectorAll('[data-page]')).toHaveLength(4)
    expect(el.querySelector('[data-page="methods/ica.md"]')!.getAttribute('class')).toContain('is-current')
    expect(el.querySelector('[data-page="methods/filtering.md"]')!.getAttribute('class')).toContain('is-near')
    expect(el.querySelectorAll('.kn-graph__edge.is-lit')).toHaveLength(1)
    expect(el.querySelector('svg')!.getAttribute('aria-label')).toBe('Wiki graph: 4 pages in 3 groups, 4 links')
  })
})

describe('the 24-hour glia dial', () => {
  const now = Date.parse('2026-11-27T10:00:00Z') / 1000
  it('puts now at the top, the next hours clockwise and the past day counter-clockwise', () => {
    expect(dialTurn(now, now)).toBe(0)
    expect(dialTurn(now + 6 * 3600, now)).toBeCloseTo(0.25)
    expect(dialTurn(now - 6 * 3600, now)).toBeCloseTo(0.75)
    const ticks = hourTicks(now)
    expect(ticks).toHaveLength(24)
    expect(ticks.filter(t => t.label)).toHaveLength(4)
    expect(new Set(ticks.map(t => t.hour)).size).toBe(24)
  })

  it('draws each run in its state and each scheduled slot on the inner ring', () => {
    const day: GliaDay = {
      now: '2026-11-27T10:00:00Z', now_ts: now,
      runs: [
        { at: '', ts: now - 3600, rule: 'a', unit: 'x', status: 'done', minutes: 1, usd: 0, turns: null, error: null },
        { at: '', ts: now - 7200, rule: 'a', unit: 'y', status: 'failed', minutes: 1, usd: 0, turns: null, error: 'boom' },
      ],
      schedule: [{ rule: 'b', at: '', ts: now + 3600, enabled: true }],
      usage_24h: { runs: 2, turns: 0, tokens: 0, usd: 0, minutes: 2, failed: 1 },
    }
    const el = mount(<GliaDial day={day} />)
    expect(el.querySelectorAll('.kn-dial__run.is-done')).toHaveLength(1)
    expect(el.querySelectorAll('.kn-dial__run.is-failed')).toHaveLength(1)
    expect(el.querySelectorAll('.kn-dial__slot')).toHaveLength(1)
    expect(el.querySelector('svg')!.getAttribute('aria-label')).toBe('The last 24 hours: 2 runs, 1 failed; 1 scheduled in the next 24 hours')
  })
})

describe('search', () => {
  const hit = (path: string, heading: string, snippet: string, level = 'project'): Hit => ({ level, tier: 'team', path, line: 1, heading, score: 0.5, snippet })
  it('marks the typed words without building markup', () => {
    expect(marks('ICA after filtering', 'ica filter')).toEqual([{ text: 'ICA', hit: true }, { text: ' after ', hit: false }, { text: 'filter', hit: true }, { text: 'ing', hit: false }])
    expect(marks('<b>x</b>', 'b')).toEqual([{ text: '<b>x</b>', hit: false }])
  })
  it('keeps the earlier hits that still match while a new answer is on its way', () => {
    const hits = [hit('a.md', 'ICA', 'fit on the 1 Hz copy'), hit('b.md', 'Filtering', 'band-pass')]
    expect(stillMatching(hits, 'ica cop').map(h => h.path)).toEqual(['a.md'])
    expect(stillMatching(hits, '')).toEqual([])
  })
  it('opens a wiki hit at its level, a hive by its folder', () => {
    const h = hit('~/.neuroflow/hives/example-lab/wiki/methods/eeg-setup.md', 'EEG setup', '', 'hive')
    expect(hitLevel(h)).toBe('hive:example-lab')
    expect(wikiPathOf(h)).toBe('methods/eeg-setup.md')
    expect(wikiPathOf(hit('.neuroflow/reasoning/data.jsonl', 'x', ''))).toBeNull()
  })
})

describe('decisions and Markdown', () => {
  it('filters by text, phase and who wrote it', () => {
    const e = (statement: string, phase: string, who: Entry['who']): Entry => ({ statement, phase, who, source: null, reasoning: null, at: null, drafted_by: null, approved_by: null })
    const all = [e('Use FDR', 'data-analyze', 'person'), e('Drop sub-07', 'data-analyze', 'model'), e('Target eLife', 'general', 'model-approved')]
    expect(filterEntries(all, 'fdr', null, null).map(x => x.statement)).toEqual(['Use FDR'])
    expect(filterEntries(all, '', 'data-analyze', 'model').map(x => x.statement)).toEqual(['Drop sub-07'])
  })

  it('reads blocks and inline marks, and a page never becomes markup', () => {
    expect(blocks('# T\n\npara one\nline two\n\n- a\n- b\n\n```\ncode <x>\n```\n> q').map(b => b.kind)).toEqual(['heading', 'para', 'list', 'code', 'quote'])
    expect(inline('see [[methods/ica|ICA]] and `x` **y**')).toEqual([
      { kind: 'text', text: 'see ' }, { kind: 'link', text: 'ICA', target: 'methods/ica' }, { kind: 'text', text: ' and ' },
      { kind: 'code', text: 'x' }, { kind: 'text', text: ' ' }, { kind: 'strong', text: 'y' },
    ])
    const el = mount(<Markdown body={'# Hi <img src=x onerror=alert(1)>\n\n<script>alert(1)</script> [[a|link]]'} onLink={() => {}} />)
    expect(el.querySelector('script, img')).toBeNull()
    expect(el.textContent).toContain('<script>alert(1)</script>')
    expect(el.querySelector('button.kn-wikilink')!.textContent).toBe('link')
  })
})

describe('the knowledge mock keeps the server\'s rules', () => {
  const m = () => new MockApi({ today: '2026-11-27' })
  const post = (api: MockApi, path: string, body: unknown, q = '') => api.handle('POST', path + q, JSON.stringify(body))

  it('answers every route of the area', () => {
    const api = m()
    for (const path of ['/api/knowledge/decisions', '/api/knowledge/paper', '/api/knowledge/figures', '/api/knowledge/integrity',
      '/api/knowledge/finance', '/api/knowledge/release', '/api/knowledge/optins', '/api/wiki/review?level=project', '/api/glia/day',
      '/api/glia/rule?id=intake-qc', '/api/wiki?level=project', '/api/wiki/page?level=project&path=methods/ica.md', '/api/search?q=ica&scope=project']) {
      expect(api.handle('GET', path).status, path).toBe(200)
    }
    const hits = (api.handle('GET', '/api/search?q=ica&scope=project').json as { hits: Hit[] }).hits
    expect(hits.length).toBeGreaterThan(0)
  })

  it('keeps a shared screen away from finance, the review queue, the X-ray and the opt-ins', () => {
    const api = m()
    expect(api.handle('GET', '/api/knowledge/finance?screen=1').status).toBe(403)
    expect(api.handle('GET', '/api/wiki/review?level=project&screen=1').status).toBe(403)
    expect((api.handle('GET', '/api/knowledge/paper?screen=1').json as { xray: unknown }).xray).toBeNull()
    expect(api.handle('GET', '/api/search?q=ica&scope=flowie&screen=1').status).toBe(403)
    expect(post(api, '/api/knowledge/optins', { id: 'reviewer_bundle', on: true }, '?screen=1').status).toBe(403)
    expect(post(api, '/api/glia/action', { action: 'pause' }, '?screen=1').status).toBe(403)
  })

  it('asks for confirm before anything reaches a network or a rule is approved', () => {
    const api = m()
    expect(post(api, '/api/knowledge/optins', { id: 'retraction_alerts', on: true }).status).toBe(400)
    expect(post(api, '/api/knowledge/citations/check', { confirm: true }).status).toBe(409)
    expect(post(api, '/api/knowledge/optins', { id: 'retraction_alerts', on: true, confirm: true }).status).toBe(200)
    expect(post(api, '/api/knowledge/citations/check', {}).status).toBe(400)
    expect(post(api, '/api/knowledge/citations/check', { confirm: true }).status).toBe(200)
    expect(post(api, '/api/glia/action', { action: 'approve', rule: 'intake-qc' }).status).toBe(400)
    expect(post(api, '/api/glia/action', { action: 'pause', rule: '../x' }).status).toBe(400)
    expect(post(api, '/api/glia/action', { action: 'pause', rule: 'intake-qc' }).status).toBe(200)
    expect((api.handle('GET', '/api/glia').json as { rules: { state: string }[] }).rules[0]!.state).toBe('paused')
  })

  it('skips a card once and refuses paths that leave the level', () => {
    const api = m()
    const cards = (api.handle('GET', '/api/wiki/review?level=project').json as { cards: { file: string; status: string }[] }).cards
    const file = cards.find(c => c.status === 'pending')!.file
    expect(post(api, '/api/wiki/review', { file, action: 'skip' }).status).toBe(200)
    expect(post(api, '/api/wiki/review', { file, action: 'skip' }).status).toBe(409)
    expect(post(api, '/api/wiki/review', { file: '../../x.md', action: 'skip' }).status).toBe(400)
    expect(api.handle('GET', '/api/wiki/page?level=project&path=../project_config.md').status).toBe(400)
    expect(api.handle('GET', '/api/wiki/page?level=project&path=.pending/x.md').status).toBe(400)
  })

  it('lists the same opt-ins as the server, each off by default', () => {
    const py = readFileSync(join(__dirname, '../../../../scripts/app_area_knowledge.py'), 'utf8')
    for (const item of OPTINS) {
      expect(py).toContain(`"id": "${item.id}"`)
      expect(py).toContain(`"label": "${item.label}"`)
    }
    const items = (m().handle('GET', '/api/knowledge/optins').json as { items: { on: boolean }[] }).items
    expect(items).toHaveLength(4)
    expect(items.every(i => !i.on)).toBe(true)
  })
})
