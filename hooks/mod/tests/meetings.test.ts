// Meetings: hive meetings on the band, what waits to be reported at the next one, and the live-meeting pane
// (skills/phase-meeting → --prepare, --live).
import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import type { NfSnapshot } from '../../../types'
import { LIVE_POLL_MS, MEETING_PANE } from '../features/meeting'
import { bandItems } from '../features/views'
import { VIEW_KEYS } from '../lib/keys'
import { countToReport, currentTension, elapsed, flowieHandle, itemState, openTensions, parseLiveMeeting, reportFrom, resolvedNote, sectionWindow } from '../lib/meetings'
import { loadSnapshot } from '../lib/project'
import { buttons, keyProblems, lines } from './drawn'
import { fakeFs } from './fakefs'
import { memIo } from './memio'
import { must } from './strict'

const HOME = '/home/me'
const ROOT = '/work/oddball'
const NOW = new Date(2026, 9, 7, 13, 0).getTime()
const task = (title: string, extra = ''): string => `---\ntitle: ${title}\n${extra}---\n`
const meeting = (title: string, date: string, extra = '', body = ''): string => `---\ntitle: ${title}\ndate: ${date}\n${extra}closed: ""\n---\n${body}`

/** A project, a flowie and a hive clone with meetings and tasks waiting in their `meeting` columns. */
const FILES: Record<string, string> = {
  [`${ROOT}/.neuroflow/project_config.md`]: '---\nnf_schema: 1\nproject_name: Oddball\nactive_phase: data\n---\n',
  [`${ROOT}/.git/config`]: '[remote "origin"]\n\turl = git@github.com:example-lab/oddball-eeg.git\n',
  [`${ROOT}/.neuroflow/tasks/meeting/qc-report.md`]: task('QC report', 'owner: me\n'),
  [`${ROOT}/.neuroflow/tasks/active/rerun-ica.md`]: task('Rerun ICA'),
  [`${HOME}/.neuroflow/user.yaml`]: 'flowie_handle: me\nhives: [example-lab/hive]\n',
  [`${HOME}/.neuroflow/flowie/projects/projects.json`]: JSON.stringify({ projects: [{ id: 'oddball-eeg', repos: ['git@github.com:example-lab/oddball-eeg.git'] }] }),
  [`${HOME}/.neuroflow/flowie/tasks/meeting/thesis-plan.md`]: task('Thesis plan'),
  // A pointer to the hive task in `meeting`: it and its hive task count once.
  [`${HOME}/.neuroflow/flowie/tasks/meeting/agenda.md`]: '---\nref: hive:example-lab/hive#agenda\n---\n',
  [`${HOME}/.neuroflow/hives/lab-team/.git/config`]: '[remote "origin"]\n\turl = https://github.com/example-lab/hive.git\n',
  [`${HOME}/.neuroflow/hives/lab-team/tasks/meeting/agenda.md`]: task('Agenda item', 'owner: me\nproject: oddball-eeg\n'),
  [`${HOME}/.neuroflow/hives/lab-team/tasks/meeting/other.md`]: task('Another project', 'owner: jana\nproject: other\n'),
  [`${HOME}/.neuroflow/hives/lab-team/meetings/2026-10-07-lab.md`]: meeting('Lab meeting', '2026-10-07T15:00'),
  [`${HOME}/.neuroflow/hives/lab-team/meetings/tensions.md`]: '# Tensions\n\n- [ ] Average or mastoid reference? — @jana 2026-10-01\n- [x] Old one — @li 2026-09-01 → decision (2026-09-10)\n',
}

