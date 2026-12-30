/**
 * Authenticated Host API for the team panel.
 *
 * The browser polls one snapshot endpoint while its page is open. Team
 * sessions are conversation threads; a member may participate in many of them,
 * and each participation owns one native DSH Session. The snapshot also carries
 * the team workspaces, the task board and best-effort native workspace
 * suggestions.
 */
import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import { opendir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { trackedMergeRequests } from './mr-links.js'
import { Terminal as HeadlessTerminal } from './xterm-headless.js'
import manifest from '../package.json' with { type: 'json' }
import { briefing } from './task-progress.js'
import { TASK_DESCRIPTION_LIMIT } from './store.js'
import { serveReader } from './reader-page.js'
import { canVerifyDocuments, readDocument } from './document.js'
import { FILE_LIMITS, appendMemberEntry, compressMemberMemory, deleteMemberEntry, describeMemberFiles, listMemberMemoryScopes, memberFileSizes, readMemberText, writeMemberEntry, writeMemberText } from './memory.js'

const API_PREFIX = '/team/api'
const MAX_BODY = 1024 * 1024
// Snapshot reads cover whole files (same caps as writes) so editing a member file
// from the panel can never save back a head-clipped copy and drop the tail.
const SNAPSHOT_MEMORY = FILE_LIMITS.memory
const SNAPSHOT_SKILLS = FILE_LIMITS.skills
const SNAPSHOT_MESSAGES = 120
const PROBE_COMPAT_WAIT_MS = 3000
const FILE_SIZE_CACHE_MS = 2000
const LITE_ALERT_DETAIL = 200
const LITE_TASK_DESCRIPTION = 400
const MAX_LONG_POLL_MS = 25_000
const DEFAULT_SEND_GRACE_MS = 50

function clip(value, limit) {
  const text = value === undefined || value === null ? '' : String(value)
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

function json(response, status, value) {
  if (response.writableEnded || response.destroyed) return
  try {
    const body = JSON.stringify(value)
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    response.end(body)
  } catch {
    try {
      response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
      response.end('{"ok":false,"error":"response serialization failed"}')
    } catch {
      /* response already gone */
    }
  }
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('request body is too large'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve(text.length === 0 ? {} : JSON.parse(text))
      } catch {
        reject(new Error('request body must be a JSON object'))
      }
    })
    request.on('error', reject)
  })
}

