/**
 * The single model-facing `team` tool.
 *
 * It is registered globally, then scoped by the caller's native Session:
 * the runtime knows which team/session/member that Session belongs to.
 * A member may work with the team task board and workspaces, ask another
 * participant of the same team session and remember notes; it never invents
 * another member's reply.
 */
import { mrLinks, trackedMergeRequests } from './mr-links.js'
import { recallMemberNotes } from './memory.js'
import { MR_STATUSES, SUMMARY_FIELDS, TASK_PRIORITIES, TASK_STATUSES } from './store.js'
import { pendingEvidence } from './task-progress.js'

function clip(value, limit) {
  const text = value === undefined || value === null ? '' : String(value)
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

/** Resolve a member by id or exact (case-insensitive) name. */
function resolveMember(store, team, ref) {
  const target = String(ref ?? '').trim()
  if (target.length === 0) return null
  if (Object.hasOwn(team.members, target)) return team.members[target]
  return store.findMemberByName(team, target)
}

/** Resolve a team session by id or exact (case-insensitive) title. */
function resolveSession(store, team, ref) {
  const target = String(ref ?? '').trim()
  if (target.length === 0) return null
  return team.sessions[target] ?? store.findSessionByName(team, target)
}

/** Resolve a workspace by id or exact (case-insensitive) name. */
function resolveWorkspace(store, team, ref) {
  const target = String(ref ?? '').trim()
  if (target.length === 0) return null
  return store.findWorkspace(team, target)
}

function lastUpdateLine(store, team, task) {
  const last = store.taskLastUpdate(team, task)
  return last === null ? null : `${new Date(last.at).toISOString().slice(0, 16)} ${last.actorName}: ${clip(last.text, 160)}`
}

/** Compact task row for lists: the description is a short preview, progress is the latest log line. */
function compactTask(team, task, store = null) {
  return {
    id: task.id,
    number: task.number ?? null,
    title: task.title,
    status: task.status,
    priority: task.priority,
    assignee: team.members[task.assigneeId]?.name ?? null,
    collaborators: (Array.isArray(task.collaboratorIds) ? task.collaboratorIds : []).map((id) => team.members[id]?.name ?? id),
    session: team.sessions[task.sessionId]?.title ?? null,
    workspace: team.workspaces[task.workspaceId]?.name ?? null,
    description: clip(task.description, 160),
    ...(task.result.trim() === '' ? {} : { result: clip(task.result, 120) }),
    lastUpdate: store === null ? null : lastUpdateLine(store, team, task),
    updatedAt: task.updatedAt,
  }
}

/** One task in full, for the "task" action. */
function fullTask(store, team, task) {
  return {
    ...compactTask(team, task, store),
    description: task.description,
    result: task.result,
    leadSummary: task.leadSummary ?? null,
    recentUpdates: pendingEvidence(task),
    origin: task.origin ?? 'manual',
    completedBy: task.completedBy ?? null,
    formerAssignee: task.formerAssigneeId ? (team.removedMembers?.[task.formerAssigneeId]?.name ?? null) : null,
    mergedFrom: (task.mergedFrom ?? []).map((entry) => `#${entry.number ?? '?'} ${entry.title}`),
    mergeRequests: trackedMergeRequests(team).filter((mr) => mr.taskId === task.id).map((mr) => ({ url: mr.url, status: mr.status, reviewers: Array.isArray(mr.reviewers) ? mr.reviewers : [] })),
    log: (task.log ?? []).slice(-30).map((row) => ({
      at: new Date(row.at).toISOString().slice(0, 16),
      actor: row.actor === 'user' || row.actor === 'system' ? row.actor : (team.members[row.actor]?.name ?? team.removedMembers?.[row.actor]?.name ?? row.actor),
      kind: row.kind,
      text: row.text,
    })),
  }
}

/** Tool actions that change board state; the panel refreshes after them. */
const MUTATING_ACTIONS = new Set(['setRole', 'createTask', 'updateTask', 'mergeTasks', 'deleteTask', 'logTask', 'submitMR', 'updateMR', 'addMRReviewer'])
const TASK_LIST_LIMIT = 60

function compactMergeRequest(team, mr) {
  return {
    id: mr.id,
    title: mr.title,
    url: mr.url,
    status: mr.status,
    author: team.members[mr.authorId]?.name ?? null,
    reviewers: Array.isArray(mr.reviewers) ? mr.reviewers : [],
    task: team.tasks[mr.taskId]?.number ?? null,
    sourceBranch: mr.sourceBranch,
    targetBranch: mr.targetBranch,
    createdAt: mr.createdAt,
    updatedAt: mr.updatedAt,
    mergedAt: mr.mergedAt,
    headSha: mr.headSha ?? null,
    rollout: mr.rollout ?? null,
  }
}

/**
 * Resolve one optional task reference from the tool arguments. An empty string
 * clears the reference, an unknown non-empty value is a user-facing error.
 */
function optionalRef(resolve, store, team, ref, label) {
  const target = typeof ref === 'string' ? ref.trim() : ''
  if (target.length === 0) return { value: null }
  const found = resolve(store, team, target)
  if (found === null) return { error: `unknown ${label}: ${target}` }
  return { value: found }
}

export function buildTeamTool({ ctx, store, runtime }) {
  const tool = {
    name: 'team',
    description:
      'Work with the current member team and the current team session. Actions: "members" lists participants of this session with their team role; "setRole" (leader only) sets a member role (≤80 chars) and responsibilities (≤2000 chars); "sessions" lists the team sessions the caller participates in; ' +
      '"tasks" lists open team tasks as compact rows (status "all" or a single status widens it; optional assignee filter); "task" returns one task in full with its progress log; "logTask" appends a short progress note (≤400 chars) to a task, the main way to report progress; "createTask" adds an item to this team task board, allowed for the team leader or for a member the latest user message explicitly mentions together with the request (for example "@you /task ..."), and only when the user intends a team task item (not a cluster job, local test or execution step); update existing tasks for follow-ups; "updateTask" edits a task; "mergeTasks" consolidates related tasks into one survivor; "deleteTask" removes an empty duplicate task. Members move tasks to review for completion and only the user can mark a task done; a task\'s assignee and the team leader may rewrite every field, including fields the user edited, while other members must not overwrite user-edited fields; ' +
      '"workspaces" lists team workspaces; "ask" delegates to a participant in the same session. With leader follow-ups enabled the leader dispatches by default without waiting. Other asks wait for the reply. "remember" appends a durable note to the current team session memory or a reusable skill shared across sessions; "recall" searches the current team session memory/experience by query and returns the most relevant entries (the per-prompt memory section is intentionally only a relevance-selected excerpt). ' +
      'Use "ask" when another participant has relevant context; do not invent their reply. "mergeRequests" reads the full team MR list (default open, including unlinked MRs). ' +
      'After approving an MR, a reviewer records their own approval with "addMRReviewer" (mr accepts id, URL, unique title, PR #N or !N); it appends only the calling member after the MR author and never allows the author. ' +
      'The leader uses "followUps" to list outstanding items or read one full report by ref, and "followUp" with ref, outcome and note to record the action taken. Check existing authority and evidence first. For decisions only the user can make, askUser creates an independent panel card. Continue unrelated work. To resume an explicitly reauthorized paused task, use resumed on its ref and cite the returned resumeAnswerRef as answerRef. ' +
      'Use "summarizeTask" (leader only) with task and summary for a concise cumulative briefing after important findings, changes, deployment or progress. Read "task" first, retain earlier key facts and distinguish unverified items.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['members', 'setRole', 'sessions', 'tasks', 'task', 'logTask', 'createTask', 'updateTask', 'mergeTasks', 'deleteTask', 'mergeRequests', 'submitMR', 'updateMR', 'addMRReviewer', 'workspaces', 'ask', 'remember', 'recall', 'followUps', 'followUp', 'summarizeTask'],
        },
        member: { type: 'string', description: 'Member name or id for ask or setRole. For submitMR or updateMR, only the leader can specify a verified author.' },
        role: { type: 'string', description: 'Short team role label for "setRole", for example "backend reviewer".' },
        responsibilities: { type: 'string', description: 'Responsibilities text for "setRole".' },
        message: { type: 'string', description: 'Task/message sent to the participant for "ask".' },
        wait: { type: 'boolean', description: 'Leader delegation is asynchronous when follow-ups are enabled. Only set true for an immediate dependency. All other asks remain synchronous.' },
        ref: { type: 'string', description: 'Follow-up reference for followUp, followUps or related ask.' },
        answerRef: { type: 'string', description: 'For resumed only, the matching later user answer from resumeAnswerRef.' },
        outcome: { type: 'string', enum: ['reviewed', 'assigned', 'waiting', 'askUser', 'paused', 'resumed', 'resolved'] },
        reviewers: { type: 'array', items: { type: 'string' }, description: 'Two reviewer names for assigned.' },
        nextMinutes: { type: 'integer', minimum: 1, maximum: 60, description: 'Time to recheck waiting work.' },
        summary: {
          type: 'object', additionalProperties: false, required: SUMMARY_FIELDS,
          properties: Object.fromEntries(SUMMARY_FIELDS.map((key) => [key, { type: 'string', minLength: 1, maxLength: 600 }])),
          description: 'Leader briefing for summarizeTask or followUp. Include verified conclusion, code/MR/SHA, deployment and job IDs, progress and next steps. State unknown or not applicable explicitly.',
        },
        kind: { type: 'string', enum: ['memory', 'skills', 'both'], description: 'File to append for "remember", or which files to search for "recall".' },
        note: { type: 'string', description: 'Durable note for remember, or action and evidence for followUp. For askUser, a self-contained question without secrets.' },
        query: { type: 'string', description: 'Search text for "recall" (task keywords, error text, domain terms).' },
        task: { type: 'string', description: 'Task id, number (#12) or exact title for "task", "logTask", "updateTask", "mergeTasks" or "deleteTask".' },
        merge: { type: 'array', items: { type: 'string' }, description: 'Task ids, numbers or exact titles to merge into "task" for "mergeTasks".' },
        title: { type: 'string', description: 'Task title for "createTask". Required for "createTask".' },
        description: { type: 'string', description: 'Task description for "createTask" or "updateTask".' },
        status: { type: 'string', enum: [...TASK_STATUSES, 'open', 'all'], description: 'Task status for "createTask" or "updateTask", or the "tasks" filter (default "open": everything except done; "all" includes done).' },
        text: { type: 'string', description: 'Progress note for "logTask".' },
        priority: { type: 'string', enum: [...TASK_PRIORITIES], description: 'Task priority for "createTask" or "updateTask".' },
        assignee: { type: 'string', description: 'Member name or id to assign the task to, or the "tasks" assignee filter. Empty string clears the assignment.' },
        collaborators: { type: 'array', items: { type: 'string' }, description: 'Additional member names or ids who also work on this task ("createTask" / "updateTask"); the assignee remains the primary owner. Omit to leave unchanged on "updateTask".' },
        session: { type: 'string', description: 'Team session title or id the task belongs to. Empty string clears it.' },
        workspace: { type: 'string', description: 'Workspace name or id the task belongs to. Empty string clears it.' },
        result: { type: 'string', description: 'Task result for "updateTask". Completing a task with a result records the assignee experience.' },
        mr: { type: 'string', description: 'Merge request id, URL or exact title for "updateMR" or "addMRReviewer".' },
        url: { type: 'string', description: 'Merge request URL for "submitMR" or "updateMR".' },
        sourceBranch: { type: 'string', description: 'Source branch for "submitMR" or "updateMR".' },
        targetBranch: { type: 'string', description: 'Target branch for "submitMR" or "updateMR".' },
        mergeStatus: { type: 'string', enum: [...MR_STATUSES], description: 'Merge request status filter for "mergeRequests", or the new status for "updateMR".' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
      },
    },
    async execute(args, exec) {
      const result = await tool.run(args, exec)
      if (result?.ok === true && MUTATING_ACTIONS.has(args?.action)) runtime.notify?.()
      return result
    },
    async run(args, exec) {
      const agent = exec?.agent
      if (agent === undefined || agent === null || typeof agent.id !== 'string') {
        return { ok: false, error: 'the team tool must be called from a team member session' }
      }
      const entry = runtime.membershipForNative(agent.id)
      if (entry === null) return { ok: false, error: 'this session is not a participant in any team session' }
      const { team, session, member } = entry
      const action = typeof args?.action === 'string' ? args.action : ''
      const participants = session.participantIds.map((id) => team.members[id]).filter(Boolean)
      if (action === 'summarizeTask') {
        if (entry.board || entry.role === 'secondary' || member.id !== team.leaderId) return { ok: false, error: 'only the current leader can publish a task summary' }
        try {
          const task = store.findTask(team, args.task)
          if (!task) throw new Error('unknown task')
          const summary = store.publishSummary(team, task, member, args.summary)
          await store.flush()
          runtime.notify()
          return { ok: true, task: task.number, summary }
        } catch (error) {
          return { ok: false, error: error.message }
        }
      }
      if (action === 'followUps' || action === 'followUp') {
        try {
          return await runtime.followUps.act(entry, args)
        } catch (error) {
          return { ok: false, error: error.message }
        }
      }
      if (action === 'recall') {
        const notes = recallMemberNotes(runtime.dataDir, team.id, member, String(args?.query ?? ''), args?.kind === 'skills' || args?.kind === 'both' ? args.kind : 'memory', 3000, session.id)
        return { ok: true, team: team.name, query: String(args?.query ?? ''), ...notes }
      }
      if (action === 'members') {
        return {
          ok: true,
          team: team.name,
          session: session.title,
          coordinator: team.members[session.coordinatorId]?.name ?? null,
          participants: participants.map((item) => ({
            id: item.id,
            name: item.name,
            role: item.role ?? '',
            responsibilities: clip(item.responsibilities ?? '', 300),
            leader: team.leaderId === item.id,
            coordinator: item.id === session.coordinatorId,
            status: runtime.participantState(team, session, item).status,
          })),
        }
      }
      if (action === 'setRole') {
        if (team.leaderId !== member.id) return { ok: false, error: 'only the team leader can set member roles' }
        const target = resolveMember(store, team, args?.member)
        if (target === null) return { ok: false, error: `unknown member: ${args?.member ?? ''}` }
        if (typeof args?.role !== 'string' && typeof args?.responsibilities !== 'string') return { ok: false, error: 'role or responsibilities is required' }
        const updated = store.updateMember(team.id, target.id, { role: args?.role, responsibilities: args?.responsibilities })
        runtime.notify()
        return { ok: true, team: team.name, member: updated.name, role: updated.role, responsibilities: updated.responsibilities }
      }
      if (action === 'sessions') {
        return {
          ok: true,
          team: team.name,
          currentSession: session.title,
          sessions: team.sessionOrder.map((id) => {
            const item = team.sessions[id]
            return {
              id: item.id,
              title: item.title,
              participant: item.participantIds.includes(member.id),
              workspace: team.workspaces[item.workspaceId]?.name ?? null,
              coordinator: team.members[item.coordinatorId]?.name ?? null,
              participants: item.participantIds.map((memberId) => team.members[memberId]?.name).filter(Boolean),
            }
          }),
        }
      }
      if (action === 'workspaces') {
        return {
          ok: true,
          team: team.name,
          activeWorkspaceId: team.activeWorkspaceId,
          workspaces: team.workspaceOrder.map((id) => {
            const workspace = team.workspaces[id]
            return {
              id: workspace.id,
              name: workspace.name,
              path: workspace.path,
              active: workspace.id === team.activeWorkspaceId,
            }
          }),
        }
      }
      if (action === 'tasks') {
        const status = typeof args?.status === 'string' && args.status.trim() !== '' ? args.status.trim() : 'open'
        if (status !== 'open' && status !== 'all' && !TASK_STATUSES.includes(status)) return { ok: false, error: `unknown task status: ${status}` }
        let assigneeId = null
        if (typeof args?.assignee === 'string' && args.assignee.trim() !== '') {
          const target = resolveMember(store, team, args.assignee)
          if (target === null) return { ok: false, error: `unknown member: ${args.assignee}` }
          assigneeId = target.id
        }
        const tasks = team.taskOrder
          .map((id) => team.tasks[id])
          .filter(Boolean)
          .filter((task) => status === 'all' || (status === 'open' ? task.status !== 'done' : task.status === status))
          .filter((task) => assigneeId === null || store.taskParticipants(team, task).includes(assigneeId))
        // Newest activity first so a capped list keeps what is being worked on.
        tasks.sort((left, right) => right.updatedAt - left.updatedAt)
        return {
          ok: true,
          team: team.name,
          filter: status,
          counts: store.taskCounts(team),
          tasks: tasks.slice(0, TASK_LIST_LIMIT).map((task) => compactTask(team, task, store)),
          ...(tasks.length > TASK_LIST_LIMIT ? { more: tasks.length - TASK_LIST_LIMIT } : {}),
          hint: 'Use action "task" with a task reference for the full description and progress log.',
        }
      }
      if (action === 'task' || action === 'logTask') {
        const ref = typeof args?.task === 'string' ? args.task.trim() : ''
        if (ref.length === 0) return { ok: false, error: 'task is required' }
        let current
        try {
          current = store.findTask(team, ref)
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
        if (current === null) return { ok: false, error: `unknown task: ${ref}` }
        if (action === 'task') return { ok: true, team: team.name, task: fullTask(store, team, current) }
        const text = typeof args?.text === 'string' ? args.text.trim() : ''
        if (text === '') return { ok: false, error: 'text is required' }
        try {
          store.appendTaskLog(team.id, current.id, { actor: member.id, kind: 'progress', text })
          return { ok: true, team: team.name, task: compactTask(team, current, store) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }
      if (action === 'createTask') {
        if (runtime.canCreateTask(team, session, member) !== true) {
          const owner = runtime.taskBoardOwner(team, session)
          const addressed = runtime.memberAddressedInText(runtime.latestHumanMessageText(session), member)
          if (!addressed && (owner === null || owner.id !== member.id)) return { ok: false, error: 'only the team leader, or a member the user explicitly mentions together with the task request, can create task-board items' }
          return { ok: false, error: 'task creation needs an explicit team-task request from the user in this session (for example "@you /task ..."); updates can use updateTask' }
        }
        const title = typeof args?.title === 'string' ? args.title.trim() : ''
        if (title.length === 0) return { ok: false, error: 'title is required' }
        const assignee = optionalRef(resolveMember, store, team, args?.assignee, 'member')
        if (assignee.error !== undefined) return { ok: false, error: assignee.error }
        const taskSession = optionalRef(resolveSession, store, team, args?.session, 'team session')
        if (taskSession.error !== undefined) return { ok: false, error: taskSession.error }
        const workspace = optionalRef(resolveWorkspace, store, team, args?.workspace, 'workspace')
        if (workspace.error !== undefined) return { ok: false, error: workspace.error }
        const collaboratorIds = []
        if (Array.isArray(args?.collaborators)) {
          for (const raw of args.collaborators) {
            const collaborator = optionalRef(resolveMember, store, team, raw, 'member')
            if (collaborator.error !== undefined) return { ok: false, error: collaborator.error }
            if (collaborator.value !== null && !collaboratorIds.includes(collaborator.value.id)) collaboratorIds.push(collaborator.value.id)
          }
        }
        try {
          // Recording someone's current work is an in-progress task by default;
          // treating it as a fresh `todo` misrepresents the board.
          const requestedStatus = typeof args?.status === 'string' ? args.status : undefined
          const inferredStatus = requestedStatus === undefined && /(?:当前|现在|正在|进行中|ongoing|in[ -]progress)/iu.test(`${title} ${String(args?.description ?? '')}`)
            ? 'doing'
            : requestedStatus
          const task = store.addTask(team.id, {
            title,
            description: args?.description,
            status: inferredStatus,
            priority: args?.priority,
            assigneeId: assignee.value?.id,
            collaboratorIds,
            sessionId: taskSession.value?.id,
            workspaceId: workspace.value?.id,
            actor: member.id,
          })
          return { ok: true, team: team.name, task: compactTask(team, task, store), counts: store.taskCounts(team) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }
      if (action === 'updateTask') {
        const ref = typeof args?.task === 'string' ? args.task.trim() : ''
        if (ref.length === 0) return { ok: false, error: 'task is required' }
        let current
        try {
          current = store.findTask(team, ref)
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
        if (current === null) return { ok: false, error: `unknown task: ${ref}` }
        const patch = {}
        if (typeof args?.title === 'string') patch.title = args.title
        if (typeof args?.description === 'string') patch.description = args.description
        if (typeof args?.status === 'string') patch.status = args.status
        if (typeof args?.priority === 'string') patch.priority = args.priority
        if (typeof args?.result === 'string') patch.result = args.result
        if (args?.assignee !== undefined) {
          const assignee = optionalRef(resolveMember, store, team, args.assignee, 'member')
          if (assignee.error !== undefined) return { ok: false, error: assignee.error }
          patch.assigneeId = assignee.value?.id ?? null
        }
        if (args?.collaborators !== undefined) {
          const ids = []
          for (const raw of Array.isArray(args.collaborators) ? args.collaborators : []) {
            const collaborator = optionalRef(resolveMember, store, team, raw, 'member')
            if (collaborator.error !== undefined) return { ok: false, error: collaborator.error }
            if (collaborator.value !== null && !ids.includes(collaborator.value.id)) ids.push(collaborator.value.id)
          }
          patch.collaboratorIds = ids
        }
        if (args?.session !== undefined) {
          const taskSession = optionalRef(resolveSession, store, team, args.session, 'team session')
          if (taskSession.error !== undefined) return { ok: false, error: taskSession.error }
          patch.sessionId = taskSession.value?.id ?? null
        }
        if (args?.workspace !== undefined) {
          const workspace = optionalRef(resolveWorkspace, store, team, args.workspace, 'workspace')
          if (workspace.error !== undefined) return { ok: false, error: workspace.error }
          patch.workspaceId = workspace.value?.id ?? null
        }
        try {
          const task = store.updateTask(team.id, current.id, patch, { actor: member.id })
          return { ok: true, team: team.name, task: compactTask(team, task, store), counts: store.taskCounts(team) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }
      if (action === 'deleteTask') {
        const ref = typeof args?.task === 'string' ? args.task.trim() : ''
        if (ref.length === 0) return { ok: false, error: 'task is required' }
        let current
        try {
          current = store.findTask(team, ref)
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
        if (current === null) return { ok: false, error: `unknown task: ${ref}` }
        if (Array.isArray(current.userFields) && current.userFields.length > 0) return { ok: false, error: `task #${current.number ?? '?'} has user-edited fields; merge it first` }
        try {
          store.removeTask(team.id, current.id)
          return { ok: true, team: team.name, deleted: compactTask(team, current, store), counts: store.taskCounts(team) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }
      if (action === 'mergeTasks') {
        const survivorRef = typeof args?.task === 'string' ? args.task.trim() : ''
        if (survivorRef.length === 0) return { ok: false, error: 'task is required' }
        const mergeRefs = Array.isArray(args?.merge) ? args.merge.map((value) => String(value).trim()).filter(Boolean) : []
        if (mergeRefs.length === 0) return { ok: false, error: 'merge requires at least one task reference' }
        let survivor
        try {
          survivor = store.findTask(team, survivorRef)
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
        if (survivor === null) return { ok: false, error: `unknown task: ${survivorRef}` }
        const sources = []
        for (const ref of mergeRefs) {
          let task
          try {
            task = store.findTask(team, ref)
          } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
          }
          if (task === null) return { ok: false, error: `unknown task: ${ref}` }
          if (task.id === survivor.id) continue
          if (!sources.some((entry) => entry.id === task.id)) sources.push(task)
        }
        if (sources.length === 0) return { ok: false, error: 'no other task to merge' }
        const protectedSource = sources.find((task) => Array.isArray(task.userFields) && task.userFields.length > 0)
        if (protectedSource !== undefined) return { ok: false, error: `task #${protectedSource.number ?? '?'} has user-edited fields; update it manually before merging` }
        try {
          // Sources go to the survivor's log, not its description, so merging
          // never grows the specification past the text limit.
          const { task: updated, merged } = store.mergeTasks(team.id, survivor.id, sources.map((task) => task.id), { actor: member.id })
          return { ok: true, team: team.name, task: compactTask(team, updated, store), merged, counts: store.taskCounts(team) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }
      if (action === 'mergeRequests') {
        const requested = typeof args?.mergeStatus === 'string' ? args.mergeStatus.trim() : 'open'
        const filter = requested === 'all' ? null : requested
        const list = trackedMergeRequests(team)
          .filter((mr) => filter === null || mr.status === filter)
          .map((mr) => compactMergeRequest(team, mr))
        return { ok: true, team: team.name, mergeRequests: list }
      }
      if (action === 'submitMR') {
        const url = typeof args?.url === 'string' ? mrLinks.webUrl(args.url) ?? args.url.trim() : ''
        if (url === '') return { ok: false, error: 'url is required' }
        let author = member
        if (args.member !== undefined) {
          if (member.id !== team.leaderId || entry.board) return { ok: false, error: 'only the leader can confirm MR attribution' }
          author = resolveMember(store, team, args.member)
          if (!author) return { ok: false, error: 'unknown MR author' }
        }
        let taskId = null
        if (typeof args?.task === 'string' && args.task.trim() !== '') {
          const task = store.findTask(team, args.task.trim())
          if (task === null) return { ok: false, error: `unknown task: ${args.task}` }
          taskId = task.id
        }
        try {
          const candidate = Object.values(team.followUpState?.candidates ?? {}).find((row) => row.url === url)
          if (candidate && member.id === team.leaderId && !args.member) return { ok: false, error: 'confirm the team author with member first' }
          const mr = store.addMergeRequest(team.id, {
            ...candidate,
            title: args?.title ?? candidate?.title,
            url,
            sourceBranch: args?.sourceBranch ?? candidate?.sourceBranch,
            targetBranch: args?.targetBranch ?? candidate?.targetBranch,
            status: MR_STATUSES.includes(args?.mergeStatus) ? args.mergeStatus : 'open',
            authorId: author.id,
            taskId,
            sessionId: session.id,
          })
          return { ok: true, team: team.name, mergeRequest: compactMergeRequest(team, mr) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }
      if (action === 'addMRReviewer') {
        const ref = typeof args?.mr === 'string' ? args.mr.trim() : ''
        if (ref === '') return { ok: false, error: 'mr is required' }
        const matches = store.matchingMergeRequests(team, ref)
        if (matches.length > 1) return { ok: false, error: 'ambiguous request number or title, specify the full URL or id' }
        const [mr] = matches
        if (!mr) return { ok: false, error: `unknown merge request: ${ref}` }
        if (mr.authorId === member.id) return { ok: false, error: 'the MR author cannot be recorded as a reviewer' }
        const already = Array.isArray(mr.reviewers) && mr.reviewers.includes(member.name)
        try {
          const updated = already ? mr : store.addMergeRequestReviewer(team.id, mr.id, member.name)
          return { ok: true, team: team.name, mergeRequest: compactMergeRequest(team, updated), already }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }
      if (action === 'updateMR') {
        const ref = typeof args?.mr === 'string' ? args.mr.trim() : ''
        if (ref === '') return { ok: false, error: 'mr is required' }
        const matches = store.matchingMergeRequests(team, ref)
        if (matches.length > 1) return { ok: false, error: 'ambiguous request number or title, specify the full URL or id' }
        const [mr] = matches
        if (!mr) return { ok: false, error: `unknown merge request: ${ref}` }
        let taskId = mr.taskId
        let authorId
        if (args.member !== undefined) {
          if (member.id !== team.leaderId || entry.board) return { ok: false, error: 'only the leader can confirm MR attribution' }
          authorId = resolveMember(store, team, args.member)?.id
          if (!authorId) return { ok: false, error: 'unknown MR author' }
        }
        if (args?.task !== undefined) {
          if (typeof args.task !== 'string' || args.task.trim() === '') taskId = null
          else {
            const task = store.findTask(team, args.task.trim())
            if (task === null) return { ok: false, error: `unknown task: ${args.task}` }
            taskId = task.id
          }
        }
        try {
          const updated = store.updateMergeRequest(team.id, mr.id, {
            authorId,
            title: args?.title,
            url: args?.url,
            status: args?.mergeStatus,
            sourceBranch: args?.sourceBranch,
            targetBranch: args?.targetBranch,
            taskId,
          })
          return { ok: true, team: team.name, mergeRequest: compactMergeRequest(team, updated) }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }
      if (action === 'remember') {
        const kind = args?.kind === 'skills' ? 'skills' : 'memory'
        const note = typeof args?.note === 'string' ? args.note.trim() : ''
        if (note.length === 0) return { ok: false, error: 'note is required' }
        try {
          runtime.note(team, session, member, kind, note)
          return { ok: true, team: team.name, member: member.name, kind, saved: true }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }
      if (action === 'ask') {
        const targetName = typeof args?.member === 'string' ? args.member.trim() : ''
        const message = typeof args?.message === 'string' ? args.message.trim() : ''
        if (targetName.length === 0) return { ok: false, error: 'member is required' }
        if (message.length === 0) return { ok: false, error: 'message is required' }
        const target = resolveMember(store, team, targetName)
        if (target === null) return { ok: false, error: `unknown member: ${targetName}` }
        if (runtime.isSecurityReviewer(target)) return { ok: false, error: `${target.name} only handles approval requests, not team chat` }
        if (!session.participantIds.includes(target.id)) return { ok: false, error: `${target.name} is not a participant in this team session` }
        if (target.id === member.id) return { ok: false, error: 'a member cannot ask itself' }
        try {
          const leader = member.id === team.leaderId
          const coordinated = leader && Boolean(runtime.followUps.state(team))
          if (args.wait === false && !coordinated) throw new Error('asynchronous delegation requires enabled leader follow-ups')
          if (leader) runtime.followUps.checkDelegation(team, target, args.ref, message)
          const result = await runtime.askMember(team, session, member, target, message, exec?.signal, {
            ref: args.ref,
            wait: args.wait ?? !coordinated,
            returningToLeader: leader && agent.id === session.participantSessions[member.id],
          })
          if (result.pending === true) {
            return { ok: true, pending: true, team: team.name, session: session.title, member: target.name, text: '', note: `${target.name} is still working on it; the reply will appear in the team feed. Continue with other work instead of asking again.` }
          }
          return { ok: true, team: team.name, session: session.title, member: target.name, text: result.text }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }
      return { ok: false, error: `unknown team action: ${action}` }
    },
  }
  return tool
}
