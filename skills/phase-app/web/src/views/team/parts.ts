// The team parts the core views mount: drawn once the team chunk is there (views/lazy.tsx).

import { idleChunk, lazy } from '../lazy'

const TEAM_SETTINGS = idleChunk(() => import('./NotificationSettings'))
const TEAM_RECENT = idleChunk(() => import('./Notifications'))

export const NotificationSettings = lazy<Record<string, never>>(TEAM_SETTINGS, 'NotificationSettings')
/** The Notifications page's "In this window" section: what this window noticed while it was open. */
export const RecentNotifications = lazy<Record<string, never>>(TEAM_RECENT, 'RecentNotifications')
