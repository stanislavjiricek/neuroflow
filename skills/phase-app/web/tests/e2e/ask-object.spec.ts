// Claude on any object: every kind of object opens the ask panel with its chip, from its "Claude" button;
// `a` on a focused object asks about it (and about the view with nothing in focus); Ask sends
// context.object; Give a task goes through POST /api/ai/give and says where the work went; axe on the
// button and the panel; nothing of it on a shared screen.

import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import { expect, keys, open, settled, test } from './fixtures'

async function axe(page: Page, label: string) {
  await settled(page)
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(result.violations.map(v => `${label}: ${v.id} (${v.impact}) ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(', ')}`)).toEqual([])
}

type Obj = { kind: string; id: string; title: string; level?: string; project?: string }
const objectOf = async (loc: Locator): Promise<Obj> => JSON.parse((await loc.getAttribute('data-ask')) ?? 'null') as Obj
const WORD: Record<string, string> = {
  task: 'task', stop: 'agenda item', page: 'wiki page', figure: 'figure', run: 'run', decision: 'decision', person: 'person', item: 'item', finding: 'finding',
}
const MEETING = '/meetings/view?level=hive:example-lab&file=2026-11-27-lab-meeting.md'

/** Rests the pointer on the object, clicks its Claude button and checks the panel's chip; closes the panel. */
async function askFromButton(app: Page, loc: Locator, kind: string): Promise<Obj> {
  await expect(loc).toBeVisible()
  const obj = await objectOf(loc)
  expect(obj.kind).toBe(kind)
  await loc.hover()
  const button = app.getByRole('button', { name: /^Claude/ })
  await expect(button).toBeVisible()
  await expect(button).toHaveAccessibleDescription(`${WORD[kind]} · ${obj.title}`)
  await button.click()
  const panel = app.getByRole('dialog', { name: 'Ask Claude' })
  await expect(panel).toBeVisible()
  await expect(panel.locator('.ap-askobj')).toContainText(WORD[kind]!)
  await expect(panel.locator('.ap-askobj')).toContainText(obj.title)
  await keys(app, 'Escape')
  await expect(panel).toBeHidden()
  return obj
}

test('every kind of object opens the panel with its chip from its Claude button', async ({ app }) => {
  const cases: [string, string, string][] = [
    ['/board?level=project', '[data-card="erp-plan"]', 'task'],
    ['/inbox', '.ap-irow[data-ask*=\'"kind":"item"\']', 'item'],
    ['/inbox', '.ap-irow[data-ask*=\'"kind":"task"\']', 'task'],
    [MEETING, '.ap-stop[data-ask]', 'stop'],
    ['/wiki', '.kn-pages__item[data-ask]', 'page'],
    ['/wiki', '.kn-graph__dot[data-ask]', 'page'],
    ['/figures', 'tr[data-figure][data-ask]', 'figure'],
    ['/glia', 'tr[data-rule][data-ask]', 'item'],
    ['/glia', 'tr[data-ask*=\'"kind":"run"\']', 'run'],
    ['/decisions', '.ap-decisions li[data-ask]', 'decision'],
    ['/project', '.ap-decisions li[data-ask]', 'decision'],
    ['/project', '.ap-attention li[data-ask]', 'finding'],
    ['/lab?tab=roster', 'tr[data-ask*=\'"kind":"person"\']', 'person'],
  ]
  for (const [path, selector, kind] of cases) {
    await open(app, path)
    await askFromButton(app, app.locator(selector).first(), kind)
  }
})

test('a notification opens the panel with its chip', async ({ app }) => {
  await app.context().grantPermissions(['notifications'])
  await open(app, '/')
  await app.locator('.ap-header').getByRole('button', { name: 'Enable notifications' }).click()
  await expect(app.locator('.ap-header .ap-bell.is-on')).toBeVisible()
  await app.request.post('/__mock/emit', { data: {
    type: 'chat', level: 'hive:example-lab', room: 'general', by: 'alex', reset: false,
    lines: [{ id: 'm-0000000000a1', at: '2026-11-27T10:00:30Z', text: '@jana are you in today?', mentions: ['jana'] }],
  } })
  await expect(app.locator('.ap-header .ap-bell')).toContainText('1 new')
  await app.locator('.ap-header .ap-bell').click()
  await expect(app.locator('#ap-main h1')).toHaveText('Notifications')
  await askFromButton(app, app.locator('.ap-note[data-ask]').first(), 'item')
})

