// The board: keys like the mod, drag and drop, Undo, the drawer, filters, live events, and the push
// dialog that lists what leaves and pushes only on its button.

import { expect, keys, open, test } from './fixtures'

test('h/j/k/l move the focus, Shift+L moves the card, Ctrl+Z puts it back', async ({ app }) => {
  await open(app, '/board?level=project')
  await keys(app, 'j')
  await expect(app.locator('[data-card="erp-plan"]')).toBeFocused()
  await keys(app, 'l', 'l', 'j')
  await expect(app.locator('[data-card="qc-report"]')).toBeFocused()
  await keys(app, 'Shift+L')
  await expect(app.locator('[data-col="review"] [data-card="qc-report"]')).toBeVisible()
  await expect(app.locator('[data-card="qc-report"]')).toBeFocused()
  await expect(app.locator('.ap-toast')).toContainText('Moved “QC report to Alex” to review')
  await keys(app, 'Control+z')
  await expect(app.locator('[data-col="active"] [data-card="qc-report"]')).toBeVisible()
  const board = await (await app.request.get('/api/board?level=project')).json() as { cards: { slug: string; column: string }[] }
  expect(board.cards.find(c => c.slug === 'qc-report')?.column).toBe('active')
})

test('a card moves by drag and drop', async ({ app }) => {
  await open(app, '/board?level=project')
  await app.locator('[data-card="line-noise"]').dragTo(app.locator('[data-col="active"]'))
  await expect(app.locator('[data-col="active"] [data-card="line-noise"]')).toBeVisible()
  const board = await (await app.request.get('/api/board?level=project')).json() as { cards: { slug: string; column: string }[] }
  expect(board.cards.find(c => c.slug === 'line-noise')?.column).toBe('active')
})

test('a refused move rolls back and offers Retry', async ({ app }) => {
  await open(app, '/board?level=project')
  await app.route('**/api/tasks/move', route => route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ error: 'no such task', finding: 'the file moved meanwhile' }) }))
  await app.locator('[data-card="erp-plan"]').dragTo(app.locator('[data-col="ready"]'))
  await expect(app.locator('.ap-toast.is-error')).toContainText('Could not move “Draft the ERP analysis script from the frozen plan”: no such task: the file moved meanwhile')
  await expect(app.locator('[data-col="inbox"] [data-card="erp-plan"]')).toBeVisible()
  await expect(app.locator('.ap-toast.is-error').getByRole('button', { name: 'Retry' })).toBeVisible()
})

type Repos = { repos: { level: string; pending: string[]; ahead: number }[] }
const hiveRepo = async (app: import('@playwright/test').Page) =>
  ((await (await app.request.get('/api/sync')).json()) as Repos).repos.find(r => r.level === 'hive:example-lab')!

