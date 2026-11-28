// Mounts the mock API on the Vite dev and preview servers, and serves what the real server serves
// from the repo: /nf.css (docs/stylesheets/nf.css, never copied) and /brand/* (docs/assets/brand/).
// Node only; the app never imports this file.
//
// Test hooks: POST /__mock/reset restores the fixtures, POST /__mock/emit sends its body as one SSE
// event, POST /__mock/sync changes a repository's sync state (and says so on the stream),
// GET /__mock/clients counts the open event streams and reports their visibility and the last
// X-NF-Context seen; POST /__mock/live appends a live-meeting event as another person ({as, level, file, kind, …});
// POST /__mock/meeting-line adds a line to a meeting's Updates or Tensions as a pull would ({level, file, section, text}),
// without an event: the test sends the `meeting` event itself (POST /__mock/emit).
// POST /__mock/hive joins the person to one more hive ({key, name, repo}), so a test sees hive tabs (before the page loads);
// POST /__mock/session starts a live Claude Code session (a heartbeat) in the window's project, or in {project};
// {project, live: false} ends it (POST /api/ai/give's auto route follows it).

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
      // as the server: retry, then `event: ready` with this window's client id, then named events
      // with ids; a keep-alive comment every 15 s
      const query = new URL(url, 'http://127.0.0.1').searchParams
      const client = api.newClient()
      api.visibility.set(client, !['0', 'false'].includes(query.get('visible') ?? '1'))
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
      res.write('retry: 3000\n\n')
      res.write(`event: ready\ndata: ${JSON.stringify({ type: 'ready', client, context: query.get('ctx') ?? 'mock' })}\n\n`)
      const off = api.subscribe(event => res.write(`event: ${String(event['type'])}\nid: ${String(event['id'])}\ndata: ${JSON.stringify(event)}\n\n`))
      const ping = setInterval(() => res.write(': ping\n\n'), 15000)
      req.on('close', () => {
        clearInterval(ping)
        api.visibility.delete(client)
        off()
      })
      return
    }
    const job = /^\/api\/jobs\/(j-[a-z0-9]{12})\/stream$/.exec(path)?.[1]
    if (job) {
      // as the server: one `line` event per stream-json row, then `end` (the AI area's jobs, mock/ai.ts)
      const found = api.ai.stream(job)
      if (!found) return send(res, 404, { error: 'no such job' })
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'close' })
      found.lines.forEach((row, i) => res.write(`id: ${i}\nevent: line\ndata: ${JSON.stringify(row)}\n\n`))
      const last = [...found.lines].reverse().find(r => r['type'] === 'result')
      res.end(`event: end\ndata: ${JSON.stringify({ type: 'end', job, code: found.code, result: last?.['result'] ?? null, thread: found.thread })}\n\n`)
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
        if (path === '/__mock/clients') {
          return send(res, 200, { clients: api.listenerCount, visibility: Object.fromEntries(api.visibility), context: api.lastContext })
        }
        if (path === '/__mock/live') {
          // another person's live-meeting event, as their clone would push it: {as, level, file, kind, …}
          const event = JSON.parse(body || '{}') as Record<string, unknown>
          const answer = api.meetings.postLive(event, false, String(event['as'] ?? 'alex'))
          return send(res, answer.status, answer.json)
        }
        if (path === '/__mock/session') {
          // a live Claude Code session (the mod's heartbeat), in the window's project or in {project}; live: false ends it
          const patch = JSON.parse(body || '{}') as { project?: string; live?: boolean }
          const project = patch.project ?? 'oddball-eeg'
          api.ai.sessions = api.ai.sessions.filter(s => s.project !== project)
          if (patch.live === false) {
            api.ai.liveSessions.delete(project)
            return send(res, 200, { project, live: [...api.ai.liveSessions] })
          }
          const session = { project, root_key: 'a1f0c3e5b2d4', at: new Date().toISOString() }
          api.ai.sessions = [...api.ai.sessions, session]
          api.ai.liveSessions.add(project)
          return send(res, 200, { ...session, live: [...api.ai.liveSessions] })
        }
        if (path === '/__mock/hive') {
          const hive = JSON.parse(body || '{}') as { key?: string; name?: string; repo?: string }
          if (!hive.key?.startsWith('hive:') || !hive.name) return send(res, 400, { error: 'a hive is {key: hive:…, name, repo}' })
          api.fixtures.context.hives = [...api.fixtures.context.hives.filter(h => h.key !== hive.key), { key: hive.key, name: hive.name, repo: hive.repo ?? hive.name }]
          return send(res, 200, { hives: api.fixtures.context.hives })
        }
        if (path === '/__mock/meeting-line') {
          const line = JSON.parse(body || '{}') as Record<string, unknown>
          const done = api.meetings.addLine(String(line['level']), String(line['file']), line['section'] === 'tensions' ? 'tensions' : 'updates', String(line['text'] ?? ''))
          return send(res, done ? 200 : 404, { added: done })
        }
        if (path === '/__mock/sync') {
          // another machine's change: a repository's state as the sync engine would report it
          const patch = JSON.parse(body || '{}') as Record<string, unknown>
          const repo = api.fixtures.sync.find(r => r.level === patch['level'])
          if (!repo) return send(res, 404, { error: 'no such repository' })
          Object.assign(repo, patch)
          api.emit({ type: 'sync', ...repo })
          return send(res, 200, repo)
        }
        return send(res, 404, { error: 'no such hook' })
      })
      return
    }
    if (!path.startsWith('/api/')) return next()
    void readBody(req).then(body => {
      const answer = () => {
        const response = api.handle(req.method ?? 'GET', url, body, { 'x-nf-context': req.headers['x-nf-context'] as string | undefined })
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
