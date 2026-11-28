// The AI parts as the core views import them: each draws nothing until the AI chunk is there (views/lazy.tsx).

import type { ComponentProps } from 'preact'
import { idleChunk, lazy } from '../lazy'
import type * as Core from './core'

const AI_CORE = idleChunk(() => import('./core'))

export const AiLayer = lazy<Record<string, never>>(AI_CORE, 'AiLayer')
export const AgentChip = lazy<ComponentProps<typeof Core.AgentChip>>(AI_CORE, 'AgentChip')
export const AgentPanel = lazy<ComponentProps<typeof Core.AgentPanel>>(AI_CORE, 'AgentPanel')
export const FixThis = lazy<ComponentProps<typeof Core.FixThis>>(AI_CORE, 'FixThis')
export const TriageBar = lazy<ComponentProps<typeof Core.TriageBar>>(AI_CORE, 'TriageBar')
