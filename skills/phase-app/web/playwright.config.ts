// End-to-end tests: Chromium only, headless, against `vite preview` of the committed build with the
// mock API (src/mock/). One worker, because the mock keeps one state that every test resets.
// Visual baselines live in tests/__screenshots__/, one set per operating system (fonts render
// differently on each); a missing baseline is written on the first run and reported.

import { defineConfig, devices } from '@playwright/test'

const PORT = Number(process.env['NF_E2E_PORT'] ?? 4173) // another port lets parallel checkouts test side by side
const CI = !!process.env['CI']

export default defineConfig({
  testDir: 'tests/e2e',
  snapshotPathTemplate: '{testDir}/../__screenshots__/{arg}-{platform}{ext}',
  fullyParallel: false,
  workers: 1,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  reporter: CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  timeout: 30_000,
  expect: {
    toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: 'disabled', caret: 'hide' },
  },
  updateSnapshots: 'missing',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 960 },
    deviceScaleFactor: 1,
    locale: 'en-GB',
    timezoneId: 'UTC',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: {
    command: `npx vite preview --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}/api/context`,
    reuseExistingServer: !CI,
    env: { NF_MOCK_TODAY: '2026-11-27' },
    timeout: 60_000,
  },
})