test('a on a focused object asks about it; with nothing in focus, about the view', async ({ app }) => {
  await open(app, '/board?level=project')
  await keys(app, 'j')
  const card = app.locator('[data-card="erp-plan"]')
  await expect(card).toBeFocused()
  // the keyboard's focus shows the button at once
  await expect(app.getByRole('button', { name: /^Claude/ })).toBeVisible()
  await keys(app, 'a')
  const panel = app.getByRole('dialog', { name: 'Ask Claude' })
  await expect(panel).toBeVisible()
  await expect(panel.locator('.ap-askobj')).toContainText('task')
  await expect(panel.locator('.ap-askobj')).toContainText('Draft the ERP analysis script')
  await expect(panel.getByRole('textbox', { name: 'Your question' })).toBeFocused()
  await panel.getByRole('textbox', { name: 'Your question' }).fill('What is missing here?')
  const sent = app.waitForRequest(r => r.url().endsWith('/api/claude/ask'))
  await keys(app, 'Control+Enter')
  expect((await sent).postDataJSON()).toMatchObject({
    prompt: 'What is missing here?',
    context: { view: 'board', level: 'project', object: { kind: 'task', id: 'erp-plan', title: 'Draft the ERP analysis script from the frozen plan', level: 'project', project: 'oddball-eeg' } },
  })
  await expect(panel.locator('.ap-thread__row.is-assistant').last()).toContainText('From the project memory')
  await keys(app, 'Escape')
  await expect(panel).toBeHidden()
  await expect(card).toBeFocused()

  // a row with nothing else to focus takes the focus itself: Tab to a figure, then a
  await open(app, '/figures')
  const row = app.locator('tr[data-figure]').first()
  await row.focus()
  await keys(app, 'a')
  await expect(panel.locator('.ap-askobj')).toContainText('figure')
  await keys(app, 'Escape')
  await expect(panel).toBeHidden()

  // nothing in focus: the view, no chip
  await open(app, '/board?level=project')
  await keys(app, 'a')
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('About: board · project')
  await expect(panel.locator('.ap-askobj')).toHaveCount(0)
})

test('Ask in Claude Code carries the object through the bridge', async ({ app }) => {
  await open(app, '/decisions')
  const item = app.locator('.ap-decisions li[data-ask]').first()
  const obj = await objectOf(item)
  await item.focus()
  await keys(app, 'a')
  const panel = app.getByRole('dialog', { name: 'Ask Claude' })
  await panel.getByRole('textbox', { name: 'Your question' }).fill('Why was this decided?')
  const sent = app.waitForRequest(r => r.url().endsWith('/api/ai/session'))
  await panel.getByRole('button', { name: 'Ask in Claude Code' }).click()
  expect((await sent).postDataJSON()).toMatchObject({ prompt: 'Why was this decided?', context: { view: 'decisions', object: obj } })
  await expect(panel).toContainText('Waiting in Claude Code')
})

test('Give a task: a task goes as its slug, to the background, or to the live session when one is open', async ({ app }) => {
  await open(app, '/board?level=project')
  await keys(app, 'j', 'a')
  const panel = app.getByRole('dialog', { name: 'Ask Claude' })
  await expect(panel).toBeVisible()
  await panel.getByLabel('Give a task').check()
  await expect(panel).toContainText('Claude takes this task as it stands')
  await axe(app, 'give a task about a task')
  const sent = app.waitForRequest(r => r.url().endsWith('/api/ai/give'))
  await panel.getByRole('button', { name: 'Give this task to Claude' }).click()
  expect((await sent).postDataJSON()).toEqual({ project: 'oddball-eeg', slug: 'erp-plan', to: 'auto' })
  await expect(panel.getByRole('status')).toHaveText('Given to Claude: queued in the background.')
  await expect(app.locator('.ap-toast').last()).toContainText('Given to Claude: queued in the background')
  await keys(app, 'Escape')
  await expect(app.locator('[data-col="review"] [data-card="erp-plan"]')).toContainText('@agent')

  await app.request.post('/__mock/session', { data: { project: 'oddball-eeg', live: true } })
  await app.locator('[data-card="line-noise"]').focus()
  await keys(app, 'a')
  await panel.getByLabel('Give a task').check()
  await panel.getByRole('button', { name: 'Give this task to Claude' }).click()
  await expect(panel.getByRole('status')).toHaveText('Given to Claude: to your Claude Code session in oddball-eeg.')
})

test('Give a task about another object makes a new task with the object as its note', async ({ app }) => {
  await open(app, '/figures')
  const row = app.locator('tr[data-figure]').first()
  const obj = await objectOf(row)
  await row.focus()
  await keys(app, 'a')
  const panel = app.getByRole('dialog', { name: 'Ask Claude' })
  await panel.getByLabel('Give a task').check()
  const field = panel.getByRole('textbox', { name: 'What Claude should do' })
  await expect(panel.getByRole('button', { name: /Give the task to Claude/ })).toBeDisabled()
  await field.fill('Check the baseline of this figure')
  await axe(app, 'give a task about a figure')
  const sent = app.waitForRequest(r => r.url().endsWith('/api/ai/give'))
  await keys(app, 'Control+Enter')
  const body = (await sent).postDataJSON() as { title: string; notes: string; object: Obj; to: string }
  expect(body).toMatchObject({ title: 'Check the baseline of this figure', object: obj, to: 'auto' })
  expect(body.notes).toContain(`“${obj.title}”`)
  await expect(panel.getByRole('status')).toHaveText('Given to Claude: queued in the background.')
  await expect(field).toHaveValue('')
})

