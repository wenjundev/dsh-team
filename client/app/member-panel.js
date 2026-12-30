      // ---- right panel: member profile and native sessions ----

      function memberProfileDraftOf(member) {
        return {
          name: member?.name ?? '',
          provider: member?.provider ?? '',
          model: member?.model ?? '',
          reasoningEffort: member?.reasoningEffort ?? '',
          prompt: member?.prompt ?? '',
          role: member?.role ?? '',
          responsibilities: member?.responsibilities ?? '',
        }
      }

      function formatBytes(value) {
        const bytes = Number(value)
        if (!Number.isFinite(bytes) || bytes < 0) return ''
        if (bytes < 1024) return `${bytes} B`
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`
        return `${(bytes / 1024 / 1024).toFixed(1)} MB`
      }

      /**
       * One member file as the panel uses it. A v4 Host returns
       * `{text, bytes, entries}`; an old Host only has the (possibly clipped)
       * snapshot string, which is editable as a whole file. `text: null`
       * means "not loaded": nothing may be saved over that file.
       */
      function memberFileOf(value) {
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
          return { text: typeof value.text === 'string' ? value.text : null, bytes: Number.isFinite(value.bytes) ? value.bytes : null, entries: Array.isArray(value.entries) ? value.entries : null, truncated: value.truncated === true }
        }
        if (typeof value === 'string') return { text: value, bytes: null, entries: null, truncated: false }
        return { text: null, bytes: null, entries: null, truncated: false }
      }

      /** Long-text editor drawer; owns its own text so typing does not re-render the page. */
      function RightTextDrawer({ title, subtitle, initial, pending, saveLabel, onCancel, onSave, t, tn }) {
        const [value, setValue] = React.useState(initial)
        return h(
          React.Fragment,
          null,
          h('div', { style: styles.drawerBackdrop, onClick: onCancel }),
          h(
            'div',
            {
              style: styles.drawer,
              className: 'mc-team-drawer',
              role: 'dialog',
              'aria-modal': 'true',
              onKeyDown: (event) => {
                if (event.key !== 'Escape') return
                event.preventDefault()
                event.stopPropagation()
                onCancel()
              },
            },
            h('div', { style: styles.drawerHeader }, h('div', { style: RS.headMain }, h('div', { style: RS.headTitle }, title), subtitle ? h('div', { style: RS.headSub }, subtitle) : null), h('button', { type: 'button', style: RS.small, onClick: onCancel }, t('members.cancel'))),
            h('div', { style: styles.drawerBody, className: 'mc-team-drawer-body' }, h('textarea', {
              autoFocus: true,
              style: styles.drawerTextarea,
              className: 'mc-team-drawer-textarea',
              value,
              onChange: (event) => setValue(event.target.value),
            })),
            h(
              'div',
              { style: styles.drawerActions },
              h('span', { style: Object.assign({}, styles.drawerCount, { fontSize: 11 }), className: 'mc-team-drawer-count' }, tn('common.charCount', value.length)),
              h('button', { type: 'button', style: RS.button, onClick: onCancel }, t('members.cancel')),
              h('button', { type: 'button', style: RS.primary, className: 'mc-team-drawer-save', disabled: pending, onClick: () => onSave(value) }, pending ? t('common.saving') : (saveLabel ?? t('members.save'))),
            ),
          ),
        )
      }

      function InlineConfirm({ text, confirmLabel, pending, onConfirm, onCancel, t, className }) {
        // Escape cancels an inline confirmation like any other dialog.
        React.useEffect(() => {
          const onEscape = (event) => {
            if (event.key !== 'Escape' || event.isComposing === true) return
            event.preventDefault()
            event.stopPropagation()
            onCancel()
          }
          window.addEventListener('keydown', onEscape, true)
          return () => window.removeEventListener('keydown', onEscape, true)
        }, [])
        return h(
          'div',
          { style: RS.confirm, className: `mc-team-inline-confirm${className ? ` ${className}` : ''}`, role: 'alertdialog' },
          h('div', null, text),
          h('div', { style: RS.actions },
            h('button', { type: 'button', style: Object.assign({}, RS.danger, { background: T.error, color: '#fff' }), className: 'mc-team-confirm-yes', disabled: pending, onClick: onConfirm }, pending ? t('common.saving') : confirmLabel),
            h('button', { type: 'button', style: RS.button, className: 'mc-team-confirm-no', onClick: onCancel }, t('members.cancel'))),
        )
      }

      function MemberProfileTab(props) {
        const { env, member, nav, drawer, setDrawer, onDirtyChange } = props
        const { t, tn, activeTeam, activeSession } = env
        const teamId = activeTeam?.id ?? ''
        const sessionId = activeSession?.id ?? null
        const draftKey = `member:${teamId}:${member.id}`
        // Drawers and file responses are only valid for the scope they were opened in.
        const scope = `${teamId}:${member.id}:${sessionId ?? ''}`
        const loadSeqRef = React.useRef(0)
        const baseline = memberProfileDraftOf(member)
        const [edit, setEdit] = React.useState(() => {
          const saved = readFormDraft(draftKey)
          if (saved === null || typeof saved !== 'object') return baseline
          const restored = Object.assign({}, baseline)
          for (const key of Object.keys(baseline)) if (typeof saved[key] === 'string') restored[key] = saved[key]
          return restored
        })
        const syncedRef = React.useRef(baseline)
        const [files, setFiles] = React.useState({ status: 'loading', memory: memberFileOf(member.memory), skills: memberFileOf(member.skills), archive: null, limits: null })
        const [pending, perform] = usePendingActions(env.setNotice)
        const [confirm, setConfirm] = React.useState(null)
        const [expandedKinds, setExpandedKinds] = React.useState({})
        const dirty = !sameDraftValue(edit, baseline)

        // Follow snapshot edits made elsewhere while the form is untouched.
        React.useEffect(() => {
          const synced = syncedRef.current
          if (sameDraftValue(synced, baseline)) return
          setEdit((current) => (sameDraftValue(current, synced) ? baseline : current))
          syncedRef.current = baseline
        })
        React.useEffect(() => {
          if (dirty) writeFormDraft(draftKey, edit)
          else clearFormDraft(draftKey)
        }, [edit, dirty, draftKey])
        React.useEffect(() => {
          onDirtyChange(member.id, dirty)
        }, [dirty, member.id])
        React.useEffect(() => () => onDirtyChange(member.id, false), [member.id])

        const loadFiles = React.useCallback(async () => {
          loadSeqRef.current += 1
          const seq = loadSeqRef.current
          setFiles((current) => (current.status === 'ready' ? Object.assign({}, current, { refreshing: true }) : current))
          try {
            const response = await actions.memberFiles(teamId, member.id, sessionId)
            if (seq !== loadSeqRef.current) return
            // A Host that echoes the session must answer for this scope.
            if (typeof response.sessionId === 'string' && sessionId !== null && response.sessionId !== sessionId) return
            setFiles({ status: 'ready', memory: memberFileOf(response.memory), skills: memberFileOf(response.skills), archive: response.archive ?? null, limits: response.limits ?? null })
          } catch (error) {
            if (seq !== loadSeqRef.current) return
            // Old Host: fall back to the snapshot strings (whole-file editing).
            setFiles((current) => Object.assign({}, current, { status: isUnknownActionError(error) ? 'legacy' : 'error', error: errorText(error), refreshing: false }))
          }
        }, [teamId, member.id, sessionId])
        React.useEffect(() => () => { loadSeqRef.current += 1 }, [])
        React.useEffect(() => {
          if (drawer !== null && drawer.memberId === member.id && drawer.scope !== scope) setDrawer(null)
        }, [scope])
        // Refetch when the Host reports a change: mtime/hash when present,
        // otherwise the byte sizes (lite) or the snapshot text length (full).
        const fileStamp = [
          member.files?.mtime, member.files?.hash, member.files?.memoryMtime, member.files?.skillsMtime,
          member.files?.memoryBytes, member.files?.skillsBytes, member.files?.archiveBytes,
          typeof member.memory === 'string' ? member.memory.length : '', typeof member.skills === 'string' ? member.skills.length : '',
        ].map((value) => value ?? '').join(':')
        React.useEffect(() => { void loadFiles() }, [loadFiles, fileStamp])
        React.useEffect(() => {
          if (files.status === 'ready') return
          setFiles((current) => Object.assign({}, current, { memory: memberFileOf(member.memory), skills: memberFileOf(member.skills) }))
        }, [member.memory, member.skills])

        async function saveProfile(override = {}) {
          const next = Object.assign({}, edit, override)
          const response = await perform('profile', () => actions.updateMember({
            teamId,
            memberId: member.id,
            name: next.name,
            provider: next.provider,
            model: next.model,
            reasoningEffort: next.reasoningEffort,
            prompt: next.prompt,
            role: next.role.trim(),
            responsibilities: next.responsibilities,
          }))
          if (response === null) return false
          clearFormDraft(draftKey)
          syncedRef.current = next
          setEdit(next)
          env.showToast(t('members.saved'))
          return true
        }

        async function saveDrawer(value) {
          if (drawer === null || drawer.scope !== scope) return
          if (drawer.field === 'prompt') {
            setEdit((current) => Object.assign({}, current, { prompt: value }))
            if (await saveProfile({ prompt: value })) setDrawer(null)
            return
          }
          const kind = drawer.field
          let response
          if (drawer.index === 'all') {
            response = await perform('drawer', () => actions.saveMemberFiles(teamId, member.id, kind === 'memory' ? value : undefined, kind === 'skills' ? value : undefined, sessionId ?? undefined))
          } else {
            response = await perform('drawer', () => actions.saveMemberEntry(teamId, member.id, sessionId, kind, Number.isInteger(drawer.index) ? drawer.index : null, value))
          }
          if (response === null) return
          setDrawer(null)
          void loadFiles()
        }

        async function deleteEntry(kind, entry) {
          const response = await perform(`delete:${kind}:${entry.index}`, () => actions.deleteMemberEntry(teamId, member.id, sessionId, kind, entry.index))
          setConfirm(null)
          if (response !== null) void loadFiles()
        }

        async function compressMemory() {
          const response = await perform('compress', () => actions.compressMemberMemory(teamId, member.id, sessionId))
          if (response === null) return
          env.setNotice({ kind: 'info', text: response.compressed ? tn('members.memoryCompressed', response.moved) : t('members.memoryNoop') })
          void loadFiles()
        }

        async function removeMember() {
          const response = await perform('remove', () => actions.removeMember(teamId, member.id))
          setConfirm(null)
          if (response === null) return
          clearFormDraft(draftKey)
          const archived = arrayOf(response.archivedNativeSessionIds).length
          env.showToast(archived > 0 ? tn('members.deletedArchived', archived) : t('members.deleted'))
          nav.drop('member', (entry) => entry.memberId === member.id)
        }

        const openDrawer = (field, index, initial, title) => setDrawer({ memberId: member.id, scope, field, index, initial: String(initial ?? ''), title })

        const longPreview = (text) => (text ? `${String(text).length > 240 ? `${String(text).slice(0, 240)}…` : text}` : t('members.previewEmpty'))

        function renderFileSection(kind) {
          const file = files[kind]
          const label = kind === 'memory' ? t('members.memory') : t('members.skills')
          const scope = kind === 'memory' ? t('members.memoryScope', { name: activeSession?.title ?? '' }) : t('members.skillsScope')
          const bytes = file.bytes ?? (kind === 'memory' ? member.files?.memoryBytes : member.files?.skillsBytes)
          const fieldClass = kind === 'memory' ? 'mc-team-memory-field' : 'mc-team-skills-field mc-team-experience-field'
          const loaded = file.text !== null
          const filesBusy = files.status === 'loading' || files.refreshing === true || pending.drawer === true
          const entries = files.status === 'ready' ? file.entries : null
          const expanded = expandedKinds[kind] === true
          const visible = entries === null ? [] : (expanded ? entries : entries.slice(-6))
          return h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 4 }, className: `mc-team-member-file mc-team-member-file-${kind}` },
            h(
              'div',
              { style: RS.actions },
              h('span', { style: RS.label }, label),
              h('span', { style: RS.quiet, className: kind === 'memory' ? 'mc-team-memory-scope' : 'mc-team-skills-scope' }, scope),
              h('span', { style: RS.headMain }),
              bytes !== null && bytes !== undefined ? h('span', { style: RS.count, title: label }, formatBytes(bytes)) : null,
              kind === 'memory' && Number.isFinite(member.files?.archiveBytes ?? files.archive?.bytes) ? h('span', { style: RS.count, title: t('members.archiveSize') }, `${t('members.archiveShort')} ${formatBytes(member.files?.archiveBytes ?? files.archive?.bytes)}`) : null,
            ),
            entries !== null
              ? h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: 4 }, className: `mc-team-long-field ${fieldClass}` },
                  entries.length === 0 ? h('div', { style: RS.quiet }, t('members.previewEmpty')) : null,
                  entries.length > visible.length ? h('button', { type: 'button', style: Object.assign({}, RS.link, { alignSelf: 'flex-start' }), onClick: () => setExpandedKinds((current) => Object.assign({}, current, { [kind]: true })) }, t('members.showAllEntries', { n: entries.length })) : null,
                  visible.map((entry) => {
                    const confirmKey = `${kind}:${entry.index}`
                    const body = String(entry.text ?? '').split('\n').filter((line) => !/^##\s/.test(line)).join(' ').replace(/\s+/g, ' ').trim()
                    return h(
                      'div',
                      { key: confirmKey, style: Object.assign({}, RS.row, { cursor: 'default', padding: '4px 8px' }), className: 'mc-team-member-entry', 'data-entry-index': entry.index },
                      h('div', { style: RS.rowHead },
                        h('span', { style: Object.assign({}, RS.name, { fontWeight: 600, flex: 1 }), title: entry.heading || t('members.entryHead') }, entry.heading || t('members.entryHead')),
                        h('button', { type: 'button', style: RS.small, className: 'mc-team-member-entry-edit', title: t('common.edit'), disabled: filesBusy, onClick: () => openDrawer(kind, entry.index, entry.text, `${label} · ${entry.heading || t('members.entryHead')}`) }, '✎'),
                        h('button', { type: 'button', style: RS.small, className: 'mc-team-member-entry-delete', title: t('members.deleteEntry'), disabled: filesBusy, onClick: () => setConfirm(confirmKey) }, '✕')),
                      body !== '' ? h('div', { style: RS.line, title: body }, body) : null,
                      confirm === confirmKey
                        ? h(InlineConfirm, { t, text: kind === 'memory' ? t('members.deleteMemoryEntryConfirm') : t('members.deleteEntryConfirm'), confirmLabel: t('members.deleteEntry'), pending: pending[`delete:${confirmKey}`] === true, onConfirm: () => void deleteEntry(kind, entry), onCancel: () => setConfirm(null) })
                        : null,
                    )
                  }),
                  h('div', { style: RS.actions },
                    h('button', { type: 'button', style: RS.small, className: `mc-team-member-entry-add mc-team-${kind}-add`, disabled: filesBusy, onClick: () => openDrawer(kind, null, '## ', `${label} · ${t('members.addEntry')}`) }, `+ ${t('members.addEntry')}`),
                    h('button', { type: 'button', style: RS.small, className: `mc-team-${kind}-whole`, title: t('members.editWholeHint'), disabled: filesBusy, onClick: () => openDrawer(kind, 'all', file.text ?? '', label) }, t('members.editWhole')),
                    kind === 'memory' ? h('button', { type: 'button', style: RS.small, className: 'mc-team-compress-memory', disabled: pending.compress === true, onClick: () => void compressMemory() }, pending.compress === true ? t('common.saving') : t('members.compressMemory')) : null),
                )
              : h(
                  React.Fragment,
                  null,
                  h('button', {
                    type: 'button',
                    style: Object.assign({}, styles.longField, { minHeight: 0, padding: '8px' }),
                    className: `mc-team-long-field ${fieldClass}`,
                    disabled: !loaded || filesBusy,
                    onClick: () => openDrawer(kind, 'all', file.text ?? '', label),
                  },
                  h('span', { style: Object.assign({}, file.text ? styles.longPreview : styles.longPreviewEmpty, { fontSize: 11 }) }, files.status === 'loading' && !loaded ? t('common.loading') : (loaded ? longPreview(file.text) : t('members.fileNotLoaded'))),
                  loaded ? h('span', { style: Object.assign({}, styles.longEditHint, { fontSize: 11 }) }, `${t('members.clickToEdit')} · ${tn('common.charCount', file.text.length)}`) : null),
                  kind === 'memory' && loaded ? h('div', { style: RS.actions }, h('button', { type: 'button', style: RS.small, className: 'mc-team-compress-memory', disabled: pending.compress === true, onClick: () => void compressMemory() }, t('members.compressMemory'))) : null,
                ),
          )
        }

        const codex = props.isCodexMember(member)
        const taskCounts = member.taskCounts ?? null
        const roleSupported = member.role !== undefined || member.responsibilities !== undefined
        return h(
          'div',
          { style: RS.body, className: 'mc-team-member-editor' },
          h(
            'div',
            { style: RS.section },
            taskCounts !== null && taskCounts.total > 0
              ? h('div', { style: RS.actions, className: 'mc-team-member-task-counts' }, TASK_STATUSES.map((status) => ((taskCounts[status] ?? 0) > 0 ? h('span', { key: status, style: RS.badge }, `${t(`tasks.status.${status}`)} ${taskCounts[status]}`) : null)))
              : null,
            h('label', { style: RS.label }, t('members.name')),
            h('input', { style: styles.input, className: 'mc-team-member-name', value: edit.name, onChange: (event) => setEdit(Object.assign({}, edit, { name: event.target.value })) }),
            h('label', { style: RS.label }, t('members.role')),
            h('input', { style: styles.input, className: 'mc-team-member-role', maxLength: 80, value: edit.role, placeholder: t('members.rolePlaceholder'), onChange: (event) => setEdit(Object.assign({}, edit, { role: event.target.value })) }),
            h('label', { style: RS.label }, t('members.responsibilities')),
            h('textarea', { style: Object.assign({}, styles.textarea, { minHeight: 56 }), className: 'mc-team-member-responsibilities', maxLength: 2000, value: edit.responsibilities, placeholder: t('members.responsibilitiesPlaceholder'), onChange: (event) => setEdit(Object.assign({}, edit, { responsibilities: event.target.value })) }),
            roleSupported ? null : h('div', { style: RS.hint }, t('members.roleUnsupported')),
            h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 } },
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } }, h('label', { style: RS.label }, t('members.provider')), props.providerField(edit.provider, (value) => setEdit(Object.assign({}, edit, { provider: value, model: props.firstModelFor(value), reasoningEffort: '' })), 'mc-team-provider')),
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } }, h('label', { style: RS.label }, t('members.model')), props.modelField(edit.provider, edit.model, (value) => setEdit(Object.assign({}, edit, { model: value, reasoningEffort: '' })), 'mc-team-model'))),
            String(edit.provider).toLowerCase() === 'codex' ? null : h('label', { style: RS.label }, t('members.effort')),
            String(edit.provider).toLowerCase() === 'codex' ? null : props.effortField(edit.provider, edit.model, edit.reasoningEffort, (value) => setEdit(Object.assign({}, edit, { reasoningEffort: value })), 'mc-team-effort'),
            h('label', { style: RS.label }, t('members.prompt')),
            h('button', {
              type: 'button',
              style: Object.assign({}, styles.longField, { minHeight: 0, padding: '8px' }),
              className: 'mc-team-long-field mc-team-prompt-field',
              onClick: () => openDrawer('prompt', null, edit.prompt, t('members.prompt')),
            }, h('span', { style: Object.assign({}, edit.prompt ? styles.longPreview : styles.longPreviewEmpty, { fontSize: 11 }) }, longPreview(edit.prompt)), h('span', { style: Object.assign({}, styles.longEditHint, { fontSize: 11 }) }, `${t('members.clickToEdit')} · ${tn('common.charCount', edit.prompt.length)}`)),
            h('div', { style: RS.actions },
              h('button', { type: 'button', style: RS.primary, className: 'mc-team-member-save', disabled: pending.profile === true || !dirty, onClick: () => void saveProfile() }, pending.profile === true ? t('common.saving') : t('members.save')),
              dirty ? h('button', { type: 'button', style: RS.button, className: 'mc-team-member-revert', onClick: () => { setEdit(baseline); clearFormDraft(draftKey) } }, t('members.revert')) : null,
              member.leader ? h('span', { style: RS.badge }, t('members.leader')) : isSecurityReviewer(member) ? null : h('button', { type: 'button', style: RS.button, className: 'mc-team-member-set-leader', disabled: pending.leader === true, onClick: () => void perform('leader', () => actions.setLeader(teamId, member.id)) }, t('members.setLeader')),
              h('button', { type: 'button', style: RS.small, className: 'mc-team-member-jobs', title: t('members.jobsClick'), onClick: () => props.openMemberJobs(member) }, `⚙ ${member.backgroundJobs ?? 0}`)),
          ),
          h('div', { style: Object.assign({}, RS.section, { borderTop: `1px solid ${T.border}` }) },
            codex ? h('div', { style: RS.hint }, t('members.codexFiles')) : null,
            renderFileSection('memory'),
            renderFileSection('skills'),
            h('div', { style: RS.hint }, t('members.skillsHint')),
            files.status === 'legacy' ? h('div', { style: RS.hint, className: 'mc-team-member-files-legacy' }, t('members.filesLegacy')) : null,
            files.status === 'error' ? h('div', { style: Object.assign({}, RS.hint, { color: T.error }) }, files.error) : null,
          ),
          h('div', { style: Object.assign({}, RS.section, { borderTop: `1px solid ${T.border}` }) },
            confirm === 'remove'
              ? h(InlineConfirm, { t, className: 'mc-team-member-delete-confirm', text: t('members.deleteArchiveConfirm', { name: member.name }), confirmLabel: t('members.delete'), pending: pending.remove === true, onConfirm: () => void removeMember(), onCancel: () => setConfirm(null) })
              : h('div', { style: RS.actions }, h('button', { type: 'button', style: RS.danger, className: 'mc-team-member-delete', onClick: () => setConfirm('remove') }, t('members.delete'))),
          ),
          drawer !== null && drawer.memberId === member.id && drawer.scope === scope
            ? h(RightTextDrawer, {
                key: `${drawer.field}:${drawer.index}`,
                t,
                tn,
                title: drawer.title,
                subtitle: member.name,
                initial: drawer.initial,
                pending: pending.drawer === true || pending.profile === true,
                onCancel: () => setDrawer(null),
                onSave: (value) => void saveDrawer(value),
              })
            : null,
        )
      }

      /** Group key of one native session row; tolerates Hosts without `role`. */
      function nativeSessionGroup(entry) {
        if (entry.archived === true) return 'archived'
        const role = typeof entry.role === 'string' ? entry.role : (entry.threadId ? 'thread' : 'primary')
        if (role === 'primary') return 'primary'
        if (role === 'thread') return 'thread'
        return 'secondary'
      }

      function MemberSessionsTab(props) {
        const { env, member } = props
        const { t, activeTeam, activeSession } = env
        const teamId = activeTeam?.id ?? ''
        const [pending, perform] = usePendingActions(env.setNotice)
        const [confirm, setConfirm] = React.useState(null)
        const [archivedOpen, setArchivedOpen] = React.useState(false)
        if (props.isCodexMember(member)) return h('div', { style: RS.body }, h('div', { style: Object.assign({}, RS.empty, { textAlign: 'left' }), className: 'mc-team-codex-no-native' }, t('members.codexNoNative')))
        const entries = sortNativeSessions(member.nativeSessions)
        const groups = { primary: [], thread: [], secondary: [], archived: [] }
        for (const entry of entries) groups[nativeSessionGroup(entry)].push(entry)
        const sessionTitle = (entry) => env.sessions.find((session) => session.id === entry.teamSessionId)?.title ?? entry.title ?? '—'

        async function openEntry(entry) {
          if (!hasNativeSessionId(entry.nativeSessionId)) return
          if (entry.archived === true) {
            let response = null
            try {
              response = await perform(`open:${entry.nativeSessionId}`, () => actions.archiveMemberSession(teamId, member.id, entry.nativeSessionId, false), { quietUnknown: true })
            } catch {
              response = await perform(`open:${entry.nativeSessionId}`, () => actions.unarchiveParticipantSession(teamId, entry.teamSessionId, member.id))
            }
            if (response === null) return
          }
          props.onOpenNativeId(entry.nativeSessionId)
        }

        async function setArchived(entry, archived) {
          try {
            await perform(`archive:${entry.nativeSessionId}`, () => actions.archiveMemberSession(teamId, member.id, entry.nativeSessionId, archived), { quietUnknown: true })
          } catch {
            if (archived) { env.setNotice({ kind: 'error', text: t('right.hostTooOld') }); return }
            await perform(`archive:${entry.nativeSessionId}`, () => actions.unarchiveParticipantSession(teamId, entry.teamSessionId, member.id))
          }
        }

        async function makePrimary(entry) {
          await perform(`primary:${entry.nativeSessionId}`, () => actions.setMemberSessionRole(teamId, member.id, entry.nativeSessionId, 'primary'))
        }

        async function resetEntry(entry) {
          const response = await perform(`reset:${entry.teamSessionId}`, () => actions.resetParticipantSession(teamId, entry.teamSessionId, member.id))
          setConfirm(null)
          if (response !== null) env.showToast(t('members.resetDone'))
        }

        function renderRow(entry, group) {
          const key = entry.nativeSessionId ?? `${entry.teamSessionId}:${entry.threadId ?? ''}`
          const running = entry.running === true || entry.status === 'running'
          const hasId = hasNativeSessionId(entry.nativeSessionId)
          const isActiveSession = entry.teamSessionId === activeSession?.id
          const origin = typeof entry.origin === 'string' && entry.origin !== 'create' && entry.origin !== 'legacy' ? entry.origin : null
          const title = group === 'thread' || entry.threadId ? (entry.threadTitle ?? entry.title) : sessionTitle(entry)
          return h(
            'div',
            { key, style: Object.assign({}, RS.row, { cursor: 'default' }), className: `mc-team-native-session-row is-${group}`, 'data-native-session-id': entry.nativeSessionId ?? '' },
            h('div', { style: RS.rowHead },
              running ? h('span', { style: Object.assign({}, styles.dot, { background: T.blue }) }) : null,
              h('span', { style: Object.assign({}, RS.name, { flex: 1, fontWeight: 600 }), title: entry.title }, title),
              isActiveSession && group === 'primary' ? h('span', { style: RS.badgeBlue }, t('right.currentSession')) : null,
              origin !== null ? h('span', { style: RS.badge }, t(`right.origin.${origin}`)) : null,
              entry.jobs > 0 ? h('span', { style: RS.badge, title: t('members.jobs') }, `⚙ ${entry.jobs}`) : null,
              h('span', { style: RS.quiet }, hasId ? statusLabel(entry.status, t) : t('members.status.new'))),
            h('div', { style: RS.meta },
              group === 'thread' || group === 'secondary' ? h('span', null, sessionTitle(entry)) : null,
              h('span', { style: { fontFamily: T.mono, overflow: 'hidden', textOverflow: 'ellipsis' }, title: entry.nativeSessionId ?? '' }, entry.nativeSessionId ?? t('members.noNativeSessions')),
              Number.isFinite(entry.supersededAt) ? h('span', null, `· ${formatDateTime(entry.supersededAt)}`) : null),
            hasId
              ? h('div', { style: RS.actions },
                  h('button', { type: 'button', style: RS.small, className: 'mc-team-native-session-open', disabled: pending[`open:${entry.nativeSessionId}`] === true, onClick: () => void openEntry(entry) }, t('members.openShort')),
                  group === 'secondary' ? h('button', { type: 'button', style: RS.small, className: 'mc-team-native-session-primary', disabled: pending[`primary:${entry.nativeSessionId}`] === true, onClick: () => void makePrimary(entry) }, t('right.makePrimary')) : null,
                  group === 'archived'
                    ? h('button', { type: 'button', style: RS.small, className: 'mc-team-native-session-unarchive', disabled: pending[`archive:${entry.nativeSessionId}`] === true, onClick: () => void setArchived(entry, false) }, t('sessions.unarchive'))
                    : group !== 'primary' ? h('button', { type: 'button', style: RS.small, className: 'mc-team-native-session-archive', disabled: pending[`archive:${entry.nativeSessionId}`] === true, onClick: () => void setArchived(entry, true) }, t('sessions.archive')) : null,
                  group === 'primary' ? h('button', { type: 'button', style: RS.small, className: 'mc-team-native-session-reset', title: t('members.resetHint'), onClick: () => setConfirm(key) }, t('members.reset')) : null)
              : null,
            confirm === key
              ? h(InlineConfirm, { t, text: t('members.resetConfirmInline'), confirmLabel: t('members.reset'), pending: pending[`reset:${entry.teamSessionId}`] === true, onConfirm: () => void resetEntry(entry), onCancel: () => setConfirm(null) })
              : null,
          )
        }

        const section = (group, label, rows) => (rows.length === 0 ? null : h(
          React.Fragment,
          { key: group },
          h('div', { style: RS.sectionTitle }, label, h('span', { style: RS.count }, String(rows.length))),
          rows.map((entry) => renderRow(entry, group)),
        ))
        return h(
          'div',
          { style: RS.body, className: 'mc-team-native-sessions' },
          h(
            'div',
            { style: RS.list },
            entries.length === 0 ? h('div', { style: RS.empty }, t('members.noNativeSessions')) : null,
            section('primary', t('right.group.primary'), groups.primary),
            section('thread', t('right.group.thread'), groups.thread),
            section('secondary', t('right.group.secondary'), groups.secondary),
            groups.archived.length > 0
              ? h('button', { type: 'button', style: Object.assign({}, RS.link, { textAlign: 'left', marginTop: 4 }), className: 'mc-team-native-archived-toggle', onClick: () => setArchivedOpen((value) => !value) }, `${archivedOpen ? '▾' : '▸'} ${t('right.group.archived')} (${groups.archived.length})`)
              : null,
            archivedOpen ? groups.archived.map((entry) => renderRow(entry, 'archived')) : null,
          ),
        )
      }
