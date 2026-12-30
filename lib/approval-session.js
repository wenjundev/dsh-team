import { randomUUID } from 'node:crypto'
import { POLICY, readReviewDecision, sensitive } from './approval-review.js'

export const REVIEW_PRESET = 'team-approval-review'

const ALLOWED_CONTEXT_SECTIONS = new Set([
  'working-directory:current',
  'dsh-team:identity',
  'dsh-team:instructions',
])

export function isReviewSession(id) {
  return typeof id === 'string' && /^session-team-review-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(id)
}

function matchesInput(state, message) {
  return message?.role === 'user' && message.source?.kind === 'user' && message.source.rpcId === state.requestId
    && typeof message.id === 'string' && message.id !== '' && (!state.inputId || message.id === state.inputId)
    && message.content?.length === 1 && message.content[0].type === 'text' && message.content[0].text === state.input
}

function isAllowedRuntimeContext(message) {
  const source = message?.source
  if (message?.role !== 'user' || source?.kind !== 'runtime-context') return false
  const sections = Array.isArray(source.sections) ? source.sections : []
  if (sections.length === 0 || sections.some((section) => !ALLOWED_CONTEXT_SECTIONS.has(section?.name))) return false
  return Array.isArray(message.content) && message.content.length > 0
    && message.content.every((block) => block?.type === 'text' && typeof block.text === 'string' && !sensitive.test(block.text))
}

function matchesRequest(state, messages) {
  if (!Array.isArray(messages) || messages.length < 2) return false
  const system = messages[0]
  if (system?.role !== 'system' || system.content?.length !== 1 || system.content[0]?.type !== 'text'
    || typeof system.content[0].text !== 'string' || !system.content[0].text.includes(POLICY)) return false
  let lastUserIndex = -1
  for (let index = messages.length - 1; index >= 1; index -= 1) {
    const candidate = messages[index]
    if (candidate?.role === 'user' && !isAllowedRuntimeContext(candidate)) {
      lastUserIndex = index
      break
    }
  }
  if (lastUserIndex < 1 || !matchesInput(state, messages[lastUserIndex])) return false
  for (let index = lastUserIndex + 1; index < messages.length; index += 1) {
    if (!isAllowedRuntimeContext(messages[index])) return false
  }
  return true
}

function safeTools(agent) {
  return agent?.ctx?.tools?.getAll?.(agent)?.length === 0
}

// Reviews run sequentially inside sec's persistent tool-free member native
// Session. Each pending approval binds to its own requestId, turn, inputId
// and replyId so prior history or manual messages can never grant permission.
export class NativeReviews {
  constructor(ctx) {
    this.ctx = ctx
    this.active = new Map()
    this.queues = new Map()
    this.instructions = new Map()
    this.idleWaiters = new Map()
    // Keep the tool-free preset registered for both sec's member native
    // Sessions and any historical 3.55.0 session-team-review-* Sessions.
    ctx.inject?.(['agentPresets'], (scope) => {
      const presets = scope.agentPresets
      const ready = Promise.resolve()
        .then(() => presets.register({ id: REVIEW_PRESET, name: 'Team approval review', plugins: [] }))
        .catch(() => null)
      this.preset = { presets, ready }
      scope.effect(() => async () => {
        if (this.preset?.ready === ready) this.preset = null
        const unregister = await ready
        await unregister?.()
      }, 'dsh-team: approval preset')
    })
    this.unlisten = [
      ctx.on('agent/pre-step', (event, next) => {
        const id = event.agent?.id
        if (!this.active.has(id) && !isReviewSession(id)) return next()
        return this.beforeStep(event, next)
      }, { prepend: true }),
      ctx.on('llm/stream', (options, next) => {
        const id = options.sessionId
        if (!this.active.has(id) && !isReviewSession(id)) return next()
        return this.guardStream(options, next)
      }, { prepend: true }),
    ]
  }

  async ensurePreset() {
    const preset = this.preset
    if (!preset) return null
    const ready = await preset.ready
    if (!ready || preset !== this.preset) return null
    return { presets: preset.presets, id: REVIEW_PRESET }
  }