for (const scheme of ['dark', 'light'] as const) {
  test(`axe: the Claude button and the panel about an object in ${scheme}`, async ({ app }) => {
    await app.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await open(app, '/inbox')
    await keys(app, 'j')
    const button = app.getByRole('button', { name: /^Claude/ })
    await expect(button).toBeVisible()
    await expect(button).toHaveAttribute('aria-keyshortcuts', 'A')
    const box = (await button.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(24)
    expect(box.height).toBeGreaterThanOrEqual(24)
    await axe(app, 'the Claude button')
    await keys(app, 'a')
    await expect(app.getByRole('dialog', { name: 'Ask Claude' })).toBeVisible()
    await axe(app, 'the panel about an object')
  })
}

test('the button can take the focus and shows it; Escape hides it for the pointer', async ({ app }) => {
  await open(app, '/board?level=project')
  await app.locator('[data-card="erp-plan"]').hover()
  const button = app.getByRole('button', { name: /^Claude/ })
  await expect(button).toBeVisible()
  await button.focus()
  expect(await button.evaluate(el => getComputedStyle(el).outlineStyle)).not.toBe('none')
  await keys(app, 'Enter')
  await expect(app.getByRole('dialog', { name: 'Ask Claude' })).toBeVisible()
  await keys(app, 'Escape')
  await expect(app.getByRole('dialog', { name: 'Ask Claude' })).toBeHidden()
  // the pointer's button goes with Escape; nothing has the keyboard's focus on a fresh page
  await open(app, '/inbox')
  await app.locator('.ap-irow').first().hover()
  await expect(button).toBeVisible()
  await keys(app, 'Escape')
  await expect(button).toBeHidden()
})

test('a shared screen shows no Claude button and a asks nothing', async ({ app }) => {
  await open(app, '/board?level=project&screen=1')
  const card = app.locator('[data-card]').first()
  await card.hover()
  await card.focus()
  await app.waitForTimeout(300)
  await expect(app.locator('.ap-askhere')).toHaveCount(0)
  await keys(app, 'a')
  await expect(app.getByRole('dialog', { name: 'Ask Claude' })).toHaveCount(0)
})

test('Give a task about a flowie task changes it on the flowie: no project task, and Mark done needs no Claude', async ({ app }) => {
  await open(app, '/board?level=flowie')
  await app.locator('[data-card="qc-report"]').focus()
  await keys(app, 'a')
  const panel = app.getByRole('dialog', { name: 'Ask Claude' })
  await panel.getByLabel('Give a task').check()
  await expect(panel).toContainText('Claude changes this task on your flowie')
  await axe(app, 'give a task about a flowie task')
  await panel.getByRole('textbox', { name: 'What Claude should do' }).fill('move it to the archive')
  const sent = app.waitForRequest(r => r.url().endsWith('/api/ai/give'))
  await panel.getByRole('button', { name: /Ask Claude to do it/ }).click()
  const body = (await sent).postDataJSON() as { title: string; object: Obj; project?: string; notes?: string; to: string }
  expect(body).toMatchObject({ title: 'move it to the archive', object: { kind: 'task', id: 'qc-report', level: 'flowie' }, to: 'auto' })
  expect(body.project).toBeUndefined()
  await expect(panel.getByRole('status')).toHaveText('Claude is changing it on your flowie.')
  await expect(panel.locator('.ap-thread')).toContainText('On the board:')
  await keys(app, 'Escape')
  await expect(app.locator('[data-col="active"] [data-card="qc-report"]')).toHaveCount(0)
  await open(app, '/board?level=project')
  await expect(app.locator('[data-card*="move-it"]')).toHaveCount(0)

  await open(app, '/board?level=flowie')
  await app.locator('[data-card="review-manuscript"]').focus()
  await keys(app, 'a')
  await panel.getByLabel('Give a task').check()
  const moved = app.waitForRequest(r => r.url().endsWith('/api/tasks/move'))
  await panel.getByRole('button', { name: 'Mark done' }).click()
  expect((await moved).postDataJSON()).toEqual({ level: 'flowie', slug: 'review-manuscript', to: 'done' })
  await expect(panel.getByRole('status')).toHaveText('Moved to done.')
})
