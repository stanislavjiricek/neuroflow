// The quality bar: axe finds nothing on any view or dialog in either scheme; the whole app works
// from the keyboard; speed is measured in the page with the Performance API and asserted.

import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, keys, open, settled, test } from './fixtures'

const PATHS = ['/', '/project', '/board', '/board?level=flowie', '/notifications', '/news', '/health', '/settings', '/search']

async function axe(page: Page, label: string) {
  await settled(page)
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  const found = result.violations.map(v => `${label}: ${v.id} (${v.impact}) ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(', ')}`)
  expect(found).toEqual([])
}

for (const scheme of ['dark', 'light'] as const) {
  test(`axe: every view in ${scheme}`, async ({ app }) => {
    await app.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    for (const path of PATHS) {
      await open(app, path)
      await app.waitForTimeout(50)
      await axe(app, `${scheme} ${path}`)
    }
  })

  test(`axe: the dialogs in ${scheme}`, async ({ app }) => {
    await app.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await open(app, '/board?level=hive:example-lab')
    await keys(app, 'Control+k')
    await axe(app, 'palette')
    await keys(app, 'Escape', 'c')
    await axe(app, 'capture')
    await keys(app, 'Escape', 'Shift+?')
    await axe(app, 'shortcuts')
    await keys(app, 'Escape')
    await app.locator('[data-card="cap-sizes"]').click()
    await expect(app.getByRole('dialog', { name: /^Task:/ })).toBeVisible()
    await axe(app, 'drawer')
    await app.getByRole('dialog', { name: /^Task:/ }).getByLabel('Column').selectOption('done')
    await expect(app.getByRole('dialog', { name: 'Push to the shared repository' }).locator('.is-files li').first()).toBeVisible()
    await axe(app, 'push')
  })
}

test('the keyboard alone: move a card, push it, clear the notifications, change the theme', async ({ app }) => {
  await open(app, '/')
  await keys(app, 'g', 'b', '3')
  await expect(app.locator('.ap-tab.is-current')).toContainText('Example Lab')
  await keys(app, 'j')
  await expect(app.locator('[data-card="onboarding-wiki"]')).toBeFocused()
  await keys(app, 'l', 'l')
  await expect(app.locator('[data-card="cap-sizes"]')).toBeFocused()
  await keys(app, 'Shift+L')
  const dialog = app.getByRole('dialog', { name: 'Push to the shared repository' })
  await expect(dialog.locator('.is-files li').first()).toBeVisible()
  await keys(app, 'Tab', 'Enter')
  await expect(dialog).toBeHidden()
  await expect(app.locator('.ap-toast').last()).toContainText('Pushed 2 files')
  await keys(app, 'Enter')
  await expect(app.getByRole('dialog', { name: /^Task: Order two medium caps/ })).toBeVisible()
  await keys(app, 'Escape', 'g', 'i')
  await expect(app.locator('#ap-main h1')).toHaveText('Notifications')
  await keys(app, 'e', 'e', 'e', 'e')
  await expect(app.getByText('All caught up')).toBeVisible()
  await keys(app, 'g', 's')
  await app.keyboard.press('Tab')
  await expect(app.locator(':focus')).toBeVisible()
  await keys(app, 'Shift+T')
  await expect(app.locator('html')).toHaveAttribute('data-theme', /light|dark/)
})

test('Tab reaches the skip link first and every focus is visible', async ({ app }) => {
  await open(app, '/project')
  await keys(app, 'Tab')
  await expect(app.getByRole('link', { name: 'Skip to the content' })).toBeFocused()
  for (let i = 0; i < 40; i++) {
    await keys(app, 'Tab')
    if (await app.evaluate(() => document.activeElement === document.body)) break // the end of the page
    const outline = await app.evaluate(() => {
      const el = document.activeElement as HTMLElement
      const style = getComputedStyle(el)
      const ring = el.closest('[data-phase]') ? getComputedStyle(el.querySelector('.ap-ring__focus')!).stroke : ''
      return { tag: el.tagName, outline: style.outlineStyle, ring }
    })
    expect(outline.outline !== 'none' || (outline.ring !== '' && outline.ring !== 'none' && outline.ring !== 'rgba(0, 0, 0, 0)'), JSON.stringify(outline)).toBe(true)
  }
})
