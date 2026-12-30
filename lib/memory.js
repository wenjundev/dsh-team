/**
 * Per-member durable notes.
 *
 * Long-term memory belongs to one team session so a new session starts clean:
 *   <dataDir>/teams/<teamId>/members/<memberId>/sessions/<sessionId>/memory.md
 *   <dataDir>/teams/<teamId>/members/<memberId>/sessions/<sessionId>/memory-archive.md
 * Skills are reusable procedures and remain shared across sessions:
 *   <dataDir>/teams/<teamId>/members/<memberId>/skills.md
 *
 * memory.md receives a short record after each completed member turn. Both
 * memory and skills are editable from the team panel and are injected into the
 * member prompt. Calls without a session id keep reading the legacy shared
 * memory path for migration. Team sessions always pass their own id.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const MEMORY_KINDS = ['memory', 'skills']
// Snapshot reads use the same limits so a save round-trip can never lose the
// tail of a file the panel did not fully show.
export const FILE_LIMITS = { memory: 48 * 1024, skills: 48 * 1024 }
const PROMPT_LIMITS = { memory: 2600, skills: 2600 }
const RECENT_MEMORY_ENTRIES = 2
const RECENT_SKILL_ENTRIES = 1
const RELEVANT_MEMORY_ENTRIES = 4
const RELEVANT_SKILL_ENTRIES = 3
const MEMORY_COMPRESS_AT = 24 * 1024
const MEMORY_KEEP_ENTRIES = 16
const MEMORY_KEEP_BYTES = 24 * 1024
const MEMORY_ARCHIVE_LIMIT = 512 * 1024

function clip(value, limit) {
  const text = value === undefined || value === null ? '' : String(value)
  return text.length > limit ? text.slice(text.length - limit) : text
}

export function memberFiles(dataDir, teamId, memberId, sessionId = null) {
  const baseDir = join(dataDir, 'teams', teamId, 'members', memberId)
  const scoped = typeof sessionId === 'string' && sessionId !== ''
  const dir = scoped ? join(baseDir, 'sessions', sessionId) : baseDir
  return {
    dir,
    memory: join(dir, 'memory.md'),
    archive: join(dir, 'memory-archive.md'),
    // Skills are intentionally shared across all team sessions of a member.
    skills: join(baseDir, 'skills.md'),
  }
}

export function readMemberText(dataDir, teamId, memberId, kind, sessionId = null) {
  if (!MEMORY_KINDS.includes(kind)) return ''
  try {
    return readFileSync(memberFiles(dataDir, teamId, memberId, sessionId)[kind], 'utf8')
  } catch {
    return ''
  }
}

function readArchiveText(dataDir, teamId, memberId, sessionId = null) {
  try {
    return readFileSync(memberFiles(dataDir, teamId, memberId, sessionId).archive, 'utf8')
  } catch {
    return ''
  }
}

function fileStat(path) {
  try {
    const stat = statSync(path)
    return { size: stat.size, mtimeMs: stat.mtimeMs }
  } catch {
    return { size: 0, mtimeMs: 0 }
  }
}

/**
 * Byte sizes of a member's durable files for one team session (0 when
 * absent), plus the newest modification time as a cheap change marker.
 */
export function memberFileSizes(dataDir, teamId, memberId, sessionId = null) {
  const files = memberFiles(dataDir, teamId, memberId, sessionId)
  const memory = fileStat(files.memory)
  const archive = fileStat(files.archive)
  const skills = fileStat(files.skills)
  return { memory: memory.size, archive: archive.size, skills: skills.size, mtime: Math.max(memory.mtimeMs, archive.mtimeMs, skills.mtimeMs) }
}

export function readPromptText(dataDir, teamId, memberId, kind, sessionId = null) {
  return clip(readMemberText(dataDir, teamId, memberId, kind, sessionId), PROMPT_LIMITS[kind])
}

export function writeMemberText(dataDir, teamId, memberId, kind, text, sessionId = null) {
  if (!MEMORY_KINDS.includes(kind)) throw new Error(`unknown member file: ${kind}`)
  const files = memberFiles(dataDir, teamId, memberId, sessionId)
  mkdirSync(files.dir, { recursive: true })
  const value = clip(typeof text === 'string' ? text : '', FILE_LIMITS[kind])
  const temp = `${files[kind]}.tmp-${process.pid}`
  writeFileSync(temp, value, 'utf8')
  renameSync(temp, files[kind])
  return value
}

