import { readFileSync } from 'node:fs'

// Both guides ship in the bundle. Cache them independently because different
// profiles can share a module instance.
const guides = new Map()

export function teamGuideText(language = 'zh') {
  const file = language === 'en' ? '../docs/AGENTS.md' : '../docs/AGENTS.zh.md'
  if (!guides.has(file)) {
    try {
      guides.set(file, readFileSync(new URL(file, import.meta.url), 'utf8').trim())
    } catch {
      return ''
    }
  }
  return guides.get(file)
}
