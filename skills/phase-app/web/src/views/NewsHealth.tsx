// News (news.py through /api/news) and Health (the sync engine per repository, live updates, the
// offline shell, glia and the version: what /neuroflow:doctor would say about the app).

import { useEffect, useState } from 'preact/hooks'
import { describeError, getJson, postJson } from '../api/client'
import type { RepoSync, SyncState } from '../api/types'
import type { WireHealth } from '../api/wire'
import { requestPush } from '../store/tasks'
import { toast } from '../store/toasts'
import { levelName } from '../api/normalize'
import { Glyph, type GlyphName } from '../design/Glyph'
import { SYNC_WORD, SyncRing, overallSync } from '../design/rings'
import { when } from '../lib/dates'
import { sendToClaude } from '../shell/bridge'
import { api } from '../store/data'
import { live } from '../store/events'
import { Loading, PageHead, Section } from './parts'
import { FixThis } from './ai/FixThis'

export function News(_: { peek?: boolean }) {
  const q = api.news()
  return (
    <div class="ap-view ap-news">
      <Loading q={q} what="the news">
        {news => (
          <>
            <PageHead title="News" sub={<>Running <span class="ap-mono">{news.running}</span>{news.news_seen ? <> · seen up to <span class="ap-mono">{news.news_seen}</span></> : null}</>} />
            {news.entries.length === 0 && <p class="ap-empty">Nothing new since you last looked.</p>}
            {news.entries.map(entry => (
              <article key={entry.version} class="ap-newsitem" aria-labelledby={`v-${entry.version}`}>
                <h2 class="ap-newsitem__v" id={`v-${entry.version}`}>{entry.version}{news.unseen.includes(entry.version) && <span class="ap-chip">new</span>}</h2>
                <div>
                  {entry.in_short && <p class="ap-newsitem__short">{entry.in_short}</p>}
                  {entry.intro && <p class="ap-newsitem__intro">{entry.intro}</p>}
                  <ul class="ap-newsitem__list">{entry.bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>
                  <div class="ap-newsitem__acts">
                    {entry.try && <button type="button" class="ap-btn is-quiet" onClick={() => void sendToClaude(entry.try!)}>Try {entry.try} in Claude Code</button>}
                    {entry.url && <a class="ap-a" href={entry.url} target="_blank" rel="noreferrer">Read the changelog entry</a>}
                  </div>
                </div>
              </article>
            ))}
          </>
        )}
      </Loading>
    </div>
  )
}

const SYNC_GLYPH: Record<SyncState, GlyphName> = {
  synced: 'visited', syncing: 'current', behind: 'soon', resolving: 'current', 'needs-you': 'warn', offline: 'not-started', auth: 'warn',
}

const SYNC_HELP: Partial<Record<SyncState, string>> = {
  behind: 'Changes on the remote arrive with the next pull, within seconds while this window is open.',
  'needs-you': 'Two changes could not be merged on their own. Open the repository in Claude Code and run /neuroflow:git.',
  offline: 'The remote does not answer. Work goes on locally; the queue pushes when the network is back.',
  auth: 'git cannot sign in to the remote. Sign in again in a terminal (git fetch shows the prompt), then retry.',
}

async function retry(level: string): Promise<void> {
  try {
    await postJson('/api/sync/retry', { level })
    api.sync().invalidate()
    toast(`Syncing ${level} again`)
  } catch (error) {
    toast(`Could not retry: ${describeError(error)}`, { kind: 'error' })
  }
}

function RepoRow({ repo }: { repo: RepoSync }) {
  const ctx = api.context().data.value
  const level = repo.level ?? repo.key
  const pending = repo.pending ?? []
  return (
    <tr>
      <th scope="row"><span class="ap-mono">{repo.name ?? repo.key}</span><span class="ap-quiet"> {levelName(level, ctx?.hives)}</span></th>
      <td class={`ap-syncstate is-${repo.state}`}><Glyph name={SYNC_GLYPH[repo.state]} /> {SYNC_WORD[repo.state]}</td>
      <td class="ap-num">{repo.ahead}</td>
      <td class="ap-num">{repo.behind}</td>
      <td>{repo.last ? when(repo.last) : 'never'}</td>
      <td>
        {repo.error && <p class="ap-error">{repo.error}</p>}
        {repo.conflict && <p class="ap-quiet">Conflict in {repo.conflict.files.join(', ')}: {repo.conflict.reason}</p>}
        {(repo.conflict || repo.state === 'needs-you') && (
          <FixThis kind="conflict" text={`${repo.name ?? repo.key}: ${repo.conflict?.reason ?? repo.error ?? 'needs you'}`} files={repo.conflict?.files} level={level} />
        )}
        {pending.length > 0 && <p class="ap-quiet">{pending.length} {pending.length === 1 ? 'file waits' : 'files wait'} for your push</p>}
        <p class="ap-quiet">{SYNC_HELP[repo.state] ?? ''}</p>
        {repo.state !== 'synced' && repo.state !== 'syncing' && (
          <button type="button" class="ap-btn is-small is-quiet" onClick={() => void retry(level)}>Retry the sync</button>
        )}
        {pending.length > 0 && (
          <button type="button" class="ap-btn is-small is-quiet" onClick={() => requestPush(level)}>Review the push</button>
        )}
      </td>
    </tr>
  )
}

function StopServer() {
  const [armed, setArmed] = useState(false)
  const [stopped, setStopped] = useState(false)
  if (stopped) return <p class="ap-quiet">The app server stopped. /neuroflow:app starts it again.</p>
  return (
    <button
      type="button"
      class="ap-btn is-quiet"
      onClick={() => {
        if (!armed) return setArmed(true)
        void postJson('/api/stop', {}).then(() => setStopped(true), error => toast(`Could not stop: ${describeError(error)}`, { kind: 'error' }))
      }}
      onBlur={() => setArmed(false)}
    >
      {armed ? 'Press again to stop the server' : 'Stop the app server'}
    </button>
  )
}

export function Health(_: { peek?: boolean }) {
  const sync = api.sync()
  const glia = api.glia()
  const ctx = api.context().data.value
  const [worker, setWorker] = useState('checking')
  const [server, setServer] = useState<WireHealth | null>(null)
  useEffect(() => {
    void glia.load()
    getJson<WireHealth>('/api/health').then(setServer, () => setServer(null))
    if (!('serviceWorker' in navigator)) {
      setWorker('not available in this browser')
      return
    }
    void navigator.serviceWorker.getRegistration().then(r => setWorker(r?.active ? 'cached: the app opens without the network' : 'not installed (development build)'))
  }, [])
  const repos = sync.data.value ?? []
  const state = overallSync(repos)
  const g = glia.data.value
  return (
    <div class="ap-view ap-health">
      <PageHead title="Health" sub={repos.length ? `Sync: ${SYNC_WORD[state]}` : undefined}>
        <button type="button" class="ap-btn is-quiet" onClick={() => void sendToClaude('/neuroflow:doctor')}>Run /neuroflow:doctor in Claude Code</button>
      </PageHead>
      <Section label="Repositories" aside={<SyncRing repos={repos} size={28} />}>
        <Loading q={sync} what="the sync state">
          {list => (
            <div class="ap-tablewrap">
              <table class="ap-table">
                <thead><tr><th scope="col">Repository</th><th scope="col">State</th><th scope="col">Ahead</th><th scope="col">Behind</th><th scope="col">Last sync</th><th scope="col">What to do</th></tr></thead>
                <tbody>{list.map(r => <RepoRow key={r.key} repo={r} />)}</tbody>
              </table>
            </div>
          )}
        </Loading>
      </Section>
      <Section label="This app" aside={<StopServer />}>
        <dl class="ap-facts">
          <div><dt>Version</dt><dd class="ap-mono">{ctx?.version ?? '…'}</dd></div>
          <div><dt>Signed in as</dt><dd class="ap-mono">{ctx?.handle ? `@${ctx.handle}` : 'no handle'}</dd></div>
          <div><dt>Server</dt><dd>{server ? `port ${server.port}, ${server.clients} ${server.clients === 1 ? 'window' : 'windows'}` : 'not answering'}</dd></div>
          <div><dt>Live updates</dt><dd>{live.value === 'open' ? 'connected' : live.value === 'connecting' ? 'connecting…' : 'closed: reload the page'}</dd></div>
          <div><dt>Offline shell</dt><dd>{worker}</dd></div>
          <div><dt>Shared screen</dt><dd>{ctx?.screen ? 'on: private items hidden' : 'off'}</dd></div>
        </dl>
      </Section>
      <Section label="glia">
        {g && (g as { set_up?: boolean }).set_up !== false ? (
          <dl class="ap-facts">
            <div><dt>Service</dt><dd>{g.service ? (g.service.running ? `running (${g.service.kind})` : 'installed, not running') : 'not set up here'}</dd></div>
            <div><dt>Rules</dt><dd>{g.rules?.length ? g.rules.map(r => `${r.id}: ${r.state}`).join(', ') : 'none'}</dd></div>
            <div><dt>Queue</dt><dd>{g.queued ?? 0} waiting{g.running ? `, ${g.running.rule} running` : ''}</dd></div>
            <div><dt>Needs you</dt><dd>{g.attention.length ? g.attention.join('; ') : 'nothing'}</dd></div>
          </dl>
        ) : <p class="ap-quiet">{g ? 'glia is not set up in this project. /neuroflow:glia --add sets up a first rule.' : glia.error.value ? `glia: ${glia.error.value}` : 'Reading glia…'}</p>}
      </Section>
    </div>
  )
}
