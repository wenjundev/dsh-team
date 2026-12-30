      // ---- center views: task board and team sessions ----

      const TASK_BOARD_ORDER = ['doing', 'review', 'todo', 'blocked', 'done']
      const TASK_UNASSIGNED = '__unassigned'
      const UNDO_DELAY_MS = 5000

      const boardStyles = {
        toolbar: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', borderBottom: `1px solid ${T.border}`, flexShrink: 0, flexWrap: 'wrap', rowGap: 6 },
        toolbarTitle: { fontSize: 13, fontWeight: 700 },
        count: { fontSize: 10, fontWeight: 650, color: T.muted, background: T.layer2, borderRadius: 999, padding: '0 6px', lineHeight: '16px', flexShrink: 0 },
        segment: { display: 'inline-flex', gap: 2, padding: 2, borderRadius: 7, background: T.layer2 },
        segmentButton: { border: 0, background: 'transparent', color: T.muted, borderRadius: 5, padding: '0 10px', height: 24, fontSize: 12, fontWeight: 600, cursor: 'pointer', font: 'inherit' },
        segmentButtonOn: { background: T.bg, color: T.text, boxShadow: '0 1px 2px rgba(0,0,0,0.08)' },
        toggle: { display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, color: T.muted, cursor: 'pointer', userSelect: 'none' },
        primary: { border: `1px solid ${T.brand}`, background: T.brand, color: T.onBrand, borderRadius: 6, padding: '0 12px', height: 28, fontSize: 12, fontWeight: 600, cursor: 'pointer', font: 'inherit' },
        ghost: { border: 0, background: 'transparent', color: T.muted, borderRadius: 5, minWidth: 24, height: 24, padding: '0 6px', fontSize: 13, lineHeight: 1, cursor: 'pointer', font: 'inherit', flexShrink: 0 },
        confirmAll: { border: `1px solid color-mix(in srgb, ${T.green} 45%, transparent)`, background: `color-mix(in srgb, ${T.green} 8%, ${T.bg})`, color: T.green, borderRadius: 6, padding: '0 8px', minHeight: 26, fontSize: 12, fontWeight: 650, cursor: 'pointer', font: 'inherit', flexShrink: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
        board: { flex: 1, minHeight: 0, display: 'grid', gridTemplateRows: 'minmax(0, 1fr)', gap: 8, padding: '10px 12px 12px', overflowX: 'auto', overflowY: 'hidden' },
        column: { display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, background: T.layer, border: `1px solid ${T.border}`, borderRadius: 10, overflow: 'hidden' },
        columnHead: { display: 'flex', alignItems: 'center', gap: 6, minHeight: 36, boxSizing: 'border-box', padding: '0 8px 0 10px', borderBottom: `1px solid ${T.border}`, flexShrink: 0 },
        columnTitle: { fontSize: 12, fontWeight: 700, color: T.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 24, flexShrink: 0, maxWidth: '100%' },
        columnBody: { flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', padding: 8, display: 'flex', flexDirection: 'column', gap: 8, transition: 'background-color .12s, outline-color .12s', outline: '1px dashed transparent', outlineOffset: -3 },
        columnBodyDrop: { background: `color-mix(in srgb, ${T.blue} 9%, transparent)`, outlineColor: `color-mix(in srgb, ${T.blue} 55%, transparent)` },
        empty: { padding: '14px 6px', fontSize: 11, color: T.faint, textAlign: 'center', lineHeight: 1.5 },
        // Mobile: one scrolling list grouped by status or member.
        list: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '8px 10px 16px', display: 'flex', flexDirection: 'column', gap: 8 },
        listHead: { display: 'flex', alignItems: 'center', gap: 6, minHeight: 36, padding: '4px 2px 0', position: 'sticky', top: -8, zIndex: 1, background: T.bg },
        card: { border: `1px solid ${T.border}`, background: T.bg, borderRadius: 8, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6, cursor: 'pointer', flexShrink: 0, outline: 'none' },
        cardOn: { borderColor: T.blue, boxShadow: `0 0 0 1px color-mix(in srgb, ${T.blue} 45%, transparent)` },
        cardDragging: { opacity: 0.45 },
        cardTop: { display: 'flex', gap: 6, alignItems: 'baseline', minWidth: 0 },
        cardNumber: { color: T.blue, fontWeight: 700, fontSize: 11, flexShrink: 0 },
        cardTitle: { fontSize: 12.5, lineHeight: 1.45, color: T.text, fontWeight: 600, wordBreak: 'break-word', minWidth: 0, overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical' },
        cardMeta: { display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center', minWidth: 0 },
        chip: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, padding: '0 6px 0 2px', borderRadius: 999, border: `1px solid ${T.border}`, color: T.muted, maxWidth: '100%', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', lineHeight: '18px' },
        chipPlain: { padding: '0 6px' },
        avatarTiny: { width: 14, height: 14, borderRadius: '50%', flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: 7.5, fontWeight: 700 },
        priority: { fontSize: 11, padding: '0 6px', borderRadius: 999, border: '1px solid', flexShrink: 0, lineHeight: '18px' },
        mr: { fontSize: 11, padding: '0 6px', borderRadius: 999, border: '1px solid', flexShrink: 0, lineHeight: '18px', textDecoration: 'none', whiteSpace: 'nowrap' },
        update: { display: 'flex', alignItems: 'baseline', gap: 5, minWidth: 0, fontSize: 11, color: T.faint, lineHeight: 1.45 },
        updateText: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: T.muted },
        updateTime: { flexShrink: 0, marginLeft: 'auto' },
        source: { border: 0, background: 'transparent', color: T.blue, padding: 0, fontSize: 11, cursor: 'pointer', font: 'inherit', flexShrink: 0 },
        // Undo toast for delayed deletes.
        undoStack: { position: 'absolute', left: '50%', bottom: 84, transform: 'translateX(-50%)', zIndex: 95, display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center', maxWidth: '92%' },
        undoToast: { display: 'flex', alignItems: 'center', gap: 12, padding: '6px 6px 6px 14px', borderRadius: 8, background: 'rgba(20,22,28,0.94)', color: '#fff', fontSize: 12, boxShadow: '0 10px 28px rgba(0,0,0,0.28)' },
        undoButton: { border: 0, background: 'transparent', color: '#8fb3ff', fontWeight: 700, fontSize: 12, padding: '0 10px', minHeight: 28, cursor: 'pointer', font: 'inherit' },
        // Team session cards.
        sessionList: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 8 },
        sessionCard: { border: `1px solid ${T.border}`, background: T.layer, borderRadius: 10, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8, cursor: 'pointer' },
        sessionCardOn: { borderColor: `color-mix(in srgb, ${T.blue} 55%, transparent)`, background: `color-mix(in srgb, ${T.blue} 7%, ${T.bg})` },
        sessionHead: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 },
        sessionTitle: { fontSize: 13, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
        sessionMeta: { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', fontSize: 11, color: T.muted },
        sessionBadge: { fontSize: 11, padding: '0 7px', borderRadius: 999, border: `1px solid ${T.border}`, color: T.muted, lineHeight: '18px', flexShrink: 0 },
        sessionActive: { fontSize: 11, fontWeight: 700, borderRadius: 999, padding: '0 7px', lineHeight: '18px', color: T.green, border: `1px solid color-mix(in srgb, ${T.green} 45%, transparent)`, background: `color-mix(in srgb, ${T.green} 10%, transparent)` },
        sessionButton: { border: `1px solid ${T.borderStrong}`, background: T.layer2, color: T.text, borderRadius: 6, padding: '0 9px', height: 24, fontSize: 11.5, cursor: 'pointer', font: 'inherit', flexShrink: 0 },
        participants: { display: 'flex', flexWrap: 'wrap', gap: 5 },
        participant: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, borderRadius: 999, border: `1px solid ${T.border}`, background: T.bg, padding: '1px 8px 1px 3px', color: T.muted },
        archivedHead: { display: 'flex', alignItems: 'center', gap: 6, minHeight: 32, padding: '6px 2px 0', marginTop: 4, fontSize: 12, fontWeight: 700, color: T.muted, cursor: 'pointer', border: 0, borderTop: `1px solid ${T.border}`, background: 'transparent', font: 'inherit', textAlign: 'left' },
      }

      const BOARD_CSS = [
        '.mc-team-task-card:hover { border-color: var(--dsw-alias-border-l2, rgba(0,0,0,0.16)); }',
        '.mc-team-task-card:focus-visible { outline: 2px solid color-mix(in srgb, #4176e6 55%, transparent); outline-offset: 1px; }',
        '.mc-team-task-source:hover, .mc-team-task-mr:hover { text-decoration: underline; }',
        '@media (max-width: 640px) {',
        ' .mc-team-task-toolbar button, .mc-team-session-toolbar button, .mc-team-session-card button, .mc-team-task-group-toggle button { min-height: 36px !important; }',
        ' .mc-team-task-add, .mc-team-task-confirm-all, .mc-team-task-source { min-height: 36px !important; min-width: 36px !important; }',
        '}',
      ].join('\n')

      /**
       * Delayed commits with an undo toast, replacing blocking confirm dialogs.
       * Keys stay hidden from the moment they are scheduled until the commit
       * settles: the toast (and undo) disappears once the request is sent, and
       * the row comes back only when `commit()` resolves to false (failed).
       * Leaving the page commits whatever is still waiting.
       */
      function useUndoQueue(t) {
        const [items, setItems] = React.useState([])
        const timers = React.useRef(new Map())
        const commits = React.useRef(new Map())
        const mountedRef = React.useRef(true)
        const drop = (key) => {
          if (mountedRef.current) setItems((current) => current.filter((item) => item.key !== key))
        }
        const undo = (key) => {
          const timer = timers.current.get(key)
          if (timer === undefined) return
          clearTimeout(timer)
          timers.current.delete(key)
          commits.current.delete(key)
          drop(key)
        }
        const commitNow = (key) => {
          timers.current.delete(key)
          const commit = commits.current.get(key)
          commits.current.delete(key)
          if (mountedRef.current) setItems((current) => current.map((item) => (item.key === key ? Object.assign({}, item, { committing: true }) : item)))
          Promise.resolve(typeof commit === 'function' ? commit() : true)
            .catch(() => false)
            // On success the snapshot no longer has the row; on failure it reappears.
            .then(() => drop(key))
        }
        React.useEffect(() => {
          mountedRef.current = true
          return () => {
            mountedRef.current = false
            for (const [key, timer] of timers.current) {
              clearTimeout(timer)
              commits.current.get(key)?.()
            }
            timers.current.clear()
            commits.current.clear()
          }
        }, [])
        const schedule = (key, label, commit) => {
          if (timers.current.has(key) || items.some((item) => item.key === key)) return
          commits.current.set(key, commit)
          timers.current.set(key, setTimeout(() => commitNow(key), UNDO_DELAY_MS))
          setItems((current) => [...current, { key, label, committing: false }])
        }
        const hiddenKeys = new Set(items.map((item) => item.key))
        const waiting = items.filter((item) => !item.committing)
        const element = waiting.length === 0 ? null : h(
          'div',
          { style: boardStyles.undoStack, className: 'mc-team-undo-stack' },
          waiting.map((item) => h(
            'div',
            { key: item.key, style: boardStyles.undoToast, className: 'mc-team-undo-toast', role: 'status' },
            h('span', null, item.label),
            h('button', { type: 'button', style: boardStyles.undoButton, className: 'mc-team-undo', onClick: () => undo(item.key) }, t('common.undo')),
          )),
        )
        return { schedule, hiddenKeys, element }
      }

      function taskSortKey(task) {
        const index = TASK_BOARD_ORDER.indexOf(task.status)
        return index < 0 ? TASK_BOARD_ORDER.length : index
      }

      const TaskCard = React.memo(function TaskCard(props) {
        const { task, number, assignee, assigneeColor, collaborators, memberColor, formerName, actorName, mrs, mode, selected, dragging, draggable, t, handlers } = props
        const priority = TASK_PRIORITIES.includes(task.priority) ? task.priority : 'normal'
        const priorityColor = taskPriorityColor(priority)
        const last = task.lastUpdate !== null && typeof task.lastUpdate === 'object' ? task.lastUpdate : null
        const lastText = typeof last?.text === 'string' ? last.text.trim() : ''
        const lastAt = Number.isFinite(last?.at) ? last.at : task.updatedAt
        const hasSource = typeof task.sourceMessageId === 'string' && task.sourceMessageId !== '' && typeof task.sessionId === 'string' && task.sessionId !== ''
        const updateParts = [
          hasSource
            ? h('button', {
                key: 'source',
                type: 'button',
                style: boardStyles.source,
                className: 'mc-team-task-source',
                title: t('tasks.sourceMessageHint'),
                onClick: (event) => { event.stopPropagation(); handlers.openSourceMessage(task) },
              }, `↩ ${t('tasks.sourceMessage')}`)
            : null,
          lastAt ? h('span', { key: 'time', style: boardStyles.updateTime, title: t('tasks.updatedLine', { time: formatDateTime(lastAt) }) }, formatDateTime(lastAt)) : null,
        ]
        return h(
          'div',
          {
            className: `mc-team-task-card${selected ? ' is-selected' : ''}${dragging ? ' is-dragging' : ''}`,
            style: Object.assign({}, boardStyles.card, selected ? boardStyles.cardOn : undefined, dragging ? boardStyles.cardDragging : undefined),
            role: 'button',
            tabIndex: 0,
            draggable,
            'data-task-id': task.id,
            'data-status': task.status,
            onDragStart: (event) => handlers.cardDragStart(task.id, event),
            onDragEnd: () => handlers.cardDragEnd(),
            onClick: (event) => {
              if (event.target.closest('a, button') !== null) return
              handlers.cardClick(task.id)
            },
            onKeyDown: (event) => {
              if (event.target !== event.currentTarget) return
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              handlers.openTask(task.id)
            },
          },
          h(
            'div',
            { style: boardStyles.cardTop },
            h('span', { style: boardStyles.cardNumber, className: 'mc-team-task-number' }, `#${number}`),
            h('div', { style: boardStyles.cardTitle, title: task.title }, task.title),
            h(SummaryBadge, { summary: task.leadSummary, t }),
          ),
          h(
            'div',
            { style: boardStyles.cardMeta },
            mode === 'member'
              ? h('span', { style: Object.assign({}, boardStyles.chip, boardStyles.chipPlain, { color: taskStatusColor(task.status), borderColor: `color-mix(in srgb, ${taskStatusColor(task.status)} 45%, transparent)` }), className: 'mc-team-task-status-chip' }, t(`tasks.status.${task.status}`))
              : assignee !== null
                ? h(
                    'span',
                    { style: boardStyles.chip, className: 'mc-team-task-assignee', title: assignee.name },
                    h('span', { style: Object.assign({}, boardStyles.avatarTiny, { background: assigneeColor }) }, initialOf(assignee.name)),
                    assignee.name,
                    (Array.isArray(collaborators) ? collaborators : []).map((member) => h('span', { key: member.id, style: Object.assign({}, boardStyles.avatarTiny, { background: memberColor(member), opacity: 0.8, marginLeft: 3 }), className: 'mc-team-task-collaborator', title: member.name }, initialOf(member.name))),
                  )
                : formerName
                  ? h('span', { style: Object.assign({}, boardStyles.chip, boardStyles.chipPlain, { textDecoration: 'line-through', color: T.faint }), className: 'mc-team-task-assignee is-removed', title: formerName }, formerName)
                  : null,
            priority === 'normal' ? null : h('span', { style: Object.assign({}, boardStyles.priority, { color: priorityColor, borderColor: `color-mix(in srgb, ${priorityColor} 55%, transparent)` }), className: 'mc-team-task-priority-badge' }, t(`tasks.priority.${priority}`)),
            mrs.map((mr) => {
              const merged = mr.status === 'merged'
              const color = merged ? T.muted : mr.status === 'closed' ? T.faint : T.green
              const label = merged ? t('mrs.merged') : mr.status === 'closed' ? t('mrs.closed') : t('mrs.open')
              const mrBadge = mergeRequestBadge(mr)
              return h('a', {
                key: mr.id,
                href: mr.url,
                target: '_blank',
                rel: 'noreferrer',
                className: 'mc-team-task-mr',
                style: Object.assign({}, boardStyles.mr, { color, borderColor: `color-mix(in srgb, ${color} 45%, transparent)` }),
                title: mr.title,
                onClick: () => handlers.refreshMergeRequest(mr),
              }, `${mrBadge === null ? 'MR' : mrBadge} ${label}`)
            }),
            // Without a last-update text the source link and time join this row.
            lastText === '' ? h('span', { style: { flex: 1 } }) : null,
            lastText === '' ? updateParts : null,
          ),
          lastText === '' ? null : h('div', { style: boardStyles.update, className: 'mc-team-task-update' }, h('span', { style: boardStyles.updateText, title: `${actorName ? `${actorName}: ` : ''}${lastText}` }, actorName ? h('b', { style: { fontWeight: 650 } }, `${actorName} `) : null, lastText), updateParts),
        )
      })

      /**
       * Task board. "By status" shows the five status columns; "by member" shows
       * one lane per member plus unassigned, and dropping a card on a lane
       * reassigns it. Phones get the same groups as one scrolling list.
       */
      function TasksView(props) {
        const { t, tasks, members, removedMembers, mergeRequests, memberColor, selectedTaskId, mobileInput, busy, hasTeam, totalCount, handlers } = props
        const [mode, setMode] = React.useState(() => {
          try { return window.localStorage?.getItem('dsh-team:task-board-group') === 'member' ? 'member' : 'status' } catch { return 'status' }
        })
        const [showDone, setShowDone] = React.useState(() => {
          try { return window.localStorage?.getItem('dsh-team:task-board-show-done') === '1' } catch { return false }
        })
        const [draggingTaskId, setDraggingTaskId] = React.useState(null)
        const [dropTarget, setDropTarget] = React.useState(null)
        const dragRef = React.useRef(null)
        const clickGuardRef = React.useRef(0)
        React.useEffect(() => {
          try { window.localStorage?.setItem('dsh-team:task-board-group', mode) } catch { /* storage may be unavailable */ }
        }, [mode])
        React.useEffect(() => {
          try { window.localStorage?.setItem('dsh-team:task-board-show-done', showDone ? '1' : '0') } catch { /* storage may be unavailable */ }
        }, [showDone])

        const memberById = React.useMemo(() => new Map(members.map((member) => [member.id, member])), [members])
        const removedById = React.useMemo(() => new Map(arrayOf(removedMembers).map((member) => [member.id, member])), [removedMembers])
        // One array per task, rebuilt only when tasks or merge requests change,
        // so memoized cards keep their `mrs` prop between unrelated renders.
        const mrsByTask = React.useMemo(() => {
          const map = new Map()
          const mrById = new Map(mergeRequests.map((mr) => [mr.id, mr]))
          for (const task of tasks) {
            const list = []
            for (const mrId of arrayOf(task.mrIds)) {
              const mr = mrById.get(mrId)
              if (mr !== undefined && !list.includes(mr)) list.push(mr)
            }
            for (const mr of mergeRequests) if (mr.taskId === task.id && !list.includes(mr)) list.push(mr)
            map.set(task.id, list)
          }
          return map
        }, [tasks, mergeRequests])
        const emptyList = React.useMemo(() => [], [])

        const cardHandlers = useLatestHandlers({
          openTask: handlers.openTask,
          openSourceMessage: handlers.openSourceMessage,
          refreshMergeRequest: handlers.refreshMergeRequest,
          cardClick: (taskId) => {
            if (Date.now() < clickGuardRef.current) return
            handlers.openTask(taskId)
          },
          cardDragStart: (taskId, event) => {
            dragRef.current = taskId
            setDraggingTaskId(taskId)
            clickGuardRef.current = Date.now() + 300
            if (event.dataTransfer !== null) {
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', taskId)
            }
          },
          cardDragEnd: () => {
            dragRef.current = null
            setDraggingTaskId(null)
            setDropTarget(null)
            clickGuardRef.current = Date.now() + 300
          },
        })

        const groups = mode === 'status'
          ? TASK_STATUSES.map((status) => ({
              key: status,
              status,
              title: t(`tasks.status.${status}`),
              color: taskStatusColor(status),
              list: tasks.filter((task) => task.status === status),
            }))
          : [...members.map((member) => ({ key: member.id, member, title: member.name, color: memberColor(member) })), { key: TASK_UNASSIGNED, member: null, title: t('tasks.unassigned'), color: T.faint }]
              .map((group) => Object.assign(group, {
                list: tasks
                  .filter((task) => (group.member === null ? !memberById.has(task.assigneeId) : task.assigneeId === group.member.id))
                  .filter((task) => showDone || task.status !== 'done')
                  .sort((left, right) => taskSortKey(left) - taskSortKey(right) || (right.updatedAt ?? 0) - (left.updatedAt ?? 0)),
              }))
              // The unassigned lane always renders: it is the drop target for unassigning.

        const dropOn = (group, event) => {
          event.preventDefault()
          const taskId = dragRef.current
          if (taskId === null) return
          const task = tasks.find((entry) => entry.id === taskId) ?? null
          dragRef.current = null
          setDraggingTaskId(null)
          setDropTarget(null)
          clickGuardRef.current = Date.now() + 300
          if (task === null) return
          if (mode === 'status') handlers.moveTask(task, { status: group.status })
          else {
            const assigneeId = group.member === null ? '' : group.member.id
            if ((task.assigneeId ?? '') !== assigneeId) handlers.moveTask(task, { assigneeId })
          }
        }

        const renderCard = (task) => {
          const assignee = memberById.get(task.assigneeId) ?? null
          const actor = task.lastUpdate?.actor
          const actorMember = typeof actor === 'string' ? (memberById.get(actor) ?? members.find((member) => member.name === actor) ?? null) : null
          return h(TaskCard, {
            key: task.id,
            task,
            number: task.number ?? (tasks.indexOf(task) + 1),
            assignee,
            assigneeColor: assignee === null ? null : memberColor(assignee),
            collaborators: (Array.isArray(task.collaboratorIds) ? task.collaboratorIds : [])
              .filter((id) => id !== task.assigneeId)
              .map((id) => memberById.get(id))
              .filter((member) => member !== undefined),
            // TaskCard is a module-level memo component, so every free variable it
            // uses (the collaborator avatars need this one) must arrive as a prop.
            memberColor,
            formerName: assignee === null ? (removedById.get(task.formerAssigneeId ?? task.assigneeId)?.name ?? '') : '',
            actorName: task.lastUpdate?.actorName || actorMember?.name || (typeof actor === 'string' && actor !== '' ? actor : ''),
            mrs: mrsByTask.get(task.id) ?? emptyList,
            mode,
            selected: selectedTaskId === task.id,
            dragging: draggingTaskId === task.id,
            draggable: !mobileInput,
            t,
            handlers: cardHandlers,
          })
        }

        const groupHeadParts = (group) => [
          group.member !== undefined
            ? h('span', { key: 'mark', style: Object.assign({}, boardStyles.avatarTiny, { width: 18, height: 18, fontSize: 8.5, background: group.color }) }, group.member === null ? '—' : initialOf(group.member.name))
            : h('span', { key: 'mark', style: Object.assign({}, styles.dot, { background: group.color }) }),
          h('span', { key: 'title', style: boardStyles.columnTitle, title: group.title }, group.title),
          h('span', { key: 'count', style: boardStyles.count, className: 'mc-team-task-count' }, String(group.list.length)),
          h('span', { key: 'grow', style: { flex: 1 } }),
          group.status === 'done'
            ? null
            : h('button', {
                key: 'add',
                type: 'button',
                style: boardStyles.ghost,
                className: 'mc-team-task-add',
                title: t('tasks.new'),
                'aria-label': t('tasks.new'),
                disabled: busy,
                onClick: () => handlers.openCreateTask(group.status ?? 'todo', group.member?.id ?? ''),
              }, '+'),
        ]

        // Review columns end their header with a full-width bulk action.
        const confirmBar = (group) => (group.status === 'review' && group.list.length > 0
          ? h('button', {
              type: 'button',
              style: boardStyles.confirmAll,
              className: 'mc-team-task-confirm-all',
              title: t('tasks.confirmAllHint'),
              disabled: busy,
              onClick: () => handlers.confirmTasks(group.list),
            }, `✓ ${t('tasks.confirmAll')}`)
          : null)

        const toolbar = h(
          'div',
          { style: boardStyles.toolbar, className: 'mc-team-task-toolbar' },
          h('style', null, BOARD_CSS),
          h('span', { style: boardStyles.toolbarTitle }, t('tasks.title')),
          h('span', { style: boardStyles.count, className: 'mc-team-task-total' }, pluralText(t, 'tasks.total', totalCount)),
          h(
            'span',
            { style: boardStyles.segment, className: 'mc-team-task-group-toggle', role: 'group', 'aria-label': t('tasks.groupBy') },
            ['status', 'member'].map((value) => h('button', {
              key: value,
              type: 'button',
              style: Object.assign({}, boardStyles.segmentButton, mode === value ? boardStyles.segmentButtonOn : undefined),
              className: `mc-team-task-group-${value}${mode === value ? ' is-active' : ''}`,
              'aria-pressed': mode === value ? 'true' : 'false',
              onClick: () => setMode(value),
            }, value === 'status' ? t('tasks.groupStatus') : t('tasks.groupMember'))),
          ),
          mode === 'member'
            ? h('label', { style: boardStyles.toggle, className: 'mc-team-task-show-done' }, h('input', { type: 'checkbox', checked: showDone, onChange: (event) => setShowDone(event.target.checked) }), t('tasks.showDone'))
            : null,
          h('span', { style: { flex: 1 } }),
          h('button', { type: 'button', style: boardStyles.primary, className: 'mc-team-task-new', disabled: busy || !hasTeam, onClick: () => handlers.openCreateTask('todo', '') }, `+ ${t('tasks.new')}`),
        )

        if (!hasTeam) return h(React.Fragment, null, toolbar, h('div', { style: styles.empty }, t('teams.empty')))

        if (mobileInput) {
          return h(
            React.Fragment,
            null,
            toolbar,
            h(
              'div',
              { style: boardStyles.list, className: 'mc-team-task-board mc-team-task-list-mobile' },
              (mode === 'status' ? TASK_BOARD_ORDER.map((status) => groups.find((group) => group.status === status)) : groups)
                .filter((group) => group.list.length > 0 || group.status === 'doing' || group.status === 'todo').map((group) => h(
                'section',
                { key: group.key, className: `mc-team-task-column mc-team-task-column-${group.status ?? 'member'}`, 'data-status': group.status ?? undefined, 'data-member-id': group.member === undefined ? undefined : (group.member?.id ?? TASK_UNASSIGNED), style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                h('div', { style: boardStyles.listHead }, ...groupHeadParts(group)),
                confirmBar(group),
                group.list.length === 0 ? h('div', { style: boardStyles.empty, className: 'mc-team-task-empty' }, t('tasks.emptyColumn')) : group.list.map(renderCard),
              )),
            ),
          )
        }

        return h(
          React.Fragment,
          null,
          toolbar,
          h(
            'div',
            {
              // Empty columns shrink so narrow centers still show every column with tasks.
              style: Object.assign({}, boardStyles.board, { gridTemplateColumns: groups.map((group) => (group.list.length === 0 ? 'minmax(120px, 0.5fr)' : `minmax(${mode === 'status' ? 148 : 200}px, 1fr)`)).join(' ') }),
              className: `mc-team-task-board is-by-${mode}`,
            },
            groups.map((group) => h(
              'section',
              {
                key: group.key,
                className: `mc-team-task-column mc-team-task-column-${group.status ?? 'member'}`,
                style: boardStyles.column,
                'data-status': group.status ?? undefined,
                'data-member-id': group.member === undefined ? undefined : (group.member?.id ?? TASK_UNASSIGNED),
              },
              h('div', { style: Object.assign({}, boardStyles.columnHead, { boxShadow: `inset 0 2px 0 ${group.color}` }) }, ...groupHeadParts(group)),
              group.status === 'review' && group.list.length > 0 ? h('div', { style: { padding: '8px 8px 0', display: 'flex', flexDirection: 'column', flexShrink: 0 } }, confirmBar(group)) : null,
              h(
                'div',
                {
                  style: Object.assign({}, boardStyles.columnBody, dropTarget === group.key ? boardStyles.columnBodyDrop : undefined),
                  className: `mc-team-task-column-body${dropTarget === group.key ? ' is-drop-target' : ''}`,
                  onDragOver: (event) => {
                    if (dragRef.current === null) return
                    event.preventDefault()
                    if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
                    if (dropTarget !== group.key) setDropTarget(group.key)
                  },
                  onDragLeave: (event) => {
                    if (event.relatedTarget !== null && event.currentTarget.contains(event.relatedTarget)) return
                    if (dropTarget === group.key) setDropTarget(null)
                  },
                  onDrop: (event) => dropOn(group, event),
                },
                group.list.length === 0
                  ? h('div', { style: boardStyles.empty, className: 'mc-team-task-empty' }, t('tasks.emptyColumn'))
                  : group.list.map(renderCard),
              ),
            )),
          ),
        )
      }

      /** Team session cards; the create form is rendered by TeamPage, which owns its draft state. */
      function SessionsView(props) {
        const { t, liveSessions, archivedSessions, activeSessionId, memberName, memberColor, workspaceLabelOf, workspacePathOf, busy, hasTeam, newSessionForm, handlers } = props
        const [archivedOpen, setArchivedOpen] = React.useState(false)
        return h(
          React.Fragment,
          null,
          h(
            'div',
            { style: boardStyles.toolbar, className: 'mc-team-session-toolbar' },
            h('style', null, BOARD_CSS),
            h('span', { style: boardStyles.toolbarTitle }, t('sessions.title')),
            h('span', { style: boardStyles.count }, pluralText(t, 'sessions.count', liveSessions.length)),
            h('span', { style: { flex: 1 } }),
            h('button', { type: 'button', style: boardStyles.primary, className: 'mc-team-session-new', disabled: busy || !hasTeam, onClick: () => handlers.openNewSessionForm() }, `+ ${t('sessions.new')}`),
          ),
          newSessionForm,
          h(
            'div',
            { style: boardStyles.sessionList, className: 'mc-team-session-view' },
            liveSessions.length === 0
              ? h('div', { style: styles.empty, className: 'mc-team-session-empty' }, t('sessions.empty'))
              : liveSessions.map((session) => {
                  const isActive = session.id === activeSessionId
                  const participants = arrayOf(session.participants)
                  const messageCount = typeof session.messageCount === 'number' ? session.messageCount : null
                  return h(
                    'div',
                    {
                      key: session.id,
                      className: `mc-team-session-card${isActive ? ' is-active' : ''}`,
                      style: Object.assign({}, boardStyles.sessionCard, isActive ? boardStyles.sessionCardOn : undefined),
                      role: 'button',
                      tabIndex: 0,
                      'data-session-id': session.id,
                      onClick: (event) => {
                        if (event.target.closest('button') !== null) return
                        handlers.selectTeamSession(session.id)
                      },
                      onKeyDown: (event) => {
                        if (event.target !== event.currentTarget) return
                        if (event.key !== 'Enter' && event.key !== ' ') return
                        event.preventDefault()
                        handlers.selectTeamSession(session.id)
                      },
                    },
                    h(
                      'div',
                      { style: boardStyles.sessionHead },
                      h('span', { style: boardStyles.sessionTitle, title: session.title }, session.title),
                      isActive ? h('span', { style: boardStyles.sessionActive, className: 'mc-team-session-active' }, t('sessions.active')) : null,
                      h('span', { style: { flex: 1 } }),
                      h('span', { style: { fontSize: 11, color: T.faint, flexShrink: 0 } }, formatDateTime(session.createdAt)),
                      h('button', { type: 'button', style: boardStyles.sessionButton, className: 'mc-team-session-open', onClick: () => handlers.openSessionChat(session.id) }, t('sessions.open')),
                      h('button', { type: 'button', style: boardStyles.sessionButton, className: 'mc-team-session-archive', onClick: () => handlers.archiveTeamSession(session.id) }, t('sessions.archive')),
                    ),
                    h(
                      'div',
                      { style: boardStyles.sessionMeta },
                      h('span', { style: boardStyles.sessionBadge, className: 'mc-team-session-workspace', title: workspacePathOf(session) ?? '' }, `${t('sessions.workspace')}: ${workspaceLabelOf(session)}`),
                      h('span', { style: boardStyles.sessionBadge, className: 'mc-team-session-message-count' }, messageCount === null ? t('sessions.messages', { n: '—' }) : pluralText(t, 'sessions.messages', messageCount)),
                      h('span', { style: boardStyles.sessionBadge, className: 'mc-team-session-task-count' }, pluralText(t, 'sessions.tasks', session.taskCount ?? 0)),
                      h('span', null, `${t('sessions.coordinator')}: ${(memberName(session.coordinatorId) ?? '—').toUpperCase()}`),
                    ),
                    participants.length === 0
                      ? h('div', { style: { fontSize: 11, color: T.faint } }, t('sessions.newHint'))
                      : h(
                          'div',
                          { style: boardStyles.participants },
                          participants.map((participant) => h(
                            'span',
                            { key: participant.memberId, style: boardStyles.participant, title: `${participant.name} · ${participant.model ?? ''}` },
                            h('span', { style: Object.assign({}, boardStyles.avatarTiny, { width: 16, height: 16, fontSize: 8, background: memberColor(participant.memberId) }) }, initialOf(participant.name)),
                            h('span', { className: 'mc-team-participant-name' }, participant.name),
                            participant.memberId === session.coordinatorId ? h('span', { style: { fontSize: 10, color: T.faint } }, t('members.coordinator')) : null,
                            participant.status === 'running' ? h('span', { style: Object.assign({}, styles.dot, { background: T.blue }) }) : null,
                          )),
                        ),
                  )
                }),
            archivedSessions.length > 0
              ? h(
                  'div',
                  { className: 'mc-team-archived-sessions', style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                  h(
                    'button',
                    { type: 'button', style: boardStyles.archivedHead, className: 'mc-team-archived-toggle', 'aria-expanded': archivedOpen ? 'true' : 'false', onClick: () => setArchivedOpen((value) => !value) },
                    h('span', { style: { width: 12, fontSize: 10, color: T.faint } }, archivedOpen ? '▾' : '▸'),
                    h('span', null, t('sessions.archivedTitle')),
                    h('span', { style: boardStyles.count }, String(archivedSessions.length)),
                  ),
                  archivedOpen
                    ? archivedSessions.map((session) => {
                        const participants = arrayOf(session.participants)
                        const messageCount = typeof session.messageCount === 'number' ? session.messageCount : null
                        return h(
                          'div',
                          { key: session.id, className: 'mc-team-session-card is-archived', style: Object.assign({}, boardStyles.sessionCard, { opacity: 0.68, cursor: 'default' }), 'data-session-id': session.id },
                          h(
                            'div',
                            { style: boardStyles.sessionHead },
                            h('span', { style: boardStyles.sessionTitle, title: session.title }, session.title),
                            h('span', { style: boardStyles.sessionBadge }, t('sessions.archived')),
                            h('span', { style: { flex: 1 } }),
                            h('span', { style: { fontSize: 11, color: T.faint, flexShrink: 0 } }, formatDateTime(session.createdAt)),
                            h('button', { type: 'button', style: boardStyles.sessionButton, className: 'mc-team-session-unarchive', onClick: () => handlers.unarchiveTeamSession(session.id) }, t('sessions.unarchive')),
                          ),
                          h(
                            'div',
                            { style: boardStyles.sessionMeta },
                            h('span', { style: boardStyles.sessionBadge, className: 'mc-team-session-workspace', title: workspacePathOf(session) ?? '' }, `${t('sessions.workspace')}: ${workspaceLabelOf(session)}`),
                            h('span', { style: boardStyles.sessionBadge, className: 'mc-team-session-message-count' }, messageCount === null ? t('sessions.messages', { n: '—' }) : pluralText(t, 'sessions.messages', messageCount)),
                            h('span', { style: boardStyles.sessionBadge, className: 'mc-team-session-task-count' }, pluralText(t, 'sessions.tasks', session.taskCount ?? 0)),
                            h('span', null, `${t('sessions.coordinator')}: ${(memberName(session.coordinatorId) ?? '—').toUpperCase()}`),
                          ),
                          participants.length === 0
                            ? h('div', { style: { fontSize: 11, color: T.faint } }, t('sessions.unarchiveHint'))
                            : h(
                                'div',
                                { style: boardStyles.participants },
                                participants.map((participant) => h(
                                  'span',
                                  { key: participant.memberId, style: boardStyles.participant, title: `${participant.name} · ${participant.model ?? ''}` },
                                  h('span', { style: Object.assign({}, boardStyles.avatarTiny, { width: 16, height: 16, fontSize: 8, background: memberColor(participant.memberId) }) }, initialOf(participant.name)),
                                  h('span', { className: 'mc-team-participant-name' }, participant.name),
                                  participant.memberId === session.coordinatorId ? h('span', { style: { fontSize: 10, color: T.faint } }, t('members.coordinator')) : null,
                                )),
                              ),
                          h('div', { style: { fontSize: 11, color: T.faint } }, t('sessions.unarchiveHint')),
                        )
                      })
                    : null,
                )
              : null,
          ),
        )
      }

      // ---- center view: notepad ----
      function NoteBody({ text, t, openViewer }) {
        const [expanded, setExpanded] = React.useState(false)
        const preview = expanded ? '' : plainPreviewText(text) || text.trim()
        return h(
          React.Fragment,
          null,
          h('button', {
            type: 'button',
            className: 'mc-team-notepad-toggle',
            'aria-expanded': expanded,
            onClick: () => setExpanded((value) => !value),
            style: { display: 'flex', alignItems: 'center', gap: 10, width: '100%', minWidth: 0, padding: 0, border: 0, background: 'transparent', color: T.text, cursor: 'pointer', font: 'inherit', textAlign: 'left' },
          },
          expanded ? null : h('span', {
            className: 'mc-team-notepad-preview',
            style: { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden', overflowWrap: 'anywhere', minWidth: 0, fontSize: 12.5, lineHeight: 1.6 },
          }, preview),
          h('span', { style: { color: T.blue, marginLeft: 'auto', flexShrink: 0, fontSize: 12 } }, expanded ? t('chat.collapse') : t('chat.expand'))),
          expanded ? h('div', { className: 'mc-team-notepad-text', onClick: openViewer, style: { wordBreak: 'break-word', fontSize: 12.5, lineHeight: 1.6, color: T.text } }, renderMarkdown(text)) : null,
        )
      }

      function NotepadView(props) {
        const { t, notes, tasks, memberColor, busy, onEdit, onDelete, onAdd, onOpenTask, onOpenMember } = props
        const openViewer = (event) => {
          const link = event.target.closest('a[href]')
          if (!link) return
          const label = link.textContent.trim()
          const entry = viewerDocumentOf(link.href, label === link.getAttribute('href') ? '' : label)
          if (!entry) return
          event.preventDefault()
          props.onOpenDocument(entry)
        }
        const [editingId, setEditingId] = React.useState(null)
        const [editText, setEditText] = React.useState('')
        const [pending, setPending] = React.useState(false)
        const [creating, setCreating] = React.useState(false)
        const [createText, setCreateText] = React.useState('')
        const [documentPath, setDocumentPath] = React.useState(null)
        const addDocument = async () => {
          const path = documentPath.trim()
          if (pending || !documentKindOf(path) || path.includes('://')) return
          setPending(true)
          try {
            if (await onAdd('html-viewer?' + new URLSearchParams({ path }))) setDocumentPath(null)
          } finally {
            setPending(false)
          }
        }
        const saveCreate = async () => {
          if (pending || createText.trim() === '') return
          setPending(true)
          const ok = await onAdd(createText)
          setPending(false)
          if (ok) {
            setCreateText('')
            setCreating(false)
          }
        }
        const beginEdit = (note) => {
          setEditingId(note.id)
          setEditText(note.text)
        }
        const saveEdit = async (note) => {
          if (pending || editText.trim() === '') return
          setPending(true)
          const ok = await onEdit(note.id, editText)
          setPending(false)
          if (ok) setEditingId(null)
        }
        const remove = async (note) => {
          if (pending) return
          setPending(true)
          await onDelete(note.id)
          setPending(false)
        }
        return h(
          'div',
          { style: { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 10 }, className: 'mc-team-notepad' },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, maxWidth: 860 } },
            h('button', {
              type: 'button',
              style: Object.assign({}, styles.primary, createText.trim() === '' ? undefined : styles.primary),
              className: 'mc-team-notepad-new',
              onClick: () => { setDocumentPath(null); setCreating((value) => !value) },
            }, creating ? t('members.cancel') : t('notepad.new')),
            h('button', {
              type: 'button', style: styles.button, className: 'mc-team-notepad-add-document',
              onClick: () => { setCreating(false); setDocumentPath(documentPath === null ? '' : null) },
            }, documentPath === null ? t('notepad.document') : t('members.cancel')),
          ),
          documentPath === null ? null : h('form', {
            onSubmit: (event) => { event.preventDefault(); void addDocument() },
            style: { display: 'flex', gap: 8, maxWidth: 860 },
          },
          h('input', {
            autoFocus: true, value: documentPath, className: 'mc-team-notepad-document-path',
            placeholder: t('notepad.documentPath'), 'aria-label': t('notepad.documentPath'),
            style: Object.assign({}, styles.input, { flex: 1, minWidth: 0 }),
            onChange: (event) => setDocumentPath(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Escape') setDocumentPath(null) },
          }),
          h('button', {
            type: 'submit', style: styles.primary, disabled: pending || !documentKindOf(documentPath.trim()) || documentPath.includes('://'),
          }, t('notepad.create'))),
          creating
            ? h(
                'div',
                { className: 'mc-team-notepad-compose', style: { border: `1px solid ${T.border}`, borderRadius: 8, background: T.layer, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 860 } },
                h('textarea', {
                  autoFocus: true,
                  style: Object.assign({}, styles.textarea, { minHeight: 120, resize: 'vertical' }),
                  className: 'mc-team-notepad-new-text',
                  placeholder: t('notepad.newPlaceholder'),
                  value: createText,
                  onChange: (event) => setCreateText(event.target.value),
                  onKeyDown: (event) => { if (event.key === 'Escape') setCreating(false) },
                }),
                h(
                  'div',
                  { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
                  h('button', { type: 'button', style: styles.button, className: 'mc-team-notepad-new-cancel', onClick: () => setCreating(false) }, t('members.cancel')),
                  h('button', { type: 'button', style: styles.primary, className: 'mc-team-notepad-new-save', disabled: pending || createText.trim() === '', onClick: () => void saveCreate() }, pending ? t('common.saving') : t('notepad.create')),
                ),
              )
            : null,
          notes.length === 0
            ? h('div', { style: { color: T.faint, fontSize: 12, lineHeight: 1.6, maxWidth: 520 } }, t('notepad.empty'))
            : notes.map((note) => {
                return h(
                  'div',
                  { key: note.id, className: 'mc-team-notepad-card', style: { border: `1px solid ${T.border}`, borderRadius: 8, background: T.layer, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 7, maxWidth: 860, flexShrink: 0 } },
                  editingId === note.id
                    ? h('textarea', {
                        autoFocus: true,
                        style: Object.assign({}, styles.textarea, { minHeight: 110, resize: 'vertical' }),
                        className: 'mc-team-notepad-edit',
                        value: editText,
                        onChange: (event) => setEditText(event.target.value),
                      })
                    : h(NoteBody, { text: documentLinks.rewrite(note.text, props.teamId, note.sessionId, document.baseURI), t, openViewer }),
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', fontSize: 10.5, color: T.faint } },
                    note.memberName
                      ? h('button', { type: 'button', style: Object.assign({}, styles.tiny, { display: 'inline-flex', alignItems: 'center', gap: 4 }), className: 'mc-team-notepad-member', onClick: () => onOpenMember(note.memberId) },
                          h('span', { style: { width: 6, height: 6, borderRadius: '50%', background: memberColor(note.memberId ?? note.memberName) } }),
                          `@${note.memberName}`)
                      : null,
                    note.tasks?.length > 0
                      ? h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' } },
                          h('span', null, `${t('notepad.tasks')}:`),
                          note.tasks.map((task) => h('button', { key: task.id, type: 'button', style: { border: 0, background: 'transparent', padding: 0, color: T.blue, cursor: 'pointer', font: 'inherit', fontSize: 10.5 }, className: 'mc-team-notepad-task', onClick: () => onOpenTask(task.id) }, `#${task.number ?? '?'} ${task.title}`)))
                      : null,
                    h('span', { style: { marginLeft: 'auto' } }, formatDateTime(note.at)),
                    note.editedAt ? h('span', null, `${t('notepad.edited')} ${formatDateTime(note.editedAt)}`) : null,
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', gap: 6 } },
                    editingId === note.id
                      ? h(React.Fragment, null,
                          h('button', { type: 'button', style: styles.primary, className: 'mc-team-notepad-save', disabled: pending, onClick: () => void saveEdit(note) }, pending ? t('common.saving') : t('notepad.save')),
                          h('button', { type: 'button', style: styles.button, onClick: () => setEditingId(null) }, t('members.cancel')))
                      : h('button', { type: 'button', style: styles.tiny, className: 'mc-team-notepad-edit', onClick: () => beginEdit(note) }, t('notepad.edit')),
                    h('button', { type: 'button', style: Object.assign({}, styles.tiny, { color: T.error }), className: 'mc-team-notepad-delete', disabled: pending, onClick: () => { if (window.confirm(t('notepad.delete') + '?')) void remove(note) } }, t('notepad.delete')),
                  ),
                )
              }),
        )
      }
