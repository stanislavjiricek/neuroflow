// The app's read model: one typed query per contract endpoint, with the reader each one needs.

import {
  boardOf, commandsOf, contextOf, homeOf, inboxOf, newsOf, projectOf, reasoningOf, settingsOf, syncOf,
} from '../api/normalize'
import type {
  Board, CommandInfo, Context, GliaStatus, Home, InboxItem, News, Project, Reasoning, RepoSync, Settings, Card,
} from '../api/types'
import { query, registerParser, type Query } from './query'

registerParser('/api/context', contextOf)
registerParser('/api/home', homeOf)
registerParser('/api/project', raw => projectOf(raw))
registerParser('/api/reasoning', reasoningOf)
registerParser('/api/news', newsOf)
registerParser('/api/settings', settingsOf)
registerParser('/api/board', boardOf)
registerParser('/api/sync', syncOf)
registerParser('/api/commands', commandsOf)
registerParser('/api/inbox', inboxOf)

const enc = encodeURIComponent

/** beyond the server: a task's notes and history (GET /api/task); the drawer does without it */
export interface TaskDetail {
  card: Card
  notes?: string
  history?: { sha: string; at: string; subject: string; author?: string }[]
}

export const api = {
  context: (): Query<Context> => query('/api/context'),
  home: (): Query<Home> => query('/api/home'),
  project: (): Query<Project> => query('/api/project'),
  reasoning: (phase: string): Query<Reasoning> => query(`/api/reasoning?phase=${enc(phase)}`),
  board: (level: string): Query<Board> => query(`/api/board?level=${enc(level)}`),
  task: (level: string, slug: string): Query<TaskDetail> => query(`/api/task?level=${enc(level)}&slug=${enc(slug)}`),
  sync: (): Query<RepoSync[]> => query('/api/sync'),
  news: (): Query<News> => query('/api/news'),
  settings: (): Query<Settings> => query('/api/settings'),
  commands: (): Query<CommandInfo[]> => query('/api/commands'),
  inbox: (): Query<InboxItem[]> => query('/api/inbox'),
  glia: (): Query<GliaStatus> => query('/api/glia'),
}

export function boardUrl(level: string): string {
  return api.board(level).url
}

/** The board levels the person can open, in tab order: project, flowie, each hive, the card's other repos. */
export function boardLevels(ctx: Context | undefined, project: Project | undefined): string[] {
  const levels: string[] = []
  if (ctx?.project) levels.push('project')
  if (ctx?.flowie && !ctx.screen) levels.push('flowie')
  for (const hive of ctx?.hives ?? []) levels.push(`hive:${hive.key}`)
  for (const repo of project?.repos ?? []) levels.push(`repo:${repo.key}`)
  return levels
}
