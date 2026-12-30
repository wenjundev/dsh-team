      // ---- right panel: task, team-session and team editors ----
      // Form state stays in TeamPage (other views patch the task draft and the
      // drafts survive panel switches); these components only render it.

      function RightField({ label, children, hint }) {
        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } },
          label ? h('label', { style: RS.label }, label) : null,
          children,
          hint ? h('div', { style: RS.hint }, hint) : null,
        )
      }

      function rightExtraWorkspacePicker({ t, workspaces, primaryId, selectedIds, onChange }) {
        const options = workspaces.filter((workspace) => workspace.id !== primaryId)
        if (options.length === 0) return null
        const toggleId = (id) => (selectedIds.includes(id) ? selectedIds.filter((value) => value !== id) : [...selectedIds, id])
        return h(RightField, { label: t('sessions.additionalWorkspaces'), hint: t('sessions.additionalWorkspacesHint') },
          h('div', { style: styles.chipRow, className: 'mc-team-session-extra-workspaces' },
            options.map((workspace) => h('label', { key: workspace.id, style: Object.assign({}, styles.checkRow, { fontSize: 12 }), title: workspace.path },
              h('input', { type: 'checkbox', checked: selectedIds.includes(workspace.id), onChange: () => onChange(toggleId(workspace.id)) }),
              workspace.name))))
      }

      // Collapsing a live textarea to measure it clamps the scroll position of its parent panel.
      function fitTextArea(node, minimum, maximum = Infinity) {
        if (!node?.offsetWidth || !node.parentElement) return
        const probe = node.cloneNode(false)
        probe.removeAttribute('id')
        probe.removeAttribute('name')
        probe.setAttribute('aria-hidden', 'true')
        probe.tabIndex = -1
        probe.value = node.value
        Object.assign(probe.style, {
          position: 'fixed', top: 0, left: 0, visibility: 'hidden', overflow: 'hidden',
          width: getComputedStyle(node).width, height: '0px', minHeight: '0px', maxHeight: 'none',
        })
        node.parentElement.appendChild(probe)
        const height = probe.scrollHeight + probe.offsetHeight - probe.clientHeight
        probe.remove()
        const next = Math.max(minimum, Math.min(maximum, height)) + 'px'
        if (node.style.height !== next) node.style.height = next
      }

      function TaskTextArea({ value, initialHeight, ...props }) {
        const ref = React.useRef(null)
        const autoHeight = React.useRef('')
        React.useLayoutEffect(() => {
          const node = ref.current
          let width = 0
          const resize = () => {
            // Dragging the native resize handle sets an inline height. Keep it
            // through edits and snapshots until a different task is opened.
            if (node.style.height !== autoHeight.current || !node.offsetWidth || node.offsetWidth === width) return
            width = node.offsetWidth
            fitTextArea(node, initialHeight)
            autoHeight.current = node.style.height
          }
          resize()
          const observer = new ResizeObserver(resize)
          observer.observe(node)
          return () => observer.disconnect()
        }, [value, initialHeight])
        return h('textarea', { ...props, ref, value, style: Object.assign({}, styles.textarea, { minHeight: 64, overflowY: 'auto' }) })
      }

      function SummaryBadge({ summary, t }) {
        if (!summary || summary.readAt) return null
        return h('span', { className: 'mc-team-summary-unread', title: summary.updates?.at(-1)?.text ?? summary.conclusion,
          style: { flexShrink: 0, background: `color-mix(in srgb, ${T.brand} 12%, transparent)`, color: T.blue, fontSize: 11, padding: '1px 5px', borderRadius: 5, whiteSpace: 'nowrap', fontWeight: 600 } }, t('tasks.summaryNew'))
      }

      function TaskSummary({ summary, t, onRead }) {
        const [open, setOpen] = React.useState(false)
        return h('section', { className: 'mc-team-task-summary', style: { border: `1px solid ${T.border}`, borderRadius: 8, background: T.layer2 } },
          h('button', {
            className: 'mc-team-summary-toggle', type: 'button', 'aria-expanded': open,
            style: { display: 'flex', alignItems: 'center', gap: 6, width: '100%', border: 0, background: 'transparent', color: T.text, padding: '9px 10px', cursor: 'pointer', fontSize: 12, flexWrap: 'wrap' },
            onClick: () => {
              setOpen(!open)
              if (!open && !summary.readAt) onRead(summary.id)
            },
          }, h('span', { 'aria-hidden': true }, open ? '▾' : '▸'), h('b', null, t('tasks.summary')),
          h(SummaryBadge, { summary, t }),
          h('span', { style: { color: T.muted, fontSize: 11, marginLeft: 'auto' } }, summary.author ? summary.author + ' · ' : '', formatDateTime(summary.at ?? summary.updates?.at(-1)?.at))),
          summary.updates?.length ? h('div', { className: 'mc-team-summary-updates', style: { padding: '0 11px 10px', fontSize: 12, lineHeight: 1.55, overflowWrap: 'anywhere' } },
            h('b', { style: { color: T.blue } }, t('tasks.evidence')),
            summary.updates.slice(open ? 0 : -1).map((row) => h('div', { key: row.id }, h('span', { style: styles.faint }, formatTime(row.at)), ' · ', row.text))) : null,
          open && summary.conclusion ? h('dl', { style: { display: 'grid', gap: 8, margin: 0, padding: '0 11px 12px', fontSize: 12, lineHeight: 1.55 } },
            ['conclusion', 'changes', 'deployment', 'progress', 'next'].map((key) =>
              h('div', { key, style: { minWidth: 0 } },
                h('dt', { style: { color: T.muted, fontSize: 11, fontWeight: 600 } }, t('tasks.summary.' + key)),
                h('dd', { style: { margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: T.text } }, summary[key])))) : null)
      }

      function TaskEditor(props) {
        const { env, draft, pending, onPatch, onSave, onDelete, onOpenMember } = props
        const { t, tn, members, sessions, workspaces, tasks } = env
        if (draft === null) return h('div', { style: RS.empty }, t('common.loading'))
        const isCreate = draft.id === null
        const saved = isCreate ? null : tasks.find((task) => task.id === draft.id) ?? null
        const statusOptions = TASK_STATUSES.filter((status) => !isCreate || status !== 'done').map((status) => ({ value: status, label: t(`tasks.status.${status}`) }))
        const priorityOptions = TASK_PRIORITIES.map((priority) => ({ value: priority, label: t(`tasks.priority.${priority}`) }))
        const assignableMembers = members.filter((member) => !isSecurityReviewer(member))
        const assigneeOptions = assignableMembers.map((member) => ({ value: member.id, label: member.name }))
        const sessionOptions = sessions.filter((session) => session.archived !== true || session.id === draft.sessionId).map((session) => ({ value: session.id, label: session.title }))
        const workspaceOptions = workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name }))
        const assignee = members.find((member) => member.id === draft.assigneeId) ?? null
        const lastUpdate = saved?.lastUpdate ?? null
        const mergedFrom = arrayOf(saved?.mergedFrom)
        // A lite snapshot clips long descriptions; saving the clipped text would
        // truncate the task, so the description is locked until it is loaded.
        const descriptionLocked = props.descriptionLoading === true
        // A native maxLength silently discards the end of a paste. Keep the draft intact.
        const tooLong = draft.description.length > props.descriptionLimit
        const descriptionHint = descriptionLocked ? t('common.loading')
          : tooLong ? h('span', { role: 'alert', style: { color: T.error } }, t('tasks.descriptionTooLong', { limit: props.descriptionLimit }))
            : `${draft.description.length} / ${tn('common.charCount', props.descriptionLimit)}`
        const reviewing = draft.status === 'review' && !isCreate
        const resultField = isCreate
          ? h(RightField, { label: t('tasks.result'), hint: t('tasks.resultCreateHint') })
          : h(RightField, { label: t('tasks.result'), hint: `${tn('common.charCount', draft.result.length)} · ${t('tasks.resultHint')}` },
              h(TaskTextArea, { key: draft.id, className: 'mc-team-task-result', maxLength: 8000, initialHeight: reviewing ? 180 : 64, value: draft.result, placeholder: t('tasks.result'), onChange: (event) => onPatch({ result: event.target.value }) }))
        return h(
          'div',
          { style: RS.body, className: 'mc-team-task-editor' },
          h(
            'div',
            { style: RS.section },
            saved?.leadSummary ? h(TaskSummary, { key: saved.leadSummary.id, summary: saved.leadSummary, t, onRead: (id) => props.onReadSummary(saved.id, id) }) : null,
            saved?.liveJobs?.length ? h('div', { className: 'mc-team-live-jobs', style: { fontSize: 11, display: 'grid', gap: 4, color: T.muted, overflowWrap: 'anywhere' } },
              h('b', null, t('tasks.liveJobs')),
              saved.liveJobs.map((job) => h('div', { key: job.id },
                h('b', null, job.id), ' · ', job.unverified ? t('tasks.unverified') : job.worker,
                job.progress && !job.unverified ? ' · ' + job.progress.stage + ' ' + job.progress.percent + '%' : null,
                job.at ? ' · ' + formatTime(job.at) : null))) : null,
            saved !== null
              ? h('div', { style: RS.meta, className: 'mc-team-task-meta' },
                  h('span', null, t('tasks.updatedAt', { time: formatDateTime(saved.updatedAt) })),
                  saved.completedAt ? h('span', null, `· ✓ ${formatDateTime(saved.completedAt)}`) : null,
                  assignee !== null ? h('button', { type: 'button', style: RS.link, onClick: () => onOpenMember(assignee.id) }, `@${assignee.name}`) : null)
              : null,
            lastUpdate !== null && lastUpdate.text
              ? h('div', { style: RS.line, className: 'mc-team-task-last-update', title: lastUpdate.text }, `${(lastUpdate.actorName ?? lastUpdate.actor) ? `${lastUpdate.actorName ?? lastUpdate.actor} · ` : ''}${formatDateTime(lastUpdate.at)} · ${lastUpdate.text}`)
              : null,
            mergedFrom.length > 0 ? h('div', { style: RS.quiet }, `${t('tasks.mergedFrom')}: ${mergedFrom.map((item) => `#${item.number} ${item.title}`).join(' · ')}`) : null,
            h(RightField, { label: t('tasks.titleField') }, h('input', { style: styles.input, className: 'mc-team-task-title', maxLength: 200, value: draft.title, placeholder: t('tasks.titleField'), onChange: (event) => onPatch({ title: event.target.value }) })),
            h(RightField, { label: t('tasks.description'), hint: descriptionHint },
              h(TaskTextArea, { key: draft.id, className: 'mc-team-task-description', initialHeight: reviewing ? 208 : 180, value: draft.description, readOnly: descriptionLocked, placeholder: t('tasks.description'), onChange: (event) => onPatch({ description: event.target.value }) })),
            reviewing ? resultField : null,
            h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 } },
              h(RightField, { label: t('tasks.status') }, renderSelect({ value: draft.status, className: 'mc-team-task-status', options: statusOptions, onChange: (value) => onPatch({ status: value }) })),
              h(RightField, { label: t('tasks.priority') }, renderSelect({ value: draft.priority, className: 'mc-team-task-priority', options: priorityOptions, onChange: (value) => onPatch({ priority: value }) }))),
            isCreate ? h('div', { style: RS.hint, className: 'mc-team-task-create-status-hint' }, t('tasks.createDoneHint')) : null,
            h(RightField, { label: t('tasks.assignee') }, renderSelect({ value: draft.assigneeId, className: 'mc-team-task-assignee', noneLabel: t('common.none'), options: assigneeOptions, onChange: (value) => onPatch({ assigneeId: value }) })),
            h(RightField, { label: t('tasks.collaborators'), hint: t('tasks.collaboratorsHint') },
              h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 }, className: 'mc-team-task-collaborators' },
                assignableMembers.map((member) => {
                  const on = (draft.collaboratorIds ?? []).includes(member.id)
                  return h('button', {
                    key: member.id,
                    type: 'button',
                    className: 'mc-team-task-collaborator',
                    'aria-pressed': on ? 'true' : 'false',
                    style: Object.assign({}, styles.chip, { cursor: 'pointer' }, on ? { borderColor: T.brand, color: T.brand, background: 'color-mix(in srgb, ' + T.brand + ' 12%, transparent)' } : undefined),
                    onClick: () => onPatch({ collaboratorIds: on ? (draft.collaboratorIds ?? []).filter((id) => id !== member.id) : [...(draft.collaboratorIds ?? []), member.id] }),
                  }, member.name)
                }))),
            h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 } },
              h(RightField, { label: t('tasks.session') }, renderSelect({ value: draft.sessionId, className: 'mc-team-task-session', noneLabel: t('common.none'), options: sessionOptions, onChange: (value) => onPatch({ sessionId: value }) })),
              h(RightField, { label: t('tasks.workspace') }, renderSelect({ value: draft.workspaceId, className: 'mc-team-task-workspace', noneLabel: t('common.none'), options: workspaceOptions, onChange: (value) => onPatch({ workspaceId: value }) }))),
            reviewing ? null : resultField,
            h('div', { style: RS.actions },
              h('button', { type: 'button', style: RS.primary, className: 'mc-team-task-save', disabled: pending.task === true || descriptionLocked || tooLong, onClick: () => void onSave() }, pending.task === true ? t('common.saving') : (isCreate ? t('tasks.create') : t('tasks.save'))),
              // Deletion is undoable (toast), so it needs no confirmation step.
              saved !== null ? h('button', { type: 'button', style: RS.danger, className: 'mc-team-task-delete', onClick: () => onDelete() }, t('tasks.delete')) : null),
          ),
        )
      }

      function SessionEditor(props) {
        const { env, sessionEdit, setSessionEdit, pending, onSave, onArchive, onDelete } = props
        const { t, tn, activeTeam, activeSession, members, workspaces } = env
        const [confirm, setConfirm] = React.useState(null)
        if (activeTeam === null) return h('div', { style: RS.empty }, t('teams.empty'))
        if (activeSession === null) return h('div', { style: RS.body, className: 'mc-team-session-editor' }, h('div', { style: RS.empty }, t('chat.noSession')))
        const workspaceOptions = workspaces.map((workspace) => ({ value: workspace.id, label: `${workspace.name} — ${workspace.path}` }))
        const patch = (value) => setSessionEdit(Object.assign({}, sessionEdit, value))
        const toggleId = (list, id) => (list.includes(id) ? list.filter((value) => value !== id) : [...list, id])
        return h(
          'div',
          { style: RS.body, className: 'mc-team-session-editor' },
          h(
            'div',
            { style: RS.section },
            h(RightField, { label: t('sessions.name') }, h('input', { style: styles.input, className: 'mc-team-session-title-input', value: sessionEdit.title, onChange: (event) => patch({ title: event.target.value }) })),
            h(RightField, { label: t('sessions.primaryWorkspace') }, renderSelect({
              value: sessionEdit.workspaceId,
              className: 'mc-team-session-workspace-edit',
              options: workspaceOptions,
              noneLabel: t('sessions.useActiveWorkspace'),
              disabled: workspaces.length === 0,
              onChange: (value) => patch({ workspaceId: value, workspaceIds: arrayOf(sessionEdit.workspaceIds).filter((id) => id !== value) }),
            })),
            rightExtraWorkspacePicker({ t, workspaces, primaryId: sessionEdit.workspaceId, selectedIds: arrayOf(sessionEdit.workspaceIds), onChange: (ids) => patch({ workspaceIds: ids }) }),
            h(RightField, { label: t('sessions.customWorkspace'), hint: t('sessions.customWorkspaceHint') },
              h(PathAutocompleteInput, {
                t, teamId: activeTeam.id, sessionId: activeSession?.id ?? '',
                value: sessionEdit.workspacePath ?? '',
                placeholder: t('sessions.customWorkspacePlaceholder'),
                inputClassName: 'mc-team-session-custom-workspace',
                defaultPath: workspaces.find((workspace) => workspace.id === sessionEdit.workspaceId)?.path ?? workspaces[0]?.path ?? '',
                onChange: (next) => patch({ workspacePath: next }),
                onConfirm: () => void onSave(),
              })),
            h(RightField, { label: t('sessions.coordinator') },
              h('select', { style: styles.input, className: 'mc-team-session-coordinator', value: sessionEdit.coordinatorId ?? '', onChange: (event) => patch({ coordinatorId: event.target.value }) },
                members.filter((member) => sessionEdit.participantIds.includes(member.id)).map((member) => h('option', { key: member.id, value: member.id }, String(member.name).toUpperCase())))),
            h(RightField, { label: t('sessions.participants') },
              members.length === 0
                ? h('div', { style: RS.hint }, t('teams.empty'))
                : members.map((member) => h('label', { key: member.id, style: Object.assign({}, styles.checkRow, { fontSize: 12 }) },
                    h('input', { type: 'checkbox', checked: sessionEdit.participantIds.includes(member.id), onChange: () => patch({ participantIds: toggleId(sessionEdit.participantIds, member.id) }) }),
                    h('span', { className: 'mc-team-participant-name' }, member.name),
                    h('span', { style: RS.quiet }, ` (${tn('members.sessionCount', member.sessionCount)})`)))),
            h('div', { style: RS.actions },
              h('button', { type: 'button', style: RS.primary, className: 'mc-team-session-save', disabled: pending.session === true || sessionEdit.participantIds.length === 0, onClick: () => void onSave() }, pending.session === true ? t('common.saving') : t('sessions.save')),
              h('button', { type: 'button', style: RS.button, className: 'mc-team-session-archive', onClick: () => setConfirm('archive') }, t('sessions.archive')),
              h('button', { type: 'button', style: RS.danger, className: 'mc-team-session-delete', onClick: () => setConfirm('delete') }, t('sessions.delete'))),
            confirm !== null
              ? h(InlineConfirm, {
                  t,
                  text: confirm === 'archive' ? t('sessions.archiveConfirm') : t('sessions.deleteConfirm'),
                  confirmLabel: confirm === 'archive' ? t('sessions.archive') : t('sessions.delete'),
                  pending: pending.sessionArchive === true || pending.sessionDelete === true,
                  onConfirm: () => void (confirm === 'archive' ? onArchive(activeSession.id) : onDelete()).finally(() => setConfirm(null)),
                  onCancel: () => setConfirm(null),
                })
              : null,
          ),
        )
      }

      /**
       * Path input with directory completion. It is self-contained so every
       * workspace field (team workspace, session, new session) gets the same
       * asynchronous listing behavior; a trailing slash enumerates children.
       */
      function PathAutocompleteInput({ t, teamId, sessionId, value, onChange, placeholder, className, inputClassName, defaultPath, onConfirm }) {
        const [entries, setEntries] = React.useState([])
        const [open, setOpen] = React.useState(false)
        const [index, setIndex] = React.useState(0)
        const [matchPrefix, setMatchPrefix] = React.useState('')
        const timerRef = React.useRef(null)
        const seqRef = React.useRef(0)
        const [confirmed, setConfirmed] = React.useState(false)
        const [navigated, setNavigated] = React.useState(false)
        const confirmTimerRef = React.useRef(null)
        React.useEffect(() => () => {
          if (timerRef.current !== null) clearTimeout(timerRef.current)
          if (confirmTimerRef.current !== null) clearTimeout(confirmTimerRef.current)
          seqRef.current += 1
        }, [])
        const prefixOf = (text) => {
          const raw = String(text ?? '')
          if (raw.endsWith('/')) return ''
          const slash = raw.lastIndexOf('/')
          return slash === -1 ? raw : raw.slice(slash + 1)
        }
        const close = () => {
          if (timerRef.current !== null) {
            clearTimeout(timerRef.current)
            timerRef.current = null
          }
          seqRef.current += 1
          setEntries([])
          setIndex(0)
          setMatchPrefix('')
          setOpen(false)
        }
        const load = async (query) => {
          if (teamId === undefined || teamId === null || teamId === '') return
          const seq = seqRef.current + 1
          seqRef.current = seq
          try {
            const response = await actions.listPaths(teamId, sessionId ?? '', query)
            if (seqRef.current !== seq) return
            const normalizedQuery = String(query ?? '').replace(/\/+$/, '')
            const responseBase = typeof response?.base === 'string' ? response.base.replace(/\/+$/, '') : ''
            const browsing = normalizedQuery !== '' && responseBase === normalizedQuery
            const prefix = browsing ? '' : prefixOf(query)
            const next = arrayOf(response?.entries)
              .filter((entry) => entry?.directory === true && (prefix === '' || String(entry.name ?? '').startsWith(prefix)))
              .slice(0, 60)
            setEntries(next)
            setMatchPrefix(prefix)
            setIndex(0)
            setNavigated(false)
            setOpen(next.length > 0)
          } catch {
            if (seqRef.current !== seq) return
            close()
          }
        }
        const schedule = (query) => {
          if (timerRef.current !== null) clearTimeout(timerRef.current)
          timerRef.current = setTimeout(() => {
            timerRef.current = null
            void load(query)
          }, 140)
        }
        const choose = (entry) => {
          if (entry === null || entry === undefined) return
          const next = `${String(entry.path ?? '').replace(/\/+$/, '')}/`
          onChange(next)
          close()
        }
        const browse = () => {
          const query = String(value ?? '').trim() === '' ? (defaultPath ?? '') : value
          if (query !== '') schedule(query)
        }
        const confirmPath = () => {
          const next = String(value ?? '').trim()
          if (next === '') { close(); return }
          if (next !== value) onChange(next)
          close()
          setConfirmed(true)
          if (confirmTimerRef.current !== null) clearTimeout(confirmTimerRef.current)
          confirmTimerRef.current = setTimeout(() => {
            confirmTimerRef.current = null
            setConfirmed(false)
          }, 1600)
          if (typeof onConfirm === 'function') onConfirm()
        }
        return h(
          'div',
          { style: styles.workspacePathField, className: 'mc-team-path-autocomplete' },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 4 } },
            h('input', {
              style: Object.assign({}, styles.input, { flex: '1 1 auto', minWidth: 0 }),
              className: inputClassName ?? 'mc-team-path-input',
              value,
              placeholder,
              autoComplete: 'off',
              spellCheck: false,
              'aria-autocomplete': 'list',
              'aria-expanded': open,
              onFocus: () => schedule(String(value ?? '').trim() === '' ? (defaultPath ?? '') : value),
              onBlur: () => { setTimeout(() => setOpen(false), 140) },
              onChange: (event) => {
                const next = event.target.value
                setConfirmed(false)
                setNavigated(false)
                onChange(next)
                schedule(next)
              },
              onKeyDown: (event) => {
                if (event.key === 'Escape') {
                  if (open) { event.preventDefault(); close() }
                  return
                }
                const count = entries.length
                if (event.key === 'ArrowDown' && count > 0) { event.preventDefault(); if (!open) setOpen(true); setNavigated(true); setIndex((current) => (current + 1) % count); return }
                if (event.key === 'ArrowUp' && count > 0) { event.preventDefault(); if (!open) setOpen(true); setNavigated(true); setIndex((current) => (current - 1 + count) % count); return }
                if (event.key === 'Tab' && open && count > 0) { event.preventDefault(); choose(entries[index % count]); return }
                if (event.key === 'Enter') {
                  event.preventDefault()
                  if (open && count > 0 && navigated) choose(entries[index % count])
                  else confirmPath()
                }
              },
            }),
            h('button', {
              type: 'button',
              style: Object.assign({}, styles.tiny, { flexShrink: 0 }),
              className: 'mc-team-path-browse',
              title: t('workspaces.browse'),
              onMouseDown: (event) => event.preventDefault(),
              onClick: browse,
            }, '▾'),
            h('button', {
              type: 'button',
              style: Object.assign({}, styles.tiny, { flexShrink: 0, color: confirmed ? T.green : undefined, borderColor: confirmed ? T.green : undefined }),
              className: 'mc-team-path-confirm',
              title: t('workspaces.confirmPath'),
              onMouseDown: (event) => event.preventDefault(),
              onClick: confirmPath,
            }, '✓'),
            confirmed ? h('span', { style: { fontSize: 10, color: T.green, flexShrink: 0 } }, t('workspaces.pathConfirmed')) : null,
          ),
          open && entries.length > 0
            ? h(
                'div',
                { style: styles.workspacePathSuggest, className: 'mc-team-workspace-path-suggest', role: 'listbox', onMouseDown: (event) => event.preventDefault() },
                entries.map((entry, entryIndex) => {
                  const name = String(entry.name ?? '')
                  const prefix = matchPrefix
                  return h(
                    'div',
                    {
                      key: entry.path,
                      role: 'option',
                      'aria-selected': entryIndex === index,
                      className: `mc-team-workspace-path-option${entryIndex === index ? ' is-active' : ''}`,
                      style: Object.assign({}, styles.workspacePathSuggestItem, entryIndex === index ? styles.workspacePathSuggestItemOn : undefined),
                      onMouseEnter: () => setIndex(entryIndex),
                      onClick: () => choose(entry),
                    },
                    h('span', { style: styles.workspacePathSuggestIcon }, '▸'),
                    h('span', { style: styles.workspacePathSuggestText },
                      h('span', { style: styles.workspacePathSuggestName }, prefix === '' || !name.startsWith(prefix) ? name : h(React.Fragment, null, h('span', { style: styles.workspacePathSuggestMatch }, name.slice(0, prefix.length)), name.slice(prefix.length))),
                      h('span', { style: styles.workspacePathSuggestFull }, entry.path)),
                  )
                }),
              )
            : null,
        )
      }

      function TeamEditor(props) {
        const { env, teamName, setTeamName, workspaceForm, nativeWorkspaces, path, pending, ws } = props
        const { t, activeTeam, activeSession, workspaces } = env
        const [confirm, setConfirm] = React.useState(null)
        const [removed, perform] = usePendingActions(env.setNotice)
        if (activeTeam === null) return h('div', { style: RS.empty }, t('teams.empty'))
        const activeWorkspace = workspaces.find((workspace) => workspace.id === activeTeam.activeWorkspaceId) ?? workspaces[0] ?? null
        const removedSessions = arrayOf(activeTeam.removedMemberSessions)
        const isCreate = workspaceForm.id === null
        return h(
          'div',
          { style: RS.body, className: 'mc-team-team-editor' },
          h(
            'div',
            { style: RS.section },
            h('div', { style: RS.actions }, h('span', { style: RS.label }, t('workspaces.title')), h('span', { style: RS.headMain }), h('button', { type: 'button', style: RS.small, className: 'mc-team-workspace-add', onClick: ws.openAdd }, `+ ${t('workspaces.add')}`)),
            h('div', { style: RS.hint }, t('workspaces.hint')),
            activeWorkspace !== null ? h('div', { style: RS.line, className: 'mc-team-active-workspace-info', title: activeWorkspace.path }, `${t('workspaces.activeHeader')}: ${activeWorkspace.name} · ${activeWorkspace.path}`) : null,
            workspaces.length === 0
              ? h('div', { style: RS.empty, className: 'mc-team-workspace-empty' }, t('workspaces.empty'))
              : h('div', { style: Object.assign({}, styles.workspaceList, { gap: 4 }), className: 'mc-team-workspace-list' }, workspaces.map((workspace) => {
                  const isActive = workspace.id === activeTeam.activeWorkspaceId
                  const isEdited = workspaceForm.open && workspaceForm.id === workspace.id
                  const isOnly = workspaces.length <= 1
                  return h(
                    'div',
                    { key: workspace.id, className: `mc-team-workspace${isActive ? ' is-active' : ''}${isEdited ? ' is-editing' : ''}`, style: Object.assign({}, styles.workspaceRow, isActive ? styles.workspaceRowOn : undefined), 'data-workspace-id': workspace.id },
                    h('div', { style: styles.workspaceNameRow }, h('span', { style: Object.assign({}, styles.workspaceName, { fontSize: 12 }), title: workspace.name }, workspace.name), isActive ? h('span', { style: RS.badgeBlue, className: 'mc-team-workspace-active' }, t('workspaces.active')) : null),
                    h('div', { style: Object.assign({}, styles.workspacePath, { fontSize: 11 }), title: workspace.path }, workspace.path),
                    h('div', { style: styles.workspaceActions },
                      isActive ? null : h('button', { type: 'button', style: RS.small, className: 'mc-team-workspace-set-active', disabled: pending[`wsActive:${workspace.id}`] === true, onClick: () => void ws.makeActive(workspace.id) }, t('workspaces.setActive')),
                      h('button', { type: 'button', style: RS.small, className: 'mc-team-workspace-edit', onClick: () => ws.openEdit(workspace) }, t('common.edit')),
                      h('button', { type: 'button', style: RS.small, className: 'mc-team-workspace-remove', disabled: isOnly || pending[`wsRemove:${workspace.id}`] === true, title: isOnly ? t('workspaces.lastHint') : t('workspaces.removeConfirm'), onClick: () => setConfirm(`ws:${workspace.id}`) }, t('workspaces.remove'))),
                    confirm === `ws:${workspace.id}`
                      ? h(InlineConfirm, { t, text: t('workspaces.removeConfirm'), confirmLabel: t('workspaces.remove'), pending: pending[`wsRemove:${workspace.id}`] === true, onConfirm: () => void ws.remove(workspace).finally(() => setConfirm(null)), onCancel: () => setConfirm(null) })
                      : null,
                  )
                })),
            workspaceForm.open
              ? h(
                  'div',
                  { style: Object.assign({}, styles.workspaceForm, { gap: 8 }), className: 'mc-team-workspace-form' },
                  nativeWorkspaces.length > 0
                    ? h(RightField, { label: t('workspaces.native') },
                        h('select', { style: styles.input, className: 'mc-team-workspace-native', value: nativeWorkspaces.some((entry) => entry.id === workspaceForm.nativeId) ? workspaceForm.nativeId : '', onChange: (event) => ws.applyNative(event.target.value) },
                          h('option', { value: '' }, t('workspaces.nativePlaceholder')),
                          nativeWorkspaces.map((entry) => h('option', { key: entry.id, value: entry.id }, `${entry.name} — ${entry.path}`))))
                    : null,
                  h(RightField, { label: t('workspaces.name'), hint: t('workspaces.nameHint') }, h('input', { style: styles.input, className: 'mc-team-workspace-name', value: workspaceForm.name, placeholder: t('workspaces.name'), onChange: (event) => path.patchForm({ name: event.target.value }) })),
                  h(RightField, { label: t('workspaces.path') }, h(PathAutocompleteInput, { t, teamId: activeTeam.id, sessionId: activeSession?.id ?? '', value: workspaceForm.path, placeholder: t('workspaces.pathPlaceholder'), inputClassName: 'mc-team-workspace-path', defaultPath: activeWorkspace?.path ?? '', onChange: (next) => path.patchForm({ path: next }), onConfirm: () => void ws.save() })),
                  h('div', { style: RS.actions },
                    h('button', { type: 'button', style: RS.primary, className: 'mc-team-workspace-save', disabled: pending.workspace === true, onClick: () => void ws.save() }, pending.workspace === true ? t('common.saving') : (isCreate ? t('workspaces.add') : t('workspaces.save'))),
                    h('button', { type: 'button', style: RS.button, onClick: ws.close }, t('members.cancel'))),
                )
              : null,
          ),
          removedSessions.length > 0
            ? h(
                'div',
                { style: Object.assign({}, RS.section, { borderTop: `1px solid ${T.border}` }), className: 'mc-team-removed-member-sessions' },
                h('div', { style: RS.sectionTitle }, t('right.removedSessions'), h('span', { style: RS.count }, String(removedSessions.length))),
                h('div', { style: RS.hint }, t('right.removedSessionsHint')),
                removedSessions.map((row) => h(
                  'div',
                  { key: row.nativeSessionId, style: Object.assign({}, RS.row, { cursor: 'default' }), 'data-native-session-id': row.nativeSessionId },
                  h('div', { style: RS.rowHead }, h('span', { style: Object.assign({}, RS.name, { flex: 1 }) }, row.memberName ?? '—'), row.archivedAt ? h('span', { style: RS.quiet }, formatDateTime(row.archivedAt)) : null),
                  h('div', { style: RS.line, title: row.title ?? '' }, row.title ?? row.nativeSessionId),
                  h('div', { style: RS.actions },
                    h('button', { type: 'button', style: RS.small, className: 'mc-team-removed-session-restore', disabled: removed[`restore:${row.nativeSessionId}`] === true, onClick: () => void perform(`restore:${row.nativeSessionId}`, () => actions.restoreRemovedMemberSession(activeTeam.id, row.nativeSessionId)) }, t('right.restore')),
                    h('button', { type: 'button', style: RS.small, className: 'mc-team-removed-session-dismiss', disabled: removed[`dismiss:${row.nativeSessionId}`] === true, onClick: () => void perform(`dismiss:${row.nativeSessionId}`, () => actions.dismissRemovedMemberSession(activeTeam.id, row.nativeSessionId)) }, t('right.dismiss'))),
                )),
              )
            : null,
          // Native Sessions left over from earlier versions (old /new and reset
          // leftovers, deleted members) were never registered; adopting them
          // first lets "archive" find them. Neither step runs automatically.
          h(
            'div',
            { style: Object.assign({}, RS.section, { borderTop: `1px solid ${T.border}` }), className: 'mc-team-orphan-sessions' },
            h('div', { style: RS.sectionTitle }, t('right.orphanTitle')),
            h('div', { style: RS.hint }, t('right.orphanHint')),
            h('div', { style: RS.actions },
              h('button', {
                type: 'button',
                style: RS.small,
                className: 'mc-team-orphan-adopt',
                disabled: removed.adopt === true,
                onClick: () => void perform('adopt', () => actions.adoptOrphanTeamSessions(activeTeam.id)).then((result) => {
                  if (result !== null && result.adopted !== undefined) env.showToast(t('right.orphanAdopted', { adopted: result.adopted ?? 0, scanned: result.scanned ?? 0, unmatched: result.unmatched ?? 0 }))
                }),
              }, removed.adopt === true ? t('right.orphanAdopting') : t('right.orphanAdopt')),
              h('button', {
                type: 'button',
                style: RS.small,
                className: 'mc-team-orphan-archive',
                disabled: removed.archiveOrphans === true,
                onClick: () => setConfirm('orphans'),
              }, t('right.orphanArchive'))),
            confirm === 'orphans'
              ? h(InlineConfirm, {
                  t,
                  text: t('right.orphanArchiveConfirm'),
                  confirmLabel: t('right.orphanArchive'),
                  pending: removed.archiveOrphans === true,
                  onConfirm: () => void perform('archiveOrphans', () => actions.archiveOrphanSessions(activeTeam.id)).then((result) => {
                    setConfirm(null)
                    if (result !== null && result.archived !== undefined) env.showToast(t('right.orphanArchived', { n: result.archived ?? 0 }))
                  }),
                  onCancel: () => setConfirm(null),
                })
              : null,
          ),
          h(
            'div',
            { style: Object.assign({}, RS.section, { borderTop: `1px solid ${T.border}` }) },
            h(RightField, { label: t('team.name') }, h('input', { style: styles.input, className: 'mc-team-team-name', value: teamName, onChange: (event) => setTeamName(event.target.value) })),
            h('div', { style: RS.actions },
              h('button', { type: 'button', style: RS.primary, className: 'mc-team-team-save', disabled: pending.team === true || teamName.trim() === '' || teamName === activeTeam.name, onClick: () => void props.onSave() }, pending.team === true ? t('common.saving') : t('team.save')),
              h('button', { type: 'button', style: RS.danger, onClick: () => setConfirm('team') }, t('teams.delete'))),
            confirm === 'team'
              ? h(InlineConfirm, { t, text: t('teams.deleteConfirm'), confirmLabel: t('teams.delete'), pending: pending.teamDelete === true, onConfirm: () => void props.onDelete().finally(() => setConfirm(null)), onCancel: () => setConfirm(null) })
              : null,
          ),
        )
      }
