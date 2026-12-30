import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { sensitive } from './approval-review.js'

// Only describe a single simple command with literal operands. Never evaluate
// shell syntax or infer safety from the command name or the caller's reason.
function shellOperation(command) {
  if (typeof command !== 'string' || command.length > 2048 || /[^\p{L}\p{N}_./ ,:@=-]/u.test(command)) return null
  const [name, ...args] = command.trim().split(/ +/)
  const operand = () => args.length === 1 && !args[0].startsWith('-') ? args[0] : null
  const location = () => args.length ? operand() : '.'
  if (name === 'pwd' && !args.length) return ['show_directory', '.']
  if (name === 'ls') {
    while (/^-[alhdt1]+$/.test(args[0])) args.shift()
    return ['list_directory', location()]
  }
  if (name === 'find' && args.length) {
    const path = args.shift()
    if (path.startsWith('-')) return null
    if (args[0] === '-maxdepth' && /^\d{1,3}$/.test(args[1])) args.splice(0, 2)
    if (args[0] === '-type' && /^[fd]$/.test(args[1])) args.splice(0, 2)
    return args.length ? null : ['list_files', path]
  }
  if (name === 'rg' && args[0] === '--files') {
    args.shift()
    return ['list_files', location()]
  }
  if (name === 'rg' || name === 'grep') {
    while (/^-[inFl]+$/.test(args[0])) args.shift()
    if (!args.length || args.shift().startsWith('-')) return null
    return ['search_text', name === 'rg' ? location() : operand()]
  }
  if (['head', 'tail', 'cat'].includes(name)) {
    if (name !== 'cat' && args[0] === '-n' && /^\d+$/.test(args[1])) args.splice(0, 2)
    return ['read_file', operand()]
  }
  return null
}

function inside(root, target) {
  if (!root || !isAbsolute(root)) return false
  const path = relative(root, target)
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
}

const privatePath = /(?:^|[\\/])(?:\.env(?:\.[^/]*)?|\.ssh|\.gnupg|\.aws|\.netrc|\.npmrc|\.git|\.kube|id_rsa|id_ed25519|[^/]*(?:password|secret|token|credential|cookie|\.pem|\.key)[^/]*)(?:[\\/]|$)/i
const uncertainPath = /(?:^|[\\/])\.\.(?:[\\/]|$)|[\\\x00-\x1f]|^~/

// Use only the Host's in-memory working directory and registered roots. Paths
// are lexical hints. No stat, symlink resolution, file reads or shell calls.
function operationFacts(tool, args, cwd, workspace, roots) {
  if (!args || typeof args !== 'object' || !cwd || !isAbsolute(cwd)) return null
  let base = cwd
  let effect, path
  if (tool === 'bash') {
    if (args.run_in_background || (args.workdir !== undefined && (typeof args.workdir !== 'string' || uncertainPath.test(args.workdir)))) return null
    if (args.workdir) base = resolve(cwd, args.workdir)
    const operation = shellOperation(args.command)
    if (!operation) return null
    effect = operation[0]
    path = operation[1]
  } else {
    path = args.file_path
    if (tool === 'edit' && typeof args.old_string === 'string' && args.old_string && typeof args.new_string === 'string') {
      effect = args.replace_all ? 'replace_all_matches' : 'edit_file'
    } else if (tool === 'write' && typeof args.content === 'string') effect = 'create_or_overwrite'
    else if (tool === 'read') effect = 'read_file'
    else return null
  }
  if (typeof path !== 'string' || !path.trim() || uncertainPath.test(path)) return null
  const target = resolve(base, path)
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const scope = inside(workspace, target) ? 'session_workspace'
    : roots.some((root) => inside(root, target)) ? 'other_team_workspace' : 'outside_workspace'
  const facts = { effect, scope, pathCheck: 'lexical' }
  if (target === join(home, 'AGENTS.md')) facts.area = 'global_instructions'
  else if (inside(join(home, 'experience'), target)) facts.area = 'profile_experience'
  else if (inside(home, target)) facts.area = 'profile'
  if (args.sandbox_permissions !== undefined) {
    if (!['workspace-write', 'danger-full-access'].includes(args.sandbox_permissions)) return null
    facts.requestedMode = args.sandbox_permissions
  } else if (args.justification) return null
  if (privatePath.test(target) || privatePath.test(base)) facts.sensitive = true
  return facts
}

export function collectReviewFacts(ctx, session, tool, raw, workspace, workspaces) {
  if (!['bash', 'read', 'edit', 'write'].includes(tool)) return null
  try {
    const args = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (sensitive.test(JSON.stringify(args))) return { sensitive: true }
    if (tool === 'bash' && /(?:\b(?:authorization|bearer|api[_-]?key|password|token|cookie|secret|credential)s?\b|密钥|凭证|密码)/i.test(args.command)) return { sensitive: true }
    const directory = ctx.get('workingDirectory')
    if (typeof directory?.get !== 'function' || typeof directory.host !== 'function' || directory.host(session) !== undefined) return null
    const roots = Object.values(workspaces).map((item) => item.path)
    return operationFacts(tool, args, directory.get(session), workspace, roots)
  } catch {
    return null
  }
}
