// Meetings and presence end to end: the list with the next meeting's countdown (also in the tab
// title), the calendar, one meeting run live from the keyboard (a line, a task from an item, the
// close with its one push), the projector with its curtain and follow-me, axe, and the speed budget.

import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, keys, open, settled, test, SLOW_REASON, SLOW_RUNNER } from './fixtures'

const LAB = '/meetings/view?level=hive:example-lab&file=2026-11-27-lab-meeting.md'
const PROJECTOR = '/meetings/projector?level=hive:example-lab&file=2026-11-27-lab-meeting.md'

async function axe(page: Page, label: string) {
  await settled(page)
  // axe counts a target that sits under the sticky header at the current scroll as obscured: measure the page as it
  // opens, from the top, so the result does not depend on where a test left the scroll
  await page.evaluate(() => window.scrollTo(0, 0))
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  const found = result.violations.map(v => `${label}: ${v.id} (${v.impact}) ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(', ')}`)
  if (found.length) console.log(result.violations.map(v => `${v.id}: ${v.nodes[0]?.failureSummary ?? ''}`).join('\n'))
  expect(found).toEqual([])
}

test('the list puts the next meeting first, counts down, and says so in the tab title', async ({ app }) => {
  await open(app, '/meetings')
  await expect(app.locator('#ap-main h1')).toHaveText('Meetings')
  await expect(app.locator('.ap-mnext')).toContainText('Lab meeting')
  await expect(app.locator('.ap-mnext__count')).toHaveText('in 8 min')
  await expect(app.locator('.ap-mrow').first()).toContainText('next')
  await expect(app.locator('.ap-mrow')).toHaveCount(5)
  await expect(app.locator('.ap-mrow.is-not-closed')).toContainText('not closed')
  await expect(app).toHaveTitle(/^8 min · Lab meeting · Meetings · neuroflow$/)
  await open(app, '/board')
  await expect(app).toHaveTitle(/^8 min · Lab meeting · Board · neuroflow$/)
  await expect(app.locator('.ap-presence__list')).toHaveCount(0)
})

test('levels, the calendar and the agenda ring, from the keyboard', async ({ app }) => {
  await open(app, '/')
  await keys(app, 'g', 'm')
  await expect(app.locator('#ap-main h1')).toHaveText('Meetings')
  await app.getByRole('link', { name: 'Example Lab' }).click()
  await expect(app.locator('.ap-mrow')).toHaveCount(2)
  await keys(app, 'v')
  await expect(app).toHaveURL(/view=calendar/)
  await expect(app.locator('.ap-cal__head h2')).toHaveText('November 2026')
  await expect(app.locator('.ap-cal__chosen')).toContainText('Lab meeting')
  await expect(app.locator('.ap-cal__chosen .ap-agenda')).toBeVisible()
  await keys(app, ']')
  await expect(app.locator('.ap-cal__head h2')).toHaveText('December 2026')
  await keys(app, 'v')
  await expect(app).not.toHaveURL(/view=calendar/)
  await keys(app, 'j')
  await expect(app.locator('.ap-mrow__link').first()).toBeFocused()
  await keys(app, 'Enter')
  await expect(app.locator('#ap-main h1')).toHaveText('Lab meeting')
})

test('presence is opt-in, one click, with no history', async ({ app }) => {
  await open(app, '/meetings')
  await expect(app.locator('.ap-presence__list')).toContainText('@alex online')
  await app.getByRole('button', { name: 'Share that I am online' }).click()
  await expect(app.locator('.ap-presence__list')).toContainText('@jana online')
  await expect(app.getByRole('button', { name: 'Share that I am online' })).toHaveCount(0)
})