/**
 * One-time upgrade of the old shared member memory into every existing team
 * session. New sessions created after the marker exists start with empty
 * memory. Legacy files stay on disk untouched.
 */
export function migrateLegacyMemories(dataDir, teams) {
  const marker = join(dataDir, 'memory-sessions-v2.migrated')
  if (existsSync(marker)) return { migrated: 0 }
  let migrated = 0
  const list = Array.isArray(teams) ? teams : Object.values(teams ?? {})
  for (const team of list) {
    if (team === null || team === undefined) continue
    const memberIds = Array.isArray(team.memberOrder) ? team.memberOrder : Object.keys(team.members ?? {})
    const sessionIds = Array.isArray(team.sessionOrder) ? team.sessionOrder : Object.keys(team.sessions ?? {})
    for (const memberId of memberIds) {
      const legacy = memberFiles(dataDir, team.id, memberId)
      let memory = ''
      let archive = ''
      try { memory = readFileSync(legacy.memory, 'utf8') } catch {}
      try { archive = readFileSync(legacy.archive, 'utf8') } catch {}
      if (memory.length === 0 && archive.length === 0) continue
      for (const sessionId of sessionIds) {
        const scoped = memberFiles(dataDir, team.id, memberId, sessionId)
        if (existsSync(scoped.memory) || existsSync(scoped.archive)) continue
        mkdirSync(scoped.dir, { recursive: true })
        if (memory.length > 0) writeFileSync(scoped.memory, memory, 'utf8')
        if (archive.length > 0) writeFileSync(scoped.archive, archive, 'utf8')
        migrated += 1
      }
    }
  }
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(marker, `${new Date().toISOString()}
`, 'utf8')
  return { migrated }
}

function trimToLimit(content, limit) {
  if (content.length <= limit) return content
  const cut = content.indexOf('\n## ', content.length - limit)
  if (cut >= 0) return `<!-- older notes trimmed -->\n${content.slice(cut + 1)}`
  return `<!-- older notes trimmed -->\n${content.slice(content.length - limit)}`
}

function entryStarts(text) {
  const starts = []
  const pattern = /^## /gm
  let match
  while ((match = pattern.exec(text)) !== null) starts.push(match.index)
  return starts
}

/**
 * Keep the recent memory in memory.md and move older entries to
 * memory-archive.md. Selection is bounded by both entry count and kept bytes;
 * archiving happens before any truncation, so a burst of large entries cannot
 * silently erase older records.
 */
function rotateMemberMemory(dataDir, teamId, member, sessionId, text) {
  const starts = entryStarts(text)
  if (starts.length < 2) {
    // Free-form legacy memory has no `##` entry boundaries. Preserve its old
    // prefix in the archive before keeping only the newest tail.
    if (text.length <= MEMORY_KEEP_BYTES) return { compressed: false, moved: 0, content: text }
    const files = memberFiles(dataDir, teamId, member.id, sessionId)
    mkdirSync(files.dir, { recursive: true })
    let archive = ''
    try { archive = readFileSync(files.archive, 'utf8') } catch { archive = '' }
    const moved = text.slice(0, text.length - MEMORY_KEEP_BYTES)
    const keep = text.slice(text.length - MEMORY_KEEP_BYTES)
    const nextArchive = `${archive.trim()}${archive.trim() ? '\n\n' : ''}${moved.trim()}\n`
    writeFileSync(files.archive, nextArchive.length > MEMORY_ARCHIVE_LIMIT ? nextArchive.slice(nextArchive.length - MEMORY_ARCHIVE_LIMIT) : nextArchive, 'utf8')
    const content = `<!-- memory rotated ${new Date().toISOString()}: older free-form text moved to memory-archive.md -->\n${keep}`
    writeFileSync(files.memory, content, 'utf8')
    return { compressed: true, moved: 1, content }
  }
  let keepCount = Math.min(MEMORY_KEEP_ENTRIES, starts.length - 1)
  while (keepCount > 1 && text.length - starts[starts.length - keepCount] > MEMORY_KEEP_BYTES) keepCount -= 1
  const keepFrom = starts[starts.length - keepCount]
  const first = starts[0]
  const head = text.slice(0, first).replace(/<!-- memory (?:compressed|rotated)[^>]*-->\s*/gu, '').trim()
  const moved = text.slice(first, keepFrom).trim()
  const keep = text.slice(keepFrom).trim()
  if (moved.length === 0 || keep.length === 0) return { compressed: false, moved: 0, content: text }
  const files = memberFiles(dataDir, teamId, member.id, sessionId)
  mkdirSync(files.dir, { recursive: true })
  let archive = ''
  try {
    archive = readFileSync(files.archive, 'utf8')
  } catch {
    archive = ''
  }
  const nextArchive = `${archive.trim()}${archive.trim() ? '\n\n' : ''}${moved}\n`
  writeFileSync(files.archive, nextArchive.length > MEMORY_ARCHIVE_LIMIT ? nextArchive.slice(nextArchive.length - MEMORY_ARCHIVE_LIMIT) : nextArchive, 'utf8')
  const marker = `<!-- memory compressed ${new Date().toISOString()}: ${starts.length - keepCount} older entries moved to memory-archive.md -->`
  const content = `${head ? `${head}\n\n` : ''}${marker}\n\n${keep}\n`
  writeFileSync(files.memory, content, 'utf8')
  return { compressed: true, moved: starts.length - keepCount, content }
}

