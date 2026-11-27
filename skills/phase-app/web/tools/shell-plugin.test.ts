import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { manifest, serviceWorker, token } from './shell-plugin'

const css = readFileSync(resolve(__dirname, '../../../../docs/stylesheets/nf.css'), 'utf8')

describe('app shell files', () => {
  it('takes the manifest colours from nf.css', () => {
    const m = JSON.parse(manifest(css)) as { background_color: string; icons: { src: string }[] }
    expect(m.background_color).toBe(token(css, 'bg'))
    expect(m.icons[0]!.src).toBe('/brand/icon-512.png')
  })

  it('caches the static shell only, never data', () => {
    const sw = serviceWorker('abc', ['assets/index-x.js', 'assets/index-y.css'])
    expect(sw).toContain("const CACHE = 'nf-shell-abc'")
    expect(sw).toContain('"/assets/index-x.js"')
    expect(sw).toContain("url.pathname.startsWith('/api/')")
    expect(sw).not.toMatch(/SHELL = \[[^\]]*\/api\//)
    expect(serviceWorker('abc', ['a'])).toBe(serviceWorker('abc', ['a']))
  })
})
