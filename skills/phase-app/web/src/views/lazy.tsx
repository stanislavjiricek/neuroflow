// Code split by area: the shell and the core views are the first chunk, and every area (meetings, team,
// knowledge, lab, AI) is a chunk of its own, loaded when its view opens, when a link to it is hovered or
// focused, and otherwise once the browser is idle after the first paint. The first paint stays small
// and a view change stays instant, since the chunk is almost always there before it is needed.

import { signal } from '@preact/signals'
import type { ComponentType } from 'preact'

export type Loader = () => Promise<Record<string, unknown>>

const loaded = new Map<Loader, Record<string, unknown>>()
const pending = new Map<Loader, Promise<void>>()
/** bumps when a chunk arrives, so a placeholder redraws as the view */
const arrived = signal(0)
/** route name → the chunk its view lives in (filled by ViewFor) */
const routes = new Map<string, Loader>()

export function preload(loader: Loader): Promise<void> {
  if (loaded.has(loader)) return Promise.resolve()
  let p = pending.get(loader)
  if (!p) {
    p = loader().then(
      mod => {
        loaded.set(loader, mod)
        arrived.value += 1
      },
      () => {
        pending.delete(loader) // offline or a stale build: the next open tries again
      },
    )
    pending.set(loader, p)
  }
  return p
}

/** A component from a chunk: draws `fallback` until the chunk is there, then the component. */
export function lazy<P extends object>(loader: Loader, name: string, fallback: ComponentType<P> | null = null): ComponentType<P> {
  return function Lazy(props: P) {
    void arrived.value
    const mod = loaded.get(loader)
    if (!mod) {
      void preload(loader)
      const Fallback = fallback
      return Fallback ? <Fallback {...props} /> : null
    }
    const Component = mod[name] as ComponentType<P>
    return <Component {...props} />
  }
}

export function routeChunk(route: string, loader: Loader): void {
  routes.set(route, loader)
}

/** The router calls this on hover and focus of a link. */
export function preloadRoute(route: string): void {
  const loader = routes.get(route)
  if (loader) void preload(loader)
}

/** A chunk with no route of its own (the AI layer, the notification settings): preloaded when idle too. */
const extras = new Set<Loader>()

export function idleChunk(loader: Loader): Loader {
  extras.add(loader)
  return loader
}

/** Every area's chunk, one after the other, when the browser has nothing else to do. */
export function preloadWhenIdle(): void {
  const all = [...new Set([...extras, ...routes.values()])]
  const idle = (fn: () => void) =>
    'requestIdleCallback' in window
      ? (window as Window & { requestIdleCallback: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback(fn, { timeout: 3000 })
      : globalThis.setTimeout(fn, 200)
  const next = () => {
    const loader = all.shift()
    if (loader) void preload(loader).then(() => idle(next))
  }
  idle(next)
}
