// Light and dark. By default the app follows the system, exactly as /nf.css does. The toggle forces
// one scheme: it reads both token sets out of the loaded /nf.css (the :root block for dark and the
// :root inside prefers-color-scheme: light) and pins them under :root[data-theme=…]. No colour value
// is kept in the app's sources.

import type { ThemePref } from '../api/types'

export interface TokenSets {
  dark: Record<string, string>
  light: Record<string, string>
}

/** The --nf-* tokens of nf.css, as brand_assets.read_tokens reads them. */
export function parseTokens(css: string): TokenSets {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const found: TokenSets = { dark: {}, light: {} }
  const stack: string[] = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '{') {
      const head = text.slice(start, i).split(';').pop() ?? ''
      stack.push(head.split(/\s+/).filter(Boolean).join(' '))
      start = i + 1
    } else if (ch === '}') {
      if (stack.length && stack[stack.length - 1] === ':root') {
        const outer = stack.slice(0, -1).map(s => s.replace(/\s/g, ''))
        const scheme = outer.length === 0 ? 'dark' : outer.length === 1 && outer[0] === '@media(prefers-color-scheme:light)' ? 'light' : ''
        if (scheme) {
          for (const m of text.slice(start, i).matchAll(/(--nf-[a-z0-9-]+)\s*:\s*([^;{}]+)/g)) {
            found[scheme][m[1]!] = m[2]!.trim()
          }
        }
      }
      stack.pop()
      start = i + 1
    }
  }
  found.light = { ...found.dark, ...found.light }
  return found
}

export function themeRules(tokens: TokenSets): string {
  const block = (scheme: 'dark' | 'light') => {
    const decls = Object.entries(tokens[scheme]).map(([k, v]) => `${k}:${v}`).join(';')
    return `:root[data-theme="${scheme}"]{${decls};color-scheme:${scheme}}`
  }
  return `${block('dark')}\n${block('light')}`
}

/** The text of the loaded /nf.css, read through the CSSOM (same origin), or null. */
function loadedTokenSheet(doc: Document): string | null {
  for (const sheet of Array.from(doc.styleSheets)) {
    if (!sheet.href || !new URL(sheet.href).pathname.endsWith('/nf.css')) continue
    try {
      return Array.from(sheet.cssRules).map(rule => rule.cssText).join('\n')
    } catch {
      return null
    }
  }
  return null
}

let installed = false

export function applyTheme(pref: ThemePref, doc: Document = document): void {
  const root = doc.documentElement
  if (pref === 'system') {
    root.removeAttribute('data-theme')
  } else {
    if (!installed) {
      const css = loadedTokenSheet(doc)
      if (css) {
        const style = doc.createElement('style')
        style.id = 'ap-theme'
        style.textContent = themeRules(parseTokens(css))
        doc.head.appendChild(style)
        installed = true
      }
    }
    root.setAttribute('data-theme', pref)
  }
  const meta = doc.querySelector('meta[name="theme-color"]')
  const bg = getComputedStyle(root).getPropertyValue('--nf-bg').trim()
  if (meta && bg) meta.setAttribute('content', bg)
}

/** The scheme on screen now: the forced one, or the system's. */
export function effectiveScheme(pref: ThemePref, win: Window = window): 'dark' | 'light' {
  if (pref !== 'system') return pref
  return win.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}
