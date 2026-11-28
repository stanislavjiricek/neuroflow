// The person's glias: Home's Glias section (alive and working, last seen hours ago), a task sent from a card and from
// the board's card menu and the Claude panel, a reply to a glia's question in the command centre and where a review's
// branch is, the glia view listing the glias before the rules, Settings read only; axe in dark and light, the
// keyboard alone, and no sideways scroll at 390, 360 and 320 pixels.

import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, keys, open, settled, test } from './fixtures'

const QUESTION = '20261127-084000-score-the-questionnaires'
const REVIEW = '20261127-074000-plot-the-erps'
const LIT_BLOCKED = '20261126-082000-lit-epoch-the-sleep-data'

async function axe(page: Page, label: string) {
  await settled(page)
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(result.violations.map(v => `${label}: ${v.id} (${v.impact}) ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(', ')}`)).toEqual([])
}

test('Home shows every glia: alive and working, or last seen hours ago, with its inbox and what needs you', async ({ app }) => {
  await open(app, '/')
  const section = app.getByRole('region', { name: 'Glias' })
  const nightly = section.locator('[data-glia="glia-nightly"]')
  await expect(nightly).toContainText('alive')
  await expect(nightly).toContainText('on lab-server')
  await expect(nightly).toContainText('ana/glia-nightly')
  await expect(nightly).toContainText('Working on “Check the montage of last night’s recordings”')
  await expect(nightly).toContainText('2 tasks in its inbox')
  await expect(nightly).toContainText('5 results need you')
  const lit = section.locator('[data-glia="glia-lit"]')
  await expect(lit).toContainText('last seen 2 h ago')
  await expect(lit).toContainText('on hpc')
  await expect(lit).toContainText('Was idle when last seen')
  await expect(lit).toContainText('1 task in its inbox')
  await expect(lit).toContainText('2 results need you')
  await nightly.getByRole('link', { name: '5 results need you' }).click()
  await expect(app.locator('#ap-main h1')).toHaveText('Claude')
})

test('Send a task from a glia card on Home, from the keyboard alone', async ({ app }) => {
  await open(app, '/')
  const card = app.locator('[data-glia="glia-nightly"]')
  const button = card.getByRole('button', { name: 'Send a task to glia glia-nightly' })
  await button.focus()
  await keys(app, 'Enter')
  const dialog = app.getByRole('dialog', { name: 'Send a task to a glia' })
  await expect(dialog.getByRole('heading', { name: 'Send a task to glia glia-nightly' })).toBeVisible()
  await expect(dialog.getByLabel('What the glia should do')).toBeFocused()
  await app.keyboard.type('Recount the oddball trials')
  await keys(app, 'Tab')
  await expect(dialog.getByLabel('Details (optional)')).toBeFocused()
  await app.keyboard.type('Per condition, after rejection.')
  await axe(app, 'send dialog')
  const sent = app.waitForRequest(r => r.url().endsWith('/api/glias/glia-nightly/send'))
  await keys(app, 'Control+Enter')
  expect((await sent).postDataJSON()).toEqual({ title: 'Recount the oddball trials', body: 'Per condition, after rejection.', project: 'oddball-eeg' })
  await expect(dialog).toBeHidden()
  await expect(app.locator('.ap-toast').last()).toContainText('sent to glia glia-nightly: it is in its inbox')
  await expect(card).toContainText('3 tasks in its inbox')
  await expect(button).toBeFocused()
})

