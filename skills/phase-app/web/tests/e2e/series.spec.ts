// Recurring meetings end to end: a weekly series on Mondays at 10:00 in a room shows its dates in the
// list and the calendar on its own; one date is cancelled with a reason (struck through) and restored,
// another gets its own room; opening a date writes its meeting with the series' programme; the
// projector shows a line someone added during the meeting as soon as the `meeting` event arrives,
// without a reload; axe in both schemes; the keyboard alone.

import AxeBuilder from '@axe-core/playwright'
import type { APIRequestContext, Page } from '@playwright/test'
import { expect, keys, open, settled, test } from './fixtures'

const HIVE = 'hive:example-lab'
const LAB = '2026-11-27-lab-meeting.md'
const PROJECTOR = `/meetings/projector?level=${HIVE}&file=${LAB}`
const MONDAY = {
  level: HIVE, name: 'Monday meeting', weekday: 'mon', time: '10:00', interval: 1, duration: 60, location: 'Room 301',
  starts: '2026-11-27', agenda_template: '### Updates\n### Papers\n- One paper each week\n### Action Items',
}

async function axe(page: Page, label: string) {
  await settled(page)
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  const found = result.violations.map(v => `${label}: ${v.id} (${v.impact}) ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(', ')}`)
  expect(found).toEqual([])
}

async function define(request: APIRequestContext): Promise<void> {
  const answer = await request.post('/api/meetings/series', { data: MONDAY })
  expect(answer.status()).toBe(200)
}

const row = (page: Page, day: string) => page.locator(`.ap-mrow[data-series="monday-meeting"][data-date="${day}"]`)

test('a weekly series on Mondays at 10:00 in a room shows its dates in the list and the calendar', async ({ app }) => {
  await open(app, '/meetings')
  await expect(app.locator('.ap-mseries')).toContainText('No recurring meeting yet')
  await app.getByRole('button', { name: 'New series' }).click()
  const form = app.getByRole('dialog', { name: 'A new series' })
  await expect(form.getByLabel('Name')).toBeFocused()
  await form.getByLabel('Name').fill('Monday meeting')
  await expect(form.getByLabel('Where it lives')).toHaveValue(HIVE)
  await form.getByLabel('Weekday').selectOption('mon')
  await form.getByLabel('Time').fill('10:00')
  await form.getByLabel('How often').selectOption('1')
  await form.getByLabel('Room').fill('Room 2.14')
  await form.getByLabel(/^Programme/).fill('### Updates\n### Papers\n- One paper each week')
  await axe(app, 'the new series form')
  await form.getByRole('button', { name: 'Add the series' }).click()
  await expect(form).toBeHidden()
  await expect(app.locator('.ap-toast').last()).toContainText('Added the series “Monday meeting”: it waits for a push you confirm')
  await expect(app.locator('.ap-mseries__list li')).toContainText('every Monday at 10:00 · 60 min · Room 2.14 · Example Lab')
  // the coming Mondays, on their own
  await expect(app.locator('.ap-mrow[data-series="monday-meeting"]')).toHaveCount(9)
  await expect(row(app, '2026-11-30')).toContainText('Mon 30 Nov, 10:00')
  await expect(row(app, '2026-11-30')).toContainText('Monday meeting')
  await expect(row(app, '2026-11-30')).toContainText('Room 2.14')
  await expect(row(app, '2026-11-30')).toContainText('upcoming')
  await expect(row(app, '2026-12-07')).toContainText('Mon 7 Dec, 10:00')
  // and in the calendar
  await keys(app, 'v')
  await expect(app.locator('.ap-cal__head h2')).toHaveText('November 2026')
  const november = app.locator('.ap-cal__meeting', { hasText: 'Monday meeting' })
  await expect(november).toHaveCount(1)
  await november.click()
  await expect(app.locator('.ap-cal__chosen')).toContainText('Mon 30 Nov, 10:00')
  await expect(app.locator('.ap-cal__chosen').getByRole('button', { name: 'Open the meeting' })).toBeVisible()
  await keys(app, ']')
  await expect(app.locator('.ap-cal__head h2')).toHaveText('December 2026')
  await expect(app.locator('.ap-cal__grid td:not(.is-out) .ap-cal__meeting', { hasText: 'Monday meeting' })).toHaveCount(4)
})

