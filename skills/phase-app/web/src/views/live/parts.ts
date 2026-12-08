// neuroflow live's ring as the core imports it: it draws nothing until its chunk is there (views/lazy.tsx).

import { idleChunk, lazy } from '../lazy'

export const LiveOrb = lazy<Record<string, never>>(idleChunk(() => import('./orb-chunk')), 'LiveOrb')
