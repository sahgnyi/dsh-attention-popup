import { randomUUID } from 'node:crypto'

const MAX_CLIENT_ITEMS = 24
const MAX_ACTIONS = 6
const MAX_QUESTIONS = 12
const MAX_OPTIONS = 12
const MAX_RESULTS = 64

function singleLine(value, max) {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, max)
}

function multiLine(value, max) {
  if (typeof value !== 'string') return ''
  return value.replace(/\r\n?/g, '\n').trim().slice(0, max)
}

function uniqueId(raw, fallback, limit, used) {
  let id = singleLine(raw, limit) || fallback
  if (used.has(id)) {
    let suffix = 2
    while (used.has(`${id}:${suffix}`)) suffix += 1
    id = `${id}:${suffix}`
  }
  used.add(id)
  return id
}

function sanitizeActions(rawActions) {
  if (!Array.isArray(rawActions)) return []
  const used = new Set()
  const actions = []
  for (let index = 0; index < rawActions.length && actions.length < MAX_ACTIONS; index += 1) {
    const raw = rawActions[index]
    if (raw === null || typeof raw !== 'object') continue
    const label = singleLine(raw.label, 100)
    if (!label) continue
    actions.push({
      id: uniqueId(raw.id, `a${index}`, 80, used),
      label,
      style: raw.style === 'primary' ? 'primary' : 'secondary',
    })
  }
  return actions
}

function sanitizeOptions(rawOptions) {
  if (!Array.isArray(rawOptions)) return []
  const used = new Set()
  const options = []
  for (let index = 0; index < rawOptions.length && options.length < MAX_OPTIONS; index += 1) {
    const raw = rawOptions[index]
    if (raw === null || typeof raw !== 'object') continue
    const label = singleLine(raw.label, 160)
    if (!label) continue
    const option = {
      id: uniqueId(raw.id, `o${index}`, 40, used),
      label,
    }
    const description = singleLine(raw.description, 240)
    if (description) option.description = description
    options.push(option)
  }
  return options
}

function sanitizeQuestions(rawQuestions) {
  if (!Array.isArray(rawQuestions)) return []
  const used = new Set()
  const questions = []
  for (let index = 0; index < rawQuestions.length && questions.length < MAX_QUESTIONS; index += 1) {
    const raw = rawQuestions[index]
    if (raw === null || typeof raw !== 'object') continue
    const prompt = multiLine(raw.prompt, 500)
    if (!prompt) continue
    const question = {
      id: uniqueId(raw.id, `q${index}`, 80, used),
      prompt,
      multi: Boolean(raw.multi),
      options: sanitizeOptions(raw.options),
    }
    const header = singleLine(raw.header, 80)
    if (header) question.header = header
    const detail = multiLine(raw.detail, 800)
    if (detail) question.detail = detail
    questions.push(question)
  }
  return questions
}

/**
 * Validate and bound one item sent by a Client. `error` is deliberately not
 * accepted from Clients; it is Host-owned submission feedback.
 */
export function sanitizeClientItem(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const key = singleLine(raw.key, 200)
  if (!key) return null
  const kind = raw.kind === 'approval' || raw.kind === 'question' || raw.kind === 'plan' || raw.kind === 'notice' ? raw.kind : null
  if (kind === null) return null
  const title = multiLine(raw.title, 220)
  if (!title) return null
  const version = singleLine(typeof raw.version === 'number' ? String(raw.version) : raw.version, 64) || '1'
  const mode = raw.mode === 'form' ? 'form' : 'actions'
  const eyebrow = singleLine(raw.eyebrow, 40) || '需要你处理'
  const message = multiLine(raw.message, 800)
  const badge = singleLine(raw.badge, 40)

  const base = { key, version, kind, eyebrow, title, mode }
  if (message) base.message = message
  if (badge) base.badge = badge

  if (mode === 'actions') {
    const actions = sanitizeActions(raw.actions)
    if (actions.length === 0) return null
    return { ...base, actions }
  }

  const questions = sanitizeQuestions(raw.questions)
  if (questions.length === 0) return null
  return {
    ...base,
    questions,
    submitLabel: singleLine(raw.submitLabel, 20) || '提交',
  }
}