  isActive(id) {
    return typeof id === 'string' && this.active.has(id)
  }

  instructionsFor(id) {
    return typeof id === 'string' ? (this.instructions.get(id) ?? null) : null
  }

  notifyIdle(id) {
    const waiters = this.idleWaiters.get(id)
    if (!waiters) return
    this.idleWaiters.delete(id)
    for (const wake of waiters) wake()
  }

  waitForIdle(agent, signal, timeoutMs = 10_000) {
    if (!agent || agent.status !== 'running') return Promise.resolve(true)
    return new Promise((resolve) => {
      const id = agent.id
      let done = false
      const finish = (ok) => {
        if (done) return
        done = true
        clearTimeout(timer)
        clearInterval(poll)
        signal?.removeEventListener?.('abort', onAbort)
        const set = this.idleWaiters.get(id)
        if (set) {
          set.delete(check)
          if (set.size === 0) this.idleWaiters.delete(id)
        }
        resolve(ok)
      }
      const check = () => {
        if (agent.status !== 'running') finish(true)
      }
      const onAbort = () => finish(false)
      let set = this.idleWaiters.get(id)
      if (!set) {
        set = new Set()
        this.idleWaiters.set(id, set)
      }
      set.add(check)
      signal?.addEventListener?.('abort', onAbort, { once: true })
      const poll = setInterval(check, 100)
      poll.unref?.()
      const timer = setTimeout(() => finish(agent.status !== 'running'), timeoutMs)
      timer.unref?.()
      check()
    })
  }

  async beforeStep({ agent, turn, step, messages, signal }, next) {
    const state = this.active.get(agent.id)
    if (!state || !state.submitted || state.stopped || agent !== state.agent || step !== 1
      || (state.turn !== undefined && turn !== state.turn)
      || state.step || messages.length !== 1 || !matchesInput(state, messages[0]) || !safeTools(state.agent)) {
      state?.finish('context_changed')
      return { kind: 'reject' }
    }
    state.step = signal
    signal.addEventListener('abort', state.interrupt, { once: true })
    const result = await next()
    if (result?.kind !== 'enter' || !matchesInput(state, result.messages?.[0])
      || !result.messages.slice(1).every(isAllowedRuntimeContext) || state.stopped) {
      state.finish('context_changed')
      return { kind: 'reject' }
    }
    return result
  }