test('the card menu sends the task to a glia, and the Claude panel offers the glias too', async ({ app }) => {
  await open(app, '/board?level=project')
  await app.locator('[data-card="erp-plan"]').focus()
  await keys(app, 'Shift+F10')
  const menu = app.getByRole('dialog', { name: 'Give to Claude' })
  const lit = menu.getByRole('button', { name: /^Send to glia glia-lit/ })
  await expect(lit).toContainText('not alive now: it waits in its inbox')
  await expect(menu.getByRole('button', { name: /^Send to glia glia-nightly/ })).toContainText('alive on lab-server')
  await axe(app, 'card menu with the glias')
  const sent = app.waitForRequest(r => r.url().endsWith('/api/glias/glia-lit/send'))
  await lit.focus()
  await keys(app, 'Enter')
  const body = (await sent).postDataJSON() as Record<string, unknown>
  expect(body).toMatchObject({ project: 'oddball-eeg', object: { kind: 'task', id: 'erp-plan', project: 'oddball-eeg' } })
  expect(String(body['title'])).not.toBe('')
  await expect(app.locator('.ap-toast').last()).toContainText('sent to glia glia-lit')

  await open(app, '/ai')
  await app.getByRole('button', { name: 'Ask Claude' }).first().click()
  const panel = app.getByRole('dialog', { name: 'Ask Claude' })
  await panel.getByLabel('Give a task').check()
  await panel.getByLabel('What Claude should do').fill('Draft the methods paragraph on the ICA')
  const fromPanel = app.waitForRequest(r => r.url().endsWith('/api/glias/glia-nightly/send'))
  await panel.getByRole('button', { name: 'Send to glia glia-nightly' }).click()
  expect((await fromPanel).postDataJSON()).toEqual({ title: 'Draft the methods paragraph on the ICA' })
  await expect(panel.locator('.ap-ask__where')).toContainText('sent to glia glia-nightly')
})

test('the command centre: reply to a glia\'s question, and where a review\'s branch is', async ({ app }) => {
  await open(app, '/ai')
  const needs = app.getByRole('region', { name: 'Needs you' })
  const row = needs.locator(`[data-agent="${QUESTION}"]`)
  await expect(row).toContainText('glia glia-nightly on lab-server')
  await expect(row).toContainText('asks you')
  await expect(app.getByRole('region', { name: 'Running' }).locator('[data-agent="20261127-093000-check-the-montage"]')).toContainText('glia glia-nightly on lab-server')
  await expect(app.getByRole('region', { name: 'Queue' }).locator('[data-agent="20261127-080500-read-the-new-preprints"]')).toContainText('glia glia-lit is not running')
  const head = row.getByRole('button', { name: /Score the questionnaires/ })
  await head.focus()
  await keys(app, 'Enter')
  await expect(head).toHaveAttribute('aria-expanded', 'true')
  await expect(row).toContainText('Keep sub-11, whose answers stop at item 12?')
  await axe(app, 'command centre with a glia question open')
  await keys(app, 'Tab')
  await expect(row.getByLabel('Your answer to glia glia-nightly')).toBeFocused()
  await app.keyboard.type('Keep sub-11, but mark it.')
  const sent = app.waitForRequest(r => r.url().endsWith('/api/glias/glia-nightly/reply'))
  await keys(app, 'Tab')
  await expect(row.getByRole('button', { name: 'Reply to glia glia-nightly' })).toBeFocused()
  await keys(app, 'Enter')
  expect((await sent).postDataJSON()).toEqual({ id: QUESTION, text: 'Keep sub-11, but mark it.' })
  await expect(app.locator('.ap-toast').last()).toContainText('Reply sent')
  await expect(needs.locator(`[data-agent="${QUESTION}"]`)).toHaveCount(0)
  await expect(app.getByRole('region', { name: 'Queue' })).toContainText('Re: Score the questionnaires')

  const review = needs.locator(`[data-agent="${REVIEW}"]`)
  await review.getByRole('button', { name: /Plot the ERPs at Pz/ }).click()
  await expect(review).toContainText(`The branch glia/${REVIEW} is in oddball-eeg on lab-server`)
  await expect(review.getByRole('button', { name: /Reply/ })).toHaveCount(0)
  const blocked = needs.locator(`[data-agent="${LIT_BLOCKED}"]`)
  await blocked.getByRole('button', { name: /Epoch the sleep data/ }).click()
  await expect(blocked).toContainText('Blocked: The raw nights are not on this machine.')
  await expect(blocked.getByLabel('What unblocks it (your reply to glia glia-lit)')).toBeVisible()
})