test('live: join, say it with the shorthands, make a task, close with one confirmed push', async ({ app }) => {
  await open(app, LAB)
  await expect(app.locator('.ap-stop')).toHaveCount(6)
  await expect(app.locator('.ap-live__here')).toContainText('@alex')
  await app.getByRole('button', { name: 'Join' }).click()
  await expect(app.locator('.ap-live__here')).toContainText('@jana')
  await keys(app, 'i')
  const field = app.locator('#ap-live-input')
  await expect(field).toBeFocused()
  await field.fill('a: Order two medium caps → @alex due:2026-12-04')
  await keys(app, 'Enter')
  await field.fill('d: Average reference for the ERP')
  await keys(app, 'Enter')
  await field.fill('the drift is gone')
  await keys(app, 'Enter')
  await expect(app.locator('.ap-livestream li')).toHaveCount(4)
  await expect(app.locator('.ap-toast').last()).toContainText('live sync is off')
  // a task from the live action item
  await app.locator('.ap-livestream li.is-action').getByRole('button', { name: 'Make a task' }).click()
  const form = app.getByRole('dialog', { name: 'A task from this meeting' })
  await expect(form.locator('#ap-mtask-title')).toHaveValue('Order two medium caps')
  await expect(form.getByLabel('Owner')).toHaveValue('alex')
  await axe(app, 'task form')
  await form.getByLabel('At the next meeting').selectOption('update')
  await form.getByRole('button', { name: 'Add the task' }).click()
  await expect(form).toBeHidden()
  await expect(app.locator('.ap-livestream li.is-action')).toContainText('task hive:order-two-medium-caps')
  // the keyboard: walk the agenda, make a task from a tension
  await app.locator('#ap-main h1').click()
  await keys(app, 'j', 'j', 'j', 'j')
  await expect(app.locator('.ap-stop.is-now')).toContainText('Average or mastoid reference')
  await keys(app, 't')
  await expect(form.locator('#ap-mtask-title')).toHaveValue('Average or mastoid reference for the ERP?')
  await keys(app, 'Escape')
  // close: dry run, mark one reported task done, one push for everything
  await keys(app, 'Shift+C')
  const close = app.getByRole('dialog', { name: 'Close the meeting' })
  await expect(close).toContainText('From the live meeting into the file: 2 notes, 1 decisions, 1 action items, 0 tensions.')
  await expect(close.locator('.ap-mclose__items li')).toHaveCount(1)
  await axe(app, 'close dialog')
  await close.getByLabel('Preprocessing review for oddball-eeg — @jana:').selectOption('done')
  await close.getByRole('button', { name: 'Close the meeting' }).click()
  const push = app.getByRole('dialog', { name: 'Push to the shared repository' })
  await expect(push.locator('.is-files li')).toContainText(['app/live/2026-11-27-lab-meeting/jana.jsonl'])
  await expect(push.locator('.is-files')).toContainText('meetings/2026-11-27-lab-meeting.md')
  await expect(push.locator('.is-files')).toContainText('tasks/inbox/order-two-medium-caps.md')
  await push.getByRole('button', { name: /^Push \d+ files/ }).click()
  await expect(push).toBeHidden()
  await expect(app.locator('.ap-pagehead__sub')).toContainText('closed')
  await open(app, '/board?level=hive:example-lab')
  await expect(app.locator('[data-col="done"] [data-card="preproc-review"]')).toBeVisible()
  await expect(app.locator('[data-col="inbox"] [data-card="book-the-eeg-room-for-january"]')).toBeVisible()
})

test('a tension talked through in the group ends in several tasks, one after the other', async ({ app }) => {
  await open(app, LAB)
  await app.getByRole('button', { name: 'Join' }).click()
  await keys(app, 'i')
  const field = app.locator('#ap-live-input')
  await field.fill('t: Nobody owns the cap inventory')
  await keys(app, 'Enter')
  const line = app.locator('.ap-livestream li.is-tension')
  await expect(line).toContainText('Nobody owns the cap inventory')
  await line.getByRole('button', { name: 'Make tasks' }).click()
  const form = app.getByRole('dialog', { name: 'A task from this meeting' })
  await expect(form.getByRole('heading', { name: 'Tasks from a tension' })).toBeVisible()
  await expect(form.getByLabel('Meeting note')).toHaveValue('from the tension: Nobody owns the cap inventory')
  await expect(form.getByLabel('At the next meeting')).toHaveValue('')
  await form.locator('#ap-mtask-title').fill('Count the caps')
  await form.getByLabel('Owner').fill('alex')
  await form.getByRole('button', { name: 'Add, then another' }).click()
  await expect(form.locator('#ap-mtask-title')).toHaveValue('')
  await expect(form.locator('#ap-mtask-title')).toBeFocused()
  await expect(form).toContainText('1 added')
  await form.locator('#ap-mtask-title').fill('Order caps when under ten')
  await form.getByRole('button', { name: 'Add the last one' }).click()
  await expect(form).toBeHidden()
  await expect(line).toContainText('task hive:count-the-caps')
  await expect(line).toContainText('task hive:order-caps-when-under-ten')
  await expect(line.getByRole('button', { name: 'Another task' })).toBeVisible()
  await axe(app, 'a tension with its tasks')
})

