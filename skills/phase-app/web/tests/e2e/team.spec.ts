// The Team area end to end: the lounge (a message to your own file, @mentions, live lines from the event
// stream, the push it waits for), the Team view (pulse, celebrations, health, milestones, views, invite), and
// notifications with the browser's permission granted, refused and not yet asked; axe, the keyboard path,
// the speed of a view change, and the visual baselines of the three new views.

import AxeBuilder from '@axe-core/playwright'
import type { BrowserContext, Page } from '@playwright/test'
import { SLOW_REASON, SLOW_RUNNER, TODAY, expect, keys, open, settled, test } from './fixtures'

const HIVE = 'hive:example-lab'

/** Records every desktop notification the page creates, keeping the real constructor and permission. */
async function spyNotifications(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __nfNotes: { title: string; body?: string }[]; Notification: typeof Notification }
    w.__nfNotes = []
    const Real = w.Notification
    class Spy extends Real {
      constructor(title: string, options?: NotificationOptions) {
        super(title, options)
        w.__nfNotes.push({ title, body: options?.body })
      }
    }
    Object.defineProperty(Spy, 'permission', { get: () => Real.permission })
    Object.defineProperty(Spy, 'requestPermission', { value: Real.requestPermission.bind(Real) })
    w.Notification = Spy
  })
}

/** The browser refuses (Playwright can grant a permission, never deny it): both the question and the state say so. */
async function refuseNotifications(page: Page, asked: boolean): Promise<void> {
  await page.addInitScript(already => {
    let state: PermissionState = already ? 'denied' : 'prompt'
    const query = navigator.permissions.query.bind(navigator.permissions)
    navigator.permissions.query = (async (d: PermissionDescriptor) => (d.name === 'notifications'
      ? { state, onchange: null, addEventListener() {}, removeEventListener() {} } as unknown as PermissionStatus
      : query(d))) as typeof navigator.permissions.query
    Object.defineProperty(Notification, 'requestPermission', { value: async () => { state = 'denied'; return 'denied' } })
  }, asked)
}

async function inBackground(page: Page): Promise<void> {
  await page.evaluate(() => { document.hasFocus = () => false })
}

async function emit(page: Page, event: Record<string, unknown>): Promise<void> {
  await page.request.post('/__mock/emit', { data: event })
}

const alexLine = (text: string, id = 'm-0000000000a1', room = 'general') => ({
  type: 'chat', level: HIVE, room, by: 'alex', reset: false,
  lines: [{ id, at: `${TODAY}T10:00:30Z`, text, ...(text.includes('@jana') ? { mentions: ['jana'] } : {}) }],
})

async function grant(context: BrowserContext): Promise<void> {
  await context.grantPermissions(['notifications'])
}

// ── the lounge ────────────────────────────────────────────────────────────────────────────────

test('the lounge: rooms, a mention of you marked, a message with an @mention sent and waiting for the push', async ({ app }) => {
  await open(app, '/lounge')
  await expect(app.locator('#ap-main h1')).toHaveText('Lounge')
  await expect(app.locator('.ap-room.is-current')).toContainText('#general')
  const mention = app.locator('.ap-msg.is-mention')
  await expect(mention).toHaveCount(1)
  await expect(mention).toContainText('mentions you')
  const field = app.getByLabel('Message #general')
  await field.fill('')
  await field.pressSequentially('Thanks @al')
  await expect(app.getByRole('button', { name: '@alex' })).toBeVisible()
  await keys(app, 'Tab')
  await expect(field).toHaveValue('Thanks @alex ')
  await field.pressSequentially('I will check them')
  await keys(app, 'Enter')
  await expect(field).toHaveValue('')
  await expect(app.locator('.ap-msg').last()).toContainText('Thanks @alex I will check them')
  await expect(app.locator('.ap-lounge__pending')).toContainText('Live sync is off')
  await app.getByRole('button', { name: 'Push now' }).click()
  const dialog = app.getByRole('dialog', { name: 'Push to the shared repository' })
  await expect(dialog.locator('.is-files li')).toContainText(['app/lounge/general/2026-11/jana.jsonl'])
})

