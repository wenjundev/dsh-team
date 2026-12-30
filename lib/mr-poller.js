/**
 * Poll GitHub pull requests and GitLab merge requests without involving a member model.
 *
 * Only non-merged items are queried, at most once per interval. With no pending
 * items the poller performs no network request. Credentials are strictly opt-in
 * and read from environment variables or a plugin-scoped token file so they never
 * enter team state or logs:
 *   DSH_TEAM_GIT_TOKENS is a JSON object keyed by exact HTTPS host[:port].
 *   DSH_TEAM_GIT_HOSTS permits additional comma-separated hosts for polling.
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mrLinks, trackedMergeRequests } from './mr-links.js'

const DEFAULT_INTERVAL_MS = 5 * 60 * 1000
const IDLE_INTERVAL_MS = 60 * 1000
const REQUEST_TIMEOUT_MS = 15 * 1000

export function parseMergeRequestUrl(rawUrl) {
  try {
    const web = mrLinks.webUrl(rawUrl)
    if (!web) return null
    const url = new URL(web)
    const ghMatch = url.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/)
    if (ghMatch !== null) {
      const apiBase = url.origin === 'https://github.com'
        ? 'https://api.github.com'
        : `${url.origin}/api/v3`
      return {
        provider: 'github',
        apiBase,
        owner: decodeURIComponent(ghMatch[1]),
        repo: decodeURIComponent(ghMatch[2]),
        number: ghMatch[3],
      }
    }
    const glMatch = url.pathname.match(/^\/(.+?)\/-\/merge_requests\/(\d+)\/?$/)
    if (glMatch !== null) {
      return {
        provider: 'gitlab',
        apiBase: `${url.origin}/api/v4`,
        project: decodeURIComponent(glMatch[1]),
        iid: glMatch[2],
      }
    }
    return null
  } catch {
    return null
  }
}

function readTokenFile() {
  const baseDir = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'dsh-team')
  const candidates = [
    process.env.DSH_TEAM_GIT_TOKEN_FILE,
    process.env.DSH_TEAM_GITLAB_TOKEN_FILE,
    join(baseDir, 'git-tokens.json'),
    join(baseDir, 'gitlab-tokens.json'),
  ].filter((entry) => typeof entry === 'string' && entry.trim() !== '')
  for (const path of candidates) {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'))
      if (parsed !== null && typeof parsed === 'object') return parsed
    } catch {
      /* fall through */
    }
  }
  return {}
}

function tokenForHost(host, provider = 'gitlab') {
  for (const raw of [process.env.DSH_TEAM_GIT_TOKENS, process.env.DSH_TEAM_GITLAB_TOKENS]) {
    if (typeof raw !== 'string' || raw.trim() === '') continue
    try {
      const parsed = JSON.parse(raw)
      if (parsed !== null && typeof parsed === 'object' && typeof parsed[host] === 'string' && parsed[host] !== '') {
        return parsed[host]
      }
    } catch {
      // Malformed JSON falls through to token file and single-token variables.
    }
  }
  const fileTokens = readTokenFile()
  if (typeof fileTokens[host] === 'string' && fileTokens[host] !== '') return fileTokens[host]
  if (provider === 'github' && host === 'github.com') return process.env.DSH_TEAM_GITHUB_TOKEN || ''
  if (provider === 'gitlab' && host === 'gitlab.com') return process.env.DSH_TEAM_GITLAB_TOKEN || ''
  return ''
}

// A message can contain an arbitrary link. Only contact the public services
// and sites explicitly configured by the operator, never a redirect target.
function pollingHost(url, provider) {
  const { protocol, host } = new URL(url)
  const allowed = (process.env.DSH_TEAM_GIT_HOSTS || '').split(',').map((value) => value.trim().toLowerCase())
  if (protocol !== 'https:' || (host !== provider + '.com' && !allowed.includes(host))) {
    throw new Error('polling requires an allowed HTTPS host')
  }
  return host
}

function mapGitLabState(state) {
  if (state === 'merged') return 'merged'
  if (state === 'closed') return 'closed'
  return 'open'
}

function mapGitHubState(data) {
  if (data?.merged === true || (typeof data?.merged_at === 'string' && data.merged_at !== '')) return 'merged'
  if (data?.state === 'closed') return 'closed'
  return 'open'
}

