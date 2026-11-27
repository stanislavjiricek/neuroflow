// The terminal's glyph legend as small SVGs (neuroflow-develop → Visual style), so a mark means the
// same thing in the app as in /phase, /dashboard and the mod: ◌ the mark, ◉ current, ● visited,
// → recommended next, ○ not started, · no state or far away, ⚠ overdue or due within three days,
// ▸ due within two weeks; on boards ◆ a card of this project and ⬡ a team task (pointer).
// Every glyph goes with a word; alone it is decoration and stays hidden from screen readers.

export type GlyphName =
  | 'mark' | 'current' | 'visited' | 'next' | 'not-started' | 'none'
  | 'warn' | 'soon' | 'card' | 'team'

/** The terminal character each glyph draws, for tests and plain-text copies. */
export const GLYPH_CHAR: Record<GlyphName, string> = {
  mark: '◌', current: '◉', visited: '●', next: '→', 'not-started': '○', none: '·',
  warn: '⚠', soon: '▸', card: '◆', team: '⬡',
}

function shape(name: GlyphName) {
  switch (name) {
    case 'mark':
      return <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.2 1.9" />
    case 'current':
      return <><circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.4" /><circle cx="8" cy="8" r="3" fill="currentColor" /></>
    case 'visited':
      return <circle cx="8" cy="8" r="4.6" fill="currentColor" />
    case 'next':
      return <path d="M3 8h9M8.6 4.4 12.2 8l-3.6 3.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
    case 'not-started':
      return <circle cx="8" cy="8" r="4.6" fill="none" stroke="currentColor" stroke-width="1.3" />
    case 'none':
      return <circle cx="8" cy="8" r="1.5" fill="currentColor" />
    case 'warn':
      return <><path d="M8 2.6 14 13H2Z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" /><path d="M8 6.6v3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" /><circle cx="8" cy="11.3" r=".8" fill="currentColor" /></>
    case 'soon':
      return <path d="M6 4.5 10.5 8 6 11.5Z" fill="currentColor" />
    case 'card':
      return <path d="M8 3 13 8 8 13 3 8Z" fill="currentColor" />
    case 'team':
      return <path d="M8 2.4 12.9 5.2v5.6L8 13.6 3.1 10.8V5.2Z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
  }
}

export function Glyph({ name, label, class: cls }: { name: GlyphName; label?: string; class?: string }) {
  return (
    <svg
      class={`ap-glyph${cls ? ` ${cls}` : ''}`}
      viewBox="0 0 16 16"
      width="1em"
      height="1em"
      data-glyph={GLYPH_CHAR[name]}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : 'true'}
      focusable="false"
    >
      {shape(name)}
    </svg>
  )
}
