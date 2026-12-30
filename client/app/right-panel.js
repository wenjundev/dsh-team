      // ---- right panel: shell, team overview, member progress ----
      //
      // Visual scale inside the panel: 11px minimum text, 10px only for counts,
      // spacing from {2, 4, 8, 12, 16}. Rows never reserve height for empty data.
      const RS = {
        panel: { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0, height: '100%' },
        head: { padding: '8px 8px 8px 12px', borderBottom: `1px solid ${T.border}`, display: 'flex', alignItems: 'center', gap: 4, background: T.layer, flexShrink: 0, minHeight: 44, boxSizing: 'border-box' },
        headMain: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 },
        headTitle: { fontSize: 13, fontWeight: 700, color: T.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        headSub: { fontSize: 11, color: T.faint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        icon: { width: 28, height: 28, border: '1px solid transparent', background: 'transparent', borderRadius: 6, color: T.muted, fontSize: 15, lineHeight: 1, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, padding: 0 },
        headButton: { border: `1px solid ${T.border}`, background: T.bg, color: T.muted, borderRadius: 6, padding: '3px 8px', fontSize: 11, cursor: 'pointer', flexShrink: 0, whiteSpace: 'nowrap' },
        body: { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column' },
        tabs: { display: 'flex', gap: 4, padding: '0 12px', borderBottom: `1px solid ${T.border}`, background: T.layer, flexShrink: 0 },
        tab: { border: 0, borderBottom: '2px solid transparent', background: 'transparent', padding: '8px 8px 6px', fontSize: 12, color: T.muted, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 },
        tabOn: { color: T.text, fontWeight: 650, borderBottomColor: T.blue },
        list: { padding: 8, display: 'flex', flexDirection: 'column', gap: 4 },
        section: { padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 8 },
        sectionTitle: { fontSize: 11, fontWeight: 650, color: T.muted, display: 'flex', alignItems: 'center', gap: 4, margin: '4px 0 0' },
        count: { fontSize: 10, color: T.faint, fontWeight: 600, minWidth: 16, textAlign: 'center', border: `1px solid ${T.border}`, borderRadius: 999, padding: '0 4px', lineHeight: '14px' },
        row: { border: `1px solid ${T.border}`, background: T.bg, borderRadius: 6, padding: '8px', display: 'flex', flexDirection: 'column', gap: 4, cursor: 'pointer', outline: 'none', minWidth: 0 },
        rowHead: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 },
        avatarWrap: { position: 'relative', flexShrink: 0, display: 'inline-flex' },
        avatar: { width: 24, height: 24, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontSize: 10, fontWeight: 700 },
        avatarDot: { position: 'absolute', right: -2, bottom: -2, width: 9, height: 9, borderRadius: '50%', border: `2px solid ${T.bg}` },
        name: { fontSize: 12, fontWeight: 700, color: T.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
        meta: { fontSize: 11, color: T.faint, display: 'flex', gap: 4, alignItems: 'center', minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap' },
        line: { fontSize: 11, color: T.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
        taskLine: { fontSize: 11, color: T.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
        quiet: { fontSize: 11, color: T.faint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        badge: { fontSize: 10, padding: '0 6px', borderRadius: 999, border: `1px solid ${T.border}`, color: T.muted, flexShrink: 0, lineHeight: '16px' },
        badgeBlue: { fontSize: 10, padding: '0 6px', borderRadius: 999, border: `1px solid color-mix(in srgb, ${T.blue} 45%, transparent)`, color: T.blue, flexShrink: 0, lineHeight: '16px' },
        badgeWarn: { fontSize: 10, padding: '0 6px', borderRadius: 999, background: T.warn, color: '#fff', flexShrink: 0, lineHeight: '16px', fontWeight: 700 },
        badgeError: { fontSize: 10, padding: '0 6px', borderRadius: 999, background: T.error, color: '#fff', flexShrink: 0, lineHeight: '16px', fontWeight: 700 },
        alertBox: { border: `1px solid color-mix(in srgb, ${T.error} 35%, transparent)`, background: `color-mix(in srgb, ${T.error} 5%, ${T.bg})`, borderRadius: 6, padding: 8, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 },
        quietBox: { border: `1px solid ${T.border}`, background: T.bg, borderRadius: 6, padding: '4px 8px', display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: T.faint },
        link: { border: 0, background: 'transparent', color: T.blue, fontSize: 11, cursor: 'pointer', padding: 0, font: 'inherit', flexShrink: 0 },
        empty: { padding: '12px', color: T.faint, fontSize: 11, textAlign: 'center', lineHeight: 1.5 },
        label: { fontSize: 11, fontWeight: 650, color: T.muted },
        hint: { fontSize: 11, color: T.faint, lineHeight: 1.45 },
        button: { border: `1px solid ${T.borderStrong}`, background: T.layer2, color: T.text, borderRadius: 6, padding: '4px 10px', fontSize: 12, cursor: 'pointer', minHeight: 26 },
        small: { border: `1px solid ${T.border}`, background: T.bg, color: T.muted, borderRadius: 6, padding: '2px 8px', fontSize: 11, cursor: 'pointer', flexShrink: 0, whiteSpace: 'nowrap' },
        primary: { border: `1px solid ${T.brand}`, background: T.brand, color: T.onBrand, borderRadius: 6, padding: '4px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer', minHeight: 26 },
        danger: { border: `1px solid color-mix(in srgb, ${T.error} 55%, transparent)`, background: T.layer2, color: T.error, borderRadius: 6, padding: '4px 10px', fontSize: 12, cursor: 'pointer', minHeight: 26 },
        confirm: { border: `1px solid color-mix(in srgb, ${T.error} 40%, transparent)`, background: `color-mix(in srgb, ${T.error} 6%, ${T.bg})`, borderRadius: 6, padding: 8, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, color: T.text, lineHeight: 1.5 },
        actions: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' },
        footer: { flexShrink: 0, padding: '8px 12px', borderTop: `1px solid ${T.border}`, background: T.layer, display: 'flex', gap: 8 },
        footerButton: { flex: '1 1 0', minWidth: 0, padding: '6px 8px', border: `1px solid color-mix(in srgb, ${T.blue} 38%, transparent)`, borderRadius: 6, background: `color-mix(in srgb, ${T.blue} 9%, ${T.layer})`, color: T.blue, fontSize: 12, fontWeight: 650, cursor: 'pointer' },
        summary: { padding: '8px 12px', borderBottom: `1px solid ${T.border}`, display: 'flex', flexDirection: 'column', gap: 4, flexShrink: 0, background: T.bg },
        detailBody: { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 8 },
        sheet: { position: 'fixed', inset: 0, zIndex: 60, width: '100%', maxWidth: '100%', minWidth: 0, borderLeft: 0, boxShadow: 'none' },
      }

      const RIGHT_ACTIVITY_KINDS = new Set(['assistant', 'thinking', 'tool', 'tool-result', 'error', 'status'])
      function rightProgressItems(items) {
        return arrayOf(items).filter((item) => RIGHT_ACTIVITY_KINDS.has(item?.kind))
      }

      function rightActivityLabel(item, translate) {
        if (item === null || typeof item !== 'object') return ''
        const short = (value, limit = 96) => {
          const text = String(value ?? '').replace(/\s+/g, ' ').trim()
          return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
        }
        if (item.kind === 'assistant') return `${translate('progress.kind.assistant')} · ${short(item.text, 160)}`.trim()
        if (item.kind === 'user') return `${translate('progress.kind.user')} · ${short(item.text, 120)}`.trim()
        if (item.kind === 'thinking') return `${translate('progress.kind.thinking')} · ${short(item.text, 120)}`.trim()
        if (item.kind === 'tool') return `${item.name ?? 'tool'} ${short(item.text)}`.trim()
        if (item.kind === 'tool-result') return `${item.error ? 'error: ' : '→ '}${short(item.text)}`.trim()
        return short(item.text ?? item.kind ?? '')
      }

      function rightActivityColor(item) {
        if (item?.kind === 'tool') return T.blue
        if (item?.kind === 'tool-result') return item.error ? T.error : T.green
        if (item?.kind === 'error') return T.error
        if (item?.kind === 'assistant') return T.text
        return T.muted
      }

      function formatElapsed(ms) {
        if (!Number.isFinite(ms) || ms < 0) return ''
        const minutes = Math.floor(ms / 60000)
        if (minutes < 1) return '<1m'
        if (minutes < 60) return `${minutes}m`
        const hours = Math.floor(minutes / 60)
        return `${hours}h${minutes % 60 > 0 ? `${minutes % 60}m` : ''}`
      }

      /** Codex hides the model; otherwise drop the provider prefix and date suffix. */
      function shortModelName(entry) {
        if (String(entry?.provider ?? '').toLowerCase() === 'codex' || entry?.backend === 'codex') return 'Codex'
        const model = String(entry?.model ?? '')
        if (model === '') return '—'
        return model.split('/').pop().replace(/-\d{8}$/, '')
      }

      /** Snapshot `currentTask` when the Host sends it, else the newest `doing` task assigned to the member. */
      function currentTaskOf(member, tasks) {
        if (member?.currentTask !== null && typeof member?.currentTask === 'object') return member.currentTask
        let best = null
        for (const task of arrayOf(tasks)) {
          if (task.assigneeId !== member?.id || task.status !== 'doing') continue
          if (best === null || (Number(task.updatedAt) || 0) > (Number(best.updatedAt) || 0)) best = task
        }
        return best === null ? null : { id: best.id, number: best.number, title: best.title, status: best.status, since: best.statusAt ?? best.updatedAt ?? null }
      }

      function useNowTick(intervalMs) {
        const [now, setNow] = React.useState(() => Date.now())
        React.useEffect(() => {
          if (!(intervalMs > 0)) return undefined
          setNow(Date.now())
          const timer = setInterval(() => setNow(Date.now()), intervalMs)
          return () => clearInterval(timer)
        }, [intervalMs])
        return now
      }

      function rightMemberWorking(member, participant) {
        return member?.running === true || participant?.running === true || participant?.status === 'running'
      }

      function rightKeyActivate(handler) {
        return (event) => {
          if (event.target !== event.currentTarget) return
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          handler()
        }
      }

      function RightAvatar({ name, color, dotColor, working }) {
        return h(
          'span',
          { style: RS.avatarWrap },
          h('span', { style: Object.assign({}, RS.avatar, { background: color }) }, initialOf(name)),
          dotColor === null ? null : h('span', { style: Object.assign({}, RS.avatarDot, { background: dotColor }), className: `mc-team-member-status${working ? ' is-working' : ''}` }),
        )
      }

      // ---- shell ----
      function rightPanelTitle(entry, env) {
        const { t } = env
        if (entry.kind === 'member') {
          const member = env.memberById.get(entry.memberId) ?? null
          const participant = env.activeParticipants.find((item) => item.memberId === entry.memberId) ?? null
          const working = rightMemberWorking(member, participant)
          const status = statusLabel(working ? 'running' : (participant?.status ?? member?.status ?? 'offline'), t)
          return { title: member?.name ?? t('progress.detail'), subtitle: `${status} · ${shortModelName(member ?? participant)}${member?.reasoningEffort ? ` · ${member.reasoningEffort}` : ''}${member?.role ? ` · ${member.role}` : ''}` }
        }
        if (entry.kind === 'task') {
          const task = entry.taskId === null ? null : env.tasks.find((item) => item.id === entry.taskId) ?? null
          return { title: task === null ? t('tasks.createTitle') : `#${env.taskDisplayNumber(task)} ${task.title}`, subtitle: task === null ? t('tasks.newHint') : t('tasks.editTitle') }
        }
        if (entry.kind === 'session') return { title: t('session.settings'), subtitle: env.activeSession?.title ?? t('chat.noSession') }
        if (entry.kind === 'team') return { title: t('team.details'), subtitle: env.activeTeam?.name ?? '' }
        return { title: t('right.overview'), subtitle: env.activeSession?.title ?? t('chat.noSession') }
      }

      /**
       * Header (← back when the stack is deeper than the root, title, ✕
       * collapse) plus the body of the top entry. `renderEntry` builds the body
       * so editors can keep their form state in TeamPage.
       */
      function RightPanel({ env, nav, renderEntry, headExtra }) {
        const { t } = env
        const entry = nav.top
        const { title, subtitle } = rightPanelTitle(entry, env)
        const canGoBack = nav.depth > 1
        // Phones: 36px touch targets in the sheet header.
        const icon = env.mobile ? Object.assign({}, RS.icon, { width: 36, height: 36, fontSize: 18 }) : RS.icon
        return h(
          'div',
          { style: RS.panel, className: `mc-team-right-panel mc-team-right-kind-${entry.kind}`, 'data-right-kind': entry.kind, 'data-right-depth': nav.depth },
          h(
            'div',
            { style: RS.head, className: 'mc-team-right-head' },
            canGoBack
              ? h('button', { type: 'button', style: icon, className: 'mc-team-right-back mc-team-progress-back', title: t('right.back'), 'aria-label': t('right.back'), onClick: () => nav.back() }, '←')
              : null,
            h('div', { style: RS.headMain }, h('div', { style: RS.headTitle, className: 'mc-team-right-title', title }, title), subtitle ? h('div', { style: RS.headSub, title: subtitle }, subtitle) : null),
            headExtra ?? null,
            h('button', { type: 'button', style: icon, className: 'mc-team-right-close mc-team-progress-close', title: t('right.hide'), 'aria-label': t('right.hide'), onClick: () => nav.close() }, '✕'),
          ),
          renderEntry(entry),
        )
      }

      // ---- root: team overview ----
      function RightOverview({ env, progressData, onOpenMember, onOpenSupervisor }) {
        const { t, activeTeam, activeSession, activeParticipants, memberById, tasks } = env
        const startedRef = React.useRef(new Map())
        const anyRunning = activeParticipants.some((participant) => rightMemberWorking(memberById.get(participant.memberId), participant))
        const now = useNowTick(anyRunning ? 20000 : 0)
        const notifications = arrayOf(activeTeam?.notifications?.items)
        const supervisor = activeTeam?.supervisor ?? null
        const alerts = arrayOf(supervisor?.alerts).filter((alert) => {
          const member = memberById.get(alert?.memberId) ?? null
          if (member === null) return false
          const alertAt = Number(alert?.at) || 0
          const lastActivityAt = Number(member.lastActivityAt) || 0
          if (member.status !== 'error' && (!member.lastError || lastActivityAt > alertAt)) return false
          return true
        })
        const unreadAlerts = alerts.filter((alert) => alert.seen !== true)
        const latestAlert = unreadAlerts[unreadAlerts.length - 1] ?? null
        const rows = activeParticipants.map((participant) => {
          const member = memberById.get(participant.memberId) ?? null
          const working = rightMemberWorking(member, participant)
          // Hosts before v4 do not report when a turn started; remember the
          // first snapshot that showed the member running instead.
          const started = startedRef.current
          if (!working) started.delete(participant.memberId)
          else if (!started.has(participant.memberId)) started.set(participant.memberId, Number(participant.runningSince ?? member?.runningSince) || Date.now())
          const fetched = arrayOf(progressData[participant.memberId])
          const activity = rightProgressItems(arrayOf(participant.activity).length > 0 ? participant.activity : fetched).filter((item) => item.kind !== 'status')
          return { participant, member, working, since: started.get(participant.memberId) ?? null, latest: activity[activity.length - 1] ?? null }
        })
        // Same order as the left member list: newest activity first.
        rows.sort((left, right) => (Number(right.member?.lastActivityAt) || Number(right.latest?.at) || 0) - (Number(left.member?.lastActivityAt) || Number(left.latest?.at) || 0))
        return h(
          'div',
          { style: RS.body, className: 'mc-team-right-progress mc-team-right-overview' },
          supervisor !== null
            ? h(
                'div',
                { style: { padding: '8px 8px 0' } },
                unreadAlerts.length > 0
                  ? h(
                      'div',
                      { style: RS.alertBox, className: 'mc-team-overview-alerts' },
                      h('div', { style: RS.actions },
                        h('span', { style: RS.badgeError }, String(unreadAlerts.length)),
                        h('span', { style: { fontWeight: 650, color: T.error } }, t('right.alerts', { n: unreadAlerts.length })),
                        h('span', { style: RS.headMain }),
                        h('button', { type: 'button', style: RS.link, className: 'mc-team-overview-supervisor', onClick: onOpenSupervisor }, t('right.openSupervisor'))),
                      latestAlert !== null
                        ? h('div', { style: RS.line, title: String(latestAlert.detail ?? '') },
                            h('span', { className: 'mc-team-overview-alert-member' }, latestAlert.memberName ?? ''),
                            ` · ${latestAlert.kind === 'api_error' ? t('supervisor.alertApi') : t('supervisor.alertExit')} · ${String(latestAlert.detail ?? '').replace(/\s+/g, ' ')}`)
                        : null,
                    )
                  : h(
                      'div',
                      { style: RS.quietBox, className: 'mc-team-overview-alerts is-clear' },
                      h('span', { style: Object.assign({}, styles.dot, { background: T.green }) }),
                      h('span', { style: RS.headMain }, t('right.noAlerts')),
                      h('button', { type: 'button', style: RS.link, className: 'mc-team-overview-supervisor', onClick: onOpenSupervisor }, t('right.openSupervisor')),
                    ),
              )
            : null,
          h(
            'div',
            { style: RS.list, className: 'mc-team-right-progress-list' },
            activeSession === null
              ? h('div', { style: RS.empty }, t('chat.noSession'))
              : rows.length === 0
                ? h('div', { style: RS.empty }, t('progress.empty'))
                : rows.map(({ participant, member, working, since, latest }) => {
                    const task = currentTaskOf(member ?? { id: participant.memberId }, tasks)
                    const approval = notifications.find((item) => item.memberId === participant.memberId && item.kind === 'approval') ?? null
                    const status = working ? 'running' : (participant.status ?? member?.status ?? 'offline')
                    const errored = status === 'error' || member?.status === 'error'
                    const persistent = env.persistentErrors[participant.memberId] === true
                    // Hosts before this field only expose the last activity item's time.
                    const lastActiveAt = Number(member?.lastActivityAt) || Number(latest?.at) || 0
                    return h(
                      'div',
                      {
                        key: participant.memberId,
                        style: RS.row,
                        className: `mc-team-right-progress-item mc-team-overview-row${working ? ' is-working' : ''}`,
                        'data-member-id': participant.memberId,
                        role: 'button',
                        tabIndex: 0,
                        onClick: () => onOpenMember(participant.memberId),
                        onKeyDown: rightKeyActivate(() => onOpenMember(participant.memberId)),
                      },
                      h(
                        'div',
                        { style: RS.rowHead },
                        h(RightAvatar, { name: participant.name, color: env.memberColor(participant.memberId), dotColor: statusColor(status, persistent), working }),
                        h('span', { style: RS.name, className: 'mc-team-overview-member-name', title: participant.name }, participant.name),
                        member?.leader ? h('span', { style: RS.badge }, t('members.leader')) : null,
                        h('span', { style: RS.headMain }),
                        approval !== null ? h('span', { style: RS.badgeWarn, className: 'mc-team-overview-approval', title: t('progress.approval') }, t('right.approval')) : null,
                        errored ? h('span', { style: persistent ? RS.badgeError : RS.badgeWarn, className: 'mc-team-overview-error', title: String(member?.lastError ?? '') || t('members.errorRetrying') }, '!') : null,
                        h('span', { style: working ? RS.badgeBlue : RS.quiet, title: statusLabel(status, t) }, working ? `▶ ${formatElapsed(now - (since ?? now))}` : statusLabel(status, t)),
                        h('span', { style: RS.quiet, title: member?.model ?? participant.model ?? '' }, shortModelName(member ?? participant)),
                      ),
                      task !== null
                        ? h('div', { style: RS.taskLine, className: 'mc-team-overview-task', title: task.title }, `#${task.number ?? '?'} ${task.title}`)
                        : null,
                      latest !== null
                        ? h('div', { style: Object.assign({}, RS.line, { color: rightActivityColor(latest) }), className: 'mc-team-overview-activity', title: rightActivityLabel(latest, t) }, rightActivityLabel(latest, t))
                        : h('div', { style: RS.quiet, className: 'mc-team-overview-activity is-empty' }, t('progress.noActivity')),
                      h('div', {
                        style: Object.assign({}, RS.quiet, { marginTop: 1 }),
                        className: 'mc-team-overview-last-active',
                        title: lastActiveAt ? new Date(lastActiveAt).toLocaleString() : '',
                      }, formatTime(lastActiveAt) || '—'),
                    )
                  }),
          ),
        )
      }

      // ---- member panel ----
      const MEMBER_TABS = ['progress', 'profile', 'sessions']

      function MemberPanel(props) {
        const { env, nav, entry } = props
        const { t } = env
        const member = env.memberById.get(entry.memberId) ?? null
        if (member === null) return h('div', { style: RS.empty }, t('right.memberGone'))
        const participant = env.activeParticipants.find((item) => item.memberId === member.id) ?? null
        const tab = MEMBER_TABS.includes(entry.tab) ? entry.tab : 'progress'
        const sessionCount = arrayOf(member.nativeSessions).length
        return h(
          React.Fragment,
          null,
          h(
            'div',
            { style: RS.tabs, className: 'mc-team-member-tabs', role: 'tablist' },
            MEMBER_TABS.map((id) => h(
              'button',
              {
                key: id,
                type: 'button',
                role: 'tab',
                'aria-selected': tab === id,
                'data-tab': id,
                className: `mc-team-member-tab${tab === id ? ' is-active' : ''}`,
                style: Object.assign({}, RS.tab, tab === id ? RS.tabOn : undefined),
                onClick: () => nav.setMemberTab(id),
              },
              t(`right.tab.${id}`),
              id === 'sessions' && sessionCount > 0 ? h('span', { style: RS.count }, String(sessionCount)) : null,
            )),
          ),
          tab === 'progress'
            ? h(MemberProgressTab, { key: `${member.id}:${env.activeSession?.id ?? ''}`, env, member, participant, locateAt: entry.locateAt ?? null, locateSeq: entry.seq ?? 0, fallbackItems: props.progressData[member.id], onLocateLatest: props.onLocateLatest, onOpenReview: props.onOpenReview, onOpenNative: props.onOpenNative, onOpenTask: props.onOpenTask })
            : tab === 'profile'
              // Keyed by team + member + session: memory is per team session, so
              // content loaded for one session must never be saved under another.
              ? h(MemberProfileTab, Object.assign({ key: `${env.activeTeam?.id ?? ''}:${member.id}:${env.activeSession?.id ?? ''}`, member }, props.profileProps))
              : h(MemberSessionsTab, Object.assign({ key: member.id, member }, props.sessionsProps)),
        )
      }

      /** Progress detail: polls the member's native transcript while visible. */
      function MemberProgressTab({ env, member, participant, locateAt, locateSeq, fallbackItems, onLocateLatest, onOpenReview, onOpenNative, onOpenTask }) {
        const { t, activeTeam, activeSession } = env
        const [detail, setDetail] = React.useState(() => ({ items: isSecurityReviewer(member) ? [] : rightProgressItems(fallbackItems), loading: true, error: null }))
        const bodyRef = React.useRef(null)
        const followRef = React.useRef(!Number.isFinite(locateAt))
        const locateRef = React.useRef(Number.isFinite(locateAt) ? locateAt : null)
        const flashTimerRef = React.useRef(null)
        const teamId = activeTeam?.id ?? null
        const sessionId = activeSession?.id ?? null
        const refreshDetail = React.useCallback(async (force = false) => {
          if (teamId === null || sessionId === null) return
          if (!force && env.composerIsBusy()) return
          try {
            const response = await actions.nativeTranscript(teamId, sessionId, member.id, 200)
            const items = rightProgressItems(response.items)
            setDetail((current) => {
              const same = current.items.length === items.length && current.items.every((item, index) => item.id === items[index].id && item.text === items[index].text && item.reviewSessionId === items[index].reviewSessionId)
              if (same && !current.loading && current.error === null) return current
              return { items: same ? current.items : items, loading: false, error: null }
            })
          } catch (error) {
            setDetail((current) => Object.assign({}, current, { loading: false, error: errorText(error) }))
          }
        }, [teamId, sessionId, member.id])
        React.useEffect(() => {
          void refreshDetail(true)
          const timer = setInterval(() => void refreshDetail(false), 3000)
          return () => clearInterval(timer)
        }, [refreshDetail])
        React.useEffect(() => {
          if (!Number.isFinite(locateAt)) return
          locateRef.current = locateAt
          followRef.current = false
          setDetail((current) => Object.assign({}, current))
        }, [locateSeq])
        React.useEffect(() => () => { if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current) }, [])
        // Open at the newest row and keep following while the reader stays at
        // the bottom; a pending message locate wins once the rows are loaded.
        React.useLayoutEffect(() => {
          const body = bodyRef.current
          if (body === null) return undefined
          if (locateRef.current !== null && !detail.loading) {
            const target = locateRef.current
            locateRef.current = null
            const rows = Array.from(body.querySelectorAll('[data-progress-at]'))
            if (rows.length === 0) return undefined
            let best = rows[rows.length - 1]
            let bestDistance = Infinity
            for (const row of rows) {
              const at = Number(row.dataset.progressAt)
              if (!Number.isFinite(at)) continue
              const distance = Math.abs(at - target)
              if (distance < bestDistance) { best = row; bestDistance = distance }
            }
            body.scrollTop = Math.max(0, best.offsetTop - body.clientHeight / 2 + best.offsetHeight / 2)
            for (const row of rows) row.classList.remove('is-progress-located')
            best.classList.add('is-progress-located')
            if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current)
            flashTimerRef.current = setTimeout(() => { flashTimerRef.current = null; best.classList.remove('is-progress-located') }, 2600)
            return undefined
          }
          const toLatest = () => { if (followRef.current) body.scrollTop = body.scrollHeight }
          toLatest()
          const frame = requestAnimationFrame(toLatest)
          return () => cancelAnimationFrame(frame)
        }, [detail])
        const reviewer = isSecurityReviewer(member)
        const working = rightMemberWorking(member, participant)
        const task = currentTaskOf(member, env.tasks)
        const openTasks = env.tasks.filter((item) => item.assigneeId === member.id && item.status !== 'done' && item.id !== task?.id)
        const items = detail.items
        return h(
          'div',
          { style: Object.assign({}, RS.panel, { overflow: 'hidden' }), className: 'mc-team-right-progress mc-team-progress-detail', tabIndex: -1 },
          reviewer || task !== null || openTasks.length > 0 || participant === null
            ? h(
                'div',
                { style: RS.summary, className: 'mc-team-progress-summary' },
                reviewer ? h('div', { style: RS.hint }, t('right.approvalHistory'))
                  : participant === null ? h('div', { style: RS.hint }, t('right.notInSession')) : null,
                task !== null
                  ? h('div', { style: RS.actions },
                      h('span', { style: working ? RS.badgeBlue : RS.badge }, t('tasks.status.doing')),
                      h('button', { type: 'button', style: Object.assign({}, RS.link, { color: T.text, flex: 1, minWidth: 0, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }), className: 'mc-team-progress-current-task', title: task.title, onClick: () => onOpenTask(task.id) }, `#${task.number ?? '?'} ${task.title}`),
                      Number.isFinite(Number(task.since)) && Number(task.since) > 0 ? h('span', { style: RS.quiet }, formatElapsed(Date.now() - Number(task.since))) : null)
                  : null,
                openTasks.length > 0
                  ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 }, className: 'mc-team-progress-open-tasks' },
                      openTasks.slice(0, 4).map((item) => h('button', { key: item.id, type: 'button', style: Object.assign({}, RS.link, { color: T.muted, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }), title: item.title, onClick: () => onOpenTask(item.id) },
                        h('span', { style: { color: taskStatusColor(item.status), marginRight: 4 } }, t(`tasks.status.${item.status}`)), `#${item.number ?? '?'} ${item.title}`)),
                      openTasks.length > 4 ? h('span', { style: RS.quiet }, `+${openTasks.length - 4}`) : null)
                  : null,
              )
            : null,
          h(
            'div',
            {
              ref: bodyRef,
              style: RS.detailBody,
              className: 'mc-team-progress-detail-body',
              onScroll: (event) => {
                const node = event.currentTarget
                followRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 32
              },
            },
            detail.loading && items.length === 0 ? h('div', { style: RS.empty }, t('common.loading')) : null,
            detail.error !== null ? h('div', { style: Object.assign({}, RS.hint, { color: T.error }) }, detail.error) : null,
            !detail.loading && detail.error === null && items.length === 0 ? h('div', { style: RS.empty }, t('progress.detailEmpty')) : null,
            items.map((item) => reviewer && item.reviewSessionId
              ? h('button', {
                  key: item.id, type: 'button', className: 'mc-team-open-review-session',
                  style: Object.assign({}, RS.link, { textAlign: 'left', width: '100%', padding: '8px 0' }),
                  onClick: () => onOpenReview(member.id, item),
                }, item.text, ' · ', t('right.openReview'))
              : h(ProgressDetailEntry, { key: item.id, item, t })),
          ),
          h(
            'div',
            { style: RS.footer, className: 'mc-team-progress-detail-footer' },
            reviewer ? null : h('button', { type: 'button', style: RS.footerButton, className: 'mc-team-progress-locate-latest', title: t('progress.locateLatest'), onClick: () => onLocateLatest(member.id) }, t('progress.locateLatestShort')),
            (() => {
              const target = participant !== null && hasNativeSessionId(participant.nativeSessionId)
                ? participant
                : (reviewer ? arrayOf(member.nativeSessions).find((entry) => hasNativeSessionId(entry.nativeSessionId)) ?? null : null)
              return target !== null
                ? h('button', { type: 'button', style: RS.footerButton, className: 'mc-team-progress-session-footer', onClick: () => onOpenNative(target) }, t('progress.openSession'))
                : null
            })(),
            h('button', { type: 'button', style: Object.assign({}, RS.small, { alignSelf: 'center' }), className: 'mc-team-progress-refresh', title: t('progress.refresh'), onClick: () => void refreshDetail(true) }, '↻'),
          ),
        )
      }
