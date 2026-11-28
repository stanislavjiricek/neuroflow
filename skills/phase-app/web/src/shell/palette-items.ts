// The palette's items and their ranking (pure, tested): navigation, app actions and every neuroflow
// command from /api/commands. A command runs through the bridge: the request goes to the live Claude
// Code session, where the mod offers it and the person starts it.

import type { CommandInfo } from '../api/types'

export interface PaletteItem {
  id: string
  group: 'Go to' | 'Actions' | 'Run in Claude Code'
  title: string
  detail?: string
  keys?: string
  run: () => void
}

function words(text: string): string {
  return text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
}

/** Lower is better; null when the item does not match every term. */
export function score(item: Pick<PaletteItem, 'title' | 'detail'>, q: string): number | null {
  const terms = words(q).split(/\s+/).filter(Boolean)
  if (!terms.length) return 0
  const title = words(item.title)
  const detail = words(item.detail ?? '')
  let total = 0
  for (const term of terms) {
    const bare = term.replace(/^\//, '')
    const inTitle = title.indexOf(bare)
    if (inTitle === 0 || title.includes(`:${bare}`) || title.includes(` ${bare}`) || title.includes(`/${bare}`)) total += 0
    else if (inTitle > 0) total += 1
    else if (detail.includes(bare)) total += 3
    else return null
  }
  return total
}

export function rank(items: PaletteItem[], q: string, limit = 200): PaletteItem[] {
  return items
    .map((item, order) => ({ item, order, s: score(item, q) }))
    .filter((x): x is { item: PaletteItem; order: number; s: number } => x.s !== null)
    .sort((a, b) => a.s - b.s || a.order - b.order)
    .slice(0, limit)
    .map(x => x.item)
}

export function commandItems(commands: CommandInfo[], send: (command: string) => void): PaletteItem[] {
  return commands.map(c => ({
    id: `cmd:${c.name}`,
    group: 'Run in Claude Code',
    title: `/neuroflow:${c.name}`,
    detail: c.description,
    run: () => send(`/neuroflow:${c.name}`),
  }))
}