export function createTeamApi({ ctx, store, runtime, dataDir, logger, checkMergeRequest = null }) {
  // A random epoch distinguishes this host lifetime from a reloaded plugin:
  // revisions restart at zero, so clients must not discard snapshots merely
  // because they are lower than a previous process's revision.
  const epoch = randomUUID()
  let revision = 0
  const terminalsByTeam = new Map()
  let catalogCache = null
  const sendGraceMs = Number(process.env.DSH_TEAM_SEND_GRACE_MS) >= 0 && process.env.DSH_TEAM_SEND_GRACE_MS !== undefined && process.env.DSH_TEAM_SEND_GRACE_MS !== '' ? Number(process.env.DSH_TEAM_SEND_GRACE_MS) : DEFAULT_SEND_GRACE_MS
  // Set while a lite snapshot is being built so member builders skip file reads.
  let liteBuild = false
  let catalogAt = 0
  // Long-poll requests parked until the next revision.
  const revisionWaiters = new Set()
  /**
   * Bump the snapshot revision. Runtime-only changes (turn activity, health,
   * notifications) pass `persist: false`: store mutations persist themselves,
   * and rewriting the multi-MB state file for every streamed event was the
   * dominant disk load while members ran.
   */
  const touch = (options = {}) => {
    revision += 1
    if (options.persist !== false) store.persistSoon()
    for (const wake of [...revisionWaiters]) wake()
    return revision
  }

  /**
   * Wait up to `ms` for a revision change; resolves early when the client goes
   * away. Listens on the response: an IncomingMessage emits 'close' as soon
   * as its (empty) body is consumed, which would end every long poll at once.
   */
  function waitForRevision(response, rev, ms) {
    return new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        revisionWaiters.delete(finish)
        response.off?.('close', finish)
        resolve()
      }
      const timer = setTimeout(finish, ms)
      revisionWaiters.add(finish)
      response.once?.('close', finish)
      if (revision !== rev) finish()
    })
  }

  /**
   * Latest activity of one member across every session it takes part in. The
   * member list shows all team members, so looking only at the active session
   * would leave most rows blank.
   */
  function memberLastActivityOf(team, member) {
    let last = 0
    for (const session of Object.values(team.sessions)) {
      if (!Array.isArray(session.participantIds) || !session.participantIds.includes(member.id)) continue
      last = Math.max(last, runtime.memberLastActivity(team, session, member, runtime.nativeSessionId(team, session, member)))
      for (const [threadId, thread] of Object.entries(session.threads ?? {})) {
        if (thread?.participantSessions?.[member.id] === undefined) continue
        const nativeId = runtime.nativeSessionId(team, session, member, threadId)
        if (nativeId !== null) last = Math.max(last, runtime.memberLastActivity(team, session, member, nativeId))
      }
    }
    return last
  }

  function memberSnapshot(team, member, session = null) {
    const nativeSessions = runtime.nativeSessions(team, member, liteBuild ? { maxArchivedSecondary: 20 } : {})
    const status = runtime.memberStatus(team, member, nativeSessions)
    return {
      id: member.id,
      name: member.name,
      formerNames: member.formerNames,
      provider: member.provider,
      backend: runtime.isCodexMember(member) ? 'codex' : 'native',
      // A Codex member has no DSH model route; hide a stale model left from a
      // previous provider so the member list does not show a misleading label.
      model: runtime.isCodexMember(member) ? '' : member.model,
      reasoningEffort: member.reasoningEffort ?? '',
      prompt: member.prompt,
      leader: team.leaderId === member.id,
      sessionCount: store.memberSessionCount(team, member.id),
      nativeSessions,
      backgroundJobs: runtime.backgroundJobCount(team, member, nativeSessions),
      taskCounts: store.memberTaskCounts(team, member.id),
      status,
      health: runtime.memberHealth(team, session, member),
      modelHealth: runtime.lookupModelHealth(member),
      running: status === 'running',
      lastError: typeof member.lastFailureText === 'string' ? member.lastFailureText : '',
      lastText: '',
      lastAt: 0,
      // Feed messages or the member's own turn activity, whichever is later.
      lastActivityAt: memberLastActivityOf(team, member),
      ...memberLifecycleFields(team, member),
      // Lite snapshots skip the file reads; liteSnapshot adds byte counters.
      memory: liteBuild ? undefined : clip(readMemberText(dataDir, team.id, member.id, 'memory', session?.id ?? null), SNAPSHOT_MEMORY),
      skills: liteBuild ? undefined : clip(readMemberText(dataDir, team.id, member.id, 'skills'), SNAPSHOT_SKILLS),
    }
  }

  /** Additive member fields owned by the lifecycle/task track (also used by the lite shape). */
  function memberLifecycleFields(team, member) {
    return {
      role: member.role ?? '',
      responsibilities: member.responsibilities ?? '',
      primarySessionIds: runtime.primarySessionIds(team, member),
      currentTask: currentTaskOf(team, member),
      openTaskCount: Object.values(team.tasks).filter((task) => task.assigneeId === member.id && task.status !== 'done').length,
    }
  }

  function currentTaskOf(team, member) {
    const task = store.currentTask(team, member.id)
    return task === null ? null : { id: task.id, number: task.number, title: task.title, status: task.status, since: task.statusAt ?? task.updatedAt }
  }

  /** Additive task fields: progress, merge history and linked MRs. */
  function taskLifecycleFields(task) {
    const team = store.allTeams().find((entry) => entry.tasks[task.id] === task) ?? null
    const last = team === null ? null : store.taskLastUpdate(team, task)
    const state = team?.followUpState
    return {
      liveJobs: Object.values(state?.jobs ?? {}).filter((job) => job.taskId === task.id && job.chain !== 'finished')
        .sort((left, right) => right.changedAt - left.changedAt).slice(0, 5).map((job) => {
          const sourceKey = job.sourceKey ?? ('jobs:' + (job.source ?? job.user ?? 'default'))
          return {
            id: job.id, worker: job.worker, at: state.sources?.[sourceKey]?.okAt,
            unverified: job.unverified || Boolean(state.sources?.[sourceKey]?.failures), progress: job.progress,
          }
        }),
      statusAt: task.statusAt ?? task.updatedAt,
      lastUpdate: last === null ? null : { at: last.at, actor: last.actor, actorName: last.actorName, kind: last.kind, text: clip(last.text, 120) },
      mergedFrom: Array.isArray(task.mergedFrom) ? task.mergedFrom : [],
      mrIds: team === null ? [] : team.mergeRequestOrder.filter((mrId) => team.mergeRequests[mrId]?.taskId === task.id),
      logCount: (Array.isArray(task.log) ? task.log.length : 0) + (Number(task.logArchived) || 0),
    }
  }

  function teamLifecycleFields(team) {
    return {
      followUpEnabled: runtime.followUps?.config[team.id]?.enabled === true,
      removedMembers: Object.entries(team.removedMembers ?? {}).map(([id, removed]) => ({ id, name: removed.name, removedAt: removed.removedAt })),
      removedMemberSessions: store.removedMemberSessions(team, 50),
    }
  }

  /**
   * Native Session registry and task-board actions. Returns undefined for any
   * other action so handleAction falls through to its own chain.
   */
  async function handleLifecycleAction(action, payload, team) {
    const memberId = typeof payload?.memberId === 'string' ? payload.memberId : ''
    const nativeSessionId = typeof payload?.nativeSessionId === 'string' ? payload.nativeSessionId : ''
    if (action === 'setMemberSessionRole') {
      if (team === null) throw new Error('team not found')
      if (payload?.role !== 'primary') throw new Error('only role "primary" can be set')
      const result = await runtime.setMemberSessionPrimary(team, requireMember(team.id, memberId), nativeSessionId)
      touch()
      return result
    }
    if (action === 'archiveMemberSession') {
      if (team === null) throw new Error('team not found')
      // Removed members keep their registry rows, so their Sessions can still
      // be restored or archived here.
      if (team.members[memberId] === undefined && team.removedMembers?.[memberId] === undefined) throw new Error('member not found')
      const result = await runtime.setMemberSessionArchived(team, memberId, nativeSessionId, payload?.archived !== false)
      touch()
      return result
    }
    if (action === 'restoreRemovedMemberSession' || action === 'dismissRemovedMemberSession') {
      if (team === null) throw new Error('team not found')
      if (nativeSessionId === '') throw new Error('native session id is required')
      const result = action === 'restoreRemovedMemberSession'
        ? await runtime.restoreRemovedMemberSession(team, nativeSessionId)
        : runtime.dismissRemovedMemberSession(team, nativeSessionId)
      touch()
      return result
    }
    if (action === 'adoptOrphanTeamSessions' || action === 'archiveOrphanSessions') {
      if (team === null) throw new Error('team not found')
      const result = action === 'adoptOrphanTeamSessions' ? await runtime.adoptOrphanTeamSessions(team) : await runtime.archiveOrphanSessions(team)
      touch()
      return result
    }
    if (action === 'confirmTasks') {
      if (team === null) throw new Error('team not found')
      const confirmed = store.confirmTasks(team.id, Array.isArray(payload?.taskIds) ? payload.taskIds.filter((id) => typeof id === 'string') : [])
      await store.flush()
      touch()
      return { ok: true, confirmed }
    }
    if (action === 'getTask') {
      if (team === null) throw new Error('team not found')
      const task = team.tasks[typeof payload?.taskId === 'string' ? payload.taskId : ''] ?? store.findTask(team, payload?.taskId)
      if (task === null || task === undefined) throw new Error('task not found')
      return { ok: true, task: { ...taskSnapshot(task), log: Array.isArray(task.log) ? task.log : [], logArchived: Number(task.logArchived) || 0 } }
    }
    if (action === 'adoptNativeSession') {
      if (team === null) throw new Error('team not found')
      const session = requireSession(team.id, typeof payload?.sessionId === 'string' ? payload.sessionId : '')
      const result = runtime.adoptNativeSession(team, session, requireMember(team.id, memberId), nativeSessionId)
      touch()
      return { ok: true, nativeSessionId: result.nativeSessionId }
    }
    return undefined
  }

  function snapshotActivity(items) {
    if (!Array.isArray(items) || items.length === 0) return []
    return items.map((item) => {
      if (item === null || typeof item !== 'object' || item.callId === undefined) return item
      const { callId: _callId, ...rest } = item
      return rest
    })
  }

  function sessionSnapshot(team, session) {
    const isActive = session.id === team.activeSessionId
    const participants = session.participantIds.map((memberId) => {
      const member = team.members[memberId]
      if (member === undefined) return null
      const state = runtime.participantState(team, session, member)
      return {
        memberId: member.id,
        name: member.name,
        provider: member.provider,
        backend: runtime.isCodexMember(member) ? 'codex' : 'native',
        model: runtime.isCodexMember(member) ? '' : member.model,
        status: state.status,
        health: runtime.memberHealth(team, session, member),
        running: state.running,
        lastText: state.lastText,
        lastAt: state.lastAt,
        activity: isActive ? snapshotActivity(state.activity) : [],
        nativeSessionId: state.nativeSessionId,
      }
    }).filter(Boolean)
    const activeMessages = isActive
      ? session.messages.filter((message) => message.threadId === undefined || message.threadId === null).slice(-SNAPSHOT_MESSAGES)
      : []
    return {
      id: session.id,
      title: session.title,
      createdAt: session.createdAt,
      coordinatorId: session.coordinatorId,
      participantIds: [...session.participantIds],
      participants,
      threads: runtime.threadsOf(team, session),
      workspaceId: session.workspaceId ?? null,
      workspaceIds: Array.isArray(session.workspaceIds) ? [...session.workspaceIds] : [],
      workspacePath: session.workspacePath ?? null,
      archived: session.archived === true,
      archivedAt: session.archivedAt ?? null,
      taskCount: store.sessionTaskCount(team, session.id),
      // Full messages only travel for the active session; the session list still
      // needs a count for every card.
      messageCount: session.messages.length,
      // Changes whenever the default feed changes; a lite poll that already
      // holds this version can skip the messages (see `feed` on /state).
      feedVersion: store.feedVersion(session.id),
      // The conversation feed only renders the default conversation. Thread
      // replies are fetched per thread; taking the last N rows of the combined
      // list would let a busy thread hide the whole main timeline.
      messages: activeMessages,
      // Read marks travel with the feed: they are user-level, shared by every
      // browser, and the window keeps the payload proportional to the feed.
      readIds: readIdsOf(team, activeMessages),
    }
  }

  function readIdsOf(team, messages) {
    const marks = team.readMarks ?? {}
    return messages.filter((message) => marks[message.id] !== undefined).map((message) => message.id)
  }

  function workspaceSnapshot(workspace) {
    return {
      id: workspace.id,
      name: workspace.name,
      path: workspace.path,
      createdAt: workspace.createdAt,
    }
  }

  function taskSnapshot(task) {
    return {
      id: task.id,
      title: task.title,
      description: task.description,
      status: task.status,
      priority: task.priority,
      assigneeId: task.assigneeId,
      collaboratorIds: Array.isArray(task.collaboratorIds) ? task.collaboratorIds : [],
      sessionId: task.sessionId,
      workspaceId: task.workspaceId,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      completedAt: task.completedAt,
      completedBy: task.completedBy ?? null,
      formerAssigneeId: task.formerAssigneeId ?? null,
      number: task.number,
      origin: task.origin ?? 'manual',
      sourceMessageId: task.sourceMessageId ?? null,
      userFields: Array.isArray(task.userFields) ? task.userFields : [],
      userEditedAt: task.userEditedAt ?? null,
      result: task.result,
      leadSummary: briefing(task),
      ...taskLifecycleFields(task),
    }
  }

  function mergeRequestSnapshot(mr) {
    return {
      id: mr.id,
      title: mr.title,
      url: mr.url,
      sourceBranch: mr.sourceBranch,
      targetBranch: mr.targetBranch,
      status: mr.status,
      authorId: mr.authorId,
      reviewers: Array.isArray(mr.reviewers) ? mr.reviewers : [],
      taskId: mr.taskId,
      sessionId: mr.sessionId,
      createdAt: mr.createdAt,
      updatedAt: mr.updatedAt,
      mergedAt: mr.mergedAt,
    }
  }

  /**
   * Native workspaces are only suggestions for "add workspace"; discovery is
   * best effort so a missing or failing workspaceRegistry never breaks the
   * state endpoint.
   */
  function nativeWorkspaces() {
    try {
      const registry = ctx.get('workspaceRegistry')
      if (registry === undefined || registry === null || typeof registry.list !== 'function') return []
      const listed = registry.list()
      if (!Array.isArray(listed)) return []
      const suggestions = new Map()
      const environments = registry.environments
      for (const entry of listed) {
        if (!entry || typeof entry !== 'object') continue
        // A single Host workspace can expose several directory resources.
        const envId = entry.defaultEnvironmentId
        const paths = []
        if (envId && environments) {
          try {
            const resources = environments.get?.(envId)?.resources
            if (Array.isArray(resources)) {
              for (const resource of resources) {
                if (resource?.kind && resource.kind !== 'dir') continue
                if (typeof resource?.path === 'string' && resource.path) paths.push(resource.path)
              }
            }
          } catch { /* The main directory can still be available. */ }
          if (!paths.length) {
            try {
              const path = environments.mainDirectory?.(envId)
              if (typeof path === 'string' && path) paths.push(path)
            } catch { /* Skip an unavailable environment without losing the rest. */ }
          }
        }
        if (!paths.length && typeof entry.path === 'string' && entry.path) paths.push(entry.path)
        const title = typeof entry.title === 'string' ? entry.title.trim() : ''
        paths.forEach((path, index) => {
          if (suggestions.has(path)) return
          const id = index === 0 ? entry.id || path : `${entry.id || envId}:${path}`
          const name = !title ? path : index === 0 ? title : `${title} (${basename(path) || path})`
          suggestions.set(path, { id, name, path })
        })
      }
      return [...suggestions.values()]
    } catch {
      return []
    }
  }

  /**
   * `shape: 'lite'` is the full snapshot minus bulky per-poll payload: member
   * memory/skills texts become byte counters and task descriptions are
   * clipped (`getTask` returns the full text). Everything else is identical,
   * so fields added to the full builders automatically reach lite clients.
   */
  function buildSnapshot(options = {}) {
    if (options.shape !== 'lite') return buildFullSnapshot()
    liteBuild = true
    let snapshot
    try {
      snapshot = buildFullSnapshot()
    } finally {
      liteBuild = false
    }
    return liteSnapshot(snapshot, parseFeed(options.feed))
  }

  /** `feed=<sessionId>:<feedVersion>` names the feed the client already holds. */
  function parseFeed(value) {
    if (typeof value !== 'string') return null
    const cut = value.lastIndexOf(':')
    if (cut <= 0 || cut === value.length - 1) return null
    return { sessionId: value.slice(0, cut), version: value.slice(cut + 1) }
  }

  // Three stats per member per lite snapshot add up on NFS while the client
  // long-polls; a short cache is enough, and panel edits invalidate it.
  const fileSizeCache = new Map()
  function cachedMemberFileSizes(teamId, memberId, sessionId) {
    const key = `${teamId}\u0000${memberId}\u0000${sessionId ?? ''}`
    const cached = fileSizeCache.get(key)
    if (cached !== undefined && Date.now() - cached.at < FILE_SIZE_CACHE_MS) return cached.sizes
    const sizes = memberFileSizes(dataDir, teamId, memberId, sessionId)
    fileSizeCache.set(key, { at: Date.now(), sizes })
    return sizes
  }

  function liteSnapshot(snapshot, feed = null) {
    for (const team of snapshot.teams) {
      // Activity ticks bump the revision without touching the feed; the
      // active session's messages are most of the lite payload, so they are
      // skipped when the client already holds the current version.
      if (feed !== null) {
        const active = team.sessions.find((session) => session.id === team.activeSessionId && session.id === feed.sessionId)
        if (active !== undefined && active.feedVersion === feed.version) {
          active.messages = []
          active.messagesOmitted = true
        }
      }
      for (const member of team.members) {
        delete member.memory
        delete member.skills
        if (Array.isArray(member.nativeSessions) && member.nativeSessions.length > 20) {
          const kept = []
          const archivedSecondary = []
          for (const entry of member.nativeSessions) {
            if (entry.role === 'secondary' && entry.archived === true && entry.running !== true && entry.status !== 'running' && !(entry.jobs > 0)) {
              archivedSecondary.push(entry)
            } else {
              kept.push(entry)
            }
          }
          if (archivedSecondary.length > 20) {
            archivedSecondary.sort((left, right) => (right.supersededAt ?? right.createdAt ?? 0) - (left.supersededAt ?? left.createdAt ?? 0))
            member.nativeSessions = [...kept, ...archivedSecondary.slice(0, 20)]
          }
        }
        const sizes = cachedMemberFileSizes(team.id, member.id, team.activeSessionId ?? null)
        member.files = { memoryBytes: sizes.memory, skillsBytes: sizes.skills, archiveBytes: sizes.archive, mtime: sizes.mtime }
      }
      // Alert details can hold whole stack traces; the list only needs a line.
      if (Array.isArray(team.supervisor?.alerts)) {
        team.supervisor.alerts = team.supervisor.alerts.map((alert) => ({ ...alert, detail: clip(alert.detail, LITE_ALERT_DETAIL) }))
      }
      for (const task of team.tasks) {
        const description = typeof task.description === 'string' ? task.description : ''
        task.descriptionLength = description.length
        if (description.length > LITE_TASK_DESCRIPTION) task.description = `${description.slice(0, LITE_TASK_DESCRIPTION - 1)}…`
      }
    }
    snapshot.shape = 'lite'
    return snapshot
  }

  function buildFullSnapshot() {
    // Discovery runs once per poll instead of once per team.
    const discoveredWorkspaces = nativeWorkspaces()
    const teams = store.allTeams().map((team) => {
      const members = team.memberOrder.map((memberId) => team.members[memberId]).filter(Boolean).map((member) => memberSnapshot(team, member, team.sessions[team.activeSessionId] ?? null))
      const memberStatusById = new Map(members.map((entry) => [entry.id, entry.status]))
      return {
        id: team.id,
        name: team.name,
        cwd: team.cwd,
        createdAt: team.createdAt,
        leaderId: team.leaderId,
        approvalReviewerId: runtime.securityReviewer(team)?.id ?? null,
        activeSessionId: team.activeSessionId,
        activeWorkspaceId: team.activeWorkspaceId,
        workspaces: team.workspaceOrder.map((workspaceId) => team.workspaces[workspaceId]).filter(Boolean).map(workspaceSnapshot),
        nativeWorkspaces: discoveredWorkspaces,
        members,
        sessions: team.sessionOrder.map((sessionId) => team.sessions[sessionId]).filter(Boolean).map((session) => sessionSnapshot(team, session)),
        tasks: team.taskOrder.map((taskId) => team.tasks[taskId]).filter(Boolean).map(taskSnapshot),
        taskCounts: store.taskCounts(team),
        notepad: team.notepad ?? [],
        supervisor: runtime.supervisionOf(team, memberStatusById),
        mergeRequests: trackedMergeRequests(team).map(mergeRequestSnapshot),
        notifications: runtime.notificationsOf(team.id),
        approvals: runtime.approvalsOf(team.id),
        questions: runtime.questionsOf(team.id),
        ...teamLifecycleFields(team),
      }
    })
    const selection = runtime.defaultSelection()
    return {
      ok: true,
      pluginVersion: manifest.version,
      taskDescriptionLimit: TASK_DESCRIPTION_LIMIT,
      rev: revision,
      epoch,
      at: Date.now(),
      activeTeamId: store.state.activeTeamId,
      teams,
      defaults: {
        provider: selection.provider,
        model: selection.model,
        cwd: store.defaultCwd,
      },
    }
  }

  async function buildCatalog() {
    if (catalogCache !== null && Date.now() - catalogAt < 60_000) return catalogCache
    try {
      const llm = ctx.get('llm')
      if (llm === undefined || llm === null || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') {
        return { ok: false, error: 'the native llm catalog is unavailable', providers: [] }
      }
      const providers = await llm.listProviders()
      const result = []
      for (const provider of Array.isArray(providers) ? providers : []) {
        if (provider === null || provider === undefined || typeof provider.id !== 'string') continue
        let models = []
        try {
          const listed = await llm.listModels(provider.id)
          const entries = (Array.isArray(listed) ? listed : []).filter((model) => model !== null && model !== undefined)
          for (const model of entries) {
            const id = String(model.id ?? '')
            if (id.length === 0) continue
            let reasoning = model.reasoning
            if ((reasoning === undefined || reasoning === null) && typeof llm.resolveModelInfo === 'function') {
              try {
                reasoning = (await llm.resolveModelInfo(provider.id, id))?.reasoning
              } catch {
                reasoning = undefined
              }
            }
            const efforts = Array.isArray(reasoning?.efforts)
              ? reasoning.efforts.map((effort) => String(effort?.id ?? effort)).filter(Boolean)
              : []
            models.push({
              id,
              name: typeof model.name === 'string' ? model.name : id,
              efforts,
              defaultEffort: reasoning?.defaultEffort === undefined ? null : String(reasoning.defaultEffort),
            })
          }
        } catch {
          models = []
        }
        result.push({ id: provider.id, name: typeof provider.name === 'string' ? provider.name : provider.id, models })
      }
      catalogCache = { ok: true, at: Date.now(), providers: result }
      catalogAt = Date.now()
      return catalogCache
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error), providers: [] }
    }
  }

  function requireSession(teamId, sessionId) {
    const session = store.session(teamId, sessionId)
    if (session === null) throw new Error('team session not found')
    return session
  }

  function requireMember(teamId, memberId) {
    const member = store.member(teamId, memberId)
    if (member === null) throw new Error('member not found')
    return member
  }

  async function validateReasoningEffort(provider, model, effort) {
    const value = typeof effort === 'string' ? effort.trim() : ''
    if (value === '' || typeof provider !== 'string' || typeof model !== 'string' || provider === '' || model === '') return
    try {
      const llm = ctx.get('llm')
      if (llm === undefined || llm === null || typeof llm.resolveModelInfo !== 'function') return
      const info = await llm.resolveModelInfo(provider, model)
      const efforts = Array.isArray(info?.reasoning?.efforts)
        ? info.reasoning.efforts.map((entry) => String(entry?.id ?? entry)).filter(Boolean)
        : []
      if (efforts.length > 0 && !efforts.includes(value)) throw new Error(`model ${provider}/${model} does not support reasoning effort "${value}"; available: ${efforts.join(', ')}`)
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('model ')) throw error
      // Catalog failures must not make an otherwise valid member edit unusable.
    }
  }

  function terminalService() {
    const subprocess = ctx.get('subprocess')
    if (subprocess === undefined || subprocess === null || typeof subprocess.spawnTerminal !== 'function') {
      throw new Error('the native PTY service is unavailable')
    }
    return subprocess
  }

  function terminalShellPath() {
    return process.env.SHELL || '/bin/bash'
  }

  /**
   * Encode one xterm cell style. Palette and RGB colors stay separate so the
   * browser can use the same 256-color palette as the native terminal.
   */
  function terminalCellStyle(cell) {
    const style = {}
    if (cell.isFgPalette()) style.fg = cell.getFgColor()
    else if (cell.isFgRGB()) { style.fg = cell.getFgColor(); style.fgRgb = true }
    if (cell.isBgPalette()) style.bg = cell.getBgColor()
    else if (cell.isBgRGB()) { style.bg = cell.getBgColor(); style.bgRgb = true }
    if (cell.isBold()) style.bold = true
    if (cell.isItalic()) style.italic = true
    if (cell.isUnderline()) style.underline = true
    if (cell.isInverse()) style.inverse = true
    if (cell.isDim()) style.dim = true
    if (cell.isStrikethrough()) style.strikethrough = true
    return style
  }

  /** Build styled runs for one buffer line and intern their styles by screen. */
  function terminalLineData(bufferLine, styleIds, styles, keepColumns = 0) {
    const runs = []
    if (bufferLine !== undefined && bufferLine !== null) {
      for (let x = 0; x < bufferLine.length; x += 1) {
        const cell = bufferLine.getCell(x)
        if (cell === null || cell === undefined) continue
        const chars = cell.getChars()
        if (chars === '') continue
        const style = terminalCellStyle(cell)
        const key = JSON.stringify(style)
        let styleIndex = styleIds.get(key)
        if (styleIndex === undefined) {
          styleIndex = styles.length
          styleIds.set(key, styleIndex)
          styles.push(style)
        }
        const previous = runs[runs.length - 1]
        if (previous !== undefined && previous[1] === styleIndex) previous[0] += chars
        else runs.push([chars, styleIndex])
        if (cell.getWidth() > 1) x += cell.getWidth() - 1
      }
    }
    // Trim trailing blanks for compact rows, but keep everything through the
    // cursor column. Otherwise a just-typed space disappears from an
    // interactive prompt (the cursor is then clamped before it).
    let total = runs.reduce((length, run) => length + run[0].length, 0)
    let excess = Math.max(0, total - Math.max(0, Number(keepColumns) || 0))
    while (runs.length > 0 && excess > 0) {
      const last = runs[runs.length - 1]
      const spaces = / +$/u.exec(last[0])?.[0].length ?? 0
      if (spaces === 0) break
      const remove = Math.min(excess, spaces)
      last[0] = last[0].slice(0, last[0].length - remove)
      total -= remove
      excess -= remove
      if (last[0] === '') runs.pop()
    }
    const text = runs.map((run) => run[0]).join('')
    return { text, runs }
  }

  /**
   * Render the headless terminal buffer to a compact viewport for the client.
   *
   * `viewTopY` is an absolute buffer line rather than a distance from the
   * bottom. Keeping the absolute anchor means new output appends below a
   * user-scrolled viewport instead of pulling it back to the bottom.
   */
  function terminalScreen(record) {
    const buffer = record.terminal.buffer.active
    if (record.bufferType !== buffer.type) {
      record.bufferType = buffer.type
      record.viewTopY = null
      record.lastBaseY = null
    }
    const baseY = buffer.baseY
    if (record.viewTopY === null || record.viewTopY === undefined
      || record.lastBaseY === null || record.lastBaseY === undefined
      || record.viewTopY >= record.lastBaseY) {
      record.viewTopY = baseY
    }
    record.viewTopY = Math.max(0, Math.min(record.viewTopY, baseY))
    record.lastBaseY = baseY
    const lines = []
    const styles = []
    const styleIds = new Map()
    const cursorRow = baseY + buffer.cursorY - record.viewTopY
    for (let index = 0; index < record.rows; index += 1) {
      const keepColumns = index === cursorRow ? Math.max(0, buffer.cursorX + 1) : 0
      lines.push(terminalLineData(buffer.getLine(record.viewTopY + index), styleIds, styles, keepColumns))
    }
    return {
      lines,
      styles,
      cursorRow: cursorRow >= 0 && cursorRow < record.rows ? cursorRow : -1,
      cursorX: Math.max(0, Math.min(record.cols - 1, buffer.cursorX)),
      cols: record.cols,
      rows: record.rows,
      version: record.version,
      status: record.status,
      scrollTop: record.viewTopY,
      scrollback: baseY,
      bufferType: buffer.type,
    }
  }

  function scrollTerminal(record, lines) {
    const buffer = record.terminal.buffer.active
    const amount = Number(lines)
    if (!Number.isSafeInteger(amount) || amount === 0) return terminalScreen(record)
    const baseY = buffer.baseY
    const current = record.viewTopY === null || record.viewTopY === undefined ? baseY : record.viewTopY
    record.viewTopY = Math.max(0, Math.min(baseY, current + Math.max(-1000, Math.min(1000, amount))))
    record.lastBaseY = baseY
    return terminalScreen(record)
  }

  function teamTerminalState(teamId) {
    let state = terminalsByTeam.get(teamId)
    if (state === undefined) {
      state = { seq: 0, records: new Map(), activeId: null }
      terminalsByTeam.set(teamId, state)
    }
    return state
  }

  function terminalTabs(teamId) {
    const state = terminalsByTeam.get(teamId)
    if (state === undefined) return { activeId: null, tabs: [] }
    return {
      activeId: state.activeId,
      tabs: [...state.records.values()].map((record) => ({ id: record.id, title: record.title, status: record.status, pid: record.pid })),
    }
  }

  async function createTeamTerminal(team, payload, signal) {
    const subprocess = terminalService()
    const workspace = store.activeWorkspace(team)
    const activeSession = store.activeSession(team.id)
    const cwd = activeSession !== null ? store.workspacePath(team, activeSession) : (workspace?.path ?? team.cwd)
    const clamped = (value, fallback, low, high) => {
      const number = Number(value)
      return Number.isSafeInteger(number) ? Math.min(high, Math.max(low, number)) : fallback
    }
    const cols = clamped(payload.cols, 110, 20, 400)
    const rows = clamped(payload.rows, 28, 5, 200)
    const handle = await subprocess.spawnTerminal({
      argv: [terminalShellPath(), '-i'],
      cwd,
      rows,
      cols,
      terminalType: 'xterm-256color',
      graceMs: 5000,
      shellActivity: true,
      signal,
    })
    // Revocation can race allocation. Never publish a terminal opened for an expired Peer.
    if (signal.aborted) {
      await handle.terminate()
      return
    }
    const terminal = new HeadlessTerminal({ cols, rows, scrollback: 2000, allowProposedApi: true })
    const state = teamTerminalState(team.id)
    state.seq += 1
    const record = {
      id: `team-pty-${handle.pid}-${state.seq}`,
      title: `Terminal ${state.seq}`,
      pid: handle.pid,
      handle,
      terminal,
      cols,
      rows,
      version: 0,
      status: 'running',
      decoder: new StringDecoder('utf8'),
    }
    state.records.set(record.id, record)
    state.activeId = record.id
    handle.output.on('data', (chunk) => {
      try {
        terminal.write(record.decoder.write(chunk), () => { record.version += 1 })
      } catch {
        /* output after terminal disposal is ignored */
      }
    })
    handle.output.on('error', (error) => {
      record.status = 'error'
      try {
        terminal.write(`\r\n[terminal error: ${error instanceof Error ? error.message : String(error)}]`)
      } catch {
        /* terminal already disposed */
      }
    })
    handle.done.then((outcome) => {
      record.status = outcome?.signal !== undefined && outcome?.signal !== null ? 'killed' : 'exited'
    }).catch((error) => {
      record.status = 'error'
      try {
        terminal.write(`\r\n[terminal failed: ${error instanceof Error ? error.message : String(error)}]`)
      } catch {
        /* terminal already disposed */
      }
    })
    return { ok: true, id: record.id, screen: terminalScreen(record), pid: record.pid, ...terminalTabs(team.id) }
  }

  async function openTeamTerminal(team, payload, signal) {
    const state = teamTerminalState(team.id)
    const requested = typeof payload.terminalId === 'string' ? payload.terminalId : ''
    if (requested.length > 0) {
      const record = state.records.get(requested)
      if (record !== undefined) {
        state.activeId = record.id
        return { ok: true, id: record.id, screen: terminalScreen(record), pid: record.pid, ...terminalTabs(team.id) }
      }
    }
    if (payload.create !== true) {
      const active = state.activeId === null ? undefined : state.records.get(state.activeId)
      if (active !== undefined && active.status === 'running') return { ok: true, id: active.id, screen: terminalScreen(active), pid: active.pid, ...terminalTabs(team.id) }
      const fallback = [...state.records.values()].reverse().find((record) => record.status === 'running')
      if (fallback !== undefined) {
        state.activeId = fallback.id
        return { ok: true, id: fallback.id, screen: terminalScreen(fallback), pid: fallback.pid, ...terminalTabs(team.id) }
      }
    }
    return await createTeamTerminal(team, payload, signal)
  }

  function terminalRecord(teamId, terminalId) {
    const state = terminalsByTeam.get(teamId)
    if (state === undefined) throw new Error('terminal is not open')
    const id = typeof terminalId === 'string' && terminalId.length > 0 ? terminalId : state.activeId
    const record = id === null ? undefined : state.records.get(id)
    if (record === undefined) throw new Error('terminal is not open')
    state.activeId = record.id
    return record
  }

  async function closeTeamTerminal(teamId, terminalId) {
    const state = terminalsByTeam.get(teamId)
    if (state === undefined) return
    const id = typeof terminalId === 'string' && terminalId.length > 0 ? terminalId : state.activeId
    const record = id === null ? undefined : state.records.get(id)
    if (record === undefined) return
    state.records.delete(record.id)
    state.activeId = [...state.records.values()].at(-1)?.id ?? null
    try {
      record.terminal.dispose()
    } catch {
      /* already disposed */
    }
    // Termination can wait for the shell to drain; do not block the close
    // response or the terminal tab UI on process quiescence.
    void record.handle.terminate().catch((error) => {
      logger?.warn?.(`team terminal close failed: ${error instanceof Error ? error.message : String(error)}`)
    })
    if (state.records.size === 0) terminalsByTeam.delete(teamId)
  }

  /** Team session whose memory a member-file action addresses (active by default). */
  function memberFileSessionId(team, payload) {
    const wanted = typeof payload?.sessionId === 'string' && payload.sessionId !== '' ? payload.sessionId : team?.activeSessionId
    return typeof wanted === 'string' && team?.sessions?.[wanted] !== undefined ? wanted : null
  }

  async function handleAction(payload, signal) {
    const action = typeof payload?.type === 'string' ? payload.type : ''
    const teamId = typeof payload?.teamId === 'string' ? payload.teamId : ''
    const memberId = typeof payload?.memberId === 'string' ? payload.memberId : ''
    const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : ''
    const taskId = typeof payload?.taskId === 'string' ? payload.taskId : ''
    const workspaceId = typeof payload?.workspaceId === 'string' ? payload.workspaceId : ''
    const team = teamId.length > 0 ? store.team(teamId) : null
    if (teamId.length > 0 && team === null) throw new Error('team not found')

    // Native-conversation resume is deliberately independent from the team
    // panel: it is used by the composer of any native Session window.
    if (action === 'nativeResumeState') {
      return await runtime.nativeResumeState(sessionId)
    }
    if (action === 'nativeResume') {
      return await runtime.resumeNative(sessionId)
    }

    if (action === 'createTeam') {
      const created = store.addTeam({
        name: payload?.name, cwd: payload?.cwd,
        initialMembers: payload?.initialMembers, initialLeader: payload?.initialLeader,
      })
      await runtime.onMembersChanged()
      await runtime.ensureSecurityReviewerSession(created)
      touch()
      return { ok: true, teamId: created.id }
    }
    if (action === 'renameTeam') {
      store.renameTeam(teamId, payload?.name)
      touch()
      return { ok: true }
    }
    if (action === 'setTeamCwd') {
      store.setTeamCwd(teamId, payload?.cwd)
      await runtime.syncTeamWorkspaces(team)
      touch()
      return { ok: true }
    }
    if (action === 'deleteTeam') {
      await runtime.retireTeam(team)
      store.removeTeam(teamId)
      await runtime.onMembersChanged()
      touch()
      return { ok: true }
    }
    if (action === 'setActiveTeam') {
      store.setActiveTeam(teamId)
      runtime.clearTeamNotifications(teamId)
      touch()
      return { ok: true }
    }
    if (action === 'ackNotifications') {
      runtime.clearTeamNotifications(teamId)
      touch()
      return { ok: true, notifications: runtime.notificationsOf(teamId) }
    }
    if (action === 'probeMembers') {
      if (team === null || team === undefined) throw new Error('team not found')
      // Background model-route health check: the button returns at once and the
      // result arrives in `supervisor.lastProbe`; no member is prompted.
      const requestedAt = Date.now()
      const result = runtime.startProbeAll(team, typeof payload?.sessionId === 'string' ? payload.sessionId : null)
      // Old clients (no stateShape) read the counts from this response, so
      // wait a little for the sweep before falling back to the background result.
      if (payload?.stateShape === undefined && runtime.probeRun !== null) {
        let timer = null
        await Promise.race([runtime.probeRun, new Promise((resolve) => { timer = setTimeout(resolve, PROBE_COMPAT_WAIT_MS) })])
        clearTimeout(timer)
        const last = runtime.lastProbeRun
        if (last !== null && last !== undefined && last.teamId === team.id && last.finishedAt >= requestedAt) {
          touch()
          // `sent`/`sentNames` mirror the checked members for clients built
          // before the catalog check replaced the hello probe.
          return { ok: true, background: false, checked: last.checked ?? 0, skipped: last.skipped ?? 0, checkedNames: last.checkedNames ?? [], skippedNames: last.skippedNames ?? [], sent: last.checked ?? 0, sentNames: last.checkedNames ?? [], ...(last.error ? { error: last.error } : {}) }
        }
      }
      touch()
      return { ok: true, background: true, ...result, checked: 0, skipped: 0 }
    }
    if (action === 'ackSupervisorAlerts') {
      if (team === null || team === undefined) throw new Error('team not found')
      const result = runtime.ackSupervisorAlerts(team.id, typeof payload?.alertId === 'string' ? payload.alertId : null)
      touch()
      return result
    }
    if (action === 'addNotepad') {
      if (team === null || team === undefined) throw new Error('team not found')
      const session = requireSession(team.id, typeof payload?.sessionId === 'string' ? payload.sessionId : team.activeSessionId)
      const messageId = typeof payload?.messageId === 'string' ? payload.messageId : null
      const message = messageId === null ? null : (session.messages ?? []).find((entry) => entry.id === messageId) ?? null
      const selected = typeof payload?.text === 'string' ? payload.text.trim() : ''
      const text = clip(selected !== '' ? selected : (message?.text ?? ''), 8000).trim()
      if (text === '') throw new Error('note text is empty')
      const memberId = typeof message?.memberId === 'string' ? message.memberId : null
      const member = memberId === null ? null : team.members[memberId] ?? null
      const memberName = member?.name ?? (typeof message?.name === 'string' ? message.name : '')
      const tasks = runtime.taskReferences(team, text).map((task) => ({ id: task.id, number: task.number ?? null, title: task.title, status: task.status }))
      const note = store.addNotepad(team.id, {
        text,
        memberId,
        memberName,
        messageId,
        sessionId: session.id,
        threadId: typeof message?.threadId === 'string' ? message.threadId : null,
        tasks,
      })
      touch()
      return { ok: true, note }
    }
    if (action === 'updateNotepad') {
      if (team === null || team === undefined) throw new Error('team not found')
      const noteId = typeof payload?.noteId === 'string' ? payload.noteId : ''
      if (noteId === '') throw new Error('noteId is required')
      const text = typeof payload?.text === 'string' ? payload.text.trim() : ''
      const tasks = runtime.taskReferences(team, text).map((task) => ({ id: task.id, number: task.number ?? null, title: task.title, status: task.status }))
      const note = store.updateNotepad(team.id, noteId, { text, tasks })
      touch()
      return { ok: true, note }
    }
    if (action === 'removeNotepad') {
      if (team === null || team === undefined) throw new Error('team not found')
      const noteId = typeof payload?.noteId === 'string' ? payload.noteId : ''
      if (noteId === '') throw new Error('noteId is required')
      store.removeNotepad(team.id, noteId)
      touch()
      return { ok: true }
    }
    if (action === 'consolidateTasks') {
      if (team === null || team === undefined) throw new Error('team not found')
      const session = requireSession(team.id, typeof payload?.sessionId === 'string' ? payload.sessionId : team.activeSessionId)
      const result = await runtime.consolidateTaskBoard(team, session)
      touch()
      return result
    }
    if (action === 'answerQuestion') {
      const questionId = typeof payload?.questionId === 'string' ? payload.questionId : ''
      const result = runtime.answerQuestion(teamId, questionId, payload?.answers)
      await store.flush()
      touch()
      return result
    }
    if (action === 'respondApproval') {
      const approvalId = typeof payload?.approvalId === 'string' ? payload.approvalId : ''
      const result = runtime.respondApproval(teamId, approvalId, payload?.outcome)
      touch()
      return result
    }
    if (action === 'addWorkspace') {
      const workspace = store.addWorkspace(teamId, { name: payload?.name, path: payload?.path })
      touch()
      return { ok: true, workspaceId: workspace.id, workspace: workspaceSnapshot(workspace) }
    }
    if (action === 'updateWorkspace') {
      const workspace = store.updateWorkspace(teamId, workspaceId, { name: payload?.name, path: payload?.path })
      if (payload?.path !== undefined && payload?.path !== null) await runtime.syncTeamWorkspaces(team)
      touch()
      return { ok: true, workspace: workspaceSnapshot(workspace) }
    }
    if (action === 'removeWorkspace') {
      store.removeWorkspace(teamId, workspaceId)
      await runtime.syncTeamWorkspaces(team)
      touch()
      return { ok: true }
    }
    if (action === 'setActiveWorkspace') {
      store.setActiveWorkspace(teamId, workspaceId)
      await runtime.syncTeamWorkspaces(team)
      touch()
      return { ok: true }
    }
    if (action === 'addMember') {
      const selection = runtime.defaultSelection()
      const provider = payload?.provider || selection.provider
      const model = payload?.model || selection.model
      const reasoningEffort = typeof payload?.reasoningEffort === 'string' ? payload.reasoningEffort.trim() : ''
      await validateReasoningEffort(provider, model, reasoningEffort)
      const member = store.addMember(teamId, {
        name: payload?.name,
        provider,
        model,
        reasoningEffort,
        prompt: payload?.prompt,
        role: payload?.role,
        responsibilities: payload?.responsibilities,
      })
      store.ensureMemberDir(teamId, member.id)
      let active = store.activeSession(teamId)
      if (active === null) {
        active = store.addSession(teamId, { title: 'main', participantIds: [member.id] })
        store.setActiveSession(teamId, active.id)
      } else {
        store.addSessionParticipant(teamId, active.id, member.id)
      }
      await runtime.onMembersChanged()
      if (runtime.isSecurityReviewer(member)) await runtime.ensureSecurityReviewerSession(team, active)
      touch()
      return { ok: true, memberId: member.id, sessionId: active.id }
    }
    if (action === 'updateMember') {
      const existing = requireMember(teamId, memberId)
      const previousName = existing.name
      const nextProvider = typeof payload?.provider === 'string' && payload.provider.trim() !== '' ? payload.provider.trim() : existing.provider
      const nextModel = typeof payload?.model === 'string' && payload.model.trim() !== '' ? payload.model.trim() : existing.model
      const nextEffort = typeof payload?.reasoningEffort === 'string' ? payload.reasoningEffort.trim() : existing.reasoningEffort
      await validateReasoningEffort(nextProvider, nextModel, nextEffort)
      const member = store.updateMember(teamId, memberId, {
        name: payload?.name,
        provider: payload?.provider,
        model: payload?.model,
        reasoningEffort: payload?.reasoningEffort,
        prompt: payload?.prompt,
        role: payload?.role,
        responsibilities: payload?.responsibilities,
      })
      for (const session of Object.values(team.sessions)) {
        if (!session.participantIds.includes(member.id)) continue
        const agent = runtime.agents.get(`${team.id}\u0000${session.id}\u0000${member.id}`)
        if (agent !== undefined) runtime.syncModel(member, agent)
      }
      await runtime.syncMemberModelSessions(team, member)
      if (runtime.isSecurityReviewer(member)) await runtime.ensureSecurityReviewerSession(team)
      if (previousName !== member.name) runtime.renameMemberSessions(team, member)
      touch()
      return { ok: true, member: memberSnapshot(team, member, team.sessions[team.activeSessionId] ?? null) }
    }
    if (action === 'reorderMembers') {
      const memberIds = store.reorderMembers(teamId, payload?.memberIds)
      touch()
      return { ok: true, memberIds }
    }
    if (action === 'removeMember') {
      const member = requireMember(teamId, memberId)
      // Validate before retiring: a rejected removal must not archive anything.
      const blocking = store.memberRemovalBlockers(teamId, memberId)
      if (blocking.length > 0) {
        throw new Error(`cannot remove ${member.name}: it is the last participant of ${blocking.map((session) => session.title).join(', ')}; delete the session or add another participant first`)
      }
      const archivedNativeSessionIds = await runtime.retireMember(team, member)
      store.removeMember(teamId, memberId)
      await runtime.onMembersChanged()
      touch()
      return { ok: true, archivedNativeSessionIds }
    }
    if (action === 'setLeader') {
      store.setLeader(teamId, memberId)
      await runtime.onMembersChanged()
      touch()
      return { ok: true }
    }
    if (action === 'saveMemberFiles') {
      const member = requireMember(teamId, memberId)
      const sessionId = typeof payload?.sessionId === 'string' && payload.sessionId !== '' ? payload.sessionId : team.activeSessionId
      const session = team.sessions[sessionId] ?? null
      if (typeof payload?.memory === 'string') {
        if (session === null) throw new Error('an active team session is required to save memory')
        writeMemberText(dataDir, teamId, memberId, 'memory', payload.memory, session.id)
      }
      if (typeof payload?.skills === 'string') writeMemberText(dataDir, teamId, memberId, 'skills', payload.skills)
      fileSizeCache.clear()
      touch()
      return { ok: true }
    }
    if (action === 'compressMemberMemory') {
      const member = requireMember(teamId, memberId)
      const sessionId = typeof payload?.sessionId === 'string' && payload.sessionId !== '' ? payload.sessionId : team.activeSessionId
      const session = team.sessions[sessionId] ?? null
      if (session === null) throw new Error('an active team session is required to compress memory')
      const result = compressMemberMemory(dataDir, teamId, member, { force: true, sessionId: session.id })
      fileSizeCache.clear()
      touch()
      return { ok: true, ...result, memory: clip(readMemberText(dataDir, team.id, member.id, 'memory', session.id), SNAPSHOT_MEMORY) }
    }
    if (action === 'memberFiles') {
      // On-demand read for the member editor: lite snapshots carry only sizes.
      const member = requireMember(teamId, memberId)
      const sessionId = memberFileSessionId(team, payload)
      return {
        ok: true,
        ...describeMemberFiles(dataDir, teamId, member, { sessionId }),
        prompt: typeof member.prompt === 'string' ? member.prompt : '',
        scopes: listMemberMemoryScopes(dataDir, team, member, sessionId),
      }
    }
    if (action === 'saveMemberEntry') {
      const member = requireMember(teamId, memberId)
      const sessionId = memberFileSessionId(team, payload)
      const kind = payload?.kind === 'skills' ? 'skills' : 'memory'
      if (kind === 'memory' && sessionId === null) throw new Error('an active team session is required to save memory')
      const result = payload?.index === undefined || payload?.index === null
        ? appendMemberEntry(dataDir, teamId, member, { kind, text: payload?.text, sessionId })
        : writeMemberEntry(dataDir, teamId, member, { kind, index: Number(payload.index), text: payload?.text, sessionId })
      fileSizeCache.clear()
      touch()
      return { ok: true, sessionId, ...result }
    }
    if (action === 'deleteMemberEntry') {
      const member = requireMember(teamId, memberId)
      const sessionId = memberFileSessionId(team, payload)
      const kind = payload?.kind === 'skills' ? 'skills' : 'memory'
      if (kind === 'memory' && sessionId === null) throw new Error('an active team session is required to edit memory')
      const result = deleteMemberEntry(dataDir, teamId, member, { kind, index: Number(payload?.index), sessionId })
      fileSizeCache.clear()
      touch()
      return { ok: true, sessionId, ...result }
    }
    if (action === 'createSession') {
      const session = store.addSession(teamId, {
        title: payload?.title,
        participantIds: Array.isArray(payload?.participantIds) ? payload.participantIds : [],
        coordinatorId: payload?.coordinatorId,
        workspaceId: payload?.workspaceId,
        workspaceIds: payload?.workspaceIds,
        workspacePath: payload?.workspacePath,
      })
      store.setActiveSession(teamId, session.id)
      await runtime.onMembersChanged()
      touch()
      return { ok: true, sessionId: session.id }
    }
    if (action === 'updateSession') {
      const session = requireSession(teamId, sessionId)
      store.updateSession(teamId, sessionId, {
        title: payload?.title,
        coordinatorId: payload?.coordinatorId,
        // Undefined keeps the current workspace pin; an explicit but unknown id falls back to the active workspace.
        workspaceId: payload?.workspaceId,
        workspaceIds: payload?.workspaceIds,
        workspacePath: payload?.workspacePath,
      })
      if (payload?.workspaceId !== undefined || payload?.workspacePath !== undefined) await runtime.syncSessionWorkspace(team, session)
      await runtime.onMembersChanged()
      touch()
      return { ok: true, session: sessionSnapshot(team, session) }
    }
    if (action === 'archiveSession') {
      const session = requireSession(teamId, sessionId)
      store.archiveSession(teamId, sessionId)
      await runtime.archiveTeamSession(team, session)
      touch()
      return { ok: true, session: sessionSnapshot(team, session) }
    }
    if (action === 'unarchiveSession') {
      const session = requireSession(teamId, sessionId)
      store.unarchiveSession(teamId, sessionId)
      await runtime.unarchiveTeamSession(team, session)
      touch()
      return { ok: true, session: sessionSnapshot(team, session) }
    }
    if (action === 'deleteSession') {
      const session = requireSession(teamId, sessionId)
      await runtime.retireSession(team, session)
      store.removeSession(teamId, sessionId)
      await runtime.onMembersChanged()
      touch()
      return { ok: true }
    }
    if (action === 'setActiveSession') {
      store.setActiveSession(teamId, sessionId)
      touch()
      return { ok: true }
    }
    if (action === 'addSessionParticipant') {
      const session = requireSession(teamId, sessionId)
      const member = requireMember(teamId, memberId)
      store.addSessionParticipant(teamId, sessionId, memberId)
      await runtime.onMembersChanged()
      touch()
      return { ok: true, session: sessionSnapshot(team, session) }
    }
    if (action === 'removeSessionParticipant') {
      const session = requireSession(teamId, sessionId)
      const member = requireMember(teamId, memberId)
      await runtime.releaseParticipant(team, session, member)
      store.removeSessionParticipant(teamId, sessionId, memberId)
      await runtime.onMembersChanged()
      touch()
      return { ok: true }
    }
    if (action === 'unarchiveParticipantSession') {
      const session = requireSession(teamId, sessionId)
      const member = requireMember(teamId, memberId)
      const explicit = payload.nativeSessionId !== undefined
      const nativeSessionId = explicit ? payload.nativeSessionId : session.participantSessions[member.id]
      if (explicit) {
        const entry = runtime.searchableNativeEntry(team, nativeSessionId)
        if (!entry || entry.sessionId !== session.id || entry.memberId !== member.id) throw new Error('native session does not belong to this participant')
      }
      if (typeof nativeSessionId !== 'string' || nativeSessionId.length === 0) throw new Error('this participant has no native session yet')
      await runtime.unarchive(nativeSessionId, { required: explicit })
      touch()
      return { ok: true, nativeSessionId }
    }
    if (action === 'resetParticipantSession') {
      const session = requireSession(teamId, sessionId)
      const member = requireMember(teamId, memberId)
      await runtime.resetParticipantSession(team, session, member)
      touch()
      return { ok: true }
    }
    if (action === 'terminalOpen') {
      return await openTeamTerminal(team, payload, signal)
    }
    if (action === 'terminalCreate') {
      return await createTeamTerminal(team, payload, signal)
    }
    if (action === 'terminalList') {
      return { ok: true, ...terminalTabs(team.id) }
    }
    if (action === 'terminalRead') {
      const record = terminalRecord(team.id, payload?.terminalId)
      const afterVersion = Number(payload?.afterVersion)
      // Long-poll instead of a fixed client interval: output reaches the
      // browser as soon as the headless terminal parses a chunk, while an idle
      // terminal costs only one request every few hundred milliseconds.
      if (Number.isSafeInteger(afterVersion) && afterVersion >= record.version && record.status === 'running') {
        const deadline = Date.now() + 250
        while (!signal.aborted && !record.destroyed && record.version <= afterVersion && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 8))
        }
      }
      return { ok: true, id: record.id, screen: terminalScreen(record), longPoll: true }
    }
    if (action === 'terminalScroll') {
      const record = terminalRecord(team.id, payload?.terminalId)
      return { ok: true, id: record.id, screen: scrollTerminal(record, payload?.lines) }
    }
    if (action === 'terminalSend' || action === 'terminalWrite') {
      const record = terminalRecord(team.id, payload?.terminalId)
      const text = typeof payload?.text === 'string' ? payload.text : ''
      if (text.length > 20_000) throw new Error('terminal input is too large')
      await record.handle.write(text)
      return { ok: true, id: record.id, screen: terminalScreen(record) }
    }
    if (action === 'terminalResize') {
      const record = terminalRecord(team.id, payload?.terminalId)
      const cols = Number.isSafeInteger(Number(payload?.cols)) ? Math.min(400, Math.max(20, Number(payload.cols))) : record.cols
      const rows = Number.isSafeInteger(Number(payload?.rows)) ? Math.min(200, Math.max(5, Number(payload.rows))) : record.rows
      if (cols !== record.cols || rows !== record.rows) {
        record.cols = cols
        record.rows = rows
        record.terminal.resize(cols, rows)
        await record.handle.resize(cols, rows)
        record.version += 1
      }
      return { ok: true, id: record.id, screen: terminalScreen(record) }
    }
    if (action === 'terminalClose') {
      await closeTeamTerminal(team.id, payload?.terminalId)
      return { ok: true, ...terminalTabs(team.id) }
    }

    if (action === 'openReviewSession') {
      const session = requireSession(teamId, sessionId)
      const member = requireMember(teamId, memberId)
      return await runtime.openReviewSession(team, session, member, payload.approvalId, payload.reviewSessionId, signal)
    }
    if (action === 'nativeTranscript') {
      const session = requireSession(teamId, sessionId)
      const member = requireMember(teamId, memberId)
      const limit = Number.isSafeInteger(Number(payload?.limit)) ? Number(payload.limit) : 80
      if (runtime.isSecurityReviewer(member)) {
        return await runtime.nativeTranscript(team, session, member, limit)
      }
      if (!session.participantIds.includes(member.id)) throw new Error(`${member.name} is not a participant in this session`)
      return await runtime.nativeTranscript(team, session, member, limit)
    }
    if (action === 'markSummaryRead') {
      const marked = store.markSummaryRead(teamId, taskId, payload?.summaryId)
      if (marked) {
        await store.flush()
        touch()
      }
      return { ok: true, marked }
    }
    if (action === 'markMessagesRead') {
      // Read marks are user-level, so the payload names only message ids and
      // the store resolves which team owns them.
      const ids = Array.isArray(payload?.ids) ? payload.ids.slice(0, 500) : []
      const marked = store.markMessagesRead(ids)
      if (marked > 0) touch()
      return { ok: true, marked }
    }
    if (action === 'retractMessage') {
      const session = requireSession(teamId, sessionId)
      if (typeof payload?.messageId !== 'string' || payload.messageId.length === 0) throw new Error('message id is required')
      const result = await runtime.retractUserMessage(team, session, payload.messageId)
      touch()
      return { ok: true, message: { id: payload.messageId, retracted: true }, stopped: result.stopped, corrected: result.corrected }
    }
    if (action === 'createTask') {
      const task = store.addTask(teamId, {
        actor: 'user',
        title: payload?.title,
        description: payload?.description,
        status: payload?.status,
        priority: payload?.priority,
        assigneeId: payload?.assigneeId,
        collaboratorIds: payload?.collaboratorIds,
        sessionId: payload?.sessionId,
        workspaceId: payload?.workspaceId,
      })
      touch()
      return { ok: true, taskId: task.id, task: taskSnapshot(task) }
    }
    if (action === 'checkMergeRequest') {
      if (typeof checkMergeRequest !== 'function') throw new Error('merge request polling is unavailable')
      const mr = await checkMergeRequest(teamId, String(payload?.mrId ?? ''))
      touch()
      return { ok: true, mergeRequest: mergeRequestSnapshot(mr) }
    }
    if (action === 'deleteMergeRequest') {
      const mrId = typeof payload?.mrId === 'string' ? payload.mrId : ''
      const item = team?.followUpState?.items[mrId]
      await store.removeMergeRequest(teamId, mrId, payload?.expectedUpdatedAt)
      if (item) runtime.followUps?.cancelQuestion(team, item)
      touch({ persist: false })
      return { ok: true }
    }
    if (action === 'updateMergeRequest') {
      const mr = store.updateMergeRequest(teamId, String(payload?.mrId ?? ''), {
        title: payload?.title,
        url: payload?.url,
        status: payload?.status,
        sourceBranch: payload?.sourceBranch,
        targetBranch: payload?.targetBranch,
        taskId: payload?.taskId,
        sessionId: payload?.sessionId,
      })
      touch()
      return { ok: true, mergeRequest: mergeRequestSnapshot(mr) }
    }
    if (action === 'updateTask') {
      const task = await store.saveUserTask(teamId, taskId, {
        title: payload?.title,
        description: payload?.description,
        status: payload?.status,
        priority: payload?.priority,
        assigneeId: payload?.assigneeId,
        collaboratorIds: payload?.collaboratorIds,
        sessionId: payload?.sessionId,
        workspaceId: payload?.workspaceId,
        result: payload?.result,
      })
      touch({ persist: false })
      return { ok: true, task: taskSnapshot(task) }
    }
    if (action === 'deleteTask') {
      store.removeTask(teamId, taskId)
      touch()
      return { ok: true }
    }
    if (action === 'createThread') {
      const session = requireSession(teamId, sessionId)
      const rootMessageId = typeof payload?.rootMessageId === 'string' ? payload.rootMessageId : ''
      const thread = runtime.createThread(team, session, rootMessageId)
      touch()
      return { ok: true, threadId: thread.id }
    }
    if (action === 'sessionMessages') {
      const session = requireSession(teamId, sessionId)
      const limit = Math.max(1, Math.min(500, Number(payload?.limit) || 200))
      const before = Number.isFinite(Number(payload?.before)) ? Number(payload.before) : null
      const threadId = typeof payload?.threadId === 'string' && payload.threadId !== '' ? payload.threadId : null
      const all = session.messages.filter((message) => (threadId === null
        ? message.threadId === undefined || message.threadId === null
        : message.threadId === threadId))
      const older = before === null ? all : all.filter((message) => Number(message.at) < before)
      const page = older.slice(-limit)
      return { ok: true, messages: page, hasMore: older.length > page.length, oldestAt: page[0]?.at ?? null, readIds: readIdsOf(team, page) }
    }
    if (action === 'threadMessages') {
      const session = requireSession(teamId, sessionId)
      const threadId = typeof payload?.threadId === 'string' ? payload.threadId : ''
      if (threadId === '') throw new Error('threadId is required')
      if (store.thread(teamId, sessionId, threadId) === null) throw new Error('thread not found')
      const thread = store.thread(teamId, sessionId, threadId)
      const root = thread?.rootMessageId === null || thread?.rootMessageId === undefined
        ? null
        : session.messages.find((message) => message.id === thread.rootMessageId)
      const replies = session.messages.filter((message) => message.threadId === threadId)
      const messages = (root === null ? replies : [root, ...replies]).slice(-200)
      return { ok: true, threadId, messages, readIds: readIdsOf(team, messages) }
    }
    if (action === 'send') {
      const text = typeof payload?.text === 'string' ? payload.text.trim() : ''
      if (text.length === 0) throw new Error('message is empty')
      const session = requireSession(teamId, sessionId)
      if (session.archived === true) throw new Error('this team session is archived; unarchive it before sending')
      const requested = Array.isArray(payload?.memberIds)
        ? payload.memberIds
        : (typeof payload?.memberId === 'string' ? [payload.memberId] : [])
      const memberIds = [...new Set(requested.filter((id) => typeof id === 'string' && id.length > 0))]
      if (memberIds.length === 0) throw new Error('at least one target member is required')
      const targets = memberIds.map((id) => requireMember(teamId, id))
      for (const target of targets) {
        if (!session.participantIds.includes(target.id)) throw new Error(`${target.name} is not a participant in this session`)
        if (runtime.isSecurityReviewer(target)) throw new Error(`${target.name} only handles approval requests, not team chat`)
      }
      // A background script runs outside the member process, so the request
      // has to identify its owning member. Explicit senderMemberId wins; the
      // conventional [<member> automated report…] prefix is accepted as a fallback
      // for existing scripts.
      let senderMember = null
      if (typeof payload?.senderMemberId === 'string' && payload.senderMemberId !== '') {
        senderMember = requireMember(teamId, payload.senderMemberId)
      } else if (team !== null) {
        const prefix = /^\[([^\s\]\n]+)\s+(?:后台脚本自动报告|自动报告|automated report)/iu.exec(text)
        if (prefix !== null) {
          senderMember = Object.values(team.members).find((member) => member.name === prefix[1]) ?? null
        }
      }
      if (senderMember !== null && !session.participantIds.includes(senderMember.id)) {
        if (typeof payload?.senderMemberId === 'string' && payload.senderMemberId !== '') throw new Error('sender is not a participant in this session')
        senderMember = null
      }
      const queued = await runtime.sendFromUser(team, session, targets, text, {
        threadId: typeof payload?.threadId === 'string' ? payload.threadId : null,
        fresh: payload?.fresh === true,
        senderMember,
        background: true,
        deferNotify: true,
      })
      // Wait for state.json to flush durably to disk before confirming receipt
      // to the client, overlapped with a short grace window for warm delivery.
      let timer = null
      const grace = new Promise((resolve) => { timer = setTimeout(() => resolve(null), sendGraceMs) })
      const [saved, settled] = await Promise.all([
        store.flush(),
        Promise.race([queued.delivery.then((value) => ({ value }), (error) => ({ error })), grace]),
      ])
      clearTimeout(timer)
      const rev = touch({ persist: false })
      // Delivery can precede persistence. Do not acknowledge or retry a
      // possibly delivered message when the atomic snapshot write failed.
      if (saved === false) {
        return { ok: false, code: 'MESSAGE_SAVE_FAILED', error: 'Message could not be saved. It may have been delivered. Check the conversation before resending.' }
      }
      const feedVersion = store.feedVersion(session.id)
      const confirmedMessage = queued.message ?? (queued.messageId ? session.messages.find((item) => item.id === queued.messageId) ?? null : null)
      const receipt = {
        messageId: queued.messageId,
        message: confirmedMessage,
        feedVersion,
        rev,
        teamId: team.id,
        sessionId: session.id,
      }
      if (settled === null) {
        void queued.delivery.then(() => touch({ persist: false }), () => touch({ persist: false }))
        return { ok: true, pending: true, members: queued.members, threadId: queued.threadId, ...receipt }
      }
      if (settled.error !== undefined) throw settled.error
      return { ...settled.value, ...receipt }
    }
    if (action === 'cancelMembers' || action === 'resumeMembers') {
      const session = requireSession(teamId, sessionId)
      if (session.archived === true) throw new Error('this team session is archived; unarchive it first')
      const requested = Array.isArray(payload?.memberIds) ? payload.memberIds : []
      const members = [...new Set(requested)].map((memberId) => requireMember(teamId, memberId))
        .filter((member) => session.participantIds.includes(member.id))
      if (members.length === 0) throw new Error('at least one participant is required')
      const threadId = typeof payload?.threadId === 'string' ? payload.threadId : null
      if (action === 'cancelMembers') {
        for (const member of members) await runtime.cancelMember(team, session, member, threadId)
        touch()
        return { ok: true, members: members.map((member) => member.name) }
      }
      const result = await runtime.resumeMembers(team, session, members, threadId)
      touch()
      return result
    }
    const lifecycle = await handleLifecycleAction(action, payload, team)
    if (lifecycle !== undefined) return lifecycle
    throw new Error(`unknown team action: ${action}`)
  }

  function createHandler() {
    return async (request, response, peer) => {
      // WebServer authenticates the Peer. Direct routes also need to exclude
      // viewers because this API includes workspace files and terminal input.
      if (peer?.principal?.kind !== 'owner' || !(peer.signal instanceof AbortSignal) || peer.signal.aborted) {
        json(response, 403, { ok: false, error: 'unauthorized' })
        return
      }
      const { signal } = peer
      const revoke = () => json(response, 401, { ok: false, error: 'session expired' })
      signal.addEventListener('abort', revoke, { once: true })
      try {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const action = url.pathname.slice(API_PREFIX.length).replace(/^\/+/, '').replace(/\/+$/, '')
        const method = String(request.method ?? '').toUpperCase()
        const viewer = url.pathname === '/html-viewer'
        if ((viewer || action === 'document') && (method === 'GET' || method === 'HEAD')) {
          if (!await canVerifyDocuments()) return json(response, 503, { ok: false, error: 'The document reader requires Linux with /proc/self/fd' })
          const doc = await readDocument(store, url.searchParams, signal, { verifyOnly: viewer || method === 'HEAD' })
          if (signal.aborted) return
          if (!doc) return json(response, 404, { ok: false, error: 'Document unavailable in the source workspace' })
          if (viewer) return serveReader(response, 'viewer', method)
          response.setHeader('X-Content-Type-Options', 'nosniff')
          response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; sandbox")
          return json(response, 200, doc)
        }
        if ((action === 'reader' || action === 'reader.js') && (method === 'GET' || method === 'HEAD')) return serveReader(response, action, method)
        if (action === 'state' && (method === 'GET' || method === 'HEAD')) {
          // Polling is revision-conditional: an unchanged team must not pay for
          // rebuilding the full snapshot (task texts and member files included).
          const revParam = url.searchParams.get('rev')
          const requestedRev = revParam === null ? Number.NaN : Number(revParam)
          const requestedEpoch = url.searchParams.get('epoch')
          const shape = url.searchParams.get('shape') === 'lite' ? 'lite' : 'full'
          const waitParam = Number(url.searchParams.get('wait'))
          // `longPoll: true` tells the client this host honours `wait`, so it
          // can re-issue at once instead of polling on a timer.
          const waitMs = Number.isFinite(waitParam) && waitParam > 0 ? Math.min(waitParam, MAX_LONG_POLL_MS) : 0
          const longPoll = waitMs > 0 ? { longPoll: true } : {}
          const current = requestedEpoch === epoch && Number.isSafeInteger(requestedRev) && requestedRev >= 0 && requestedRev === revision
          if (current && waitMs > 0) await waitForRevision(response, requestedRev, waitMs)
          if (signal.aborted) return
          if (current && revision === requestedRev) {
            json(response, 200, { ok: true, rev: revision, epoch, notModified: true, ...longPoll })
            return
          }
          json(response, 200, { ...buildSnapshot({ shape, feed: url.searchParams.get('feed') }), ...longPoll })
          return
        }
        if (action === 'models' && method === 'GET') {
          json(response, 200, await buildCatalog())
          return
        }
        if (action === 'search' && method === 'GET') {
          const teamId = url.searchParams.get('teamId') ?? store.activeTeam()?.id ?? ''
          const team = teamId === '' ? null : store.team(teamId)
          if (team === null) {
            json(response, 404, { ok: false, error: 'team not found' })
            return
          }
          const query = (url.searchParams.get('q') ?? '').slice(0, 200)
          const searchSessionId = (url.searchParams.get('sessionId') ?? '').slice(0, 200)
          const deep = url.searchParams.get('deep') === '1'
          const authors = (url.searchParams.get('authors') ?? '')
            .split(',')
            .map((entry) => entry.trim())
            .filter((entry) => entry !== '')
            .slice(0, 30)
          let results = store.searchMessages(team.id, query, deep ? 200 : 80, { authors })
          if (deep && searchSessionId !== '') {
            // Keep the normal team-wide recent results and add the current
            // team session's complete history, including older messages.
            const fullHistory = store.searchMessages(team.id, query, 200, { sessionId: searchSessionId, deep: true, authors })
            const seen = new Set(results.map((item) => `${item.sessionId}:${item.messageId}`))
            results = results.concat(fullHistory.filter((item) => !seen.has(`${item.sessionId}:${item.messageId}`)))
              .sort((left, right) => right.at - left.at)
              .slice(0, 200)
          }
          const includeNative = url.searchParams.get('native') === '1'
          const native = await runtime.searchNativeSessions(team, includeNative ? query : '', { authors, limit: 50, signal })
          if (signal.aborted) return
          if (native.results.length) {
            results = results.concat(native.results).sort((left, right) => (right.at ?? 0) - (left.at ?? 0)).slice(0, 220)
          }
          json(response, 200, {
            ok: true, results, deep: deep && searchSessionId !== '', authorFiltered: true,
            nativeSearchAvailable: native.available, nativeIncluded: native.included,
          })
          return
        }
        if (action === 'paths' && method === 'GET') {
          const teamId = url.searchParams.get('teamId') ?? store.activeTeam()?.id ?? ''
          const team = teamId === '' ? null : store.team(teamId)
          if (team === null) {
            json(response, 404, { ok: false, error: 'team not found' })
            return
          }
          const sessionId = url.searchParams.get('sessionId') ?? ''
          const session = sessionId === '' ? store.activeSession(team.id) : team.sessions[sessionId] ?? null
          const base = session === null ? team.cwd : (store.workspacePath(team, session) || team.cwd)
          let query = (url.searchParams.get('q') ?? '').slice(0, 1000)
          if (query.startsWith('~/')) query = join(homedir(), query.slice(2))
          const absolute = isAbsolute(query) ? query : resolve(base, query)
          let directory = absolute
          let prefix = ''
          try {
            const info = await stat(absolute)
            if (!info.isDirectory()) {
              directory = dirname(absolute)
              prefix = basename(absolute)
            }
          } catch {
            directory = dirname(absolute)
            prefix = basename(absolute)
          }
          try {
            // Walk the directory instead of materializing and sorting a possibly
            // huge listing on every keystroke. 200 matches are enough to rank.
            const children = []
            const handle = await opendir(directory)
            try {
              for await (const entry of handle) {
                if (prefix !== '' && !entry.name.startsWith(prefix)) continue
                children.push(entry)
                if (children.length >= 200) break
              }
            } finally {
              await handle.close().catch(() => {})
            }
            const entries = children
              .sort((left, right) => (left.isDirectory() === right.isDirectory() ? left.name.localeCompare(right.name) : left.isDirectory() ? -1 : 1))
              .slice(0, 60)
              .map((entry) => ({ name: entry.name, path: join(directory, entry.name), directory: entry.isDirectory() }))
            json(response, 200, { ok: true, entries, base: directory })
          } catch (error) {
            json(response, 200, { ok: true, entries: [], base: directory, error: error instanceof Error ? error.message : String(error) })
          }
          return
        }
        if (action === 'jobs' && method === 'GET') {
          const teamId = url.searchParams.get('teamId') ?? store.activeTeam()?.id ?? ''
          const team = teamId === '' ? null : store.team(teamId)
          if (team === null) {
            json(response, 404, { ok: false, error: 'team not found' })
            return
          }
          const memberId = url.searchParams.get('memberId') ?? ''
          const member = memberId === '' ? null : team.members[memberId] ?? null
          if (member === null) {
            json(response, 404, { ok: false, error: 'member not found' })
            return
          }
          json(response, 200, { ok: true, jobs: runtime.memberJobs(team, member) })
          return
        }
        if (action === 'action' && method === 'POST') {
          let payload
          try {
            payload = await readBody(request)
            if (signal.aborted) return
          } catch (error) {
            json(response, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
            return
          }
          let result
          try {
            result = await handleAction(payload, signal)
          } catch (error) {
            result = { ok: false, error: error instanceof Error ? error.message : String(error) }
          }
          if (signal.aborted) return
          // Terminal frames are high-frequency and the client consumes only the
          // screen; embedding the full team snapshot in every frame would make
          // keystroke and output latency depend on unrelated team state.
          const readOnlyActions = new Set(['nativeTranscript', 'openReviewSession', 'sessionMessages', 'threadMessages', 'nativeResumeState', 'terminalList', 'terminalRead'])
          const omitState = typeof payload?.type === 'string' && (
            payload.type.startsWith('terminal')
            || readOnlyActions.has(payload.type)
            || (payload.type === 'send' && payload?.compactSend === true)
          )
          json(response, 200, omitState ? result : { ...result, state: buildSnapshot({ shape: payload?.stateShape === 'lite' ? 'lite' : 'full', feed: payload?.stateFeed }) })
          return
        }
        json(response, 404, { ok: false, error: `unknown team endpoint: ${method} ${url.pathname}` })
      } catch (error) {
        logger?.warn?.(`team http failed: ${error instanceof Error ? error.message : String(error)}`)
        try {
          json(response, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
        } catch {
          /* response already started */
        }
      } finally {
        signal.removeEventListener('abort', revoke)
      }
    }
  }

  return { createHandler, buildSnapshot, touch, API_PREFIX }
}
