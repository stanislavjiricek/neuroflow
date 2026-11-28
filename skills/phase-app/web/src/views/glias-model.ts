// The glias' pure pieces (tested): a heartbeat as a glyph and words (never colour alone), what a glia does now, its
// inbox and what needs the person, how a glia row of the command centre names its glia, and the body a send carries.

import type { CentreItem } from '../api/ai'
import type { Glia, GliaSendBody } from '../api/glias'
import type { GlyphName } from '../design/Glyph'
import type { AskObject } from './ai/ask-object'

/** "just now", "4 min ago", "2 h ago", "3 days ago". */
export function ago(at: string, now: Date = new Date()): string {
  const t = Date.parse(at)
  if (Number.isNaN(t)) return at
  const s = Math.max(0, Math.round((now.getTime() - t) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  const d = Math.floor(s / 86400)
  return `${d} ${d === 1 ? 'day' : 'days'} ago`
}

/** The heartbeat: "alive", "last seen 2 h ago", "no heartbeat yet", "not fetched yet". */
export function beatWords(g: Pick<Glia, 'alive' | 'last_seen' | 'cloned'>, now: Date = new Date()): { glyph: GlyphName; word: string; alive: boolean } {
  if (g.alive) return { glyph: 'current', word: 'alive', alive: true }
  if (g.last_seen) return { glyph: 'warn', word: `last seen ${ago(g.last_seen, now)}`, alive: false }
  if (!g.cloned) return { glyph: 'not-started', word: 'not fetched yet', alive: false }
  return { glyph: 'warn', word: 'no heartbeat yet', alive: false }
}

/** What it does now: "Working on “Check the montage”", "Idle", "Paused", or what it did when last seen. */
export function nowWords(g: Pick<Glia, 'alive' | 'state' | 'task'>): string {
  if (!g.state) return 'Not running yet: deploy it with /neuroflow:glia --deploy'
  const doing = g.state === 'working' && g.task ? `working on “${g.task.title}”`
    : { idle: 'idle', working: 'working', paused: 'paused', stopped: 'stopped', error: 'stopped by an error' }[g.state]
  const text = g.alive ? doing : `was ${doing} when last seen`
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** "2 tasks in its inbox", "inbox empty". */
export function inboxWords(n: number): string {
  return n ? `${n} ${n === 1 ? 'task' : 'tasks'} in its inbox` : 'inbox empty'
}

/** "3 results need you", "nothing needs you". */
export function needsWords(n: number): string {
  return n ? `${n} ${n === 1 ? 'result needs' : 'results need'} you` : 'nothing needs you'
}

/** The badge of a glia row in the command centre: "glia glia-nightly on lab-server". */
export function gliaBadge(item: Pick<CentreItem, 'glia' | 'glia_machine'>): string {
  return `glia ${item.glia ?? ''}${item.glia_machine ? ` on ${item.glia_machine}` : ''}`
}

/** Where a result's work sits: "The branch glia/{id} is in Oddball EEG on lab-server." */
export function branchWords(item: Pick<CentreItem, 'branch' | 'project_name' | 'project' | 'glia_machine' | 'slug'>): string {
  const branch = item.branch ?? `glia/${item.slug}`
  const project = item.project_name ?? item.project
  const where = project ? ` in ${project}` : ''
  return `The branch ${branch} is${where || ' in the project'} on ${item.glia_machine ?? 'the glia’s machine'}: review and merge it there.`
}

/** A task for a glia from the app's words and, when there is one, the object it is about (a project task, a page, a
 *  figure): its title is the instruction (or the object's title), the object goes along. Null without a title. */
export function sendBody(title: string, body: string, object?: AskObject, project?: string | null): GliaSendBody | null {
  const t = title.replace(/\s+/g, ' ').trim()
  if (!t) return null
  const out: GliaSendBody = { title: t.slice(0, 200) }
  if (body.trim()) out.body = body.trim()
  const card = project ?? object?.project
  if (card) out.project = card
  if (object) out.object = { kind: object.kind, id: object.id.slice(0, 200), title: object.title.slice(0, 200), ...(object.level ? { level: object.level } : {}), ...(object.project ? { project: object.project } : {}) }
  return out
}

/** Where a sent task is: "in glia-nightly's inbox", or why it waits here. */
export function sentWords(name: string, result: { pushed: boolean; why?: string }): string {
  return result.pushed ? `sent to glia ${name}: it is in its inbox` : `saved for glia ${name}, it leaves later: ${result.why ?? 'the repository could not be reached'}`
}
