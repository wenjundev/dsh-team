/**
 * Independent, read-only external observations for leader follow-ups.
 *
 * Supports configured GitHub and GitLab pull/merge request sources plus
 * optional JSON job snapshots and local job ledgers. Observations
 * are evidence for the leader, never permission to mutate jobs or merge code.
 */
import { readFile } from 'node:fs/promises'
import { maskRequestRefs, mrLinks, requestRefs, trackedMergeRequests } from './mr-links.js'
import { listOpenRequests } from './mr-poller.js'

const MINUTE = 60_000
const DAY = 1440 * MINUTE
const terminal = (job) => job.chain === 'finished' || ['failed', 'stopped', 'succeeded', 'canceled', 'cancelled'].includes(job.worker)
const safeName = (name) => typeof name === 'string' && /^[\w.:-]{1,180}$/.test(name) && !/token|secret|password|credential/i.test(name) ? name : 'unnamed-job'

function ledgerDate(text) {
  const iso = /\b(20\d{2}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2})?)(Z|[+-]\d{2}:?\d{2})?)?/.exec(text)
  if (!iso) return null
  const suffix = iso[3] ?? 'Z'
  const at = Date.parse(`${iso[1]}T${iso[2] ?? '23:59:59'}${suffix}`)
  return Number.isFinite(at) ? at : null
}

