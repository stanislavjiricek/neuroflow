// What the app server asks of the window: the context id on every call, visibility on the event
// stream, the first view it names, retrying a sync, and a page that runs under script-src 'self'.

import { expect, keys, open, test } from './fixtures'

test('every API call names the window\'s context, and app links keep it', async ({ app }) => {
  const seen: (string | undefined)[] = []
  app.on('request', r => { if (r.url().includes('/api/') && !r.url().includes('/api/events')) seen.push(r.headers()['x-nf-context']) })
  const events = app.waitForRequest(r => r.url().includes('/api/events'))
  await app.goto('/project?ctx=3f9a1c2b7d10&nosw')
  await expect(app.locator('#ap-main h1')).toHaveText('oddball-eeg')
  expect((await events).url()).toContain('ctx=3f9a1c2b7d10')
  expect(seen.length).toBeGreaterThan(3)
  expect(new Set(seen)).toEqual(new Set(['3f9a1c2b7d10']))
  await keys(app, 'g', 'b')
  await expect(app).toHaveURL(/ctx=3f9a1c2b7d10/)
})

test('the window reports when it is hidden and visible again', async ({ app, request }) => {
  await open(app, '/')
  const visibility = async () => ((await (await request.get('/__mock/clients')).json()) as { visibility: Record<string, boolean> }).visibility
  await expect.poll(async () => Object.values(await visibility())).toEqual([true])
  const posted = app.waitForRequest(r => r.url().endsWith('/api/visibility'))
  await app.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect((await posted).postDataJSON()).toMatchObject({ visible: false })
  await expect.poll(async () => Object.values(await visibility())).toEqual([false])
})

test('a window the server opens starts on the view it names', async ({ app }) => {
  await app.goto('/?ctx=3f9a1c2b7d10&nosw')
  await expect(app.locator('#ap-main h1')).toHaveText('oddball-eeg')
  await expect(app).toHaveURL(/\/project\?ctx=3f9a1c2b7d10/)
  await keys(app, 'g', 'h')
  await expect(app.locator('#ap-main h1')).toHaveText('Home')
})

test('a sync that needs attention can be retried from Health', async ({ app, request }) => {
  await open(app, '/health')
  await request.post('/__mock/sync', { data: { level: 'hive:example-lab', state: 'offline', error: 'the remote does not answer' } })
  const row = app.locator('.ap-table tbody tr', { hasText: 'example-lab/hive' })
  await expect(row).toContainText('offline')
  await expect(row).toContainText('the remote does not answer')
  await row.getByRole('button', { name: 'Retry the sync' }).click()
  await expect(row).toContainText('synced')
  await expect(app.locator('.ap-syncbtn')).toContainText('synced')
})

test('the page runs under the server\'s Content Security Policy', async ({ app }) => {
  const violations: string[] = []
  await app.route(/^http:\/\/127\.0\.0\.1:\d+\//, async route => {
    if (route.request().url().includes('/api/events')) return route.fallback()
    const response = await route.fetch()
    const headers = { ...response.headers() }
    if (route.request().resourceType() === 'document') {
      headers['content-security-policy'] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'"
    }
    await route.fulfill({ response, headers })
  })
  app.on('console', m => { if (/Content Security Policy|Refused to/.test(m.text())) violations.push(m.text()) })
  await app.goto('/project?nosw')
  await expect(app.locator('[data-phase]')).toHaveCount(19)
  await keys(app, 'g', 'b')
  await expect(app.locator('.ap-card').first()).toBeVisible()
  expect(violations.filter(v => !v.includes('fonts.g'))).toEqual([])
})
