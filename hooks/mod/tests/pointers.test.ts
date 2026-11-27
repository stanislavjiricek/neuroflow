// Pointer tasks on the boards (commands/tasks.md → Pointer tasks): a flowie task file with `ref: hive:{org}/{repo}#{slug}`
// is drawn as its hive task, read from the local hive clone, marked ⬡ with the word "team" in the foot.
import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import { completions } from '../lib/complete'
import { VIEW_KEYS } from '../lib/keys'
import { cells } from '../lib/layout'
import { TEAM, hiveForRef, levelCardLine, loadTaskView, parseRef, takeCommand } from '../lib/tasks'
import { boardFoot, cardLegend, cardRows } from '../features/views'
import { answerAsks } from './ask'
import { buttons, keyProblems, lines } from './drawn'
import { fakeFs } from './fakefs'
import { memIo } from './memio'
import { must, stubFocus } from './strict'

const HOME = '/home/me'
const ROOT = '/work/oddball'
const TODAY = '2026-10-07'
const pointer = (ref: string): string => `---\nref: ${ref}\ncreated: 2026-10-01\n---\n\nMy private notes.\n`
const task = (title: string, extra = ''): string => `---\ntitle: ${title}\n${extra}created: 2026-09-01\n---\n`

const FILES: Record<string, string> = {
  [`${ROOT}/.neuroflow/project_config.md`]: '---\nnf_schema: 1\nproject_name: Oddball\nactive_phase: data\n---\n',
  [`${ROOT}/.git/config`]: '[remote "origin"]\n\turl = git@github.com:example-lab/oddball-eeg.git\n',
  [`${HOME}/.neuroflow/flowie/tasks/inbox/read-paper.md`]: task('Read paper'),
  // In the flowie's `active` folder, but its hive task is in review now: the hive wins.
  [`${HOME}/.neuroflow/flowie/tasks/active/rerun-ica.md`]: pointer('hive:example-lab/hive#rerun-ica'),
  [`${HOME}/.neuroflow/flowie/tasks/inbox/shipped.md`]: pointer('hive:example-lab/hive#shipped'),
  [`${HOME}/.neuroflow/flowie/tasks/inbox/gone.md`]: pointer('hive:example-lab/hive#gone'),
  [`${HOME}/.neuroflow/flowie/tasks/inbox/elsewhere.md`]: pointer('hive:other-lab/hive#their-task'),
  [`${HOME}/.neuroflow/flowie/projects/projects.json`]: JSON.stringify({ projects: [{ id: 'oddball-eeg', repos: ['git@github.com:example-lab/oddball-eeg.git'] }] }),
  // The clone's folder has another name than the repository: its origin decides.
  [`${HOME}/.neuroflow/hives/lab-team/.git/config`]: '[remote "origin"]\n\turl = https://github.com/Example-Lab/hive.git\n',
  [`${HOME}/.neuroflow/hives/lab-team/tasks/review/rerun-ica.md`]: task('Rerun ICA on sub-07', 'owner: jana\ndue: 2026-10-01\nproject: oddball-eeg\n'),
  [`${HOME}/.neuroflow/hives/lab-team/tasks/done/shipped.md`]: task('Shipped'),
  [`${HOME}/.neuroflow/hives/lab-team/tasks/inbox/poster.md`]: task('Review poster', 'project: oddball-eeg\n'),
  [`${HOME}/.neuroflow/user.yaml`]: 'flowie_handle: me\nhives: [example-lab/hive]\n',
}

describe('reading a pointer', () => {
  test('ref: hive:{org}/{repo}#{slug}, the rest is notes; an ordinary task is no pointer', () => {
    expect(parseRef(pointer('hive:example-lab/hive#rerun-ica'))).toEqual({ hive: 'example-lab/hive', slug: 'rerun-ica' })
    expect(parseRef(task('Rerun ICA'))).toBe(null)
    expect(parseRef(pointer('example-lab/hive#rerun-ica'))).toBe(null)
  })

  test('the clone by its origin, else a folder named {org}-{repo} or {repo}', () => {
    const clones = [
      { name: 'lab-team', dir: '/h/lab-team', repo: 'example-lab/hive' },
      { name: 'other-lab-hive', dir: '/h/other-lab-hive', repo: null },
      { name: 'notes', dir: '/h/notes', repo: null },
    ]
    expect(hiveForRef(clones, 'Example-Lab/Hive')?.name).toBe('lab-team')
    expect(hiveForRef(clones, 'other-lab/hive')?.name).toBe('other-lab-hive')
    expect(hiveForRef(clones, 'someone/notes')?.name).toBe('notes')
    expect(hiveForRef(clones, 'nobody/here')).toBe(null)
  })

  test('the glyph is one cell wide, like the board\'s other marks', () => {
    expect(cells(TEAM)).toBe(1)
  })
})

