      function TeamErrorIcon() {
        return h(
          'svg',
          { width: 8, height: 8, viewBox: '0 0 8 8', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
          h('path', { d: 'M4 1.1 7.2 6.9H.8L4 1.1Z', stroke: 'currentColor', strokeWidth: 1.1, strokeLinejoin: 'round' }),
          h('path', { d: 'M4 3v1.7', stroke: 'currentColor', strokeWidth: 1.1, strokeLinecap: 'round' }),
          h('circle', { cx: 4, cy: 5.8, r: 0.55, fill: 'currentColor' }),
        )
      }

      function TeamSessionIcon() {
        return h(
          'svg',
          { width: 8, height: 8, viewBox: '0 0 8 8', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
          h('rect', { x: 1, y: 1.4, width: 6, height: 5.2, rx: 1.1, stroke: 'currentColor', strokeWidth: 1 }),
          h('path', { d: 'M3.2 3.1 5.2 4.6 3.2 6Z', fill: 'currentColor' }),
        )
      }

      function TeamJobIcon() {
        return h(
          'svg',
          { width: 8, height: 8, viewBox: '0 0 8 8', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
          h('circle', { cx: 4, cy: 4, r: 1.25, fill: 'currentColor' }),
          h('path', { d: 'M4 .7v1.2M4 6.1v1.2M.7 4h1.2M6.1 4h1.2M1.7 1.7l.9.9M5.4 5.4l.9.9M6.3 1.7l-.9.9M2.6 5.4l-.9.9', stroke: 'currentColor', strokeWidth: 0.9, strokeLinecap: 'round' }),
        )
      }

      // Acknowledging a member's error hides the red team icon badge until a
      // different error text arrives. Kept client-side because the underlying
      // participant status legitimately remains "error".
      const MEMBER_ERROR_ACK_KEY = 'dsh-team:member-error-acks'
      const memberErrorAckListeners = new Set()

      function memberErrorAckKey(teamId, memberId) {
        return `${String(teamId ?? '')}\n${String(memberId ?? '')}`
      }

      function readMemberErrorAcks() {
        try {
          const parsed = JSON.parse(window.localStorage?.getItem(MEMBER_ERROR_ACK_KEY) ?? 'null')
          return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
        } catch {
          return {}
        }
      }

      function writeMemberErrorAcks(acks) {
        try { window.localStorage?.setItem(MEMBER_ERROR_ACK_KEY, JSON.stringify(acks)) } catch { /* storage unavailable */ }
        for (const listener of memberErrorAckListeners) listener()
      }

      function isMemberErrorAcknowledged(teamId, memberId, signature) {
        const acks = readMemberErrorAcks()
        const key = memberErrorAckKey(teamId, memberId)
        return Object.prototype.hasOwnProperty.call(acks, key) && acks[key] === signature
      }

      function acknowledgeMemberError(teamId, memberId, signature) {
        const acks = readMemberErrorAcks()
        const key = memberErrorAckKey(teamId, memberId)
        if (acks[key] === signature) return
        acks[key] = signature
        writeMemberErrorAcks(acks)
      }

      function clearMemberErrorAcknowledgment(teamId, memberId) {
        const acks = readMemberErrorAcks()
        const key = memberErrorAckKey(teamId, memberId)
        if (!Object.prototype.hasOwnProperty.call(acks, key)) return
        delete acks[key]
        writeMemberErrorAcks(acks)
      }

      function TeamIcon() {
        const state = useStore(store)
        const teams = arrayOf(state.data?.teams)
        const active = teams.find((team) => team.id === state.data?.activeTeamId) ?? null
        const runningSessions = arrayOf(active?.sessions).reduce((total, session) => total + arrayOf(session.participants).filter((participant) => participant.running === true || participant.status === 'running').length, 0)
        const backgroundJobs = arrayOf(active?.members).reduce((total, member) => total + (Number(member.backgroundJobs) || 0), 0)
        const [memberErrorAckVersion, setMemberErrorAckVersion] = React.useState(0)
        React.useEffect(() => {
          const listener = () => setMemberErrorAckVersion((value) => value + 1)
          memberErrorAckListeners.add(listener)
          return () => memberErrorAckListeners.delete(listener)
        }, [])
        void memberErrorAckVersion
        const errorMembers = new Set()
        const memberById = new Map(arrayOf(active?.members).map((member) => [member.id, member]))
        for (const session of arrayOf(active?.sessions)) {
          for (const participant of arrayOf(session.participants)) {
            if (participant.status !== 'error') continue
            if (isMemberErrorAcknowledged(active?.id, participant.memberId, String(memberById.get(participant.memberId)?.lastError ?? ''))) continue
            errorMembers.add(participant.memberId)
          }
        }
        const errorCount = errorMembers.size
        let approval = 0
        let completed = 0
        for (const team of teams) {
          approval += Number(team?.notifications?.approval) || 0
          completed += Number(team?.notifications?.completed) || 0
        }
        const alertTotal = approval + completed
        const titleParts = []
        if (errorCount > 0) titleParts.push(pluralText(t, 'panel.errors', errorCount))
        if (alertTotal > 0) titleParts.push(t('panel.notifications', { approval, completed }))
        if (runningSessions > 0) titleParts.push(pluralText(t, 'panel.runningSessions', runningSessions))
        if (backgroundJobs > 0) titleParts.push(pluralText(t, 'panel.backgroundJobs', backgroundJobs))
        const title = titleParts.length > 0 ? titleParts.join(' · ') : t('panel.title')
        const badgeStyle = approval > 0 ? styles.iconBadgeWarn : completed > 0 ? styles.iconBadgeDone : null
        const badgeCount = approval > 0 ? approval : completed
        const iconRef = React.useRef(null)
        const [badgeOffset, setBadgeOffset] = React.useState(64)
        React.useLayoutEffect(() => {
          const icon = iconRef.current
          if (icon === null) return undefined
          const update = () => {
            const button = icon.closest('button')
            if (button === null) return
            const iconRect = icon.getBoundingClientRect()
            const buttonRect = button.getBoundingClientRect()
            const label = Array.from(button.children).find((child) => child !== icon.parentElement && !child.contains(icon))
            const labelRect = label?.getBoundingClientRect?.()
            const preferred = labelRect !== undefined && labelRect.width > 0 ? labelRect.right - iconRect.left + 7 : 34
            const maximum = Math.max(30, buttonRect.right - iconRect.left - 96)
            setBadgeOffset(Math.round(Math.max(30, Math.min(preferred, maximum))))
          }
          update()
          if (typeof ResizeObserver === 'function') {
            const observer = new ResizeObserver(update)
            observer.observe(icon.closest('button'))
            return () => observer.disconnect()
          }
          window.addEventListener('resize', update)
          return () => window.removeEventListener('resize', update)
        }, [])
        const badges = []
        if (errorCount > 0) badges.push(h('span', { key: 'errors', style: styles.teamErrorBadge, className: 'mc-team-icon-error-count', title: pluralText(t, 'panel.errors', errorCount), 'aria-label': pluralText(t, 'panel.errors', errorCount) }, h(TeamErrorIcon), errorCount > 99 ? '99+' : String(errorCount)))
        if (runningSessions > 0) badges.push(h('span', { key: 'sessions', style: styles.teamSessionBadge, className: 'mc-team-icon-session-count', title: pluralText(t, 'panel.runningSessions', runningSessions), 'aria-label': pluralText(t, 'panel.runningSessions', runningSessions) }, h(TeamSessionIcon), runningSessions > 99 ? '99+' : String(runningSessions)))
        if (backgroundJobs > 0) badges.push(h('span', { key: 'jobs', style: styles.teamJobBadge, className: 'mc-team-icon-job-count', title: pluralText(t, 'panel.backgroundJobs', backgroundJobs), 'aria-label': pluralText(t, 'panel.backgroundJobs', backgroundJobs) }, h(TeamJobIcon), backgroundJobs > 99 ? '99+' : String(backgroundJobs)))
        if (alertTotal > 0) badges.push(h('span', { key: 'notifications', style: Object.assign({}, styles.teamNotificationBadge, badgeStyle), className: 'mc-team-icon-notification-count', title: t('panel.notifications', { approval, completed }) }, badgeCount > 99 ? '99+' : String(badgeCount)))
        return h(
          'span',
          { ref: iconRef, className: `mc-team-icon${alertTotal > 0 ? ' is-alert' : ''}${approval > 0 ? ' is-approval-alert' : completed > 0 ? ' is-completed-alert' : ''}`, style: styles.icon, title },
          'T',
          badges.length > 0 ? h('span', { className: 'mc-team-badge-row', style: Object.assign({}, styles.teamBadgeRow, { left: badgeOffset }) }, ...badges) : null,
        )
      }

      /**
       * A failed render could otherwise leave the entire Team panel blank.
       * Keep the shell usable and offer a retry; API errors are handled inline.
       */
      class TeamPanelBoundary extends React.Component {
        constructor(props) {
          super(props)
          this.state = { error: null }
        }

        static getDerivedStateFromError(error) {
          return { error }
        }

        componentDidCatch(error, info) {
          console.error('dsh-team: panel render failed', error, info)
        }

        render() {
          if (this.state.error === null) return this.props.children
          return h(
            'div',
            { style: { padding: 28, maxWidth: 680, color: T.text, fontSize: 13 } },
            h('div', { style: { fontSize: 15, fontWeight: 700, marginBottom: 8 } }, this.props.title),
            h('pre', { style: { whiteSpace: 'pre-wrap', color: T.error, background: T.layer2, border: `1px solid ${T.border}`, borderRadius: 6, padding: 10, fontSize: 11 } }, String(this.state.error?.message ?? this.state.error)),
            h('button', { type: 'button', style: styles.primary, onClick: () => this.setState({ error: null }) }, this.props.retry),
          )
        }
      }

      // Register the entry points before optional integrations. A terminal or
      // shortcut service that is absent in an older shell must never prevent
      // the Team entry from appearing in the sidebar.
      ctx.slots.inject('conversation.input.right', () => ctx.slots.register({ name: 'conversation.input.right', id: 'dsh-team-native-resume', order: -100, locale: NS }, NativeResumeSend))
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'team', locale: NS }, () => h(TeamPanelBoundary, { title: t('panel.renderError'), retry: t('common.retry') }, h(TeamPage))))
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'team', order: 64, locale: NS, label: () => t('panel.title') }, TeamIcon))
      // The shell resets its active panel on every page load, so claiming it
      // once per load makes the Team panel the landing view; the user can
      // still switch away for the rest of the session.
      let defaultPanelClaimed = false
      try {
        ctx.effect(() => {
          if (defaultPanelClaimed) return undefined
          const layout = typeof ctx.layout === 'object' && ctx.layout !== null ? ctx.layout : undefined
          if (layout === undefined || typeof layout.selectPanel !== 'function') return undefined
          const trySelect = () => {
            if (defaultPanelClaimed) return
            try {
              layout.selectPanel('team')
              defaultPanelClaimed = true
            } catch {
              // The main panel slot may not be mounted yet; the interval and
              // the slot subscription below retry until it is.
            }
          }
          trySelect()
          const interval = setInterval(trySelect, 250)
          const dispose = ctx.slots.subscribe('main', trySelect)
          return () => { clearInterval(interval); if (typeof dispose === 'function') dispose() }
        }, 'dsh-team: default panel')
      } catch (error) {
        console.warn('dsh-team: default panel unavailable:', error)
      }
      try {
        ctx.effect(() => {
          const shortcuts = ctx.get('shortcuts')
          if (shortcuts === undefined || shortcuts === null || typeof shortcuts.register !== 'function') return undefined
          return shortcuts.register({
            id: 'team.terminal.open',
            label: () => t('terminal.open'),
            aliases: ['terminal', 'team terminal'],
            defaults: {
              'desktop:macos': { code: 'KeyT', modifiers: ['primary'] },
              'desktop:windows': { code: 'KeyT', modifiers: ['primary'] },
              'desktop:linux': { code: 'KeyT', modifiers: ['primary'] },
              'web:macos': { code: 'KeyT', modifiers: ['primary'] },
              'web:windows': { code: 'KeyT', modifiers: ['primary'] },
              'web:linux': { code: 'KeyT', modifiers: ['primary'] },
            },
            regions: ['page', 'editable', 'terminal'],
            modals: [],
            resolve: () => {
              const drawer = typeof document === 'undefined' ? null : document.querySelector('.mc-team-terminal-drawer')
              if (drawer !== null) return { status: 'handled', run: () => {} }
              const teamButton = typeof document === 'undefined' ? null : document.querySelector('.mc-team-terminal')
              if (teamButton !== null) return { status: 'handled', run: () => teamButton.click() }
              if (globalTerminalOpener === null) return { status: 'blocked', reason: t('terminal.unavailable') }
              return { status: 'handled', run: () => globalTerminalOpener() }
            },
          })
        }, 'dsh-team: terminal shortcut')
      } catch (error) {
        console.warn('dsh-team: terminal shortcut unavailable:', error)
      }
      try {
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'dsh-team-global-terminal', locale: NS }, GlobalTerminal))
      } catch (error) {
        console.warn('dsh-team: global terminal overlay unavailable:', error)
      }
