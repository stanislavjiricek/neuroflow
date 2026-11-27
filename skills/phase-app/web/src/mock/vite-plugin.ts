// Mounts the mock API on the Vite dev and preview servers, and serves what the real server serves
// from the repo: /nf.css (docs/stylesheets/nf.css, never copied) and /brand/* (docs/assets/brand/).
// Node only; the app never imports this file.
//
// Test hooks: POST /__mock/reset restores the fixtures, POST /__mock/emit sends its body as one SSE
// event, GET /__mock/clients counts the open event streams.

import { readFileSync, readdirSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join, normalize, resolve, sep } from 'node:path'
import type { Connect, Plugin } from 'vite'
import type { CommandInfo } from '../api/types'
import { MockApi } from './server'

const TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
}

/** name, description and phase from each commands/*.md frontmatter (flat `key: value` lines). */
export function readCommands(repo: string): CommandInfo[] {
  const dir = join(repo, 'commands')
  const out: CommandInfo[] = []
  for (const file of readdirSync(dir).filter(f => f.endsWith('.md')).sort()) {
    const text = readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n')
    const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? ''
    const get = (key: string) => {
      const m = new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(front)
      return m ? m[1]!.trim().replace(/^(['"])(.*)\1$/, '$2') : ''
    }
    out.push({ name: get('name') || file.slice(0, -3), description: get('description'), phase: get('phase') || 'utility' })
  }
  return out
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, reject) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => {
      body += chunk
      if (body.length > 1024 * 1024) req.destroy()
    })
    req.on('end', () => resolveBody(body))
    req.on('error', reject)
  })
}

function send(res: ServerResponse, status: number, json: unknown): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(json))
}

export function mockApiPlugin(options: { repo: string; today?: string; latency?: number }): Plugin {
  const api = new MockApi({ today: options.today, commands: readCommands(options.repo) })
  const latency = options.latency ?? 0
  const repoFile = (base: string, rel: string): string | null => {
    const root = resolve(options.repo, base)
    const full = normalize(join(root, rel))
    return full.startsWith(root + sep) ? full : null
  }

  const middleware: Connect.NextHandleFunction = (req, res, next) => {
    const url = req.url ?? '/'
    const path = url.split('?')[0]!
    if (path === '/nf.css' || path.startsWith('/brand/')) {
      const file = path === '/nf.css' ? repoFile('docs/stylesheets', 'nf.css') : repoFile('docs/assets/brand', path.slice('/brand/'.length))
      try {
        if (!file) throw new Error('outside')
        const ext = file.slice(file.lastIndexOf('.'))
        res.setHeader('Content-Type', TYPES[ext] ?? 'application/octet-stream')
        res.setHeader('Cache-Control', 'no-cache')
        res.end(readFileSync(file))
      } catch {
        send(res, 404, { error: 'not found' })
      }
      return
    }
    if (path === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
      res.write(': connected\n\n')
      const off = api.subscribe(event => res.write(`data: ${JSON.stringify(event)}\n\n`))
      const ping = setInterval(() => res.write(': ping\n\n'), 15000)
      req.on('close', () => {
        clearInterval(ping)
        off()
      })
      return
    }
    if (path.startsWith('/__mock/')) {
      void readBody(req).then(body => {
        if (path === '/__mock/reset') {
          api.reset()
          return send(res, 200, { reset: true })
        }
        if (path === '/__mock/emit') {
          api.emit(JSON.parse(body || '{}') as Record<string, unknown>)
          return send(res, 200, { sent: api.listenerCount })
        }
        if (path === '/__mock/clients') return send(res, 200, { clients: api.listenerCount })
        return send(res, 404, { error: 'no such hook' })
      })
      return
    }
    if (!path.startsWith('/api/')) return next()
    void readBody(req).then(body => {
      const answer = () => {
        const response = api.handle(req.method ?? 'GET', url, body)
        send(res, response.status, response.json)
      }
      if (latency > 0) setTimeout(answer, latency)
      else answer()
    })
  }

  return {
    name: 'neuroflow-mock-api',
    configureServer(server) {
      server.middlewares.use(middleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware)
    },
  }
}
