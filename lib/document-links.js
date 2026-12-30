// The store persists portable references. The Web client resolves them against
// its own base URL, including any reverse-proxy mount point.
export function createDocumentLinks() {
  const extensions = /\.(?:html?|md|markdown)$/i
  const pattern = /(?:\[([^\[\]\n]*)\]\(\s*)?((?:https?:\/\/|(?<![\w./-])(?:\.\/|\/(?:[\w.%~-]+\/)*)?html-viewer\?)[^\s<>"'`，。；！？、）]+)/gi

  function reference(raw, team, session) {
    let source = String(raw ?? '').trim()
    if (/^https?:\/\//i.test(source)) {
      let url
      try { url = new URL(source) } catch { return null }
      if (url.username || url.password) return null
      source = url.pathname + url.search + url.hash
    }
    const match = /^(?:\.\/|\/(?!\/)(?:[^?#]*\/)?)?html-viewer\?([^#]+)(#.*)?$/i.exec(source)
    if (!match) return null
    const params = new URLSearchParams(match[1])
    const path = params.get('path')
    if (!path || !extensions.test(path) || params.getAll('path').length !== 1) return null
    if (session && !params.has('session')) params.set('session', session)
    if (team && !params.has('team')) params.set('team', team)
    return 'html-viewer?' + params + (match[2] ?? '')
  }

  function rewrite(text, team, session, base, visit) {
    if (!text || !/html-viewer\?/i.test(text)) return text
    return text.replace(pattern, (whole, label, value) => {
      const raw = value.replace(/[.,;:!?，。；：！？、）)\]]+$/, '')
      const ref = reference(raw, team, session)
      if (ref === null) return whole
      const href = base ? new URL(ref, base).href : ref
      visit?.(href, label)
      return whole.slice(0, whole.length - value.length) + href + value.slice(raw.length)
    })
  }

  return { reference, rewrite }
}