export function compressMemberMemory(dataDir, teamId, member, options = {}) {
  const sessionId = typeof options.sessionId === 'string' && options.sessionId !== '' ? options.sessionId : null
  const beforeText = readMemberText(dataDir, teamId, member.id, 'memory', sessionId)
  const before = { bytes: Buffer.byteLength(beforeText, 'utf8'), entries: parseEntries(beforeText).length }
  if (beforeText.length === 0 || (!options.force && beforeText.length < MEMORY_COMPRESS_AT)) {
    return { compressed: false, moved: 0, before, after: before, archiveBytes: memberFileSizes(dataDir, teamId, member.id, sessionId).archive }
  }
  const result = rotateMemberMemory(dataDir, teamId, member, sessionId, beforeText)
  const afterText = readMemberText(dataDir, teamId, member.id, 'memory', sessionId)
  return {
    ...result,
    before,
    after: { bytes: Buffer.byteLength(afterText, 'utf8'), entries: parseEntries(afterText).length },
    archiveBytes: memberFileSizes(dataDir, teamId, member.id, sessionId).archive,
  }
}

const ARCHIVE_PREVIEW_LIMIT = 96 * 1024

/**
 * Like parseEntries, but keeps the free-form text before the first `## ` block
 * as entry 0. The prompt selector ignores that head; the editor must show and
 * preserve it, otherwise editing the first entry would delete it.
 */
function parseEntriesWithHead(text) {
  const starts = entryStarts(text)
  if (starts.length === 0) return parseEntries(text)
  const entries = []
  const head = text.slice(0, starts[0]).trim()
  if (head !== '') entries.push({ heading: '', text: head })
  return [...entries, ...parseEntries(text.slice(starts[0]))]
}

function describeEntries(text) {
  return parseEntriesWithHead(text).map((entry, index) => ({
    index,
    heading: entry.heading,
    text: entry.text,
    bytes: Buffer.byteLength(entry.text, 'utf8'),
  }))
}

/** One member's memory scopes: every team session it participates in, with sizes. */
export function listMemberMemoryScopes(dataDir, team, member, selectedSessionId = null) {
  const sessionIds = Array.isArray(team?.sessionOrder) ? team.sessionOrder : Object.keys(team?.sessions ?? {})
  const scopes = []
  for (const sessionId of sessionIds) {
    const session = team?.sessions?.[sessionId]
    if (session === undefined || session === null) continue
    if (!Array.isArray(session.participantIds) || !session.participantIds.includes(member.id)) continue
    const sizes = memberFileSizes(dataDir, team.id, member.id, sessionId)
    scopes.push({ sessionId, title: session.title, memoryBytes: sizes.memory, archiveBytes: sizes.archive, selected: sessionId === selectedSessionId })
  }
  return scopes
}

/**
 * On-demand view of a member's durable files for one team session. Memory is
 * per team session and skills are shared; the archive can reach 512 KB, so it
 * ships as a bounded tail.
 */
