// The team parts the core views mount: drawn once the team chunk is there (views/lazy.tsx).

import { idleChunk, lazy } from '../lazy'

const TEAM_SETTINGS = idleChunk(() => import('./NotificationSettings'))

export const NotificationSettings = lazy<Record<string, never>>(TEAM_SETTINGS, 'NotificationSettings')
