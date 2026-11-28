// The other machines over ssh: Home's Machines section (reachable, or unreachable with why, as last seen), the
// command centre's rows of another machine acted on there (accept, changes, take back), "Give to Claude on
// {machine}" from the card menu, the read-only Settings; axe, the keyboard, and no sideways scroll on a phone.

import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, keys, open, settled, test } from './fixtures'

async function axe(page: Page, label: string) {
  await settled(page)
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(result.violations.map(v => `${label}: ${v.id} (${v.impact}) ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(', ')}`)).toEqual([])
}

test('Home shows every machine: reachable with its projects and work, unreachable with why, as last seen', async ({ app }) => {
  await open(app, '/')
  const section = app.getByRole('region', { name: 'Machines' })
  const lab = section.locator('[data-machine="lab-server"]')
  await expect(lab).toContainText('reachable')
  await expect(lab).toContainText('ssh labsrv')
  await expect(lab).toContainText('1 running · 1 needs you')
  await expect(lab.locator('.ap-mcard__project').first()).toContainText('oddball-eeg')
  await expect(lab.locator('.ap-mcard__project').first()).toContainText('main · 2 behind')
  await expect(lab.locator('.ap-mcard__project').nth(1)).toContainText('main · 1 ahead · uncommitted changes')
  await expect(lab.locator('.ap-mcard__project').nth(1)).toContainText('3 open · 1 running')
  const hpc = section.locator('[data-machine="hpc"]')
  await expect(hpc).toContainText('unreachable — no connection — VPN?')
  await expect(hpc).toContainText('seen yesterday')
  await expect(hpc).toContainText('As last seen:')
  const sent = app.waitForRequest(r => r.url().endsWith('/api/machines/check'))
  await hpc.getByRole('button', { name: 'Check now' }).click()
  expect((await sent).postDataJSON()).toEqual({ label: 'hpc' })
  await lab.getByRole('link', { name: 'In the command centre' }).click()
  await expect(app.locator('#ap-main h1')).toHaveText('Claude')
})

test('the command centre acts on another machine\'s task there, from the keyboard', async ({ app }) => {
  await open(app, '/ai')
  const running = app.getByRole('region', { name: 'Running' }).locator('[data-agent="ica-all-nights"]')
  await expect(running).toContainText('on lab-server')
  await expect(running).toContainText('Sleep Spindles')
  await expect(running).toContainText('next to the data there')
  const needs = app.getByRole('region', { name: 'Needs you' })
  const row = needs.locator('[data-agent="epoch-oddball"]')
  await expect(row).toContainText('on lab-server')
  const head = row.getByRole('button', { name: /Epoch the oddball blocks/ })
  await head.focus()
  await keys(app, 'Enter')
  await expect(head).toHaveAttribute('aria-expanded', 'true')
  await expect(row).toContainText('Keep sub-11, whose rejection rate is 22 %?')
  await expect(row).toContainText('The branch is on lab-server')
  await axe(app, 'command centre with a remote review open')
  await keys(app, 'Tab')
  await expect(row.getByLabel('What to change (for Ask for changes)')).toBeFocused()
  await app.keyboard.type('Keep sub-11, but mark it.')
  const changes = app.waitForRequest(r => r.url().endsWith('/api/machines/lab-server/act'))
  await keys(app, 'Tab')
  await expect(row.getByRole('button', { name: 'Accept and merge on lab-server' })).toBeFocused()
  await keys(app, 'Tab', 'Enter')
  expect((await changes).postDataJSON()).toEqual({ project: 'oddball-eeg', slug: 'epoch-oddball', action: 'changes', comments: 'Keep sub-11, but mark it.' })
  await expect(app.locator('.ap-toast').last()).toContainText('Claude runs again on lab-server')
  await expect(app.getByRole('region', { name: 'Queue' }).locator('[data-agent="epoch-oddball"]')).toContainText('run 2')
  await running.getByRole('button', { name: /Run ICA on all nights/ }).click()
  const cancel = app.waitForRequest(r => r.url().endsWith('/api/machines/lab-server/act'))
  await running.getByRole('button', { name: 'Take it back' }).click()
  expect((await cancel).postDataJSON()).toEqual({ project: 'sleep-spindles', slug: 'ica-all-nights', action: 'cancel' })
  await expect(app.locator('.ap-toast').last()).toContainText('Took “Run ICA on all nights” back from Claude on lab-server')
})

