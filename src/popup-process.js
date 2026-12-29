import { spawn as nodeSpawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync as fsExistsSync } from 'node:fs'
import { createInterface } from 'node:readline'

const MAX_ITEMS = 24

/**
 * Owns the optional Windows popup helper. The helper communicates over
 * newline-delimited JSON on stdin/stdout. Payloads contain only the items the
 * user must see plus DSH's executable path as a launch argument.
 */
export class PopupProcess extends EventEmitter {
  constructor({
    helperPath,
    targetExecutable = '',
    platform = process.platform,
    spawnImpl = nodeSpawn,
    existsSyncImpl = fsExistsSync,
    setTimeoutFn = setTimeout,
    log = () => {},
    killDelayMs = 500,
  }) {
    super()
    this.helperPath = helperPath
    this.targetExecutable = targetExecutable
    this.platform = platform
    this.spawnImpl = spawnImpl
    this.existsSyncImpl = existsSyncImpl
    this.setTimeoutFn = setTimeoutFn
    this.log = log
    this.killDelayMs = killDelayMs
    this.latest = { items: [], suppressed: false, canOpen: false }
    this.child = null
    this.lastSentSignature = null
    this.disposed = false
    this.reportedFailure = false
  }

  update(snapshot) {
    if (this.disposed) return
    const items = Array.isArray(snapshot?.items) ? snapshot.items.slice(0, MAX_ITEMS) : []
    const next = {
      items,
      suppressed: Boolean(snapshot?.suppressed),
      canOpen: Boolean(snapshot?.canOpen),
    }
    this.latest = next
    const signature = JSON.stringify(next)

    if (items.length === 0) {
      this.releaseChild()
      return
    }
    if (this.child === null) {
      if (next.suppressed) return
      this.spawnHelper()
      return
    }
    if (this.lastSentSignature === signature) return
    if (this.writeState(this.child, next)) this.lastSentSignature = signature
  }

  spawnHelper() {
    if (this.platform !== 'win32') return
    if (!this.helperPath || !this.existsSyncImpl(this.helperPath)) {
      this.reportFailure(`popup helper not found at ${this.helperPath || '(empty path)'}`)
      return
    }

    let child
    try {
      child = this.spawnImpl(this.helperPath, ['--target', this.targetExecutable || ''], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      this.reportFailure(`could not start popup helper: ${this.describe(error)}`)
      return
    }
    if (!child || !child.stdin || !child.stdout) {
      this.reportFailure('could not start popup helper: missing stdio pipes')
      try { child?.kill?.() } catch {}
      return
    }

    this.child = child
    this.lastSentSignature = null
    child.stdin.on('error', () => {})
    child.stderr?.on?.('data', () => {})
    const reader = createInterface({ input: child.stdout })
    reader.on('line', (line) => this.readLine(line))

    child.once('error', (error) => {
      if (this.child === child) {
        this.child = null
        this.lastSentSignature = null
      }
      this.reportFailure(`popup helper failed: ${this.describe(error)}`)
    })
    child.once('exit', (code, signal) => {
      try { reader.close() } catch {}
      if (this.child === child) {
        this.child = null
        this.lastSentSignature = null
      }
      if (!this.disposed && code !== 0 && code !== null) {
        this.log(`popup helper exited unexpectedly (code ${code}${signal ? `, signal ${signal}` : ''})`)
      }
    })

    const signature = JSON.stringify(this.latest)
    if (this.writeState(child, this.latest)) this.lastSentSignature = signature
  }

  writeState(child, snapshot) {
    const line = JSON.stringify({
      type: 'state',
      items: snapshot.items,
      suppressed: snapshot.suppressed,
      canOpen: snapshot.canOpen,
    }) + '\n'
    try {
      child.stdin.write(line)
      return true
    } catch (error) {
      this.log(`could not send state to popup helper: ${this.describe(error)}`)
      return false
    }
  }

  readLine(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message === null || typeof message !== 'object' || message.type !== 'action') return
    if (message.action === 'open' || message.action === 'dismiss' || message.action === 'respond') {
      this.emit('action', message.action, message)
    }
  }

  releaseChild() {
    const child = this.child
    if (child === null) return
    this.child = null
    this.lastSentSignature = null
    try {
      child.stdin.write(JSON.stringify({ type: 'state', items: [], suppressed: false, canOpen: this.latest.canOpen }) + '\n')
      child.stdin.end()
    } catch {}
    const timer = this.setTimeoutFn(() => {
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill()
      } catch {}
    }, this.killDelayMs)
    if (typeof timer?.unref === 'function') timer.unref()
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.latest = { items: [], suppressed: false, canOpen: false }
    this.removeAllListeners()
    const child = this.child
    this.child = null
    this.lastSentSignature = null
    if (child === null) return
    try { child.stdin.end() } catch {}
    const timer = this.setTimeoutFn(() => {
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill()
      } catch {}
    }, this.killDelayMs)
    if (typeof timer?.unref === 'function') timer.unref()
  }

  reportFailure(message) {
    if (this.reportedFailure) return
    this.reportedFailure = true
    this.log(message)
  }

  describe(error) {
    return error instanceof Error ? error.message : String(error)
  }
}
