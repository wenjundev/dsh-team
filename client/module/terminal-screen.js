    // A screen can arrive from the long poll, a write, a resize or a scroll.
    // Only the viewport subscribes to frames. Keep the rest of TeamPage out
    // of the hot path, even when every new line increases the scrollback.
    function createTerminalView(rows, cols) {
      const empty = { lines: [], cursorRow: -1, cursorX: 0, rows, cols, version: -1, status: 'new' }
      const frame = createStore(empty)
      const initialChrome = { rows, status: 'new', hasScrollback: false, scrolled: false }
      const chrome = createStore(initialChrome)
      let pending = null
      let current = empty
      let epoch = 0
      function publish() {
        pending = null
        frame.set(current)
      }
      function reset() {
        epoch += 1
        if (pending !== null) cancelAnimationFrame(pending)
        current = empty
        publish()
        chrome.set(initialChrome)
      }
      function accept(next, fromScroll = false) {
        if (!Array.isArray(next?.lines) || next.version < current.version) return false
        if (fromScroll) epoch += 1
        // Exit doesn't advance the PTY version. A scroll changes only viewTopY.
        if (next.version === current.version && next.scrollTop === current.scrollTop && next.scrollback === current.scrollback && next.status === current.status) return false
        current = next
        if (pending === null) pending = requestAnimationFrame(publish)
        const prev = chrome.get()
        const hasScrollback = next.scrollback > 0
        const scrolled = next.scrollTop < next.scrollback
        if (next.status !== prev.status || next.rows !== prev.rows || hasScrollback !== prev.hasScrollback || scrolled !== prev.scrolled) {
          chrome.set({ rows: next.rows, status: next.status, hasScrollback, scrolled })
        }
        return true
      }
      return { frame, chrome, accept, reset, get current() { return current }, get epoch() { return epoch } }
    }

    // The Host scrolls by a relative amount, so concurrent requests can
    // otherwise repaint old positions or move a newly opened tab.
    function useTerminalScroll(open, teamId, tabId, send, applyScreen, onError) {
      const queue = React.useRef(null)
      const apply = React.useRef(applyScreen)
      apply.current = applyScreen
      React.useLayoutEffect(() => {
        if (!open || teamId === null || tabId === null) return
        let pending = 0
        let frame = null
        let busy = false
        let disposed = false
        function enqueue(lines) {
          pending += lines
          if (!disposed && !busy && pending !== 0 && frame === null) frame = requestAnimationFrame(flush)
        }
        async function flush() {
          frame = null
          if (pending === 0) return
          const delta = pending
          pending = 0
          busy = true
          try {
            const result = await send(teamId, tabId, delta)
            if (!disposed) apply.current(result.screen, true)
          } catch (error) {
            if (!disposed) onError(errorText(error))
          } finally {
            busy = false
            enqueue(0)
          }
        }
        queue.current = enqueue
        return () => {
          disposed = true
          if (frame !== null) cancelAnimationFrame(frame)
          queue.current = null
        }
      }, [open, teamId, tabId, send, onError])
      return React.useCallback((lines) => queue.current?.(lines), [])
    }

    // Style numbers are local to each snapshot. Equal runs may still refer to
    // different colors after an unrelated line changes the palette order.
    const TerminalRow = React.memo(function TerminalRow({ line, palette, cursor }) {
      return h('div', { className: 'mc-team-terminal-line', style: styles.terminalLine },
        terminalLineNodes(line, palette, cursor, styles.terminalCursorSpan))
    }, (prev, next) => {
      if (prev.cursor !== next.cursor || terminalLineText(prev.line) !== terminalLineText(next.line)) return false
      const before = prev.line?.runs ?? []
      const after = next.line?.runs ?? []
      return before.length === after.length && after.every(([text, id], i) =>
        text === before[i][0] && next.colors[id] === prev.colors[before[i][1]])
    })

    function TerminalScreen(props) {
      const screen = useStore(props.view.frame)
      const linesRef = React.useRef(null)
      const selection = React.useRef(null)
      React.useLayoutEffect(() => {
        const controller = mountTerminalSelection(linesRef.current, props.inputRef, props.scroll, props.onCopied)
        selection.current = controller
        return () => {
          controller.dispose()
          selection.current = null
        }
      }, [props.inputRef, props.scroll])
      React.useLayoutEffect(() => { selection.current.update(screen) }, [screen])
      const colors = (screen.styles ?? []).map((style) => JSON.stringify(style))
      return h(
        'div',
        {
          ref: props.screenRef,
          tabIndex: -1,
          role: 'group',
          'aria-label': props.label,
          style: styles.terminalScreen,
          className: props.className,
        },
        h(TerminalImeInput, {
          inputRef: props.inputRef,
          label: props.label,
          cursorRow: screen.cursorRow,
          cursorX: screen.cursorX,
          write: props.write,
          submit: props.submit,
          scroll: props.scroll,
          copy: () => selection.current?.copy(),
          clearSelection: () => selection.current?.clear(),
          rows: screen.rows,
          onEscape: () => {
            if (screen.bufferType === 'alternate') return false
            props.collapse()
            return true
          },
        }),
        props.notice ? h('div', { style: styles.terminalNotice }, props.notice) : null,
        screen.lines.length === 0 ? h('div', { style: { color: '#8c93a0' } }, props.empty) : null,
        h('div', { ref: linesRef, className: 'mc-team-terminal-lines' },
          screen.lines.map((line, row) => h(TerminalRow, {
            key: (screen.scrollTop ?? 0) + row, line, palette: screen.styles, colors,
            cursor: row === screen.cursorRow ? Math.max(0, Number(screen.cursorX) || 0) : -1,
          }))),
      )
    }