describe('what waits to be reported', () => {
  test('small readers: open tensions, a template\'s report_from, the handle', () => {
    expect(openTensions('# Tensions\n- [ ] a — @x\n- [x] b\n- [ ] c\n')).toBe(2)
    expect(openTensions(null)).toBe(0)
    const config = JSON.stringify({ recurring: [{ slug: 'weekly-lab', report_from: ['hive', 'project'] }, { slug: 'one-on-one' }] })
    expect(reportFrom(config, 'weekly-lab')).toEqual(['hive', 'project'])
    expect(reportFrom(config, 'one-on-one')).toBe(null)
    expect(reportFrom('not json', 'weekly-lab')).toBe(null)
    expect(flowieHandle('name: A\nflowie_handle: me  # mine\n')).toBe('me')
    expect(flowieHandle(null)).toBe(null)
  })

  test('the sources --prepare reads, per level of the meeting, plus its open tensions', async () => {
    const io = memIo(FILES, { home: HOME })
    const count = (level: 'project' | 'flowie' | 'hive', dir: string, template: string | null = null) =>
      countToReport(io, ROOT, HOME, { level, hive: level === 'hive' ? 'lab-team' : null, template, slug: 'x', title: 'x', date: '', startsIn: 0, closed: false, openActions: 0 }, dir, NOW)
    // Project meeting: the project's meeting column and the hive tasks of this project's card.
    expect(await count('project', `${ROOT}/.neuroflow/meetings`)).toBe(2)
    // Flowie (a 1:1): the flowie's column (the pointer once), and the person's own tasks in the hive and the project.
    expect(await count('flowie', `${HOME}/.neuroflow/flowie/meetings`)).toBe(3)
    // Hive meeting: that hive's column, plus the open tension of its tensions.md.
    expect(await count('hive', `${HOME}/.neuroflow/hives/lab-team/meetings`)).toBe(3)
    // A template's report_from replaces the levels.
    const withTemplate = memIo({ ...FILES, [`${ROOT}/.neuroflow/meetings/config.json`]: JSON.stringify({ recurring: [{ slug: 'pi', report_from: ['flowie'] }] }) }, { home: HOME })
    expect(await countToReport(withTemplate, ROOT, HOME, { level: 'project', template: 'pi', slug: 'x', title: 'x', date: '', startsIn: 0, closed: false, openActions: 0 }, `${ROOT}/.neuroflow/meetings`, NOW)).toBe(2)
  })

  test('the band lists hive meetings and says how much waits: meeting "{title}" {when} · {N} to report', async () => {
    const snap = await loadSnapshot(memIo(FILES, { home: HOME, now: NOW }), ROOT)
    const lab = must(snap.meetings[0], 'the hive meeting')
    expect([lab.level, lab.hive, lab.slug, lab.toReport]).toEqual(['hive', 'lab-team', '2026-10-07-lab', 3])
    const item = must(bandItems(snap, true)[0], 'the band item')
    expect(item.text).toBe('meeting "Lab meeting" today 15:00 · 3 to report')
    // The prepare and notes keys stay.
    expect(item.actions?.map(action => action.args)).toEqual(['--prepare 2026-10-07-lab', '--notes 2026-10-07-lab'])
    // Nothing waiting: the line as before.
    const none = { ...snap, meetings: [{ ...lab, toReport: 0 }] } as NfSnapshot
    expect(must(bandItems(none, true)[0], 'the band item').text).toBe('meeting "Lab meeting" today 15:00')
  })
})

const LIVE_BODY = [
  '## Agenda',
  '',
  '### Updates',
  '- [hive:rerun-ica] Re-run ICA on sub-07 — @jana: done for all 30 subjects',
  '- [project:qc-report] QC report — @me',
  '',
  '### Tensions',
  '- Average or mastoid reference for the ERP? — @jana',
  '- [project:blocked] Who books the scanner?',
  '',
  '## Notes',
  '[14:02] next',
  '[14:04] a: Li sends the QC table',
  '[14:05] t: Do we need a second pilot?',
  '',
  '## Decisions',
  '- Keep the 0.1 Hz high-pass',
  '',
  '## Action Items',
  '- [ ] Li sends the QC table',
  '',
].join('\n')

describe('the live meeting, read from its file', () => {
  test('updates, tensions (agenda first, then t: notes), new tasks, decisions and the item under discussion', () => {
    const view = parseLiveMeeting(meeting('Lab meeting', '2026-10-07T14:00', 'linked_tasks:\n  - project:send-qc-table\n', LIVE_BODY), 'lab')
    expect(view.title).toBe('Lab meeting')
    expect(view.updates).toEqual(['[hive:rerun-ica] Re-run ICA on sub-07 — @jana: done for all 30 subjects', '[project:qc-report] QC report — @me'])
    expect(view.tensions).toEqual([
      { text: 'Average or mastoid reference for the ERP? — @jana', isNew: false },
      { text: '[project:blocked] Who books the scanner?', isNew: false },
      { text: 'Do we need a second pilot?', isNew: true },
    ])
    expect(view.newTasks).toEqual(['project:send-qc-table'])
    expect(view.decisions).toEqual(['Keep the 0.1 Hz high-pass'])
    expect([view.position, view.notes]).toEqual([1, 3])
    expect(currentTension(view)).toBe(null)
    expect(currentTension({ ...view, position: 2 })).toBe('Average or mastoid reference for the ERP? — @jana')
    expect(resolvedNote('Average or mastoid reference for the ERP? — @jana')).toBe('d: Average or mastoid reference for the ERP? — ')
  })

  test('marks, windows and the clock', () => {
    expect([itemState(0, 1), itemState(1, 1), itemState(2, 1)].map(state => `${state.glyph} ${state.word}`)).toEqual(['● reported', '▸ now', '○ not yet'])
    const window = sectionWindow(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], 0, 6, 3)
    expect(window.shown.map(row => row.item)).toEqual(['f', 'g', 'h'])
    expect([window.before, window.after]).toEqual([5, 0])
    expect(sectionWindow(['a', 'b'], 4, 0, 3)).toEqual({ shown: [{ item: 'a', index: 4 }, { item: 'b', index: 5 }], before: 0, after: 0 })
    expect([elapsed(0, 12 * 60_000), elapsed(0, 65 * 60_000)]).toEqual(['12 min', '1 h 05 min'])
  })
})

