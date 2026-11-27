import { describe, expect, test } from 'claude-code/testing'

import type { NfSnapshot } from '../../../types'
import { consolidationDue, lastConsolidation, loadConsolidation, thresholds } from '../lib/consolidate'
import { loadSnapshot } from '../lib/project'
import { bandItems } from '../features/views'
import { memIo } from './memio'
import { must } from './strict'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-11-27T12:00:00Z')
const entry = (at: string): string => JSON.stringify({ statement: 'Use FDR', source: 'command:data-analyze | x', reasoning: 'r', at })

describe('when a wiki consolidation is due', () => {
  test('the mark is the last consolidate line of the log', () => {
    const log = '# log\n## [2026-10-01] ingest | Paper\n## [2026-10-05] consolidate | 2 pages\n## [2026-11-01] consolidate | 1 page\n## [2026-11-02] query | x\n'
    expect(lastConsolidation(log)).toBe('2026-11-01')
    expect(lastConsolidation('## [2026-10-01] ingest | Paper\n')).toBe(null)
    expect(lastConsolidation(null)).toBe(null)
  })

  test('the thresholds come from user.yaml, with the defaults', () => {
    expect(thresholds(null)).toEqual({ days: 14, sessions: 10 })
    expect(thresholds('name: A\nconsolidate_after_days: 7   # a week\nconsolidate_after_sessions: 3\n')).toEqual({ days: 7, sessions: 3 })
    expect(thresholds('consolidate_after_days: soon\n')).toEqual({ days: 14, sessions: 10 })
  })

  test('the oldest decision after the mark, older than the limit', () => {
    const log = '## [2026-11-01] consolidate | 1 page\n'
    const old = { log, reasoning: [`${entry('2026-10-20T09:00:00Z')}\n${entry('2026-11-05T09:00:00Z')}\n`], sessionDays: [], userYaml: null, nowMs: NOW }
    expect(consolidationDue(old)).toBe('the oldest decision not yet in the wiki is 22 days old')
    // An entry from before the mark is already consolidated; a young one is not due yet.
    expect(consolidationDue({ ...old, reasoning: [`${entry('2026-10-20T09:00:00Z')}\n${entry('2026-11-20T09:00:00Z')}\n`] })).toBe(null)
    expect(consolidationDue({ ...old, nowMs: NOW, userYaml: 'consolidate_after_days: 30\n' })).toBe(null)
    // Lines that are no JSON, or carry no time, are passed over.
    expect(consolidationDue({ ...old, reasoning: ['not json\n{"statement": "x"}\n'] })).toBe(null)
  })

  test('session days since the mark, at the limit', () => {
    const days = Array.from({ length: 12 }, (_, i) => new Date(Date.parse('2026-11-01T12:00:00Z') + i * DAY).toISOString().slice(0, 10))
    const input = { log: '## [2026-11-02] consolidate | 1 page\n', reasoning: [], sessionDays: days, userYaml: null, nowMs: NOW }
    expect(consolidationDue(input)).toBe('10 session days since the last consolidation')
    expect(consolidationDue({ ...input, sessionDays: days.slice(0, 11) })).toBe(null)
    expect(consolidationDue({ ...input, log: null, sessionDays: days.slice(0, 11) })).toBe('11 session days since the last consolidation')
  })

  test('read from the project: no wiki or forbid means no reminder', async () => {
    const root = '/work/proj'
    const files = {
      [`${root}/.neuroflow/wiki/index.md`]: '# Wiki Index\n',
      [`${root}/.neuroflow/wiki/log.md`]: '## [2026-11-01] consolidate | 1 page\n',
      [`${root}/.neuroflow/reasoning/data-analyze.jsonl`]: `${entry('2026-11-03T09:00:00Z')}\n`,
      [`${root}/.neuroflow/reasoning/old.json`]: `[${entry('2026-01-01T09:00:00Z')}]`,
      [`${root}/.neuroflow/sessions/2026-11-03.md`]: '## 10:00 — [data-analyze] x\n',
      '/home/me/.neuroflow/user.yaml': 'consolidate_after_days: 20\n',
    }
    const io = memIo(files, { home: '/home/me', now: NOW })
    expect(await loadConsolidation(io, root, '/home/me', NOW, null)).toBe('the oldest decision not yet in the wiki is 24 days old')
    expect(await loadConsolidation(io, root, '/home/me', NOW, 'forbid')).toBe(null)
    const noWiki = memIo(Object.fromEntries(Object.entries(files).filter(([path]) => !path.endsWith('index.md'))), { home: '/home/me', now: NOW })
    expect(await loadConsolidation(noWiki, root, '/home/me', NOW, null)).toBe(null)
    const snap = await loadSnapshot(memIo({ ...files, [`${root}/.neuroflow/project_config.md`]: '---\nnf_schema: 1\nproject_name: P\n---\n' }, { home: '/home/me', now: NOW }), root)
    expect(snap.consolidation).toBe('the oldest decision not yet in the wiki is 24 days old')
  })

  test('the band shows it as information, quiet mode hides it', () => {
    const snap = { ethics: null, prereg: null, deadlines: [], problems: [], loops: [], meetings: [], phase: null, recommendedPhases: [], loadedAt: NOW, wikiPending: 0, consolidation: '10 session days since the last consolidation' } as unknown as NfSnapshot
    const item = must(bandItems(snap, false).find(shown => /consolidation/.test(shown.text)), 'the consolidation item')
    expect(item).toEqual({ level: 'info', glyph: '✎', text: 'wiki consolidation due: 10 session days since the last consolidation — /neuroflow:wiki --consolidate' })
    expect(bandItems(snap, true).some(shown => /consolidation/.test(shown.text))).toBe(false)
    expect(bandItems({ ...snap, consolidation: null }, false).some(shown => /consolidation/.test(shown.text))).toBe(false)
  })
})
