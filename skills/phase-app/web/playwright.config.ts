// End-to-end tests: Chromium only, headless, against `vite preview` of the committed build with the
// mock API (src/mock/). One worker, because the mock keeps one state that every test resets.
// Visual baselines live in tests/__screenshots__/, one set per operating system (fonts render
// differently on each); a missing baseline is written on the first run and reported.

import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig, devices } from '@playwright/test'

/** neuroflow live's fake microphone: 1.6 s of a voice-like sound (a gliding harmonic tone), 0.6 s of silence, looped
 *  by Chrome. Written once per run (the same bytes every time); Chrome's own fake device only beeps, too softly. */
function fakeVoice(): string {
  const rate = 48000
  const on = 1.6 * rate
  const total = 2.2 * rate
  const pcm = Buffer.alloc(total * 2)
  for (let i = 0; i < on; i++) {
    const t = i / rate
    const f0 = 140 + 40 * Math.sin(2 * Math.PI * 1.3 * t)
    const env = Math.min(1, i / 800, (on - i) / 800) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t))
    let x = 0
    for (let h = 1; h <= 6; h++) x += Math.sin(2 * Math.PI * f0 * h * t) / h
    pcm.writeInt16LE(Math.round(0.25 * env * x * 32767 / 2.45), i * 2)
  }
  const head = Buffer.alloc(44)
  head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVE', 8); head.write('fmt ', 12)
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36)
  head.writeUInt32LE(pcm.length, 40)
  const dir = join(tmpdir(), 'nf-app-e2e')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'fake-voice.wav')
  writeFileSync(file, Buffer.concat([head, pcm]))
  return file
}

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
    // neuroflow live (tests/e2e/live.spec.ts): Chrome's fake microphone, granted without a prompt
    launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${fakeVoice()}`] },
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
