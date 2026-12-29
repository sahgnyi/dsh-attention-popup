/**
 * Tracks blocking agent waits and whether the user dismissed the current burst.
 * It deliberately stores no request text, tool names, or session content.
 */
export class AttentionState {
  constructor() {
    this.active = new Map()
    this.suppressed = false
  }

  get count() {
    return this.active.size
  }

  pause(agentId, pauseId) {
    if (typeof pauseId !== 'string' || pauseId.length === 0) return { changed: false, count: this.count }
    if (this.active.has(pauseId)) return { changed: false, count: this.count }

    const hadActive = this.count > 0
    const wasSuppressed = this.suppressed
    this.active.set(pauseId, typeof agentId === 'string' ? agentId : '')
    this.suppressed = false
    return { changed: true, count: this.count, hadActive, wasSuppressed }
  }

  resume(pauseId) {
    if (!this.active.delete(pauseId)) return { changed: false, count: this.count }
    if (this.active.size === 0) this.suppressed = false
    return { changed: true, count: this.count }
  }

  disposeAgent(agentId) {
    let removed = 0
    for (const [pauseId, owner] of this.active) {
      if (owner === agentId) {
        this.active.delete(pauseId)
        removed += 1
      }
    }
    if (removed > 0 && this.active.size === 0) this.suppressed = false
    return { changed: removed > 0, count: this.count, removed }
  }

  dismiss() {
    if (this.count === 0) return { changed: false, count: 0 }
    const changed = !this.suppressed
    this.suppressed = true
    return { changed, count: this.count }
  }
}
