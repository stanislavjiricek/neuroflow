// The Team area's read model: one query per route of app_area_team.py, and the data each route prefetches.

import type { Context } from '../../api/types'
import { api } from '../../store/data'
import { query, type Query } from '../../store/query'
import type { Feed, Invite, Lounge, Pulse, Review, Room, SavedView, TeamHealth } from './types'

const enc = encodeURIComponent

export const teamApi = {
  lounge: (level: string): Query<Lounge> => query(`/api/lounge?level=${enc(level)}`),
  room: (level: string, room: string): Query<Room> => query(`/api/lounge/${enc(room)}?level=${enc(level)}`),
  feed: (): Query<Feed> => query('/api/team/feed'),
  pulse: (): Query<Pulse> => query('/api/team/pulse'),
  review: (): Query<Review> => query('/api/team/review'),
  health: (level: string): Query<TeamHealth> => query(`/api/team/health?level=${enc(level)}`),
  views: (): Query<{ views: SavedView[] }> => query('/api/views'),
  invite: (level: string): Query<Invite> => query(`/api/team/invite?level=${enc(level)}`),
}

/** The context's hives as levels (`hive:{key}`), in the context's order. */
export function hiveLevels(ctx: Context | undefined): string[] {
  return (ctx?.hives ?? []).map(h => (h.key.startsWith('hive:') ? h.key : `hive:${h.key}`))
}

/** The hive a view shows: the URL's `?hive=`, else the context's first. */
export function pickHive(ctx: Context | undefined, wanted: string | null): string | null {
  const levels = hiveLevels(ctx)
  if (wanted && levels.includes(wanted)) return wanted
  return levels[0] ?? null
}

/** The room a lounge URL names (`?room=`), checked as the server checks it. */
export function pickRoom(wanted: string | null): string {
  return wanted && /^[a-z0-9][a-z0-9-]{0,39}$/.test(wanted) ? wanted : 'general'
}

/** What a Team route reads, for prefetching on hover and focus (the hive comes from the cached context). */
export function teamRouteData(name: 'lounge' | 'team', q: URLSearchParams): string[] {
  const ctx = api.context().data.value
  const hive = pickHive(ctx, q.get('hive'))
  if (name === 'lounge') return hive ? [teamApi.lounge(hive).url, teamApi.room(hive, pickRoom(q.get('room'))).url] : []
  return [teamApi.pulse().url, teamApi.review().url, teamApi.feed().url, teamApi.views().url, ...(hive ? [teamApi.health(hive).url] : [])]
}