test('the projector: one presentation of the whole agenda, a slide per person, the curtain on P, follow-me', async ({ app, request }) => {
  await open(app, LAB)
  await keys(app, 'Shift+P')
  await expect(app).toHaveURL(/\/meetings\/projector/)
  const projector = app.getByRole('region', { name: 'Projector' })
  await expect(projector.locator('.ap-projector__curtain')).toContainText('Curtain closed')
  await expect(projector).toHaveAttribute('data-keys', 'on')
  await keys(app, 'j')
  await expect(projector.locator('.ap-projector__kind')).toHaveText('1. Project status · slide 1 of 8')
  await expect(projector.locator('.ap-slide')).toContainText('Phase: data-preprocess')
  await keys(app, 'j', 'j')
  await expect(projector.locator('.ap-projector__kind')).toHaveText('2. Updates · slide 3 of 8').catch(async (error: unknown) => {
    console.log('projector focus:', await app.evaluate(() => `${document.activeElement?.outerHTML.slice(0, 200)} | ${location.pathname}${location.search}`))
    throw error
  })
  await expect(projector.locator('.ap-projector__text')).toHaveText('Updates — Alex Example')
  await expect(projector.locator('.ap-slide')).toContainText('Ethics amendment for the second site')
  await keys(app, 'j')
  await expect(projector.locator('.ap-projector__text')).toHaveText('Updates — Jana Example')
  await expect(projector.locator('.ap-slide')).toContainText('Preprocessing review for oddball-eeg')
  await expect(projector.getByText('1:1 notes for Alex')).toHaveCount(0)
  await keys(app, 'p')
  await expect(projector.locator('.ap-projector__curtain')).toContainText('Curtain open')
  await expect(projector.locator('.ap-slide')).toContainText('1:1 notes for Alex')
  await keys(app, 'p')
  await keys(app, 'j', 'j')
  await expect(projector.locator('.ap-projector__kind')).toHaveText('3. Tensions · tension · slide 6 of 8')
  // alex presents from the meeting page (a stop id); this window follows once it opts in, on the slide holding it
  await request.post('/__mock/live', { data: { as: 'alex', level: 'hive:example-lab', file: '2026-11-27-lab-meeting.md', kind: 'present', on: true } })
  await request.post('/__mock/live', { data: { as: 'alex', level: 'hive:example-lab', file: '2026-11-27-lab-meeting.md', kind: 'goto', item: 'u20' } })
  await expect(projector.locator('.ap-projector__follow')).toContainText('@alex presents: F to follow')
  await keys(app, 'f')
  await expect(projector.locator('.ap-projector__follow')).toContainText('Following @alex')
  await expect(projector.locator('.ap-projector__text')).toHaveText('Updates — Alex Example')
  await axe(app, 'projector')
  await keys(app, 'Escape')
  await expect(app).toHaveURL(/\/meetings\/view/)
})

