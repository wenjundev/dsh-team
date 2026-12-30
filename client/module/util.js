    function approvalStageText(approval, t) {
      if (approval.reviewStage === 'precheck') return t('approvals.precheck')
      return t(approval.reviewCode === 'model_escalated' ? 'approvals.handoff' : 'approvals.unresolved')
    }

    function errorText(error) {
      return error instanceof Error ? error.message : String(error)
    }

    function createStore(initial) {
      let snapshot = initial
      const listeners = new Set()
      return {
        get: () => snapshot,
        set(next) {
          snapshot = next
          for (const listener of [...listeners]) {
            try { listener() } catch { /* ignore */ }
          }
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      }
    }

    function useStore(store) {
      return React.useSyncExternalStore(store.subscribe, store.get, store.get)
    }

    function formatTime(value) {
      if (!Number.isFinite(value) || value <= 0) return ''
      try {
        const date = new Date(value)
        const now = new Date()
        const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
        if (date.toDateString() === now.toDateString()) return time
        const month = String(date.getMonth() + 1).padStart(2, '0')
        const day = String(date.getDate()).padStart(2, '0')
        // A bare clock time is ambiguous once messages span days.
        if (date.getFullYear() === now.getFullYear()) return `${month}-${day} ${time}`
        return `${date.getFullYear()}-${month}-${day} ${time}`
      } catch {
        return ''
      }
    }

    function formatMessageTime(value) {
      if (!Number.isFinite(value) || value <= 0) return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      const pad = (n) => String(n).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    }

    function statusLabel(status, t) {
      const key = `members.status.${status}`
      const value = t(key)
      return value === key ? status : value
    }

    /** Running native sessions first, then alphabetical by visible title. */
    function sortNativeSessions(entries) {
      return arrayOf(entries).slice().sort((left, right) => {
        const leftRunning = left.running === true || left.status === 'running'
        const rightRunning = right.running === true || right.status === 'running'
        if (leftRunning !== rightRunning) return leftRunning ? -1 : 1
        const byTitle = String(left.title ?? '').localeCompare(String(right.title ?? ''), 'zh-CN', { numeric: true, sensitivity: 'base' })
        if (byTitle !== 0) return byTitle
        return String(left.nativeSessionId ?? left.threadId ?? '').localeCompare(String(right.nativeSessionId ?? right.threadId ?? ''))
      })
    }

    function healthLabel(health, t) {
      const key = `members.health${String(health ?? 'idle').replace(/^./u, (letter) => letter.toUpperCase())}`
      const value = t(key)
      return value === key ? String(health ?? '') : value
    }

    const AVATAR_PALETTE = [
      '#5577D9', '#8A63D2', '#2F9E80', '#C47A19', '#B95070', '#2B8FA8',
      '#6B8E23', '#D2695A', '#4B7F52', '#9B6B43', '#5A6ACF', '#B05CA6',
    ]
    /** Two visible characters keep `a` and `ar`, or `c1` and `c2`, distinguishable. */
    function initialOf(name) {
      const chars = Array.from(String(name ?? '').trim())
      if (chars.length === 0) return '?'
      return chars.slice(0, 2).join('').toUpperCase()
    }
    function avatarColor(name) {
      let hash = 0
      for (const char of String(name ?? '')) hash = (hash * 31 + char.codePointAt(0)) | 0
      return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length]
    }
    function dayLabel(value, translate) {
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      const now = new Date()
      if (date.toDateString() === now.toDateString()) return translate('chat.today')
      return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    }
    function statusColor(status, persistentError = false) {
      if (status === 'running') return T.blue
      if (status === 'error') return persistentError ? T.error : T.warn
      if (status === 'offline') return T.faint
      if (status === 'new') return T.faint
      return T.green
    }

    /** Liveness color: green active, blue checking, amber idle, red absent. */
    function healthColor(health) {
      if (health === 'healthy' || health === 'running') return T.green
      if (health === 'probing') return T.blue
      if (health === 'unstable') return T.orange ?? T.warn
      if (health === 'unresponsive' || health === 'error') return T.error
      if (health === 'idle') return T.warn
      return T.faint
    }

    function modelHealthColor(modelHealth) {
      const status = modelHealth?.status
      if (status === 'healthy') return T.green
      if (status === 'unstable') return T.warn
      if (status === 'error' || status === 'outage') return T.error
      return T.faint
    }

    function modelHealthTitle(modelHealth, t) {
      if (modelHealth === null || modelHealth === undefined) return t('members.modelHealthUnknown')
      const parts = [`${t('members.modelHealth')}: ${healthLabel(modelHealth.status, t)}`]
      if (Number.isFinite(modelHealth.errorRate)) parts.push(`error ${(modelHealth.errorRate * 100).toFixed(1)}%`)
      if (Number.isFinite(modelHealth.ttftP95Seconds)) parts.push(`TTFT P95 ${modelHealth.ttftP95Seconds.toFixed(1)}s`)
      if (modelHealth.checkedAt) parts.push(formatTime(modelHealth.checkedAt))
      return parts.join(' · ')
    }

    const TASK_STATUSES = ['todo', 'doing', 'review', 'done', 'blocked']
    // Default composer height is 2x the legacy single-line floor (46px).
    const DEFAULT_COMPOSER_HEIGHT = 92
    const FEED_WINDOW_STEP = 50
    const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent']

    /** Snapshot arrays are optional while the backend evolves; render [] instead of crashing. */
    function arrayOf(value) {
      return Array.isArray(value) ? value : []
    }

    /** Singular locale variant ("1 task") when the locale provides one. */
    function pluralText(t, key, n) {
      if (n === 1) {
        const oneKey = `${key}.one`
        const one = t(oneKey, { n })
        if (one !== oneKey) return one
      }
      return t(key, { n })
    }

    function hasNativeSessionId(value) {
      return typeof value === 'string' && value.length > 0
    }

    function sameTaskDraft(left, right) {
      if (left === null || left === undefined || right === null || right === undefined) return false
      return left.id === right.id && left.title === right.title && left.description === right.description
        && left.status === right.status && left.priority === right.priority
        && left.assigneeId === right.assigneeId && left.sessionId === right.sessionId
        && left.workspaceId === right.workspaceId && left.result === right.result
        && JSON.stringify(left.collaboratorIds ?? []) === JSON.stringify(right.collaboratorIds ?? [])
    }

    function formatDateTime(value) {
      if (!Number.isFinite(value) || value <= 0) return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      const clock = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
      if (date.toDateString() === new Date().toDateString()) return clock
      return `${date.getMonth() + 1}/${date.getDate()} ${clock}`
    }

    function taskStatusColor(status) {
      if (status === 'doing') return T.blue
      if (status === 'review') return T.warn
      if (status === 'done') return T.green
      if (status === 'blocked') return T.error
      return T.faint
    }

    function taskPriorityColor(priority) {
      if (priority === 'urgent') return T.error
      if (priority === 'high') return T.warn
      if (priority === 'low') return T.faint
      return T.muted
    }

    /** Normalize one task from the snapshot into right-panel editor state. */
    function taskDraftOf(task) {
      const assigneeId = typeof task.assigneeId === 'string' ? task.assigneeId : ''
      const sessionId = typeof task.sessionId === 'string' ? task.sessionId : ''
      const workspaceId = typeof task.workspaceId === 'string' ? task.workspaceId : ''
      return {
        id: typeof task.id === 'string' ? task.id : null,
        title: task.title ?? '',
        description: task.description ?? '',
        status: TASK_STATUSES.includes(task.status) ? task.status : 'todo',
        priority: TASK_PRIORITIES.includes(task.priority) ? task.priority : 'normal',
        assigneeId,
        collaboratorIds: Array.isArray(task.collaboratorIds) ? task.collaboratorIds : [],
        sessionId,
        workspaceId,
        result: task.result ?? '',
      }
    }

    function memberEditDraftOf(member) {
      return {
        name: member?.name ?? '',
        provider: member?.provider ?? '',
        model: member?.model ?? '',
        reasoningEffort: member?.reasoningEffort ?? '',
        prompt: member?.prompt ?? '',
        memory: member?.memory ?? '',
        skills: member?.skills ?? '',
      }
    }

    function sessionEditDraftOf(session) {
      return {
        title: session?.title ?? '',
        coordinatorId: session?.coordinatorId ?? null,
        participantIds: [...(session?.participantIds ?? [])],
        workspaceId: session?.workspaceId ?? '',
        workspaceIds: [...arrayOf(session?.workspaceIds)],
        workspacePath: session?.workspacePath ?? '',
      }
    }

    function defaultNewTaskDraft(status, sessionId, workspaceId) {
      return {
        id: null,
        title: '',
        description: '',
        status: TASK_STATUSES.includes(status) ? status : 'todo',
        priority: 'normal',
        assigneeId: '',
        sessionId: sessionId ?? '',
        workspaceId: workspaceId ?? '',
        result: '',
      }
    }

    function messageRecipientIds(message) {
      const ids = new Set()
      if (typeof message?.memberId === 'string' && message.memberId !== '') ids.add(message.memberId)
      const delivery = message?.delivery
      if (delivery !== null && typeof delivery === 'object') {
        for (const key of ['memberIds', 'deliveredIds', 'failedIds', 'steeredIds', 'pendingIds']) {
          if (!Array.isArray(delivery[key])) continue
          for (const id of delivery[key]) if (typeof id === 'string') ids.add(id)
        }
      }
      return ids
    }

    function mergeMessagesById(...groups) {
      const byId = new Map()
      for (const group of groups) for (const message of group) if (message?.id !== undefined) byId.set(message.id, message)
      return [...byId.values()].sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0))
    }

    function messagesLeavingSnapshot(previous, next) {
      if (!Array.isArray(previous) || previous.length === 0) return []
      const present = new Set()
      for (const message of Array.isArray(next) ? next : []) {
        if (message?.id !== undefined) present.add(message.id)
      }
      return previous.filter((message) => message?.id !== undefined && !present.has(message.id))
    }

    // The Host sends a rolling tail of each session. A row leaving that tail is
    // still history; keep it until the page next reloads so a member filter
    // does not see a gap between the loaded history and the current snapshot.
    function retainSnapshotMessages(state, key, snapshot) {
      const next = Array.isArray(snapshot) ? snapshot : []
      if (key === null || key === undefined) {
        if (state?.key === null && state?.previous?.length === 0 && state?.messages?.length === 0) return state
        return { key: null, previous: [], messages: [] }
      }
      if (state === null || state === undefined || state.key !== key) {
        return { key, previous: next, messages: [] }
      }
      const dropped = messagesLeavingSnapshot(state.previous, next)
      const messages = dropped.length === 0 ? state.messages : mergeMessagesById(state.messages, dropped)
      return { key, previous: next, messages }
    }

    function mergeRequestNumber(mr) {
      const url = String(mr?.url ?? '')
      const gl = url.match(/\/merge_requests\/(\d+)/)
      if (gl !== null) return gl[1]
      const gh = url.match(/\/pull\/(\d+)/)
      return gh === null ? null : gh[1]
    }

    function mergeRequestBadge(mr) {
      const url = String(mr?.url ?? '')
      const gl = url.match(/\/merge_requests\/(\d+)/)
      if (gl !== null) return `!${gl[1]}`
      const gh = url.match(/\/pull\/(\d+)/)
      return gh === null ? null : `#${gh[1]}`
    }

    function taskFormDraftKey(teamId, draft) {
      if (typeof teamId !== 'string' || teamId === '' || draft === null || draft === undefined) return null
      const suffix = draft.id === null || draft.id === undefined ? `new:${draft.sessionId ?? ''}` : draft.id
      return `task:${teamId}:${suffix}`
    }

    /**
     * A <select> for optional team references. An empty value means "none", and a
     * value that no longer exists in the snapshot renders as "none" instead of
     * leaving the select out of sync with the backend-cleared reference.
     */
    function renderSelect({ value, className, options, onChange, noneLabel, disabled }) {
      const known = options.some((option) => option.value === value)
      return h(
        'select',
        {
          style: styles.input,
          className,
          value: known ? value : '',
          disabled: Boolean(disabled),
          onChange: (event) => onChange(event.target.value),
        },
        noneLabel === undefined ? null : h('option', { value: '' }, noneLabel),
        options.map((option) => h('option', { key: option.value, value: option.value }, option.label)),
      )
    }

    // ---------------------------------------------------------------------
    // Team chat Markdown
    //
    // Team messages are stored as plain text by the Host, so the client owns
    // rendering. This intentionally covers the common GFM subset used in agent
    // replies (headings, emphasis, links, code, lists, tables, quotes and
    // rules) and never injects raw HTML: every text fragment goes through
    // React's escaping. Unknown syntax falls back to readable text.
    // ---------------------------------------------------------------------

    const MD_SAFE_HREF = /^(?:https?:|mailto:|#)/iu
    const MD_SAFE_IMAGE = /^(?:https?:\/\/|data:image\/)/iu

    /**
     * Return `next` with every subtree that deep-equals its counterpart in
     * `previous` replaced by the previous object. Snapshots arrive as fresh
     * JSON every poll; keeping unchanged messages, members and tasks
     * reference-stable lets memoized rows skip rendering. Arrays of objects
     * with ids are matched by id so an append or reorder still reuses rows.
     */
    function reuseUnchanged(previous, next) {
      if (previous === next) return previous
      if (previous === null || next === null || typeof previous !== 'object' || typeof next !== 'object') return next
      if (Array.isArray(next)) {
        if (!Array.isArray(previous)) return next
        const byId = next.length > 0 && next[0] !== null && typeof next[0] === 'object' && typeof next[0].id === 'string'
          ? new Map(previous.map((entry) => [entry?.id, entry]))
          : null
        let same = previous.length === next.length
        const result = next.map((entry, index) => {
          const counterpart = byId === null ? previous[index] : byId.get(entry?.id)
          const reused = reuseUnchanged(counterpart, entry)
          if (reused !== previous[index]) same = false
          return reused
        })
        return same ? previous : result
      }
      if (Array.isArray(previous)) return next
      const keys = Object.keys(next)
      let same = keys.length === Object.keys(previous).length
      const result = {}
      for (const key of keys) {
        const reused = reuseUnchanged(previous[key], next[key])
        if (reused !== previous[key] || !(key in previous)) same = false
        result[key] = reused
      }
      return same ? previous : result
    }
