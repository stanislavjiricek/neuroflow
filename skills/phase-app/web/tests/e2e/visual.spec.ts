// Visual baselines: every view, light and dark, 390 and 1440 wide, kept in tests/__screenshots__/.
// The day is pinned and the web fonts are blocked, so the system fallbacks render the same on every
// run of one operating system.

import { expect, open, test } from './fixtures'

const VIEWS: [string, string][] = [
  ['home', '/'], ['project', '/project'], ['board', '/board'], ['board-flowie', '/board?level=flowie'],
  ['inbox', '/inbox'], ['news', '/news'], ['health', '/health'], ['settings', '/settings'], ['later', '/lab'],
  ['meetings', '/meetings'], ['meetings-calendar', '/meetings?view=calendar'],
  ['meeting', '/meetings/view?level=hive:example-lab&file=2026-11-27-lab-meeting.md'],
  ['projector', '/meetings/projector?level=hive:example-lab&file=2026-11-27-lab-meeting.md'],
]

for (const scheme of ['dark', 'light'] as const) {
  for (const width of [1440, 390]) {
    test(`views in ${scheme} at ${width}`, async ({ app }) => {
      await app.setViewportSize({ width, height: width > 500 ? 960 : 844 })
      await app.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      for (const [name, path] of VIEWS) {
        await open(app, path)
        await expect(app.locator('.ap-nav .ap-count')).toHaveText('4')
        await expect(app.locator('.ap-loading')).toHaveCount(0)
        await expect(app).toHaveScreenshot(`${name}-${scheme}-${width}.png`, { fullPage: true })
      }
    })
  }
}
