// Inbox to zero and Settings: E and H save to the flowie's app settings; theme and density switch
// at once and persist; consents stay read-only.

import { expect, keys, open, test } from './fixtures'

test('E marks done, H snoozes, both saved through the API', async ({ app }) => {
  await open(app, '/inbox')
  await expect(app.locator('.ap-irow')).toHaveCount(4)
  await expect(app.locator('.ap-section').first()).toContainText('Conflict in example-lab/hive')
  await keys(app, 'j')
  await expect(app.locator('.ap-irow.is-active')).toContainText('Share the channel map')
  await keys(app, 'e')
  await expect(app.locator('.ap-irow')).toHaveCount(3)
  await keys(app, 'h')
  await expect(app.locator('.ap-irow')).toHaveCount(2)
  await expect.poll(async () => {
    const settings = await (await app.request.get('/api/settings')).json() as { settings: { inbox: { done: string[]; snoozed: Record<string, string> } } }
    return [settings.settings.inbox.done, Object.keys(settings.settings.inbox.snoozed).length]
  }).toEqual([['assign:hive:example-lab:share-channel-map'], 1])
  await app.reload()
  await expect(app.locator('.ap-irow')).toHaveCount(2)
  await expect(app.locator('.ap-nav .ap-count')).toHaveText('2')
})

test('inbox zero says so', async ({ app }) => {
  await open(app, '/inbox')
  for (let i = 0; i < 4; i++) await app.locator('.ap-irow').first().getByRole('button', { name: /^Done/ }).click()
  await expect(app.getByText('Inbox zero')).toBeVisible()
})

test('theme and density switch at once and are saved', async ({ app }) => {
  await app.emulateMedia({ colorScheme: 'dark' })
  await open(app, '/settings')
  const bg = () => app.evaluate(() => getComputedStyle(document.body).backgroundColor)
  expect(await bg()).toBe('rgb(6, 7, 10)')
  await app.getByLabel('Light').check()
  await expect(app.locator('html')).toHaveAttribute('data-theme', 'light')
  expect(await bg()).toBe('rgb(244, 243, 239)')
  await keys(app, 'Shift+T')
  await expect(app.locator('html')).toHaveAttribute('data-theme', 'dark')
  await app.getByLabel('Compact').check()
  await expect(app.locator('html')).toHaveAttribute('data-density', 'compact')
  await expect.poll(async () => ((await (await app.request.get('/api/settings')).json()) as { settings: { theme: string; density: string } }).settings)
    .toMatchObject({ theme: 'dark', density: 'compact' })
  await app.getByLabel('Follow the system').check()
  await expect(app.locator('html')).not.toHaveAttribute('data-theme', /./)
})

test('consents are shown with how to change them, and cannot be changed here', async ({ app }) => {
  await open(app, '/settings')
  const consents = app.locator('section', { has: app.getByRole('heading', { name: 'Consents' }) })
  await expect(consents).toContainText('Live sync with these hives')
  await expect(consents).toContainText('/neuroflow:app asks per hive')
  await expect(consents).toContainText('Show that you are online')
  await expect(consents.locator('input, select, button')).toHaveCount(0)
})

test('an alias expands in quick capture', async ({ app }) => {
  await open(app, '/settings')
  await app.getByLabel('Alias', { exact: true }).fill('rev')
  await app.getByLabel('Expands to').fill('Review the draft of')
  await app.getByRole('button', { name: 'Add alias' }).click()
  await expect(app.locator('.ap-aliases__list')).toContainText('Review the draft of')
  await keys(app, 'c')
  await app.locator('#ap-capture-input').fill('rev methods +2d')
  await expect(app.locator('#ap-capture-parse')).toContainText('Review the draft of methods')
  await expect(app.locator('#ap-capture-parse')).toContainText('due in 2 days')
})