describe('the live meeting pane', () => {
  const FILE = `${ROOT}/.neuroflow/meetings/2026-10-07-lab.md`
  const files: Record<string, string> = {
    [`${ROOT}/.neuroflow/project_config.md`]: '---\nnf_schema: 1\nproject_name: Oddball\nactive_phase: data\n---\n',
    [FILE]: meeting('Lab meeting', '2026-10-07T14:00', '', LIVE_BODY),
  }
  const pane = (bodyColumns: number, isFocused = true, rows = 40) => ({
    plugin: 'neuroflow', surface: 'terminal', component: 'Pane', requestId: MEETING_PANE,
    props: { title: 'meeting', isFocused, bodyColumns, placement: 'inline', scroll: { offset: 0, bodyRows: 20 }, view: {} },
    viewport: { rows, columns: bodyColumns + 4 },
  })
  const setUp = (on: On) => {
    const fs = fakeFs(on, files, ROOT)
    mock.env(on, { HOME })
    const clock = mock.clock(on, { now: new Date(2026, 9, 7, 14, 0).getTime() })
    mock.store(on)
    const seen = { opens: [] as { id: string; focus?: boolean }[], ran: [] as string[], filled: [] as string[], closed: [] as string[] }
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('ui.open', ($, e) => {
      seen.opens.push(e as never)
      return { value: { isPlaced: true } }
    })
    on('ui.close', ($, e) => {
      seen.closed.push((e as { id: string }).id)
      return { value: undefined }
    })
    on('ui.status', () => ({ value: undefined }))
    on('ui.toast', () => ({ value: undefined }))
    on('command.run', ($, e) => {
      seen.ran.push(`${e.command} ${e.args}`.trim())
      return { text: '', ref: 1 }
    })
    on('prompt.fill', ($, e) => {
      seen.filled.push(e.text)
      return { isFilled: true, text: e.text, cursor: e.text.length }
    })
    return { ...seen, fs, clock }
  }

  test('--live opens the pane beside the prompt and hands the command to the prose; the pane follows the file', { options: { runtime: 'observe' } }, async ($, on) => {
    const { opens, ran, fs, clock } = setUp(on)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await $.command.run({ command: 'neuroflow:meeting', args: '--live lab' } as never)
    // The prose runs the meeting; the pane does not take the keys, so the notes keep going to the capture.
    expect(ran).toEqual(['neuroflow:meeting --live lab'])
    expect(opens).toHaveLength(1)
    expect(opens[0]).toMatchObject({ id: MEETING_PANE })
    expect(must(opens[0], 'the open').focus).toBe(undefined)
    await clock.advance(5 * 60_000)
    const ui = await $.ui.mount(pane(200, false) as never)
    const drawn = lines(await ui.drawn())
    expect(drawn[0]).toBe('◌ meeting')
    expect(drawn).toContain('Lab meeting · 14:00 · 5 min')
    expect(drawn).toContain('UPDATES 2')
    expect(drawn).toContain('● [hive:rerun-ica] Re-run ICA on sub-07 — @jana: done for all 30 subjects')
    expect(drawn).toContain('▸ [project:qc-report] QC report — @me')
    expect(drawn).toContain('TENSIONS 3')
    expect(drawn).toContain('○ Do we need a second pilot? (new)')
    expect(drawn).toContain('NEW TASKS 0')
    expect(drawn).toContain('DECISIONS 1')
    expect(drawn).toContain('· Keep the 0.1 Hz high-pass')
    expect(drawn.some(line => line.startsWith('▸ now · ● reported · ○ not yet'))).toBe(true)
    // Not holding the keys: its foot says how to give them.
    expect(drawn).toContain('/neuroflow:meeting --live 2026-10-07-lab gives it the keys')
    // The meeting goes on: a `next`, a task written by meeting_close.py --item, a decision.
    fs.files[FILE] = meeting('Lab meeting', '2026-10-07T14:00', 'linked_tasks:\n  - project:send-qc-table\n', LIVE_BODY.replace('## Decisions', '[14:06] next\n[14:07] d: Mastoid reference\n\n## Decisions'))
    await clock.advance(LIVE_POLL_MS)
    const after = lines(await ui.drawn())
    expect(after).toContain('● [project:qc-report] QC report — @me')
    expect(after).toContain('▸ Average or mastoid reference for the ERP? — @jana')
    expect(after).toContain('NEW TASKS 1')
    expect(after).toContain('· project:send-qc-table')
    expect(after).toContain('· Mastoid reference')
    await ui.unmount()
  })

  test('again while its capture runs: the pane takes the keys, answered in code; next and resolved fill the prompt; q closes', { options: { runtime: 'observe' } }, async ($, on) => {
    const { opens, ran, filled, closed, fs, clock } = setUp(on)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await $.command.run({ command: 'neuroflow:meeting', args: '--live 2026-10-07-lab' } as never)
    fs.files[`${ROOT}/.neuroflow/notes/.capturing`] = '.neuroflow/meetings/2026-10-07-lab.md#Notes\n'
    const again = await $.command.run({ command: 'neuroflow:meeting', args: '--live 2026-10-07-lab' } as never)
    expect(again.text).toContain('Meeting pane has the keys')
    expect(ran).toEqual(['neuroflow:meeting --live 2026-10-07-lab'])
    expect(opens.at(-1)).toMatchObject({ id: MEETING_PANE, focus: true })
    await clock.advance(500)
    const ui = await $.ui.mount(pane(70) as never)
    const tree = await ui.drawn()
    expect(keyProblems(tree, 'meeting')).toEqual([])
    // The updates run: next, no resolved yet.
    expect(buttons(tree).map(button => button.key)).toEqual(['nf-meeting-next', 'nf-meeting-reread', 'nf-meeting-close'])
    await ui.press({ key: 'nf-meeting-next' })
    expect(filled).toEqual(['next'])
    // A tension under discussion: resolved puts a decision note for it in the prompt, for the person to finish.
    fs.files[FILE] = meeting('Lab meeting', '2026-10-07T14:00', '', LIVE_BODY.replace('## Decisions', '[14:06] next\n\n## Decisions'))
    await clock.advance(500)
    await ui.press({ key: 'nf-meeting-reread' })
    await clock.advance(500)
    expect(buttons(await ui.drawn()).map(button => button.key)).toContain('nf-meeting-resolved')
    await ui.press({ key: 'nf-meeting-resolved' })
    expect(filled.at(-1)).toBe('d: Average or mastoid reference for the ERP? — ')
    await clock.advance(500)
    await ui.press({ key: 'nf-meeting-close' })
    expect(closed).toEqual([MEETING_PANE])
    expect(lines(await ui.drawn())[0]).toContain('No meeting is running')
    await ui.unmount()
  })

  test('narrow and short: stacked, fewer rows, no blank lines', { options: { runtime: 'observe' } }, async ($, on) => {
    setUp(on)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await $.command.run({ command: 'neuroflow:meeting', args: '--live lab' } as never)
    const ui = await $.ui.mount(pane(48, true, 24) as never)
    const drawn = lines(await ui.drawn())
    expect(drawn.every(line => line.length <= 48)).toBe(true)
    expect(drawn.indexOf('NEW TASKS 0')).toBeGreaterThan(drawn.indexOf('TENSIONS 3'))
    expect(drawn.filter(line => line.startsWith('○ ') || line.startsWith('▸ ') || line.startsWith('● ')).length).toBeLessThanOrEqual(6)
    expect(VIEW_KEYS.meeting).toEqual({ r: 'reread', q: 'close' })
    await ui.unmount()
  })

  test('outside --live, or with nobody at a surface, the prose runs alone', { options: { runtime: 'observe' } }, async ($, on) => {
    const { opens, ran } = setUp(on)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await $.command.run({ command: 'neuroflow:meeting', args: '--prepare lab' } as never)
    await $.command.run({ command: 'neuroflow:meeting', args: '--live no-such-meeting' } as never)
    expect(ran).toEqual(['neuroflow:meeting --prepare lab', 'neuroflow:meeting --live no-such-meeting'])
    expect(opens).toEqual([])
  })
})
