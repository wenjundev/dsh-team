/**
 * Runs in both trusted outer pages. Only frameBridge is injected into the
 * sandbox. The document can report scroll position, never control windows.
 */
export function createReaderKit() {
  const memory = new Map()
  const zooms = [0.75, 1, 1.25, 1.5, 2]
  function randomId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
  }

  function read(key, session = false) {
    if (memory.has(key)) return memory.get(key)
    try {
      const raw = (session ? window.sessionStorage : window.localStorage).getItem(key)
      return raw ? JSON.parse(raw) : null
    } catch { return null }
  }

  function write(key, value, session = false) {
    try {
      const storage = session ? window.sessionStorage : window.localStorage
      storage.setItem(key, JSON.stringify(value))
      memory.delete(key)
      return true
    } catch {
      memory.set(key, value)
      return false
    }
  }

  function storageKey(base, team, id) {
    return 'dsh-team:reader:' + JSON.stringify([new URL(base).pathname, team, id])
  }

  function viewerURL(base, source) {
    const url = new URL(source, base)
    const target = new URL('html-viewer', base)
    const path = url.searchParams.get('path')
    if (url.origin !== location.origin || url.pathname !== target.pathname || !path || !/\.(?:html?|md|markdown)$/i.test(path)) {
      throw new Error('Invalid document reference')
    }
    return url
  }

  function position(value) {
    if (!value || ![value.top, value.width, value.height].every(Number.isFinite)
      || value.top < 0 || value.top > value.height || value.width <= 0 || value.height <= 0) return null
    return {
      top: value.top, width: value.width, height: value.height, end: value.end === true,
      viewport: Number.isFinite(value.viewport) ? value.viewport : 0,
      heading: typeof value.heading === 'string' ? value.heading.slice(0, 256) : '',
      offset: Number.isFinite(value.offset) ? value.offset : 0,
    }
  }

  // Serialized into srcdoc. No parent access, storage or popup privileges.
  function frameBridge(fragment, initial, standalone, options) {
    const send = (type, data) => window.parent.postMessage({ type, ...data }, '*')
    const scheme = options.theme === 'auto'
      ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : options.theme === 'light' ? 'light' : 'dark'
    document.documentElement.dataset.dshTheme = scheme
    document.documentElement.style.colorScheme = scheme
    document.addEventListener('DOMContentLoaded', () => {
      const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')]
      const counts = new Map()
      for (const heading of headings) {
        if (heading.id) continue
        const slug = heading.textContent.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_-]/gu, '') || 'section'
        let n = counts.get(slug) ?? 0
        while (document.getElementById(n ? slug + '-' + n : slug)) n++
        heading.id = n ? slug + '-' + n : slug
        counts.set(slug, n + 1)
      }
      if (!options.outline || headings.length < 2 || document.querySelector('aside#dsh-outline,nav#dsh-outline-nav')) return
      const menu = document.createElement('details')
      menu.id = 'dsh-team-outline'
      const label = document.createElement('summary')
      label.textContent = document.documentElement.lang.startsWith('zh') ? '目录' : 'Contents'
      menu.append(label)
      for (const heading of headings) {
        const link = document.createElement('a')
        link.textContent = heading.textContent
        link.href = '#' + encodeURIComponent(heading.id)
        link.style.paddingInlineStart = (Number(heading.tagName[1]) - 1) * 10 + 'px'
        link.onclick = (event) => {
          event.preventDefault()
          touched = true
          heading.scrollIntoView()
          menu.open = false
        }
        menu.append(link)
      }
      document.body.append(menu)
    }, { once: true })
    if (standalone) {
      // Decoding inline images during an outline jump moves the heading past the viewport.
      document.addEventListener('DOMContentLoaded', () => {
        document.querySelectorAll('img[loading="lazy"][src^="data:image/"]').forEach((image) => { image.loading = 'eager' })
      }, { once: true })
    }
    let headings = []
    let touched = false
    let restoring = true
    let timer = 0
    const root = () => document.scrollingElement || document.documentElement
    function snapshot(ticket) {
      clearTimeout(timer)
      timer = 0
      const el = root()
      const { scrollTop: top, scrollHeight: height, clientHeight: viewport } = el
      let heading = ''
      let offset = 0
      for (const node of headings) {
        const y = node.getBoundingClientRect().top
        if (y > 1) break
        heading = node.id
        offset = -y
      }
      send('reader:position', { ticket, point: {
        top, height, width: window.innerWidth, viewport, heading, offset,
        end: height > viewport && top + viewport >= height - 2,
      } })
    }
    function restore() {
      if (touched) return
      const el = root()
      if (initial) {
        const anchor = initial.heading && document.getElementById(initial.heading)
        const ratio = initial.top / Math.max(1, initial.height - initial.viewport)
        const top = initial.end ? el.scrollHeight
          : initial.width === window.innerWidth || (initial.height === el.scrollHeight && !anchor) ? initial.top
            : anchor ? el.scrollTop + anchor.getBoundingClientRect().top + initial.offset
              : ratio * Math.max(0, el.scrollHeight - el.clientHeight)
        window.scrollTo({ top, behavior: 'instant' })
      } else if (fragment) {
        try { document.getElementById(decodeURIComponent(fragment))?.scrollIntoView() } catch {}
      }
    }
    for (const type of ['pointerdown', 'wheel', 'touchstart', 'keydown']) {
      window.addEventListener(type, () => { touched = true }, { capture: true, passive: true })
    }
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.repeat || event.isComposing) return
      event.preventDefault()
      send('reader:escape')
    }, true)
    window.addEventListener('message', (event) => {
      if (event.source !== window.parent || event.data?.type !== 'reader:capture') return
      snapshot(event.data.ticket)
    })
    window.addEventListener('load', () => {
      headings = [...document.querySelectorAll('h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]')]
      restore()
      // Correct late layout shifts only until the reader starts navigating.
      const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(restore) : null
      if (document.body) observer?.observe(document.body)
      setTimeout(() => observer?.disconnect(), 2500)
      document.fonts?.ready.then(restore)
      // A hidden frame can have animation frames suspended until it becomes
      // visible. The opener is waiting for this signal to make it visible.
      restoring = false
      send('reader:ready')
      window.requestAnimationFrame(restore)
    }, { once: true })
    window.addEventListener('scroll', () => {
      if (restoring || timer) return
      snapshot()
      timer = setTimeout(() => snapshot(), 120)
    }, { passive: true })
    window.addEventListener('pagehide', () => snapshot())
  }

  // Use the same opaque-origin sandbox for inline, detached and direct views.
  // Install the policy before any file content, including scripts in the head.
  function frameContent(target, doc, latest, standalone) {
    const options = { theme: target.searchParams.get('theme'), outline: target.searchParams.get('outline') !== '0' }
    const args = encodeURIComponent(JSON.stringify([target.hash.slice(1), latest, standalone, options]))
    const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'"
    const bridge = `<script data-dsh-docs-bridge>(${frameBridge})(...JSON.parse(decodeURIComponent("${args}")))</script>`
    const styles = `<style>
      #dsh-team-outline{position:fixed;top:12px;right:12px;z-index:2147483647;max-height:65vh;overflow:auto;max-width:min(75vw,360px);background:Canvas;color:CanvasText;border:1px solid GrayText;border-radius:8px;padding:6px 12px;font:14px/1.65 system-ui}
      #dsh-team-outline summary{cursor:pointer}
      #dsh-team-outline a{display:block;color:inherit;text-decoration:none;padding:3px}
      #dsh-team-outline a:hover{text-decoration:underline}
      ${doc.markdown ? `body{background:Canvas;color:CanvasText;font:16px/1.7 system-ui,sans-serif;max-width:50rem;margin:0 auto;padding:36px 6vw 90px;overflow-wrap:anywhere}
      h1,h2,h3{line-height:1.3;margin:1.5em 0 .6em} h1:first-child{margin-top:0}
      img{max-width:100%} code,pre{font: .91em/1.6 ui-monospace,monospace;background:color-mix(in srgb,CanvasText 8%,Canvas);border-radius:5px}
      pre{padding:16px;overflow:auto} pre code{background:none} table{border-collapse:collapse;display:block;overflow:auto}
      td,th{border:1px solid GrayText;padding:6px 12px} blockquote{border-inline-start:3px solid GrayText;padding-inline-start:16px;margin-inline:0}` : ''}
    </style>`
    const html = doc.html.replace(/^\s*<!doctype[^>]*>/i, '')
    return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer">${styles}${bridge}${html}`
  }

  function mount(frame, { base, url, saved, standalone = false, onPosition, onReady, onEscape, onError }) {
    const controller = new AbortController()
    let latest = position(saved)
    let capture
    let ready = false
    function receive(event) {
      if (event.source !== frame.contentWindow || event.origin !== 'null') return
      const data = event.data
      if (data?.type === 'reader:escape') onEscape?.()
      if (data?.type === 'reader:ready' && !ready) {
        ready = true
        clearTimeout(timeout)
        onReady()
      }
      if (data?.type !== 'reader:position') return
      const point = position(data.point)
      if (!point) return
      latest = point
      onPosition(point)
      if (capture && data.ticket === capture.id) capture.done()
    }
    const fail = () => {
      if (controller.signal.aborted || ready) return
      dispose()
      onError()
    }
    const timeout = setTimeout(fail, 30000)
    window.addEventListener('message', receive)
    async function load() {
      const target = viewerURL(base, url)
      const endpoint = new URL('team/api/document', base)
      endpoint.search = target.search
      const response = await fetch(endpoint, {
        mode: 'same-origin', redirect: 'error', cache: 'no-store', signal: controller.signal,
      })
      if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type') || '')) return fail()
      const doc = await response.json()
      if (controller.signal.aborted) return
      if (typeof doc?.html !== 'string') return fail()
      frame.srcdoc = frameContent(target, doc, latest, standalone)
    }
    function dispose() {
      controller.abort()
      clearTimeout(timeout)
      window.removeEventListener('message', receive)
      capture?.done()
    }
    void load().catch(fail)
    return {
      dispose,
      capture() {
        if (!ready) return Promise.resolve(latest)
        if (capture) return capture.promise
        const id = randomId()
        let resolve
        const promise = new Promise((done) => { resolve = done })
        const done = () => {
          clearTimeout(timer)
          capture = null
          resolve(latest)
        }
        const timer = setTimeout(done, 200)
        capture = { id, promise, done }
        frame.contentWindow?.postMessage({ type: 'reader:capture', ticket: id }, '*')
        return promise
      },
    }
  }

  function channel(id, role, peer, receive) {
    const name = 'dsh-team:reader:' + id
    let bus
    try { bus = new BroadcastChannel(name) } catch {}
    const accept = (data) => {
      if (data?.id === id && data.role === (role === 'team' ? 'reader' : 'team')) receive(data)
    }
    const direct = (event) => {
      if (event.origin === location.origin && peer() && event.source === peer()) accept(event.data)
    }
    const storage = (event) => {
      if (event.key === name && event.newValue) {
        try { accept(JSON.parse(event.newValue)) } catch {}
      }
    }
    if (bus) bus.onmessage = (event) => accept(event.data)
    window.addEventListener('message', direct)
    window.addEventListener('storage', storage)
    return {
      send(type, payload = {}) {
        const data = { ...payload, role, id, type }
        if (bus) return bus.postMessage(data)
        try {
          localStorage.setItem(name, JSON.stringify(data))
          localStorage.removeItem(name)
        } catch { peer()?.postMessage(data, location.origin) }
      },
      close() {
        bus?.close()
        window.removeEventListener('message', direct)
        window.removeEventListener('storage', storage)
      },
    }
  }
  return { randomId, read, write, storageKey, viewerURL, position, mount, channel, zooms }
}