  // Check the final tool schema as well as the scoped registry. Do not let a
  // provider's reasoning, replay data, free-form reasons or tool requests reach
  // a Session log or the UI. Only the provider's validated verdict is retained.
  async *guardStream(options, next) {
    const state = this.active.get(options.sessionId)
    if (!state || state.stopped || state.dispatched || !state.step || state.step.aborted
      || options.signal !== state.step || options.tools?.length || !safeTools(state.agent)
      || options.provider !== state.route.provider || options.model !== state.route.model
      || !state.inputSeen || !matchesRequest(state, options.messages)) {
      state?.finish('context_changed')
      throw new Error('Invalid approval turn')
    }
    state.dispatched = true
    // A cancellation may be audited before turn/end. Only advertise a Session
    // once its bound input has passed the native persistence checkpoint.
    if (await state.sessions.flush(state.agent.session) !== true || state.stopped || options.signal.aborted) {
      state.finish('reviewer_error')
      throw new Error('Approval input unavailable')
    }
    state.pending.reviewSessionId = state.id
    state.pending.reviewInputId = state.inputId
    state.pending.reviewStarted = true
    let reply
    try {
      // An adapter may ignore cancellation. Stop consuming the call even if
      // its next frame would arrive after the request has been handed off.
      reply = await Promise.race([readReviewDecision(next(), options.signal), state.done])
    } catch {
      reply = 'reviewer_error'
    }
    if (state.stopped || typeof reply === 'string') {
      state.failure = typeof reply === 'string' ? reply : (state.failure ?? 'context_changed')
      throw new Error('Approval response unavailable')
    }
    state.reply = reply
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: reply.text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: reply.text } }
    if (reply.usage) yield reply.usage
    yield reply.finish
  }

  observe(session, event) {
    const type = event?.type
    if (type === 'turn/end' || type === 'turn/error' || type === 'session.error') {
      queueMicrotask(() => this.notifyIdle(session.id))
    }
    const state = this.active.get(session.id)
    if (!state || state.stopped) return
    if (state.agent && state.agent.session !== session) return state.finish('context_changed')
    const data = event?.data ?? {}
    switch (type) {
      case 'agent/inbox/spliced':
        if (data.inserted?.length) {
          if (!state.submitted || state.inputId || data.inserted.length !== 1 || !matchesInput(state, data.inserted[0])) {
            return state.finish('context_changed')
          }
          state.inputId = data.inserted[0].id
        }
        break
      case 'turn/start':
        if (state.turn !== undefined || !Number.isInteger(data.turn) || data.turn < 1 || !state.submitted) {
          return state.finish('context_changed')
        }
        state.turn = data.turn
        break
      case 'user/message':
        if (isAllowedRuntimeContext(data.message ?? data)) break
        if (!state.turn || !state.inputId || state.inputSeen || !matchesInput(state, data.message ?? data)) {
          return state.finish('context_changed')
        }
        state.inputSeen = true
        break
      case 'assistant/message': {
        const content = data.message?.content
        if (!state.reply || state.replyId || data.turn !== state.turn || data.step !== 1 || !data.message?.id
          || data.message.source?.provider !== state.route.provider || data.message.source?.model !== state.route.model
          || content?.length !== 1 || content[0].type !== 'text' || content[0].text !== state.reply.text) {
          return state.finish('invalid_response')
        }
        state.replyId = data.message.id
        break
      }
      case 'request/header':
        if (data.header?.tools?.length) return state.finish('context_changed')
        break
      case 'tool/call':
      case 'assistant/attempt':
      case 'session.error':
      case 'turn/error':
        return state.finish(state.failure ?? 'reviewer_error')
      case 'turn/end':
        if (data.turn !== state.turn) return state.finish(state.failure ?? 'context_changed', true)
        if (!state.replyId || !state.inputId || data.reason?.kind !== 'completed') {
          return state.finish(state.failure ?? 'incomplete_response', true)
        }
        return state.finish(state.reply.decision, true)
    }
  }

  interrupt(id) {
    this.active.get(id)?.finish('context_changed')
  }

  /**
   * Check whether a sec member native Session uses the tool-free approval
   * preset. Returns true when verified, false when confirmed legacy/tooled,
   * and null when the Session header cannot currently be read.
   */
  async isReviewerPresetSession(id, signal) {
    if (typeof id !== 'string' || id === '') return false
    const liveAgent = this.ctx.get('agents')?.get?.(id) ?? null
    if (liveAgent !== null) {
      if (!safeTools(liveAgent)) return false
      if (liveAgent.session?.header?.id === id) {
        return liveAgent.session.header.agentPreset === REVIEW_PRESET
      }
    }
    const liveSession = this.ctx.get('sessions')?.get?.(id) ?? null
    if (liveSession?.header?.id === id) {
      return liveSession.header.agentPreset === REVIEW_PRESET
    }
    try {
      const query = this.ctx.get('sessionQuery')
      if (typeof query?.filterSessions !== 'function') return null
      const rows = await query.filterSessions([{ kind: 'id', values: [id] }], signal)
      if (rows.length !== 1 || rows[0].header?.id !== id) return null
      return rows[0].header.agentPreset === REVIEW_PRESET
    } catch {
      return null
    }
  }

  // Progress polling uses only the bounded audit. An explicit open verifies
  // the native Session header without loading the transcript or resuming the Agent.
  async hasRecord(id, signal, { allowMemberSession = false } = {}) {
    if (typeof id !== 'string' || id === '') return false
    const legacy = isReviewSession(id)
    if (!legacy && !allowMemberSession) return false
    if (!legacy) {
      if (this.ctx.get('agents')?.get?.(id) || this.ctx.get('sessions')?.get?.(id)) return true
    }
    try {
      const query = this.ctx.get('sessionQuery')
      const rows = await query.filterSessions([{ kind: 'id', values: [id] }], signal)
      if (rows.length !== 1 || rows[0].header?.id !== id) return false
      return legacy ? rows[0].header.agentPreset === REVIEW_PRESET : true
    } catch {
      return false
    }
  }

  async runInSession(agent, pending, route, instructions, evidence) {
    const input = JSON.stringify(evidence)
    if (!evidence.reason || sensitive.test(instructions) || sensitive.test(evidence.workspace) || sensitive.test(input)) {
      return 'unsafe_context'
    }
    const id = agent?.id
    if (typeof id !== 'string' || id === '' || !agent?.session || this.disposed) return 'reviewer_unavailable'
    const previous = this.queues.get(id) ?? Promise.resolve()
    const slot = previous.catch(() => {}).then(() => this.#runNow(agent, pending, route, instructions, input))
    const tracked = slot.catch(() => {})
    this.queues.set(id, tracked)
    try {
      return await slot
    } finally {
      if (this.queues.get(id) === tracked) this.queues.delete(id)
    }
  }

  async #runNow(agent, pending, route, instructions, input) {
    const controller = this.ctx.get('sessionController')
    const sessions = this.ctx.get('sessions')
    const signal = pending.review.signal
    if (!controller?.prompt || !sessions?.flush || this.disposed) return 'reviewer_unavailable'
    if (signal.aborted) return 'context_changed'
    if (!safeTools(agent)) return 'reviewer_unavailable'
    const id = agent.id
    if (agent.status === 'running') {
      const ready = await this.waitForIdle(agent, signal, 15_000)
      if (!ready || signal.aborted || this.disposed) return signal.aborted ? 'context_changed' : 'reviewer_unavailable'
    }
    const done = Promise.withResolvers()
    const interrupted = Promise.withResolvers()
    const released = Promise.withResolvers()
    const state = {
      id, agent, pending, route, sessions, input, requestId: `review-${randomUUID()}`,
      ended: false,
      done: done.promise, released: released.promise,
      interrupt: () => state.finish('context_changed'),
      finish(code, ended = false) {
        if (state.stopped) return
        state.stopped = true
        state.ended = ended
        // Session events are read-only during dispatch. Cancel just after the
        // event so an in-flight provider also observes the interruption.
        if (!ended) {
          interrupted.resolve(code)
          queueMicrotask(() => {
            try { state.agent?.cancel({ kind: 'hook', reason: 'Review interrupted' }) } catch { /* already idle */ }
          })
        }
        done.resolve(code)
      },
    }
    this.active.set(id, state)
    this.instructions.set(id, instructions)
    signal.addEventListener('abort', state.interrupt, { once: true })
    try {
      signal.throwIfAborted()
      if (!safeTools(agent) || this.disposed) return 'reviewer_unavailable'
      state.submitted = true
      const submitted = controller.prompt({
        requestId: state.requestId, sessionId: id, mode: 'queue',
        content: [{ type: 'text', text: state.input }],
      }, signal)
      const accepted = await Promise.race([submitted, interrupted.promise])
      if (typeof accepted === 'string') return accepted
      if (accepted?.accepted !== true) return 'reviewer_unavailable'
      const result = await done.promise
      if (await sessions.flush(agent.session) !== true) return 'reviewer_error'
      pending.reviewReplyId = state.replyId
      return result
    } catch {
      return state.failure ?? 'reviewer_error'
    } finally {
      state.stopped = true
      signal.removeEventListener('abort', state.interrupt)
      state.step?.removeEventListener('abort', state.interrupt)
      this.active.delete(id)
      this.instructions.delete(id)
      if (!state.ended && agent.status === 'running') {
        await this.waitForIdle(agent, null, 3000)
      }
      released.resolve()
    }
  }

  async dispose() {
    this.disposed = true
    const reviews = [...this.active.values()]
    for (const state of reviews) state.finish('context_changed')
    await Promise.all(reviews.map((state) => state.released))
    for (const off of this.unlisten) if (typeof off === 'function') off()
  }
}
