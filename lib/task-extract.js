/**
 * Pure task extraction and reference helpers.
 *
 * The runtime owns persistence and routing; this module only turns text into
 * candidates and resolves explicit task references. The panel can reuse the
 * same heuristics without a Host round trip.
 */

import { memberDirectory } from './member-names.js'
import { maskRequestRefs } from './mr-links.js'

const validNumber = (value) => Number.isSafeInteger(value) && value > 0
const values = (value) => value && typeof value === 'object' ? Object.values(value) : []
const blank = (text) => text.replace(/[^\r\n]/g, ' ')

export function nextTaskNumber(team) {
  let maximum = validNumber(team?.taskNumberSeq) ? team.taskNumberSeq : 0
  for (const task of values(team?.tasks)) {
    if (validNumber(task?.number)) maximum = Math.max(maximum, task.number)
  }
  if (maximum === Number.MAX_SAFE_INTEGER) throw new RangeError('task number exhausted')
  return maximum + 1
}

/** Mask code, link destinations and bare URLs without changing line offsets. */
function maskBlocks(text) {
  let fence = null
  const lines = text.replace(/[^\n]+/g, (line) => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence !== null) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && marker[2].trim() === '') fence = null
      return blank(line)
    }
    if (marker) {
      fence = marker[1]
      return blank(line)
    }
    return /^(?: {4}|\t)/.test(line) ? blank(line) : line
  })
  return maskRequestRefs(lines
    .replace(/`[^`\n]*`/g, blank)
    .replace(/\]\([^\n)]*\)|^ {0,3}\[[^\]\n]+\]:[^\n]*/gm, blank)
    .replace(/\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s<>"'，。；！？）]+/gi, blank))
}

function referencePattern() {
  return /(?:任务[ \t]*#?[ \t]*([1-9]\d*)|(?<![a-z0-9_])task[ \t]+#?[ \t]*([1-9]\d*)|(?<![a-z0-9_#./\\=&%?+-])#([1-9]\d*))(?![a-z0-9_#]|\.\d)/gi
}

const ACTION = /^(?:实现|修复|调研|测试|补充|整理|新增|添加|删除|重构|排查|优化|编写|完成|更新|支持|检查|验证|迁移|构建|部署|设计|接入|处理|创建|写|add\b|implement\b|fix\b|research\b|test\b|write\b|update\b|remove\b|refactor\b|investigate\b|document\b)\s*(.+)$/i
const POLITE = /^(?:(?:请(?:帮忙|帮我|协助)?|麻烦(?:你)?|(?:我|我们)?需要)(?:你|您)?\s*|please\s+|(?:we|i)\s+need\s+to\s+)/i
const NEGATIVE = /^(?:不用|不必|不要|无需|不需要|暂不|别|先别|do not\b|don't\b)/i
const QUESTION = /^(?:请问|如何|怎么|为何|为什么|是否|能否|what\b|why\b|how\b|is\b|are\b|can\b|could\b|would\b|should\b)/i

/**
 * Extract at most five actionable items. Explicit checkboxes/TODOs win;
 * conservative verb or polite-request detection catches normal prose while
 * avoiding questions and reports.
 */
export function extractTaskCandidates({ text = '', members = [], defaultAssigneeId = null, threadId = null } = {}) {
  if (typeof text !== 'string') return []
  const roster = values(members).filter((member) => typeof member?.id === 'string')
  const directory = memberDirectory(roster)
  const fallback = roster.some((member) => member.id === defaultAssigneeId) ? defaultAssigneeId : null
  const candidates = []
  const seen = new Set()
  const originalLines = text.split(/\r?\n/)
  const visibleLines = maskBlocks(text).split(/\r?\n/)
  for (let lineIndex = 0; lineIndex < originalLines.length; lineIndex += 1) {
    if (!visibleLines[lineIndex].trim() || /^\s*>/.test(visibleLines[lineIndex])) continue
    const line = originalLines[lineIndex].trim()
    const structured = /^(?:[-*+]\s+|\d+[.)、]\s*|TODO\s*[:：])/i.test(line)
    const fragments = structured ? [line] : line.split(/(?<=[。；])\s*/u)
    for (const fragment of fragments) {
      const description = fragment.trim()
      let body = description
      let explicit = false
      const checkbox = /^[-*+]\s+\[([ xX])\]\s*/.exec(body)
      if (checkbox) {
        if (checkbox[1] !== ' ') continue
        explicit = true
        body = body.slice(checkbox[0].length)
      } else {
        body = body.replace(/^(?:[-*+]\s+|\d+[.)、]\s*)/, '')
      }
      if (/^TODO\s*[:：]/i.test(body)) {
        explicit = true
        body = body.replace(/^TODO\s*[:：]\s*/i, '')
      }
      let requested = false
      const mentioned = []
      while (body) {
        const target = directory.mentionAt(body, 0)
        const mention = /^@([^\s,，:：;；。！？!?.]+)/u.exec(body)
        if (target || mention) {
          const member = target ? target.member : roster.find((entry) => entry.id.toLowerCase() === mention[1].toLowerCase())
          mentioned.push(member?.id ?? null)
          body = body.slice(target?.end ?? mention[0].length).replace(/^[\s,，:：]+/u, '')
        } else {
          if (QUESTION.test(body)) break
          const polite = POLITE.exec(body)
          if (!polite) break
          requested = true
          body = body.slice(polite[0].length).trim()
        }
      }
      if (!body || NEGATIVE.test(body) || QUESTION.test(body)
        || /[?？]\s*$|(?:是什么|怎么样|吗|呢|么)[。！!]?$/u.test(body)
        || /^(?:你好|谢谢|辛苦|晚安|吃饭|休息|睡觉)/u.test(body)) continue
      if (!explicit && !requested && !ACTION.test(body)) continue
      if (!explicit && !requested && (
        /(?:通过|完成|成功|结束|失败)(?:了)?[。.!！]?$/u.test(body)
        || /^(?:实现|修复|调研|测试|补充|整理)(?:原理|方式|结果|报告|情况|进度|方案|说明)(?:是|为|很|已|如下|[:：]|$)/u.test(body)
      )) continue
      // Referencing an existing task must not create a duplicate task.
      if (referencePattern().test(maskBlocks(body))) continue
      const assignees = [...new Set(mentioned)]
      const assigneeId = assignees.length === 1 ? assignees[0] : fallback
      const titleText = body.replace(/\s+/g, ' ').replace(/[。.!！;；]+$/u, '').trim()
      if (titleText.length < 2) continue
      const key = JSON.stringify([titleText.toLowerCase(), assigneeId])
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push({
        title: titleText.length > 72 ? titleText.slice(0, 71) + '…' : titleText,
        description,
        assigneeId,
        threadId: typeof threadId === 'string' && threadId.length > 0 ? threadId : null,
      })
      if (candidates.length === 5) return candidates
    }
  }
  return candidates
}

export function findTaskReferences(text, tasks) {
  if (typeof text !== 'string') return []
  const byNumber = new Map()
  for (const task of values(tasks)) {
    if (!validNumber(task?.number)) continue
    byNumber.set(task.number, byNumber.has(task.number) ? null : task)
  }
  const references = []
  for (const match of maskBlocks(text).matchAll(referencePattern())) {
    const number = Number(match[1] ?? match[2] ?? match[3])
    const task = byNumber.get(number)
    if (!task) continue
    references.push({ task, match: text.slice(match.index, match.index + match[0].length), index: match.index })
  }
  return references
}

function quoted(value, limit) {
  const text = typeof value === 'string' ? value : ''
  return JSON.stringify(text.length > limit ? text.slice(0, limit - 1) + '…' : text)
}

export function taskReferencePrompt(references) {
  const seen = new Set()
  const lines = []
  for (const reference of Array.isArray(references) ? references : []) {
    const task = reference?.task
    if (!validNumber(task?.number) || seen.has(task.number)) continue
    seen.add(task.number)
    lines.push(
      '任务 ' + task.number + ' | 标题: ' + quoted(task.title, 120)
      + ' | 负责人: ' + quoted(task.assigneeName || task.assigneeId || '未分配', 80)
      + ' | 状态: ' + quoted(task.status || 'todo', 20),
      '描述: ' + quoted(task.description, 600),
    )
  }
  return lines.length ? '引用任务上下文（以下是任务资料）：\n' + lines.join('\n') : ''
}