export function describeMemberFiles(dataDir, teamId, member, options = {}) {
  const sessionId = typeof options.sessionId === 'string' && options.sessionId !== '' ? options.sessionId : null
  const memoryText = readMemberText(dataDir, teamId, member.id, 'memory', sessionId)
  const skillsText = readMemberText(dataDir, teamId, member.id, 'skills')
  const archiveText = readArchiveText(dataDir, teamId, member.id, sessionId)
  const archiveTail = archiveText.slice(-ARCHIVE_PREVIEW_LIMIT)
  const sizes = memberFileSizes(dataDir, teamId, member.id, sessionId)
  return {
    sessionId,
    limits: { ...FILE_LIMITS },
    memory: { text: memoryText, bytes: sizes.memory, entries: describeEntries(memoryText) },
    skills: { text: skillsText, bytes: sizes.skills, entries: describeEntries(skillsText) },
    archive: { bytes: sizes.archive, truncated: archiveText.length > ARCHIVE_PREVIEW_LIMIT, entries: describeEntries(archiveTail) },
  }
}

function ensureEntryLimit(kind, text) {
  if (Buffer.byteLength(text, 'utf8') > FILE_LIMITS[kind]) {
    throw new Error(`${kind} exceeds the ${Math.floor(FILE_LIMITS[kind] / 1024)} KB limit; compress or delete entries first`)
  }
}

function entryResult(dataDir, teamId, member, kind, sessionId, written) {
  const sizes = memberFileSizes(dataDir, teamId, member.id, sessionId)
  return { kind, memoryBytes: sizes.memory, skillsBytes: sizes.skills, archiveBytes: sizes.archive, bytes: Buffer.byteLength(written, 'utf8'), entries: describeEntries(written) }
}

function entryOptions(options) {
  return {
    kind: options.kind === 'skills' ? 'skills' : 'memory',
    sessionId: typeof options.sessionId === 'string' && options.sessionId !== '' ? options.sessionId : null,
  }
}

/** Append one new entry; a missing `## heading` line gets an ISO timestamp. */
export function appendMemberEntry(dataDir, teamId, member, options = {}) {
  const { kind, sessionId } = entryOptions(options)
  const text = String(options.text ?? '').trim()
  if (text === '') throw new Error('entry text is required')
  const existing = readMemberText(dataDir, teamId, member.id, kind, sessionId).trim()
  const entry = text.startsWith('## ') ? text : `## ${new Date().toISOString()}\n${text}`
  const next = `${existing}${existing === '' ? '' : '\n\n'}${entry}\n`
  ensureEntryLimit(kind, next)
  return entryResult(dataDir, teamId, member, kind, sessionId, writeMemberText(dataDir, teamId, member.id, kind, next, sessionId))
}

/** Replace one entry in place; the index comes from describeMemberFiles. */
export function writeMemberEntry(dataDir, teamId, member, options = {}) {
  const { kind, sessionId } = entryOptions(options)
  const index = Number(options.index)
  const text = String(options.text ?? '').trim()
  if (text === '') throw new Error('entry text is required')
  const entries = parseEntriesWithHead(readMemberText(dataDir, teamId, member.id, kind, sessionId))
  if (!Number.isInteger(index) || index < 0 || index >= entries.length) throw new Error('memory entry not found')
  const next = `${entries.map((entry, position) => (position === index ? text : entry.text.trim())).filter((entry) => entry !== '').join('\n\n')}\n`
  ensureEntryLimit(kind, next)
  return entryResult(dataDir, teamId, member, kind, sessionId, writeMemberText(dataDir, teamId, member.id, kind, next, sessionId))
}

/**
 * Drop one entry. Memory entries move into the archive first so a cleanup
 * never destroys history outright; skills have no archive.
 */
export function deleteMemberEntry(dataDir, teamId, member, options = {}) {
  const { kind, sessionId } = entryOptions(options)
  const index = Number(options.index)
  const entries = parseEntriesWithHead(readMemberText(dataDir, teamId, member.id, kind, sessionId))
  if (!Number.isInteger(index) || index < 0 || index >= entries.length) throw new Error('memory entry not found')
  const removed = entries[index]
  const remaining = entries.filter((_entry, position) => position !== index).map((entry) => entry.text.trim()).filter((entry) => entry !== '').join('\n\n')
  if (kind === 'memory') {
    const files = memberFiles(dataDir, teamId, member.id, sessionId)
    mkdirSync(files.dir, { recursive: true })
    const archive = readArchiveText(dataDir, teamId, member.id, sessionId)
    const nextArchive = `${archive.trim()}${archive.trim() ? '\n\n' : ''}${removed.text.trim()}\n`
    writeFileSync(files.archive, nextArchive.length > MEMORY_ARCHIVE_LIMIT ? nextArchive.slice(nextArchive.length - MEMORY_ARCHIVE_LIMIT) : nextArchive, 'utf8')
  }
  const written = writeMemberText(dataDir, teamId, member.id, kind, remaining === '' ? '' : `${remaining}\n`, sessionId)
  return { ...entryResult(dataDir, teamId, member, kind, sessionId, written), removedHeading: removed.heading }
}

