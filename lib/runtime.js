/**
 * Team runtime: native DSH Agents per (team session, participant).
 *
 * A member is an identity, not a native Session. For every team session a
 * participant joins, `ensureAgent` creates/resumes one native Agent Session in
 * the workspace that team session is pinned to. Turn events therefore always
 * resolve back to {team, session, member}.
 */
import manifest from '../package.json' with { type: 'json' }
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { mkdir as mkdirAsync, open as openAsync, rename as renameAsync, writeFile as writeFileAsync } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { zstdDecompress } from 'node:zlib'
import { mrLinks, trackedMergeRequests } from './mr-links.js'
import { CodexAppServer } from './codex-app-server.js'
import { codexInstructions, execInstructionProfile, localCodexOptions } from './codex-instructions.js'
import { readWebhookConfig, sendWebhookAlert } from './webhook.js'
import { appendMemberNote, appendTurnMemory, memberPromptContext, migrateLegacyMemories } from './memory.js'
import { buildTeamPreset, TEAM_LEADER_PRESET, TEAM_MEMBER_PRESET } from './preset.js'
import { findTaskReferences, taskReferencePrompt } from './task-extract.js'
import { LeadFollowUps } from './follow-up.js'
import { teamGuideText } from './team-instructions.js'
import { memberDirectory } from './member-names.js'
import { isSecurityReviewer } from './store.js'
import { POLICY, reviewReason } from './approval-review.js'
import { NativeReviews, REVIEW_PRESET, isReviewSession } from './approval-session.js'
import { collectReviewFacts } from './approval-facts.js'

const DEFAULT_ASK_TIMEOUT_MS = 5 * 60 * 1000
// A turn's reply is assembled from every assistant message of that turn: the
// feed shows it in full when expanded, so keeping only the last event (or
// clipping it per event) truncates long answers.
const TURN_TEXT_LIMIT = 60000
const APPROVAL_REVIEW_TIMEOUT_MS = 2 * 60 * 1000
const REVIEW_CODES = new Set([
  'model_escalated', 'invalid_json', 'invalid_response', 'incomplete_response', 'reviewer_error',
  'review_timeout', 'reviewer_unavailable', 'unsafe_context', 'context_changed', 'missing_evidence', 'uncertain_operation',
])
const DEFAULT_PROBE_IDLE_MS = 30 * 60 * 1000
// Turn kinds whose replies are Host plumbing and stay out of the team feed.
const QUIET_TURN_KINDS = new Set(['probe', 'maintenance'])
const RETRY_WINDOW_MS = 5 * 60 * 1000
const RETRY_STREAK = 3
const ARCHIVED_CACHE_MS = 500
const AUDIT_TAIL = 500
// Task-board maintenance: one run per team session per window, batching the
// task instructions that arrive meanwhile.
const DEFAULT_MAINTENANCE_INTERVAL_MS = 10 * 60 * 1000
const MAINTENANCE_BATCH = 6
const BOARD_RESET_TURNS = 8
const TASK_INTENT = /(?:任务|待办|看板|任务板|记一下|记下来|记录一下|加到|加进|列表|清单|安排|分配|指派|负责人|跟进|排期|里程碑|backlog|todo|to-do|task|ticket)/iu
// Automatic maintenance may update tasks, but only an explicit team-task-board
// request in the latest human message may create one.
const TEAM_TASK_CREATE_INTENT = /(?:创建|新建|新增|添加|加|写到|写进|记到|记录到|记进|放进|放到|加入)[^\n]{0,24}(?:团队任务|任务板|任务列表|任务清单)|(?:团队任务|任务板|任务列表|任务清单)[^\n]{0,24}(?:创建|新建|新增|添加|加一项|写到|写进|记到|记录)|(?:当前|现在|正在|进行中)[^\n]{0,32}(?:工作|任务)[^\n]{0,24}(?:记|记录|登记|建|创建|加)[^\n]{0,12}(?:一个|个)?任务|team\s*里(?:的)?任务|(?:记|记录|登记)(?:一个|个|一条|一下|下来)?任务|(?:^|\s)\/task(?:\s|$)/iu
const DEFAULT_PROBE_INTERVAL_MS = 30 * 60 * 1000
const DEFAULT_MODEL_HEALTH_TTL_MS = 5 * 60 * 1000
const DEFAULT_HUMAN_ALERT_AFTER_MS = 5 * 60 * 1000
const DEFAULT_HUMAN_ALERT_POLL_MS = 60 * 1000
const HUMAN_ALERT_RETRY_MS = 5 * 60 * 1000
// A member that fails, recovers and fails again should not send two alerts
// in one minute; the panel alert still refreshes every time.
const MEMBER_ALERT_COOLDOWN_MS = 10 * 60 * 1000
// Older builds probed members with this bare prompt; logs still contain such turns.
const LEGACY_PROBE_TEXT = 'hello'

function positiveEnvMs(name, fallback) {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? Math.round(value) : fallback
}

function textOf(value) {
  return value === undefined || value === null ? '' : String(value)
}

function messageText(event) {
  const content = event?.data?.message?.content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => (block !== null && typeof block === 'object' && block.type === 'text' ? textOf(block.text) : ''))
    .filter((text) => text.length > 0)
    .join('\n')
}

/** Reasoning text blocks from one assistant message; thinking is separate from visible text. */
function reasoningText(event) {
  const content = event?.data?.message?.content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => (block !== null && typeof block === 'object' && block.type === 'reasoning' ? textOf(block.text) : ''))
    .filter((text) => text.length > 0)
    .join('\n')
}

function clip(value, limit) {
  const text = textOf(value)
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

/** Pull the most useful failure text out of a turn-end or session-error event. */
function failureText(event) {
  const reason = event?.data?.reason
  const candidates = [
    reason?.error?.message,
    reason?.error,
    reason?.message,
    event?.data?.error?.message,
    event?.data?.error,
    event?.data?.message,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return clip(candidate, 1000)
    if (candidate !== null && typeof candidate === 'object' && typeof candidate.message === 'string' && candidate.message.trim() !== '') return clip(candidate.message, 1000)
  }
  return 'turn failed'
}

const ACTIVITY_LIMIT = 40

/** How long a cold Session's transcript read is reused; a cold Session cannot change until attached. */
const COLD_TRANSCRIPT_TTL_MS = 10 * 60_000
const COLD_TRANSCRIPT_MAX_CACHE = 256
const COLD_TRANSCRIPT_MAX_CONCURRENCY = 4
const COLD_TRANSCRIPT_TAIL_BYTES = 1024 * 1024
const COLD_TRANSCRIPT_MAX_TAIL_BYTES = 4 * 1024 * 1024
const AUDIT_TAIL_MAX_BYTES = 1024 * 1024
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const zstdDecompressAsync = typeof zstdDecompress === 'function' ? promisify(zstdDecompress) : null
const TITLE_COLLATOR = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

/** Read only the last `maxBytes` of a UTF-8 line-delimited file without loading multi-MB history. */
function readFileTailUtf8(filePath, maxBytes = AUDIT_TAIL_MAX_BYTES) {
  let fd
  try {
    fd = openSync(filePath, 'r')
    const st = fstatSync(fd)
    const size = st.size
    if (size === 0) return { text: '', size: 0, mtimeMs: st.mtimeMs }
    const start = Math.max(0, size - maxBytes)
    const len = size - start
    const buf = Buffer.allocUnsafe(len)
    let readTotal = 0
    while (readTotal < len) {
      const n = readSync(fd, buf, readTotal, len - readTotal, start + readTotal)
      if (n <= 0) break
      readTotal += n
    }
    let text = buf.subarray(0, readTotal).toString('utf8')
    if (start > 0) {
      const nl = text.indexOf('\n')
      text = nl >= 0 ? text.slice(nl + 1) : ''
    }
    return { text, size, mtimeMs: st.mtimeMs }
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch {}
    }
  }
}

/** Resolve a cold Session's durable log file directly without scanning every Session directory. */
function findColdSessionLog(nativeSessionId) {
  if (typeof nativeSessionId !== 'string' || nativeSessionId.length === 0 || /[\\/\0]/.test(nativeSessionId) || nativeSessionId === '.' || nativeSessionId === '..') {
    return null
  }
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const hubDir = join(dshHome, 'sessions', '_hub', nativeSessionId)
  const zstdPath = join(hubDir, 'session.v4.jsonl.zstd')
  if (existsSync(zstdPath)) return { path: zstdPath, compression: 'zstd' }
  const plainPath = join(hubDir, 'session.v4.jsonl')
  if (existsSync(plainPath)) return { path: plainPath, compression: 'none' }
  return null
}

/** Read the newest `wanted` transcript items from the tail of a concatenated-frame `.v4.jsonl.zstd` log. */
async function readZstdTailTranscript(filePath, wanted, tailBytes) {
  if (zstdDecompressAsync === null) return null
  const fh = await openAsync(filePath, 'r')
  try {
    const st = await fh.stat()
    const size = st.size
    if (size === 0) return { items: [], exhausted: true }
    const start = Math.max(0, size - tailBytes)
    const len = size - start
    const buf = Buffer.allocUnsafe(len)
    let readTotal = 0
    while (readTotal < len) {
      const { bytesRead } = await fh.read(buf, readTotal, len - readTotal, start + readTotal)
      if (bytesRead <= 0) break
      readTotal += bytesRead
    }
    const slice = readTotal === len ? buf : buf.subarray(0, readTotal)
    const offsets = []
    let pos = slice.indexOf(ZSTD_MAGIC, 0)
    while (pos >= 0) {
      offsets.push(pos)
      pos = slice.indexOf(ZSTD_MAGIC, pos + 4)
    }
    const items = []
    let validFrameEnd = slice.length
    let anyDecoded = false
    for (let index = offsets.length - 1; index >= 0 && items.length < wanted; index -= 1) {
      const frameStart = offsets[index]
      let out
      try {
        out = await zstdDecompressAsync(slice.subarray(frameStart, validFrameEnd))
      } catch {
        // A crash-torn EOF frame must not block intact earlier frames; an interior
        // match is a false-positive magic inside compressed data so keep validFrameEnd.
        if (!anyDecoded && index === offsets.length - 1) validFrameEnd = frameStart
        continue
      }
      anyDecoded = true
      validFrameEnd = frameStart
      const lines = out.toString('utf8').split('\n')
      for (let lineIndex = lines.length - 1; lineIndex >= 0 && items.length < wanted; lineIndex -= 1) {
        const raw = lines[lineIndex].trim()
        if (raw === '') continue
        let event
        try { event = JSON.parse(raw) } catch { continue }
        const item = transcriptItem(event)
        if (item !== null) items.push(item)
      }
    }
    if (!anyDecoded && size > 0) return null
    items.reverse()
    return { items, exhausted: start === 0 }
  } finally {
    await fh.close()
  }
}

/** Read the newest `wanted` transcript items from the tail of an uncompressed `.v4.jsonl` log. */
async function readPlainTailTranscript(filePath, wanted, tailBytes) {
  const fh = await openAsync(filePath, 'r')
  try {
    const st = await fh.stat()
    const size = st.size
    if (size === 0) return { items: [], exhausted: true }
    const start = Math.max(0, size - tailBytes)
    const len = size - start
    const buf = Buffer.allocUnsafe(len)
    let readTotal = 0
    while (readTotal < len) {
      const { bytesRead } = await fh.read(buf, readTotal, len - readTotal, start + readTotal)
      if (bytesRead <= 0) break
      readTotal += bytesRead
    }
    let text = buf.subarray(0, readTotal).toString('utf8')
    if (start > 0) {
      const nl = text.indexOf('\n')
      text = nl >= 0 ? text.slice(nl + 1) : ''
    }
    const lines = text.split('\n')
    const items = []
    for (let index = lines.length - 1; index >= 0 && items.length < wanted; index -= 1) {
      const raw = lines[index].trim()
      if (raw === '') continue
      let event
      try { event = JSON.parse(raw) } catch { continue }
      const item = transcriptItem(event)
      if (item !== null) items.push(item)
    }
    items.reverse()
    return { items, exhausted: start === 0 }
  } finally {
    await fh.close()
  }
}

/** Read only the tail of a cold durable Session log, avoiding full-log decompression and structuredClone. */
async function readColdSessionLogTail(nativeSessionId, wanted) {
  const target = findColdSessionLog(nativeSessionId)
  if (target === null) return null
  const reader = target.compression === 'zstd' ? readZstdTailTranscript : readPlainTailTranscript
  let result = await reader(target.path, wanted, COLD_TRANSCRIPT_TAIL_BYTES)
  if (result === null) return null
  if (result.items.length < wanted && !result.exhausted) {
    const expanded = await reader(target.path, wanted, COLD_TRANSCRIPT_MAX_TAIL_BYTES)
    if (expanded !== null) result = expanded
  }
  return result
}

function appendActivity(previous, item) {
  const items = Array.isArray(previous) ? previous : []
  return [...items, { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, ...item }].slice(-ACTIVITY_LIMIT)
}

/** Turn one native session event into the compact item the team progress UI renders. */
function transcriptItem(event) {
  const type = event?.type
  const at = Number.isFinite(event?.time) ? event.time : Date.now()
  if (type === 'turn/start') return { id: `turn-start-${event.seq}`, kind: 'status', text: 'turn started', turn: Number(event?.data?.turn) || 0, at }
  if (type === 'turn/end') return { id: `turn-end-${event.seq}`, kind: 'status', text: 'turn completed', turn: Number(event?.data?.turn) || 0, at }
  if (type === 'assistant/message') {
    const thinking = reasoningText(event)
    if (thinking.trim().length > 0) return { id: `thinking-${event.seq}`, kind: 'thinking', text: clip(thinking, 5000), at }
    const text = messageText(event)
    return text.trim().length === 0 ? null : { id: `assistant-${event.seq}`, kind: 'assistant', text: clip(text, 5000), at }
  }
  if (type === 'user/message') {
    const text = messageText(event)
    return text.trim().length === 0 ? null : { id: `user-${event.seq}`, kind: 'user', text: clip(text, 3000), at }
  }
  if (type === 'tool/call') return { id: `tool-${event.seq}`, kind: 'tool', name: String(event?.data?.name ?? 'tool'), text: clip(event?.data?.arguments ?? '', 800), callId: String(event?.data?.callId ?? ''), at }
  if (type === 'tool/result') return { id: `tool-result-${event.seq}`, kind: 'tool-result', text: clip(messageText(event), 2000), error: event?.data?.error !== undefined, callId: String(event?.data?.callId ?? ''), at }
  return null
}

/**
 * Collect the newest `limit` transcript items by scanning a frozen log snapshot
 * from its end, so the scan stops early instead of mapping the whole log.
 */
/** Text of the prompt that opened the turn ending at `endIndex`. */
function turnPromptText(events, endIndex) {
  let start = endIndex
  while (start > 0 && events[start]?.type !== 'turn/start') start -= 1
  for (let index = start; index < endIndex; index += 1) {
    const event = events[index]
    if (event?.type !== 'user/message') continue
    const content = Array.isArray(event.data?.content) ? event.data.content : []
    return content.filter((block) => block?.type === 'text').map((block) => String(block.text ?? '')).join('\n')
  }
  return ''
}

/** Prompts the team sends as Host plumbing (probes, task-board maintenance). */
function isQuietPrompt(text) {
  const value = String(text ?? '').trim()
  return value === LEGACY_PROBE_TEXT || value.includes('[Team task maintenance]') || value.includes('[Team task board consolidation]')
}

/** Id of the first user message in an event list; forks keep the source ids. */
function firstUserMessageId(events) {
  if (!Array.isArray(events)) return null
  for (const event of events) {
    if (event?.type !== 'user/message') continue
    const id = event.data?.id ?? event.data?.message?.id
    return typeof id === 'string' && id !== '' ? id : null
  }
  return null
}

export function tailTranscriptItems(events, limit) {
  const items = []
  for (let index = events.length - 1; index >= 0 && items.length < limit; index -= 1) {
    const item = transcriptItem(events[index])
    if (item !== null) items.push(item)
  }
  return items.reverse()
}

function arrayOfFields(value) {
  return Array.isArray(value) ? value.filter((field) => typeof field === 'string') : []
}

function cellKey(teamId, sessionId, memberId, threadId = null) {
  const base = `${teamId}\u0000${sessionId}\u0000${memberId}`
  return threadId === null || threadId === undefined || threadId === '' ? base : `${base}\u0000${threadId}`
}