export function sanitizeResponse(raw) {
  if (raw === null || typeof raw !== 'object') return null
  if (typeof raw.actionId === 'string') {
    const actionId = singleLine(raw.actionId, 80)
    return actionId ? { actionId } : null
  }
  if (!Array.isArray(raw.answers) || raw.answers.length === 0 || raw.answers.length > MAX_QUESTIONS) return null
  const answers = []
  for (const rawAnswer of raw.answers) {
    if (rawAnswer === null || typeof rawAnswer !== 'object') return null
    const id = singleLine(rawAnswer.id, 80)
    if (!id) return null
    const selected = []
    if (rawAnswer.selected !== undefined && !Array.isArray(rawAnswer.selected)) return null
    for (const value of rawAnswer.selected ?? []) {
      const label = singleLine(value, 200)
      if (label) selected.push(label)
      if (selected.length > MAX_OPTIONS) return null
    }
    const custom = rawAnswer.custom === undefined ? '' : multiLine(rawAnswer.custom, 2000)
    if (rawAnswer.custom !== undefined && typeof rawAnswer.custom !== 'string') return null
    if (selected.length === 0 && !custom) return null
    const answer = { id, selected }
    if (custom) answer.custom = custom
    answers.push(answer)
  }
  return { answers }
}

function sanitizeError(value) {
  return singleLine(value, 200) || '提交失败，请重试。'
}

/**
 * Aggregates displayable pending interactions reported by owner Clients and
 * routes the user's answer to the Client that owns the card. It never touches
 * DSH approval/question services itself; answers still travel through the
 * existing page interaction objects, preserving one-shot and timeout rules.
 */
export class InteractionHub {
  constructor({
    ttlMs = 12000,
    actionTimeoutMs = 8000,
    now = Date.now,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
    createId = () => randomUUID(),
  } = {}) {
    this.ttlMs = ttlMs
    this.actionTimeoutMs = actionTimeoutMs
    this.now = now
    this.setTimeoutFn = setTimeoutFn
    this.clearTimeoutFn = clearTimeoutFn
    this.createId = createId
    this.clients = new Map()
    this.actions = new Map()
    this.pendingByKey = new Map()
    this.listeners = new Set()
  }

  subscribe(listener) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  emitChange() {
    for (const listener of [...this.listeners]) {
      try { listener() } catch {}
    }
  }

  sync(payload, now = this.now()) {
    if (payload === null || typeof payload !== 'object') throw new TypeError('invalid sync payload')
    const clientId = singleLine(payload.clientId, 128)
    if (!clientId) throw new TypeError('invalid clientId')

    const incoming = new Map()
    const rawItems = Array.isArray(payload.items) ? payload.items.slice(0, MAX_CLIENT_ITEMS) : []
    for (const raw of rawItems) {
      const item = sanitizeClientItem(raw)
      if (item !== null) incoming.set(item.key, item)
    }

    let client = this.clients.get(clientId)
    if (client === undefined) {
      client = { id: clientId, items: new Map(), lastSeen: now, queue: [] }
      this.clients.set(clientId, client)
    }
    client.lastSeen = now

    const results = Array.isArray(payload.results) ? payload.results.slice(0, MAX_RESULTS) : []
    for (const result of results) {
      if (result === null || typeof result !== 'object') continue
      const actionId = singleLine(result.actionId, 80)
      const record = this.actions.get(actionId)
      if (record === undefined || record.clientId !== clientId) continue
      this.cancelAction(actionId)
      if (result.ok !== true) {
        const item = client.items.get(record.key)
        if (item !== undefined && item.version === record.version) {
          item.error = sanitizeError(result.error)
        }
      }
    }

    const fresh = new Map()
    for (const [key, item] of incoming) {
      const copy = { ...item }
      const previous = client.items.get(key)
      if (previous !== undefined && previous.version === item.version && typeof previous.error === 'string') {
        copy.error = previous.error
      }
      fresh.set(key, copy)
    }
    client.items = fresh

    // A removed or altered item can no longer accept its queued action.
    for (const [actionId, record] of [...this.actions]) {
      if (record.clientId !== clientId) continue
      const item = fresh.get(record.key)
      if (item === undefined || item.version !== record.version) this.cancelAction(actionId)
    }

    const actions = client.queue.splice(0)
    this.emitChange()
    return { actions }
  }

