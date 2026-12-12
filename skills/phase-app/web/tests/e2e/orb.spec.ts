// neuroflow live's ring end to end: `m` opens the large ring and listens to Chrome's fake microphone; the mock reads
// the clip as "start the lab meeting"; live repeats it and waits for a yes, then asks the room's consent; after both,
// the lab meeting opens and records. Esc closes; the wake phrase is switched per machine; a shared screen has no ring.

import AxeBuilder from '@axe-core/playwright'
import { expect, keys, open, settled, test } from './fixtures'

test('a spoken command starts the lab meeting after a yes and the room\'s consent', async ({ app }) => {
  test.setTimeout(90_000) // spoken in real time: a command ends only when the speaker has stopped
  await app.context().grantPermissions(['microphone'])
  await open(app)
  const orb = app.getByRole('button', { name: /neuroflow live/ })
  await expect(orb).toBeVisible()
  await keys(app, 'm')
  const over = app.getByRole('dialog', { name: 'neuroflow live' })
  await expect(over).toBeVisible()
  await expect(over.locator('.ap-liveover__doing')).toContainText(/listening|reading|waiting/)
  // the reading, repeated for a yes (the fake microphone's next clip is read as a yes; a tap does the same)
  await expect(over.locator('.ap-liveover__said')).toContainText('start the lab meeting', { timeout: 20_000 })
  await expect(over.getByText(/Start the lab meeting now\?|Does everyone here agree/)).toBeVisible({ timeout: 20_000 })
  await settled(app)
  const result = await new AxeBuilder({ page: app }).include('.ap-liveover').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(result.violations.map(v => `${v.id}: ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(', ')}`)).toEqual([])
  for (let i = 0; i < 2; i++) {
    const yes = over.getByRole('button', { name: /^Yes/ })
    if (await yes.isVisible().catch(() => false)) await yes.click().catch(() => undefined)
  }
  await expect(app).toHaveURL(/2026-11-27-lab-meeting\.md/, { timeout: 30_000 })
  const voice = app.getByRole('region', { name: 'The meeting by voice' })
  await expect(voice.locator('.ap-voice__rec')).toContainText('REC', { timeout: 20_000 })
  await expect(app.locator('.ap-livestream')).toContainText('everyone here agreed')
  await voice.getByRole('button', { name: 'Stop recording' }).click()
})

test('Esc at once stops the ring before the microphone has even opened: nothing is heard or read', async ({ app }) => {
  await app.context().grantPermissions(['microphone'])
  await open(app)
  let read = 0
  app.on('request', request => { if (request.url().includes('/api/audio/command') && request.postData()?.includes('"wav"')) read += 1 })
  await app.getByRole('button', { name: /neuroflow live/ }).click()
  await keys(app, 'Escape')
  await expect(app.getByRole('dialog', { name: 'neuroflow live' })).toBeHidden()
  await expect(app.locator('.ap-orb')).not.toHaveClass(/is-busy/, { timeout: 3000 })
  await app.waitForTimeout(1500)
  expect(read, 'no clip was read after Esc').toBe(0)
})

test('Esc closes the ring; the wake phrase is kept per machine; a shared screen has none', async ({ app }) => {
  await app.context().grantPermissions(['microphone'])
  await open(app)
  await app.getByRole('button', { name: /neuroflow live/ }).click()
  const over = app.getByRole('dialog', { name: 'neuroflow live' })
  await expect(over).toBeVisible()
  const wake = over.getByLabel(/Listen for “neuroflow”/)
  await expect(wake).not.toBeChecked()
  await wake.check()
  expect(await app.evaluate(() => localStorage.getItem('nf.live.wake'))).toBe('on')
  await keys(app, 'Escape')
  await expect(over).toBeHidden()
  await expect(app.locator('.ap-orb')).toHaveClass(/is-wake/)
  await open(app, '/?screen=1')
  await expect(app.locator('.ap-orb')).toHaveCount(0)
})