test('a line written elsewhere arrives live, in its room only, and a new room opens from its name', async ({ app }) => {
  await open(app, '/lounge')
  await expect(app.locator('.ap-msg')).toHaveCount(4)
  await emit(app, alexLine('The gel is in the cupboard.'))
  await expect(app.locator('.ap-msg').last()).toContainText('The gel is in the cupboard.')
  await emit(app, alexLine('elsewhere', 'm-0000000000a2', 'analysis'))
  await app.waitForTimeout(100)
  await expect(app.locator('.ap-msg')).toHaveCount(5)
  await app.getByLabel('New room').fill('Methods')
  await app.getByRole('button', { name: 'Open' }).click()
  await expect(app).toHaveURL(/room=methods/)
  await expect(app.getByText('No messages in #methods yet')).toBeVisible()
})

// ── the Team view ─────────────────────────────────────────────────────────────────────────────

test('team: the pulse, a celebration, a health update and a milestone reached', async ({ app }) => {
  await open(app, '/team')
  await expect(app.getByRole('img', { name: /team's activity per day/ })).toBeVisible()
  const celebration = app.locator('.ap-celebration')
  await expect(celebration).toContainText('Data collection complete')
  await celebration.getByRole('button', { name: 'Celebrated' }).click()
  await expect(celebration).toHaveCount(0)
  await app.reload()
  await expect(app.getByRole('img', { name: /team's activity per day/ })).toBeVisible()
  await expect(app.locator('.ap-celebration')).toHaveCount(0)

  const update = app.getByRole('form', { name: 'Post a health update' })
  await update.getByLabel('Status').selectOption('at-risk')
  await update.getByLabel('What changed').fill('The second lab lost its amplifier for a week.')
  await update.getByRole('button', { name: 'Post the update' }).click()
  await expect(app.locator('.ap-toast').last()).toContainText('waits on this machine until you push')
  await expect(app.locator('.ap-hcard').first()).toContainText('The second lab lost its amplifier')
  await expect(app.locator('.ap-hcard').first().locator('.ap-status')).toHaveText(/at risk/)

  await app.locator('.ap-milestone.is-planned').getByRole('button', { name: 'Mark reached' }).click()
  await expect(app.locator('.ap-celebration')).toContainText('Abstract submitted')
  await expect(app.locator('.ap-celebration')).toContainText('Paper submitted')
})

test('team: a saved view opens, and the invite is a text to copy', async ({ app }) => {
  await app.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await open(app, '/team')
  const add = app.getByRole('form', { name: 'Save a view' })
  await add.getByLabel('Name').fill('Lab inbox')
  await add.getByLabel('Address in the app').fill('/board?level=hive:example-lab')
  await add.getByRole('button', { name: 'Save the view' }).click()
  await expect(app.getByRole('link', { name: 'Lab inbox' })).toBeVisible()
  await app.getByRole('button', { name: 'Copy the invite' }).click()
  await expect(app.locator('.ap-toast').last()).toContainText('The invite is on the clipboard')
  expect(await app.evaluate(() => navigator.clipboard.readText())).toContain('/neuroflow:hive --init')
  await app.getByRole('link', { name: 'Lab inbox' }).click()
  await expect(app.locator('#ap-main h1')).toHaveText('Board')
})

test('team: a hive tab switches the pulse, the week, health, the feed and the saved views', async ({ app, request }) => {
  await request.post('/__mock/hive', { data: { key: 'hive:second-lab', name: 'Second Lab', repo: 'second-lab/hive' } })
  await open(app, '/team')
  const tabs = app.getByRole('navigation', { name: 'Hives' })
  const pulse = app.locator('.ap-pulsepanel__big')
  await expect(tabs.getByRole('link', { name: 'Example Lab' })).toHaveAttribute('aria-current', 'page')
  await expect(pulse).not.toHaveText('0')
  await expect(app.getByRole('link', { name: 'Lab board' })).toBeVisible()
  await expect(app.locator('.ap-feed__item').first()).toBeVisible()

  await tabs.getByRole('link', { name: 'Second Lab' }).click()
  await expect(tabs.getByRole('link', { name: 'Second Lab' })).toHaveAttribute('aria-current', 'page')
  await expect(pulse).toHaveText('0')
  await expect(app.getByText('Nothing marked done this week.')).toBeVisible()
  await expect(app.getByText('No project in Second Lab has a health update yet.')).toBeVisible()
  await expect(app.getByText('Nothing in the last two weeks.')).toBeVisible()
  await expect(app.getByRole('link', { name: 'My overdue' })).toBeVisible()
  await expect(app.getByRole('link', { name: 'Lab board' })).toHaveCount(0)
  await expect(app.locator('.ap-views__row').first()).toContainText('yours')

  await tabs.getByRole('link', { name: 'Example Lab' }).click()
  await expect(pulse).not.toHaveText('0')
  await expect(app.getByRole('link', { name: 'Lab board' })).toBeVisible()
})

// ── notifications ─────────────────────────────────────────────────────────────────────────────

test('granted: Enable in the header turns them on, a mention pops up in the background, the test button sends one', async ({ app }) => {
  await grant(app.context())
  await spyNotifications(app)
  await open(app, '/')
  const enable = app.locator('.ap-header').getByRole('button', { name: 'Enable notifications' })
  await expect(enable).toBeVisible()
  await enable.click()
  await expect(app.locator('.ap-header .ap-bell.is-on')).toContainText('on')
  await expect.poll(async () => ((await (await app.request.get('/api/settings')).json()) as { settings: { notifications?: { enabled?: boolean } } }).settings.notifications)
    .toMatchObject({ enabled: true })

  await emit(app, alexLine('@jana are you in today?'))
  await expect(app.locator('.ap-header .ap-bell')).toContainText('1 new')
  expect(await app.evaluate(() => (window as unknown as { __nfNotes: unknown[] }).__nfNotes)).toEqual([])

  await inBackground(app)
  await emit(app, alexLine('@jana the caps are here', 'm-0000000000b1'))
  await expect.poll(() => app.evaluate(() => (window as unknown as { __nfNotes: { title: string }[] }).__nfNotes.map(n => n.title)))
    .toEqual(['alex mentioned you in #general'])
  await emit(app, alexLine('lunch?', 'm-0000000000b2'))
  await app.waitForTimeout(150)
  expect(await app.evaluate(() => (window as unknown as { __nfNotes: unknown[] }).__nfNotes.length)).toBe(1)

  await app.locator('.ap-header .ap-bell').click()
  await expect(app.locator('#ap-main h1')).toHaveText('Notifications')
  await expect(app.locator('.ap-note')).toHaveCount(2)
  await app.getByRole('button', { name: 'Send a test notification' }).click()
  await expect.poll(() => app.evaluate(() => (window as unknown as { __nfNotes: { title: string }[] }).__nfNotes.length)).toBe(2)
  await expect(app.locator('.ap-toast').last()).toContainText('Sent a test notification')
})

test('granted: the switches are saved to the flowie\'s settings and chat follows its switch', async ({ app }) => {
  await grant(app.context())
  await spyNotifications(app)
  await open(app, '/settings')
  const section = app.locator('.ap-notify')
  await section.getByRole('button', { name: 'Enable notifications' }).click()
  await expect(section.locator('.ap-notify__state')).toContainText('On')
  await section.getByLabel(/Chat in the lounge/).check()
  await section.getByLabel(/You were mentioned/).uncheck()
  await expect.poll(async () => ((await (await app.request.get('/api/settings')).json()) as { settings: { notifications?: unknown } }).settings.notifications)
    .toMatchObject({ enabled: true, kinds: { chat: true, mention: false } })
  await inBackground(app)
  await emit(app, alexLine('@jana hello'))
  await emit(app, { ...alexLine('plain chat', 'm-0000000000c2'), by: 'alex' })
  await expect.poll(() => app.evaluate(() => (window as unknown as { __nfNotes: { title: string }[] }).__nfNotes.map(n => n.title)))
    .toEqual(['alex in #general · Example Lab'])
})

test('refused: the question is answered no, the page says how to allow them, and nothing pops up', async ({ app }) => {
  await refuseNotifications(app, false)
  await open(app, '/settings')
  await app.locator('.ap-notify').getByRole('button', { name: 'Enable notifications' }).click()
  await expect(app.locator('.ap-notify__state')).toContainText('Blocked in this browser')
  await expect(app.locator('.ap-notify__how')).toContainText('Site settings')
  await expect(app.getByRole('button', { name: 'Send a test notification' })).toBeDisabled()
  await expect(app.locator('.ap-header .ap-bell.is-blocked')).toBeVisible()
  await expect.poll(async () => ((await (await app.request.get('/api/settings')).json()) as { settings: { notifications?: unknown } }).settings.notifications)
    .toBeUndefined()
})

test('refused before: the header shows blocked and leads to how to allow them', async ({ app }) => {
  await refuseNotifications(app, true)
  await open(app, '/')
  const blocked = app.locator('.ap-header').getByRole('link', { name: /Notifications are blocked/ })
  await expect(blocked).toBeVisible()
  await blocked.click()
  await expect(app.locator('#ap-main h1')).toHaveText('Notifications')
  await expect(app.locator('.ap-notify__how')).toBeVisible()
})

test('not answered: a closed question is said, and Enable stays', async ({ app }) => {
  await open(app, '/notifications')
  await app.locator('.ap-notify').getByRole('button', { name: 'Enable notifications' }).click()
  await expect(app.locator('.ap-notify__note')).toContainText('did not show its question')
  await expect(app.locator('.ap-header').getByRole('button', { name: 'Enable notifications' })).toBeVisible()
})

// ── quality ───────────────────────────────────────────────────────────────────────────────────

for (const scheme of ['dark', 'light'] as const) {
  test(`axe: the Team views in ${scheme}`, async ({ app }) => {
    await app.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    for (const path of ['/lounge', '/team', '/notifications']) {
      await open(app, path)
      await expect(app.locator('.ap-loading')).toHaveCount(0)
      await settled(app)
      const result = await new AxeBuilder({ page: app }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
      expect(result.violations.map(v => `${scheme} ${path}: ${v.id} ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(', ')}`)).toEqual([])
    }
  })
}

test('the keyboard alone: G L to the lounge, a message sent, G T to Team, G ! to Notifications', async ({ app }) => {
  await open(app, '/')
  await keys(app, 'g', 'l')
  await expect(app.locator('#ap-main h1')).toHaveText('Lounge')
  await app.getByLabel('Message #general').focus()
  await app.keyboard.type('From the keyboard')
  await keys(app, 'Enter')
  await expect(app.locator('.ap-msg').last()).toContainText('From the keyboard')
  await keys(app, 'Escape')
  await app.locator('#ap-main').focus()
  await keys(app, 'g', 'u')
  await expect(app.locator('#ap-main h1')).toHaveText('Team')
  await keys(app, 'g', '!')
  await expect(app.locator('#ap-main h1')).toHaveText('Notifications')
  await keys(app, 'Tab')
  await expect(app.locator(':focus')).toBeVisible()
})

test('a change to a Team view takes under 100 ms', async ({ page, request }) => {
  test.skip(SLOW_RUNNER, SLOW_REASON)
  await request.post('/__mock/reset')
  await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort())
  await page.goto('/?nosw')
  await expect(page.locator('.ap-pcard').first()).toBeVisible()
  const times: number[] = []
  for (const [label, title] of [['Lounge', 'Lounge'], ['Team', 'Team'], ['Notifications', 'Notifications'], ['Lounge', 'Lounge']] as const) {
    const link = page.locator('.ap-nav__link', { hasText: label })
    await link.hover()
    await page.waitForTimeout(150)
    times.push(await link.evaluate((el, want) => new Promise<number>(resolve => {
      const t0 = performance.now()
      ;(el as HTMLElement).click()
      const check = () => {
        if (document.querySelector('#ap-main h1')?.textContent === want) requestAnimationFrame(() => resolve(performance.now() - t0))
        else requestAnimationFrame(check)
      }
      check()
    }), title))
    if (label === 'Team') await page.waitForTimeout(200)
  }
  console.log(`Team view changes: ${times.map(t => t.toFixed(1)).join(', ')} ms`)
  for (const t of times) expect(t).toBeLessThan(100)
})

for (const scheme of ['dark', 'light'] as const) {
  for (const width of [1440, 390]) {
    test(`team views in ${scheme} at ${width}`, async ({ app }) => {
      await app.setViewportSize({ width, height: width > 500 ? 960 : 844 })
      await app.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      for (const [name, path] of [['lounge', '/lounge'], ['team', '/team'], ['notifications', '/notifications']] as const) {
        await open(app, path)
        await expect(app.locator('.ap-loading')).toHaveCount(0)
        await expect(app).toHaveScreenshot(`${name}-${scheme}-${width}.png`, { fullPage: true })
      }
    })
  }
}