  respond(key, rawResponse) {
    const response = sanitizeResponse(rawResponse)
    if (response === null) return { ok: false, reason: 'invalid' }
    const target = this.findCanonical(key)
    if (target === undefined) return { ok: false, reason: 'missing' }
    if (this.pendingByKey.has(key)) return { ok: false, reason: 'pending' }

    const { client, item } = target
    let changed = false
    if (typeof item.error === 'string') {
      delete item.error
      changed = true
    }

    const actionId = this.createId()
    const action = {
      actionId,
      key,
      version: item.version,
      response,
    }
    client.queue.push(action)
    const record = { actionId, clientId: client.id, key, version: item.version, timer: undefined }
    record.timer = this.setTimeoutFn(() => this.timeoutAction(actionId), this.actionTimeoutMs)
    this.actions.set(actionId, record)
    this.pendingByKey.set(key, actionId)
    if (changed) this.emitChange()
    return { ok: true, actionId }
  }

  setError(key, message) {
    const target = this.findCanonical(key)
    if (target === undefined) return false
    target.item.error = sanitizeError(message)
    this.emitChange()
    return true
  }

  cancelAction(actionId) {
    const record = this.actions.get(actionId)
    if (record === undefined) return undefined
    this.actions.delete(actionId)
    if (record.timer !== undefined) this.clearTimeoutFn(record.timer)
    if (this.pendingByKey.get(record.key) === actionId) this.pendingByKey.delete(record.key)
    const client = this.clients.get(record.clientId)
    if (client !== undefined) {
      const index = client.queue.findIndex((action) => action.actionId === actionId)
      if (index >= 0) client.queue.splice(index, 1)
    }
    return record
  }

  timeoutAction(actionId) {
    const record = this.actions.get(actionId)
    if (record === undefined) return
    this.cancelAction(actionId)
    const client = this.clients.get(record.clientId)
    const item = client?.items.get(record.key)
    if (item !== undefined && item.version === record.version && !this.pendingByKey.has(record.key)) {
      item.error = '提交超时，请重试，或回到 DSH 中处理。'
    }
    this.emitChange()
  }

  expire(now = this.now()) {
    let changed = false
    for (const [clientId, client] of [...this.clients]) {
      if (now - client.lastSeen <= this.ttlMs) continue
      for (const record of [...this.actions.values()]) {
        if (record.clientId === clientId) this.cancelAction(record.actionId)
      }
      client.queue.length = 0
      this.clients.delete(clientId)
      changed = true
    }
    if (changed) this.emitChange()
    return changed
  }

  findCanonical(key) {
    if (typeof key !== 'string' || key.length === 0) return undefined
    for (const client of this.clients.values()) {
      const item = client.items.get(key)
      if (item !== undefined) return { client, item }
    }
    return undefined
  }

  getItems() {
    const seen = new Set()
    const items = []
    for (const client of this.clients.values()) {
      for (const item of client.items.values()) {
        if (seen.has(item.key)) continue
        seen.add(item.key)
        const copy = { ...item }
        if (typeof item.error === 'string' && item.error.length > 0) copy.error = item.error
        items.push(copy)
      }
    }
    return items
  }

  dispose() {
    for (const actionId of [...this.actions.keys()]) this.cancelAction(actionId)
    this.clients.clear()
    this.pendingByKey.clear()
    this.listeners.clear()
  }
}