test('accept merges on that machine', async ({ app }) => {
  await open(app, '/ai')
  const row = app.getByRole('region', { name: 'Needs you' }).locator('[data-agent="epoch-oddball"]')
  await row.getByRole('button', { name: /Epoch the oddball blocks/ }).click()
  const sent = app.waitForRequest(r => r.url().endsWith('/api/machines/lab-server/act'))
  await row.getByRole('button', { name: 'Accept and merge on lab-server' }).click()
  expect((await sent).postDataJSON()).toEqual({ project: 'oddball-eeg', slug: 'epoch-oddball', action: 'accept' })
  await expect(app.locator('.ap-toast').last()).toContainText('merged into main on lab-server')
  await expect(app.getByRole('region', { name: 'Done today' })).toContainText('Epoch the oddball blocks')
})

test('the card menu offers Claude on another machine that holds the project', async ({ app }) => {
  await open(app, '/board?level=project')
  await app.locator('[data-card="erp-plan"]').focus()
  await keys(app, 'Shift+F10')
  const menu = app.getByRole('dialog', { name: 'Give to Claude' })
  const remote = menu.getByRole('button', { name: 'Give to Claude on lab-server' })
  await expect(remote).toBeVisible()
  await expect(menu.getByRole('button', { name: 'Give to Claude on hpc' })).toHaveCount(0) // unreachable now
  await axe(app, 'card menu with a machine')
  const sent = app.waitForRequest(r => r.url().endsWith('/api/machines/lab-server/give'))
  await remote.focus()
  await keys(app, 'Enter')
  expect((await sent).postDataJSON()).toEqual({ project: 'oddball-eeg', slug: 'erp-plan' })
  await expect(app.locator('.ap-toast').last()).toContainText('Given to Claude: on lab-server')
  await open(app, '/ai')
  await expect(app.getByRole('region', { name: 'Queue' }).locator('[data-agent="erp-plan"]')).toContainText('on lab-server')
})

test('Settings shows the machines and this machine\'s consent, read only', async ({ app }) => {
  await open(app, '/settings')
  const section = app.getByRole('region', { name: 'Machines' })
  await expect(section).toContainText('lab-server')
  await expect(section).toContainText('ssh labsrv')
  await expect(section).toContainText('agent_remote')
  await expect(section).toContainText('edit machines: in ~/.neuroflow/user.yaml')
  await expect(section.locator('input, select, textarea')).toHaveCount(0)
})

for (const scheme of ['dark', 'light'] as const) {
  test(`axe: Home with its machines and Settings in ${scheme}`, async ({ app }) => {
    await app.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await open(app, '/')
    await expect(app.locator('[data-machine="hpc"]')).toBeVisible()
    await axe(app, 'home with machines')
    await open(app, '/settings')
    await expect(app.getByRole('region', { name: 'Machines' })).toBeVisible()
    await axe(app, 'settings with machines')
  })
}

test('at phone width nothing about the machines scrolls sideways', async ({ app }) => {
  for (const width of [390, 360, 320]) {
    await app.setViewportSize({ width, height: 844 })
    for (const path of ['/', '/ai', '/settings']) {
      await open(app, path)
      await expect(app.locator('.ap-loading')).toHaveCount(0)
      if (path === '/') await expect(app.locator('[data-machine="hpc"]')).toBeVisible()
      if (path === '/ai') {
        const row = app.locator('[data-agent="epoch-oddball"]')
        await row.getByRole('button', { name: /Epoch the oddball blocks/ }).click()
        await expect(row.getByRole('button', { name: 'Accept and merge on lab-server' })).toBeVisible()
      }
      const wide = await app.evaluate(() => document.documentElement.scrollWidth)
      expect(wide, `${path} at ${width}`).toBeLessThanOrEqual(width)
    }
  }
})