function taskNumbers(text) {
  return [...new Set([...maskRequestRefs(text).matchAll(/#(\d+)\b/g)].map((match) => Number(match[1])))]
}

function requestNumber(text) {
  const refs = requestRefs(text)
  if (refs.length !== 1) return null
  const ref = refs[0]
  // Preserve numeric GitLab ledger entries. Prefix GitHub references explicitly.
  return ref.provider === 'github' ? 'PR #' + ref.number : ref.number
}

function saveLedgerRow(rows, row) {
  const current = rows.get(row.id)
  if (!current) {
    rows.set(row.id, row)
    return
  }
  for (const key of ['owner', 'source', 'number', 'mr']) {
    if (current[key] == null && row[key] != null) current[key] = row[key]
  }
  if (row.at !== null && (current.at === null || row.at < current.at)) current.at = row.at
}

function ledgerSubmitter(line, previous) {
  const text = line.split('用途')[0]
  if (/同一提交者/.test(text)) return previous
  for (const clause of text.split(/[；;]/)) {
    const part = clause.trim()
    if (!/(?:提交|账号)/.test(part)) continue
    const submit = /提交者\s*`?([\w.-]+)`?/.exec(part)
    const proxy = /[（(]([\w.-]+)\s*代提交/.exec(part)
    let owner = proxy?.[1] ?? submit?.[1] ?? null
    let source = /(?:执行账号|账号)\s*`?([\w.-]+)`?/.exec(part)?.[1]
      ?? /`([\w.-]+)`\s*账号/.exec(part)?.[1] ?? null
    if (proxy) source ??= submit?.[1] ?? part.match(/^`?([\w.-]+)`?/)?.[1] ?? null
    if (!owner) {
      const via = /^(?:由\s*)?`?([\w.-]+)`?\s*(?:通过|使用)\s*`?([\w.-]+)`?/.exec(part)
      if (via) {
        owner = via[1]
        source ??= via[2]
      }
    }
    owner ??= /^`?([\w.-]+)`?\s*于[^；;，。]*?提交/.exec(part)?.[1]
      ?? /^`?([\w.-]+)`?\s*提交/.exec(part)?.[1]
      ?? /^`?([\w.-]+)`?\s*[（(][^）)]*账号/.exec(part)?.[1] ?? null
    if (!owner) continue
    source ??= /(?:通过|使用)\s*`?([\w.-]+)`?/.exec(part)?.[1] ?? null
    return { owner, source }
  }
  return previous
}

/**
 * Read an optional JSON or Markdown job ledger mapping job IDs to owners/tasks.
 * JSON format: `[{ id, owner, source, number, mr, at }]`.
 * Markdown table format: `| time | job_id | name | owner | notes (#task / !mr / PR #n) | status |`.
 */
export async function readLedger(path, since = 0) {
  const rawText = await readFile(path, 'utf8')
  const trimmed = rawText.trim()
  const rows = new Map()
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed)
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.jobs) ? parsed.jobs : [])
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const id = String(item.id ?? '').trim()
      if (!/^[\w.-]{1,64}$/.test(id)) continue
      const at = typeof item.at === 'number' ? item.at : (typeof item.at === 'string' ? Date.parse(item.at) : null)
      saveLedgerRow(rows, {
        id,
        at: Number.isFinite(at) ? at : null,
        owner: typeof item.owner === 'string' && item.owner.trim() !== '' ? item.owner.trim() : null,
        source: typeof item.source === 'string' && item.source.trim() !== '' ? item.source.trim() : null,
        number: Number.isSafeInteger(item.number) ? item.number : null,
        mr: item.mr != null ? String(item.mr) : null,
      })
    }
  } else {
    let section = { tasks: [], at: null, submitter: { owner: null, source: null } }
    for (const raw of rawText.split('\n')) {
      const line = raw.trim()
      if (/^#{1,6}\s/.test(line)) {
        const registered = /作业\s*(\d{6,12}(?:\s*[、/]\s*\d{6,12})*)/.exec(line)
        const tasks = taskNumbers(line)
        section = { tasks, at: ledgerDate(line), submitter: { owner: null, source: null } }
        if (registered) {
          for (const id of registered[1].match(/\d{6,12}/g)) saveLedgerRow(rows, {
            id, at: section.at, owner: null, source: null, number: tasks.length === 1 ? tasks[0] : null, mr: null,
          })
        }
        continue
      }
      if (line.startsWith('|')) {
        const [, stamp, id, , submitter, purpose] = line.split('|').map((part) => part.trim())
        if (!/^[\w.-]{1,64}$/.test(id) || /^(?:-+|id|job[ _-]?id)$/i.test(id) || !submitter || !purpose) continue
        const tasks = taskNumbers(purpose)
        const proxy = /[（(]([\w.-]+)\s*代提交/.exec(submitter)
        const source = submitter.match(/`([\w.-]+)`/)?.[1] ?? submitter.match(/账号\s*`?([\w.-]+)`?/)?.[1]
          ?? (proxy ? submitter.match(/^[\w.-]+/)?.[0] : null) ?? null
        saveLedgerRow(rows, {
          id, at: ledgerDate(stamp) ?? section.at, owner: proxy?.[1] ?? submitter.match(/^[\w.-]+/)?.[0] ?? null, source,
          number: tasks.length === 1 ? tasks[0] : null, mr: requestNumber(purpose),
        })
        continue
      }
      const bullet = /^[-*]\s*作业(?:\s*ID)?\s*[：:]?\s*(?:\*\*)?(\d{6,12})\b/.exec(line)
      if (!bullet) continue
      const lineTasks = taskNumbers(line)
      const tasks = section.tasks.length === 1 ? section.tasks : lineTasks
      const submitter = ledgerSubmitter(line, section.submitter)
      if (submitter.owner || submitter.source) section.submitter = submitter
      saveLedgerRow(rows, {
        id: bullet[1], at: section.at ?? ledgerDate(line), owner: submitter.owner, source: submitter.source,
        number: tasks.length === 1 ? tasks[0] : null, mr: requestNumber(line),
      })
    }
  }
  const result = [...rows.values()]
  return since ? result.filter((row) => row.at !== null && row.at >= since) : result
}

export function associations(team, ledger, { infer = false } = {}) {
  const map = new Map()
  const tasks = Object.values(team.tasks).filter((t) => t.status !== 'done')
  const byNumber = new Map(tasks.map((t) => [t.number, t.id]))
  const members = new Map(Object.values(team.members).map((m) => [m.name.toLowerCase(), m.id]))
  if (infer) {
    for (const task of tasks) {
      const texts = [...task.log.slice(-12).map((l) => l.text), task.result, task.description, task.leadSummary?.deployment]
      for (const m of texts.join('\n').matchAll(/\b\d{7,10}\b/g)) {
        const known = map.get(m[0])
        map.set(m[0], { taskId: known && known.taskId !== task.id ? null : task.id })
      }
    }
  }
  const mrs = trackedMergeRequests(team)
  for (const row of ledger) {
    const linked = row.mr ? mrs.filter((mr) => {
      const ref = mrLinks.refOf(mr.url)
      if (!ref) return false
      return ref.provider === 'github' ? row.mr === 'PR #' + ref.number : row.mr === ref.number || row.mr === ref.badge
    }) : []
    const taskId = byNumber.get(row.number)
      ?? (linked.length === 1 && byNumber.has(team.tasks[linked[0].taskId]?.number) ? linked[0].taskId : null)
      ?? map.get(row.id)?.taskId ?? null
    map.set(row.id, {
      taskId,
      registered: true,
      source: row.source ?? null,
      memberId: members.get(row.owner?.toLowerCase()) ?? null,
    })
  }
  return map
}

// Schedulers can publish read-only snapshots without installing an SDK or
// handing the plugin a shell command or scheduler credentials.
export async function readJobs(source, ids = []) {
  const parsed = JSON.parse(await readFile(source.path, 'utf8'))
  const list = Array.isArray(parsed) ? parsed : parsed?.jobs
  if (!Array.isArray(list)) throw new Error('expected a job snapshot array')
  const seen = new Set()
  const rows = list.map((item) => {
    const id = String(item?.id ?? '')
    const first = String(item?.first ?? id)
    if (![first, id].every((key) => /^[\w.-]{1,64}$/.test(key) && !Object.hasOwn(Object.prototype, key))
      || !item.worker || !item.chain) throw new Error('invalid job snapshot row')
    seen.add(first)
    seen.add(id)
    const { name, worker, chain, queue, created, ended, progress } = item
    const row = { first, id, name: safeName(name), worker, chain, queue, created, ended }
    if (progress) {
      const { stage, percent, done, at } = progress
      row.progress = { stage: safeName(stage), percent, done, at }
    }
    return row
  })
  return { rows, unknown: ids.filter((id) => !seen.has(id)) }
}

function sourceKeyOf(source) {
  return 'jobs:' + String(source?.id ?? source?.name ?? source?.user ?? 'default')
}

// Poll independently of leader prompts. Each failing source retries on its own
// cadence and cannot close outstanding work.
export class TeamObserver {
  constructor(followUps, { jobs = readJobs, mrs = listOpenRequests, ledger = readLedger } = {}) {
    this.owner = followUps
    this.rt = followUps.rt
    this.read = { jobs, mrs, ledger }
    this.inFlight = new Map()
  }

  refresh(team, now) {
    const config = this.owner.config[team.id]?.sources
    if (!config || this.inFlight.has(team.id)) return this.inFlight.get(team.id)
    const state = this.owner.state(team)
    const sources = state.sources ??= {}
    const due = (key) => !(sources[key]?.checkedAt > now - 2 * MINUTE)
    const current = () => !this.rt.disposed && this.rt.store.team(team.id) === team
    const run = async (key, read, apply, force = false) => {
      if (!force && !due(key)) return
      try {
        const data = await read()
        if (!current()) return
        apply(data)
        sources[key] = { checkedAt: now, okAt: now }
        delete state.items['source:' + key]
      } catch {
        if (!current()) return
        const before = sources[key] ?? {}
        const failures = (before.failures ?? 0) + 1
        sources[key] = { checkedAt: now, okAt: before.okAt ?? null, failures }
        if (failures >= 2) this.owner.signal(team, 'source:' + key, 'source', now, { problem: key + ' failed repeatedly to refresh; verify source configuration' })
      }
      this.rt.store.persistSoon()
    }
    const work = []
    const gh = config.github
    for (const repo of gh?.repos ?? []) {
      const sourceKey = 'github:' + repo
      if (!due(sourceKey)) continue
      work.push(run(sourceKey, () => this.read.mrs({ provider: 'github', ...gh }, repo), (rows) => {
        this.acceptMrs(team, state, sourceKey, rows, now)
      }))
    }
    const gl = config.gitlab
    for (const projectId of gl?.projects ?? []) {
      const sourceKey = 'gitlab:' + projectId
      if (!due(sourceKey)) continue
      work.push(run(sourceKey, () => this.read.mrs({ provider: 'gitlab', ...gl }, projectId), (rows) => {
        this.acceptMrs(team, state, sourceKey, rows, now)
      }))
    }
    const jobSources = typeof this.read.jobs === 'function'
      ? (config.jobs ?? []).filter((source) => due(sourceKeyOf(source)))
      : []
    if (jobSources.length > 0) work.push((async () => {
      let ledger = []
      let ledgerReady = false
      if (config.ledger) await run('ledger', () => this.read.ledger(config.ledger, 0), (rows) => { ledger = rows; ledgerReady = true }, true)
      const links = associations(team, ledger, { infer: !config.ledger })
      const authoritative = Boolean(config.ledger) && ledgerReady
      const jobs = state.jobs ??= {}
      await Promise.all(jobSources.map((source) => {
        const key = sourceKeyOf(source)
        const sourceId = String(source.id ?? source.name ?? source.user ?? 'default')
        state.deferred ??= {}
        const ids = new Set(state.deferred[key] ?? [])
        for (const job of Object.values(jobs)) if (job.sourceKey === key && !terminal(job)) ids.add(job.first)
        for (const row of [...ledger].reverse()) {
          if ((row.source === null || row.source === sourceId) && row.at !== null && row.at >= now - 2 * DAY && !jobs[row.id] && (row.number || row.mr)) {
            ids.add(row.id)
          }
        }
        const samples = [...ids].filter((id) => team.tasks[links.get(id)?.taskId ?? jobs[id]?.taskId]?.status === 'doing')
          .sort((a, b) => (jobs[a]?.sampledAt ?? 0) - (jobs[b]?.sampledAt ?? 0))
        state.latestJob ??= {}
        return run(key, () => this.read.jobs(source, [...ids].slice(0, 200), samples.slice(0, 50), state.latestJob[key]), (result) => {
          this.acceptJobs(team, state, source, links, result, now, sources[key]?.okAt, authoritative)
          state.deferred[key] = [...ids].slice(200).concat(result.deferred ?? [])
          if (result.newest) state.latestJob[key] = result.newest
          if (result.truncated || ids.size > 200) this.owner.signal(team, 'coverage:' + key, 'source', now, { problem: key + ' reached its read bound; verify missing jobs' })
          else delete state.items['coverage:' + key]
        })
      }))
    })())
    if (!work.length) return
    const refresh = Promise.all(work)
      .then(() => { if (current()) this.rt.notify() })
      .catch(() => this.rt.logger?.warn?.('team source refresh failed'))
      .finally(() => this.inFlight.delete(team.id))
    this.inFlight.set(team.id, refresh)
    return refresh
  }

  acceptMrs(team, state, sourceKey, rows, now) {
    const candidates = state.candidates ??= {}
    const known = new Set(trackedMergeRequests(team).map((mr) => mr.url))
    const found = new Set()
    for (const row of rows) {
      if (known.has(row.url) || this.rt.store.isRemovedMergeRequest(team, row.url)) continue
      const key = 'candidate:' + sourceKey + ':' + row.url.split('/').pop()
      found.add(key)
      const prior = candidates[key]
      candidates[key] = { ...row, sourceKey }
      if (prior ? prior.headSha !== row.headSha : row.createdAt >= now - DAY || state.sources[sourceKey]?.okAt) {
        this.owner.signal(team, key, 'candidate', now, { problem: 'Verify PR/MR ownership: ' + row.url + (row.headSha ? ' · ' + row.headSha : ''), candidate: row })
      }
    }
    for (const [key, row] of Object.entries(candidates)) {
      if (row.sourceKey !== sourceKey || found.has(key)) continue
      delete candidates[key]
      delete state.items[key]
    }
  }

  reconcileLinks(team, state, source, links) {
    const key = sourceKeyOf(source)
    for (const job of Object.values(state.jobs ?? {})) {
      if (job.sourceKey !== key) continue
      const link = links.get(job.first ?? job.id) ?? links.get(job.id)
      job.taskId = link?.taskId ?? null
      job.memberId = link?.memberId ?? null
    }
    for (const item of Object.values(state.items ?? {})) {
      if (item.kind !== 'job' || !item.jobId) continue
      const job = state.jobs?.[item.jobId]
      if (!job || job.sourceKey !== key) continue
      item.relatedTaskId = job.taskId
      item.memberId = job.memberId
      item.sessionId = team.tasks[item.relatedTaskId]?.sessionId ?? null
    }
  }

  acceptJobs(team, state, source, links, { rows, unknown = [] }, now, lastCheck, authoritative = false) {
    const sourceKey = sourceKeyOf(source)
    const sourceId = String(source?.id ?? source?.name ?? source?.user ?? 'default')
    if (authoritative) this.reconcileLinks(team, state, source, links)
    for (const row of rows) {
      const first = String(row.first ?? row.id ?? '')
      const id = String(row.id ?? first)
      if (!/^[\w.-]+$/.test(first) || !/^[\w.-]+$/.test(id)) continue
      const prev = state.jobs[first]
      if (prev && prev.sourceKey !== sourceKey) throw new Error('job IDs must be unique across sources')
      if (prev && /^\d+$/.test(prev.id) && /^\d+$/.test(id) && Number(prev.id) > Number(id)) continue
      const link = links.get(first) ?? links.get(id)
      if (link?.source && link.source !== sourceId) continue
      const name = safeName(row.name)
      const created = typeof row.created === 'number' ? row.created : (Date.parse(String(row.created ?? '')) || 0)
      const newlySubmitted = lastCheck && created > lastCheck - 2 * MINUTE
      const inScope = !source.prefixes?.length || source.prefixes.some((prefix) => name.startsWith(prefix))
      if (!prev && !link?.registered && !inScope) continue
      if (!prev && terminal(row) && !newlySubmitted && !(link?.registered && link.taskId)) continue
      const job = {
        ...row,
        id,
        first,
        name,
        source: sourceId,
        sourceKey,
        taskId: authoritative ? link?.taskId ?? null : link?.taskId || prev?.taskId || null,
        memberId: authoritative ? link?.memberId ?? null : link?.memberId || prev?.memberId || null,
      }
      const changed = !prev || prev.unverified || prev.id !== id || prev.worker !== job.worker || prev.chain !== job.chain || prev.queue !== job.queue || prev.taskId !== job.taskId
      const ended = row.ended ? (typeof row.ended === 'number' ? row.ended : Date.parse(String(row.ended))) : 0
      job.changedAt = prev ? (changed ? now : prev.changedAt) : ended || created || now
      const old = prev?.id === id ? prev.progress : null
      job.sampledAt = Object.hasOwn(row, 'progress') ? now : prev?.sampledAt
      const point = row.progress
      if (!point && old) job.progress = old
      const advanced = point && (!old || old.stage !== point.stage || point.percent > old.percent || point.done > old.done)
      if (advanced) {
        const at = point.at ? (typeof point.at === 'number' ? point.at : Date.parse(String(point.at))) : 0
        job.changedAt = Math.max(job.changedAt, at && at <= now ? at : now)
      }
      state.jobs[first] = job
      const milestone = advanced && old && (old.stage !== point.stage || Math.floor(point.percent / 25) > Math.floor(old.percent / 25))
      const stalled = job.worker === 'running' && job.progress && job.progress.percent < 100 && now - job.changedAt > 30 * MINUTE
      if (!changed && !milestone && !stalled && !prev?.stalled) continue
      job.stalled = Boolean(stalled)
      if (prev?.stalled && job.stalled && !changed) continue
      const task = team.tasks[job.taskId]
      if (task?.status === 'done') continue
      const text = 'Job ' + (first === id ? id : first + ' → ' + id) + ' · ' + name + ' · ' + job.chain + ' / ' + job.worker
        + (job.progress && !terminal(job) ? ' · ' + job.progress.stage + ' ' + job.progress.percent + '%' : '')
        + (stalled ? ' · stalled for over 30 minutes without progress' : '')
      const unseen = task && job.changedAt > (task.leadSummary?.at ?? task.statusAt)
      const briefing = [task?.leadSummary?.deployment, task?.leadSummary?.progress, task?.leadSummary?.next].join(' ')
      const attention = terminal(job) && job.worker !== 'succeeded' && task?.status === 'doing'
        && new RegExp('\\b(' + first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '|' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')\\b').test(briefing)
      if (prev || newlySubmitted || unseen || attention || stalled) {
        if (task) this.owner.evidence(team, task, 'job:' + first, text, now)
        this.owner.signal(team, 'job:' + first, 'job', now, {
          memberId: job.memberId, relatedTaskId: job.taskId, jobId: first, problem: text,
        })
      }
    }
    for (const id of unknown) {
      const job = state.jobs[id]
      if (job && job.sourceKey === sourceKey) {
        job.unverified = true
        this.owner.signal(team, 'job:' + id, 'job', now, {
          memberId: job.memberId, relatedTaskId: job.taskId, jobId: id, problem: 'Job ' + id + ' could not be verified; do not infer failure or retry automatically',
        })
      } else if (!job && links.get(id)?.registered) {
        const link = links.get(id)
        this.owner.signal(team, 'job:' + id, 'job', now, {
          memberId: link.memberId, relatedTaskId: link.taskId, jobId: id, problem: 'Ledger job ' + id + ' could not be verified; check source and job status',
        })
      }
    }
    for (const [id, job] of Object.entries(state.jobs)) {
      if (job.sourceKey === sourceKey && terminal(job) && now - job.changedAt > 3 * DAY && !state.items['job:' + id]) delete state.jobs[id]
    }
  }
}
