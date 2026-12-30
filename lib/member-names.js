export function isSecurityReviewer(member) {
  return /^(sec|security)$/i.test(String(member?.name ?? '').trim())
}

// Keep the browser composer, member replies and team tool on the same roster.
// Resolve against the whole team before filtering for session membership.
export function memberDirectory(members) {
  const names = new Map()
  for (const member of members) {
    for (const alias of member.formerNames ?? []) {
      const key = String(alias ?? '').trim().toLowerCase()
      if (!key || key === 'all') continue
      // Older profiles allowed renaming into or out of the reviewer role.
      // Those aliases must never transfer work between roles.
      if (isSecurityReviewer(member) !== isSecurityReviewer({ name: key })) {
        names.set(key, null)
        continue
      }
      const previous = names.get(key)
      names.set(key, previous === undefined || previous === member ? member : null)
    }
  }
  // A reused name belongs to its current holder, regardless of roster order.
  for (const member of members) if (member.name) names.set(member.name.toLowerCase(), member)
  const boundary = (ch) => ch === undefined || /[\s,.;:!?，。！？、：；()[\]{}（）【】*`~>|"'“”‘’]/u.test(ch)
  const keys = [...names.keys(), 'all'].sort((a, b) => b.length - a.length)
  function mentionAt(text, start) {
    if (text[start] !== '@' || !boundary(text[start - 1])) return null
    const key = keys.find((name) => boundary(text[start + 1 + name.length])
      && text.slice(start + 1, start + 1 + name.length).toLowerCase() === name)
    if (!key) return null
    return { start, end: start + 1 + key.length, all: key === 'all', member: names.get(key) ?? null }
  }
  function mentions(text) {
    const matches = []
    if (!text?.includes('@')) return matches
    for (let i = text.indexOf('@'); i >= 0; i = text.indexOf('@', i + 1)) {
      const match = mentionAt(text, i)
      if (!match) continue
      matches.push(match)
      i = match.end - 1
    }
    return matches
  }
  return { find: (name) => names.get(name.trim().toLowerCase()) ?? null, mentionAt, mentions }
}
