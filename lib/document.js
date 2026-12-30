import { constants } from 'node:fs'
import { access, open, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, parse, relative, resolve, sep } from 'node:path'
import { marked } from './marked.js'

const MAX_BYTES = 16 * 1024 * 1024
const supported = new Set(['.html', '.htm', '.md', '.markdown'])

// Reject unsupported Hosts instead of weakening the check on the open file.
export async function canVerifyDocuments() {
  if (process.platform !== 'linux' || !constants.O_NOFOLLOW || !constants.O_NONBLOCK) return false
  try {
    await access('/proc/self/fd', constants.X_OK)
    return true
  } catch {
    return false
  }
}

function documentScope(store, params) {
  const teamId = params.get('team')
  const id = params.get('session')
  if (!id || params.getAll('session').length !== 1 || params.getAll('team').length > 1) return null
  // Shared links are resolved against their source session. The viewer has
  // no active-session fallback, even if there is only one team.
  const matches = []
  for (const team of store.allTeams()) {
    if (teamId !== null && team.id !== teamId) continue
    const sessionId = Object.hasOwn(team.sessions, id) ? id
      : Object.hasOwn(team.nativeSessions ?? {}, id) ? team.nativeSessions[id].sessionId : null
    if (!sessionId || !Object.hasOwn(team.sessions, sessionId)) continue
    const session = team.sessions[sessionId]
    const root = session.workspacePath || team.workspaces[session.workspaceId]?.path
    if (root && isAbsolute(root)) matches.push(resolve(root))
  }
  return matches.length === 1 ? matches[0] : null
}

function inside(root, file) {
  const path = relative(root, file)
  return path !== '' && path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
}

async function readFileInScope(directory, path, signal, verifyOnly) {
  const root = await realpath(directory)
  const requested = resolve(directory, path)
  if (root === parse(root).root || (!inside(directory, requested) && !inside(root, requested))) return null
  const target = await realpath(requested)
  if (!inside(root, target) || !supported.has(extname(target).toLowerCase())) return null
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const file = await handle.stat()
    if (!file.isFile() || file.size > MAX_BYTES) return null
    // A parent can be replaced between realpath and open. Verify the open
    // descriptor before reading, then read only from that descriptor.
    const actual = await realpath('/proc/self/fd/' + handle.fd)
    if (actual !== target || !inside(root, actual)) return null
    const current = await stat(actual)
    if (file.dev !== current.dev || file.ino !== current.ino) return null
    if (verifyOnly) return ''
    const bytes = Buffer.alloc(file.size)
    let offset = 0
    while (offset < file.size) {
      signal.throwIfAborted()
      const { bytesRead } = await handle.read(bytes, offset, file.size - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    return bytes.toString('utf8', 0, offset)
  } finally {
    await handle.close()
  }
}

export async function readDocument(store, params, signal, { verifyOnly = false } = {}) {
  const path = params.get('path')
  const root = documentScope(store, params)
  if (!root || !path || params.getAll('path').length !== 1 || /[\x00-\x1f]/.test(path)
    || path.split(/[\\/]/).includes('..') || !supported.has(extname(path).toLowerCase())) return null
  try {
    const text = await readFileInScope(root, path, signal, verifyOnly)
    if (text === null) return null
    if (verifyOnly) return true
    signal.throwIfAborted()
    if (/\.(?:md|markdown)$/i.test(path)) {
      return { html: marked.parse(text, { async: false, gfm: true }), markdown: true }
    }
    return { html: text, markdown: false }
  } catch {
    // Avoid disclosing host paths or distinguishing inaccessible files from missing ones.
    return null
  }
}