describe('pointers on the flowie board', () => {
  test('drawn as the hive task, in its column; a closed one counts as done; unreachable and dangling ones are named in the foot', async () => {
    const view = await loadTaskView(memIo(FILES, { home: HOME }), ROOT, HOME, TODAY)
    const flowie = must(view.levels.find(level => level.kind === 'flowie'), 'the flowie level')
    const columns = Object.fromEntries(flowie.board.columns.map(column => [column.id, column.cards.map(card => card.slug)]))
    expect(columns).toEqual({ inbox: ['read-paper'], active: [], review: ['rerun-ica'] })
    const card = must(flowie.board.columns.find(column => column.id === 'review')?.cards[0], 'the pointer card')
    // Every field is the hive task's; the slug is the pointer file's, which /tasks --level flowie --move takes.
    expect(card).toMatchObject({ slug: 'rerun-ica', title: 'Rerun ICA on sub-07', owner: 'jana', due: '2026-10-01', overdue: true, project: 'oddball-eeg', isMine: true })
    expect(card.team).toEqual({ hive: 'example-lab/hive', folder: 'lab-team', slug: 'rerun-ica' })
    expect(levelCardLine(card, 'flowie')).toBe(`◆ ${TEAM} ⚠ Rerun ICA on sub-07 @jana due 10-01`)
    expect(flowie.board.done).toBe(1)
    expect([flowie.unreachable, flowie.dangling]).toEqual([1, 1])
    expect(boardFoot(flowie)).toBe('done 1 · archived 0 · level: flowie · ◆ oddball-eeg (this project) · ⬡ team · ⚠ overdue · 1 team task not reachable here · 1 pointer leads nowhere — /neuroflow:tasks')
    // The dashboard's tasks tab marks it too, with its word.
    const row = must(cardRows(view).find(item => item.title === 'Rerun ICA on sub-07'), 'the tasks tab row')
    expect(row.marks).toBe(`◆ ${TEAM} ⚠`)
    expect(cardLegend(view)).toContain(`${TEAM} team task`)
    // Without pointers, nothing of the kind in the foot.
    const hive = must(view.levels.find(level => level.kind === 'hive'), 'the hive level')
    expect(boardFoot(hive)).not.toContain(TEAM)
  })

  test('plural words in the foot', () => {
    const level = { kind: 'flowie' as const, name: 'flowie', mine: 0, project: null, board: { columns: [], openColumns: [], done: 0, archived: 0 }, unreachable: 2, dangling: 3 }
    expect(boardFoot(level)).toBe('done 0 · archived 0 · level: flowie · 2 team tasks not reachable here · 3 pointers lead nowhere — /neuroflow:tasks')
  })

  test('typeahead: pointer slugs at flowie level, marked as team tasks; --take offers the hive cards not taken yet', async () => {
    const tasks = await loadTaskView(memIo(FILES, { home: HOME }), ROOT, HOME, TODAY)
    const context = { phase: 'data', visited: [], recommended: [], tasks }
    const rows = (text: string) => {
      const token = /\S*$/.exec(text)?.[0] ?? ''
      return completions({ text, cursor: text.length, token, start: text.length - token.length }, context).map(row => `${row.text} | ${row.description ?? ''}`)
    }
    expect(rows('/neuroflow:tasks --level flowie --move r')).toEqual(['read-paper | Read paper · inbox', `rerun-ica | ${TEAM} team · Rerun ICA on sub-07 · review`])
    expect(rows('/neuroflow:tasks --level flowie --move rerun-ica d')).toEqual(['done | move rerun-ica here'])
    // rerun-ica is on the flowie board already; poster is not.
    expect(rows('/neuroflow:tasks --level flowie --take p')).toEqual(['poster | Review poster · lab-team · inbox'])
    expect(rows('/neuroflow:tasks --level flowie --take r')).toEqual([])
    expect(rows('/neuroflow:tasks --level flowie --hive other --take p')).toEqual([])
  })
})

