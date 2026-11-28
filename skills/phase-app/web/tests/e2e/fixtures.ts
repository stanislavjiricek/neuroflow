// The shared setup of the end-to-end tests: a fresh mock, the day pinned to the fixtures' today, the
// web fonts blocked (the system fallbacks render the same on every run; no network needed), and no
// service worker between tests.

import { test as base, expect, type Page } from '@playwright/test'

export const TODAY = '2026-11-27'

export const test = base.extend<{ app: Page }>({
  app: async ({ page, request }, use) => {
    await request.post('/__mock/reset')
    await page.clock.setFixedTime(new Date(`${TODAY}T10:00:00Z`))
    await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort())
    await use(page)
  },
})

export { expect }

/** Opens a path and waits until the app has painted its data. */
export async function open(page: Page, path = '/?nosw'): Promise<void> {
  const url = path.includes('nosw') ? path : `${path}${path.includes('?') ? '&' : '?'}nosw`
  await page.goto(url)
  await expect(page.locator('#ap-main h1')).toBeVisible()
}

/** Presses keys one after another as a person would. */
export async function keys(page: Page, ...list: string[]): Promise<void> {
  for (const key of list) await page.keyboard.press(key)
}

/** Waits until every finite animation and transition has finished (a dialog fading in), so axe measures colour
 *  contrast on the settled page, never halfway through a fade. Endless ones (the spiking loader) do not count. */
export async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => document.getAnimations().every(a => {
    const timing = a.effect?.getComputedTiming()
    return a.playState !== 'running' || timing?.iterations === Infinity
  }), undefined, { timeout: 3000 }).catch(() => undefined)
}

/** The speed budgets hold on the Linux and Windows runners and on a person's computer; GitHub's macOS runners are shared
 *  virtual machines whose timing swings by twice and more from run to run, so the budgets are not measured there. */
export const SLOW_RUNNER = !!process.env['CI'] && process.platform === 'darwin'
export const SLOW_REASON = 'speed budgets are not measured on the shared macOS runners'
