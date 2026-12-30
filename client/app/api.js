      ctx.effect(() => ctx.locale.register(NS, dictionaries), 'dsh-team: dictionaries')
      const t = ctx.locale.bind(NS)
      const store = createStore({ status: 'connecting', data: null, error: null })
      let timer = null

      async function request(path, options) {
        const response = await fetch(new URL(API_PREFIX + path, document.baseURI), {
          credentials: 'same-origin',
          cache: 'no-store',
          ...options,
        })
        const body = await response.json().catch(() => ({}))
        if (body?.code === 'MESSAGE_SAVE_FAILED') throw new Error(t('chat.saveFailed'))
        if (!response.ok || body?.ok === false) throw new Error(body?.error || `HTTP ${response.status}`)
        return body
      }

      // The panel asks for the lite snapshot: member memory/skills files and full
      // task descriptions are fetched on demand (`memberFiles`, `getTask`), so a
      // poll carries structure only. Older Hosts ignore the parameter.
      const SNAPSHOT_QUERY = 'shape=lite'
      // A Host that supports long polling holds `/state` until the revision
      // changes and marks its answers with `longPoll: true`; the client then
      // re-polls at once. Without that flag it falls back to interval polling.
      const LONG_POLL_MS = 25000
      let longPoll = false
      let pollInFlight = false
      let pollAbort = null
      let deferredSnapshot = null

      /**
       * The active session's messages dominate a snapshot. `heldFeed` records
       * the one feed the client really holds (session, version, messages);
       * requests name it with `feed=`, and when the Host answers with
       * `messagesOmitted` the held messages are copied back. A response that
       * omits a feed we do not hold clears `heldFeed`, so the next request
       * asks for the messages again instead of binding the wrong ones.
       */
      let heldFeed = null
      let feedRecoveryPending = false

      function heldFeedToken() {
        return heldFeed === null ? null : `${heldFeed.sessionId}:${heldFeed.feedVersion}`
      }

      function fillOmittedMessages(next) {
        let missing = false
        const teams = arrayOf(next?.teams).map((team) => {
          if (!arrayOf(team.sessions).some((session) => session.messagesOmitted === true || (session.id === team.activeSessionId && Array.isArray(session.messages)))) return team
          return Object.assign({}, team, {
            sessions: arrayOf(team.sessions).map((session) => {
              if (session.messagesOmitted !== true) {
                if (team.id === next.activeTeamId && session.id === team.activeSessionId && session.feedVersion !== undefined && session.feedVersion !== null) {
                  heldFeed = { sessionId: session.id, feedVersion: session.feedVersion, messages: arrayOf(session.messages) }
                }
                return session
              }
              if (heldFeed !== null && heldFeed.sessionId === session.id && heldFeed.feedVersion === session.feedVersion) {
                return Object.assign({}, session, { messages: heldFeed.messages, messagesOmitted: false })
              }
              missing = true
              return session
            }),
          })
        })
        if (missing) {
          heldFeed = null
          feedRecoveryPending = true
        }
        return next === null || typeof next !== 'object' || !Array.isArray(next.teams) ? next : Object.assign({}, next, { teams })
      }

      /** Ignore out-of-order responses: an older rev never replaces a newer snapshot. */
      function acceptSnapshot(data) {
        const current = store.get()
        const nextRev = Number.isFinite(data?.rev) ? data.rev : null
        const currentRev = Number.isFinite(current.data?.rev) ? current.data.rev : null
        // A plugin reload restarts revisions at zero. The epoch makes that a
        // fresh snapshot instead of an out-of-order one.
        const currentEpoch = typeof current.data?.epoch === 'string' ? current.data.epoch : null
        const nextEpoch = typeof data?.epoch === 'string' ? data.epoch : null
        // A one-time pre-epoch -> epoch server upgrade must also be accepted.
        const epochChanged = currentEpoch !== nextEpoch && (currentEpoch !== null || nextEpoch !== null)
        if (!epochChanged && nextRev !== null && currentRev !== null && nextRev < currentRev) return false
        store.set({ status: 'online', data: reuseUnchanged(current.data, data), error: null })
        // Read marks are shared through the Host; merging them keeps every
        // browser in sync without a separate endpoint.
        for (const team of arrayOf(data?.teams)) {
          for (const session of arrayOf(team?.sessions)) mergeMessageReadIds(session?.readIds)
        }
        return true
      }

      /**
       * A snapshot render is deferred while a terminal is open (PTY reads and
       * keystrokes must not queue behind it) or while any text field on the
       * page received keystrokes in the last 1.5 s; the shell's own composer is
       * outside this panel, so the check is page-wide.
       */
      function renderShouldWait() {
        if (typeof document === 'undefined') return false
        if (typeof document.querySelector === 'function' && document.querySelector('.mc-team-terminal-drawer, .mc-team-global-terminal') !== null) return true
        const active = document.activeElement
        const tagName = typeof active?.tagName === 'string' ? active.tagName : ''
        const typing = tagName === 'TEXTAREA' || tagName === 'INPUT' || active?.isContentEditable === true
        return typing && Date.now() - (Number(window.__dshTeamLastComposerInput) || 0) < 1500
      }

      function flushDeferredSnapshot() {
        if (deferredSnapshot === null || renderShouldWait()) return
        const data = deferredSnapshot
        deferredSnapshot = null
        acceptSnapshot(data)
      }

      /** Fetch the snapshot now (wait=false) or as a long poll. */
      async function refresh(options = {}) {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
        flushDeferredSnapshot()
        const base = deferredSnapshot ?? store.get().data
        const currentRev = Number.isFinite(base?.rev) ? base.rev : null
        const currentEpoch = typeof base?.epoch === 'string' ? base.epoch : ''
        const wait = options.wait === true && currentRev !== null
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        if (wait) pollAbort = controller
        try {
          const params = [SNAPSHOT_QUERY]
          if (currentRev !== null) params.push(`rev=${currentRev}`)
          if (currentRev !== null && currentEpoch !== '') params.push(`epoch=${encodeURIComponent(currentEpoch)}`)
          if (wait) params.push(`wait=${LONG_POLL_MS}`)
          const feed = heldFeedToken()
          if (feed !== null) params.push(`feed=${encodeURIComponent(feed)}`)
          const next = await request(`/state?${params.join('&')}`, controller === null ? undefined : { signal: controller.signal })
          longPoll = next?.longPoll === true
          if (next?.notModified === true) {
            // No state change: avoid a render, and never put pre-await data back
            // if an action response landed while this poll was in flight.
            const latest = store.get()
            if (latest.status !== 'online' || latest.error !== null) {
              store.set({ status: 'online', data: latest.data, error: null })
            }
            return
          }
          // A deferred answer may itself omit messages relative to an earlier
          // deferred one, so fill against whatever is newest locally.
          const filled = fillOmittedMessages(next)
          if (feedRecoveryPending) {
            // Never show a feed we could not fill; fetch the messages at once.
            feedRecoveryPending = false
            setTimeout(() => void refresh(), 0)
            return
          }
          if (renderShouldWait()) deferredSnapshot = filled
          else acceptSnapshot(filled)
        } catch (error) {
          if (controller?.signal.aborted === true) return
          longPoll = false
          store.set({ status: 'offline', data: store.get().data, error: errorText(error) })
        } finally {
          if (wait && pollAbort === controller) pollAbort = null
        }
      }

      /** One poll at a time; with long polling the next one starts as soon as this returns. */
      async function poll() {
        if (pollInFlight) return
        pollInFlight = true
        let failed = false
        try {
          await refresh({ wait: true })
          failed = store.get().status === 'offline'
        } finally {
          pollInFlight = false
        }
        // A hidden tab stops here; visibilitychange starts polling again.
        const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
        if (longPoll && !failed && !disposed && !hidden) setTimeout(() => void poll(), 0)
      }

      const post = (payload) => request('/action', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(Object.assign({ stateShape: 'lite', stateFeed: heldFeedToken() ?? undefined }, payload)),
      })
      const actions = {
        createTeam: (name, cwd, initialMembers, initialLeader) => post({ type: 'createTeam', name, cwd, initialMembers, initialLeader }),
        renameTeam: (teamId, name) => post({ type: 'renameTeam', teamId, name }),
        deleteTeam: (teamId) => post({ type: 'deleteTeam', teamId }),
        setActiveTeam: (teamId) => post({ type: 'setActiveTeam', teamId }),
        ackNotifications: (teamId) => post({ type: 'ackNotifications', teamId }),
        respondApproval: (teamId, approvalId, outcome) => post({ type: 'respondApproval', teamId, approvalId, outcome }),
        answerQuestion: (teamId, questionId, answers) => post({ type: 'answerQuestion', teamId, questionId, answers }),
        addMember: (payload) => post({ type: 'addMember', ...payload }),
        probeMembers: (teamId, sessionId) => post({ type: 'probeMembers', teamId, sessionId }),
        ackSupervisorAlerts: (teamId, alertId = null) => post({ type: 'ackSupervisorAlerts', teamId, alertId }),
        updateMember: (payload) => post({ type: 'updateMember', ...payload }),
        removeMember: (teamId, memberId) => post({ type: 'removeMember', teamId, memberId }),
        setLeader: (teamId, memberId) => post({ type: 'setLeader', teamId, memberId }),
        reorderMembers: (teamId, memberIds) => post({ type: 'reorderMembers', teamId, memberIds }),
        saveMemberFiles: (teamId, memberId, memory, skills, sessionId) => post({ type: 'saveMemberFiles', teamId, memberId, memory, skills, sessionId }),
        createSession: (teamId, title, participantIds, workspaceId, workspacePath, workspaceIds) => post({ type: 'createSession', teamId, title, participantIds, workspaceId, workspacePath, workspaceIds }),
        updateSession: (teamId, sessionId, title, coordinatorId, workspaceId, workspacePath, workspaceIds) => post({ type: 'updateSession', teamId, sessionId, title, coordinatorId, workspaceId, workspacePath, workspaceIds }),
        deleteSession: (teamId, sessionId) => post({ type: 'deleteSession', teamId, sessionId }),
        archiveSession: (teamId, sessionId) => post({ type: 'archiveSession', teamId, sessionId }),
        unarchiveSession: (teamId, sessionId) => post({ type: 'unarchiveSession', teamId, sessionId }),
        setActiveSession: (teamId, sessionId) => post({ type: 'setActiveSession', teamId, sessionId }),
        addSessionParticipant: (teamId, sessionId, memberId) => post({ type: 'addSessionParticipant', teamId, sessionId, memberId }),
        removeSessionParticipant: (teamId, sessionId, memberId) => post({ type: 'removeSessionParticipant', teamId, sessionId, memberId }),
        resetParticipantSession: (teamId, sessionId, memberId) => post({ type: 'resetParticipantSession', teamId, sessionId, memberId }),
        unarchiveParticipantSession: (teamId, sessionId, memberId, nativeSessionId) => post({ type: 'unarchiveParticipantSession', teamId, sessionId, memberId, nativeSessionId }),
        compressMemberMemory: (teamId, memberId, sessionId) => post({ type: 'compressMemberMemory', teamId, memberId, sessionId }),
        retractMessage: (teamId, sessionId, messageId) => post({ type: 'retractMessage', teamId, sessionId, messageId }),
        markMessagesRead: (ids) => post({ type: 'markMessagesRead', ids }),
        listPaths: (teamId, sessionId, q) => request(`/paths?teamId=${encodeURIComponent(teamId)}&sessionId=${encodeURIComponent(sessionId)}&q=${encodeURIComponent(q)}`),
        openReviewSession: (teamId, sessionId, memberId, approvalId, reviewSessionId) =>
          post({ type: 'openReviewSession', teamId, sessionId, memberId, approvalId, reviewSessionId }),
        nativeTranscript: (teamId, sessionId, memberId, limit) => post({ type: 'nativeTranscript', teamId, sessionId, memberId, limit }),
        terminalOpen: (teamId, cols, rows, terminalId) => post({ type: 'terminalOpen', teamId, cols, rows, terminalId }),
        terminalCreate: (teamId, cols, rows) => post({ type: 'terminalCreate', teamId, cols, rows }),
        terminalList: (teamId) => post({ type: 'terminalList', teamId }),
        terminalRead: (teamId, terminalId, afterVersion) => post({ type: 'terminalRead', teamId, terminalId, afterVersion }),
        terminalScroll: (teamId, terminalId, lines) => post({ type: 'terminalScroll', teamId, terminalId, lines }),
        terminalSend: (teamId, text, submit = true, terminalId) => post({ type: 'terminalSend', teamId, text, submit, terminalId }),
        terminalResize: (teamId, cols, rows, terminalId) => post({ type: 'terminalResize', teamId, cols, rows, terminalId }),
        terminalClose: (teamId, terminalId) => post({ type: 'terminalClose', teamId, terminalId }),
        nativeResumeState: (sessionId) => post({ type: 'nativeResumeState', sessionId }),
        nativeResume: (sessionId) => post({ type: 'nativeResume', sessionId }),
        addWorkspace: (teamId, name, path) => post({ type: 'addWorkspace', teamId, name, path }),
        updateWorkspace: (teamId, workspaceId, patch) => post({ type: 'updateWorkspace', teamId, workspaceId, ...patch }),
        removeWorkspace: (teamId, workspaceId) => post({ type: 'removeWorkspace', teamId, workspaceId }),
        setActiveWorkspace: (teamId, workspaceId) => post({ type: 'setActiveWorkspace', teamId, workspaceId }),
        createTask: (teamId, task) => post({ type: 'createTask', teamId, ...task }),
        updateTask: (teamId, taskId, patch) => post({ type: 'updateTask', teamId, taskId, ...patch }),
        updateMergeRequest: (teamId, mrId, patch) => post({ type: 'updateMergeRequest', teamId, mrId, ...patch }),
        deleteMergeRequest: (teamId, mr) => post({ type: 'deleteMergeRequest', teamId, mrId: mr.id, expectedUpdatedAt: mr.updatedAt }),
        checkMergeRequest: (teamId, mrId) => post({ type: 'checkMergeRequest', teamId, mrId }),
        deleteTask: (teamId, taskId) => post({ type: 'deleteTask', teamId, taskId }),
        addNotepad: (teamId, sessionId, messageId, text) => post({ type: 'addNotepad', teamId, sessionId, messageId, text }),
        updateNotepad: (teamId, noteId, text) => post({ type: 'updateNotepad', teamId, noteId, text }),
        removeNotepad: (teamId, noteId) => post({ type: 'removeNotepad', teamId, noteId }),
        send: (teamId, sessionId, memberIds, text, threadId, fresh) => post({ type: 'send', teamId, sessionId, memberIds, text, threadId, fresh: fresh === true, compactSend: true }),
        createThread: (teamId, sessionId, rootMessageId) => post({ type: 'createThread', teamId, sessionId, rootMessageId }),
        sessionMessages: async (teamId, sessionId, options) => {
          const response = await post({ type: 'sessionMessages', teamId, sessionId, ...options })
          mergeMessageReadIds(response?.readIds)
          return response
        },
        threadMessages: async (teamId, sessionId, threadId) => {
          const response = await post({ type: 'threadMessages', teamId, sessionId, threadId })
          mergeMessageReadIds(response?.readIds)
          return response
        },
        cancelMembers: (teamId, sessionId, memberIds, threadId) => post({ type: 'cancelMembers', teamId, sessionId, memberIds, threadId }),
        resumeMembers: (teamId, sessionId, memberIds, threadId) => post({ type: 'resumeMembers', teamId, sessionId, memberIds, threadId }),
        // Member panel (v4). An older Host answers "unknown team action";
        // callers check isUnknownActionError() and fall back or explain.
        getTask: (teamId, taskId) => post({ type: 'getTask', teamId, taskId }),
        markSummaryRead: (teamId, taskId, summaryId) => post({ type: 'markSummaryRead', teamId, taskId, summaryId }),
        memberFiles: (teamId, memberId, sessionId) => post({ type: 'memberFiles', teamId, memberId, sessionId }),
        saveMemberEntry: (teamId, memberId, sessionId, kind, index, text) => post({ type: 'saveMemberEntry', teamId, memberId, sessionId, kind, index, text }),
        deleteMemberEntry: (teamId, memberId, sessionId, kind, index) => post({ type: 'deleteMemberEntry', teamId, memberId, sessionId, kind, index }),
        setMemberSessionRole: (teamId, memberId, nativeSessionId, role) => post({ type: 'setMemberSessionRole', teamId, memberId, nativeSessionId, role }),
        archiveMemberSession: (teamId, memberId, nativeSessionId, archived) => post({ type: 'archiveMemberSession', teamId, memberId, nativeSessionId, archived: archived === true }),
        restoreRemovedMemberSession: (teamId, nativeSessionId) => post({ type: 'restoreRemovedMemberSession', teamId, nativeSessionId }),
        adoptOrphanTeamSessions: (teamId) => post({ type: 'adoptOrphanTeamSessions', teamId }),
        archiveOrphanSessions: (teamId) => post({ type: 'archiveOrphanSessions', teamId }),
        dismissRemovedMemberSession: (teamId, nativeSessionId) => post({ type: 'dismissRemovedMemberSession', teamId, nativeSessionId }),
      }

      function isUnknownActionError(error) {
        return /unknown (team )?action/i.test(errorText(error))
      }

      function applySentMessage(response) {
        const message = response?.message
        if (message === null || message === undefined || typeof message !== 'object' || typeof message.id !== 'string') return false
        const current = store.get()
        const data = current?.data
        if (data === null || data === undefined || !Array.isArray(data.teams)) return false
        const teamId = response.teamId
        const sessionId = response.sessionId
        const isDefaultFeed = message.threadId === undefined || message.threadId === null || message.threadId === ''
        let updated = false
        const teams = data.teams.map((team) => {
          if (team.id !== teamId) return team
          const sessions = arrayOf(team.sessions).map((session) => {
            if (session.id !== sessionId) return session
            updated = true
            const existing = arrayOf(session.messages)
            let nextMessages = existing
            let added = false
            if (isDefaultFeed) {
              const index = existing.findIndex((item) => item.id === message.id)
              if (index >= 0) {
                nextMessages = existing.slice()
                nextMessages[index] = message
              } else {
                nextMessages = [...existing, message]
                added = true
              }
            }
            const nextFeedVersion = typeof response.feedVersion === 'string' ? response.feedVersion : session.feedVersion
            if (isDefaultFeed && team.id === data.activeTeamId && session.id === team.activeSessionId && typeof nextFeedVersion === 'string') {
              heldFeed = { sessionId: session.id, feedVersion: nextFeedVersion, messages: nextMessages }
            }
            return Object.assign({}, session, {
              messages: nextMessages,
              feedVersion: nextFeedVersion,
              messageCount: (Number(session.messageCount) || existing.length) + (added ? 1 : 0),
            })
          })
          return Object.assign({}, team, { sessions })
        })
        if (!updated) return false
        const nextRev = Number.isFinite(response.rev) && (!Number.isFinite(data.rev) || response.rev > data.rev) ? response.rev : data.rev
        store.set({ status: 'online', data: Object.assign({}, data, { rev: nextRev, teams }), error: null })
        return true
      }

      function applyResponse(response) {
        if (response?.state) {
          const filled = fillOmittedMessages(response.state)
          if (feedRecoveryPending) {
            feedRecoveryPending = false
            void refresh()
            return
          }
          acceptSnapshot(filled)
          return
        }
        if (response?.message) {
          if (!applySentMessage(response)) void refresh()
        }
      }

      // Read marks are reported in small batches; a lost batch only means the
      // marks arrive with a later snapshot instead.
      setMessageReadReporter((ids) => { void post({ type: 'markMessagesRead', ids }).catch(() => {}) })

      let disposed = false
      void refresh()
      // Track typing anywhere on the page, not only in this panel's composer:
      // the shell's own composer lives outside the team panel and its keystrokes
      // must also postpone a snapshot render.
      const markTyping = () => { window.__dshTeamLastComposerInput = Date.now() }
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('input', markTyping, true)
        document.addEventListener('compositionupdate', markTyping, true)
      }
      // The interval is the fallback scheduler for Hosts without long polling,
      // and it also applies a snapshot that was deferred while typing.
      let lastMobilePoll = 0
      timer = setInterval(() => {
        flushDeferredSnapshot()
        if (longPoll && pollInFlight) return
        const now = Date.now()
        if (typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth <= 640) {
          if (now - lastMobilePoll < 5000) return
          lastMobilePoll = now
        }
        void poll()
      }, 1200)
      timer.unref?.()
      const onVisibilityChange = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'visible') void poll()
      }
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', onVisibilityChange)
      ctx.effect(() => () => {
        disposed = true
        if (timer !== null) clearInterval(timer)
        pollAbort?.abort()
        if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
          document.removeEventListener('visibilitychange', onVisibilityChange)
          document.removeEventListener('input', markTyping, true)
          document.removeEventListener('compositionupdate', markTyping, true)
        }
      }, 'dsh-team: poll')