test('the glia view lists the glias first, then the project\'s rules', async ({ app }) => {
  await open(app, '/glia')
  const glias = app.getByRole('region', { name: 'Your glias' })
  await expect(glias.locator('[data-glia]')).toHaveCount(2)
  await expect(glias.locator('[data-glia="glia-nightly"]')).toContainText('Plot the ERPs at Pz')
  await expect(glias.locator('[data-glia="glia-lit"] .ap-gcard__result').first()).toContainText('asks you')
  const order = await app.locator('#ap-main').evaluate(main => {
    const a = main.querySelector('[data-glia]')
    const b = main.querySelector('.kn-glia__rules')
    return !!a && !!b && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
  })
  expect(order).toBe(true)
  await expect(app.getByRole('region', { name: 'Rules' })).toBeVisible()
})

test('Settings shows the glias read only, and how to make one', async ({ app }) => {
  await open(app, '/settings')
  const section = app.getByRole('region', { name: 'Glias' })
  await expect(section).toContainText('glia-nightly')
  await expect(section).toContainText('ana/glia-nightly')
  await expect(section).toContainText('edit glias: in ~/.neuroflow/user.yaml')
  await expect(section).toContainText('/neuroflow:glia --new')
  await expect(section.locator('input, select, textarea')).toHaveCount(0)
})

test('a shared screen shows no glia', async ({ app }) => {
  await open(app, '/?screen=1')
  await expect(app.getByRole('region', { name: 'Glias' })).toHaveCount(0)
  await open(app, '/glia?screen=1')
  await expect(app.locator('[data-glia]')).toHaveCount(0)
})

for (const scheme of ['dark', 'light'] as const) {
  test(`axe: the glias on Home, in the glia view, the command centre and Settings in ${scheme}`, async ({ app }) => {
    await app.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    await open(app, '/')
    await expect(app.locator('[data-glia="glia-lit"]')).toBeVisible()
    await axe(app, 'home with glias')
    await open(app, '/glia')
    await expect(app.locator('[data-glia="glia-lit"]')).toBeVisible()
    await axe(app, 'glia view')
    await open(app, '/ai')
    const row = app.locator(`[data-agent="${LIT_BLOCKED}"]`)
    await row.getByRole('button', { name: /Epoch the sleep data/ }).click()
    await expect(row.getByRole('button', { name: 'Reply to glia glia-lit' })).toBeVisible()
    await axe(app, 'command centre with a glia row open')
    await open(app, '/settings')
    await expect(app.getByRole('region', { name: 'Glias' })).toBeVisible()
    await axe(app, 'settings with glias')
  })
}

test('at phone width nothing about the glias scrolls sideways', async ({ app }) => {
  for (const width of [390, 360, 320]) {
    await app.setViewportSize({ width, height: 844 })
    for (const path of ['/', '/glia', '/ai', '/settings']) {
      await open(app, path)
      await expect(app.locator('.ap-loading')).toHaveCount(0)
      if (path === '/' || path === '/glia') await expect(app.locator('[data-glia="glia-lit"]')).toBeVisible()
      if (path === '/ai') {
        const row = app.locator(`[data-agent="${QUESTION}"]`)
        await row.getByRole('button', { name: /Score the questionnaires/ }).click()
        await expect(row.getByRole('button', { name: 'Reply to glia glia-nightly' })).toBeVisible()
      }
      const wide = await app.evaluate(() => document.documentElement.scrollWidth)
      expect(wide, `${path} at ${width}`).toBeLessThanOrEqual(width)
      if (path === '/') {
        await app.locator('[data-glia="glia-nightly"]').getByRole('button', { name: 'Send a task to glia glia-nightly' }).click()
        await expect(app.getByRole('dialog', { name: 'Send a task to a glia' })).toBeVisible()
        const open = await app.evaluate(() => document.documentElement.scrollWidth)
        expect(open, `the send dialog at ${width}`).toBeLessThanOrEqual(width)
        const box = await app.getByRole('dialog', { name: 'Send a task to a glia' }).boundingBox()
        expect(box!.x + box!.width, `the send dialog fits at ${width}`).toBeLessThanOrEqual(width)
        await keys(app, 'Escape')
      }
    }
  }
})