/** Discover open pull requests from a configured GitHub or GitHub Enterprise repository. */
export async function listOpenGitHubRequests(source, repoSlug, fetchImpl = globalThis.fetch) {
  const origin = typeof source?.origin === 'string' && source.origin.trim() !== '' ? source.origin.trim() : 'https://github.com'
  const base = new URL(origin)
  const slugMatch = typeof repoSlug === 'string' ? repoSlug.trim().match(/^([^/]+)\/([^/]+)$/) : null
  if (base.protocol !== 'https:' || base.origin !== origin || slugMatch === null || !slugMatch.slice(1).every((v) => /^[\w.-]+$/.test(v) && v !== '.' && v !== '..')) throw new Error('invalid GitHub source')
  const owner = slugMatch[1]
  const repo = slugMatch[2]
  const apiBase = base.origin === 'https://github.com' ? 'https://api.github.com' : `${origin}/api/v3`
  const token = tokenForHost(base.host, 'github')
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'dsh-team' }
  if (token !== '') headers.authorization = `Bearer ${token}`
  const authorFilter = typeof source?.author === 'string' && source.author.trim() !== '' ? source.author.trim().toLowerCase() : null
  const rows = []
  for (let page = 1; page <= 5; page += 1) {
    const query = new URLSearchParams({ state: 'open', per_page: '100', page: String(page) })
    const response = await fetchImpl(`${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?${query}`, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`)
    const batch = await response.json()
    if (!Array.isArray(batch)) throw new Error('invalid GitHub response')
    for (const pr of batch) {
      if (pr?.state !== 'open') continue
      if (authorFilter !== null && String(pr?.user?.login ?? '').toLowerCase() !== authorFilter) continue
      const normalized = mrLinks.webUrl(pr.html_url)
      if (!normalized || normalized !== `${origin}/${owner}/${repo}/pull/${pr.number}`) continue
      rows.push({
        url: normalized,
        title: String(pr.title ?? ''),
        sourceBranch: String(pr.head?.ref ?? ''),
        targetBranch: String(pr.base?.ref ?? ''),
        headSha: typeof pr.head?.sha === 'string' ? pr.head.sha : '',
        createdAt: Date.parse(pr.created_at ?? '') || Date.now(),
      })
    }
    if (batch.length < 100) return rows
  }
  throw new Error('GitHub result exceeds page bound')
}

/** Discover open merge requests from a configured GitLab project for a given author. */
export async function listOpenGitLabRequests({ origin, authorId }, projectId, fetchImpl = globalThis.fetch) {
  const base = new URL(origin)
  if (base.protocol !== 'https:' || base.origin !== origin || !Number.isSafeInteger(authorId) || !Number.isSafeInteger(projectId)) {
    throw new Error('invalid GitLab source')
  }
  const token = tokenForHost(base.host, 'gitlab')
  if (!token) throw new Error('GitLab access unavailable')
  const rows = []
  for (let page = 1; page <= 5; page += 1) {
    const query = new URLSearchParams({ state: 'opened', scope: 'all', author_id: String(authorId), page: String(page), per_page: '100' })
    const response = await fetchImpl(`${origin}/api/v4/projects/${projectId}/merge_requests?${query}`, {
      headers: { accept: 'application/json', 'PRIVATE-TOKEN': token, 'user-agent': 'dsh-team' },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) throw new Error(`GitLab HTTP ${response.status}`)
    const batch = await response.json()
    for (const mr of batch) {
      const parsed = parseMergeRequestUrl(mr.web_url)
      if (mr.state !== 'opened' || mr.project_id !== projectId || mr.author?.id !== authorId || parsed?.provider !== 'gitlab' || parsed.apiBase !== origin + '/api/v4' || parsed.iid !== String(mr.iid)) continue
      rows.push({
        url: origin + new URL(mr.web_url).pathname,
        title: mr.title,
        sourceBranch: mr.source_branch,
        targetBranch: mr.target_branch,
        headSha: mr.sha,
        createdAt: Date.parse(mr.created_at),
      })
    }
    if (batch.length < 100 || response.headers.get('x-next-page') === '') return rows
  }
  throw new Error('GitLab result exceeds page bound')
}

export async function listOpenRequests(source, target, fetchImpl = globalThis.fetch) {
  if (source?.provider === 'github' || (typeof target === 'string' && target.includes('/'))) {
    return listOpenGitHubRequests(source, target, fetchImpl)
  }
  return listOpenGitLabRequests(source, target, fetchImpl)
}

export class MergeRequestPoller {
  constructor({ store, runtime, logger, intervalMs = DEFAULT_INTERVAL_MS, fetchImpl = globalThis.fetch }) {
    this.store = store
    this.runtime = runtime
    this.logger = logger
    this.intervalMs = Math.max(1000, Number(intervalMs) || DEFAULT_INTERVAL_MS)
    this.fetchImpl = fetchImpl
    this.timer = null
    this.running = false
    this.stopped = false
    this.errors = new Map()
  }

  start() {
    if (this.timer !== null) return
    this.stopped = false
    this.schedule(0)
  }

  stop() {
    this.stopped = true
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }

  schedule(delay) {
    if (this.stopped) return
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.tick()
    }, delay)
    this.timer.unref?.()
  }

  pendingEntries() {
    const entries = []
    for (const team of this.store.allTeams()) {
      for (const mr of trackedMergeRequests(team)) {
        if (mr.status === 'merged') continue
        entries.push({ team, mr })
      }
    }
    return entries
  }

  async tick() {
    if (this.running || this.stopped) {
      this.schedule(this.intervalMs)
      return
    }
    this.running = true
    let changed = false
    try {
      const pending = this.pendingEntries()
      for (const { team, mr } of pending) {
        if (this.stopped) break
        try {
          const updated = await this.pollOne(mr)
          if (updated && this.store.updateMergeRequest(team.id, mr.id, updated)) changed = true
        } catch (error) {
          this.reportError(mr.url, error)
        }
      }
    } finally {
      this.running = false
      if (changed) {
        try { this.runtime.notify() } catch { /* ignore notification failure */ }
      }
      this.schedule(this.pendingEntries().length > 0 ? this.intervalMs : IDLE_INTERVAL_MS)
    }
  }

  /** One explicit refresh from the UI; returns the latest stored PR/MR. */
  async checkMergeRequest(teamId, mrId) {
    const team = this.store.team(teamId)
    if (team === null) throw new Error('team not found')
    const mr = team.mergeRequests?.[mrId]
    if (mr === undefined) throw new Error('merge request not found')
    const updated = await this.pollOne(mr)
    if (updated !== null) {
      const next = this.store.updateMergeRequest(teamId, mrId, updated)
      try { this.runtime.notify() } catch { /* ignore notification failure */ }
      return next
    }
    return mr
  }

  async pollOne(mr) {
    const parsed = parseMergeRequestUrl(mr.url)
    if (parsed === null) throw new Error('unsupported pull/merge request URL')
    const host = pollingHost(mrLinks.webUrl(mr.url), parsed.provider)
    const token = tokenForHost(host, parsed.provider)
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    timeout.unref?.()
    let response
    try {
      if (parsed.provider === 'github') {
        const headers = { accept: 'application/vnd.github+json', 'user-agent': 'dsh-team' }
        if (token !== '') headers.authorization = `Bearer ${token}`
        response = await this.fetchImpl(
          `${parsed.apiBase}/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}/pulls/${parsed.number}`,
          { headers, redirect: 'error', signal: controller.signal },
        )
      } else {
        const headers = { accept: 'application/json', 'user-agent': 'dsh-team' }
        if (token !== '') headers['PRIVATE-TOKEN'] = token
        response = await this.fetchImpl(
          `${parsed.apiBase}/projects/${encodeURIComponent(parsed.project)}/merge_requests/${parsed.iid}`,
          { headers, redirect: 'error', signal: controller.signal },
        )
      }
    } finally {
      clearTimeout(timeout)
    }
    if (!response.ok) {
      const label = parsed.provider === 'github' ? 'GitHub' : 'GitLab'
      throw new Error(`${label} returned HTTP ${response.status}`)
    }
    const data = await response.json()
    this.errors.delete(mr.url)
    if (parsed.provider === 'github') {
      const status = mapGitHubState(data)
      const next = {}
      const sha = typeof data.head?.sha === 'string' ? data.head.sha : ''
      if (sha !== '' && sha !== mr.headSha) next.headSha = sha
      if (status !== mr.status) next.status = status
      if (status === 'merged') {
        const mergedAt = Date.parse(data.merged_at ?? '') || Date.now()
        if (mr.status !== 'merged' || mr.mergedAt !== mergedAt) next.mergedAt = mergedAt
      } else if (mr.mergedAt !== null) next.mergedAt = null
      if (typeof data.title === 'string' && data.title.trim() !== '' && data.title !== mr.title) next.title = data.title
      if (typeof data.head?.ref === 'string' && data.head.ref !== mr.sourceBranch) next.sourceBranch = data.head.ref
      if (typeof data.base?.ref === 'string' && data.base.ref !== mr.targetBranch) next.targetBranch = data.base.ref
      return Object.keys(next).length > 0 ? next : null
    }
    const status = mapGitLabState(data.state)
    const next = {}
    if (typeof data.sha === 'string' && data.sha && data.sha !== mr.headSha) next.headSha = data.sha
    if (status !== mr.status) next.status = status
    if (status === 'merged') {
      const mergedAt = Date.parse(data.merged_at ?? '') || Date.now()
      if (mr.status !== 'merged' || mr.mergedAt !== mergedAt) next.mergedAt = mergedAt
    } else if (mr.mergedAt !== null) next.mergedAt = null
    if (typeof data.title === 'string' && data.title.trim() !== '' && data.title !== mr.title) next.title = data.title
    if (typeof data.source_branch === 'string' && data.source_branch !== mr.sourceBranch) next.sourceBranch = data.source_branch
    if (typeof data.target_branch === 'string' && data.target_branch !== mr.targetBranch) next.targetBranch = data.target_branch
    return Object.keys(next).length > 0 ? next : null
  }

  reportError(url, error) {
    const message = /^(?:GitHub|GitLab) returned HTTP \d+$|^polling requires an allowed HTTPS host$/.test(error?.message)
      ? error.message : 'refresh failed'
    const previous = this.errors.get(url)
    this.errors.set(url, message)
    if (previous !== message) this.logger?.warn?.(`team MR/PR poll failed (${mrLinks.refOf(url)?.badge ?? 'unknown'}): ${message}`)
  }
}
