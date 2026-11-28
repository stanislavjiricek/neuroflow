// The knowledge area (A7) end to end: every view opens with its data from the keyboard, the wiki graph
// and reader, the review queue, search as you type, glia's controls, the opt-ins behind a yes, the
// shared screen, axe in both schemes, the speed budgets, and visual baselines at 390 and 1440.

import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, keys, open, settled as animationsDone, test, SLOW_REASON, SLOW_RUNNER } from './fixtures'

const VIEWS: [string, string, string][] = [
  ['wiki', '/wiki', 'Wiki'], ['search', '/search?q=ica', 'Search'], ['glia', '/glia', 'glia'], ['decisions', '/decisions', 'Decisions'],
  ['paper', '/paper', 'Paper'], ['figures', '/figures', 'Figures'], ['integrity', '/integrity', 'Integrity'],
  ['finance', '/finance', 'Finance'], ['release', '/release', 'Release'],
]

async function settled(app: Page): Promise<void> {
  await expect(app.locator('.ap-loading')).toHaveCount(0)
}

test('every knowledge view opens with its data, from g and a letter', async ({ app }) => {
  await open(app)
  const go: [string, string][] = [['w', 'Wiki'], ['/', 'Search'], ['a', 'glia'], ['d', 'Decisions'], ['t', 'Paper'], ['f', 'Figures'], ['e', 'Integrity'], ['c', 'Finance'], ['r', 'Release']]
  for (const [key, title] of go) {
    await keys(app, 'g', key)
    await expect(app.locator('#ap-main h1')).toHaveText(title)
    await settled(app)
    if (title === 'Search') {
      await keys(app, 'Escape') // the field has the focus: Esc gives the keys back
      await expect(app.getByRole('searchbox', { name: 'Search for' })).not.toBeFocused()
    }
  }
  await open(app, '/decisions')
  await expect(app.locator('.ap-decisions li')).toHaveCount(6)
  await expect(app.locator('.ap-decisions')).toContainText('drafted by the model, approved by a person')
  await open(app, '/figures')
  await expect(app.locator('[data-figure]')).toHaveCount(3)
  await expect(app.locator('[data-figure="figures/topomap-p3b.png"]')).toContainText('changed since its run')
  await open(app, '/integrity')
  await expect(app.locator('#ap-main')).toContainText('every file matches')
  await open(app, '/finance')
  await expect(app.locator('#ap-main')).toContainText('overspent')
  await expect(app.locator('.kn-banner')).toContainText('On this machine only')
  await open(app, '/release')
  await expect(app.locator('[data-check]')).toHaveCount(9)
  await expect(app.locator('#ap-main')).not.toContainText(/score: \d/)
})

test('the wiki: the ring, a page, its links, and the review queue', async ({ app }) => {
  await open(app, '/wiki')
  await expect(app.locator('.kn-graph [data-page]')).toHaveCount(9)
  await app.locator('.kn-pages__item', { hasText: 'ICA' }).click()
  await expect(app).toHaveURL(/page=methods%2Fica\.md/)
  await expect(app.locator('.kn-reader')).toContainText('Fit on the 1 Hz copy')
  await expect(app.locator('.kn-graph [data-page="methods/ica.md"]')).toHaveClass(/is-current/)
  await app.locator('.kn-reader .kn-wikilink', { hasText: 'methods/filtering' }).click()
  await expect(app.locator('.kn-reader')).toContainText('Band-pass')
  await keys(app, 'j')
  await expect(app.locator('.kn-pages__item.is-current')).toBeFocused()
  // the review queue: skip a card, accept goes to Claude Code
  const card = app.locator('.kn-card', { hasText: 'High-pass before ICA' })
  await card.getByRole('button', { name: 'Skip' }).click()
  await expect(app.locator('.ap-toast').last()).toContainText('Skipped: High-pass before ICA')
  await expect(card).toHaveCount(0)
  await app.locator('.kn-card').first().getByRole('button', { name: 'Accept in Claude Code' }).click()
  await expect(app.locator('.ap-toast').last()).toContainText('/neuroflow:wiki --add --from-pending')
  // another level, by its number
  await keys(app, '3')
  await expect(app.locator('.ap-tab.is-current')).toContainText('Example Lab')
  await expect(app.locator('#ap-main')).toContainText('a hive wiki never consolidates')
})

test('search paints every key at once and opens a wiki hit', async ({ app }) => {
  await open(app, '/search')
  const field = app.getByRole('searchbox', { name: 'Search for' })
  await expect(field).toBeFocused()
  await field.pressSequentially('ica')
  await expect(app.locator('.kn-hit').first()).toBeVisible()
  await expect(app.locator('.kn-hit mark').first()).toHaveText(/ica/i)
  await app.locator('.kn-hit button', { hasText: 'Fit on the 1 Hz copy' }).click()
  await expect(app.locator('#ap-main h1')).toHaveText('Wiki')
  await expect(app.locator('.kn-reader')).toContainText('Label components')
})

test('a key press in search reaches the screen within one frame', async ({ app }) => {
  test.skip(SLOW_RUNNER, SLOW_REASON)
  await open(app, '/search')
  const field = app.getByRole('searchbox', { name: 'Search for' })
  await field.evaluate(el => {
    const w = window as unknown as { __nfWork: number[] }
    w.__nfWork = []
    el.addEventListener('keydown', () => {
      const t0 = performance.now()
      const target = document.getElementById('kn-search-state')!
      const observer = new MutationObserver(() => {
        w.__nfWork.push(performance.now() - t0)
        observer.disconnect()
      })
      observer.observe(target, { childList: true, subtree: true, characterData: true })
    }, { capture: true })
  })
  for (const ch of ['f', 'i', 'l']) {
    await app.keyboard.press(ch)
    await app.waitForTimeout(60)
  }
  const work = await app.evaluate(() => (window as unknown as { __nfWork: number[] }).__nfWork)
  expect(work).toHaveLength(3)
  for (const t of work) expect(t).toBeLessThan(1000 / 60)
})

