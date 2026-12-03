// The Notifications page (the Inbox before 0.2.35) and Settings: E dismisses a notice and H snoozes it, both saved to
// the flowie's app settings, and neither touches a task; a task given to you shows until you move it out of inbox;
// /inbox and G I still open the page. Theme and density switch at once and persist; consents stay read-only; the two
// Updates choices (auto_migrate, update_check) show their defaults while user.yaml has neither and are saved to it.

import { expect, keys, open, test } from './fixtures'

const hiveCard = async (app: import('@playwright/test').Page, slug: string) =>
  ((await (await app.request.get('/api/board?level=hive:example-lab')).json()) as { cards: { slug: string; column: string }[] }).cards.find(c => c.slug === slug)

test('E dismisses, H snoozes, both saved through the API; the task stays where it is', async ({ app }) => {
  await open(app, '/notifications')
  await expect(app.locator('.ap-irow')).toHaveCount(4)
  await expect(app.locator('.ap-section').first()).toContainText('Conflict in example-lab/hive')
  await keys(app, 'j')
  await expect(app.locator('.ap-irow.is-active')).toContainText('Write up the cap fitting notes')
  await keys(app, 'e')
  await expect(app.locator('.ap-irow')).toHaveCount(3)
  await expect(app.locator('.ap-toast').last()).toContainText('Dismissed: Write up the cap fitting notes')
  await keys(app, 'h')
  await expect(app.locator('.ap-irow')).toHaveCount(2)
  await expect.poll(async () => {
    const settings = await (await app.request.get('/api/settings')).json() as { settings: { inbox: { done: string[]; snoozed: Record<string, string> } } }
    return [settings.settings.inbox.done, Object.keys(settings.settings.inbox.snoozed).length]
  }).toEqual([['assign:hive:example-lab:cap-fitting-notes'], 1])
  // Dismiss hid the notice, nothing else: the task still waits in the hive's inbox
  expect(await hiveCard(app, 'cap-fitting-notes')).toMatchObject({ column: 'inbox' })
  await app.reload()
  await expect(app.locator('.ap-irow')).toHaveCount(2)
  await expect(app.locator('.ap-nav .ap-count')).toHaveText('2')
})

test('a task given to you shows until you move it out of inbox; one already in ready never shows', async ({ app }) => {
  await open(app, '/notifications')
  await expect(app.locator('.ap-irow', { hasText: 'Write up the cap fitting notes' })).toHaveCount(1)
  // share-channel-map is the person's too, in ready: triaged already, so no notice
  await expect(app.locator('.ap-irow', { hasText: 'Share the channel map with the lab' })).toHaveCount(0)
  await expect(app.locator('.ap-nav .ap-count')).toHaveText('4')
  await open(app, '/board?level=hive:example-lab')
  await app.locator('[data-card="cap-fitting-notes"]').dragTo(app.locator('[data-col="ready"]'))
  const dialog = app.getByRole('dialog', { name: 'Push to the shared repository' })
  await expect(dialog).toBeVisible()
  await keys(app, 'Escape')
  await expect(app.locator('[data-col="ready"] [data-card="cap-fitting-notes"]')).toBeVisible()
  await expect(app.locator('.ap-nav .ap-count')).toHaveText('3')
  await keys(app, 'g', 'i')
  await expect(app.locator('#ap-main h1')).toHaveText('Notifications')
  await expect(app.locator('.ap-irow')).toHaveCount(3)
  await expect(app.locator('.ap-irow', { hasText: 'Write up the cap fitting notes' })).toHaveCount(0)
})

test('all caught up says so, and the Dismiss button says what it does', async ({ app }) => {
  await open(app, '/notifications')
  const first = app.locator('.ap-irow').first().getByRole('button', { name: /^Dismiss/ })
  await expect(first).toHaveAttribute('title', /task stays where it is/)
  for (let i = 0; i < 4; i++) await app.locator('.ap-irow').first().getByRole('button', { name: /^Dismiss/ }).click()
  await expect(app.getByText('All caught up')).toBeVisible()
  await expect(app.getByRole('button', { name: /^Done/ })).toHaveCount(0)
})

test('the old address /inbox and G ! open the Notifications page, under its address', async ({ app }) => {
  await open(app, '/inbox')
  await expect(app.locator('#ap-main h1')).toHaveText('Notifications')
  await expect(app).toHaveURL(/\/notifications(\?|$)/)
  await expect(app.locator('.ap-nav__link[aria-current="page"]')).toContainText('Notifications')
  await keys(app, 'g', 'h')
  await expect(app.locator('#ap-main h1')).toHaveText('Home')
  await keys(app, 'g', '!')
  await expect(app.locator('#ap-main h1')).toHaveText('Notifications')
  // one page of that name in the navigation, none named Inbox
  await expect(app.locator('.ap-nav__link', { hasText: 'Notifications' })).toHaveCount(1)
  await expect(app.locator('.ap-nav__link', { hasText: 'Inbox' })).toHaveCount(0)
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

test('Updates: both defaults while user.yaml has neither key, a pick is saved to it and holds after a reload', async ({ app }) => {
  await open(app, '/settings')
  const updates = app.getByRole('region', { name: 'Updates' })
  const migrate = updates.getByRole('group', { name: 'Migrate on its own when a project is behind' })
  const check = updates.getByRole('group', { name: 'Check for a newer neuroflow' })
  await expect(migrate.getByRole('radio', { name: 'Off (default)' })).toBeChecked()
  await expect(check.getByRole('radio', { name: 'On (default)' })).toBeChecked()
  await expect(updates).toContainText('it shows its plan first')
  await migrate.getByRole('radio', { name: 'On', exact: true }).check()
  await check.getByRole('radio', { name: 'Off', exact: true }).check()
  await expect.poll(async () => ((await (await app.request.get('/api/settings')).json()) as { user: Record<string, unknown> }).user)
    .toMatchObject({ auto_migrate: 'on', update_check: 'off' })
  await app.reload()
  await expect(migrate.getByRole('radio', { name: 'On', exact: true })).toBeChecked()
  await expect(check.getByRole('radio', { name: 'Off', exact: true })).toBeChecked()
  // shown once: the preferences table leaves the two keys to Updates
  await expect(app.locator('.ap-prefs', { hasText: 'auto_migrate' })).toHaveCount(0)
})

test('a shared screen shows no Updates and cannot write them', async ({ app }) => {
  await open(app, '/settings?screen=1')
  await expect(app.getByRole('region', { name: 'Updates' })).toHaveCount(0)
  expect((await app.request.post('/api/settings?screen=1', { data: { user: { auto_migrate: 'on' } } })).status()).toBe(403)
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
