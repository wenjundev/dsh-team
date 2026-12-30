/**
 * Minimal JSON-RPC client for the local `codex app-server`.
 *
 * Team Codex members need a real active-turn handle to send `turn/steer`;
 * `codex exec` only accepts one prompt on stdin and cannot be steered. This
 * module owns the app-server process and routes line-delimited JSON-RPC
 * messages, leaving Codex state projection to the team runtime.
 */
import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'

const REQUEST_TIMEOUT_MS = 30_000

export class CodexAppServer {
  constructor(options = {}) {
    this.bin = options.bin || 'codex'
    this.cwd = options.cwd
    this.env = options.env || process.env
    this.logger = options.logger ?? null
    this.child = null
    this.pending = new Map()
    this.nextId = 1
    this.buffer = ''
    this.stderr = ''
    this.stdoutDecoder = new StringDecoder('utf8')
    this.stderrDecoder = new StringDecoder('utf8')
    this.notificationHandlers = new Set()
    this.closeHandlers = new Set()
    this.closed = false
  }

  start() {
    this.child = spawn(this.bin, ['app-server', '--listen', 'stdio://'], {
      cwd: this.cwd,
      env: this.env,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child.stdout?.on('data', (chunk) => this.consume(this.stdoutDecoder.write(chunk)))
    this.child.stderr?.on('data', (chunk) => {
      this.stderr = `${this.stderr}${this.stderrDecoder.write(chunk)}`.slice(-8000)
    })
    this.child.on('error', (error) => this.finish(error))
    this.child.on('close', (code) => this.finish(code === 0 ? null : new Error(`codex app-server exited with code ${code}`)))
    this.child.stdin?.on('error', () => {})
    return this
  }

  consume(text) {
    this.buffer += text
    let newline = this.buffer.indexOf('\n')
    while (newline !== -1) {
      const line = this.buffer.slice(0, newline).trim()
      this.buffer = this.buffer.slice(newline + 1)
      newline = this.buffer.indexOf('\n')
      if (line === '') continue
      let message
      try { message = JSON.parse(line) } catch { continue }
      this.dispatch(message)
    }
  }

  dispatch(message) {
    if (message.method !== undefined) {
      if (message.id !== undefined) {
        // Respect the CLI approval policy. An unsupported approval request
        // must fail fast so the CLI cannot wait forever in a hidden state.
        this.write({ id: message.id, error: { code: -32601, message: `unsupported app-server request: ${message.method}` } })
        return
      }
      for (const handler of [...this.notificationHandlers]) {
        try { handler(message.method, message.params ?? {}) } catch (error) {
          this.logger?.warn?.(`codex app-server notification handler failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return
    }
    if (message.id === undefined) return
    const pending = this.pending.get(message.id)
    if (pending === undefined) return
    this.pending.delete(message.id)
    clearTimeout(pending.timer)
    if (message.error !== undefined) pending.reject(new Error(message.error?.message ?? 'codex app-server request failed'))
    else pending.resolve(message.result ?? {})
  }

  request(method, params, timeoutMs = REQUEST_TIMEOUT_MS) {
    if (this.closed || this.child === null) return Promise.reject(new Error('codex app-server is not running'))
    const id = this.nextId
    this.nextId += 1
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`codex app-server ${method} timed out`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.write({ id, method, params })
    })
  }

  notify(method, params) {
    this.write({ method, ...(params === undefined ? {} : { params }) })
  }

  write(message) {
    if (this.closed || this.child?.stdin === null || this.child?.stdin === undefined) return
    try { this.child.stdin.write(`${JSON.stringify(message)}\n`) } catch { /* process closed */ }
  }

  onNotification(handler) {
    this.notificationHandlers.add(handler)
    return () => this.notificationHandlers.delete(handler)
  }

  onClose(handler) {
    this.closeHandlers.add(handler)
    return () => this.closeHandlers.delete(handler)
  }

  finish(error) {
    if (this.closed) return
    this.closed = true
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error ?? new Error('codex app-server closed'))
    }
    this.pending.clear()
    for (const handler of [...this.closeHandlers]) {
      try { handler(error) } catch { /* runtime handles its own state */ }
    }
  }

  close() {
    if (this.closed) return
    this.finish(new Error('codex app-server closed'))
    try {
      if (this.child?.pid !== undefined && process.platform !== 'win32') process.kill(-this.child.pid, 'SIGTERM')
      else this.child?.kill?.('SIGTERM')
    } catch { /* already exited */ }
  }
}
