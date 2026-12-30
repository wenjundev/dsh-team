    /** One single-line progress row; a click expands the full thinking/tool payload. */
    function ProgressDetailEntry(props) {
      const item = props.item
      const t = props.t
      const [expanded, setExpanded] = React.useState(false)
      if (item === null || typeof item !== 'object') return null
      const kind = item.kind
      if (kind === 'status') {
        return h('div', {
          style: styles.progressDetailStatus,
          className: 'mc-team-progress-detail-status',
          'data-progress-at': Number.isFinite(item.at) ? item.at : undefined,
          'data-progress-id': item.id,
        }, `${item.text}${item.turn ? ` · turn ${item.turn}` : ''}`)
      }
      const text = String(item.text ?? '')
      const firstLine = text.replace(/\s+/gu, ' ').trim()
      const label = kind === 'assistant'
        ? t('progress.kind.assistant')
        : kind === 'user'
          ? t('progress.kind.user')
          : kind === 'thinking'
            ? t('progress.kind.thinking')
            : kind === 'tool'
              ? `⚙ ${item.name ?? 'tool'}`
              : kind === 'tool-result'
                ? (item.error ? `✕ ${t('progress.kind.error')}` : `→ ${t('progress.kind.result')}`)
                : `✕ ${t('progress.kind.error')}`
      const labelStyle = kind === 'assistant'
        ? styles.progressDetailKindAssistant
        : kind === 'user'
          ? styles.progressDetailKindUser
          : kind === 'thinking'
            ? styles.progressDetailKindThinking
            : kind === 'tool-result'
              ? styles.progressDetailKindResult
              : kind === 'error' || (kind === 'tool-result' && item.error)
                ? styles.progressDetailKindError
                : styles.progressDetailKind
      return h(
        'div',
        { style: styles.progressDetailRow, className: 'mc-team-progress-detail-row', 'data-progress-at': Number.isFinite(item.at) ? item.at : undefined, 'data-progress-id': item.id },
        h(
          'button',
          {
            type: 'button',
            style: styles.progressDetailRowButton,
            className: 'mc-team-progress-row-toggle',
            title: firstLine,
            'aria-expanded': expanded,
            onClick: () => setExpanded((value) => !value),
          },
          h('span', { style: labelStyle }, label),
          h('span', { style: styles.progressDetailText }, firstLine === '' ? '—' : firstLine),
          h('span', { style: styles.progressDetailTime }, formatTime(item.at)),
        ),
        expanded ? h('pre', { style: styles.progressDetailExpanded, className: 'mc-team-progress-row-body' }, text) : null,
      )
    }

    /**
     * Invisible textarea that owns terminal keyboard focus. A plain div cannot
     * receive IME composition, which is why Chinese/Japanese input previously
     * failed. Printable keys still go through handleTerminalKey, while
     * composition and mobile virtual-keyboard text arrive through
     * composition/beforeinput events.
     */
    function TerminalImeInput(props) {
      const composing = React.useRef(false)
      const justComposed = React.useRef(false)
      const pendingPrintable = React.useRef(null)
      React.useEffect(() => () => clearTimeout(pendingPrintable.current?.timer), [])
      const finishPrintable = (send) => {
        const pending = pendingPrintable.current
        if (pending === null) return
        clearTimeout(pending.timer)
        pendingPrintable.current = null
        if (send) props.write(pending.key)
      }
      const sendText = (value) => {
        if (typeof value === 'string' && value.length > 0) props.write(value)
      }
      const onKeyDown = (event) => {
        const native = event.nativeEvent
        const modifierOnly = event.key === 'Shift' || event.key === 'Control' || event.key === 'Alt' || event.key === 'Meta' || event.key === 'CapsLock'
        // keyCode 229 marks the first key that starts an IME composition in
        // Chromium before compositionstart fires. Without this guard that first
        // letter reaches the PTY and is then repeated by the committed text.
        if (native?.isComposing === true
          || composing.current === true
          || justComposed.current === true
          || event.key === 'Process'
          || event.keyCode === 229
          || native?.keyCode === 229) return
        // Only the last pending key can start composition. Commit earlier
        // keys before a fast second keydown (including Enter) overtakes them.
        if (!modifierOnly) finishPrintable(true)
        // Resolve copy before ordinary typing clears the terminal selection.
        // Ctrl+C without a selection must still interrupt the running program.
        if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'c') {
          if (props.copy() || event.shiftKey || event.metaKey) {
            event.preventDefault()
            event.stopPropagation()
            return
          }
        }
        if (!modifierOnly) props.clearSelection()
        // Some IMEs emit an ordinary letter keydown before compositionstart
        // without keyCode 229. Send printable keys one task later so a
        // compositionstart that immediately follows can cancel the raw key.
        if (event.key.length === 1 && event.ctrlKey !== true && event.altKey !== true && event.metaKey !== true) {
          event.preventDefault()
          pendingPrintable.current = { key: event.key, timer: setTimeout(() => finishPrintable(true), 0) }
          return
        }
        handleTerminalKey(event, {
          write: props.write,
          submit: props.submit,
          scroll: props.scroll,
          rows: props.rows,
          onEscape: props.onEscape,
        })
      }
      return h('textarea', {
        ref: props.inputRef,
        className: 'mc-team-terminal-ime',
        tabIndex: 0,
        autoCapitalize: 'off',
        autoCorrect: 'off',
        spellCheck: false,
        'aria-label': props.label,
        style: Object.assign({}, styles.terminalIme, { left: 10 + Math.max(0, Number(props.cursorX) || 0) * 6.95, top: 8 + Math.max(0, Number(props.cursorRow) || 0) * 16.675 }),
        onKeyDown,
        onCompositionStart: () => {
          props.clearSelection()
          composing.current = true
          finishPrintable(false)
        },
        onCompositionEnd: (event) => {
          composing.current = false
          justComposed.current = true
          sendText(event.data)
          event.currentTarget.value = ''
          setTimeout(() => { justComposed.current = false }, 0)
        },
        onBeforeInput: (event) => {
          props.clearSelection()
          if (justComposed.current === true || composing.current === true || event.nativeEvent?.isComposing === true) return
          const data = event.nativeEvent?.data ?? event.data
          if (typeof data !== 'string' || data.length === 0) return
          event.preventDefault()
          sendText(data)
        },
        onInput: (event) => {
          if (justComposed.current === true || composing.current === true) return
          const value = event.currentTarget.value
          if (value.length === 0) return
          event.currentTarget.value = ''
          sendText(value)
        },
        onPaste: (event) => {
          finishPrintable(true)
          props.clearSelection()
          const text = event.clipboardData?.getData?.('text') ?? ''
          if (text.length === 0) return
          event.preventDefault()
          props.write(text.replace(/\r?\n/g, '\r'))
        },
      })
    }

    // xterm's default 16-color palette; 16..255 follow the standard cube and
    // grayscale layout so ANSI output matches the native terminal.
    const TERMINAL_PALETTE = [
      '#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5',
      '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#f2f2f2',
    ]
    const TERMINAL_DEFAULT_FG = '#d9dde5'
    const TERMINAL_DEFAULT_BG = '#111318'

    function terminalPaletteColor(index) {
      const value = Number(index)
      if (!Number.isFinite(value)) return null
      if (value >= 0 && value < 16) return TERMINAL_PALETTE[value]
      if (value >= 16 && value <= 231) {
        const cube = value - 16
        const channel = (part) => (part === 0 ? 0 : 55 + part * 40)
        const r = channel(Math.floor(cube / 36))
        const g = channel(Math.floor((cube % 36) / 6))
        const b = channel(cube % 6)
        return `rgb(${r}, ${g}, ${b})`
      }
      if (value >= 232 && value <= 255) {
        const gray = 8 + (value - 232) * 10
        return `rgb(${gray}, ${gray}, ${gray})`
      }
      return null
    }

    function terminalStyleCss(style) {
      if (style === null || style === undefined) return undefined
      let fg = null
      let bg = null
      if (style.fg !== undefined) fg = style.fgRgb === true ? `#${Number(style.fg).toString(16).padStart(6, '0')}` : terminalPaletteColor(style.fg)
      if (style.bg !== undefined) bg = style.bgRgb === true ? `#${Number(style.bg).toString(16).padStart(6, '0')}` : terminalPaletteColor(style.bg)
      if (style.inverse === true) {
        const nextFg = bg ?? TERMINAL_DEFAULT_BG
        const nextBg = fg ?? TERMINAL_DEFAULT_FG
        fg = nextFg
        bg = nextBg
      }
      const css = {}
      if (fg !== null) css.color = fg
      if (bg !== null) css.backgroundColor = bg
      if (style.bold === true) css.fontWeight = 700
      if (style.italic === true) css.fontStyle = 'italic'
      if (style.dim === true) css.opacity = 0.72
      if (style.underline === true || style.strikethrough === true) {
        css.textDecoration = [style.underline === true ? 'underline' : '', style.strikethrough === true ? 'line-through' : ''].filter(Boolean).join(' ')
      }
      return Object.keys(css).length === 0 ? undefined : css
    }

    function terminalLineText(line) {
      if (typeof line === 'string') return line
      return typeof line?.text === 'string' ? line.text : ''
    }

    /** True once the shell behind a terminal tab is gone; the tab has nothing left to show. */
    function terminalShellGone(status) {
      return status === 'exited' || status === 'killed'
    }

    /**
     * Render one styled terminal line. Without a cursor this returns text or
     * style spans; with a cursor the line is split around the cursor cell so
     * colors survive cursor placement.
     */
    function terminalLineNodes(line, styleTable, cursorIndex, cursorStyle) {
      const data = typeof line === 'string' ? { text: line, runs: null } : (line ?? { text: '', runs: null })
      const text = typeof data.text === 'string' ? data.text : ''
      const runs = Array.isArray(data.runs) ? data.runs : null
      const hasCursor = Number.isInteger(cursorIndex) && cursorIndex >= 0
      if (!hasCursor) {
        if (runs === null || runs.length === 0) return text === '' ? ' ' : text
        return runs.map((run, index) => h('span', { key: `run-${index}`, style: terminalStyleCss(styleTable?.[run[1]]) }, run[0]))
      }
      const chunks = runs === null || runs.length === 0 ? [[text, undefined]] : runs
      const nodes = []
      let offset = 0
      let inserted = false
      for (const [chunkText, styleIndex] of chunks) {
        const content = String(chunkText ?? '')
        const style = terminalStyleCss(styleTable?.[styleIndex])
        const relative = cursorIndex - offset
        if (!inserted && relative >= 0 && relative < content.length) {
          if (relative > 0) nodes.push(h('span', { key: `pre-${nodes.length}`, style }, content.slice(0, relative)))
          nodes.push(h('span', { key: 'cursor', className: 'mc-team-terminal-cursor', style: cursorStyle }, content.slice(relative, relative + 1) || ' '))
          inserted = true
          const after = content.slice(relative + 1)
          if (after !== '') nodes.push(h('span', { key: `post-${nodes.length}`, style }, after))
        } else if (content !== '') {
          nodes.push(h('span', { key: `chunk-${nodes.length}`, style }, content))
        }
        offset += content.length
      }
      if (!inserted) nodes.push(h('span', { key: 'cursor', className: 'mc-team-terminal-cursor', style: cursorStyle }, ' '))
      return nodes
    }
