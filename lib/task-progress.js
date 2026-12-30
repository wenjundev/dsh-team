// Delivery and execution are separate observations. Only a matching member
// reply, task log or verified external transition advances a task's clock.
import { randomUUID } from 'node:crypto'
import { mentionsRequest, trackedMergeRequests } from './mr-links.js'

const MINUTE = 60000
const short = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 280)

export function recordEvidence(task, key, text, at) {
  if (!task || task.status === 'done' || !text) return false
  const entries = task.recentEvidence ?? []
  const previous = entries.find((row) => row.key === key)
  if (previous && (previous.at > at || previous.text === short(text))) return false
  const row = { key, id: randomUUID(), text: short(text), at, readAt: null }
  task.recentEvidence = [...entries.filter((r) => r.key !== key), row].sort((a, b) => a.at - b.at).slice(-6)
  return true
}

export function pendingEvidence(task) {
  const rows = task.recentEvidence ?? []
  const covered = rows.findIndex((row) => row.id === task.leadSummary?.evidenceId)
  return rows.slice(covered + 1).filter((r) => r.at >= (task.leadSummary?.at ?? 0))
}

export function briefing(task) {
  const updates = pendingEvidence(task)
  const last = updates.at(-1)
  if (!last) return task.leadSummary ?? null
  return { ...task.leadSummary, id: last.id, readAt: last.readAt, updates }
}

export function identifyWork(team, state, taskId, text, ref) {
  const linked = ref && Object.values(state.items).find((row) => row.ref === ref)
  const mrs = trackedMergeRequests(team).filter((mr) => mentionsRequest(text, mr))
  const mr = team.mergeRequests[linked?.mrId] ?? (mrs.length === 1 ? mrs[0] : null)
  const ids = [...text.matchAll(/\b\d{7,10}\b/g)].map((m) => m[0])
  const jobs = Object.values(state.jobs ?? {}).filter((job) => ids.includes(job.id) || ids.includes(job.first))
  const jobTasks = [...new Set(jobs.map((job) => job.taskId).filter(Boolean))]
  return {
    taskId: taskId ?? linked?.taskId ?? linked?.relatedTaskId ?? mr?.taskId ?? (jobTasks.length === 1 ? jobTasks[0] : null),
    mrId: mr?.id ?? null, head: mr?.headSha ?? null,
  }
}

export function beginDelegation(state, session, member, message, requestId, work) {
  const receipts = state.receipts ??= {}
  const receipt = {
    ...work, sessionId: session.id, threadId: message.threadId ?? null, requestId,
    memberId: member.id, messageId: message.id, sentAt: message.at, status: 'sending',
  }
  receipts[message.id] = receipt
  const old = Object.keys(receipts).filter((id) => !state.items[id])
  for (const id of old.slice(0, -200)) delete receipts[id]
  return receipt
}

export function acknowledge(receipt, status, now = Date.now()) {
  if (!receipt || ['reported', 'failed'].includes(receipt.status)) return
  if (status === 'delivered' && receipt.status === 'started') return
  receipt.status = status
  receipt[status + 'At'] = now
}

export function matchReplies(state, session, member, message, work) {
  const candidates = Object.values(state.items).filter((i) => i.kind === 'ask' && i.sessionId === session.id
    && i.memberId === member.id && i.threadId === (message.threadId ?? null) && !i.question && !i.paused)
  const requests = []
  for (const item of candidates) {
    const receipt = state.receipts?.[item.messageId]
    if (receipt?.status === 'failed') continue
    if (work.taskId && receipt?.taskId && work.taskId !== receipt.taskId) continue
    if (work.mrId && receipt?.mrId && work.mrId !== receipt.mrId) continue
    const explicit = (work.taskId && work.taskId === receipt?.taskId) || (work.mrId && work.mrId === receipt?.mrId)
    if (!explicit && candidates.length !== 1) continue
    if (!explicit && session.messages.some((m) => m.at > item.since && m.at < message.at && m.role === 'user' && m.name === 'user'
      && (m.memberId === member.id || m.delivery?.memberIds?.includes(member.id)))) continue
    if (receipt) {
      acknowledge(receipt, message.error ? 'failed' : 'reported', message.at)
      receipt.replyId = message.id
      work.taskId ??= receipt.taskId
      work.mrId ??= receipt.mrId
    }
    requests.push(item.messageId)
    delete state.items[item.messageId]
  }
  return requests
}

export function taskProgress(state, task, now) {
  const receipts = Object.values(state.receipts ?? {}).filter((r) => r.taskId === task.id && r.sentAt >= task.statusAt)
  const latest = receipts.at(-1)
  const ownerLog = task.log.findLast((r) => (r.actor === task.assigneeId || task.collaboratorIds.includes(r.actor)) && ['progress', 'mr'].includes(r.kind))
  const jobs = Object.values(state.jobs ?? {}).filter((r) => r.taskId === task.id)
  const evidenceAt = Math.max(task.statusAt, ownerLog?.at ?? 0, task.recentEvidence?.at(-1)?.at ?? 0, ...jobs.map((r) => r.changedAt))
  const idleMinutes = Math.max(0, Math.floor((now - evidenceAt) / MINUTE))
  const waitingForReply = latest && latest.sentAt > evidenceAt && !['failed', 'reported'].includes(latest.status)
  let issue = null
  if (latest?.status === 'failed' && latest.sentAt >= evidenceAt) issue = '派工失败，需核实并重新协调'
  else if (waitingForReply && !latest.startedAt && now - latest.sentAt >= 2 * MINUTE) issue = '派工后没有成员开始处理的记录'
  else if (waitingForReply && now - latest.sentAt >= 15 * MINUTE) issue = '已派工，尚未收到对应回报'
  else if (idleMinutes >= 30) issue = '超过 30 分钟未见新的任务进展，核实作业实际进度'
  else if (!latest && idleMinutes >= 10 && !jobs.some((job) => job.chain === 'running')) issue = '需要核实成员是否已接手'
  return { evidenceAt, idleMinutes, issue, latest, jobs }
}