test('one date is cancelled with a reason and struck through, restored, and given its own room', async ({ app, request }) => {
  await define(request)
  await open(app, '/meetings')
  await row(app, '2026-12-07').locator('.ap-mrow__link').click()
  const dialog = app.getByRole('dialog', { name: 'One date of the series' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('Mon 7 Dec, 10:00')
  await dialog.getByLabel('Why it is cancelled (optional)').fill('Lab retreat')
  await axe(app, 'the date dialog')
  await dialog.getByRole('button', { name: 'Cancel this date' }).click()
  await expect(dialog).toBeHidden()
  const cancelled = row(app, '2026-12-07')
  await expect(cancelled).toHaveClass(/is-cancelled/)
  await expect(cancelled).toContainText('cancelled')
  await expect(cancelled).toContainText('Lab retreat')
  const line = await cancelled.locator('.ap-mrow__title').evaluate(el => getComputedStyle(el).textDecorationLine)
  expect(line).toContain('line-through')
  await expect(row(app, '2026-12-14')).toHaveClass(/is-upcoming/)
  await axe(app, 'a cancelled date in the list')
  // restore it
  await cancelled.locator('.ap-mrow__link').click()
  await expect(dialog).toContainText('cancelled: Lab retreat')
  await dialog.getByRole('button', { name: 'Restore this date' }).click()
  await expect(dialog).toBeHidden()
  await expect(row(app, '2026-12-07')).toHaveClass(/is-upcoming/)
  await expect(row(app, '2026-12-07')).not.toContainText('Lab retreat')
  // another room for one date only
  await row(app, '2026-12-14').locator('.ap-mrow__link').click()
  await dialog.getByLabel('Room on this date').fill('Seminar room')
  await dialog.getByRole('button', { name: 'Save the room' }).click()
  await expect(dialog).toBeHidden()
  await expect(row(app, '2026-12-14')).toContainText('Seminar room')
  await expect(row(app, '2026-12-21')).toContainText('Room 301')
})

test('opening a date writes its meeting with the series programme; its room changes for that date', async ({ app, request }) => {
  await define(request)
  await open(app, '/meetings')
  await row(app, '2026-11-30').locator('.ap-mrow__link').click()
  const dialog = app.getByRole('dialog', { name: 'One date of the series' })
  await dialog.getByRole('button', { name: 'Open the meeting' }).click()
  await expect(app).toHaveURL(/\/meetings\/view\?level=hive(:|%3A)example-lab&file=2026-11-30-monday-meeting\.md/)
  await expect(app.locator('#ap-main h1')).toHaveText('Monday meeting')
  await expect(app.locator('.ap-pagehead__sub')).toContainText('Mon 30 Nov, 10:00 · 60 min · Example Lab · Room 301')
  const papers = app.getByRole('region', { name: 'Papers', exact: true })
  await expect(papers).toContainText('One paper each week')
  await axe(app, 'an opened date')
  await app.getByRole('button', { name: 'Room and time' }).click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Go to the meeting' })).toBeVisible()
  await dialog.getByLabel('Room on this date').fill('Room 9')
  await dialog.getByRole('button', { name: 'Save the room' }).click()
  await expect(dialog).toBeHidden()
  await expect(app.locator('.ap-pagehead__sub')).toContainText('Room 9')
  // back in the list, the date is its file now: one row, which opens the meeting
  await open(app, '/meetings')
  await expect(row(app, '2026-11-30')).toHaveCount(1)
  await expect(row(app, '2026-11-30').locator('a.ap-mrow__link')).toHaveAttribute('href', /2026-11-30-monday-meeting\.md/)
  await expect(row(app, '2026-11-30')).toContainText('Room 9')
})

test('the projector shows a line added during the meeting as soon as the meeting event arrives, without a reload', async ({ app, request }) => {
  await open(app, PROJECTOR)
  const projector = app.getByRole('region', { name: 'Projector' })
  await keys(app, 'j')
  await expect(projector.locator('.ap-projector__kind')).toHaveText('1. Project status · slide 1 of 8')
  await app.evaluate(() => { (window as unknown as { untouched: boolean }).untouched = true })
  // someone else's line arrives with a pull; the server's watcher then sends one `meeting` event
  const added = await request.post('/__mock/meeting-line', { data: { level: HIVE, file: LAB, section: 'tensions', text: 'Who books the room for January? — @alex' } })
  expect(added.status()).toBe(200)
  await expect(projector.locator('.ap-projector__kind')).toHaveText('1. Project status · slide 1 of 8')
  await request.post('/__mock/emit', { data: { type: 'meeting', level: HIVE, changed: [`meetings/${LAB}`], removed: [] } })
  await expect(projector.locator('.ap-projector__kind')).toHaveText('1. Project status · slide 1 of 9')
  // the agenda's own Tensions lines first, then this meeting's tensions of tensions.md
  await keys(app, 'j', 'j', 'j', 'j', 'j', 'j')
  await expect(projector.locator('.ap-projector__kind')).toHaveText('3. Tensions · tension · slide 7 of 9')
  await expect(projector.locator('.ap-projector__text')).toHaveText('Who books the room for January? — @alex')
  await keys(app, 'j')
  await expect(projector.locator('.ap-projector__text')).toHaveText('Average or mastoid reference for the ERP?')
  expect(await app.evaluate(() => (window as unknown as { untouched?: boolean }).untouched)).toBe(true)
})

for (const scheme of ['dark', 'light'] as const) {
  test(`axe: recurring series in ${scheme}`, async ({ app, request }) => {
    await define(request)
    await request.post('/api/meetings/occurrence', { data: { level: HIVE, series: 'monday-meeting', date: '2026-12-07', action: 'cancel', reason: 'Lab retreat' } })
    await app.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
    for (const path of ['/meetings', '/meetings?view=calendar']) {
      await open(app, path)
      await expect(app.locator('.ap-loading')).toHaveCount(0)
      await axe(app, `${scheme} ${path}`)
    }
    await keys(app, ']')
    await app.locator('.ap-cal__meeting.is-cancelled').click()
    await axe(app, `${scheme} a cancelled date in the calendar`)
    await keys(app, 'n')
    await expect(app.getByRole('dialog', { name: 'A new series' })).toBeVisible()
    await axe(app, `${scheme} the new series form`)
    await keys(app, 'Escape')
    await expect(app.getByRole('dialog', { name: 'A new series' })).toBeHidden()
    await app.locator('.ap-mseries__list').getByRole('button', { name: 'Edit Monday meeting' }).click()
    const edit = app.getByRole('dialog', { name: 'Edit the series' })
    await expect(edit).toBeVisible()
    await expect(edit.getByLabel('Name')).toHaveValue('Monday meeting')
    await axe(app, `${scheme} the edit form`)
  })
}

test('at phone width the series, a cancelled date and the date dialog never scroll sideways', async ({ app, request }) => {
  await define(request)
  await request.post('/api/meetings/occurrence', { data: { level: HIVE, series: 'monday-meeting', date: '2026-12-07', action: 'cancel', reason: 'The whole lab is at the winter school' } })
  await app.setViewportSize({ width: 390, height: 844 })
  await open(app, '/meetings')
  await expect(row(app, '2026-12-07')).toContainText('cancelled')
  expect(await app.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await row(app, '2026-11-30').locator('.ap-mrow__link').click()
  await expect(app.getByRole('dialog', { name: 'One date of the series' })).toBeVisible()
  expect(await app.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await keys(app, 'Escape')
  await keys(app, 'n')
  await expect(app.getByRole('dialog', { name: 'A new series' })).toBeVisible()
  expect(await app.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('the keyboard alone: a new series, a room for one date, the meeting opened', async ({ app }) => {
  await open(app, '/meetings')
  await keys(app, 'n')
  const form = app.getByRole('dialog', { name: 'A new series' })
  await expect(form.getByLabel('Name')).toBeFocused()
  await app.keyboard.type('Monday meeting')
  await keys(app, 'Enter')
  await expect(form).toBeHidden()
  await expect(app.locator('.ap-mrow[data-series="monday-meeting"]')).toHaveCount(9)
  // walk the list to Monday 30 November: the next meeting, the one not closed, then the coming dates
  await keys(app, 'j', 'j', 'j')
  const monday = row(app, '2026-11-30').locator('.ap-mrow__link')
  await expect(monday).toBeFocused()
  await keys(app, 'Enter')
  const dialog = app.getByRole('dialog', { name: 'One date of the series' })
  await expect(dialog.getByRole('button', { name: 'Open the meeting' })).toBeFocused()
  await keys(app, 'Tab')
  await expect(dialog.getByLabel('Room on this date')).toBeFocused()
  await app.keyboard.type('Room 9')
  await keys(app, 'Enter')
  await expect(dialog).toBeHidden()
  await expect(row(app, '2026-11-30')).toContainText('Room 9')
  await expect(monday).toBeFocused()
  await keys(app, 'Enter')
  await expect(dialog.getByRole('button', { name: 'Open the meeting' })).toBeFocused()
  await keys(app, 'Enter')
  await expect(app.locator('#ap-main h1')).toHaveText('Monday meeting')
  await expect(app.locator('.ap-pagehead__sub')).toContainText('Room 9')
})
