// Also embedded by build-client so snapshots and client UI share the same PR/MR identity.
export function createMRLinks() {
  function webUrl(value, allowApi = true) {
    try {
      const url = new URL(value)
      if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) return null
      // GitHub and GitHub Enterprise API pull-request URLs.
      if (allowApi) {
        const ghApi = url.pathname.match(/^(?:\/api\/v3)?\/repos\/([^/]+)\/([^/]+)\/pulls\/([1-9]\d*)(?:\/|$)/)
        if (ghApi) {
          const owner = decodeURIComponent(ghApi[1])
          const repo = decodeURIComponent(ghApi[2])
          if (![owner, repo].every((part) => /^[\w.-]+$/.test(part) && part !== '.' && part !== '..')) return null
          const origin = url.origin === 'https://api.github.com' ? 'https://github.com' : url.origin
          return `${origin}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pull/${ghApi[3]}`
        }
      }
      // GitHub and GitHub Enterprise web pull-request URLs.
      const ghWeb = url.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/([1-9]\d*)(?:\/|$)/)
      if (ghWeb) {
        const owner = decodeURIComponent(ghWeb[1])
        const repo = decodeURIComponent(ghWeb[2])
        if (![owner, repo].every((part) => /^[\w.-]+$/.test(part) && part !== '.' && part !== '..')) return null
        return `${url.origin}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pull/${ghWeb[3]}`
      }
      // GitLab web and API v4 merge-request URLs.
      const glMatch = url.pathname.match(/^\/(.+?)(?:\/-)?\/merge_requests\/([1-9]\d*)(?:\/|$)/)
      if (!glMatch) return null
      const api = glMatch[1].startsWith('api/v4/projects/')
      if (api && !allowApi) return null
      const project = decodeURIComponent(api ? glMatch[1].slice('api/v4/projects/'.length) : glMatch[1])
      const parts = project.split('/')
      // Numeric project IDs alone do not identify the repository web path.
      if (parts.length < 2 || parts.some((part) => !part || part === '.' || part === '..')) return null
      return `${url.origin}/${parts.map(encodeURIComponent).join('/')}/-/merge_requests/${glMatch[2]}`
    } catch {
      return null
    }
  }

  function refOf(value) {
    const normalized = webUrl(value)
    if (!normalized) return null
    try {
      const { pathname } = new URL(normalized)
      const gh = pathname.match(/^\/[^/]+\/[^/]+\/pull\/([1-9]\d*)$/)
      if (gh) return { provider: 'github', number: gh[1], badge: `#${gh[1]}` }
      const gl = pathname.match(/\/-\/merge_requests\/([1-9]\d*)$/)
      if (gl) return { provider: 'gitlab', number: gl[1], badge: `!${gl[1]}` }
    } catch {
      return null
    }
    return null
  }

  // Prefer the original web entry over a later API reference without rewriting historical records.
  function list(rows, removed = []) {
    const unique = new Map()
    for (const row of rows) {
      if (!row) continue
      const url = webUrl(row.url)
      if (!url) {
        unique.set(row, row)
        continue
      }
      if (removed.includes(url)) continue
      const prior = unique.get(url)
      if (!prior || (prior.url !== url && row.url === url)) unique.set(url, row)
    }
    return Array.from(unique, ([url, row]) => typeof url === 'string' && row.url !== url ? { ...row, url } : row)
  }
  return { webUrl, refOf, list }
}

export const mrLinks = createMRLinks()

export function trackedMergeRequests(team) {
  const rows = (team.mergeRequestOrder ?? Object.keys(team.mergeRequests)).map((id) => team.mergeRequests[id])
  return mrLinks.list(rows, team.removedMergeRequestUrls)
}

// Bare #N belongs to the task board in prose. In an explicit MR argument it
// identifies GitHub, while an unqualified number must be unique across hosts.
const requestPattern = /(?:\bPR[ \t]*#?[ \t]*|!)([1-9]\d*)\b/gi

export function maskRequestRefs(text) {
  return text.replace(requestPattern, (match) => ' '.repeat(match.length))
}

export function requestRefs(text) {
  return Array.from(text.matchAll(requestPattern), ([label, number]) => ({
    provider: label.startsWith('!') ? 'gitlab' : 'github', number,
  }))
}

export function mentionsRequest(text, mr) {
  if (!mr?.url) return false
  const ref = mrLinks.refOf(mr.url)
  if (!ref) return text.includes(mr.url)
  // A longer request number may precede the exact link in the same message.
  for (let at = text.indexOf(mr.url); at >= 0; at = text.indexOf(mr.url, at + mr.url.length)) {
    if (!/\d/.test(text.charAt(at + mr.url.length))) return true
  }
  return requestRefs(text).some((entry) => entry.provider === ref.provider && entry.number === ref.number)
}
