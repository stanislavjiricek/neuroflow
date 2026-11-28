// The AI area: ask about any view (in the background, streamed, or in Claude Code), give a task to
// Claude from the board, the drawer and quick capture, review its work (accept, changes, reject),
// "fix this", triage suggestions, the AI view; axe, the keyboard path, speed and visual baselines.

import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, keys, open, settled, test, SLOW_REASON, SLOW_RUNNER } from './fixtures'

async function axe(page: Page, label: string) {
  await settled(page)
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(result.violations.map(v => `${label}: ${v.id} (${v.impact}) ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(', ')}`)).toEqual([])
}

type Queue = { items: { slug: string; state: string }[] }
const queue = async (app: Page) => (await (await app.request.get('/api/ai/agent')).json()) as Queue

test('A asks about the view; the background answer streams in and the thread is kept', async ({ app }) => {
  await open(app, '/board?level=project')
  await keys(app, 'a')
  const panel = app.getByRole('dialog', { name: 'Ask Claude' })
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('textbox', { name: 'Your question' })).toBeFocused()
  await expect(panel).toContainText('About: board · project')
  await panel.getByRole('textbox', { name: 'Your question' }).fill('What should I do first?')
  const sent = app.waitForRequest(r => r.url().endsWith('/api/claude/ask'))
  await keys(app, 'Control+Enter')
  expect((await sent).postDataJSON()).toMatchObject({ prompt: 'What should I do first?', context: { view: 'board', level: 'project' } })
  await expect(panel.locator('.ap-thread__row.is-assistant').last()).toContainText('From the project memory: What should I do first?')
  await keys(app, 'Escape')
  await expect(panel).toBeHidden()
  await keys(app, 'g', 'q')
  await expect(app.locator('#ap-main h1')).toHaveText('Claude')
  await expect(app.locator('.ap-threadlink').first()).toContainText('What should I do first?')
})

test('a question for Claude Code waits there, through the bridge', async ({ app }) => {
  await open(app, '/project')
  await app.locator('.ap-askbubble').click()
  const panel = app.getByRole('dialog', { name: 'Ask Claude' })
  await panel.getByRole('textbox', { name: 'Your question' }).fill('Is the abstract on track?')
  await panel.getByRole('button', { name: 'Ask in Claude Code' }).click()
  await expect(panel).toContainText('Waiting in Claude Code: start it there.')
  await expect(app.locator('.ap-toast').last()).toContainText('Sent to Claude Code')
})

