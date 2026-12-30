/**
 * dsh-team — a persistent team-agent workspace plugin for DSH.
 *
 * Design:
 *  - A team owns members, workspaces, a task board and one or more team sessions.
 *  - A member is an identity. Each team session a member participates in owns
 *    one native DSH Agent/Session, so one member can keep separate contexts per
 *    team session while sharing plugin-owned memory and experience.
 *  - Session workspaces pin the native agent cwd and its AGENTS.md context.
 *  - The native `team` tool lets members delegate and maintain tasks/workspaces;
 *    the Web panel provides the same operations plus the IM conversation, task
 *    board, workspace manager and session views.
 *  - No talent market, preset skills, personalities or custom-plugin imports.
 */
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { TeamStore } from './lib/store.js'
import { TeamRuntime } from './lib/runtime.js'
import { MergeRequestPoller } from './lib/mr-poller.js'
import { buildTeamTool } from './lib/tool.js'
import { createTeamApi } from './lib/http.js'

export const name = 'team'

/** Native Host services needed by the team runtime. Optional services are read lazily. */
export const inject = ['webServer', 'connection', 'agents']

const DEFAULTS = { dataDir: '', defaultCwd: '', defaultProvider: '', defaultModel: '', guideLanguage: 'zh' }

export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-team',
    validate(input) {
      const raw = input !== null && typeof input === 'object' ? input : {}
      const value = { ...DEFAULTS }
      if (typeof raw.dataDir === 'string' && raw.dataDir.trim() !== '') value.dataDir = raw.dataDir.trim()
      if (typeof raw.defaultCwd === 'string' && raw.defaultCwd.trim() !== '') value.defaultCwd = raw.defaultCwd.trim()
      if (typeof raw.defaultProvider === 'string') value.defaultProvider = raw.defaultProvider.trim()
      if (typeof raw.defaultModel === 'string') value.defaultModel = raw.defaultModel.trim()
      if (raw.guideLanguage === 'en') value.guideLanguage = 'en'
      if (raw.initialMembers !== undefined) value.initialMembers = raw.initialMembers
      if (raw.initialLeader !== undefined) value.initialLeader = raw.initialLeader
      return { value }
    },
  },
}

function defaultDataDir() {
  return join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'dsh-team')
}

function defaultCwd(ctx, config) {
  if (typeof config.defaultCwd === 'string' && config.defaultCwd.trim() !== '') {
    const candidate = resolve(config.defaultCwd.trim())
    return candidate
  }
  try {
    return resolve(process.cwd())
  } catch {
    return resolve('.')
  }
}

function defaultSelection(ctx, config) {
  if (config.defaultProvider && config.defaultModel) {
    return { provider: config.defaultProvider, model: config.defaultModel }
  }
  try {
    const selection = ctx.get('agentDefaultModel')?.currentSelection?.()
    if (selection !== null && selection !== undefined && typeof selection.provider === 'string' && typeof selection.model === 'string') {
      return { provider: selection.provider, model: selection.model }
    }
  } catch {
    /* optional service */
  }
  return { provider: config.defaultProvider, model: config.defaultModel }
}

export function apply(ctx, config = {}) {
  const logger = {
    warn(message) {
      try {
        ctx.logger?.warn?.(`dsh-team: ${message}`)
      } catch {
        /* logger unavailable */
      }
    },
  }
  const dataDir = config.dataDir ? resolve(config.dataDir) : defaultDataDir()
  const cwd = defaultCwd(ctx, config)
  const selection = defaultSelection(ctx, config)
  mkdirSync(dataDir, { recursive: true })
  const store = new TeamStore({
    dataDir,
    defaultCwd: cwd,
    defaultProvider: selection.provider,
    defaultModel: selection.model,
    initialMembers: config.initialMembers,
    initialLeader: config.initialLeader,
    logger,
  })
  store.load()

  let api = null
  const runtime = new TeamRuntime({
    ctx,
    guideLanguage: config.guideLanguage,
    store,
    dataDir,
    logger,
    notify: () => {
      // Runtime notifications are live state only; store mutations persist themselves.
      api?.touch({ persist: false })
    },
  })
  let mrPoller = null
  api = createTeamApi({
    ctx,
    store,
    runtime,
    dataDir,
    logger,
    checkMergeRequest: (teamId, mrId) => mrPoller.checkMergeRequest(teamId, mrId),
  })

  mrPoller = new MergeRequestPoller({
    store,
    runtime,
    logger,
    intervalMs: Number(process.env.DSH_TEAM_MR_POLL_MS) || undefined,
  })
  ctx.effect(() => {
    mrPoller.start()
    return () => mrPoller.stop()
  }, 'dsh-team: MR polling')

  ctx.effect(() => {
    if (typeof ctx.webServer?.register !== 'function') {
      logger.warn('webServer.register is unavailable; the team panel cannot be served')
      return () => {}
    }
    const handler = api.createHandler()
    return ctx.webServer.register({ kind: 'prefix', path: api.API_PREFIX, auth: 'required', handler })
  }, 'dsh-team: routes')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/html-viewer', auth: 'required', handler: api.createHandler(),
  }), 'dsh-team: document viewer')

  ctx.on('session/event', (session, event) => {
    try {
      runtime.onSessionEvent(session, event)
    } catch (error) {
      logger.warn(`session event failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  })

  try {
    ctx.inject(['tools'], (scope) => {
      scope.effect(() => scope.tools.register(buildTeamTool({ ctx, store, runtime })), 'dsh-team: team tool')
    })
  } catch (error) {
    logger.warn(`team tool registration failed: ${error instanceof Error ? error.message : String(error)}`)
  }

  ctx.effect(() => async () => {
    try {
      await runtime.dispose()
    } catch {
      /* ignore teardown errors */
    }
    try {
      store.close()
    } catch {
      /* ignore teardown errors */
    }
  }, 'dsh-team: lifecycle')

  logger.warn(`team panel ready (${Object.keys(store.teams).length} team(s), data ${dataDir})`)
}