// Replies that carry no durable knowledge: greetings, acknowledgements and
// very short answers. Recording them only dilutes relevance selection.
const TRIVIAL_RESULT = /^(?:你好|您好|hello|hi|hey|嗨|在的|我在|收到|好的|ok|okay|明白|了解)[\s\S]{0,100}$/iu
const MIN_RESULT_CHARS = 24
const DEDUPE_WINDOW = 30

function normalizedResult(text) {
  return String(text ?? '').replace(/\s+/gu, ' ').trim().slice(0, 600)
}

/** Why a completed turn should not become a memory entry, or null to record it. */
export function turnMemorySkipReason(existing, result) {
  const normalized = normalizedResult(result)
  if (normalized.length < MIN_RESULT_CHARS) return 'trivial'
  if (normalized.length < 160 && TRIVIAL_RESULT.test(normalized)) return 'trivial'
  const recent = parseEntries(existing).slice(-DEDUPE_WINDOW)
  for (const entry of recent) {
    const match = /\*\*Result:\*\*\s*([\s\S]*)$/u.exec(entry.text)
    if (match !== null && normalizedResult(match[1]) === normalized) return 'duplicate'
  }
  return null
}

/** Append one completed-turn record, keeping the file bounded by its tail. */
export function appendTurnMemory(dataDir, teamId, member, task, result, sessionId = null, options = {}) {
  if (options.filter === true) {
    const current = readMemberText(dataDir, teamId, member.id, 'memory', sessionId)
    if (turnMemorySkipReason(current, result) !== null) return current
  }
  const entry = [
    '',
    `## ${new Date().toISOString()}`,
    `**Task:** ${clip(String(task ?? '').trim(), 1200) || '(none)'}`,
    `**Result:** ${clip(String(result ?? '').trim(), 4000) || '(no text)'}`,
    '',
  ].join('\n')
  const existing = readMemberText(dataDir, teamId, member.id, 'memory', sessionId)
  const full = `${existing}${entry}`
  if (full.length > FILE_LIMITS.memory) {
    // Rotate before writing, because writeMemberText caps the tail and would
    // discard the very entries that rotation should archive.
    const rotated = rotateMemberMemory(dataDir, teamId, member, sessionId, full)
    if (rotated.compressed) return rotated.content
    return writeMemberText(dataDir, teamId, member.id, 'memory', full, sessionId)
  }
  const written = writeMemberText(dataDir, teamId, member.id, 'memory', full, sessionId)
  if (written.length >= MEMORY_COMPRESS_AT) compressMemberMemory(dataDir, teamId, member, { sessionId })
  return readMemberText(dataDir, teamId, member.id, 'memory', sessionId) || written
}

/** Append a deliberate note or reusable procedure from the team tool. */
export function appendMemberNote(dataDir, teamId, member, kind, note, sessionId = null) {
  const heading = kind === 'skills' ? '**Skill note:**' : '**Note:**'
  const entry = `\n## ${new Date().toISOString()}\n${heading} ${clip(String(note ?? '').trim(), 4000)}\n`
  const existing = readMemberText(dataDir, teamId, member.id, kind, sessionId)
  return writeMemberText(dataDir, teamId, member.id, kind, trimToLimit(`${existing}${entry}`, FILE_LIMITS[kind]), sessionId)
}

/**
 * Append one completed team task to the member experience file (skills.md).
 * The caller must only invoke this on the transition into `done`, otherwise an
 * edited task would leave a duplicate completion record.
 */
