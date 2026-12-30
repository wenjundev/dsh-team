    function copyTerminalSelectionFrom(root, text, done) {
      if (!text) return false
      // Keep the snapshot for a denied Clipboard API call. The screen may
      // have changed by the time the browser delivers the rejection.
      function fallback() {
        if (!root.isConnected) return
        const onCopy = (event) => {
          if (!event.clipboardData) return
          event.preventDefault()
          event.clipboardData.setData('text/plain', text)
        }
        document.addEventListener('copy', onCopy, true)
        try {
          if (document.execCommand('copy')) done()
        } catch { /* clipboard unavailable */ }
        finally { document.removeEventListener('copy', onCopy, true) }
      }
      try {
        if (typeof navigator.clipboard?.writeText === 'function') {
          void navigator.clipboard.writeText(text).then(done, fallback)
        } else fallback()
      } catch { fallback() }
      return true
    }

    function focusTerminalIme(inputRef) {
      const node = inputRef?.current
      if (node === null || node === undefined || typeof node.focus !== 'function') return
      try { node.focus({ preventScroll: true }) } catch { try { node.focus() } catch { /* focus unavailable */ } }
    }

    // Resolve against the actual glyphs, not a guessed cell width. Offsets
    // remain valid across ANSI runs, wide characters and the cursor span.
    function terminalHit(row, text, x, y, word) {
      const rect = row.getBoundingClientRect()
      if (x <= rect.left || !text) return 0
      if (x >= rect.right) return text.length
      const pos = document.caretPositionFromPoint?.(x, y)
      const caret = pos ? document.createRange() : document.caretRangeFromPoint?.(x, y)
      if (pos) { caret.setStart(pos.offsetNode, pos.offset); caret.collapse(true) }
      if (!caret || !row.contains(caret.startContainer)) return text.length
      // The right half of a glyph returns the caret *after* that glyph.
      const trailing = word && caret.getBoundingClientRect().left > x
      caret.setStart(row, 0)
      return Math.min(text.length, Math.max(0, caret.toString().length - (trailing ? 1 : 0)))
    }

    function terminalWord(text, offset) {
      if (offset >= text.length) return [text.length, text.length]
      // Keep paths, URLs, hyphenated names and dotted identifiers together.
      const separator = /[\s()[\]{}'"`“”‘’│─]/
      const matches = /\s/.test(text[offset]) ? (c) => /\s/.test(c) : (c) => !separator.test(c)
      let start = offset
      let end = offset + 1
      if (matches(text[offset])) {
        while (start > 0 && matches(text[start - 1])) start -= 1
        while (end < text.length && matches(text[end])) end += 1
      }
      return [start, end]
    }

    function terminalEndpoint(row, offset) {
      const walker = document.createTreeWalker(row, window.NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode
        if (offset <= node.length) return [node, offset]
        offset -= node.length
      }
      return [row, row.childNodes.length]
    }

    // Track absolute buffer rows, with offsets relative to a single row.
    // A total character offset drifts whenever output above a selection changes.
    function mountTerminalSelection(lines, input, scroll, onCopied) {
      const root = lines.parentElement
      const history = new Map()
      let screen
      let top = 0
      let origin = null
      let range = null
      let mode = 1
      let pointer = null
      let moveFrame = null
      let edgeTimer = null
      const pixelsPerLine = 40
      let wheelRemainder = 0

      function clearHighlight() {
        const selection = window.getSelection()
        if (selection && lines.contains(selection.anchorNode)) selection.removeAllRanges()
      }

      function clear() {
        origin = null
        range = null
        history.clear()
        clearHighlight()
      }

      function copy() {
        if (!range) {
          const selection = window.getSelection()
          if (!selection || !lines.contains(selection.anchorNode) || !lines.contains(selection.focusNode)) return false
          return copyTerminalSelectionFrom(root, selection.toString(), onCopied)
        }
        const { start, end } = range
        const parts = []
        for (let row = start.row; row <= end.row; row += 1) {
          const text = history.get(row)
          if (text === undefined) return false
          parts.push(text.slice(row === start.row ? start.offset : 0, row === end.row ? end.offset : undefined))
        }
        return copyTerminalSelectionFrom(root, parts.join('\n'), onCopied)
      }

      function highlight() {
        const bottom = top + lines.childElementCount - 1
        if (!range || range.end.row < top || range.start.row > bottom) {
          clearHighlight()
          return
        }
        const { start, end, backward } = range
        const a = start.row < top ? [lines.firstChild, 0] : terminalEndpoint(lines.children[start.row - top], start.offset)
        const b = end.row > bottom ? [lines.lastChild, lines.lastChild.childNodes.length] : terminalEndpoint(lines.children[end.row - top], end.offset)
        const [from, to] = backward ? [b, a] : [a, b]
        const sel = window.getSelection()
        if (sel && (sel.anchorNode !== from[0] || sel.anchorOffset !== from[1] || sel.focusNode !== to[0] || sel.focusOffset !== to[1])) {
          sel.setBaseAndExtent(...from, ...to)
        }
      }

      function hit({ clientX: x, clientY: y }) {
        const rect = lines.getBoundingClientRect()
        const height = rect.height / lines.childElementCount
        const index = Math.max(0, Math.min(lines.childElementCount - 1, Math.floor((y - rect.top) / height)))
        const row = top + index
        const text = history.get(row)
        const offset = terminalHit(lines.children[index], text, x, rect.top + (index + 0.5) * height, mode === 2)
        const [start, end] = mode === 3 ? [0, text.length] : mode === 2 ? terminalWord(text, offset) : [offset, offset]
        return { start: { row, offset: start }, end: { row, offset: end } }
      }

      function extend() {
        moveFrame = null
        if (!pointer || !origin) return
        const target = hit(pointer)
        const backward = target.start.row < origin.start.row || (target.start.row === origin.start.row && target.start.offset < origin.start.offset)
        const start = backward ? target.start : origin.start
        const end = backward ? origin.end : target.end
        range = start.row === end.row && start.offset === end.offset ? null : { start, end, backward }
        highlight()
        const bounds = root.getBoundingClientRect()
        const outside = (y) => y - Math.max(bounds.top, Math.min(y, bounds.bottom))
        const distance = outside(pointer.clientY)
        if (!distance && edgeTimer !== null) {
          clearTimeout(edgeTimer)
          edgeTimer = null
        }
        if (distance && edgeTimer === null && (distance < 0 ? top > 0 : top < screen.scrollback)) {
          // Continue from the next painted viewport, not a free-running timer
          // that can queue more scrolls while the previous request is in flight.
          edgeTimer = setTimeout(() => {
            edgeTimer = null
            if (!pointer) return
            const delta = outside(pointer.clientY)
            if (delta) scroll(Math.sign(delta) * Math.min(5, Math.ceil(Math.abs(delta) / 16)))
          }, 45)
        }
      }

      function move(event) {
        if (!(event.buttons & 1)) { stop(); return }
        pointer = event
        if (moveFrame === null) moveFrame = requestAnimationFrame(extend)
      }

      function stop() {
        if (moveFrame !== null) cancelAnimationFrame(moveFrame)
        if (edgeTimer !== null) clearTimeout(edgeTimer)
        moveFrame = edgeTimer = pointer = null
        window.removeEventListener('mousemove', move)
        window.removeEventListener('mouseup', finish)
        window.removeEventListener('blur', stop)
      }

      function finish(event) {
        if (event.button !== 0) return
        if (moveFrame !== null) cancelAnimationFrame(moveFrame)
        pointer = event
        extend()
        stop()
        if (range) copy()
      }

      function remember() {
        screen.lines.forEach((line, i) => history.set(top + i, terminalLineText(line)))
      }

      function start(event) {
        if (event.button !== 0 || event.target === input.current || !lines.childElementCount) return
        event.preventDefault()
        stop()
        focusTerminalIme(input)
        const extendPrevious = event.shiftKey && origin !== null && history.has(origin.start.row)
        if (!extendPrevious) clear()
        remember()
        mode = Math.min(3, event.detail || 1)
        if (!extendPrevious) origin = hit(event)
        pointer = event
        extend()
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', finish)
        window.addEventListener('blur', stop)
      }

      function update(next) {
        if (origin && (next.bufferType !== screen.bufferType || next.cols !== screen.cols || !next.lines.length)) {
          stop()
          clear()
        }
        screen = next
        top = Number(next.scrollTop) || 0
        if (!origin || (!pointer && !range)) return
        // Never copy unrelated text after a command rewrites a selected row.
        if (range) {
          for (let i = Math.max(top, range.start.row); i <= Math.min(top + next.lines.length - 1, range.end.row); i += 1) {
            const start = i === range.start.row ? range.start.offset : 0
            const end = i === range.end.row ? range.end.offset : undefined
            if (history.get(i)?.slice(start, end) !== terminalLineText(next.lines[i - top]).slice(start, end)) {
              stop()
              clear()
              return
            }
          }
        }
        remember()
        if (pointer && moveFrame === null) extend()
        else if (range && document.activeElement === input.current) highlight()
      }

      function wheel(event) {
        if (!event.deltaY || event.ctrlKey || event.metaKey) return
        event.preventDefault()
        if (!screen.scrollback) return
        const delta = event.deltaY * (event.deltaMode === 1 ? pixelsPerLine : event.deltaMode === 2 ? screen.rows * pixelsPerLine : 1)
        if (delta * wheelRemainder < 0) wheelRemainder = 0
        wheelRemainder += delta
        const amount = Math.trunc(wheelRemainder / pixelsPerLine)
        wheelRemainder -= amount * pixelsPerLine
        if (amount) scroll(amount)
      }

      root.addEventListener('mousedown', start)
      root.addEventListener('wheel', wheel, { passive: false })
      return {
        update, copy, clear,
        dispose() {
          stop()
          root.removeEventListener('mousedown', start)
          root.removeEventListener('wheel', wheel)
        },
      }
    }

    /**
     * The interactive terminal keymap shared by the team terminal and the
     * native-session overlay. It only translates events; sending, scrolling and
     * copying stay with each terminal's own transport.
     */
    function handleTerminalKey(event, options) {
      const key = event.key
      const lower = key.length === 1 ? key.toLowerCase() : ''
      const write = options.write
      const submit = options.submit
      const rows = Number(options.rows) || 24
      // Escape belongs to a full-screen program (vim, less, fzf, …). At a shell
      // prompt it closes/hides the terminal instead, so the key can dismiss the
      // drawer without quitting the running program.
      if (key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (typeof options.onEscape === 'function' && options.onEscape() === true) return
        write('\x1b')
        return
      }
      if (event.metaKey && !event.ctrlKey && !event.altKey) {
        if (key === 'ArrowLeft') { event.preventDefault(); submit('\x01'); return }
        if (key === 'ArrowRight') { event.preventDefault(); submit('\x05'); return }
        if (key === 'Backspace') { event.preventDefault(); submit('\x15'); return }
        return
      }
      if (event.ctrlKey && event.shiftKey) {
        if (lower === 'v') {
          event.preventDefault()
          void navigator.clipboard?.readText?.().then((text) => { if (typeof text === 'string' && text.length > 0) write(text.replace(/\r?\n/g, '\r')) }).catch(() => {})
          return
        }
        return
      }
      if (event.ctrlKey) {
        if (key === 'ArrowLeft') { event.preventDefault(); submit('\x1b[1;5D'); return }
        if (key === 'ArrowRight') { event.preventDefault(); submit('\x1b[1;5C'); return }
        if (lower === 'a') { event.preventDefault(); submit('\x01'); return }
        if (lower === 'e') { event.preventDefault(); submit('\x05'); return }
        if (lower === 'b') { event.preventDefault(); submit('\x02'); return }
        if (lower === 'f') { event.preventDefault(); submit('\x06'); return }
        if (lower === 'c') { event.preventDefault(); submit('\x03'); return }
        if (lower === 'd') { event.preventDefault(); submit('\x04'); return }
        if (lower === 'k') { event.preventDefault(); submit('\x0b'); return }
        if (lower === 'l') { event.preventDefault(); submit('\x0c'); return }
        if (lower === 'u') { event.preventDefault(); submit('\x15'); return }
        if (lower === 'w') { event.preventDefault(); submit('\x17'); return }
        if (lower === 'y') { event.preventDefault(); submit('\x19'); return }
        return
      }
      if (event.altKey) {
        if (key === 'ArrowLeft' || lower === 'b') { event.preventDefault(); submit('\x1bb'); return }
        if (key === 'ArrowRight' || lower === 'f') { event.preventDefault(); submit('\x1bf'); return }
        return
      }
      if (key === 'PageUp' || key === 'PageDown') {
        event.preventDefault()
        const lines = Math.max(3, rows - 2)
        options.scroll(key === 'PageUp' ? -lines : lines)
        return
      }
      if (key === 'Home') { event.preventDefault(); submit('\x1b[H'); return }
      if (key === 'End') { event.preventDefault(); submit('\x1b[F'); return }
      if (key === 'Enter') { event.preventDefault(); submit('\r'); return }
      if (key === 'Backspace') { event.preventDefault(); write('\x7f'); return }
      if (key === 'Tab') { event.preventDefault(); write('\t'); return }
      if (key === 'ArrowUp') { event.preventDefault(); submit('\x1b[A'); return }
      if (key === 'ArrowDown') { event.preventDefault(); submit('\x1b[B'); return }
      if (key === 'ArrowRight') { event.preventDefault(); submit('\x1b[C'); return }
      if (key === 'ArrowLeft') { event.preventDefault(); submit('\x1b[D'); return }
      if (key === 'Delete') { event.preventDefault(); submit('\x1b[3~'); return }
      if (key.length === 1) { event.preventDefault(); write(key) }
    }
