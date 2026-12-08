// neuroflow live end to end: record from Chrome's fake microphone (a beep a second), watch the ring listen, the
// meter move and the transcript arrive line by line from the mock's transcriber, then stop; a lecture waits for the
// speaker's permission; axe on the live view.

import AxeBuilder from '@axe-core/playwright'
import { expect, keys, open, settled, test } from './fixtures'

test('record the microphone: the ring listens, the lines arrive, stop keeps them on this machine', async ({ app }) => {
  await app.context().grantPermissions(['microphone'])
  await open(app, '/live')
  await expect(app.locator('#ap-main h1')).toHaveText('Live')
  await expect(app.locator('.ap-live__stage .ap-livering')).toHaveClass(/is-idle/)
  await expect(app.locator('.ap-live__doing')).toHaveText('ready')
  await keys(app, 'r')
  await expect(app.locator('.ap-live__stage .ap-livering')).toHaveClass(/is-listening/)
  await expect(app.locator('.ap-livemeter[data-source="mic"] [role="meter"]')).toBeVisible()
  await expect(app.locator('.ap-livetext__line').first()).toBeVisible({ timeout: 15_000 })
  await expect(app.locator('.ap-livetext__line').first()).toContainText('oddball paradigm')
  await expect(app.locator('.ap-live__latency')).toContainText('after a pause')
  await keys(app, 's')
  await expect(app.locator('.ap-live__done')).toContainText('/neuroflow:notes --record')
  await expect(app.locator('.ap-live__doing')).toHaveText('done · saved on this machine', { timeout: 5_000 })
  await expect(app.locator('.ap-live__stage .ap-livering')).toHaveClass(/is-done/)
  await keys(app, 'n')
  await expect(app.locator('.ap-live__form')).toBeVisible()
})

test('a lecture starts only with the speaker\'s permission', async ({ app }) => {
  await open(app, '/live')
  await app.getByLabel('A lecture or a talk').check()
  const start = app.getByRole('button', { name: /Start recording/ })
  await expect(start).toBeDisabled()
  await app.getByLabel(/permission to record/).check()
  await expect(start).toBeEnabled()
  await settled(app)
  const result = await new AxeBuilder({ page: app }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(result.violations.map(v => `${v.id}: ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(', ')}`)).toEqual([])
})
