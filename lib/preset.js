// Use the tool modules actually enabled by this Host. Preset entry IDs are
// stable across installations, while module specifiers belong to the profile.
export const TEAM_MEMBER_PRESET = { id: 'team-member', name: 'Team member' }
export const TEAM_LEADER_PRESET = { id: 'team-leader', name: 'Team leader' }

const toolIds = [
  'time-context', 'tool-bash', 'tool-pwsh', 'tool-fs', 'tool-fs-search', 'tool-jobs',
  'tool-schedule', 'tool-todo', 'tool-web', 'tool-ask-user', 'tool-goal', 'command-goal', 'tool-present',
]

export async function buildTeamPreset(presets, preset) {
  const inventory = await presets.compositionInventory?.()
  const profile = inventory?.find((entry) => entry.isDefault && !entry.broken)
  if (!profile) return null
  const modules = new Map()
  for (const row of profile.rows) {
    if (!row.entryId || !row.moduleName) continue
    const id = row.entryId.split(':').at(-1)
    // Only the Host can evaluate an inactive preset's platform and user
    // conditions. Defer to its default instead of caching a shell-less preset.
    if (row.enabled === 'conditional' && (id === 'tool-bash' || id === 'tool-pwsh')) return null
    if (row.enabled !== true) continue
    modules.set(id === 'present' ? 'tool-present' : id, row.moduleName)
  }
  const options = {
    'tool-fs': { applyPatch: false },
    'tool-fs-search': { sampleOverCapGlobResults: false },
    'tool-todo': { allowParallelInProgress: true },
    'tool-web': { fetch: true, searchTimeoutMs: 60000 },
    'tool-result-pruner': { thresholdChars: 8192, headChars: 4096, tailChars: 1024 },
  }
  // Coordinators need a bounded foreground wait. Pending questions still
  // accept late answers through the Host userQuestions service.
  if (preset.id === TEAM_LEADER_PRESET.id) options['tool-ask-user'] = { mode: 'timed', timeout: 30 }
  const plugin = (id) => ({ id, name: modules.get(id), ...(options[id] ? { config: options[id] } : {}) })
  const plugins = toolIds.filter((id) => modules.has(id)).map(plugin)
  if (plugins.length === 0) return null
  if (modules.has('compaction-basic')) {
    plugins.push({
      id: 'compaction', name: 'cordis:group', group: true,
      isolate: { compaction: true, toolResultPruner: true },
      config: ['compaction-basic', 'command-compact', 'tool-result-pruner'].filter((id) => modules.has(id)).map(plugin),
    })
  }
  return { ...preset, order: 50, plugins }
}
