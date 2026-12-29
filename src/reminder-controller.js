import { AttentionState } from './attention-state.js'

/**
 * Combines blocking-wait events (for fallback reminders) with actionable
 * interactions reported by the page Client. The helper receives one list of
 * displayable items; a notice item is used only when no Client can describe a
 * blocking request.
 */
export class ReminderController {
  constructor({
    popup,
    hub,
    delayMs = 300,
    fallbackDelayMs = 1000,
    canOpen = () => false,
    openDsh = () => false,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
    now = Date.now,
    log = () => {},
  }) {
    this.popup = popup
    this.hub = hub
    this.delayMs = delayMs
    this.fallbackDelayMs = fallbackDelayMs
    this.canOpen = canOpen
    this.openDsh = openDsh
    this.setTimeoutFn = setTimeoutFn
    this.clearTimeoutFn = clearTimeoutFn
    this.now = now
    this.log = log
    this.pauses = new AttentionState()
    this.announced = false
    this.suppressed = false
    this.dismissedKeys = new Set()
    this.timer = undefined
    this.lastLiveKeys = []
    this.lastItems = []
    this.lastActionableSeen = 0
    this.fallbackBlockedUntil = 0
    this.disposed = false
    this.hubUnsubscribe = hub.subscribe(() => { if (!this.disposed) this.refresh() })
  }

  get count() {
    return this.pauses.count
  }

  onPause(agentId, pauseId) {
    if (this.disposed) return
    if (this.pauses.pause(agentId, pauseId).changed) this.refresh()
  }

  onResume(pauseId) {
    if (this.disposed) return
    if (this.pauses.resume(pauseId).changed) this.refresh()
  }

  onAgentDisposed(agentId) {
    if (this.disposed) return
    if (this.pauses.disposeAgent(agentId).changed) this.refresh()
  }

  onDismiss() {
    if (this.disposed) return
    if (this.lastLiveKeys.length === 0 || this.lastItems.length === 0) {
      this.refresh()
      return
    }
    this.cancelTimer()
    this.dismissedKeys = new Set(this.lastLiveKeys)
    this.suppressed = true
    if (this.announced) this.push(this.lastItems, true)
  }

  onRespond(payload) {
    if (this.disposed) return
    const key = typeof payload?.key === 'string' ? payload.key : ''
    const response = payload?.response
    if (!key || response === null || typeof response !== 'object') {
      this.refresh()
      return
    }
    const result = this.hub.respond(key, response)
    if (result.ok) return
    if (result.reason === 'invalid') this.hub.setError(key, '暂时无法提交，请重试。')
    this.refresh()
  }

  onOpen() {
    if (this.disposed || this.pauses.count === 0 && this.hub.getItems().length === 0) return
    try {
      const launched = this.openDsh()
      if (launched === false) this.log('could not launch DeepSeek Harness; returning to the app manually is still available')
    } catch (error) {
      this.log(`could not launch DeepSeek Harness: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  snapshot() {
    return {
      count: this.pauses.count,
      announced: this.announced,
      suppressed: this.suppressed,
      items: this.lastItems.length,
    }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.cancelTimer()
    this.hubUnsubscribe()
    this.popup.dispose()
  }

  compute(now) {
    const hubItems = this.hub.getItems()
    if (hubItems.length > 0) {
      this.lastActionableSeen = now
      this.fallbackBlockedUntil = 0
      return { items: hubItems, liveKeys: hubItems.map((item) => item.key), blockedUntil: 0 }
    }

    const pauseIds = [...this.pauses.active.keys()]
    if (pauseIds.length === 0) {
      this.lastActionableSeen = 0
      this.fallbackBlockedUntil = 0
      return { items: [], liveKeys: [], blockedUntil: 0 }
    }

    if (this.lastActionableSeen > 0) {
      this.lastActionableSeen = 0
      this.fallbackBlockedUntil = now + this.fallbackDelayMs
    }
    if (this.fallbackBlockedUntil > now) {
      return { items: [], liveKeys: [], blockedUntil: this.fallbackBlockedUntil }
    }
    this.fallbackBlockedUntil = 0

    const count = pauseIds.length
    const notice = {
      key: '__notice__',
      version: String(count),
      kind: 'notice',
      eyebrow: '等待处理',
      title: count > 1 ? `有 ${count} 项操作等待你处理` : '任务已暂停',
      message: count > 1 ? '需要你授权或处理这些操作，任务才能继续。' : '需要你授权或处理一项操作，任务才能继续。',
      mode: 'actions',
      actions: [{ id: '__open__', label: '前往处理', style: 'primary' }],
    }
    return {
      items: [notice],
      liveKeys: pauseIds.map((id) => `pause:${id}`),
      blockedUntil: 0,
    }
  }

  refresh() {
    if (this.disposed) return
    const now = this.now()
    const result = this.compute(now)

    if (result.blockedUntil > 0) {
      this.cancelTimer()
      if (this.announced) {
        this.push([], false)
        this.announced = false
      }
      this.lastLiveKeys = []
      this.lastItems = []
      this.timer = this.setTimeoutFn(() => {
        this.timer = undefined
        if (!this.disposed) this.refresh()
      }, Math.max(1, result.blockedUntil - now))
      return
    }

    if (result.liveKeys.length === 0) {
      this.cancelTimer()
      const wasSuppressed = this.suppressed
      this.dismissedKeys.clear()
      this.suppressed = false
      this.lastLiveKeys = []
      this.lastItems = []
      if (this.announced || wasSuppressed) this.push([], false)
      this.announced = false
      return
    }

    const hasNew = result.liveKeys.some((key) => !this.dismissedKeys.has(key))
    if (hasNew) {
      const wasSuppressed = this.suppressed
      this.dismissedKeys.clear()
      this.suppressed = false
      this.lastLiveKeys = result.liveKeys
      this.lastItems = result.items
      if (wasSuppressed) {
        this.announced = false
        this.scheduleAnnounce()
        return
      }
    } else {
      this.suppressed = true
      this.lastLiveKeys = result.liveKeys
      this.lastItems = result.items
      this.cancelTimer()
      if (this.announced) this.push(result.items, true)
      return
    }

    if (!this.announced) {
      if (this.timer === undefined) this.scheduleAnnounce()
      return
    }
    this.push(result.items, false)
  }

  scheduleAnnounce() {
    this.cancelTimer()
    this.timer = this.setTimeoutFn(() => {
      this.timer = undefined
      if (this.disposed) return
      this.announced = true
      this.refresh()
    }, this.delayMs)
  }

  cancelTimer() {
    if (this.timer === undefined) return
    this.clearTimeoutFn(this.timer)
    this.timer = undefined
  }

  push(items, suppressed) {
    this.popup.update({ items, suppressed, canOpen: this.canOpen() })
  }
}
