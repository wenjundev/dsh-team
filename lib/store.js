/**
 * Persistent team configuration, team sessions, messages, workspaces and tasks.
 *
 * A member is team-level identity, not a single DSH Session. Each team session
 * may include any subset of members. The default conversation uses one native
 * DSH Session per participating member (`participantSessions`); explicit
 * threads add one more native Session per member per thread (`threads[].participantSessions`).
 *
 * Version 4 separates the default conversation from explicit threads. Version 3
 * adds team workspaces and the task board. Older states are normalized in place:
 * version 1 (one native Session per member) becomes one "main" team session,
 * version 2 gains a default workspace from the team cwd, and version 3 thread
 * experiments are flattened into the default conversation. Native Session ids
 * are never regenerated because the runtime resumes exactly those sessions.
 */
import { randomUUID } from 'node:crypto'
import { constants as fsConstants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { mkdir as mkdirAsync, rename as renameAsync, writeFile as writeFileAsync } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { isSecurityReviewer, memberDirectory } from './member-names.js'
import { createDocumentLinks } from './document-links.js'
import { mrLinks, trackedMergeRequests } from './mr-links.js'
import { appendTaskExperience } from './memory.js'

const STATE_VERSION = 4
const MESSAGE_LIMIT = 5000
// Read marks are one id per message; the cap keeps state.json bounded.
const MESSAGE_READ_LIMIT = 4000
const TASK_TITLE_LIMIT = 200
const TASK_TEXT_LIMIT = 8000
export const TASK_DESCRIPTION_LIMIT = 32000
// The feed stores full message bodies: the client's expand toggle only removes a
// CSS clamp, so clipping here would make "展开" show a truncated message.
const MESSAGE_TEXT_LIMIT = 32000

export const TASK_STATUSES = ['todo', 'doing', 'review', 'done', 'blocked']
export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent']
export const MR_STATUSES = ['open', 'merged', 'closed']
export const SUMMARY_FIELDS = ['conclusion', 'changes', 'deployment', 'progress', 'next']

export function summaryFields(value) {
  const fields = {}
  for (const key of SUMMARY_FIELDS) {
    const text = typeof value?.[key] === 'string' ? value[key].trim() : ''
    if (!text || text.length > 600) throw new Error(`summary.${key} must contain 1–600 characters`)
    fields[key] = text
  }
  return fields
}

function now() {
  return Date.now()
}

/** One team notepad entry; invalid or empty rows are dropped on normalization. */
function normalizeNote(value) {
  if (value === null || typeof value !== 'object') return null
  const text = clip(typeof value.text === 'string' ? value.text.trim() : '', TASK_TEXT_LIMIT)
  if (text === '') return null
  const tasks = Array.isArray(value.tasks)
    ? value.tasks.filter((task) => task !== null && typeof task === 'object' && typeof task.id === 'string').slice(0, 20).map((task) => ({
        id: task.id,
        number: Number.isSafeInteger(task.number) ? task.number : null,
        title: clip(String(task.title ?? ''), TASK_TITLE_LIMIT),
        status: typeof task.status === 'string' ? task.status : 'todo',
      }))
    : []
  return {
    id: typeof value.id === 'string' && value.id !== '' ? value.id : `note-${randomUUID()}`,
    at: Number.isFinite(value.at) ? value.at : now(),
    text,
    memberId: typeof value.memberId === 'string' ? value.memberId : null,
    memberName: typeof value.memberName === 'string' ? value.memberName : '',
    messageId: typeof value.messageId === 'string' ? value.messageId : null,
    sessionId: typeof value.sessionId === 'string' ? value.sessionId : null,
    threadId: typeof value.threadId === 'string' ? value.threadId : null,
    tasks,
    editedAt: Number.isFinite(value.editedAt) ? value.editedAt : null,
  }
}

function clip(value, limit) {
  const text = value === undefined || value === null ? '' : String(value)
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

/**
 * Read marks are a monotonic map of message id -> read time. Unknown shapes
 * degrade to an empty map so an old or corrupted state file still loads.
 */
function normalizeReadMarks(value) {
  const marks = {}
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return marks
  for (const [id, at] of Object.entries(value)) {
    if (typeof id !== 'string' || id.length === 0) continue
    marks[id] = Number.isFinite(at) ? at : now()
  }
  return marks
}

function cleanName(value, fallback = '') {
  const text = String(value ?? '').trim()
  return text.length > 0 ? text.slice(0, 80) : fallback
}

/** Member role is a one-line label; responsibilities are free text. */
function cleanRole(value) {
  return clip(String(value ?? '').replace(/\s+/g, ' ').trim(), 80)
}

function cleanResponsibilities(value) {
  return clip(String(value ?? '').trim(), 2000)
}

function cleanTaskTitle(value) {
  const text = String(value ?? '').trim()
  return text.length > TASK_TITLE_LIMIT ? text.slice(0, TASK_TITLE_LIMIT) : text
}

function cleanMRTitle(value) {
  const text = String(value ?? '').trim()
  return clip(text, 300) || 'Merge request'
}

function cleanMRUrl(value) {
  const text = String(value ?? '').trim()
  try {
    const parsed = new URL(text)
    if (parsed.username || parsed.password || !['https:', 'http:'].includes(parsed.protocol)) return ''
    return (parsed.origin + parsed.pathname).slice(0, 2000)
  } catch {
    return ''
  }
}

function validateMRStatus(value) {
  const text = String(value ?? '').trim()
  if (!MR_STATUSES.includes(text)) throw new Error(`unknown MR status "${text || '(empty)'}"; expected one of: ${MR_STATUSES.join(', ')}`)
  return text
}

/** Reviewers are stored as names because the existing review flow identifies them by name. */
function normalizeMRReviewers(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const reviewers = []
  for (const entry of value) {
    const name = cleanName(entry)
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    reviewers.push(name)
  }
  return reviewers
}

function normalizeMergeRequest(team, value, fallbackId) {
  const id = typeof value?.id === 'string' && value.id.length > 0 ? value.id : fallbackId
  const status = MR_STATUSES.includes(value?.status) ? value.status : 'open'
  const createdAt = Number.isFinite(value?.createdAt) ? value.createdAt : now()
  const updatedAt = Number.isFinite(value?.updatedAt) ? value.updatedAt : createdAt
  return {
    id,
    title: cleanMRTitle(value?.title),
    url: cleanMRUrl(value?.url),
    sourceBranch: typeof value?.sourceBranch === 'string' ? value.sourceBranch.slice(0, 300) : '',
    targetBranch: typeof value?.targetBranch === 'string' ? value.targetBranch.slice(0, 300) : '',
    status,
    ...(typeof value.headSha === 'string' ? { headSha: value.headSha } : {}),
    ...(value.needsRollout === true ? { needsRollout: true } : {}),
    ...(typeof value.rollout?.note === 'string' ? { rollout: value.rollout } : {}),
    // A removed member keeps authorship so the board can still name it.
    authorId: isTeamMember(team, value?.authorId) || (typeof value?.authorId === 'string' && team.removedMembers?.[value.authorId] !== undefined) ? value.authorId : null,
    taskId: typeof value?.taskId === 'string' && team.tasks?.[value.taskId] !== undefined ? value.taskId : null,
    sessionId: isTeamSession(team, value?.sessionId) ? value.sessionId : null,
    reviewers: normalizeMRReviewers(value?.reviewers),
    createdAt,
    updatedAt,
    mergedAt: status === 'merged' && Number.isFinite(value?.mergedAt) ? value.mergedAt : null,
  }
}

/** Stored/default cwd must be a directory; unusable values fall back instead of throwing during load. */
function validCwd(value, fallback) {
  const candidate = resolve(String(value ?? '').trim() || fallback)
  try {
    return statSync(candidate).isDirectory() ? candidate : fallback
  } catch {
    return fallback
  }
}

/** Resolve an existing directory to an absolute path; bad input throws a user-facing error. */
function requireDirectory(value) {
  const next = resolve(String(value ?? '').trim())
  let stat
  try {
    stat = statSync(next)
  } catch {
    throw new Error(`directory does not exist: ${next}`)
  }
  if (!stat.isDirectory()) throw new Error(`not a directory: ${next}`)
  return next
}

/** An absolute path that is an existing directory, or null. */
function existingDirectory(value) {
  if (typeof value !== 'string' || value.trim() === '') return null
  const candidate = resolve(value.trim())
  try {
    return statSync(candidate).isDirectory() ? candidate : null
  } catch {
    return null
  }
}

function storedPath(value, fallback) {
  const text = String(value ?? '').trim()
  return text.length > 0 ? resolve(text) : fallback
}

function workspaceName(path) {
  return basename(path) || 'workspace'
}

function newSessionId() {
  return `thread-${randomUUID()}`
}

/** Human-readable thread title from its first user instruction. */
function threadTitleFromMessages(messages) {
  for (const message of messages) {
    if (message?.role !== 'user' || (message.name !== undefined && message.name !== '' && message.name !== 'user')) continue
    let text = String(message.text ?? '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim()
    text = text.replace(/^(?:@[^\s,，]+[\s,，]*)+/, '')
    text = text.replace(/[*_`~]/g, '')
    if (text.length > 64) text = `${text.slice(0, 63)}…`
    if (text.length > 0) return text
  }
  return 'New thread'
}

function newWorkspaceId() {
  return `workspace-${randomUUID()}`
}

function isTeamMember(team, value) {
  return typeof value === 'string' && team.members[value] !== undefined
}

function isTeamSession(team, value) {
  return typeof value === 'string' && team.sessions[value] !== undefined
}

function isTeamWorkspace(team, value) {
  return typeof value === 'string' && team.workspaces[value] !== undefined
}

/** Session workspaces keep a stable order; the primary pin is always first. */
function sessionWorkspaceIds(team, primary, values = []) {
  const list = []
  for (const value of [primary, ...(Array.isArray(values) ? values : [])]) {
    if (isTeamWorkspace(team, value) && !list.includes(value)) list.push(value)
  }
  return list
}

function validateStatus(value, actor) {
  const text = String(value ?? '').trim()
  if (!TASK_STATUSES.includes(text)) throw new Error(`unknown task status "${text || '(empty)'}"; expected one of: ${TASK_STATUSES.join(', ')}`)
  // Only a user can confirm completion, including when a task is first created.
  return text === 'done' && actor !== 'user' ? 'review' : text
}

function validatePriority(value) {
  const text = String(value ?? '').trim()
  if (!TASK_PRIORITIES.includes(text)) throw new Error(`unknown task priority "${text || '(empty)'}"; expected one of: ${TASK_PRIORITIES.join(', ')}`)
  return text
}

function validateTitle(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text.length === 0) throw new Error('task title is required')
  if (text.length > TASK_TITLE_LIMIT) throw new Error(`task title is too long (max ${TASK_TITLE_LIMIT} characters)`)
  return text
}

function validateText(value, label) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new Error(`task ${label} must be a string`)
  const limit = label === 'description' ? TASK_DESCRIPTION_LIMIT : TASK_TEXT_LIMIT
  if (value.length > limit) throw new Error(`task ${label} is too long (max ${limit} characters)`)
  return value
}

function validateAssignee(team, value) {
  const target = typeof value === 'string' ? value.trim() : ''
  if (target === '') return null
  if (team.members[target] === undefined) throw new Error(`assignee is not a member of this team: ${target}`)
  if (isSecurityReviewer(team.members[target])) throw new Error('approval reviewers cannot be assigned tasks')
  return target
}

function validateCollaborators(team, value) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new Error('collaborators must be an array of member ids')
  const ids = []
  for (const raw of value) {
    const target = typeof raw === 'string' ? raw.trim() : ''
    if (target === '') continue
    if (team.members[target] === undefined) throw new Error(`collaborator is not a member of this team: ${target}`)
    if (isSecurityReviewer(team.members[target])) throw new Error('approval reviewers cannot be assigned tasks')
    if (!ids.includes(target)) ids.push(target)
  }
  return ids
}

function validateSessionRef(team, value) {
  const target = typeof value === 'string' ? value.trim() : ''
  if (target === '') return null
  if (team.sessions[target] === undefined) throw new Error(`task session does not belong to this team: ${target}`)
  return target
}

function validateWorkspaceRef(team, value) {
  const target = typeof value === 'string' ? value.trim() : ''
  if (target === '') return null
  if (team.workspaces[target] === undefined) throw new Error(`task workspace does not belong to this team: ${target}`)
  return target
}

/** The board owner's dedicated task-maintenance Session pointer, if valid. */
function normalizeTaskBoardSession(value, participantIds) {
  if (value === null || typeof value !== 'object') return null
  if (typeof value.nativeSessionId !== 'string' || value.nativeSessionId === '' || !participantIds.includes(value.memberId)) return null
  return {
    taskBoardSession: {
      memberId: value.memberId,
      nativeSessionId: value.nativeSessionId,
      turns: Number.isSafeInteger(value.turns) && value.turns >= 0 ? value.turns : 0,
      createdAt: Number.isFinite(value.createdAt) ? value.createdAt : now(),
      ...(Number.isFinite(value.lastRunAt) ? { lastRunAt: value.lastRunAt } : {}),
      previousNativeSessionId: typeof value.previousNativeSessionId === 'string' ? value.previousNativeSessionId : null,
    },
  }
}

/** Task instructions waiting for the next maintenance run; kept across restarts. */
function normalizeMaintenancePending(value) {
  if (!Array.isArray(value)) return {}
  const items = value
    .filter((item) => item !== null && typeof item === 'object' && typeof item.text === 'string' && item.text.trim() !== '')
    .map((item) => ({
      text: clip(item.text, 1200),
      sourceMessageId: typeof item.sourceMessageId === 'string' ? item.sourceMessageId : null,
      at: Number.isFinite(item.at) ? item.at : now(),
    }))
    .slice(-6)
  return items.length === 0 ? {} : { taskMaintenancePending: items }
}

export const NATIVE_ROLES = ['primary', 'thread', 'secondary']
export const NATIVE_ORIGINS = ['create', 'fresh', 'reset', 'fork', 'board', 'legacy']

/**
 * One native Session the team knows about. The registry outlives the
 * participant pointers: a superseded, forked or archived Session must still
 * resolve to its member so its events, jobs and archive state stay managed.
 */
function normalizeNativeEntry(value) {
  if (value === null || typeof value !== 'object') return null
  if (typeof value.memberId !== 'string' || value.memberId === '' || typeof value.sessionId !== 'string' || value.sessionId === '') return null
  const stamp = (field) => (Number.isFinite(value[field]) ? value[field] : null)
  return {
    memberId: value.memberId,
    sessionId: value.sessionId,
    threadId: typeof value.threadId === 'string' && value.threadId !== '' ? value.threadId : null,
    role: NATIVE_ROLES.includes(value.role) ? value.role : 'secondary',
    origin: NATIVE_ORIGINS.includes(value.origin) ? value.origin : 'legacy',
    parentId: typeof value.parentId === 'string' && value.parentId !== '' ? value.parentId : null,
    createdAt: Number.isFinite(value.createdAt) ? value.createdAt : now(),
    supersededAt: stamp('supersededAt'),
    archivedAt: stamp('archivedAt'),
    archivedBy: stamp('archivedAt') === null ? null : (['user', 'team', 'legacy-plugin'].includes(value.archivedBy) ? value.archivedBy : 'team'),
    ...(typeof value.firstMessageId === 'string' && value.firstMessageId !== '' ? { firstMessageId: value.firstMessageId } : {}),
  }
}

const TASK_LOG_LIMIT = 100
const TASK_LOG_TEXT = 400
export const TASK_LOG_KINDS = ['created', 'status', 'progress', 'merged', 'mr', 'note', 'assign']

function normalizeTaskLog(value) {
  if (!Array.isArray(value)) return []
  return value
    .filter((item) => item !== null && typeof item === 'object' && typeof item.text === 'string')
    .map((item) => ({
      at: Number.isFinite(item.at) ? item.at : now(),
      actor: typeof item.actor === 'string' && item.actor !== '' ? item.actor : 'system',
      kind: TASK_LOG_KINDS.includes(item.kind) ? item.kind : 'note',
      text: clip(item.text, TASK_LOG_TEXT),
    }))
    .slice(-TASK_LOG_LIMIT)
}

function normalizeMergedFrom(value) {
  if (!Array.isArray(value)) return []
  return value
    .filter((item) => item !== null && typeof item === 'object')
    .map((item) => ({ number: Number.isInteger(item.number) ? item.number : null, title: clip(item.title, TASK_TITLE_LIMIT), at: Number.isFinite(item.at) ? item.at : now() }))
    .slice(-200)
}

function emptyTaskCounts() {
  return { todo: 0, doing: 0, review: 0, done: 0, blocked: 0, total: 0 }
}

export { isSecurityReviewer }

function memberName(value) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name || name.length > 80 || /[@\p{Cc}]/u.test(name) || /^(all|user)$/i.test(name)) {
    throw new Error('use a member name of 1–80 characters without @ or control characters. The names all and user are reserved')
  }
  return name
}

function firstWorker(team, ids = team.memberOrder) {
  return ids.find((id) => team.members[id] !== undefined && !isSecurityReviewer(team.members[id])) ?? null
}

function resolveCoordinator(team, participantIds, preferred = null) {
  if (typeof preferred === 'string' && participantIds.includes(preferred) && !isSecurityReviewer(team.members[preferred])) return preferred
  if (typeof team.leaderId === 'string' && participantIds.includes(team.leaderId) && !isSecurityReviewer(team.members[team.leaderId])) return team.leaderId
  return firstWorker(team, participantIds)
}

const documentLinks = createDocumentLinks()

export class TeamStore {
  constructor(options) {
    this.dataDir = options.dataDir
    this.stateFile = join(this.dataDir, 'state.json')
    this.defaultCwd = validCwd(options.defaultCwd, process.cwd())
    this.defaults = {
      provider: typeof options.defaultProvider === 'string' ? options.defaultProvider : '',
      model: typeof options.defaultModel === 'string' ? options.defaultModel : '',
    }
    this.initialMembers = options.initialMembers
    this.initialLeader = options.initialLeader
    this.state = null
    this.timer = null
    this.persistInFlight = false
    this.persistPending = false
    this.persistPromise = null
    this.logger = options.logger
    // Default-feed versions per team session, in memory only: the random
    // epoch makes a version from an earlier Host never match after a restart.
    this.feedEpoch = randomUUID().slice(0, 8)
    this.feedCounters = new Map()
    this.nativeMemberCache = new WeakMap()
  }

  invalidateNativeIndex(team) {
    if (team !== null && team !== undefined && typeof team === 'object') {
      this.nativeMemberCache.delete(team)
    }
  }

  /** Opaque version of one team session's default feed (non-thread messages). */
  feedVersion(sessionId) {
    return `${this.feedEpoch}.${this.feedCounters.get(sessionId) ?? 0}`
  }

  /** Record a change to the default feed; thread-only changes pass `threadId`. */
  bumpFeed(sessionId, threadId = null) {
    if (typeof threadId === 'string' && threadId !== '') return
    this.feedCounters.set(sessionId, (this.feedCounters.get(sessionId) ?? 0) + 1)
  }

  load() {
    mkdirSync(this.dataDir, { recursive: true })
    const parsed = this.readState()
    this.backupPreRegistryState(parsed)
    this.state = this.normalize(parsed)
    if (!Array.isArray(Object.keys(this.state.teams)) || Object.keys(this.state.teams).length === 0) this.ensureDefaultTeam()
    this.persist()
    return this.state
  }

  /**
   * 3.47 adds the native Session registry and rewrites pointers on load; keep
   * one untouched copy of a state written by an older build so a downgrade or
   * a migration bug can be undone by hand.
   */
  backupPreRegistryState(parsed) {
    if (parsed === null || typeof parsed !== 'object') return
    const teams = parsed.teams !== null && typeof parsed.teams === 'object' ? Object.values(parsed.teams) : []
    if (teams.some((team) => team !== null && typeof team === 'object' && team.nativeSessions !== undefined)) return
    const backup = `${this.stateFile}.pre-3.47.bak`
    if (existsSync(backup) || !existsSync(this.stateFile)) return
    try {
      copyFileSync(this.stateFile, backup, fsConstants.COPYFILE_EXCL)
    } catch (error) {
      this.logger?.warn?.(`team state backup failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Read the persisted state. A corrupt file, or one written by a newer build,
   * is moved aside (and logged) before this build writes its own state, so a
   * truncated write or a plugin downgrade can never silently destroy it.
   */
  readState() {
    let text
    try {
      text = readFileSync(this.stateFile, 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') this.logger?.warn?.(`team state read failed: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      this.quarantineStateFile('corrupt')
      return null
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.quarantineStateFile('corrupt')
      return null
    }
    if (Number.isFinite(parsed.version) && parsed.version > STATE_VERSION) {
      // Load the newer state best effort after preserving it, so a downgrade
      // neither crashes nor replaces data that only the newer build understands.
      this.quarantineStateFile(`forward-v${parsed.version}`)
    }
    return parsed
  }

  quarantineStateFile(reason) {
    const backup = `${this.stateFile}.${reason}-${Date.now()}`
    try {
      renameSync(this.stateFile, backup)
      const detail = reason === 'corrupt' ? 'is corrupt' : `comes from a newer version (${reason})`
      this.logger?.warn?.(`team state file ${detail}; moved to ${backup}`)
    } catch (error) {
      this.logger?.warn?.(`team state file backup failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  normalize(input) {
    const raw = input !== null && typeof input === 'object' ? input : {}
    const isLegacy = raw.version !== STATE_VERSION
    const state = {
      version: STATE_VERSION,
      activeTeamId: typeof raw.activeTeamId === 'string' ? raw.activeTeamId : null,
      teams: {},
      // Set once the startup restore of legacy plugin auto-archives has run;
      // afterwards archived member Sessions stay archived.
      ...(Number.isFinite(raw.unarchiveMigratedAt) ? { unarchiveMigratedAt: raw.unarchiveMigratedAt } : {}),
    }
    const teams = raw.teams !== null && typeof raw.teams === 'object' ? raw.teams : {}
    for (const [id, value] of Object.entries(teams)) {
      if (value === null || typeof value !== 'object') continue
      const teamId = typeof value.id === 'string' && value.id.length > 0 ? value.id : id
      const team = {
        id: teamId,
        name: cleanName(value.name, 'team'),
        cwd: validCwd(value.cwd, this.defaultCwd),
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : now(),
        leaderId: typeof value.leaderId === 'string' ? value.leaderId : null,
        memberOrder: Array.isArray(value.memberOrder) ? value.memberOrder.filter((memberId) => typeof memberId === 'string') : [],
        members: {},
        workspaceOrder: Array.isArray(value.workspaceOrder) ? value.workspaceOrder.filter((workspaceId) => typeof workspaceId === 'string') : [],
        workspaces: {},
        activeWorkspaceId: null,
        sessionOrder: Array.isArray(value.sessionOrder) ? value.sessionOrder.filter((sessionId) => typeof sessionId === 'string') : [],
        sessions: {},
        activeSessionId: typeof value.activeSessionId === 'string' ? value.activeSessionId : null,
        taskOrder: Array.isArray(value.taskOrder) ? value.taskOrder.filter((taskId) => typeof taskId === 'string') : [],
        tasks: {},
        mergeRequestOrder: Array.isArray(value.mergeRequestOrder) ? value.mergeRequestOrder.filter((mrId) => typeof mrId === 'string') : [],
        mergeRequests: {},
        removedMergeRequestUrls: Array.isArray(value.removedMergeRequestUrls) ? value.removedMergeRequestUrls.filter((url) => typeof url === 'string') : [],
        ...(value.followUpState?.items && typeof value.followUpState.items === 'object' ? { followUpState: value.followUpState } : {}),
        notepad: Array.isArray(value.notepad) ? value.notepad.map(normalizeNote).filter(Boolean) : [],
        readMarks: normalizeReadMarks(value.readMarks),
        nativeSessions: {},
        removedMembers: {},
        taskAliases: {},
      }
      const members = value.members !== null && typeof value.members === 'object' ? value.members : {}
      for (const [memberId, member] of Object.entries(members)) {
        if (member === null || typeof member !== 'object') continue
        const id = typeof member.id === 'string' && member.id.length > 0 ? member.id : memberId
        team.members[id] = {
          id,
          name: cleanName(member.name, id),
          provider: typeof member.provider === 'string' ? member.provider : this.defaults.provider,
          model: typeof member.model === 'string' ? member.model : this.defaults.model,
          reasoningEffort: typeof member.reasoningEffort === 'string' ? member.reasoningEffort.trim() : '',
          prompt: typeof member.prompt === 'string' ? clip(member.prompt, 8000) : '',
          role: cleanRole(member.role),
          responsibilities: cleanResponsibilities(member.responsibilities),
          formerNames: Array.isArray(member.formerNames)
            ? [...new Set(member.formerNames.filter((entry) => typeof entry === 'string' && entry.trim() !== '').map((entry) => entry.trim()))].slice(-8)
            : [],
          createdAt: Number.isFinite(member.createdAt) ? member.createdAt : now(),
          lastUserText: clip(member.lastUserText, 2000),
          // The marker stops a replayed turn/end from posting the same reply twice after a reload.
          ...(typeof member.lastCommittedMarker === 'string' && member.lastCommittedMarker !== '' ? { lastCommittedMarker: member.lastCommittedMarker.slice(0, 300) } : {}),
        }
        if (!team.memberOrder.includes(id)) team.memberOrder.push(id)
      }
      team.memberOrder = team.memberOrder.filter((id) => team.members[id] !== undefined)

      const rawWorkspaces = value.workspaces !== null && typeof value.workspaces === 'object' ? value.workspaces : {}
      for (const [workspaceId, workspace] of Object.entries(rawWorkspaces)) {
        if (workspace === null || typeof workspace !== 'object') continue
        const idValue = typeof workspace.id === 'string' && workspace.id.length > 0 ? workspace.id : workspaceId
        const path = storedPath(workspace.path, team.cwd)
        team.workspaces[idValue] = {
          id: idValue,
          name: cleanName(workspace.name, workspaceName(path)),
          path,
          createdAt: Number.isFinite(workspace.createdAt) ? workspace.createdAt : team.createdAt,
        }
        if (!team.workspaceOrder.includes(idValue)) team.workspaceOrder.push(idValue)
      }
      team.workspaceOrder = team.workspaceOrder.filter((id) => team.workspaces[id] !== undefined)
      if (team.workspaceOrder.length === 0) {
        // Every team owns at least one workspace; for a v2 state this is the old cwd.
        const idValue = newWorkspaceId()
        team.workspaces[idValue] = { id: idValue, name: workspaceName(team.cwd), path: team.cwd, createdAt: team.createdAt }
        team.workspaceOrder.push(idValue)
      }
      team.activeWorkspaceId = typeof value.activeWorkspaceId === 'string' && isTeamWorkspace(team, value.activeWorkspaceId)
        ? value.activeWorkspaceId
        : team.workspaceOrder[0]
      // team.cwd is a compatibility mirror: older snapshots and runtime code read it as the working directory.
      team.cwd = team.workspaces[team.activeWorkspaceId].path

      const legacyNativeSessions = new Map()
      for (const [rawMemberId, rawMember] of Object.entries(members)) {
        if (rawMember === null || typeof rawMember !== 'object') continue
        const id = typeof rawMember.id === 'string' && rawMember.id.length > 0 ? rawMember.id : rawMemberId
        if (typeof rawMember.sessionId === 'string' && rawMember.sessionId.length > 0) legacyNativeSessions.set(id, rawMember.sessionId)
      }
      const sessions = value.sessions !== null && typeof value.sessions === 'object' ? value.sessions : {}
      for (const [sessionId, session] of Object.entries(sessions)) {
        if (session === null || typeof session !== 'object') continue
        const idValue = typeof session.id === 'string' && session.id.length > 0 ? session.id : sessionId
        const participantIds = Array.isArray(session.participantIds)
          ? session.participantIds.filter((memberId) => typeof memberId === 'string' && team.members[memberId] !== undefined)
          : []
        const participantSessions = {}
        if (session.participantSessions !== null && typeof session.participantSessions === 'object') {
          for (const [memberId, nativeSessionId] of Object.entries(session.participantSessions)) {
            if (participantIds.includes(memberId) && typeof nativeSessionId === 'string' && nativeSessionId.length > 0) {
              participantSessions[memberId] = nativeSessionId
            }
          }
        }
        const messages = Array.isArray(session.messages) ? session.messages.filter((message) => message?.role !== 'progress').slice(-MESSAGE_LIMIT) : []
        // v4 separates the default conversation from explicit threads. Older
        // states used messages/threads for an unfinished thread experiment;
        // flatten those messages into the default conversation and start new
        // threads only when the user explicitly opens one.
        const sourceVersion = Number.isFinite(raw.version) ? raw.version : 1
        if (sourceVersion < 4) {
          for (const message of messages) delete message.threadId
        }
        const threads = {}
        if (sourceVersion >= 4 && session.threads !== null && typeof session.threads === 'object') {
          for (const [rawThreadId, rawThread] of Object.entries(session.threads)) {
            if (rawThread === null || typeof rawThread !== 'object') continue
            const threadId = typeof rawThread.id === 'string' && rawThread.id.length > 0 ? rawThread.id : rawThreadId
            const threadSessions = {}
            if (rawThread.participantSessions !== null && typeof rawThread.participantSessions === 'object') {
              for (const [memberId, nativeSessionId] of Object.entries(rawThread.participantSessions)) {
                if (participantIds.includes(memberId) && typeof nativeSessionId === 'string' && nativeSessionId.length > 0) threadSessions[memberId] = nativeSessionId
              }
            }
            const rootMessageId = typeof rawThread.rootMessageId === 'string' && rawThread.rootMessageId.length > 0 ? rawThread.rootMessageId : null
            threads[threadId] = {
              id: threadId,
              title: cleanName(rawThread.title, threadTitleFromMessages(messages.filter((message) => message.threadId === threadId))),
              createdAt: Number.isFinite(rawThread.createdAt) ? rawThread.createdAt : now(),
              lastAt: Number.isFinite(rawThread.lastAt) ? rawThread.lastAt : now(),
              rootMessageId,
              ownerId: typeof rawThread.ownerId === 'string' && participantIds.includes(rawThread.ownerId) ? rawThread.ownerId : null,
              participantSessions: threadSessions,
            }
          }
        }
        // A thread reply whose thread record vanished must stay visible in the
        // default conversation rather than becoming unreachable.
        for (const message of messages) {
          if (typeof message.threadId === 'string' && threads[message.threadId] === undefined) delete message.threadId
          // Old releases did not record delivery. Direct user messages can be
          // backfilled unambiguously from their target; broadcasts cannot.
          if (message?.role === 'user' && message.name === 'user'
            && typeof message.memberId === 'string' && message.memberId !== ''
            && (message.delivery === undefined || message.delivery === null)) {
            message.delivery = { memberIds: [message.memberId], failedIds: [], at: Number.isFinite(message.at) ? message.at : now() }
          }
          // A delivery still queued when the previous Host stopped never
          // completed; report it as failed instead of "delivering" forever.
          const stuck = Array.isArray(message?.delivery?.pendingIds) ? message.delivery.pendingIds : []
          if (stuck.length > 0) {
            message.delivery = { ...message.delivery, failedIds: [...new Set([...(message.delivery.failedIds ?? []), ...stuck])], pendingIds: [] }
          }
        }
        const primaryWorkspaceId = isTeamWorkspace(team, session.workspaceId)
          ? session.workspaceId
          : (isLegacy ? team.activeWorkspaceId : null)
        const sessionWorkspaceIdList = sessionWorkspaceIds(team, primaryWorkspaceId, session.workspaceIds)
        team.sessions[idValue] = {
          id: idValue,
          title: cleanName(session.title, 'session'),
          createdAt: Number.isFinite(session.createdAt) ? session.createdAt : now(),
          coordinatorId: resolveCoordinator(team, participantIds, session.coordinatorId),
          participantIds,
          participantSessions,
          threads,
          defaultThreadId: null,
          // v2 sessions had no workspace; they inherit the migrated default workspace.
          workspaceId: primaryWorkspaceId,
          workspaceIds: sessionWorkspaceIdList,
          // A custom path survives a reload only while it is still a directory;
          // otherwise the session falls back to its registered workspace.
          workspacePath: existingDirectory(session.workspacePath),
          archived: session.archived === true,
          archivedAt: session.archived === true && Number.isFinite(session.archivedAt) ? session.archivedAt : null,
          // Progress/tool-call rows belong in the right sidebar, not in the
          // shared conversation; drop rows written by older plugin versions.
          messages,
          ...(normalizeTaskBoardSession(session.taskBoardSession, participantIds) ?? {}),
          ...normalizeMaintenancePending(session.taskMaintenancePending),
        }
        if (!team.sessionOrder.includes(idValue)) team.sessionOrder.push(idValue)
      }

      // Upgrade from v1: one implicit session per team, preserving native ids.
      if (isLegacy && Object.keys(team.sessions).length === 0 && team.memberOrder.length > 0) {
        const idValue = newSessionId()
        const participantSessions = {}
        for (const member of Object.values(team.members)) {
          const legacyNative = legacyNativeSessions.get(member.id)
          if (legacyNative !== undefined) participantSessions[member.id] = legacyNative
        }
        team.sessions[idValue] = {
          id: idValue,
          title: 'main',
          createdAt: now(),
          coordinatorId: team.leaderId ?? team.memberOrder[0],
          participantIds: [...team.memberOrder],
          participantSessions,
          archived: false,
          archivedAt: null,
          workspacePath: null,
          workspaceId: team.activeWorkspaceId,
          workspaceIds: [team.activeWorkspaceId],
          messages: Array.isArray(value.messages) ? value.messages.filter((message) => message?.role !== 'progress').slice(-MESSAGE_LIMIT) : [],
        }
        team.sessionOrder.push(idValue)
      }
      for (const member of Object.values(team.members)) delete member.sessionId
      const rawRemoved = value.removedMembers !== null && typeof value.removedMembers === 'object' ? value.removedMembers : {}
      for (const [removedId, removed] of Object.entries(rawRemoved)) {
        if (removed === null || typeof removed !== 'object' || team.members[removedId] !== undefined) continue
        team.removedMembers[removedId] = { name: cleanName(removed.name, removedId), removedAt: Number.isFinite(removed.removedAt) ? removed.removedAt : now() }
      }
      const rawNative = value.nativeSessions !== null && typeof value.nativeSessions === 'object' ? value.nativeSessions : {}
      for (const [nativeId, entry] of Object.entries(rawNative)) {
        const normalized = normalizeNativeEntry(entry)
        if (normalized !== null) team.nativeSessions[nativeId] = normalized
      }
      this.syncNativeRegistry(team)
      team.sessionOrder = team.sessionOrder.filter((id) => team.sessions[id] !== undefined)
      if (team.activeSessionId === null || team.sessions[team.activeSessionId] === undefined || team.sessions[team.activeSessionId].archived === true) {
        team.activeSessionId = team.sessionOrder.find((id) => team.sessions[id].archived !== true) ?? null
      }
      if (!Object.hasOwn(team.members, team.leaderId) || isSecurityReviewer(team.members[team.leaderId])) team.leaderId = firstWorker(team)
      if (team.memberOrder.length === 0) team.leaderId = null

      const tasks = value.tasks !== null && typeof value.tasks === 'object' ? value.tasks : {}
      for (const [taskId, task] of Object.entries(tasks)) {
        const normalized = this.normalizeTask(team, task, taskId)
        if (normalized === null) continue
        team.tasks[normalized.id] = normalized
        if (!team.taskOrder.includes(normalized.id)) team.taskOrder.push(normalized.id)
      }
      team.taskOrder = team.taskOrder.filter((id) => team.tasks[id] !== undefined)
      // Stable per-team task numbers back old tasks in taskOrder order; later
      // duplicates are renumbered instead of making references ambiguous.
      const usedNumbers = new Set()
      for (const taskId of team.taskOrder) {
        const task = team.tasks[taskId]
        if (task.number !== null && !usedNumbers.has(task.number)) usedNumbers.add(task.number)
        else task.number = null
      }
      let nextNumber = 1
      for (const taskId of team.taskOrder) {
        const task = team.tasks[taskId]
        if (task.number !== null) continue
        while (usedNumbers.has(nextNumber)) nextNumber += 1
        task.number = nextNumber
        usedNumbers.add(nextNumber)
      }
      team.taskNumberSeq = Math.max(Number.isInteger(value.taskNumberSeq) ? value.taskNumberSeq : 0, 0, ...usedNumbers)
      const rawAliases = value.taskAliases !== null && typeof value.taskAliases === 'object' ? value.taskAliases : {}
      for (const [number, taskId] of Object.entries(rawAliases)) {
        if (!/^\d+$/.test(number) || usedNumbers.has(Number(number)) || typeof taskId !== 'string' || team.tasks[taskId] === undefined) continue
        team.taskAliases[number] = taskId
      }

      const mergeRequests = value.mergeRequests !== null && typeof value.mergeRequests === 'object' ? value.mergeRequests : {}
      for (const [mrId, mr] of Object.entries(mergeRequests)) {
        if (mr === null || typeof mr !== 'object') continue
        const normalized = normalizeMergeRequest(team, mr, mrId)
        team.mergeRequests[normalized.id] = normalized
        if (!team.mergeRequestOrder.includes(normalized.id)) team.mergeRequestOrder.push(normalized.id)
      }
      team.mergeRequestOrder = team.mergeRequestOrder.filter((id) => team.mergeRequests[id] !== undefined)

      state.teams[teamId] = team
    }
    if (typeof state.activeTeamId !== 'string' || state.teams[state.activeTeamId] === undefined) {
      state.activeTeamId = Object.keys(state.teams)[0] ?? null
    }
    return state
  }

  normalizeTask(team, value, fallbackId) {
    if (value === null || typeof value !== 'object') return null
    const id = typeof value.id === 'string' && value.id.length > 0 ? value.id : fallbackId
    const createdAt = Number.isFinite(value.createdAt) ? value.createdAt : now()
    const updatedAt = Number.isFinite(value.updatedAt) ? value.updatedAt : createdAt
    const status = TASK_STATUSES.includes(value.status) ? value.status : 'todo'
    return {
      id,
      title: cleanTaskTitle(value.title) || 'task',
      description: typeof value.description === 'string' ? clip(value.description, TASK_DESCRIPTION_LIMIT) : '',
      status,
      priority: TASK_PRIORITIES.includes(value.priority) ? value.priority : 'normal',
      assigneeId: isTeamMember(team, value.assigneeId) ? value.assigneeId : null,
      collaboratorIds: Array.isArray(value.collaboratorIds)
        ? [...new Set(value.collaboratorIds.filter((id) => typeof id === 'string' && isTeamMember(team, id)))]
        : [],
      ...(typeof value.formerAssigneeId === 'string' && value.formerAssigneeId !== '' ? { formerAssigneeId: value.formerAssigneeId } : {}),
      sessionId: isTeamSession(team, value.sessionId) ? value.sessionId : null,
      workspaceId: isTeamWorkspace(team, value.workspaceId) ? value.workspaceId : null,
      createdAt,
      updatedAt,
      completedAt: Number.isFinite(value.completedAt) ? value.completedAt : (status === 'done' ? updatedAt : null),
      completedBy: typeof value.completedBy === 'string' && isTeamMember(team, value.completedBy) ? value.completedBy : null,
      number: Number.isInteger(value.number) && value.number > 0 ? value.number : null,
      origin: ['manual', 'derived', 'message', 'member'].includes(value.origin) ? value.origin : 'manual',
      sourceMessageId: typeof value.sourceMessageId === 'string' && value.sourceMessageId.length > 0 ? value.sourceMessageId : null,
      userFields: Array.isArray(value.userFields) ? [...new Set(value.userFields.filter((field) => ['title','description','status','priority','assigneeId','sessionId','workspaceId','result'].includes(field)))] : [],
      userEditedAt: Number.isFinite(value.userEditedAt) ? value.userEditedAt : null,
      result: typeof value.result === 'string' ? clip(value.result, TASK_TEXT_LIMIT) : '',
      ...(typeof value.leadSummary?.id === 'string' && SUMMARY_FIELDS.every((key) => typeof value.leadSummary[key] === 'string')
        ? { leadSummary: value.leadSummary } : {}),
      ...(Array.isArray(value.recentEvidence) ? { recentEvidence: value.recentEvidence.filter((row) => row && typeof row.id === 'string' && Number.isFinite(row.at) && typeof row.text === 'string').slice(-6) } : {}),
      statusAt: Number.isFinite(value.statusAt) ? value.statusAt : (status === 'done' && Number.isFinite(value.completedAt) ? value.completedAt : updatedAt),
      log: normalizeTaskLog(value.log),
      logArchived: Number.isInteger(value.logArchived) && value.logArchived > 0 ? value.logArchived : 0,
      mergedFrom: normalizeMergedFrom(value.mergedFrom),
    }
  }

  ensureDefaultTeam() {
    const names = this.initialMembers === undefined ? ['a', 'b', 'c'] : this.initialMembers
    if (!Array.isArray(names) || !names.length) throw new Error('initialMembers must be a non-empty array of names')
    return this.addTeam({ name: 'team', cwd: this.defaultCwd, initialMembers: names, initialLeader: this.initialLeader })
  }

  get teams() {
    return this.state.teams
  }

  team(teamId) {
    return this.state.teams[teamId] ?? null
  }

  activeTeam() {
    return this.team(this.state.activeTeamId)
  }

  allTeams() {
    return Object.values(this.state.teams).sort((left, right) => left.createdAt - right.createdAt)
  }

  addTeam({ name, cwd, makeActive = true, initialMembers = [], initialLeader }) {
    const id = `team-${randomUUID()}`
    const requested = typeof cwd === 'string' ? cwd.trim() : ''
    const path = requested === '' ? this.defaultCwd : requireDirectory(requested)
    const workspace = { id: newWorkspaceId(), name: workspaceName(path), path, createdAt: now() }
    const team = {
      id,
      name: cleanName(name, 'team'),
      cwd: path,
      createdAt: now(),
      leaderId: null,
      memberOrder: [],
      members: {},
      workspaceOrder: [workspace.id],
      workspaces: { [workspace.id]: workspace },
      activeWorkspaceId: workspace.id,
      sessionOrder: [],
      sessions: {},
      activeSessionId: null,
      taskOrder: [],
      tasks: {},
      mergeRequestOrder: [],
      mergeRequests: {},
      removedMergeRequestUrls: [],
      notepad: [],
      readMarks: {},
      nativeSessions: {},
      removedMembers: {},
      taskAliases: {},
    }
    // Build the roster off-store. A failed name or leader check must not
    // switch the active team or leave a partial team on disk.
    if (!Array.isArray(initialMembers)) throw new Error('initialMembers must be an array of names')
    for (const value of initialMembers) {
      const name = memberName(value)
      if (isSecurityReviewer({ name })) throw new Error('sec and security are reserved for approval reviewers')
      this.insertMember(team, { name })
    }
    if (initialLeader !== undefined) {
      const leader = this.findMemberByName(team, memberName(initialLeader))
      if (!leader) throw new Error('initialLeader must name an initial team member')
      team.leaderId = leader.id
    }
    const hasWorkers = team.memberOrder.length > 0
    this.insertMember(team, { name: 'sec' })
    const participantIds = [...team.memberOrder]
    this.state.teams[id] = team
    if (makeActive || this.state.activeTeamId === null) this.state.activeTeamId = id
    if (hasWorkers) this.addSession(id, { title: 'main', participantIds })
    else this.persist()
    return team
  }

  renameTeam(teamId, name) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    team.name = cleanName(name, team.name)
    this.persist()
    return team
  }

  setTeamCwd(teamId, cwd) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const next = requireDirectory(cwd)
    const workspace = team.workspaces[team.activeWorkspaceId]
    if (workspace === undefined) throw new Error('team has no active workspace')
    // The v2 cwd setting now edits the active workspace path so `team.cwd`,
    // the workspace list and the runtime agree on one directory.
    workspace.path = next
    team.cwd = next
    this.persist()
    return team
  }

  removeTeam(teamId) {
    if (this.team(teamId) === null) throw new Error('team not found')
    delete this.state.teams[teamId]
    if (this.state.activeTeamId === teamId) this.state.activeTeamId = this.allTeams()[0]?.id ?? null
    this.persist()
  }

  setActiveTeam(teamId) {
    if (this.team(teamId) === null) throw new Error('team not found')
    this.state.activeTeamId = teamId
    this.persist()
  }

  workspace(teamId, workspaceId) {
    return this.team(teamId)?.workspaces[workspaceId] ?? null
  }

  activeWorkspace(team) {
    return team?.workspaces[team.activeWorkspaceId] ?? null
  }

  /** Directory a team session's member agents work in; falls back to the active workspace, then team.cwd. */
  workspacePath(team, session) {
    if (session !== null && session !== undefined && typeof session.workspacePath === 'string' && session.workspacePath.length > 0) {
      return session.workspacePath
    }
    if (session !== null && session !== undefined && typeof session.workspaceId === 'string') {
      const pinned = team.workspaces[session.workspaceId]
      if (pinned !== undefined) return pinned.path
    }
    const active = team.workspaces[team.activeWorkspaceId]
    return active !== undefined ? active.path : team.cwd
  }

  addWorkspace(teamId, input) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    if (typeof input.path !== 'string' || input.path.trim() === '') throw new Error('workspace path is required')
    const path = requireDirectory(input.path)
    const id = newWorkspaceId()
    const workspace = { id, name: cleanName(input.name, workspaceName(path)), path, createdAt: now() }
    team.workspaces[id] = workspace
    team.workspaceOrder.push(id)
    this.persist()
    return workspace
  }

  updateWorkspace(teamId, workspaceId, input) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const workspace = team.workspaces[workspaceId]
    if (workspace === undefined) throw new Error('workspace not found')
    let nextPath = null
    if (input.path !== undefined && input.path !== null) {
      if (typeof input.path !== 'string' || input.path.trim() === '') throw new Error('workspace path is required')
      nextPath = requireDirectory(input.path)
    }
    if (typeof input.name === 'string') workspace.name = cleanName(input.name, workspace.name)
    if (nextPath !== null) {
      workspace.path = nextPath
      if (team.activeWorkspaceId === workspace.id) team.cwd = nextPath
    }
    this.persist()
    return workspace
  }

  removeWorkspace(teamId, workspaceId) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    if (team.workspaces[workspaceId] === undefined) throw new Error('workspace not found')
    if (team.workspaceOrder.length <= 1) throw new Error('a team needs at least one workspace')
    delete team.workspaces[workspaceId]
    team.workspaceOrder = team.workspaceOrder.filter((id) => id !== workspaceId)
    // Workspace references are cleared, not reassigned: the active workspace
    // becomes the fallback that sessions and tasks without a pinned workspace use.
    if (team.activeWorkspaceId === workspaceId) {
      team.activeWorkspaceId = team.workspaceOrder[0]
      team.cwd = team.workspaces[team.activeWorkspaceId].path
    }
    for (const session of Object.values(team.sessions)) {
      session.workspaceIds = (Array.isArray(session.workspaceIds) ? session.workspaceIds : [])
        .filter((id) => id !== workspaceId && isTeamWorkspace(team, id))
      if (session.workspaceId === workspaceId) session.workspaceId = session.workspaceIds[0] ?? null
      if (session.workspaceId !== null && !session.workspaceIds.includes(session.workspaceId)) session.workspaceIds.unshift(session.workspaceId)
    }
    for (const task of Object.values(team.tasks)) {
      if (task.workspaceId === workspaceId) task.workspaceId = null
    }
    this.persist()
  }

  setActiveWorkspace(teamId, workspaceId) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const workspace = team.workspaces[workspaceId]
    if (workspace === undefined) throw new Error('workspace not found')
    team.activeWorkspaceId = workspaceId
    team.cwd = workspace.path
    this.persist()
  }

  member(teamId, memberId) {
    const members = this.team(teamId)?.members
    return members && Object.hasOwn(members, memberId) ? members[memberId] : null
  }

  session(teamId, sessionId) {
    return this.team(teamId)?.sessions[sessionId] ?? null
  }

  activeSession(teamId) {
    const team = this.team(teamId)
    if (team === null) return null
    const session = team.sessions[team.activeSessionId] ?? null
    return session !== null && session.archived !== true ? session : null
  }

  findMemberByName(team, name) {
    return memberDirectory(Object.values(team.members)).find(String(name ?? ''))
  }

  findSessionByName(team, name) {
    const target = String(name ?? '').trim().toLowerCase()
    if (target.length === 0) return null
    return team.sessionOrder.map((id) => team.sessions[id]).find((session) => session.title.toLowerCase() === target) ?? null
  }

  /** Resolve a task by id or exact (case-insensitive) title; ambiguous titles demand an id. */
  findTask(team, ref) {
    const target = String(ref ?? '').trim()
    if (target.length === 0) return null
    const byId = team.tasks[target]
    if (byId !== undefined) return byId
    const numberMatch = /^(?:任务|task|#)\s*#?\s*(\d+)$/i.exec(target)
    if (numberMatch !== null) {
      const number = Number(numberMatch[1])
      const byNumber = team.taskOrder.map((id) => team.tasks[id]).filter((task) => task.number === number)
      if (byNumber.length > 1) throw new Error(`task number is ambiguous: ${target}; use the task id`)
      // A merged task number keeps resolving to the task it was merged into.
      return byNumber[0] ?? team.tasks[team.taskAliases?.[String(number)]] ?? null
    }
    const matches = team.taskOrder
      .map((id) => team.tasks[id])
      .filter((task) => task.title.toLowerCase() === target.toLowerCase())
    if (matches.length > 1) throw new Error(`task title is ambiguous: ${target}; use the task id`)
    if (!matches.length && /^\d+$/.test(target)) return this.findTask(team, '#' + target)
    return matches[0] ?? null
  }

  /** Resolve a workspace by id or exact (case-insensitive) name. */
  findWorkspace(team, ref) {
    const target = String(ref ?? '').trim()
    if (target.length === 0) return null
    const byId = team.workspaces[target]
    if (byId !== undefined) return byId
    const lower = target.toLowerCase()
    return team.workspaceOrder.map((id) => team.workspaces[id]).find((workspace) => workspace.name.toLowerCase() === lower) ?? null
  }

  forEachMember(callback) {
    for (const team of Object.values(this.state.teams)) {
      for (const member of Object.values(team.members)) callback(team, member)
    }
  }

  forEachSession(callback) {
    for (const team of Object.values(this.state.teams)) {
      for (const session of Object.values(team.sessions)) callback(team, session)
    }
  }

  findParticipantByNative(nativeSessionId) {
    if (typeof nativeSessionId !== 'string' || nativeSessionId.length === 0) return null
    for (const team of Object.values(this.state.teams)) {
      for (const session of Object.values(team.sessions)) {
        for (const [memberId, stored] of Object.entries(session.participantSessions)) {
          if (stored === nativeSessionId) return { team, session, member: team.members[memberId] ?? null }
        }
      }
    }
    return null
  }

  memberSessionCount(team, memberId) {
    return team.sessionOrder.map((id) => team.sessions[id]).filter((session) => session.participantIds.includes(memberId)).length
  }

  task(teamId, taskId) {
    return this.team(teamId)?.tasks[taskId] ?? null
  }

  nextTaskNumber(team) {
    const stored = Number.isInteger(team.taskNumberSeq) ? team.taskNumberSeq : 0
    return Math.max(stored, ...team.taskOrder.map((taskId) => Number(team.tasks[taskId]?.number) || 0)) + 1
  }

  addTask(teamId, input) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const id = `task-${randomUUID()}`
    const timestamp = now()
    const status = validateStatus(input.status ?? 'todo', input.actor)
    const task = {
      id,
      title: validateTitle(input.title),
      description: validateText(input.description, 'description'),
      status,
      priority: input.priority === undefined || input.priority === null ? 'normal' : validatePriority(input.priority),
      assigneeId: validateAssignee(team, input.assigneeId),
      collaboratorIds: validateCollaborators(team, input.collaboratorIds),
      sessionId: validateSessionRef(team, input.sessionId),
      workspaceId: validateWorkspaceRef(team, input.workspaceId),
      createdAt: timestamp,
      updatedAt: timestamp,
      completedAt: status === 'done' ? timestamp : null,
      completedBy: typeof input.completedBy === 'string' && isTeamMember(team, input.completedBy) ? input.completedBy : null,
      number: this.nextTaskNumber(team),
      origin: ['manual', 'derived', 'message', 'member'].includes(input.origin) ? input.origin : 'manual',
      sourceMessageId: typeof input.sourceMessageId === 'string' && input.sourceMessageId.length > 0 ? input.sourceMessageId : null,
      userFields: [],
      userEditedAt: null,
      result: '',
      statusAt: timestamp,
      log: [],
      logArchived: 0,
      mergedFrom: [],
    }
    this.pushTaskLog(task, { at: timestamp, actor: typeof input.actor === 'string' && input.actor !== '' ? input.actor : 'user', kind: 'created', text: `created as ${status}` })
    team.tasks[id] = task
    team.taskOrder.push(id)
    team.taskNumberSeq = Math.max(Number.isInteger(team.taskNumberSeq) ? team.taskNumberSeq : 0, task.number)
    this.persist()
    return task
  }

  /** Do not acknowledge a user edit or record completion until state.json has been replaced. */
  async saveUserTask(teamId, taskId, input) {
    const team = this.team(teamId)
    const task = team?.tasks[taskId]
    if (!task) throw new Error('task not found')
    const before = { ...task, log: task.log.slice() }
    this.updateTask(teamId, taskId, input, { actor: 'user', persist: false })
    const { updatedAt, userFields, status } = task
    if (!(await this.persist())) {
      // Do not overwrite a concurrent edit while reverting this failed write.
      if (task.updatedAt === updatedAt && task.userFields === userFields) Object.assign(task, before)
      throw new Error('Failed to save task. Please retry.')
    }
    if (before.status !== 'done' && status === 'done' && task.status === 'done') this.recordTaskExperience(team, task)
    return task
  }

  updateTask(teamId, taskId, input, options = {}) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const task = team.tasks[taskId]
    if (task === undefined) throw new Error('task not found')
    const actor = options.actor === 'user' ? 'user' : 'member'
    const previousStatus = task.status
    // Validate the caller's input even when a user-protected field will later
    // be ignored, so malformed tool calls still fail loudly.
    if (input.title !== undefined) validateTitle(input.title)
    if (input.description !== undefined) validateText(input.description, 'description')
    const status = input.status === undefined ? task.status : validateStatus(input.status, actor)
    if (input.priority !== undefined) validatePriority(input.priority)
    if (input.assigneeId !== undefined) validateAssignee(team, input.assigneeId)
    if (input.collaboratorIds !== undefined) validateCollaborators(team, input.collaboratorIds)
    if (input.sessionId !== undefined) validateSessionRef(team, input.sessionId)
    if (input.workspaceId !== undefined) validateWorkspaceRef(team, input.workspaceId)
    if (input.result !== undefined) validateText(input.result, 'result')
    const userFields = new Set(Array.isArray(task.userFields) ? task.userFields : [])
    const fieldNames = ['title', 'description', 'status', 'priority', 'assigneeId', 'collaboratorIds', 'sessionId', 'workspaceId', 'result']
    // A member may maintain a task, but must not overwrite a field the user
    // edited — except the task's assignee and the team leader, who own the
    // task's content.
    const editorId = actor === 'user' ? null : (typeof options.actor === 'string' && options.actor !== '' ? options.actor : '')
    const ownsContent = editorId === null || editorId === task.assigneeId || editorId === team.leaderId
    const allowed = new Set(fieldNames.filter((field) => input[field] !== undefined && (ownsContent || !userFields.has(field))))
    const next = {
      title: allowed.has('title') ? validateTitle(input.title) : task.title,
      description: allowed.has('description') ? validateText(input.description, 'description') : task.description,
      status: allowed.has('status') ? status : task.status,
      priority: allowed.has('priority') ? validatePriority(input.priority) : task.priority,
      assigneeId: allowed.has('assigneeId') ? validateAssignee(team, input.assigneeId) : task.assigneeId,
      collaboratorIds: allowed.has('collaboratorIds') ? validateCollaborators(team, input.collaboratorIds) : (Array.isArray(task.collaboratorIds) ? task.collaboratorIds : []),
      sessionId: allowed.has('sessionId') ? validateSessionRef(team, input.sessionId) : task.sessionId,
      workspaceId: allowed.has('workspaceId') ? validateWorkspaceRef(team, input.workspaceId) : task.workspaceId,
      result: allowed.has('result') ? validateText(input.result, 'result') : task.result,
      completedBy: input.completedBy !== undefined ? (isTeamMember(team, input.completedBy) ? input.completedBy : null) : task.completedBy,
    }
    const previousAssignee = task.assigneeId
    const previousCollaborators = [...(Array.isArray(task.collaboratorIds) ? task.collaboratorIds : [])]
    Object.assign(task, next)
    task.updatedAt = now()
    const logActor = actor === 'user' ? 'user' : (typeof options.actor === 'string' && options.actor !== '' ? options.actor : 'system')
    if (task.status !== previousStatus) {
      task.statusAt = task.updatedAt
      this.pushTaskLog(task, { at: task.updatedAt, actor: logActor, kind: 'status', text: `${previousStatus} → ${task.status}` })
    }
    if (task.assigneeId !== previousAssignee) {
      const name = task.assigneeId === null ? 'nobody' : (team.members[task.assigneeId]?.name ?? task.assigneeId)
      this.pushTaskLog(task, { at: task.updatedAt, actor: logActor, kind: 'assign', text: `assigned to ${name}` })
    }
    if (JSON.stringify(task.collaboratorIds ?? []) !== JSON.stringify(previousCollaborators)) {
      const names = (task.collaboratorIds ?? []).map((id) => team.members[id]?.name ?? id).join(', ')
      this.pushTaskLog(task, { at: task.updatedAt, actor: logActor, kind: 'assign', text: names === '' ? 'collaborators cleared' : `collaborators: ${names}` })
    }
    if (typeof options.note === 'string' && options.note.trim() !== '') {
      this.pushTaskLog(task, { at: task.updatedAt, actor: logActor, kind: 'progress', text: options.note })
    }
    if (actor === 'user') {
      for (const field of allowed) userFields.add(field)
      task.userFields = [...userFields]
      task.userEditedAt = task.updatedAt
    }
    if (task.status !== previousStatus) {
      if (task.status === 'done') {
        task.completedAt = task.updatedAt
        task.completedBy = actor === 'user' ? null : (input.completedBy !== undefined && isTeamMember(team, input.completedBy) ? input.completedBy : task.completedBy ?? null)
        if (options.persist !== false) this.recordTaskExperience(team, task)
      } else {
        task.completedAt = null
        task.completedBy = null
      }
    }
    if (options.persist !== false) this.persist()
    return task
  }

  /**
   * Record a completed task in the assignee's experience file (skills.md).
   * Called only on the transition into `done`, so updates of an already done
   * task do not append the same completion again.
   */
  recordTaskExperience(team, task) {
    if (task.assigneeId === null || task.result.trim().length === 0) return false
    const member = team.members[task.assigneeId]
    if (member === undefined) return false
    try {
      appendTaskExperience(this.dataDir, team.id, member, task)
      return true
    } catch (error) {
      this.logger?.warn?.(`team task experience append failed: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  mergeRequest(teamId, mrId) {
    const team = this.team(teamId)
    if (team === null) return null
    return team.mergeRequests[mrId] ?? null
  }

  isRemovedMergeRequest(team, url) {
    return team.removedMergeRequestUrls.includes(mrLinks.webUrl(url))
  }

  matchingMergeRequests(team, ref) {
    const text = String(ref ?? '').trim()
    if (!text || !team) return []
    if (Object.hasOwn(team.mergeRequests, text)) return [team.mergeRequests[text]]
    const list = trackedMergeRequests(team)
    const url = mrLinks.webUrl(text)
    const number = /^(?:(PR\s*#?|#|(?:MR\s*)?!|MR)\s*)?([1-9]\d*)$/i.exec(text)
    if (number) {
      const provider = !number[1] ? null : /!|MR/i.test(number[1]) ? 'gitlab' : 'github'
      return list.filter((mr) => {
        const ref = mrLinks.refOf(mr.url)
        return ref?.number === number[2] && (!provider || provider === ref.provider)
      })
    }
    return list.filter((mr) => url ? mr.url === url : mr.url === text || mr.title === text)
  }

  findMergeRequest(team, ref) {
    const matches = this.matchingMergeRequests(team, ref)
    return matches.length === 1 ? team.mergeRequests[matches[0].id] : null
  }

  addMergeRequest(teamId, input = {}) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const url = mrLinks.webUrl(input.url) ?? cleanMRUrl(input.url)
    if (url === '') throw new Error('MR url is required')
    const existing = this.findMergeRequest(team, url)
    if (existing !== null) return existing
    const id = `mr-${randomUUID()}`
    const timestamp = now()
    const mr = normalizeMergeRequest(team, {
      id,
      headSha: input.headSha,
      title: input.title,
      url,
      sourceBranch: input.sourceBranch,
      targetBranch: input.targetBranch,
      status: input.status,
      authorId: input.authorId,
      taskId: input.taskId,
      sessionId: input.sessionId,
      createdAt: Number.isFinite(input.createdAt) ? input.createdAt : timestamp,
      updatedAt: timestamp,
    }, id)
    team.mergeRequests[id] = mr
    team.mergeRequestOrder.push(id)
    // An explicit submitMR can start tracking the MR again.
    const key = mrLinks.webUrl(url)
    team.removedMergeRequestUrls = team.removedMergeRequestUrls.filter((entry) => entry !== key)
    this.persist()
    return mr
  }

  updateMergeRequest(teamId, mrId, input = {}) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const mr = team.mergeRequests[mrId]
    if (mr === undefined) throw new Error('merge request not found')
    if (input.url !== undefined) {
      const url = mrLinks.webUrl(input.url) ?? cleanMRUrl(input.url)
      if (url === '') throw new Error('MR url is required')
      const existing = this.findMergeRequest(team, url)
      if (existing && existing.id !== mr.id) throw new Error('MR URL already registered')
      mr.url = url
    }
    if (input.title !== undefined) mr.title = cleanMRTitle(input.title)
    if (input.sourceBranch !== undefined) mr.sourceBranch = String(input.sourceBranch ?? '').slice(0, 300)
    if (input.targetBranch !== undefined) mr.targetBranch = String(input.targetBranch ?? '').slice(0, 300)
    if (input.headSha !== undefined) mr.headSha = input.headSha
    if (input.authorId !== undefined) mr.authorId = isTeamMember(team, input.authorId) ? input.authorId : null
    if (input.taskId !== undefined) mr.taskId = typeof input.taskId === 'string' && team.tasks[input.taskId] !== undefined ? input.taskId : null
    if (input.sessionId !== undefined) mr.sessionId = isTeamSession(team, input.sessionId) ? input.sessionId : null
    if (input.status !== undefined) {
      const status = validateMRStatus(input.status)
      if (mr.status !== status) {
        if (status === 'merged' && (input.mergedAt ?? now()) >= mr.createdAt) mr.needsRollout = true
        else delete mr.needsRollout
        delete mr.rollout
      }
      mr.status = status
      mr.mergedAt = mr.status === 'merged' ? (Number.isFinite(input.mergedAt) ? input.mergedAt : now()) : null
    }
    mr.updatedAt = now()
    this.persist()
    return mr
  }

  addMergeRequestReviewer(teamId, mrId, reviewerName) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const mr = team.mergeRequests[mrId]
    if (mr === undefined) throw new Error('merge request not found')
    const name = cleanName(reviewerName)
    if (name === '') throw new Error('reviewer name is required')
    const reviewers = normalizeMRReviewers(mr.reviewers)
    if (reviewers.includes(name)) return mr
    reviewers.push(name)
    mr.reviewers = reviewers
    mr.updatedAt = now()
    this.persist()
    return mr
  }

  async removeMergeRequest(teamId, mrId, expectedUpdatedAt) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    if (!Object.hasOwn(team.mergeRequests, mrId)) throw new Error('merge request not found')
    const mr = team.mergeRequests[mrId]
    if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== mr.updatedAt) throw new Error('MR changed. Refresh and confirm again.')
    const index = team.mergeRequestOrder.indexOf(mrId)
    const key = mrLinks.webUrl(mr.url)
    const remember = key !== null && !team.removedMergeRequestUrls.includes(key)
    const state = team.followUpState
    const item = state?.items[mrId]
    const oversight = state?.oversight
    if (item) {
      delete state.items[mrId]
      if (oversight) state.oversight = oversight.filter((issue) => issue.ref !== item.ref)
    }
    if (remember) team.removedMergeRequestUrls.push(key)
    delete team.mergeRequests[mrId]
    team.mergeRequestOrder = team.mergeRequestOrder.filter((id) => id !== mrId)
    if (!(await this.persist())) {
      team.mergeRequests[mrId] = mr
      team.mergeRequestOrder.splice(index, 0, mrId)
      if (remember) team.removedMergeRequestUrls = team.removedMergeRequestUrls.filter((url) => url !== key)
      if (item) {
        state.items[mrId] = item
        if (oversight) state.oversight = oversight
      }
      throw new Error('Failed to save MR removal. Please retry.')
    }
    return true
  }

  removeTask(teamId, taskId) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    if (team.tasks[taskId] === undefined) throw new Error('task not found')
    delete team.tasks[taskId]
    team.taskOrder = team.taskOrder.filter((id) => id !== taskId)
    for (const [number, target] of Object.entries(team.taskAliases ?? {})) if (target === taskId) delete team.taskAliases[number]
    this.persist()
  }

  // ---- Task progress log, merge aliases, focus ------------------------------

  /** Append one log row; the oldest rows roll into a counter past the cap. */
  pushTaskLog(task, item) {
    if (!Array.isArray(task.log)) task.log = []
    const text = clip(String(item.text ?? '').replace(/\s+/g, ' ').trim(), TASK_LOG_TEXT)
    if (text === '') return null
    const row = {
      at: Number.isFinite(item.at) ? item.at : now(),
      actor: typeof item.actor === 'string' && item.actor !== '' ? item.actor : 'system',
      kind: TASK_LOG_KINDS.includes(item.kind) ? item.kind : 'note',
      text,
    }
    task.log.push(row)
    if (task.log.length > TASK_LOG_LIMIT) {
      const overflow = task.log.length - TASK_LOG_LIMIT
      task.log.splice(0, overflow)
      task.logArchived = (Number(task.logArchived) || 0) + overflow
    }
    return row
  }

  appendTaskLog(teamId, taskId, item) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const task = team.tasks[taskId]
    if (task === undefined) throw new Error('task not found')
    if (typeof item?.text !== 'string' || item.text.trim() === '') throw new Error('log text is required')
    const row = this.pushTaskLog(task, item)
    task.updatedAt = row.at
    this.persist()
    return row
  }

  /**
   * Fold sources into the survivor without growing its description: each
   * source becomes a `merged` log row, its number an alias of the survivor.
   */
  mergeTasks(teamId, survivorId, sourceIds, options = {}) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const survivor = team.tasks[survivorId]
    if (survivor === undefined) throw new Error('task not found')
    const sources = [...new Set(sourceIds)].filter((id) => id !== survivorId).map((id) => {
      const task = team.tasks[id]
      if (task === undefined) throw new Error(`task not found: ${id}`)
      return task
    })
    if (sources.length === 0) throw new Error('no other task to merge')
    const actor = typeof options.actor === 'string' && options.actor !== '' ? options.actor : 'system'
    const at = now()
    const statusRank = { blocked: 0, todo: 1, doing: 2, review: 3, done: 4 }
    const patch = {}
    if (survivor.status !== 'done') {
      const best = [survivor, ...sources].map((task) => task.status).filter((value) => value !== 'done')
        .sort((left, right) => (statusRank[right] ?? 0) - (statusRank[left] ?? 0))[0]
      if (best !== undefined && best !== survivor.status) patch.status = best
    }
    if (survivor.assigneeId === null) {
      const assigned = sources.find((task) => task.assigneeId !== null)
      if (assigned !== undefined) patch.assigneeId = assigned.assigneeId
    }
    const collaboratorSet = new Set(Array.isArray(survivor.collaboratorIds) ? survivor.collaboratorIds : [])
    for (const source of sources) for (const id of (Array.isArray(source.collaboratorIds) ? source.collaboratorIds : [])) collaboratorSet.add(id)
    if (collaboratorSet.size > 0) patch.collaboratorIds = [...collaboratorSet]
    if (Object.keys(patch).length > 0) this.updateTask(teamId, survivorId, patch, { actor: options.actor === 'user' ? 'user' : actor })
    if (!Array.isArray(survivor.mergedFrom)) survivor.mergedFrom = []
    for (const source of sources) {
      const summary = [
        `#${source.number ?? '?'} ${source.title}`,
        source.description.trim() === '' ? '' : `: ${source.description.replace(/\s+/g, ' ').trim().slice(0, 220)}`,
        source.result.trim() === '' ? '' : ` | result: ${source.result.replace(/\s+/g, ' ').trim().slice(0, 120)}`,
      ].join('')
      this.pushTaskLog(survivor, { at, actor, kind: 'merged', text: summary })
      survivor.mergedFrom.push(...(Array.isArray(source.mergedFrom) ? source.mergedFrom : []), { number: source.number ?? null, title: source.title, at })
      if (!survivor.sourceMessageId && source.sourceMessageId) survivor.sourceMessageId = source.sourceMessageId
      for (const mr of Object.values(team.mergeRequests)) if (mr.taskId === source.id) mr.taskId = survivor.id
      if (team.taskAliases === undefined) team.taskAliases = {}
      for (const [number, target] of Object.entries(team.taskAliases)) if (target === source.id) team.taskAliases[number] = survivor.id
      if (Number.isInteger(source.number)) team.taskAliases[String(source.number)] = survivor.id
      delete team.tasks[source.id]
      team.taskOrder = team.taskOrder.filter((id) => id !== source.id)
    }
    survivor.updatedAt = at
    this.persist()
    return { task: survivor, merged: sources.length }
  }

  /** User bulk confirmation: every listed task becomes done. */
  confirmTasks(teamId, taskIds) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const confirmed = []
    for (const taskId of Array.isArray(taskIds) ? [...new Set(taskIds)] : []) {
      const task = team.tasks[taskId]
      if (task === undefined || task.status === 'done') continue
      this.updateTask(teamId, taskId, { status: 'done' }, { actor: 'user' })
      confirmed.push(taskId)
    }
    return confirmed
  }

  /** The member's most recently updated `doing` task. */
  currentTask(team, memberId) {
    let best = null
    for (const taskId of team.taskOrder) {
      const task = team.tasks[taskId]
      if (task === undefined || task.assigneeId !== memberId || task.status !== 'doing') continue
      if (best === null || task.updatedAt > best.updatedAt) best = task
    }
    return best
  }

  // A briefing is independent of the assignee's result, draft and activity
  // clock. Republishing unchanged content must not resurrect the unread badge.
  publishSummary(team, task, member, summary) {
    if (team.leaderId !== member.id || team.tasks[task.id] !== task) throw new Error('only the leader can publish a task summary')
    const fields = summaryFields(summary)
    const previous = task.leadSummary
    if (previous && SUMMARY_FIELDS.every((key) => previous[key] === fields[key])) return previous
    task.leadSummary = { id: randomUUID(), at: now(), author: member.name, readAt: null, evidenceId: task.recentEvidence?.at(-1)?.id ?? null, ...fields }
    this.persist()
    return task.leadSummary
  }

  markSummaryRead(teamId, taskId, summaryId) {
    const task = this.team(teamId)?.tasks[taskId]
    const summary = task?.recentEvidence?.find((row) => row.id === summaryId) ?? task?.leadSummary
    if (!summary || summary.id !== summaryId || summary.readAt) return false
    summary.readAt = now()
    this.persist()
    return true
  }

  taskLastUpdate(team, task) {
    const row = Array.isArray(task.log) ? task.log[task.log.length - 1] : undefined
    if (row === undefined) return null
    const actorName = row.actor === 'user' || row.actor === 'system'
      ? row.actor
      : (team?.members[row.actor]?.name ?? team?.removedMembers?.[row.actor]?.name ?? row.actor)
    return { at: row.at, actor: row.actor, actorName, kind: row.kind, text: row.text }
  }

  /**
   * Records read marks for messages that exist in any stored feed, so every
   * client sees the same state. Ids are checked against the feeds because a
   * stale or forged id must not grow the state file; the oldest marks fall off
   * once a team holds more than MESSAGE_READ_LIMIT of them.
   */
  markMessagesRead(ids) {
    const wanted = new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id.length > 0) : [])
    if (wanted.size === 0) return 0
    let marked = 0
    for (const team of Object.values(this.state.teams)) {
      if (team === null || typeof team !== 'object') continue
      let touched = false
      for (const session of Object.values(team.sessions ?? {})) {
        for (const message of Array.isArray(session?.messages) ? session.messages : []) {
          if (!wanted.has(message.id)) continue
          touched = true
          if (team.readMarks[message.id] === undefined) {
            team.readMarks[message.id] = now()
            marked += 1
          }
        }
      }
      if (touched) this.pruneReadMarks(team)
    }
    if (marked > 0) this.persist()
    return marked
  }

  pruneReadMarks(team) {
    const ids = Object.keys(team.readMarks)
    if (ids.length <= MESSAGE_READ_LIMIT) return
    ids.sort((left, right) => team.readMarks[left] - team.readMarks[right])
    for (const id of ids.slice(0, ids.length - MESSAGE_READ_LIMIT)) delete team.readMarks[id]
  }

  addNotepad(teamId, input = {}) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const note = normalizeNote({ ...input, id: `note-${randomUUID()}`, at: now() })
    if (note === null) throw new Error('note text is empty')
    note.text = documentLinks.rewrite(note.text, teamId, note.sessionId)
    team.notepad.unshift(note)
    if (team.notepad.length > 300) team.notepad.length = 300
    this.persist()
    return note
  }

  updateNotepad(teamId, noteId, input = {}) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const note = team.notepad.find((entry) => entry.id === noteId)
    if (note === undefined) throw new Error('note not found')
    if (typeof input.text === 'string') {
      const text = clip(input.text.trim(), TASK_TEXT_LIMIT)
      if (text === '') throw new Error('note text is empty')
      note.text = documentLinks.rewrite(text, teamId, note.sessionId)
      note.editedAt = now()
      if (Array.isArray(input.tasks)) {
        note.tasks = input.tasks.filter((task) => task !== null && typeof task === 'object' && typeof task.id === 'string').slice(0, 20).map((task) => ({
          id: task.id,
          number: Number.isSafeInteger(task.number) ? task.number : null,
          title: clip(String(task.title ?? ''), TASK_TITLE_LIMIT),
          status: typeof task.status === 'string' ? task.status : 'todo',
        }))
      }
    }
    this.persist()
    return note
  }

  removeNotepad(teamId, noteId) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const index = team.notepad.findIndex((note) => note.id === noteId)
    if (index === -1) throw new Error('note not found')
    team.notepad.splice(index, 1)
    this.persist()
    return true
  }

  taskCounts(team) {
    const counts = emptyTaskCounts()
    for (const task of Object.values(team.tasks)) {
      counts[task.status] += 1
      counts.total += 1
    }
    return counts
  }

  /** Every member who works on a task: its assignee plus its collaborators. */
  taskParticipants(team, task) {
    const ids = new Set()
    if (task.assigneeId !== null && team.members[task.assigneeId] !== undefined) ids.add(task.assigneeId)
    for (const id of (Array.isArray(task.collaboratorIds) ? task.collaboratorIds : [])) {
      if (team.members[id] !== undefined) ids.add(id)
    }
    return [...ids]
  }

  memberTaskCounts(team, memberId) {
    const counts = emptyTaskCounts()
    for (const task of Object.values(team.tasks)) {
      if (!this.taskParticipants(team, task).includes(memberId)) continue
      counts[task.status] += 1
      counts.total += 1
    }
    return counts
  }

  sessionTaskCount(team, sessionId) {
    return Object.values(team.tasks).filter((task) => task.sessionId === sessionId).length
  }

  nextMemberName(team) {
    const used = new Set(Object.values(team.members).map((member) => member.name.toLowerCase()))
    for (const letter of 'abcdefghijklmnopqrstuvwxyz') {
      if (!used.has(letter)) return letter
    }
    let index = 2
    while (used.has(`a${index}`)) index += 1
    return `a${index}`
  }

  addMember(teamId, input) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const member = this.insertMember(team, input)
    this.persist()
    return member
  }

  insertMember(team, input) {
    const requested = memberName(input.name === undefined || input.name === '' ? this.nextMemberName(team) : input.name)
    if (Object.values(team.members).some((member) => member.name.toLowerCase() === requested.toLowerCase())) {
      throw new Error(`member name already exists: ${requested}`)
    }
    const id = `member-${randomUUID()}`
    const member = {
      id,
      name: requested,
      provider: typeof input.provider === 'string' && input.provider.trim() !== '' ? input.provider.trim() : this.defaults.provider,
      model: typeof input.model === 'string' && input.model.trim() !== '' ? input.model.trim() : this.defaults.model,
      reasoningEffort: typeof input.reasoningEffort === 'string' ? input.reasoningEffort.trim() : '',
      prompt: typeof input.prompt === 'string' ? clip(input.prompt, 8000) : '',
      role: cleanRole(input.role),
      responsibilities: cleanResponsibilities(input.responsibilities),
      formerNames: [],
      createdAt: now(),
      lastUserText: '',
    }
    team.members[id] = member
    team.memberOrder.push(id)
    if (team.leaderId === null && !isSecurityReviewer(member)) team.leaderId = id
    return member
  }

  updateMember(teamId, memberId, input) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    if (!Object.hasOwn(team.members, memberId)) throw new Error('member not found')
    const member = team.members[memberId]
    if (input.name !== undefined && input.name !== member.name) {
      const nextName = memberName(input.name)
      if (isSecurityReviewer(member) !== isSecurityReviewer({ name: nextName })) {
        throw new Error('renaming cannot change the approval role. Add or remove the reviewer explicitly')
      }
      if ([...Object.values(team.members)].some((item) => item.id !== memberId && item.name.toLowerCase() === nextName.toLowerCase())) {
        throw new Error(`member name already exists: ${nextName}`)
      }
      const previousName = member.name
      if (previousName !== nextName) {
        const formerNames = Array.isArray(member.formerNames) ? member.formerNames : []
        if (!formerNames.some((former) => String(former).toLowerCase() === previousName.toLowerCase())) formerNames.push(previousName)
        member.formerNames = formerNames.slice(-8)
      }
      member.name = nextName
    }
    if (typeof input.provider === 'string' && input.provider.trim() !== '') member.provider = input.provider.trim()
    if (typeof input.model === 'string' && input.model.trim() !== '') member.model = input.model.trim()
    if (typeof input.reasoningEffort === 'string') member.reasoningEffort = input.reasoningEffort.trim()
    if (typeof input.prompt === 'string') member.prompt = clip(input.prompt, 8000)
    if (typeof input.role === 'string') member.role = cleanRole(input.role)
    if (typeof input.responsibilities === 'string') member.responsibilities = cleanResponsibilities(input.responsibilities)
    this.persist()
    return member
  }

  reorderMembers(teamId, orderedIds) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const next = []
    const seen = new Set()
    for (const id of Array.isArray(orderedIds) ? orderedIds : []) {
      if (typeof id !== 'string' || seen.has(id) || team.members[id] === undefined) continue
      seen.add(id)
      next.push(id)
    }
    // A partial order must never drop members from the roster.
    for (const id of team.memberOrder) if (!seen.has(id)) next.push(id)
    team.memberOrder = next
    this.persist()
    return team.memberOrder
  }

  /**
   * Search the recent messages of every active team session. The per-session
   * window matches the snapshot window so a result can be rendered after
   * switching to that session.
   */
  searchMessages(teamId, query, limit = 80, options = {}) {
    const team = this.team(teamId)
    if (team === null) return []
    const needle = String(query ?? '').trim().toLowerCase()
    const rawAuthors = Array.isArray(options.authors) ? options.authors : []
    const wantHuman = rawAuthors.some((entry) => entry === '__me__' || entry === 'user')
    const authorIds = new Set()
    const authorNames = new Set()
    for (const entry of rawAuthors) {
      if (typeof entry !== 'string' || entry === '' || entry === '__me__' || entry === 'user') continue
      const member = team.members[entry]
      if (member !== undefined) {
        authorIds.add(entry)
        if (typeof member.name === 'string' && member.name !== '') authorNames.add(member.name)
        for (const former of Array.isArray(member.previousNames) ? member.previousNames : []) {
          if (typeof former === 'string' && former !== '') authorNames.add(former)
        }
      } else {
        authorIds.add(entry)
        authorNames.add(entry)
      }
    }
    const hasAuthorFilter = wantHuman || authorIds.size > 0
    if (needle === '' && !hasAuthorFilter) return []
    const sessionId = typeof options.sessionId === 'string' && options.sessionId !== '' ? options.sessionId : null
    const deep = options.deep === true
    const results = []
    for (const session of Object.values(team.sessions)) {
      if (session.archived === true) continue
      if (sessionId !== null && session.id !== sessionId) continue
      const messages = deep ? session.messages : session.messages.slice(-120)
      for (const message of messages) {
        if (message === null || typeof message !== 'object' || message.role === 'progress' || message.retracted === true) continue
        const normalized = String(message.text ?? '').replace(/\s+/g, ' ').trim()
        if (normalized === '') continue
        const human = message.role === 'user' && (message.name === undefined || message.name === null || message.name === '' || message.name === 'user')
        let authorMember = null
        let authorId = null
        let authorName = '?'
        if (human) {
          authorName = 'user'
        } else if (message.role === 'user') {
          // Member-to-member `team ask` stores the sender in `message.name` and the recipient in `message.memberId`.
          const senderName = typeof message.name === 'string' ? message.name.trim() : ''
          authorMember = senderName === '' ? null : (Object.values(team.members).find((entry) => entry.name === senderName || (Array.isArray(entry.previousNames) && entry.previousNames.includes(senderName))) ?? null)
          authorId = authorMember?.id ?? null
          authorName = authorMember?.name ?? (senderName || '?')
        } else {
          authorMember = typeof message.memberId === 'string' ? team.members[message.memberId] ?? null : null
          authorId = typeof message.memberId === 'string' && message.memberId !== '' ? message.memberId : null
          authorName = authorMember?.name ?? message.name ?? '?'
        }
        if (hasAuthorFilter) {
          const matchedHuman = human && wantHuman
          const matchedMember = !human && (
            (authorId !== null && authorIds.has(authorId))
            || (authorName !== '?' && authorNames.has(authorName))
          )
          if (!matchedHuman && !matchedMember) continue
        }
        let start = 0
        let end = Math.min(normalized.length, 160)
        if (needle !== '') {
          const index = normalized.toLowerCase().indexOf(needle)
          if (index < 0) continue
          start = Math.max(0, index - 60)
          end = Math.min(normalized.length, index + needle.length + 100)
        }
        const thread = typeof message.threadId === 'string' ? session.threads?.[message.threadId] ?? null : null
        results.push({
          sessionId: session.id,
          sessionTitle: session.title,
          messageId: message.id,
          memberId: authorId,
          memberName: authorName,
          role: human ? 'user' : (message.role ?? 'member'),
          threadId: typeof message.threadId === 'string' && message.threadId !== '' ? message.threadId : null,
          threadTitle: thread?.title ?? null,
          at: Number.isFinite(message.at) ? message.at : 0,
          snippet: `${start > 0 ? '…' : ''}${normalized.slice(start, end)}${end < normalized.length ? '…' : ''}`,
        })
      }
    }
    results.sort((left, right) => right.at - left.at)
    return results.slice(0, Math.max(1, Math.min(200, Number(limit) || 80)))
  }

  /**
   * Active sessions that would be left with zero participants. Callers check
   * this before retiring anything, so a rejected removal archives nothing.
   * Archived sessions do not block: they keep their history either way.
   */
  memberRemovalBlockers(teamId, memberId) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    if (team.members[memberId] === undefined) throw new Error('member not found')
    return team.sessionOrder
      .map((sessionId) => team.sessions[sessionId])
      .filter((session) => session !== undefined && session.archived !== true && session.participantIds.includes(memberId) && session.participantIds.length === 1)
  }

  removeMember(teamId, memberId) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    if (team.members[memberId] === undefined) throw new Error('member not found')
    // Removing the member would leave an unusable zero-participant session.
    // Reject instead of silently deleting that session's history.
    const blocking = this.memberRemovalBlockers(teamId, memberId)
    if (blocking.length > 0) {
      throw new Error(`cannot remove ${team.members[memberId].name}: it is the last participant of ${blocking.map((session) => session.title).join(', ')}; delete the session or add another participant first`)
    }
    // The name survives so the feed, tasks and MRs can still show who it was.
    if (team.removedMembers === undefined) team.removedMembers = {}
    team.removedMembers[memberId] = { name: team.members[memberId].name, removedAt: now() }
    delete team.members[memberId]
    team.memberOrder = team.memberOrder.filter((id) => id !== memberId)
    for (const session of Object.values(team.sessions)) {
      session.participantIds = session.participantIds.filter((id) => id !== memberId)
      this.notePointerChange(team, session, memberId, null, session.participantSessions[memberId], null)
      delete session.participantSessions[memberId]
      for (const thread of Object.values(session.threads ?? {})) {
        this.notePointerChange(team, session, memberId, thread.id, thread.participantSessions[memberId], null)
        delete thread.participantSessions[memberId]
      }
      if (session.coordinatorId === memberId) session.coordinatorId = resolveCoordinator(team, session.participantIds)
    }
    // Task assignments are cleared, but the tasks and their history stay.
    for (const task of Object.values(team.tasks)) {
      if (task.assigneeId !== memberId) continue
      task.assigneeId = null
      if (Array.isArray(task.collaboratorIds)) task.collaboratorIds = task.collaboratorIds.filter((id) => id !== memberId)
      task.formerAssigneeId = memberId
      task.updatedAt = now()
    }
    if (team.leaderId === memberId) team.leaderId = firstWorker(team)
    this.persist()
  }

  setLeader(teamId, memberId) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    if (!Object.hasOwn(team.members, memberId)) throw new Error('member not found')
    if (isSecurityReviewer(team.members[memberId])) throw new Error('an approval reviewer cannot lead the team')
    team.leaderId = memberId
    this.persist()
  }

  addSession(teamId, input) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const participantIds = Array.isArray(input.participantIds)
      ? [...new Set(input.participantIds.filter((id) => typeof id === 'string' && team.members[id] !== undefined))]
      : []
    if (participantIds.length === 0) throw new Error('a session needs at least one participant')
    const id = newSessionId()
    const coordinatorId = resolveCoordinator(team, participantIds, input.coordinatorId)
    // An invalid or missing primary workspace falls back to the team active workspace.
    const workspaceId = isTeamWorkspace(team, input.workspaceId) ? input.workspaceId : team.activeWorkspaceId
    const session = {
      id,
      title: cleanName(input.title, `session ${team.sessionOrder.length + 1}`),
      createdAt: now(),
      coordinatorId,
      participantIds,
      participantSessions: {},
      threads: {},
      defaultThreadId: null,
      workspaceId,
      workspaceIds: sessionWorkspaceIds(team, workspaceId, input.workspaceIds),
      // A non-empty custom path overrides the registered workspace pin.
      workspacePath: typeof input.workspacePath === 'string' && input.workspacePath.trim().length > 0 ? requireDirectory(input.workspacePath) : null,
      archived: false,
      archivedAt: null,
      messages: [],
    }
    team.sessions[id] = session
    team.sessionOrder.push(id)
    if (team.activeSessionId === null) team.activeSessionId = id
    this.persist()
    return session
  }

  updateSession(teamId, sessionId, input) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const session = team.sessions[sessionId]
    if (session === undefined) throw new Error('session not found')
    if (typeof input.title === 'string' && input.title.trim() !== '') session.title = cleanName(input.title, session.title)
    if (typeof input.coordinatorId === 'string' && session.participantIds.includes(input.coordinatorId) && !isSecurityReviewer(team.members[input.coordinatorId])) {
      session.coordinatorId = input.coordinatorId
    }
    // Edits that do not name a workspace keep the current pin; a named but
    // unknown workspace falls back to the active one (same rule as creation).
    if (input.workspaceId !== undefined) {
      session.workspaceId = isTeamWorkspace(team, input.workspaceId) ? input.workspaceId : team.activeWorkspaceId
    }
    if (input.workspaceIds !== undefined || input.workspaceId !== undefined) {
      session.workspaceIds = sessionWorkspaceIds(team, session.workspaceId, input.workspaceIds !== undefined ? input.workspaceIds : session.workspaceIds)
    }
    if (input.workspacePath !== undefined) {
      session.workspacePath = typeof input.workspacePath === 'string' && input.workspacePath.trim().length > 0
        ? requireDirectory(input.workspacePath)
        : null
    }
    this.persist()
    return session
  }

  addSessionParticipant(teamId, sessionId, memberId) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const session = team.sessions[sessionId]
    if (session === undefined) throw new Error('session not found')
    if (team.members[memberId] === undefined) throw new Error('member not found')
    if (!session.participantIds.includes(memberId)) session.participantIds.push(memberId)
    if (session.coordinatorId === null && !isSecurityReviewer(team.members[memberId])) session.coordinatorId = memberId
    this.persist()
    return session
  }

  removeSessionParticipant(teamId, sessionId, memberId) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const session = team.sessions[sessionId]
    if (session === undefined) throw new Error('session not found')
    if (session.participantIds.length <= 1 && session.participantIds.includes(memberId)) {
      throw new Error('a session needs at least one participant; delete the session instead')
    }
    session.participantIds = session.participantIds.filter((id) => id !== memberId)
    this.notePointerChange(team, session, memberId, null, session.participantSessions[memberId], null)
    delete session.participantSessions[memberId]
    for (const thread of Object.values(session.threads ?? {})) {
      this.notePointerChange(team, session, memberId, thread.id, thread.participantSessions[memberId], null)
      delete thread.participantSessions[memberId]
    }
    if (session.coordinatorId === memberId) session.coordinatorId = resolveCoordinator(team, session.participantIds)
    this.persist()
    return session
  }

  archiveSession(teamId, sessionId) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const session = team.sessions[sessionId]
    if (session === undefined) throw new Error('session not found')
    session.archived = true
    session.archivedAt = now()
    if (team.activeSessionId === sessionId) {
      team.activeSessionId = team.sessionOrder.find((id) => id !== sessionId && team.sessions[id].archived !== true) ?? null
    }
    this.persist()
    return session
  }

  unarchiveSession(teamId, sessionId) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const session = team.sessions[sessionId]
    if (session === undefined) throw new Error('session not found')
    session.archived = false
    session.archivedAt = null
    if (team.activeSessionId === null) team.activeSessionId = sessionId
    this.persist()
    return session
  }

  removeSession(teamId, sessionId) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    delete team.sessions[sessionId]
    team.sessionOrder = team.sessionOrder.filter((id) => id !== sessionId)
    if (team.activeSessionId === sessionId) {
      team.activeSessionId = team.sessionOrder.find((id) => team.sessions[id].archived !== true) ?? null
    }
    // Task history survives; the dangling session reference is cleared.
    for (const task of Object.values(team.tasks)) {
      if (task.sessionId !== sessionId) continue
      task.sessionId = null
      task.updatedAt = now()
    }
    this.persist()
  }

  setActiveSession(teamId, sessionId) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    if (team.sessions[sessionId] === undefined) throw new Error('session not found')
    if (team.sessions[sessionId].archived === true) throw new Error('archived session cannot be active; unarchive it first')
    team.activeSessionId = sessionId
    this.persistSoon()
  }

  setParticipantNativeSession(teamId, sessionId, memberId, nativeSessionId, meta = {}) {
    const session = this.session(teamId, sessionId)
    if (session === null) return
    const previous = session.participantSessions[memberId]
    if (typeof nativeSessionId === 'string' && nativeSessionId.length > 0) session.participantSessions[memberId] = nativeSessionId
    else delete session.participantSessions[memberId]
    this.notePointerChange(this.team(teamId), session, memberId, null, previous, nativeSessionId, meta)
    this.persist()
  }

  /** Point a team session at its board owner's task-maintenance Session (null clears). */
  setTaskBoardSession(teamId, sessionId, record) {
    const session = this.session(teamId, sessionId)
    if (session === null) return null
    const normalized = normalizeTaskBoardSession(record, session.participantIds)
    if (normalized === null) delete session.taskBoardSession
    else session.taskBoardSession = normalized.taskBoardSession
    this.persistSoon()
    return session.taskBoardSession ?? null
  }

  setMaintenancePending(teamId, sessionId, items) {
    const session = this.session(teamId, sessionId)
    if (session === null) return
    const normalized = normalizeMaintenancePending(items).taskMaintenancePending
    if (normalized === undefined) delete session.taskMaintenancePending
    else session.taskMaintenancePending = normalized
    this.persistSoon()
  }

  // ---- Native Session registry ---------------------------------------------
  // `team.nativeSessions[nativeId]` remembers every native Session of every
  // member; the participant pointers are the derived "current" cells used for
  // routing. Pointers stay authoritative so older code paths keep working.

  /** Align registry roles with the participant/thread pointers (load-time migration). */
  syncNativeRegistry(team) {
    if (team.nativeSessions === undefined || team.nativeSessions === null) team.nativeSessions = {}
    const registry = team.nativeSessions
    const pointers = new Map()
    for (const session of Object.values(team.sessions)) {
      for (const [memberId, nativeId] of Object.entries(session.participantSessions ?? {})) {
        pointers.set(nativeId, { memberId, sessionId: session.id, threadId: null, role: 'primary' })
      }
      for (const thread of Object.values(session.threads ?? {})) {
        for (const [memberId, nativeId] of Object.entries(thread.participantSessions ?? {})) {
          pointers.set(nativeId, { memberId, sessionId: session.id, threadId: thread.id, role: 'thread' })
        }
      }
    }
    for (const [nativeId, pointer] of pointers) {
      const entry = registry[nativeId]
      if (entry === undefined) {
        registry[nativeId] = normalizeNativeEntry({ ...pointer, origin: 'legacy', createdAt: team.sessions[pointer.sessionId]?.createdAt })
        continue
      }
      Object.assign(entry, pointer, { supersededAt: null })
    }
    // A registry primary whose pointer vanished (for example a downgrade that
    // dropped the pointer) is restored when it is still a live candidate;
    // otherwise it becomes a superseded secondary.
    const ordered = Object.entries(registry).sort((left, right) => right[1].createdAt - left[1].createdAt)
    for (const [nativeId, entry] of ordered) {
      if (pointers.has(nativeId) || (entry.role !== 'primary' && entry.role !== 'thread')) continue
      const session = team.sessions[entry.sessionId]
      const cell = session === undefined ? undefined
        : (entry.threadId === null ? session.participantSessions : session.threads?.[entry.threadId]?.participantSessions)
      const restorable = cell !== undefined && cell[entry.memberId] === undefined && entry.supersededAt === null
        && entry.archivedAt === null && session.participantIds.includes(entry.memberId)
      if (restorable) {
        cell[entry.memberId] = nativeId
        pointers.set(nativeId, entry)
      } else {
        entry.role = 'secondary'
        if (entry.supersededAt === null) entry.supersededAt = now()
      }
    }
    this.invalidateNativeIndex(team)
  }

  nativeEntry(team, nativeSessionId) {
    if (team === null || team === undefined || typeof nativeSessionId !== 'string') return null
    return team.nativeSessions?.[nativeSessionId] ?? null
  }

  /** Locate a registry entry across teams. */
  findNativeEntry(nativeSessionId) {
    if (typeof nativeSessionId !== 'string' || nativeSessionId === '') return null
    for (const team of Object.values(this.state.teams)) {
      const entry = team.nativeSessions?.[nativeSessionId]
      if (entry !== undefined) return { team, entry }
    }
    return null
  }

  /** Registry rows of one member, newest first. */
  memberNativeEntries(team, memberId) {
    if (team === null || team === undefined) return []
    let byMember = this.nativeMemberCache.get(team)
    if (byMember === undefined) {
      byMember = new Map()
      for (const [nativeSessionId, entry] of Object.entries(team.nativeSessions ?? {})) {
        let list = byMember.get(entry.memberId)
        if (list === undefined) {
          list = []
          byMember.set(entry.memberId, list)
        }
        list.push({ nativeSessionId, ...entry })
      }
      for (const list of byMember.values()) {
        list.sort((left, right) => right.createdAt - left.createdAt)
      }
      this.nativeMemberCache.set(team, byMember)
    }
    return byMember.get(memberId) ?? []
  }

  registerNativeSession(teamId, nativeSessionId, input) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    if (typeof nativeSessionId !== 'string' || nativeSessionId === '') throw new Error('native session id is required')
    if (team.nativeSessions === undefined) team.nativeSessions = {}
    const previous = team.nativeSessions[nativeSessionId]
    const entry = normalizeNativeEntry({ ...(previous ?? {}), ...input, createdAt: previous?.createdAt ?? input.createdAt ?? now() })
    if (entry === null) throw new Error('invalid native session registration')
    team.nativeSessions[nativeSessionId] = entry
    this.invalidateNativeIndex(team)
    this.persist()
    return entry
  }

  /** The old pointer target becomes a superseded secondary; the new one is registered. */
  notePointerChange(team, session, memberId, threadId, previous, next, meta = {}) {
    if (team === null || team === undefined) return
    if (team.nativeSessions === undefined) team.nativeSessions = {}
    const at = now()
    const nextId = typeof next === 'string' && next !== '' ? next : null
    if (typeof previous === 'string' && previous !== '' && previous !== nextId) {
      const old = team.nativeSessions[previous]
      if (old !== undefined) {
        old.role = 'secondary'
        if (old.supersededAt === null) old.supersededAt = at
      }
    }
    if (nextId === null) {
      this.invalidateNativeIndex(team)
      return
    }
    const existing = team.nativeSessions[nextId]
    const role = threadId === null ? 'primary' : 'thread'
    if (existing !== undefined) {
      Object.assign(existing, { memberId, sessionId: session.id, threadId, role, supersededAt: null })
      this.invalidateNativeIndex(team)
      return
    }
    team.nativeSessions[nextId] = normalizeNativeEntry({
      memberId,
      sessionId: session.id,
      threadId,
      role,
      origin: NATIVE_ORIGINS.includes(meta.origin) ? meta.origin : 'create',
      parentId: typeof meta.parentId === 'string' ? meta.parentId : (typeof previous === 'string' ? previous : null),
      createdAt: at,
    })
    this.invalidateNativeIndex(team)
  }

  setNativeArchived(teamId, nativeSessionId, archived, by = 'team') {
    const team = this.team(teamId)
    const entry = this.nativeEntry(team, nativeSessionId)
    if (entry === null) return null
    if (archived) {
      entry.archivedAt = entry.archivedAt ?? now()
      entry.archivedBy = ['user', 'team', 'legacy-plugin'].includes(by) ? by : 'team'
    } else {
      entry.archivedAt = null
      entry.archivedBy = null
    }
    this.invalidateNativeIndex(team)
    this.persist()
    return entry
  }

  /** Drop a registry row (a restored or dismissed Session of a removed member). */
  forgetNativeSession(teamId, nativeSessionId) {
    const team = this.team(teamId)
    if (team === null) throw new Error('team not found')
    const entry = team.nativeSessions?.[nativeSessionId]
    if (entry === undefined) return null
    delete team.nativeSessions[nativeSessionId]
    this.invalidateNativeIndex(team)
    this.persist()
    return entry
  }

  /** Registry rows of members that were removed from the team, newest last. */
  removedMemberSessions(team, limit = 50) {
    const rows = []
    for (const [nativeSessionId, entry] of Object.entries(team?.nativeSessions ?? {})) {
      const removed = team.removedMembers?.[entry.memberId]
      if (removed === undefined || team.members[entry.memberId] !== undefined) continue
      const session = team.sessions[entry.sessionId]
      const thread = entry.threadId === null ? null : session?.threads?.[entry.threadId] ?? null
      rows.push({
        nativeSessionId,
        memberId: entry.memberId,
        memberName: removed.name,
        title: `${session?.title ?? '(deleted session)'}${thread === null ? '' : ` / ${thread.title}`} · ${removed.name}`,
        teamSessionId: session === undefined ? null : entry.sessionId,
        threadId: entry.threadId,
        archivedAt: entry.archivedAt,
        removedAt: removed.removedAt,
      })
    }
    rows.sort((left, right) => (left.archivedAt ?? left.removedAt) - (right.archivedAt ?? right.removedAt))
    return rows.slice(-limit)
  }

  markUnarchiveMigrated() {
    if (Number.isFinite(this.state.unarchiveMigratedAt)) return
    this.state.unarchiveMigratedAt = now()
    this.persist()
  }

  setNativeFirstMessageId(teamId, nativeSessionId, messageId) {
    const entry = this.nativeEntry(this.team(teamId), nativeSessionId)
    if (entry === null || typeof messageId !== 'string' || messageId === '' || entry.firstMessageId === messageId) return
    entry.firstMessageId = messageId
    this.persistSoon()
  }

  /** Point the member's cell (default conversation or its thread) at this registered Session. */
  promoteNativeSession(teamId, nativeSessionId) {
    const team = this.team(teamId)
    const entry = this.nativeEntry(team, nativeSessionId)
    if (entry === null) throw new Error('native session is not registered with this team')
    const session = team.sessions[entry.sessionId]
    if (session === undefined) throw new Error('the team session of this native session no longer exists')
    if (!session.participantIds.includes(entry.memberId)) throw new Error('the member no longer participates in this team session')
    if (entry.threadId !== null && session.threads?.[entry.threadId] === undefined) throw new Error('the thread of this native session no longer exists')
    const cell = entry.threadId === null ? session.participantSessions : session.threads[entry.threadId].participantSessions
    const previous = cell[entry.memberId] ?? null
    cell[entry.memberId] = nativeSessionId
    this.notePointerChange(team, session, entry.memberId, entry.threadId, previous, nativeSessionId)
    this.persist()
    return { entry, previous }
  }

  /** Record which member Sessions accepted a visible user message. */
  setMessageDelivery(teamId, sessionId, messageId, delivery) {
    const session = this.session(teamId, sessionId)
    if (session === null) return null
    const message = session.messages.find((item) => item.id === messageId)
    if (message === undefined) return null
    const ids = (value) => [...new Set((Array.isArray(value) ? value : []).filter((id) => typeof id === 'string' && id !== ''))]
    message.delivery = {
      memberIds: ids(delivery?.memberIds),
      failedIds: ids(delivery?.failedIds),
      steeredIds: ids(delivery?.steeredIds),
      // Targets whose delivery is still queued (non-blocking send).
      pendingIds: ids(delivery?.pendingIds),
      at: Number.isFinite(delivery?.at) ? delivery.at : now(),
    }
    this.bumpFeed(sessionId, message.threadId)
    this.persist()
    return message
  }

  /**
   * Soft-retract a human user message. Native member Sessions already received
   * the original prompt, so deleting the feed entry cannot undo their context;
   * the message is kept for audit, hidden in the feed, and future prompts carry
   * an instruction to ignore retracted messages.
   */
  retractMessage(teamId, sessionId, messageId) {
    const session = this.session(teamId, sessionId)
    if (session === null) throw new Error('session not found')
    const message = session.messages.find((item) => item.id === messageId)
    if (message === undefined) throw new Error('message not found')
    if (message.role !== 'user' || message.name !== 'user') throw new Error('only user messages can be retracted')
    if (message.retracted === true) return message
    message.retracted = true
    message.retractedAt = now()
    this.bumpFeed(sessionId, message.threadId)
    this.persist()
    return message
  }

  appendMessage(teamId, sessionId, message) {
    const session = this.session(teamId, sessionId)
    if (session === null) return null
    const threadId = typeof message.threadId === 'string' && message.threadId.length > 0 ? message.threadId : null
    const stored = {
      id: message.id ?? `msg-${randomUUID()}`,
      role: message.role,
      memberId: message.memberId ?? null,
      name: cleanName(message.name, ''),
      text: clip(message.text, MESSAGE_TEXT_LIMIT),
      at: Number.isFinite(message.at) ? message.at : now(),
      ...(message.error === true ? { error: true } : {}),
      ...(threadId === null ? {} : { threadId }),
      ...(typeof message.nativeSessionId === 'string' && message.nativeSessionId !== '' ? { nativeSessionId: message.nativeSessionId } : {}),
    }
    session.messages.push(stored)
    if (threadId !== null && session.threads?.[threadId] !== undefined) session.threads[threadId].lastAt = stored.at
    let trimmed = false
    if (session.messages.length > MESSAGE_LIMIT) {
      trimmed = session.messages.splice(0, session.messages.length - MESSAGE_LIMIT).some((entry) => typeof entry.threadId !== 'string')
    }
    // Trimming old default-feed rows also changes the feed a client holds.
    this.bumpFeed(sessionId, trimmed ? null : threadId)
    this.persistSoon()
    return stored
  }

  thread(teamId, sessionId, threadId) {
    const session = this.session(teamId, sessionId)
    if (session === null) return null
    return session.threads?.[threadId] ?? null
  }

  addThread(teamId, sessionId, input = {}) {
    const session = this.session(teamId, sessionId)
    if (session === null) throw new Error('session not found')
    if (session.threads === undefined) session.threads = {}
    const id = typeof input.id === 'string' && input.id.length > 0 ? input.id : `thread-${randomUUID()}`
    const thread = {
      id,
      title: cleanName(input.title, 'New thread'),
      createdAt: Number.isFinite(input.createdAt) ? input.createdAt : now(),
      lastAt: Number.isFinite(input.createdAt) ? input.createdAt : now(),
      rootMessageId: typeof input.rootMessageId === 'string' && input.rootMessageId.length > 0 ? input.rootMessageId : null,
      ownerId: typeof input.ownerId === 'string' && input.ownerId.length > 0 ? input.ownerId : null,
      participantSessions: {},
    }
    session.threads[id] = thread
    this.persist()
    return thread
  }

  setThreadParticipantNativeSession(teamId, sessionId, threadId, memberId, nativeSessionId, meta = {}) {
    const session = this.session(teamId, sessionId)
    if (session === null) return
    const thread = session.threads?.[threadId]
    if (thread === undefined) return
    const previous = thread.participantSessions[memberId]
    if (typeof nativeSessionId === 'string' && nativeSessionId.length > 0) thread.participantSessions[memberId] = nativeSessionId
    else delete thread.participantSessions[memberId]
    this.notePointerChange(this.team(teamId), session, memberId, threadId, previous, nativeSessionId, meta)
    this.persist()
  }

  memberDir(teamId, memberId) {
    return join(this.dataDir, 'teams', teamId, 'members', memberId)
  }

  ensureMemberDir(teamId, memberId) {
    mkdirSync(this.memberDir(teamId, memberId), { recursive: true })
  }

  persistSoon() {
    if (this.timer !== null) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.persistAsync()
    }, 1000)
    this.timer.unref?.()
  }

  persist() {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    return this.persistAsync()
  }

  /** Wait for the latest snapshot, including any write already in flight. */
  async flush() {
    return this.persist()
  }

  // Writing the whole state (several MB, on NFS) synchronously blocks the
  // event loop long enough to stall the browser's snapshot requests, so normal
  // saves go through the async path and coalesce while a write is in flight.
  persistAsync() {
    if (this.persistInFlight === true) {
      this.persistPending = true
      return this.persistPromise
    }
    this.persistInFlight = true
    const run = (async () => {
      try {
        do {
          this.persistPending = false
          const payload = `${JSON.stringify(this.state)}\n`
          await mkdirAsync(this.dataDir, { recursive: true })
          const temp = `${this.stateFile}.tmp-${process.pid}`
          await writeFileAsync(temp, payload, 'utf8')
          await renameAsync(temp, this.stateFile)
        } while (this.persistPending === true)
        return true
      } catch (error) {
        this.logger?.warn?.(`team state persist failed: ${error instanceof Error ? error.message : String(error)}`)
        return false
      } finally {
        this.persistInFlight = false
        this.persistPromise = null
      }
    })()
    this.persistPromise = run
    return run
  }

  // Only shutdown uses this: the process may exit before an async write lands.
  persistSync() {
    try {
      mkdirSync(this.dataDir, { recursive: true })
      const temp = `${this.stateFile}.tmp-${process.pid}`
      writeFileSync(temp, `${JSON.stringify(this.state)}\n`, 'utf8')
      renameSync(temp, this.stateFile)
    } catch (error) {
      this.logger?.warn?.(`team state persist failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  close() {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.persistSync()
  }
}
