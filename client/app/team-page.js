      // Display-only filters. They must never enter the participant or recipient lists.
      const MY_MESSAGES = '__mine__'
      const WITH_ME = '__with_me__'

      // Keep scroll handoff inside this Team instance, including panels opened after mount.
      function installNestedScrolling(root) {
        function scrollChain(target) {
          const nodes = []
          for (let node = target; node && node !== root; node = node.parentElement) {
            if (!(node.scrollHeight > node.clientHeight)) continue
            if (/^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)) nodes.push(node)
          }
          return nodes
        }

        function room(node, delta) {
          return Math.max(0, delta < 0 ? node.scrollTop : node.scrollHeight - node.clientHeight - node.scrollTop)
        }

        function scrollFrom(nodes, start, delta) {
          for (let i = start; i < nodes.length && delta !== 0; i += 1) {
            const step = Math.sign(delta) * Math.min(Math.abs(delta), room(nodes[i], delta))
            if (step) nodes[i].scrollTop += step
            delta -= step
          }
        }

        function wheel(event) {
          if (!event.cancelable || event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey) return
          if (!event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
          const nodes = scrollChain(event.target)
          if (nodes.length < 2) return
          const inner = nodes[0]
          let delta = event.deltaY
          if (event.deltaMode === 1) delta *= parseFloat(getComputedStyle(inner).lineHeight) || 16
          if (event.deltaMode === 2) delta *= inner.clientHeight
          // Native scrolling drops the unused part of a wheel step at a boundary.
          if (room(inner, delta) >= Math.abs(delta)) return
          event.preventDefault()
          scrollFrom(nodes, 0, delta)
        }

        // Leave touch scrolling, selection and inertia native. Some browsers keep a
        // swipe latched to the first scroller even after it has reached its edge.
        let swipe = null
        function begin(event) {
          swipe = null
          if (event.touches.length !== 1 || event.defaultPrevented || window.getSelection()?.isCollapsed === false) return
          const nodes = scrollChain(event.target)
          if (nodes.length > 1) swipe = { nodes, point: event.touches[0], tops: nodes.map((node) => node.scrollTop), index: null }
        }
        function move(event) {
          if (!swipe || event.touches.length !== 1 || event.defaultPrevented) return
          const { nodes, point, tops } = swipe
          const next = event.touches[0]
          swipe.point = next
          const delta = point.clientY - next.clientY
          const moved = nodes.findIndex((node, i) => node.scrollTop !== tops[i])
          if (moved >= 0) swipe.index = moved
          else if (swipe.index === null) swipe.index = 0
          else if (Math.abs(delta) > Math.abs(point.clientX - next.clientX) && room(nodes[swipe.index], delta) <= 1) {
            scrollFrom(nodes, swipe.index + 1, delta)
          }
          swipe.tops = nodes.map((node) => node.scrollTop)
        }
        function end() { swipe = null }

        const controller = new AbortController()
        const { signal } = controller
        root.addEventListener('wheel', wheel, { passive: false, signal })
        root.addEventListener('touchstart', begin, { passive: true, signal })
        root.addEventListener('touchmove', move, { passive: true, signal })
        root.addEventListener('touchend', end, { signal })
        root.addEventListener('touchcancel', end, { signal })
        return () => controller.abort()
      }

      function TeamPage() {
        const state = useStore(store)
        const data = state.data
        const teams = Array.isArray(data?.teams) ? data.teams : []
        const activeTeam = teams.find((team) => team.id === data?.activeTeamId) ?? teams[0] ?? null
        const members = arrayOf(activeTeam?.members)
        const directory = React.useMemo(() => memberDirectory(members), [members])
        const sessions = arrayOf(activeTeam?.sessions)
        const tasks = arrayOf(activeTeam?.tasks)
        const activeTaskList = tasks.filter((task) => task.status !== 'done')
        const mergeRequests = React.useMemo(() => mrLinks.list(arrayOf(activeTeam?.mergeRequests)), [activeTeam?.mergeRequests])
        const notes = arrayOf(activeTeam?.notepad)
        const notedDocuments = React.useMemo(() => collectNotepadDocuments(notes, activeTeam?.id), [notes, activeTeam?.id])
        const docsOrder = useDocsOrder(activeTeam?.id, notedDocuments)
        const documents = docsOrder.documents
        // A notepad entry points at its message, so feed rows can show a star.
        // The memo key stays a string: `notes` is a fresh array on every render.
        const notedKey = notes.map((note) => (typeof note.messageId === 'string' ? note.messageId : '')).join('\n')
        const notedMessageIds = React.useMemo(() => new Set(notes.map((note) => note.messageId).filter((id) => typeof id === 'string' && id !== '')), [notedKey])
        const [mrCheckingIds, setMrCheckingIds] = React.useState(() => new Set())
        const mrCheckingRef = React.useRef(new Set())
        const [optimisticSession, setOptimisticSession] = React.useState(null)
        const sessionSwitchSeqRef = React.useRef(0)
        // Old Host snapshots predate task numbers; the taskOrder fallback keeps
        // the list readable until the next Host restart assigns real numbers.
        const taskDisplayNumber = (task) => task.number ?? (tasks.indexOf(task) + 1)
        const workspaces = arrayOf(activeTeam?.workspaces)
        const nativeWorkspaces = arrayOf(activeTeam?.nativeWorkspaces)
        const liveSessions = sessions.filter((session) => session.archived !== true)
        const archivedSessions = sessions.filter((session) => session.archived === true)
        const preferredSessionId = optimisticSession !== null && optimisticSession.teamId === activeTeam?.id
          ? optimisticSession.sessionId
          : activeTeam?.activeSessionId
        const activeSession = liveSessions.find((session) => session.id === preferredSessionId) ?? liveSessions[0] ?? null
        React.useEffect(() => {
          if (optimisticSession === null) return
          if (activeTeam === null || optimisticSession.teamId !== activeTeam.id || activeTeam.activeSessionId === optimisticSession.sessionId) {
            setOptimisticSession(null)
          }
        }, [optimisticSession, activeTeam?.id, activeTeam?.activeSessionId])
        const teamWindowKey = activeTeam === null || activeSession === null ? null : `${activeTeam.id}:${activeSession.id}`
        const lastTeamWindowKeyRef = React.useRef(teamWindowKey)
        const teamWindowRestoreRef = React.useRef(null)
        const [memberConversationTarget, setMemberConversationTarget] = React.useState(null)
        const [conversationScrollTarget, setConversationScrollTarget] = React.useState(null)
        const [conversationMemberFilters, setConversationMemberFilters] = React.useState([])
        const mineOnly = conversationMemberFilters.includes(MY_MESSAGES)
        const withMeOnly = conversationMemberFilters.includes(WITH_ME)
        const memberFilterRestoreRef = React.useRef(null)
        const chipPointerFocusRef = React.useRef(false)
        const formDraftRuntimeRef = React.useRef({ team: null, member: null, session: null, task: null, addMember: null, newSession: null, workspace: null, search: null })
        const [focusedMessageId, setFocusedMessageId] = React.useState(null)
        const [searchHighlight, setSearchHighlight] = React.useState(null)
        const [contextTargetId, setContextTargetId] = React.useState(null)
        const [approvalDetailId, setApprovalDetailId] = React.useState(null)
        const [copiedMessageId, setCopiedMessageId] = React.useState(null)
        // Manual resize only changes the current page's minimum height. The
        // textarea still grows with its content and every successful send
        // returns it to the default automatic height.
        const [composerManualHeight, setComposerManualHeight] = React.useState(null)
        React.useEffect(() => {
          try { window.localStorage.removeItem('dsh-team.composer-height') } catch { /* storage can be unavailable */ }
        }, [])
        const [searchOpen, setSearchOpen] = React.useState(false)
        const docs = useDocsWindows(activeTeam?.id, documents)
        const docsOpen = docs.request !== null
        const [searchQuery, setSearchQuery] = React.useState('')
        const [searchAuthors, setSearchAuthors] = React.useState([])
        const [searchResults, setSearchResults] = React.useState([])
        const [pathCandidates, setPathCandidates] = React.useState([])
        const pathSeq = React.useRef(0)
        const [searchBusy, setSearchBusy] = React.useState(false)
        const [searchDeep, setSearchDeep] = React.useState(false)
        const [searchNative, setSearchNative] = React.useState(false)
        const [searchNativeAvailable, setSearchNativeAvailable] = React.useState(true)
        const [nativeIncluded, setNativeIncluded] = React.useState(false)
        const [searchError, setSearchError] = React.useState('')
        const [pendingSearchNavigation, setPendingSearchNavigation] = React.useState(null)
        // Stop if a missing result would request the same page again.
        const searchBeforeRef = React.useRef(null)
        const sendInFlightRef = React.useRef(false)
        const searchInputRef = React.useRef(null)
        const searchTimer = React.useRef(null)
        const searchSeq = React.useRef(0)
        const [jobsDialog, setJobsDialog] = React.useState(null)
        const [supervisorOpen, setSupervisorOpen] = React.useState(false)
        const supervisorUnreadRef = React.useRef(null)
        const jobsSeq = React.useRef(0)
        const [completionMarks, setCompletionMarks] = React.useState({})
        const [persistentErrors, setPersistentErrors] = React.useState({})
        const completionMarkTimers = React.useRef(new Map())
        const persistentErrorTimers = React.useRef(new Map())
        const persistentErrorRef = React.useRef(new Set())
        const [notice, setNotice] = React.useState(null)
        const [toast, setToast] = React.useState(null)
        const toastTimer = React.useRef(null)
        const taskUndo = useUndoQueue(t)
        // Async task actions compare against the team that is active when they finish.
        const activeTeamIdRef = React.useRef(null)
        activeTeamIdRef.current = activeTeam?.id ?? null
        const [retryDraft, setRetryDraft] = React.useState(null)
        const [errorDialog, setErrorDialog] = React.useState(null)
        const [busy, setBusy] = React.useState(false)
        // Actions started with run(task, { key }) are pending per key instead of
        // freezing every control through `busy`.
        const [pendingKeys, setPendingKeys] = React.useState({})
        const isPending = (key) => pendingKeys[key] === true
        // An explicit recipient picked in the composer chip, for one draft key.
        const [recipientChoice, setRecipientChoice] = React.useState(null)
        const [noteSelection, setNoteSelection] = React.useState(null)
        const [noteBarPos, setNoteBarPos] = React.useState(null)
        const noteBarRef = React.useRef(null)
        const noteRangeRef = React.useRef(null)
        const [recipientMenuOpen, setRecipientMenuOpen] = React.useState(false)
        // Phones have no hover: tapping a message opens this action sheet instead.
        const [mobileActionItem, setMobileActionItem] = React.useState(null)
        React.useEffect(() => {
          if (!recipientMenuOpen) return undefined
          const close = (event) => {
            if (event.type === 'keydown' && event.key !== 'Escape') return
            if (event.type === 'pointerdown' && event.target instanceof Element && event.target.closest('.mc-team-recipient') !== null) return
            if (event.type === 'keydown') event.stopPropagation()
            setRecipientMenuOpen(false)
          }
          window.addEventListener('pointerdown', close, true)
          window.addEventListener('keydown', close, true)
          return () => {
            window.removeEventListener('pointerdown', close, true)
            window.removeEventListener('keydown', close, true)
          }
        }, [recipientMenuOpen])
        const [newTeamOpen, setNewTeamOpen] = React.useState(false)
        const [newTeam, setNewTeam] = React.useState(() => {
          const saved = readFormDraft('new-team')
          const field = (key) => typeof saved?.[key] === 'string' ? saved[key] : ''
          return { name: field('name'), cwd: field('cwd'), members: field('members'), leader: field('leader') }
        })
        const initialMembers = newTeam.members.trim() ? newTeam.members.split(/[,，、\n]/u).map((name) => name.trim()) : []
        const initialLeader = initialMembers.includes(newTeam.leader) ? newTeam.leader : ''
        const [addMemberOpen, setAddMemberOpen] = React.useState(false)
        const [memberActionConfirm, setMemberActionConfirm] = React.useState(null)
        const [deleteConfirm, setDeleteConfirm] = React.useState(null)
        const [addMember, setAddMember] = React.useState({ name: '', provider: '', model: '', reasoningEffort: '', prompt: '' })
        const [newSessionOpen, setNewSessionOpen] = React.useState(false)
        const [newSessionTitle, setNewSessionTitle] = React.useState('')
        const [newSessionParticipants, setNewSessionParticipants] = React.useState([])
        const [newSessionWorkspaceId, setNewSessionWorkspaceId] = React.useState('')
        const [newSessionWorkspaceIds, setNewSessionWorkspaceIds] = React.useState([])
        const [newSessionWorkspacePath, setNewSessionWorkspacePath] = React.useState('')
        const [sessionEdit, setSessionEdit] = React.useState({ title: '', coordinatorId: null, participantIds: [], workspaceId: '', workspaceIds: [], workspacePath: '' })
        const [teamName, setTeamName] = React.useState('')
        const [draft, setDraft] = React.useState('')
        const [, setDraftMentionKey] = React.useState('')
        const draftMentionKeyRef = React.useRef('')
        const draftValueRef = React.useRef(draft)
        const mobileDraftTimerRef = React.useRef(null)
        const draftByKeyRef = React.useRef(new Map())
        const [historyIndex, setHistoryIndex] = React.useState(null)
        const historyDraftRef = React.useRef('')
        const [catalog, setCatalog] = React.useState(null)
        const [activeThreadId, setActiveThreadId] = React.useState(() => {
          const saved = teamWindowKey === null ? null : teamWindowMemory.get(teamWindowKey)
          return saved?.activeThreadId ?? null
        })
        const [threadListOpen, setThreadListOpen] = React.useState(() => {
          const saved = teamWindowKey === null ? null : teamWindowMemory.get(teamWindowKey)
          return saved?.threadListOpen === true
        })
        const [threadReturnToList, setThreadReturnToList] = React.useState(false)
        const [threadReturnToTab, setThreadReturnToTab] = React.useState(false)
        const [threadMessages, setThreadMessages] = React.useState({ threadId: null, messages: [], loading: false, error: null })
        const [olderMessages, setOlderMessages] = React.useState({ key: null, messages: [], hasMore: false, loading: false })
        const olderMessagesSeq = React.useRef(0)
        const historyAutoKeyRef = React.useRef(null)
        const historyCacheRef = React.useRef(new Map())
        const sessionSnapshotCacheRef = React.useRef(new Map())
        const [retainedMessages, setRetainedMessages] = React.useState({ key: null, messages: [] })
        const retainedHistoryRef = React.useRef({ key: null, previous: [], messages: [] })
        const [questionDrafts, setQuestionDrafts] = React.useState({})
        const [activeTurnId, setActiveTurnId] = React.useState(null)
        const [hoveredTurn, setHoveredTurn] = React.useState(null)
        const [mentionIndex, setMentionIndex] = React.useState(0)
        const [mentionClosed, setMentionClosed] = React.useState(false)
        const [stopMenuOpen, setStopMenuOpen] = React.useState(false)
        const stopMenuRef = React.useRef(null)
        React.useEffect(() => {
          if (!stopMenuOpen) return
          function onDown(event) {
            if (stopMenuRef.current !== null && stopMenuRef.current.contains(event.target)) return
            setStopMenuOpen(false)
          }
          function onKey(event) {
            if (event.key === 'Escape') setStopMenuOpen(false)
          }
          window.addEventListener('pointerdown', onDown, true)
          window.addEventListener('keydown', onKey, true)
          return () => {
            window.removeEventListener('pointerdown', onDown, true)
            window.removeEventListener('keydown', onKey, true)
          }
        }, [stopMenuOpen])
        const [drawer, setDrawer] = React.useState(null)
        const [view, setView] = React.useState(() => {
          const saved = teamWindowKey === null ? null : teamWindowMemory.get(teamWindowKey)
          return saved?.view ?? 'chat'
        })
        const [leftWidth, setLeftWidth] = React.useState(() => readPanelWidth('dsh-team:left-width', defaultLeftWidth()))
        const [rightWidth, setRightWidth] = React.useState(() => readPanelWidth('dsh-team:right-width', defaultRightWidth()))
        const rootRef = React.useRef(null)
        React.useEffect(() => installNestedScrolling(rootRef.current), [])
        const autoRightCollapsedRef = React.useRef(false)
        const narrowLayoutRef = React.useRef(null)
        const [panelWidth, setPanelWidth] = React.useState(() => (typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1520))
        const resizeCleanupRef = React.useRef(null)
        const [rightCollapsed, setRightCollapsed] = React.useState(() => {
          try {
            return window.localStorage?.getItem('dsh-team:right-collapsed') === '1'
          } catch {
            return false
          }
        })
        // Right panel: one navigation stack (see right-stack.js). The legacy
        // names below are derived views and thin setters, so callers in other
        // regions keep working while the stack is the single source of truth.
        const rightDirtyRef = React.useRef({ member: new Map() })
        const rightNav = useRightStack({
          setCollapsed: (value) => {
            if (value) autoRightCollapsedRef.current = false
            setRightCollapsed(value)
          },
          isDirty: (entry) => isRightEntryDirty(entry),
        })
        const rightTop = rightNav.top
        const [rightPending, performRight] = usePendingActions(setNotice)
        const showTeamSettings = rightTop.kind === 'team'
        const selectedMemberId = rightTop.kind === 'member' ? rightTop.memberId : null
        const rightMode = rightTop.kind === 'session' ? 'session' : 'progress'
        const progressDetail = rightTop.kind === 'member' && rightTop.tab === 'progress' ? { memberId: rightTop.memberId } : null
        const setShowTeamSettings = (value) => { if (value) rightNav.openTeam(); else rightNav.drop('team') }
        const setSelectedMemberId = (memberId) => { if (typeof memberId === 'string') rightNav.openMember(memberId, 'profile'); else rightNav.drop('member') }
        const setRightMode = (mode) => { if (mode === 'session') rightNav.openSession(); else rightNav.drop('session') }
        const [progressData, setProgressData] = React.useState({})
        const [pendingSends, setPendingSends] = React.useState([])
        const progressDataRef = React.useRef(progressData)
        progressDataRef.current = progressData
        const progressRefreshTickRef = React.useRef(0)
        const progressLocateTimer = React.useRef(null)
        const [terminalOpen, setTerminalOpen] = React.useState(false)
        const [terminalWidth, setTerminalWidth] = React.useState(() => readTerminalWidth())
        const terminalWidthRef = React.useRef(terminalWidth)
        React.useEffect(() => { terminalWidthRef.current = terminalWidth }, [terminalWidth])
        const [terminalPinned, setTerminalPinned] = React.useState(false)
        const [terminalView] = React.useState(() => createTerminalView(24, 80))
        const terminalChrome = useStore(terminalView.chrome)
        const [terminalNotice, setTerminalNotice] = React.useState('')
        const [terminalCopied, setTerminalCopied] = React.useState(false)
        const [terminalReady, setTerminalReady] = React.useState(false)
        const [terminalId, setTerminalId] = React.useState(null)
        const [terminalTeamId, setTerminalTeamId] = React.useState(null)
        const [terminalTabs, setTerminalTabs] = React.useState([])
        const terminalRef = React.useRef(null)
        const terminalInputRef = React.useRef(null)
        const terminalInputBusyRef = React.useRef(false)
        const terminalIdRef = React.useRef(null)
        const terminalWriteQueue = React.useRef(Promise.resolve())
        const terminalPending = React.useRef('')
        const terminalFlushTimer = React.useRef(null)
        const scrollTerminal = useTerminalScroll(terminalOpen, terminalTeamId, terminalId, actions.terminalScroll, applyTerminalScreen, setTerminalNotice)
        const terminalReadyRef = React.useRef(false)
        const terminalSize = React.useRef({ cols: 80, rows: 24 })
        const terminalResizeTimer = React.useRef(null)
        const terminalCopiedTimer = React.useRef(null)
        const terminalFlushRef = React.useRef(null)
        const terminalClosedRef = React.useRef(new Set())
        const [selectedTaskId, setSelectedTaskId] = React.useState(null)
        const [taskDraft, setTaskDraft] = React.useState(null)
        const [workspaceForm, setWorkspaceForm] = React.useState({ open: false, id: null, name: '', path: '', nativeId: '' })
        const [workspacePathEntries, setWorkspacePathEntries] = React.useState([])
        const [workspacePathIndex, setWorkspacePathIndex] = React.useState(0)
        const [workspacePathOpen, setWorkspacePathOpen] = React.useState(false)
        const [workspacePathMatchPrefix, setWorkspacePathMatchPrefix] = React.useState('')
        const workspacePathSeqRef = React.useRef(0)
        const workspacePathTimerRef = React.useRef(null)
        const [windowWidth, setWindowWidth] = React.useState(() => (typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1520))
        const [windowHeight, setWindowHeight] = React.useState(() => (typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 940))
        const mobileInput = windowWidth <= 640
        const [mobileDrawer, setMobileDrawer] = React.useState(null)
        const approvals = arrayOf(activeTeam?.approvals)
        const questions = arrayOf(activeTeam?.questions)
        const pendingCount = approvals.length + questions.length
        const [mobileFeedLimit, setMobileFeedLimit] = React.useState(50)
        // Desktop renders the windowed tail too: a 600-message feed makes every
        // snapshot re-render expensive enough to stutter typing elsewhere on the
        // page. "Show earlier" raises this limit on demand.
        const [desktopFeedLimit, setDesktopFeedLimit] = React.useState(FEED_WINDOW_STEP)
        const feedRef = React.useRef(null)
        const feedLastScrollTopRef = React.useRef(0)
        const feedGrowPendingRef = React.useRef(null)
        const feedAutoExpandAtRef = React.useRef(0)
        const feedScrollRef = React.useRef({ key: null, atBottom: true, node: null })
        const [feedAtBottom, setFeedAtBottom] = React.useState(true)
        const msgActionsRowRef = React.useRef(null)
        const msgActionsTimerRef = React.useRef(null)
        const msgActionsFrameRef = React.useRef(0)
        const msgActionsMoveRef = React.useRef(null)
        const msgActionsMessageIdRef = React.useRef(null)
        const composerMaxHeight = Math.max(120, Math.round(windowHeight * 0.5))
        const textareaRef = React.useRef(null)
        const sendButtonRef = React.useRef(null)
        const composerResizeTimerRef = React.useRef(null)
        const taskDraftSyncedRef = React.useRef(null)
        const focusedMessageTimer = React.useRef(null)
        const copyMessageTimer = React.useRef(null)
        const messageClickTimer = React.useRef(null)
        const composerResizeCleanupRef = React.useRef(null)
        React.useEffect(() => () => {
          if (mobileDraftTimerRef.current !== null) {
            clearTimeout(mobileDraftTimerRef.current)
            mobileDraftTimerRef.current = null
          }
        }, [])
        React.useEffect(() => {
          const node = textareaRef.current
          // The textarea is uncontrolled while typing. Mirror only state that
          // came from a programmatic update; never overwrite newer DOM input
          // with a draft that is waiting for its debounce.
          if (node !== null && draftValueRef.current === draft && node.value !== draft) node.value = draft
        }, [draft])

        const selectedMember = members.find((member) => member.id === selectedMemberId) ?? null
        const activeParticipants = activeSession?.participants ?? []
        const directParticipants = activeParticipants.filter((participant) => !isSecurityReviewer(participant))
        // Participant rows expose the default native Session. A thread can be
        // the running/stopped unit, so resolve the matching nativeSessions row
        // when a thread is open before deciding whether Stop/Resume applies.
        const threadParticipantState = (participant) => {
          const memberEntry = members.find((member) => member.id === participant.memberId) ?? null
          const native = arrayOf(memberEntry?.nativeSessions).find((entry) => entry.teamSessionId === activeSession?.id && (entry.threadId ?? null) === (activeThreadId ?? null))
          if (native === undefined) return { running: participant.running === true || participant.status === 'running', status: participant.status }
          return { running: native.running === true || native.status === 'running', status: native.status }
        }
        const runningParticipants = activeParticipants.filter((participant) => threadParticipantState(participant).running)
        const stoppedParticipants = activeParticipants.filter((participant) => {
          const state = threadParticipantState(participant)
          return state.status === 'stopped' || state.status === 'error'
        })
        const activeParticipant = activeParticipants.find((participant) => participant.memberId === selectedMemberId) ?? null
        // A draft belongs to one team session (and thread). Persisting it to
        // localStorage keeps it across panel unmounts, team/session switches,
        // and page reloads; it is cleared only after a successful send.
        const draftKey = activeTeam === null || activeSession === null
          ? null
          : `dsh-team-draft:${activeTeam.id}:${activeSession.id}:${activeThreadId ?? 'default'}`
        const draftKeyRef = React.useRef(draftKey)
        draftKeyRef.current = draftKey
        const lastTargetStorageKey = activeTeam === null || activeSession === null
          ? null
          : `dsh-team-last-target:${activeTeam.id}:${activeSession.id}`
        const readLastTargetId = () => {
          if (lastTargetStorageKey === null) return null
          try {
            const value = localStorage.getItem(lastTargetStorageKey)
            return typeof value === 'string' && value !== '' ? value : null
          } catch {
            return null
          }
        }
        const rememberLastTarget = (memberId) => {
          if (lastTargetStorageKey === null || typeof memberId !== 'string' || memberId === '') return
          try { localStorage.setItem(lastTargetStorageKey, memberId) } catch { /* storage may be unavailable */ }
        }
        const persistDraft = (value) => {
          const key = draftKeyRef.current
          if (key === null) return
          draftByKeyRef.current.set(key, value)
          try {
            if (value === '') localStorage.removeItem(key)
            else localStorage.setItem(key, value)
          } catch { /* storage may be unavailable or full */ }
        }
        const composerIsBusy = () => {
          if (typeof document === 'undefined') return false
          const active = document.activeElement
          return active !== null
            && typeof active.classList?.contains === 'function'
            && active.classList.contains('mc-team-composer-input')
            && Date.now() - (Number(window.__dshTeamLastComposerInput) || 0) < 1500
        }
        const commitComposerDraft = () => {
          if (mobileDraftTimerRef.current !== null) {
            clearTimeout(mobileDraftTimerRef.current)
            mobileDraftTimerRef.current = null
          }
          const next = draftValueRef.current
          persistDraft(next)
          setDraft(next)
        }
        const updateDraft = (value, immediate = false) => {
          const previous = draftValueRef.current
          draftValueRef.current = value
          // The textarea is uncontrolled while typing, so update one small state
          // only when the set of @mentions changes. The recipient button reads
          // the current draft through the ref and follows that state.
          const mentionKey = mentionedTeamMembers(directory.mentions(value))
            .map((member) => member.id)
            .sort()
            .join('|')
          if (mentionKey !== draftMentionKeyRef.current) {
            draftMentionKeyRef.current = mentionKey
            setDraftMentionKey(mentionKey)
          }
          if (typeof window !== 'undefined') window.__dshTeamLastComposerInput = Date.now()
          if (mobileDraftTimerRef.current !== null) {
            clearTimeout(mobileDraftTimerRef.current)
            mobileDraftTimerRef.current = null
          }
          // Ordinary text never needs a React render while typing: the
          // textarea, send-button state and height are updated imperatively.
          // Completion text (@name, /command) and programmatic edits still
          // commit to React immediately because they change other UI.
          const completion = /@[^\s@]*$/.test(value) || /(?:^|\s)\/[^\s]*$/.test(value) || /@[^\s@]*$/.test(previous)
          if (immediate === true || completion) {
            setDraft(value)
            persistDraft(value)
            if (textareaRef.current !== null && textareaRef.current.value !== value) textareaRef.current.value = value
            return
          }
          mobileDraftTimerRef.current = setTimeout(() => {
            mobileDraftTimerRef.current = null
            persistDraft(draftValueRef.current)
          }, 400)
        }
        React.useEffect(() => {
          if (mobileDraftTimerRef.current !== null) {
            clearTimeout(mobileDraftTimerRef.current)
            mobileDraftTimerRef.current = null
          }
          if (draftKey === null) return
          let saved = null
          try { saved = localStorage.getItem(draftKey) } catch { /* storage may be unavailable */ }
          draftByKeyRef.current.set(draftKey, saved ?? '')
          draftValueRef.current = saved ?? ''
          setDraft(saved ?? '')
          try {
            const savedRetry = localStorage.getItem(`dsh-team-retry:${draftKey}`)
            setRetryDraft(savedRetry === null || savedRetry === '' ? null : { key: draftKey, text: savedRetry })
          } catch { setRetryDraft(null) }
          setHistoryIndex(null)
          historyDraftRef.current = ''
          setMentionClosed(false)
          setMentionIndex(0)
        }, [draftKey])
        const memberRunKey = members.map((member) => `${member.id}:${member.running === true || member.status === 'running' ? 1 : 0}`).join(',')
          + '|' + members.map((member) => arrayOf(member.nativeSessions).map((entry) => `${entry.teamSessionId}:${entry.threadId ?? ''}:${entry.running === true || entry.status === 'running' ? 1 : 0}:${entry.status ?? ''}`).join(',')).join(';')
        const memberErrorKey = members.map((member) => `${member.id}:${member.status === 'error' ? 1 : 0}`).join(',')
          + '|' + activeParticipants.map((participant) => `${participant.memberId}:${participant.status === 'error' ? 1 : 0}`).join(',')

        React.useEffect(() => {
          const teamId = activeTeam?.id ?? ''
          for (const member of members) {
            const running = member.running === true || member.status === 'running'
            const stateKey = `${teamId}:${member.id}`
            const previousRunning = teamMemberRunStates.get(stateKey)
            teamMemberRunStates.set(stateKey, running)
            if (running === true) {
              const timer = completionMarkTimers.current.get(member.id)
              if (timer !== undefined) {
                clearTimeout(timer)
                completionMarkTimers.current.delete(member.id)
              }
              setCompletionMarks((current) => {
                if (current[member.id] !== true) return current
                const updated = Object.assign({}, current)
                delete updated[member.id]
                return updated
              })
            } else if (previousRunning === true && running === false) {
              setCompletionMarks((current) => current[member.id] === true ? current : Object.assign({}, current, { [member.id]: true }))
              const previousTimer = completionMarkTimers.current.get(member.id)
              if (previousTimer !== undefined) clearTimeout(previousTimer)
              const timer = setTimeout(() => {
                completionMarkTimers.current.delete(member.id)
                setCompletionMarks((current) => {
                  if (current[member.id] !== true) return current
                  const updated = Object.assign({}, current)
                  delete updated[member.id]
                  return updated
                })
              }, 10000)
              completionMarkTimers.current.set(member.id, timer)
            }
          }
        }, [memberRunKey, activeTeam?.id])

        React.useEffect(() => {
          const errorIds = new Set()
          for (const member of members) if (member.status === 'error') errorIds.add(member.id)
          for (const participant of activeParticipants) if (participant.status === 'error') errorIds.add(participant.memberId)
          for (const memberId of errorIds) {
            if (persistentErrorTimers.current.has(memberId) || persistentErrorRef.current.has(memberId)) continue
            const timer = setTimeout(() => {
              persistentErrorTimers.current.delete(memberId)
              persistentErrorRef.current.add(memberId)
              setPersistentErrors((current) => current[memberId] === true ? current : Object.assign({}, current, { [memberId]: true }))
            }, 10000)
            persistentErrorTimers.current.set(memberId, timer)
          }
          for (const [memberId, timer] of [...persistentErrorTimers.current.entries()]) {
            if (errorIds.has(memberId)) continue
            clearTimeout(timer)
            persistentErrorTimers.current.delete(memberId)
            if (persistentErrorRef.current.delete(memberId)) {
              setPersistentErrors((current) => {
                if (current[memberId] !== true) return current
                const updated = Object.assign({}, current)
                delete updated[memberId]
                return updated
              })
            }
          }
        }, [memberErrorKey])

        React.useEffect(() => {
          if (activeTeam === null) return
          for (const member of members) {
            if (member.status !== 'error') clearMemberErrorAcknowledgment(activeTeam.id, member.id)
          }
        }, [memberErrorKey, activeTeam?.id])

        React.useEffect(() => () => {
          for (const timer of completionMarkTimers.current.values()) clearTimeout(timer)
          for (const timer of persistentErrorTimers.current.values()) clearTimeout(timer)
          if (focusedMessageTimer.current !== null) clearTimeout(focusedMessageTimer.current)
          if (copyMessageTimer.current !== null) clearTimeout(copyMessageTimer.current)
          if (messageClickTimer.current !== null) clearTimeout(messageClickTimer.current)
          if (composerResizeCleanupRef.current !== null) composerResizeCleanupRef.current()
          if (composerResizeTimerRef.current !== null) clearTimeout(composerResizeTimerRef.current)
          if (msgActionsTimerRef.current !== null) clearTimeout(msgActionsTimerRef.current)
          if (msgActionsFrameRef.current !== 0) window.cancelAnimationFrame(msgActionsFrameRef.current)
          if (progressLocateTimer.current !== null) clearTimeout(progressLocateTimer.current)
        }, [])
        const memberById = new Map(members.map((member) => [member.id, member]))
        // Identity of message authors (not their run state) keys the feed memos below.
        const feedAuthorKey = `${activeSession?.coordinatorId ?? ''}|${members.map((member) => `${member.id}:${member.name}:${member.leader ? 1 : 0}`).join(',')}`
        const memberColorIndex = new Map([...members].sort((left, right) => String(left.id).localeCompare(String(right.id))).map((member, index) => [member.id, index]))
        const memberColor = (memberOrName) => {
          const member = typeof memberOrName === 'string'
            ? (memberById.get(memberOrName) ?? members.find((entry) => entry.name === memberOrName) ?? null)
            : (memberOrName ?? null)
          if (member === null) return avatarColor(memberOrName)
          const index = memberColorIndex.get(member.id)
          if (index === undefined) return avatarColor(member.name)
          if (index < AVATAR_PALETTE.length) return AVATAR_PALETTE[index]
          return `hsl(${Math.round((index * 137.508) % 360)}, 55%, 48%)`
        }
        const workspaceById = new Map(workspaces.map((workspace) => [workspace.id, workspace]))
        const activeWorkspace = workspaces.find((workspace) => workspace.id === activeTeam?.activeWorkspaceId) ?? workspaces[0] ?? null
        const activeWorkspacePath = activeWorkspace?.path ?? activeTeam?.cwd ?? ''
        const sessionWorkspacePathOf = (session) => session?.workspacePath || workspaceById.get(session?.workspaceId)?.path || activeWorkspacePath
        const sessionWorkspaceNamesOf = (session) => arrayOf(session?.workspaceIds)
          .map((workspaceId) => workspaceById.get(workspaceId)?.name)
          .filter(Boolean)
        const pathLabelOf = (path) => String(path ?? '').split('/').filter(Boolean).pop() ?? String(path ?? '—')
        const taskCounts = { todo: 0, doing: 0, review: 0, done: 0, blocked: 0, total: tasks.length }
        for (const task of tasks) {
          if (Object.prototype.hasOwnProperty.call(taskCounts, task.status)) taskCounts[task.status] += 1
        }
        // Lite snapshots clip task descriptions (descriptionLength tells the
        // real size). The editor works on the full text from `getTask`, keyed
        // by updatedAt so a newer snapshot invalidates it.
        const [fullTaskTexts, setFullTaskTexts] = React.useState({})
        const selectedTaskRaw = tasks.find((task) => task.id === selectedTaskId) ?? null
        const selectedTaskClipped = selectedTaskRaw !== null && Number(selectedTaskRaw.descriptionLength) > String(selectedTaskRaw.description ?? '').length
        const selectedTaskFullText = selectedTaskRaw === null ? undefined : fullTaskTexts[selectedTaskRaw.id]
        const selectedTaskLoaded = !selectedTaskClipped || (selectedTaskFullText !== undefined && selectedTaskFullText.updatedAt === selectedTaskRaw.updatedAt)
        const selectedTask = selectedTaskRaw === null || !selectedTaskClipped || !selectedTaskLoaded
          ? selectedTaskRaw
          : Object.assign({}, selectedTaskRaw, { description: selectedTaskFullText.description })
        React.useEffect(() => {
          if (!selectedTaskClipped || selectedTaskLoaded || activeTeam === null) return undefined
          let cancelled = false
          const taskId = selectedTaskRaw.id
          void actions.getTask(activeTeam.id, taskId).then((response) => {
            if (cancelled || response?.task === undefined) return
            setFullTaskTexts((current) => Object.assign({}, current, { [taskId]: { updatedAt: response.task.updatedAt ?? selectedTaskRaw.updatedAt, description: String(response.task.description ?? '') } }))
          }).catch(() => {
            if (cancelled) return
            // Without getTask the clipped text is all we have; keep it read-only.
            setNotice({ kind: 'error', text: t('right.hostTooOld') })
          })
          return () => { cancelled = true }
        }, [selectedTaskRaw?.id, selectedTaskRaw?.updatedAt, selectedTaskClipped, selectedTaskLoaded, activeTeam?.id])
        const compact = panelWidth < 960
        const tn = (key, n) => pluralText(t, key, n)
        const activeNativeSessionId = hasNativeSessionId(activeParticipant?.nativeSessionId) ? activeParticipant.nativeSessionId : null
        const connectionLabel = state.status === 'online' ? t('common.online') : state.status === 'connecting' ? t('common.connecting') : t('common.offline')
        const connectionColor = state.status === 'online' ? T.green : state.status === 'connecting' ? T.warn : T.error

        function resizeComposer() {
          fitTextArea(textareaRef.current, Math.max(DEFAULT_COMPOSER_HEIGHT, composerManualHeight ?? 0), composerMaxHeight)
        }
        React.useLayoutEffect(resizeComposer, [draft, composerManualHeight, activeSession?.id, activeThreadId, windowWidth, windowHeight])

        React.useEffect(() => {
          if (approvalDetailId !== null && !arrayOf(activeTeam?.approvals).some((item) => item.id === approvalDetailId)) setApprovalDetailId(null)
        }, [activeTeam?.approvals, approvalDetailId])

        React.useEffect(() => {
          if (approvalDetailId === null) return undefined
          const onKeyDown = (event) => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            setApprovalDetailId(null)
          }
          window.addEventListener('keydown', onKeyDown, true)
          return () => window.removeEventListener('keydown', onKeyDown, true)
        }, [approvalDetailId])

        // Drop stack entries whose member or task disappeared from the snapshot.
        const rightMemberIdsKey = members.map((member) => member.id).join(',')
        React.useEffect(() => {
          const known = new Set(members.map((member) => member.id))
          rightNav.drop('member', (entry) => !known.has(entry.memberId))
        }, [rightMemberIdsKey])
        // The task editor's form (taskDraft) and the stack's task entry must
        // agree: leaving the entry clears the form, and legacy callers that
        // clear the form (setTaskDraft(null)) also pop the entry.
        const rightHasTask = rightNav.stack.some((entry) => entry.kind === 'task')
        React.useEffect(() => {
          if (!rightHasTask) {
            if (taskDraft !== null) setTaskDraft(null)
            if (selectedTaskId !== null) setSelectedTaskId(null)
          } else if (taskDraft === null && rightNav.top.kind === 'task') {
            rightNav.leave('task')
          }
        }, [rightHasTask, taskDraft === null])
        // The top task entry decides which task the editor shows. Returning to
        // an older task entry (← over a member that opened another task)
        // re-seeds the form for that entry from its own saved draft.
        const rightTopTaskKey = rightTop.kind === 'task' ? (rightTop.taskId ?? `new:${rightTop.status ?? ''}`) : null
        React.useEffect(() => {
          if (rightTop.kind !== 'task') return
          const matches = taskDraft !== null && (rightTop.taskId === null ? taskDraft.id === null : taskDraft.id === rightTop.taskId)
          if (matches) {
            if (selectedTaskId !== rightTop.taskId) setSelectedTaskId(rightTop.taskId)
            return
          }
          if (!seedTaskDraft(rightTop)) rightNav.leave('task')
        }, [rightTopTaskKey])
        // Deleted (or undo-pending) tasks leave the stack, wherever they are.
        const rightTaskIdsKey = tasks.filter((task) => !taskUndo.hiddenKeys.has(task.id)).map((task) => task.id).join(',')
        React.useEffect(() => {
          const known = new Set(rightTaskIdsKey === '' ? [] : rightTaskIdsKey.split(','))
          rightNav.drop('task', (entry) => entry.taskId !== null && !known.has(entry.taskId))
        }, [rightTaskIdsKey])

        React.useEffect(() => {
          if (activeTeam === null) { formDraftRuntimeRef.current.team = null; setTeamName(''); return }
          formDraftRuntimeRef.current.team = activeTeam.id
          const saved = readFormDraft(`team-name:${activeTeam.id}`)
          setTeamName(typeof saved === 'string' ? saved : activeTeam.name)
        }, [activeTeam?.id])

        React.useEffect(() => {
          if (activeTeam === null || teamName === activeTeam.name) return
          if (formDraftRuntimeRef.current.team !== activeTeam.id) return
          writeFormDraft(`team-name:${activeTeam.id}`, teamName)
        }, [teamName, activeTeam?.id, activeTeam?.name])

        React.useEffect(() => {
          if (activeTeam === null) return
          if (teamName === activeTeam.name || teamName === '') clearFormDraft(`team-name:${activeTeam.id}`)
        }, [teamName, activeTeam?.id, activeTeam?.name])

        React.useEffect(() => {
          setDrawer(null)
        }, [selectedMember?.id])

        React.useEffect(() => {
          if (activeSession === null || activeTeam === null) {
            formDraftRuntimeRef.current.session = null
            setSessionEdit(sessionEditDraftOf(null))
            return
          }
          formDraftRuntimeRef.current.session = `${activeTeam.id}:${activeSession.id}`
          const baseline = sessionEditDraftOf(activeSession)
          const saved = readFormDraft(`session:${activeTeam.id}:${activeSession.id}`)
          const restored = saved !== null && typeof saved === 'object' ? Object.assign({}, baseline, saved) : baseline
          setSessionEdit(Object.assign({}, restored, {
            workspaceIds: arrayOf(restored.workspaceIds).filter((id) => workspaces.some((workspace) => workspace.id === id)),
          }))
        }, [activeSession?.id, activeSession?.title, activeSession?.coordinatorId, activeSession?.workspaceId, arrayOf(activeSession?.workspaceIds).join(','), activeSession?.workspacePath, arrayOf(activeSession?.participantIds).join(','), activeTeam?.id])

        React.useEffect(() => {
          if (activeSession === null || activeTeam === null) return
          if (formDraftRuntimeRef.current.session !== `${activeTeam.id}:${activeSession.id}`) return
          const key = `session:${activeTeam.id}:${activeSession.id}`
          if (sameDraftValue(sessionEdit, sessionEditDraftOf(activeSession))) clearFormDraft(key)
          else writeFormDraft(key, sessionEdit)
        }, [
          sessionEdit, activeTeam?.id, activeSession?.id, activeSession?.title, activeSession?.coordinatorId,
          activeSession?.workspaceId, arrayOf(activeSession?.workspaceIds).join(','), activeSession?.workspacePath, arrayOf(activeSession?.participantIds).join(','),
        ])

        React.useEffect(() => {
          if (Object.values(newTeam).every((value) => !value)) clearFormDraft('new-team')
          else writeFormDraft('new-team', newTeam)
        }, [newTeam])

        React.useEffect(() => {
          if (!addMemberOpen || activeTeam === null) return
          formDraftRuntimeRef.current.addMember = activeTeam.id
          const saved = readFormDraft(`add-member:${activeTeam.id}`)
          const baseline = { name: '', provider: '', model: '', reasoningEffort: '', prompt: '' }
          setAddMember(saved !== null && typeof saved === 'object' ? Object.assign({}, baseline, saved) : baseline)
        }, [addMemberOpen, activeTeam?.id])

        React.useEffect(() => {
          if (!addMemberOpen || activeTeam === null) return
          if (formDraftRuntimeRef.current.addMember !== activeTeam.id) return
          const baseline = { name: '', provider: '', model: '', reasoningEffort: '', prompt: '' }
          const key = `add-member:${activeTeam.id}`
          if (sameDraftValue(addMember, baseline)) clearFormDraft(key)
          else writeFormDraft(key, addMember)
        }, [addMember, addMemberOpen, activeTeam?.id])

        React.useEffect(() => {
          if (!newSessionOpen || activeTeam === null) return
          formDraftRuntimeRef.current.newSession = activeTeam.id
          const saved = readFormDraft(`new-session:${activeTeam.id}`)
          if (saved !== null && typeof saved === 'object') {
            setNewSessionTitle(typeof saved.title === 'string' ? saved.title : '')
            setNewSessionWorkspacePath(typeof saved.workspacePath === 'string' ? saved.workspacePath : '')
          }
        }, [newSessionOpen, activeTeam?.id])

        React.useEffect(() => {
          if (!newSessionOpen || activeTeam === null) return
          if (formDraftRuntimeRef.current.newSession !== activeTeam.id) return
          const key = `new-session:${activeTeam.id}`
          if (newSessionTitle === '' && newSessionWorkspacePath === '') clearFormDraft(key)
          else writeFormDraft(key, { title: newSessionTitle, workspacePath: newSessionWorkspacePath })
        }, [newSessionTitle, newSessionWorkspacePath, newSessionOpen, activeTeam?.id])

        React.useEffect(() => {
          if (!workspaceForm.open || activeTeam === null) return
          if (formDraftRuntimeRef.current.workspace !== `${activeTeam.id}:${workspaceForm.id ?? 'new'}`) return
          const key = `workspace:${activeTeam.id}:${workspaceForm.id ?? 'new'}`
          if (workspaceForm.name === '' && workspaceForm.path === '') clearFormDraft(key)
          else writeFormDraft(key, { name: workspaceForm.name, path: workspaceForm.path, nativeId: workspaceForm.nativeId })
        }, [workspaceForm, activeTeam?.id])

        React.useEffect(() => () => {
          if (workspacePathTimerRef.current !== null) clearTimeout(workspacePathTimerRef.current)
        }, [])

        React.useEffect(() => {
          if (!searchOpen || activeTeam === null) return
          formDraftRuntimeRef.current.search = activeTeam.id
          const saved = readFormDraft(`search:${activeTeam.id}`)
          if (typeof saved === 'string') setSearchQuery(saved)
        }, [searchOpen, activeTeam?.id])

        React.useEffect(() => {
          if (!searchOpen || activeTeam === null) return
          if (formDraftRuntimeRef.current.search !== activeTeam.id) return
          if (searchQuery === '') clearFormDraft(`search:${activeTeam.id}`)
          else writeFormDraft(`search:${activeTeam.id}`, searchQuery)
        }, [searchQuery, searchOpen, activeTeam?.id])

        React.useEffect(() => {
          let cancelled = false
          request('/models').then((value) => {
            if (!cancelled) setCatalog(Array.isArray(value?.providers) ? value.providers : [])
          }).catch(() => {
            if (!cancelled) setCatalog([])
          })
          return () => { cancelled = true }
        }, [])

        React.useEffect(() => {
          setNewSessionParticipants((current) => current.filter((id) => members.some((member) => member.id === id)))
        }, [members.map((member) => member.id).join(',')])

        React.useEffect(() => {
          setConversationMemberFilters([])
          memberFilterRestoreRef.current = null
        }, [activeSession?.id])

        React.useEffect(() => {
          if (teamWindowKey === null) return
          if (lastTeamWindowKeyRef.current !== teamWindowKey) {
            lastTeamWindowKeyRef.current = teamWindowKey
            return
          }
          teamWindowMemory.set(teamWindowKey, Object.assign({}, teamWindowMemory.get(teamWindowKey), { view, activeThreadId, threadListOpen }))
        }, [teamWindowKey, view, activeThreadId, threadListOpen])


        React.useEffect(() => {
          if (teamWindowKey === null) return
          const saved = teamWindowMemory.get(teamWindowKey)
          if (saved !== undefined && (saved.anchorId !== undefined || saved.scrollTop !== undefined)) {
            teamWindowRestoreRef.current = saved
          }
        }, [teamWindowKey])

        const feedConversationKey = activeTeam === null || activeSession === null
          ? null
          : `${activeTeam.id}\n${activeSession.id}\n${activeThreadId ?? ''}`
        const pendingCountForFeed = activeTeam === null || activeSession === null
          ? 0
          : pendingSends.filter((item) => item.teamId === activeTeam.id && item.sessionId === activeSession.id && item.threadId === activeThreadId).length
        const feedMessageCount = (activeThreadId === null
          ? arrayOf(activeSession?.messages).filter((message) => message.threadId === undefined || message.threadId === null).length
          : threadMessages.messages.length) + pendingCountForFeed
        React.useEffect(() => {
          const feed = feedRef.current
          if (feed === null || feedConversationKey === null) return
          // A thread starts empty and fills asynchronously; restoring before the
          // replies arrive would lose the remembered position.
          if (activeThreadId !== null && (threadMessages.loading === true || threadMessages.threadId !== activeThreadId)) return
          const saved = teamFeedPositions.get(feedConversationKey)
          const previous = feedScrollRef.current
          const keyChanged = previous.key !== feedConversationKey
          // A view switch (tasks/sessions/thread list) or an unmount/remount
          // creates a new feed DOM node while the logical key stays the same.
          const nodeChanged = previous.node !== feed
          if (keyChanged || nodeChanged) {
            if (mobileInput) {
              feedScrollRef.current = { key: feedConversationKey, atBottom: true, node: feed }
              feed.scrollTop = feed.scrollHeight
              saveFeedScroll()
              return
            }
            feedScrollRef.current = { key: feedConversationKey, atBottom: saved?.atBottom ?? true, node: feed }
            if (saved !== undefined && saved.atBottom !== true) {
              feed.scrollTop = Math.max(0, Math.min(saved.top, feed.scrollHeight - feed.clientHeight))
            } else {
              feed.scrollTop = feed.scrollHeight
            }
            saveFeedScroll()
            return
          }
          if (previous.atBottom) feed.scrollTop = feed.scrollHeight
        }, [feedConversationKey, feedMessageCount, threadMessages.loading, threadMessages.threadId, view, threadListOpen, mobileInput])

        React.useEffect(() => {
          const target = memberConversationTarget
          if (target === null || activeSession === null) return
          if (target.sessionId !== null && target.sessionId !== activeSession.id) return
          const messages = arrayOf(activeSession.messages)
          let found = null
          for (let index = messages.length - 1; index >= 0; index -= 1) {
            const message = messages[index]
            if (message.role === 'member' && message.memberId === target.memberId) {
              found = message
              break
            }
          }
          setMemberConversationTarget(null)
          if (found === null) {
            setNotice({ kind: 'info', text: t('members.noConversation') })
            return
          }
          const threadId = typeof found.threadId === 'string' && found.threadId !== '' ? found.threadId : null
          setThreadListOpen(false)
          setThreadReturnToList(false)
          setThreadReturnToTab(false)
          setActiveThreadId(threadId)
          rememberThread(threadId)
          setConversationScrollTarget({ messageId: found.id, threadId })
        }, [memberConversationTarget, activeSession?.id, arrayOf(activeSession?.messages).length, activeThreadId, threadMessages.messages.length])

        React.useEffect(() => {
          if (conversationScrollTarget === null || activeSession === null) return
          if (activeThreadId !== conversationScrollTarget.threadId) return
          if (conversationScrollTarget.threadId !== null && (threadMessages.loading === true || threadMessages.threadId !== conversationScrollTarget.threadId)) return
          const feed = feedRef.current
          if (feed === null) return
          const escaped = String(conversationScrollTarget.messageId).replace(/"/g, '\\"')
          const node = feed.querySelector(`[data-message-id="${escaped}"]`)
          if (node === null) return
          const reveal = () => {
            const anchor = conversationScrollTarget.search ? node.querySelector('.mc-team-search-hit') ?? node : node
            const offset = anchor.getBoundingClientRect().top - feed.getBoundingClientRect().top
            feed.scrollTo({ top: Math.max(0, feed.scrollTop + offset - feed.clientHeight * 0.32), behavior: conversationScrollTarget.search ? 'instant' : 'smooth' })
            saveFeedScroll()
            setConversationScrollTarget(null)
          }
          setFocusedMessageId(conversationScrollTarget.messageId)
          if (focusedMessageTimer.current !== null) clearTimeout(focusedMessageTimer.current)
          if (copyMessageTimer.current !== null) clearTimeout(copyMessageTimer.current)
          if (messageClickTimer.current !== null) clearTimeout(messageClickTimer.current)
          if (composerResizeCleanupRef.current !== null) composerResizeCleanupRef.current()
          if (progressLocateTimer.current !== null) clearTimeout(progressLocateTimer.current)
          focusedMessageTimer.current = setTimeout(() => { setFocusedMessageId(null); focusedMessageTimer.current = null }, 2200)
          if (!conversationScrollTarget.search) return reveal()
          // Wait for the highlighted message to expand before measuring its match.
          const frame = requestAnimationFrame(reveal)
          return () => cancelAnimationFrame(frame)
        }, [conversationScrollTarget, activeThreadId, threadMessages.loading, threadMessages.threadId, feedMessageCount])
        React.useEffect(() => {
          if (searchHighlight === null) return undefined
          const timer = setTimeout(() => setSearchHighlight(null), 8000)
          timer.unref?.()
          return () => clearTimeout(timer)
        }, [searchHighlight])
        React.useEffect(() => {
          const timer = setTimeout(() => { syncActiveTurn() }, 40)
          return () => clearTimeout(timer)
        }, [activeSession?.id, activeThreadId, arrayOf(activeSession?.messages).length, threadMessages.messages.length])

        React.useEffect(() => {
          if (activeTeam === null || activeSession === null || activeThreadId === null) {
            setThreadMessages({ threadId: null, messages: [], loading: false, error: null })
            return undefined
          }
          let cancelled = false
          const load = async () => {
            try {
              const result = await actions.threadMessages(activeTeam.id, activeSession.id, activeThreadId)
              if (cancelled) return
              // Polled every 2 s: keep unchanged message objects so memoized
              // thread rows (and the whole page) skip an identical answer.
              setThreadMessages((current) => {
                const same = current.threadId === activeThreadId
                // The thread poll only contains the newest replies. Keep history fetched by a search.
                const recent = arrayOf(result?.messages)
                const history = same ? current.history : undefined
                const messages = same ? reuseUnchanged(current.messages, history ? mergeMessagesById(recent, history) : recent) : recent
                if (same && messages === current.messages && current.loading === false && current.error === null) return current
                return { threadId: activeThreadId, messages, history, loading: false, error: null }
              })
            } catch (error) {
              if (!cancelled) setThreadMessages((current) => Object.assign({}, current, { loading: false, error: errorText(error) }))
            }
          }
          setThreadMessages({ threadId: activeThreadId, messages: [], loading: true, error: null })
          void load()
          const timer = setInterval(() => { void load() }, 2000)
          timer.unref?.()
          return () => {
            cancelled = true
            clearInterval(timer)
          }
        }, [activeThreadId, activeSession?.id, activeTeam?.id])


        // TeamPage is a global main panel. An unrelated native Session that
        // starts running or needs attention may make the shell reveal that
        // Session; only user-initiated navigation should leave the team view.
        const lastUserInput = React.useRef(Date.now())
        React.useEffect(() => {
          const markInput = () => { lastUserInput.current = Date.now() }
          document.addEventListener('pointerdown', markInput, true)
          document.addEventListener('keydown', markInput, true)
          return () => {
            document.removeEventListener('pointerdown', markInput, true)
            document.removeEventListener('keydown', markInput, true)
            const passive = Date.now() - lastUserInput.current > 1200
            if (!passive) return
            window.setTimeout(() => {
              try {
                const layout = ctx.get('layout')
                if (layout !== null && layout !== undefined && typeof layout.selectPanel === 'function') layout.selectPanel('team')
              } catch {
                /* the layout may be gone while the page unloads */
              }
            }, 40)
          }
        }, [])

        React.useEffect(() => {
          if (!terminalOpen) return undefined
          setTimeout(() => terminalInputRef.current?.focus?.(), 0)
          return undefined
        }, [terminalOpen, terminalId])

        // Auto-hide when the user clicks outside the terminal, unless it is pinned.
        React.useEffect(() => {
          if (!terminalOpen || terminalPinned) return undefined
          const onPointerDown = (event) => {
            const target = event.target
            if (target instanceof Element && target.closest('.mc-team-terminal-drawer') !== null) return
            collapseTerminal()
          }
          document.addEventListener('pointerdown', onPointerDown, true)
          return () => document.removeEventListener('pointerdown', onPointerDown, true)
        }, [terminalOpen, terminalPinned])

        // Switching team only hides the overlay; the PTY records stay on the Host.
        React.useEffect(() => {
          if (terminalTeamId !== null && terminalTeamId !== activeTeam?.id) {
            setTerminalOpen(false)
            setTerminalId(null)
            setTerminalTeamId(null)
            setTerminalTabs([])
            terminalView.reset()
            terminalReadyRef.current = false
            setTerminalReady(false)
          }
        }, [activeTeam?.id, terminalTeamId])

        React.useEffect(() => {
          const id = 'mc-team-terminal-cursor-style'
          if (document.getElementById(id) !== null) return undefined
          const node = document.createElement('style')
          node.id = id
          node.textContent = '@keyframes mc-team-terminal-blink { 0%, 49% { opacity: 1 } 50%, 100% { opacity: 0.15 } } .mc-team-terminal-cursor { animation: mc-team-terminal-blink 1.05s steps(1, end) infinite; } @keyframes mc-team-working-spin { to { transform: rotate(360deg); } } @keyframes mc-team-working-pulse { 0%, 100% { box-shadow: 0 0 0 0 rgba(65, 118, 230, 0.35); } 50% { box-shadow: 0 0 0 4px rgba(65, 118, 230, 0); } } .mc-team-member-status.is-working { animation: mc-team-working-pulse 1.4s ease-out infinite; } .mc-team-msg-row > .mc-team-msg-actions { opacity: 0; pointer-events: none; transition: none; } .mc-team-msg-row.is-actions-visible > .mc-team-msg-actions, .mc-team-msg-row:focus-within > .mc-team-msg-actions { opacity: 1; pointer-events: auto; } .mc-team-msg-row.is-member-message { cursor: pointer; } .mc-team-msg-thread-chip:hover { background: color-mix(in srgb, #4176e6 14%, var(--dsw-alias-bg-layer-1, #fff)); border-color: color-mix(in srgb, #4176e6 52%, transparent); } .mc-team-msg-thread-chip:focus-visible { outline: 2px solid color-mix(in srgb, #4176e6 55%, transparent); outline-offset: 1px; } .mc-team-msg-action::after { content: attr(data-tip); position: absolute; right: calc(100% + 7px); top: 50%; transform: translateY(-50%); padding: 3px 7px; border-radius: 5px; background: rgba(20, 22, 28, 0.94); color: #fff; font-size: 10px; font-weight: 400; line-height: 1.3; white-space: nowrap; opacity: 0; pointer-events: none; transition: opacity .06s ease; z-index: 20; box-shadow: 0 2px 8px rgba(0,0,0,0.28); } .mc-team-msg-actions.is-user .mc-team-msg-action::after { left: calc(100% + 7px); right: auto; } .mc-team-msg-action:hover::after, .mc-team-msg-action:focus-visible::after { opacity: 1; } .mc-team-progress-detail-row.is-progress-located, .mc-team-progress-detail-status.is-progress-located { outline: 2px solid rgba(65,118,230,0.55); outline-offset: 1px; background: rgba(65,118,230,0.12) !important; border-radius: 6px; transition: outline-color .2s, background .2s; } .mc-team-msg-row.is-conversation-target .mc-team-msg-bubble { outline: 2px solid rgba(65, 118, 230, 0.55); outline-offset: 2px; } @keyframes mc-team-complete-pop { 0% { transform: scale(0.55); opacity: 0; } 70% { transform: scale(1.12); opacity: 1; } 100% { transform: scale(1); opacity: 1; } } .mc-team-member-completed.is-completed-flash { animation: mc-team-complete-pop .45s ease-out; } .mc-team-thread-list-item:hover { border-color: var(--dsw-alias-border-l2, rgba(0,0,0,0.16)); background: var(--dsw-alias-bg-layer-2, #f3f4f6); } .mc-team-thread-list-item:focus-visible { outline: 1px solid var(--dsw-alias-state-business-primary, #4176e6); outline-offset: 1px; } .mc-team-splitter:hover .mc-team-splitter-line, .mc-team-splitter:focus-visible .mc-team-splitter-line { background: var(--dsw-alias-state-business-primary, #4176e6); } .mc-team-splitter:focus-visible { outline: none; } .dsh-native-resume-ready button[aria-label="发送消息"], .dsh-native-resume-ready button[aria-label="Send message"] { display: none !important; } .mc-team-root input:focus-visible, .mc-team-root textarea:focus-visible, .mc-team-root button:focus-visible, .mc-team-root [role="button"]:focus-visible { outline: 2px solid color-mix(in srgb, #4176e6 62%, transparent) !important; outline-offset: 1px; } .mc-team-msg-row .mc-team-retract { opacity: 0; transition: opacity .12s; } .mc-team-msg-row:hover .mc-team-retract, .mc-team-msg-row:focus-within .mc-team-retract { opacity: 1; } .mc-team-left-task .mc-team-left-task-delete { opacity: 0; transition: opacity .12s; } .mc-team-left-task:hover .mc-team-left-task-delete, .mc-team-left-task:focus-within .mc-team-left-task-delete { opacity: 1; }' + ' .mc-team-root :is(input, textarea, button, select, a, [tabindex], [role="button"]):focus:not(:focus-visible) { outline: none !important; } .mc-team-participant-chip, .mc-team-participant-chip:focus:not(:focus-visible) { outline: none !important; box-shadow: none !important; } .mc-team-participant-chip:focus-visible { outline: 1px dotted currentColor; outline-offset: -2px; }' + ' @media (max-width: 640px) { .mc-team-root[data-mobile="true"] > .mc-team-left { position: absolute; top: 0; left: 0; bottom: 0; z-index: 40; width: min(86vw, 340px) !important; min-width: 0 !important; max-width: 92vw; display: none !important; box-shadow: 14px 0 34px rgba(0,0,0,0.35); } .mc-team-root[data-mobile="true"] > .mc-team-left.is-mobile-open { display: flex !important; } .mc-team-root[data-mobile="true"] > .mc-team-splitter { display: none !important; } .mc-team-root[data-mobile="true"] > .mc-team-center { flex: 1 1 auto; width: 100%; } .mc-team-root[data-mobile="true"] > .mc-team-right { width: 100% !important; max-width: 100% !important; z-index: 45; } .mc-team-header { padding: 8px 10px !important; gap: 6px !important; } .mc-team-header .mc-team-active-workspace { display: none !important; } .mc-team-header .mc-team-chip-row { max-width: 34vw; -webkit-overflow-scrolling: touch; } .mc-team-header > div:first-of-type { min-width: 0; flex: 1; overflow: hidden; } .mc-team-header .title { font-size: 14px !important; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .mc-team-header .subtitle { font-size: 10px !important; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .mc-team-view-tabs { overflow-x: auto; padding: 4px 8px !important; gap: 0 !important; } .mc-team-view-tabs .mc-team-view-tabs-group { min-width: max-content; } .mc-team-view-tab { font-size: 11px !important; padding: 3px 8px !important; white-space: nowrap; } .mc-team-feed { padding: 10px 10px !important; } .mc-team-composer { padding: 8px 10px !important; } .mc-team-mobile-left-toggle, .mc-team-mobile-left-close { flex-shrink: 0; } .mc-team-msg-row { max-width: 100% !important; } .mc-team-msg-actions, .mc-team-turn-rail { display: none !important; } .mc-team-mobile-left-toggle, .mc-team-mobile-left-close { min-width: 32px; min-height: 30px; padding: 0 7px; } .mc-team-header button, .mc-team-view-tab { min-height: 30px; } .mc-team-feed { overscroll-behavior: contain; } .mc-team-composer { padding-bottom: calc(8px + env(safe-area-inset-bottom, 0px)) !important; } } .mc-team-view-tab:focus { outline: none !important; box-shadow: none !important; } .mc-team-view-tab:focus-visible { outline: 2px solid color-mix(in srgb, #4176e6 62%, transparent) !important; outline-offset: 1px; }'
          document.head.appendChild(node)
          return () => node.remove()
        }, [])

        React.useEffect(() => {
          try {
            window.localStorage?.setItem('dsh-team:right-collapsed', rightCollapsed ? '1' : '0')
          } catch {
            /* storage may be unavailable */
          }
        }, [rightCollapsed])

        // One Escape owner for the right panel: ← (pop) when the stack is
        // deeper than the root, ✕ (collapse) at the root. Dialogs, drawers,
        // the terminal and search keep priority. At the bare overview the
        // panel only takes Escape while focus is inside it, so thread and
        // filter Escape keep working from the conversation.
        const rightOwnsEscape = !rightCollapsed && (rightNav.depth > 1 || rightTop.kind !== 'overview')
        React.useEffect(() => {
          if (rightCollapsed) return undefined
          const onEscape = (event) => {
            if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing === true) return
            if (searchOpen || docsOpen || drawer !== null || terminalOpen || approvalDetailId !== null || jobsDialog !== null || supervisorOpen || errorDialog !== null || memberActionConfirm !== null || deleteConfirm !== null || mobileActionItem !== null) return
            if (typeof document !== 'undefined' && document.querySelector('.mc-team-drawer, .mc-team-terminal-drawer, .mc-team-global-terminal') !== null) return
            if (workspaceForm.open && showTeamSettings) {
              event.preventDefault()
              event.stopImmediatePropagation()
              closeWorkspaceForm()
              return
            }
            if (addMemberOpen || newTeamOpen || contextTargetId !== null) return
            const panel = typeof document === 'undefined' ? null : document.querySelector('.mc-team-right')
            const focusInside = panel !== null && panel.contains(document.activeElement)
            // Reading a progress detail is its own mode: Escape leaves the
            // reader and collapses the right panel instead of walking the
            // navigation stack. This is the behavior the panel had before the
            // right-stack refactor.
            if (progressDetail !== null && (focusInside || rightOwnsEscape)) {
              event.preventDefault()
              event.stopImmediatePropagation()
              setRightCollapsed(true)
              return
            }
            if (!rightOwnsEscape && !focusInside) return
            event.preventDefault()
            event.stopImmediatePropagation()
            rightNav.back()
          }
          window.addEventListener('keydown', onEscape, true)
          return () => window.removeEventListener('keydown', onEscape, true)
        }, [rightCollapsed, rightOwnsEscape, progressDetail?.memberId, showTeamSettings, searchOpen, docsOpen, drawer, terminalOpen, approvalDetailId, jobsDialog, supervisorOpen, errorDialog, addMemberOpen, workspaceForm.open, newTeamOpen, contextTargetId, memberActionConfirm, deleteConfirm, mobileActionItem])

        // Thread details and the context popover are conversation subviews.
        // Escape returns to the conversation they were opened from, unless a
        // higher-overlay editor or terminal currently owns Escape.
        React.useEffect(() => {
          if (contextTargetId === null && activeThreadId === null) return undefined
          const onEscape = (event) => {
            if (event.key !== 'Escape') return
            if (searchOpen || docsOpen || memberActionConfirm !== null || deleteConfirm !== null || mobileActionItem !== null || approvalDetailId !== null || jobsDialog !== null || supervisorOpen || errorDialog !== null) return
            // The context popover is modal and sits above the right panel.
            if (rightOwnsEscape && contextTargetId === null) return
            if (drawer !== null || terminalOpen || addMemberOpen || workspaceForm.open || newTeamOpen) return
            if (typeof document !== 'undefined' && document.querySelector('.mc-team-drawer, .mc-team-terminal-drawer, .mc-team-global-terminal') !== null) return
            if (contextTargetId !== null) {
              event.preventDefault()
              event.stopPropagation()
              setContextTargetId(null)
              return
            }
            if (conversationMemberFilters.length > 0) return
            if (activeThreadId !== null) {
              event.preventDefault()
              event.stopPropagation()
              leaveThreadView()
            }
          }
          window.addEventListener('keydown', onEscape, true)
          return () => window.removeEventListener('keydown', onEscape, true)
        }, [contextTargetId, activeThreadId, searchOpen, docsOpen, drawer, terminalOpen, addMemberOpen, workspaceForm.open, newTeamOpen, conversationMemberFilters, rightOwnsEscape, memberActionConfirm, deleteConfirm, mobileActionItem, approvalDetailId, jobsDialog, supervisorOpen, errorDialog])

        // Every modal dialog closes on Escape. The topmost one wins; the lower
        // layers keep their state so closing a dialog returns to what was open.
        React.useEffect(() => {
          const onEscape = (event) => {
            if (event.key !== 'Escape' || event.isComposing === true) return
            const closeTop = deleteConfirm !== null
              ? () => setDeleteConfirm(null)
              : memberActionConfirm !== null
                ? () => setMemberActionConfirm(null)
                : approvalDetailId !== null
                  ? () => setApprovalDetailId(null)
                  : jobsDialog !== null
                    ? () => setJobsDialog(null)
                    : supervisorOpen
                      ? () => setSupervisorOpen(false)
                      : errorDialog !== null
                        ? () => setErrorDialog(null)
                        : mobileActionItem !== null
                          ? () => setMobileActionItem(null)
                          : null
            if (closeTop === null) return
            event.preventDefault()
            event.stopPropagation()
            closeTop()
          }
          window.addEventListener('keydown', onEscape, true)
          return () => window.removeEventListener('keydown', onEscape, true)
        }, [deleteConfirm, memberActionConfirm, approvalDetailId, jobsDialog, supervisorOpen, errorDialog, mobileActionItem])

        React.useEffect(() => {
          if (conversationMemberFilters.length === 0) return undefined
          const onEscape = (event) => {
            if (event.key !== 'Escape') return
            if (searchOpen || docsOpen || drawer !== null || terminalOpen || addMemberOpen || workspaceForm.open || newTeamOpen) return
            if (rightOwnsEscape) return
            if (contextTargetId !== null || approvalDetailId !== null || jobsDialog !== null || supervisorOpen || errorDialog !== null || memberActionConfirm !== null || deleteConfirm !== null || mobileActionItem !== null) return
            if (typeof document !== 'undefined' && document.querySelector('.mc-team-drawer, .mc-team-terminal-drawer, .mc-team-global-terminal') !== null) return
            event.preventDefault()
            event.stopPropagation()
            restoreConversationMemberFilters()
          }
          window.addEventListener('keydown', onEscape, true)
          return () => window.removeEventListener('keydown', onEscape, true)
        }, [conversationMemberFilters, searchOpen, docsOpen, drawer, terminalOpen, addMemberOpen, workspaceForm.open, newTeamOpen, contextTargetId, approvalDetailId, jobsDialog, rightOwnsEscape, supervisorOpen, errorDialog, memberActionConfirm, deleteConfirm, mobileActionItem])

        React.useEffect(() => {
          try {
            window.localStorage?.setItem('dsh-team:left-width', String(leftWidth))
            window.localStorage?.setItem('dsh-team:right-width', String(rightWidth))
          } catch {
            /* storage may be unavailable */
          }
        }, [leftWidth, rightWidth])

        React.useEffect(() => {
          setMobileDrawer(null)
        }, [mobileInput, activeTeam?.id, activeSession?.id])

        React.useEffect(() => {
          if (mobileDrawer === 'pending' && !pendingCount) setMobileDrawer(null)
        }, [mobileDrawer, pendingCount])

        React.useEffect(() => {
          setMobileFeedLimit(50)
          setDesktopFeedLimit(120)
        }, [mobileInput, activeSession?.id, activeThreadId, conversationMemberFilters.join(',')])

        React.useEffect(() => {
          setLeftWidth((value) => clampPanelWidth('left', value))
          setRightWidth((value) => clampPanelWidth('right', value))
        }, [windowWidth])

        React.useEffect(() => () => {
          if (resizeCleanupRef.current !== null) resizeCleanupRef.current()
        }, [])

        React.useEffect(() => {
          if (!terminalOpen || terminalId === null || terminalTeamId === null) return undefined
          let cancelled = false
          let timer = null
          const schedule = (delay) => {
            if (cancelled) return
            timer = setTimeout(read, delay)
            timer.unref?.()
          }
          const read = () => {
            if (cancelled) return
            timer = null
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') { schedule(500); return }
            const epoch = terminalView.epoch
            void actions.terminalRead(terminalTeamId, terminalId, terminalView.current.version)
              .then((response) => {
                if (cancelled) return
                if (epoch === terminalView.epoch && terminalIdRef.current === terminalId) applyTerminalScreen(response.screen)
                const delay = response.longPoll === true ? (response.screen?.status === 'running' ? 0 : 250) : 80
                if (delay === 0) queueMicrotask(read)
                else schedule(delay)
              })
              .catch(() => schedule(250))
          }
          read()
          return () => {
            cancelled = true
            if (timer !== null) clearTimeout(timer)
          }
        }, [terminalOpen, terminalId, terminalTeamId])

        // `exit` and Ctrl+D end the shell, leaving nothing to show: close the tab
        // the way its close button does, so the last tab closes the drawer too.
        React.useEffect(() => {
          if (!terminalOpen || terminalId === null || !terminalShellGone(terminalChrome.status)) return
          if (terminalClosedRef.current.has(terminalId)) return
          terminalClosedRef.current.add(terminalId)
          void closeTerminalTab(terminalId)
        }, [terminalOpen, terminalId, terminalChrome.status])

        React.useEffect(() => {
          if (!terminalOpen || terminalId === null || terminalTeamId === null) return undefined
          const node = terminalRef.current
          if (node === null || typeof ResizeObserver !== 'function') return undefined
          const teamId = terminalTeamId
          const measure = () => {
            const cols = Math.max(20, Math.min(240, Math.floor((node.clientWidth - 22) / 7.1)))
            const rows = Math.max(5, Math.min(80, Math.floor((node.clientHeight - 18) / 16.7)))
            if (cols === terminalSize.current.cols && rows === terminalSize.current.rows) return
            terminalSize.current = { cols, rows }
            if (terminalResizeTimer.current !== null) clearTimeout(terminalResizeTimer.current)
            terminalResizeTimer.current = setTimeout(() => {
              const epoch = terminalView.epoch
              void actions.terminalResize(teamId, cols, rows, terminalId)
                .then((response) => { if (epoch === terminalView.epoch && terminalIdRef.current === terminalId) applyTerminalScreen(response.screen) })
                .catch(() => {})
            }, 120)
          }
          const observer = new ResizeObserver(measure)
          observer.observe(node)
          measure()
          return () => {
            observer.disconnect()
            if (terminalResizeTimer.current !== null) clearTimeout(terminalResizeTimer.current)
          }
        }, [terminalOpen, terminalId, terminalTeamId])

        React.useEffect(() => {
          setActiveTurnId(null)
          setHoveredTurn(null)
          setContextTargetId(null)
          setHistoryIndex(null)
          historyDraftRef.current = ''
          const remembered = activeTeam === null || activeSession === null
            ? null
            : teamThreadMemory.get(`${activeTeam.id}\n${activeSession.id}`) ?? null
          const restored = remembered !== null && arrayOf(activeSession?.threads).some((thread) => thread.id === remembered) ? remembered : null
          setActiveThreadId(restored)
          setThreadListOpen(false)
          setThreadReturnToList(false)
          setThreadReturnToTab(false)
          setThreadMessages({ threadId: null, messages: [], loading: false, error: null })
        }, [activeSession?.id, activeTeam?.id])

        React.useEffect(() => {
          const onSearchKey = (event) => {
            if (docsOpen) return
            if (!(event.metaKey === true || event.ctrlKey === true) || event.shiftKey === true || event.altKey === true) return
            if (String(event.key).toLowerCase() !== 'f') return
            event.preventDefault()
            event.stopPropagation()
            setSearchOpen(true)
            setTimeout(() => searchInputRef.current?.focus?.(), 0)
          }
          const onSearchEscape = (event) => {
            if (docsOpen || event.key !== 'Escape' || !searchOpen) return
            if (drawer !== null || terminalOpen) return
            event.preventDefault()
            event.stopPropagation()
            setSearchOpen(false)
          }
          window.addEventListener('keydown', onSearchKey, true)
          window.addEventListener('keydown', onSearchEscape, true)
          return () => {
            window.removeEventListener('keydown', onSearchKey, true)
            window.removeEventListener('keydown', onSearchEscape, true)
          }
        }, [docsOpen, searchOpen, drawer, terminalOpen])

        React.useEffect(() => {
          setSearchAuthors([])
          setSearchNative(false)
          setSearchNativeAvailable(true)
        }, [activeTeam?.id])

        React.useEffect(() => {
          if (searchTimer.current !== null) {
            clearTimeout(searchTimer.current)
            searchTimer.current = null
          }
          searchSeq.current += 1
          setNativeIncluded(false)
          if (!searchOpen) return undefined
          const query = searchQuery.trim()
          const hasAuthors = searchAuthors.length > 0
          if (query === '' && !hasAuthors) {
            setSearchResults([])
            setSearchBusy(false)
            setSearchError('')
            return undefined
          }
          const seq = searchSeq.current
          // Enter must not open a previous native hit during the debounce.
          setSearchResults([])
          setSearchBusy(false)
          setSearchError('')
          const deep = searchDeep && activeSession !== null
          const wantMe = searchAuthors.includes(MY_MESSAGES)
          const selectedIds = new Set(searchAuthors.filter((id) => id !== MY_MESSAGES))
          const selectedNames = new Set()
          for (const id of selectedIds) {
            const member = memberById.get(id)
            if (typeof member?.name === 'string' && member.name !== '') selectedNames.add(member.name)
            for (const former of arrayOf(member?.previousNames)) {
              if (typeof former === 'string' && former !== '') selectedNames.add(former)
            }
          }
          const matchesResultAuthor = (item) => {
            if (!hasAuthors) return true
            const human = item.role === 'user' && (item.memberName === undefined || item.memberName === null || item.memberName === '' || item.memberName === 'user')
            if (human) return wantMe
            if (typeof item.memberId === 'string' && selectedIds.has(item.memberId)) return true
            if (typeof item.memberName === 'string' && selectedNames.has(item.memberName)) return true
            return false
          }
          const buildLocalMessageMatches = (messages, sessionObj, needleLower) => {
            const out = []
            for (const msg of arrayOf(messages)) {
              if (msg === null || typeof msg !== 'object' || msg.role === 'progress' || msg.retracted === true) continue
              const normalized = String(msg.text ?? '').replace(/\s+/g, ' ').trim()
              if (normalized === '') continue
              const human = msg.role === 'user' && (msg.name === undefined || msg.name === null || msg.name === '' || msg.name === 'user')
              let authorMember = null
              let authorId = null
              let authorName = '?'
              if (human) {
                authorName = 'user'
              } else if (msg.role === 'user') {
                const senderName = typeof msg.name === 'string' ? msg.name.trim() : ''
                authorMember = senderName === '' ? null : (members.find((entry) => entry.name === senderName || arrayOf(entry.previousNames).includes(senderName)) ?? null)
                authorId = authorMember?.id ?? null
                authorName = authorMember?.name ?? (senderName || '?')
              } else {
                authorMember = typeof msg.memberId === 'string' ? memberById.get(msg.memberId) ?? null : null
                authorId = typeof msg.memberId === 'string' && msg.memberId !== '' ? msg.memberId : null
                authorName = authorMember?.name ?? msg.name ?? '?'
              }
              const candidate = {
                memberId: authorId,
                memberName: authorName,
                role: human ? 'user' : (msg.role ?? 'member'),
              }
              if (!matchesResultAuthor(candidate)) continue
              let start = 0
              let end = Math.min(normalized.length, 160)
              if (needleLower !== '') {
                const idx = normalized.toLowerCase().indexOf(needleLower)
                if (idx < 0) continue
                start = Math.max(0, idx - 60)
                end = Math.min(normalized.length, idx + needleLower.length + 100)
              }
              const thread = typeof msg.threadId === 'string'
                ? arrayOf(sessionObj?.threads).find((entry) => entry.id === msg.threadId) ?? null
                : null
              out.push({
                sessionId: sessionObj?.id ?? '',
                sessionTitle: sessionObj?.title ?? '',
                messageId: msg.id,
                memberId: candidate.memberId,
                memberName: candidate.memberName,
                role: candidate.role,
                threadId: typeof msg.threadId === 'string' && msg.threadId !== '' ? msg.threadId : null,
                threadTitle: thread?.title ?? null,
                at: Number.isFinite(msg.at) ? msg.at : 0,
                snippet: `${start > 0 ? '…' : ''}${normalized.slice(start, end)}${end < normalized.length ? '…' : ''}`,
              })
            }
            return out
          }
          const delayMs = query === '' ? 160 : 400
          const timer = setTimeout(() => {
            searchTimer.current = null
            setSearchBusy(true)
            const deepParams = deep
              ? `&sessionId=${encodeURIComponent(activeSession?.id ?? '')}&deep=1`
              : ''
            const nativeParams = searchNative && query !== '' ? '&native=1' : ''
            const authorParams = hasAuthors
              ? `&authors=${encodeURIComponent(searchAuthors.map((id) => (id === MY_MESSAGES ? '__me__' : id)).join(','))}`
              : ''
            void request(`/search?teamId=${encodeURIComponent(activeTeam?.id ?? '')}&q=${encodeURIComponent(query)}${deepParams}${nativeParams}${authorParams}`)
              .then(async (response) => {
                if (seq !== searchSeq.current) return
                setSearchNativeAvailable(response.nativeSearchAvailable === true)
                if (response.nativeSearchAvailable !== true) setSearchNative(false)
                setNativeIncluded(nativeParams !== '' && response.nativeIncluded === true)
                let items = arrayOf(response.results)
                if (hasAuthors && response.authorFiltered !== true) {
                  items = items.filter(matchesResultAuthor)
                  const needleLower = query.toLowerCase()
                  const seen = new Set(items.map((item) => `${item.sessionId}:${item.messageId}`))
                  const pushLocal = (list) => {
                    for (const entry of list) {
                      const key = `${entry.sessionId}:${entry.messageId}`
                      if (seen.has(key)) continue
                      seen.add(key)
                      items.push(entry)
                    }
                  }
                  if (activeSession !== null) {
                    pushLocal(buildLocalMessageMatches(activeSession.messages, activeSession, needleLower))
                    if (query === '' || deep) {
                      try {
                        const hist = await request(`/history?teamId=${encodeURIComponent(activeTeam?.id ?? '')}&sessionId=${encodeURIComponent(activeSession.id)}&limit=200`)
                        if (seq !== searchSeq.current) return
                        pushLocal(buildLocalMessageMatches(hist.messages, activeSession, needleLower))
                      } catch { /* keep already-collected matches */ }
                    }
                  }
                  items.sort((left, right) => (right.at ?? 0) - (left.at ?? 0))
                  items = items.slice(0, deep ? 200 : 80)
                }
                setSearchResults(items)
                setSearchBusy(false)
              })
              .catch((error) => {
                if (seq !== searchSeq.current) return
                setSearchResults([])
                setSearchError(errorText(error))
                setSearchBusy(false)
              })
          }, delayMs)
          searchTimer.current = timer
          return () => {
            if (searchTimer.current === timer) {
              clearTimeout(timer)
              searchTimer.current = null
            }
          }
        }, [searchOpen, searchQuery, searchAuthors.join(','), searchDeep, searchNative, activeTeam?.id, activeSession?.id])

        React.useEffect(() => {
          if (jobsDialog === null) return undefined
          const memberId = jobsDialog.memberId
          const seq = jobsSeq.current + 1
          jobsSeq.current = seq
          let cancelled = false
          const load = async (initial) => {
            if (initial) setJobsDialog((current) => current !== null && current.memberId === memberId ? { ...current, loading: true, error: '' } : current)
            try {
              const response = await request(`/jobs?teamId=${encodeURIComponent(activeTeam?.id ?? '')}&memberId=${encodeURIComponent(memberId)}`)
              if (cancelled || jobsSeq.current !== seq) return
              setJobsDialog((current) => current !== null && current.memberId === memberId ? { ...current, jobs: arrayOf(response.jobs), loading: false, error: '' } : current)
            } catch (error) {
              if (cancelled || jobsSeq.current !== seq) return
              setJobsDialog((current) => current !== null && current.memberId === memberId ? { ...current, jobs: [], loading: false, error: errorText(error) } : current)
            }
          }
          void load(true)
          const timer = setInterval(() => void load(false), 2000)
          return () => {
            cancelled = true
            jobsSeq.current += 1
            clearInterval(timer)
          }
        }, [jobsDialog?.memberId, activeTeam?.id])

        React.useEffect(() => {
          if (jobsDialog === null) return undefined
          const onKey = (event) => {
            if (event.key !== 'Escape' || searchOpen) return
            event.preventDefault()
            event.stopPropagation()
            setJobsDialog(null)
          }
          window.addEventListener('keydown', onKey, true)
          return () => window.removeEventListener('keydown', onKey, true)
        }, [jobsDialog !== null, searchOpen])


        // Opening the team panel acknowledges completed-work alerts. Pending
        // approvals stay on the team entry until the member's native question
        // is answered.
        React.useEffect(() => {
          if (activeTeam === null) return
          if ((activeTeam.notifications?.completed ?? 0) > 0) void actions.ackNotifications(activeTeam.id)
        }, [activeTeam?.id, activeTeam?.notifications?.completed])

        // The overview reads recent native activity of every participant; the
        // member progress tab polls its own transcript (MemberProgressTab).
        const rightOverviewVisible = !rightCollapsed && rightTop.kind === 'overview'
        React.useEffect(() => {
          if (!rightOverviewVisible) return undefined
          progressRefreshTickRef.current = 0
          void refreshProgressData()
          const timer = setInterval(() => { if (!composerIsBusy()) void refreshProgressData() }, 5000)
          timer.unref?.()
          return () => clearInterval(timer)
        }, [rightOverviewVisible, activeSession?.id, activeTeam?.id, activeParticipants.map((participant) => `${participant.memberId}:${participant.running === true ? 1 : 0}:${participant.status ?? ''}`).join(',')])

        React.useEffect(() => {
          const handler = (event) => {
            if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return
            if (String(event.key).toLowerCase() !== 't') return
            if (docsOpen) return
            event.preventDefault()
            event.stopImmediatePropagation()
            void openTerminal()
          }
          window.addEventListener('keydown', handler, true)
          return () => window.removeEventListener('keydown', handler, true)
        }, [activeTeam?.id, terminalOpen, terminalId, terminalTeamId, docsOpen])

        React.useEffect(() => {
          function onResize() {
            setWindowWidth(window.innerWidth)
            setWindowHeight(window.innerHeight)
          }
          window.addEventListener('resize', onResize)
          return () => window.removeEventListener('resize', onResize)
        }, [])

        // The panel is embedded next to the DSH sidebar, so window.innerWidth
        // overstates the space available here. Collapse the progress sidebar
        // when the plugin itself becomes narrow; a manual toggle still opens it
        // as an overlay without squeezing the conversation to one character.
        React.useEffect(() => {
          const node = rootRef.current
          if (node === null) return undefined
          const measure = () => setPanelWidth(Math.max(0, Math.round(node.clientWidth)))
          measure()
          const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
          observer?.observe(node)
          window.addEventListener('resize', measure)
          return () => {
            observer?.disconnect()
            window.removeEventListener('resize', measure)
          }
        }, [])

        React.useEffect(() => {
          if (panelWidth <= 0) return
          const narrow = panelWidth < 960
          // Only react when crossing the breakpoint. Resizing 900 -> 901 px
          // must not close a panel the user just opened by hand.
          if (narrowLayoutRef.current === narrow) return
          narrowLayoutRef.current = narrow
          if (narrow) {
            autoRightCollapsedRef.current = true
            setRightCollapsed(true)
          } else if (autoRightCollapsedRef.current) {
            autoRightCollapsedRef.current = false
            setRightCollapsed(false)
          }
        }, [panelWidth])

        // A team switch invalidates every cross-referenced selection.
        React.useEffect(() => {
          setDeleteConfirm(null)
          setSelectedTaskId(null)
          setTaskDraft(null)
          setWorkspaceForm({ open: false, id: null, name: '', path: '', nativeId: '' })
          setNewSessionOpen(false)
          setView('chat')
        }, [activeTeam?.id])

        React.useEffect(() => {
          if (selectedTaskId !== null && !tasks.some((task) => task.id === selectedTaskId)) {
            setSelectedTaskId(null)
            setTaskDraft(null)
          }
        }, [selectedTaskId, tasks.map((task) => task.id).join(',')])

        // Re-seed the task editor from snapshots while the draft is untouched,
        // and otherwise only drop references that were deleted elsewhere.
        React.useEffect(() => {
          if (selectedTask === null) return
          const fromSnapshot = taskDraftOf(selectedTask)
          const synced = taskDraftSyncedRef.current
          // A mismatched draft belongs to another entry; the stack effect seeds it.
          if (taskDraft === null || taskDraft.id !== fromSnapshot.id) return
          // Three-way merge per field: take the snapshot value for every field
          // the user has not touched (e.g. the full description from getTask
          // replaces the clipped one even while the title is being edited).
          let next = taskDraft
          if (synced !== null && synced !== undefined && synced.id === fromSnapshot.id) {
            for (const key of Object.keys(fromSnapshot)) {
              if (key === 'id' || taskDraft[key] !== synced[key] || fromSnapshot[key] === synced[key]) continue
              next = Object.assign({}, next, { [key]: fromSnapshot[key] })
            }
          }
          if (next.assigneeId !== '' && !memberById.has(next.assigneeId)) next = Object.assign({}, next, { assigneeId: '' })
          if (next.sessionId !== '' && !sessions.some((session) => session.id === next.sessionId)) next = Object.assign({}, next, { sessionId: '' })
          if (next.workspaceId !== '' && !workspaceById.has(next.workspaceId)) next = Object.assign({}, next, { workspaceId: '' })
          taskDraftSyncedRef.current = fromSnapshot
          if (next !== taskDraft) setTaskDraft(next)
        }, [
          selectedTask?.id, selectedTask?.title, selectedTask?.description, selectedTask?.status,
          selectedTask?.priority, selectedTask?.assigneeId, selectedTask?.sessionId, selectedTask?.workspaceId,
          selectedTask?.result, selectedTask?.updatedAt, taskDraft,
          members.map((member) => member.id).join(','),
          sessions.map((session) => session.id).join(','),
          workspaces.map((workspace) => workspace.id).join(','),
        ])

        React.useEffect(() => {
          setNewSessionWorkspaceId((current) => (workspaces.some((workspace) => workspace.id === current) ? current : (activeWorkspace?.id ?? '')))
        }, [workspaces.map((workspace) => workspace.id).join(','), activeWorkspace?.id])
        React.useEffect(() => {
          if (taskDraft === null || activeTeam === null) return
          const key = taskFormDraftKey(activeTeam.id, taskDraft)
          if (key === null || formDraftRuntimeRef.current.task !== key) return
          if (taskDraft.id === null) {
            if (taskDraft.title.trim() === '' && taskDraft.description.trim() === '' && taskDraft.result.trim() === '') clearFormDraft(key)
            else writeFormDraft(key, taskDraft)
            return
          }
          const baseline = taskDraftOf(selectedTask ?? {})
          if (selectedTask === null || sameDraftValue(taskDraft, baseline)) clearFormDraft(key)
          else writeFormDraft(key, taskDraft)
        }, [taskDraft, selectedTask, activeTeam?.id])


        function showToast(text) {
          setToast(text)
          if (toastTimer.current !== null) clearTimeout(toastTimer.current)
          toastTimer.current = setTimeout(() => {
            toastTimer.current = null
            setToast(null)
          }, 2400)
        }

        async function run(task, options = {}) {
          const key = typeof options.key === 'string' && options.key !== '' ? options.key : null
          if (key === null) setBusy(true)
          else setPendingKeys((current) => Object.assign({}, current, { [key]: true }))
          setNotice(null)
          try {
            const response = await task()
            // Action responses already carry the authoritative snapshot or a
            // compact send receipt; refetching would add latency and a second render.
            if (response?.state || response?.message) applyResponse(response)
            else await refresh()
            return response
          } catch (error) {
            setNotice({ kind: 'error', text: t('common.error', { error: errorText(error) }) })
            return null
          } finally {
            if (key === null) setBusy(false)
            else {
              setPendingKeys((current) => {
                if (current[key] !== true) return current
                const next = Object.assign({}, current)
                delete next[key]
                return next
              })
            }
          }
        }

        function toggle(list, id) {
          return list.includes(id) ? list.filter((value) => value !== id) : [...list, id]
        }

        function showRight() {
          setRightCollapsed(false)
        }

        /** Unsaved edits in the right panel entry (see useRightStack resetToRoot). */
        function isRightEntryDirty(entry) {
          if (entry === undefined || entry === null) return false
          if (entry.kind === 'task') {
            if (taskDraft === null) return false
            if (taskDraft.id === null) return taskDraft.title.trim() !== '' || taskDraft.description.trim() !== '' || taskDraft.result.trim() !== ''
            return selectedTask !== null && !sameTaskDraft(taskDraft, taskDraftOf(selectedTask))
          }
          if (entry.kind === 'session') return activeSession !== null && !sameDraftValue(sessionEdit, sessionEditDraftOf(activeSession))
          if (entry.kind === 'team') return workspaceForm.open || (activeTeam !== null && teamName !== '' && teamName !== activeTeam.name)
          if (entry.kind === 'member') return rightDirtyRef.current.member.get(entry.memberId) === true
          return false
        }

        function clampPanelWidth(side, value) {
          const min = side === 'left' ? 220 : 300
          const max = side === 'left'
            ? Math.max(260, Math.min(480, Math.round(windowWidth * 0.38)))
            : Math.max(320, Math.min(720, Math.round(windowWidth * 0.48)))
          return Math.round(Math.max(min, Math.min(max, value)))
        }

        function beginPanelResize(side, event) {
          if (event.button !== undefined && event.button !== 0) return
          if (resizeCleanupRef.current !== null) resizeCleanupRef.current()
          const startX = event.clientX
          const startWidth = side === 'left' ? leftWidth : rightWidth
          document.body.style.cursor = 'col-resize'
          document.body.style.userSelect = 'none'
          const onMove = (moveEvent) => {
            const delta = moveEvent.clientX - startX
            const next = side === 'left' ? startWidth + delta : startWidth - delta
            if (side === 'left') setLeftWidth(clampPanelWidth('left', next))
            else setRightWidth(clampPanelWidth('right', next))
          }
          const finish = () => {
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', finish)
            document.body.style.cursor = ''
            document.body.style.userSelect = ''
            resizeCleanupRef.current = null
          }
          resizeCleanupRef.current = finish
          window.addEventListener('pointermove', onMove)
          window.addEventListener('pointerup', finish)
          event.preventDefault()
          event.stopPropagation()
        }

        function nudgePanelWidth(side, delta) {
          if (side === 'left') setLeftWidth((value) => clampPanelWidth('left', value + delta))
          else setRightWidth((value) => clampPanelWidth('right', value - delta))
        }

        function renderPanelSplitter(side) {
          return h(
            'div',
            {
              className: `mc-team-splitter mc-team-splitter-${side}`,
              style: styles.splitter,
              role: 'separator',
              tabIndex: 0,
              'aria-orientation': 'vertical',
              'aria-label': side === 'left' ? t('layout.resizeLeft') : t('layout.resizeRight'),
              title: side === 'left' ? t('layout.resizeLeft') : t('layout.resizeRight'),
              onPointerDown: (event) => beginPanelResize(side, event),
              onDoubleClick: () => { if (side === 'left') setLeftWidth(defaultLeftWidth()); else setRightWidth(defaultRightWidth()) },
              onKeyDown: (event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                event.preventDefault()
                const delta = event.key === 'ArrowLeft' ? -16 : 16
                nudgePanelWidth(side, delta)
              },
            },
            h('span', { style: styles.splitterLine, className: 'mc-team-splitter-line' }),
          )
        }

        // The stack remembers where an editor was opened from; kept for callers.
        function captureRightPanelReturn() {}

        /** After a successful save, pop the editor that is on top. */
        function restoreRightPanelAfterEdit(kind = null) {
          rightNav.leave(kind)
        }

        function selectMember(memberId, options = {}) {
          rightNav.openMember(memberId, 'profile')
          const member = members.find((entry) => entry.id === memberId) ?? null
          if (options.focusConversation !== false && member !== null && (member.sessionCount ?? 0) > 0) void focusMemberConversation(memberId)
        }

        function openMemberProgress(memberId, tab = 'progress') {
          rightNav.openMember(memberId, tab)
        }

        function openMemberEditorForProgress(memberId) {
          rightNav.openMember(memberId, 'profile')
        }

        /**
         * Feed click / composer focus. Compact layouts close the overlay; docked
         * panels return to the overview unless the visible editor has unsaved
         * changes. Never collapses a docked panel.
         */
        function returnToProgress() {
          if (compact && !mobileInput) {
            if (!rightCollapsed) setRightCollapsed(true)
            return
          }
          rightNav.resetToRoot({ onlyIfClean: true })
        }

        function openSessionSettings() {
          rightNav.openSession()
        }

        async function openSessionSettingsFor(sessionId) {
          if (activeTeam === null || sessionId === null || sessionId === undefined) return
          if (activeSession?.id !== sessionId) {
            const result = await run(() => actions.setActiveSession(activeTeam.id, sessionId))
            if (result === null) return
          }
          setView('chat')
          openSessionSettings()
        }

        function openMemberJobs(member) {
          if (member === null || member === undefined) return
          setJobsDialog({ memberId: member.id, name: member.name, jobs: [], loading: true, error: '' })
        }

        function openSearch() {
          setSearchOpen(true)
          setSearchDeep(false)
          setSearchError('')
          setTimeout(() => searchInputRef.current?.focus?.(), 0)
        }

        async function openSearchResult(result) {
          if (activeTeam === null) return
          setSearchOpen(false)
          if (result?.kind === 'native') {
            const { sessionId, memberId, nativeSessionId } = result
            try {
              const workspace = ctx.get('uiWorkspace')
              if (!sessionId || !memberId || !hasNativeSessionId(nativeSessionId) || typeof workspace?.openSession !== 'function') {
                throw new Error(t('members.noNativeSessions'))
              }
              // The hit can belong to a thread or an older native session.
              // Never substitute the participant's current main session.
              const response = await run(() => actions.unarchiveParticipantSession(activeTeam.id, sessionId, memberId, nativeSessionId))
              if (response === null) return
              if (response.nativeSessionId !== nativeSessionId) throw new Error(t('members.noNativeSessions'))
              // openSession retains only targets already known to the client.
              // A newly created or unarchived hit can precede the catalog update.
              await ctx.get('sessions')?.refresh?.()
              // A slow restore is still an explicit navigation, not a passive
              // reveal that should bring the Team panel back on top.
              lastUserInput.current = Date.now()
              captureTeamWindowPosition()
              await workspace.openSession(nativeSessionId)
            } catch (error) {
              setNotice({ kind: 'error', text: errorText(error) })
            }
            return
          }
          setView('chat')
          setThreadListOpen(false)
          setContextTargetId(null)
          setConversationMemberFilters([])
          setConversationScrollTarget(null)
          searchBeforeRef.current = null
          const target = {
            sessionId: result.sessionId,
            messageId: result.messageId,
            at: result.at,
            threadId: typeof result.threadId === 'string' ? result.threadId : null,
            query: searchQuery.trim(),
          }
          setPendingSearchNavigation(target)
          if (activeSession?.id !== result.sessionId) {
            setActiveThreadId(null)
            const response = await run(() => actions.setActiveSession(activeTeam.id, result.sessionId))
            if (response === null) setPendingSearchNavigation((current) => current === target ? null : current)
          }
        }

        async function focusMemberConversation(memberId) {
          if (activeTeam === null) return
          setView('chat')
          setShowTeamSettings(false)
          setThreadListOpen(false)
          setTaskDraft(null)
          setSelectedTaskId(null)
          setRightMode('progress')
          const current = activeSession
          const currentIncludes = current !== null && arrayOf(current.participantIds).includes(memberId)
          const targetSession = currentIncludes
            ? current
            : [...sessions]
                .filter((session) => session.archived !== true && arrayOf(session.participantIds).includes(memberId))
                .sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0))[0] ?? null
          setMemberConversationTarget({ memberId, sessionId: targetSession?.id ?? null })
          if (targetSession === null || currentIncludes) return
          await run(() => actions.setActiveSession(activeTeam.id, targetSession.id))
        }

        function conversationKey() {
          if (activeTeam === null || activeSession === null) return null
          return `${activeTeam.id}\n${activeSession.id}\n${activeThreadId ?? ''}`
        }

        function saveFeedScroll() {
          const feed = feedRef.current
          const key = conversationKey()
          if (feed === null || key === null) return null
          const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight <= 32
          feedScrollRef.current = { key, atBottom, node: feed }
          teamFeedPositions.set(key, { top: feed.scrollTop, atBottom })
          setFeedAtBottom((current) => current === atBottom ? current : atBottom)
          return { top: feed.scrollTop, atBottom }
        }

        function jumpToLatest() {
          const feed = feedRef.current
          if (feed !== null) {
            feed.scrollTop = feed.scrollHeight
            saveFeedScroll()
          }
          setFeedAtBottom(true)
        }

        // Message actions follow the pointer's vertical position in the feed.
        // A short hide delay lets the pointer reach the buttons; entering
        // another message's height switches immediately.
        const MSG_ACTIONS_HIDE_DELAY = 650
        function hideMessageActionsRow() {
          if (msgActionsTimerRef.current !== null) {
            clearTimeout(msgActionsTimerRef.current)
            msgActionsTimerRef.current = null
          }
          const row = msgActionsRowRef.current
          msgActionsRowRef.current = null
          msgActionsMessageIdRef.current = null
          if (row !== null) row.classList.remove('is-actions-visible')
        }

        function cancelHideMessageActions() {
          if (msgActionsTimerRef.current !== null) {
            clearTimeout(msgActionsTimerRef.current)
            msgActionsTimerRef.current = null
          }
        }

        function scheduleHideMessageActions() {
          if (msgActionsRowRef.current === null) return
          if (msgActionsTimerRef.current !== null) clearTimeout(msgActionsTimerRef.current)
          msgActionsTimerRef.current = setTimeout(() => {
            msgActionsTimerRef.current = null
            hideMessageActionsRow()
          }, MSG_ACTIONS_HIDE_DELAY)
        }

        function activateMessageActionsRow(row) {
          if (row === null || row === msgActionsRowRef.current) return
          hideMessageActionsRow()
          msgActionsRowRef.current = row
          msgActionsMessageIdRef.current = row.getAttribute('data-message-id')
          row.classList.add('is-actions-visible')
        }

        function messageRowAtHeight(feed, y) {
          const rows = feed.querySelectorAll('.mc-team-msg-row[data-message-id]')
          let nearest = null
          let nearestDistance = Infinity
          for (const row of rows) {
            const rect = row.getBoundingClientRect()
            if (y >= rect.top && y <= rect.bottom) return row
            const distance = y < rect.top ? rect.top - y : y - rect.bottom
            if (distance < nearestDistance) {
              nearest = row
              nearestDistance = distance
            }
          }
          return nearest
        }

        function updateMessageActionsFromPointer(target, x, y) {
          const feed = feedRef.current
          if (feed === null) return
          const active = msgActionsRowRef.current
          // Actions are positioned above the row bottom and can extend outside
          // the row's box. Treat the whole action strip as an extension of the
          // active message so moving to a button never switches messages.
          if (active !== null) {
            const actions = active.querySelector('.mc-team-msg-actions')
            if (actions !== null) {
              const rect = actions.getBoundingClientRect()
              if (x >= rect.left - 4 && x <= rect.right + 4 && y >= rect.top - 4 && y <= rect.bottom + 4) {
                if (msgActionsTimerRef.current !== null) {
                  clearTimeout(msgActionsTimerRef.current)
                  msgActionsTimerRef.current = null
                }
                return
              }
            }
          }
          const targetRow = target instanceof Element ? target.closest('.mc-team-msg-row[data-message-id]') : null
          const row = targetRow ?? messageRowAtHeight(feed, y)
          if (row === null) {
            scheduleHideMessageActions()
            return
          }
          if (msgActionsTimerRef.current !== null) {
            clearTimeout(msgActionsTimerRef.current)
            msgActionsTimerRef.current = null
          }
          activateMessageActionsRow(row)
        }

        function handleFeedMouseMove(event) {
          msgActionsMoveRef.current = { target: event.target, x: event.clientX, y: event.clientY }
          if (msgActionsFrameRef.current !== 0) return
          msgActionsFrameRef.current = window.requestAnimationFrame(() => {
            msgActionsFrameRef.current = 0
            const pending = msgActionsMoveRef.current
            if (pending === null) return
            updateMessageActionsFromPointer(pending.target, pending.x, pending.y)
          })
        }

        function handleFeedMouseLeave(event) {
          if (msgActionsFrameRef.current !== 0) {
            window.cancelAnimationFrame(msgActionsFrameRef.current)
            msgActionsFrameRef.current = 0
          }
          // The action column is absolutely positioned and may protrude past
          // the feed's right edge; moving onto it must not start the hide timer.
          if (event.relatedTarget instanceof Element && msgActionsRowRef.current !== null && msgActionsRowRef.current.contains(event.relatedTarget)) return
          scheduleHideMessageActions()
        }

        function captureTeamWindowPosition() {
          if (teamWindowKey === null) return
          const feed = feedRef.current
          const current = teamWindowMemory.get(teamWindowKey) ?? {}
          let anchorId = null
          let anchorOffset = 0
          let scrollTop = null
          if (feed !== null) {
            scrollTop = feed.scrollTop
            const feedRect = feed.getBoundingClientRect()
            const rows = [...feed.querySelectorAll('.mc-team-msg-row[data-message-id]')]
            const anchor = rows.find((row) => row.getBoundingClientRect().bottom > feedRect.top + 1) ?? rows[0] ?? null
            if (anchor !== null) {
              anchorId = anchor.getAttribute('data-message-id')
              anchorOffset = anchor.getBoundingClientRect().top - feedRect.top
            }
          }
          teamWindowMemory.set(teamWindowKey, Object.assign({}, current, {
            view, activeThreadId, threadListOpen, anchorId, anchorOffset, scrollTop,
          }))
        }

        function openThreadFromList(threadId) {
          setActiveThreadId(threadId)
          setThreadListOpen(false)
          setThreadReturnToList(true)
          setThreadReturnToTab(false)
          rememberThread(threadId)
        }

        function openThreadFromTab(threadId) {
          setThreadListOpen(false)
          setThreadReturnToList(false)
          setThreadReturnToTab(true)
          setView('chat')
          setActiveThreadId(threadId)
          rememberThread(threadId)
        }

        function leaveThreadView() {
          setActiveThreadId(null)
          rememberThread(null)
          if (threadReturnToTab) {
            setThreadReturnToTab(false)
            setThreadReturnToList(false)
            setThreadListOpen(false)
            setView('threads')
            return
          }
          if (threadReturnToList) {
            setThreadListOpen(true)
            setThreadReturnToList(false)
          }
        }

        function rememberThread(threadId) {
          if (activeTeam === null || activeSession === null) return
          const key = `${activeTeam.id}\n${activeSession.id}`
          if (threadId === null || threadId === undefined) teamThreadMemory.delete(key)
          else teamThreadMemory.set(key, threadId)
        }

        async function reorderMember(draggedId, targetId) {
          if (activeTeam === null || draggedId === null || targetId === null || draggedId === targetId) return
          const ids = members.map((member) => member.id)
          const from = ids.indexOf(draggedId)
          const to = ids.indexOf(targetId)
          if (from < 0 || to < 0 || from === to) return
          const next = [...ids]
          next.splice(from, 1)
          next.splice(next.indexOf(targetId), 0, draggedId)
          await run(() => actions.reorderMembers(activeTeam.id, next))
        }

        function switchActiveSession(sessionId) {
          if (activeTeam === null || typeof sessionId !== 'string' || sessionId === '') return
          const teamId = activeTeam.id
          if (activeSession?.id === sessionId && activeTeam.activeSessionId === sessionId) return
          const seq = ++sessionSwitchSeqRef.current
          setOptimisticSession({ teamId, sessionId, seq })
          void run(() => actions.setActiveSession(teamId, sessionId), { key: 'session-switch' }).then((result) => {
            if (seq !== sessionSwitchSeqRef.current) return
            if (result === null) {
              setOptimisticSession((current) => (current?.seq === seq ? null : current))
            }
          })
        }

        function selectSession(sessionId) {
          setShowTeamSettings(false)
          setSelectedMemberId(null)
          setSelectedTaskId(null)
          setTaskDraft(null)
          setRightMode('progress')
          setView('chat')
          switchActiveSession(sessionId)
        }

        async function createTeam() {
          const result = await run(() => actions.createTeam(newTeam.name.trim() || 'team', newTeam.cwd.trim(), initialMembers, initialLeader || undefined))
          if (result !== null) {
            clearFormDraft('new-team')
            setNewTeamOpen(false)
            setNewTeam({ name: '', cwd: '', members: '', leader: '' })
          }
        }

        async function saveTeam() {
          if (activeTeam === null) return
          const result = await performRight('team', () => actions.renameTeam(activeTeam.id, teamName))
          if (result === null) return
          clearFormDraft(`team-name:${activeTeam.id}`)
          showToast(t('team.saved'))
        }

        async function deleteTeam() {
          if (activeTeam === null) return
          const result = await performRight('teamDelete', () => actions.deleteTeam(activeTeam.id))
          if (result !== null) rightNav.resetToRoot()
        }

        async function toggleMemberSession(member) {
          if (activeTeam === null || activeSession === null) return
          const joined = activeSession.participantIds.includes(member.id)
          if (joined) {
            if (activeSession.participantIds.length <= 1) {
              setNotice({ kind: 'error', text: t('sessions.lastParticipant') })
              return
            }
            setMemberActionConfirm({ kind: 'removeSession', member })
            return
          }
          await run(() => actions.addSessionParticipant(activeTeam.id, activeSession.id, member.id))
        }

        function removeMemberFromTeam(member) {
          if (activeTeam === null) return
          setMemberActionConfirm({ kind: 'deleteMember', member })
        }

        async function confirmMemberAction() {
          const pending = memberActionConfirm
          if (pending === null || activeTeam === null) return
          setMemberActionConfirm(null)
          if (pending.kind === 'removeSession' && activeSession !== null) {
            await run(() => actions.removeSessionParticipant(activeTeam.id, activeSession.id, pending.member.id))
            return
          }
          if (pending.kind === 'deleteMember') await run(() => actions.removeMember(activeTeam.id, pending.member.id))
        }

        async function addNewMember() {
          if (activeTeam === null) return
          const result = await run(() => actions.addMember({
            teamId: activeTeam.id,
            name: addMember.name.trim(),
            provider: addMember.provider.trim(),
            model: addMember.model.trim(),
            reasoningEffort: addMember.reasoningEffort,
            prompt: addMember.prompt,
          }))
          if (result !== null) {
            clearFormDraft(`add-member:${activeTeam.id}`)
            setAddMemberOpen(false)
            setAddMember({ name: '', provider: '', model: '', reasoningEffort: '', prompt: '' })
            if (result.memberId && result.sessionId === null) {
              await run(() => actions.createSession(activeTeam.id, 'main', [result.memberId]))
            }
            if (result.memberId) selectMember(result.memberId)
          }
        }





        async function ensureTeamWorkspace(path) {
          if (activeTeam === null) return null
          const clean = String(path ?? '').trim().replace(/\/+$/, '')
          if (clean === '') return null
          const existing = workspaces.find((workspace) => String(workspace.path ?? '').replace(/\/+$/, '') === clean)
          if (existing !== undefined) return existing
          const name = clean.split('/').filter(Boolean).pop() || t('workspaces.defaultName')
          return await run(() => actions.addWorkspace(activeTeam.id, name, clean), { key: 'workspace' })
        }

        async function createSession() {
          if (activeTeam === null) return
          const customWorkspacePath = newSessionWorkspacePath.trim()
          if (customWorkspacePath !== '') await ensureTeamWorkspace(customWorkspacePath)
          const result = await run(() => actions.createSession(
            activeTeam.id,
            newSessionTitle.trim(),
            newSessionParticipants,
            newSessionWorkspaceId !== '' ? newSessionWorkspaceId : undefined,
            newSessionWorkspacePath.trim() !== '' ? newSessionWorkspacePath.trim() : undefined,
            [...newSessionWorkspaceIds],
          ))
          if (result !== null) {
            clearFormDraft(`new-session:${activeTeam.id}`)
            setNewSessionOpen(false)
            setNewSessionTitle('')
            setNewSessionParticipants([])
            setNewSessionWorkspaceIds([])
            setNewSessionWorkspacePath('')
            setSelectedMemberId(null)
            setShowTeamSettings(false)
            setView('chat')
          }
        }

        async function saveSession() {
          if (activeTeam === null || activeSession === null) return
          const original = new Set(arrayOf(activeSession.participantIds))
          const next = new Set(sessionEdit.participantIds)
          const coordinator = next.has(sessionEdit.coordinatorId) ? sessionEdit.coordinatorId : [...next][0] ?? null
          const teamId = activeTeam.id
          const sessionId = activeSession.id
          if ((sessionEdit.workspacePath ?? '').trim() !== '') await ensureTeamWorkspace(sessionEdit.workspacePath)
          const updated = await performRight('session', async () => {
            // Add new participants before removing old ones. Otherwise replacing
            // the only participant briefly creates a zero-participant session and
            // the backend rejects the whole edit.
            for (const memberId of [...next]) if (!original.has(memberId)) await actions.addSessionParticipant(teamId, sessionId, memberId)
            for (const memberId of [...original]) if (!next.has(memberId)) await actions.removeSessionParticipant(teamId, sessionId, memberId)
            return actions.updateSession(teamId, sessionId, sessionEdit.title, coordinator, sessionEdit.workspaceId, (sessionEdit.workspacePath ?? '').trim(), [...arrayOf(sessionEdit.workspaceIds)])
          })
          if (updated === null) return
          clearFormDraft(`session:${teamId}:${sessionId}`)
          showToast(t('sessions.saved'))
          restoreRightPanelAfterEdit('session')
        }

        async function deleteSession() {
          if (activeTeam === null || activeSession === null) return
          const result = await performRight('sessionDelete', () => actions.deleteSession(activeTeam.id, activeSession.id))
          if (result !== null) rightNav.drop('session')
        }

        /** Session editor archive: the editor already asked for confirmation in place. */
        async function archiveActiveSessionFromEditor(sessionId) {
          if (activeTeam === null) return
          const result = await performRight('sessionArchive', () => actions.archiveSession(activeTeam.id, sessionId))
          if (result !== null) rightNav.drop('session')
        }

        // Archiving is reversible, so it waits behind the same 5 s undo toast as
        // task deletion instead of a blocking confirm.
        function archiveTeamSession(sessionId) {
          if (activeTeam === null) return
          const teamId = activeTeam.id
          const session = sessions.find((entry) => entry.id === sessionId) ?? null
          taskUndo.schedule(`session:${sessionId}`, t('sessions.archivedToast', { title: session?.title ?? '' }), async () => {
            const result = await run(() => actions.archiveSession(teamId, sessionId), { key: `session:${sessionId}` })
            if (result === null) return false
            setSelectedMemberId(null)
            setSelectedTaskId(null)
            setTaskDraft(null)
            return true
          })
        }

        async function unarchiveTeamSession(sessionId) {
          if (activeTeam === null) return
          await run(() => actions.unarchiveSession(activeTeam.id, sessionId))
        }



        /** Open the row member's native session for the current team session/thread. */
        async function openReview(memberId, item) {
          if (!activeTeam || !activeSession) return
          try {
            const result = await actions.openReviewSession(activeTeam.id, activeSession.id, memberId, item.approvalId, item.reviewSessionId)
            if (result.reviewSessionId !== item.reviewSessionId) throw new Error(t('members.noNativeSessions'))
            await ctx.get('sessions')?.refresh?.()
            lastUserInput.current = Date.now()
            captureTeamWindowPosition()
            await ctx.get('uiWorkspace').openSession(result.reviewSessionId)
          } catch (error) {
            setNotice({ kind: 'error', text: errorText(error) })
          }
        }

        async function openMemberNativeSession(member) {
          if (activeTeam === null || activeSession === null || member === null) return
          const entries = arrayOf(member.nativeSessions)
          const entry = entries.find((candidate) => candidate.teamSessionId === activeSession.id && (candidate.threadId ?? null) === (activeThreadId ?? null) && hasNativeSessionId(candidate.nativeSessionId))
            ?? entries.find((candidate) => candidate.teamSessionId === activeSession.id && hasNativeSessionId(candidate.nativeSessionId))
            ?? (isSecurityReviewer(member) ? entries.find((candidate) => hasNativeSessionId(candidate.nativeSessionId)) : undefined)
          if (entry === undefined) {
            setNotice({ kind: 'info', text: t('members.noNativeSessions') })
            return
          }
          const targetTeamSessionId = entry.teamSessionId ?? activeSession.id
          const response = await run(() => actions.unarchiveParticipantSession(activeTeam.id, targetTeamSessionId, member.id))
          if (response === null) return
          const nativeSessionId = response.nativeSessionId ?? entry.nativeSessionId
          if (!hasNativeSessionId(nativeSessionId)) {
            setNotice({ kind: 'info', text: t('members.noNativeSessions') })
            return
          }
          try {
            const workspace = ctx.get('uiWorkspace')
            if (workspace === null || workspace === undefined || typeof workspace.openSession !== 'function') throw new Error(t('members.noNativeSessions'))
            await ctx.get('sessions')?.refresh?.()
            lastUserInput.current = Date.now()
            captureTeamWindowPosition()
            await workspace.openSession(nativeSessionId)
          } catch (error) {
            setNotice({ kind: 'error', text: errorText(error) })
          }
        }

        /**
         * `/new` is a delivery directive, not part of the task. Strip it from
         * the text sent to members while remembering that this send should use
         * fresh native Sessions.
         */
        /**
         * `/task` routes the rest of the draft into the team task board instead
         * of the conversation. It is case-insensitive and independent of `/new`.
         */
        function splitTaskDirective(text) {
          const match = /^\s*\/task(?:[ \t]+|$)([\s\S]*)$/iu.exec(String(text ?? ''))
          if (match === null) return { task: false, text: String(text ?? '').trim() }
          return { task: true, text: match[1].trim() }
        }

        function splitNewSessionDirective(text) {
          let fresh = false
          // Remove only the `/new` token and the whitespace it owns. Collapsing
          // all whitespace would destroy Python indentation and copied code.
          const cleaned = String(text ?? '')
            .replace(/(^|[ \t\r\n])\/new(?:[ \t]+|$)/gi, (_match, prefix) => {
              fresh = true
              return prefix === '' ? '' : ' '
            })
            .trim()
          return { text: cleaned, fresh }
        }

        /**
         * Split a multi-mention message into one directed segment per member.
         * `@a @b progress` shares the trailing text, while
         * `@a task-a @b task-b` keeps each mention's own segment.
         */
        function parseMentionSegments(text, mentions) {
          if (mentions.some((entry) => entry.all || !entry.member)) return null
          const tokens = mentions.map(({ start, end, member }) => ({ start, end, memberId: member.id, name: member.name }))
          if (tokens.length < 2) return null
          const segments = new Array(tokens.length)
          for (let tokenIndex = tokens.length - 1; tokenIndex >= 0; tokenIndex -= 1) {
            const end = tokenIndex + 1 < tokens.length ? tokens[tokenIndex + 1].start : text.length
            let raw = text.slice(tokens[tokenIndex].end, end).trim()
            if (raw === '' && tokenIndex + 1 < tokens.length) raw = segments[tokenIndex + 1]?.text ?? ''
            segments[tokenIndex] = { memberId: tokens[tokenIndex].memberId, name: tokens[tokenIndex].name, text: raw }
          }
          const directed = segments.filter((segment) => segment.text !== '')
          if (directed.length < 2) return null
          return directed.map((segment) => ({ memberId: segment.memberId, text: `@${segment.name} ${segment.text}`.trim() }))
        }

        /** Mentions may name a team member who has not joined this session yet. */
        function mentionedTeamMembers(mentions) {
          if (mentions.some((entry) => entry.all)) return []
          return [...new Set(mentions.map((entry) => entry.member).filter(Boolean))]
            .map((member) => ({ ...member, memberId: member.id }))
        }

        function sentMessageHistory() {
          const source = activeThreadId === null ? flatMessages : arrayOf(threadMessages.messages)
          return source
            .filter((message) => message?.role === 'user' && (message.name === undefined || message.name === null || message.name === '' || message.name === 'user'))
            .map((message) => String(message.text ?? ''))
            .filter((text) => text.trim() !== '')
            .reverse()
        }

        function insertMention(name) {
          const currentDraft = draftValueRef.current
          const match = /@([^\s@]*)$/.exec(currentDraft)
          if (match !== null) {
            updateDraft(`${currentDraft.slice(0, match.index)}@${String(name).toUpperCase()} `, true)
          } else {
            const separator = currentDraft.length === 0 || /\s$/.test(currentDraft) ? '' : ' '
            updateDraft(`${currentDraft}${separator}@${String(name).toUpperCase()} `, true)
          }
          setMentionIndex(0)
          setMentionClosed(true)
          requestAnimationFrame(() => textareaRef.current?.focus?.())
        }

        /**
         * Clicking a member message sets that member as the composer target only
         * while the input holds mentions alone. A real draft is never modified,
         * and each click replaces the previous member mention.
         */
        function mentionMemberFromMessage(name) {
          const memberName = String(name ?? '').trim()
          if (memberName === '') return
          const current = draftValueRef.current
          if (!/^(?:\s*@[^\s@]+)*\s*$/u.test(current)) return
          updateDraft(`@${memberName.toUpperCase()} `, true)
          setMentionIndex(0)
          setMentionClosed(true)
          requestAnimationFrame(() => {
            const node = textareaRef.current
            if (node !== null) {
              node.focus()
              if (typeof node.setSelectionRange === 'function') node.setSelectionRange(node.value.length, node.value.length)
            }
          })
        }

        function insertPathReference(path, isDirectory = false) {
          const base = isDirectory ? `${String(path).replace(/\/+$/u, '')}/` : String(path)
          const replacement = isDirectory ? `@${base}` : `@${base} `
          const currentDraft = draftValueRef.current
          const match = /@([^\s@]*)$/.exec(currentDraft)
          if (match !== null) updateDraft(`${currentDraft.slice(0, match.index)}${replacement}`, true)
          else {
            const separator = currentDraft.length === 0 || /\s$/.test(currentDraft) ? '' : ' '
            updateDraft(`${currentDraft}${separator}${replacement}`, true)
          }
          setMentionIndex(0)
          // A directory is a drill-down: keep completion open and fetch the
          // children instead of making the user retype the directory they picked.
          setMentionClosed(!isDirectory)
          requestAnimationFrame(() => textareaRef.current?.focus?.())
        }

        async function retractMessage(message) {
          if (activeTeam === null || activeSession === null) return
          if (!window.confirm(t('chat.retractConfirm'))) return
          const result = await run(() => actions.retractMessage(activeTeam.id, activeSession.id, message.id))
          if (result !== null) {
            const stopped = Array.isArray(result.stopped) ? result.stopped : []
            const corrected = Array.isArray(result.corrected) ? result.corrected : []
            setNotice({
              kind: 'info',
              text: stopped.length > 0
                ? t('chat.retractedStopped', { names: stopped.join('、') })
                : corrected.length > 0
                  ? t('chat.retractedCorrected', { names: corrected.join('、') })
                  : t('chat.retracted'),
            })
          }
        }

        function applyTerminalScreen(screen, fromScroll = false) {
          if (!terminalView.accept(screen, fromScroll)) return
          // The shell runs its profile before the first prompt; hold input until
          // a prompt is visible instead of losing early keystrokes.
          if (!terminalReadyRef.current && screen.lines.some((line) => /[$#%]\s*$/.test(terminalLineText(line)))) {
            terminalReadyRef.current = true
            setTerminalReady(true)
            setTimeout(() => terminalFlushRef.current?.(), 0)
          }
        }

        function measureTerminalSize() {
          const node = terminalRef.current
          if (node === null) return { cols: 100, rows: 28 }
          return {
            cols: Math.max(20, Math.min(240, Math.floor((node.clientWidth - 22) / 7.1))),
            rows: Math.max(5, Math.min(80, Math.floor((node.clientHeight - 18) / 16.7))),
          }
        }

        function resetTerminalView(response) {
          // Never flush keys queued for a previous shell into another tab.
          if (terminalIdRef.current !== response.id) terminalPending.current = ''
          terminalIdRef.current = response.id ?? null
          setTerminalId(response.id ?? null)
          setTerminalTeamId(activeTeam.id)
          setTerminalTabs(Array.isArray(response.tabs) ? response.tabs : [])
          setTerminalNotice('')
          setTerminalCopied(false)
          terminalView.reset()
          terminalReadyRef.current = false
          setTerminalReady(false)
          applyTerminalScreen(response.screen)
        }

        async function openTerminalSession(options = {}) {
          if (activeTeam === null) return
          if (!options.forceNew && terminalId !== null && terminalTeamId === activeTeam.id) {
            // The status cached while the drawer was collapsed stops updating, so ask
            // the host whether that shell survived: reopening a dead tab would only
            // flash its last screen before the poll closed it.
            const listed = await actions.terminalList(terminalTeamId).catch(() => null)
            const alive = !Array.isArray(listed?.tabs)
              ? !terminalShellGone(terminalView.current.status)
              : listed.tabs.some((tab) => tab.id === terminalId && !terminalShellGone(tab.status))
            if (alive) {
              // Already open but hidden: restore without touching the PTY.
              setTerminalOpen(true)
              setTimeout(() => terminalInputRef.current?.focus?.(), 0)
              return
            }
            // The shell ended while the drawer was hidden: close that tab so the
            // drawer opens on a surviving one, or on a fresh shell when none is left.
            terminalClosedRef.current.add(terminalId)
            await closeTerminalTab(terminalId)
            if (terminalIdRef.current !== null) {
              setTerminalOpen(true)
              setTimeout(() => terminalInputRef.current?.focus?.(), 0)
              return
            }
          }
          // closeTerminalTab above may have closed the drawer along with its last tab.
          setTerminalOpen(true)
          try {
            const size = measureTerminalSize()
            terminalSize.current = size
            const response = options.forceNew
              ? await actions.terminalCreate(activeTeam.id, size.cols, size.rows)
              : await actions.terminalOpen(activeTeam.id, size.cols, size.rows)
            resetTerminalView(response)
          } catch (error) {
            setTerminalNotice(errorText(error))
            setTerminalId(null)
            setTerminalTeamId(null)
          }
        }

        async function createTerminalTab() {
          if (activeTeam === null) return
          setTerminalOpen(true)
          await openTerminalSession({ forceNew: true })
        }

        async function switchTerminalTab(tabId) {
          if (activeTeam === null || tabId === terminalId) return
          try {
            if (terminalFlushTimer.current !== null) {
              clearTimeout(terminalFlushTimer.current)
              terminalFlushTimer.current = null
            }
            terminalPending.current = ''
            const size = measureTerminalSize()
            const response = await actions.terminalOpen(activeTeam.id, size.cols, size.rows, tabId)
            resetTerminalView(response)
            setTimeout(() => terminalInputRef.current?.focus?.(), 0)
          } catch (error) {
            setTerminalNotice(errorText(error))
          }
        }

        async function closeTerminalTab(tabId = terminalId) {
          if (terminalTeamId === null || tabId === null) return
          const teamId = terminalTeamId
          await actions.terminalClose(teamId, tabId).catch(() => null)
          const listed = await actions.terminalList(teamId).catch(() => null)
          const remaining = Array.isArray(listed?.tabs) ? listed.tabs : terminalTabs.filter((tab) => tab.id !== tabId)
          setTerminalTabs(remaining)
          if (terminalPending.current.length > 0) terminalPending.current = ''
          if (remaining.length === 0) {
            setTerminalOpen(false)
            terminalIdRef.current = null
            setTerminalId(null)
            setTerminalTeamId(null)
            terminalView.reset()
            terminalReadyRef.current = false
            setTerminalReady(false)
            return
          }
          const next = remaining[remaining.length - 1]
          try {
            const size = measureTerminalSize()
            const opened = await actions.terminalOpen(teamId, size.cols, size.rows, next.id)
            resetTerminalView(opened)
          } catch (error) {
            setTerminalNotice(errorText(error))
          }
        }

        async function openTerminal() {
          if (terminalOpen) {
            await createTerminalTab()
            return
          }
          setTerminalOpen(true)
          await openTerminalSession()
        }

        async function collapseTerminal() {
          setTerminalOpen(false)
        }

        function flushTerminalInput() {
          if (terminalFlushTimer.current !== null) {
            clearTimeout(terminalFlushTimer.current)
            terminalFlushTimer.current = null
          }
          if (!terminalReadyRef.current || terminalInputBusyRef.current) return
          const data = terminalPending.current
          terminalPending.current = ''
          if (data.length === 0 || activeTeam === null || terminalId === null) return
          const teamId = activeTeam.id
          const tabId = terminalId
          const epoch = terminalView.epoch
          terminalInputBusyRef.current = true
          terminalWriteQueue.current = terminalWriteQueue.current
            .then(() => actions.terminalSend(teamId, data, false, tabId))
            .then((response) => {
              if (terminalIdRef.current === tabId && epoch === terminalView.epoch) applyTerminalScreen(response.screen)
            })
            .catch((error) => setTerminalNotice(errorText(error)))
            .finally(() => {
              terminalInputBusyRef.current = false
              // Keys pressed while a request was in flight are coalesced into
              // the next request instead of queuing one HTTP round-trip each.
              if (terminalPending.current.length > 0 && terminalReadyRef.current) scheduleTerminalFlush()
            })
        }

        // Timers and request callbacks must dispatch to the tab that is active
        // when they run, never to the tab captured by an older render.
        terminalFlushRef.current = flushTerminalInput

        function scheduleTerminalFlush() {
          if (terminalFlushTimer.current !== null) return
          terminalFlushTimer.current = setTimeout(() => {
            terminalFlushTimer.current = null
            terminalFlushRef.current?.()
          }, 8)
        }

        function writeTerminal(data) {
          if (terminalId === null) return
          terminalPending.current += data
          scheduleTerminalFlush()
        }

        function submitTerminalInput(data) {
          writeTerminal(data)
          flushTerminalInput()
        }

        function flashTerminalCopied() {
          setTerminalCopied(true)
          if (terminalCopiedTimer.current !== null) clearTimeout(terminalCopiedTimer.current)
          terminalCopiedTimer.current = setTimeout(() => {
            terminalCopiedTimer.current = null
            setTerminalCopied(false)
          }, 1200)
        }

        async function refreshProgressData() {
          if (activeTeam === null || activeSession === null) return
          if (composerIsBusy()) return
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          progressRefreshTickRef.current += 1
          const tick = progressRefreshTickRef.current
          // Reading every native Session transcript every 5 s is needlessly
          // expensive when most members are offline. Fetch running/selected
          // members each tick and refresh the idle cache every 30 s.
          const refreshAll = tick === 1 || tick % 6 === 0
          const targets = activeParticipants.filter((participant) => (participant.nativeSessionId !== null || isSecurityReviewer(participant))
            && (refreshAll
              || threadParticipantState(participant).running
              || participant.memberId === selectedMemberId
              || progressDataRef.current[participant.memberId] === undefined))
          if (targets.length === 0) return
          const entries = await Promise.all(targets.map(async (participant) => {
            try {
              const response = await actions.nativeTranscript(activeTeam.id, activeSession.id, participant.memberId, 12)
              return [participant.memberId, Array.isArray(response.items) ? response.items : []]
            } catch {
              return [participant.memberId, []]
            }
          }))
          // Unchanged transcripts must not re-render the page every 5 s.
          const sameItems = (left, right) => Array.isArray(left) && left.length === right.length && left.every((item, index) => item?.id === right[index]?.id && item?.text === right[index]?.text)
          setProgressData((current) => {
            const changed = entries.filter(([memberId, items]) => !sameItems(current[memberId], items))
            return changed.length === 0 ? current : Object.assign({}, current, Object.fromEntries(changed))
          })
        }



        async function openParticipantSession(participant) {
          if (participant === null || participant === undefined || !hasNativeSessionId(participant.nativeSessionId)) return
          try {
            const workspace = ctx.get('uiWorkspace')
            if (workspace !== null && workspace !== undefined && typeof workspace.openSession === 'function') {
              await ctx.get('sessions')?.refresh?.()
              lastUserInput.current = Date.now()
              captureTeamWindowPosition()
              await workspace.openSession(participant.nativeSessionId)
            } else {
              setNotice({ kind: 'error', text: t('common.offline') })
            }
          } catch (error) {
            setNotice({ kind: 'error', text: errorText(error) })
          }
        }

        function openProgressDetail(memberId, locateAt = null) {
          rightNav.openMember(memberId, 'progress', { locateAt })
        }

        function scrollToMemberLatestMessage(memberId) {
          if (activeSession === null) return
          setView('chat')
          setThreadListOpen(false)
          setThreadReturnToList(false)
          setThreadReturnToTab(false)
          setMemberConversationTarget({ memberId, sessionId: activeSession.id })
        }

        function openMessageProgress(item) {
          if (activeSession === null) return
          const message = item.message
          let memberId = item.author?.member?.id ?? null
          if (memberId === null && message?.role === 'user') {
            if (typeof message.memberId === 'string' && message.memberId !== '') memberId = message.memberId
            else memberId = arrayOf(message.delivery?.memberIds)[0] ?? null
          }
          if (memberId === null) return
          openProgressDetail(memberId, Number(message?.at))
          setView('chat')
          setFocusedMessageId(message.id)
          if (focusedMessageTimer.current !== null) clearTimeout(focusedMessageTimer.current)
          focusedMessageTimer.current = setTimeout(() => { setFocusedMessageId(null); focusedMessageTimer.current = null }, 2200)
        }




        function openTeamSettings() {
          rightNav.openTeam()
        }

        function switchView(next) {
          if (next === view) return
          if (docsOpen) docs.hide()
          setView(next)
          setSelectedTaskId(null)
          setTaskDraft(null)
          setRightMode('progress')
          if (next === 'threads') {
            setThreadListOpen(false)
            setThreadReturnToList(false)
            setThreadReturnToTab(false)
            setActiveThreadId(null)
            rememberThread(null)
          }
          // Task and session management both own the right panel, so a member
          // editor would otherwise stay open over an unrelated view.
          if (next !== 'chat') {
            setSelectedMemberId(null)
            setShowTeamSettings(false)
          }
        }

        /** Fill the task form for one stack entry from its saved draft or the snapshot. */
        function seedTaskDraft(entry) {
          if (activeTeam === null) return false
          if (entry.taskId === null) {
            const requested = TASK_STATUSES.includes(entry.status) ? entry.status : 'todo'
            // A new task starts in an open status: the backend appends experience
            // only on the transition into done, so creating it as done would skip it.
            const baseline = defaultNewTaskDraft(requested === 'done' ? 'review' : requested, activeSession?.id, activeWorkspace?.id)
            formDraftRuntimeRef.current.task = taskFormDraftKey(activeTeam.id, baseline)
            const saved = readFormDraft(taskFormDraftKey(activeTeam.id, baseline))
            setSelectedTaskId(null)
            taskDraftSyncedRef.current = null
            setTaskDraft(saved !== null && typeof saved === 'object' ? Object.assign({}, baseline, saved, { id: null }) : baseline)
            return true
          }
          const task = tasks.find((candidate) => candidate.id === entry.taskId) ?? null
          if (task === null) return false
          const nextDraft = taskDraftOf(task)
          formDraftRuntimeRef.current.task = taskFormDraftKey(activeTeam.id, nextDraft)
          const saved = readFormDraft(taskFormDraftKey(activeTeam.id, nextDraft))
          setSelectedTaskId(task.id)
          taskDraftSyncedRef.current = nextDraft
          setTaskDraft(saved !== null && typeof saved === 'object' ? Object.assign({}, nextDraft, saved, { id: task.id }) : nextDraft)
          return true
        }

        function openTask(taskId) {
          const entry = { kind: 'task', taskId }
          if (!seedTaskDraft(entry)) return
          rightNav.openTask(taskId)
        }

        function openCreateTask(status) {
          if (activeTeam === null) return
          const requested = TASK_STATUSES.includes(status) ? status : 'todo'
          if (!seedTaskDraft({ kind: 'task', taskId: null, status: requested })) return
          rightNav.openTask(null, { status: requested })
          if (requested === 'done') setNotice({ kind: 'info', text: t('tasks.createDoneHint') })
        }

        function closeTaskEditor() {
          rightNav.drop('task')
        }

        function isCreateDraft(draft) { return draft.id === null }

        /**
         * With `taskId`, the patch lands only if that task's editor is still open
         * (in `teamId`) when an async action resolves, and the synced baseline is
         * patched too so the change does not read as an unsaved edit that a
         * later save would revert.
         */
        function patchTaskDraft(patch, taskId, teamId) {
          if (taskId === undefined) {
            setTaskDraft((current) => (current === null ? current : { ...current, ...patch }))
            return
          }
          if (teamId !== undefined && activeTeamIdRef.current !== teamId) return
          setTaskDraft((current) => (current === null || current.id !== taskId ? current : { ...current, ...patch }))
          const synced = taskDraftSyncedRef.current
          if (synced !== null && synced.id === taskId) taskDraftSyncedRef.current = { ...synced, ...patch }
        }

        async function saveTask() {
          if (activeTeam === null || taskDraft === null) return
          const title = taskDraft.title.trim()
          if (title === '') {
            setNotice({ kind: 'error', text: t('tasks.titleRequired') })
            return
          }
          if (title.length > 200) {
            setNotice({ kind: 'error', text: t('tasks.titleTooLong') })
            return
          }
          // A lite snapshot clips long descriptions; never send the clipped
          // text back as the task description.
          if (!isCreateDraft(taskDraft) && (!selectedTaskLoaded || selectedTask?.id !== taskDraft.id)) {
            setNotice({ kind: 'info', text: t('tasks.descriptionLoading') })
            return
          }
          const isCreate = taskDraft.id === null
          if (isCreate && taskDraft.status === 'done') {
            setNotice({ kind: 'info', text: t('tasks.createDoneHint') })
            patchTaskDraft({ status: 'review' })
            taskDraftSyncedRef.current = null
            return
          }
          // References can disappear while the editor is open; save only known ids.
          const payload = {
            title,
            description: taskDraft.description,
            status: taskDraft.status,
            priority: taskDraft.priority,
            assigneeId: memberById.has(taskDraft.assigneeId) ? taskDraft.assigneeId : '',
            collaboratorIds: (Array.isArray(taskDraft.collaboratorIds) ? taskDraft.collaboratorIds : []).filter((id) => memberById.has(id)),
            sessionId: sessions.some((session) => session.id === taskDraft.sessionId) ? taskDraft.sessionId : '',
            workspaceId: workspaceById.has(taskDraft.workspaceId) ? taskDraft.workspaceId : '',
          }
          const submitted = taskDraft
          const response = await performRight('task', () => (isCreate
            ? actions.createTask(activeTeam.id, payload)
            : actions.updateTask(activeTeam.id, submitted.id, { ...payload, result: submitted.result })))
          if (response === null) return
          clearFormDraft(taskFormDraftKey(activeTeam.id, submitted))
          showToast(isCreate ? t('tasks.created') : t('tasks.saved'))
          restoreRightPanelAfterEdit('task')
        }

        function deleteSelectedTask() {
          if (activeTeam === null || taskDraft === null || taskDraft.id === null) return
          const task = tasks.find((entry) => entry.id === taskDraft.id) ?? null
          if (task === null) return
          deleteTaskQuick(task)
        }

        async function refreshMergeRequest(mr) {
          if (activeTeam === null || mr === null || mrCheckingRef.current.has(mr.id)) return
          const teamId = activeTeam.id
          mrCheckingRef.current.add(mr.id)
          setMrCheckingIds(new Set(mrCheckingRef.current))
          try {
            await actions.checkMergeRequest(teamId, mr.id)
            await refresh()
          } catch (error) {
            showToast(t('mrs.checkFailed', { error: errorText(error) }))
          } finally {
            mrCheckingRef.current.delete(mr.id)
            setMrCheckingIds(new Set(mrCheckingRef.current))
          }
        }

        async function markMergeRequestMerged(mr) {
          if (activeTeam === null || mr === null) return
          const result = await run(() => actions.updateMergeRequest(activeTeam.id, mr.id, { status: 'merged' }))
          if (result !== null) showToast(t('mrs.markedMerged'))
        }

        /** Board drops: `patch` is `{status}` (status columns) or `{assigneeId}` (member lanes). */
        async function moveTask(task, patch) {
          if (activeTeam === null || task === null || isPending(`task:${task.id}`)) return false
          if (patch.status !== undefined && task.status === patch.status) return false
          const teamId = activeTeam.id
          const result = await run(() => actions.updateTask(teamId, task.id, patch), { key: `task:${task.id}` })
          if (result !== null) {
            patchTaskDraft(patch, task.id, teamId)
            showToast(patch.status !== undefined
              ? t('tasks.movedTo', { status: t(`tasks.status.${patch.status}`) })
              : t('tasks.reassigned', { name: memberById.get(patch.assigneeId)?.name ?? t('tasks.unassigned') }))
          }
          return result !== null
        }

        /** Review → Done in bulk; hosts without `confirmTasks` get one update per task. */
        async function confirmTasksDone(list) {
          if (activeTeam === null || list.length === 0) return
          const teamId = activeTeam.id
          const taskIds = list.map((task) => task.id)
          const result = await run(async () => {
            try {
              return await post({ type: 'confirmTasks', teamId, taskIds })
            } catch (error) {
              if (!/unknown team action/i.test(errorText(error))) throw error
            }
            let response = null
            for (const taskId of taskIds) response = await actions.updateTask(teamId, taskId, { status: 'done' })
            return response
          }, { key: 'confirmTasks' })
          if (result === null) return
          for (const taskId of taskIds) patchTaskDraft({ status: 'done' }, taskId, teamId)
          showToast(tn('tasks.confirmedAll', taskIds.length))
        }

        async function toggleTaskCompletion(task) {
          if (activeTeam === null || isPending(`task:${task.id}`)) return
          const nextStatus = task.status === 'done' ? 'todo' : 'done'
          const teamId = activeTeam.id
          const result = await run(() => actions.updateTask(teamId, task.id, { status: nextStatus }), { key: `task:${task.id}` })
          if (result !== null) {
            // Keep an open editor's draft in sync; otherwise a later title save
            // would silently restore the status that existed before the check.
            patchTaskDraft({ status: nextStatus }, task.id, teamId)
            showToast(nextStatus === 'done' ? t('tasks.leftCompleted') : t('tasks.leftReopened'))
          }
        }

        function deleteTaskQuick(task) {
          if (activeTeam === null || task === null) return
          setDeleteConfirm({ teamId: activeTeam.id, task })
        }

        async function confirmDelete() {
          if (!deleteConfirm || deleteConfirm.teamId !== activeTeam?.id) return
          const { teamId, task, mr } = deleteConfirm
          setDeleteConfirm(null)
          if (mr) {
            const response = await run(() => actions.deleteMergeRequest(teamId, mr), { key: `mr:${mr.id}` })
            if (response !== null) showToast(t('mrs.deleted'))
            return
          }
          if (selectedTaskId === task.id || taskDraft?.id === task.id) {
            setSelectedTaskId(null)
            setTaskDraft(null)
            clearFormDraft(taskFormDraftKey(teamId, task))
          }
          const response = await run(() => actions.deleteTask(teamId, task.id), { key: `task:${task.id}` })
          if (response !== null) showToast(t('tasks.deleted', { n: taskDisplayNumber(task) }))
        }

        function openWorkspaceAdd() {
          if (activeTeam === null) return
          closeWorkspacePathSuggestions()
          formDraftRuntimeRef.current.workspace = `${activeTeam.id}:new`
          const baseline = { open: true, id: null, name: '', path: '', nativeId: '' }
          const saved = readFormDraft(`workspace:${activeTeam.id}:new`)
          setWorkspaceForm(saved !== null && typeof saved === 'object' ? Object.assign({}, baseline, saved, { open: true, id: null }) : baseline)
        }

        function openWorkspaceEdit(workspace) {
          if (activeTeam === null) return
          closeWorkspacePathSuggestions()
          formDraftRuntimeRef.current.workspace = `${activeTeam.id}:${workspace.id}`
          const baseline = { open: true, id: workspace.id, name: workspace.name ?? '', path: workspace.path ?? '', nativeId: '' }
          const saved = readFormDraft(`workspace:${activeTeam.id}:${workspace.id}`)
          setWorkspaceForm(saved !== null && typeof saved === 'object' ? Object.assign({}, baseline, saved, { open: true, id: workspace.id }) : baseline)
        }

        function patchWorkspaceForm(patch) {
          setWorkspaceForm((current) => ({ ...current, ...patch }))
        }

        function closeWorkspacePathSuggestions() {
          if (workspacePathTimerRef.current !== null) {
            clearTimeout(workspacePathTimerRef.current)
            workspacePathTimerRef.current = null
          }
          workspacePathSeqRef.current += 1
          setWorkspacePathEntries([])
          setWorkspacePathIndex(0)
          setWorkspacePathMatchPrefix('')
          setWorkspacePathOpen(false)
        }

        function workspacePathPrefixOf(value) {
          const text = String(value ?? '')
          if (text.endsWith('/')) return ''
          const slash = text.lastIndexOf('/')
          return slash === -1 ? text : text.slice(slash + 1)
        }

        async function loadWorkspacePathSuggestions(query) {
          if (activeTeam === null) return
          const seq = workspacePathSeqRef.current + 1
          workspacePathSeqRef.current = seq
          try {
            const response = await actions.listPaths(activeTeam.id, activeSession?.id ?? '', query)
            if (workspacePathSeqRef.current !== seq) return
            // When the typed path is already a directory, `/paths` returns its
            // children and the last segment is no longer a name prefix.
            const normalizedQuery = String(query ?? '').replace(/\/+$/, '')
            const responseBase = typeof response?.base === 'string' ? response.base.replace(/\/+$/, '') : ''
            const browsingDirectory = normalizedQuery !== '' && responseBase === normalizedQuery
            const prefix = browsingDirectory ? '' : workspacePathPrefixOf(query)
            const entries = arrayOf(response?.entries)
              .filter((entry) => entry?.directory === true && (prefix === '' || String(entry.name ?? '').startsWith(prefix)))
              .slice(0, 40)
            setWorkspacePathEntries(entries)
            setWorkspacePathMatchPrefix(prefix)
            setWorkspacePathIndex(0)
            setWorkspacePathOpen(entries.length > 0)
          } catch {
            if (workspacePathSeqRef.current !== seq) return
            setWorkspacePathEntries([])
            setWorkspacePathMatchPrefix('')
            setWorkspacePathOpen(false)
          }
        }

        function scheduleWorkspacePathSuggestions(value) {
          if (workspacePathTimerRef.current !== null) clearTimeout(workspacePathTimerRef.current)
          workspacePathTimerRef.current = setTimeout(() => {
            workspacePathTimerRef.current = null
            void loadWorkspacePathSuggestions(value)
          }, 140)
        }

        function chooseWorkspacePath(entry) {
          if (entry === null || entry === undefined) return
          const next = `${String(entry.path ?? '').replace(/\/+$/, '')}/`
          patchWorkspaceForm({ path: next })
          setWorkspacePathOpen(false)
          setWorkspacePathEntries([])
          setWorkspacePathIndex(0)
          setWorkspacePathMatchPrefix('')
          scheduleWorkspacePathSuggestions(next)
        }

        function closeWorkspaceForm() {
          closeWorkspacePathSuggestions()
          setWorkspaceForm({ open: false, id: null, name: '', path: '', nativeId: '' })
        }

        function applyNativeWorkspace(nativeId) {
          const found = nativeWorkspaces.find((entry) => entry.id === nativeId) ?? null
          if (found === null) return
          setWorkspaceForm((current) => ({ ...current, name: found.name ?? '', path: found.path ?? '', nativeId }))
        }

        async function saveWorkspaceForm() {
          if (activeTeam === null) return
          const path = workspaceForm.path.trim()
          if (path === '') {
            setNotice({ kind: 'error', text: t('workspaces.pathRequired') })
            return
          }
          // A name is convenient, not required: the path's last segment is a
          // better default than rejecting a path confirmation just because the
          // name field was left blank.
          const name = workspaceForm.name.trim() || path.replace(/\/+$/, '').split('/').filter(Boolean).pop() || t('workspaces.defaultName')
          if (name === '') {
            setNotice({ kind: 'error', text: t('workspaces.nameRequired') })
            return
          }
          const isCreate = workspaceForm.id === null
          if (!isCreate) {
            const existing = workspaces.find((workspace) => workspace.id === workspaceForm.id) ?? null
            if (existing !== null && existing.name === name && existing.path === path) {
              // Nothing changed: skip a request that would only rewrite state.
              closeWorkspaceForm()
              return
            }
          }
          const response = await performRight('workspace', () => (isCreate
            ? actions.addWorkspace(activeTeam.id, name, path)
            : actions.updateWorkspace(activeTeam.id, workspaceForm.id, { name, path })))
          if (response === null) return
          clearFormDraft(`workspace:${activeTeam.id}:${workspaceForm.id ?? 'new'}`)
          closeWorkspaceForm()
          setNotice({ kind: 'info', text: isCreate ? t('workspaces.added') : t('workspaces.updated') })
        }

        async function removeWorkspaceEntry(workspace) {
          if (activeTeam === null || workspace === null) return
          await performRight(`wsRemove:${workspace.id}`, () => actions.removeWorkspace(activeTeam.id, workspace.id))
        }

        async function makeWorkspaceActive(workspaceId) {
          if (activeTeam === null) return
          await performRight(`wsActive:${workspaceId}`, () => actions.setActiveWorkspace(activeTeam.id, workspaceId))
        }

        function openNewSessionForm() {
          if (activeTeam === null) return
          setView('sessions')
          setShowTeamSettings(false)
          setSelectedMemberId(null)
          setSelectedTaskId(null)
          setTaskDraft(null)
          setNewSessionParticipants((current) => (current.length > 0 ? current : members.filter((member) => !isSecurityReviewer(member)).map((member) => member.id)))
          setNewSessionWorkspaceId((current) => (workspaces.some((workspace) => workspace.id === current) ? current : (activeWorkspace?.id ?? '')))
          setNewSessionWorkspaceIds((current) => current.filter((id) => workspaces.some((workspace) => workspace.id === id)))
          setNewSessionOpen((open) => !open)
        }

        /** Make one team session active without leaving the session view. */
        function selectTeamSession(sessionId) {
          setShowTeamSettings(false)
          setSelectedMemberId(null)
          setSelectedTaskId(null)
          setTaskDraft(null)
          switchActiveSession(sessionId)
        }

        /** Make one team session active and open its conversation feed. */
        function openSessionChat(sessionId) {
          setShowTeamSettings(false)
          setSelectedMemberId(null)
          setSelectedTaskId(null)
          setTaskDraft(null)
          setRightMode('progress')
          setView('chat')
          switchActiveSession(sessionId)
        }

        /** Stop every running member in this thread, or only the given ones. */
        async function stopMembers(memberIds = null) {
          if (activeTeam === null || activeSession === null) return
          const targets = memberIds ?? runningParticipants.map((participant) => participant.memberId)
          if (targets.length === 0) return
          await run(() => actions.cancelMembers(activeTeam.id, activeSession.id, targets, activeThreadId), { key: 'stop' })
        }

        async function probeAllMembers() {
          if (activeTeam === null) return
          const response = await run(() => actions.probeMembers(activeTeam.id, activeSession?.id ?? null), { key: 'probe' })
          if (response === null) return
          if (response.started === false) {
            setNotice({ kind: 'info', text: t('members.probeRunning') })
            return
          }
          // Newer Hosts probe in the background and publish the counts in
          // supervisor.lastProbe; the effect below reports them when it finishes.
          if (response.background === true) {
            probeReportAfterRef.current = Date.now() - 1000
            setNotice({ kind: 'info', text: t('members.probeStarted') })
            return
          }
          setNotice(probeResultNotice(response))
        }
        // Catalog health reports `checked`; Hosts from before it reported `sent`.
        function probeResultNotice(result) {
          const checked = Number(result.checked ?? result.sent) || 0
          const skipped = Number(result.skipped) || 0
          return { kind: checked > 0 ? 'info' : 'error', text: t('members.probeResult', { checked, skipped }) }
        }
        const probeReportAfterRef = React.useRef(null)
        const lastProbe = activeTeam?.supervisor?.lastProbe ?? null
        React.useEffect(() => {
          const after = probeReportAfterRef.current
          if (after === null || lastProbe === null || !Number.isFinite(lastProbe.finishedAt) || lastProbe.finishedAt < after) return
          probeReportAfterRef.current = null
          setNotice(probeResultNotice(lastProbe))
        }, [lastProbe?.finishedAt])

        async function resumeMembers() {
          if (activeTeam === null || activeSession === null || stoppedParticipants.length === 0) return
          await run(() => actions.resumeMembers(activeTeam.id, activeSession.id, stoppedParticipants.map((participant) => participant.memberId), activeThreadId), { key: 'send' })
        }

        /**
         * Recipient shown by the button below the editor. An explicit @mention
         * wins and keeps the button in sync with the draft; with no mention the
         * team leader is the default, unless the user picked a recipient in
         * the button menu.
         */
        function recentRecipientId() {
          if (activeSession === null) return null
          const directIds = new Set(directParticipants.map((participant) => participant.memberId))
          const mentioned = mentionedTeamMembers(directory.mentions(draftValueRef.current))
            .map((member) => member.id)
            .filter((memberId) => directIds.has(memberId))
          if (mentioned.length > 0) return mentioned[0]
          if (recipientChoice !== null && recipientChoice.key === draftKey && directIds.has(recipientChoice.memberId)) return recipientChoice.memberId
          const leaderId = activeTeam?.leaderId ?? null
          if (leaderId !== null && directIds.has(leaderId)) return leaderId
          if (activeSession.coordinatorId !== null && directIds.has(activeSession.coordinatorId)) return activeSession.coordinatorId
          return directParticipants[0]?.memberId ?? null
        }

        function restoreRetryDraft() {
          if (retryDraft === null || retryDraft.key !== draftKeyRef.current) return
          const current = draftValueRef.current
          updateDraft(current.trim() === '' ? retryDraft.text : `${current}\n\n${retryDraft.text}`, true)
          try { localStorage.removeItem(`dsh-team-retry:${retryDraft.key}`) } catch { /* storage may be unavailable */ }
          setRetryDraft(null)
          setNotice(null)
        }

        async function send() {
          if (sendInFlightRef.current) return
          sendInFlightRef.current = true
          try {
            await sendMessage()
          } finally {
            sendInFlightRef.current = false
          }
        }

        async function sendMessage() {
          if (activeTeam === null || activeSession === null) return
          const rawText = draftValueRef.current.trim()
          if (rawText.length === 0) return
          const submittedKey = draftKeyRef.current
          const submittedValue = draftValueRef.current
          // The send is async. Only clear the conversation that was actually
          // submitted, and only when its visible draft has not changed or moved.
          const completeSubmittedDraft = () => {
            if (submittedKey === null) return
            setRetryDraft((current) => current?.key === submittedKey ? null : current)
            try { localStorage.removeItem(`dsh-team-retry:${submittedKey}`) } catch { /* storage may be unavailable */ }
            const latest = draftByKeyRef.current.get(submittedKey) ?? submittedValue
            try {
              if (latest === submittedValue) localStorage.removeItem(submittedKey)
              else localStorage.setItem(submittedKey, latest)
            } catch { /* storage may be unavailable */ }
            if (draftKeyRef.current !== submittedKey) return
            if (latest !== submittedValue) {
              persistDraft(draftValueRef.current)
              return
            }
            setDraft('')
          }
          const preserveRetryDraft = (retryText) => {
            if (submittedKey === null) return
            const latest = draftByKeyRef.current.get(submittedKey) ?? submittedValue
            if (latest !== submittedValue) {
              setRetryDraft({ key: submittedKey, text: retryText })
              try { localStorage.setItem(`dsh-team-retry:${submittedKey}`, retryText) } catch { /* storage may be unavailable */ }
              return
            }
            const kept = retryText
            draftByKeyRef.current.set(submittedKey, kept)
            try {
              if (kept === '') localStorage.removeItem(submittedKey)
              else localStorage.setItem(submittedKey, kept)
            } catch { /* storage may be unavailable */ }
            if (draftKeyRef.current !== submittedKey) return
            if (draftValueRef.current !== submittedValue && draftValueRef.current !== '') return
            updateDraft(kept, true)
          }
          const restoreSubmittedDraft = () => {
            if (submittedKey === null) return
            if (draftKeyRef.current !== submittedKey) {
              // The user moved to another conversation while the send was in
              // flight; put the text back under the conversation it came from.
              const parked = draftByKeyRef.current.get(submittedKey) ?? ''
              const restored = parked.trim() === '' ? submittedValue : `${parked}\n\n${submittedValue}`
              draftByKeyRef.current.set(submittedKey, restored)
              try { localStorage.setItem(submittedKey, restored) } catch { /* storage may be unavailable */ }
              return
            }
            if (draftValueRef.current !== '') {
              setRetryDraft({ key: submittedKey, text: submittedValue })
              try { localStorage.setItem(`dsh-team-retry:${submittedKey}`, submittedValue) } catch { /* storage may be unavailable */ }
              return
            }
            setDraft(submittedValue)
            draftValueRef.current = submittedValue
            if (textareaRef.current !== null) textareaRef.current.value = submittedValue
            draftByKeyRef.current.set(submittedKey, submittedValue)
            try { localStorage.setItem(submittedKey, submittedValue) } catch { /* storage may be unavailable */ }
          }
          const clearComposerForSend = () => {
            // Auto-joining a member is async. If the user typed the next draft
            // meanwhile, this send must not clear that newer input.
            if (draftKeyRef.current !== submittedKey || draftValueRef.current !== submittedValue) return false
            // Cancel any pending debounce and synchronously persist the exact
            // submitted text to localStorage BEFORE clearing the composer, so a
            // page refresh before the Host confirms receipt never loses input.
            if (mobileDraftTimerRef.current !== null) {
              clearTimeout(mobileDraftTimerRef.current)
              mobileDraftTimerRef.current = null
            }
            if (submittedKey !== null) {
              draftByKeyRef.current.set(submittedKey, submittedValue)
              try { localStorage.setItem(submittedKey, submittedValue) } catch { /* storage may be unavailable */ }
            }
            // The click must feel immediate; the request result only decides
            // whether to restore or replace this optimistic empty state.
            setDraft('')
            draftValueRef.current = ''
            if (textareaRef.current !== null) textareaRef.current.value = ''
            if (sendButtonRef.current !== null) {
              sendButtonRef.current.disabled = true
              sendButtonRef.current.textContent = t('chat.send')
            }
            setComposerManualHeight(null)
            setHistoryIndex(null)
            historyDraftRef.current = ''
            setMentionClosed(false)
            setMentionIndex(0)
            return true
          }
          const taskDirective = splitTaskDirective(rawText)
          if (taskDirective.task) {
            const content = taskDirective.text
            if (content.length === 0) {
              setNotice({ kind: 'error', text: t('chat.taskCommandEmpty') })
              return
            }
            const lines = content.split('\n')
            const title = lines[0].trim()
            const description = lines.slice(1).join('\n').trim()
            const created = await run(() => actions.createTask(activeTeam.id, { title, description, status: 'todo' }), { key: 'task' })
            if (created === null) return
            clearComposerForSend()
            setNotice({ kind: 'info', text: t('chat.taskCreated') })
            return
          }
          const directive = splitNewSessionDirective(rawText)
          if (directive.text.length === 0) {
            setNotice({ kind: 'error', text: t('chat.newNeedsTask') })
            return
          }
          const mentions = directory.mentions(directive.text)
          if (mentions.some((entry) => !entry.all && !entry.member)) {
            setNotice({ kind: 'error', text: t('chat.ambiguousMember') })
            return
          }
          const allMentioned = mentions.some((entry) => entry.all)
          const mentioned = allMentioned ? directParticipants : mentionedTeamMembers(mentions)
          if (!allMentioned) {
            const reviewer = mentioned.find((member) => isSecurityReviewer(member))
            if (reviewer !== undefined) {
              setNotice({ kind: 'error', text: t('chat.reviewerNoChat', { name: reviewer.name }) })
              return
            }
          }
          const missing = allMentioned
            ? []
            : mentioned.filter((member) => !activeParticipants.some((participant) => participant.memberId === member.id))
          if (missing.length > 0) {
            for (const member of missing) {
              const added = await run(() => actions.addSessionParticipant(activeTeam.id, activeSession.id, member.id), { key: 'send' })
              if (added === null) return
            }
            setNotice({ kind: 'info', text: t('chat.autoAdded', { names: missing.map((member) => `@${member.name}`).join('、') }) })
          }
          const defaultTargetId = recentRecipientId()
          const targets = mentioned.length > 0
            ? mentioned
            : [directParticipants.find((participant) => participant.memberId === defaultTargetId) ?? directParticipants[0]].filter(Boolean)
          if (targets.length === 0) return
          const addPendingBubble = (targetIds, text, tid) => {
            const id = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
            const message = {
              id,
              role: 'user',
              memberId: targetIds.length === 1 ? targetIds[0] : null,
              name: 'user',
              text,
              at: Date.now(),
              ...(tid === null ? {} : { threadId: tid }),
              delivery: { memberIds: [], failedIds: [], steeredIds: [], pendingIds: targetIds, at: Date.now() },
            }
            setPendingSends((current) => [...current, { id, teamId: activeTeam.id, sessionId: activeSession.id, threadId: tid, message }])
            return id
          }
          const dropPendingBubble = (id) => {
            setPendingSends((current) => current.filter((item) => item.id !== id))
          }
          clearComposerForSend()
          const threadId = activeThreadId
          const segments = mentioned.length > 1 ? parseMentionSegments(rawText, directory.mentions(rawText)) : null
          if (segments !== null) {
            const segmentDirectives = segments.map((segment) => Object.assign({}, segment, splitNewSessionDirective(segment.text)))
            const allFresh = directive.fresh && !segmentDirectives.some((segment) => segment.fresh)
            let sent = 0
            let lastSentMemberId = null
            const failedSegments = []
            for (const segment of segmentDirectives) {
              if (segment.text.trim() === '') continue
              const pendingId = addPendingBubble([segment.memberId], segment.text, threadId)
              let result = null
              try {
                result = await run(() => actions.send(activeTeam.id, activeSession.id, [segment.memberId], segment.text, threadId, segment.fresh || allFresh), { key: 'send' })
              } finally {
                dropPendingBubble(pendingId)
              }
              if (result !== null) {
                sent += 1
                lastSentMemberId = segment.memberId
              } else {
                failedSegments.push(segment)
              }
            }
            if (lastSentMemberId !== null) rememberLastTarget(lastSentMemberId)
            if (sent === 0) {
              restoreSubmittedDraft()
              return
            }
            if (failedSegments.length > 0) {
              preserveRetryDraft(failedSegments.map((segment) => `${segment.text}${(segment.fresh || allFresh) ? ' /new' : ''}`).join('\n\n'))
              setNotice({ kind: 'error', text: t('chat.partialSend', { names: failedSegments.map((segment) => `@${segment.name ?? segment.memberId}`).join('、') }) })
            } else {
              completeSubmittedDraft()
            }
            setHistoryIndex(null)
            historyDraftRef.current = ''
            setMentionClosed(false)
            setMentionIndex(0)
            if (threadId !== null) {
              try {
                const loaded = await actions.threadMessages(activeTeam.id, activeSession.id, threadId)
                setThreadMessages({ threadId, messages: arrayOf(loaded?.messages), loading: false, error: null })
              } catch { /* the poll retries */ }
            }
            return
          }
          const targetIds = targets.map((participant) => participant.memberId)
          const pendingId = addPendingBubble(targetIds, directive.text, threadId)
          let result = null
          try {
            result = await run(() => actions.send(activeTeam.id, activeSession.id, targetIds, directive.text, threadId, directive.fresh), { key: 'send' })
          } finally {
            dropPendingBubble(pendingId)
          }
          if (result === null) {
            restoreSubmittedDraft()
            return
          }
          if (result !== null) {
            const failures = Array.isArray(result.errors) ? result.errors : []
            if (failures.length === 0 && targets.length === 1 && targets[0].memberId !== undefined) rememberLastTarget(targets[0].memberId)
            setComposerManualHeight(null)
            if (failures.length > 0) {
              const retryBody = directive.text.replace(/^\s*(?:@[^\s，,]+[\s，,]*)+/u, '')
              const retry = `${failures.map((failure) => `@${failure.member}`).join(' ')}${directive.fresh ? ' /new' : ''} ${retryBody}`.trim()
              preserveRetryDraft(retry)
              setNotice({ kind: 'error', text: t('chat.partialSend', { names: failures.map((failure) => `@${failure.member}`).join('、') }) })
            } else {
              completeSubmittedDraft()
            }
            setHistoryIndex(null)
            historyDraftRef.current = ''
            setMentionClosed(false)
            setMentionIndex(0)
            if (threadId !== null && typeof result.threadId === 'string' && result.threadId !== '') {
              try {
                const loaded = await actions.threadMessages(activeTeam.id, activeSession.id, result.threadId)
                setThreadMessages({ threadId: result.threadId, messages: arrayOf(loaded?.messages), loading: false, error: null })
              } catch { /* the poll retries */ }
            }
          }
        }

        const AUTOMATION_PREFIX = /^\[([^\s\]\n]+)\s+(?:后台脚本自动报告|自动报告|automated report)[^\]\n]*\]\s*/iu
        function memberRecipients(message, senderId) {
          const delivery = message.delivery
          if (!delivery && message.role === 'member') return null
          // A member post stores its author in memberId. A delegated request stores its target there.
          const ids = messageRecipientIds(message)
          for (const id of arrayOf(delivery?.pendingIds)) ids.add(id)
          ids.delete(message.role === 'member' ? message.memberId : senderId)
          const names = []
          for (const id of ids) {
            const name = memberById.get(id)?.name
            if (!name) continue
            const status = arrayOf(delivery?.failedIds).includes(id) ? t('chat.deliveryFailed')
              : arrayOf(delivery?.pendingIds).includes(id) ? t('chat.deliveryPending') : null
            names.push(status ? `${name} (${status})` : name)
          }
          return names.length ? names.join(' @') : null
        }

        function authorOf(message) {
          if (message.role === 'system') return { system: true, key: 'system', name: message.name || '' }
          const rawText = String(message.text ?? '')
          const automation = AUTOMATION_PREFIX.exec(rawText)
          if (message.role === 'user' && automation !== null) {
            const sender = members.find((entry) => entry.name === automation[1]) ?? null
            if (sender !== null) {
              const roleLabel = sender.leader
                ? t('members.leader')
                : (sender.id === activeSession?.coordinatorId ? t('members.coordinator') : '')
              const autoRecipient = memberRecipients(message, sender.id)
              return {
                key: `member:${sender.id}`,
                user: false,
                system: false,
                delegated: false,
                recipient: autoRecipient,
                toUser: autoRecipient === null,
                text: rawText.replace(AUTOMATION_PREFIX, ''),
                name: sender.name,
                member: sender,
                roleLabel,
              }
            }
            const unknownAutoRecipient = memberRecipients(message, null)
            return {
              key: `automation:${message.id}`,
              automation: true,
              user: false,
              system: false,
              recipient: unknownAutoRecipient,
              toUser: unknownAutoRecipient === null,
              name: t('chat.automationReport'),
              text: rawText.replace(AUTOMATION_PREFIX, ''),
              member: null,
            }
          }
          const human = message.role === 'user' && (message.name === undefined || message.name === null || message.name === '' || message.name === 'user')
          if (human) {
            const target = memberRecipients(message, null) ?? (typeof message.memberId === 'string' ? (memberById.get(message.memberId)?.name ?? null) : null)
            return { key: 'user', user: true, system: false, name: t('chat.me'), target, toAll: target === null }
          }
          const delegated = message.role === 'user'
          const member = members.find((entry) => entry.name === message.name) ?? (delegated ? null : memberById.get(message.memberId) ?? null)
          const match = delegated ? /^\[to ([^\]]+)\]\s*([\s\S]*)$/.exec(message.text) : null
          const roleLabel = member?.leader
            ? t('members.leader')
            : (member !== null && member.id === activeSession?.coordinatorId ? t('members.coordinator') : '')
          const recipient = match?.[1] ?? memberRecipients(message, member?.id)
          return {
            key: `member:${member?.id ?? message.name ?? 'unknown'}`,
            user: false,
            system: false,
            delegated,
            recipient,
            toUser: recipient === null,
            text: match === null ? message.text : match[2],
            name: member?.name ?? message.name ?? '?',
            member,
            roleLabel,
          }
        }

        // A member message belongs to a member-to-member exchange when it is a
        // delegated request or was delivered to another member. The personal
        // filter hides only these messages, leaving the user's conversation with
        // members and the leader visible.
        function isMemberToMember(message, author = authorOf(message)) {
          if (author.system === true || author.user === true) return false
          if (author.delegated === true || author.recipient) return true
          const delivery = message.delivery
          if (delivery === null || typeof delivery !== 'object') return false
          const senderId = message.role === 'member' ? message.memberId : author.member?.id
          return ['memberIds', 'deliveredIds', 'failedIds', 'steeredIds', 'pendingIds'].some((key) => (
            arrayOf(delivery[key]).some((id) => typeof id === 'string' && id !== senderId)
          ))
        }

        function buildFeedItems(messages, notedIds) {
          const items = []
          let previous = null
          let previousDate = ''
          for (const message of messages) {
            if (message.role === 'progress') continue
            const author = authorOf(message)
            const label = dayLabel(message.at, t)
            if (label !== '' && label !== previousDate) {
              items.push({ kind: 'date', key: `date-${label}-${items.length}`, label })
              previous = null
              previousDate = label
            }
            if (author.system) {
              items.push({ kind: 'system', key: `system-${message.id}`, message })
              previous = null
              continue
            }
            if (author.automation) {
              items.push({ kind: 'automation', key: `automation-${message.id}`, message, author })
              previous = null
              continue
            }
            // Each addressed message needs its own recipient and read state, even within one minute.
            const start = !!author.recipient || previous === null || previous.key !== author.key || Math.floor(message.at / 60000) !== Math.floor(previous.at / 60000)
            items.push({ kind: 'message', key: `message-${message.id}`, message, author, text: author.text ?? message.text, start, noted: notedIds?.has(message.id) === true })
            previous = author.recipient ? null : { key: author.key, at: message.at }
          }
          return items
        }

        const isCodexMember = (entry) => String(entry?.provider ?? '').trim().toLowerCase() === 'codex' || entry?.backend === 'codex'
        const codexProvider = { id: 'codex', name: t('members.codexProvider'), models: [] }
        const providerOptions = Array.isArray(catalog) ? [...catalog.filter((entry) => entry.id !== 'codex'), codexProvider] : [codexProvider]
        const providerFor = (providerId) => providerOptions?.find((entry) => entry.id === providerId) ?? null
        const firstModelFor = (providerId) => providerFor(providerId)?.models?.[0]?.id ?? ''
        const effortFor = (member) => {
          if (typeof member.reasoningEffort === 'string' && member.reasoningEffort !== '') return member.reasoningEffort
          const provider = providerFor(member.provider)
          const model = provider?.models?.find((entry) => entry.id === member.model)
          return model?.defaultEffort ?? ''
        }
        const modelsFor = (providerId, current) => {
          const provider = providerFor(providerId)
          const models = provider?.models ?? []
          if (current !== undefined && current !== '' && !models.some((model) => model.id === current)) {
            return [{ id: current, name: current }, ...models]
          }
          return models
        }
        const providerField = (value, onChange, className) => {
          if (providerOptions === null || providerOptions.length === 0) {
            return h('input', { style: styles.input, value, placeholder: t('members.provider'), className, onChange: (event) => onChange(event.target.value) })
          }
          const options = providerOptions.some((entry) => entry.id === value) ? providerOptions : [{ id: value, name: value }, ...providerOptions]
          return h(
            'select',
            { style: styles.input, value, className, onChange: (event) => onChange(event.target.value) },
            h('option', { value: '' }, t('members.default')),
            ...options.filter((entry) => entry.id !== '').map((entry) => h('option', { key: entry.id, value: entry.id }, entry.name === entry.id ? entry.id : `${entry.name} (${entry.id})`)),
          )
        }
        const modelField = (providerId, value, onChange, className) => {
          if (providerId === 'codex') {
            return h('div', { style: styles.fieldHint, className: 'mc-team-codex-model' }, t('members.codexHint'))
          }
          if (providerOptions === null || providerOptions.length === 0) {
            return h('input', { style: styles.input, value, placeholder: t('members.model'), className, onChange: (event) => onChange(event.target.value) })
          }
          const models = modelsFor(providerId, value)
          return h(
            'select',
            { style: styles.input, value, className, onChange: (event) => onChange(event.target.value) },
            h('option', { value: '' }, t('members.default')),
            ...models.map((model) => h('option', { key: model.id, value: model.id }, model.name === model.id ? model.id : `${model.name} (${model.id})`)),
          )
        }

        const effortField = (providerId, modelId, value, onChange, className) => {
          if (providerId === 'codex') return null
          if (providerOptions === null || providerOptions.length === 0) {
            return h('input', { style: styles.input, value, placeholder: t('members.effortDefault'), className, onChange: (event) => onChange(event.target.value) })
          }
          const provider = providerFor(providerId)
          const model = provider?.models?.find((entry) => entry.id === modelId)
          const efforts = Array.isArray(model?.efforts) ? model.efforts : []
          if (efforts.length === 0) {
            return h('select', { style: styles.input, value: '', className, disabled: true }, h('option', { value: '' }, t('members.effortDefault')))
          }
          const options = efforts.includes(value) || value === '' ? efforts : [value, ...efforts]
          return h(
            'select',
            { style: styles.input, value, className, onChange: (event) => onChange(event.target.value) },
            h('option', { value: '' }, `${t('members.effortDefault')}${model?.defaultEffort ? ` (${model.defaultEffort})` : ''}`),
            ...options.filter((effort) => effort !== '').map((effort) => h('option', { key: effort, value: effort }, effort)),
          )
        }

        const runningCount = activeParticipants.filter((participant) => participant.status === 'running').length
        // `@/` switches the completion popup from team members to filesystem
        // paths. The path text stays in the message unchanged for the member.
        // `@/` completes the typed path; `@//` defaults to the current workspace
        // root, and `@//sub` lists a subdirectory inside it.
        const pathMatch = /@(\/{1,2}[^\s@]*)$/u.exec(draft)
        const rawPathQuery = pathMatch === null ? null : pathMatch[1]
        const pathQuery = rawPathQuery === null
          ? null
          : rawPathQuery.startsWith('//')
            ? `${(sessionWorkspacePathOf(activeSession) ?? activeWorkspacePath).replace(/\/+$/u, '')}/${rawPathQuery.slice(2).replace(/^\//u, '')}`.replace(/\/$/u, '')
            : rawPathQuery
        const mentionMatch = pathQuery === null ? /@([^\s@]*)$/.exec(draft) : null
        const mentionQuery = mentionMatch === null ? null : mentionMatch[1].toLowerCase()
        const allMention = { memberId: '__all__', name: 'all', model: t('chat.allMembers') }
        const mentionCandidates = pathQuery !== null || mentionQuery === null || mentionClosed
          ? []
          : [
              ...(mentionQuery === '' || 'all'.startsWith(mentionQuery) ? [allMention] : []),
              ...members
                .filter((member) => !isSecurityReviewer(member) && member.name.toLowerCase() !== 'all' && member.name.toLowerCase().startsWith(mentionQuery))
                .map((member) => {
                  const joined = activeParticipants.some((participant) => participant.memberId === member.id)
                  return { ...member, memberId: member.id, model: member.model ?? '', notParticipant: !joined }
                }),
            ].slice(0, 9)
        const pathMode = pathQuery !== null && !mentionClosed
        const composerCandidates = pathMode ? pathCandidates : mentionCandidates
        React.useEffect(() => {
          if (pathQuery === null) {
            setPathCandidates([])
            return undefined
          }
          // Drop the old query's entries before the new request starts; Tab must
          // never insert a path from the previous prefix.
          setPathCandidates([])
          const seq = pathSeq.current + 1
          pathSeq.current = seq
          const timer = setTimeout(() => {
            if (activeTeam === null || activeSession === null) return
            actions.listPaths(activeTeam.id, activeSession.id, pathQuery)
              .then((result) => { if (pathSeq.current === seq) setPathCandidates(Array.isArray(result.entries) ? result.entries : []) })
              .catch(() => { if (pathSeq.current === seq) setPathCandidates([]) })
          }, 140)
          return () => {
            clearTimeout(timer)
            pathSeq.current += 1
          }
        }, [pathQuery, activeTeam?.id, activeSession?.id])
        const canSend = draft.trim().length > 0 && directParticipants.length > 0
        // An empty draft with stopped/failed members makes the primary button a
        // Resume action. Typing turns it back into the ordinary Send button.
        const canResume = draft.trim().length === 0 && stoppedParticipants.length > 0 && !isPending('send')
        const viewTabs = [
          { id: 'chat', label: t('view.chat') },
          { id: 'threads', label: t('chat.threadList'), count: arrayOf(activeSession?.threads).length },
          { id: 'tasks', label: t('view.tasks'), count: taskCounts.total },
          { id: 'notepad', label: t('view.notepad'), count: notes.length },
          { id: 'sessions', label: t('view.sessions'), count: liveSessions.length },
        ]
        const rightView = rightTop.kind === 'overview' ? 'progress' : rightTop.kind




        function readTerminalWidth() {
          try {
            const stored = Number(window.localStorage?.getItem('dsh-team:terminal-width'))
            if (Number.isFinite(stored) && stored > 0) return stored
          } catch { /* storage may be unavailable */ }
          return 620
        }

        function clampTerminalWidth(value) {
          const viewport = typeof window === 'undefined' ? 1520 : window.innerWidth
          const max = Math.max(360, Math.min(1200, Math.floor(viewport * 0.96)))
          return Math.max(360, Math.min(max, Math.round(value)))
        }

        function beginTerminalResize(event) {
          if (event.button !== undefined && event.button !== 0) return
          event.preventDefault()
          event.stopPropagation()
          const startX = event.clientX
          const startWidth = terminalWidthRef.current
          const onMove = (moveEvent) => {
            const next = clampTerminalWidth(startWidth + (startX - moveEvent.clientX))
            terminalWidthRef.current = next
            setTerminalWidth(next)
          }
          const finish = () => {
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', finish)
            window.removeEventListener('pointercancel', finish)
            document.body.style.cursor = ''
            document.body.style.userSelect = ''
            try { window.localStorage?.setItem('dsh-team:terminal-width', String(terminalWidthRef.current)) } catch { /* storage may be unavailable */ }
          }
          document.body.style.cursor = 'col-resize'
          document.body.style.userSelect = 'none'
          window.addEventListener('pointermove', onMove)
          window.addEventListener('pointerup', finish)
          window.addEventListener('pointercancel', finish)
        }

        function renderTerminalDrawer() {
          return h(
            'div',
            {
              style: Object.assign({}, styles.terminalDrawer, { width: terminalWidth }),
              className: 'mc-team-terminal-drawer',
              role: 'dialog',
              'aria-modal': 'false',
            },
            h('div', {
              className: 'mc-team-terminal-resize',
              title: t('terminal.resize'),
              'aria-label': t('terminal.resize'),
              role: 'separator',
              'aria-orientation': 'vertical',
              style: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 7, cursor: 'col-resize', zIndex: 5, background: 'transparent', touchAction: 'none' },
              onPointerDown: (event) => beginTerminalResize(event),
              onDoubleClick: () => {
                const next = clampTerminalWidth(620)
                terminalWidthRef.current = next
                setTerminalWidth(next)
                try { window.localStorage?.setItem('dsh-team:terminal-width', String(next)) } catch { /* storage may be unavailable */ }
              },
            }),
            h(
              'div',
              { style: styles.terminalHeader },
              h('span', { style: { fontWeight: 700, fontSize: 12.5 } }, `⌘T ${t('terminal.title')}`),
              h('span', { style: { color: '#8c93a0', fontSize: 10.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, t('terminal.workspace', { name: activeSession?.workspacePath ? pathLabelOf(activeSession.workspacePath) : (activeWorkspace?.name ?? '—') })),
              h('span', { style: { flex: 1 } }),
              terminalCopied ? h('span', { style: { color: T.green, fontSize: 10.5 } }, t('terminal.copied')) : null,
              terminalId !== null && !terminalReady ? h('span', { style: { color: '#8c93a0', fontSize: 10.5 } }, t('terminal.starting')) : null,
              terminalChrome.hasScrollback
                ? h(
                    'span',
                    { style: { display: 'inline-flex', gap: 3, alignItems: 'center' } },
                    h('button', { type: 'button', className: 'mc-team-terminal-scroll-up', title: t('terminal.scrollUp'), style: styles.terminalScrollButton, onClick: () => scrollTerminal(-Math.max(3, (Number(terminalChrome.rows) || 24) - 2)) }, '↑'),
                    h('button', { type: 'button', className: 'mc-team-terminal-scroll-down', title: t('terminal.scrollDown'), style: styles.terminalScrollButton, onClick: () => scrollTerminal(Math.max(3, (Number(terminalChrome.rows) || 24) - 2)) }, '↓'),
                    terminalChrome.scrolled
                      ? h('button', { type: 'button', className: 'mc-team-terminal-scroll-bottom', title: t('terminal.scrollBottom'), style: styles.terminalScrollButton, onClick: () => scrollTerminal(1_000_000) }, '⇣')
                      : null,
                  )
                : null,
              h('button', { type: 'button', style: Object.assign({}, { background: 'transparent', border: '1px solid rgba(255,255,255,0.24)', color: '#e6e6e6', borderRadius: 5, padding: '2px 8px', fontSize: 10.5, cursor: 'pointer' }, terminalPinned ? { borderColor: '#4176e6', color: '#9cc3ff' } : undefined), className: 'mc-team-terminal-pin', onClick: () => setTerminalPinned((value) => !value) }, terminalPinned ? t('terminal.unpin') : t('terminal.pin')),
              h('button', { type: 'button', style: { background: 'transparent', border: '1px solid rgba(255,255,255,0.24)', color: '#e6e6e6', borderRadius: 5, padding: '2px 8px', fontSize: 10.5, cursor: 'pointer' }, className: 'mc-team-terminal-collapse', onClick: () => void collapseTerminal() }, t('terminal.collapse')),
              h('button', { type: 'button', style: { background: 'transparent', border: '1px solid rgba(255,255,255,0.24)', color: '#e6e6e6', borderRadius: 5, padding: '2px 8px', fontSize: 10.5, cursor: 'pointer' }, className: 'mc-team-terminal-close', onClick: () => void closeTerminalTab() }, t('terminal.closeTab')),
            ),
            h(
              'div',
              { style: styles.terminalTabs, className: 'mc-team-terminal-tabs' },
              terminalTabs.map((tab) => h('button', {
                key: tab.id,
                type: 'button',
                className: `mc-team-terminal-tab${tab.id === terminalId ? ' is-active' : ''}`,
                style: Object.assign({}, styles.terminalTab, tab.id === terminalId ? styles.terminalTabOn : undefined),
                onClick: () => void switchTerminalTab(tab.id),
              }, tab.title ?? tab.id)),
              h('button', { type: 'button', className: 'mc-team-terminal-new-tab', style: styles.terminalTab, title: t('terminal.new'), onClick: () => void createTerminalTab() }, '+'),
            ),
            h(TerminalScreen, {
              key: terminalId,
              view: terminalView,
              screenRef: terminalRef,
              inputRef: terminalInputRef,
              label: t('terminal.title'),
              className: 'mc-team-terminal-output mc-team-terminal-screen',
              write: writeTerminal,
              submit: submitTerminalInput,
              scroll: scrollTerminal,
              onCopied: flashTerminalCopied,
              collapse: collapseTerminal,
              notice: terminalNotice,
              empty: terminalId === null ? t('terminal.empty') : t('terminal.running'),
            }),
          )
        }



        // ---- center view: conversation (existing IM feed) ----
        function turnText(value) {
          return String(value ?? '').replace(/\s+/g, ' ').trim()
        }

        function buildTurnMarkers(items) {
          const markers = []
          for (let index = 0; index < items.length; index += 1) {
            const item = items[index]
            if (item.kind !== 'message' || item.author?.user !== true || item.message?.id === undefined) continue
            let context = ''
            let contextCount = 0
            for (let nextIndex = index + 1; nextIndex < items.length; nextIndex += 1) {
              const next = items[nextIndex]
              if (next.kind === 'message' && next.author?.user === true) break
              if (next.kind === 'date') continue
              const text = turnText(next.kind === 'message' ? next.text : next.message?.text)
              if (text === '') continue
              contextCount += 1
              context = context === '' ? text : `${context} ${text}`
              if (context.length > 160) break
            }
            const prompt = turnText(item.text)
            markers.push({
              id: item.message.id,
              prompt,
              context: context.length > 160 ? `${context.slice(0, 159)}…` : context,
              contextCount,
              chars: prompt.length + context.length,
            })
          }
          return markers
        }

        function turnNode(messageId) {
          const feed = feedRef.current
          if (feed === null || messageId === undefined || messageId === null) return null
          const escaped = String(messageId).replace(/"/g, '\\"')
          return feed.querySelector(`[data-message-id="${escaped}"]`)
        }

        function jumpToTurn(marker) {
          const feed = feedRef.current
          const node = turnNode(marker.id)
          if (feed === null || node === null) return
          setActiveTurnId(marker.id)
          const offset = node.getBoundingClientRect().top - feed.getBoundingClientRect().top
          feed.scrollTo({ top: Math.max(0, feed.scrollTop + offset - feed.clientHeight * 0.3), behavior: 'smooth' })
        }

        function syncActiveTurn() {
          const feed = feedRef.current
          if (feed === null) return
          const nodes = Array.from(feed.querySelectorAll('[data-user-message="true"]'))
          if (nodes.length === 0) {
            setActiveTurnId(null)
            return
          }
          const feedTop = feed.getBoundingClientRect().top
          const threshold = feed.clientHeight * 0.35
          let current = nodes[0]
          for (const node of nodes) {
            if (node.getBoundingClientRect().top - feedTop <= threshold) current = node
          }
          const id = current.getAttribute('data-message-id')
          if (id !== null) setActiveTurnId(id)
        }

        function renderTurnRail(items) {
          const markers = buildTurnMarkers(items)
          if (markers.length === 0) return null
          const hovered = hoveredTurn === null ? null : markers.find((marker) => marker.id === hoveredTurn.id) ?? null
          return h(
            React.Fragment,
            null,
            h(
              'div',
              { style: styles.turnRail, className: 'mc-team-turn-rail', onMouseLeave: () => setHoveredTurn(null) },
              markers.map((marker) => {
                const active = marker.id === activeTurnId
                const hover = hovered !== null && hovered.id === marker.id
                const width = hover ? Math.min(20, 16 + Math.round(marker.chars / 240 * 4)) : 8
                return h(
                  'button',
                  {
                    key: marker.id,
                    type: 'button',
                    style: styles.turnMark,
                    className: 'mc-team-turn-mark',
                    'data-turn-message-id': marker.id,
                    'aria-label': marker.prompt.slice(0, 80),
                    title: marker.prompt.slice(0, 160),
                    onMouseEnter: () => setHoveredTurn(marker),
                    onFocus: () => setHoveredTurn(marker),
                    onClick: (event) => {
                      event.preventDefault()
                      returnToProgress()
                      jumpToTurn(marker)
                    },
                  },
                  h('span', {
                    style: Object.assign(
                      {},
                      styles.turnBar,
                      { width },
                      active ? styles.turnBarActive : undefined,
                      hover ? styles.turnBarHover : undefined,
                    ),
                  }),
                )
              }),
            ),
            hovered !== null
              ? h(
                  'div',
                  { style: styles.turnPreview, className: 'mc-team-turn-preview' },
                  h('div', { style: styles.turnPreviewPrompt }, hovered.prompt === '' ? '—' : hovered.prompt),
                  hovered.context === ''
                    ? h('div', { style: styles.turnPreviewMeta }, t('chat.turnNoContext'))
                    : h('div', { style: styles.turnPreviewContext }, hovered.context),
                  h('div', { style: styles.turnPreviewMeta }, tn('chat.turnContextCount', hovered.contextCount)),
                )
              : null,
          )
        }

        async function openThreadForMessage(item) {
          if (activeTeam === null || activeSession === null) return
          setThreadListOpen(false)
          setThreadReturnToList(false)
          setThreadReturnToTab(false)
          const message = item.message
          if (message === undefined || message === null) return
          if (typeof message.threadId === 'string' && message.threadId !== '') {
            setActiveThreadId(message.threadId)
            rememberThread(message.threadId)
            return
          }
          const existing = arrayOf(activeSession.threads).find((thread) => thread.rootMessageId === message.id)
          if (existing !== undefined) {
            setActiveThreadId(existing.id)
            rememberThread(existing.id)
            return
          }
          const result = await run(() => actions.createThread(activeTeam.id, activeSession.id, message.id))
          if (result !== null && typeof result.threadId === 'string' && result.threadId !== '') {
            setActiveThreadId(result.threadId)
            rememberThread(result.threadId)
          }
        }

        function nativeSessionIdForMessage(item) {
          // Feed items may be memoized from an older snapshot; resolve the
          // member's current native Sessions, not the ones captured with the item.
          // A recorded message knows the exact native Session that produced it;
          // prefer it over the member's current routing, which may have moved on.
          const recorded = item.message?.nativeSessionId
          if (hasNativeSessionId(recorded)) return recorded
          const member = memberById.get(item.author?.member?.id) ?? item.author?.member ?? null
          if (member === null || activeSession === null) return null
          const threadId = typeof item.message.threadId === 'string' && item.message.threadId !== '' ? item.message.threadId : null
          const entry = arrayOf(member.nativeSessions).find((candidate) => candidate.teamSessionId === activeSession.id && (candidate.threadId ?? null) === threadId && hasNativeSessionId(candidate.nativeSessionId))
          if (entry !== undefined) return entry.nativeSessionId
          const participant = activeParticipants.find((candidate) => candidate.memberId === member.id) ?? null
          return hasNativeSessionId(participant?.nativeSessionId) ? participant.nativeSessionId : null
        }

        async function copyMessageText(item) {
          const messageId = item.message?.id
          if (messageId === undefined) return
          await writeTextToClipboard(documentLinks.rewrite(normalizeCopiedText(item.message.text ?? ''), activeTeam.id, activeSession.id, document.baseURI))
          setCopiedMessageId(messageId)
          if (copyMessageTimer.current !== null) clearTimeout(copyMessageTimer.current)
          copyMessageTimer.current = setTimeout(() => {
            copyMessageTimer.current = null
            setCopiedMessageId(null)
          }, 1600)
        }

        function locateNativeSessionMessage(text) {
          const clean = (value) => String(value ?? '')
            .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
            .replace(/[`*_>#~]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
          const snippet = clean(text).slice(0, 40)
          if (snippet.length < 8) return
          let attempts = 0
          const timer = setInterval(() => {
            attempts += 1
            const candidates = []
            for (const element of document.querySelectorAll('body *')) {
              if (element.closest('.mc-team-root') !== null) continue
              if (element.tagName === 'SCRIPT' || element.tagName === 'STYLE') continue
              const rect = element.getBoundingClientRect()
              if (rect.width < 4 || rect.height < 4) continue
              const value = clean(element.textContent)
              if (value.includes(snippet)) candidates.push({ element, area: rect.width * rect.height })
            }
            if (candidates.length > 0) {
              clearInterval(timer)
              candidates.sort((a, b) => a.area - b.area)
              const target = candidates[0].element
              target.scrollIntoView({ block: 'center', behavior: 'smooth' })
              const previousOutline = target.style.outline
              const previousOffset = target.style.outlineOffset
              target.style.outline = '2px solid rgba(65, 118, 230, 0.7)'
              target.style.outlineOffset = '2px'
              setTimeout(() => {
                target.style.outline = previousOutline
                target.style.outlineOffset = previousOffset
              }, 2600)
              return
            }
            if (attempts >= 50) clearInterval(timer)
          }, 200)
        }

        async function openNativeSessionForMessageAt(item) {
          const nativeSessionId = nativeSessionIdForMessage(item)
          if (nativeSessionId === null) {
            setNotice({ kind: 'info', text: t('members.noNativeSessions') })
            return
          }
          captureTeamWindowPosition()
          try {
            const workspace = ctx.get('uiWorkspace')
            if (workspace === undefined || workspace === null || typeof workspace.openSession !== 'function') throw new Error(t('members.noNativeSessions'))
            await workspace.openSession(nativeSessionId)
            locateNativeSessionMessage(item.message?.text)
          } catch (error) {
            setNotice({ kind: 'error', text: errorText(error) })
          }
        }

        async function openNativeSessionForMessage(item) {
          const nativeSessionId = nativeSessionIdForMessage(item)
          if (nativeSessionId === null) return
          try {
            const workspace = ctx.get('uiWorkspace')
            if (workspace === undefined || workspace === null || typeof workspace.openSession !== 'function') throw new Error(t('members.noNativeSessions'))
            await workspace.openSession(nativeSessionId)
          } catch (error) {
            setNotice({ kind: 'error', text: errorText(error) })
          }
        }

        /**
         * Report whether the caret sits on the first or last *visual* line of a
         * textarea. Wrapped lines count as separate lines, so arrow keys move
         * through them before history navigation takes over.
         */
        function textareaCaretLines(node) {
          if (node === null || node.selectionStart !== node.selectionEnd) return { first: false, last: false }
          const value = node.value
          if (!value.includes('\n')) return { first: true, last: true }
          const style = window.getComputedStyle(node)
          const mirror = document.createElement('div')
          mirror.style.position = 'absolute'
          mirror.style.visibility = 'hidden'
          mirror.style.pointerEvents = 'none'
          mirror.style.top = '-9999px'
          mirror.style.left = '0'
          mirror.style.width = `${node.clientWidth}px`
          mirror.style.boxSizing = style.boxSizing
          mirror.style.padding = style.padding
          mirror.style.border = style.border
          mirror.style.font = style.font
          mirror.style.fontFamily = style.fontFamily
          mirror.style.fontSize = style.fontSize
          mirror.style.fontWeight = style.fontWeight
          mirror.style.lineHeight = style.lineHeight
          mirror.style.letterSpacing = style.letterSpacing
          mirror.style.whiteSpace = 'pre-wrap'
          mirror.style.wordWrap = 'break-word'
          mirror.style.overflowWrap = 'break-word'
          mirror.style.tabSize = style.tabSize
          mirror.textContent = value.slice(0, node.selectionStart)
          const marker = document.createElement('span')
          marker.textContent = '\u200b'
          mirror.appendChild(marker)
          mirror.appendChild(document.createTextNode(value.slice(node.selectionStart)))
          document.body.appendChild(mirror)
          const lineHeight = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 12) * 1.45
          const paddingTop = parseFloat(style.paddingTop) || 0
          const paddingBottom = parseFloat(style.paddingBottom) || 0
          const caretLine = Math.max(0, Math.round((marker.offsetTop - paddingTop) / lineHeight))
          const totalLines = Math.max(1, Math.round((mirror.scrollHeight - paddingTop - paddingBottom) / lineHeight))
          mirror.remove()
          return { first: caretLine <= 0, last: caretLine >= totalLines - 1 }
        }

        function beginComposerResize(event) {
          if (event.button !== undefined && event.button !== 0) return
          event.preventDefault()
          event.stopPropagation()
          if (composerResizeCleanupRef.current !== null) composerResizeCleanupRef.current()
          if (progressLocateTimer.current !== null) clearTimeout(progressLocateTimer.current)
          const textarea = textareaRef.current
          if (textarea === null) return
          const startY = event.clientY
          const startHeight = textarea.getBoundingClientRect().height
          document.body.style.cursor = 'ns-resize'
          document.body.style.userSelect = 'none'
          const onMove = (moveEvent) => {
            const next = Math.round(Math.max(DEFAULT_COMPOSER_HEIGHT, Math.min(composerMaxHeight, startHeight + startY - moveEvent.clientY)))
            setComposerManualHeight(next)
          }
          const cleanup = () => {
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', finish)
            document.body.style.cursor = ''
            document.body.style.userSelect = ''
            composerResizeCleanupRef.current = null
          }
          const finish = () => {
            cleanup()
          }
          composerResizeCleanupRef.current = cleanup
          window.addEventListener('pointermove', onMove)
          window.addEventListener('pointerup', finish)
        }

        function resetComposerHeight() {
          setComposerManualHeight(null)
        }

        function handleFeedCopy(event) {
          const selection = window.getSelection()
          if (selection === null || selection.isCollapsed) return
          const anchor = selection.anchorNode
          const feed = feedRef.current
          if (anchor === null || feed === null || !feed.contains(anchor)) return
          if (!event.clipboardData || !selection.rangeCount || !feed.contains(selection.focusNode)) return
          const text = selectedMessageText(selection, event.clipboardData)
          if (text === '') return
          event.clipboardData.setData('text/plain', text)
          event.preventDefault()
        }

        function restoreConversationMemberFilters() {
          const saved = memberFilterRestoreRef.current
          memberFilterRestoreRef.current = null
          setConversationMemberFilters([])
          // The full feed has a different height; restore after its layout run.
          const restore = () => {
            const feed = feedRef.current
            if (feed === null) return
            if (saved === null || saved.atBottom) feed.scrollTop = feed.scrollHeight
            else feed.scrollTop = Math.max(0, Math.min(saved.top, feed.scrollHeight - feed.clientHeight))
            saveFeedScroll()
          }
          requestAnimationFrame(() => requestAnimationFrame(restore))
          setTimeout(restore, 60)
        }

        // Top avatars are a single-select filter: clicking a member shows only
        // that member, clicking the active one clears back to the full feed.
        // The full-feed scroll position is captured once, when entering the
        // filter, so switching members does not overwrite the restore point.
        function toggleConversationMember(memberId) {
          if (memberId === null || memberId === undefined) return
          if (memberId === MY_MESSAGES || memberId === WITH_ME) {
            setView('chat')
            setThreadListOpen(false)
          }
          const active = conversationMemberFilters.includes(memberId)
          if (active) {
            restoreConversationMemberFilters()
            return
          }
          if (conversationMemberFilters.length === 0) {
            const feed = feedRef.current
            const key = conversationKey()
            if (feed !== null) {
              const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight <= 32
              memberFilterRestoreRef.current = { top: feed.scrollTop, atBottom }
              if (key !== null) teamFeedPositions.set(key, { top: feed.scrollTop, atBottom })
            } else {
              memberFilterRestoreRef.current = { top: 0, atBottom: true }
            }
          }
          setConversationMemberFilters([memberId])
          setConversationScrollTarget(null)
          setFocusedMessageId(null)
          requestAnimationFrame(() => {
            const feed = feedRef.current
            if (feed !== null) feed.scrollTop = feed.scrollHeight
          })
        }

        function navigateToMessage(message) {
          if (message === null || message === undefined) return
          const threadId = typeof message.threadId === 'string' && message.threadId !== '' ? message.threadId : null
          setThreadListOpen(false)
          setThreadReturnToList(false)
          setThreadReturnToTab(false)
          setActiveThreadId(threadId)
          rememberThread(threadId)
          setConversationScrollTarget({ messageId: message.id, threadId })
        }

        function threadForMessage(message) {
          if (message === undefined || message === null) return null
          const directThreadId = typeof message.threadId === 'string' && message.threadId !== '' ? message.threadId : null
          return arrayOf(activeSession?.threads).find((entry) => (directThreadId !== null && entry.id === directThreadId) || entry.rootMessageId === message.id) ?? null
        }

        // Previous/next message by the same author (all of my messages count as
        // one author; a member filter narrows mine to those sent to the filtered
        // members). Computed once per message list instead of per row.
        const feedNavIndex = React.useMemo(() => {
          const index = new Map()
          const messages = arrayOf(activeSession?.messages)
          const keyOf = (message) => {
            const author = authorOf(message)
            if (author.system === true) return null
            if (author.user === true) return 'user'
            return author.member?.id !== undefined ? `member:${author.member.id}` : `name:${author.name}`
          }
          const candidate = (message, key) => {
            if (conversationMemberFilters.length === 0) return true
            if (withMeOnly) return !isMemberToMember(message, authorOf(message))
            if (key !== 'user' || mineOnly) return true
            const recipients = messageRecipientIds(message)
            return conversationMemberFilters.some((memberId) => recipients.has(memberId))
          }
          const keys = messages.map(keyOf)
          const last = new Map()
          messages.forEach((message, position) => {
            const key = keys[position]
            if (key === null) return
            index.set(message.id, { prev: last.get(key) ?? null, next: null })
            if (candidate(message, key)) last.set(key, message)
          })
          last.clear()
          for (let position = messages.length - 1; position >= 0; position -= 1) {
            const key = keys[position]
            if (key === null) continue
            const entry = index.get(messages[position].id)
            if (entry !== undefined) entry.next = last.get(key) ?? null
            if (candidate(messages[position], key)) last.set(key, messages[position])
          }
          return index
        }, [activeSession?.messages, feedAuthorKey, conversationMemberFilters.join(',')])

        function noteBarPosition(range) {
          const rect = range.getBoundingClientRect()
          // Read the current size once the popover is mounted; before that use
          // the roomy default so the first paint already sits above/below the
          // selection instead of covering it.
          const width = Math.max(360, noteBarRef.current?.offsetWidth || 520)
          const height = Math.max(180, noteBarRef.current?.offsetHeight || 260)
          const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
          const below = rect.bottom + 8
          const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, rect.top - height - 8)
          return { left, top }
        }

        // Popover size follows the captured text: short selections get a compact
        // box, long ones grow (capped by the viewport) while staying resizable.
        function noteBarDimensions(text) {
          const viewWidth = typeof window === 'undefined' ? 1520 : window.innerWidth
          const viewHeight = typeof window === 'undefined' ? 900 : window.innerHeight
          const lines = String(text ?? '').replace(/\r\n?/gu, '\n').split('\n')
          let rows = 0
          let maxLine = 0
          for (const line of lines) {
            maxLine = Math.max(maxLine, line.length)
            rows += Math.max(1, Math.ceil(line.length / 64))
          }
          const width = Math.max(360, Math.min(760, viewWidth - 16, 120 + maxLine * 8))
          const height = Math.max(180, Math.min(viewHeight - 16, 30 + rows * 20 + 44))
          return { width: Math.round(width), height: Math.round(height) }
        }

        function closeNoteSelection() {
          noteRangeRef.current = null
          setNoteSelection(null)
          setNoteBarPos(null)
        }

        async function addNoteFromItem(item, selectedText = null) {
          if (activeTeam === null || activeSession === null) return
          const text = typeof selectedText === 'string' ? selectedText.trim() : ''
          const result = await run(() => actions.addNotepad(activeTeam.id, activeSession.id, item.message?.id ?? null, text), { key: 'notepad' })
          if (result === null) return
          closeNoteSelection()
          setNotice({ kind: 'info', text: t('notepad.added') })
        }

        function openNoteComposer(item, text, anchor, whole) {
          noteRangeRef.current = anchor
          setNoteSelection({ item, text, whole: whole === true, size: noteBarDimensions(text) })
          setNoteBarPos(anchor === null ? { left: 24, top: 120 } : noteBarPosition(anchor))
        }

        function bubbleForMessage(messageId) {
          if (typeof document === 'undefined') return null
          const rows = document.querySelectorAll('.mc-team-msg-row[data-message-id]')
          for (const row of rows) {
            if (row.dataset?.messageId === messageId) return row.querySelector('.mc-team-msg-bubble')
          }
          return null
        }

        function openWholeMessageNote(item) {
          const text = String(item?.author?.text ?? item?.message?.text ?? '').trim()
          if (text === '') return
          const bubble = bubbleForMessage(item?.message?.id)
          const anchor = bubble === null ? null : { getBoundingClientRect: () => bubble.getBoundingClientRect() }
          openNoteComposer(item, text, anchor, true)
        }

        function captureNoteSelection(item, event) {
          const selection = typeof window === 'undefined' ? null : window.getSelection()
          if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return
          const text = selection.toString().trim()
          if (text === '') return
          const anchor = selection.anchorNode
          const element = anchor?.nodeType === 3 ? anchor.parentElement : anchor
          if (element === null || element === undefined || typeof element.closest !== 'function') return
          if (element.closest('.mc-team-msg-bubble') === null) return
          if (typeof event?.currentTarget?.contains === 'function' && !event.currentTarget.contains(element)) return
          openNoteComposer(item, text, selection.getRangeAt(0).cloneRange(), false)
        }

        // A selection bar follows the selected range and disappears as soon as
        // the selection is cleared or the user clicks elsewhere. Clicks inside
        // the bar (including editing its textarea) do not close it.
        React.useEffect(() => {
          if (noteSelection === null) return undefined
          const bar = noteBarRef.current
          const feed = feedRef.current
          const reposition = () => {
            const range = noteRangeRef.current
            if (range === null) return
            try { setNoteBarPos(noteBarPosition(range)) } catch { closeNoteSelection() }
          }
          let autoCloseTimer = setTimeout(() => closeNoteSelection(), 3000)
          const cancelAutoClose = () => {
            if (autoCloseTimer === null) return
            clearTimeout(autoCloseTimer)
            autoCloseTimer = null
          }
          const onPointerDown = (event) => {
            if (bar !== null && bar.contains(event.target)) {
              // Clicking the editor (or any control) keeps the popover open;
              // otherwise an untouched selection closes after three seconds.
              cancelAutoClose()
              return
            }
            closeNoteSelection()
          }
          // The first position is computed before the popover has a size;
          // refine it once the real dimensions exist.
          reposition()
          bar?.addEventListener('focusin', cancelAutoClose)
          const onKeyDown = (event) => { if (event.key === 'Escape') closeNoteSelection() }
          document.addEventListener('pointerdown', onPointerDown, true)
          document.addEventListener('keydown', onKeyDown, true)
          window.addEventListener('resize', reposition)
          feed?.addEventListener('scroll', reposition, { passive: true })
          return () => {
            cancelAutoClose()
            bar?.removeEventListener('focusin', cancelAutoClose)
            document.removeEventListener('pointerdown', onPointerDown, true)
            document.removeEventListener('keydown', onKeyDown, true)
            window.removeEventListener('resize', reposition)
            feed?.removeEventListener('scroll', reposition)
          }
        }, [noteSelection === null])

        async function editNote(noteId, text) {
          if (activeTeam === null) return false
          const result = await run(() => actions.updateNotepad(activeTeam.id, noteId, text), { key: 'notepad' })
          return result !== null
        }

        async function deleteNote(noteId) {
          if (activeTeam === null) return
          await run(() => actions.removeNotepad(activeTeam.id, noteId), { key: 'notepad' })
        }

        // Handlers for memoized feed rows; rows read `.current` when clicked, so
        // replacing it every render never re-renders a row.
        const feedApiRef = React.useRef(null)
        feedApiRef.current = {
          navigate: navigateToMessage,
          openThread: (item) => void openThreadForMessage(item),
          openContext: (messageId) => setContextTargetId(messageId),
          copy: (item) => void copyMessageText(item),
          addNote: (item) => openWholeMessageNote(item),
          captureNoteSelection: (item, event) => captureNoteSelection(item, event),
          openNative: (item) => void openNativeSessionForMessage(item),
          retract: (message) => void retractMessage(message),
          cancelHideActions: cancelHideMessageActions,
          scheduleHideActions: scheduleHideMessageActions,
          clickRow: (item, event) => {
            const author = item.author
            if (author.system === true) return
            if (event.target.closest('button') !== null) return
            event.stopPropagation()
            if (mobileInput) {
              const selection = window.getSelection()
              if (selection === null || selection.isCollapsed) setMobileActionItem(item)
              return
            }
            if (messageClickTimer.current !== null) {
              clearTimeout(messageClickTimer.current)
              messageClickTimer.current = null
            }
            // The second click of a double-click belongs to doubleClickRow.
            if (event.detail > 1) return
            messageClickTimer.current = setTimeout(() => {
              messageClickTimer.current = null
              const selection = window.getSelection()
              if (selection !== null && !selection.isCollapsed) return
              if (author.user !== true && (author.member === null || author.member === undefined)) return
              if (author.member !== null && author.member !== undefined) mentionMemberFromMessage(author.member.name ?? author.name)
              // A message the user already addressed to one member should prefill that
              // member again, so a follow-up is one click away.
              else if (author.user === true && author.target) mentionMemberFromMessage(author.target)
              setRightCollapsed(false)
              openMessageProgress(item)
            }, 220)
          },
          doubleClickRow: (item, event) => {
            if (messageClickTimer.current !== null) {
              clearTimeout(messageClickTimer.current)
              messageClickTimer.current = null
            }
            event.stopPropagation()
            if (item.author.user !== true && item.author.system !== true) void openNativeSessionForMessageAt(item)
          },
        }
        const memberNameOf = (id) => memberById.get(id)?.name ?? null

        function renderFeedEntry(item, options = {}) {
          const highlight = searchHighlight !== null && searchHighlight.messageId === item.message?.id ? searchHighlight.query : null
          if (item.kind !== 'message') return h(FeedRow, { key: item.key, item, api: feedApiRef, highlight })
          const author = item.author
          const nav = feedNavIndex.get(item.message.id)
          return h(FeedRow, {
            key: item.key,
            item,
            api: feedApiRef,
            teamId: activeTeam.id, sessionId: activeSession.id,
            color: author.user ? '' : memberColor(author.member?.id ?? author.name),
            focused: focusedMessageId === item.message.id,
            copied: copiedMessageId === item.message.id,
            thread: options.inThread === true ? null : threadForMessage(item.message),
            inThread: options.inThread === true,
            highlight,
            navPrev: nav?.prev ?? null,
            navNext: nav?.next ?? null,
            nativeAvailable: author.user !== true && author.system !== true && nativeSessionIdForMessage(item) !== null,
            delivery: author.user ? deliverySummary(item.message, memberNameOf) : null,
          })
        }
        function questionDraft(pendingId, questionId) {
          const pending = questionDrafts[pendingId]
          const draft = pending?.[questionId]
          return draft === undefined ? { selected: [], custom: '' } : draft
        }

        function updateQuestionDraft(pendingId, questionId, patch) {
          setQuestionDrafts((current) => {
            const pending = Object.assign({}, current[pendingId])
            const draft = Object.assign({ selected: [], custom: '' }, pending[questionId], patch)
            pending[questionId] = draft
            return Object.assign({}, current, { [pendingId]: pending })
          })
        }

        function questionAnswerable(pending) {
          return arrayOf(pending?.questions).every((question) => {
            const draft = questionDraft(pending.id, question.id)
            return draft.selected.length > 0 || draft.custom.trim() !== ''
          })
        }

        async function submitQuestion(pending) {
          if (activeTeam === null || pending === null || pending === undefined) return
          const answers = arrayOf(pending.questions).map((question) => {
            const draft = questionDraft(pending.id, question.id)
            return {
              id: question.id,
              selected: draft.selected,
              ...(draft.custom.trim() === '' ? {} : { custom: draft.custom }),
            }
          })
          const result = await run(() => actions.answerQuestion(activeTeam.id, pending.id, answers))
          if (result !== null) {
            setQuestionDrafts((current) => {
              const next = Object.assign({}, current)
              delete next[pending.id]
              return next
            })
          }
        }

        async function respondApproval(approval, outcome) {
          if (activeTeam === null || approval === null || approval === undefined) return
          await run(() => actions.respondApproval(activeTeam.id, approval.id, outcome))
        }

        function approvalSections(approval) {
          const sections = []
          if (approval.reviewStage) sections.push({ title: t('approvals.stage'), text: approvalStageText(approval, t) })
          const reason = typeof approval.reason === 'string' ? approval.reason.trim() : ''
          if (reason !== '') sections.push({ title: t('approvals.reason'), text: reason })
          const display = approval.displayReason
          let content = ''
          if (typeof display === 'string') content = display.trim()
          else if (display !== null && display !== undefined && typeof display === 'object') {
            const lines = Object.entries(display)
              .filter(([, value]) => typeof value === 'string' && value.trim() !== '')
              .map(([key, value]) => `${key}: ${value.trim()}`)
            content = lines.length > 0 ? lines.join('\n') : JSON.stringify(display, null, 2)
          }
          if (content !== '' && content !== reason) sections.push({ title: t('approvals.content'), text: content })
          return sections
        }

        function renderMobilePending() {
          if (!mobileInput || !pendingCount) return null
          const first = approvals[0] ?? questions[0]
          const singleApproval = pendingCount === 1 && approvals.length === 1
          const labels = []
          if (approvals.length) labels.push(t('mobile.approvals', { n: approvals.length }))
          if (questions.length) labels.push(t('mobile.questions', { n: questions.length }))
          const detail = pendingCount === 1
            ? [first.memberName, first.toolName].filter(Boolean).join(' · ')
            : [...new Set([...approvals, ...questions].map((item) => item.memberName))].join('、')
          return h('button', {
            type: 'button', className: 'mc-team-mobile-pending', style: styles.mobilePending,
            'aria-haspopup': singleApproval ? 'dialog' : undefined,
            onClick: () => singleApproval ? setApprovalDetailId(first.id) : setMobileDrawer('pending'),
          },
          h('span', { style: styles.mobilePendingIcon, 'aria-hidden': true }, approvals.length ? '!' : '?'),
          h('strong', { 'aria-live': 'polite', 'aria-atomic': true }, labels.join(' · ')),
          h('span', { style: styles.mobilePendingDetail }, detail),
          h('span', { style: { fontWeight: 600 } }, t('mobile.viewPending'), ' ›'))
        }

        function renderApprovalDialog() {
          const approval = approvalDetail
          if (approval === null) return null
          const sections = approvalSections(approval)
          const touch = mobileInput ? { minWidth: 40, minHeight: 40, fontSize: 13 } : null
          return h(
            'div',
            { style: styles.approvalBackdrop, className: 'mc-team-approval-backdrop', onClick: () => setApprovalDetailId(null) },
            h(
              'div',
              { style: styles.approvalDialog, className: 'mc-team-approval-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('approvals.detail'), onClick: (event) => event.stopPropagation() },
              h(
                'div',
                { style: styles.approvalDialogHead },
                h('span', { style: Object.assign({}, styles.avatarTiny, { background: memberColor(approval.memberId) }) }, initialOf(approval.memberName)),
                h('span', { style: styles.title }, t('approvals.detail')),
                mobileInput ? null : h('span', { style: styles.badge, title: approval.toolName }, approval.toolName),
                h('span', { style: styles.grow }),
                approval.at ? h('span', { style: styles.faint }, formatTime(approval.at)) : null,
                h('button', { type: 'button', style: Object.assign({}, styles.tiny, touch), className: 'mc-team-approval-close', title: t('approvals.close'), 'aria-label': t('approvals.close'), onClick: () => setApprovalDetailId(null) }, '×'),
              ),
              h(
                'div',
                { style: styles.approvalDialogBody, className: 'mc-team-approval-dialog-body' },
                h(
                  'div',
                  { style: styles.approvalDialogMeta },
                  h('span', { style: styles.approvalDialogLabel }, t('approvals.member')),
                  h('span', { style: styles.approvalDialogValue }, approval.memberName ?? '—'),
                  h('span', { style: styles.approvalDialogLabel }, t('approvals.tool')),
                  h('span', { style: styles.approvalDialogValue }, approval.toolName ?? '—'),
                  h('span', { style: styles.approvalDialogLabel }, t('approvals.session')),
                  h('span', { style: styles.approvalDialogValue }, [approval.sessionTitle, approval.threadTitle].filter(Boolean).join(' / ') || '—'),
                  approval.callId ? h('span', { style: styles.approvalDialogLabel }, 'callId') : null,
                  approval.callId ? h('span', { style: styles.approvalDialogValue }, approval.callId) : null,
                ),
                sections.length === 0
                  ? h('div', { style: styles.empty }, t('approvals.contentEmpty'))
                  : sections.map((section) => h(
                      'div',
                      { key: section.title, style: styles.approvalDialogSection },
                      h('div', { style: styles.approvalDialogSectionTitle }, section.title),
                      h('pre', { style: styles.approvalDialogPre, className: 'mc-team-approval-content' }, section.text),
                    )),
              ),
              h(
                'div',
                { style: styles.approvalDialogActions },
                h('button', { type: 'button', style: Object.assign({}, styles.danger, touch), className: 'mc-team-approval-reject', disabled: busy, onClick: async () => { await respondApproval(approval, 'reject'); setApprovalDetailId(null) } }, t('approvals.reject')),
                h('button', { type: 'button', style: Object.assign({}, styles.primary, touch), className: 'mc-team-approval-allow', disabled: busy, onClick: async () => { await respondApproval(approval, 'allow'); setApprovalDetailId(null) } }, t('approvals.allow')),
              ),
            ),
          )
        }

        function threadColor(threadId) {
          return avatarColor(`thread:${threadId}`)
        }

        const activeThread = arrayOf(activeSession?.threads).find((thread) => thread.id === activeThreadId) ?? null
        const approvalDetail = approvalDetailId === null ? null : arrayOf(activeTeam?.approvals).find((item) => item.id === approvalDetailId) ?? null
        // Retention must survive opening a thread: the main timeline's rolling
        // snapshot keeps advancing while the thread view is active.
        const sessionHistoryKey = activeTeam === null || activeSession === null
          ? null
          : `${activeTeam.id}:${activeSession.id}`
        const historyKey = activeTeam === null || activeSession === null
          ? null
          : `${activeTeam.id}:${activeSession.id}:${activeThreadId ?? ''}`
        const historyKeyRef = React.useRef(historyKey)
        historyKeyRef.current = historyKey
        const isServerActiveSession = activeTeam !== null && activeSession !== null && activeTeam.activeSessionId === activeSession.id
        const serverSnapshotFlatMessages = React.useMemo(() => (activeSession === null ? [] : arrayOf(activeSession.messages).filter((message) => message.threadId === undefined || message.threadId === null)), [activeSession?.messages])
        // During an optimistic session switch the server snapshot still carries
        // the previous session's messages; reuse the cached tail for the target
        // session until the action response lands.
        const snapshotFlatMessages = isServerActiveSession
          ? serverSnapshotFlatMessages
          : (sessionHistoryKey !== null ? (sessionSnapshotCacheRef.current.get(sessionHistoryKey) ?? []) : [])
        const olderForActive = olderMessages.key === historyKey ? olderMessages.messages : []
        const retainedForActive = retainedMessages.key === sessionHistoryKey ? retainedMessages.messages : []
        const pendingDefaultMessages = React.useMemo(() => (
          activeTeam === null || activeSession === null
            ? []
            : pendingSends
                .filter((item) => item.teamId === activeTeam.id && item.sessionId === activeSession.id && item.threadId === null)
                .map((item) => item.message)
        ), [pendingSends, activeTeam?.id, activeSession?.id])
        const pendingThreadMessages = React.useMemo(() => (
          activeTeam === null || activeSession === null || activeThreadId === null
            ? []
            : pendingSends
                .filter((item) => item.teamId === activeTeam.id && item.sessionId === activeSession.id && item.threadId === activeThreadId)
                .map((item) => item.message)
        ), [pendingSends, activeTeam?.id, activeSession?.id, activeThreadId])
        const flatMessages = React.useMemo(() => {
          // Later groups win id collisions; the current snapshot is authoritative.
          const merged = mergeMessagesById(retainedForActive, olderForActive, snapshotFlatMessages)
          return pendingDefaultMessages.length === 0 ? merged : [...merged, ...pendingDefaultMessages]
        }, [retainedForActive, snapshotFlatMessages, olderForActive, pendingDefaultMessages])

        function rememberHistoryCache(map, key, value) {
          if (key === null) return
          map.delete(key)
          map.set(key, value)
          while (map.size > 8) map.delete(map.keys().next().value)
        }

        React.useEffect(() => {
          if (!isServerActiveSession || sessionHistoryKey === null) return
          rememberHistoryCache(sessionSnapshotCacheRef.current, sessionHistoryKey, serverSnapshotFlatMessages)
          const next = retainSnapshotMessages(retainedHistoryRef.current, sessionHistoryKey, serverSnapshotFlatMessages)
          const changed = next.key !== retainedHistoryRef.current.key || next.messages !== retainedHistoryRef.current.messages
          retainedHistoryRef.current = next
          if (changed) setRetainedMessages({ key: next.key, messages: next.messages })
        }, [isServerActiveSession, sessionHistoryKey, serverSnapshotFlatMessages])

        React.useEffect(() => {
          if (historyKey === null || activeSession === null) return
          // Threads load their own messages; keep the main timeline's history
          // so returning from a thread does not lose it.
          if (activeThreadId !== null) return
          const cached = historyCacheRef.current.get(historyKey)
          if (cached !== undefined) {
            if (olderMessages.key !== historyKey) {
              olderMessagesSeq.current += 1
              setOlderMessages({ key: historyKey, messages: cached.messages, hasMore: cached.hasMore, loading: false })
            }
            if (!isServerActiveSession) return
            const oldestSnapshotAt = serverSnapshotFlatMessages.length > 0 ? Number(serverSnapshotFlatMessages[0].at) : null
            const hasGap = oldestSnapshotAt !== null && cached.newestAt !== null && oldestSnapshotAt > cached.newestAt
            if (!hasGap) {
              historyAutoKeyRef.current = historyKey
              return
            }
          }
          if (!isServerActiveSession) return
          if (historyAutoKeyRef.current === historyKey) return
          historyAutoKeyRef.current = historyKey
          setOlderMessages({ key: historyKey, messages: [], hasMore: true, loading: true })
          void loadRecentHistory(historyKey, activeTeam.id, activeSession.id)
        }, [historyKey, activeSession?.id, activeThreadId, isServerActiveSession, serverSnapshotFlatMessages])

        async function loadRecentHistory(key, targetTeamId, targetSessionId) {
          if (activeTeam === null || activeSession === null) return
          const seq = ++olderMessagesSeq.current
          const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000
          const pages = []
          let oldest = serverSnapshotFlatMessages.length > 0 ? Number(serverSnapshotFlatMessages[0].at) : null
          let hasMore = activeSession.messageCount > serverSnapshotFlatMessages.length || serverSnapshotFlatMessages.length === 0
          for (let page = 0; page < 12; page += 1) {
            if (!hasMore) break
            if (oldest !== null && oldest <= cutoff) break
            let response = null
            try {
              response = await actions.sessionMessages(targetTeamId, targetSessionId, { before: oldest, limit: 500 })
            } catch {
              if (seq === olderMessagesSeq.current && historyKeyRef.current === key) {
                const collected = pages.length === 0 ? [] : mergeMessagesById(...pages)
                setOlderMessages({ key, messages: collected, hasMore: false, loading: false })
              }
              return
            }
            if (response === null || seq !== olderMessagesSeq.current || historyKeyRef.current !== key) return
            const messages = arrayOf(response.messages)
            if (messages.length === 0) { hasMore = false; break }
            pages.push(messages)
            hasMore = response.hasMore === true
            oldest = Number(messages[0]?.at)
          }
          if (seq !== olderMessagesSeq.current || historyKeyRef.current !== key) return
          const collected = pages.length === 0 ? [] : mergeMessagesById(...pages)
          const newestAt = serverSnapshotFlatMessages.length > 0
            ? Number(serverSnapshotFlatMessages[serverSnapshotFlatMessages.length - 1].at)
            : (collected.length > 0 ? Number(collected[collected.length - 1].at) : null)
          rememberHistoryCache(historyCacheRef.current, key, { messages: collected, hasMore, newestAt })
          setOlderMessages({ key, messages: collected, hasMore, loading: false })
          requestAnimationFrame(() => {
            const node = feedRef.current
            const position = feedScrollRef.current
            // A search or a manual scroll may have moved the reader since the request began.
            if (node !== null && position.node === node && position.key === feedConversationKey && position.atBottom) node.scrollTop = node.scrollHeight
          })
        }

        async function loadOlderMessages({ searchBefore = null } = {}) {
          if (activeTeam === null || activeSession === null || olderMessages.key !== historyKey || olderMessages.loading) return
          if (searchBefore === null && !olderMessages.hasMore) return
          const key = historyKey
          const seq = ++olderMessagesSeq.current
          const oldest = flatMessages[0]?.at
          const before = searchBefore ?? oldest
          const feed = feedRef.current
          const beforeHeight = feed === null ? 0 : feed.scrollHeight
          const beforeTop = feed === null ? 0 : feed.scrollTop
          setOlderMessages((current) => Object.assign({}, current, { loading: true }))
          let response = null
          try {
            response = await actions.sessionMessages(activeTeam.id, activeSession.id, { before, limit: 200 })
          } catch (error) {
            setOlderMessages((current) => current.key !== key ? current : Object.assign({}, current, { loading: false }))
            return
          }
          if (response === null || seq !== olderMessagesSeq.current || historyKeyRef.current !== key) return
          const messages = arrayOf(response.messages)
          setOlderMessages((current) => {
            if (current.key !== key) return current
            const nextMessages = mergeMessagesById(messages, current.messages)
            const nextHasMore = before > oldest ? current.hasMore : response.hasMore === true && messages.length > 0
            const prevCached = historyCacheRef.current.get(key)
            rememberHistoryCache(historyCacheRef.current, key, {
              messages: nextMessages,
              hasMore: nextHasMore,
              newestAt: prevCached?.newestAt ?? (serverSnapshotFlatMessages.length > 0 ? Number(serverSnapshotFlatMessages[serverSnapshotFlatMessages.length - 1].at) : null),
            })
            return {
              key,
              messages: nextMessages,
              // A page inside the loaded range says nothing about history before its start.
              hasMore: nextHasMore,
              loading: false,
            }
          })
          if (searchBefore === null) requestAnimationFrame(() => {
            const node = feedRef.current
            if (node !== null) node.scrollTop = beforeTop + Math.max(0, node.scrollHeight - beforeHeight)
          })
        }
        const olderStateForActive = olderMessages.key === historyKey ? olderMessages : null

        React.useEffect(() => {
          const saved = teamWindowRestoreRef.current
          if (saved === null || teamWindowKey === null) return
          const feed = feedRef.current
          if (feed === null) return
          if (historyKey !== null && activeThreadId === null && (olderStateForActive === null || olderStateForActive.loading === true)) return
          if (activeThreadId !== null && threadMessages.loading === true) return
          let restored = false
          if (saved.anchorId !== null && saved.anchorId !== undefined) {
            const anchor = [...feed.querySelectorAll('.mc-team-msg-row[data-message-id]')]
              .find((row) => row.getAttribute('data-message-id') === saved.anchorId) ?? null
            if (anchor !== null) {
              const delta = anchor.getBoundingClientRect().top - feed.getBoundingClientRect().top
              feed.scrollTop = Math.max(0, feed.scrollTop + delta - (Number(saved.anchorOffset) || 0))
              restored = true
            }
          }
          if (!restored && Number.isFinite(saved.scrollTop)) {
            feed.scrollTop = Math.max(0, Math.min(saved.scrollTop, feed.scrollHeight - feed.clientHeight))
            restored = true
          }
          teamWindowRestoreRef.current = null
          if (restored) {
            const current = teamWindowMemory.get(teamWindowKey) ?? {}
            teamWindowMemory.set(teamWindowKey, Object.assign({}, current, { anchorId: null, anchorOffset: 0, scrollTop: null }))
            saveFeedScroll()
          }
        }, [feedMessageCount, activeThreadId, threadMessages.loading, olderStateForActive, view, threadListOpen])
        React.useEffect(() => {
          const feed = feedRef.current
          feedLastScrollTopRef.current = feed === null ? 0 : feed.scrollTop
        }, [historyKey, activeThreadId])

        // Feed items depend on messages and on who the authors are, not on member
        // run state, which changes on every poll while anyone works; rebuilding
        // 2000+ items per snapshot was the main cost of a re-render.
        const threadMessagesWithPending = React.useMemo(() => {
          const base = arrayOf(threadMessages.messages)
          return pendingThreadMessages.length === 0 ? base : [...base, ...pendingThreadMessages]
        }, [threadMessages.messages, pendingThreadMessages])
        const allFeedItems = React.useMemo(() => (activeSession === null ? [] : buildFeedItems(flatMessages, notedMessageIds)), [flatMessages, feedAuthorKey, activeSession === null, notedMessageIds])
        const threadFeedItems = React.useMemo(() => (activeThreadId === null ? [] : buildFeedItems(threadMessagesWithPending, notedMessageIds)), [threadMessagesWithPending, activeThreadId, feedAuthorKey, notedMessageIds])
        const isHumanUserMessage = (message) => message?.role === 'user'
          && (message.name === undefined || message.name === null || message.name === '' || message.name === 'user')
        const conversationFilterSet = new Set(conversationMemberFilters)
        const filterConversationMessages = (messages) => {
          if (conversationMemberFilters.length === 0) return messages
          if (withMeOnly) return messages.filter((message) => {
            const author = authorOf(message)
            return !isMemberToMember(message, author)
          })
          // Member-to-member messages and legacy automation reports can also have role 'user'.
          if (mineOnly) return messages.filter((message) => message.role === 'user' && authorOf(message).user === true)
          return messages.filter((message) => {
            if (message.role === 'member') return conversationFilterSet.has(message.memberId)
            if (!isHumanUserMessage(message)) return false
            const recipients = messageRecipientIds(message)
            return [...recipients].some((memberId) => conversationFilterSet.has(memberId))
          })
        }
        const filteredAllFeedItems = React.useMemo(() => (conversationMemberFilters.length === 0 ? allFeedItems : buildFeedItems(filterConversationMessages(flatMessages), notedMessageIds)), [allFeedItems, conversationMemberFilters.join(','), notedMessageIds])
        const filteredThreadFeedItems = conversationMemberFilters.length === 0 ? threadFeedItems : buildFeedItems(filterConversationMessages(threadMessagesWithPending))
        const conversationFilterName = conversationMemberFilters.map((memberId) => memberById.get(memberId)?.name ?? '').filter(Boolean).join('、')
        const emptyFilterText = withMeOnly ? t('chat.filterWithMeEmpty') : mineOnly ? t('chat.filterMineEmpty') : t('chat.filterEmpty', { name: conversationFilterName })
        const defaultDisplayFeedItems = conversationMemberFilters.length === 0 ? allFeedItems : filteredAllFeedItems
        const threadDisplayFeedItems = conversationMemberFilters.length === 0 ? threadFeedItems : filteredThreadFeedItems
        const feedLimit = mobileInput ? mobileFeedLimit : desktopFeedLimit

        React.useLayoutEffect(() => {
          const pending = feedGrowPendingRef.current
          if (pending === null) return
          feedGrowPendingRef.current = null
          const feed = feedRef.current
          if (feed === null) return
          feed.scrollTop = pending.top + Math.max(0, feed.scrollHeight - pending.height)
        }, [feedLimit])

        React.useLayoutEffect(() => {
          const messageId = msgActionsMessageIdRef.current
          if (messageId === null) return
          const feed = feedRef.current
          if (feed === null) return
          const row = [...feed.querySelectorAll('.mc-team-msg-row[data-message-id]')]
            .find((candidate) => candidate.getAttribute('data-message-id') === messageId) ?? null
          if (row === null) {
            hideMessageActionsRow()
            return
          }
          msgActionsRowRef.current = row
          if (!row.classList.contains('is-actions-visible')) row.classList.add('is-actions-visible')
        })
        function visibleFeedItems(items) {
          if (items.length <= feedLimit) return items
          const tail = items.slice(-feedLimit)
          if (tail[0]?.start === false) tail[0] = { ...tail[0], start: true }
          return tail
        }
        const allFeedItemsForRender = visibleFeedItems(defaultDisplayFeedItems)
        const threadFeedItemsForRender = visibleFeedItems(threadDisplayFeedItems)
        const hiddenFeedItems = activeThreadId === null
          ? Math.max(0, defaultDisplayFeedItems.length - allFeedItemsForRender.length)
          : Math.max(0, threadDisplayFeedItems.length - threadFeedItemsForRender.length)

        React.useEffect(() => {
          const target = pendingSearchNavigation
          if (target === null || activeSession?.id !== target.sessionId) return
          teamWindowRestoreRef.current = null
          const threadId = target.threadId ?? null
          const timelineReady = threadId === null
            ? activeThreadId === null
            : activeThreadId === threadId && threadMessages.loading !== true && threadMessages.threadId === threadId
          if (!timelineReady) {
            if (activeThreadId !== threadId) {
              setThreadListOpen(false)
              setThreadReturnToList(false)
              setThreadReturnToTab(false)
              setActiveThreadId(threadId)
              rememberThread(threadId)
            }
            return
          }
          const targetItems = threadId === null ? defaultDisplayFeedItems : threadDisplayFeedItems
          const targetIndex = targetItems.findIndex((item) => item.message?.id === target.messageId)
          const feed = feedRef.current
          const node = feed === null ? null : feed.querySelector(`[data-message-id="${String(target.messageId).replace(/"/g, '\\"')}"]`)
          if (targetIndex >= 0) {
            // A session or thread switch also resets the window in this render.
            // Keep the destination mounted even if it was visible with the old limit.
            const required = targetItems.length - targetIndex + 8
            const setLimit = mobileInput ? setMobileFeedLimit : setDesktopFeedLimit
            setLimit((value) => Math.max(value, required))
            if (node === null && feedLimit < required) return
          }
          if (node === null && targetIndex < 0 && threadId === null) {
            if (olderMessages.key !== historyKey || olderMessages.loading === true) return
            // A rolling snapshot can leave a gap after the history loaded at startup.
            // Page back from the nearest newer message, including ties at the hit time.
            const before = Number.isFinite(target.at)
              ? flatMessages.find((message) => message.at > target.at)?.at ?? target.at + 1
              : olderMessages.hasMore ? flatMessages[0]?.at : null
            if (before != null && searchBeforeRef.current !== before) {
              searchBeforeRef.current = before
              void loadOlderMessages({ searchBefore: before })
              return
            }
          }
          const unavailable = () => {
            setPendingSearchNavigation(null)
            setNotice({ kind: 'error', text: t('search.unavailable') })
          }
          if (targetIndex < 0 && threadId !== null && !threadMessages.error && threadMessages.messages.length) {
            // The history API uses a strict time boundary. Include ties and deduplicate by ID.
            const oldest = Number(threadMessages.messages[0].at)
            let cancelled = false
            void actions.sessionMessages(activeTeam.id, target.sessionId, { threadId, before: oldest + 1, limit: 500 }).then((response) => {
              if (cancelled) return
              const messages = mergeMessagesById(threadMessages.messages, arrayOf(response.messages))
              if (messages.length === threadMessages.messages.length) return unavailable()
              setThreadMessages((current) => current.threadId !== threadId ? current : {
                ...current, history: messages, messages: mergeMessagesById(current.messages, messages),
              })
            }).catch(() => { if (!cancelled) unavailable() })
            return () => { cancelled = true }
          }
          if (targetIndex < 0) return unavailable()
          setThreadListOpen(false)
          setThreadReturnToList(false)
          setThreadReturnToTab(false)
          setActiveThreadId(threadId)
          rememberThread(threadId)
          // Render the expanded body and highlighted text before measuring a long message.
          setSearchHighlight(target.query ? { messageId: target.messageId, query: target.query } : null)
          setConversationScrollTarget({ messageId: target.messageId, threadId, search: true })
          setPendingSearchNavigation(null)
        }, [pendingSearchNavigation, activeSession?.id, activeThreadId, threadMessages.loading, threadMessages.threadId,
          feedLimit, defaultDisplayFeedItems.length, threadDisplayFeedItems.length,
          olderMessages.key, olderMessages.loading, olderMessages.hasMore, olderMessages.messages.length, historyKey])


        function expandFeedWindow() {
          const feed = feedRef.current
          feedGrowPendingRef.current = feed === null
            ? null
            : { top: feed.scrollTop, height: feed.scrollHeight }
          if (mobileInput) setMobileFeedLimit((value) => value + FEED_WINDOW_STEP)
          else setDesktopFeedLimit((value) => value + FEED_WINDOW_STEP)
        }

        function handleFeedScroll(event) {
          const node = event.currentTarget
          if (msgActionsRowRef.current !== null) hideMessageActionsRow()
          const previousTop = feedLastScrollTopRef.current
          feedLastScrollTopRef.current = node.scrollTop
          syncActiveTurn()
          saveFeedScroll()
          if (hiddenFeedItems > 0 && node.scrollTop <= 96 && node.scrollTop < previousTop - 2) {
            // Expand one fixed page whenever the reader reaches the top after
            // scrolling upward. The layout effect above preserves the visible
            // message, so the wheel does not jump when older rows are inserted.
            if (Date.now() - (Number(feedAutoExpandAtRef.current) || 0) < 450) return
            feedAutoExpandAtRef.current = Date.now()
            expandFeedWindow()
          }
        }

        function renderThreadList(options = {}) {
          const threads = arrayOf(activeSession?.threads)
          return h(
            'div',
            { style: styles.threadList, className: 'mc-team-thread-list' },
            h(
              'div',
              { style: styles.threadListHead },
              h('button', { type: 'button', style: styles.tiny, className: 'mc-team-thread-list-back', title: t('chat.threadBackToFeed'), onClick: () => { if (options.standalone === true) switchView('chat'); else setThreadListOpen(false) } }, '←'),
              h('span', { style: styles.threadToolbarTitle }, t('chat.threadList')),
              h('span', { style: styles.badge }, String(threads.length)),
              h('span', { style: styles.grow }),
              h('span', { style: styles.hint }, t('chat.threadListHint')),
            ),
            threads.length === 0
              ? h('div', { style: styles.empty, className: 'mc-team-thread-list-empty' }, t('chat.threadListEmpty'))
              : threads.map((thread) => {
                const titleText = compactThreadTitle(thread.title) || t('chat.threadUntitled')
                let previewText = compactMarkdownText(thread.preview)
                const titlePattern = titleText.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
                const duplicateTitle = new RegExp(`^[*_~\`]*${titlePattern}[*_~\`]*[\\s,，。.;；:：-]*`, 'u').exec(previewText)
                if (duplicateTitle !== null) previewText = previewText.slice(duplicateTitle[0].length)
                return h(
                  'div',
                  {
                    key: thread.id,
                    style: styles.threadListItem,
                    className: 'mc-team-thread-list-item',
                    role: 'button',
                    tabIndex: 0,
                    'data-thread-id': thread.id,
                    onClick: () => { if (options.standalone === true) openThreadFromTab(thread.id); else openThreadFromList(thread.id) },
                    onKeyDown: (event) => {
                      if (event.key !== 'Enter' && event.key !== ' ') return
                      event.preventDefault()
                      if (options.standalone === true) openThreadFromTab(thread.id)
                      else openThreadFromList(thread.id)
                    },
                  },
                  h(
                    'div',
                    { style: styles.threadListTop },
                    thread.ownerName ? h('span', { style: Object.assign({}, styles.avatarTiny, { background: memberColor(thread.ownerId) }) }, initialOf(thread.ownerName)) : null,
                    h('span', { style: styles.threadListTitle, className: 'mc-team-thread-list-title', title: thread.title ?? '' }, ...mdInline(titleText, `thread-title-${thread.id}`)),
                    thread.running ? h('span', { style: Object.assign({}, styles.dot, { background: T.blue }), title: t('members.working') }) : null,
                  ),
                  previewText ? h('div', { style: styles.threadListPreview, className: 'mc-team-thread-list-preview' }, ...mdInline(previewText, `thread-preview-${thread.id}`)) : null,
                  h(
                    'div',
                    { style: styles.threadListMeta },
                    thread.ownerName ? h('span', { style: styles.badge }, `@${thread.ownerName}`) : null,
                    h('span', { style: styles.badge }, tn('chat.threadMessages', thread.messageCount ?? 0)),
                    h('span', null, formatTime(thread.lastAt)),
                    h('span', { style: styles.grow }),
                    h('span', { style: Object.assign({}, styles.tiny, { border: 0, background: 'transparent', color: T.blue }) }, t('chat.threadOpen')),
                  ),
                )
              }),
          )
        }

        function highlightSearchSnippet(snippet) {
          const query = searchQuery.trim()
          if (query === '') return snippet
          const index = String(snippet).toLowerCase().indexOf(query.toLowerCase())
          if (index < 0) return snippet
          return [
            snippet.slice(0, index),
            h('mark', { key: 'match', style: styles.searchMark }, snippet.slice(index, index + query.length)),
            snippet.slice(index + query.length),
          ]
        }

        function renderErrorDialog() {
          if (errorDialog === null) return null
          return h(
            'div',
            { style: styles.searchBackdrop, className: 'mc-team-error-backdrop', onClick: () => setErrorDialog(null) },
            h(
              'div',
              { style: styles.searchDialog, className: 'mc-team-error-dialog', role: 'dialog', 'aria-modal': 'true', onClick: (event) => event.stopPropagation() },
              h(
                'div',
                { style: styles.searchHead },
                h('span', { style: styles.title }, t('members.errorTitle', { name: errorDialog.name })),
                h('span', { style: styles.grow }),
                h('button', { type: 'button', style: styles.tiny, className: 'mc-team-error-close', onClick: () => setErrorDialog(null) }, t('search.close')),
              ),
              h('pre', { style: { margin: 0, padding: '12px 14px', overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 11.5, lineHeight: 1.55, color: T.error, fontFamily: T.mono }, className: 'mc-team-error-text' }, errorDialog.text),
            ),
          )
        }

        function toggleSearchAuthor(authorId) {
          setSearchAuthors((current) => (
            current.includes(authorId)
              ? current.filter((entry) => entry !== authorId)
              : [...current, authorId]
          ))
        }

        function renderSearchDialog() {
          const query = searchQuery.trim()
          const results = arrayOf(searchResults)
          const hasAuthors = searchAuthors.length > 0
          const countLabel = results.length === 0 ? '' : tn('search.results', results.length)
          const activeParticipantSet = new Set(arrayOf(activeSession?.participantIds))
          const orderedSearchMembers = [...members].sort((left, right) => {
            const leftIn = activeParticipantSet.has(left.id) ? 0 : 1
            const rightIn = activeParticipantSet.has(right.id) ? 0 : 1
            if (leftIn !== rightIn) return leftIn - rightIn
            return 0
          })
          const selectedAuthorNames = searchAuthors
            .map((id) => (id === MY_MESSAGES ? t('chat.me') : (memberById.get(id)?.name ?? '')))
            .filter(Boolean)
            .join('、')
          const scopeText = searchDeep
            ? t('search.scopeDeep', { session: activeSession?.title ?? '' })
            : t('search.scopeDefault')
          return h(
            'div',
            { style: styles.searchBackdrop, className: 'mc-team-search-backdrop', onClick: () => setSearchOpen(false) },
            h(
              'div',
              { style: styles.searchDialog, className: 'mc-team-search-dialog', role: 'dialog', 'aria-modal': 'true', onClick: (event) => event.stopPropagation() },
              h(
                'div',
                { style: styles.searchHead },
                h(SearchIcon),
                h('input', {
                  ref: searchInputRef,
                  autoFocus: true,
                  style: styles.searchInput,
                  className: 'mc-team-search-input',
                  value: searchQuery,
                  placeholder: hasAuthors ? t('search.placeholderAuthors') : t('search.placeholder'),
                  onChange: (event) => setSearchQuery(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault()
                      setSearchOpen(false)
                      return
                    }
                    if (event.key === 'Enter' && results.length > 0) {
                      event.preventDefault()
                      void openSearchResult(results[0])
                    }
                  },
                }),
                activeSession !== null
                  ? h('button', {
                    type: 'button',
                    style: styles.tiny,
                    className: 'mc-team-search-more',
                    title: t('search.moreHint'),
                    disabled: searchBusy || searchDeep,
                    onClick: () => setSearchDeep(true),
                  }, searchDeep ? t('search.moreActive') : t('search.more'))
                  : null,
                searchNativeAvailable
                  ? h('button', {
                    type: 'button',
                    style: Object.assign({}, styles.tiny, searchNative ? { borderColor: T.blue, color: T.blue } : undefined),
                    className: `mc-team-search-native${searchNative ? ' is-active' : ''}`,
                    'aria-pressed': searchNative,
                    title: t('search.nativeHint'),
                    onClick: () => setSearchNative((value) => !value),
                  }, nativeIncluded ? t('search.nativeActive') : t('search.native'))
                  : null,
                h('button', { type: 'button', style: styles.tiny, className: 'mc-team-search-close', onClick: () => setSearchOpen(false) }, t('search.close')),
              ),
              h(
                'div',
                { style: styles.searchAuthorBar, className: 'mc-team-search-authors', role: 'group', 'aria-label': t('search.authors') },
                h('span', { style: styles.searchAuthorLabel }, t('search.authors')),
                h(
                  'button',
                  {
                    type: 'button',
                    className: `mc-team-search-author-all${!hasAuthors ? ' is-selected' : ''}`,
                    style: Object.assign({}, styles.searchAuthorChip, styles.searchAuthorChipAll, !hasAuthors ? styles.searchAuthorChipOn : undefined),
                    'aria-pressed': !hasAuthors,
                    onClick: () => setSearchAuthors([]),
                  },
                  t('search.authorsAll'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    'data-author': MY_MESSAGES,
                    className: `mc-team-search-author-chip${searchAuthors.includes(MY_MESSAGES) ? ' is-selected' : ''}`,
                    style: Object.assign({}, styles.searchAuthorChip, searchAuthors.includes(MY_MESSAGES) ? styles.searchAuthorChipOn : undefined),
                    'aria-pressed': searchAuthors.includes(MY_MESSAGES),
                    onClick: () => toggleSearchAuthor(MY_MESSAGES),
                  },
                  h('span', { style: Object.assign({}, styles.searchAuthorAvatar, styles.userAvatar) }, t('chat.me')),
                  t('chat.me'),
                ),
                orderedSearchMembers.map((member) => {
                  const active = searchAuthors.includes(member.id)
                  return h(
                    'button',
                    {
                      key: member.id,
                      type: 'button',
                      'data-author': member.id,
                      className: `mc-team-search-author-chip${active ? ' is-selected' : ''}`,
                      style: Object.assign({}, styles.searchAuthorChip, active ? styles.searchAuthorChipOn : undefined),
                      'aria-pressed': active,
                      onClick: () => toggleSearchAuthor(member.id),
                    },
                    h('span', { style: Object.assign({}, styles.searchAuthorAvatar, { background: memberColor(member.id) }) }, initialOf(member.name)),
                    member.name,
                  )
                }),
              ),
              h('div', { style: styles.fieldHint, className: 'mc-team-search-scope' }, [
                scopeText,
                nativeIncluded ? t('search.scopeNative') : '',
                hasAuthors ? t('search.scopeAuthors', { names: selectedAuthorNames }) : '',
              ].filter(Boolean).join(' · ')),
              h(
                'div',
                { style: styles.searchStatus, className: 'mc-team-search-status' },
                query === '' && !hasAuthors ? t('search.hint')
                  : searchBusy ? t('search.searching')
                    : searchError !== '' ? searchError
                      : results.length === 0 ? t('search.empty')
                        : countLabel,
              ),
              h(
                'div',
                { style: styles.searchList, className: 'mc-team-search-list' },
                results.map((result) => {
                  const displayAuthor = result.role === 'user' && (result.memberName === 'user' || !result.memberName)
                    ? t('chat.me')
                    : result.memberName
                  return h(
                    'div',
                    {
                      key: `${result.sessionId}:${result.messageId}`,
                      style: styles.searchResult,
                      className: 'mc-team-search-result',
                      role: 'button',
                      tabIndex: 0,
                      onClick: () => void openSearchResult(result),
                      onKeyDown: (event) => {
                        if (event.key !== 'Enter' && event.key !== ' ') return
                        event.preventDefault()
                        void openSearchResult(result)
                      },
                    },
                    h(
                      'div',
                      { style: styles.searchResultMeta },
                      result.kind === 'native'
                        ? h('span', { style: Object.assign({}, styles.badge, { color: T.blue, borderColor: `color-mix(in srgb, ${T.blue} 40%, transparent)` }), className: 'mc-team-search-native-badge' }, t('search.nativeBadge', { field: result.field || 'response' }))
                        : null,
                      h('span', { style: styles.badge }, result.sessionTitle),
                      result.threadTitle ? h('span', { style: styles.badge }, compactThreadTitle(result.threadTitle)) : null,
                      h('span', { style: styles.contextRowName }, displayAuthor),
                      h('span', null, formatTime(result.at)),
                    ),
                    h('div', { style: styles.searchResultSnippet }, highlightSearchSnippet(plainPreviewText(result.snippet))),
                  )
                }),
              ),
              h('div', { style: styles.searchFoot }, '⌘F / Ctrl+F · Esc'),
            ),
          )
        }

        const activeSupervisorAlerts = React.useMemo(() => {
          const raw = arrayOf(activeTeam?.supervisor?.alerts)
          return raw.filter((alert) => {
            const member = memberById.get(alert?.memberId) ?? null
            if (member === null) return false
            const alertAt = Number(alert?.at) || 0
            const lastActivityAt = Number(member.lastActivityAt) || 0
            if (member.status !== 'error' && (!member.lastError || lastActivityAt > alertAt)) return false
            return true
          })
        }, [activeTeam?.supervisor?.alerts, members])

        const activeSupervisorUnread = React.useMemo(
          () => activeSupervisorAlerts.filter((alert) => alert.seen !== true).length,
          [activeSupervisorAlerts],
        )

        React.useEffect(() => {
          const unread = activeSupervisorUnread
          if (supervisorUnreadRef.current === null) {
            supervisorUnreadRef.current = unread
            return
          }
          if (unread > supervisorUnreadRef.current) {
            const latest = activeSupervisorAlerts.find((alert) => alert.seen !== true) ?? null
            if (latest !== null) {
              try {
                if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                  new Notification(t('supervisor.title'), { body: `${latest.memberName}: ${latest.summary}` })
                }
              } catch {
                /* notifications are best effort */
              }
            }
          }
          supervisorUnreadRef.current = unread
        }, [activeTeam?.id, activeSupervisorUnread])

        function openSupervisor() {
          setSupervisorOpen(true)
          try {
            if (typeof Notification !== 'undefined' && Notification.permission === 'default') void Notification.requestPermission()
          } catch {
            /* permission is optional */
          }
        }

        function renderSupervisorDialog() {
          const supervisor = activeTeam?.supervisor ?? null
          if (!supervisorOpen || supervisor === null) return null
          const alerts = activeSupervisorAlerts
          const members = arrayOf(supervisor.members)
          return h(
            'div',
            { style: styles.jobsBackdrop, className: 'mc-team-supervisor-backdrop', onClick: () => setSupervisorOpen(false) },
            h(
              'div',
              { style: Object.assign({}, styles.jobsDialog, { maxWidth: 760 }), className: 'mc-team-supervisor-dialog', role: 'dialog', 'aria-modal': 'true', onClick: (event) => event.stopPropagation() },
              h(
                'div',
                { style: styles.jobsHead },
                h('span', { style: styles.title }, [t('supervisor.title'), supervisor.model, supervisor.reasoningEffort].filter(Boolean).join(' · ')),
                h('span', { style: styles.badge, className: 'mc-team-supervisor-unread' }, String(activeSupervisorUnread)),
                h('span', { style: styles.grow }),
                activeSupervisorUnread > 0
                  ? h('button', { type: 'button', style: styles.tiny, className: 'mc-team-supervisor-read', onClick: () => void run(() => actions.ackSupervisorAlerts(activeTeam.id)) }, t('supervisor.markRead'))
                  : null,
                h('button', { type: 'button', style: styles.tiny, className: 'mc-team-supervisor-close', onClick: () => setSupervisorOpen(false) }, t('supervisor.close')),
              ),
              h(
                'div',
                { style: Object.assign({}, styles.jobsList, { gap: 12 }), className: 'mc-team-supervisor-list' },
                Object.keys(supervisor.sources ?? {}).length || supervisor.oversight?.length ? h('section', { className: 'mc-team-oversight', style: { display: 'grid', gap: 6, fontSize: 12 } },
                  h('b', null, t('supervisor.followUps', { n: supervisor.monitoredJobs ?? 0 })),
                  h('div', { style: styles.faint }, t('supervisor.observations')),
                  Object.entries(supervisor.sources ?? {}).map(([key, value]) => h('div', { key, style: { display: 'flex', justifyContent: 'space-between', color: value.failures ? T.warn : T.muted } },
                    h('span', null, key), h('span', null, value.okAt ? formatTime(value.okAt) : '—', value.failures ? ' · ⚠ ' + value.failures : ''))),
                  supervisor.candidates?.length ? h('b', null, t('supervisor.unlinkedMrs')) : null,
                  arrayOf(supervisor.candidates).map((row) => h('a', { key: row.url, href: row.url, target: '_blank', rel: 'noreferrer', style: { color: T.blue, overflowWrap: 'anywhere' } }, `${mergeRequestBadge(row) ?? ('!' + row.url.split('/').pop())} · ${row.title}`)),
                  arrayOf(supervisor.oversight).map((item) => h('div', { key: item.ref, style: { padding: '6px 8px', borderLeft: `2px solid ${T.warn}`, lineHeight: 1.45, background: T.layer2 } },
                    h('b', null, item.label), ' · ', item.problem))) : null,
                h('div', { style: { fontSize: 11.5, fontWeight: 700 } }, t('supervisor.alerts')),
                alerts.length === 0
                  ? h('div', { style: styles.empty }, t('supervisor.noAlerts'))
                  : alerts.map((alert) => h(
                    'div',
                    { key: alert.id, style: { border: `1px solid ${alert.seen === true ? T.border : 'color-mix(in srgb, ' + T.error + ' 45%, transparent)'}`, borderRadius: 7, padding: '7px 9px', background: alert.seen === true ? T.layer : 'color-mix(in srgb, ' + T.error + ' 6%, transparent)' } },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 } },
                      h('span', { style: { color: T.error, fontWeight: 700 } }, alert.kind === 'api_error' ? t('supervisor.alertApi') : t('supervisor.alertExit')),
                      h('span', null, alert.memberName),
                      h('span', { style: styles.grow }),
                      h('span', { style: styles.faint }, formatTime(alert.at))),
                    h('div', { style: { marginTop: 3, fontSize: 11.5, lineHeight: 1.55, color: T.muted, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, String(alert.detail ?? '')),
                    arrayOf(alert.tasks).length > 0 ? h('div', { style: { marginTop: 3, fontSize: 10.5, color: T.blue } }, arrayOf(alert.tasks).join(' · ')) : null,
                  )),
                h('div', { style: { fontSize: 11.5, fontWeight: 700, marginTop: 4 } }, t('supervisor.members')),
                members.map((member) => h(
                  'div',
                  { key: member.memberId, style: { borderTop: `1px solid ${T.border}`, padding: '7px 1px', display: 'flex', flexDirection: 'column', gap: 3 } },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' } },
                    h('span', { style: { color: healthColor(member.health), fontWeight: 700 } }, member.name),
                    h('span', { style: { fontSize: 10.5, color: T.faint } }, member.model),
                    h('span', { style: { fontSize: 10, color: member.working ? T.green : T.warn } }, member.working ? t('supervisor.working') : t('supervisor.notWorking')),
                    h('span', { style: styles.grow }),
                    h('span', { style: { fontSize: 10, color: T.faint } }, `${t('supervisor.lastActivity')}: ${member.lastActivityAt ? formatTime(member.lastActivityAt) : '—'}`)),
                  h('div', { style: { fontSize: 10.5, color: T.muted } },
                    h('span', { style: { color: T.faint } }, `${t('supervisor.currentTasks')}: `),
                    arrayOf(member.tasks).length === 0 ? t('supervisor.noTasks') : member.tasks.map((task) => `#${task.number ?? '?'} ${task.title}`).join(' · ')),
                  member.lastError ? h('div', { style: { fontSize: 10.5, color: T.error, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, `${t('supervisor.lastError')}: ${String(member.lastError).slice(0, 300)}`) : null,
                )),
              ),
            ),
          )
        }

        function renderJobsDialog() {
          const current = jobsDialog
          if (current === null) return null
          const jobs = arrayOf(current.jobs)
          return h(
            'div',
            { style: styles.jobsBackdrop, className: 'mc-team-jobs-backdrop', onClick: () => setJobsDialog(null) },
            h(
              'div',
              { style: styles.jobsDialog, className: 'mc-team-jobs-dialog', role: 'dialog', 'aria-modal': 'true', onClick: (event) => event.stopPropagation() },
              h(
                'div',
                { style: styles.jobsHead },
                h('span', { style: styles.title }, current.name),
                h('span', { style: styles.badge }, t('members.jobs')),
                h('span', { style: styles.faint }, tn('members.jobsCount', jobs.length)),
                h('span', { style: styles.grow }),
                h('button', { type: 'button', style: styles.tiny, className: 'mc-team-jobs-close', onClick: () => setJobsDialog(null) }, t('search.close')),
              ),
              h(
                'div',
                { style: styles.jobsList, className: 'mc-team-jobs-list' },
                current.loading && jobs.length === 0
                  ? h('div', { style: styles.empty }, t('members.jobsLoading'))
                  : current.error !== ''
                    ? h('div', { style: Object.assign({}, styles.empty, { color: T.error }) }, current.error)
                    : jobs.length === 0
                      ? h('div', { style: styles.empty }, t('members.noJobs'))
                      : jobs.map((job) => h(
                        'div',
                        { key: job.id, style: styles.jobsRow, className: 'mc-team-job-row' },
                        h('div', { style: styles.jobsCommand, className: 'mc-team-job-command' }, job.label || job.kind || job.id),
                        h(
                          'div',
                          { style: styles.jobsMeta },
                          h('span', { style: Object.assign({}, styles.jobsStatus, { color: job.status === 'running' ? T.blue : T.warn }) }, job.status),
                          job.progress ? h('span', null, job.progress) : null,
                          h('span', null, formatTime(job.startedAt)),
                          job.sessionTitle ? h('span', { style: styles.badge }, job.sessionTitle) : null,
                          job.threadTitle ? h('span', { style: styles.badge }, job.threadTitle) : null,
                        ),
                      )),
              ),
              h('div', { style: styles.jobsFoot }, t('members.jobsRefresh')),
            ),
          )
        }

        function renderContextPopover() {
          if (contextTargetId === null) return null
          const messages = activeThreadId === null ? flatMessages : arrayOf(threadMessages.messages)
          const index = messages.findIndex((message) => message.id === contextTargetId)
          if (index < 0) return null
          const target = messages[index]
          const from = Math.max(0, index - 3)
          const to = Math.min(messages.length, index + 4)
          const targetAuthor = authorOf(target)
          const jumpTo = (messageId) => {
            setContextTargetId(null)
            setConversationScrollTarget({ messageId, threadId: activeThreadId })
          }
          return h(
            'div',
            { style: styles.contextBackdrop, className: 'mc-team-context-backdrop', onClick: () => setContextTargetId(null) },
            h(
              'div',
              { style: styles.contextCard, className: 'mc-team-context-card', role: 'dialog', 'aria-modal': 'true', onClick: (event) => event.stopPropagation() },
              h(
                'div',
                { style: styles.contextHead },
                h('span', { style: styles.title }, t('chat.context')),
                h('span', { style: styles.badge }, targetAuthor.name),
                h('span', { style: styles.faint }, formatTime(target.at)),
                h('span', { style: styles.grow }),
                h('button', { type: 'button', style: styles.tiny, className: 'mc-team-context-close', onClick: () => setContextTargetId(null) }, t('chat.contextClose')),
              ),
              h(
                'div',
                { style: styles.contextList, className: 'mc-team-context-list' },
                messages.slice(from, to).map((message) => {
                  const author = authorOf(message)
                  const isTarget = message.id === contextTargetId
                  return h(
                    'div',
                    {
                      key: message.id,
                      style: Object.assign({}, styles.contextRow, isTarget ? styles.contextRowTarget : undefined),
                      className: `mc-team-context-row${isTarget ? ' is-target' : ''}`,
                      role: 'button',
                      tabIndex: 0,
                      onClick: () => jumpTo(message.id),
                      onKeyDown: (event) => {
                        if (event.key !== 'Enter' && event.key !== ' ') return
                        event.preventDefault()
                        jumpTo(message.id)
                      },
                    },
                    h(
                      'div',
                      { style: styles.contextRowMeta },
                      h('span', { style: Object.assign({}, styles.avatarTiny, author.user ? styles.userAvatar : { background: memberColor(author.member?.id ?? author.name) }) }, initialOf(author.name)),
                      h('span', { style: styles.contextRowName }, author.name),
                      h('span', null, formatTime(message.at)),
                      isTarget ? h('span', { style: styles.badge }, t('chat.contextHere')) : null,
                    ),
                    h('div', { style: styles.contextRowText }, String(message.text ?? '').replace(/\s+/g, ' ').slice(0, 600)),
                  )
                }),
              ),
              h(
                'div',
                { style: styles.contextFoot },
                h('span', { style: styles.hint }, t('chat.contextHint')),
                h('span', { style: styles.grow }),
                h('button', { type: 'button', style: styles.primary, className: 'mc-team-context-jump', onClick: () => jumpTo(target.id) }, t('chat.contextJump')),
              ),
            ),
          )
        }

        function renderThreadHeader() {
          // Outside a thread the tab row already shows counts and the Thread tab.
          if (activeThreadId === null) return null
          const thread = activeThread
          const color = threadColor(activeThreadId)
          return h(
            'div',
            { style: styles.threadDetailHead, className: 'mc-team-thread-detail-head' },
            h('button', { type: 'button', style: Object.assign({}, styles.tiny, styles.threadBack), className: 'mc-team-thread-back', title: t('chat.backToThreads'), onClick: leaveThreadView }, '←'),
            h('span', { style: Object.assign({}, styles.threadDetailColor, { background: color }) }),
            h('span', { style: styles.threadDetailTitle, title: thread?.title ?? '' }, thread?.title || t('chat.threadUntitled')),
            thread?.ownerName ? h('span', { style: styles.badge, className: 'mc-team-thread-owner', title: t('chat.threadOwner') }, `@${thread.ownerName}`) : null,
            h('span', { style: styles.badge }, tn('chat.threadMessages', thread?.messageCount ?? threadMessages.messages.length)),
            h('span', { style: styles.grow }),
            h('button', { type: 'button', style: styles.tiny, className: 'mc-team-thread-list-toggle', onClick: () => { setActiveThreadId(null); setThreadReturnToList(true); setThreadListOpen(true); rememberThread(null) } }, t('chat.threadList')),
            h('button', { type: 'button', style: styles.tiny, className: 'mc-team-thread-new', onClick: leaveThreadView }, `+ ${t('chat.newThread')}`),
          )
        }

        /**
         * One header bar for the center column: what is open (session, team,
         * workspace), who is in it (avatar chips double as conversation
         * filters) and the global tools. A second slim row holds the view tabs
         * and the conversation counters, so no separate session-head or
         * thread-toolbar rows are needed.
         */
        function renderMobileMessageActions() {
          const item = mobileActionItem
          const author = item.author
          const message = item.message
          const close = () => setMobileActionItem(null)
          const entry = (key, label, onClick, danger) => h('button', {
            key,
            type: 'button',
            style: Object.assign({}, styles.sheetAction, danger ? { color: T.error } : undefined),
            className: `mc-team-sheet-action mc-team-sheet-${key}`,
            onClick: () => {
              close()
              onClick()
            },
          }, label)
          const thread = threadForMessage(message)
          const member = author.member ?? null
          const entries = [
            message.retracted === true ? null : entry('copy', t('chat.copy'), () => void copyMessageText(item)),
            item.message.threadId ? null : entry('thread', thread === null ? t('chat.threadStart') : t('chat.threadOpen'), () => void openThreadForMessage(item)),
            author.user === true ? null : entry('context', t('chat.contextHint'), () => setContextTargetId(message.id)),
            member === null ? null : entry('progress', t('chat.memberProgress', { name: member.name }), () => {
              setRightCollapsed(false)
              openMessageProgress(item)
            }),
            member === null ? null : entry('mention', `@${member.name}`, () => mentionMemberFromMessage(member.name)),
            author.user === true || nativeSessionIdForMessage(item) === null ? null : entry('native', t('chat.openNative'), () => void openNativeSessionForMessageAt(item)),
            author.user === true && message.retracted !== true ? entry('retract', t('chat.retract'), () => void retractMessage(message), true) : null,
          ].filter(Boolean)
          return h(
            'div',
            { style: styles.sheetBackdrop, className: 'mc-team-sheet-backdrop', onClick: close },
            h(
              'div',
              { style: styles.sheet, className: 'mc-team-message-sheet', role: 'dialog', 'aria-modal': 'true', onClick: (event) => event.stopPropagation() },
              h('div', { style: styles.sheetPreview }, `${author.name}：${message.retracted === true ? t('chat.retracted') : plainPreviewText(item.text ?? message.text ?? '')}`),
              ...entries,
              h('button', { type: 'button', style: Object.assign({}, styles.sheetAction, styles.sheetCancel), onClick: close }, t('members.cancel')),
            ),
          )
        }

        function renderCenterHeader() {
          const sessionWorkspaceNames = sessionWorkspaceNamesOf(activeSession)
          const workspaceLabel = activeSession?.workspacePath
            ? pathLabelOf(activeSession.workspacePath)
            : (sessionWorkspaceNames.length > 0 ? sessionWorkspaceNames.join(' · ') : ((workspaceById.get(activeSession?.workspaceId) ?? activeWorkspace)?.name ?? '—'))
          const workspacePath = activeSession === null ? activeWorkspacePath : sessionWorkspacePathOf(activeSession)
          const unread = activeSupervisorUnread
          const iconButton = (className, title, label, onClick, extra, attributes) => h('button', Object.assign({
            type: 'button',
            style: Object.assign({}, styles.headerIconButton, extra),
            className,
            title,
            'aria-label': title,
            onClick,
          }, attributes), label)
          const docsLabel = h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 5, lineHeight: 1 } },
            h(DocsIcon, { size: 14 }),
            windowWidth >= 1280 ? h('span', { style: { fontSize: 12, fontWeight: 550 } }, t('docs.title')) : null,
            documents.length > 0 && !mobileInput ? h('span', { style: { fontSize: 11, fontWeight: 650, fontVariantNumeric: 'tabular-nums', color: T.blue } }, String(documents.length)) : null)
          const headerParticipants = [...directParticipants]
            .sort((left, right) => String(left.name ?? '').localeCompare(String(right.name ?? ''), 'zh-CN', { sensitivity: 'base' }))
          headerParticipants.unshift({ memberId: MY_MESSAGES, name: t('chat.me') })
          return h(
            React.Fragment,
            null,
            h(
              'div',
              { style: styles.header, className: `mc-team-header${activeTeam !== null && docs.opened.length > 0 ? ' has-docs-shortcuts' : ''}` },
              mobileInput ? h('button', { type: 'button', style: styles.headerIconButton, className: 'mc-team-mobile-left-toggle', title: t('panel.title'), 'aria-label': t('panel.title'), onClick: () => setMobileDrawer('navigation') }, '☰') : null,
              h(
                'div',
                { style: styles.headerTitle },
                h('div', { style: Object.assign({}, styles.title, styles.oneLine), className: 'mc-team-session-title', title: activeSession?.title ?? activeTeam?.name ?? '' }, activeSession?.title ?? activeTeam?.name ?? t('panel.title')),
                h(
                  'div',
                  { style: styles.headerSubtitleRow },
                  h('span', { style: styles.headerSubtitleText, title: activeTeam?.name ?? '' }, activeTeam?.name ?? t('panel.subtitle')),
                  activeTeam !== null
                    ? h(
                        'button',
                        { type: 'button', style: styles.headerWorkspaceLink, className: 'mc-team-active-workspace', title: `${t('sessions.workspace')}: ${workspacePath}`, onClick: activeSession === null ? openTeamSettings : () => void openSessionSettingsFor(activeSession.id) },
                        `▸ ${workspaceLabel}`,
                      )
                    : null,
                ),
              ),
              activeSession !== null
                ? h(
                    'div',
                    { style: styles.headerParticipants, className: 'mc-team-chip-row' },
                    headerParticipants.map((participant) => {
                      const self = participant.memberId === MY_MESSAGES
                      const filtering = conversationMemberFilters.includes(participant.memberId)
                      const running = participant.running === true || participant.status === 'running'
                      const role = participant.memberId === activeTeam?.leaderId ? ` · ${t('members.leader')}` : participant.memberId === activeSession?.coordinatorId ? ` · ${t('members.coordinator')}` : ''
                      return h(
                        'button',
                        {
                          key: participant.memberId,
                          type: 'button',
                          className: `mc-team-participant-chip${filtering ? ' is-filtering' : ''}`,
                          'aria-pressed': filtering,
                          style: Object.assign({}, styles.headerParticipant, filtering ? styles.headerParticipantOn : undefined),
                          title: self ? t(filtering ? 'chat.filterReset' : 'chat.filterMine') : `${participant.name}${role}\n${filtering ? t('chat.filterClear', { name: participant.name }) : t('chat.filterHint', { name: participant.name })}`,
                          onMouseDown: (event) => event.preventDefault(),
                          onClick: (event) => {
                            if (event.detail > 0) event.currentTarget.blur()
                            toggleConversationMember(participant.memberId)
                          },
                        },
                        h('span', { style: Object.assign({}, styles.avatarSmall, self ? styles.userAvatar : { background: memberColor(participant.memberId) }) }, self ? participant.name : initialOf(participant.name)),
                        running ? h('span', { style: styles.headerParticipantRunning, className: 'mc-team-member-status is-working' }) : null,
                      )
                    }),
                  )
                : null,
              h('span', { style: styles.grow }),
              state.status === 'online' ? null : h('span', { style: Object.assign({}, styles.badge, { color: connectionColor }), className: `mc-team-status mc-team-status-${state.status}` }, connectionLabel),
              activeTeam !== null ? h('div', { className: 'mc-team-docs-actions' },
                iconButton('mc-team-docs-open', documents.length > 0 ? `${t('docs.open')} · ${documents.length}` : t('docs.open'), docsLabel,
                  () => docs.catalog(), undefined, { 'aria-expanded': docs.request?.id === null && !docs.request.anchor, 'aria-haspopup': 'dialog', 'aria-controls': 'mc-team-docs-panel' }),
                h(DocsShortcuts, { docs })) : null,
              activeTeam !== null ? iconButton('mc-team-search-open', t('search.open'), h(SearchIcon), openSearch) : null,
              activeTeam !== null && !mobileInput ? iconButton('mc-team-terminal', t('terminal.hintShort'), '⌘T', openTerminal, styles.headerIconText) : null,
              activeTeam !== null && !mobileInput ? iconButton('mc-team-supervisor-open', [t('supervisor.title'), activeTeam?.supervisor?.model].filter(Boolean).join(' · '), unread > 0 ? `${t('supervisor.title')} ${unread}` : t('supervisor.title'), openSupervisor, Object.assign({}, styles.headerIconText, unread > 0 ? { color: T.warn, borderColor: `color-mix(in srgb, ${T.warn} 45%, transparent)` } : undefined)) : null,
              activeTeam !== null ? iconButton('mc-team-settings', t('team.settings'), '⚙', openTeamSettings) : null,
              activeTeam !== null ? iconButton('mc-team-right-toggle', rightCollapsed ? t('right.show') : t('right.hide'), rightCollapsed ? '⇤' : '⇥', () => setRightCollapsed((value) => !value), undefined, { 'aria-expanded': !rightCollapsed }) : null,
            ),
            h(
              'div',
              { style: styles.viewTabs, className: 'mc-team-view-tabs', role: 'tablist' },
              h(
                'div',
                { style: styles.viewTabsGroup, className: 'mc-team-view-tabs-group' },
                viewTabs.map((tab) => h(
                  'button',
                  {
                    key: tab.id,
                    type: 'button',
                    role: 'tab',
                    'aria-selected': view === tab.id,
                    'data-view': tab.id,
                    className: `mc-team-view-tab${view === tab.id ? ' is-active' : ''}`,
                    style: Object.assign({}, styles.viewTab, view === tab.id ? styles.viewTabOn : undefined),
                    onMouseDown: (event) => event.preventDefault(),
                    onClick: () => switchView(tab.id),
                  },
                  tab.label,
                  tab.count === undefined ? null : h('span', { style: styles.tabCount }, String(tab.count)),
                )),
              ),
              h('span', { style: styles.grow }),
              view === 'chat' && activeSession !== null
                ? h(
                    'button',
                    {
                      type: 'button',
                      style: Object.assign({}, styles.filterToggle, withMeOnly ? styles.filterToggleOn : undefined),
                      className: `mc-team-filter-with-me${withMeOnly ? ' is-active' : ''}`,
                      'aria-pressed': withMeOnly,
                      title: t('chat.filterWithMeHint'),
                      onMouseDown: (event) => event.preventDefault(),
                      onClick: () => toggleConversationMember(WITH_ME),
                    },
                    t('chat.filterWithMe'),
                  )
                : null,
              view === 'chat' && activeSession !== null && activeThreadId === null && !withMeOnly
                ? h('span', { style: styles.viewTabsMeta, className: 'mc-team-feed-count' },
                  conversationMemberFilters.length > 0
                    ? (mineOnly ? t('chat.filterMine') : t('chat.filterActive', { name: conversationFilterName }))
                    : tn('chat.feedCount', flatMessages.filter((message) => message.role !== 'progress').length))
                : null,
              view === 'chat' && conversationMemberFilters.length > 0
                ? h('button', { type: 'button', style: styles.tiny, className: 'mc-team-filter-clear', onClick: restoreConversationMemberFilters }, t('chat.filterReset'))
                : null,
            ),
          )
        }

        function renderChatView() {
          const defaultTargetParticipant = directParticipants.find((participant) => participant.memberId === recentRecipientId()) ?? null
          const overviewMessages = activeThreadId === null ? flatMessages : arrayOf(threadMessages.messages)
          const latestMessage = overviewMessages.length > 0 ? overviewMessages[overviewMessages.length - 1] : null
          const latestMember = latestMessage?.role === 'member' ? memberById.get(latestMessage.memberId) ?? null : null
          const overviewApprovals = mobileInput ? 0 : approvals.length
          const overviewQuestions = mobileInput ? 0 : questions.length
          const overviewItems = [
            runningParticipants.length > 0
              ? h('span', { key: 'running', style: styles.composerOverviewItem }, h('span', { style: styles.composerOverviewDot }), t('chat.overview.running', { names: runningParticipants.map((participant) => participant.name).join('、') }))
              : null,
            overviewApprovals > 0 ? h('span', { key: 'approvals', style: styles.composerOverviewItem }, t('chat.overview.approvals', { n: overviewApprovals })) : null,
            overviewQuestions > 0 ? h('span', { key: 'questions', style: styles.composerOverviewItem }, t('chat.overview.questions', { n: overviewQuestions })) : null,
          ].filter(Boolean)
          const explicitRecipient = recipientChoice !== null && recipientChoice.key === draftKey && defaultTargetParticipant?.memberId === recipientChoice.memberId
          const recipientChip = defaultTargetParticipant === null
            ? null
            : h(
                'span',
                { style: styles.recipientWrap, className: 'mc-team-recipient' },
                h('button', {
                  type: 'button',
                  style: Object.assign({}, styles.recipientChip, explicitRecipient ? styles.recipientChipOn : undefined),
                  className: 'mc-team-recipient-chip',
                  title: t('chat.recipientHint'),
                  'aria-haspopup': 'listbox',
                  'aria-expanded': recipientMenuOpen,
                  onMouseDown: (event) => event.preventDefault(),
                  onClick: (event) => {
                    event.stopPropagation()
                    setRecipientMenuOpen((value) => !value)
                  },
                },
                h('span', { style: styles.recipientArrow }, '→'),
                h('span', { style: Object.assign({}, styles.avatarTiny, { background: memberColor(defaultTargetParticipant.memberId) }) }, initialOf(defaultTargetParticipant.name)),
                h('span', null, `@${defaultTargetParticipant.name}`),
                h('span', { style: styles.recipientCaret }, '▾')),
                recipientMenuOpen
                  ? h(
                      'div',
                      { style: styles.recipientMenu, className: 'mc-team-recipient-menu', role: 'listbox', onClick: (event) => event.stopPropagation() },
                      h('div', { style: styles.recipientMenuHint }, t('chat.recipientMenuHint')),
                      directParticipants.map((participant) => {
                        const on = participant.memberId === defaultTargetParticipant.memberId
                        return h('button', {
                          key: participant.memberId,
                          type: 'button',
                          role: 'option',
                          'aria-selected': on,
                          style: Object.assign({}, styles.mentionItem, on ? styles.mentionItemOn : undefined),
                          onMouseDown: (event) => event.preventDefault(),
                          onClick: () => {
                            setRecipientChoice({ key: draftKey, memberId: participant.memberId })
                            setRecipientMenuOpen(false)
                            textareaRef.current?.focus()
                          },
                        },
                        h('span', { style: Object.assign({}, styles.avatarTiny, { background: memberColor(participant.memberId) }) }, initialOf(participant.name)),
                        h('span', { style: styles.mentionName, className: 'mc-team-mention-name' }, participant.name),
                        h('span', { style: styles.mentionModel }, participant.memberId === activeThread?.ownerId ? t('chat.threadOwner') : participant.memberId === activeTeam?.leaderId ? t('members.leader') : participant.status === 'running' ? t('members.working') : ''))
                      }),
                      explicitRecipient
                        ? h('button', {
                            type: 'button',
                            style: Object.assign({}, styles.mentionItem, { color: T.muted }),
                            onMouseDown: (event) => event.preventDefault(),
                            onClick: () => {
                              setRecipientChoice(null)
                              setRecipientMenuOpen(false)
                            },
                          }, t('chat.recipientAuto'))
                        : null,
                    )
                  : null,
              )
          return h(
            React.Fragment,
            null,
            activeSession !== null && threadListOpen
              ? renderThreadList()
              : activeSession !== null ? renderThreadHeader() : null,
            activeSession !== null && threadListOpen
              ? null
              : h(
              'div',
              { style: styles.feedWrap, className: 'mc-team-feed-wrap' },
              h(
                'div',
                { style: styles.feed, ref: (node) => { feedRef.current = node }, className: 'mc-team-feed', onScroll: handleFeedScroll, onClick: returnToProgress, onCopy: handleFeedCopy, onMouseMove: handleFeedMouseMove, onMouseLeave: handleFeedMouseLeave },
                // One "earlier" control: first reveal rows already loaded but
                // outside the render window, then page older history from the Host.
                hiddenFeedItems > 0 || (activeThreadId === null && olderStateForActive !== null && (olderStateForActive.hasMore || olderStateForActive.loading))
                  ? h('div', { style: styles.loadOlderRow, className: hiddenFeedItems > 0 ? 'mc-team-mobile-show-earlier' : 'mc-team-load-older' },
                    h('button', {
                      type: 'button',
                      style: styles.loadOlder,
                      className: hiddenFeedItems > 0 ? undefined : 'mc-team-load-older-button',
                      disabled: hiddenFeedItems === 0 && olderStateForActive?.loading === true,
                      onClick: () => {
                        if (hiddenFeedItems > 0) expandFeedWindow()
                        else void loadOlderMessages()
                      },
                    }, hiddenFeedItems > 0
                      ? t('chat.mobileShowEarlier', { n: Math.min(FEED_WINDOW_STEP, hiddenFeedItems) })
                      : olderStateForActive?.loading === true ? t('chat.loadingOlder') : t('chat.loadOlder')))
                  : null,
                activeSession === null
                  ? h('div', { style: styles.empty }, t('chat.noSession'))
                  : activeThreadId === null
                    ? allFeedItemsForRender.length === 0
                      ? h('div', { style: styles.empty, className: 'mc-team-filter-empty' }, conversationMemberFilters.length === 0 ? t('chat.noMessages') : emptyFilterText)
                      : allFeedItemsForRender.map((item) => renderFeedEntry(item))
                    : threadMessages.loading && threadFeedItems.length === 0
                      ? h('div', { style: styles.empty }, t('chat.threadLoading'))
                      : threadFeedItemsForRender.length === 0
                        ? h('div', { style: styles.empty, className: 'mc-team-thread-empty' }, conversationMemberFilters.length === 0 ? (activeThread?.messageCount === 0 ? t('chat.threadEmpty') : t('chat.threadNoMessages')) : emptyFilterText)
                        : threadFeedItemsForRender.map((item) => renderFeedEntry(item, { inThread: true }))
              ),
              activeSession !== null && !feedAtBottom
                ? h('button', {
                    type: 'button',
                    style: styles.latestButton,
                    className: 'mc-team-jump-latest',
                    title: t('chat.jumpLatest'),
                    'aria-label': t('chat.jumpLatest'),
                    onClick: (event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      jumpToLatest()
                    },
                  }, '↓')
                : null,
              activeThreadId === null
                ? renderTurnRail(allFeedItemsForRender)
                : renderTurnRail(threadFeedItemsForRender),
            ),
            activeTeam !== null && !threadListOpen
              ? h(
                  'div',
                  { style: styles.composer, className: 'mc-team-composer', onClick: returnToProgress },
                  activeSession === null
                    ? h('div', { style: styles.hint }, t('chat.noSession'))
                    : h(
                        React.Fragment,
                        null,
                        h('div', {
                          style: styles.composerResizeHandle,
                          className: 'mc-team-composer-resize',
                          title: t('chat.resizeInput'),
                          onPointerDown: beginComposerResize,
                          onDoubleClick: resetComposerHeight,
                        }, h('span', { style: styles.composerResizeGrip })),
                        h(
                          'div',
                          { style: styles.composerWrap },
                          h(
                            'div',
                            { style: styles.composerRow },
                            h('textarea', {
                              ref: textareaRef,
                              style: Object.assign({}, styles.textarea, { minHeight: DEFAULT_COMPOSER_HEIGHT, maxHeight: composerMaxHeight, flex: 1, resize: 'none', overflowY: 'auto', overscrollBehavior: 'contain' }),
                              className: 'mc-team-composer-input',
                              defaultValue: draft,
                              placeholder: activeThreadId === null ? (mobileInput ? t('chat.placeholderMobile') : t('chat.placeholder')) : (activeThread?.ownerName ? t('chat.replyPlaceholderOwner', { name: activeThread.ownerName }) : t('chat.replyPlaceholder')),
                              onFocus: returnToProgress,
                              onBlur: commitComposerDraft,
                              onChange: (event) => {
                                const next = event.target.value
                                updateDraft(next)
                                if (historyIndex !== null) setHistoryIndex(null)
                                historyDraftRef.current = ''
                                if (mentionIndex !== 0) setMentionIndex(0)
                                if (mentionClosed) setMentionClosed(false)
                                if (sendButtonRef.current !== null && !isPending('send')) {
                                  const hasText = next.trim().length > 0
                                  sendButtonRef.current.disabled = !hasText && !canResume
                                  sendButtonRef.current.textContent = hasText ? t('chat.send') : (canResume ? t('chat.resume') : t('chat.send'))
                                }
                                // Measuring scrollHeight forces a layout. Doing it
                                // on every keystroke is costly on large feeds and
                                // slow machines, so resize after a short pause.
                                if (composerResizeTimerRef.current !== null) clearTimeout(composerResizeTimerRef.current)
                                composerResizeTimerRef.current = setTimeout(() => {
                                  composerResizeTimerRef.current = null
                                  resizeComposer()
                                }, 180)
                              },
                              onKeyDown: (event) => {
                                if (event.nativeEvent?.isComposing === true) return
                                if (composerCandidates.length > 0 && event.key === 'Escape') {
                                  event.preventDefault()
                                  setMentionClosed(true)
                                  return
                                }
                                if (composerCandidates.length > 0 && historyIndex === null && (event.key === 'Tab' || event.key === 'Enter') && !event.shiftKey) {
                                  event.preventDefault()
                                  if (pathMode) {
                                    const chosen = composerCandidates[mentionIndex % composerCandidates.length]
                                    insertPathReference(chosen.path, chosen.directory === true)
                                  } else insertMention(composerCandidates[mentionIndex % composerCandidates.length].name)
                                  return
                                }
                                // While browsing sent history the arrows move through history, not through the mention popup that a recalled `@member` re-opened.
                                if (composerCandidates.length > 0 && historyIndex === null && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                                  event.preventDefault()
                                  setMentionIndex((current) => (current + (event.key === 'ArrowDown' ? 1 : -1) + composerCandidates.length) % composerCandidates.length)
                                  return
                                }
                                if ((composerCandidates.length === 0 || historyIndex !== null)
                                  && (event.key === 'ArrowUp' || event.key === 'ArrowDown')
                                  && event.shiftKey !== true && event.altKey !== true && event.ctrlKey !== true && event.metaKey !== true) {
                                  const node = event.currentTarget
                                  const lines = textareaCaretLines(node)
                                  const atStart = lines.first && node.selectionStart === 0
                                  const atEnd = lines.last && node.selectionStart === node.selectionEnd && node.selectionStart === node.value.length
                                  const history = sentMessageHistory()
                                  // Inside a draft the arrows move the caret, even
                                  // inside a recalled history message. History only
                                  // advances when the caret sits at the text edge:
                                  // ArrowUp at the very start, ArrowDown at the end.
                                  const atEdge = event.key === 'ArrowUp' ? atStart : atEnd
                                  if (atEdge && history.length > 0) {
                                    event.preventDefault()
                                    if (event.key === 'ArrowUp') {
                                      const next = historyIndex === null ? 0 : Math.min(history.length - 1, historyIndex + 1)
                                      if (historyIndex === null) historyDraftRef.current = draftValueRef.current
                                      setHistoryIndex(next)
                                      updateDraft(history[next], true)
                                    } else if (historyIndex !== null) {
                                      if (historyIndex > 0) {
                                        setHistoryIndex(historyIndex - 1)
                                        updateDraft(history[historyIndex - 1], true)
                                      } else {
                                        setHistoryIndex(null)
                                        updateDraft(historyDraftRef.current, true)
                                      }
                                    }
                                    setMentionClosed(false)
                                    setMentionIndex(0)
                                    requestAnimationFrame(() => {
                                      const node = textareaRef.current
                                      if (node !== null && typeof node.setSelectionRange === 'function') node.setSelectionRange(node.value.length, node.value.length)
                                    })
                                    return
                                  }
                                }
                                if (event.key === 'Enter' && !event.shiftKey) {
                                  event.preventDefault()
                                  void send()
                                }
                              },
                            }),
                            // A single stop control keeps the composer compact no matter how many
                            // members run at once; the menu names whom each row stops.
                            runningParticipants.length === 0 ? null : h('div', {
                              ref: stopMenuRef, className: 'mc-team-stop-wrap', style: styles.stopWrap,
                            },
                            h('button', {
                              type: 'button',
                              style: Object.assign({}, styles.danger, styles.stopButton, stopMenuOpen ? styles.stopButtonOpen : undefined),
                              className: 'mc-team-stop',
                              title: t('chat.stopHint', { names: runningParticipants.map((participant) => participant.name).join(', ') }),
                              'aria-haspopup': 'menu',
                              'aria-expanded': stopMenuOpen ? 'true' : 'false',
                              disabled: isPending('stop'),
                              onClick: () => setStopMenuOpen((open) => !open),
                            },
                            `■ ${t('chat.stop')}${runningParticipants.length > 1 ? ` ${runningParticipants.length}` : ''} `,
                            h('span', { style: styles.stopCaret }, '▾')),
                            stopMenuOpen ? h('div', {
                              className: 'mc-team-stop-menu', style: styles.stopMenu, role: 'menu',
                            },
                            h('div', { style: styles.stopMenuHeader },
                              h('span', null, t('chat.stopMenuTitle', { count: runningParticipants.length })),
                              runningParticipants.length > 1 ? h('button', {
                                type: 'button', className: 'mc-team-stop-all', style: styles.stopMenuAll,
                                disabled: isPending('stop'),
                                onClick: () => {
                                  setStopMenuOpen(false)
                                  void stopMembers()
                                },
                              }, t('chat.stopAll')) : null),
                            ...runningParticipants.map((participant) => h('button', {
                              key: participant.memberId,
                              type: 'button',
                              role: 'menuitem',
                              className: 'mc-team-stop-item',
                              style: styles.stopMenuItem,
                              disabled: isPending('stop'),
                              onClick: () => void stopMembers([participant.memberId]),
                            },
                            h('span', { style: styles.stopMenuName }, participant.name),
                            h('span', { style: styles.stopMenuHint }, t('chat.stop'))))) : null),
                            h(
                              'button',
                              {
                                ref: sendButtonRef,
                                type: 'button',
                                style: styles.primary,
                                className: canResume ? 'mc-team-send mc-team-resume' : 'mc-team-send',
                                disabled: isPending('send') || (!canSend && !canResume),
                                onClick: () => {
                                  const current = (textareaRef.current?.value ?? '').trim()
                                  if (current === '' && canResume) void resumeMembers()
                                  else void send()
                                },
                              },
                              isPending('send') ? t('chat.sending') : canResume ? t('chat.resume') : t('chat.send'),
                            ),
                          ),
                          composerCandidates.length > 0
                            ? h(
                                'div',
                                { style: styles.mentionPanel, className: 'mc-team-mention-panel', role: 'listbox' },
                                composerCandidates.map((candidate, candidateIndex) => h(
                                  'button',
                                  {
                                    key: pathMode ? candidate.path : candidate.memberId,
                                    type: 'button',
                                    role: 'option',
                                    'aria-selected': candidateIndex === mentionIndex % composerCandidates.length,
                                    style: Object.assign({}, styles.mentionItem, candidateIndex === mentionIndex % composerCandidates.length ? styles.mentionItemOn : undefined),
                                    onClick: () => (pathMode ? insertPathReference(candidate.path, candidate.directory === true) : insertMention(candidate.name)),
                                  },
                                  // Path candidates must keep their case; only member mentions are uppercased.
                                  h('span', { style: styles.mentionName, className: pathMode ? undefined : 'mc-team-mention-name' }, pathMode ? `${candidate.directory ? '▸' : '·'} ${candidate.path}` : `@${candidate.name}`),
                                  h('span', { style: styles.mentionModel }, pathMode ? t('chat.pathHint') : candidate.notParticipant ? t('chat.autoJoin') : (candidate.model ?? '')),
                                )),
                              )
                            : null,
                        ),
                        recipientChip !== null || overviewItems.length > 0
                          ? h('div', { style: styles.composerOverview, className: 'mc-team-composer-overview' },
                            recipientChip,
                            overviewItems.map((item, index) => h(React.Fragment, { key: `overview-${index}` },
                              index > 0 || recipientChip !== null ? h('span', { style: styles.composerOverviewDivider }, '·') : null,
                              item,
                            )))
                          : null,
                      ),
                )
              : null,
          )
        }

        // ---- center view: task board (TasksView in tasks-view.js) ----
        function renderTasksView() {
          return h(TasksView, {
            t,
            tasks: visibleTasks,
            members,
            removedMembers: activeTeam?.removedMembers,
            mergeRequests,
            memberColor,
            selectedTaskId: taskDraft?.id ?? null,
            mobileInput,
            busy,
            hasTeam: activeTeam !== null,
            totalCount: visibleTasks.length,
            handlers: tasksViewHandlers,
          })
        }


        // ---- center view: notepad ----
        function renderNotepadView() {
          return h(NotepadView, {
            t,
            notes,
            teamId: activeTeam.id,
            onOpenDocument: docs.show,
            tasks,
            memberColor,
            busy,
            onEdit: editNote,
            onDelete: deleteNote,
            onAdd: async (text) => {
              if (activeTeam === null || activeSession === null) return false
              const result = await run(() => actions.addNotepad(activeTeam.id, activeSession.id, null, text), { key: 'notepad' })
              return result !== null
            },
            onOpenTask: (taskId) => { if (tasks.some((task) => task.id === taskId)) openTask(taskId) },
            onOpenMember: (memberId) => { if (memberId !== null && memberId !== undefined) openMemberProgress(memberId) },
          })
        }

        // ---- center view: team sessions (SessionsView in tasks-view.js) ----
        function renderSessionsView() {
          return h(SessionsView, {
            t,
            liveSessions: visibleLiveSessions,
            archivedSessions,
            activeSessionId: activeTeam?.activeSessionId ?? null,
            memberName: (memberId) => memberById.get(memberId)?.name ?? null,
            memberColor,
            workspacePathOf: sessionWorkspacePathOf,
            workspaceLabelOf: (session) => {
              if (session.workspacePath) return pathLabelOf(session.workspacePath)
              const names = sessionWorkspaceNamesOf(session)
              return names.length > 0 ? names.join(' · ') : ((workspaceById.get(session.workspaceId) ?? activeWorkspace)?.name ?? '—')
            },
            busy,
            hasTeam: activeTeam !== null,
            newSessionForm: activeTeam !== null && newSessionOpen ? renderNewSessionForm() : null,
            handlers: tasksViewHandlers,
          })
        }

        function renderExtraWorkspacePicker(primaryId, selectedIds, onChange) {
          const options = workspaces.filter((workspace) => workspace.id !== primaryId)
          if (options.length === 0) return null
          return h(
            React.Fragment,
            null,
            h('label', { style: styles.label }, t('sessions.additionalWorkspaces')),
            h(
              'div',
              { style: styles.chipRow, className: 'mc-team-session-extra-workspaces' },
              options.map((workspace) => h(
                'label',
                { key: workspace.id, style: styles.checkRow, title: workspace.path },
                h('input', {
                  type: 'checkbox',
                  checked: selectedIds.includes(workspace.id),
                  onChange: () => onChange(toggle(selectedIds, workspace.id)),
                }),
                workspace.name,
              )),
            ),
            h('div', { style: styles.fieldHint }, t('sessions.additionalWorkspacesHint')),
          )
        }

        function renderNewSessionForm() {
          return h(
            'div',
            { style: styles.inlineForm, className: 'mc-team-new-session' },
            h('input', {
              style: styles.input,
              className: 'mc-team-new-session-title',
              value: newSessionTitle,
              placeholder: t('sessions.name'),
              onChange: (event) => setNewSessionTitle(event.target.value),
            }),
            h('label', { style: styles.label }, t('sessions.primaryWorkspace')),
            renderSelect({
              value: newSessionWorkspaceId,
              className: 'mc-team-new-session-workspace',
              options: workspaces.map((workspace) => ({ value: workspace.id, label: `${workspace.name} — ${workspace.path}` })),
              disabled: workspaces.length === 0,
              onChange: (value) => {
                setNewSessionWorkspaceId(value)
                setNewSessionWorkspaceIds((current) => current.filter((id) => id !== value))
              },
            }),
            renderExtraWorkspacePicker(newSessionWorkspaceId, newSessionWorkspaceIds, setNewSessionWorkspaceIds),
            h('label', { style: styles.label }, t('sessions.customWorkspace')),
            h(PathAutocompleteInput, {
              t,
              teamId: activeTeam?.id ?? '',
              sessionId: activeSession?.id ?? '',
              value: newSessionWorkspacePath,
              placeholder: t('sessions.customWorkspacePlaceholder'),
              inputClassName: 'mc-team-new-session-custom-workspace',
              defaultPath: workspaces.find((workspace) => workspace.id === newSessionWorkspaceId)?.path ?? activeTeam?.cwd ?? '',
              onChange: setNewSessionWorkspacePath,
              onConfirm: () => { void ensureTeamWorkspace(newSessionWorkspacePath) },
            }),
            h('div', { style: styles.fieldHint }, t('sessions.customWorkspaceHint')),
            h('div', { style: styles.fieldHint }, t('sessions.createHint')),
            h('div', { style: styles.label }, t('sessions.newHint')),
            members.length === 0
              ? h('div', { style: styles.hint }, t('teams.empty'))
              : h('div', { style: styles.chipRow }, members.map((member) => h(
                  'label',
                  { key: member.id, style: styles.checkRow },
                  h('input', { type: 'checkbox', checked: newSessionParticipants.includes(member.id), onChange: () => setNewSessionParticipants((list) => toggle(list, member.id)) }),
                  h('span', { className: 'mc-team-participant-name' }, member.name),
                ))),
            h(
              'div',
              { style: styles.actions },
              h('button', {
                type: 'button',
                style: styles.primary,
                className: 'mc-team-new-session-create',
                disabled: busy || newSessionParticipants.length === 0 || (workspaces.length === 0 && newSessionWorkspacePath.trim() === ''),
                onClick: () => void createSession(),
              }, t('sessions.create')),
              h('button', { type: 'button', style: styles.button, onClick: () => setNewSessionOpen(false) }, t('members.cancel')),
            ),
          )
        }






        // The compact overlay backdrop covers only the conversation: clicks in
        // the docked left column must reach their rows (and retarget the panel).
        const [rightBackdropLeft, setRightBackdropLeft] = React.useState(0)
        React.useLayoutEffect(() => {
          if (!compact || rightCollapsed || mobileInput) return
          const root = rootRef.current
          const left = root === null ? null : root.querySelector('.mc-team-left')
          const next = root === null || left === null ? 0 : Math.max(0, Math.round(left.getBoundingClientRect().right - root.getBoundingClientRect().left))
          setRightBackdropLeft((current) => (current === next ? current : next))
        }, [compact, rightCollapsed, mobileInput, leftWidth, panelWidth])

        // ---- right panel mount: glue between TeamPage state and right-panel.js ----
        function renderRightPanel() {
          const env = {
            t, tn, activeTeam, activeSession, members, memberById, activeParticipants, tasks, sessions, workspaces,
            memberColor, persistentErrors, taskDisplayNumber, composerIsBusy, setNotice, showToast, mobile: mobileInput,
          }
          return h(RightPanel, {
            env,
            nav: rightNav,
            headExtra: rightTop.kind === 'overview' && activeSession !== null
              ? h('button', { type: 'button', style: RS.headButton, className: 'mc-team-progress-settings', title: t('session.settings'), onClick: openSessionSettings }, t('session.settingsShort'))
              : null,
            renderEntry: (entry) => {
              if (entry.kind === 'member') {
                return h(MemberPanel, {
                  env,
                  nav: rightNav,
                  entry,
                  progressData,
                  onLocateLatest: scrollToMemberLatestMessage,
                  onOpenReview: openReview,
                  onOpenNative: (participant) => void openParticipantSession(participant),
                  onOpenTask: openTask,
                  profileProps: {
                    env, nav: rightNav, drawer, setDrawer, providerField, modelField, effortField, firstModelFor, isCodexMember, openMemberJobs,
                    onDirtyChange: (memberId, dirty) => {
                      if (dirty) rightDirtyRef.current.member.set(memberId, true)
                      else rightDirtyRef.current.member.delete(memberId)
                    },
                  },
                  sessionsProps: {
                    env,
                    isCodexMember,
                    onOpenNativeId: (nativeSessionId) => {
                      captureTeamWindowPosition()
                      try {
                        const workspace = ctx.get('uiWorkspace')
                        if (workspace === null || workspace === undefined || typeof workspace.openSession !== 'function') throw new Error(t('common.offline'))
                        void workspace.openSession(nativeSessionId)
                      } catch (error) {
                        setNotice({ kind: 'error', text: errorText(error) })
                      }
                    },
                  },
                })
              }
              if (entry.kind === 'task') {
                return h(TaskEditor, {
                  key: entry.taskId ?? 'new',
                  env,
                  // Render only the draft that belongs to this entry; a stale one
                  // is replaced by the stack effect on the next commit.
                  draft: taskDraft !== null && (entry.taskId === null ? taskDraft.id === null : taskDraft.id === entry.taskId) ? taskDraft : null,
                  pending: rightPending,
                  descriptionLimit: data?.taskDescriptionLimit ?? 8000,
                  descriptionLoading: entry.taskId !== null && (!selectedTaskLoaded || selectedTask?.id !== entry.taskId),
                  onPatch: patchTaskDraft, onSave: saveTask, onDelete: deleteSelectedTask,
                  onReadSummary: (taskId, summaryId) => void run(() => actions.markSummaryRead(activeTeam.id, taskId, summaryId), { key: `summary:${taskId}` }),
                  onOpenMember: (memberId) => openMemberProgress(memberId),
                })
              }
              if (entry.kind === 'session') {
                return h(SessionEditor, {
                  env, sessionEdit, setSessionEdit, pending: rightPending,
                  onSave: saveSession, onArchive: archiveActiveSessionFromEditor, onDelete: deleteSession,
                })
              }
              if (entry.kind === 'team') {
                return h(TeamEditor, {
                  env, teamName, setTeamName, workspaceForm, nativeWorkspaces, pending: rightPending,
                  onSave: saveTeam, onDelete: deleteTeam,
                  ws: { openAdd: openWorkspaceAdd, openEdit: openWorkspaceEdit, makeActive: makeWorkspaceActive, remove: removeWorkspaceEntry, applyNative: applyNativeWorkspace, save: saveWorkspaceForm, close: closeWorkspaceForm },
                  path: {
                    t, open: workspacePathOpen, setOpen: setWorkspacePathOpen, entries: workspacePathEntries, index: workspacePathIndex, setIndex: setWorkspacePathIndex,
                    matchPrefix: workspacePathMatchPrefix, schedule: scheduleWorkspacePathSuggestions, choose: chooseWorkspacePath, patchForm: patchWorkspaceForm,
                  },
                })
              }
              return h(RightOverview, {
                env,
                progressData,
                onOpenMember: (memberId) => openMemberProgress(memberId),
                onOpenSupervisor: openSupervisor,
              })
            },
          })
        }

        const visibleTasks = taskUndo.hiddenKeys.size === 0 ? tasks : tasks.filter((task) => !taskUndo.hiddenKeys.has(task.id))
        const visibleLiveSessions = taskUndo.hiddenKeys.size === 0 ? liveSessions : liveSessions.filter((session) => !taskUndo.hiddenKeys.has(`session:${session.id}`))
        const tasksViewHandlers = useLatestHandlers({
          openTask: (taskId) => openTask(taskId),
          openCreateTask: (status, assigneeId) => {
            openCreateTask(status)
            if (assigneeId) patchTaskDraft({ assigneeId })
          },
          moveTask: (task, patch) => void moveTask(task, patch),
          confirmTasks: (list) => void confirmTasksDone(list),
          openSourceMessage: (task) => void openSearchResult({ sessionId: task.sessionId, messageId: task.sourceMessageId, threadId: null }),
          refreshMergeRequest: (mr) => void refreshMergeRequest(mr),
          openNewSessionForm: () => openNewSessionForm(),
          selectTeamSession: (sessionId) => selectTeamSession(sessionId),
          openSessionChat: (sessionId) => openSessionChat(sessionId),
          archiveTeamSession: (sessionId) => void archiveTeamSession(sessionId),
          unarchiveTeamSession: (sessionId) => void unarchiveTeamSession(sessionId),
        })
        function renderMemberActionConfirm() {
          const pending = memberActionConfirm
          if (pending === null) return null
          const removingSession = pending.kind === 'removeSession'
          return h(
            'div',
            { style: styles.approvalBackdrop, className: 'mc-team-member-action-backdrop', onClick: () => setMemberActionConfirm(null) },
            h(
              'div',
              { style: styles.approvalDialog, className: 'mc-team-member-action-dialog', role: 'alertdialog', 'aria-modal': 'true', onClick: (event) => event.stopPropagation() },
              h('div', { style: styles.approvalDialogHead }, h('span', null, removingSession ? t('members.removeSession') : t('members.delete'))),
              h('div', { style: styles.approvalDialogBody }, removingSession
                ? t('members.removeSessionConfirm', { name: pending.member.name })
                : t('members.deleteConfirm', { name: pending.member.name })),
              h(
                'div',
                { style: styles.approvalDialogActions },
                h('button', { type: 'button', style: styles.button, className: 'mc-team-member-action-cancel', onClick: () => setMemberActionConfirm(null) }, t('members.cancel')),
                h('button', { type: 'button', style: Object.assign({}, styles.danger, { background: T.error, color: '#fff' }), className: 'mc-team-member-action-confirm', onClick: () => void confirmMemberAction() }, removingSession ? t('members.removeSession') : t('members.delete')),
              ),
            ),
          )
        }

        function renderDeleteConfirm() {
          const { task, mr } = deleteConfirm
          const prefix = mr ? 'mc-team-mr-delete' : 'mc-team-task-delete'
          const title = t(mr ? 'mrs.delete' : 'tasks.deleteConfirmTitle')
          const cancel = () => setDeleteConfirm(null)
          const badge = mr ? mergeRequestBadge(mr) : null
          let project = ''
          if (mr) {
            try { project = new URL(mr.url).pathname.replace(/^\//, '').replace(/\/(?:(?:-\/)?merge_requests|pull)\/.*$/, '') } catch {}
          }
          return h(
            'div',
            { style: styles.approvalBackdrop, className: `${prefix}-backdrop`, onClick: cancel },
            h(
              'div',
              { style: styles.approvalDialog, className: `${prefix}-dialog`, role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title, 'aria-describedby': `${prefix}-body`, onClick: (event) => event.stopPropagation() },
              h('div', { style: styles.approvalDialogHead }, title),
              h('div', { style: styles.approvalDialogBody, id: `${prefix}-body` },
                mr ? h('strong', { style: { overflowWrap: 'anywhere' } }, [project, badge, mr.title].filter(Boolean).join(' ')) : null,
                mr ? t('mrs.deleteConfirm') : t('tasks.deleteConfirmBody', { n: taskDisplayNumber(task), title: task.title }),
              ),
              h(
                'div',
                { style: styles.approvalDialogActions },
                h('button', { type: 'button', autoFocus: true, style: styles.button, className: `${prefix}-cancel`, onClick: cancel }, t('members.cancel')),
                h('button', { type: 'button', style: Object.assign({}, styles.danger, { background: T.error, color: '#fff' }), className: `${prefix}-confirm`, onClick: () => void confirmDelete() }, t(mr ? 'mrs.delete' : 'tasks.delete')),
              ),
            ),
          )
        }

        const leftNavHandlers = useLatestHandlers({
          setActiveTeam: (teamId) => {
            rightNav.resetToRoot()
            void run(() => actions.setActiveTeam(teamId), { key: 'setActiveTeam' })
          },
          renameTeam: async (teamId, name) => (await run(() => actions.renameTeam(teamId, name), { key: `renameTeam:${teamId}` })) !== null,
          openTeamSettings: () => openTeamSettings(),
          toggleNewTeam: () => setNewTeamOpen((value) => !value),
          // The drawer closes from a capture-phase handler; React would flush
          // that update before the row's own click runs and unmount the row.
          closeMobile: () => setTimeout(() => setMobileDrawer(null), 0),
          openMember: (memberId) => openMemberProgress(memberId),
          editMember: (member) => selectMember(member.id),
          toggleMemberSession: (member) => void toggleMemberSession(member),
          removeMemberFromTeam: (member) => void removeMemberFromTeam(member),
          openMemberNativeSession: (member) => void openMemberNativeSession(member),
          openMemberJobs: (member) => openMemberJobs(member),
          openMemberError: (member) => {
            acknowledgeMemberError(activeTeam.id, member.id, String(member.lastError ?? ''))
            const historical = [...flatMessages].reverse().find((message) => message.role === 'system' && message.error === true && message.memberId === member.id)
            setErrorDialog({ name: member.name, text: member.lastError || historical?.text || t('members.errorEmpty') })
          },
          reorderMember: (draggedId, targetId) => void reorderMember(draggedId, targetId),
          probeAllMembers: () => void probeAllMembers(),
          toggleAddMember: () => setAddMemberOpen((value) => !value),
          openTask: (taskId) => openTask(taskId),
          openCreateTask: (status) => openCreateTask(status),
          toggleTaskCompletion: (task) => void toggleTaskCompletion(task),
          moveTask,
          deleteTask: (task) => void deleteTaskQuick(task),
          selectSession: (sessionId) => selectSession(sessionId),
          openSessionSettingsFor: (sessionId) => void openSessionSettingsFor(sessionId),
          unarchiveTeamSession: (sessionId) => void unarchiveTeamSession(sessionId),
          openNewSessionForm: () => openNewSessionForm(),
          refreshMergeRequest: (mr) => void refreshMergeRequest(mr),
          markMergeRequestMerged: (mr) => void markMergeRequestMerged(mr),
          deleteMergeRequest: (mr) => {
            if (activeTeam && !isPending(`mr:${mr.id}`)) setDeleteConfirm({ teamId: activeTeam.id, mr })
          },
          openApprovalDetail: (approvalId) => setApprovalDetailId(approvalId),
          respondApproval: (approval, outcome) => void respondApproval(approval, outcome),
          updateQuestionDraft: (pendingId, questionId, patch) => updateQuestionDraft(pendingId, questionId, patch),
          submitQuestion: (pending) => void submitQuestion(pending),
        })

        return h(
          'div',
          { ref: rootRef, style: styles.root, className: 'mc-team-root', 'data-view': view, 'data-mobile': mobileInput ? 'true' : 'false' },
          (!mobileInput || mobileDrawer) ? h(LeftNav, {
            pendingOnly: mobileInput && mobileDrawer === 'pending',
            t,
            teams,
            activeTeam,
            members,
            tasks: visibleTasks,
            liveSessions: visibleLiveSessions,
            archivedSessions,
            activeSessionId: activeSession?.id ?? null,
            sessionHighlight: view === 'chat' && selectedMember === null && !showTeamSettings,
            mergeRequests,
            notifications: arrayOf(activeTeam?.notifications?.items),
            approvals,
            questions,
            activeMemberId: selectedMemberId ?? progressDetail?.memberId ?? null,
            selectedTaskId: taskDraft?.id ?? null,
            persistentErrors,
            completionMarks,
            memberColor,
            effortFor,
            isCodexMember,
            mobileInput,
            width: leftWidth,
            style: compact ? styles.leftCompact : undefined,
            busy,
            probeRunning: activeTeam?.supervisor?.probeRunning === true,
            mrCheckingIds,
            lastActiveAt: (memberId) => activeParticipants.find((participant) => participant.memberId === memberId)?.lastAt ?? 0,
            newTeamForm: newTeamOpen
              ? h(
                  'div',
                  { style: styles.form, className: 'mc-team-new-team-form' },
                  h('input', { style: styles.input, className: 'mc-team-new-team-name', value: newTeam.name, placeholder: t('teams.name'), onChange: (event) => setNewTeam({ ...newTeam, name: event.target.value }) }),
                  h('input', { style: styles.input, className: 'mc-team-new-team-cwd', value: newTeam.cwd, placeholder: t('teams.cwd'), onChange: (event) => setNewTeam({ ...newTeam, cwd: event.target.value }) }),
                  h('label', { style: styles.label }, t('teams.initialMembers')),
                  h('input', {
                    style: styles.input, className: 'mc-team-new-team-members', value: newTeam.members,
                    'aria-label': t('teams.initialMembers'), placeholder: t('teams.membersExample'),
                    onChange: (event) => setNewTeam({ ...newTeam, members: event.target.value }),
                  }),
                  initialMembers.length > 0 ? h('label', { style: styles.label }, t('teams.initialLeader')) : null,
                  initialMembers.length > 0 ? h('select', {
                    style: styles.input, className: 'mc-team-new-team-leader', value: initialLeader,
                    'aria-label': t('teams.initialLeader'), onChange: (event) => setNewTeam({ ...newTeam, leader: event.target.value }),
                  }, h('option', { value: '' }, t('teams.firstMember')),
                  initialMembers.map((name, index) => h('option', { key: index, value: name, disabled: !name || isSecurityReviewer({ name }) }, name))) : null,
                  h('div', { style: styles.actions }, h('button', { type: 'button', style: styles.primary, className: 'mc-team-new-team-create', disabled: busy, onClick: () => void createTeam() }, t('teams.create')), h('button', { type: 'button', style: styles.button, onClick: () => setNewTeamOpen(false) }, t('members.cancel'))),
                )
              : null,
            addMemberForm: activeTeam !== null && addMemberOpen
              ? h(
                  'div',
                  { style: styles.form, className: 'mc-team-add-member' },
                  h('div', { style: styles.label }, t('members.addTitle')),
                  h('input', { style: styles.input, className: 'mc-team-add-member-name', value: addMember.name, placeholder: t('members.name'), onChange: (event) => setAddMember(Object.assign({}, addMember, { name: event.target.value })) }),
                  providerField(addMember.provider, (value) => setAddMember(Object.assign({}, addMember, { provider: value, model: firstModelFor(value), reasoningEffort: '' })), 'mc-team-provider'),
                  modelField(addMember.provider, addMember.model, (value) => setAddMember(Object.assign({}, addMember, { model: value, reasoningEffort: '' })), 'mc-team-model'),
                  String(addMember.provider).toLowerCase() === 'codex' ? null : h('label', { style: styles.label }, t('members.effort')),
                  String(addMember.provider).toLowerCase() === 'codex' ? null : effortField(addMember.provider, addMember.model, addMember.reasoningEffort, (value) => setAddMember(Object.assign({}, addMember, { reasoningEffort: value })), 'mc-team-effort'),
                  h('textarea', { style: Object.assign({}, styles.textarea, { minHeight: 56 }), value: addMember.prompt, placeholder: t('members.prompt'), onChange: (event) => setAddMember(Object.assign({}, addMember, { prompt: event.target.value })) }),
                  h('div', { style: styles.actions }, h('button', { type: 'button', style: styles.primary, className: 'mc-team-add-member-create', disabled: busy, onClick: () => void addNewMember() }, t('teams.create')), h('button', { type: 'button', style: styles.button, onClick: () => setAddMemberOpen(false) }, t('members.cancel'))),
                )
              : null,
            questionDraft,
            questionAnswerable,
            handlers: leftNavHandlers,
          }) : null,
          taskUndo.element,
          renderPanelSplitter('left'),
          mobileInput && mobileDrawer
            ? h('div', { style: styles.mobileLeftBackdrop, className: 'mc-team-mobile-backdrop', onClick: () => setMobileDrawer(null) })
            : null,
          h(
            'main',
            { style: styles.center, className: 'mc-team-center' },
            renderCenterHeader(),
            renderMobilePending(),
            state.error !== null && state.data !== null ? h('div', { style: styles.notice, className: 'mc-team-notice-error' }, state.error) : null,
            notice !== null
              ? h('div', { style: Object.assign({}, styles.notice, notice.kind === 'error' ? { color: T.error } : null), className: `mc-team-notice mc-team-notice-${notice.kind}` },
                h('span', null, notice.text),
                retryDraft !== null && retryDraft.key === draftKey ? h('button', { type: 'button', style: Object.assign({}, styles.tiny, { marginLeft: 8 }), className: 'mc-team-retry-draft', onClick: restoreRetryDraft }, t('chat.restoreDraft')) : null,
              )
              : null,
            toast !== null ? h('div', { style: styles.toast, className: 'mc-team-toast', role: 'status' }, toast) : null,
            view === 'threads'
              ? renderThreadList({ standalone: true })
              : view === 'tasks'
                ? renderTasksView()
                : view === 'notepad'
                  ? renderNotepadView()
                  : view === 'sessions'
                  ? renderSessionsView()
                  : renderChatView(),
          ),
          rightCollapsed || compact
            ? null
            : renderPanelSplitter('right'),
          compact && !rightCollapsed && !mobileInput
            ? h('div', { style: Object.assign({}, styles.rightOverlayBackdrop, { left: rightBackdropLeft }), className: 'mc-team-right-backdrop', onClick: () => setRightCollapsed(true) })
            : null,
          rightCollapsed
            ? null
            : h(
                'aside',
                {
                  style: Object.assign(
                    {},
                    styles.right,
                    compact ? styles.rightCompact : undefined,
                    compact ? styles.rightOverlay : undefined,
                    rightView === 'progress' ? styles.rightProgress : undefined,
                    { width: compact ? 360 : rightWidth, minWidth: 0, flexShrink: 0, overflow: 'hidden' },
                    // Phones: a full-screen sheet with its own ← ✕ header.
                    mobileInput ? { position: 'absolute', inset: 0, zIndex: 40, width: '100%', maxWidth: '100%', minWidth: 0, borderLeft: 0, boxShadow: 'none' } : undefined,
                  ),
                  className: `mc-team-right${rightView === 'progress' ? ' mc-team-right-progress' : ''}${mobileInput ? ' is-mobile-sheet' : ''}`,
                },
                renderRightPanel(),
              ),
          terminalOpen ? renderTerminalDrawer() : null,
          contextTargetId !== null ? renderContextPopover() : null,
          errorDialog !== null ? renderErrorDialog() : null,
          searchOpen ? renderSearchDialog() : null,
          jobsDialog !== null ? renderJobsDialog() : null,
          supervisorOpen ? renderSupervisorDialog() : null,
          approvalDetail !== null ? renderApprovalDialog() : null,
          memberActionConfirm !== null ? renderMemberActionConfirm() : null,
          deleteConfirm !== null ? renderDeleteConfirm() : null,
          h(DocsPanel, {
            docs, documents, onReorder: docsOrder.move, mobile: mobileInput, viewportWidth: windowWidth, viewportHeight: windowHeight,
            onOpenNotepad: () => { docs.hide(); switchView('notepad') },
          }),
          noteSelection !== null
            ? h('div', {
                ref: noteBarRef,
                style: Object.assign({}, {
                  position: 'fixed',
                  left: Math.max(8, Math.min(noteBarPos?.left ?? 24, (typeof window === 'undefined' ? 1520 : window.innerWidth) - noteSelection.size.width - 8)),
                  top: Math.max(8, Math.min(noteBarPos?.top ?? 120, (typeof window === 'undefined' ? 900 : window.innerHeight) - noteSelection.size.height - 8)),
                  zIndex: 90,
                  width: noteSelection.size.width,
                  height: noteSelection.size.height,
                  minWidth: 360, minHeight: 180,
                  maxWidth: 'calc(100vw - 16px)', maxHeight: 'calc(100vh - 16px)',
                  resize: 'both', overflow: 'hidden',
                  display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 9px',
                  borderRadius: 9, border: `1px solid ${T.borderStrong}`, background: T.bg,
                  boxShadow: '0 8px 24px rgba(0,0,0,0.24)', boxSizing: 'border-box',
                }),
                className: 'mc-team-note-selection-bar',
              },
              noteSelection.whole === true
                ? h('div', { style: { fontSize: 10.5, color: T.faint, flexShrink: 0 } }, t('notepad.wholeMessageHint'))
                : null,
              h('textarea', {
                style: Object.assign({}, styles.textarea, { flex: '1 1 auto', minHeight: 100, resize: 'none', fontSize: 12 }),
                className: 'mc-team-note-selection-text',
                value: noteSelection.text,
                onChange: (event) => setNoteSelection(Object.assign({}, noteSelection, { text: event.target.value })),
                onKeyDown: (event) => { if (event.key === 'Escape') closeNoteSelection() },
              }),
              h('div', { style: { display: 'flex', gap: 6, justifyContent: 'flex-end', flexShrink: 0 } },
                h('button', { type: 'button', style: styles.tiny, className: 'mc-team-note-selection-cancel', onClick: closeNoteSelection }, t('members.cancel')),
                h('button', { type: 'button', style: styles.primary, className: 'mc-team-note-selection-add', onClick: () => void addNoteFromItem(noteSelection.item, noteSelection.text) }, t('notepad.addSelection'))))
            : null,
          mobileActionItem !== null ? renderMobileMessageActions() : null,
        )
      }