test('a hive move asks before anything leaves, listing exactly the pending files', async ({ app }) => {
  await open(app, '/board?level=hive:example-lab')
  await app.locator('[data-card="cap-sizes"]').dragTo(app.locator('[data-col="done"]'))
  const dialog = app.getByRole('dialog', { name: 'Push to the shared repository' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('h2')).toHaveText('Push to example-lab/hive?')
  await expect(dialog).toContainText('1 commit ahead of example-lab/hive')
  await expect(dialog.locator('.is-files li')).toHaveText(['tasks/active/cap-sizes.md', 'tasks/done/cap-sizes.md'])
  await expect(dialog.getByRole('button', { name: /Not now/ })).toBeFocused()
  const sent = app.waitForRequest(r => r.url().endsWith('/api/push') && r.method() === 'POST')
  await dialog.getByRole('button', { name: 'Push 2 files to example-lab/hive' }).click()
  expect((await sent).postDataJSON()).toEqual({ level: 'hive:example-lab', confirm: true, files: ['tasks/active/cap-sizes.md', 'tasks/done/cap-sizes.md'] })
  await expect(dialog).toBeHidden()
  await expect(app.locator('.ap-toast').last()).toContainText('Pushed 2 files to example-lab/hive')
  expect((await hiveRepo(app)).pending).toEqual([])
})

test('"Not now" keeps the commit local, and Health offers the push again', async ({ app }) => {
  await open(app, '/board?level=hive:example-lab')
  await app.locator('[data-card="onboarding-wiki"]').dragTo(app.locator('[data-col="ready"]'))
  const dialog = app.getByRole('dialog', { name: 'Push to the shared repository' })
  await expect(dialog).toBeVisible()
  await keys(app, 'Escape')
  await expect(dialog).toBeHidden()
  expect((await hiveRepo(app)).pending).toHaveLength(2)
  await keys(app, 'g', 'y')
  await app.getByRole('button', { name: 'Review the push' }).click()
  await expect(dialog.locator('.is-files li')).toHaveCount(2)
})

test('the Sync button sends everything that waits at once, naming every file it sends', async ({ app }) => {
  await open(app, '/board?level=hive:example-lab')
  await app.locator('[data-card="onboarding-wiki"]').dragTo(app.locator('[data-col="ready"]'))
  const dialog = app.getByRole('dialog', { name: 'Push to the shared repository' })
  await expect(dialog).toBeVisible()
  await keys(app, 'Escape')
  await expect(dialog).toBeHidden()
  const button = app.locator('.ap-syncnow')
  await expect(button).toHaveText('Sync2')
  await expect(button).toHaveAccessibleName('Sync 2')
  await expect(button).toHaveAccessibleDescription('Sync now: pulls everything and sends 2 files: hive:example-lab: tasks/inbox/onboarding-wiki.md, hive:example-lab: tasks/ready/onboarding-wiki.md')
  const sent = app.waitForRequest(r => r.url().endsWith('/api/sync/all') && r.method() === 'POST')
  await button.click()
  expect((await sent).postDataJSON()).toEqual({ confirm: true, files: { 'hive:example-lab': ['tasks/inbox/onboarding-wiki.md', 'tasks/ready/onboarding-wiki.md'] } })
  await expect(app.locator('.ap-toast').last()).toContainText('Synced: sent 2 files and pulled everything')
  expect((await hiveRepo(app)).pending).toEqual([])
  await expect(button).toHaveText('Sync')
  await keys(app, 'Shift+S')
  await expect(app.locator('.ap-toast').last()).toContainText('Synced: everything is up to date')
})

test('offline: the header says so, nothing is sent, and going online brings Sync back', async ({ app }) => {
  await open(app, '/board?level=hive:example-lab')
  await keys(app, 'Control+k')
  const field = app.getByRole('combobox', { name: 'Search commands and views' })
  await expect(field).toBeFocused()
  await field.fill('go offline')
  await expect(app.locator('#ap-pal-list').getByRole('option', { selected: true })).toContainText('Go offline')
  await keys(app, 'Enter')
  await expect(app.locator('.ap-toast').last()).toContainText('Offline: nothing is pulled or sent until you go online')
  await expect(app.locator('.ap-syncbtn__word')).toHaveText('offline')
  const online = app.getByRole('button', { name: 'Go online' })
  await expect(online).toBeVisible()
  await keys(app, 'Shift+S')
  await expect(app.locator('.ap-toast').last()).toContainText('The app is offline: go online first')
  const refused = await app.request.post('/api/sync/all', { data: { confirm: true, files: {} } })
  expect(refused.status()).toBe(409)
  await online.click()
  await expect(app.locator('.ap-toast').last()).toContainText('Online: syncing again')
  await expect(app.locator('.ap-syncnow')).toHaveText('Sync')
  await expect(app.locator('.ap-syncbtn__word')).not.toHaveText('offline')
})

test('a flowie or project move needs no push dialog', async ({ app }) => {
  await open(app, '/board?level=flowie')
  await app.locator('[data-card="read-ica-paper"]').dragTo(app.locator('[data-col="active"]'))
  await expect(app.locator('.ap-toast').last()).toContainText('Moved “Read the ICA labelling comparison” to active')
  await expect(app.getByRole('dialog', { name: 'Push to the shared repository' })).toBeHidden()
})

test('the flowie board marks this project and team tasks', async ({ app }) => {
  await open(app, '/board?level=flowie')
  const pointer = app.locator('[data-card="share-channel-map"]')
  await expect(pointer).toContainText('this project')
  await expect(pointer).toContainText('team: ready')
  await expect(pointer.locator('[data-glyph="⬡"]')).toHaveCount(1)
  await expect(pointer.locator('[data-glyph="◆"]')).toHaveCount(1)
})

test('the drawer edits a task, saves it and undoes it', async ({ app }) => {
  await open(app, '/board?level=project')
  await app.locator('[data-card="ica-remaining"]').click()
  const drawer = app.getByRole('dialog', { name: 'Task: Run ICA for sub-07 to sub-24' })
  await expect(drawer).toBeVisible()
  await expect(drawer).toContainText('Use the 1 Hz copy for fitting.')
  await expect(drawer).toContainText('tasks: move ica-remaining → active')
  await drawer.getByLabel('Owner', { exact: true }).fill('alex')
  await drawer.getByLabel('Owner', { exact: true }).press('Enter')
  await expect(app.locator('.ap-toast').last()).toContainText('Saved “Run ICA for sub-07 to sub-24”')
  await drawer.getByLabel('Meeting item').selectOption('tension')
  await expect(app.locator('.ap-toast').last()).toContainText('Saved')
  await drawer.getByRole('button', { name: /Undo the last change/ }).click()
  await keys(app, 'Escape')
  await expect(drawer).toBeHidden()
  await expect(app.locator('[data-card="ica-remaining"]')).toContainText('@alex')
  await expect.poll(async () => {
    const board = await (await app.request.get('/api/board?level=project')).json() as { cards: { slug: string; owner: string; meeting_item?: string | null }[] }
    const card = board.cards.find(c => c.slug === 'ica-remaining')!
    return [card.owner, card.meeting_item ?? null]
  }).toEqual(['alex', null])
})

test('filters and group by narrow and split the board', async ({ app }) => {
  await open(app, '/board?level=project')
  await keys(app, 'f')
  await expect(app.locator('#ap-board-filter')).toBeFocused()
  await app.locator('#ap-board-filter').fill('ica')
  await expect(app.locator('.ap-card')).toHaveCount(1)
  await app.locator('#ap-board-filter').fill('')
  await app.getByRole('combobox', { name: 'Owner', exact: true }).selectOption('alex')
  await expect(app.locator('.ap-card')).toHaveCount(2)
  await app.getByRole('combobox', { name: 'Owner', exact: true }).selectOption('')
  await app.getByRole('combobox', { name: 'Group by', exact: true }).selectOption('owner')
  await expect(app.locator('.ap-lane__head')).toHaveText(['@alex', '@jana', 'no owner'])
  await app.getByLabel(/Show archive/).check()
  await expect(app.locator('[data-col="archive"] .ap-card')).toHaveCount(1)
})

test('the level tabs answer their digits', async ({ app }) => {
  await open(app, '/board?level=project')
  await expect(app.locator('.ap-tab')).toHaveText([/Project/, /flowie/, /Example Lab/])
  await keys(app, '3')
  await expect(app).toHaveURL(/level=hive%3Aexample-lab|level=hive:example-lab/)
  await expect(app.locator('[data-card="ethics-amendment"]')).toContainText('Ethics amendment for the second site')
})

test('every level tab carries its emoji, hidden from a screen reader, and the name stays the label', async ({ app }) => {
  await open(app, '/board?level=project')
  const tabs = app.getByRole('navigation', { name: 'Board level' }).locator('.ap-tab')
  await expect(tabs).toHaveCount(3)
  await expect(tabs.locator('.ap-level__emoji[aria-hidden="true"]')).toHaveText(['🔬', '👤', '🐝'])
  const nav = app.getByRole('navigation', { name: 'Board level' })
  for (const name of ['Project', 'flowie', 'Example Lab']) await expect(nav.getByRole('link', { name, exact: true })).toHaveCount(1)
  // the wiki's level tabs come from the same helper
  await open(app, '/wiki')
  await expect(app.getByRole('navigation', { name: 'Wiki level' }).locator('.ap-level__emoji[aria-hidden="true"]')).toHaveText(['🔬', '👤', '🐝'])
})

test('a live event rereads the board: another person\'s task appears, a removed one goes', async ({ app }) => {
  await open(app, '/board?level=project')
  await expect.poll(async () => (await (await app.request.get('/__mock/clients')).json() as { clients: number }).clients).toBeGreaterThan(0)
  // alex adds a task on another machine; the server names the changed slug on the stream
  await app.request.post('/api/tasks/add', { data: { level: 'project', title: 'Added by Alex just now', owner: 'alex', column: 'ready' } })
  await expect(app.locator('[data-col="ready"] [data-card="added-by-alex-just-now"]')).toBeVisible()
  await app.request.post('/__mock/emit', { data: { type: 'board', level: 'project', changed: [], removed: ['added-by-alex-just-now'] } })
  await expect(app.locator('[data-card="added-by-alex-just-now"]')).toHaveCount(0)
})

test('inside a project, one click shows every joined hive in this window, and one goes back', async ({ app }) => {
  await open(app, '/board?level=project')
  const tabs = app.getByRole('navigation', { name: 'Board level' })
  await expect(tabs.getByRole('link', { name: /Methods Club/ })).toHaveCount(0)
  await tabs.getByRole('button', { name: 'Show all my hives (1 more)' }).click()
  await expect(tabs.getByRole('link', { name: /Methods Club/ })).toBeVisible()
  await tabs.getByRole('link', { name: /Methods Club/ }).click()
  await expect(app.locator('[data-card="journal-club-pick"]')).toBeVisible()
  await open(app, '/')
  await expect(app.locator('.ap-lrows')).toContainText('Methods Club')
  await open(app, '/team')
  await expect(app.getByRole('navigation', { name: 'Hives' }).getByRole('link', { name: 'Methods Club' })).toBeVisible()
  await open(app, '/')
  await app.getByRole('button', { name: 'Only this project’s hives' }).click()
  await expect(app.locator('.ap-lrows')).not.toContainText('Methods Club')
  await expect(app.getByRole('button', { name: 'Show all my hives (1 more)' })).toBeVisible()
})