test('Shift+A gives the focused card to Claude; it works on its branch and the drawer reviews and accepts it', async ({ app }) => {
  await open(app, '/board?level=project')
  await keys(app, 'j')
  await expect(app.locator('[data-card="erp-plan"]')).toBeFocused()
  await keys(app, 'Shift+A')
  const dialog = app.getByRole('dialog', { name: 'Give a task to Claude' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('agent/erp-plan')
  await dialog.getByLabel('Turns per run').fill('25')
  const sent = app.waitForRequest(r => r.url().endsWith('/api/ai/agent/assign'))
  await dialog.getByRole('button', { name: 'Give it to Claude' }).click()
  expect((await sent).postDataJSON()).toMatchObject({ slug: 'erp-plan', mode: 'background', limits: [{ metric: 'turns', max: 25, per: 'run' }, { metric: 'minutes', max: 30, per: 'run' }], data: 'none' })
  await expect(dialog).toBeHidden()
  const card = app.locator('[data-col="review"] [data-card="erp-plan"]')
  await expect(card).toBeVisible()
  await expect(card).toContainText('@agent')
  await expect(card).toContainText('ready for review')
  await card.click()
  const drawer = app.getByRole('dialog', { name: /^Task: Draft the ERP analysis script/ })
  await expect(drawer).toContainText('Which baseline window')
  await expect(drawer).toContainText('analysis/plot_erps.py')
  await drawer.getByRole('button', { name: 'Show the diff' }).click()
  await expect(drawer.locator('.ap-agent__patch')).toContainText('+import mne')
  await axe(app, 'drawer with a review')
  await drawer.getByRole('button', { name: 'Accept and merge' }).click()
  await expect(app.locator('.ap-toast').last()).toContainText('merged into main')
  await keys(app, 'Escape')
  await expect(app.locator('[data-col="done"] [data-card="erp-plan"]')).toHaveCount(1)
})

test('ask for changes runs again; reject gives the task back without an owner', async ({ app }) => {
  await open(app, '/board?level=project')
  await app.locator('[data-card="line-noise"]').click()
  const drawer = app.getByRole('dialog', { name: /^Task: Check line noise/ })
  await drawer.getByRole('button', { name: /Give it to Claude/ }).click()
  await app.getByRole('dialog', { name: 'Give a task to Claude' }).getByRole('button', { name: 'Give it to Claude' }).click()
  await expect.poll(async () => (await queue(app)).items.find(i => i.slug === 'line-noise')?.state).toBe('review')
  await app.getByRole('dialog', { name: /^Task: Check line noise/ }).getByLabel('What to change (for Ask for changes)').fill('Use the second lab only.')
  await app.getByRole('dialog', { name: /^Task: Check line noise/ }).getByRole('button', { name: 'Ask for changes' }).click()
  await expect(app.locator('.ap-toast').last()).toContainText('Claude runs again')
  await expect(app.getByRole('dialog', { name: /^Task: Check line noise/ })).toContainText('run 2', { timeout: 5000 })
  await app.getByRole('dialog', { name: /^Task: Check line noise/ }).getByRole('button', { name: 'Reject' }).click()
  await expect(app.locator('.ap-toast').last()).toContainText('the task is yours again')
  await keys(app, 'Escape')
  await expect(app.locator('[data-col="ready"] [data-card="line-noise"]')).not.toContainText('@')
})

test('quick capture with @agent makes the task and gives it to Claude', async ({ app }) => {
  await open(app, '/board?level=project')
  await keys(app, 'c')
  await app.locator('#ap-capture-input').fill('plot the topographies @agent #eeg')
  const sent = app.waitForRequest(r => r.url().endsWith('/api/ai/agent/assign'))
  await keys(app, 'Enter')
  expect((await sent).postDataJSON()).toMatchObject({ title: 'plot the topographies', tags: ['eeg'], mode: 'background' })
  await expect(app.locator('.ap-toast').last()).toContainText('Given to Claude')
  await expect(app.locator('[data-card="plot-the-topographies"]')).toContainText('@agent')
})

test('fix this hands a finding to Claude Code, triage suggests, the AI view drafts a health update', async ({ app }) => {
  await open(app, '/project')
  const fix = app.getByRole('button', { name: /Fix this in Claude Code: One task is overdue/ })
  const sent = app.waitForRequest(r => r.url().endsWith('/api/ai/fix'))
  await fix.click()
  expect((await sent).postDataJSON()).toEqual({ kind: 'attention', text: 'One task is overdue: Share the channel map with the lab' })
  await expect(fix).toHaveText('Sent to Claude Code')
  await keys(app, 'g', 'i')
  await app.getByRole('button', { name: 'Suggest how to triage' }).click()
  const row = app.locator('.ap-triage__row').first()
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Dismiss' }).click()
  await keys(app, 'g', 'q')
  await app.getByRole('button', { name: 'Draft a health update' }).click()
  const panel = app.getByRole('dialog', { name: 'Ask Claude' })
  await expect(panel).toContainText('Status: at risk')
})

test('a shared screen shows no Claude: no bubble, no threads', async ({ app }) => {
  await open(app, '/ai?screen=1')
  await expect(app.locator('#ap-main')).toContainText('private')
  await expect(app.locator('.ap-askbubble')).toHaveCount(0)
})

for (const scheme of ['dark', 'light'] as const) {
  test(`axe: the AI view, the ask panel and the assign dialog in ${scheme}`, async ({ app }) => {
    await app.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await open(app, '/ai?thread=t-20261126-a1b2c3')
    await expect(app.locator('.ap-thread__row').first()).toBeVisible()
    await axe(app, 'ai view')
    await keys(app, 'a')
    await expect(app.getByRole('dialog', { name: 'Ask Claude' })).toBeVisible()
    await axe(app, 'ask panel')
    await keys(app, 'Escape')
    await open(app, '/board?level=project')
    await keys(app, 'j', 'Shift+A')
    await expect(app.getByRole('dialog', { name: 'Give a task to Claude' })).toBeVisible()
    await axe(app, 'assign dialog')
  })

  for (const width of [1440, 390]) {
    test(`the AI view in ${scheme} at ${width}`, async ({ app }) => {
      await app.setViewportSize({ width, height: width > 500 ? 960 : 844 })
      await app.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      await open(app, '/ai?thread=t-20261126-a1b2c3')
      await expect(app.locator('.ap-thread__row').first()).toBeVisible()
      await expect(app.locator('.ap-nav .ap-count')).toHaveText('4')
      await expect(app).toHaveScreenshot(`ai-${scheme}-${width}.png`, { fullPage: true })
    })
  }
}

test('the view change to Claude takes under 100 ms', async ({ page, request }) => {
  test.skip(SLOW_RUNNER, SLOW_REASON)
  await request.post('/__mock/reset')
  await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort())
  await page.goto('/?nosw')
  await expect(page.locator('.ap-pcard').first()).toBeVisible()
  const link = page.locator('.ap-nav__link', { hasText: 'Claude' })
  await link.hover()
  await page.waitForTimeout(150)
  const ms = await link.evaluate(el => new Promise<number>(resolve => {
    const t0 = performance.now()
    ;(el as HTMLElement).click()
    const check = () => {
      if (document.querySelector('#ap-main h1')?.textContent === 'Claude' && document.querySelector('.ap-threadlink')) requestAnimationFrame(() => resolve(performance.now() - t0))
      else requestAnimationFrame(check)
    }
    check()
  }))
  console.log(`view change to Claude: ${ms.toFixed(1)} ms`)
  expect(ms).toBeLessThan(100)
})
