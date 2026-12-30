      // ---- documents recorded in the notepad ----
      const DOCS_EXTERNAL_PATH = 'M9 2h5v5M14 2L7 9M6 3H3v10h10v-3'
      const DOCS_PIN_PATH = 'M6 2h4v3l2 2v3H4V7l2-2V2M8 10v4'
      const DOCS_RESET_PATH = 'M13 8a5 5 0 1 1-1.5-3.5M11.5 1.5v3h3'
      const DOCS_RELOAD_PATH = 'M13.5 8a5.5 5.5 0 1 1-2-4.3M13.5 1.5v3h-3'
      const DOCS_ZOOMS = readerKit.zooms
      const DOCS_ORDER_PREFIX = 'dsh-team:docs-order:'
      function documentKindOf(path) {
        return /\.(?:md|markdown)$/i.test(path) ? 'MD' : /\.html?$/i.test(path) ? 'HTML' : null
      }

      function compactDocumentDir(path) {
        const parts = String(path).split('/').filter(Boolean)
        const directories = parts.slice(0, -1)
        if (directories.length === 0) return ''
        const tail = directories.slice(-2).join('/')
        return directories.length > 2 ? `…/${tail}/` : `${tail}/`
      }

      /** Turn one html-viewer URL into a document entry, or null for any other link. */
      function viewerDocumentOf(rawUrl, label, teamId, sessionId) {
        const reference = documentLinks.reference(rawUrl, teamId, sessionId)
        if (!reference) return null
        const url = new URL(reference, document.baseURI)
        const path = url.searchParams.get('path')
        const session = url.searchParams.get('session')
        const file = path.split('/').filter(Boolean).pop() ?? path
        const labelText = String(label ?? '').replace(/^[*`]+|[*`]+$/g, '').trim()
        return {
          id: JSON.stringify([session, path]),
          path,
          kind: documentKindOf(path),
          title: labelText || file.replace(/\.(md|markdown|html?)$/i, '') || file,
          displayPath: compactDocumentDir(path) + file,
          reference,
          url: url.href,
        }
      }

      /** A note always belongs to its source session, even after switching tabs. */
      function collectNotepadDocuments(notes, teamId) {
        const documents = []
        const seen = new Set()
        for (const note of arrayOf(notes)) {
          if (!note?.text) continue
          documentLinks.rewrite(note.text, teamId, note.sessionId, document.baseURI, (href, label) => {
            const entry = viewerDocumentOf(href, label)
            if (!entry || seen.has(entry.id)) return
            seen.add(entry.id)
            documents.push(entry)
          })
        }
        return documents
      }

      function readDocsOrder(teamId) {
        try {
          const list = JSON.parse(localStorage.getItem(DOCS_ORDER_PREFIX + String(teamId)) ?? '[]')
          return Array.isArray(list) ? list.filter((id) => typeof id === 'string') : []
        } catch {
          return []
        }
      }

      /** Reorder by the saved ids; documents added after the last drag keep their notepad order at the end. */
      function applyDocsOrder(documents, order) {
        if (order.length === 0) return documents
        const rank = new Map(order.map((id, index) => [id, index]))
        return documents
          .map((entry, index) => ({ entry, index }))
          .sort((left, right) => (rank.get(left.entry.id) ?? Infinity) - (rank.get(right.entry.id) ?? Infinity) || left.index - right.index)
          .map(({ entry }) => entry)
      }

      /**
       * Manual order of the notepad's document list. It lives in localStorage because it is a
       * reading preference of this browser, not team data the store or the tools need to see.
       */
      function useDocsOrder(teamId, documents) {
        const [order, setOrder] = React.useState(() => readDocsOrder(teamId))
        React.useEffect(() => { setOrder(readDocsOrder(teamId)) }, [teamId])
        const ordered = React.useMemo(() => applyDocsOrder(documents, order), [documents, order])
        /** Drop `id` right before or after `targetId`; the list is the source of the stored order. */
        const move = React.useCallback((id, targetId, place) => {
          if (id === targetId) return
          const ids = applyDocsOrder(documents, order).map((entry) => entry.id)
          const from = ids.indexOf(id)
          const to = ids.indexOf(targetId)
          if (from < 0 || to < 0) return
          ids.splice(from, 1)
          ids.splice(ids.indexOf(targetId) + (place === 'after' ? 1 : 0), 0, id)
          setOrder(ids)
          try {
            localStorage.setItem(DOCS_ORDER_PREFIX + String(teamId), JSON.stringify(ids))
          } catch {}
        }, [documents, order, teamId])
        return { documents: ordered, move }
      }

      function docsRect(preferred, width, height) {
        const w = Math.min(width - 32, Math.max(380, preferred?.width ?? Math.min(1160, width * 0.82)))
        const h = Math.min(height - 32, Math.max(240, preferred?.height ?? height * 0.86))
        return {
          width: Math.round(w), height: Math.round(h),
          left: Math.round(Math.max(16, Math.min(width - 16 - w, preferred?.left ?? (width - w) / 2))),
          top: Math.round(Math.max(16, Math.min(height - 16 - h, preferred?.top ?? (height - h) / 2))),
        }
      }

      function useDocsLayout(item, width, height, update) {
        const [preview, setPreview] = React.useState(null)
        const drag = React.useRef(null)
        const rect = docsRect(preview ?? item.rect, width, height)
        const full = width <= 640 || item.maximized

        function moved(event) {
          const { start, edge, x, y } = drag.current
          const dx = event.clientX - x
          const dy = event.clientY - y
          if (edge === 'move') return docsRect({ ...start, left: start.left + dx, top: start.top + dy }, width, height)
          const next = { ...start }
          if (edge === 'left') {
            const right = start.left + start.width
            next.left = Math.max(16, Math.min(start.left + dx, right - 380))
            next.width = right - next.left
          }
          if (edge === 'right' || edge === 'corner') next.width = Math.min(width - 16 - start.left, start.width + dx)
          if (edge === 'bottom' || edge === 'corner') next.height = Math.min(height - 16 - start.top, start.height + dy)
          return docsRect(next, width, height)
        }

        function cancel() {
          drag.current = null
          setPreview(null)
        }
        function bindings(edge) {
          return {
            onPointerDown: (event) => {
              if (full || event.button !== 0 || !event.isPrimary || drag.current || event.target.closest('button')) return
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
              drag.current = { start: rect, edge, x: event.clientX, y: event.clientY, pointer: event.pointerId }
              setPreview(rect)
            },
            onPointerMove: (event) => {
              if (drag.current?.pointer === event.pointerId) setPreview(moved(event))
            },
            onPointerUp: (event) => {
              if (drag.current?.pointer !== event.pointerId) return
              const next = moved(event)
              if (event.clientX !== drag.current.x || event.clientY !== drag.current.y) update({ rect: next })
              cancel()
            },
            onLostPointerCapture: cancel,
          }
        }
        function handle(name, edge, label) {
          return h('div', {
            className: name, title: t(label), role: 'separator', 'aria-label': t(label),
            'aria-orientation': edge === 'bottom' ? 'horizontal' : 'vertical',
            ...bindings(edge), onDoubleClick: () => update({ rect: null }),
          })
        }
        return {
          rect, full, dragging: preview !== null,
          titleBar: full ? {} : { ...bindings('move'), title: t('docs.move') },
          handles: full ? null : h(React.Fragment, null,
            handle('mc-team-docs-resize-x', 'left', 'docs.resizeWidth'),
            handle('mc-team-docs-resize-right', 'right', 'docs.resizeWidth'),
            handle('mc-team-docs-resize-y', 'bottom', 'docs.resizeHeight'),
            handle('mc-team-docs-grip', 'corner', 'docs.resize')),
        }
      }

      const DocumentFrame = React.memo(function DocumentFrame({ item, active, zoom, reload, control, onHide, onStatus }) {
        const frame = React.useRef(null)
        const callbacks = React.useRef(null)
        callbacks.current = { active, onHide, onStatus }
        const [attempt, setAttempt] = React.useState(0)
        const [status, setStatus] = React.useState('loading')
        const key = docsKey(item)
        const url = item.entry.url
        React.useLayoutEffect(() => {
          const saved = readerKit.read(key) ?? readerKit.read('dsh-team:docs-progress:' + JSON.stringify([item.teamId, item.id]))
          const hash = new URL(url).hash
          const report = (next) => {
            setStatus(next)
            callbacks.current.onStatus(next)
          }
          report('loading')
          const instance = readerKit.mount(frame.current, {
            base: document.baseURI, url, saved: hash && saved?.hash !== hash ? null : saved,
            onPosition: (point) => readerKit.write(key, { ...point, hash }),
            onReady: () => report('ready'),
            onEscape: () => { if (callbacks.current.active) callbacks.current.onHide() },
            onError: () => report('failed'),
          })
          control.current = instance
          return () => {
            instance.dispose()
            control.current = null
          }
        }, [key, url, attempt, reload])
        return h(React.Fragment, null,
          h('iframe', {
            key: reload + '-' + attempt, ref: frame, className: 'mc-team-docs-frame', title: item.entry.title,
            style: {
              visibility: status === 'ready' ? undefined : 'hidden',
              flex: 'none', width: `${100 / zoom}%`, height: `${100 / zoom}%`,
              transform: `scale(${zoom})`, transformOrigin: 'top left',
            },
            sandbox: 'allow-scripts', referrerPolicy: 'no-referrer',
          }),
          status === 'ready' ? null : h('div', { className: 'mc-team-docs-empty mc-team-docs-status', role: status === 'failed' ? 'alert' : 'status' },
            h(DocsIcon, { size: 26 }),
            h('strong', null, t(status === 'failed' ? 'docs.failed' : 'docs.loading')),
            status === 'failed' ? h('span', null, t('docs.checkPath')) : null,
            status === 'failed' ? h('button', { type: 'button', style: styles.button, className: 'mc-team-docs-retry', onClick: () => setAttempt((n) => n + 1) }, t('docs.retry')) : null))
      })

      const DOCS_CSS = `
        .mc-team-docs-panel {
          position: fixed; inset: 0; margin: auto; padding: 0; color: ${T.text}; background: ${T.bg};
          box-sizing: border-box; border: 1px solid ${T.borderStrong}; border-radius: 16px;
          width: min(530px, 100vw - 32px); max-width: calc(100vw - 32px); max-height: calc(100dvh - 32px);
          overflow: hidden; font: inherit; box-shadow: 0 24px 80px #0c163133, 0 3px 12px #0c163111; z-index: 60;
        }
        .mc-team-docs-panel[open] { display: flex; flex-direction: column; }
        .mc-team-docs-panel::backdrop { background: rgba(16, 24, 40, .25); }
        .mc-team-docs-panel.is-reading {
          display: flex; flex-direction: column; margin: 0; inset: auto; z-index: 100;
        }
        .mc-team-docs-panel.is-reading:not([open]) { visibility: hidden; pointer-events: none; }
        .mc-team-docs-panel.is-active { z-index: 61; }
        .mc-team-docs-panel.is-pinned .mc-team-docs-pin {
          color: ${T.blue}; background: color-mix(in srgb, ${T.blue} 12%, transparent);
        }
        .mc-team-docs-panel.is-reading.is-full { inset: 0; }
        .mc-team-docs-panel.is-dropdown { inset: auto; margin: 0; width: min(360px, 100vw - 32px); border-radius: 12px; }
        .mc-team-docs-panel.is-dropdown::backdrop { background: transparent; }
        .is-dropdown .mc-team-docs-header { min-height: 42px; padding: 0 8px 0 15px; gap: 8px; }
        .is-dropdown .mc-team-docs-header strong { font-size: 13px; }
        .is-dropdown .mc-team-docs-row { padding: 2px 4px; }
        .is-dropdown .mc-team-docs-row-open { padding: 8px 6px; }
        .is-dropdown .mc-team-docs-row .mc-team-docs-title { font-size: 13px; }
        .mc-team-docs-opened {
          display: inline-flex; align-items: center; gap: 5px; flex: none; padding: 3px 7px;
          color: color-mix(in srgb, ${T.blue} 78%, ${T.text}); font-size: 11px; font-weight: 550;
          background: color-mix(in srgb, ${T.blue} 9%, transparent); border-radius: 12px;
        }
        .mc-team-docs-opened::before { content: ""; width: 5px; height: 5px; background: currentColor; border-radius: 50%; }
        .mc-team-header.has-docs-shortcuts { container: docs-header / inline-size; }
        .mc-team-docs-actions, .mc-team-docs-shortcuts { display: flex; gap: 4px; align-items: center; flex: none; }
        .mc-team-docs-shortcuts button {
          display: inline-flex; align-items: center; justify-content: center; gap: 5px; height: 26px; cursor: pointer;
          padding: 0 7px; font: inherit; background: color-mix(in srgb, ${T.blue} 6%, transparent);
          border: 1px solid color-mix(in srgb, ${T.blue} 16%, transparent); border-radius: 6px; color: ${T.muted};
        }
        .mc-team-docs-shortcuts button:is(:hover, [aria-pressed=true], [aria-expanded=true]) {
          color: ${T.text}; background: color-mix(in srgb, ${T.blue} 12%, ${T.bg}); border-color: ${T.blue};
        }
        .mc-team-docs-shortcuts .mc-team-docs-number { color: ${T.blue}; font-size: 11px; font-weight: 650; }
        .mc-team-docs-shortcuts .mc-team-docs-title { font-size: 11.5px; font-weight: 500; max-width: clamp(44px, 7cqw, 104px); }
        .mc-team-docs-shortcuts .mc-team-docs-more { gap: 2px; padding: 0 5px; font: inherit; font-size: 11px; }
        .mc-team-docs-more svg { width: 12px; }
        @container docs-header (500px < width <= 675px) {
          .mc-team-docs-shortcuts .mc-team-docs-title { display: none; }
          .mc-team-docs-shortcuts .mc-team-docs-shortcut { min-width: 24px; padding: 0 5px; }
        }
        @container docs-header (max-width: 500px) {
          .mc-team-header > :not(.mc-team-docs-actions) { margin-bottom: 35px; }
          .mc-team-header > .mc-team-docs-actions { position: absolute; bottom: 6px; left: 10px; right: 10px; }
          .mc-team-docs-shortcuts { flex: 1; min-width: 0; }
          .mc-team-docs-shortcuts .mc-team-docs-shortcut { flex: 1; min-width: 0; padding: 0 5px; }
          .mc-team-docs-shortcuts .mc-team-docs-title { max-width: none; }
        }
        @container docs-header (max-width: 350px) {
          .mc-team-header > button { padding-inline: 3px !important; }
          .mc-team-header > div:first-of-type { min-width: 0 !important; }
        }
        .is-reading:not(.is-full) .mc-team-docs-header { cursor: grab; touch-action: none; user-select: none; }
        .is-reading.is-resizing .mc-team-docs-header { cursor: grabbing; }
        .is-reading .mc-team-docs-header .mc-team-docs-close:hover { color: ${T.error}; background: color-mix(in srgb, ${T.error} 9%, transparent); }
        .mc-team-docs-panel.is-full {
          width: 100%; height: 100dvh; max-width: none; max-height: none; border: 0; border-radius: 0;
          padding: env(safe-area-inset-top, 0px) 0 env(safe-area-inset-bottom, 0px);
        }
        .mc-team-docs-panel button { font: inherit; color: inherit; cursor: pointer; }
        .mc-team-docs-panel :is(button, input, a):focus-visible { outline: 2px solid ${T.blue}; outline-offset: -2px; }
        .mc-team-docs-header {
          display: flex; align-items: center; gap: 10px; padding: 0 12px 0 20px;
          min-height: 58px; border-bottom: 1px solid ${T.border}; flex: none;
        }
        .is-reading .mc-team-docs-header { min-height: 50px; padding-left: 12px; gap: 8px; }
        .mc-team-docs-header strong { font-size: 15px; font-weight: 650; }
        .mc-team-docs-header .mc-team-docs-title { font-size: 13px; min-width: 0; flex: 1; }
        .mc-team-docs-count {
          font-size: 11px; font-weight: 600; line-height: 19px; padding: 0 7px;
          border-radius: 10px; color: ${T.muted}; background: ${T.layer2}; font-variant-numeric: tabular-nums;
        }
        .mc-team-docs-header button {
          display: inline-flex; align-items: center; justify-content: center; gap: 6px; color: ${T.muted};
          height: 32px; min-width: 32px; border: 0; background: transparent; padding: 0 7px; border-radius: 7px;
        }
        .mc-team-docs-header button:hover { color: ${T.text}; background: ${T.layer2}; }
        .mc-team-docs-header .mc-team-docs-close { margin-left: auto; }
        .mc-team-docs-header kbd { color: ${T.muted}; font: 11px ${T.mono}; }
        .mc-team-docs-header button:disabled { opacity: .4; cursor: default; background: transparent; color: ${T.muted}; }
        .mc-team-docs-header .mc-team-docs-zoom-reset {
          font: 11px ${T.mono}; min-width: 44px; padding: 0 4px; font-variant-numeric: tabular-nums;
        }
        .mc-team-docs-divider { height: 17px; width: 1px; flex: none; background: ${T.borderStrong}; margin-right: 5px; }
        .mc-team-docs-catalog { display: flex; flex-direction: column; min-height: 0; max-height: 62dvh; }
        .mc-team-docs-search {
          flex: none; padding: 8px 12px; margin: 12px 16px 0; border-radius: 8px; border: 1px solid ${T.borderStrong};
          color: ${T.text}; font: inherit; background: ${T.layer};
        }
        .mc-team-docs-list {
          overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; padding: 8px;
        }
        .mc-team-docs-row {
          width: 100%; display: flex; align-items: center; gap: 4px; padding: 2px 6px;
          border-radius: 10px; box-sizing: border-box;
        }
        .mc-team-docs-row:is(:hover, :focus-within) { background: color-mix(in srgb, ${T.blue} 7%, ${T.bg}); }
        .mc-team-docs-row-open {
          flex: 1; min-width: 0; display: flex; align-items: center; gap: 13px; padding: 11px 6px;
          border: 0; border-radius: 8px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer;
        }
        .mc-team-docs-row-open:focus-visible { outline: 2px solid color-mix(in srgb, ${T.blue} 45%, transparent); outline-offset: -2px; }
        .mc-team-docs-row-open > svg { color: ${T.faint}; }
        .mc-team-docs-row-open:is(:hover, :focus-visible) > svg { color: ${T.blue}; }
        .mc-team-docs-copy-link { cursor:pointer; background:transparent; }
        .mc-team-docs-copy-link, .mc-team-docs-new-tab {
          display: inline-flex; flex: none; align-items: center; justify-content: center; gap: 5px; min-height: 32px;
          padding: 0 8px; border: 1px solid ${T.border}; border-radius: 7px; font-size: 12px; font-weight: 500;
          color: ${T.muted}; text-decoration: none; white-space: nowrap;
        }
        .mc-team-docs-copy-link:is(:hover, :focus-visible), .mc-team-docs-new-tab:is(:hover, :focus-visible) { color: ${T.blue}; border-color: currentColor; background: ${T.bg}; }
        .is-dropdown .mc-team-docs-new-tab span { display: none; }
        .mc-team-docs-row[draggable="true"] { cursor: grab; }
        .mc-team-docs-row.is-dragging { opacity: .45; }
        .mc-team-docs-row.is-drop-before { box-shadow: inset 0 2px 0 ${T.blue}; }
        .mc-team-docs-row.is-drop-after { box-shadow: inset 0 -2px 0 ${T.blue}; }
        .mc-team-docs-row-text { flex: 1; min-width: 0; }
        .mc-team-docs-title, .mc-team-docs-path { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .mc-team-docs-title { font-weight: 600; font-size: 14px; line-height: 1.45; }
        .mc-team-docs-path { margin-top: 3px; color: ${T.muted}; font: 11px/1.5 ${T.mono}; }
        .mc-team-docs-kind {
          display: inline-flex; align-items: center; justify-content: center; font: 600 10.5px ${T.mono};
          letter-spacing: .02em; color: color-mix(in srgb, ${T.blue} 70%, ${T.text}); background: color-mix(in srgb, currentColor 9%, ${T.bg});
          border-radius: 7px; height: 32px; width: 46px; flex: none;
        }
        .mc-team-docs-kind.is-md { color: color-mix(in srgb, ${T.green} 65%, ${T.text}); }
        .mc-team-docs-header .mc-team-docs-kind { width: auto; padding: 0 7px; height: 22px; border-radius: 5px; }
        .mc-team-docs-empty {
          display: flex; flex: 1; min-height: 0; flex-direction: column; align-items: center; text-align: center;
          gap: 9px; padding: 32px 22px; overflow: auto; color: ${T.muted}; line-height: 1.6;
        }
        .mc-team-docs-empty::before, .mc-team-docs-empty::after { content: ""; margin: auto; }
        .mc-team-docs-empty strong { font-size: 15px; color: ${T.text}; }
        .mc-team-docs-empty button { margin-top: 6px; }
        .mc-team-docs-body { display: flex; flex: 1; min-height: 0; overflow: hidden; position: relative; }
        .mc-team-docs-status { position: absolute; inset: 0; justify-content: center; }
        .mc-team-docs-warning { display:flex; align-items:center; justify-content:space-between; gap:8px; background:${T.layer2}; color:${T.warn}; padding:8px 12px; }
        .mc-team-docs-header .mc-team-docs-popout { color:${T.blue}; border:1px solid color-mix(in srgb,${T.blue} 35%,transparent); background:color-mix(in srgb,${T.blue} 7%,transparent); white-space:nowrap; flex:none; }
        .mc-team-docs-tools { display:flex; align-items:center; gap:3px; }
        .mc-team-docs-header .mc-team-docs-options { display:none; }
        .mc-team-docs-panel.is-reading { container-type:inline-size; }
        @container (max-width: 690px) {
          .is-reading .mc-team-docs-header { position:relative; padding:0 8px; gap:5px; }
          .is-reading .mc-team-docs-header .mc-team-docs-kind, .is-reading .mc-team-docs-divider { display:none; }
          .mc-team-docs-header .mc-team-docs-options { display:inline-flex; }
          .mc-team-docs-tools { display:none; }
          .mc-team-docs-tools.is-open { display:flex; position:absolute; right:6px; top:calc(100% + 4px); z-index:4; border:1px solid ${T.border}; border-radius:9px; padding:4px; background:${T.layer}; max-width:calc(100% - 12px); flex-wrap:wrap; box-shadow:0 6px 16px #0c163126; }
        }
        @container (max-width: 350px) {
          .mc-team-docs-popout span { display:none; }
        }
        .mc-team-docs-frame { flex: 1; width: 100%; height: 100%; border: 0; background: white; }
        .mc-team-docs-panel.is-resizing .mc-team-docs-frame { pointer-events: none; }
        .mc-team-docs-panel [role=separator] { position: absolute; touch-action: none; user-select: none; }
        .mc-team-docs-resize-x, .mc-team-docs-resize-right { top: 10px; bottom: 16px; width: 6px; cursor: ew-resize; }
        .mc-team-docs-resize-x { left: 0; }
        .mc-team-docs-resize-right { right: 0; }
        .mc-team-docs-resize-y { bottom: 0; height: 7px; left: 10px; right: 18px; cursor: ns-resize; }
        .mc-team-docs-grip {
          right: 0; bottom: 0; width: 20px; height: 20px; cursor: nwse-resize;
          background: linear-gradient(135deg, transparent 32%, ${T.faint} 32% 37%, transparent 37% 49%, ${T.faint} 49% 54%, transparent 54%);
        }
        .mc-team-docs-panel [role=separator]:hover { background-color: color-mix(in srgb, ${T.blue} 15%, transparent); }
        @media (max-width: 640px) {
          .mc-team-docs-catalog { max-height: none; flex: 1; }
          .mc-team-docs-header button { min-height: 40px; min-width: 40px; }
          .mc-team-docs-header .mc-team-docs-kind, .mc-team-docs-header kbd { display: none; }
          .mc-team-docs-row-open { gap: 10px; }
          .mc-team-docs-new-tab { min-height: 40px; padding-inline: 11px; }
          .mc-team-docs-new-tab span { display: none; }
        }
        @media (prefers-reduced-motion: no-preference) {
          .mc-team-docs-panel[open]:not(.is-reading) { animation: mc-team-docs-in .14s ease-out; }
          @keyframes mc-team-docs-in { from { opacity: 0; transform: translateY(5px); } }
        }
      `

      function docsSymbol(path) {
        return h('svg', {
          width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        }, h('path', { d: path }))
      }

      function docsBadge(kind) {
        return h('span', { className: `mc-team-docs-kind${kind === 'MD' ? ' is-md' : ''}` }, kind)
      }

      function DocsShortcuts({ docs }) {
        const { opened, request } = docs
        if (!opened.length) return null
        return h('div', { className: 'mc-team-docs-shortcuts', role: 'group', 'aria-label': t('docs.opened') },
          opened.slice(0, 3).map((entry, index) => h('button', {
            key: entry.id, type: 'button', className: 'mc-team-docs-shortcut',
            title: entry.title + '\n' + entry.path, 'aria-label': t('docs.resume', { title: entry.title }),
            'aria-pressed': request?.id === entry.id, onClick: () => docs.show(entry),
          }, h('span', { className: 'mc-team-docs-number' }, index + 1),
          h('span', { className: 'mc-team-docs-title' }, entry.title))),
          opened.length > 3 ? h('button', {
            type: 'button', className: 'mc-team-docs-more', 'aria-haspopup': 'dialog',
            title: t('docs.all'), 'aria-label': t('docs.all'), 'aria-expanded': !!request?.anchor,
            onClick: (event) => docs.catalog(null, event.currentTarget),
          }, '+' + (opened.length - 3), docsSymbol('M4 6l4 4 4-4')) : null)
      }

      function CopyDocumentLink({ entry }) {
        const [copied, setCopied] = React.useState(false)
        React.useEffect(() => {
          if (!copied) return
          const timer = setTimeout(() => setCopied(false), 1600)
          return () => clearTimeout(timer)
        }, [copied])
        const label = t(copied ? 'chat.copied' : 'docs.copyLink')
        return h('button', {
          type: 'button', className: 'mc-team-docs-copy-link', title: label, 'aria-label': label,
          onClick: async () => {
            const href = new URL(entry.reference, document.baseURI).href
            if (await writeTextToClipboard(href)) setCopied(true)
            else window.prompt(t('docs.copyLink'), href)
          },
        }, docsSymbol(copied ? 'M2 8l4 4 8-8' : 'M6 5h7v9H6zM3 11H2V2h7v1'))
      }

      function DocsCatalog({ docs, documents, mobile, viewportWidth, viewportHeight, onOpenNotepad, onReorder }) {
        const panelRef = React.useRef(null)
        const lastRow = React.useRef(null)
        const [query, setQuery] = React.useState('')
        const [drag, setDrag] = React.useState(null)
        const { request, opened, hide } = docs
        const visible = request.id === null
        const anchor = request.anchor
        const entries = anchor ? opened : documents
        const searchable = entries.length > 6
        const filter = searchable ? query.trim().toLowerCase() : ''
        const matches = filter ? entries.filter((entry) => `${entry.title} ${entry.path}`.toLowerCase().includes(filter)) : entries
        const title = t(anchor ? 'docs.opened' : 'docs.open')
        // Reordering only makes sense on the unfiltered document list: a filtered view hides the rows a move would cross.
        const reorderable = !anchor && filter === '' && typeof onReorder === 'function' && documents.length > 1
        const dropPlace = (event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          return event.clientY - rect.top > rect.height / 2 ? 'after' : 'before'
        }

        React.useLayoutEffect(() => {
          if (!visible) return
          const panel = panelRef.current
          panel.showModal()
          const target = lastRow.current ?? panel.querySelector('.mc-team-docs-search, .mc-team-docs-row-open, .mc-team-docs-open-notepad')
          target?.focus({ preventScroll: true })
          lastRow.current?.scrollIntoView({ block: 'nearest' })
          return () => panel.close()
        }, [visible])

        if (!visible) return null
        const button = anchor?.getBoundingClientRect()
        const dropdown = button ? {
          top: button.bottom + 6, left: Math.max(16, button.right - Math.min(360, viewportWidth - 32)),
          maxHeight: Math.max(120, viewportHeight - button.bottom - 18),
        } : undefined
        return h('dialog', {
          ref: panelRef, id: 'mc-team-docs-panel', 'aria-label': title,
          className: 'mc-team-docs-panel' + (anchor ? ' is-dropdown' : mobile ? ' is-full' : ''),
          style: dropdown,
          onCancel: (event) => { event.preventDefault(); hide() },
          onClick: (event) => {
            if (event.target !== event.currentTarget) return
            const rect = event.currentTarget.getBoundingClientRect()
            if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) hide()
          },
        },
        h('div', { className: 'mc-team-docs-header' },
          h(DocsIcon, { size: 17 }),
          h('strong', null, title),
          h('span', { className: 'mc-team-docs-count' }, String(entries.length)),
          h('button', {
            type: 'button', className: 'mc-team-docs-close', title: t('docs.hint'), 'aria-label': t('docs.closeList'), onClick: hide,
          }, h('kbd', null, 'Esc'), docsSymbol('M4 4l8 8M12 4l-8 8'))),
        h('div', { className: 'mc-team-docs-catalog' },
          searchable ? h('input', {
            className: 'mc-team-docs-search', value: query, placeholder: t('docs.search'), 'aria-label': t('docs.search'),
            onChange: (event) => setQuery(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) panelRef.current.querySelector('.mc-team-docs-row-open')?.click()
            },
          }) : null,
          entries.length === 0
            ? h('div', { className: 'mc-team-docs-empty' },
                h(DocsIcon, { size: 28 }),
                h('strong', null, t('docs.emptyTitle')),
                h('span', null, t('docs.emptyBody')),
                h('button', { type: 'button', style: styles.button, className: 'mc-team-docs-open-notepad', onClick: onOpenNotepad }, t('docs.openNotepad')))
            : h('div', { className: 'mc-team-docs-list' },
                matches.length === 0 ? h('div', { className: 'mc-team-docs-empty' }, t('docs.noMatch')) : null,
                matches.map((entry) => {
                  const tabLabel = t('docs.openInTab', { title: entry.title })
                  const open = opened.some((item) => item.id === entry.id)
                  const windowItem = docs.windows.find((item) => item.teamId === docs.teamId && item.id === entry.id)
                  const detached = !!windowItem?.reader
                  const state = detached ? (windowItem.offline ? 'docs.disconnected' : 'docs.separate')
                    : (windowItem?.pinned && !windowItem.folded) || request.from === entry.id ? 'docs.reading' : 'docs.minimized'
                  const dragging = drag?.id === entry.id
                  const dropping = drag && drag.id !== entry.id && drag.overId === entry.id ? drag.place : null
                  return h('div', {
                    key: entry.id,
                    className: 'mc-team-docs-row' + (dragging ? ' is-dragging' : '') + (dropping ? ` is-drop-${dropping}` : ''),
                    draggable: reorderable,
                    onDragStart: reorderable ? (event) => {
                      event.dataTransfer.effectAllowed = 'move'
                      event.dataTransfer.setData('text/plain', entry.id)
                      setDrag({ id: entry.id, overId: null, place: 'before' })
                    } : undefined,
                    onDragOver: reorderable && drag ? (event) => {
                      event.preventDefault()
                      const place = dropPlace(event)
                      setDrag((current) => current && (current.overId !== entry.id || current.place !== place) ? { ...current, overId: entry.id, place } : current)
                    } : undefined,
                    onDragLeave: reorderable && drag ? (event) => {
                      if (event.currentTarget.contains(event.relatedTarget)) return
                      setDrag((current) => current && current.overId === entry.id ? { ...current, overId: null } : current)
                    } : undefined,
                    onDrop: reorderable && drag ? (event) => {
                      event.preventDefault()
                      if (drag.id !== entry.id) onReorder(drag.id, entry.id, dropPlace(event))
                      setDrag(null)
                    } : undefined,
                    onDragEnd: () => setDrag(null),
                  },
                    h('button', {
                      type: 'button', className: 'mc-team-docs-row-open', title: entry.path,
                      ref: request.from === entry.id ? lastRow : undefined,
                      'aria-label': t(open ? 'docs.resume' : 'docs.openDocument', { title: entry.title }),
                      onClick: () => docs.show(entry),
                    },
                    docsBadge(entry.kind),
                    h('span', { className: 'mc-team-docs-row-text' },
                      h('span', { className: 'mc-team-docs-title' }, entry.title),
                      h('span', { className: 'mc-team-docs-path' }, entry.displayPath)),
                    open ? h('span', { className: 'mc-team-docs-opened' }, t(state)) : null,
                    docsSymbol('M6 3l5 5-5 5')),
                    detached ? h('button', {
                      type: 'button', className: 'mc-team-docs-bring-back', style: styles.tiny,
                      onClick: () => docs.show(entry, true),
                    }, t('docs.bringBack')) : null,
                    h(CopyDocumentLink, { entry }),
                    h('a', {
                      className: 'mc-team-docs-new-tab', href: entry.url, target: '_blank', rel: 'noopener noreferrer',
                      draggable: false, title: tabLabel, 'aria-label': tabLabel,
                    }, docsSymbol(DOCS_EXTERNAL_PATH), h('span', null, t('docs.newTab'))))
                }))))
      }

      function DocumentWindow({ item, active, docs, viewportWidth, viewportHeight }) {
        const { entry, id } = item
        const hide = React.useCallback(() => docs.collapse(id), [id, docs.collapse])
        const [reload, setReload] = React.useState(0)
        const panelRef = React.useRef(null)
        const layout = useDocsLayout(item, viewportWidth, viewportHeight, (change) => docs.update(id, change))
        const control = React.useRef(null)
        const [ready, setReady] = React.useState(false)
        const [options, setOptions] = React.useState(false)
        const [temporary, setTemporary] = React.useState(false)
        React.useEffect(() => {
          setTemporary(!readerKit.write(docsKey(item) + ':layout', layoutOf(item)))
        }, [item.teamId, id, item.rect, item.zoom, item.maximized, item.pinned])
        React.useEffect(() => { if (!active) setOptions(false) }, [active])
        const detach = (tab) => {
          setOptions(false)
          docs.detach(item, () => control.current?.capture(), tab)
        }
        async function afterCapture(action) {
          const instance = control.current
          if (instance) await instance.capture()
          if (instance === control.current) action()
        }
        function onStatus(status) {
          setReady(status === 'ready')
          if (item.returning && status !== 'loading') docs.finish(id, item.returning, status === 'ready')
        }
        React.useLayoutEffect(() => {
          if (!active) return
          const panel = panelRef.current
          panel.querySelector('.mc-team-docs-back').focus({ preventScroll: true })
          function onKey(event) {
            if (event.key !== 'Escape' || event.isComposing || event.repeat) return
            event.preventDefault()
            event.stopPropagation()
            hide()
          }
          window.addEventListener('keydown', onKey, true)
          return () => window.removeEventListener('keydown', onKey, true)
        }, [active, hide])

        // Dismissing on a click outside the panel travels through the capture phase at
        // both document and window so a host node that stops propagation cannot keep the
        // window open. Clicks inside the panel and its frame are excluded here; a focus
        // based fallback is deliberately absent because focusing a sandboxed frame drops
        // document.activeElement to the body first and would dismiss on every inner click.
        React.useEffect(() => {
          // Only a window that is actually on screen owns the outside click. A hidden one would
          // otherwise dismiss the document list the moment a row is pressed to drag it.
          if (!active || item.pinned) return
          const panel = panelRef.current
          function onOutside(event) {
            const target = event.target
            if (panel && panel.contains(target)) return
            if (target instanceof Element && target.closest('.mc-team-docs-open, .mc-team-docs-shortcuts')) return
            hide()
          }
          for (const node of [document, window]) {
            node.addEventListener('pointerdown', onOutside, true)
            node.addEventListener('mousedown', onOutside, true)
          }
          return () => {
            for (const node of [document, window]) {
              node.removeEventListener('pointerdown', onOutside, true)
              node.removeEventListener('mousedown', onOutside, true)
            }
          }
        }, [active, hide, item.pinned])

        const expand = t(item.maximized ? 'docs.restore' : 'docs.expand')
        const zoom = DOCS_ZOOMS.includes(item.zoom) ? item.zoom : 1
        const zoomIndex = DOCS_ZOOMS.indexOf(zoom)
        return h('dialog', {
          ref: panelRef, open: !item.reader && !item.folded && (active || item.pinned), 'aria-label': entry.title,
          id: active ? 'mc-team-docs-panel' : undefined,
          className: ['mc-team-docs-panel is-reading', layout.full && 'is-full', layout.dragging && 'is-resizing',
            active && 'is-active', item.pinned && 'is-pinned'].filter(Boolean).join(' '),
          style: layout.full ? undefined : layout.rect,
          onPointerDown: active ? undefined : () => docs.focus(id),
        },
        h('div', { className: 'mc-team-docs-header', ...layout.titleBar },
          h('button', {
            type: 'button', className: 'mc-team-docs-back', 'aria-label': t('docs.back'), title: t('docs.back'),
            onClick: () => docs.catalog(id),
          }, docsSymbol('M10 3L5 8l5 5'), t('docs.title')),
          h('span', { className: 'mc-team-docs-divider' }),
          docsBadge(entry.kind),
          h('strong', { className: 'mc-team-docs-title', title: entry.path }, entry.title),
          temporary ? h('span', { title: t('docs.temporary'), 'aria-label': t('docs.temporary'), style: { color: T.warn } }, '⚠') : null,
          h('button', {
            type: 'button', className: 'mc-team-docs-popout', 'data-dsh-docs-popout': 'true',
            title: t('docs.popout'), 'aria-label': t('docs.popout'), disabled: !ready || item.opening,
            onClick: () => detach(false),
          }, docsSymbol(DOCS_EXTERNAL_PATH), h('span', null, t(item.opening ? 'docs.opening' : 'docs.separate'))),
          h('button', {
            type: 'button', className: 'mc-team-docs-options', title: t('docs.options'),
            'aria-label': t('docs.options'), 'aria-expanded': options,
            onClick: () => setOptions(!options),
          }, '•••'),
          h('div', { className: 'mc-team-docs-tools' + (options ? ' is-open' : '') },
            h(CopyDocumentLink, { entry }),
            h('button', {
              type: 'button', className: 'mc-team-docs-tab', title: t('docs.tab'), 'aria-label': t('docs.tab'),
              disabled: !ready || item.opening, onClick: () => detach(true),
            }, docsSymbol('M2 3h12v10H2zM2 6h12M8 8v3M6.5 9.5h3')),
            h('button', {
              type: 'button', className: 'mc-team-docs-reload', title: t('docs.reload'), 'aria-label': t('docs.reload'),
              onClick: () => afterCapture(() => setReload((value) => value + 1)),
            }, docsSymbol(DOCS_RELOAD_PATH)),
            h('button', {
              type: 'button', className: 'mc-team-docs-zoom-out', disabled: zoomIndex === 0,
              title: t('docs.zoomOut'), 'aria-label': t('docs.zoomOut'),
              onClick: () => docs.update(id, { zoom: DOCS_ZOOMS[zoomIndex - 1] }),
            }, docsSymbol('M4 8h8')),
            h('button', {
              type: 'button', className: 'mc-team-docs-zoom-reset', title: t('docs.zoomReset'),
              onClick: () => docs.update(id, { zoom: 1 }),
            }, `${Math.round(zoom * 100)}%`),
            h('button', {
              type: 'button', className: 'mc-team-docs-zoom-in', disabled: zoomIndex === DOCS_ZOOMS.length - 1,
              title: t('docs.zoomIn'), 'aria-label': t('docs.zoomIn'),
              onClick: () => docs.update(id, { zoom: DOCS_ZOOMS[zoomIndex + 1] }),
            }, docsSymbol('M8 4v8M4 8h8')),
            h('button', {
              type: 'button', className: 'mc-team-docs-pin' + (item.pinned ? ' is-pinned' : ''),
              title: t(item.pinned ? 'docs.unpin' : 'docs.pin'), 'aria-label': t(item.pinned ? 'docs.unpin' : 'docs.pin'),
              'aria-pressed': item.pinned,
              onClick: () => (item.pinned ? docs.unpin(id) : docs.pin(id)),
            }, docsSymbol(DOCS_PIN_PATH)),
            h('button', {
              type: 'button', className: 'mc-team-docs-reset', title: t('docs.reset'), 'aria-label': t('docs.reset'),
              onClick: () => docs.update(id, { rect: null, maximized: false }),
            }, docsSymbol(DOCS_RESET_PATH)),
            viewportWidth <= 640 ? null : h('button', {
              type: 'button', className: 'mc-team-docs-expand', title: expand, 'aria-label': expand,
              onClick: () => docs.update(id, { maximized: !item.maximized }),
            }, docsSymbol(item.maximized
              ? 'M2 6h4V2m4 0v4h4M2 10h4v4m4 0v-4h4'
              : 'M2 6V2h4m4 0h4v4M2 10v4h4m4 0h4v-4'))),
          h('button', {
            type: 'button', className: 'mc-team-docs-hide', title: t('docs.hide'), 'aria-label': t('docs.hide'), onClick: hide,
          }, h('kbd', null, 'Esc'), docsSymbol('M3 11h10')),
          h('button', {
            type: 'button', className: 'mc-team-docs-close', 'aria-label': t('docs.close'), title: t('docs.closeHint'),
            onClick: () => afterCapture(() => docs.close(id)),
          }, docsSymbol('M4 4l8 8M12 4l-8 8'))),
        item.warning ? h('div', { className: 'mc-team-docs-warning', role: 'alert' },
          t(item.warning), h('button', { type: 'button', style: styles.tiny, onClick: () => detach(true) }, t('docs.tab'))) : null,
        h('div', { className: 'mc-team-docs-body' },
          h(DocumentFrame, { item, active, zoom, reload, control, onHide: hide, onStatus })),
        layout.handles)
      }

      function DocsPanel(props) {
        const { docs } = props
        // Keep frame nodes in insertion order. Moving an iframe in the DOM reloads it.
        return h(React.Fragment, null,
          h('style', null, DOCS_CSS),
          docs.request ? h(DocsCatalog, props) : null,
          docs.windows.map((item) => item.teamId === docs.teamId && item.mounted && item.entry ? h(DocumentWindow, {
            key: JSON.stringify([item.teamId, item.id]), item, docs,
            active: docs.request?.teamId === item.teamId && docs.request.id === item.id,
            viewportWidth: props.viewportWidth, viewportHeight: props.viewportHeight,
          }) : null))
      }