describe('pointers in a session', () => {
  const pane = {
    plugin: 'neuroflow', surface: 'terminal', component: 'Pane', requestId: 'nf-board',
    props: { title: 'tasks', isFocused: true, bodyColumns: 140, placement: 'inline', scroll: { offset: 0, bodyRows: 24 }, view: {} },
  }
  const setUp = (on: On) => {
    fakeFs(on, FILES, ROOT)
    mock.env(on, { HOME })
    const clock = mock.clock(on, { now: new Date(2026, 9, 7, 9, 0).getTime() })
    mock.store(on)
    const seen = { filled: [] as string[], ran: [] as string[], toasts: [] as string[], dialog: answerAsks(on, () => 'Move it') }
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('ui.close', () => ({ value: undefined }))
    on('ui.status', () => ({ value: undefined }))
    stubFocus(on)
    on('ui.toast', ($, e) => {
      seen.toasts.push(JSON.stringify(e))
      return { value: undefined }
    })
    on('command.run', ($, e) => {
      seen.ran.push(`${e.command} ${e.args}`.trim())
      return { text: '', ref: 1 }
    })
    on('prompt.fill', ($, e) => {
      seen.filled.push(e.text)
      return { isFilled: true, text: e.text, cursor: e.text.length }
    })
    return { ...seen, clock }
  }

  test('a pointer card\'s move only fills the prompt, at flowie level; a hive card can be taken with t, which fills the prompt too', { options: { runtime: 'observe' } }, async ($, on) => {
    const { filled, ran, toasts, dialog, clock } = setUp(on)
    await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
    await $.command.run({ command: 'neuroflow:tasks', args: '' } as never)
    const ui = await $.ui.mount(pane as never)
    const enter = async (key: string) => {
      await clock.advance(500)
      await ui.press({ key })
    }
    // The boards open on the flowie's: the first level with tasks of this project.
    await clock.advance(500)
    const flowie = await ui.drawn()
    expect(lines(flowie).join('\n')).toContain('⬡ team · ⚠ overdue · 1 team task not reachable here · 1 pointer leads nowhere — /neuroflow:tasks')
    expect(buttons(flowie).find(button => button.key === 'nf-card-rerun-ica')?.label).toContain(`◆ ${TEAM} ⚠ Rerun ICA on sub-07`)
    await enter('nf-card-rerun-ica')
    // A flowie card is no hive card: no take here.
    expect(buttons(await ui.drawn()).some(button => button.key === 'nf-board-take')).toBe(false)
    await enter('nf-move-done')
    // The move goes to the hive task first, which is pushed only after the person's yes: it is the person's to send.
    expect(filled).toEqual(['/neuroflow:tasks --level flowie --move rerun-ica done'])
    expect([ran, dialog.asked]).toEqual([[], []])
    expect(toasts.join(' ')).toContain('it moves the team task')
    // An ordinary flowie card still moves after a yes.
    await enter('nf-card-read-paper')
    await enter('nf-move-ready')
    expect(ran).toEqual(['neuroflow:tasks --level flowie --move read-paper ready'])
    // On the hive board: a picked card offers t: take, unless it is on the flowie board already.
    await enter('nf-level-hive:lab-team')
    await enter('nf-card-rerun-ica')
    expect(buttons(await ui.drawn()).some(button => button.key === 'nf-board-take')).toBe(false)
    await enter('nf-board-cancel')
    await enter('nf-card-poster')
    const picked = await ui.drawn()
    expect(keyProblems(picked, 'board')).toEqual([])
    expect(buttons(picked).find(button => button.key === 'nf-board-take')).toMatchObject({ label: 'take', hotkey: 't' })
    await enter('nf-board-take')
    expect(filled.at(-1)).toBe(takeCommand('lab-team', 'poster'))
    expect(filled.at(-1)).toBe('/neuroflow:tasks --level flowie --take poster --hive lab-team')
    expect(ran).toHaveLength(1)
    // The pick is put back.
    expect(buttons(await ui.drawn()).some(button => button.key.startsWith('nf-move-'))).toBe(false)
    expect(VIEW_KEYS.board.t).toBe('take')
    await ui.unmount()
  })
})
