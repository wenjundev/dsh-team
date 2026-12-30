      // The opener owns window placement. Detached readers own their scroll
      // position until the embedded frame confirms it has restored that point.
      const DOCS_WINDOWS_KEY = 'dsh-team:docs-windows:' + new URL(document.baseURI).pathname
      const docsKey = (item) => readerKit.storageKey(document.baseURI, item.teamId, item.id)

      function layoutOf(item) {
        const { rect, zoom } = item ?? {}
        return {
          rect: rect && [rect.left, rect.top, rect.width, rect.height].every(Number.isFinite) ? rect : null,
          zoom: DOCS_ZOOMS.includes(zoom) ? zoom : 1,
          pinned: item?.pinned === true, maximized: item?.maximized === true,
        }
      }

      function readDocsWindows() {
        const saved = readerKit.read(DOCS_WINDOWS_KEY, true) ?? readerKit.read('dsh-team:docs-windows', true)
        return arrayOf(saved).flatMap((item) => {
          if (typeof item?.teamId !== 'string' || typeof item.id !== 'string') return []
          const { teamId, id, pinned, folded, active } = item
          const entry = item.url && viewerDocumentOf(item.url, item.title)
          const reader = /^[0-9a-f]{32}$/.test(item.reader) ? item.reader : null
          return [{
            teamId, id, entry: entry?.id === id ? entry : null, reader, active,
            ...layoutOf(item), folded: !!folded,
            mounted: !reader && (active || (pinned && !folded)),
          }]
        })
      }

      function popupFeatures(previous) {
        const left = screen.availLeft ?? 0
        const top = screen.availTop ?? 0
        const right = left + screen.availWidth
        const bottom = top + screen.availHeight
        const x = window.screenX
        const y = window.screenY
        const width = Math.min(screen.availWidth, Math.max(380, Number(previous?.width) || 960))
        const height = Math.min(screen.availHeight, Math.max(240, Number(previous?.height) || 800))
        const saved = previous && Number.isFinite(previous.left) && Number.isFinite(previous.top)
          && previous.left >= left && previous.top >= top && previous.left + width <= right && previous.top + height <= bottom
          && (previous.left + width <= x || previous.left >= x + window.outerWidth || previous.top + height <= y || previous.top >= y + window.outerHeight)
        const rightSpace = right - x - window.outerWidth
        const leftSpace = x - left
        const side = Math.max(leftSpace, rightSpace)
        const w = saved || side < 420 ? width : Math.min(width, side)
        const px = saved ? previous.left : side >= 420 ? (rightSpace >= leftSpace ? x + window.outerWidth : x - w)
          : Math.max(left, Math.min(previous?.left ?? right - w, right - w))
        const py = saved ? previous.top : Math.max(top, Math.min(previous?.top ?? y, bottom - height))
        return `popup=yes,width=${w},height=${height},left=${px},top=${py},resizable=yes,scrollbars=yes`
      }

      function useDocsWindows(teamId, documents) {
        const [windows, setWindows] = React.useState(readDocsWindows)
        const [request, setRequest] = React.useState(null)
        const opener = React.useRef(null)
        const links = React.useRef(new Map())
        const matches = (item, id) => item.teamId === teamId && item.id === id
        const update = (id, change) => setWindows((items) => items.map((item) => matches(item, id) ? { ...item, ...change } : item))
        const hide = React.useCallback(() => setRequest(null), [])
        const collapse = React.useCallback((id) => {
          setWindows((items) => items.map((item) => item.teamId === teamId && item.id === id ? { ...item, folded: true } : item))
          hide()
        }, [teamId, hide])
        function present(next) {
          const target = document.activeElement
          if (!target?.closest('.mc-team-docs-panel')) opener.current = target
          setRequest({ teamId, ...next })
        }
        React.useLayoutEffect(() => {
          if (request || !opener.current) return
          const target = opener.current.isConnected ? opener.current : document.querySelector('.mc-team-docs-open')
          target?.focus({ preventScroll: true })
          opener.current = null
        }, [request])

        function connect(item, reader, popup, capture) {
          const { id, entry } = item
          const key = docsKey(item)
          const link = { reader, popup, opening: !!popup }
          const current = () => links.current.get(id) === link
          const port = readerKit.channel(reader, 'team', () => popup, receive)
          function dispose() {
            clearTimeout(link.timer)
            port.close()
            if (current()) links.current.delete(id)
          }
          function expire() {
            if (!current()) return
            dispose()
            if (link.opening) return update(id, { opening: false })
            update(id, { reader: null, folded: true, returning: null, mounted: false })
          }
          function failure() {
            if (!current()) return
            if (link.opening) {
              link.failed = true
              update(id, { opening: false, warning: 'docs.popoutFailed' })
            } else {
              update(id, { offline: true })
            }
          }
          function remember(point) {
            const value = readerKit.position(point)
            if (value) readerKit.write(key, { ...value, hash: new URL(entry.url).hash })
          }
          async function receive(event) {
            if (!current()) return
            switch (event.type) {
              case 'hello': {
                clearTimeout(link.timer)
                link.timer = setTimeout(failure, 35000)
                const point = link.opening ? await capture?.() : null
                if (!current()) return
                port.send('mc-team:docs-popout', { info: {
                  url: entry.url, title: entry.title, zoom: item.zoom, team: teamId, doc: id,
                  point: point ?? readerKit.read(key),
                  labels: Object.fromEntries(['return', 'loading', 'reload', 'failed', 'retry', 'team', 'returning', 'reconnect', 'returned']
                    .map((name) => [name === 'return' ? 'back' : name, t('docs.' + name)])),
                } })
                break
              }
              case 'ready':
                clearTimeout(link.timer)
                remember(event.point)
                if (link.opening) {
                  link.opening = false
                  setRequest((old) => old?.teamId === teamId && old.id === id ? null : old)
                  update(id, { reader, mounted: false, opening: false, warning: null, offline: false })
                } else update(id, { offline: false })
                break
              case 'failed': failure(); break
              case 'progress': remember(event.point); break
              case 'away':
                remember(event.point)
                clearTimeout(link.timer)
                link.timer = setTimeout(expire, 3000)
                break
              case 'mc-team:docs-return':
                if (link.opening || typeof event.ticket !== 'string') return
                remember(event.point)
                link.ticket = event.ticket
                update(id, { mounted: true, returning: event.ticket })
                break
              case 'cancel-return':
                if (link.ticket === event.ticket) {
                  link.ticket = null
                  update(id, { mounted: false, returning: null })
                }
                break
            }
          }
          link.dispose = dispose
          link.focus = () => {
            if (popup?.closed) return expire()
            popup?.focus()
            port.send('focus')
          }
          link.restore = () => { port.send('restore') }
          link.finish = (ticket, ok) => {
            if (!current() || !ticket || ticket !== link.ticket) return
            port.send(ok ? 'restored' : 'restore-failed', { ticket })
            link.ticket = null
            if (!ok) return update(id, { mounted: false, returning: null })
            dispose()
            update(id, { reader: null, returning: null, folded: false, offline: false })
            present({ id })
            window.focus()
          }
          links.current.set(id, link)
          link.timer = setTimeout(failure, popup ? 7500 : 2500)
          if (!popup) port.send('ping')
        }

        React.useLayoutEffect(() => {
          const active = windows.find((item) => item.teamId === teamId && item.active && item.entry && !item.reader)
          setRequest(active ? { teamId, id: active.id } : null)
          for (const item of windows) {
            if (item.teamId === teamId && item.reader && item.entry) connect(item, item.reader)
          }
          return () => {
            for (const link of links.current.values()) link.dispose()
          }
        }, [teamId])
        React.useLayoutEffect(() => {
          if (!teamId) return
          const saved = windows.map((item) => ({
            teamId: item.teamId, id: item.id, rect: item.rect, zoom: item.zoom, pinned: item.pinned, maximized: item.maximized,
            url: item.entry?.reference, title: item.entry?.title, reader: item.reader, folded: item.folded,
            active: item.teamId === teamId ? request?.id === item.id : item.active,
          }))
          readerKit.write(DOCS_WINDOWS_KEY, saved, true)
        }, [teamId, windows, request])

        function detach(item, capture, tab) {
          const previous = links.current.get(item.id)
          if (previous?.failed) previous.dispose()
          if (links.current.has(item.id)) return
          const reader = readerKit.randomId()
          const url = new URL('team/api/reader', document.baseURI)
          url.hash = reader
          const features = tab ? '' : popupFeatures(readerKit.read(docsKey(item) + ':window'))
          // Keep window.open on the original click stack. Only the ready
          // acknowledgement is allowed to hide the embedded reader.
          let popup
          try { popup = window.open(url.href, 'dsh-doc-' + reader, features) } catch {}
          if (!popup) return update(item.id, { warning: 'docs.blocked' })
          update(item.id, { opening: true, warning: null })
          connect(item, reader, popup, capture)
        }
        const opened = React.useMemo(() => windows.filter((item) => item.teamId === teamId)
          .map((item) => item.entry ?? documents.find((doc) => doc.id === item.id)).filter(Boolean), [windows, teamId, documents])
        function show(entry, here = false) {
          const id = entry.id
          const item = windows.find((row) => matches(row, id))
          const link = links.current.get(id)
          if (item?.reader && !item.offline && link && !link.popup?.closed) {
            if (here) link.restore()
            else link.focus()
            hide()
            return
          }
          if (item?.reader) links.current.get(id)?.dispose()
          setWindows((items) => {
            const next = { teamId, id, entry, folded: false, mounted: true, reader: null, offline: false }
            if (!items.some((row) => matches(row, id))) return [...items, { ...next, ...layoutOf(readerKit.read(docsKey(next) + ':layout')) }]
            return items.map((row) => matches(row, id) ? { ...row, ...next } : row)
          })
          present({ id })
        }
        function close(id) {
          links.current.get(id)?.dispose()
          setWindows((items) => items.filter((item) => !matches(item, id)))
          if (request?.id === id) hide()
        }
        return {
          teamId, windows, opened, show, close, update, detach, hide,
          focus: (id) => present({ id }), collapse,
          pin: (id) => { update(id, { pinned: true }); present({ id }) },
          unpin: (id) => { update(id, { pinned: false }); present({ id }) },
          finish: (id, ticket, ok) => links.current.get(id)?.finish(ticket, ok),
          request: request?.teamId === teamId ? request : null,
          catalog: (from, anchor) => present({ id: null, from, anchor }),
        }
      }
