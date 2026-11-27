// The one door to the server: same-origin JSON over fetch, with the session cookie the server set at
// /auth. Writes are POSTs; the browser adds Origin, which the server checks. On a shared screen
// (?screen=1) every request says so, and the server leaves flowie-private data out.

import type { ApiError } from './types'

export class HttpError extends Error {
  readonly status: number
  readonly finding: string | undefined

  constructor(status: number, body: Partial<ApiError> | null) {
    super(body?.error ?? `the server answered ${status}`)
    this.status = status
    this.finding = body?.finding
  }
}

export function isScreen(loc: Location = location): boolean {
  return new URLSearchParams(loc.search).get('screen') === '1'
}

/**
 * The window's context id: the server opens the app at /?ctx={id} (after /auth), one per folder
 * /app was opened in. Every API call names it (the X-NF-Context header; a query on the event
 * stream, which cannot carry headers). App links keep it in the URL, so a reload keeps the context.
 */
export function contextId(loc: Location = location): string | null {
  const id = new URLSearchParams(loc.search).get('ctx')
  return id && /^[\w.-]{1,80}$/.test(id) ? id : null
}

/** The API path with ?screen=1 added on a shared screen, and ?ctx= when asked (the event stream). */
export function apiUrl(path: string, screen = isScreen(), withContext = false): string {
  const params: string[] = []
  if (screen) params.push('screen=1')
  const ctx = withContext ? contextId() : null
  if (ctx) params.push(`ctx=${encodeURIComponent(ctx)}`)
  if (!params.length) return path
  return `${path}${path.includes('?') ? '&' : '?'}${params.join('&')}`
}

function headers(extra: Record<string, string>): Record<string, string> {
  const ctx = contextId()
  return ctx ? { ...extra, 'X-NF-Context': ctx } : extra
}

async function parse<T>(response: Response): Promise<T> {
  const text = await response.text()
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = { error: text.slice(0, 200) || `the server answered ${response.status}` }
  }
  if (!response.ok) throw new HttpError(response.status, body as ApiError | null)
  return body as T
}

export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(apiUrl(path), { credentials: 'same-origin', headers: headers({ Accept: 'application/json' }), signal })
  return parse<T>(response)
}

export async function postJson<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(apiUrl(path), {
    method: 'POST',
    credentials: 'same-origin',
    headers: headers({ 'Content-Type': 'application/json', Accept: 'application/json' }),
    body: JSON.stringify(body),
  })
  return parse<T>(response)
}

/** A message for a person: what went wrong, and the finding when the script gave one. */
export function describeError(error: unknown): string {
  if (error instanceof HttpError) return error.finding ? `${error.message}: ${error.finding}` : error.message
  if (error instanceof TypeError) return 'The app server does not answer. Is /neuroflow:app still running?'
  return error instanceof Error ? error.message : String(error)
}
