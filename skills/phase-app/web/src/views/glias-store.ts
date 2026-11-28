// The glias' writes and the send dialog's state: a task into a glia's inbox (POST /api/glias/{name}/send) and a reply
// to its question or blocked task (POST /api/glias/{name}/reply). Each is one file in the glia's own repository,
// committed and pushed by the server; the toast says whether it left or waits on this machine.

import { signal } from '@preact/signals'
import { describeError, postJson } from '../api/client'
import { AI } from '../api/ai'
import { GLIAS, type GliaSendBody, type GliaSent } from '../api/glias'
import { invalidate } from '../store/query'
import { toast } from '../store/toasts'
import type { AskObject } from './ai/ask-object'
import { sentWords } from './glias-model'

export interface GliaSendState {
  /** the glia to send to; null lets the person pick one */
  name: string | null
  title?: string
  body?: string
  project?: string | null
  object?: AskObject
}

/** The "Send a task" dialog. */
export const gliaSendOpen = signal<GliaSendState | null>(null)

function changed(): void {
  invalidate(GLIAS)
  invalidate(AI.centre)
}

export async function sendToGlia(name: string, body: GliaSendBody): Promise<GliaSent | null> {
  try {
    const result = await postJson<GliaSent>(`/api/glias/${encodeURIComponent(name)}/send`, body)
    changed()
    toast(`“${body.title}”: ${sentWords(name, result)}`, result.pushed ? {} : { kind: 'error' })
    return result
  } catch (error) {
    toast(`Could not send it to glia ${name}: ${describeError(error)}`, { kind: 'error' })
    return null
  }
}

export async function replyToGlia(name: string, id: string, text: string): Promise<GliaSent | null> {
  try {
    const result = await postJson<GliaSent>(`/api/glias/${encodeURIComponent(name)}/reply`, { id, text })
    changed()
    toast(`Reply ${result.pushed ? 'sent' : 'saved'}: ${sentWords(name, result)}`, result.pushed ? {} : { kind: 'error' })
    return result
  } catch (error) {
    toast(`Could not reply to glia ${name}: ${describeError(error)}`, { kind: 'error' })
    return null
  }
}