test('the projector\'s Claude button takes a decision during the meeting, as /meeting --live does', async ({ app, request }) => {
  await open(app, PROJECTOR)
  const projector = app.getByRole('region', { name: 'Projector' })
  await expect(projector).toHaveAttribute('data-keys', 'on')
  await keys(app, 'j')
  await keys(app, 'i')
  const prompt = app.getByRole('dialog', { name: 'Claude in the meeting' })
  await expect(prompt).toBeVisible()
  await axe(app, 'the projector prompt')
  await prompt.getByRole('textbox').fill('d: Use the mastoid reference')
  await prompt.getByRole('button', { name: /Send/ }).click()
  await expect(prompt).toBeHidden()
  await expect(app.locator('.ap-toast')).toContainText('Decision added to the meeting')
  const live = await (await request.get('/api/meetings/live?level=hive:example-lab&file=2026-11-27-lab-meeting.md')).json() as { events: { kind: string; text?: string }[] }
  expect(live.events.some(e => e.kind === 'decision' && e.text === 'Use the mastoid reference')).toBe(true)
  await expect(projector.getByRole('button', { name: /Claude/ })).toBeVisible()
})

test('a shared screen never renders a private item, even with the curtain open', async ({ app }) => {
  await open(app, `${PROJECTOR}&screen=1`)
  await expect(app.locator('.ap-curtain, .ap-projector__curtain')).toContainText('Shared screen')
  await keys(app, 'p', 'j', 'j', 'j', 'j')
  await expect(app.locator('.ap-projector__text')).toHaveText('Updates — Jana Example')
  await expect(app.getByText('1:1 notes for Alex')).toHaveCount(0)
  await expect(app.getByRole('button', { name: /Claude/ })).toHaveCount(0)
  await open(app, '/meetings?screen=1')
  await expect(app.locator('.ap-mrow')).toHaveCount(4)
  await expect(app.getByText('1:1 with Alex')).toHaveCount(0)
})

for (const scheme of ['dark', 'light'] as const) {
  test(`axe: the meetings views in ${scheme}`, async ({ app }) => {
    await app.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    for (const path of ['/meetings', '/meetings?view=calendar', LAB, PROJECTOR]) {
      await open(app, path)
      await expect(app.locator('.ap-loading')).toHaveCount(0)
      await axe(app, `${scheme} ${path}`)
    }
  })
}

test('at phone width no meetings view scrolls sideways', async ({ app }) => {
  await app.setViewportSize({ width: 390, height: 844 })
  for (const path of ['/meetings', '/meetings?view=calendar', LAB, PROJECTOR]) {
    await open(app, path)
    await expect(app.locator('.ap-loading')).toHaveCount(0)
    const wide = await app.evaluate(() => document.documentElement.scrollWidth)
    expect(wide, path).toBeLessThanOrEqual(390)
  }
})

test('the meetings view opens in under 100 ms, and a live line shows within one frame', async ({ page, request }) => {
  test.skip(SLOW_RUNNER, SLOW_REASON)
  await request.post('/__mock/reset')
  await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort())
  await page.goto('/?nosw')
  await expect(page.locator('.ap-pcard').first()).toBeVisible()
  const link = page.locator('.ap-nav__link', { hasText: 'Meetings' })
  await link.hover()
  await page.waitForTimeout(200)
  const ms = await link.evaluate(el => new Promise<number>(resolve => {
    const t0 = performance.now()
    ;(el as HTMLElement).click()
    const check = () => {
      if (document.querySelector('#ap-main h1')?.textContent === 'Meetings' && document.querySelector('.ap-mrow')) requestAnimationFrame(() => resolve(performance.now() - t0))
      else requestAnimationFrame(check)
    }
    check()
  }))
  console.log(`meetings view change: ${ms.toFixed(1)} ms`)
  expect(ms).toBeLessThan(100)
  await page.goto(`${LAB}&nosw`)
  const field = page.locator('#ap-live-input')
  const work: number[] = []
  for (const line of ['the drift is gone', 'd: average reference', 't: who owns the pipeline?']) {
    await field.fill(line)
    work.push(await field.evaluate(el => new Promise<number>(resolve => {
      const list = document.querySelector('.ap-livestream')!
      const t0 = performance.now()
      new MutationObserver((_, o) => { o.disconnect(); resolve(performance.now() - t0) }).observe(list, { childList: true, subtree: true })
      ;(el as HTMLInputElement).form!.requestSubmit()
    })))
    await page.waitForTimeout(100)
  }
  console.log(`live line to screen: ${work.map(t => t.toFixed(1)).join(', ')} ms`)
  for (const t of work.slice(1)) expect(t).toBeLessThan(1000 / 60)
})