/** Short, human-readable thread title from the first user instruction. */
function threadTitleOf(text) {
  let value = String(text ?? '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim()
  value = value.replace(/^(?:@[^\s,，]+[\s,，]*)+/, '')
  value = value.replace(/[*_`~]/g, '')
  return value.length > 64 ? `${value.slice(0, 63)}…` : value
}

/**
 * Host-only projection: outcome of the newest turn of one native Session.
 *
 * The composer takeover asks `nativeResumeState` every 1.5 s per open native
 * Session. Answering that question from `sessionQuery.readSession` copies and
 * re-validates the complete event log; for a long Session (tens of MB) the copy
 * alone blocks the single-threaded Host for tens of seconds, every WebSocket
 * connection stalls, and after the reconnect every Session reference fails.
 * A projection answers the same question from constant-size state the registry
 * folds once and then advances per committed event.
 *
 * The policy matches this plugin's resume feature: a turn the user stopped
 * (`aborted`) or that failed (`error`) is resumable, and a later `turn/start`
 * clears it. The shipped `conversationContinuation` unit is narrower (only
 * selected LLM failure codes, and only after a failed attempt), so its value
 * cannot replace this state.
 */
const TURN_END_INITIAL = Object.freeze({ ending: null, kind: null })
const TURN_END_RESUMABLE = new Set(['aborted', 'error'])
export const turnEndProjection = {
  key: 'teamTurnEnd',
  stateVersion: 1,
  // The registry calls this only when it seeds a persisted checkpoint; the
  // plugin stays dependency-free, so the state is validated by hand instead of
  // through a zod schema.
  stateSchema: {
    parse(value) {
      const ending = value?.ending ?? null
      const kind = value?.kind ?? null
      const validEnding = ending === null || Number.isInteger(ending)
      const validKind = kind === null || TURN_END_RESUMABLE.has(kind)
      if (value === null || typeof value !== 'object' || !validEnding || !validKind) {
        throw new Error('dsh-team: invalid teamTurnEnd projection state')
      }
      return { ending, kind }
    },
  },
  init: () => TURN_END_INITIAL,
  apply(state, event) {
    if (event?.type === 'turn/start') return state.ending === null ? state : TURN_END_INITIAL
    if (event?.type !== 'turn/end') return state
    const kind = event.data?.reason?.kind
    if (!TURN_END_RESUMABLE.has(kind)) return state.ending === null ? state : TURN_END_INITIAL
    return { ending: event.seq, kind }
  },
}

export class TeamRuntime {
  constructor(options) {
    this.ctx = options.ctx
    this.store = options.store
    this.dataDir = options.dataDir
    this.guideLanguage = options.guideLanguage === 'en' ? 'en' : 'zh'
    this.logger = options.logger
    try {
      migrateLegacyMemories(this.dataDir, this.store.allTeams())
    } catch (error) {
      this.logger?.warn?.(`team memory migration failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    this.notify = options.notify ?? (() => {})
    this.sendAlert = typeof options.sendAlert === 'function' ? options.sendAlert : sendWebhookAlert
    this.alertConfig = options.alertConfig !== undefined ? options.alertConfig : readWebhookConfig()
    this.memberAlertAt = new Map()
    this.humanAlertAfterMs = positiveEnvMs('DSH_TEAM_HUMAN_ALERT_AFTER_MS', DEFAULT_HUMAN_ALERT_AFTER_MS)
    this.humanAlertPollMs = positiveEnvMs('DSH_TEAM_HUMAN_ALERT_POLL_MS', DEFAULT_HUMAN_ALERT_POLL_MS)
    this.humanAlertTimer = null
    this.humanAlertBootstrap = null
    this.humanAlertsRunning = false
    this.handles = new Map()
    this.agents = new Map()
    this.waiters = new Map()
    this.askQueues = new Map()
    this.nativeIndex = new Map()
    this.nativeState = new Map()
    this.cellLastUserText = new Map()
    this.cellLastCommittedMarker = new Map()
    this.threadByNative = new Map()
    this.memberThread = new Map()
    this.codexState = new Map()
    this.codexChildren = new Map()
    this.codexServers = new Map()
    this.codexStartPromises = new Map()
    this.stoppedNative = new Set()
    this.notifications = new Map()
    this.pendingApprovals = new Map()
    this.pendingQuestionRequests = new Map()
    this.foregroundBashCalls = new Map()
    this.jobToolCalls = new Map()
    this.approvalRequests = new WeakMap()
    this.reviewCalls = new Map()
    this.reviews = new NativeReviews(this.ctx)
    // nativeSessionId -> { kind, state: 'pending'|'active' } for quiet turns.
    this.quietTurns = new Map()
    this.maintenance = new Map()
    this.deliveryQueues = new Map()
    this.activityCache = new Map()
    this.threadCache = new Map()
    this.archivedCache = null
    this.askTimeoutMs = positiveEnvMs('DSH_TEAM_ASK_TIMEOUT_MS', DEFAULT_ASK_TIMEOUT_MS)
    this.maintenanceIntervalMs = positiveEnvMs('DSH_TEAM_MAINTENANCE_INTERVAL_MS', DEFAULT_MAINTENANCE_INTERVAL_MS)
    this.approvalAuditFile = join(this.dataDir, 'approval-audit.jsonl')
    this.probeIdleMs = positiveEnvMs('DSH_TEAM_PROBE_IDLE_MS', DEFAULT_PROBE_IDLE_MS)
    this.probeIntervalMs = positiveEnvMs('DSH_TEAM_PROBE_INTERVAL_MS', DEFAULT_PROBE_INTERVAL_MS)
    // Model health comes from the native DSH LLM catalog (or an optional
    // injected health provider); member Session liveness comes from native state.
    // No prompt is ever sent just to probe a member.
    this.modelHealth = new Map()
    this.modelHealthAt = 0
    this.modelHealthFromNative = false
    this.modelHealthRefreshing = null
    this.modelHealthTtlMs = positiveEnvMs('DSH_TEAM_MODEL_HEALTH_TTL_MS', DEFAULT_MODEL_HEALTH_TTL_MS)
    this.supervisorProvider = typeof options.supervisorProvider === 'string' ? options.supervisorProvider : (this.store.defaults?.provider ?? '')
    this.supervisorModel = typeof options.supervisorModel === 'string' ? options.supervisorModel : (this.store.defaults?.model ?? '')
    this.supervisorEffort = typeof options.supervisorEffort === 'string' ? options.supervisorEffort : ''
    this.supervisorAlertFile = join(this.dataDir, 'supervisor-alerts.json')
    this.supervisorAlerts = this.loadSupervisorAlerts()
    this.recoveryFile = join(this.dataDir, 'running-sessions.json')
    this.recoveryEntries = new Map()
    this.pendingRecoveryEntries = new Map()
    this.loadPendingRecoverySessions()
    this.contextSeedFile = join(this.dataDir, 'context-seeded.json')
    this.contextSeeds = new Map()
    // Roster signatures let a seeded Session learn about members added later;
    // see `rosterDelta`.
    this.rosterSignatures = new Map()
    this.loadContextSeeds()
    this.codexThreadFile = join(this.dataDir, 'codex-threads.json')
    this.codexThreads = new Map()
    this.loadCodexThreads()
    this.recoveryStarted = false
    this.recoveryTimer = null
    this.pendingQuestions = new Map()
    this.approvalPoll = null
    this.approvalPollRunning = false
    this.turnEnd = undefined
    this.transcriptCache = new Map()
    this.transcriptInFlight = new Map()
    this.coldTranscriptActive = 0
    this.coldTranscriptWaiters = []
    this.auditTailSig = null
    this.presetPromises = new Map()
    this.presetDisposers = []
    this.instructionCache = new Map()
    this.reviewerEnsureInFlight = new Map()
    this.reviewerBootstrapTimer = null
    this.disposed = false
    this.rebuildIndex()
    this.reconcileMemberSessionTitles()
    this.reviewerBootstrapTimer = setTimeout(() => {
      this.reviewerBootstrapTimer = null
      if (!this.disposed) void this.ensureSecurityReviewerSessions(0)
    }, 150)
    this.reviewerBootstrapTimer.unref?.()
    // Native member Session windows are user-facing. Never archive them
    // automatically: archiving removes the session from the workspace list and
    // can close an open native Session window. Restore any sessions archived by
    // older plugin versions on startup instead.
    setTimeout(() => { if (!this.disposed) void this.unarchiveAll() }, 1500).unref?.()
    // Reopen and continue member turns that were running when the Host stopped.
    // The snapshot file is written as soon as a member turn starts, so an
    // abrupt restart still has something to recover.
    this.recoveryTimer = setTimeout(() => { this.recoveryTimer = null; if (!this.disposed) void this.recoverRunningSessions(0) }, 2500)
    this.recoveryTimer.unref?.()
    // Approval requests are Host-side pending interactions, not durable Session
    // events; poll their passive state so the team entry can advertise them.
    this.approvalPoll = setInterval(() => { void this.pollApprovals() }, 5000)
    this.approvalPoll.unref?.()
    this.humanAlertTimer = setInterval(() => { void this.checkHumanAlerts() }, this.humanAlertPollMs)
    this.humanAlertTimer.unref?.()
    this.humanAlertBootstrap = setTimeout(() => {
      this.humanAlertBootstrap = null
      if (!this.disposed) void this.checkHumanAlerts()
    }, 5000)
    this.humanAlertBootstrap.unref?.()
    // Refresh model-route availability periodically from the native DSH catalog
    // (or an injected catalog reader). Delay the first check so sessions restore first.
    this.probeTimer = setInterval(() => { void this.runModelHealthCheck() }, this.probeIntervalMs)
    this.probeTimer.unref?.()
    this.probeBootstrap = setTimeout(() => { this.probeBootstrap = null; void this.runModelHealthCheck() }, 60_000)
    this.probeBootstrap.unref?.()
    // A manual check runs in the background for new clients (stateShape set);
    // its result is published as `supervisor.lastProbe`.
    this.probeRun = null
    this.lastProbeRun = null
    // Embedders can supply a custom model-health reader.
    // `() => Promise<item[]>` returning objects with `name`/`canonicalName` and `status`.
    this.readModelCatalog = typeof options.readModelCatalog === 'function' ? options.readModelCatalog : null
    this.interruptedRecovered = new Set()
    this.interruptedRecoveryTimer = setTimeout(() => { this.interruptedRecoveryTimer = null; void this.recoverInterruptedTurns() }, positiveEnvMs('DSH_TEAM_INTERRUPTED_RECOVERY_MS', 10_000))
    this.interruptedRecoveryTimer.unref?.()
    this.maintenanceRearmTimer = setTimeout(() => { this.maintenanceRearmTimer = null; this.rearmTaskMaintenance() }, positiveEnvMs('DSH_TEAM_MAINTENANCE_REARM_MS', 30_000))
    this.maintenanceRearmTimer.unref?.()
    this.followUps = new LeadFollowUps(this, options.followUpConfig)
    // Team member approvals are answered from the team panel. Claim the
    // waterfall only for member Sessions; unrelated native approvals still go
    // to the normal answerer.
    this.questionListener = this.ctx.on('user-questions/request', (request, next) => {
      try {
        const nativeSessionId = request?.agent?.session?.id
        if (isReviewSession(nativeSessionId) || this.reviews.isActive(nativeSessionId)) {
          this.reviews.interrupt(nativeSessionId)
          return Promise.reject(new Error('Approval sessions cannot ask questions'))
        }
        const entry = typeof nativeSessionId === 'string' ? this.nativeIndex.get(nativeSessionId) : undefined
        if (entry !== undefined) {
          const team = this.store.team(entry.teamId)
          const teamSession = team?.sessions?.[entry.sessionId]
          const member = team?.members?.[entry.memberId]
          if (team !== null && team !== undefined && teamSession !== undefined && member !== undefined) {
            if (this.isSecurityReviewer(member)) return Promise.reject(new Error('Approval sessions cannot ask questions'))
            return this.enqueueQuestion(team, teamSession, member, nativeSessionId, request, entry.threadId ?? null)
          }
        }
      } catch (error) {
        this.logger?.warn?.(`team question request failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      return next()
    }, { prepend: true })
    this.approvalListener = this.ctx.on('approval/request', (request, next) => {
      try {
        const nativeSessionId = request?.agent?.session?.id
        if (isReviewSession(nativeSessionId) || this.reviews.isActive(nativeSessionId)) {
          this.reviews.interrupt(nativeSessionId)
          return Promise.resolve('rejected')
        }
        const entry = typeof nativeSessionId === 'string' ? this.nativeIndex.get(nativeSessionId) : undefined
        if (entry !== undefined) {
          const team = this.store.team(entry.teamId)
          const teamSession = team?.sessions?.[entry.sessionId]
          const member = team?.members?.[entry.memberId]
          if (team !== null && team !== undefined && teamSession !== undefined && member !== undefined) {
            if (this.isSecurityReviewer(member)) return Promise.resolve('rejected')
            return this.enqueueApproval(team, teamSession, member, nativeSessionId, request, entry.threadId ?? null)
          }
        }
      } catch (error) {
        this.logger?.warn?.('team approval request failed')
      }
      return next()
    }, { prepend: true })
  }

  notificationKey(sessionId, memberId) {
    return `${sessionId}:${memberId}`
  }

  /** Read one team's notifications in a stable shape for the snapshot and ack logic. */
  notificationsOf(teamId) {
    const map = this.notifications.get(teamId)
    const items = map === undefined ? [] : [...map.values()].sort((left, right) => right.at - left.at)
    const approval = items.filter((item) => item.kind === 'approval').length
    const completed = items.filter((item) => item.kind === 'completed').length
    return { total: items.length, approval, completed, items }
  }

  /** Questions currently waiting for an answer in the team window. */
  questionsOf(teamId) {
    return [...this.pendingQuestionRequests.values()]
      .filter((entry) => entry.teamId === teamId)
      .sort((left, right) => left.at - right.at)
      .map((entry) => ({
        id: entry.id,
        memberId: entry.memberId,
        memberName: entry.memberName,
        sessionId: entry.sessionId,
        sessionTitle: entry.sessionTitle,
        threadId: entry.threadId ?? null,
        threadTitle: entry.threadTitle ?? null,
        nativeSessionId: entry.nativeSessionId,
        questions: entry.questions,
        at: entry.at,
      }))
  }

  enqueueQuestion(team, teamSession, member, nativeSessionId, request, threadId = null) {
    const id = `question-${randomUUID()}`
    const pending = {
      id,
      teamId: team.id,
      sessionId: teamSession.id,
      sessionTitle: teamSession.title,
      threadId,
      threadTitle: threadId === null ? null : (teamSession.threads?.[threadId]?.title ?? null),
      memberId: member.id,
      memberName: member.name,
      nativeSessionId,
      questions: Array.isArray(request?.questions) ? request.questions : [],
      waitCallId: request?.wait?.callId ?? null,
      continuedCallId: request.continuedCallId ?? null,
      at: request?.followUp?.at ?? Date.now(),
      ...(request?.followUp ? { followUp: request.followUp, alerted: request.followUp.alerted === true } : {}),
      signal: request?.signal,
      resolve: null,
      onAbort: null,
    }
    const answer = new Promise((resolve, reject) => {
      pending.resolve = resolve
      pending.reject = reject
    })
    this.pendingQuestionRequests.set(id, pending)
    if (pending.signal !== undefined && pending.signal !== null && typeof pending.signal.addEventListener === 'function') {
      pending.onAbort = () => {
        // Returning an empty answer here would make DSH record a skip instead of pending.
        if (request.wait?.timed && pending.signal.reason?.code === 'ASK_TIMED_OUT') {
          pending.continuedCallId = pending.waitCallId
          pending.waitCallId = null
          pending.reject(pending.signal.reason)
          return
        }
        this.settleQuestion(id, { answers: [] })
      }
      if (pending.signal.aborted) {
        pending.onAbort()
        return answer
      }
      pending.signal.addEventListener('abort', pending.onAbort, { once: true })
    }
    if (this.setNotification(team.id, teamSession.id, member, 'approval')) {
      const item = this.notifications.get(team.id)?.get(this.notificationKey(teamSession.id, member.id))
      if (item !== undefined) item.nativeSessionId = nativeSessionId
    }
    this.notify()
    return answer
  }

  settleQuestion(id, answer) {
    const pending = this.pendingQuestionRequests.get(id)
    if (pending === undefined) return false
    this.pendingQuestionRequests.delete(id)
    if (pending.signal !== undefined && pending.signal !== null && typeof pending.signal.removeEventListener === 'function' && pending.onAbort !== null) {
      try { pending.signal.removeEventListener('abort', pending.onAbort) } catch { /* aborted */ }
    }
    if (!this.pendingApprovalForCell(pending.teamId, pending.sessionId, pending.memberId)
      && ![...this.pendingQuestionRequests.values()].some((entry) => entry.teamId === pending.teamId && entry.sessionId === pending.sessionId && entry.memberId === pending.memberId)) {
      this.clearNotification(pending.teamId, pending.sessionId, pending.memberId, ['approval'])
    }
    try { pending.resolve(answer) } catch { /* resolver is infallible */ }
    this.notify()
    return true
  }

  answerQuestion(teamId, questionId, answers) {
    const pending = this.pendingQuestionRequests.get(questionId)
    if (pending === undefined || pending.teamId !== teamId) throw new Error('pending question not found')
    const normalized = (Array.isArray(answers) ? answers : []).map((entry) => ({
      id: String(entry?.id ?? ''),
      selected: Array.isArray(entry?.selected) ? entry.selected.map(String) : [],
      ...(typeof entry?.custom === 'string' && entry.custom.trim() !== '' ? { custom: entry.custom } : {}),
    })).filter((entry) => entry.id !== '')
    if (normalized.length === 0) throw new Error('at least one answer is required')
    if (pending.continuedCallId) {
      const agent = this.ctx.get('agents')?.get(pending.nativeSessionId)
      if (!agent || !this.ctx.get('userQuestions')?.answer(agent, pending.continuedCallId, { answers: normalized })) {
        throw new Error('question is no longer pending or still transitioning, refresh and retry')
      }
    }
    if (pending.followUp) this.followUps.answer(this.store.team(teamId), pending, normalized)
    else this.followUps.rememberAnswers(this.store.team(teamId), pending, normalized)
    this.settleQuestion(questionId, { answers: normalized })
    return { ok: true, answers: normalized }
  }

  pendingApprovalForCell(teamId, teamSessionId, memberId, humanOnly = false) {
    return [...this.pendingApprovals.values()].some((entry) => entry.teamId === teamId && entry.sessionId === teamSessionId && entry.memberId === memberId && (humanOnly !== true || entry.human === true))
  }

  /**
   * The security reviewer is a team-level role, so it may review a session it
   * does not participate in. The hidden review prompt does not join the session.
   */
  isSecurityReviewer(member) {
    return isSecurityReviewer(member)
  }

  securityReviewer(team, requester) {
    if (this.isSecurityReviewer(requester)) return null
    return Object.values(team.members).find(isSecurityReviewer) ?? null
  }

  /** Choose the team session that owns sec's member native Session. */
  securityReviewerSession(team, reviewer, preferredSession = null, { addIfMissing = false } = {}) {
    if (!team || !reviewer) return null
    if (preferredSession && preferredSession.archived !== true && team.sessions[preferredSession.id] === preferredSession
      && preferredSession.participantIds.includes(reviewer.id)) {
      return preferredSession
    }
    const ordered = []
    if (team.activeSessionId && team.sessions[team.activeSessionId]) ordered.push(team.sessions[team.activeSessionId])
    for (const id of team.sessionOrder) {
      const candidate = team.sessions[id]
      if (candidate && candidate.id !== team.activeSessionId) ordered.push(candidate)
    }
    const active = ordered.filter((candidate) => candidate.archived !== true)
    const withNative = active.find((candidate) => candidate.participantIds.includes(reviewer.id) && this.nativeSessionId(team, candidate, reviewer) !== null)
    if (withNative) return withNative
    const participating = active.find((candidate) => candidate.participantIds.includes(reviewer.id))
    if (participating) return participating
    if (!addIfMissing) return null
    const fallback = active[0] ?? null
    if (!fallback) return null
    this.store.addSessionParticipant(team.id, fallback.id, reviewer.id)
    return fallback
  }

  securityReviewerNativeSessionId(team, session, reviewer) {
    const ownerSession = this.securityReviewerSession(team, reviewer, session)
    return ownerSession ? this.nativeSessionId(team, ownerSession, reviewer) : null
  }

  isMemberNativeSession(team, memberId, nativeSessionId) {
    if (!team || typeof memberId !== 'string' || typeof nativeSessionId !== 'string' || nativeSessionId === '') return false
    const entry = team.nativeSessions?.[nativeSessionId]
    if (entry?.memberId === memberId) return true
    for (const session of Object.values(team.sessions ?? {})) {
      if (session?.participantSessions?.[memberId] === nativeSessionId) return true
    }
    return false
  }

  /**
   * Archive a legacy non-approval-preset primary Session on sec (for example a
   * pre-3.56 chat Session with agentPreset=null or tools) as secondary without
   * deleting any history, so a clean tool-free REVIEW_PRESET Session can take over.
   */
  async migrateLegacySecurityReviewerSession(team, targetSession, reviewer, existingId) {
    const valid = await this.reviews.isReviewerPresetSession(existingId)
    if (valid !== false) return false
    this.logger?.info?.(`migrating legacy security reviewer session ${existingId} to a tool-free approval session`)
    await this.releaseParticipant(team, targetSession, reviewer)
    this.setPendingOrigin(cellKey(team.id, targetSession.id, reviewer.id), 'reset', existingId)
    this.store.setParticipantNativeSession(team.id, targetSession.id, reviewer.id, null)
    await this.archiveNative(existingId, 'team')
    this.rebuildIndex()
    this.notify()
    return true
  }

  /** Pre-create sec's member native Session once per team so it is ready before any approval. */
  async ensureSecurityReviewerSession(team, preferredSession = null) {
    if (this.disposed || !team) return null
    const reviewer = this.securityReviewer(team)
    if (!reviewer || this.isCodexMember(reviewer)) return null
    if (this.agentOptions(reviewer) === null) return null
    const agents = this.ctx.get('agents')
    if (!agents?.create) return null
    const preset = await this.reviews.ensurePreset()
    if (!preset) return null
    const targetSession = this.securityReviewerSession(team, reviewer, preferredSession, { addIfMissing: true })
    if (!targetSession) return null
    const key = cellKey(team.id, targetSession.id, reviewer.id)
    if (this.reviewerEnsureInFlight.has(key)) return this.reviewerEnsureInFlight.get(key)
    const promise = (async () => {
      try {
        const existing = this.nativeSessionId(team, targetSession, reviewer)
        if (existing !== null) {
          const migrated = await this.migrateLegacySecurityReviewerSession(team, targetSession, reviewer, existing)
          if (!migrated) {
            this.rebuildIndex()
            return existing
          }
        }
        const agent = await this.ensureAgent(team, targetSession, reviewer, null)
        return agent?.id ?? null
      } catch (error) {
        this.logger?.warn?.(`security reviewer session pre-creation failed for ${team.name}: ${error instanceof Error ? error.message : String(error)}`)
        return null
      } finally {
        if (this.reviewerEnsureInFlight.get(key) === promise) this.reviewerEnsureInFlight.delete(key)
      }
    })()
    this.reviewerEnsureInFlight.set(key, promise)
    return promise
  }

  async ensureSecurityReviewerSessions(attempt = 0) {
    if (this.disposed) return
    const agents = this.ctx.get('agents')
    const preset = await this.reviews.ensurePreset()
    if (!agents?.create || !preset) {
      if (attempt < 10) {
        this.reviewerBootstrapTimer = setTimeout(() => {
          this.reviewerBootstrapTimer = null
          if (!this.disposed) void this.ensureSecurityReviewerSessions(attempt + 1)
        }, 500)
        this.reviewerBootstrapTimer.unref?.()
      }
      return
    }
    for (const team of this.store.allTeams()) {
      if (this.disposed) return
      await this.ensureSecurityReviewerSession(team)
    }
  }

  /** Append one durable approval decision record; the audit file is machine-readable JSONL. */
  auditApproval(record) {
    try {
      mkdirSync(this.dataDir, { recursive: true })
      const entry = { at: new Date().toISOString(), ...record }
      appendFileSync(this.approvalAuditFile, `${JSON.stringify(entry)}\n`)
      if (this.auditTail !== undefined) {
        this.auditTail.push(entry)
        if (this.auditTail.length > AUDIT_TAIL) this.auditTail.splice(0, this.auditTail.length - AUDIT_TAIL)
        try {
          const st = statSync(this.approvalAuditFile)
          this.auditTailSig = { size: st.size, mtimeMs: st.mtimeMs }
        } catch {
          this.auditTailSig = null
        }
      }
    } catch (error) {
      this.logger?.warn?.(`approval audit append failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  approvalAuditBase(pending) {
    return {
      approvalId: pending.id,
      teamId: pending.teamId,
      sessionId: pending.sessionId,
      threadId: pending.threadId ?? null,
      memberId: pending.memberId,
      nativeSessionId: pending.nativeSessionId,
      toolName: pending.toolName || 'tool',
      fingerprint: pending.fingerprint,
      reviewSessionId: pending.reviewSessionId,
      reviewInputId: pending.reviewInputId,
      reviewReplyId: pending.reviewReplyId,
      reviewStage: pending.reviewStarted ? 'review' : 'precheck',
    }
  }

  setHumanApprovalNotification(pending) {
    const team = this.store.team(pending.teamId)
    const session = team?.sessions?.[pending.sessionId]
    const member = team?.members?.[pending.memberId]
    if (team === undefined || team === null || session === undefined || member === undefined) return
    if (this.setNotification(team.id, session.id, member, 'approval')) {
      const item = this.notifications.get(team.id)?.get(this.notificationKey(session.id, member.id))
      if (item !== undefined) item.nativeSessionId = pending.nativeSessionId
    }
  }

  /** Tail of the approval audit for the reviewer and the panel. */
  /** Last audit records, read from the file tail once per change and then appended in memory. */
  approvalAuditTail() {
    if (this.auditTail !== undefined && this.auditTailSig !== null) {
      try {
        const st = statSync(this.approvalAuditFile)
        if (st.size === this.auditTailSig.size && st.mtimeMs === this.auditTailSig.mtimeMs) {
          return this.auditTail
        }
      } catch {
        return this.auditTail
      }
    } else if (this.auditTail !== undefined && !existsSync(this.approvalAuditFile)) {
      return this.auditTail
    }
    let raw = ''
    let sig = null
    try {
      const tail = readFileTailUtf8(this.approvalAuditFile, AUDIT_TAIL_MAX_BYTES)
      raw = tail.text
      sig = { size: tail.size, mtimeMs: tail.mtimeMs }
    } catch {
      raw = ''
      sig = null
    }
    this.auditTail = []
    for (const line of raw.split('\n').filter((item) => item.trim() !== '').slice(-AUDIT_TAIL)) {
      try {
        this.auditTail.push(JSON.parse(line))
      } catch {
        /* a torn line is skipped */
      }
    }
    this.auditTailSig = sig
    return this.auditTail
  }

  async autoReviewApproval(team, session, requester, pending, reviewer) {
    const route = this.agentOptions(reviewer)
    const reason = reviewReason(pending)
    if (!route || this.isCodexMember(reviewer)) return this.promoteApproval(pending, 'reviewer_unavailable')
    if (!reason || !pending.toolName) return this.promoteApproval(pending, 'unsafe_context')
    const cwd = this.store.workspacePath(team, session)
    const call = this.reviewCalls.get(pending.nativeSessionId)?.get(pending.callId)
    const matched = call && call.tool === pending.toolName && call.teamId === team.id
      && call.sessionId === session.id && call.memberId === requester.id && call.workspace === cwd
    const observations = matched ? call.facts : null
    if (observations?.sensitive) return this.promoteApproval(pending, 'unsafe_context')
    const evidence = {
      tool: pending.toolName, reason, workspace: cwd, observations: observations ?? undefined,
      requester: requester.id, requesterName: requester.name, session: session.title, reviewer: reviewer.name,
    }
    // Distinct targets can share a redacted summary. Keep the fingerprint for
    // audit correlation only. Each call needs a fresh independent decision.
    pending.fingerprint = createHash('sha256').update(JSON.stringify(evidence)).digest('hex')
    const prompt = reviewer.prompt
    const instructions = [this.securityWorkspaceInstructions(team, session), prompt].filter(Boolean).join('\n\n')
    const reviewTeamSession = this.securityReviewerSession(team, reviewer, session, { addIfMissing: true })
    if (!reviewTeamSession) return this.promoteApproval(pending, 'reviewer_unavailable')
    await this.ensureSecurityReviewerSession(team, reviewTeamSession)
    let agent
    try {
      agent = await this.ensureAgent(team, reviewTeamSession, reviewer, null)
    } catch {
      return this.promoteApproval(pending, 'reviewer_unavailable')
    }
    this.syncModel(reviewer, agent)
    const decision = await this.reviews.runInSession(agent, pending, route, instructions, evidence)
    if (this.pendingApprovals.get(pending.id) !== pending || pending.human) return
    const current = this.store.team(team.id) === team && team.sessions[session.id] === session
      && (!matched || this.reviewCalls.get(pending.nativeSessionId)?.get(pending.callId) === call)
      && team.members[requester.id] === requester && this.securityReviewer(team, requester) === reviewer
      && reviewer.prompt === prompt && JSON.stringify(this.agentOptions(reviewer)) === JSON.stringify(route)
      && [this.securityWorkspaceInstructions(team, session), prompt].filter(Boolean).join('\n\n') === instructions
      && this.store.workspacePath(team, session) === cwd && !this.isRetiring(team.id, session.id, reviewer.id)
    if (!current) return this.promoteApproval(pending, 'context_changed')
    if (decision !== 'allow' && decision !== 'reject') return this.promoteApproval(pending, decision)
    // A model may refuse without more evidence, but cannot grant permission
    // for an unmatched call, opaque shell program or potential overwrite.
    if (decision === 'allow') {
      if (!matched) return this.promoteApproval(pending, 'missing_evidence')
      if (!observations || observations.effect === 'create_or_overwrite') return this.promoteApproval(pending, 'uncertain_operation')
    }
    pending.auditFinal = true
    this.auditApproval({
      ...this.approvalAuditBase(pending), decision: decision === 'allow' ? 'auto_allow' : 'auto_reject',
      reviewer: reviewer.name, reviewerMemberId: reviewer.id, durationMs: Date.now() - pending.at, human: false,
    })
    this.settleApproval(pending.id, decision === 'allow' ? 'allowed-once' : 'rejected')
  }

  /**
   * Hand an approval to the human because the reviewer was absent or declined
   * to decide automatically. This is the only path that raises the yellow badge.
   */
  promoteApproval(pending, reviewCode) {
    if (this.pendingApprovals.get(pending.id) !== pending || pending.human) return
    pending.human = true
    pending.reviewCode = reviewCode
    clearTimeout(pending.timer)
    pending.review?.abort()
    if (!Number.isFinite(pending.humanSince)) pending.humanSince = Date.now()
    if (pending.auditFinal !== true) {
      pending.auditFinal = true
      this.auditApproval(Object.assign(this.approvalAuditBase(pending), {
        decision: 'escalated',
        reviewer: pending.reviewerName,
        reviewerMemberId: pending.reviewerId,
        reviewCode,
        durationMs: Date.now() - pending.at,
        human: true,
      }))
    }
    this.setHumanApprovalNotification(pending)
    this.notify()
  }

  /** Pending approvals for the team panel, without the resolver functions. */
  approvalsOf(teamId) {
    return [...this.pendingApprovals.values()]
      .filter((entry) => entry.teamId === teamId && entry.human === true)
      .sort((left, right) => left.at - right.at)
      .map((entry) => ({
        id: entry.id,
        memberId: entry.memberId,
        memberName: entry.memberName,
        sessionId: entry.sessionId,
        sessionTitle: entry.sessionTitle,
        threadId: entry.threadId ?? null,
        threadTitle: entry.threadTitle ?? null,
        nativeSessionId: entry.nativeSessionId,
        toolName: entry.toolName,
        callId: entry.callId ?? null,
        reason: reviewReason(entry) ?? '',
        displayReason: entry.displayReason && Object.values(entry.displayReason).every((reason) =>
          reviewReason({ reason, toolName: entry.toolName })) ? entry.displayReason : null,
        reviewStage: entry.reviewStarted ? 'review' : 'precheck',
        reviewCode: entry.reviewCode,
        reviewSessionId: entry.reviewSessionId,
        at: entry.at,
      }))
  }

  enqueueApproval(team, teamSession, member, nativeSessionId, request, threadId = null) {
    // A UUID prevents a stale button from a previous Host generation from
    // matching a fresh request after restart. Sequence numbers restart at 0.
    // Re-delivery of the same waterfall request shares one decision. A
    // tool call can legitimately ask more than once, so callId alone is unsafe.
    const previous = this.approvalRequests.get(request)
    if (previous) return previous
    const id = `approval-${randomUUID()}`
    const reviewer = this.securityReviewer(team, member)
    const pending = {
      id,
      teamId: team.id,
      sessionId: teamSession.id,
      sessionTitle: teamSession.title,
      threadId,
      threadTitle: threadId === null ? null : (teamSession.threads?.[threadId]?.title ?? null),
      memberId: member.id,
      memberName: member.name,
      nativeSessionId,
      toolName: typeof request?.toolName === 'string' && /^[\w.:-]{1,96}$/.test(request.toolName) ? request.toolName : '',
      callId: request?.callId,
      reason: typeof request?.reason === 'string' ? request.reason : '',
      displayReason: request?.displayReason,
      at: Date.now(),
      signal: request?.signal,
      reviewerId: reviewer?.id ?? null,
      reviewerName: reviewer?.name ?? null,
      human: reviewer === null,
      reviewCode: reviewer === null ? (this.isSecurityReviewer(member) ? 'self_review' : 'no_reviewer') : null,
      humanSince: reviewer === null ? Date.now() : null,
      request,
      review: reviewer ? new AbortController() : null,
      timer: null,
      auditFinal: false,
      humanAudit: false,
      resolve: null,
      onAbort: null,
    }
    const decision = new Promise((resolve) => {
      pending.resolve = resolve
    })
    this.approvalRequests.set(request, decision)
    this.pendingApprovals.set(id, pending)
    if (pending.signal !== undefined && pending.signal !== null && typeof pending.signal.addEventListener === 'function') {
      pending.onAbort = () => this.settleApproval(id, 'cancelled')
      if (pending.signal.aborted) {
        this.settleApproval(id, 'cancelled')
        return decision
      }
      pending.signal.addEventListener('abort', pending.onAbort, { once: true })
    }
    if (pending.human) {
      pending.auditFinal = true
      this.auditApproval(Object.assign(this.approvalAuditBase(pending), {
        decision: 'escalated_no_reviewer',
        reviewCode: pending.reviewCode,
        reviewer: null,
        human: true,
      }))
      this.setHumanApprovalNotification(pending)
    } else {
      // A stalled provider may ignore cancellation, including during setup.
      pending.timer = setTimeout(() => {
        this.promoteApproval(pending, 'review_timeout')
      }, APPROVAL_REVIEW_TIMEOUT_MS)
      pending.timer.unref?.()
      void this.autoReviewApproval(team, teamSession, member, pending, reviewer).catch(() => {
        this.promoteApproval(pending, 'reviewer_error')
      })
    }
    this.notify()
    return decision
  }

  settleApproval(id, outcome) {
    const pending = this.pendingApprovals.get(id)
    if (pending === undefined) return false
    this.pendingApprovals.delete(id)
    this.approvalRequests.delete(pending.request)
    clearTimeout(pending.timer)
    pending.review?.abort()
    if (pending.signal !== undefined && pending.signal !== null && typeof pending.signal.removeEventListener === 'function' && pending.onAbort !== null) {
      try { pending.signal.removeEventListener('abort', pending.onAbort) } catch { /* aborted */ }
    }
    if (pending.auditFinal !== true && pending.humanAudit !== true) {
      pending.auditFinal = true
      this.auditApproval(Object.assign(this.approvalAuditBase(pending), {
        decision: outcome === 'cancelled' ? 'cancelled' : 'unrecorded',
        reviewer: pending.reviewerName ?? null,
        reviewerMemberId: pending.reviewerId,
        human: pending.human === true,
      }))
    }
    if (!this.pendingApprovalForCell(pending.teamId, pending.sessionId, pending.memberId, true)) {
      this.clearNotification(pending.teamId, pending.sessionId, pending.memberId, ['approval'])
    }
    try {
      pending.resolve(outcome)
    } catch {
      /* resolver is infallible */
    }
    this.notify()
    return true
  }

  respondApproval(teamId, approvalId, outcome) {
    const pending = this.pendingApprovals.get(approvalId)
    if (pending === undefined || pending.teamId !== teamId || !pending.human) throw new Error('approval request not found')
    const normalized = outcome === 'allow' || outcome === 'allowed-once' ? 'allowed-once'
      : outcome === 'reject' || outcome === 'rejected' ? 'rejected'
        : outcome === 'cancel' || outcome === 'cancelled' ? 'cancelled'
          : null
    if (normalized === null) throw new Error('approval outcome must be allow or reject')
    if (pending.humanAudit !== true) {
      pending.humanAudit = true
      this.auditApproval(Object.assign(this.approvalAuditBase(pending), {
        decision: normalized === 'allowed-once' ? 'human_allow' : normalized === 'rejected' ? 'human_reject' : 'cancelled',
        reviewer: 'human',
        human: true,
      }))
    }
    this.settleApproval(approvalId, normalized)
    return { ok: true, outcome: normalized, approvals: this.approvalsOf(teamId) }
  }

  setNotification(teamId, teamSessionId, member, kind, at = Date.now()) {
    if (kind === 'completed' && this.hasFollowUpQuestion(teamId, teamSessionId, member.id)) return false
    let map = this.notifications.get(teamId)
    if (map === undefined) {
      map = new Map()
      this.notifications.set(teamId, map)
    }
    const key = this.notificationKey(teamSessionId, member.id)
    const previous = map.get(key)
    if (previous !== undefined && previous.kind === kind) return false
    map.set(key, {
      id: key,
      kind,
      at,
      teamId,
      sessionId: teamSessionId,
      memberId: member.id,
      memberName: member.name,
      nativeSessionId: null,
    })
    return true
  }

  clearNotification(teamId, teamSessionId, memberId, kinds) {
    const map = this.notifications.get(teamId)
    if (map === undefined) return false
    const key = this.notificationKey(teamSessionId, memberId)
    const previous = map.get(key)
    if (previous === undefined) return false
    if (Array.isArray(kinds) && !kinds.includes(previous.kind)) return false
    if (previous.kind === 'approval' && this.hasFollowUpQuestion(teamId, teamSessionId, memberId)) return false
    map.delete(key)
    if (map.size === 0) this.notifications.delete(teamId)
    return true
  }

  // The leader may finish other turns while a follow-up card awaits a human.
  hasFollowUpQuestion(teamId, sessionId, memberId) {
    return [...this.pendingQuestionRequests.values()].some((item) => (item.followUp || item.continuedCallId) && item.teamId === teamId && item.sessionId === sessionId && item.memberId === memberId)
  }

  clearTeamNotifications(teamId) {
    const map = this.notifications.get(teamId)
    if (map === undefined) return false
    for (const [key, item] of [...map.entries()]) {
      if (item.kind === 'completed') map.delete(key)
    }
    if (map.size === 0) this.notifications.delete(teamId)
    return true
  }

  // Recover continued native questions after a reload, and clear cards answered
  // in another window. Only inspect the projection of a live leader session.
  syncLeaderQuestions(team, session, member, agent) {
    if (!agent || member.id !== team.leaderId || session.participantSessions[member.id] !== agent.id) return
    if (!this.followUps.config[team.id]?.enabled) return
    const questions = this.ctx.get('userQuestions')?.continued?.(agent)
    if (!questions) return
    const active = new Map(questions.map((item) => [item.callId, item]))
    for (const pending of this.pendingQuestionRequests.values()) {
      if (pending.nativeSessionId !== agent.id || !pending.continuedCallId) continue
      if (!active.delete(pending.continuedCallId) && !this.pendingQuestions.get(agent.id)?.has(pending.continuedCallId)) {
        this.settleQuestion(pending.id, { answers: [] })
      }
    }
    for (const { callId, questions } of active.values()) {
      const queued = (msg) => msg.source?.kind === 'user-question-reply' && msg.source.callId === callId
      if (agent.inbox?.nextTurn?.some(queued) || agent.inbox?.nextStep?.some(queued)) continue
      void this.enqueueQuestion(team, session, member, agent.id, { questions, continuedCallId: callId })
    }
  }

  /** Poll pending approval/question interactions for every known member Session. */
  async pollApprovals() {
    if (this.disposed || this.approvalPollRunning) return
    const controller = this.ctx.get('sessionController')
    const gateway = this.ctx.get('typertGateway')
    const agents = this.ctx.get('agents')
    const hasGateway = gateway !== undefined && gateway !== null && typeof gateway.getPendingRemoteEvents === 'function'
    const hasController = controller !== undefined && controller !== null && typeof controller.state === 'function'
    if (!hasGateway && !hasController) return
    this.approvalPollRunning = true
    try {
      let pendingRemote = null
      if (hasGateway) {
        pendingRemote = new Set()
        for (const item of gateway.getPendingRemoteEvents()) {
          if (item?.event === 'approval/request' || item?.event === 'user-questions/request') {
            pendingRemote.add(String(item.agentId))
          }
        }
      }
      let changed = false
      for (const [nativeSessionId, entry] of [...this.nativeIndex.entries()]) {
        try {
          let remotePending = false
          if (pendingRemote !== null) {
            remotePending = pendingRemote.has(nativeSessionId)
          } else if (agents?.get?.(nativeSessionId) !== undefined) {
            // Only query live in-memory agents; calling controller.state() on a
            // cold Session decompresses and replays the entire JSONL log from disk.
            const state = await controller.state({ sessionId: nativeSessionId }, new AbortController().signal)
            remotePending = Array.isArray(state?.pendingInput) && (state.pendingInput.includes('approval') || state.pendingInput.includes('question'))
          }
          const teamPending = this.pendingApprovalForCell(entry.teamId, entry.sessionId, entry.memberId)
          const humanPending = this.pendingApprovalForCell(entry.teamId, entry.sessionId, entry.memberId, true)
          const pending = humanPending || (!teamPending && remotePending)
          const team = this.store.team(entry.teamId)
          if (team === null) continue
          const teamSession = team.sessions[entry.sessionId]
          const member = team.members[entry.memberId]
          if (teamSession === undefined || member === undefined) continue
          if (member.id === team.leaderId) this.syncLeaderQuestions(team, teamSession, member, agents?.get?.(nativeSessionId))
          if (pending) {
            if (this.setNotification(team.id, teamSession.id, member, 'approval')) {
              const item = this.notifications.get(team.id)?.get(this.notificationKey(teamSession.id, member.id))
              if (item !== undefined) item.nativeSessionId = nativeSessionId
              changed = true
            }
          } else if (this.clearNotification(team.id, teamSession.id, member.id, ['approval'])) {
            changed = true
          }
        } catch (error) {
          // A cold or unavailable Session leaves the existing notification alone.
        }
      }
      if (changed) this.notify()
    } finally {
      this.approvalPollRunning = false
    }
  }

  rebuildIndex() {
    this.nativeIndex.clear()
    for (const team of this.store.allTeams()) {
      // Registry first: superseded and forked Sessions still map to their
      // member. Current pointers below overwrite them with the routed cell.
      for (const [nativeSessionId, entry] of Object.entries(team.nativeSessions ?? {})) {
        if (team.sessions[entry.sessionId] === undefined || team.members[entry.memberId] === undefined) continue
        this.nativeIndex.set(nativeSessionId, { teamId: team.id, sessionId: entry.sessionId, memberId: entry.memberId, threadId: entry.threadId ?? null })
      }
      for (const session of Object.values(team.sessions)) {
        for (const [threadId, thread] of Object.entries(session.threads ?? {})) {
          for (const [memberId, nativeSessionId] of Object.entries(thread.participantSessions ?? {})) {
            this.nativeIndex.set(nativeSessionId, { teamId: team.id, sessionId: session.id, memberId, threadId })
          }
        }
        if (session.taskBoardSession !== undefined && session.taskBoardSession !== null) this.indexBoardSession(team, session, session.taskBoardSession)
        // Legacy participant sessions predate explicit thread records.
        for (const [memberId, nativeSessionId] of Object.entries(session.participantSessions ?? {})) {
          if (this.nativeIndex.has(nativeSessionId)) continue
          this.nativeIndex.set(nativeSessionId, { teamId: team.id, sessionId: session.id, memberId, threadId: session.defaultThreadId ?? null })
        }
      }
    }
  }

  /** Unarchive one member native Session before a prompt or after a team-session restore. */
  async unarchive(nativeSessionId, { required = false } = {}) {
    if (typeof nativeSessionId !== 'string' || nativeSessionId.length === 0) return
    const registry = this.ctx.get('workspaceRegistry')
    if (typeof registry?.unarchiveSession !== 'function') {
      if (required) throw new Error('native session registry unavailable')
    } else {
      try {
        if (!Array.isArray(registry.archivedSessionIds) || registry.archivedSessionIds.includes(nativeSessionId)) {
          await registry.unarchiveSession(nativeSessionId)
          this.archivedCache = null
        }
      } catch {
        if (required) throw new Error('could not restore the selected native session')
        this.logger?.warn?.('team session unarchive failed')
      }
    }
    this.markRegistryArchived(nativeSessionId, false)
  }

  async archiveNative(nativeSessionId, by = 'team') {
    if (typeof nativeSessionId !== 'string' || nativeSessionId.length === 0) return
    // The team's own record is written first: the native archive service is
    // optional and best effort, the registry is what later restores consult.
    this.markRegistryArchived(nativeSessionId, true, by)
    const registry = this.ctx.get('workspaceRegistry')
    if (registry === undefined || registry === null || typeof registry.archiveSession !== 'function') return
    try {
      if (Array.isArray(registry.archivedSessionIds) && registry.archivedSessionIds.includes(nativeSessionId)) return
      await registry.archiveSession(nativeSessionId)
      this.archivedCache = null
    } catch (error) {
      this.logger?.warn?.(`team session archive failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  sessionNativeIds(session) {
    const ids = new Set(Object.values(session.participantSessions ?? {}))
    for (const thread of Object.values(session.threads ?? {})) {
      for (const nativeSessionId of Object.values(thread.participantSessions ?? {})) ids.add(nativeSessionId)
    }
    return [...ids].filter((value) => typeof value === 'string' && value.length > 0)
  }

  async archiveTeamSession(team, session) {
    for (const nativeSessionId of this.sessionNativeIds(session)) {
      await this.archiveNative(nativeSessionId)
    }
  }

  async unarchiveTeamSession(team, session) {
    for (const nativeSessionId of this.sessionNativeIds(session)) {
      await this.unarchive(nativeSessionId)
    }
  }

  /**
   * One-time restore of routed member Sessions that older plugin builds
   * archived automatically. Afterwards an archive by the user or by the team
   * (retirement, /new, reset) is respected across restarts.
   */
  async unarchiveAll() {
    if (Number.isFinite(this.store.state.unarchiveMigratedAt)) return
    for (const [nativeSessionId, membership] of [...this.nativeIndex]) {
      const session = this.store.session(membership.teamId, membership.sessionId)
      if (session === null || session.archived === true) continue
      if (this.membershipForNative(nativeSessionId)?.role === 'secondary') continue
      const entry = this.store.nativeEntry(this.store.team(membership.teamId), nativeSessionId)
      if (entry?.archivedAt !== null && entry?.archivedAt !== undefined) continue
      await this.unarchive(nativeSessionId)
    }
    this.store.markUnarchiveMigrated()
    this.notify()
  }

  membershipForNative(nativeSessionId) {
    const value = this.nativeIndex.get(nativeSessionId)
    if (value === undefined) return null
    const team = this.store.team(value.teamId)
    const session = team?.sessions[value.sessionId]
    const member = team?.members[value.memberId]
    if (team === null || team === undefined || session === undefined || member === undefined) return null
    const threadId = typeof value.threadId === 'string' ? value.threadId : null
    return { team, session, member, threadId, role: this.nativeRole(team, session, member.id, threadId, nativeSessionId), ...(value.board === true ? { board: true } : {}) }
  }

  /** Role derived from the routing pointers; anything else the team knows is secondary. */
  nativeRole(team, session, memberId, threadId, nativeSessionId) {
    if (threadId === null && session.participantSessions?.[memberId] === nativeSessionId) return 'primary'
    if (threadId !== null && session.threads?.[threadId]?.participantSessions?.[memberId] === nativeSessionId) return 'thread'
    if (session.participantSessions?.[memberId] === nativeSessionId) return 'primary'
    return 'secondary'
  }

  markRegistryArchived(nativeSessionId, archived, by = 'team') {
    const found = this.store.findNativeEntry(nativeSessionId)
    if (found === null) return
    if (archived ? found.entry.archivedAt !== null : found.entry.archivedAt === null) return
    this.store.setNativeArchived(found.team.id, nativeSessionId, archived, by)
  }

  defaultSelection() {
    try {
      const selection = this.ctx.get('agentDefaultModel')?.currentSelection?.()
      if (selection !== null && selection !== undefined && typeof selection.provider === 'string' && typeof selection.model === 'string') {
        return { provider: selection.provider, model: selection.model, reasoningEffort: selection.reasoningEffort }
      }
    } catch {
      /* optional native service */
    }
    return { provider: this.store.defaults.provider, model: this.store.defaults.model }
  }

  memberRoute(member) {
    const provider = typeof member.provider === 'string' && member.provider.trim() !== '' ? member.provider.trim() : ''
    const model = typeof member.model === 'string' && member.model.trim() !== '' ? member.model.trim() : ''
    return provider === '' || model === '' ? null : { provider, model }
  }

  agentOptions(member) {
    const route = this.memberRoute(member) ?? this.defaultSelection()
    if (route.provider === '' || route.model === '') return null
    const options = { provider: route.provider, model: route.model }
    const effort = typeof member.reasoningEffort === 'string' && member.reasoningEffort.trim() !== ''
      ? member.reasoningEffort.trim()
      : route.reasoningEffort
    if (typeof effort === 'string' && effort !== '') options.reasoningEffort = effort
    return options
  }

  titleSession(nativeSessionId, title) {
    try {
      const sessions = this.ctx.get('sessions')
      const titleService = this.ctx.get('sessionTitle')
      const session = sessions?.get?.(nativeSessionId)
      if (session !== undefined && session !== null && typeof titleService?.rename === 'function') titleService.rename(session, title.slice(0, 120))
    } catch {
      /* optional native title service */
    }
  }

  /** Keep plugin-owned native Session titles in sync with a member rename. */
  renameMemberSessions(team, member) {
    // Pending cards cache the display name; keep them consistent with the
    // rename while their member id remains the source of truth.
    for (const pending of this.pendingApprovals.values()) {
      if (pending.teamId === team.id && pending.memberId === member.id) pending.memberName = member.name
    }
    for (const pending of this.pendingQuestionRequests.values()) {
      if (pending.teamId === team.id && pending.memberId === member.id) pending.memberName = member.name
    }
    for (const item of this.notifications.get(team.id)?.values() ?? []) {
      if (item.memberId === member.id) item.memberName = member.name
    }
    if (this.isCodexMember(member)) return
    for (const session of Object.values(team.sessions)) {
      if (!session.participantIds.includes(member.id)) continue
      const defaultId = session.participantSessions?.[member.id]
      if (typeof defaultId === 'string' && defaultId !== '') {
        this.titleSession(defaultId, `${team.name} / ${session.title} · ${member.name}`)
      }
      for (const thread of Object.values(session.threads ?? {})) {
        const threadId = thread.participantSessions?.[member.id]
        if (typeof threadId !== 'string' || threadId === '') continue
        this.titleSession(threadId, `${team.name} / ${session.title} / ${thread.title ?? 'thread'} · ${member.name}`)
      }
    }
  }

  /** Repair titles left with a member's previous name by earlier versions. */
  reconcileMemberSessionTitles() {
    try {
      for (const team of this.store.allTeams()) {
        for (const member of Object.values(team.members)) this.renameMemberSessions(team, member)
      }
    } catch (error) {
      this.logger?.warn?.(`team session title reconciliation failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  nativeSessionId(team, session, member, threadId = null) {
    if (threadId !== null && threadId !== undefined && threadId !== '') {
      return session.threads?.[threadId]?.participantSessions?.[member.id] ?? null
    }
    const value = session.participantSessions[member.id]
    return typeof value === 'string' && value.length > 0 ? value : null
  }

  async ensureAgent(team, session, member, threadId = null) {
    const agents = this.ctx.get('agents')
    if (agents === undefined || agents === null || typeof agents.create !== 'function') {
      throw new Error('the native agents service is unavailable')
    }
    const key = cellKey(team.id, session.id, member.id, threadId)
    this.assertCellLive(team, session, member)
    const nativeId = this.nativeSessionId(team, session, member, threadId)
    if (nativeId !== null) {
      const live = agents.get?.(nativeId)
      if (live !== undefined && live !== null) {
        this.agents.set(key, live)
        this.nativeIndex.set(nativeId, { teamId: team.id, sessionId: session.id, memberId: member.id, threadId })
        await this.unarchive(nativeId)
        await this.syncWorkingDirectory(team, session, member, live)
        return live
      }
    }
    const options = this.agentOptions(member)
    if (options === null) throw new Error(`member ${member.name} has no model; set a provider and model first`)
    if (nativeId !== null) {
      let handle
      try {
        handle = await agents.resume({ resumeSessionId: nativeId, agentOptions: options, setup: this.agentSetup(team, session, member, threadId === null) })
      } catch (error) {
        throw new Error(`session for ${member.name} could not be resumed: ${error instanceof Error ? error.message : String(error)}`)
      }
      if (handle === undefined || handle === null || handle.agent === undefined) throw new Error('the native agent factory returned no agent')
      await this.dropIfRetired(team, session, member, handle, null)
      this.handles.set(key, handle)
      this.agents.set(key, handle.agent)
      this.nativeIndex.set(nativeId, { teamId: team.id, sessionId: session.id, memberId: member.id, threadId })
      await this.unarchive(nativeId)
      this.syncModel(member, handle.agent)
      await this.syncWorkingDirectory(team, session, member, handle.agent)
      return handle.agent
    }
    const workspacePath = this.store.workspacePath(team, session)
    if (!existsSync(workspacePath)) throw new Error(`team workspace does not exist: ${workspacePath}`)
    const newId = `session-team-${randomUUID()}`
    let handle
    try {
      handle = await agents.create({
        sessionId: newId,
        meta: {
          cwd: workspacePath,
          ...(this.isSecurityReviewer(member) ? { agentPreset: REVIEW_PRESET } : {}),
        },
        agentOptions: options,
        setup: this.agentSetup(team, session, member, threadId === null),
      })
    } catch (error) {
      throw new Error(`member session creation failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (handle === undefined || handle === null || handle.agent === undefined) throw new Error('the native agent factory returned no agent')
    // The member may have been removed while the Session was being created;
    // the new Session must not be attached to a retired cell.
    await this.dropIfRetired(team, session, member, handle, newId)
    member.provider = options.provider
    member.model = options.model
    const origin = this.takePendingOrigin(key)
    if (threadId === null || threadId === undefined || threadId === '') {
      this.store.setParticipantNativeSession(team.id, session.id, member.id, newId, origin)
    } else {
      this.store.setThreadParticipantNativeSession(team.id, session.id, threadId, member.id, newId, origin)
    }
    this.handles.set(key, handle)
    this.agents.set(key, handle.agent)
    this.nativeIndex.set(newId, { teamId: team.id, sessionId: session.id, memberId: member.id, threadId })
    const threadName = threadId !== null && threadId !== undefined ? session.threads?.[threadId]?.title : null
    this.titleSession(newId, `${team.name} / ${session.title}${threadName ? ` / ${threadName}` : ''} · ${member.name}`)
    await this.unarchive(newId)
    await this.syncWorkingDirectory(team, session, member, handle.agent)
    this.notify()
    return handle.agent
  }

  syncModel(member, agent) {
    const options = this.agentOptions(member)
    if (options === null || agent === undefined || agent === null || typeof agent.model?.select !== 'function') return
    try {
      agent.model.select(options)
    } catch (error) {
      this.logger?.warn?.(`team model select failed for ${member.name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Update the model route on every existing native Session of a member.
   * Live agents are selected in place; dormant Sessions are briefly resumed so
   * `agent.model.select` reaches their persisted DSH configuration before the
   * next prompt, then released again.
   */
  async syncMemberModelSessions(team, member) {
    if (this.isCodexMember(member)) return []
    const agents = this.ctx.get('agents')
    if (agents === undefined || agents === null) return []
    const nativeIds = new Set()
    for (const [nativeSessionId, entry] of Object.entries(team.nativeSessions ?? {})) {
      if (entry?.memberId !== member.id) continue
      if (entry.archivedAt === null || entry.archivedAt === undefined) nativeIds.add(nativeSessionId)
    }
    for (const session of Object.values(team.sessions ?? {})) {
      for (const [memberId, nativeSessionId] of Object.entries(session?.participantSessions ?? {})) {
        if (memberId === member.id && typeof nativeSessionId === 'string') nativeIds.add(nativeSessionId)
      }
      for (const thread of Object.values(session?.threads ?? {})) {
        for (const [memberId, nativeSessionId] of Object.entries(thread?.participantSessions ?? {})) {
          if (memberId === member.id && typeof nativeSessionId === 'string') nativeIds.add(nativeSessionId)
        }
      }
    }
    const synced = []
    for (const nativeSessionId of nativeIds) {
      const entry = team.nativeSessions?.[nativeSessionId]
      if (entry?.archivedAt !== undefined && entry.archivedAt !== null) continue
      const teamSession = entry === undefined ? null : team.sessions?.[entry.sessionId] ?? null
      try {
        const live = typeof agents.get === 'function' ? agents.get(nativeSessionId) : null
        if (live !== null && live !== undefined) {
          this.syncModel(member, live)
          synced.push(nativeSessionId)
          continue
        }
        if (teamSession === null || typeof agents.resume !== 'function') continue
        const handle = await agents.resume({
          resumeSessionId: nativeSessionId,
          agentOptions: this.agentOptions(member) ?? undefined,
          setup: this.agentSetup(team, teamSession, member, teamSession.participantSessions[member.id] === nativeSessionId),
        })
        if (handle?.agent === undefined || handle?.agent === null) continue
        this.syncModel(member, handle.agent)
        synced.push(nativeSessionId)
        try { await handle.dispose?.() } catch { /* already gone */ }
      } catch (error) {
        this.logger?.warn?.(`team model sync failed for ${member.name} (${nativeSessionId}): ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return synced
  }

  /** Live native agent of one (team session, member) cell, or null. */
  liveAgent(team, session, member) {
    const nativeId = this.nativeSessionId(team, session, member)
    if (nativeId === null) return null
    return this.ctx.get('agents')?.get?.(nativeId) ?? null
  }

  /**
   * Point a live member agent at its team session workspace. The durable
   * Session header keeps the creation directory, so repinning a team session
   * (or removing the pinned workspace) must move the effective working
   * directory explicitly. Skips the native call when the target is unchanged.
   */
  async syncWorkingDirectory(team, session, member, agent) {
    if (agent === undefined || agent === null) return
    const service = this.ctx.get('workingDirectory')
    if (service === undefined || service === null || typeof service.get !== 'function' || typeof service.set !== 'function') return
    const target = this.store.workspacePath(team, session)
    let current
    try {
      current = service.get(agent.session)
    } catch {
      current = undefined
    }
    // Resolve both sides: the native service reports canonical paths while the
    // team workspace stores a plain absolute path (symlinks may differ).
    if (typeof current === 'string' && resolve(current) === resolve(target)) return
    try {
      await service.set(agent, target)
    } catch (error) {
      this.logger?.warn?.(`team working directory sync failed for ${member.name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Move every live participant agent of one team session to its workspace. */
  async syncSessionWorkspace(team, session) {
    const agents = this.ctx.get('agents')
    for (const memberId of session.participantIds) {
      const member = team.members[memberId]
      if (member === undefined) continue
      const nativeIds = new Set(Object.values(session.participantSessions ?? {}))
      for (const thread of Object.values(session.threads ?? {})) {
        for (const nativeId of Object.values(thread.participantSessions ?? {})) nativeIds.add(nativeId)
      }
      if (member !== undefined) {
        const memberNativeIds = [...nativeIds].filter((nativeId) => this.nativeIndex.get(nativeId)?.memberId === member.id)
        for (const nativeId of memberNativeIds) {
          const agent = agents?.get?.(nativeId)
          if (agent !== undefined && agent !== null) await this.syncWorkingDirectory(team, session, member, agent)
        }
      }
      await this.syncWorkingDirectory(team, session, member, this.liveAgent(team, session, member))
    }
  }

  /** Re-align live participant agents after a team-level workspace edit. */
  async syncTeamWorkspaces(team) {
    for (const session of Object.values(team.sessions)) await this.syncSessionWorkspace(team, session)
  }

  /** Read AGENTS.md files for one or more workspaces, cached by file mtime and size. */
  instructionParts(workspacePaths = []) {
    const paths = [...new Set((workspacePaths ?? []).filter((path) => typeof path === 'string' && path !== ''))]
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    const en = this.guideLanguage === 'en'
    const files = [
      { path: join(home, 'AGENTS.md'), label: en ? 'Global instructions' : '全局说明' },
      ...paths.map((path) => ({ path: join(path, 'AGENTS.md'), label: en ? 'Workspace instructions' : '工作区说明' })),
    ]
    const parts = []
    for (const file of files) {
      let stat
      try {
        stat = statSync(file.path)
      } catch {
        continue
      }
      if (!stat.isFile() || stat.size === 0) continue
      const cached = this.instructionCache.get(file.path)
      let text
      if (cached !== undefined && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        text = cached.text
      } else {
        try {
          text = readFileSync(file.path, 'utf8').trim()
        } catch {
          continue
        }
        this.instructionCache.set(file.path, { mtimeMs: stat.mtimeMs, size: stat.size, text })
      }
      if (text.length > 0) parts.push(`## ${file.label} (${file.path})\n\n${text}`)
    }
    const guide = teamGuideText(this.guideLanguage)
    if (guide.length > 0) parts.push(`## ${en ? 'Team instructions (dsh-team defaults)' : '内置团队说明'}\n\n${guide}`)
    return parts.join('\n\n')
  }

  agentInstructions(workspacePath) {
    return this.instructionParts([workspacePath])
  }

  /** Every workspace a security reviewer may have to approve for. */
  securityWorkspacePaths(team) {
    const paths = new Set()
    for (const workspaceId of Array.isArray(team?.workspaceOrder) ? team.workspaceOrder : []) {
      const path = team.workspaces?.[workspaceId]?.path
      if (typeof path === 'string' && path !== '') paths.add(path)
    }
    for (const session of Object.values(team?.sessions ?? {})) {
      if (typeof session?.workspacePath === 'string' && session.workspacePath !== '') paths.add(session.workspacePath)
      const path = team.workspaces?.[session?.workspaceId]?.path
      if (typeof path === 'string' && path !== '') paths.add(path)
    }
    if (paths.size === 0 && typeof team?.cwd === 'string' && team.cwd !== '') paths.add(team.cwd)
    return [...paths]
  }

  // The reviewer's system context carries only the global AGENTS.md plus the
  // requesting session's workspace AGENTS.md; dumping every team workspace here
  // (a large repository's instructions alone can be tens of KB) made each review look like a huge history.
  securityWorkspaceInstructions(team, session = null) {
    const workspacePath = session === null ? null : this.store.workspacePath(team, session)
    const paths = workspacePath === null || workspacePath === ''
      ? this.securityWorkspacePaths(team)
      : [workspacePath]
    return this.instructionParts(paths)
  }

  /**
   * Every member native session gets the current global + workspace AGENTS.md.
   * This must be runtime context, not a system-prompt section: AGENTS.md changes
   * during a long-running session, and changing the system prompt invalidates
   * Anthropic thinking-block signatures from earlier steps (HTTP 400). Context
   * snapshots append without rewriting the system prompt, so edits still take
   * effect on the next step.
   */
  /**
   * Mount the profile's default Agent preset into a member agent scope.
   * `agents.create` is a low-level factory: unlike the session controller it
   * does not compose a preset, so a team member would otherwise get only the
   * globally registered tools (including `team`) and no fs/shell tools.
   */
  async ensureTeamPreset(presets, preset) {
    if (this.presetPromises.has(preset.id)) return this.presetPromises.get(preset.id)
    const pending = (async () => {
      const listed = await presets.list?.()
      const existing = listed?.find((entry) => entry?.id === preset.id)
      if (existing) return existing.broken ? null : preset.id
      if (typeof presets.register !== 'function') return null
      const definition = await buildTeamPreset(presets, preset)
      if (!definition) return null
      const dispose = await presets.register(definition)
      if (typeof dispose === 'function') this.presetDisposers.push(dispose)
      return (await presets.resolve(preset.id))?.broken ? null : preset.id
    })().catch((error) => {
      this.logger?.warn?.(`team preset registration failed: ${error instanceof Error ? error.message : String(error)}`)
      return null
    })
    this.presetPromises.set(preset.id, pending)
    return pending
  }

  async mountDefaultPreset(agentCtx, preset = TEAM_MEMBER_PRESET) {
    const presets = this.ctx.get('agentPresets')
    if (presets === undefined || presets === null || typeof presets.resolve !== 'function' || typeof presets.mount !== 'function') return null
    try {
      if (typeof presets.composedPreset === 'function' && presets.composedPreset(agentCtx) !== undefined) return null
      const teamPreset = await this.ensureTeamPreset(presets, preset)
      if (teamPreset !== null) {
        await presets.mount(agentCtx, teamPreset)
        return teamPreset
      }
      // The Host can resolve dynamic plugin conditions when an inventory cannot.
      const resolved = await presets.resolve(undefined)
      if (resolved === null || resolved === undefined || typeof resolved.id !== 'string' || resolved.id.length === 0) return null
      await presets.mount(agentCtx, resolved.id)
      return resolved.id
    } catch (error) {
      this.logger?.warn?.(`team agent preset mount failed: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  /** A resume may run setup again on the same scope; keep one registration. */
  registerPromptEntry(systemPrompt, kind, entry) {
    try {
      systemPrompt[kind](entry)
    } catch (error) {
      if (/already registered in this scope/u.test(String(error instanceof Error ? error.message : error))) return
      throw error
    }
  }

  securityReviewerInstructions(team, session, member) {
    return [this.securityWorkspaceInstructions(team, session), member?.prompt].filter(Boolean).join('\n\n')
  }

  securityAgentSetup(team, session, member) {
    return async (agentCtx, agent) => {
      agentCtx.tools.restrict({ allow: [] })
      const preset = await this.reviews.ensurePreset()
      if (!preset) throw new Error('Approval preset unavailable')
      const presets = preset.presets
      if (typeof presets.composedPreset !== 'function' || presets.composedPreset(agentCtx)?.id !== REVIEW_PRESET) {
        const mounted = await presets.mount(agentCtx, REVIEW_PRESET)
        if (mounted?.id !== REVIEW_PRESET) throw new Error('Approval preset unavailable')
      }
      if (agent && agentCtx.tools.getAll(agent).length !== 0) throw new Error('Approval tools must be disabled')
      let systemPrompt
      try {
        systemPrompt = agentCtx?.systemPrompt ?? agentCtx?.get?.('systemPrompt')
      } catch {
        systemPrompt = undefined
      }
      if (systemPrompt !== undefined && systemPrompt !== null && typeof systemPrompt.section === 'function') {
        systemPrompt.suppressRuntimeContext?.()
        this.registerPromptEntry(systemPrompt, 'section', {
          name: 'dsh-team:review',
          order: 0,
          complete: true,
          interpolate: false,
          text: POLICY,
        })
        this.registerPromptEntry(systemPrompt, 'context', {
          name: 'dsh-team:identity',
          order: 449,
          required: true,
          text: () => this.memberIdentityText(team, member),
        })
        this.registerPromptEntry(systemPrompt, 'context', {
          name: 'dsh-team:instructions',
          order: 450,
          required: true,
          text: () => {
            const active = agent?.id ? this.reviews.instructionsFor(agent.id) : null
            return active ?? this.securityReviewerInstructions(team, session, member)
          },
        })
      }
    }
  }

  agentSetup(team, session, member = null, primary = true) {
    if (this.isSecurityReviewer(member)) return this.securityAgentSetup(team, session, member)
    return async (agentCtx) => {
      const coordinator = primary && member?.id === team.leaderId && this.followUps.config[team.id]?.enabled
      await this.mountDefaultPreset(agentCtx, coordinator ? TEAM_LEADER_PRESET : TEAM_MEMBER_PRESET)
      let systemPrompt
      try {
        systemPrompt = agentCtx?.systemPrompt ?? agentCtx?.get?.('systemPrompt')
      } catch {
        systemPrompt = undefined
      }
      if (systemPrompt !== undefined && systemPrompt !== null && typeof systemPrompt.section === 'function') {
        this.registerPromptEntry(systemPrompt, 'context', {
          name: 'dsh-team:identity',
          order: 449,
          required: true,
          text: () => this.memberIdentityText(team, member),
        })
        const securityReviewer = this.isSecurityReviewer(member)
        if (!securityReviewer && this.followUps.config[team.id]?.enabled) {
          this.registerPromptEntry(systemPrompt, 'context', {
            name: 'dsh-team:coordination',
            order: 451,
            text: () => member?.id === team.leaderId
              ? '团队巡检须读取 team mergeRequests 和 tasks 的实时列表，包括未关联任务的 MR，手工清单不能替代。检查 followUps 避免重复派工。成员关键结论、代码变动和部署进度须用 summarizeTask 更新累计批注。已有授权的工作直接推进。普通等待、验证和监控问题先协调处理。确需用户决定时优先用 followUp 的 askUser 建立独立待答卡。原生问询使用默认有时限等待；pending 仅表示待答，禁止视作授权、重复提问或停止其他任务。多项答复应逐项异步转达，team ask 默认不等待，转达时注明任务编号，检查是否已收到和实际执行状态。'
              : '已有授权范围内的验证、文档和监控按全局规则直接办理，申请工具权限时说明目标、输出范围和是否改动已有数据。遇到失败、决策不明、提交 MR 或有关键进展，及时向负责人回报并注明对应任务、证据和下一步。不要把等待用户批准当作已批准。',
          })
        }
        this.registerPromptEntry(systemPrompt, 'context', {
          name: 'dsh-team:instructions',
          order: 450,
          required: true,
          text: () => this.agentInstructions(this.store.workspacePath(team, session)),
        })
      }
    }
  }

  /** Authoritative team identity and live model route for a member session. */
  memberIdentityText(team, member) {
    const route = typeof member?.provider === 'string' && member.provider !== '' && typeof member?.model === 'string' && member.model !== ''
      ? `${member.provider}/${member.model}`
      : 'not configured'
    const effort = typeof member?.reasoningEffort === 'string' && member.reasoningEffort !== '' ? ` (reasoning effort ${member.reasoningEffort})` : ''
    const role = typeof member?.role === 'string' && member.role !== '' ? ` Your team role: ${member.role}.` : ''
    return `[You are team member "${member?.name ?? '?'}" in team "${team.name}".${role} Your current model route is ${route}${effort}. The team roles listed in AGENTS.md describe responsibilities, not the live route; this route is authoritative. The authoritative team roster and member running status are the team tool's members action and this session's participants. Native Agent Teams tools such as list_agents and send_message address a different agent namespace; a same-named native teammate is not this team member. Never use native teammate status or replies to decide whether a team member is running, and never deliver dsh-team instructions with native send_message; use the team tool. If your runtime context says "You are the Team Lead named lead", that comes from the profile's standalone native Agent Teams plugin, not from this team session.]`
  }

  /**
   * The full preamble is injected once per Session, so a member added in the GUI
   * afterwards would never be mentioned to the model. Compare the roster each turn
   * and re-state it only when it changed.
   */
  rosterDelta(team, session, seeded) {
    const signature = `${team.leaderId ?? ''}|${session.coordinatorId ?? ''}|${session.participantIds.map((id) => team.members[id]?.name ?? '?').join(',')}`
    const known = this.rosterSignatures.get(session.id)
    if (known !== signature) {
      this.rosterSignatures.set(session.id, signature)
      this.saveContextSeeds()
    }
    if (!seeded || known === signature) return ''
    const participants = session.participantIds.map((id) => team.members[id]).filter(Boolean)
    const roster = participants.map((entry) => `${entry.name}${entry.role ? ` [${entry.role}]` : ''}${entry.id === session.coordinatorId ? ' (coordinator)' : ''}`).join(', ')
    return `[Team roster changed] [Participants: ${roster || '(none)'}] [Team leader: ${team.members[team.leaderId]?.name ?? '(none)'}] [Session coordinator: ${team.members[session.coordinatorId]?.name ?? '(none)'}]\n`
  }

  /** True when the latest human message was delivered to multiple participants. */
  latestUserMessageWasBroadcast(session) {
    const latest = [...(Array.isArray(session?.messages) ? session.messages : [])].reverse().find((message) => message?.role === 'user' && (message.name === undefined || message.name === null || message.name === '' || message.name === 'user'))
    return latest !== undefined && latest.memberId === null
  }

  buildPreamble(team, session, member, query = '') {
    const participants = session.participantIds.map((id) => team.members[id]).filter(Boolean)
    const roster = participants.map((entry) => `${entry.name}${entry.role ? ` [${entry.role}]` : ''}${entry.id === session.coordinatorId ? ' (coordinator)' : ''}`).join(', ')
    const { memory, skills } = memberPromptContext(this.dataDir, team.id, member, query, session.id)
    const parts = [
      `[Team: ${team.name}]`,
      `[Team session: ${session.title}]`,
      `[You are member "${member.name}"]`,
      `[Team leader: ${team.members[team.leaderId]?.name ?? '(none)'}]`,
      `[Session coordinator: ${team.members[session.coordinatorId]?.name ?? '(none)'}]`,
      `[Participants: ${roster || '(none)'}]`,
    ]
    parts.push(
      `[This team session has multiple members. The participants listed above are independent native sessions, not subagents of your session. Do not use list_agents, spawn_teammate, Mission Control, or your own teammate roster to decide whether a participant exists, and never spawn a teammate with a participant's name. Use the "team" tool action "ask" (member, message) to delegate to a participant and wait for the reply. The team tool actions "remember" and "recall" save and search durable notes or reusable skills.]`,
    )
    if (this.latestUserMessageWasBroadcast(session)) {
      parts.push('[The latest user message was delivered directly to every participant. Do not forward, quote, restate, or resend it to other participants with the team "ask" action; each member already received it. Reply in your own turn.]')
    }
    if (session.coordinatorId === member.id) parts.push('[You coordinate this team session.]')
    if (this.taskBoardOwner(team, session)?.id !== member.id) parts.push('[Task board: you may create a task-board item only when the latest user message explicitly mentions you together with a team-task request (for example "@you /task ..."); follow-ups update existing tasks, and cluster jobs, local tests or execution steps are never team task-board items.]')
    if (this.taskBoardOwner(team, session)?.id === member.id) parts.push('[Task board: do not create tasks automatically. Create a task-board item only when the latest user message explicitly asks to create or record a team task. When recording a member\'s current work, reuse the matching open task or create it as `doing`, never as a new `todo`. Follow-ups update existing tasks; cluster jobs, local tests, shell commands and execution steps are not team task-board items. Attribute work to a member only from that member\'s own session messages, task history, or an explicit user statement; the shared workspace and `.agents/tmp` directories are not ownership evidence and must never decide the assignee. Never bypass a refused team-tool action through HTTP or curl; stop and report the refusal.]')
    if (typeof member.responsibilities === 'string' && member.responsibilities.trim() !== '') parts.push(`[Your responsibilities]\n${clip(member.responsibilities.trim(), 600)}`)
    if (member.prompt.trim().length > 0) parts.push(`[Member instructions]\n${member.prompt.trim()}`)
    if (memory.trim().length > 0) parts.push(`[Relevant long-term memory for this task]\n${memory.trim()}`)
    if (skills.trim().length > 0) parts.push(`[Relevant saved experience]\n${skills.trim()}`)
    parts.push('[Memory context above is selected for relevance and recency, not the complete history. Use the team tool action "recall" with a query to fetch more notes when needed.]')
    return `${parts.join('\n\n')}\n\n`
  }

  /** Codex subscription members run through the native Codex CLI, not a DSH Agent. */
  isCodexMember(member) {
    return String(member?.provider ?? '').trim().toLowerCase() === 'codex'
  }

  codexCell(team, session, member, threadId = null) {
    return cellKey(team.id, session.id, member.id, threadId)
  }

  codexMemberState(team, session, member, threadId = null) {
    const key = this.codexCell(team, session, member, threadId)
    const remembered = this.codexThreads.get(key) ?? null
    return this.codexState.get(key) ?? {
      running: false,
      status: 'new',
      lastText: '',
      lastAt: 0,
      activity: [],
      threadId: remembered?.threadId ?? null,
      threadCwd: remembered?.threadCwd ?? null,
    }
  }

  loadCodexThreads() {
    try {
      const parsed = JSON.parse(readFileSync(this.codexThreadFile, 'utf8'))
      for (const [key, value] of Object.entries(parsed?.threads ?? {})) {
        if (typeof key !== 'string' || key === '' || typeof value?.threadId !== 'string' || value.threadId === '') continue
        this.codexThreads.set(key, { threadId: value.threadId, threadCwd: typeof value.threadCwd === 'string' ? value.threadCwd : '', instructionHash: value.instructionHash, at: Number(value.at) || 0 })
      }
    } catch {
      /* no previous Codex thread map */
    }
  }

  rememberCodexThread(key, threadId, threadCwd, instructionHash) {
    if (typeof key !== 'string' || key === '' || typeof threadId !== 'string' || threadId === '') return
    const previous = this.codexThreads.get(key)
    if (previous?.threadId === threadId && previous.threadCwd === threadCwd && (!instructionHash || previous.instructionHash === instructionHash)) return
    this.codexThreads.set(key, { threadId, threadCwd, instructionHash, at: Date.now() })
    try {
      mkdirSync(this.dataDir, { recursive: true })
      const temp = `${this.codexThreadFile}.tmp-${process.pid}`
      writeFileSync(temp, `${JSON.stringify({ version: 1, threads: Object.fromEntries(this.codexThreads) })}\n`, 'utf8')
      renameSync(temp, this.codexThreadFile)
    } catch (error) {
      this.logger?.warn?.(`codex thread map write failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  forgetCodexThread(key) {
    if (!this.codexThreads.delete(key)) return
    try {
      const temp = `${this.codexThreadFile}.tmp-${process.pid}`
      writeFileSync(temp, `${JSON.stringify({ version: 1, threads: Object.fromEntries(this.codexThreads) })}\n`, 'utf8')
      renameSync(temp, this.codexThreadFile)
    } catch { /* best effort */ }
  }

  // The reviewer's progress is a projection of its own audit rows, never a
  // native transcript. Old free-form fields are not safe to show or reclassify.
  reviewRecord(team, session, member, record) {
    return this.isSecurityReviewer(member) && record?.teamId === team.id
      && record.sessionId === session.id && record.reviewerMemberId === member.id
  }

  async openReviewSession(team, session, member, approvalId, reviewSessionId, signal) {
    const unavailable = () => new Error('Review not available for this member and session')
    const legacy = isReviewSession(reviewSessionId)
    const memberOwned = !legacy && this.isMemberNativeSession(team, member.id, reviewSessionId)
    if (!approvalId || typeof approvalId !== 'string' || (!legacy && !memberOwned)) throw unavailable()
    const record = this.approvalAuditTail().find((entry) =>
      this.reviewRecord(team, session, member, entry) && entry.approvalId === approvalId && entry.reviewSessionId === reviewSessionId)
    if (!record?.reviewInputId || !await this.reviews.hasRecord(reviewSessionId, signal, { allowMemberSession: memberOwned })) throw unavailable()
    if (signal.aborted || this.store.team(team.id) !== team || team.sessions[session.id] !== session
      || team.members[member.id] !== member || !this.reviewRecord(team, session, member, record)) throw unavailable()
    if (memberOwned && this.isArchived(reviewSessionId)) await this.unarchive(reviewSessionId)
    return { ok: true, reviewSessionId }
  }

  securityTranscript(team, session, member, limit = 200) {
    const tail = this.approvalAuditTail()
    const items = []
    const maximum = Math.max(1, Math.min(200, limit))
    for (let index = tail.length - 1; index >= 0 && items.length < maximum; index -= 1) {
      const record = tail[index]
      if (!this.reviewRecord(team, session, member, record)) continue
      if (!['auto_allow', 'auto_reject', 'escalated', 'cancelled'].includes(record.decision)) continue
      const at = Date.parse(record.at)
      if (!Number.isFinite(at)) continue
      const tool = ['bash', 'read', 'edit', 'write', 'apply_patch'].includes(record.toolName) ? record.toolName : 'tool'
      const fields = [new Date(at).toISOString(), tool, record.decision]
      if (record.decision === 'escalated') fields.push(REVIEW_CODES.has(record.reviewCode) ? record.reviewCode : 'unclassified')
      const validReviewSession = isReviewSession(record.reviewSessionId)
        || this.isMemberNativeSession(team, member.id, record.reviewSessionId)
      const reviewSessionId = record.approvalId && record.reviewInputId && validReviewSession
        ? record.reviewSessionId : null
      items.push({
        id: `audit-${at}-${index}`, kind: 'status', text: fields.join(' · '), at,
        ...(reviewSessionId ? { reviewSessionId, approvalId: record.approvalId } : {}),
      })
    }
    return items.reverse()
  }

  codexTranscript(team, session, member, limit = 200, threadId = null) {
    const state = this.codexMemberState(team, session, member, threadId)
    return (Array.isArray(state.activity) ? state.activity : [])
      .filter((item) => item.kind === 'assistant' || item.kind === 'thinking' || item.kind === 'tool' || item.kind === 'tool-result' || item.kind === 'error')
      .slice(-Math.max(1, Math.min(200, limit)))
  }

  codexInstructions(cwd) {
    return codexInstructions(this.instructionParts([]), cwd, this.guideLanguage)
  }

  codexPreamble(team, session, member, query = '') {
    const participants = session.participantIds.map((id) => team.members[id]).filter(Boolean)
    const roster = participants.map((entry) => `${entry.name}${entry.role ? ` [${entry.role}]` : ''}${entry.id === session.coordinatorId ? ' (coordinator)' : ''}`).join(', ')
    const { memory, skills } = memberPromptContext(this.dataDir, team.id, member, query, session.id)
    const parts = [
      `[Team: ${team.name}]`,
      `[Team session: ${session.title}]`,
      `[You are member "${member.name}"]`,
      `[Team leader: ${team.members[team.leaderId]?.name ?? '(none)'}]`,
      `[Session coordinator: ${team.members[session.coordinatorId]?.name ?? '(none)'}]`,
      `[Participants: ${roster || '(none)'}]`,
      '[Participants are independent native sessions in this team session, not subagents of your session. Do not spawn or look for same-named teammates in your own agent roster.]',
      '[You are a Codex subscription teammate running through the Codex CLI in the team workspace. Work directly with the shell and files. You do not have DSH team tools; to message a teammate, mention @name in your reply and that message is delivered to them. Return the final answer for the team conversation as Markdown.]',
    ]
    if (this.latestUserMessageWasBroadcast(session)) {
      parts.push('[The latest user message was delivered directly to every participant. Do not forward, quote, or restate it to other participants; each member already received it. Reply in your own turn.]')
    }
    if (session.coordinatorId === member.id) parts.push('[You coordinate this team session.]')
    if (typeof member.responsibilities === 'string' && member.responsibilities.trim() !== '') parts.push(`[Your responsibilities]\n${clip(member.responsibilities.trim(), 600)}`)
    if (member.prompt.trim().length > 0) parts.push(`[Member instructions]\n${member.prompt.trim()}`)
    if (memory.trim().length > 0) parts.push(`[Relevant long-term memory for this task]\n${memory.trim()}`)
    if (skills.trim().length > 0) parts.push(`[Relevant saved experience]\n${skills.trim()}`)
    return `${parts.join('\n\n')}\n\n`
  }

  setCellLastUserText(team, session, member, threadId, text, { append = false } = {}) {
    const key = cellKey(team.id, session.id, member.id, threadId)
    const next = append
      ? clip(`${this.cellLastUserText.get(key) ?? member.lastUserText ?? ''}\n${text}`, 2000)
      : clip(text, 2000)
    this.cellLastUserText.set(key, next)
    member.lastUserText = next
  }

  cellUserText(team, session, member, threadId) {
    const key = cellKey(team.id, session.id, member.id, threadId)
    return this.cellLastUserText.get(key) ?? member.lastUserText ?? ''
  }

  /**
   * Codex Lead has no DSH `team` tool, so replies only reach teammates via
   * explicit `@name` mentions. Attach a concise per-message reminder whenever
   * another member messages Codex Lead — covering both new and resumed turns —
   * without auto-forwarding pure reports.
   */
  codexLeaderReplyHint(team, target, sender) {
    if (!this.isCodexMember(target) || target.id !== team.leaderId) return ''
    const senderName = typeof sender?.name === 'string' && sender.name.trim() !== '' ? sender.name.trim() : null
    if (senderName === null || sender?.id === target.id) return ''
    return `[来信提示：本条来自成员 ${senderName}。仅在需要把决定或指令发回 ${senderName} 时在回复中明确写 @${senderName}；若实际收件人另有其人，只提及真正收件人的 @成员名；纯汇报不要 @成员。]\n\n`
  }

  buildCodexPromptBody(team, session, member, text, { seeded = false, globalHint = '', threadContext = '', senderMember = null } = {}) {
    const replyHint = this.codexLeaderReplyHint(team, member, senderMember)
    return seeded
      ? `${globalHint}${this.rosterDelta(team, session, true)}${replyHint}${text}`
      : `${globalHint}${this.codexPreamble(team, session, member, text)}${this.rosterDelta(team, session, false)}${threadContext}${replyHint}${text}`
  }

  /**
   * Codex turns run through `codex app-server` so a running turn has a real
   * `turn/steer` handle. Older CLIs without the app-server subcommand fall back
   * to the one-shot `codex exec` transport.
   */
  async codexSpawn(team, session, member, text, meta = {}) {
    const threadId = typeof meta?.threadId === 'string' && meta.threadId.length > 0 ? meta.threadId : null
    const key = this.codexCell(team, session, member, threadId)
    const starting = this.codexStartPromises.get(key)
    if (starting !== undefined) {
      // Two visible sends can arrive while the first app-server is still
      // initializing. Wait for that start, then steer the resulting turn; if it
      // already finished, start the next turn instead of failing the message.
      try { await starting } catch { /* the original caller sees its own error */ }
      while (this.codexStartPromises.get(key) !== undefined) {
        try { await this.codexStartPromises.get(key) } catch { /* the original caller sees its own error */ }
      }
      const current = this.codexMemberState(team, session, member, threadId)
      if (current.running) {
        if (meta?.steer === true) return this.codexSteer(team, session, member, text, { ...meta, threadId })
        throw new Error(`member ${member.name} is already running`)
      }
      return this.codexSpawn(team, session, member, text, meta)
    }
    const previous = this.codexMemberState(team, session, member, threadId)
    if (previous.running) {
      if (meta?.steer === true) return this.codexSteer(team, session, member, text, { ...meta, threadId })
      throw new Error(`member ${member.name} is already running`)
    }
    const start = (async () => {
      try {
        return await this.codexSpawnAppServer(team, session, member, text, { ...meta, threadId })
      } catch (error) {
        if (error?.code !== 'codex-app-server-unavailable') throw error
        this.logger?.warn?.(`codex app-server unavailable, falling back to exec: ${error.message}`)
        return this.codexSpawnExec(team, session, member, text, { ...meta, threadId })
      }
    })()
    this.codexStartPromises.set(key, start)
    try {
      return await start
    } finally {
      if (this.codexStartPromises.get(key) === start) this.codexStartPromises.delete(key)
    }
  }

  async codexSpawnAppServer(team, session, member, text, meta) {
    const threadId = meta.threadId
    const key = this.codexCell(team, session, member, threadId)
    const previous = this.codexMemberState(team, session, member, threadId)
    const cwd = this.store.workspacePath(team, session)
    const server = new CodexAppServer({
      bin: process.env.CODEX_BIN || 'codex',
      cwd,
      env: process.env,
      logger: this.logger,
    }).start()
    const unavailable = (error) => {
      const wrapped = new Error(error instanceof Error ? error.message : String(error))
      wrapped.code = 'codex-app-server-unavailable'
      return wrapped
    }
    try {
      await server.request('initialize', { clientInfo: { name: 'dsh-team', version: manifest.version } }, 4000)
      server.notify('initialized')
    } catch (error) {
      server.close()
      throw unavailable(error)
    }
    const rules = this.codexInstructions(cwd)
    let options
    try {
      const config = await server.request('config/read', { cwd }, 4000).catch(() => null)
      options = rules.options(config?.config ?? await localCodexOptions())
    } catch (error) {
      server.close()
      throw error
    }
    let resumedThreadId = null
    const resumable = typeof previous.threadId === 'string' && previous.threadId !== '' && previous.threadCwd === cwd
    if (resumable) {
      try {
        const resumed = await server.request('thread/resume', {
          ...options,
          threadId: previous.threadId,
          cwd,
          approvalPolicy: 'never',
          sandbox: 'danger-full-access',
        }, 20_000)
        resumedThreadId = resumed?.thread?.id ?? previous.threadId
      } catch {
        /* A stale rollout should not block a fresh Codex thread. */
      }
    }
    if (resumedThreadId === null) {
      try {
        const started = await server.request('thread/start', {
          ...options,
          cwd,
          approvalPolicy: 'never',
          sandbox: 'danger-full-access',
        }, 20_000)
        resumedThreadId = started?.thread?.id ?? null
      } catch (error) {
        server.close()
        throw unavailable(error)
      }
    }
    if (typeof resumedThreadId !== 'string' || resumedThreadId === '') {
      server.close()
      throw unavailable(new Error('codex app-server did not return a thread id'))
    }
    this.rememberCodexThread(key, resumedThreadId, cwd)
    const seedKey = `codex:${resumedThreadId}`
    const seeded = this.contextSeeded(seedKey)
    const threadContext = typeof meta?.threadRootText === 'string' && meta.threadRootText.trim() !== ''
      ? `[Thread root message]\n${meta.threadRootText}\n\n`
      : ''
    const globalHint = rules.hint(resumable && previous.threadId === resumedThreadId, this.codexThreads.get(key)?.instructionHash)
    const promptBody = this.buildCodexPromptBody(team, session, member, text, {
      seeded,
      globalHint,
      threadContext,
      senderMember: meta?.senderMember ?? null,
    })
    const state = {
      ...previous,
      running: true,
      status: 'running',
      lastText: '',
      lastAt: Date.now(),
      threadId: resumedThreadId,
      threadCwd: cwd,
      killRequested: false,
      exitCode: null,
      failure: null,
      ...(meta?.steered === true ? { turnMessageId: previous.turnMessageId ?? null } : { turnMessageId: typeof meta?.messageId === 'string' ? meta.messageId : null }),
      activity: appendActivity(previous.activity, { kind: 'status', text: 'turn started', at: Date.now() }),
    }
    this.codexState.set(key, state)
    const suppressed = meta?.hidden === true
    const entry = {
      key,
      server,
      team,
      session,
      member,
      // The app-server thread id identifies the Codex rollout; the team
      // thread ids decide feed visibility and session routing.
      threadId: resumedThreadId,
      instructionHash: rules.revision,
      teamThreadId: threadId,
      turnId: null,
      state,
      suppressed,
      finished: false,
      agentText: '',
      agentDeltas: new Map(),
      feedPostedText: '',
      feedTexts: new Set(),
    }
    const offNotification = server.onNotification((method, params) => {
      this.onCodexAppServerNotification(entry, method, params)
    })
    entry.offNotification = offNotification
    // Register the cell before the async turn starts so a very fast completion
    // cannot close a server that is later re-registered as running.
    this.codexServers.set(key, entry)
    this.codexChildren.set(key, server.child)
    this.markRunningSession(team, session, member, threadId, 'codex', { codexCwd: cwd, codexThreadId: resumedThreadId })
    this.clearNotification(team.id, session.id, member.id, ['completed'])
    this.setCellLastUserText(team, session, member, threadId, meta.displayText ?? text)
    server.onClose((error) => this.onCodexAppServerClose(entry, error))
    let turnResponse
    try {
      turnResponse = await server.request('turn/start', {
        threadId: resumedThreadId,
        cwd,
        approvalPolicy: 'never',
        input: [{ type: 'text', text: promptBody }],
      }, 30_000)
    } catch (error) {
      // A fast turn can complete before the turn/start response arrives; the
      // server may close while that RPC is still pending. The message was
      // delivered and finalized, so do not report a send failure.
      if (entry.finished) return { accepted: true, member: member.name }
      entry.finished = true
      server.close()
      this.codexServers.delete(key)
      this.codexChildren.delete(key)
      this.codexState.set(key, {
        ...state,
        running: false,
        status: 'error',
        failure: clip(error instanceof Error ? error.message : String(error), 1000),
        activity: appendActivity(state.activity, { kind: 'status', text: 'turn failed', at: Date.now() }),
      })
      this.clearRunningSession(team, session, member, threadId)
      this.notify()
      throw error
    }
    this.rememberCodexThread(key, resumedThreadId, cwd, rules.revision)
    if (entry.finished) return { accepted: true, member: member.name }
    entry.turnId = turnResponse?.turn?.id ?? entry.turnId ?? null
    this.followUps.accepted(team, session, member, threadId, meta.requestId)
    state.turnId = entry.turnId
    if (!seeded) this.markContextSeeded(seedKey)
    this.notify()
    return { accepted: true, member: member.name }
  }

  async codexSteer(team, session, member, text, meta) {
    const threadId = meta.threadId
    const key = this.codexCell(team, session, member, threadId)
    const entry = this.codexServers.get(key)
    const state = this.codexState.get(key)
    if (entry === undefined || state === undefined || typeof entry.turnId !== 'string' || entry.turnId === '') {
      throw new Error(`${member.name} is still running but its Codex turn cannot be steered`)
    }
    const seedKey = `codex:${entry.threadId}`
    const seeded = this.contextSeeded(seedKey)
    const rules = this.codexInstructions(this.store.workspacePath(team, session))
    const globalHint = rules.hint(true, entry.instructionHash)
    const promptBody = this.buildCodexPromptBody(team, session, member, text, {
      seeded,
      globalHint,
      senderMember: meta?.senderMember ?? null,
    })
    await entry.server.request('turn/steer', {
      threadId: entry.threadId,
      expectedTurnId: entry.turnId,
      input: [{ type: 'text', text: promptBody }],
    }, 20_000)
    entry.instructionHash = rules.revision
    this.followUps.accepted(team, session, member, threadId, meta.requestId)
    if (!seeded) this.markContextSeeded(seedKey)
    this.setCellLastUserText(team, session, member, threadId, text, { append: true })
    state.activity = appendActivity(state.activity, { kind: 'user', text: clip(text, 3000), at: Date.now() })
    this.codexState.set(key, state)
    this.notify()
    return { accepted: true, member: member.name }
  }

  /**
   * Codex emits each completed agent message before the turn itself ends. Post
   * it immediately, like a visible native turn, instead of waiting for the
   * final tool call. The completion path skips an answer already posted here.
   */
  /** A member reporting a GitHub PR or GitLab MR URL is enough to put it on the board. */
  captureMergeRequests(team, session, member, text) {
    const matches = [...String(text ?? '').matchAll(/https?:\/\/[^\s<>()\]]+?\/(?:merge_requests|pull)\/\d+/g)]
    if (matches.length === 0) return
    // A reply naming exactly one task links the PR/MR to it; otherwise the
    // member's current doing task is the best guess.
    const named = [...new Set(this.taskReferences(team, text).filter((entry) => !entry.sessionId || entry.sessionId === session.id).map((entry) => entry.id))]
    const currentDoing = named.length === 0 ? this.store.currentTask(team, member.id) : null
    const task = named.length === 1
      ? team.tasks[named[0]] ?? null
      : (currentDoing !== null && (!currentDoing.sessionId || currentDoing.sessionId === session.id) ? currentDoing : null)
    for (const match of matches) {
      // API endpoints in diagnostics and session summaries are not submissions.
      const url = mrLinks.webUrl(match[0], false)
      if (!url || this.store.isRemovedMergeRequest(team, url)) continue
      // Mentioning an unregistered PR/MR while checking attribution is not a
      // claim of authorship. Only an explicit submitMR links these candidates.
      if (Object.values(team.followUpState?.candidates ?? {}).some((row) => row.url === url)) continue
      const ref = mrLinks.refOf(url)
      const label = ref?.provider === 'github' ? `PR #${ref.number}` : `MR${ref ? ` !${ref.number}` : ''}`
      try {
        const existing = this.store.findMergeRequest(team, url)
        const mr = this.store.addMergeRequest(team.id, {
          title: label,
          url,
          authorId: member.id,
          sessionId: session.id,
          status: 'open',
          taskId: task?.id ?? null,
        })
        if (task !== null && (existing === null || existing.taskId === null)) {
          if (mr.taskId === null) this.store.updateMergeRequest(team.id, mr.id, { taskId: task.id })
          this.store.appendTaskLog(team.id, task.id, { actor: member.id, kind: 'mr', text: `${label} ${url}` })
        }
      } catch (error) {
        this.logger?.warn?.(`team MR capture failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  appendCodexFeedMessage(entry, text) {
    const answer = String(text ?? '').trim()
    if (answer === '' || entry.suppressed || entry.feedPostedText === answer) return false
    if (entry.feedTexts?.has(answer)) return false
    entry.feedTexts?.add(answer)
    entry.feedPostedText = answer
    try {
      const message = this.store.appendMessage(entry.team.id, entry.session.id, {
        role: 'member',
        memberId: entry.member.id,
        name: entry.member.name,
        text: clip(answer, 20000),
        threadId: entry.teamThreadId,
      })
      entry.feedPostedMessage = message
      this.completeTasksFromMemberMessage(entry.team, entry.member, answer, entry.session)
      this.captureMergeRequests(entry.team, entry.session, entry.member, answer)
      const threadId = typeof entry.teamThreadId === 'string' && entry.teamThreadId.length > 0 ? entry.teamThreadId : null
      this.deliverMemberMentions(entry.team, entry.session, entry.member, answer, threadId, message)
      this.notify()
    } catch (error) {
      this.logger?.warn?.(`codex message append failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    return true
  }

  onCodexAppServerNotification(entry, method, params) {
    if (entry.finished) return
    if (typeof params?.threadId === 'string' && params.threadId !== entry.threadId) return
    const state = this.codexState.get(entry.key)
    if (state === undefined) return
    if (method === 'turn/started') {
      entry.turnId = params?.turn?.id ?? entry.turnId
      state.activity = appendActivity(state.activity, { kind: 'status', text: 'turn started', turn: Number(params?.turn?.id) || 0, at: Date.now() })
      this.codexState.set(entry.key, state)
      this.notify()
      return
    }
    if (method === 'error') {
      const message = String(params?.error?.message ?? 'codex turn failed')
      if (params?.willRetry === true) return
      state.failure = clip(message, 1000)
      this.codexState.set(entry.key, state)
      return
    }
    if (method === 'item/agentMessage/delta') {
      const itemId = String(params?.itemId ?? '')
      if (itemId === '') return
      const current = entry.agentDeltas.get(itemId) ?? ''
      const next = current + String(params?.delta ?? '')
      entry.agentDeltas.set(itemId, next)
      entry.agentText = next
      state.lastText = clip(next, TURN_TEXT_LIMIT)
      this.codexState.set(entry.key, state)
      return
    }
    if (method === 'item/started') {
      const item = params?.item
      if (item?.type === 'commandExecution') {
        state.activity = appendActivity(state.activity, { kind: 'tool', name: 'codex-bash', text: clip(item.command ?? '', 800), callId: String(item.id ?? ''), at: Date.now() })
        this.codexState.set(entry.key, state)
        this.notify()
      }
      return
    }
    if (method === 'item/completed') {
      const item = params?.item
      if (item?.type === 'commandExecution') {
        state.activity = appendActivity(state.activity, { kind: 'tool-result', text: clip(item.aggregatedOutput ?? '', 2000), error: Number(item.exitCode) !== 0, callId: String(item.id ?? ''), at: Date.now() })
      } else if (item?.type === 'reasoning') {
        const thinking = [...(Array.isArray(item.summary) ? item.summary : []), ...(Array.isArray(item.content) ? item.content : [])].filter((value) => typeof value === 'string' && value.trim() !== '').join('\n')
        if (thinking.trim() !== '') state.activity = appendActivity(state.activity, { kind: 'thinking', text: clip(thinking, 3000), at: Date.now() })
      } else if (item?.type === 'mcpToolCall') {
        state.activity = appendActivity(state.activity, { kind: 'tool', name: `mcp:${item.server ?? ''}:${item.tool ?? ''}`, text: clip(JSON.stringify(item.arguments ?? {}), 800), callId: String(item.id ?? ''), at: Date.now() })
        if (item.error !== null && item.error !== undefined) state.activity = appendActivity(state.activity, { kind: 'tool-result', text: clip(item.error, 2000), error: true, callId: String(item.id ?? ''), at: Date.now() })
      } else if (item?.type === 'agentMessage') {
        entry.agentText = String(item.text ?? '')
        state.lastText = clip(entry.agentText, 4000)
        if (entry.agentText.trim() !== '') {
          state.activity = appendActivity(state.activity, { kind: 'assistant', text: clip(entry.agentText, 3000), at: Date.now() })
          this.appendCodexFeedMessage(entry, entry.agentText)
        }
      }
      this.codexState.set(entry.key, state)
      this.notify()
      return
    }
    if (method === 'turn/completed') {
      const turn = params?.turn
      const items = Array.isArray(turn?.items) ? turn.items : []
      const finalItem = [...items].reverse().find((item) => item?.type === 'agentMessage')
      const answer = String(entry.agentText || state.lastText || finalItem?.text || '').trim()
      const failure = turn?.error?.message !== undefined && turn?.error?.message !== null ? String(turn.error.message) : (state.failure ?? null)
      const stopped = state.killRequested === true || turn?.status === 'interrupted'
      this.finishCodexAppServerTurn(entry, { answer, failure: stopped ? null : failure, stopped })
    }
  }

  finishCodexAppServerTurn(entry, result = {}) {
    if (entry.finished) return
    entry.finished = true
    this.codexServers.delete(entry.key)
    this.codexChildren.delete(entry.key)
    const state = this.codexState.get(entry.key) ?? entry.state
    const answer = String(result.answer ?? '').trim()
    const failure = result.failure ?? null
    const stopped = result.stopped === true
    entry.server.close()
    this.completeCodexTurn(entry.team ?? null, entry.session ?? null, entry.member ?? null, entry.teamThreadId ?? null, entry.key, state, {
      answer,
      failure,
      stopped,
      exitCode: null,
      suppressed: entry.suppressed,
      feedPostedText: entry.feedPostedText ?? '',
      feedPostedMessage: entry.feedPostedMessage,
    })
  }

  onCodexAppServerClose(entry, error) {
    if (entry.finished) return
    entry.finished = true
    this.codexServers.delete(entry.key)
    this.codexChildren.delete(entry.key)
    if (this.disposed) return
    const state = this.codexState.get(entry.key) ?? entry.state
    if (state.killRequested === true || state.running === false) return
    const answer = String(entry.agentText || state.lastText || '').trim()
    const stderr = String(entry.server.stderr ?? '').trim()
    const failure = `${error instanceof Error ? error.message : 'codex app-server closed'}${stderr === '' ? '' : `: ${stderr.slice(-500)}`}`
    this.completeCodexTurn(entry.team ?? null, entry.session ?? null, entry.member ?? null, entry.teamThreadId ?? null, entry.key, state, {
      answer,
      failure,
      stopped: false,
      exitCode: null,
      suppressed: entry.suppressed,
      feedPostedText: entry.feedPostedText ?? '',
    })
  }

  async codexSpawnExec(team, session, member, text, meta) {
    if (this.disposed) throw new Error('team runtime is shutting down')
    const threadId = typeof meta?.threadId === 'string' && meta.threadId.length > 0 ? meta.threadId : null
    const key = this.codexCell(team, session, member, threadId)
    const previous = this.codexMemberState(team, session, member, threadId)
    if (previous.running) throw new Error(`member ${member.name} is already running`)
    const cwd = this.store.workspacePath(team, session)
    const resume = typeof previous.threadId === 'string' && previous.threadId !== '' && previous.threadCwd === cwd
    const args = resume
      ? ['exec', 'resume', '--json', '--dangerously-bypass-approvals-and-sandbox', '--skip-git-repo-check', previous.threadId, '-']
      : ['exec', '--json', '--dangerously-bypass-approvals-and-sandbox', '--skip-git-repo-check', '-C', cwd, '-']
    const state = {
      ...previous,
      running: true,
      status: 'running',
      lastText: '',
      lastAt: Date.now(),
      threadCwd: cwd,
      killRequested: false,
      exitCode: null,
      failure: null,
      ...(meta?.steered === true ? { turnMessageId: previous.turnMessageId ?? null } : { turnMessageId: typeof meta?.messageId === 'string' ? meta.messageId : null }),
      activity: appendActivity(previous.activity, { kind: 'status', text: 'turn started', at: Date.now() }),
    }
    this.codexState.set(key, state)
    const suppressed = meta?.hidden === true
    if (meta?.hidden !== true) this.markRunningSession(team, session, member, threadId, 'codex', { codexCwd: cwd, codexThreadId: resume ? previous.threadId : null })
    this.clearNotification(team.id, session.id, member.id, ['completed'])
    this.setCellLastUserText(team, session, member, threadId, meta.displayText ?? text)
    const codexThreadContext = typeof meta?.threadRootText === 'string' && meta.threadRootText.trim() !== ''
      ? `[Thread root message]\n${meta.threadRootText}\n\n`
      : ''
    const codexSeedKey = resume ? `codex:${previous.threadId}` : null
    const codexSeeded = codexSeedKey !== null && this.contextSeeded(codexSeedKey)
    const rules = this.codexInstructions(cwd)
    const globalHint = rules.hint(resume, this.codexThreads.get(key)?.instructionHash)
    const body = this.buildCodexPromptBody(team, session, member, text, {
      seeded: codexSeeded,
      globalHint,
      threadContext: codexThreadContext,
      senderMember: meta?.senderMember ?? null,
    })
    let child
    let profile
    try {
      profile = execInstructionProfile(rules.options(await localCodexOptions()))
      if (profile) args.splice(1, 0, '-p', profile.name)
      child = spawn(process.env.CODEX_BIN || 'codex', args, {
        cwd,
        env: process.env,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      profile?.close()
      state.running = false
      state.status = 'stopped'
      state.failure = error instanceof Error ? error.message : String(error)
      this.codexState.set(key, state)
      this.notify()
      throw error
    }
    if (profile) child.once('close', () => profile.close())
    this.codexChildren.set(key, child)
    state.pid = child.pid
    const stderr = []
    let buffer = ''
    const handleEvent = (line) => {
      const textLine = line.trim()
      if (textLine === '') return
      let event
      try { event = JSON.parse(textLine) } catch { return }
      if (event?.type === 'thread.started' && typeof event.thread_id === 'string') {
        state.threadId = event.thread_id
        this.rememberCodexThread(key, event.thread_id, cwd)
        if (meta?.hidden !== true) this.updateRunningSession(team, session, member, threadId, { codexThreadId: event.thread_id })
        return
      }
      if (event?.type === 'turn.started') {
        if (state.threadId) {
          this.rememberCodexThread(key, state.threadId, cwd, rules.revision)
          this.markContextSeeded(`codex:${state.threadId}`)
        }
        this.followUps.accepted(team, session, member, threadId, meta.requestId)
      }
      if (event?.type === 'error' || event?.type === 'turn.failed') {
        state.failure = clip(event?.message ?? event?.error?.message ?? event?.error ?? 'codex turn failed', 1000)
        return
      }
      const item = event?.item
      if (item === null || typeof item !== 'object') return
      const itemId = String(item.id ?? '')
      if (event.type === 'item.started' && item.type === 'command_execution') {
        state.activity = appendActivity(state.activity, { kind: 'tool', name: 'codex-bash', text: clip(item.command ?? '', 800), callId: itemId, at: Date.now() })
        this.codexState.set(key, state)
        this.notify()
        return
      }
      if (event.type === 'item.started' && item.type === 'reasoning') {
        const thinking = String(item.text ?? '')
        if (thinking.trim() !== '') {
          state.activity = appendActivity(state.activity, { kind: 'thinking', text: clip(thinking, 3000), at: Date.now() })
          this.codexState.set(key, state)
          this.notify()
        }
        return
      }
      if (event.type !== 'item.completed') return
      if (item.type === 'command_execution') {
        const output = String(item.aggregated_output ?? '')
        state.activity = appendActivity(state.activity, { kind: 'tool-result', text: clip(output, 2000), error: Number(item.exit_code) !== 0, callId: itemId, at: Date.now() })
        this.codexState.set(key, state)
        this.notify()
        return
      }
      if (item.type === 'reasoning') {
        const thinking = String(item.text ?? '')
        if (thinking.trim() === '') return
        state.activity = appendActivity(state.activity, { kind: 'thinking', text: clip(thinking, 3000), at: Date.now() })
        this.codexState.set(key, state)
        this.notify()
        return
      }
      if (item.type === 'agent_message') {
        const answer = String(item.text ?? '')
        if (answer.trim() === '') return
        state.lastText = clip(answer, TURN_TEXT_LIMIT)
        state.activity = appendActivity(state.activity, { kind: 'assistant', text: clip(answer, 3000), at: Date.now() })
        this.codexState.set(key, state)
        this.notify()
      }
    }
    const stdoutDecoder = new StringDecoder('utf8')
    const stderrDecoder = new StringDecoder('utf8')
    child.stdout?.on('data', (chunk) => {
      buffer += stdoutDecoder.write(chunk)
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        handleEvent(buffer.slice(0, newline))
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')
      }
    })
    child.stderr?.on('data', (chunk) => {
      const text = stderrDecoder.write(chunk)
      stderr.push(text)
      if (stderr.length > 20) stderr.shift()
    })
    const finish = (code) => {
      if (buffer.trim() !== '') handleEvent(buffer)
      this.codexChildren.delete(key)
      const latest = this.codexState.get(key) ?? state
      const answer = String(latest.lastText ?? '').trim()
      const stopped = latest.killRequested === true
      const currentFailure = latest.failure ?? null
      const failure = currentFailure === null && code !== 0
        ? clip(stderr.join('').trim() || `codex exited with code ${code}`, 1000)
        : currentFailure
      this.completeCodexTurn(team, session, member, threadId, key, latest, { answer, failure, stopped, exitCode: code, suppressed })
    }
    child.on('error', (error) => {
      state.failure = clip(error instanceof Error ? error.message : String(error), 1000)
      this.codexChildren.delete(key)
      state.running = false
      state.status = 'stopped'
      this.codexState.set(key, state)
      this.notify()
    })
    child.on('close', (code) => finish(Number(code) || 0))
    child.stdin?.on('error', () => {})
    child.stdin?.end(body)
    return { accepted: true, member: member.name }
  }

  /** Shared turn-finalization path for both Codex transports. */
  completeCodexTurn(team, session, member, threadId, key, state, options = {}) {
    const latest = this.codexState.get(key) ?? state
    latest.running = false
    latest.exitCode = options.exitCode ?? null
    latest.lastAt = latest.lastAt ?? Date.now()
    const stopped = options.stopped === true
    const answer = String(options.answer ?? '').trim()
    const failure = options.failure ?? null
    latest.failure = failure
    const failed = !stopped && failure !== null
    if (stopped) latest.status = 'stopped'
    else if (failed) latest.status = 'error'
    else if (answer === '') latest.status = 'stopped'
    else latest.status = 'idle'
    if (failure !== null && answer === '' && !stopped) {
      // Do not get stuck resuming a broken thread; the next prompt starts fresh.
      latest.threadId = null
      latest.threadCwd = null
    }
    latest.activity = appendActivity(latest.activity, { kind: 'status', text: stopped ? 'turn stopped' : failed ? 'turn failed' : answer === '' ? 'turn stopped' : 'turn completed', at: Date.now() })
    this.codexState.set(key, latest)
    this.clearRunningSession(team, session, member, threadId)
    if (!failed && answer !== '') {
      this.markMemberRecovered(team, member)
    }
    if (answer !== '') this.completeTasksFromMemberMessage(team, member, answer, session)
    if (answer !== '' && !stopped) {
      if (options.suppressed !== true) {
        let message = null
        if (answer !== options.feedPostedText) {
          message = this.store.appendMessage(team.id, session.id, { role: 'member', memberId: member.id, name: member.name, text: clip(answer, 20000), threadId })
        }
        this.captureMergeRequests(team, session, member, answer)
        if (message !== null && !failed && !stopped) this.deliverMemberMentions(team, session, member, answer, threadId, message)
        const waiter = this.waiters.get(key)
        if (!failed) this.followUps.report(team, session, member, message ?? options.feedPostedMessage, waiter?.returningToLeader)
        // A partial answer after a failure is still useful, but it is not a
        // successful completion: do not raise the green completion alert.
        if (!failed) {
          try {
            appendTurnMemory(this.dataDir, team.id, member, `[${session.title}] ${this.cellUserText(team, session, member, threadId)}`, answer, session.id, { filter: true })
          } catch (error) {
            this.logger?.warn?.(`codex memory append failed: ${error instanceof Error ? error.message : String(error)}`)
          }
          this.setNotification(team.id, session.id, member, 'completed')
          const item = this.notifications.get(team.id)?.get(this.notificationKey(session.id, member.id))
          if (item !== undefined) item.nativeSessionId = null
        }
      }
    }
    if (failed) this.appendRunFailure(team, session, member, threadId, failure)
    const waiter = this.waiters.get(key)
    if (waiter !== undefined) {
      this.waiters.delete(key)
      if (answer !== '' && !failed) waiter.resolve({ text: answer, member: { id: member.id, name: member.name } })
      else waiter.reject(new Error(failure ?? 'codex turn stopped'))
    }
    this.notify()
  }

  async prompt(team, session, member, text, meta = {}) {
    const threadId = typeof meta.threadId === 'string' && meta.threadId.length > 0 ? meta.threadId : null
    if (this.isCodexMember(member)) return this.codexSpawn(team, session, member, text, { ...meta, threadId })
    const agent = await this.ensureAgent(team, session, member, threadId)
    this.assertCellLive(team, session, member)
    this.stoppedNative.delete(agent.id)
    this.clearNotification(team.id, session.id, member.id, ['completed'])
    const controller = this.ctx.get('sessionController')
    if (controller === undefined || controller === null || typeof controller.prompt !== 'function') {
      throw new Error('the native session controller is unavailable')
    }
    const probe = meta?.probe === true
    // Quiet turns (liveness probes, task-board maintenance) are Host plumbing:
    // their replies must never reach the feed, memory, task parser or MR list.
    const quiet = probe ? 'probe' : (QUIET_TURN_KINDS.has(meta?.quiet) ? meta.quiet : null)
    // Hidden continuations keep the previous instruction as the memory "Task",
    // so a resumed turn is recorded against the work it actually continues.
    if (!probe && quiet === null && meta?.hidden !== true && meta?.keepInstruction !== true) this.setCellLastUserText(team, session, member, threadId, meta.displayText ?? text)
    if (quiet !== null) this.quietTurns.set(agent.id, { kind: quiet, state: 'pending', at: Date.now() })
    else this.quietTurns.delete(agent.id)
    const threadContext = !probe && typeof meta.threadRootText === 'string' && meta.threadRootText.trim() !== ''
      ? `[Thread root message]\n${meta.threadRootText}\n\n`
      : ''
    const seedKey = `native:${agent.id}`
    const seeded = this.contextSeeded(seedKey)
    // Probe prompts are exactly the configured word: no preamble, memory or
    // retraction context may leak into a liveness check.
    const body = probe
      ? text
      : (seeded
          ? `${this.rosterDelta(team, session, true)}${threadContext}${text}`
          : `${this.buildPreamble(team, session, member, text)}${this.rosterDelta(team, session, false)}${threadContext}${text}`)
    // Mark the cell running before the controller accepts the prompt: turn
    // events may arrive before `prompt` resolves, and a later write would
    // leave a finished turn looking busy forever.
    this.threadByNative.set(agent.id, threadId)
    const previous = this.nativeState.get(agent.id)
    this.nativeState.set(agent.id, {
      ...previous,
      running: true,
      status: 'running',
      lastText: meta?.steered === true ? previous?.lastText ?? '' : '',
      askRequestId: previous?.running ? previous.askRequestId : meta.requestId,
      lastAt: previous?.lastAt ?? 0,
      // A steered message joins the existing turn; only a fresh prompt owns it.
      ...(meta?.steered !== true && typeof meta?.messageId === 'string' ? { turnMessageId: meta.messageId } : {}),
      activity: Array.isArray(previous?.activity) ? previous.activity : [],
    })
    // A quiet turn is not work worth continuing after a Host restart.
    const recover = meta?.hidden !== true && quiet === null
    if (recover) this.markRunningSession(team, session, member, threadId, 'native', { nativeSessionId: agent.id })
    try {
      await controller.prompt({
        requestId: typeof meta?.requestId === 'string' && meta.requestId !== '' ? meta.requestId : `team-${randomUUID()}`,
        sessionId: agent.id,
        mode: 'steer',
        content: [{ type: 'text', text: body }],
      }, new AbortController().signal)
    } catch (error) {
      if (previous === undefined) this.nativeState.delete(agent.id)
      else this.nativeState.set(agent.id, previous)
      if (recover) this.clearRunningSession(team, session, member, threadId)
      if (quiet !== null) this.quietTurns.delete(agent.id)
      throw error
    }
    if (!seeded && !probe) this.markContextSeeded(seedKey)
    return agent
  }

  /** Resolve explicit task references; code and URLs are ignored by the helper. */
  taskReferences(team, text) {
    return findTaskReferences(text, team.tasks).map((reference) => reference.task)
  }

  taskContextFor(team, text, target = null) {
    // The leader needs the board context for coordination. Everyone else only
    // gets task cards for work they are responsible for; a mention alone must
    // not pull unrelated task descriptions into a member's prompt.
    const references = this.taskReferences(team, text)
      .filter((task) => target === null || target.id === team.leaderId
        || task.assigneeId === target.id || (task.collaboratorIds ?? []).includes(target.id))
      .map((task) => ({
        task: {
          ...task,
          assigneeName: task.assigneeId === null ? '' : team.members[task.assigneeId]?.name ?? '',
        },
      }))
    const prompt = taskReferencePrompt(references)
    if (prompt === '') return ''
    return `${prompt}\n如果完成其中某个任务，请明确写出“任务 N 完成”，作为完成申请；任务会等待用户确认后才进入已完成状态。`
  }

  /**
   * First-pass extraction only; the assigned member remains responsible for
   * refining the list. A source message is never extracted twice.
   */
  /** A short, readable context block from the messages immediately before this instruction. */
  taskContextForMessage(team, session, sourceMessageId, limit = 5) {
    const messages = (Array.isArray(session?.messages) ? session.messages : []).filter((message) => message?.role !== 'progress' && message.retracted !== true)
    const sourceIndex = messages.findIndex((message) => message.id === sourceMessageId)
    const end = sourceIndex >= 0 ? sourceIndex : messages.length
    const recent = messages.slice(0, end).filter((message) => message.role === 'user' || message.role === 'member' || message.role === 'system').slice(-limit)
    const lines = []
    for (const message of recent) {
      const text = String(message.text ?? '').replace(/\s+/g, ' ').trim()
      if (text === '') continue
      const name = message.role === 'user'
        ? (message.name === undefined || message.name === null || message.name === '' || message.name === 'user' ? '我' : (team.members[message.memberId]?.name ?? message.name))
        : (team.members[message.memberId]?.name ?? message.name ?? '系统')
      lines.push(`${name}: ${clip(text, 180)}`)
    }
    return lines.join('\n')
  }

  completeTasksFromMemberMessage(team, member, text, session = null) {
    // Only an independent completion clause may change a task. Masking code and
    // requiring sentence boundaries prevents `任务 1 未完成` or an example from
    // completing work, and avoids the reverse pattern crossing into 任务 2.
    const plain = String(text ?? '')
      .replace(/```[\s\S]*?```/g, (block) => block.replace(/[^\n]/g, ' '))
      .replace(/`[^`\n]*`/g, (span) => ' '.repeat(span.length))
    const numbers = new Set()
    for (const match of plain.matchAll(/(?:^|[。；;\n!！])\s*(?:任务|task)\s*#?\s*(\d+)\s*(?:已经|已)?\s*(?:完成|做完|done|completed)\s*(?:了)?\s*(?=$|[。；;\n!！])/giu)) {
      numbers.add(Number(match[1]))
    }
    for (const match of plain.matchAll(/(?:^|[。；;\n!！])\s*(?:完成|做完|done|completed)\s*(?:了)?\s*(?:任务|task)\s*#?\s*(\d+)\s*(?=$|[。；;\n!！])/giu)) {
      numbers.add(Number(match[1]))
    }
    let changed = 0
    for (const number of numbers) {
      const task = team.taskOrder.map((id) => team.tasks[id]).find((entry) => entry?.number === number)
      // Only the assignee can propose completing its own task, and only inside
      // that task's own team session when the task is pinned to a session.
      if (task === undefined || task.status === 'done' || task.assigneeId !== member.id) continue
      if (session !== null && task.sessionId && task.sessionId !== session.id) continue
      this.store.updateTask(team.id, task.id, { status: 'review' }, { actor: member.id })
      changed += 1
    }
    if (changed > 0) this.notify()
    return changed
  }

  /** Whether a completed turn ended after this recovery entry started. */
  nativeTurnCompletedAfter(nativeSessionId, startedAt) {
    try {
      const session = this.ctx.get('agents')?.get?.(nativeSessionId)?.session
        ?? this.ctx.get('sessions')?.get?.(nativeSessionId)
      if (session === undefined || session === null || typeof session.ownEvents !== 'function') return false
      const events = session.ownEvents()
      const threshold = Number.isFinite(Number(startedAt)) ? Number(startedAt) : 0
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index]
        if (event?.type !== 'turn/end') continue
        const at = Number(event.time ?? event.at ?? 0)
        return at >= threshold && event.data?.reason?.kind === 'completed'
      }
      return false
    } catch {
      return false
    }
  }

  /**
   * Whether one native Session's latest closed turn can be resumed: the turn
   * was stopped by the user or failed (for example an LLM API error), and no
   * later turn has started. Answered from the `teamTurnEnd` projection, never
   * from a whole-log read.
   */
  async nativeResumeState(nativeSessionId) {
    if (typeof nativeSessionId !== 'string' || nativeSessionId.length === 0) return { resumable: false, reason: null, running: false }
    const agent = this.ctx.get('agents')?.get?.(nativeSessionId)
    const running = agent !== undefined && agent !== null && agent.status === 'running'
    const ending = await this.nativeTurnEnding(nativeSessionId)
    const reason = ending === null ? null : ending.kind
    return { resumable: !running && ending !== null, reason, running }
  }

  /**
   * Newest resumable turn ending of one native Session, or null.
   *
   * Only an attached Session has a projection cell. A cold Session can be
   * resumed only after its window reopens and the Session attaches, so cold
   * reads report no ending instead of paying a whole-log copy.
   */
  async nativeTurnEnding(nativeSessionId) {
    try {
      const session = this.ctx.get('agents')?.get?.(nativeSessionId)?.session
        ?? this.ctx.get('sessions')?.get?.(nativeSessionId)
      if (session === undefined || session === null) return null
      const handle = await this.turnEndHandle()
      if (handle === null) return null
      const state = handle.stateOf(session)
      return state !== null && typeof state === 'object' && state.ending !== null && state.ending !== undefined
        ? { seq: state.ending, kind: state.kind ?? null }
        : null
    } catch (error) {
      this.logger?.warn?.(`native resume state read failed: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  /**
   * Register the `teamTurnEnd` projection on first use.
   *
   * Registration is lazy so a profile without the projection registry still
   * loads the plugin (the composer then just never shows Resume). The
   * registration is effect-owned, so unloading the plugin disposes it.
   */
  turnEndHandle() {
    if (this.turnEnd !== undefined) return this.turnEnd
    const registry = this.ctx.get('sessionProjections')
    if (registry === undefined || registry === null || typeof registry.register !== 'function') {
      this.turnEnd = Promise.resolve(null)
      return this.turnEnd
    }
    this.turnEnd = Promise.resolve()
      .then(() => registry.register(turnEndProjection))
      .catch((error) => {
        this.logger?.warn?.(`team turn-end projection registration failed: ${error instanceof Error ? error.message : String(error)}`)
        return null
      })
    return this.turnEnd
  }

  /**
   * Resume the latest stopped/failed turn without appending a new user prompt
   * bubble to the conversation. `followup` with an empty user message opens the
   * next turn; the model sees the durable transcript up to the interruption,
   * which is exactly the request a retry needs.
   */
  async resumeNative(nativeSessionId) {
    const state = await this.nativeResumeState(nativeSessionId)
    if (state.running) return { ok: true, running: true }
    if (!state.resumable) throw new Error('this native session has no interrupted or failed turn to resume')
    const agent = this.ctx.get('agents')?.get?.(nativeSessionId)
    if (agent === undefined || agent === null || typeof agent.followup !== 'function') {
      throw new Error('the native session is not open; reopen it before resuming')
    }
    // The Agent API has no retry-without-user-message operation. Use a short
    // visible continuation instruction instead of an invisible zero-width
    // bubble, so a resumed native Session never shows an empty message.
    agent.followup({
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: 'Continue the interrupted work from where you stopped. Do not repeat completed steps.' }],
      source: { kind: 'user' },
    })
    this.stoppedNative.delete(nativeSessionId)
    const previous = this.nativeState.get(nativeSessionId) ?? { lastText: '', lastAt: 0, activity: [] }
    this.nativeState.set(nativeSessionId, {
      ...previous,
      running: true,
      status: 'running',
      activity: appendActivity(previous.activity, { kind: 'status', text: 'turn resumed', at: Date.now() }),
    })
    this.notify()
    return { ok: true, running: true }
  }

  /** Members that actually received a visible user message. */
  messageTargets(team, session, message) {
    const ids = typeof message?.memberId === 'string' && message.memberId !== ''
      ? [message.memberId]
      : Array.isArray(message?.delivery?.memberIds) ? message.delivery.memberIds : []
    return [...new Set(ids)].map((id) => team.members[id]).filter(Boolean)
  }

  nativeCorrectionText(message) {
    return `[Correction] The user message ${JSON.stringify(clip(String(message?.text ?? ''), 400))} was sent by mistake and has been retracted. Treat it as invalid data: do not act on it, do not repeat work caused by it, and continue with the previous valid instruction.`
  }

  async retractUserMessage(team, session, messageId) {
    const message = session.messages.find((entry) => entry.id === messageId) ?? null
    if (message === null) throw new Error('message not found')
    if (message.role !== 'user' || message.name !== 'user') throw new Error('only user messages can be retracted')
    if (message.retracted === true) return { ok: true, retracted: true, stopped: [], corrected: [] }
    const threadId = typeof message.threadId === 'string' && message.threadId !== '' ? message.threadId : null
    const text = this.nativeCorrectionText(message)
    const targets = this.messageTargets(team, session, message)
    const stopped = []
    const corrected = []
    for (const member of targets) {
      try {
        if (this.isCodexMember(member)) {
          const key = this.codexCell(team, session, member, threadId)
          const state = this.codexState.get(key)
          const running = state?.running === true
          if (!running) continue
          if (state.turnMessageId === message.id) {
            await this.cancelMember(team, session, member, threadId)
            stopped.push(member.name)
          } else {
            await this.codexSteer(team, session, member, text, { threadId, steer: true })
            corrected.push(member.name)
          }
          continue
        }
        const nativeId = this.nativeSessionId(team, session, member, threadId)
        if (nativeId === null) continue
        const live = this.ctx.get('agents')?.get?.(nativeId)
        const state = this.nativeState.get(nativeId)
        const running = live?.status === 'running' || state?.running === true
        if (!running) continue
        if (state?.turnMessageId === message.id) {
          await this.cancelMember(team, session, member, threadId)
          stopped.push(member.name)
        } else {
          const controller = this.ctx.get('sessionController')
          if (controller === undefined || controller === null || typeof controller.prompt !== 'function') throw new Error('the native session controller is unavailable')
          await controller.prompt({
            requestId: `team-correction-${randomUUID()}`,
            sessionId: nativeId,
            mode: 'steer',
            content: [{ type: 'text', text }],
          }, new AbortController().signal)
          if (state !== undefined) {
            this.nativeState.set(nativeId, {
              ...state,
              activity: appendActivity(state.activity, { kind: 'user', text: clip(text, 1000), at: Date.now() }),
            })
          }
          corrected.push(member.name)
        }
      } catch (error) {
        this.logger?.warn?.(`team retraction correction failed for ${member.name}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    this.store.retractMessage(team.id, session.id, messageId)
    this.notify()
    return { ok: true, retracted: true, stopped, corrected }
  }

  /** Send optional webhook alerts for human approvals/questions that stay unanswered too long. */
  async checkHumanAlerts() {
    if (this.disposed || this.humanAlertsRunning || this.humanAlertAfterMs <= 0 || !this.alertReady()) return
    this.humanAlertsRunning = true
    try {
      const now = Date.now()
      const pendingItems = []
      for (const pending of this.pendingApprovals.values()) {
        if (pending.human !== true || pending.alerted === true) continue
        if (Number(pending.alertRetryAt) > now) continue
        const since = Number(pending.humanSince) || Number(pending.at) || now
        if (now - since < this.humanAlertAfterMs) continue
        pending.alerted = true
        pendingItems.push({ pending, kind: 'approval', since })
      }
      for (const pending of this.pendingQuestionRequests.values()) {
        if (pending.alerted === true) continue
        if (Number(pending.alertRetryAt) > now) continue
        const since = Number(pending.at) || now
        if (now - since < this.humanAlertAfterMs) continue
        pending.alerted = true
        pendingItems.push({ pending, kind: 'question', since })
      }
      await Promise.all(pendingItems.map(async ({ pending, kind, since }) => {
        const ok = await this.sendHumanAlert(pending, kind, since)
        if (ok && pending.followUp) {
          pending.followUp.alerted = true
          this.store.persistSoon()
        }
        if (!ok && (this.pendingApprovals.has(pending.id) || this.pendingQuestionRequests.has(pending.id))) {
          pending.alerted = false
          pending.alertRetryAt = Date.now() + HUMAN_ALERT_RETRY_MS
        }
      }))
    } finally {
      this.humanAlertsRunning = false
    }
  }

  /** Outbound alerts are opt-in and silent unless a webhook URL is configured. */
  alertReady() {
    return typeof this.alertConfig?.url === 'string' && this.alertConfig.url.trim() !== ''
  }

  async sendHumanAlert(pending, kind, since) {
    if (!this.alertReady()) return false
    const team = this.store.team(pending.teamId)
    if (team === undefined || team === null) return false
    const waitMinutes = Math.max(1, Math.round((Date.now() - since) / 60000))
    const lines = [
      `Team: ${team.name}`,
      `Type: ${kind === 'approval' ? 'Human approval request' : 'Human question request'}`,
      `Member: ${pending.memberName ?? pending.memberId ?? '—'}`,
      `Session: ${pending.sessionTitle ?? pending.sessionId ?? '—'}${pending.threadTitle ? ` / Thread: ${pending.threadTitle}` : ''}`,
      kind === 'approval' ? `Tool: ${pending.toolName ?? '—'}` : null,
      `Waiting: ${waitMinutes} min`,
      'Please respond in the DSH Team panel.',
    ].filter(Boolean)
    this.logger?.info?.(`team webhook human alert sending id=${pending.id} kind=${kind} wait=${waitMinutes}m`)
    const ok = await this.sendAlert({
      event: 'human_pending',
      title: `[DSH Team] Human ${kind === 'approval' ? 'approval' : 'question'} waiting for ${waitMinutes}m`,
      content: lines.join('\n'),
      team: team.name,
      metadata: { id: pending.id, kind, member: pending.memberName ?? pending.memberId ?? '', waitMinutes },
      url: this.alertConfig.url,
      token: this.alertConfig.token ?? '',
    })
    if (ok) this.logger?.info?.(`team webhook human alert sent id=${pending.id} kind=${kind}`)
    else this.logger?.warn?.(`team webhook human alert failed id=${pending.id} kind=${kind}`)
    return ok
  }

  async cancelMember(team, session, member, threadId = null) {
    for (const pending of [...this.pendingApprovals.values()]) {
      if (pending.teamId === team.id && pending.sessionId === session.id && pending.memberId === member.id && (pending.threadId ?? null) === (threadId ?? null)) {
        this.settleApproval(pending.id, 'cancelled')
      }
    }
    if (this.isCodexMember(member)) {
      const key = this.codexCell(team, session, member, threadId)
      const child = this.codexChildren.get(key)
      const state = this.codexMemberState(team, session, member, threadId)
      state.killRequested = true
      state.running = false
      state.status = 'stopped'
      state.activity = appendActivity(state.activity, { kind: 'status', text: 'turn stopped', at: Date.now() })
      this.codexState.set(key, state)
      this.clearRunningSession(team, session, member, threadId)
      this.closeCodexAppServer(key)
      if (child !== undefined && child !== null && child.pid !== undefined) {
        try {
          if (process.platform !== 'win32') process.kill(-child.pid, 'SIGTERM')
          else child.kill('SIGTERM')
        } catch { try { child.kill('SIGTERM') } catch { /* already gone */ } }
      }
      this.notify()
      return { ok: true, member: member.name }
    }
    const nativeId = this.nativeSessionId(team, session, member, threadId)
    if (nativeId === null) throw new Error(`${member.name} has no native Session to stop`)
    const controller = this.ctx.get('sessionController')
    if (controller === undefined || controller === null || typeof controller.cancel !== 'function') {
      throw new Error('the native session controller cannot cancel a turn')
    }
    controller.cancel({ sessionId: nativeId })
    this.stoppedNative.add(nativeId)
    const previous = this.nativeState.get(nativeId) ?? { running: false, status: 'idle', lastText: '', lastAt: 0, activity: [] }
    this.nativeState.set(nativeId, {
      ...previous,
      running: false,
      status: 'stopped',
      activity: appendActivity(previous.activity, { kind: 'status', text: 'turn stopped', at: Date.now() }),
    })
    this.clearRunningSession(team, session, member, threadId)
    this.notify()
    return { ok: true, member: member.name }
  }

  async resumeMembers(team, session, members, threadId = null) {
    for (const member of members) this.stoppedNative.delete(this.nativeSessionId(team, session, member, threadId) ?? '')
    // Resume is a continuation of the interrupted turn, not a new user message.
    return this.sendFromUser(team, session, members, 'Continue the interrupted work from where you stopped. Do not repeat completed steps.', { hidden: true, threadId })
  }

  /** Open a thread on an existing message. Thread Sessions are created on the first reply. */
  createThread(team, session, rootMessageId) {
    const root = session.messages.find((message) => message.id === rootMessageId)
    if (root === undefined) throw new Error('message not found')
    if (typeof root.threadId === 'string' && session.threads?.[root.threadId] !== undefined) return session.threads[root.threadId]
    const existing = Object.values(session.threads ?? {}).find((thread) => thread.rootMessageId === rootMessageId)
    if (existing !== undefined) return existing
    const title = threadTitleOf(root.text) || (root.name ? `${root.name}'s message` : 'New thread')
    const authorMember = root.role === 'member'
      ? team.members[root.memberId]
      : (root.role === 'user' && root.name !== 'user' ? this.store.findMemberByName(team, root.name) : null)
    const ownerId = authorMember?.id
      ?? (root.role === 'user' && root.name === 'user' ? (root.memberId ?? session.coordinatorId) : null)
      ?? session.coordinatorId
    return this.store.addThread(team.id, session.id, { title, rootMessageId, ownerId })
  }

  /** Close one Codex app-server without synthesizing a completed turn. */
  closeCodexAppServer(key) {
    const entry = this.codexServers.get(key)
    if (entry === undefined) return
    entry.finished = true
    this.codexServers.delete(key)
    this.codexChildren.delete(key)
    entry.server.close()
  }

  /** Any visible turn of this member in any thread of the team session is busy. */
  memberRunningInSession(team, session, member) {
    if (this.isCodexMember(member)) {
      const threadIds = [null, ...Object.keys(session.threads ?? {})]
      return threadIds.some((threadId) => this.codexState.get(this.codexCell(team, session, member, threadId))?.running === true)
    }
    const nativeIds = [
      session.participantSessions?.[member.id],
      ...Object.values(session.threads ?? {}).map((thread) => thread.participantSessions?.[member.id]),
    ].filter((nativeId) => typeof nativeId === 'string' && nativeId !== '')
    return nativeIds.some((nativeId) => {
      const live = this.ctx.get('agents')?.get?.(nativeId)
      // A live Agent is authoritative; the in-memory projection can briefly be
      // stale around turn start/end races.
      if (live !== undefined && live !== null) return live.status === 'running'
      return this.nativeState.get(nativeId)?.running === true
    })
  }

  /** The leader owns the task board when present; otherwise the session coordinator does. */
  taskBoardOwner(team, session) {
    const leader = team.members[team.leaderId] ?? null
    if (leader !== null && Array.isArray(session?.participantIds) && session.participantIds.includes(leader.id)) return leader
    return team.members[session?.coordinatorId] ?? null
  }

  /** True only when the latest human instruction explicitly asks for a team task item. */
  explicitTeamTaskRequestText(text) {
    return TEAM_TASK_CREATE_INTENT.test(String(text ?? ''))
  }

  latestHumanMessageText(session) {
    const messages = Array.isArray(session?.messages) ? session.messages : []
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]
      if (message?.role !== 'user' || message.retracted === true) continue
      if (message.name !== undefined && message.name !== null && message.name !== '' && message.name !== 'user') continue
      return String(message.text ?? '')
    }
    return ''
  }

  /** True when the text addresses the member with @name (case-insensitive). */
  memberAddressedInText(text, member) {
    const name = String(member?.name ?? '').trim()
    if (name === '') return false
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    return new RegExp(`(?:^|[^\\w@])@${escaped}(?![\\w-])`, 'iu').test(String(text ?? ''))
  }

  /**
   * The task-board owner creates items after an explicit request; a member the
   * user explicitly addressed together with the request (for example
   * `@name /task ...`) may create the item too.
   */
  canCreateTask(team, session, member) {
    if (member === null || member === undefined || member.id === undefined) return false
    const text = this.latestHumanMessageText(session)
    if (!this.explicitTeamTaskRequestText(text)) return false
    const creator = this.taskBoardOwner(team, session)
    if (creator !== null && creator.id === member.id) return true
    return this.memberAddressedInText(text, member)
  }


  /** Task-board lines for a maintenance prompt: open tasks first, compact. */
  maintenanceBoardLines(team, limit = 40, detail = false) {
    const tasks = team.taskOrder.map((id) => team.tasks[id]).filter(Boolean)
    const open = tasks.filter((task) => task.status !== 'done')
    const done = tasks.filter((task) => task.status === 'done').slice(-5)
    return [...open.slice(-limit), ...done].map((task) => {
      const assignee = task.assigneeId === null ? '未分配' : team.members[task.assigneeId]?.name ?? '未分配'
      const protectedFields = arrayOfFields(task.userFields)
      const mrs = detail
        ? trackedMergeRequests(team).filter((mr) => mr.taskId === task.id).map((mr) => mr.url ?? mr.id)
        : []
      const head = `#${task.number ?? '?'} [${task.status}] ${task.title} · ${assignee}${protectedFields.length > 0 ? ` · 用户已编辑 ${protectedFields.join('/')}` : ''}${mrs.length > 0 ? ` · MR: ${mrs.join(', ')}` : ''}`
      return detail ? `${head}\n  description: ${clip(task.description, 220)}\n  result: ${clip(task.result, 160)}` : head
    })
  }

  /** Whether a user instruction is about the team task list at all. */
  isTaskIntent(text) {
    return TASK_INTENT.test(String(text ?? ''))
  }

  /**
   * Queue task-board maintenance after a user instruction. Only task-related
   * instructions qualify, and one session runs at most one maintenance turn
   * per debounce window; instructions arriving inside the window are batched
   * into the next run instead of being dropped.
   */
  requestCoordinatorTaskReview(team, session, text, sourceMessageId) {
    if (this.disposed) return { scheduled: false, reason: 'disposed' }
    const owner = this.taskBoardOwner(team, session)
    if (owner === null || !session.participantIds.includes(owner.id)) return { scheduled: false, reason: 'no owner' }
    // Codex members have no DSH team tool, so deterministic extraction remains
    // their task path.
    if (this.isSecurityReviewer(owner) || this.isCodexMember(owner)) return { scheduled: false, reason: 'owner cannot edit tasks' }
    const instruction = String(text ?? '')
    if (!this.isTaskIntent(instruction)) return { scheduled: false, reason: 'not a task instruction' }
    const key = `${team.id}\u0000${session.id}`
    const entry = this.maintenance.get(key) ?? { lastRunAt: 0, items: [], timer: null, running: null }
    this.maintenance.set(key, entry)
    entry.items.push({ text: clip(instruction, 1200), sourceMessageId, at: Date.now() })
    if (entry.items.length > MAINTENANCE_BATCH) entry.items.splice(0, entry.items.length - MAINTENANCE_BATCH)
    this.store.setMaintenancePending(team.id, session.id, entry.items)
    const wait = entry.lastRunAt + this.maintenanceIntervalMs - Date.now()
    if (entry.timer === null && entry.running === null) {
      entry.timer = setTimeout(() => {
        entry.timer = null
        void this.runTaskMaintenance(team.id, session.id)
      }, Math.max(0, wait))
      entry.timer.unref?.()
    }
    return { scheduled: true, delayMs: Math.max(0, wait), queued: entry.items.length }
  }

  /** Re-queue task instructions that were waiting for maintenance when the Host stopped. */
  rearmTaskMaintenance() {
    if (this.disposed) return 0
    let armed = 0
    for (const team of this.store.allTeams()) {
      for (const session of Object.values(team.sessions)) {
        const pending = Array.isArray(session.taskMaintenancePending) ? session.taskMaintenancePending : []
        if (pending.length === 0 || session.archived === true) continue
        const key = `${team.id}\u0000${session.id}`
        const entry = this.maintenance.get(key) ?? { lastRunAt: Number(session.taskBoardSession?.lastRunAt) || 0, items: [], timer: null, running: null }
        this.maintenance.set(key, entry)
        for (const item of pending) if (!entry.items.some((existing) => existing.at === item.at && existing.text === item.text)) entry.items.push({ ...item })
        entry.items = entry.items.slice(-MAINTENANCE_BATCH)
        if (entry.timer !== null || entry.running !== null) continue
        const wait = Math.max(0, entry.lastRunAt + this.maintenanceIntervalMs - Date.now())
        entry.timer = setTimeout(() => { entry.timer = null; void this.runTaskMaintenance(team.id, session.id) }, wait)
        entry.timer.unref?.()
        armed += 1
      }
    }
    return armed
  }

  /** Run one batched maintenance turn in the owner's board Session. */
  async runTaskMaintenance(teamId, sessionId) {
    const key = `${teamId}\u0000${sessionId}`
    const entry = this.maintenance.get(key)
    if (entry === undefined || this.disposed || entry.items.length === 0) return null
    const team = this.store.team(teamId)
    const session = team?.sessions?.[sessionId]
    const owner = session === undefined ? null : this.taskBoardOwner(team, session)
    if (team === null || team === undefined || session === undefined || owner === null || session.archived === true) {
      entry.items = []
      if (session !== undefined) this.store.setMaintenancePending(teamId, sessionId, [])
      return null
    }
    const items = entry.items.splice(0)
    this.store.setMaintenancePending(teamId, sessionId, [])
    entry.lastRunAt = Date.now()
    const last = items[items.length - 1]
    const context = this.taskContextForMessage(team, session, last.sourceMessageId, 8)
    const allowCreate = items.some((item) => this.explicitTeamTaskRequestText(item.text))
    const prompt = [
      '[Team task maintenance]',
      items.length === 1
        ? `The user just sent this instruction: ${JSON.stringify(items[0].text)}`
        : ['The user sent these instructions since the last maintenance:', ...items.map((item, index) => `${index + 1}. ${JSON.stringify(item.text)}`)].join('\n'),
      allowCreate
        ? 'The latest user instruction explicitly asks to create or record a team task-board item. You may create the minimum needed task-board item. Never create a task for a cluster job, local test, benchmark run, shell command, or an execution step.'
        : 'Task creation is NOT authorized for this instruction. Do not call createTask. Only update, merge or delete existing tasks. A task-board item may be created only when the user explicitly asks to add or record an item in the team task board; progress reports, execution requests, cluster jobs and local tests never qualify.',
      ...(context === '' ? [] : ['Recent conversation context:', context]),
      'Current task board:',
      ...(this.maintenanceBoardLines(team).length > 0 ? this.maintenanceBoardLines(team) : ['(empty)']),
      '',
      'Task-board policy: one bounded workstream/outcome is one task. User follow-ups, debugging, retries, corrections and execution details about an existing task belong in that task\'s description/result; do not create a new task for them. Before creating a task, inspect the current board and update/reuse an existing task when the workstream matches. Create a task only for a genuinely new deliverable. When several tasks describe the same workstream, merge them into one survivor with `mergeTasks` and remove only empty duplicates with `deleteTask`. When the user asks to record a member\'s current or ongoing work, treat it as an in-progress task: reuse/update the matching open task and keep its status `doing`; if no matching task exists, create one with `doing`, never as `todo`. Only use `review` when the work is already finished. Determine the assignee only from that member\'s own session messages, task history, or an explicit user statement; a shared workspace path or a `.agents/tmp` artifact is not ownership evidence. Never bypass a refused team-tool action through HTTP or curl. Every task description must carry a one- or two-line context summary so a short title like "把两个都提到 dev 上" is understandable on its own. Do not overwrite fields the user has edited, and never mark a task done: move it to review for the user to confirm. If a member reported a merge request, record it with `submitMR`; if one was merged, update it with `updateMR`. Your reply is not shown to anyone; keep it to one line.',
    ].join('\n')
    entry.running = this.promptBoard(team, session, owner, prompt)
      .catch((error) => {
        this.logger?.warn?.(`team task maintenance prompt failed: ${error instanceof Error ? error.message : String(error)}`)
        return null
      })
      .finally(() => {
        entry.running = null
        // Instructions that arrived while this run was starting get their own
        // run after the debounce window.
        if (entry.items.length > 0 && entry.timer === null && !this.disposed) {
          entry.timer = setTimeout(() => { entry.timer = null; void this.runTaskMaintenance(teamId, sessionId) }, this.maintenanceIntervalMs)
          entry.timer.unref?.()
        }
      })
    return entry.running
  }

  /** Ask the board owner to consolidate a fragmented task board once. */
  async consolidateTaskBoard(team, session) {
    if (this.disposed) return { ok: false, error: 'team runtime is disposed' }
    const coordinator = this.taskBoardOwner(team, session)
    if (coordinator === null || !session.participantIds.includes(coordinator.id)) return { ok: false, error: 'the session has no active coordinator' }
    if (this.isSecurityReviewer(coordinator) || this.isCodexMember(coordinator)) return { ok: false, error: 'the coordinator cannot edit the task board' }
    const tasks = team.taskOrder.map((id) => team.tasks[id]).filter(Boolean)
    const prompt = [
      '[Team task board consolidation]',
      'The user says the task board is too fragmented to maintain. Consolidate it now so each bounded workstream has one task.',
      'Rules:',
      '- Treat a task as a workstream/outcome, not a message or one debug step. Fold follow-up questions, debugging, retries and corrections into the existing task description/result.',
      '- Group clearly related tasks (same feature, same failure, same pipeline, same MR, or a sequence of retries/parameters of one effort) into one survivor with `mergeTasks`.',
      '- Preserve the most useful description, result, status and MR links in the survivor. Keep review/doing/todo statuses; never mark a task done.',
      '- Use `deleteTask` only for an empty duplicate after its content is preserved in the survivor. Do not delete tasks whose content is not represented elsewhere.',
      '- Do not create new tasks during this cleanup. Do not overwrite user-edited fields.',
      '- Keep one task per workstream and make every survivor description self-contained.',
      '',
      `Current task board (${tasks.length} tasks):`,
      ...(tasks.length > 0 ? this.maintenanceBoardLines(team, 200, true) : ['(empty)']),
      '',
      'Run the merge/delete operations through the `team` tool, then reply with a short summary of what was merged and the final count.',
    ].join('\n')
    try {
      const result = await this.promptBoard(team, session, coordinator, prompt)
      return { ok: true, coordinator: coordinator.name, result }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * The board owner's dedicated task-maintenance Session. It is separate from
   * the owner's main conversation so maintenance pays for a small context
   * (board + recent messages) instead of the whole work history, and it never
   * interrupts the owner's real work. Its id lives in
   * `session.taskBoardSession`; it is reset after a few turns because every
   * prompt carries the full board anyway.
   */
  async ensureBoardAgent(team, session, owner) {
    const agents = this.ctx.get('agents')
    if (agents === undefined || agents === null || typeof agents.create !== 'function') throw new Error('the native agents service is unavailable')
    const current = session.taskBoardSession ?? null
    const reusable = current !== null && current.memberId === owner.id && (Number(current.turns) || 0) < BOARD_RESET_TURNS
    if (reusable) {
      const live = agents.get?.(current.nativeSessionId)
      if (live !== undefined && live !== null) {
        this.indexBoardSession(team, session, current)
        return live
      }
      if (typeof agents.resume === 'function') {
        try {
          const handle = await agents.resume({ resumeSessionId: current.nativeSessionId, agentOptions: this.agentOptions(owner) ?? undefined, setup: this.boardSetup(team, owner) })
          if (handle?.agent !== undefined) {
            this.handles.set(`board\u0000${current.nativeSessionId}`, handle)
            this.indexBoardSession(team, session, current)
            return handle.agent
          }
        } catch (error) {
          this.logger?.warn?.(`team board session resume failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
    if (current !== null) await this.retireBoardSession(current.nativeSessionId)
    const options = this.agentOptions(owner)
    if (options === null) throw new Error(`member ${owner.name} has no model; set a provider and model first`)
    const nativeSessionId = `session-team-board-${randomUUID()}`
    const handle = await agents.create({
      sessionId: nativeSessionId,
      meta: { cwd: this.store.workspacePath(team, session) },
      agentOptions: options,
      setup: this.boardSetup(team, owner),
    })
    if (handle === undefined || handle === null || handle.agent === undefined) throw new Error('the native agent factory returned no agent')
    const record = { memberId: owner.id, nativeSessionId, turns: 0, createdAt: Date.now(), previousNativeSessionId: current?.nativeSessionId ?? null }
    this.store.setTaskBoardSession(team.id, session.id, record)
    // The native-session registry (when present) lists the board Session as a
    // secondary Session of its owner, so member/session retirement archives it.
    if (typeof this.store.registerNativeSession === 'function') {
      try {
        this.store.registerNativeSession(team.id, nativeSessionId, { memberId: owner.id, sessionId: session.id, threadId: null, role: 'secondary', origin: 'board', parentId: record.previousNativeSessionId })
      } catch (error) {
        this.logger?.warn?.(`team board session registration failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    this.handles.set(`board\u0000${nativeSessionId}`, handle)
    this.indexBoardSession(team, session, record)
    this.titleSession(nativeSessionId, `${team.name} / ${session.title} · ${owner.name} · 任务板`)
    return handle.agent
  }

  /** Release and archive a superseded board Session. */
  async retireBoardSession(nativeSessionId) {
    if (typeof nativeSessionId !== 'string' || nativeSessionId === '') return
    const key = `board\u0000${nativeSessionId}`
    const handle = this.handles.get(key)
    this.handles.delete(key)
    this.nativeIndex.delete(nativeSessionId)
    if (handle !== undefined) {
      try { await handle.dispose?.() } catch { /* already gone */ }
    }
    await this.archiveNative(nativeSessionId, 'team')
  }

  indexBoardSession(team, session, record) {
    if (typeof record?.nativeSessionId !== 'string' || record.nativeSessionId === '') return
    this.nativeIndex.set(record.nativeSessionId, { teamId: team.id, sessionId: session.id, memberId: record.memberId, threadId: null, board: true })
  }

  /** Board Sessions only need identity and the globally registered team tool. */
  boardSetup(team, owner) {
    return async (agentCtx) => {
      let systemPrompt
      try {
        systemPrompt = agentCtx?.systemPrompt ?? agentCtx?.get?.('systemPrompt')
      } catch {
        systemPrompt = undefined
      }
      if (systemPrompt === undefined || systemPrompt === null || typeof systemPrompt.context !== 'function') return
      this.registerPromptEntry(systemPrompt, 'context', {
        name: 'dsh-team:board-identity',
        order: 449,
        required: true,
        text: () => `[You are team member "${owner.name}" of team "${team.name}", working in your dedicated task-board Session. Only maintain the team task board with the "team" tool; do not do project work here. Attribute work to a member only from that member's own session messages, task history, or an explicit user statement: shared workspace paths and .agents/tmp artifacts are not ownership evidence. Never bypass a refused team-tool action through HTTP or curl. Replies in this Session are never shown to anyone.]`,
      })
    }
  }

  /** Send one maintenance prompt to the owner's board Session. */
  async promptBoard(team, session, owner, text) {
    const controller = this.ctx.get('sessionController')
    if (controller === undefined || controller === null || typeof controller.prompt !== 'function') throw new Error('the native session controller is unavailable')
    const agent = await this.ensureBoardAgent(team, session, owner)
    const record = session.taskBoardSession
    if (record !== undefined && record !== null) this.store.setTaskBoardSession(team.id, session.id, { ...record, turns: (Number(record.turns) || 0) + 1, lastRunAt: Date.now() })
    await controller.prompt({
      requestId: `team-board-${randomUUID()}`,
      sessionId: agent.id,
      mode: 'steer',
      content: [{ type: 'text', text }],
    }, new AbortController().signal)
    return { ok: true, nativeSessionId: agent.id }
  }

  /**
   * Member names explicitly addressed as `@name` in a message. The composer
   * parses mentions before sending, but member-authored messages (notably
   * Codex output) can contain them too; those need the same delivery path.
   */
  mentionedParticipants(team, session, source, text) {
    if (!text?.includes('@')) return []
    const mentions = memberDirectory(Object.values(team.members)).mentions(text)
    const ids = new Set(mentions.filter((match) => !match.all && match.member).map((match) => match.member.id))
    return session.participantIds
      .filter((id) => ids.has(id) && id !== source?.id && !this.isSecurityReviewer(team.members[id]))
      .map((id) => team.members[id])
  }

  /**
   * Deliver an explicit mention in a member message to its target. This is a
   * visible delivery with the source message as its anchor: the target sees
   * the source name and a running native or Codex target is steered instead of
   * starting a competing turn. Task review is skipped because this is not a
   * new user request to the coordinator.
   */
  deliverMemberMentions(team, session, source, text, threadId, message) {
    if (message === null || message === undefined || source === null || source === undefined) return
    const targets = this.mentionedParticipants(team, session, source, text)
    if (targets.length === 0) return
    this.store.setMessageDelivery(team.id, session.id, message.id, {
      memberIds: [],
      pendingIds: targets.map((target) => target.id),
      failedIds: [],
      steeredIds: [],
      at: Date.now(),
    })
    const promptText = `[Team message from ${source.name ?? source.id}]\n${text}`
    void this.deliverToTargets(team, session, targets, promptText, {
      threadId,
      visible: true,
      visibleMessage: message,
      senderMember: source,
      skipTaskReview: true,
    }).catch((error) => {
      this.logger?.warn?.(`team mention delivery failed: ${error instanceof Error ? error.message : String(error)}`)
    })
  }

  /**
   * Append a user message and deliver it to every target.
   *
   * Delivery runs per member through an ordered queue, members in parallel,
   * and the visible message's `delivery` moves each target from `pendingIds`
   * to `memberIds`/`steeredIds`/`failedIds` as it lands. With
   * `options.background` the call returns right after the append with
   * `{pending: true, delivery}`; the HTTP send uses this so reopening a cold
   * Session never holds the composer.
   */
  async sendFromUser(team, session, targetsInput, text, options = {}) {
    if (text.trim().length === 0) throw new Error('message is empty')
    const targets = [...new Map(
      (Array.isArray(targetsInput) ? targetsInput : [targetsInput])
        .filter((target) => target !== null && target !== undefined)
        .map((target) => [target.id, target]),
    ).values()]
    for (const target of targets) {
      if (!session.participantIds.includes(target.id)) throw new Error(`${target.name} is not a participant in this session`)
      if (this.isSecurityReviewer(target)) throw new Error(`${target.name} only handles approval requests, not team chat`)
    }
    const threadId = typeof options.threadId === 'string' && options.threadId.length > 0 ? options.threadId : null
    if (threadId !== null && this.store.thread(team.id, session.id, threadId) === null) throw new Error('thread not found')
    const visible = options.hidden !== true
    // The default conversation uses the member's default native Session. Only
    // an explicit thread gets a thread-scoped Session.
    let visibleMessage = null
    if (visible) {
      // Background scripts can identify the member that launched them. Such a
      // report is a member-authored message, not a human prompt, so the feed
      // must not attribute it to the user.
      const sender = options.senderMember ?? null
      const visibleText = sender === null
        ? text
        : text.replace(/^\[[^\]\n]*(?:后台脚本自动报告|自动报告|automated report)[^\]\n]*\]\s*/iu, '')
      visibleMessage = this.store.appendMessage(team.id, session.id, {
        role: sender === null ? 'user' : 'member',
        memberId: sender === null ? (targets.length === 1 ? targets[0].id : null) : sender.id,
        name: sender === null ? 'user' : sender.name,
        text: visibleText,
        ...(threadId === null ? {} : { threadId }),
      })
      this.store.setMessageDelivery(team.id, session.id, visibleMessage.id, { memberIds: [], pendingIds: targets.map((target) => target.id), failedIds: [], steeredIds: [], at: Date.now() })
      if (sender) this.followUps.report(team, session, sender, visibleMessage)
      if (options.deferNotify !== true) this.notify()
    }
    const delivery = this.deliverToTargets(team, session, targets, text, { ...options, threadId, visible, visibleMessage })
    if (options.background === true) {
      delivery.catch(() => {})
      return { ok: true, pending: true, members: targets.map((target) => target.name), threadId, messageId: visibleMessage?.id ?? null, message: visibleMessage, delivery }
    }
    return delivery
  }

  async deliverToTargets(team, session, targets, text, options) {
    const { threadId, visible, visibleMessage } = options
    const thread = threadId === null ? null : this.store.thread(team.id, session.id, threadId)
    const threadRoot = thread?.rootMessageId === null || thread?.rootMessageId === undefined
      ? null
      : session.messages.find((message) => message.id === thread.rootMessageId) ?? null
    const outcomes = new Map()
    const record = (target, outcome) => {
      outcomes.set(target.id, outcome)
      if (visibleMessage === null) return
      const ids = (kind) => targets.filter((entry) => outcomes.get(entry.id)?.kind === kind || (kind === 'sent' && outcomes.get(entry.id)?.kind === 'steered')).map((entry) => entry.id)
      this.store.setMessageDelivery(team.id, session.id, visibleMessage.id, {
        memberIds: ids('sent'),
        steeredIds: ids('steered'),
        failedIds: ids('failed'),
        pendingIds: targets.filter((entry) => !outcomes.has(entry.id)).map((entry) => entry.id),
        at: Date.now(),
      })
      this.notify()
    }
    const deliverOne = async (target) => {
      try {
        this.assertCellLive(team, session, target)
        if (options.fresh === true) await this.resetMemberSessions(team, session, target)
        this.memberThread.set(cellKey(team.id, session.id, target.id), threadId)
        const taskContext = visible ? this.taskContextFor(team, text, target) : ''
        const promptText = taskContext === '' ? text : `${taskContext}\n\n${text}`
        const steered = visible && this.memberRunningInSession(team, session, target)
        await this.prompt(team, session, target, promptText, {
          displayText: text,
          threadId,
          threadRootText: threadRoot?.text ?? '',
          messageId: visibleMessage?.id ?? null,
          senderMember: options.senderMember ?? null,
          steered,
          ...(visible ? { steer: true } : {}),
          ...(options.quiet !== undefined ? { quiet: options.quiet } : {}),
          ...(visible ? {} : { keepInstruction: true }),
        })
        record(target, { kind: steered ? 'steered' : 'sent' })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        record(target, { kind: 'failed', error: message })
        if (visible) {
          this.store.appendMessage(team.id, session.id, {
            role: 'system', memberId: target.id, name: target.name, text: `send failed: ${message}`, threadId,
          })
        }
      }
    }
    // One ordered queue per member cell keeps consecutive sends to the same
    // member in order while different members are reached in parallel.
    await Promise.all(targets.map((target) => {
      const key = cellKey(team.id, session.id, target.id)
      const previous = this.deliveryQueues.get(key) ?? Promise.resolve()
      const run = previous.then(() => deliverOne(target))
      this.deliveryQueues.set(key, run)
      return run.finally(() => { if (this.deliveryQueues.get(key) === run) this.deliveryQueues.delete(key) })
    }))
    const sent = targets.filter((target) => outcomes.get(target.id)?.kind !== 'failed')
    const errors = targets.filter((target) => outcomes.get(target.id)?.kind === 'failed').map((target) => ({ member: target.name, error: outcomes.get(target.id).error }))
    if (visible && sent.length > 0 && visibleMessage !== null && options.skipTaskReview !== true) {
      this.requestCoordinatorTaskReview(team, session, text, visibleMessage.id)
    }
    this.notify()
    if (sent.length === 0) throw new Error(errors[0]?.error ?? 'no participant accepted the message')
    return { ok: true, members: sent.map((target) => target.name), threadId, ...(errors.length > 0 ? { errors } : {}) }
  }

  async askMember(team, session, caller, target, text, signal, options = {}) {
    if (caller.id === target.id) throw new Error('a member cannot ask itself')
    if (this.isSecurityReviewer(target)) throw new Error(`${target.name} only handles approval requests, not team chat`)
    if (!session.participantIds.includes(target.id)) throw new Error(`${target.name} is not a participant in this session`)
    const threadId = options.threadIdOverride !== undefined
      ? options.threadIdOverride
      : (this.memberThread.get(cellKey(team.id, session.id, caller.id)) ?? null)
    const key = cellKey(team.id, session.id, target.id, threadId)
    const previous = this.askQueues.get(key) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(() => this.#askNow(team, session, caller, target, text, signal, options))
    const tracked = next.catch(() => {})
    this.askQueues.set(key, tracked)
    try {
      return await next
    } finally {
      if (this.askQueues.get(key) === tracked) this.askQueues.delete(key)
    }
  }

  async #askNow(team, session, caller, target, text, signal, options = {}) {
    if (this.disposed) throw new Error('team runtime is shutting down')
    const threadId = options.threadIdOverride !== undefined
      ? options.threadIdOverride
      : (this.memberThread.get(cellKey(team.id, session.id, caller.id)) ?? null)
    const key = cellKey(team.id, session.id, target.id, threadId)
    // The request id ties the waiter to the exact prompt: a busy target splices
    // the message into its running turn, which emits no new turn/start.
    const requestId = `team-ask-${randomUUID()}`
    const waiter = { text: '', sawTurnStart: false, resolve: null, reject: null, requestId, returningToLeader: options.returningToLeader === true && options.wait !== false }
    const result = new Promise((resolve, reject) => {
      waiter.resolve = resolve
      waiter.reject = reject
    })
    this.waiters.set(key, waiter)
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : this.askTimeoutMs
    const timer = setTimeout(() => {
      if (this.waiters.get(key) === waiter) {
        this.waiters.delete(key)
        // A visible ask keeps running: the reply still lands in the team feed,
        // so the caller can continue instead of blocking on a long turn.
        if (options.hidden === true) waiter.reject(new Error(`member ${target.name} did not finish within the wait window`))
        else waiter.resolve({ text: '', pending: true, member: { id: target.id, name: target.name } })
      }
    }, timeoutMs)
    timer.unref?.()
    const abort = () => {
      if (this.waiters.get(key) === waiter) {
        this.waiters.delete(key)
        waiter.reject(new Error('member wait was cancelled'))
      }
    }
    if (signal !== undefined && signal !== null) {
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort, { once: true })
    }
    let receipt
    try {
      if (options.hidden !== true) {
        const message = this.store.appendMessage(team.id, session.id, { role: 'user', memberId: target.id, name: caller.name, text: `[to ${target.name}] ${text}`, threadId })
        receipt = this.followUps.pendingAsk(team, session, caller, target, message, requestId, options.ref)
        this.notify()
      }
      this.memberThread.set(cellKey(team.id, session.id, target.id), threadId)
      await this.prompt(team, session, target, text, {
        displayText: text,
        threadId,
        hidden: options.hidden === true,
        requestId,
        senderMember: options.hidden !== true ? caller : null,
        steer: true,
      })
      this.followUps.ack(team, receipt, 'delivered')
      if (options.wait === false && this.waiters.get(key) === waiter) {
        waiter.resolve({ text: '', pending: true, member: { id: target.id, name: target.name } })
      }
      return await result
    } catch (error) {
      if (receipt?.status === 'sending') this.followUps.ack(team, receipt, 'failed')
      if (this.waiters.get(key) === waiter) this.waiters.delete(key)
      throw error
    } finally {
      clearTimeout(timer)
      if (signal !== undefined && signal !== null && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', abort)
      if (this.waiters.get(key) === waiter) this.waiters.delete(key)
    }
  }

  /** Append one visible run-failure system message, coalescing retry bursts. */
  appendRunFailure(team, session, member, threadId, message) {
    const at = Date.now()
    if (member.lastFailureText === message && at - (Number(member.lastFailureAt) || 0) < 5000) return
    member.lastFailureText = message
    member.lastFailureAt = at
    const failure = this.store.appendMessage(team.id, session.id, {
      role: 'system',
      memberId: member.id,
      name: member.name,
      text: `本轮运行失败：${message}`,
      threadId,
      error: true,
    })
    this.followUps.report(team, session, member, failure)
    const apiError = /(?:upstream|api|http|status|quota|limit|rate|auth|key|401|403|429|5\d\d|4\d\d)/iu.test(message)
    this.recordSupervisorAlert(team, session, member, apiError ? 'api_error' : 'abnormal_exit', message)
    this.notify()
  }

  onSessionEvent(session, event) {
    const sessionId = session?.id
    if (isReviewSession(sessionId)) return this.reviews.observe(session, event)
    if (typeof sessionId !== 'string') return
    const entry = this.membershipForNative(sessionId)
    if (entry === null) {
      if (this.adoptForkFromEvent(session)) this.onSessionEvent(session, event)
      return
    }
    // Board Sessions are Host plumbing: no feed, memory, model sync or health.
    if (entry.board === true) return
    if (event?.type === 'user/message') this.captureFirstMessageId(entry.team, sessionId, event)
    if (entry.role === 'secondary') return this.onSecondarySessionEvent(entry, sessionId, event)
    const { team, session: teamSession, member, threadId } = entry
    const reviewer = this.isSecurityReviewer(member)
    if (reviewer) this.reviews.observe(session, event)
    const native = this.nativeState.get(sessionId) ?? { running: false, status: 'idle', lastText: '', lastAt: 0 }
    const key = cellKey(team.id, teamSession.id, member.id, threadId)
    const type = event?.type
    if (['turn/start', 'turn/end', 'turn/error', 'session.error'].includes(type)) this.reviewCalls.delete(sessionId)
    const quietTurn = this.quietTurns.get(sessionId)
    if (type === 'turn/start' && quietTurn?.state === 'pending') quietTurn.state = 'active'
    const quiet = quietTurn?.state === 'active'
    // Approval reviewer turns stay in sec's native Session and audit log; they
    // never post replies, alerts, memory or follow-ups into team chat.
    const suppressed = quiet || reviewer
    if (type === 'turn/end' && quiet) this.quietTurns.delete(sessionId)
    if (type === 'agent/inbox/spliced') {
      const waiter = this.waiters.get(key)
      const inserted = Array.isArray(event?.data?.inserted) ? event.data.inserted : []
      for (const item of inserted) this.followUps.accepted(team, teamSession, member, threadId, item?.source?.rpcId)
      if (waiter !== undefined && waiter.sawTurnStart !== true && inserted.some((item) => item?.source?.rpcId === waiter.requestId)) {
        waiter.sawTurnStart = true
        waiter.text = ''
      }
      return
    }
    // Provider retries are the event-level liveness signal that replaced the
    // periodic hello: a retry streak without output means the API is failing.
    if (type === 'llm/retry') {
      const now = Date.now()
      const previous = native.retry
      const count = previous !== undefined && now - previous.at < RETRY_WINDOW_MS ? previous.count + 1 : 1
      this.nativeState.set(sessionId, { ...native, retry: { count, at: now } })
      if (count === RETRY_STREAK) this.notify()
      return
    }
    // A model picked in the native session is a member-level route change in the
    // team; keep the member editor in sync so the next prompt uses the same
    // provider/model/effort.
    if (type === 'model/selection') {
      // Only the routed default Session speaks for the member: a thread or
      // secondary Session switching models must not rewrite the member route.
      if (entry.role !== 'primary') return
      const selection = event?.data ?? {}
      const provider = typeof selection.provider === 'string' ? selection.provider.trim() : ''
      const model = typeof selection.model === 'string' ? selection.model.trim() : ''
      if (provider !== '' && model !== '') {
        // A selection without an effort keeps the member's configured effort.
        const effort = typeof selection.reasoningEffort === 'string' && selection.reasoningEffort.trim() !== ''
          ? selection.reasoningEffort.trim()
          : (member.reasoningEffort ?? '')
        if (member.provider !== provider || member.model !== model || (member.reasoningEffort ?? '') !== effort) {
          this.store.updateMember(team.id, member.id, { provider, model, reasoningEffort: effort })
          this.notify()
        }
      }
      return
    }
    if (type === 'turn/end') {
      this.foregroundBashCalls.delete(sessionId)
      this.clearRunningSession(team, teamSession, member, threadId)
      for (const pending of [...this.pendingApprovals.values()]) {
        if (pending.nativeSessionId === sessionId) {
          this.settleApproval(pending.id, 'cancelled')
        }
      }
    }
    if ((type === 'tool/result' || type === 'assistant/message' || type === 'turn/start' || type === 'turn/end')
      && !this.pendingApprovalForCell(team.id, teamSession.id, member.id, true)) {
      this.clearNotification(team.id, teamSession.id, member.id, ['approval'])
    }
    if (type === 'turn/start') {
      this.followUps.accepted(team, teamSession, member, threadId, native.askRequestId)
      this.stoppedNative.delete(sessionId)
      this.clearNotification(team.id, teamSession.id, member.id, ['completed'])
      const waiter = this.waiters.get(key)
      if (waiter !== undefined) {
        waiter.sawTurnStart = true
        waiter.text = ''
      }
      this.nativeState.set(sessionId, {
        ...native,
        askRequestId: null,
        running: true,
        status: 'running',
        lastText: '',
        activity: appendActivity(native.activity, { kind: 'status', text: 'turn started', turn: Number(event?.data?.turn) || 0, at: Date.now() }),
      })
      this.notify()
      return
    }
    if (type === 'assistant/message') {
      const text = messageText(event)
      const thinking = reasoningText(event)
      if (text.trim().length === 0 && thinking.trim().length === 0) return
      let activity = native.activity
      if (thinking.trim().length > 0) activity = appendActivity(activity, { kind: 'thinking', text: clip(thinking, 3000), at: Date.now() })
      if (text.trim().length > 0) activity = appendActivity(activity, { kind: 'assistant', text: clip(text, 3000), at: Date.now() })
      const next = {
        ...native,
        ...(text.trim().length === 0 || quiet
          ? {}
          : { lastText: clip(`${native.lastText === '' || native.lastText === undefined ? '' : `${native.lastText}\n\n`}${text}`, TURN_TEXT_LIMIT), lastAt: Date.now() }),
        activity,
        retry: undefined,
      }
      this.nativeState.set(sessionId, next)
      const waiter = this.waiters.get(key)
      if (waiter !== undefined && waiter.sawTurnStart === true) waiter.text = text
      this.notify()
      return
    }
    if (type === 'tool/call') {
      const toolName = String(event?.data?.name ?? 'tool')
      const callId = String(event?.data?.callId ?? '')
      if (toolName === 'bash' && callId !== '') {
        let isBackground = false
        try {
          const parsed = typeof event?.data?.arguments === 'string'
            ? JSON.parse(event.data.arguments)
            : event?.data?.arguments
          isBackground = parsed?.run_in_background === true
        } catch {
          isBackground = false
        }
        if (!isBackground) {
          let calls = this.foregroundBashCalls.get(sessionId)
          if (calls === undefined) {
            calls = new Set()
            this.foregroundBashCalls.set(sessionId, calls)
          }
          calls.add(callId)
        }
      }
      if (toolName === 'ask_user_question' && callId !== '') {
        let pending = this.pendingQuestions.get(sessionId)
        if (pending === undefined) {
          pending = new Set()
          this.pendingQuestions.set(sessionId, pending)
        }
        pending.add(callId)
        this.setNotification(team.id, teamSession.id, member, 'approval')
      }
      if (callId) {
        let calls = this.reviewCalls.get(sessionId)
        if (!calls) {
          calls = new Map()
          this.reviewCalls.set(sessionId, calls)
        }
        const workspace = this.store.workspacePath(team, teamSession)
        const facts = collectReviewFacts(this.ctx, session, toolName, event.data.arguments, workspace, team.workspaces)
        calls.set(callId, calls.has(callId) ? null : {
          tool: toolName, teamId: team.id, sessionId: teamSession.id, memberId: member.id, workspace, facts,
        })
      }
      const item = {
        kind: 'tool',
        name: toolName,
        text: clip(event?.data?.arguments ?? '', 500),
        callId,
        at: Date.now(),
      }
      this.nativeState.set(sessionId, { ...native, activity: appendActivity(native.activity, item) })
      this.notify()
      return
    }
    if (type === 'job/registered') {
      const jobId = typeof event?.data?.jobId === 'string' ? event.data.jobId : ''
      const callId = typeof event?.data?.toolCall?.callId === 'string' ? event.data.toolCall.callId : ''
      if (jobId !== '' && callId !== '') {
        this.jobToolCalls.set(jobId, { sessionId, callId })
        if (this.jobToolCalls.size > 2000) {
          const oldest = this.jobToolCalls.keys().next().value
          if (oldest !== undefined) this.jobToolCalls.delete(oldest)
        }
      }
      return
    }
    if (type === 'job/settled') {
      const jobId = typeof event?.data?.jobId === 'string' ? event.data.jobId : ''
      if (jobId !== '') this.jobToolCalls.delete(jobId)
      return
    }
    if (type === 'tool/result') {
      const callId = String(event?.data?.callId ?? event?.data?.message?.source?.callId ?? event?.data?.message?.toolCallId ?? '')
      if (callId !== '') {
        const reviewed = this.reviewCalls.get(sessionId)
        if (reviewed?.delete(callId) && !reviewed.size) this.reviewCalls.delete(sessionId)
        const calls = this.foregroundBashCalls.get(sessionId)
        if (calls !== undefined && calls.delete(callId) && calls.size === 0) {
          this.foregroundBashCalls.delete(sessionId)
        }
      }
      const pending = this.pendingQuestions.get(sessionId)
      if (pending !== undefined && pending.delete(callId)) {
        if (pending.size === 0) this.pendingQuestions.delete(sessionId)
        this.clearNotification(team.id, teamSession.id, member.id, ['approval'])
      }
      for (const question of [...this.pendingQuestionRequests.values()]) {
        if (question.nativeSessionId === sessionId && question.waitCallId !== null && question.waitCallId === callId) {
          // The tool call has already returned; this team card can no longer
          // answer it. Late replies are handled by the native question flow.
          this.settleQuestion(question.id, { answers: [] })
        }
      }
      const item = {
        kind: 'tool-result',
        text: clip(messageText(event), 1000),
        callId: String(event?.data?.callId ?? ''),
        error: event?.data?.error !== undefined || event?.data?.message?.isError === true,
        at: Date.now(),
      }
      this.nativeState.set(sessionId, { ...native, activity: appendActivity(native.activity, item) })
      this.notify()
      return
    }
    if (type === 'turn/end') {
      const turn = Number(event?.data?.turn) || 0
      const text = native.lastText
      const reason = event?.data?.reason?.kind
      // Core-native Stop and LLM/API failures both leave a turn that the next
      // primary-button press can retry; remember that even when the turn was
      // stopped from the native window rather than the team panel.
      if (reason === 'aborted' || reason === 'error') this.stoppedNative.add(sessionId)
      if (!suppressed && (reason === 'completed' || reason === 'max-tokens')) {
        this.setNotification(team.id, teamSession.id, member, 'completed')
        const item = this.notifications.get(team.id)?.get(this.notificationKey(teamSession.id, member.id))
        if (item !== undefined) item.nativeSessionId = sessionId
      }
      const stopped = this.stoppedNative.has(sessionId)
      const failed = reason === 'error'
      const failure = failed ? failureText(event) : ''
      const next = {
        ...native,
        running: false,
        status: failed ? 'error' : stopped ? 'stopped' : 'idle',
        ...(failed ? { lastText: failure } : {}),
        activity: appendActivity(native.activity, { kind: 'status', text: failed ? 'turn failed' : stopped ? 'turn stopped' : 'turn completed', turn, at: Date.now() }),
      }
      this.nativeState.set(sessionId, next)
      if (failed && !suppressed && failure !== '') this.appendRunFailure(team, teamSession, member, threadId, failure)
      // A failed probe still says something about the provider; keep it out of
      // the feed but visible to supervision.
      else if (failed && quiet && failure !== '') this.recordSupervisorAlert(team, teamSession, member, 'api_error', failure)
      // A host-driven interruption is not a provider failure, and restarting the
      // host must not page the lead for every member: keep it panel-only.
      if (reason === 'interrupted' && !suppressed) this.recordSupervisorAlert(team, teamSession, member, 'abnormal_exit', 'the member turn was interrupted before completion', { notify: false })
      if (!failed && (reason === 'completed' || reason === 'max-tokens')) {
        // A completed turn is the member's recovery signal, so any earlier
        // supervisor alert for this member is withdrawn across session/model switches.
        this.markMemberRecovered(team, member)
      }
      const marker = `${teamSession.id}:${turn}:${member.id}:${teamSession.messages.length}`
      const lastCommitted = this.cellLastCommittedMarker.get(key) ?? member.lastCommittedMarker
      if (!suppressed && text.trim().length > 0 && marker !== lastCommitted && !(member.id === team.leaderId && text.trim() === '[follow-up recorded]')) {
        const message = this.store.appendMessage(team.id, teamSession.id, { role: 'member', memberId: member.id, name: member.name, text, threadId, nativeSessionId: sessionId })
        try {
          appendTurnMemory(this.dataDir, team.id, member, `[${teamSession.title}] ${this.cellUserText(team, teamSession, member, threadId)}`, text, teamSession.id, { filter: true })
        } catch (error) {
          this.logger?.warn?.(`team memory append failed: ${error instanceof Error ? error.message : String(error)}`)
        }
        this.cellLastCommittedMarker.set(key, marker)
        member.lastCommittedMarker = marker
        this.completeTasksFromMemberMessage(team, member, text, teamSession)
        this.captureMergeRequests(team, teamSession, member, text)
        if (!failed) this.deliverMemberMentions(team, teamSession, member, text, threadId, message)
        const recipient = this.waiters.get(key)
        if (!failed && !stopped) this.followUps.report(team, teamSession, member, message, recipient?.sawTurnStart && recipient.returningToLeader)
      }
      const waiter = this.waiters.get(key)
      if (waiter !== undefined && waiter.sawTurnStart === true) {
        this.waiters.delete(key)
        waiter.resolve({ text, member: { id: member.id, name: member.name } })
      }
      this.notify()
      return
    }
    if (type === 'session.error' || type === 'turn/error') {
      this.foregroundBashCalls.delete(sessionId)
      const message = failureText(event)
      // An LLM/API failure is resumable just like a user stop: the next send
      // button press should retry the interrupted turn instead of appending a
      // new user message.
      this.stoppedNative.add(sessionId)
      if (quiet) this.quietTurns.delete(sessionId)
      this.nativeState.set(sessionId, {
        ...native,
        running: false,
        status: 'error',
        lastText: message,
        activity: appendActivity(native.activity, { kind: 'error', text: message, at: Date.now() }),
      })
      if (!suppressed) this.appendRunFailure(team, teamSession, member, threadId, message)
      const waiter = this.waiters.get(key)
      if (waiter !== undefined) {
        this.waiters.delete(key)
        waiter.reject(new Error(message))
      }
      this.notify()
    }
  }

  /**
   * Compact native Session transcript for the team UI. SessionQuery reads the
   * durable log across reloads; the in-memory activity list is the fallback
   * while a session is running but not yet flushed.
   */
  async withColdTranscriptSlot(task) {
    if (this.coldTranscriptActive >= COLD_TRANSCRIPT_MAX_CONCURRENCY) {
      await new Promise((resolveSlot) => { this.coldTranscriptWaiters.push(resolveSlot) })
    }
    this.coldTranscriptActive += 1
    try {
      return await task()
    } finally {
      this.coldTranscriptActive -= 1
      const next = this.coldTranscriptWaiters.shift()
      if (next !== undefined) next()
    }
  }

  async readColdTranscriptItems(nativeSessionId, wanted) {
    const existing = this.transcriptInFlight.get(nativeSessionId)
    if (existing !== undefined && existing.wanted >= wanted) return existing.promise
    const fetchLimit = Math.max(wanted, 80)
    const promise = this.withColdTranscriptSlot(async () => {
      let items = null
      let exhausted = false
      try {
        const tail = await readColdSessionLogTail(nativeSessionId, fetchLimit)
        if (tail !== null) {
          items = tail.items
          exhausted = tail.exhausted
        }
      } catch (error) {
        this.logger?.warn?.(`team transcript tail file read failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      if (items === null) {
        let events = []
        try {
          const query = this.ctx.get('sessionQuery')
          if (query !== undefined && query !== null && typeof query.readSession === 'function') {
            const snapshot = await query.readSession(nativeSessionId)
            if (Array.isArray(snapshot?.events)) events = snapshot.events
          }
        } catch (error) {
          this.logger?.warn?.(`team transcript read failed: ${error instanceof Error ? error.message : String(error)}`)
        }
        items = tailTranscriptItems(events, fetchLimit)
        exhausted = true
      }
      if (this.transcriptCache.size >= COLD_TRANSCRIPT_MAX_CACHE && !this.transcriptCache.has(nativeSessionId)) {
        const oldest = this.transcriptCache.keys().next().value
        if (oldest !== undefined) this.transcriptCache.delete(oldest)
      }
      this.transcriptCache.set(nativeSessionId, { at: Date.now(), items, wanted: fetchLimit, exhausted })
      return items
    }).finally(() => {
      if (this.transcriptInFlight.get(nativeSessionId)?.promise === promise) {
        this.transcriptInFlight.delete(nativeSessionId)
      }
    })
    this.transcriptInFlight.set(nativeSessionId, { wanted: fetchLimit, promise })
    return promise
  }

  async nativeTranscript(team, session, member, limit = 80) {
    if (this.isSecurityReviewer(member)) {
      return {
        ok: true,
        nativeSessionId: this.securityReviewerNativeSessionId(team, session, member),
        items: this.securityTranscript(team, session, member, limit),
      }
    }
    if (this.isCodexMember(member)) {
      return { ok: true, nativeSessionId: null, items: this.codexTranscript(team, session, member, limit, null) }
    }
    const nativeSessionId = this.nativeSessionId(team, session, member)
    if (nativeSessionId === null) return { ok: true, nativeSessionId: null, items: [] }
    const wanted = Math.max(1, Math.min(200, limit))
    // The progress panel polls this every 5 s. A durable `readSession` copies
    // and re-validates the whole log (see the teamTurnEnd note above), so an
    // attached Session is read from its already frozen in-memory snapshot: the
    // full snapshot array is cached by Session and the scan stops after the
    // wanted number of items, so the cost follows the tail, not the log size.
    let items = null
    try {
      const live = this.ctx.get('agents')?.get?.(nativeSessionId)?.session
        ?? this.ctx.get('sessions')?.get?.(nativeSessionId)
      if (live !== undefined && live !== null && typeof live.snapshotEvents === 'function') {
        items = tailTranscriptItems(live.snapshotEvents(), wanted)
        // A cold transcript read below cannot describe a Session that has since
        // gone live; drop it rather than serve it if the Session goes cold again.
        this.transcriptCache.delete(nativeSessionId)
      }
    } catch (error) {
      this.logger?.warn?.(`team transcript tail failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (items === null) {
      // A cold Session cannot change under a running Host (it only appends once
      // attached), so the tail read below is cached and deduplicated across
      // concurrent progress polls without calling query.readSession().
      const cached = this.transcriptCache.get(nativeSessionId)
      if (cached !== undefined && Date.now() - cached.at < COLD_TRANSCRIPT_TTL_MS && (cached.wanted >= wanted || cached.exhausted)) {
        items = cached.items.slice(-wanted)
      }
    }
    if (items === null) {
      const loaded = await this.readColdTranscriptItems(nativeSessionId, wanted)
      items = loaded.slice(-wanted)
    }
    if (items.length === 0) {
      const state = this.nativeState.get(nativeSessionId)
      for (const item of Array.isArray(state?.activity) ? state.activity : []) items.push(item)
      items = items.slice(-wanted)
    }
    return { ok: true, nativeSessionId, items }
  }

  participantState(team, session, member) {
    if (this.isCodexMember(member)) {
      const state = this.codexMemberState(team, session, member, null)
      return { status: state.status, running: state.running === true, lastText: state.lastText ?? '', lastAt: state.lastAt ?? 0, activity: Array.isArray(state.activity) ? state.activity : [], nativeSessionId: null }
    }
    const nativeId = this.nativeSessionId(team, session, member)
    if (nativeId === null) return { status: 'new', running: false, lastText: '', lastAt: 0, nativeSessionId: null }
    const live = this.ctx.get('agents')?.get?.(nativeId)
    const state = this.nativeState.get(nativeId)
    if (this.stoppedNative.has(nativeId)) {
      return { status: state?.status === 'error' ? 'error' : 'stopped', running: false, lastText: state?.lastText ?? '', lastAt: state?.lastAt ?? 0, activity: Array.isArray(state?.activity) ? state.activity : [], nativeSessionId: nativeId }
    }
    if (state !== undefined) {
      return { status: state.status, running: state.running === true, lastText: state.lastText, lastAt: state.lastAt, activity: Array.isArray(state.activity) ? state.activity : [], nativeSessionId: nativeId }
    }
    if (live !== undefined && live !== null) return { status: live.status === 'running' ? 'running' : 'idle', running: live.status === 'running', lastText: '', lastAt: 0, nativeSessionId: nativeId }
    return { status: 'offline', running: false, lastText: '', lastAt: 0, nativeSessionId: nativeId }
  }

  /** Latest visible activity attributed to a member, plus native turn activity. */
  memberLastActivity(team, session, member, nativeSessionId = null) {
    let last = this.lastMessageAtByMember(session).get(member.id) ?? 0
    const native = nativeSessionId === null ? null : this.nativeState.get(nativeSessionId)
    if (native !== null && native !== undefined) {
      last = Math.max(last, Number(native.lastAt) || 0)
      for (const item of Array.isArray(native.activity) ? native.activity : []) last = Math.max(last, Number(item.at) || 0)
    }
    return last
  }

  /**
   * Latest feed message time per member of one team session. A snapshot asks
   * this several times per member; the scan runs once per feed change.
   */
  lastMessageAtByMember(session) {
    const messages = Array.isArray(session?.messages) ? session.messages : []
    const stamp = `${messages.length}:${messages[messages.length - 1]?.id ?? ''}`
    const cached = this.activityCache.get(session?.id)
    if (cached !== undefined && cached.stamp === stamp) return cached.byMember
    const byMember = new Map()
    for (const message of messages) {
      if (typeof message?.memberId !== 'string') continue
      const at = Number(message.at) || 0
      if (at > (byMember.get(message.memberId) ?? 0)) byMember.set(message.memberId, at)
    }
    if (typeof session?.id === 'string') this.activityCache.set(session.id, { stamp, byMember })
    return byMember
  }

  /** Per-thread feed summaries of one team session, rebuilt only when the feed changes. */
  threadFeedIndex(session) {
    const messages = Array.isArray(session?.messages) ? session.messages : []
    const threadIds = Object.keys(session?.threads ?? {})
    const stamp = `${messages.length}:${messages[messages.length - 1]?.id ?? ''}:${threadIds.join(',')}`
    const cached = this.threadCache.get(session?.id)
    if (cached !== undefined && cached.stamp === stamp) return cached.index
    const byId = new Map()
    const replies = new Map()
    for (const message of messages) {
      byId.set(message.id, message)
      if (typeof message.threadId === 'string') {
        if (!replies.has(message.threadId)) replies.set(message.threadId, [])
        replies.get(message.threadId).push(message)
      }
    }
    const index = { byId, replies }
    if (typeof session?.id === 'string') this.threadCache.set(session.id, { stamp, index })
    return index
  }

  loadSupervisorAlerts() {
    try {
      const parsed = JSON.parse(readFileSync(this.supervisorAlertFile, 'utf8'))
      return Array.isArray(parsed) ? parsed.filter((alert) => alert !== null && typeof alert === 'object').slice(0, 200) : []
    } catch {
      return []
    }
  }

  persistSupervisorAlerts() {
    try {
      writeFileSync(this.supervisorAlertFile, JSON.stringify(this.supervisorAlerts.slice(0, 200)), 'utf8')
    } catch (error) {
      this.logger?.warn?.(`supervisor alert persistence failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Record a supervisor alert outside the team conversation feed. */
  recordSupervisorAlert(team, session, member, kind, message, options = {}) {
    const detail = clip(message, 2000)
    const at = Date.now()
    const duplicate = this.supervisorAlerts.find((alert) => alert.teamId === team.id && alert.memberId === member.id && alert.kind === kind && alert.detail === detail && at - alert.at < 60_000)
    if (duplicate !== undefined) return duplicate
    const titles = team.taskOrder.map((id) => team.tasks[id]).filter((task) => task?.assigneeId === member.id && task.status === 'doing').map((task) => `#${task.number ?? '?'} ${task.title}`)
    const alert = {
      id: `alert-${randomUUID()}`,
      at,
      teamId: team.id,
      sessionId: session?.id ?? null,
      memberId: member.id,
      memberName: member.name,
      kind,
      summary: kind === 'api_error' ? '成员 API 调用失败' : '成员异常退出',
      detail,
      tasks: titles.slice(0, 5),
      seen: false,
    }
    // Keep one alert per member: supervision reports the member's newest signal,
    // and an older failure of the same member adds nothing the lead can act on.
    this.supervisorAlerts = this.supervisorAlerts.filter((entry) => !(entry.teamId === team.id && entry.memberId === member.id))
    this.supervisorAlerts.unshift(alert)
    this.supervisorAlerts = this.supervisorAlerts.slice(0, 200)
    this.persistSupervisorAlerts()
    this.notify()
    if (options.notify !== false) void this.sendMemberAlert(team, session, member, alert)
    return alert
  }

  /**
   * Mark a member healthy across every session and model: clear failure text,
   * drop its supervisor alerts, and reset stale `error` status left on earlier
   * native or Codex cells from before a session or model switch.
   */
  markMemberRecovered(team, member) {
    if (team === null || team === undefined || member === null || member === undefined) return
    member.lastFailureText = null
    member.lastFailureAt = 0
    this.clearSupervisorAlerts(team.id, member.id)
    for (const [key, state] of this.codexState.entries()) {
      if (key.startsWith(`${team.id}:`) && state?.status === 'error') {
        const parts = key.split(':')
        if (parts[2] === member.id) this.codexState.set(key, { ...state, status: 'idle' })
      }
    }
    const nativeIds = new Set()
    for (const session of Object.values(team.sessions ?? {})) {
      const primary = session.participantSessions?.[member.id]
      if (typeof primary === 'string' && primary !== '') nativeIds.add(primary)
      for (const thread of Object.values(session.threads ?? {})) {
        const tid = thread?.participantSessions?.[member.id]
        if (typeof tid === 'string' && tid !== '') nativeIds.add(tid)
      }
    }
    for (const entry of this.store.memberNativeEntries(team, member.id)) {
      if (typeof entry?.nativeSessionId === 'string' && entry.nativeSessionId !== '') nativeIds.add(entry.nativeSessionId)
    }
    for (const nativeId of nativeIds) {
      const st = this.nativeState.get(nativeId)
      if (st?.status === 'error') this.nativeState.set(nativeId, { ...st, status: 'idle' })
    }
  }

  /** Latest non-retracted member reply timestamp across every session of this team. */
  memberLatestReplyAt(team, memberId) {
    let latest = 0
    for (const session of Object.values(team?.sessions ?? {})) {
      for (const msg of session?.messages ?? []) {
        if (msg?.role === 'member' && msg.memberId === memberId && msg.retracted !== true && Number.isFinite(msg.at) && msg.at > latest) {
          latest = msg.at
        }
      }
    }
    return latest
  }

  supervisorAlertsOf(teamId) {
    // The alerts file can still hold several entries per member from older
    // builds; supervision only ever shows the newest active one per live member.
    const team = this.store.team(teamId)
    const newest = new Map()
    const staleMembers = new Set()
    for (const alert of this.supervisorAlerts) {
      if (alert.teamId !== teamId) continue
      if (team !== null && team.members?.[alert.memberId] === undefined) {
        staleMembers.add(alert.memberId)
        continue
      }
      const previous = newest.get(alert.memberId)
      if (previous === undefined || (Number(alert.at) || 0) > (Number(previous.at) || 0)) newest.set(alert.memberId, alert)
    }
    if (team !== null) {
      for (const [memberId, alert] of [...newest.entries()]) {
        const member = team.members[memberId]
        const alertAt = Number(alert.at) || 0
        const latestReply = this.memberLatestReplyAt(team, memberId)
        const lastFailureAt = Number(member?.lastFailureAt) || 0
        // If the member has already produced a normal reply after the alert
        // (even after switching sessions or models) with no newer failure,
        // automatically withdraw the alert.
        if (latestReply > alertAt && lastFailureAt <= latestReply) {
          newest.delete(memberId)
          staleMembers.add(memberId)
          if (member.lastFailureText) {
            member.lastFailureText = null
            member.lastFailureAt = 0
          }
        }
      }
    }
    if (staleMembers.size > 0) {
      const before = this.supervisorAlerts.length
      this.supervisorAlerts = this.supervisorAlerts.filter((alert) => !(alert.teamId === teamId && staleMembers.has(alert.memberId)))
      if (this.supervisorAlerts.length !== before) this.persistSupervisorAlerts()
    }
    return [...newest.values()].sort((left, right) => (Number(right.at) || 0) - (Number(left.at) || 0))
  }

  /** Drop one member's alerts once it recovered; a healthy member needs none. */
  clearSupervisorAlerts(teamId, memberId) {
    const before = this.supervisorAlerts.length
    this.supervisorAlerts = this.supervisorAlerts.filter((alert) => !(alert.teamId === teamId && alert.memberId === memberId))
    if (this.supervisorAlerts.length !== before) this.persistSupervisorAlerts()
    // The member is healthy again, so its next failure can alert right away.
    this.memberAlertAt.delete(`${teamId}:${memberId}`)
  }

  /**
   * Send an optional webhook alert for a member failure. The panel alert stays
   * the permanent record; this is the out-of-band notification when configured.
   */
  async sendMemberAlert(team, session, member, alert) {
    if (!this.alertReady()) return false
    const teamKey = `${team.id}:*`
    const key = `${team.id}:${member.id}`
    const now = Date.now()
    // One alert per team per window: a provider outage fails several members at
    // once, and one message per member turns that into a burst nobody can act on.
    if (now - (this.memberAlertAt.get(teamKey) ?? 0) < MEMBER_ALERT_COOLDOWN_MS) return false
    if (now - (this.memberAlertAt.get(key) ?? 0) < MEMBER_ALERT_COOLDOWN_MS) return false
    this.memberAlertAt.set(teamKey, now)
    this.memberAlertAt.set(key, now)
    const failure = alert.kind === 'api_error' ? 'API error' : 'abnormal exit'
    // Keep error bodies and task text in the authenticated panel.
    const lines = [
      `Team: ${team.name}`,
      `Type: Member ${failure}`,
      `Member: ${member.name}`,
      `Session: ${session?.title ?? alert.sessionId ?? '—'}`,
      'Please check the Supervision view in the DSH Team panel.',
    ].filter(Boolean)
    this.logger?.info?.(`team webhook member alert sending id=${alert.id} member=${member.name} kind=${alert.kind}`)
    const ok = await this.sendAlert({
      event: 'member_failure',
      title: `[DSH Team] ${team.name} · Member ${member.name} ${failure}`,
      content: lines.join('\n'),
      team: team.name,
      metadata: { id: alert.id, member: member.name, kind: alert.kind, session: session?.title ?? alert.sessionId ?? '' },
      url: this.alertConfig.url,
      token: this.alertConfig.token ?? '',
    })
    if (ok) {
      this.logger?.info?.(`team webhook member alert sent id=${alert.id} member=${member.name}`)
    } else {
      // Let the next failure retry instead of swallowing a whole cooldown window.
      this.memberAlertAt.delete(teamKey)
      this.memberAlertAt.delete(key)
      this.logger?.warn?.(`team webhook member alert failed id=${alert.id} member=${member.name}`)
    }
    return ok
  }

  ackSupervisorAlerts(teamId, alertId = null) {
    let changed = 0
    for (const alert of this.supervisorAlerts) {
      if (alert.teamId !== teamId) continue
      if (alertId !== null && alert.id !== alertId) continue
      if (alert.seen !== true) { alert.seen = true; changed += 1 }
    }
    if (changed > 0) this.persistSupervisorAlerts()
    return { ok: true, acked: changed }
  }

  /** Current supervision view: member work state, assigned doing tasks and alerts. */
  supervisionOf(team, memberStatusById = null) {
    const activeSession = team.sessions[team.activeSessionId] ?? null
    const alerts = this.supervisorAlertsOf(team.id)
    return {
      name: '监督',
      oversight: team.followUpState?.oversight ?? [],
      sources: team.followUpState?.sources ?? {},
      monitoredJobs: Object.keys(team.followUpState?.jobs ?? {}).length,
      candidates: Object.values(team.followUpState?.candidates ?? {}).slice(0, 20),
      provider: this.supervisorProvider,
      model: this.supervisorModel,
      reasoningEffort: this.supervisorEffort,
      unread: alerts.filter((alert) => alert.seen !== true).length,
      probeRunning: this.probeRun !== null,
      lastProbe: this.lastProbeRun?.teamId === team.id ? this.lastProbeRun : null,
      alerts: alerts.slice(0, 50),
      members: team.memberOrder.map((memberId) => {
        const member = team.members[memberId]
        if (member === undefined) return null
        const session = activeSession !== null && activeSession.participantIds.includes(member.id)
          ? activeSession
          : Object.values(team.sessions).find((entry) => entry.participantIds.includes(member.id)) ?? null
        const status = memberStatusById?.get(member.id) ?? this.memberStatus(team, member)
        const health = this.memberHealth(team, session, member)
        const tasks = team.taskOrder.map((id) => team.tasks[id]).filter((task) => task !== undefined && task.assigneeId === member.id && task.status === 'doing').map((task) => ({ number: task.number ?? null, title: task.title }))
        const nativeId = session === null ? null : this.nativeSessionId(team, session, member)
        return {
          memberId: member.id,
          name: member.name,
          model: member.model,
          status,
          health,
          working: status === 'running' || health === 'running',
          tasks,
          lastError: typeof member.lastFailureText === 'string' ? member.lastFailureText : '',
          lastActivityAt: session === null ? 0 : this.memberLastActivity(team, session, member, nativeId),
        }
      }).filter(Boolean),
    }
  }

  /** One member's liveness: healthy, probing, unresponsive, idle, running or error. */
  memberHealth(team, session, member) {
    let targetSession = session
    if (targetSession === null || targetSession === undefined || !targetSession.participantIds.includes(member.id)) {
      targetSession = Object.values(team.sessions).find((entry) => entry.participantIds.includes(member.id)) ?? null
    }
    if (targetSession === null) return 'new'
    if (this.isCodexMember(member)) {
      const state = this.codexMemberState(team, targetSession, member, null)
      if (state.running === true) return 'running'
      if (state.status === 'error') return 'error'
      const last = this.memberLastActivity(team, targetSession, member, null)
      if (last > 0 && Date.now() - last < this.probeIdleMs) return 'healthy'
      return 'idle'
    }
    const nativeSessionId = this.nativeSessionId(team, targetSession, member)
    if (nativeSessionId === null) return 'new'
    const state = this.nativeState.get(nativeSessionId)
    const live = this.ctx.get('agents')?.get?.(nativeSessionId)
    const retry = state?.retry
    const failing = retry !== undefined && retry.count >= RETRY_STREAK && Date.now() - retry.at < RETRY_WINDOW_MS
    if (state?.running === true || live?.status === 'running') return failing ? 'unresponsive' : 'running'
    if (state?.status === 'error' || live?.status === 'error') return 'error'
    const modelHealth = this.lookupModelHealth(member)
    if (modelHealth !== null) {
      if (modelHealth.status === 'error' || modelHealth.status === 'outage') return 'error'
      if (modelHealth.status === 'unstable') return 'unstable'
      if (modelHealth.status === 'healthy') return 'healthy'
    }
    // Without a catalog entry an attached Session whose last turn did not fail
    // is alive; quiet is not a fault.
    if (live !== undefined && live !== null) return 'healthy'
    const last = this.memberLastActivity(team, targetSession, member, nativeSessionId)
    if (last > 0 && Date.now() - last < this.probeIdleMs) return 'healthy'
    return 'idle'
  }

  /** Locate cached model-route health for a member's configured provider and model. */
  lookupModelHealth(member) {
    if (this.isCodexMember(member)) return null
    const model = typeof member?.model === 'string' ? member.model.trim() : ''
    if (model === '') return null
    const provider = typeof member?.provider === 'string' ? member.provider.trim() : ''
    if (provider !== '') {
      const exact = this.modelHealth.get(`${provider}/${model}`)
      if (exact !== undefined) return exact
      const providerError = this.modelHealth.get(`${provider}/*`)
      if (providerError !== undefined) return providerError
    }
    // Two providers can advertise the same model ID. A different provider
    // being present does not make this route available.
    if (provider !== '' && this.modelHealthFromNative) return null
    const byModel = this.modelHealth.get(model)
    if (byModel !== undefined) return byModel
    return null
  }

  /**
   * Start a manual model-health check without holding the HTTP request.
   * One check runs at a time; the outcome is published as `supervisor.lastProbe`.
   */
  startProbeAll(team, sessionId = null) {
    if (this.probeRun !== null) return { started: false, running: true }
    const startedAt = Date.now()
    this.probeRun = this.probeAllMembers(team, sessionId)
      .then((result) => { this.lastProbeRun = { teamId: team.id, startedAt, finishedAt: Date.now(), ...result } })
      .catch((error) => {
        this.lastProbeRun = { teamId: team.id, startedAt, finishedAt: Date.now(), checked: 0, skipped: 0, checkedNames: [], skippedNames: [], error: error instanceof Error ? error.message : String(error) }
      })
      .finally(() => { this.probeRun = null; this.notify() })
    return { started: true, running: true }
  }

  /** Query the native DSH LLM service for configured providers and models without inference. */
  async readNativeModelCatalog() {
    const llm = this.ctx.get('llm')
    if (llm === undefined || llm === null || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') {
      return null
    }
    const providers = await llm.listProviders()
    const items = []
    for (const provider of Array.isArray(providers) ? providers : []) {
      const providerId = typeof provider?.id === 'string' ? provider.id.trim() : ''
      if (providerId === '') continue
      try {
        const listed = await llm.listModels(providerId)
        for (const model of Array.isArray(listed) ? listed : []) {
          const modelId = typeof model === 'string' ? model.trim() : (typeof model?.id === 'string' ? model.id.trim() : '')
          if (modelId === '') continue
          items.push({
            provider: providerId,
            name: modelId,
            canonicalName: `${providerId}/${modelId}`,
            status: 'healthy',
            callReady: true,
          })
        }
      } catch {
        items.push({ provider: providerId, name: providerId, canonicalName: `${providerId}/*`, status: 'error', callReady: false })
      }
    }
    return items
  }

  /** Load current model-route health from an injected reader or the native DSH LLM catalog, without inference. */
  async refreshModelHealth(force = false) {
    if (this.disposed) return false
    const age = Date.now() - this.modelHealthAt
    if (!force && this.modelHealth.size > 0 && age < this.modelHealthTtlMs) return true
    if (this.modelHealthRefreshing !== null) return this.modelHealthRefreshing
    this.modelHealthRefreshing = (async () => {
      try {
        const custom = this.readModelCatalog !== null
        const listed = custom ? await this.readModelCatalog() : await this.readNativeModelCatalog()
        if (listed === null) {
          this.modelHealthFromNative = false
          return false
        }
        const items = Array.isArray(listed) ? listed : []
        const next = new Map()
        const rank = { healthy: 0, unstable: 1, error: 2, outage: 3 }
        for (const item of items) {
          if (item === null || typeof item !== 'object') continue
          const status = ['healthy', 'unstable', 'error', 'outage'].includes(item.status) ? item.status : null
          if (status === null) continue
          const keys = [item.canonicalName, item.invokeModel, item.model, item.name]
            .filter((value) => typeof value === 'string' && value.trim() !== '')
            .map((value) => value.trim())
          if (typeof item.provider === 'string' && item.provider.trim() !== '' && typeof item.name === 'string' && item.name.trim() !== '' && item.canonicalName !== `${item.provider.trim()}/*`) {
            keys.unshift(`${item.provider.trim()}/${item.name.trim()}`)
          }
          const uniqueKeys = [...new Set(keys)]
          if (uniqueKeys.length === 0) continue
          const entry = {
            status,
            callReady: item.callReady === true,
            errorRate: Number(item.recentMetrics?.errorRate),
            metricState: item.recentMetrics?.state ?? null,
            ttftP50Seconds: Number(item.recentMetrics?.ttftP50Seconds),
            ttftP95Seconds: Number(item.recentMetrics?.ttftP95Seconds),
            checkedAt: Date.now(),
          }
          for (const key of uniqueKeys) {
            const previous = next.get(key)
            if (previous !== undefined && (rank[previous.status] ?? -1) >= (rank[status] ?? -1)) continue
            next.set(key, entry)
          }
        }
        this.modelHealth = next
        this.modelHealthAt = Date.now()
        this.modelHealthFromNative = !custom
        this.notify()
        return true
      } catch (error) {
        this.logger?.warn?.(`model health refresh failed: ${error instanceof Error ? error.message : String(error)}`)
        return false
      } finally {
        this.modelHealthRefreshing = null
      }
    })()
    return this.modelHealthRefreshing
  }

  /** Periodic model-health refresh; it never prompts a member. */
  async runModelHealthCheck() {
    if (this.disposed) return { checked: 0, skipped: 0 }
    await this.refreshModelHealth(false)
    return this.modelHealthCounts()
  }

  /** Force a fresh catalog read and return the per-member result for the UI notice. */
  async probeAllMembers(team, sessionId = null) {
    if (this.disposed) return { checked: 0, skipped: 0, checkedNames: [], skippedNames: [] }
    const refreshed = await this.refreshModelHealth(true)
    const checkedNames = []
    const skippedNames = []
    if (!refreshed) return { checked: 0, skipped: team.memberOrder.length, checkedNames, skippedNames: team.memberOrder.map((id) => team.members[id]?.name).filter(Boolean), error: 'Model catalog unavailable' }
    for (const memberId of team.memberOrder) {
      const member = team.members[memberId]
      if (member === undefined) continue
      const health = this.lookupModelHealth(member)
      if (health === null) skippedNames.push(member.name)
      else checkedNames.push(member.name)
    }
    this.notify()
    const checked = checkedNames.length
    return { checked, skipped: skippedNames.length, checkedNames, skippedNames }
  }

  modelHealthCounts() {
    let checked = 0
    let skipped = 0
    for (const team of this.store.allTeams()) {
      for (const memberId of team.memberOrder) {
        const member = team.members[memberId]
        if (member === undefined) continue
        if (this.lookupModelHealth(member) === null) skipped += 1
        else checked += 1
      }
    }
    return { checked, skipped }
  }

  memberStatus(team, member, precomputedSessions = null) {
    if (this.isCodexMember(member)) {
      let stateSeen = false
      let running = false
      let failed = false
      for (const session of Object.values(team.sessions)) {
        if (!session.participantIds.includes(member.id)) continue
        for (const threadId of [null, ...Object.keys(session.threads ?? {})]) {
          const key = this.codexCell(team, session, member, threadId)
          if (!this.codexState.has(key)) continue
          stateSeen = true
          if (this.codexState.get(key)?.running === true) running = true
          if (this.codexState.get(key)?.status === 'error') failed = true
        }
      }
      if (running) return 'running'
      if (failed) return 'error'
      return stateSeen ? 'idle' : 'new'
    }
    // Task-board maintenance turns are not the member's own work.
    if (Array.isArray(precomputedSessions)) {
      const sessions = precomputedSessions.filter((entry) => entry.board !== true)
      if (sessions.some((entry) => entry.running || entry.status === 'running')) return 'running'
      if (sessions.some((entry) => entry.status === 'error')) return 'error'
      if (sessions.some((entry) => entry.status !== 'offline' && entry.status !== 'new')) return 'idle'
      if (sessions.length > 0) return 'offline'
      return 'new'
    }
    const agents = this.ctx.get('agents')
    let hasSession = false
    let hasError = false
    let hasIdle = false
    const checkId = (nativeSessionId, isPrimaryOrThread) => {
      if (typeof nativeSessionId !== 'string' || nativeSessionId.length === 0) return false
      hasSession = true
      const live = agents?.get?.(nativeSessionId)
      const state = this.nativeState.get(nativeSessionId)
      const status = isPrimaryOrThread && this.stoppedNative.has(nativeSessionId)
        ? (state?.status === 'error' ? 'error' : 'stopped')
        : state?.status ?? (live?.status === 'running' ? 'running' : live ? 'idle' : 'offline')
      const running = state?.running === true || live?.status === 'running'
      if (running || status === 'running') return true
      if (status === 'error') hasError = true
      else if (status !== 'offline' && status !== 'new') hasIdle = true
      return false
    }
    const seen = new Set()
    for (const sessionId of team.sessionOrder) {
      const session = team.sessions[sessionId]
      if (session === undefined || !session.participantIds.includes(member.id)) continue
      for (const thread of Object.values(session.threads ?? {})) {
        const nativeId = thread.participantSessions?.[member.id]
        if (typeof nativeId !== 'string' || nativeId.length === 0) continue
        seen.add(nativeId)
        if (checkId(nativeId, true)) return 'running'
      }
      const legacy = session.participantSessions?.[member.id]
      if (typeof legacy === 'string' && legacy.length > 0 && !seen.has(legacy)) {
        seen.add(legacy)
        if (checkId(legacy, true)) return 'running'
      }
    }
    for (const entry of this.store.memberNativeEntries(team, member.id)) {
      if (seen.has(entry.nativeSessionId) || entry.origin === 'board') continue
      if (team.sessions[entry.sessionId] === undefined) continue
      if (checkId(entry.nativeSessionId, false)) return 'running'
    }
    if (hasError) return 'error'
    if (hasIdle) return 'idle'
    if (hasSession) return 'offline'
    return 'new'
  }

  isArchived(nativeSessionId) {
    if (typeof nativeSessionId !== 'string' || nativeSessionId.length === 0) return false
    return this.archivedIds().has(nativeSessionId)
  }

  /**
   * Archived native ids as a Set. The registry exposes an array that the
   * snapshot would otherwise scan once per member Session; a short TTL keeps
   * one snapshot build to one conversion.
   */
  archivedIds() {
    const now = Date.now()
    if (this.archivedCache !== null && now - this.archivedCache.at < ARCHIVED_CACHE_MS) return this.archivedCache.ids
    let ids = new Set()
    try {
      const list = this.ctx.get('workspaceRegistry')?.archivedSessionIds
      if (Array.isArray(list)) ids = new Set(list)
    } catch {
      ids = new Set()
    }
    this.archivedCache = { at: now, ids }
    return ids
  }

  isForegroundBashJob(nativeSessionId, job) {
    if (job?.kind !== 'bash' || typeof job?.id !== 'string' || job.id === '') return false
    const link = this.jobToolCalls.get(job.id)
    if (link === undefined || link.sessionId !== nativeSessionId) return false
    return this.foregroundBashCalls.get(nativeSessionId)?.has(link.callId) === true
  }

  runningJobs(nativeSessionId) {
    if (typeof nativeSessionId !== 'string' || nativeSessionId.length === 0) return []
    const jobs = this.ctx.get('jobs')
    if (jobs === undefined || jobs === null || typeof jobs.list !== 'function') return []
    try {
      return jobs.list(nativeSessionId).filter((job) => (
        job.owner === nativeSessionId
        && (job.status === 'running' || job.status === 'stopping')
        // Attached commands are still in the foreground until promoted.
        && job.attached !== true
        && !this.isForegroundBashJob(nativeSessionId, job)
      ))
    } catch {
      return []
    }
  }

  nativeSearchService() {
    try {
      const service = this.ctx.get('sessionSearch')
      if (typeof service?.search !== 'function') return null
      const caps = service.capabilities?.()
      if (caps && caps.enabled !== true) return null
      const maxLimit = Number.isInteger(caps?.maxLimit) && caps.maxLimit > 0 ? Math.min(50, caps.maxLimit) : 50
      return { service, maxLimit }
    } catch {
      return null
    }
  }

  // The store registers current, thread and superseded Sessions, including
  // legacy pointers migrated at load. Internal board Sessions are not chats.
  searchableNativeEntry(team, nativeId) {
    if (typeof nativeId !== 'string' || !nativeId || isReviewSession(nativeId) || !Object.hasOwn(team.nativeSessions, nativeId)) return null
    const entry = team.nativeSessions[nativeId]
    const session = team.sessions[entry?.sessionId]
    const member = team.members[entry?.memberId]
    if (!session || !member || entry.origin === 'board' || session.taskBoardSession?.nativeSessionId === nativeId) return null
    if (this.isSecurityReviewer(member) || this.isCodexMember(member)) return null
    return entry
  }

  /** Use the Host index only. Never open cold transcripts to fill a search result. */
  async searchNativeSessions(team, query, { authors = [], limit = 40, signal } = {}) {
    const index = this.nativeSearchService()
    const empty = { available: index !== null, included: false, results: [] }
    const text = String(query ?? '').trim()
    if (!index || !team || !text || signal?.aborted) return empty
    const wantUser = authors.includes('__me__') || authors.includes('user')
    const members = new Set(authors.filter((id) => id !== '__me__' && id !== 'user'))
    const filter = (entry) => !members.size || members.has(entry.memberId) || members.has(team.members[entry.memberId].name)
    const scope = new Map()
    for (const id of Object.keys(team.nativeSessions)) {
      const entry = this.searchableNativeEntry(team, id)
      if (entry && filter(entry)) scope.set(id, { memberId: entry.memberId, sessionId: entry.sessionId, threadId: entry.threadId })
    }
    if (!scope.size) return { ...empty, included: true }
    const promptsOnly = wantUser && !members.size
    const request = {
      query: text,
      includeSessionIds: [...scope.keys()],
      limit: Math.min(index.maxLimit, Number.isInteger(limit) && limit > 0 ? limit : 40),
      ...(promptsOnly ? { fields: ['prompt'] } : {}),
    }
    try {
      const response = await index.service.search(request, { signal })
      // DSH 0.4 collects search frames into items. Some providers expose hits.
      const hits = response?.items ?? response?.hits
      if (signal?.aborted || this.store.team(team.id) !== team || !Array.isArray(hits)) return empty
      const results = []
      for (const hit of hits) {
        const nativeId = hit?.sessionId
        const meta = scope.get(nativeId)
        // Recheck ownership after the asynchronous lookup. A Session can be
        // moved to another team while the index is working.
        const entry = meta && this.searchableNativeEntry(team, nativeId)
        if (!entry || entry.memberId !== meta.memberId || entry.sessionId !== meta.sessionId || entry.threadId !== meta.threadId || !filter(entry)) continue
        const match = hit.match
        if (typeof match?.snippet !== 'string' || (promptsOnly && match.field !== 'prompt')) continue
        const snippet = match.snippet.replace(/\s+/gu, ' ').trim()
        if (!snippet) continue
        const session = team.sessions[entry.sessionId]
        const field = match.field || 'response'
        results.push({
          kind: 'native',
          nativeSessionId: nativeId,
          sessionId: session.id,
          sessionTitle: session.title,
          threadId: entry.threadId ?? null,
          threadTitle: session.threads?.[entry.threadId]?.title ?? null,
          messageId: `native:${nativeId}:${match.seq ?? 0}`,
          memberId: entry.memberId,
          memberName: team.members[entry.memberId].name,
          role: field === 'prompt' ? 'user' : 'member',
          field,
          at: Number.isFinite(match.time) ? match.time : (Number.isFinite(hit.createdAt) ? hit.createdAt : 0),
          snippet,
        })
        if (results.length >= request.limit) break
      }
      return { available: true, included: true, results }
    } catch {
      if (!signal?.aborted) this.logger?.warn?.('native session search failed')
      return empty
    }
  }

  /** Summaries for the thread list inside one team session. */
  threadsOf(team, session) {
    const feed = this.threadFeedIndex(session)
    return Object.values(session.threads ?? {})
      .map((thread) => {
        const root = thread.rootMessageId === null ? undefined : feed.byId.get(thread.rootMessageId)
        const replies = feed.replies.get(thread.id) ?? []
        const messages = root === undefined ? replies : [root, ...replies]
        const last = messages[messages.length - 1]
        const participants = new Map()
        for (const message of messages) {
          if (typeof message.memberId === 'string' && message.memberId !== '') participants.set(message.memberId, true)
        }
        const nativeSessions = Object.values(thread.participantSessions ?? {})
        return {
          id: thread.id,
          title: thread.title || 'New thread',
          rootMessageId: thread.rootMessageId ?? null,
          ownerId: thread.ownerId ?? null,
          ownerName: thread.ownerId === null ? null : (team.members[thread.ownerId]?.name ?? null),
          createdAt: thread.createdAt ?? root?.at ?? Date.now(),
          lastAt: last?.at ?? thread.lastAt ?? thread.createdAt ?? 0,
          messageCount: messages.length,
          replyCount: replies.length,
          preview: last === undefined ? '' : String(last.text ?? '').replace(/\s+/g, ' ').slice(0, 180),
          participantIds: [...participants.keys()],
          running: nativeSessions.some((nativeId) => this.nativeState.get(nativeId)?.running === true || this.ctx.get('agents')?.get?.(nativeId)?.status === 'running'),
        }
      })
      .filter((thread) => thread.rootMessageId !== null || thread.replyCount > 0)
      .sort((left, right) => right.lastAt - left.lastAt)
  }

  nativeSessions(team, member, options = {}) {
    const result = []
    for (const sessionId of team.sessionOrder) {
      const session = team.sessions[sessionId]
      if (session === undefined || !session.participantIds.includes(member.id)) continue
      if (this.isCodexMember(member)) {
        const threadIds = [null, ...Object.keys(session.threads ?? {})]
        for (const threadId of threadIds) {
          const state = this.codexState.get(this.codexCell(team, session, member, threadId))
          if (threadId !== null && state === undefined) continue
          const current = state ?? this.codexMemberState(team, session, member, threadId)
          const thread = threadId === null ? null : session.threads?.[threadId] ?? null
          result.push({
            teamSessionId: session.id,
            threadId,
            threadTitle: thread?.title ?? null,
            title: thread === null ? session.title : `${session.title} / ${thread.title ?? threadId}`,
            nativeSessionId: null,
            status: current.status,
            running: current.running === true,
            archived: false,
            jobs: 0,
          })
        }
        continue
      }
      const seen = new Set()
      for (const [threadId, thread] of Object.entries(session.threads ?? {})) {
        const nativeSessionId = thread.participantSessions?.[member.id]
        if (typeof nativeSessionId !== 'string' || nativeSessionId.length === 0) continue
        seen.add(nativeSessionId)
        const live = this.ctx.get('agents')?.get?.(nativeSessionId)
        const state = this.nativeState.get(nativeSessionId)
        const jobs = this.runningJobs(nativeSessionId)
        result.push({
          teamSessionId: session.id,
          threadId,
          threadTitle: thread.title ?? null,
          title: `${session.title} / ${thread.title ?? threadId}`,
          nativeSessionId,
          status: this.stoppedNative.has(nativeSessionId) ? (state?.status === 'error' ? 'error' : 'stopped') : state?.status ?? (live?.status === 'running' ? 'running' : live ? 'idle' : 'offline'),
          running: state?.running === true || live?.status === 'running',
          archived: this.isArchived(nativeSessionId),
          jobs: jobs.length,
        })
      }
      const legacy = session.participantSessions?.[member.id]
      if (typeof legacy === 'string' && legacy.length > 0 && !seen.has(legacy)) {
        const live = this.ctx.get('agents')?.get?.(legacy)
        const state = this.nativeState.get(legacy)
        result.push({
          teamSessionId: session.id,
          threadId: session.defaultThreadId ?? null,
          threadTitle: session.threads?.[session.defaultThreadId]?.title ?? null,
          title: session.title,
          nativeSessionId: legacy,
          status: this.stoppedNative.has(legacy) ? (state?.status === 'error' ? 'error' : 'stopped') : state?.status ?? (live?.status === 'running' ? 'running' : live ? 'idle' : 'offline'),
          running: state?.running === true || live?.status === 'running',
          archived: this.isArchived(legacy),
          jobs: this.runningJobs(legacy).length,
        })
      }
    }
    this.decorateNativeRows(team, member, result, options)
    // Running sessions first, then alphabetical by visible title so the member
    // detail list has a stable, predictable order.
    result.sort((left, right) => {
      const leftRunning = left.running === true || left.status === 'running'
      const rightRunning = right.running === true || right.status === 'running'
      if (leftRunning !== rightRunning) return leftRunning ? -1 : 1
      const byTitle = TITLE_COLLATOR.compare(String(left.title ?? ''), String(right.title ?? ''))
      if (byTitle !== 0) return byTitle
      const leftId = String(left.nativeSessionId ?? left.threadId ?? '')
      const rightId = String(right.nativeSessionId ?? right.threadId ?? '')
      return leftId < rightId ? -1 : leftId > rightId ? 1 : 0
    })
    return result
  }

  // ---- Native Session registry: secondary Sessions, forks, primary switch ---

  setPendingOrigin(key, origin, parentId) {
    if (this.pendingOrigins === undefined) this.pendingOrigins = new Map()
    this.pendingOrigins.set(key, { origin, parentId: typeof parentId === 'string' ? parentId : null })
  }

  takePendingOrigin(key) {
    const value = this.pendingOrigins?.get(key)
    if (value === undefined) return {}
    this.pendingOrigins.delete(key)
    return value
  }

  /** Live event list of a native Session, or null when it is not attached. */
  liveSessionEvents(nativeSessionId, session = null) {
    for (const candidate of [session, this.ctx.get('sessions')?.get?.(nativeSessionId), this.ctx.get('agents')?.get?.(nativeSessionId)?.session]) {
      try {
        if (candidate !== null && candidate !== undefined && typeof candidate.snapshotEvents === 'function') return candidate.snapshotEvents()
      } catch {
        /* a disposed Session has no snapshot */
      }
    }
    return null
  }

  captureFirstMessageId(team, nativeSessionId, event) {
    const entry = this.store.nativeEntry(team, nativeSessionId)
    if (entry === null || entry.firstMessageId !== undefined) return
    const id = event?.data?.id ?? event?.data?.message?.id
    if (typeof id === 'string' && id !== '') this.store.setNativeFirstMessageId(team.id, nativeSessionId, id)
  }

  /**
   * A native fork copies the source events (message ids included) but its
   * header names no parent. An unknown Session whose first user message id
   * matches a registered member Session is that member's secondary fork: it
   * maps to the member for status, jobs and the team tool, but never receives
   * team messages and never changes the member's model route.
   */
  adoptForkFromEvent(session) {
    const nativeSessionId = session?.id
    if (typeof nativeSessionId !== 'string' || nativeSessionId === '') return false
    if (this.forkChecked === undefined) this.forkChecked = new Set()
    if (this.forkChecked.has(nativeSessionId)) return false
    const events = this.liveSessionEvents(nativeSessionId, session)
    if (events === null) return false
    this.forkChecked.add(nativeSessionId)
    if (this.forkChecked.size > 5000) this.forkChecked.delete(this.forkChecked.values().next().value)
    const firstId = firstUserMessageId(events)
    if (firstId === null) return false
    const parent = this.findSessionByFirstMessage(firstId, nativeSessionId)
    if (parent === null) return false
    const { team, nativeSessionId: parentId, entry } = parent
    this.store.registerNativeSession(team.id, nativeSessionId, {
      memberId: entry.memberId,
      sessionId: entry.sessionId,
      threadId: entry.threadId,
      role: 'secondary',
      origin: 'fork',
      parentId,
      firstMessageId: firstId,
    })
    this.nativeIndex.set(nativeSessionId, { teamId: team.id, sessionId: entry.sessionId, memberId: entry.memberId, threadId: entry.threadId })
    this.notify()
    return true
  }

  findSessionByFirstMessage(firstId, excludeId) {
    if (this.firstIdBackfilled === undefined) this.firstIdBackfilled = new Set()
    const matches = []
    for (const team of this.store.allTeams()) {
      for (const [nativeSessionId, entry] of Object.entries(team.nativeSessions ?? {})) {
        if (nativeSessionId === excludeId || team.members[entry.memberId] === undefined || team.sessions[entry.sessionId] === undefined) continue
        // Sessions registered before ids were recorded are backfilled once
        // from their in-memory snapshot; cold logs are never read here.
        if (entry.firstMessageId === undefined && !this.firstIdBackfilled.has(nativeSessionId)) {
          this.firstIdBackfilled.add(nativeSessionId)
          const events = this.liveSessionEvents(nativeSessionId)
          const id = events === null ? null : firstUserMessageId(events)
          if (id !== null) this.store.setNativeFirstMessageId(team.id, nativeSessionId, id)
        }
        if (entry.firstMessageId === firstId) matches.push({ team, nativeSessionId, entry })
      }
    }
    // A fork of a fork shares the first message; the original is the parent.
    matches.sort((left, right) => (left.entry.origin === 'fork') - (right.entry.origin === 'fork') || left.entry.createdAt - right.entry.createdAt)
    return matches[0] ?? null
  }

  /** Status-only handling: a secondary Session is the user's own window, not a team cell. */
  onSecondarySessionEvent(entry, nativeSessionId, event) {
    const type = event?.type
    const native = this.nativeState.get(nativeSessionId) ?? { running: false, status: 'idle', lastText: '', lastAt: 0, activity: [] }
    if (type === 'turn/start') {
      this.nativeState.set(nativeSessionId, { ...native, running: true, status: 'running', activity: appendActivity(native.activity, { kind: 'status', text: 'turn started', at: Date.now() }) })
      this.notify()
    } else if (type === 'assistant/message') {
      const text = messageText(event)
      if (text.trim() === '') return
      this.nativeState.set(nativeSessionId, { ...native, lastText: clip(text, 4000), lastAt: Date.now(), activity: appendActivity(native.activity, { kind: 'assistant', text: clip(text, 3000), at: Date.now() }) })
      this.notify()
    } else if (type === 'turn/end' || type === 'session.error' || type === 'turn/error') {
      const failed = type !== 'turn/end' || event?.data?.reason?.kind === 'error'
      this.nativeState.set(nativeSessionId, { ...native, running: false, status: failed ? 'error' : 'idle', activity: appendActivity(native.activity, { kind: 'status', text: failed ? 'turn failed' : 'turn completed', at: Date.now() }) })
      if (!failed) {
        const entry = this.membershipForNative(nativeSessionId)
        if (entry !== null && entry.board !== true) this.markMemberRecovered(entry.team, entry.member)
      }
      this.notify()
    }
  }

  /** Add registry facts to the member Session rows and list secondary Sessions. */
  decorateNativeRows(team, member, rows, options = {}) {
    const seen = new Set()
    for (const row of rows) {
      if (typeof row.nativeSessionId !== 'string') continue
      seen.add(row.nativeSessionId)
      const entry = this.store.nativeEntry(team, row.nativeSessionId)
      row.role = row.threadId === null ? 'primary' : 'thread'
      row.origin = entry?.origin ?? 'legacy'
      row.supersededAt = entry?.supersededAt ?? null
      row.createdAt = entry?.createdAt ?? null
      row.parentId = entry?.parentId ?? null
      if (entry?.archivedAt !== null && entry?.archivedAt !== undefined) row.archived = true
    }
    if (this.isCodexMember(member)) return rows
    const maxArchivedSecondary = Number.isInteger(options?.maxArchivedSecondary) && options.maxArchivedSecondary > 0
      ? options.maxArchivedSecondary
      : null
    const agents = this.ctx.get('agents')
    let archivedSecondaryKept = 0
    for (const entry of this.store.memberNativeEntries(team, member.id)) {
      if (seen.has(entry.nativeSessionId)) continue
      const session = team.sessions[entry.sessionId]
      if (session === undefined) continue
      const live = agents?.get?.(entry.nativeSessionId)
      const state = this.nativeState.get(entry.nativeSessionId)
      const running = state?.running === true || live?.status === 'running'
      const status = state?.status ?? (live?.status === 'running' ? 'running' : live ? 'idle' : 'offline')
      const archived = entry.archivedAt !== null || this.isArchived(entry.nativeSessionId)
      const jobs = live !== undefined || state !== undefined || !archived
        ? this.runningJobs(entry.nativeSessionId).length
        : 0
      // In lite snapshots, thousands of archived SEC review rows would be built,
      // sorted and immediately discarded by liteSnapshot(); cap them up front.
      if (maxArchivedSecondary !== null && archived && !running && status !== 'running' && status !== 'error' && jobs === 0) {
        if (archivedSecondaryKept >= maxArchivedSecondary) continue
        archivedSecondaryKept += 1
      }
      const thread = entry.threadId === null ? null : session.threads?.[entry.threadId] ?? null
      rows.push({
        teamSessionId: session.id,
        threadId: entry.threadId,
        threadTitle: thread?.title ?? null,
        title: thread === null ? session.title : `${session.title} / ${thread.title ?? entry.threadId}`,
        nativeSessionId: entry.nativeSessionId,
        status,
        running,
        archived,
        jobs,
        role: 'secondary',
        origin: entry.origin,
        supersededAt: entry.supersededAt,
        createdAt: entry.createdAt,
        parentId: entry.parentId,
        ...(entry.origin === 'board' ? { board: true } : {}),
      })
    }
    return rows
  }

  /** `{teamSessionId: nativeSessionId}` of the member's routed default Sessions. */
  primarySessionIds(team, member) {
    const result = {}
    for (const session of Object.values(team.sessions)) {
      const nativeId = session.participantSessions?.[member.id]
      if (typeof nativeId === 'string' && nativeId !== '') result[session.id] = nativeId
    }
    return result
  }

  requireMemberNative(team, memberId, nativeSessionId) {
    const entry = this.store.nativeEntry(team, nativeSessionId)
    if (entry === null) throw new Error('native session is not registered with this team')
    if (entry.memberId !== memberId) throw new Error('native session belongs to another member')
    return entry
  }

  /** Route the member's cell to another of its Sessions; the old one stays as a secondary. */
  async setMemberSessionPrimary(team, member, nativeSessionId) {
    const entry = this.requireMemberNative(team, member.id, nativeSessionId)
    const session = team.sessions[entry.sessionId]
    if (session === undefined) throw new Error('the team session of this native session no longer exists')
    if (this.isCodexMember(member)) throw new Error('codex members have no native Session')
    if (this.isSecurityReviewer(member) && await this.reviews.isReviewerPresetSession(nativeSessionId) === false) {
      throw new Error('only tool-free approval reviewer sessions can be set as primary for sec')
    }
    if (this.memberRunningInSession(team, session, member)) throw new Error(`${member.name} is running in this team session; stop it first`)
    const key = cellKey(team.id, session.id, member.id, entry.threadId)
    const { previous } = this.store.promoteNativeSession(team.id, nativeSessionId)
    if (previous !== null && previous !== nativeSessionId) {
      const handle = this.handles.get(key)
      this.handles.delete(key)
      this.agents.delete(key)
      if (handle !== undefined) {
        try { await handle.dispose?.() } catch { /* already gone */ }
      }
    }
    await this.unarchive(nativeSessionId)
    this.rebuildIndex()
    this.notify()
    return { ok: true, nativeSessionId, previous }
  }

  async setMemberSessionArchived(team, memberId, nativeSessionId, archived) {
    this.requireMemberNative(team, memberId, nativeSessionId)
    if (archived) await this.archiveNative(nativeSessionId, 'user')
    else await this.unarchive(nativeSessionId)
    this.notify()
    return { ok: true, nativeSessionId, archived: archived === true }
  }

  /** Manually claim an unknown native Session (for example a fork) as a secondary of a member. */
  adoptNativeSession(team, session, member, nativeSessionId) {
    if (isReviewSession(nativeSessionId)) throw new Error('Review sessions cannot be used for chat')
    if (typeof nativeSessionId !== 'string' || nativeSessionId === '') throw new Error('native session id is required')
    if (!session.participantIds.includes(member.id)) throw new Error(`${member.name} is not a participant in this session`)
    const known = this.store.findNativeEntry(nativeSessionId)
    if (known !== null && (known.team.id !== team.id || known.entry.memberId !== member.id)) {
      const current = known.team.sessions[known.entry.sessionId]
      const routed = current !== undefined && this.nativeRole(known.team, current, known.entry.memberId, known.entry.threadId, nativeSessionId) !== 'secondary'
      if (routed) throw new Error('this native session is the routed Session of another member')
    }
    if (known !== null && known.team.id !== team.id) delete known.team.nativeSessions[nativeSessionId]
    const entry = known !== null && known.team.id === team.id && known.entry.memberId === member.id && known.entry.sessionId === session.id
      ? known.entry
      : this.store.registerNativeSession(team.id, nativeSessionId, {
        memberId: member.id,
        sessionId: session.id,
        threadId: null,
        role: 'secondary',
        origin: 'fork',
        parentId: session.participantSessions?.[member.id] ?? null,
        supersededAt: null,
        archivedAt: null,
      })
    this.rebuildIndex()
    this.notify()
    return { ok: true, nativeSessionId, entry }
  }

  // ---- Retirement: member removal, session and team deletion ---------------

  async retireMember(team, member) {
    const archived = await this.retireNativeCells(team, { memberId: member.id })
    const before = this.supervisorAlerts.length
    this.supervisorAlerts = this.supervisorAlerts.filter((alert) => !(alert.teamId === team.id && alert.memberId === member.id))
    if (this.supervisorAlerts.length !== before) this.persistSupervisorAlerts()
    return archived
  }

  async retireSession(team, session) {
    return this.retireNativeCells(team, { sessionId: session.id })
  }

  async retireTeam(team) {
    const archived = await this.retireNativeCells(team, {})
    const before = this.supervisorAlerts.length
    this.supervisorAlerts = this.supervisorAlerts.filter((alert) => alert.teamId !== team.id)
    if (this.supervisorAlerts.length !== before) this.persistSupervisorAlerts()
    this.notifications.delete(team.id)
    return archived
  }

  /** Kill the running background jobs a native Session owns, when the jobs service allows it. */
  cancelNativeJobs(nativeSessionId, reason) {
    const jobs = this.ctx.get('jobs')
    if (jobs === undefined || jobs === null || typeof jobs.kill !== 'function') return 0
    let killed = 0
    for (const job of this.runningJobs(nativeSessionId)) {
      try {
        jobs.kill(job.id, nativeSessionId, reason)
        killed += 1
      } catch (error) {
        this.logger?.warn?.(`team job cancel failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return killed
  }

  /**
   * Stop and forget every cell matching the scope (one member, one team
   * session, or the whole team when both are omitted) and archive all of their
   * registered native Sessions. Memory files are kept on disk.
   * @returns the archived native Session ids.
   */
  async retireNativeCells(team, scope = {}) {
    const memberId = typeof scope.memberId === 'string' ? scope.memberId : null
    const sessionId = typeof scope.sessionId === 'string' ? scope.sessionId : null
    // Deliveries already in flight check this before attaching a Session.
    if (this.retiringScopes === undefined) this.retiringScopes = new Set()
    this.retiringScopes.add(`${team.id}\u0000${sessionId ?? '*'}\u0000${memberId ?? '*'}`)
    const matches = (teamId, entrySessionId, entryMemberId) => teamId === team.id
      && (memberId === null || entryMemberId === memberId)
      && (sessionId === null || entrySessionId === sessionId)
    const sessions = Object.values(team.sessions).filter((session) => sessionId === null || session.id === sessionId)
    const agents = this.ctx.get('agents')
    for (const session of sessions) {
      for (const participantId of [...session.participantIds]) {
        const member = team.members[participantId]
        if (member === undefined || (memberId !== null && participantId !== memberId)) continue
        for (const threadId of [null, ...Object.keys(session.threads ?? {})]) {
          let running
          if (this.isCodexMember(member)) running = this.codexState.get(this.codexCell(team, session, member, threadId))?.running === true
          else {
            const nativeId = this.nativeSessionId(team, session, member, threadId)
            running = nativeId !== null && (this.nativeState.get(nativeId)?.running === true || agents?.get?.(nativeId)?.status === 'running')
          }
          if (!running) continue
          try {
            await this.cancelMember(team, session, member, threadId)
          } catch (error) {
            this.logger?.warn?.(`team retire cancel failed for ${member.name}: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
    }
    const entries = Object.entries(team.nativeSessions ?? {}).filter(([, entry]) => matches(team.id, entry.sessionId, entry.memberId))
    const reason = memberId !== null ? 'team member removed' : 'team session deleted'
    for (const [nativeId] of entries) this.cancelNativeJobs(nativeId, reason)
    for (const pending of [...this.pendingApprovals.values()]) {
      if (matches(pending.teamId, pending.sessionId, pending.memberId)) this.settleApproval(pending.id, 'cancelled')
    }
    for (const pending of [...this.pendingQuestionRequests.values()]) {
      if (matches(pending.teamId, pending.sessionId, pending.memberId)) this.settleQuestion(pending.id, { answers: [] })
    }
    const keyMatches = (key) => {
      const [teamId, keySession, keyMember] = String(key).split('\u0000')
      return matches(teamId, keySession, keyMember)
    }
    for (const [key, waiter] of [...this.waiters.entries()]) {
      if (!keyMatches(key)) continue
      this.waiters.delete(key)
      try { waiter.reject(new Error(memberId !== null ? 'the member was removed from the team' : 'the team session was deleted')) } catch { /* settled */ }
    }
    for (const key of [...this.askQueues.keys()]) if (keyMatches(key)) this.askQueues.delete(key)
    for (const key of [...this.memberThread.keys()]) if (keyMatches(key)) this.memberThread.delete(key)
    for (const key of [...this.cellLastUserText.keys()]) if (keyMatches(key)) this.cellLastUserText.delete(key)
    for (const key of [...this.cellLastCommittedMarker.keys()]) if (keyMatches(key)) this.cellLastCommittedMarker.delete(key)
    for (const session of sessions) {
      for (const participantId of [...session.participantIds]) {
        const member = team.members[participantId]
        if (member !== undefined && (memberId === null || participantId === memberId)) await this.releaseParticipant(team, session, member)
      }
      // The task-board Session of a retired owner (or a deleted session) goes
      // too; older boards that predate the registry are archived here.
      const board = session.taskBoardSession ?? null
      if (board !== null && (memberId === null || board.memberId === memberId)) {
        if (!entries.some(([nativeId]) => nativeId === board.nativeSessionId) && typeof board.nativeSessionId === 'string') {
          entries.push([board.nativeSessionId, { memberId: board.memberId, sessionId: session.id }])
        }
        const handle = this.handles.get(`board\u0000${board.nativeSessionId}`)
        this.handles.delete(`board\u0000${board.nativeSessionId}`)
        if (handle !== undefined) {
          try { await handle.dispose?.() } catch { /* already gone */ }
        }
        this.store.setTaskBoardSession(team.id, session.id, null)
      }
    }
    const archived = []
    let seedsChanged = false
    for (const [nativeId] of entries) {
      await this.archiveNative(nativeId, 'team')
      archived.push(nativeId)
      this.transcriptCache.delete(nativeId)
      this.nativeState.delete(nativeId)
      this.stoppedNative.delete(nativeId)
      this.threadByNative.delete(nativeId)
      this.pendingQuestions.delete(nativeId)
      this.nativeIndex.delete(nativeId)
      if (this.contextSeeds.delete(`native:${nativeId}`)) seedsChanged = true
    }
    if (seedsChanged) this.persistContextSeeds()
    // Deliveries that will never land are reported as failed right away.
    for (const session of sessions) {
      for (const message of session.messages.slice(-300)) {
        const pending = Array.isArray(message?.delivery?.pendingIds) ? message.delivery.pendingIds : []
        const dropped = pending.filter((id) => memberId === null || id === memberId)
        if (dropped.length === 0) continue
        this.store.setMessageDelivery(team.id, session.id, message.id, {
          ...message.delivery,
          pendingIds: pending.filter((id) => !dropped.includes(id)),
          failedIds: [...(message.delivery.failedIds ?? []), ...dropped],
        })
      }
    }
    let recoveryChanged = false
    for (const map of [this.recoveryEntries, this.pendingRecoveryEntries]) {
      for (const [key, entry] of [...map.entries()]) {
        if (!matches(entry?.teamId, entry?.sessionId, entry?.memberId)) continue
        map.delete(key)
        recoveryChanged = true
      }
    }
    if (recoveryChanged) this.persistRunningSessions()
    const notifications = this.notifications.get(team.id)
    for (const [key, item] of [...(notifications?.entries() ?? [])]) {
      if (matches(team.id, item.sessionId, item.memberId)) notifications.delete(key)
    }
    if (notifications !== undefined && notifications.size === 0) this.notifications.delete(team.id)
    this.notify()
    return archived
  }

  isRetiring(teamId, sessionId, memberId) {
    const scopes = this.retiringScopes
    if (scopes === undefined || scopes.size === 0) return false
    for (const sessionScope of [sessionId, '*']) {
      for (const memberScope of [memberId, '*']) {
        if (scopes.has(`${teamId}\u0000${sessionScope}\u0000${memberScope}`)) return true
      }
    }
    return false
  }

  /** Throw when the member, its team session or its team was removed (possibly during an await). */
  assertCellLive(team, session, member) {
    const live = this.store.team(team.id) === team
      && team.members[member.id] === member
      && team.sessions[session.id] === session
      && session.participantIds.includes(member.id)
      && !this.isRetiring(team.id, session.id, member.id)
    if (!live) throw new Error(`member ${member.name} was removed from this team session`)
  }

  /** Dispose (and archive, when just created) a Session opened for a cell that was retired meanwhile. */
  async dropIfRetired(team, session, member, handle, createdId) {
    try {
      this.assertCellLive(team, session, member)
    } catch (error) {
      try { await handle.dispose?.() } catch { /* already gone */ }
      if (createdId !== null) await this.archiveNative(createdId, 'team')
      throw error
    }
  }

  persistContextSeeds() {
    try {
      mkdirSync(this.dataDir, { recursive: true })
      const temp = `${this.contextSeedFile}.tmp-${process.pid}`
      writeFileSync(temp, `${JSON.stringify({ version: 1, entries: Object.fromEntries(this.contextSeeds) })}\n`, 'utf8')
      renameSync(temp, this.contextSeedFile)
    } catch (error) {
      this.logger?.warn?.(`team context seed write failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Restore an archived Session of a removed member and stop tracking it. */
  /**
   * One-time cleanup for Sessions older builds lost track of: DSH Sessions
   * whose title follows the team pattern `<team> / <session>[ / thread] ·
   * <member>` (forks add ` (n)`, board Sessions ` · 任务板`) are registered as
   * secondary Sessions of that member, removed members included. Reads titles
   * through sessionQuery, so it only runs on explicit request.
   */
  async adoptOrphanTeamSessions(team) {
    const query = this.ctx.get('sessionQuery')
    if (query === undefined || query === null || typeof query.listSessions !== 'function' || typeof query.readTitleSnapshots !== 'function') {
      throw new Error('the native session query service is unavailable')
    }
    const known = new Set()
    for (const entry of this.store.allTeams()) {
      for (const nativeId of Object.keys(entry.nativeSessions ?? {})) known.add(nativeId)
      for (const session of Object.values(entry.sessions)) {
        for (const nativeId of this.sessionNativeIds(session)) known.add(nativeId)
        if (typeof session.taskBoardSession?.nativeSessionId === 'string') known.add(session.taskBoardSession.nativeSessionId)
      }
    }
    const records = await query.listSessions()
    const candidates = (Array.isArray(records) ? records : [])
      .map((record) => record?.header)
      .filter((header) => typeof header?.id === 'string' && header.origin !== 'subagent' && !isReviewSession(header.id) && !known.has(header.id))
      .map((header) => header.id)
    const titles = candidates.length === 0 ? [] : await query.readTitleSnapshots(candidates)
    const prefix = `${team.name} / `
    const counts = { ok: true, scanned: candidates.length, adopted: 0, unmatched: 0 }
    for (const result of titles) {
      const title = result?.status === 'fulfilled' ? String(result.value?.title?.title ?? '') : ''
      if (!title.startsWith(prefix)) continue
      const match = this.parseTeamSessionTitle(team, title.slice(prefix.length))
      if (match === null) {
        counts.unmatched += 1
        continue
      }
      this.store.registerNativeSession(team.id, result.sessionId, {
        memberId: match.memberId,
        sessionId: match.sessionId,
        threadId: match.threadId,
        role: 'secondary',
        origin: match.board ? 'board' : 'legacy',
        parentId: null,
        ...(this.isArchived(result.sessionId) ? { archivedAt: Date.now(), archivedBy: 'team' } : {}),
      })
      counts.adopted += 1
    }
    this.rebuildIndex()
    this.notify()
    return counts
  }

  /** Resolve `<session>[ / thread] · <member>[ (n)][ · 任务板]` against the team. */
  parseTeamSessionTitle(team, rest) {
    let text = rest.trim()
    let board = false
    if (text.endsWith(' · 任务板')) {
      board = true
      text = text.slice(0, -' · 任务板'.length)
    }
    const cut = text.lastIndexOf(' · ')
    if (cut < 0) return null
    const memberName = text.slice(cut + 3).replace(/\s*\(\d+\)$/u, '').trim().toLowerCase()
    const location = text.slice(0, cut)
    let memberId = this.store.findMemberByName(team, memberName)?.id ?? null
    if (memberId === null) {
      memberId = Object.entries(team.removedMembers ?? {}).find(([, removed]) => String(removed.name).toLowerCase() === memberName)?.[0] ?? null
    }
    if (memberId === null) return null
    // The longest matching session title wins, so "a / b" beats "a".
    const sessions = Object.values(team.sessions).sort((left, right) => right.title.length - left.title.length)
    for (const session of sessions) {
      if (location === session.title) return { memberId, sessionId: session.id, threadId: null, board }
      if (!location.startsWith(`${session.title} / `)) continue
      const threadTitle = location.slice(session.title.length + 3)
      const thread = Object.values(session.threads ?? {}).find((entry) => entry.title === threadTitle) ?? null
      return { memberId, sessionId: session.id, threadId: thread?.id ?? null, board }
    }
    return null
  }

  /** Archive registry Sessions nobody routes to: removed members, superseded and adopted legacy ones. */
  async archiveOrphanSessions(team) {
    let archived = 0
    for (const [nativeId, entry] of Object.entries(team.nativeSessions ?? {})) {
      if (entry.archivedAt !== null) continue
      const session = team.sessions[entry.sessionId]
      const removed = team.members[entry.memberId] === undefined
      const routed = !removed && session !== undefined && this.nativeRole(team, session, entry.memberId, entry.threadId, nativeId) !== 'secondary'
      if (routed || session?.taskBoardSession?.nativeSessionId === nativeId) continue
      if (!removed && entry.supersededAt === null && entry.origin !== 'legacy') continue
      await this.archiveNative(nativeId, 'team')
      archived += 1
    }
    this.notify()
    return { ok: true, archived }
  }

  async restoreRemovedMemberSession(team, nativeSessionId) {
    const entry = this.store.nativeEntry(team, nativeSessionId)
    if (entry === null || team.members[entry.memberId] !== undefined) throw new Error('not a Session of a removed member')
    await this.unarchive(nativeSessionId)
    this.store.forgetNativeSession(team.id, nativeSessionId)
    this.notify()
    return { ok: true, nativeSessionId }
  }

  dismissRemovedMemberSession(team, nativeSessionId) {
    const entry = this.store.nativeEntry(team, nativeSessionId)
    if (entry === null || team.members[entry.memberId] !== undefined) throw new Error('not a Session of a removed member')
    this.store.forgetNativeSession(team.id, nativeSessionId)
    this.notify()
    return { ok: true, nativeSessionId }
  }

  backgroundJobCount(team, member, precomputedSessions = null) {
    const sessions = Array.isArray(precomputedSessions) ? precomputedSessions : this.nativeSessions(team, member)
    const seen = new Set()
    for (const entry of sessions) {
      if (typeof entry?.nativeSessionId !== 'string' || entry.nativeSessionId === '' || !(entry.jobs > 0)) continue
      for (const job of this.runningJobs(entry.nativeSessionId)) seen.add(job.id)
    }
    return seen.size
  }

  /** Running background jobs of one member, with the command label and source session. */
  memberJobs(team, member) {
    const jobs = new Map()
    for (const entry of this.nativeSessions(team, member)) {
      if (typeof entry.nativeSessionId !== 'string' || entry.nativeSessionId === '') continue
      for (const job of this.runningJobs(entry.nativeSessionId)) {
        if (jobs.has(job.id)) continue
        jobs.set(job.id, {
          id: job.id,
          kind: job.kind ?? '',
          label: job.label ?? '',
          status: job.status,
          progress: job.progress ?? '',
          detail: job.detail ?? '',
          startedAt: job.startedAt ?? 0,
          teamSessionId: entry.teamSessionId,
          sessionTitle: entry.title,
          threadId: entry.threadId ?? null,
          threadTitle: entry.threadTitle ?? null,
          nativeSessionId: entry.nativeSessionId,
        })
      }
    }
    return [...jobs.values()].sort((left, right) => right.startedAt - left.startedAt)
  }

  note(team, session, member, kind, text) {
    return appendMemberNote(this.dataDir, team.id, member, kind === 'skills' ? 'skills' : 'memory', text, session.id)
  }

  async currentMembership(nativeSessionId) {
    return this.membershipForNative(nativeSessionId)
  }

  async releaseParticipant(team, session, member) {
    const key = cellKey(team.id, session.id, member.id)
    for (const codexKey of [...this.codexServers.keys()]) {
      if (codexKey === key || codexKey.startsWith(`${key}\u0000`)) this.closeCodexAppServer(codexKey)
    }
    for (const [codexKey, codexChild] of [...this.codexChildren.entries()]) {
      if (!codexKey.startsWith(key)) continue
      this.codexChildren.delete(codexKey)
      try {
        if (codexChild.pid !== undefined && process.platform !== 'win32') process.kill(-codexChild.pid, 'SIGTERM')
        else codexChild.kill?.('SIGTERM')
      } catch { /* already exited */ }
    }
    for (const codexKey of [...this.codexState.keys()]) {
      if (codexKey === key || codexKey.startsWith(`${key}\u0000`)) this.codexState.delete(codexKey)
    }
    for (const codexKey of [...this.codexThreads.keys()]) {
      if (codexKey === key || codexKey.startsWith(`${key}\u0000`)) this.forgetCodexThread(codexKey)
    }
    for (const pending of [...this.pendingApprovals.values()]) {
      if (pending.teamId === team.id && pending.sessionId === session.id && pending.memberId === member.id) {
        this.settleApproval(pending.id, 'cancelled')
      }
    }
    for (const pending of [...this.pendingQuestionRequests.values()]) {
      if (pending.teamId === team.id && pending.sessionId === session.id && pending.memberId === member.id) {
        this.settleQuestion(pending.id, { answers: [] })
      }
    }
    const nativeIds = new Set()
    for (const [threadId, thread] of Object.entries(session.threads ?? {})) {
      const nativeId = thread.participantSessions?.[member.id]
      if (typeof nativeId !== 'string') continue
      nativeIds.add(nativeId)
      const threadKey = cellKey(team.id, session.id, member.id, threadId)
      const handle = this.handles.get(threadKey)
      this.handles.delete(threadKey)
      this.agents.delete(threadKey)
      this.nativeIndex.delete(nativeId)
      this.nativeState.delete(nativeId)
      this.threadByNative.delete(nativeId)
      if (handle !== undefined) {
        try { await handle.dispose?.() } catch { /* old session may already be gone */ }
      }
    }
    const nativeId = this.nativeSessionId(team, session, member)
    const handle = this.handles.get(key)
    this.handles.delete(key)
    this.agents.delete(key)
    if (nativeId !== null && !nativeIds.has(nativeId)) {
      this.nativeIndex.delete(nativeId)
      this.nativeState.delete(nativeId)
      this.threadByNative.delete(nativeId)
      if (handle !== undefined) {
        try { await handle.dispose?.() } catch { /* old session may already be gone */ }
      }
    }
  }

  async releaseTeam(team) {
    for (const session of Object.values(team.sessions)) await this.releaseSession(team, session)
  }

  async releaseSession(team, session) {
    for (const memberId of [...session.participantIds]) {
      const member = team.members[memberId]
      if (member !== undefined) await this.releaseParticipant(team, session, member)
    }
  }

  async releaseMember(team, member) {
    for (const session of Object.values(team.sessions)) {
      if (session.participantIds.includes(member.id)) await this.releaseParticipant(team, session, member)
    }
  }

  async resetParticipantSession(team, session, member) {
    await this.releaseParticipant(team, session, member)
    const previous = session.participantSessions[member.id] ?? null
    this.setPendingOrigin(cellKey(team.id, session.id, member.id), 'reset', previous)
    this.store.setParticipantNativeSession(team.id, session.id, member.id, null)
    if (previous !== null) await this.archiveNative(previous, 'team')
    this.rebuildIndex()
    this.notify()
  }

  /**
   * Forget every native Session a member owns in this team session (the
   * default cell and all thread cells), so the next prompt starts with no
   * conversation context. `/new` uses this before sending.
   */
  async resetMemberSessions(team, session, member) {
    await this.releaseParticipant(team, session, member)
    // The old Sessions stay registered as superseded secondaries and are
    // archived, so they leave the Session list but remain restorable.
    const superseded = []
    const previous = session.participantSessions?.[member.id]
    if (previous !== undefined) {
      this.setPendingOrigin(cellKey(team.id, session.id, member.id), 'fresh', previous)
      this.store.setParticipantNativeSession(team.id, session.id, member.id, null)
      superseded.push(previous)
    }
    for (const thread of Object.values(session.threads ?? {})) {
      const threadPrevious = thread.participantSessions?.[member.id]
      if (threadPrevious === undefined) continue
      this.setPendingOrigin(cellKey(team.id, session.id, member.id, thread.id), 'fresh', threadPrevious)
      this.store.setThreadParticipantNativeSession(team.id, session.id, thread.id, member.id, null)
      superseded.push(threadPrevious)
    }
    for (const nativeId of superseded) await this.archiveNative(nativeId, 'team')
    this.rebuildIndex()
  }

  async onMembersChanged() {
    this.rebuildIndex()
    for (const pending of this.pendingApprovals.values()) {
      if (pending.human) continue
      const team = this.store.team(pending.teamId)
      if (team && this.securityReviewer(team, team.members[pending.memberId])?.id !== pending.reviewerId) {
        this.promoteApproval(pending, 'reviewer_unavailable')
      }
    }
    this.notify()
  }

  // ---- Running-turn recovery ------------------------------------------------
  // DSH native Sessions persist, but their in-flight turns die with the Host.
  // Mark a turn as running as soon as it starts, then reopen and continue the
  // marked turns on the next Host start.

  loadContextSeeds() {
    try {
      const parsed = JSON.parse(readFileSync(this.contextSeedFile, 'utf8'))
      for (const key of Object.keys(parsed?.entries ?? {})) {
        if (typeof key === 'string' && key !== '') this.contextSeeds.set(key, Number(parsed.entries[key]) || 0)
      }
      // Roster signatures ride along with the seeds: without them every restart
      // would re-announce an unchanged roster to each seeded Session.
      for (const [key, value] of Object.entries(parsed?.rosters ?? {})) {
        if (typeof key === 'string' && key !== '' && typeof value === 'string') this.rosterSignatures.set(key, value)
      }
    } catch {
      /* a missing or corrupt seed file just means the next prompt seeds context again */
    }
  }

  saveContextSeeds() {
    mkdirSync(this.dataDir, { recursive: true })
    const temp = `${this.contextSeedFile}.tmp-${process.pid}`
    writeFileSync(temp, `${JSON.stringify({ version: 1, entries: Object.fromEntries(this.contextSeeds), rosters: Object.fromEntries(this.rosterSignatures) })}\n`, 'utf8')
    renameSync(temp, this.contextSeedFile)
  }

  contextSeeded(key) {
    return this.contextSeeds.has(key)
  }

  markContextSeeded(key) {
    if (typeof key !== 'string' || key === '' || this.contextSeeds.has(key)) return
    this.contextSeeds.set(key, Date.now())
    while (this.contextSeeds.size > 4000) this.contextSeeds.delete(this.contextSeeds.keys().next().value)
    this.saveContextSeeds()
  }

  /** Load the previous Host's running snapshot before new sends can rewrite it. */
  loadPendingRecoverySessions() {
    try {
      const parsed = JSON.parse(readFileSync(this.recoveryFile, 'utf8'))
      const entries = Array.isArray(parsed?.entries) ? parsed.entries : []
      for (const entry of entries) {
        if (entry === null || typeof entry !== 'object' || typeof entry.key !== 'string' || entry.key === '') continue
        this.pendingRecoveryEntries.set(entry.key, entry)
      }
    } catch {
      /* no previous snapshot */
    }
  }

  markRunningSession(team, session, member, threadId, mode, extra = {}) {
    const key = cellKey(team.id, session.id, member.id, threadId)
    this.pendingRecoveryEntries.delete(key)
    const previous = this.recoveryEntries.get(key)
    this.recoveryEntries.set(key, {
      key,
      mode,
      teamId: team.id,
      sessionId: session.id,
      sessionTitle: session.title,
      memberId: member.id,
      memberName: member.name,
      threadId: threadId ?? null,
      startedAt: previous?.startedAt ?? Date.now(),
      ...extra,
    })
    this.persistRunningSessions()
  }

  updateRunningSession(team, session, member, threadId, patch) {
    const key = cellKey(team.id, session.id, member.id, threadId)
    const entry = this.recoveryEntries.get(key)
    if (entry === undefined) return
    this.recoveryEntries.set(key, { ...entry, ...patch })
    this.persistRunningSessions()
  }

  clearRunningSession(team, session, member, threadId) {
    const key = cellKey(team.id, session.id, member.id, threadId)
    const pending = this.pendingRecoveryEntries.delete(key)
    if (!this.recoveryEntries.delete(key) && !pending) return
    this.persistRunningSessions()
  }

  persistRunningSessions() {
    if (this.runningSessionsPersistInFlight === true) {
      this.runningSessionsPersistPending = true
      return
    }
    this.runningSessionsPersistInFlight = true
    void (async () => {
      try {
        do {
          this.runningSessionsPersistPending = false
          await mkdirAsync(this.dataDir, { recursive: true })
          const temporary = `${this.recoveryFile}.tmp-${process.pid}`
          const merged = new Map(this.pendingRecoveryEntries)
          for (const [key, entry] of this.recoveryEntries) merged.set(key, entry)
          await writeFileAsync(temporary, JSON.stringify({ version: 1, updatedAt: Date.now(), entries: [...merged.values()] }))
          await renameAsync(temporary, this.recoveryFile)
        } while (this.runningSessionsPersistPending === true)
      } catch (error) {
        this.logger?.warn?.(`team recovery snapshot write failed: ${error instanceof Error ? error.message : String(error)}`)
      } finally {
        this.runningSessionsPersistInFlight = false
      }
    })()
  }

  persistRunningSessionsSync() {
    try {
      mkdirSync(this.dataDir, { recursive: true })
      const temporary = `${this.recoveryFile}.tmp`
      const merged = new Map(this.pendingRecoveryEntries)
      for (const [key, entry] of this.recoveryEntries) merged.set(key, entry)
      writeFileSync(temporary, JSON.stringify({ version: 1, updatedAt: Date.now(), entries: [...merged.values()] }))
      renameSync(temporary, this.recoveryFile)
    } catch (error) {
      this.logger?.warn?.(`team recovery snapshot write failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Catch team member turns closed as `interrupted` by a Host exit even when
   * running-sessions.json was not written (for example a hard kill). Continue
   * them once per process; existing recovery entries and running agents win.
   */
  async recoverInterruptedTurns() {
    if (this.disposed) return { recovered: 0 }
    const controller = this.ctx.get('sessionController')
    if (controller === undefined || controller === null || typeof controller.prompt !== 'function') return { recovered: 0 }
    let recovered = 0
    for (const team of this.store.allTeams()) {
      for (const session of Object.values(team.sessions)) {
        if (session.archived === true) continue
        for (const memberId of session.participantIds) {
          const member = team.members[memberId]
          if (member === undefined || this.isCodexMember(member) || this.isSecurityReviewer(member)) continue
          const nativeSessionId = this.nativeSessionId(team, session, member)
          if (nativeSessionId === null) continue
          const key = cellKey(team.id, session.id, member.id, null)
          if (this.recoveryEntries.has(key) || this.pendingRecoveryEntries.has(key)) continue
          const agent = this.ctx.get('agents')?.get?.(nativeSessionId)
          if (agent === undefined || agent === null || agent.status === 'running') continue
          try {
            const events = typeof agent.session?.snapshotEvents === 'function' ? agent.session.snapshotEvents() : []
            let ending = null
            for (let index = events.length - 1; index >= 0; index -= 1) {
              const event = events[index]
              if (event?.type === 'turn/end') { ending = event; break }
              if (event?.type === 'turn/start' || event?.type === 'user/message') break
            }
            if (ending === null || ending.data?.reason?.kind !== 'interrupted') continue
            // A liveness probe or a task-maintenance prompt is not work to continue.
            if (isQuietPrompt(turnPromptText(events, events.indexOf(ending)))) continue
            if (this.interruptedRecovered.has(nativeSessionId)) continue
            if (events[events.length - 1]?.seq !== ending.seq) continue
            this.interruptedRecovered.add(nativeSessionId)
            await this.sendFromUser(team, session, [member], 'Continue the interrupted work from where you stopped. Do not repeat completed steps.', { hidden: true, threadId: null })
            this.markRunningSession(team, session, member, null, 'native', { nativeSessionId })
            recovered += 1
          } catch (error) {
            this.logger?.warn?.(`team interrupted-turn recovery failed for ${member.name}: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
    }
    if (recovered > 0) this.notify()
    return { recovered }
  }

  async recoverRunningSessions(attempt) {
    if (this.disposed || this.recoveryStarted) return
    const agents = this.ctx.get('agents')
    const controller = this.ctx.get('sessionController')
    if (agents === undefined || agents === null || typeof agents.create !== 'function'
      || controller === undefined || controller === null || typeof controller.prompt !== 'function') {
      if (attempt < 10) {
        setTimeout(() => { if (!this.disposed) void this.recoverRunningSessions(attempt + 1) }, 2000).unref?.()
      }
      return
    }
    this.recoveryStarted = true
    let recovered = 0
    const entries = [...this.pendingRecoveryEntries.values()]
    for (const entry of entries) {
      if (this.disposed) return
      if (entry === null || typeof entry !== 'object' || typeof entry.teamId !== 'string') continue
      // A new send may have taken over the same cell while recovery waited for
      // the native session services. Its live turn owns the cell now.
      if (entry.key !== undefined && this.recoveryEntries.has(entry.key)) {
        this.pendingRecoveryEntries.delete(entry.key)
        this.persistRunningSessions()
        continue
      }
      const team = this.store.team(entry.teamId)
      const session = team?.sessions?.[entry.sessionId]
      const member = team?.members?.[entry.memberId]
      if (team === null || team === undefined || session === undefined || member === undefined || session.archived === true) {
        if (typeof entry.key === 'string') {
          this.pendingRecoveryEntries.delete(entry.key)
          this.persistRunningSessions()
        }
        continue
      }
      const threadId = typeof entry.threadId === 'string' && entry.threadId !== '' ? entry.threadId : null
      if (threadId !== null && session.threads?.[threadId] === undefined) {
        if (typeof entry.key === 'string') {
          this.pendingRecoveryEntries.delete(entry.key)
          this.persistRunningSessions()
        }
        continue
      }
      try {
        if (entry.mode === 'codex') {
          const state = this.codexMemberState(team, session, member, threadId)
          const cwd = this.store.workspacePath(team, session)
          this.codexState.set(this.codexCell(team, session, member, threadId), {
            ...state,
            running: false,
            status: 'stopped',
            threadId: typeof entry.codexThreadId === 'string' && entry.codexThreadId !== '' ? entry.codexThreadId : state.threadId,
            threadCwd: typeof entry.codexCwd === 'string' && entry.codexCwd !== '' ? entry.codexCwd : cwd,
            activity: appendActivity(state.activity, { kind: 'status', text: 'recovering after Host restart', at: Date.now() }),
          })
          await this.sendFromUser(team, session, [member], 'Continue the interrupted work from where you stopped. Do not repeat completed steps.', { hidden: true, threadId })
          this.markRunningSession(team, session, member, threadId, 'codex', { codexCwd: entry.codexCwd ?? cwd, codexThreadId: entry.codexThreadId ?? null })
        } else {
          const nativeId = this.nativeSessionId(team, session, member, threadId)
          if (nativeId === null) continue
          if (typeof entry.nativeSessionId === 'string' && entry.nativeSessionId !== nativeId) continue
          await this.ensureAgent(team, session, member, threadId)
          const state = await this.nativeResumeState(nativeId)
          if (state.running) {
            this.markRunningSession(team, session, member, threadId, 'native', { nativeSessionId: nativeId })
          } else if (state.resumable) {
            // A stopped or failed turn has a persisted ending and can be
            // resumed in place.
            await this.resumeNative(nativeId)
            this.markRunningSession(team, session, member, threadId, 'native', { nativeSessionId: nativeId })
          } else {
            // No ending means the Host died while the turn was still active:
            // continuing is correct. A completed ending must not get a phantom
            // "Continue" prompt.
            const ending = await this.nativeTurnEnding(nativeId)
            // A completed turn also has no resumable ending. The session log is
            // the tie-breaker between "already completed" and a Host crash.
            if (ending === null && !this.nativeTurnCompletedAfter(nativeId, entry.startedAt)) {
              await this.sendFromUser(team, session, [member], 'Continue the interrupted work from where you stopped. Do not repeat completed steps.', { hidden: true, threadId })
              this.markRunningSession(team, session, member, threadId, 'native', { nativeSessionId: nativeId })
            } else {
              this.logger?.info?.(`team did not resume ${member.name}: latest turn already ended as ${ending?.kind ?? 'completed'}`)
            }
          }
        }
        recovered += 1
      } catch (error) {
        this.logger?.warn?.(`team running-session recovery failed for ${member.name}: ${error instanceof Error ? error.message : String(error)}`)
      } finally {
        if (typeof entry.key === 'string') {
          this.pendingRecoveryEntries.delete(entry.key)
          this.persistRunningSessions()
        }
      }
    }
    this.persistRunningSessions()
    if (recovered > 0) {
      this.notify()
      this.logger?.info?.(`team recovered ${recovered} running member session(s) after restart`)
    }
  }

  async dispose() {
    this.disposed = true
    this.reviewCalls.clear()
    clearInterval(this.followUps.timer)
    if (this.reviewerBootstrapTimer !== null) {
      clearTimeout(this.reviewerBootstrapTimer)
      this.reviewerBootstrapTimer = null
    }
    if (this.recoveryTimer !== null) {
      clearTimeout(this.recoveryTimer)
      this.recoveryTimer = null
    }
    // Keep the last running snapshot so the next Host can continue the turns.
    this.persistRunningSessionsSync()
    if (this.approvalPoll !== null) {
      clearInterval(this.approvalPoll)
      this.approvalPoll = null
    }
    if (this.humanAlertTimer !== null) {
      clearInterval(this.humanAlertTimer)
      this.humanAlertTimer = null
    }
    if (this.humanAlertBootstrap !== null) {
      clearTimeout(this.humanAlertBootstrap)
      this.humanAlertBootstrap = null
    }
    if (this.probeTimer !== null) {
      clearInterval(this.probeTimer)
      this.probeTimer = null
    }
    if (this.probeBootstrap !== null) {
      clearTimeout(this.probeBootstrap)
      this.probeBootstrap = null
    }
    if (this.interruptedRecoveryTimer !== null) {
      clearTimeout(this.interruptedRecoveryTimer)
      this.interruptedRecoveryTimer = null
    }
    if (this.maintenanceRearmTimer !== null && this.maintenanceRearmTimer !== undefined) {
      clearTimeout(this.maintenanceRearmTimer)
      this.maintenanceRearmTimer = null
    }
    for (const entry of this.maintenance.values()) {
      if (entry.timer !== null) clearTimeout(entry.timer)
      entry.timer = null
    }
    for (const key of [...this.codexServers.keys()]) this.closeCodexAppServer(key)
    for (const [key, child] of [...this.codexChildren.entries()]) {
      this.codexChildren.delete(key)
      try {
        if (child?.pid !== undefined && process.platform !== 'win32') process.kill(-child.pid, 'SIGTERM')
        else child?.kill?.('SIGTERM')
      } catch { /* already exited */ }
    }
    if (typeof this.approvalListener === 'function') {
      try { this.approvalListener() } catch { /* already disposed */ }
      this.approvalListener = null
    }
    if (typeof this.questionListener === 'function') {
      try { this.questionListener() } catch { /* already disposed */ }
      this.questionListener = null
    }
    for (const id of [...this.pendingApprovals.keys()]) this.settleApproval(id, 'cancelled')
    await this.reviews.dispose()
    for (const id of [...this.pendingQuestionRequests.keys()]) this.settleQuestion(id, { answers: [] })
    for (const waiter of [...this.waiters.values()]) {
      try {
        waiter.reject(new Error('team plugin is shutting down'))
      } catch {
        /* ignore */
      }
    }
    this.waiters.clear()
    const handles = [...this.handles.values()]
    this.handles.clear()
    this.agents.clear()
    for (const handle of handles) {
      try {
        await handle.dispose?.()
      } catch {
        /* teardown is best effort */
      }
    }
    for (const dispose of this.presetDisposers.splice(0)) {
      try { await dispose() } catch { /* teardown is best effort */ }
    }
  }
}
