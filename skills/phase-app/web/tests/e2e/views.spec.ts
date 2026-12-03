// Every view opens with its data, from the nav, from the keyboard and from the palette; Peek and
// the shared screen behave.

import { expect, keys, open, test } from './fixtures'

const VIEWS: [string, string][] = [
  ['/', 'Home'], ['/project', 'oddball-eeg'], ['/board', 'Board'], ['/notifications', 'Notifications'],
  ['/news', 'News'], ['/health', 'Health'], ['/settings', 'Settings'], ['/wiki', 'Wiki'],
]

test('every view opens with its data', async ({ app }) => {
  for (const [path, title] of VIEWS) {
    await open(app, path)
    await expect(app.locator('#ap-main h1')).toHaveText(title)
  }
  await open(app, '/')
  await expect(app.locator('.ap-pcard')).toHaveCount(4)
  await open(app, '/project')
  await expect(app.locator('[data-phase]')).toHaveCount(19)
  await open(app, '/news')
  await expect(app.getByText('The neuroflow app: your projects, boards and inbox in a window beside Claude Code.')).toBeVisible()
  await open(app, '/health')
  await expect(app.locator('.ap-table tbody tr')).toHaveCount(3)
})

test('the keyboard reaches every view: g then a letter', async ({ app }) => {
  await open(app)
  const go: [string, string][] = [['p', 'oddball-eeg'], ['b', 'Board'], ['i', 'Notifications'], ['n', 'News'], ['y', 'Health'], ['s', 'Settings'], ['m', 'Meetings'], ['h', 'Home']]
  for (const [key, title] of go) {
    await keys(app, 'g', key)
    await expect(app.locator('#ap-main h1')).toHaveText(title)
  }
  await app.goBack()
  await expect(app.locator('#ap-main h1')).toHaveText('Meetings')
})

test('the phase ring: pick a phase with the keyboard and read its record', async ({ app }) => {
  await open(app, '/project')
  await expect(app.locator('.ap-ring__turn')).toHaveAttribute('data-turn', '-151.579')
  const current = app.locator('[data-phase="data-preprocess"]')
  await current.focus()
  await keys(app, 'h')
  await expect(app).toHaveURL(/phase=data$/)
  await expect(app.locator('.ap-phasepanel h2')).toHaveText('data')
  await expect(app.locator('.ap-phasepanel')).toContainText('Keep sub-13 although the session ended 4 minutes early')
  await expect(app.locator('[data-phase="data"]')).toBeFocused()
  await app.locator('[data-phase="ideation"]').click()
  await expect(app.locator('.ap-phasepanel')).toContainText('Study the oddball P3b under divided attention')
})

test('the palette lists every command and sends one through the bridge', async ({ app, request }) => {
  await open(app)
  await keys(app, 'Control+k')
  const input = app.getByRole('combobox', { name: 'Search commands and views' })
  await expect(input).toBeFocused()
  const { commands } = await (await request.get('/api/commands')).json() as { commands: unknown[] }
  await expect(app.locator('.ap-palette__item', { hasText: '/neuroflow:' })).toHaveCount(commands.length)
  await input.fill('data-prep')
  await expect(app.locator('.ap-palette__item').first()).toContainText('/neuroflow:data-preprocess')
  await keys(app, 'Enter')
  await expect(app.locator('.ap-toast')).toContainText('Sent /neuroflow:data-preprocess to Claude Code')
  await keys(app, 'Control+k')
  await app.getByRole('combobox').fill('health')
  await keys(app, 'Enter')
  await expect(app.locator('#ap-main h1')).toHaveText('Health')
})

test('quick capture parses one line into a task on the board', async ({ app }) => {
  await open(app, '/board')
  await keys(app, 'c')
  const field = app.locator('#ap-capture-input')
  await expect(field).toBeFocused()
  await field.fill('tomorrow 14:00 check ICA #eeg @jana')
  await expect(app.locator('#ap-capture-parse')).toContainText('check ICA')
  await expect(app.locator('#ap-capture-parse')).toContainText('due tomorrow 14:00')
  await expect(app.locator('#ap-capture-parse')).toContainText('#eeg')
  await keys(app, 'Enter')
  const card = app.locator('[data-col="inbox"] .ap-card', { hasText: 'check ICA' })
  await expect(card).toBeVisible()
  await expect(card).toContainText('@jana')
  await expect(card).toContainText('tomorrow')
  await expect(app.locator('.ap-toast')).toContainText('Added “check ICA”')
})

test('? lists the shortcuts, each with its key', async ({ app }) => {
  await open(app, '/board')
  await keys(app, 'Shift+?')
  const dialog = app.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('Ctrl K')
  await expect(dialog).toContainText('Move the card one column right')
  await keys(app, 'Escape')
  await expect(dialog).toBeHidden()
})

test('Peek opens a view over the page and Esc returns to the exact place', async ({ app }) => {
  await app.setViewportSize({ width: 1440, height: 600 })
  await open(app, '/')
  await app.mouse.wheel(0, 120)
  await app.waitForFunction(() => window.scrollY > 100)
  const scroll = await app.evaluate(() => window.scrollY)
  // the second row's card, clicked where it is: no scrolling into view first
  const link = app.locator('.ap-pcard__link').nth(3)
  const box = (await link.boundingBox())!
  await app.keyboard.down('Shift')
  await app.mouse.click(box.x + 40, box.y + box.height / 2)
  await app.keyboard.up('Shift')
  const peek = app.getByRole('dialog', { name: 'Peek' })
  await expect(peek).toBeVisible()
  await expect(peek.locator('h1')).toHaveText('Board')
  await expect(app).toHaveURL(/\/\?nosw$/)
  await keys(app, 'Escape')
  await expect(peek).toBeHidden()
  await expect(link).toBeFocused()
  expect(await app.evaluate(() => window.scrollY)).toBe(scroll)
})

test('a shared screen hides the flowie and the notifications', async ({ app }) => {
  await open(app, '/?screen=1')
  await expect(app.locator('.ap-chip.is-screen')).toBeVisible()
  await expect(app.locator('.ap-nav').getByText('Notifications')).toHaveCount(0)
  await app.locator('.ap-nav').getByText('Board').click()
  await expect(app).toHaveURL(/screen=1/)
  await expect(app.locator('.ap-tab', { hasText: 'flowie' })).toHaveCount(0)
})