test('glia: the dial, pause and resume, and approval only after reading the rule', async ({ app }) => {
  await open(app, '/glia')
  await expect(app.locator('.kn-dial .kn-dial__run')).toHaveCount(4)
  await expect(app.locator('.kn-dial .kn-dial__slot')).toHaveCount(4)
  await expect(app.locator('#ap-main')).toContainText('usd 0.25 / 5 per day (machine, wait)')
  const row = app.locator('[data-rule="intake-qc"]')
  await row.getByRole('button', { name: 'Pause' }).click()
  await expect(row).toContainText('paused')
  await row.getByRole('button', { name: 'Resume' }).click()
  await expect(row).toContainText('active')
  const stop = app.getByRole('button', { name: 'Stop now (kill switch)' })
  await stop.click()
  await expect(app.getByRole('button', { name: 'Press again: end the running job' })).toBeVisible()
})

test('an opt-in that reaches a network asks first, and a run asks again', async ({ app }) => {
  await open(app, '/release')
  const item = app.locator('[data-optin="retraction_alerts"]')
  await expect(item).toContainText('off')
  await item.getByRole('button', { name: 'Switch on' }).click()
  const dialog = app.getByRole('dialog', { name: 'Switch on Retraction alerts?' })
  await expect(dialog).toContainText('This reaches api.crossref.org and doi.org.')
  await expect(dialog.getByRole('button', { name: 'Not now' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Switch it on' }).click()
  await expect(item).toContainText('on')
  await item.getByRole('button', { name: 'Check now' }).click()
  await app.getByRole('dialog').getByRole('button', { name: 'Yes, go ahead' }).click()
  await expect(app.locator('.ap-toast').last()).toContainText('Checking the cited DOIs')
  const bundle = app.locator('[data-optin="reviewer_bundle"]')
  await bundle.getByRole('button', { name: 'Switch on' }).click()
  await expect(bundle).toContainText('on')
})

test('a shared screen shows no finance, no review queue, no X-ray and no controls', async ({ app }) => {
  await open(app, '/finance?screen=1')
  await expect(app.locator('#ap-main')).toContainText('Finance is not shown on a shared screen.')
  await expect(app.locator('.ap-nav').getByText('Finance')).toHaveCount(0)
  await open(app, '/wiki?screen=1')
  await settled(app)
  await expect(app.locator('.kn-card')).toHaveCount(0)
  await open(app, '/paper?screen=1')
  await settled(app)
  await expect(app.locator('#ap-main')).not.toContainText('X-ray a manuscript')
  await open(app, '/glia?screen=1')
  await settled(app)
  await expect(app.getByRole('button', { name: /Pause/ })).toHaveCount(0)
})

for (const scheme of ['dark', 'light'] as const) {
  test(`axe: every knowledge view and dialog in ${scheme}`, async ({ app }) => {
    await app.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    const check = async (label: string) => {
      await animationsDone(app)
      const result = await new AxeBuilder({ page: app }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
      if (result.violations.length) console.log(result.violations.map(v => `${label} ${v.id}: ${v.nodes[0]?.failureSummary ?? ''}`).join('\n'))
      expect(result.violations.map(v => `${label}: ${v.id} ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(', ')}`)).toEqual([])
    }
    for (const [, path] of VIEWS) {
      await open(app, path)
      await settled(app)
      await check(`${scheme} ${path}`)
    }
    await open(app, '/release')
    await app.locator('[data-optin="retraction_alerts"]').getByRole('button', { name: 'Switch on' }).click()
    await check(`${scheme} opt-in dialog`)
  })
}

test('a knowledge view change takes under 100 ms', async ({ page, request }) => {
  test.skip(SLOW_RUNNER, SLOW_REASON)
  await request.post('/__mock/reset')
  await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort())
  await page.goto('/?nosw')
  await expect(page.locator('.ap-pcard').first()).toBeVisible()
  const times: number[] = []
  for (const label of ['Wiki', 'Decisions', 'Paper', 'Integrity', 'Release', 'glia']) {
    const link = page.locator('.ap-nav__link', { hasText: new RegExp(`^${label}`) })
    await link.hover()
    await page.waitForTimeout(150)
    times.push(await link.evaluate((el, want) => new Promise<number>(resolve => {
      const t0 = performance.now()
      ;(el as HTMLElement).click()
      const tick = () => {
        if (document.querySelector('#ap-main h1')?.textContent === want) requestAnimationFrame(() => resolve(performance.now() - t0))
        else requestAnimationFrame(tick)
      }
      tick()
    }), label))
  }
  console.log(`knowledge view changes: ${times.map(t => t.toFixed(1)).join(', ')} ms`)
  for (const t of times) expect(t).toBeLessThan(100)
})

for (const scheme of ['dark', 'light'] as const) {
  for (const width of [1440, 390]) {
    test(`knowledge views in ${scheme} at ${width}`, async ({ app }) => {
      await app.setViewportSize({ width, height: width > 500 ? 960 : 844 })
      await app.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      for (const [name, path] of VIEWS) {
        await open(app, name === 'wiki' ? '/wiki?page=methods%2Fica.md' : path)
        await settled(app)
        if (name === 'search') await expect(app.locator('#kn-search-state')).toContainText('hits in')
        await expect(app).toHaveScreenshot(`${name}-${scheme}-${width}.png`, { fullPage: true })
      }
    })
  }
}
