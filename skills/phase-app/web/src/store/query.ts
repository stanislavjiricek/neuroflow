// Read state: one signal-backed query per API URL. A view reads `.data` and renders at once from what
// is cached; a load runs only when nothing is cached or the cache was invalidated (SSE, a write).
// Prefetch on hover and focus fills the cache before the view opens, so a view change paints from
// memory.

import { signal, type Signal } from '@preact/signals'
import { useEffect } from 'preact/hooks'
import { describeError, getJson } from '../api/client'

export class Query<T> {
  readonly data: Signal<T | undefined> = signal(undefined)
  readonly error: Signal<string | null> = signal(null)
  readonly loading: Signal<boolean> = signal(false)
  private inflight: Promise<T | undefined> | null = null
  private stale = true
  private generation = 0

  constructor(readonly url: string, private readonly parse: (raw: unknown) => T, private readonly fetcher = getJson) {}

  /** Loads when stale (or always with `force`); concurrent calls share one request. */
  load(force = false): Promise<T | undefined> {
    if (this.inflight) return this.inflight
    if (!force && !this.stale && this.data.value !== undefined) return Promise.resolve(this.data.value)
    const generation = ++this.generation
    this.loading.value = true
    const request: Promise<T | undefined> = this.fetcher<unknown>(this.url)
      .then(raw => {
        const value = this.parse(raw)
        // a local write after the request started wins over the older answer
        if (generation === this.generation) {
          this.data.value = value
          this.error.value = null
          this.stale = false
        }
        return value
      })
      .catch((error: unknown) => {
        if (generation === this.generation) this.error.value = describeError(error)
        return undefined
      })
      .finally(() => {
        if (this.inflight === request) {
          this.loading.value = false
          this.inflight = null
        }
      })
    this.inflight = request
    return request
  }

  /** Replaces the cached value (an optimistic write or an SSE event); in-flight answers are dropped. */
  set(value: T): void {
    this.generation++
    this.data.value = value
    this.stale = false
  }

  update(fn: (value: T) => T): void {
    if (this.data.value !== undefined) this.set(fn(this.data.value))
  }

  /** Marks the cache stale and rereads it: a request already on the way may predate the change, so a new one starts. */
  invalidate(reload = true): void {
    this.stale = true
    if (!reload || this.data.value === undefined) return
    this.inflight = null
    void this.load()
  }
}

const queries = new Map<string, Query<unknown>>()
const parsers = new Map<string, (raw: unknown) => unknown>()
const identity = (raw: unknown) => raw

/** The reader for every URL with this path, whoever asks for it first (a view or a prefetch). */
export function registerParser(path: string, parse: (raw: unknown) => unknown): void {
  parsers.set(path, parse)
}

export function query<T>(url: string, parse?: (raw: unknown) => T): Query<T> {
  let q = queries.get(url) as Query<T> | undefined
  if (!q) {
    const reader = (parse ?? parsers.get(url.split('?')[0]!) ?? identity) as (raw: unknown) => T
    q = new Query<T>(url, reader)
    queries.set(url, q as Query<unknown>)
  }
  return q
}

export function prefetch(urls: string[]): void {
  for (const url of urls) void query(url).load()
}

/** Every cached query whose URL starts with `prefix`. */
export function queriesFor(prefix: string): Query<unknown>[] {
  return [...queries.entries()].filter(([url]) => url.startsWith(prefix)).map(([, q]) => q)
}

export function invalidate(prefix: string): void {
  for (const q of queriesFor(prefix)) q.invalidate()
}

/** For tests: forget every query. */
export function resetQueries(): void {
  queries.clear()
}

/** Loads the query when the component mounts (and when the URL changes). */
export function useQuery<T>(url: string, parse?: (raw: unknown) => T): Query<T> {
  const q = query<T>(url, parse)
  useEffect(() => {
    void q.load()
  }, [url])
  return q
}