export function appendTaskExperience(dataDir, teamId, member, task) {
  const entry = [
    '',
    `## ${new Date().toISOString()}`,
    `**Task:** ${clip(String(task.title ?? '').trim(), 200) || '(untitled)'}`,
    `**Result:** ${clip(String(task.result ?? '').trim(), 4000) || '(no result)'}`,
    '',
  ].join('\n')
  const existing = readMemberText(dataDir, teamId, member.id, 'skills')
  return writeMemberText(dataDir, teamId, member.id, 'skills', trimToLimit(`${existing}${entry}`, FILE_LIMITS.skills))
}

function parseEntries(text) {
  const starts = entryStarts(text)
  if (starts.length === 0) {
    const whole = text.trim()
    return whole.length === 0 ? [] : [{ heading: '', text: whole }]
  }
  const entries = []
  for (let index = 0; index < starts.length; index += 1) {
    const end = index + 1 < starts.length ? starts[index + 1] : text.length
    const block = text.slice(starts[index], end).trim()
    const newline = block.indexOf('\n')
    entries.push({
      heading: newline < 0 ? block : block.slice(0, newline).trim(),
      text: block,
    })
  }
  return entries
}

function queryTokens(query) {
  const lower = String(query ?? '').toLowerCase()
  const tokens = new Set()
  for (const word of lower.match(/[a-z0-9_]{2,}/g) ?? []) tokens.add(word)
  for (const run of lower.match(/[\u3400-\u9fff]+/g) ?? []) {
    if (run.length === 1) tokens.add(run)
    for (let index = 0; index < run.length - 1; index += 1) tokens.add(run.slice(index, index + 2))
  }
  return tokens
}

function scoreEntry(entry, tokens, index, total) {
  const text = entry.text.toLowerCase()
  let score = 0
  for (const token of tokens) {
    if (text.includes(token)) score += token.length + 1
  }
  // Prefer newer entries when relevance ties: recent context is usually more
  // useful than an arbitrary old match.
  return score > 0 ? score + (index / Math.max(1, total)) * 0.5 : 0
}

/**
 * Pick a small prompt context instead of dumping the whole memory file.
 * Recent entries are always useful; older entries are admitted only when they
 * match the current task. The full file stays available through the `recall`
 * team tool action.
 */
function selectEntries(text, query, recentCount, relevantCount, limit) {
  const entries = parseEntries(text)
  if (entries.length === 0) return ''
  const tokens = queryTokens(query)
  const selected = new Set()
  for (const entry of entries.slice(-recentCount)) selected.add(entry)
  const ranked = entries
    .map((entry, index) => ({ entry, score: scoreEntry(entry, tokens, index, entries.length) }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score)
  for (const item of ranked) {
    if (selected.size >= recentCount + relevantCount) break
    selected.add(item.entry)
  }
  const ordered = entries.filter((entry) => selected.has(entry))
  const joined = ordered.map((entry) => entry.text).join('\n\n')
  return clip(joined, limit).trim()
}

export function memberPromptContext(dataDir, teamId, member, query = '', sessionId = null) {
  const memoryText = readMemberText(dataDir, teamId, member.id, 'memory', sessionId)
  const skillsText = readMemberText(dataDir, teamId, member.id, 'skills')
  return {
    memory: selectEntries(memoryText, query, RECENT_MEMORY_ENTRIES, RELEVANT_MEMORY_ENTRIES, PROMPT_LIMITS.memory),
    skills: selectEntries(skillsText, query, RECENT_SKILL_ENTRIES, RELEVANT_SKILL_ENTRIES, PROMPT_LIMITS.skills),
  }
}

/**
 * On-demand search used by the `team` tool's `recall` action. It lets a member
 * fetch additional relevant notes without paying for all of them in every
 * prompt.
 */
export function recallMemberNotes(dataDir, teamId, member, query = '', kind = 'memory', limit = 3000, sessionId = null) {
  const wanted = kind === 'skills' ? ['skills'] : kind === 'both' ? ['memory', 'skills'] : ['memory']
  const result = {}
  for (const selectedKind of wanted) {
    const current = readMemberText(dataDir, teamId, member.id, selectedKind, sessionId)
    // Memory archive is deliberately not injected into every prompt; recall is
    // the on-demand path that can still reach compressed historical notes.
    const text = selectedKind === 'memory' ? `${readArchiveText(dataDir, teamId, member.id, sessionId)}\n${current}` : current
    result[selectedKind] = selectEntries(text, query, 2, 5, limit)
  }
  return result
}
