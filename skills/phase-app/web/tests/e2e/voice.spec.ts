// A team meeting by voice end to end (plan-live-audio phase 2): after everyone's yes, record from Chrome's fake
// microphone; the three columns fill (the transcript, what is happening, the proposals); a `y` writes the first
// proposal as the same live line a typed one is; the people heard join the meeting's participants; stop ends REC.

import AxeBuilder from '@axe-core/playwright'
import { expect, keys, open, settled, test } from './fixtures'

const LAB = '/meetings/view?level=hive:example-lab&file=2026-11-27-lab-meeting.md'

test('record a meeting: the transcript, the digest and proposals arrive; a yes writes the line; stop ends REC', async ({ app }) => {
  await app.context().grantPermissions(['microphone'])
  await open(app, LAB)
  const voice = app.getByRole('region', { name: 'The meeting by voice' })
  await expect(voice).toContainText('Not recorded')
  const record = voice.getByRole('button', { name: 'Record this meeting' })
  await expect(record).toBeDisabled()
  await voice.getByLabel(/Everyone here was asked/).check()
  await record.click()
  await expect(voice.locator('.ap-voice__rec')).toContainText('REC')
  await expect(voice).toHaveClass(/is-recording/)
  // the three columns
  await expect(voice.locator('.ap-voice__line').first()).toBeVisible({ timeout: 20_000 })
  await expect(voice.getByText('the preprocessing is done for all 30 subjects')).toBeVisible({ timeout: 20_000 })
  const card = voice.locator('.ap-vprop.is-task').first()
  await expect(card.locator('.ap-vprop__text')).toHaveValue('Rerun the ICA for subject 7', { timeout: 30_000 })
  // people heard: by a voice profile, a guest who introduced themselves
  await expect(voice.locator('.ap-voice__heard')).toContainText('@alex')
  await expect(voice.locator('.ap-voice__heard')).toContainText('Dana Guest', { timeout: 30_000 })
  await settled(app)
  const result = await new AxeBuilder({ page: app }).include('.ap-voice').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(result.violations.map(v => `${v.id}: ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(', ')}`)).toEqual([])
  // yes to the proposal at the top (the newest: they stay until answered): written as a live line, listed as done
  const words = await voice.locator('.ap-vprop.is-first .ap-vprop__text').inputValue()
  await app.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await keys(app, 'y')
  await expect(voice.locator('.ap-voice__done')).toContainText(words, { timeout: 10_000 })
  await expect(app.locator('.ap-livestream')).toContainText(words.slice(0, 20))
  // the line's speaker by name: Ana introduced herself; the other voice is asked about once it spoke three times
  await expect(voice.locator('.ap-voice__who').last()).toHaveText('Ana Example') // the oldest line is at the bottom
  const [newest, oldest] = await Promise.all([voice.locator('.ap-voice__at').first().textContent(), voice.locator('.ap-voice__at').last().textContent()])
  expect((newest ?? '') >= (oldest ?? ''), 'the transcript has its newest line on top').toBe(true)
  const ask = voice.locator('.ap-vask')
  await expect(ask).toContainText('Who is Voice 2?', { timeout: 30_000 })
  await ask.getByRole('button', { name: 'Name them' }).click()
  await ask.getByLabel('Another name').fill('Dana Guest')
  await ask.getByRole('button', { name: 'Name', exact: true }).click()
  await expect(voice.locator('.ap-voice__who', { hasText: 'Dana Guest' }).first()).toBeVisible({ timeout: 10_000 })
  await expect(ask).toHaveCount(0)
  // a request said to neuroflow before its content waits for its words: no yes without them
  const draft = voice.locator('.ap-vprop', { has: app.locator('input[placeholder^="What should it say?"]') })
  await expect(draft).toContainText('asked for', { timeout: 30_000 })
  await expect(draft.getByRole('button', { name: /Write it/ })).toBeDisabled()
  await draft.locator('.ap-vprop__text').fill('Send Ben the pilot data')
  await expect(draft.getByRole('button', { name: /Write it/ })).toBeEnabled()
  // answers aloud switch off here, for this machine
  await voice.getByRole('button', { name: 'Answers aloud' }).click()
  await expect(voice.getByRole('button', { name: 'Answers on screen' })).toBeVisible()
  await voice.getByRole('button', { name: 'Answers on screen' }).click()
  // the end: the whole meeting read once more, what it found waits as any proposal does
  await voice.getByRole('button', { name: 'Stop recording' }).click()
  await expect(voice.locator('.ap-voice__rec')).toHaveCount(0, { timeout: 10_000 })
  await expect(voice.locator('.ap-vprop.is-final')).toContainText('after the meeting', { timeout: 15_000 })
  await expect(voice.locator('.ap-voice__finaldone')).toContainText('1 more found')
})
