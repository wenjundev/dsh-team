      /**
       * Global ⌘T terminal for native Sessions.
       *
       * The team terminal is mounted inside TeamPage and therefore disappears
       * when the shell shows a native Session. This overlay owns a small
       * controller against the same Host PTY endpoints so the shortcut works
       * everywhere, with the same viewport and input as the team drawer.
       */
      function GlobalTerminal() {
        const [open, setOpen] = React.useState(false)
        const [teamId, setTeamId] = React.useState(null)
        const [terminalId, setTerminalId] = React.useState(null)
        const [tabs, setTabs] = React.useState([])
        const [view] = React.useState(() => createTerminalView(30, 100))
        const screen = useStore(view.chrome)
        const [busy, setBusy] = React.useState(false)
        const [error, setError] = React.useState('')
        const [workspace, setWorkspace] = React.useState('')
        const [copied, setCopied] = React.useState(false)
        const scroll = useTerminalScroll(open, teamId, terminalId, actions.terminalScroll, applyScreen, setError)
        const screenRef = React.useRef(null)
        const imeRef = React.useRef(null)
        const inputBusyRef = React.useRef(false)
        const terminalIdRef = React.useRef(null)
        const openRef = React.useRef(null)
        const openingRef = React.useRef(false)
        const readyRef = React.useRef(false)
        const pendingRef = React.useRef('')
        const flushTimerRef = React.useRef(null)
        const writeQueueRef = React.useRef(Promise.resolve())
        const copiedTimerRef = React.useRef(null)
        const flushRef = React.useRef(null)
        const closedTabsRef = React.useRef(new Set())

        function flashCopied() {
          setCopied(true)
          if (copiedTimerRef.current !== null) clearTimeout(copiedTimerRef.current)
          copiedTimerRef.current = setTimeout(() => { copiedTimerRef.current = null; setCopied(false) }, 1200)
        }

        function applyScreen(next, fromScroll = false) {
          if (!view.accept(next, fromScroll)) return
          if (!readyRef.current && next.lines.some((line) => /[$#%]\s*$/.test(terminalLineText(line)))) {
            readyRef.current = true
            setTimeout(() => flushRef.current?.(), 0)
          }
        }

        function clearTimers() {
          if (flushTimerRef.current !== null) { clearTimeout(flushTimerRef.current); flushTimerRef.current = null }
          if (copiedTimerRef.current !== null) { clearTimeout(copiedTimerRef.current); copiedTimerRef.current = null }
        }

        function resetTerminal() {
          clearTimers()
          terminalIdRef.current = null
          setTerminalId(null)
          setTabs([])
          view.reset()
          pendingRef.current = ''
          readyRef.current = false
        }

        function hideTerminal() {
          setOpen(false)
          resetTerminal()
        }

        function collapseTerminal() {
          setOpen(false)
        }

        function measureTerminalSize() {
          const node = screenRef.current
          if (node === null) return { cols: 100, rows: 30 }
          return {
            cols: Math.max(20, Math.min(240, Math.floor((node.clientWidth - 22) / 7.1))),
            rows: Math.max(5, Math.min(80, Math.floor((node.clientHeight - 18) / 16.7))),
          }
        }

        function focusTerminal() {
          setTimeout(() => imeRef.current?.focus?.(), 0)
        }

        function flushTerminalInput() {
          if (flushTimerRef.current !== null) { clearTimeout(flushTimerRef.current); flushTimerRef.current = null }
          if (!readyRef.current || inputBusyRef.current) return
          const data = pendingRef.current
          pendingRef.current = ''
          if (data.length === 0 || teamId === null || terminalId === null) return
          const activeTeamId = teamId
          const activeTerminalId = terminalId
          const epoch = view.epoch
          inputBusyRef.current = true
          writeQueueRef.current = writeQueueRef.current
            .then(() => actions.terminalSend(activeTeamId, data, false, activeTerminalId))
            .then((response) => {
              if (terminalIdRef.current === activeTerminalId && view.epoch === epoch) applyScreen(response.screen)
            })
            .catch((reason) => setError(errorText(reason)))
            .finally(() => {
              inputBusyRef.current = false
              if (pendingRef.current.length > 0 && readyRef.current) scheduleFlush()
            })
        }

        flushRef.current = flushTerminalInput

        function scheduleFlush() {
          if (flushTimerRef.current !== null) return
          flushTimerRef.current = setTimeout(() => {
            flushTimerRef.current = null
            flushRef.current?.()
          }, 8)
        }

        function writeTerminal(data) {
          if (terminalId === null) return
          pendingRef.current += data
          scheduleFlush()
        }

        function submitTerminalInput(data) {
          writeTerminal(data)
          flushTerminalInput()
        }

        function showTab(response, fallback) {
          clearTimers()
          pendingRef.current = ''
          readyRef.current = false
          setCopied(false)
          terminalIdRef.current = response.id ?? null
          setTerminalId(terminalIdRef.current)
          setTabs(Array.isArray(response.tabs) ? response.tabs : fallback)
          view.reset()
          applyScreen(response.screen)
          focusTerminal()
        }

        const openTerminal = async () => {
          if (open) {
            await newTab()
            return
          }
          if (openingRef.current) return
          openingRef.current = true
          try {
            if (terminalId !== null) {
              // The status cached while the overlay was collapsed stops updating, so ask
              // the host whether that shell survived: reopening a dead tab would only
              // flash its last screen before the poll closed it.
              const listed = teamId === null ? null : await actions.terminalList(teamId).catch(() => null)
              const alive = !Array.isArray(listed?.tabs)
                ? !terminalShellGone(screen.status)
                : listed.tabs.some((tab) => tab.id === terminalId && !terminalShellGone(tab.status))
              if (alive) {
                setOpen(true)
                focusTerminal()
                return
              }
              closedTabsRef.current.add(terminalId)
              await actions.terminalClose(teamId, terminalId).catch(() => null)
              resetTerminal()
            }
            setOpen(true)
            setBusy(true)
            setError('')
            const state = await request('/state')
            const team = arrayOf(state.teams).find((entry) => entry.id === state.activeTeamId) ?? arrayOf(state.teams)[0] ?? null
            if (team === null) throw new Error(t('terminal.unavailable'))
            const session = arrayOf(team.sessions).find((entry) => entry.id === team.activeSessionId) ?? null
            const selectedWorkspace = arrayOf(team.workspaces).find((entry) => entry.id === team.activeWorkspaceId) ?? null
            setTeamId(team.id)
            setWorkspace(session?.workspacePath ?? selectedWorkspace?.path ?? team.cwd ?? '')
            const size = measureTerminalSize()
            const response = await actions.terminalOpen(team.id, size.cols, size.rows)
            showTab(response, [])
          } catch (reason) {
            setError(errorText(reason))
          } finally {
            openingRef.current = false
            setBusy(false)
          }
        }
        openRef.current = openTerminal

        React.useEffect(() => {
          globalTerminalOpener = () => { void openRef.current?.() }
          return () => {
            if (globalTerminalOpener !== null) globalTerminalOpener = null
            clearTimers()
          }
        }, [])

        React.useEffect(() => {
          if (typeof window === 'undefined') return undefined
          const onKey = (event) => {
            if (!(event.metaKey === true || event.ctrlKey === true) || event.shiftKey === true || event.altKey === true) return
            if (String(event.key).toLowerCase() !== 't') return
            event.preventDefault()
            event.stopImmediatePropagation()
            const drawer = document.querySelector('.mc-team-terminal-drawer')
            if (drawer !== null) return
            const teamButton = document.querySelector('.mc-team-terminal')
            if (teamButton !== null && typeof teamButton.click === 'function') {
              teamButton.click()
              return
            }
            void openRef.current?.()
          }
          window.addEventListener('keydown', onKey, true)
          return () => window.removeEventListener('keydown', onKey, true)
        }, [])

        React.useEffect(() => {
          if (!open) return undefined
          const focus = () => imeRef.current?.focus?.()
          focus()
          const first = setTimeout(focus, 30)
          const second = setTimeout(focus, 220)
          return () => {
            clearTimeout(first)
            clearTimeout(second)
          }
        }, [open, terminalId, busy])

        React.useEffect(() => {
          if (!open || teamId === null || terminalId === null) return undefined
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
            const epoch = view.epoch
            void actions.terminalRead(teamId, terminalId, view.current.version).then((response) => {
              if (cancelled) return
              if (epoch === view.epoch && terminalIdRef.current === terminalId) applyScreen(response.screen)
              const delay = response.longPoll === true ? (response.screen?.status === 'running' ? 0 : 250) : 80
              if (delay === 0) queueMicrotask(read)
              else schedule(delay)
            }).catch(() => schedule(250))
          }
          read()
          return () => {
            cancelled = true
            if (timer !== null) clearTimeout(timer)
          }
        }, [open, teamId, terminalId])

        // `exit` and Ctrl+D end the shell, leaving nothing to show: close the tab
        // the way its close button does, so the last tab closes the overlay too.
        React.useEffect(() => {
          if (!open || terminalId === null || !terminalShellGone(screen.status)) return
          if (closedTabsRef.current.has(terminalId)) return
          closedTabsRef.current.add(terminalId)
          void closeTab(terminalId)
        }, [open, terminalId, screen.status])

        const switchTab = async (id) => {
          if (teamId === null || id === terminalId) return
          try {
            const size = measureTerminalSize()
            const response = await actions.terminalOpen(teamId, size.cols, size.rows, id)
            showTab(response, tabs)
          } catch (reason) {
            setError(errorText(reason))
          }
        }

        async function newTab() {
          if (teamId === null) return
          try {
            const size = measureTerminalSize()
            const response = await actions.terminalCreate(teamId, size.cols, size.rows)
            showTab(response, tabs)
          } catch (reason) {
            setError(errorText(reason))
          }
        }

        async function closeTab(id = terminalId) {
          if (teamId === null || id === null) return
          await actions.terminalClose(teamId, id).catch(() => null)
          const listed = await actions.terminalList(teamId).catch(() => null)
          const remaining = Array.isArray(listed?.tabs) ? listed.tabs : tabs.filter((tab) => tab.id !== id)
          setTabs(remaining)
          pendingRef.current = ''
          if (remaining.length === 0) {
            hideTerminal()
            return
          }
          const next = remaining[remaining.length - 1]
          try {
            const size = measureTerminalSize()
            const response = await actions.terminalOpen(teamId, size.cols, size.rows, next.id)
            showTab(response, remaining)
          } catch (reason) {
            setError(errorText(reason))
          }
        }

        if (!open) return null
        const rows = Number(screen.rows) || 30
        return h(
          'div',
          {
            style: styles.terminalDrawer,
            className: 'mc-team-global-terminal',
            role: 'dialog',
            'aria-label': t('terminal.title'),
          },
          h(
            'div',
            { style: styles.terminalHeader },
            h('span', { style: { fontWeight: 700, fontSize: 12.5 } }, `⌘T ${t('terminal.title')}`),
            h('span', { style: { color: '#8c93a0', fontSize: 10.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, workspace),
            copied ? h('span', { style: { color: T.green, fontSize: 10.5 } }, t('terminal.copied')) : null,
            h('span', { style: { flex: 1 } }),
            screen.hasScrollback
              ? h(
                  'span',
                  { style: { display: 'inline-flex', gap: 3, alignItems: 'center' } },
                  h('button', { type: 'button', style: styles.terminalScrollButton, title: t('terminal.scrollUp'), onClick: () => scroll(-Math.max(3, rows - 2)) }, '↑'),
                  h('button', { type: 'button', style: styles.terminalScrollButton, title: t('terminal.scrollDown'), onClick: () => scroll(Math.max(3, rows - 2)) }, '↓'),
                  screen.scrolled ? h('button', { type: 'button', style: styles.terminalScrollButton, title: t('terminal.scrollBottom'), onClick: () => scroll(1_000_000) }, '⇣') : null,
                )
              : null,
            h('button', { type: 'button', style: { background: 'transparent', border: '1px solid rgba(255,255,255,0.24)', color: '#e6e6e6', borderRadius: 5, padding: '2px 8px', fontSize: 10.5, cursor: 'pointer' }, className: 'mc-team-global-terminal-collapse', onClick: collapseTerminal }, t('terminal.collapse')),
            terminalId !== null
              ? h('button', { type: 'button', style: { background: 'transparent', border: '1px solid rgba(255,255,255,0.24)', color: '#e6e6e6', borderRadius: 5, padding: '2px 8px', fontSize: 10.5, cursor: 'pointer' }, className: 'mc-team-global-terminal-close-tab', onClick: () => void closeTab() }, t('terminal.closeTab'))
              : null,
          ),
          tabs.length > 0
            ? h(
                'div',
                { style: styles.terminalTabs },
                tabs.map((tab) => h('button', {
                  key: tab.id,
                  type: 'button',
                  style: Object.assign({}, styles.terminalTab, tab.id === terminalId ? styles.terminalTabOn : undefined),
                  onClick: () => void switchTab(tab.id),
                }, tab.title ?? tab.id)),
                h('button', { type: 'button', style: styles.terminalTab, title: t('terminal.new'), onClick: () => void newTab() }, '+'),
              )
            : null,
          h(TerminalScreen, {
            key: terminalId,
            view,
            screenRef,
            inputRef: imeRef,
            label: t('terminal.title'),
            className: 'mc-team-global-terminal-screen',
            write: writeTerminal,
            submit: submitTerminalInput,
            scroll,
            onCopied: flashCopied,
            collapse: collapseTerminal,
            notice: error,
            empty: busy ? t('terminal.running') : t('terminal.empty'),
          }),
        )
      }
