// Lab ops (A8): every tab and run mode, light and dark at 390 and 1440 wide; axe on each; a whole run
// from the keyboard alone; a booking that waits for the push; identities only on this machine; and the
// view change and a checked step within the speed budgets.

import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, keys, open, settled, test, SLOW_REASON, SLOW_RUNNER } from './fixtures'

const RUN = '/lab?tab=run&run=20261126-sub-13-eeg-session'
const VIEWS: [string, string][] = [
  ['lab', '/lab'], ['lab-roster', '/lab?tab=roster'], ['lab-slots', '/lab?tab=slots'],
  ['lab-resources', '/lab?tab=resources'], ['lab-people', '/lab?tab=people'], ['lab-run', RUN],
]

async function axe(page: Page, label: string) {
  await settled(page)
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(result.violations.map(v => `${label}: ${v.id} (${v.impact}) ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(', ')}`)).toEqual([])
}

for (const scheme of ['dark', 'light'] as const) {
  for (const width of [1440, 390]) {
    test(`lab views in ${scheme} at ${width}`, async ({ app }) => {
      await app.setViewportSize({ width, height: width > 500 ? 960 : 844 })
      await app.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      for (const [name, path] of VIEWS) {
        await open(app, path)
        await expect(app.locator('.ap-loading')).toHaveCount(0)
        await expect(app).toHaveScreenshot(`${name}-${scheme}-${width}.png`, { fullPage: true })
      }
    })
  }

  test(`axe: every lab view in ${scheme}`, async ({ app }) => {
    await app.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    for (const [name, path] of VIEWS) {
      await open(app, path)
      await expect(app.locator('.ap-loading')).toHaveCount(0)
      await axe(app, `${scheme} ${name}`)
    }
    await open(app, '/lab?tab=roster')
    await app.getByLabel('Show identities on this machine').check()
    await expect(app.getByLabel('Identity of sub-14, kept on this machine')).toHaveValue('R. Example (pool record 2231)')
    await axe(app, `${scheme} identities`)
  })
}

test('a whole run from the keyboard alone', async ({ app }) => {
  await open(app, '/')
  await keys(app, 'g', 'o')
  await expect(app.locator('#ap-main h1')).toHaveText('Lab ops')
  await keys(app, '2')
  await expect(app.locator('.ap-tab.is-current')).toContainText('Roster')
  await keys(app, '1')
  const start = app.getByRole('button', { name: 'Start run mode' })
  await expect(app.getByLabel('Participant code')).toHaveValue('sub-14')
  await start.focus()
  await keys(app, 'Enter')
  await expect(app.getByRole('region', { name: 'Run mode' })).toBeVisible()
  await expect(app.locator('#ap-main h1')).toContainText('sub-14')
  const first = app.locator('[data-step="s1"]')
  await first.focus()
  await keys(app, 'x')
  await expect(first).toHaveAttribute('aria-checked', 'true')
  await keys(app, 'j', 'x', 'j', 'j', 'j')
  await expect(app.locator('[data-step="s2"]')).toHaveAttribute('aria-checked', 'true')
  await expect(app.locator('[data-step="s5"]')).toBeFocused()
  await keys(app, 't')
  await expect(app.locator('.ap-run__step.is-focus .ap-run__timer')).toHaveClass(/is-running/)
  await keys(app, 'd')
  await expect(app.getByPlaceholder(/what happened/)).toBeFocused()
  await app.keyboard.type('Cz at 25 kOhm, re-gelled')
  await keys(app, 'Tab', 'Tab', 'Enter')
  await expect(app.locator('.ap-run__log li.is-dev')).toContainText('Cz at 25 kOhm')
  await expect(app.locator('.ap-run__facts')).toContainText('1 deviation')
  await app.getByRole('button', { name: 'End run' }).focus()
  await keys(app, 'Enter')
  await expect(app.locator('.ap-run__facts')).toContainText('ended: completed')
  const run = await (await app.request.get('/api/lab/run?id=20261127-sub-14-eeg-session')).json() as { done: number; deviations: unknown[]; ended: { outcome: string } }
  expect([run.done, run.deviations.length, run.ended.outcome]).toEqual([2, 1, 'completed'])
  await keys(app, 'Escape')
  await expect(app.locator('#ap-main h1')).toHaveText('Lab ops')
  await expect(app.locator('.ap-lab-runs li').first()).toContainText('sub-14')
})

test('a booking waits for the push, and a double booking is shown as one', async ({ app }) => {
  await open(app, '/lab?tab=slots')
  await expect(app.getByText(/^double booked: EEG lab, room 2.14/)).toBeVisible()
  await expect(app.locator('.ap-lab-booking.is-conflict')).toHaveCount(2)
  await app.getByLabel('Resource').selectOption('amp-2')
  await app.getByLabel('From', { exact: true }).fill('14:00')
  await app.getByLabel('To', { exact: true }).fill('16:00')
  await app.getByRole('button', { name: 'Book', exact: true }).click()
  const dialog = app.getByRole('dialog', { name: 'Push to the shared repository' })
  await expect(dialog.locator('.is-files li')).toContainText(['app/bookings/2026-11/jana.jsonl'])
  await dialog.getByRole('button', { name: /^Push/ }).click()
  await expect(dialog).toBeHidden()
  await expect(app.locator('.ap-lab-booking.is-mine')).toHaveCount(2)
})

test('identities never show on a shared screen', async ({ app }) => {
  await open(app, '/lab?tab=roster&screen=1')
  await expect(app.getByText('identities hidden on a shared screen')).toBeVisible()
  await expect(app.getByLabel('Show identities on this machine')).toHaveCount(0)
  await expect(app.getByText('R. Example')).toHaveCount(0)
})

test('the lab opens under 100 ms and a checked step paints within a frame', async ({ page, request }) => {
  test.skip(SLOW_RUNNER, SLOW_REASON)
  await request.post('/__mock/reset')
  await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort())
  await page.goto('/?nosw')
  await expect(page.locator('.ap-pcard').first()).toBeVisible()
  const link = page.locator('.ap-nav__link', { hasText: 'Lab ops' })
  await link.hover()
  await page.waitForTimeout(150)
  const ms = await link.evaluate(el => new Promise<number>(resolve => {
    const t0 = performance.now()
    ;(el as HTMLElement).click()
    const check = () => {
      if (document.querySelector('#ap-main h1')?.textContent === 'Lab ops') requestAnimationFrame(() => resolve(performance.now() - t0))
      else requestAnimationFrame(check)
    }
    check()
  }))
  console.log(`view change to Lab ops: ${ms.toFixed(1)} ms`)
  expect(ms).toBeLessThan(100)
  await page.getByRole('button', { name: 'Start run mode' }).click()
  const step = page.locator('[data-step="s1"]')
  await expect(step).toBeVisible()
  const paint = await step.evaluate(el => new Promise<number>(resolve => {
    const t0 = performance.now()
    const observer = new MutationObserver(() => {
      if (el.getAttribute('aria-checked') === 'true') {
        observer.disconnect()
        resolve(performance.now() - t0)
      }
    })
    observer.observe(el, { attributes: true })
    ;(el as HTMLElement).click()
  }))
  console.log(`checked step to updated DOM: ${paint.toFixed(1)} ms`)
  expect(paint).toBeLessThan(1000 / 60)
})
