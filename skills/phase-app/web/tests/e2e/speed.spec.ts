// Speed, measured in the page with the Performance API and asserted: first paint and first data
// under 300 ms, a view change under 100 ms to the next painted frame, a key press turned into the
// updated DOM within one frame's budget. These run without the pinned clock (it replaces the
// Performance API's timers), with the fonts blocked as everywhere else.

import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { SLOW_REASON, SLOW_RUNNER } from './fixtures'

async function plain(page: Page, request: APIRequestContext): Promise<void> {
  await request.post('/__mock/reset')
  await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort())
}

test('first paint under 300 ms, and the first data under 300 ms too', async ({ page, request }) => {
  test.skip(SLOW_RUNNER, SLOW_REASON)
  await plain(page, request)
  await page.addInitScript(() => {
    const w = window as unknown as { __nfData?: number }
    new MutationObserver((_, observer) => {
      if (document.querySelector('.ap-pcard')) {
        w.__nfData = performance.now()
        observer.disconnect()
      }
    }).observe(document, { childList: true, subtree: true })
  })
  const runs: { fcp: number; data: number }[] = []
  for (let i = 0; i < 3; i++) {
    await page.goto('/?nosw')
    await expect(page.locator('.ap-pcard').first()).toBeVisible()
    runs.push(await page.evaluate(() => ({
      fcp: performance.getEntriesByType('paint').find(e => e.name === 'first-contentful-paint')?.startTime ?? Infinity,
      data: (window as unknown as { __nfData?: number }).__nfData ?? Infinity,
    })))
  }
  console.log(`first contentful paint ${runs.map(r => r.fcp.toFixed(0)).join(', ')} ms; first data ${runs.map(r => r.data.toFixed(0)).join(', ')} ms`)
  // the first load also warms the browser's cache of the static files, as a second window would find it
  expect(Math.min(...runs.map(r => r.fcp))).toBeLessThan(300)
  expect(Math.min(...runs.map(r => r.data))).toBeLessThan(300)
  expect(Math.max(...runs.map(r => r.fcp))).toBeLessThan(600)
})

test('a view change takes under 100 ms', async ({ page, request }) => {
  test.skip(SLOW_RUNNER, SLOW_REASON)
  await plain(page, request)
  await page.goto('/?nosw')
  await expect(page.locator('.ap-pcard').first()).toBeVisible()
  const times: number[] = []
  for (const [label, title] of [['Board', 'Board'], ['Project', 'oddball-eeg'], ['News', 'News'], ['Home', 'Home'], ['Notifications', 'Notifications'], ['Settings', 'Settings']] as const) {
    const link = page.locator('.ap-nav__link', { hasText: label })
    await link.hover()
    await page.waitForTimeout(150)
    const ms = await link.evaluate((el, want) => new Promise<number>(resolve => {
      const t0 = performance.now()
      ;(el as HTMLElement).click()
      const check = () => {
        const h1 = document.querySelector('#ap-main h1')
        if (h1?.textContent === want) requestAnimationFrame(() => resolve(performance.now() - t0))
        else requestAnimationFrame(check)
      }
      check()
    }), title)
    times.push(ms)
  }
  console.log(`view changes, to the next painted frame: ${times.map(t => t.toFixed(1)).join(', ')} ms`)
  for (const t of times) expect(t).toBeLessThan(100)
})

test('a key press becomes the updated screen within one frame', async ({ page, request }) => {
  test.skip(SLOW_RUNNER, SLOW_REASON)
  await plain(page, request)
  await page.goto('/?nosw')
  await expect(page.locator('.ap-pcard').first()).toBeVisible()
  await page.keyboard.press('Control+k')
  const input = page.getByRole('combobox')
  await expect(input).toBeFocused()
  await input.evaluate(el => {
    const w = window as unknown as { __nfWork: number[] }
    w.__nfWork = []
    const list = document.querySelector('.ap-palette__list')!
    el.addEventListener('keydown', () => {
      const t0 = performance.now()
      const observer = new MutationObserver(() => {
        w.__nfWork.push(performance.now() - t0)
        observer.disconnect()
      })
      observer.observe(list, { childList: true, subtree: true, characterData: true })
    }, { capture: true })
  })
  for (const ch of ['p', 'a', 'p']) {
    await page.keyboard.press(ch)
    await page.waitForTimeout(60)
  }
  const work = await page.evaluate(() => (window as unknown as { __nfWork: number[] }).__nfWork)
  console.log(`key press to updated DOM: ${work.map(t => t.toFixed(1)).join(', ')} ms`)
  expect(work).toHaveLength(3)
  for (const t of work) expect(t).toBeLessThan(1000 / 60)
})
