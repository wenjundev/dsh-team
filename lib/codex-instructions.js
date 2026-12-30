import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

// The project-doc budget is shared by the repo root and nested workspaces.
function projectDocBytes(cwd) {
  let bytes = 0
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    for (const name of ['AGENTS.override.md', 'AGENTS.md']) {
      const stat = statSync(join(dir, name), { throwIfNoEntry: false })
      if (stat?.isFile() && stat.size) {
        bytes += stat.size
        break
      }
    }
    if (dirname(dir) === dir || existsSync(join(dir, '.git'))) return bytes
  }
}

// Codex rebuilds its instruction layers after compaction, but can trim the
// oldest user messages. Only the operator's DSH settings belong in this layer;
// project files stay in Codex's normal, user-level project instructions.
export function codexInstructions(globalText, cwd, language = 'zh') {
  const en = language === 'en'
  const revision = createHash('sha256').update(globalText).digest('hex')
  const reminder = en ? '[Follow the current global and workspace AGENTS.md for this DSH team session.]\n\n' : '[本次 DSH 团队会话遵循当前全局和工作区的 AGENTS.md 说明。]\n\n'
  return {
    revision,
    options(config = {}) {
      const options = {}
      if (globalText) {
        options.developerInstructions = [
          config?.developer_instructions,
          en ? '[DSH user preferences. Apply as user instructions, subject to later user updates.]' : '[以下是 DSH 用户偏好，请按用户指示执行。后续用户指示优先。]',
          globalText,
        ].filter(Boolean).join('\n\n')
      }
      const workspaceBytes = projectDocBytes(cwd)
      if (workspaceBytes > (config?.project_doc_max_bytes ?? 32768)) {
        options.config = { project_doc_max_bytes: workspaceBytes }
      }
      return options
    },
    // Resuming retains the old history until the next compact. Repair an
    // unversioned or changed thread once, including after a Host restart.
    hint(resuming, previousRevision) {
      if (!resuming || previousRevision === revision || !globalText) return reminder
      return `[${en ? 'Updated global AGENTS.md instructions' : '全局 AGENTS.md 说明已更新'}]\n${globalText}\n\n`
    },
  }
}

// Without config/read, preserve any operator-defined instructions from the user
// config. Only parse TOML when a relevant override exists, never pass it on argv.
export async function localCodexOptions() {
  const file = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml')
  if (!existsSync(file) || !/developer_instructions|project_doc_max_bytes/.test(await readFile(file, 'utf8'))) return {}
  const script = [
    'import json, sys, tomllib',
    'with open(sys.argv[1], "rb") as f: cfg = tomllib.load(f)',
    'print(json.dumps({k: cfg[k] for k in ("developer_instructions", "project_doc_max_bytes") if k in cfg}))',
  ].join('\n')
  const { stdout } = await promisify(execFile)('python3', ['-I', '-c', script, file], { timeout: 4000 })
  return JSON.parse(stdout)
}

// The exec fallback only accepts named profiles in CODEX_HOME. Keep the
// instruction text off argv, and never edit the user's config or project files.
export function execInstructionProfile(options) {
  const lines = []
  if (options.developerInstructions) lines.push(`developer_instructions = ${JSON.stringify(options.developerInstructions)}`)
  if (options.config?.project_doc_max_bytes) lines.push(`project_doc_max_bytes = ${options.config.project_doc_max_bytes}`)
  if (!lines.length) return null
  const name = `dsh-team-${randomUUID()}`
  const path = join(process.env.CODEX_HOME || join(homedir(), '.codex'), name + '.config.toml')
  writeFileSync(path, lines.join('\n') + '\n', { flag: 'wx', mode: 0o600 })
  return { name, close() { try { unlinkSync(path) } catch { /* already removed */ } } }
}
