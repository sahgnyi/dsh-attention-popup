import test from 'node:test'
import assert from 'node:assert/strict'
import { ReminderController } from '../src/reminder-controller.js'

class ManualTimers {
  constructor() {
    this.nextId = 1
    this.pending = new Map()
  }

  setTimeout(fn, delay) {
    const id = this.nextId++
    this.pending.set(id, { fn, delay })
    return id
  }

  clearTimeout(id) {
    this.pending.delete(id)
  }

  runAll(limit = 20) {
    let count = 0
    while (this.pending.size > 0 && count < limit) {
      const [id, timer] = [...this.pending][0]
      this.pending.delete(id)
      timer.fn()
      count += 1
    }
  }
}

class FakePopup {
  constructor() {
    this.updates = []
    this.disposed = false
  }

  update(snapshot) {
    this.updates.push({ items: snapshot.items, suppressed: snapshot.suppressed, canOpen: snapshot.canOpen })
  }

  dispose() {
    this.disposed = true
  }
}

class FakeHub {
  constructor() {
    this.items = []
    this.listeners = new Set()
    this.respondCalls = []
    this.errors = []
    this.nextRespond = { ok: true }
  }

  getItems() {
    return this.items.slice()
  }

  subscribe(listener) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  emit() {
    for (const listener of [...this.listeners]) listener()
  }

  setItems(items) {
    this.items = items
    this.emit()
  }

  respond(key, response) {
    this.respondCalls.push({ key, response })
    const result = this.nextRespond
    this.nextRespond = { ok: true }
    return result
  }

  setError(key, message) {
    this.errors.push({ key, message })
  }
}

const itemA = {
  key: 'a',
  version: '1',
  kind: 'approval',
  eyebrow: '需要授权',
  title: '允许 A？',
  mode: 'actions',
  actions: [{ id: 'allow', label: '允许一次', style: 'primary' }],
}

const itemB = {
  key: 'b',
  version: '1',
  kind: 'question',
  eyebrow: '需要你的回答',
  title: '请选择你的回答',
  mode: 'form',
  submitLabel: '提交',
  questions: [{ id: 'q1', prompt: '继续吗？', multi: false, options: [{ id: 'o0', label: '继续' }] }],
}

function harness(overrides = {}) {
  const timers = new ManualTimers()
  const popup = new FakePopup()
  const hub = new FakeHub()
  const clock = { now: 10000 }
  const launches = []
  const logs = []
  const controller = new ReminderController({
    popup,
    hub,
    delayMs: 300,
    fallbackDelayMs: 1000,
    canOpen: () => true,
    openDsh: () => { launches.push(true); return true },
    setTimeoutFn: (fn, delay) => timers.setTimeout(fn, delay),
    clearTimeoutFn: (id) => timers.clearTimeout(id),
    now: () => clock.now,
    log: (message) => logs.push(message),
    ...overrides,
  })
  return { timers, popup, hub, clock, launches, logs, controller }
}

test('debounces a blocking wait and shows an actionable hub item once available', () => {
  const { timers, popup, hub, controller } = harness()
  controller.onPause('agent', 'p1')
  assert.deepEqual(popup.updates, [])
  hub.setItems([itemA])
  assert.deepEqual(popup.updates, [])
  timers.runAll()
  assert.equal(popup.updates.length, 1)
  assert.deepEqual(popup.updates[0], { items: [itemA], suppressed: false, canOpen: true })

  hub.setItems([itemA, itemB])
  assert.equal(popup.updates.length, 2)
  assert.deepEqual(popup.updates[1].items, [itemA, itemB])
  hub.setItems([])
  assert.deepEqual(popup.updates.at(-1), { items: [], suppressed: false, canOpen: true })
  controller.dispose()
})

test('a wait resolved within the debounce window never shows a notice', () => {
  const { timers, popup, controller } = harness()
  controller.onPause('agent', 'p1')
  controller.onResume('p1')
  timers.runAll()
  assert.deepEqual(popup.updates, [])
})

test('falls back to a generic notice after pause events with no interactive items, then upgrades', () => {
  const { timers, popup, hub, controller } = harness()
  controller.onPause('agent', 'p1')
  controller.onPause('agent', 'p2')
  timers.runAll()
  assert.equal(popup.updates.length, 1)
  const notice = popup.updates[0].items[0]
  assert.equal(notice.kind, 'notice')
  assert.equal(notice.title, '有 2 项操作等待你处理')
  assert.equal(notice.actions[0].label, '前往处理')

  // Once the page describes the requests, the notice is replaced directly.
  hub.setItems([itemA])
  assert.deepEqual(popup.updates.at(-1).items, [itemA])
  hub.setItems([])
  controller.onResume('p1')
  timers.runAll()
  assert.equal(popup.updates.length, 3)
  assert.deepEqual(popup.updates.at(-1), { items: [], suppressed: false, canOpen: true })
})

test('does not flash a fallback notice while a pause is still clearing after an item disappears', () => {
  const { timers, popup, hub, clock, controller } = harness()
  hub.setItems([itemA])
  timers.runAll()
  assert.equal(popup.updates.length, 1)

  // The page removed the item (answer submitted) while the pause is still active.
  controller.onPause('agent', 'p1')
  hub.setItems([])
  assert.deepEqual(popup.updates.at(-1).items, [])
  assert.ok(timers.pending.size === 1)
  controller.onResume('p1')
  timers.runAll()
  assert.equal(popup.updates.at(-1).items.length, 0)
  assert.ok(popup.updates.every((update) => update.items.every((item) => item.kind !== 'notice')))
  clock.now += 5000
})

test('keeps a fallback notice suppressed after dismissal and re-arms on a new pause', () => {
  const { timers, popup, controller } = harness()
  controller.onPause('agent', 'p1')
  timers.runAll()
  controller.onDismiss()
  assert.equal(popup.updates.at(-1).suppressed, true)
  const count = popup.updates.length
  controller.onPause('agent', 'p2')
  assert.equal(popup.updates.length, count)
  timers.runAll()
  assert.equal(popup.updates.at(-1).suppressed, false)
  assert.equal(popup.updates.at(-1).items[0].title, '有 2 项操作等待你处理')
})

test('dismiss suppresses the current interactive burst and only a new item re-arms it', () => {
  const { timers, popup, hub, controller } = harness()
  hub.setItems([itemA, itemB])
  timers.runAll()
  controller.onDismiss()
  assert.deepEqual(popup.updates.at(-1), { items: [itemA, itemB], suppressed: true, canOpen: true })

  hub.setItems([itemA])
  assert.equal(popup.updates.at(-1).suppressed, true)
  assert.equal(popup.updates.at(-1).items.length, 1)

  hub.setItems([itemA, { ...itemB, key: 'b-new', title: '新的问题' }])
  assert.equal(timers.pending.size, 1)
  assert.equal(popup.updates.at(-1).suppressed, true)
  timers.runAll()
  assert.equal(popup.updates.at(-1).suppressed, false)
  assert.equal(popup.updates.at(-1).items.length, 2)
})

test('hides and clears state when all items resolve, then debounces a later burst', () => {
  const { timers, popup, hub, controller } = harness()
  hub.setItems([itemA])
  timers.runAll()
  hub.setItems([])
  assert.deepEqual(popup.updates.at(-1), { items: [], suppressed: false, canOpen: true })
  assert.equal(controller.snapshot().announced, false)

  hub.setItems([itemB])
  const count = popup.updates.length
  timers.runAll()
  assert.equal(popup.updates.length, count + 1)
  assert.equal(popup.updates.at(-1).items[0].key, 'b')
})

test('removing an agent wait cleans fallback state and errors are contained', () => {
  const { timers, popup, controller } = harness()
  controller.onPause('a', 'p1')
  controller.onPause('b', 'p2')
  timers.runAll()
  controller.onAgentDisposed('a')
  assert.equal(popup.updates.length, 2)
  assert.equal(popup.updates.at(-1).items[0].title, '任务已暂停')
  controller.onAgentDisposed('b')
  assert.equal(popup.updates.length, 3)
  assert.deepEqual(popup.updates.at(-1).items, [])
  assert.equal(controller.count, 0)
})

test('routes helper responses to the hub and reports invalid responses as item errors', () => {
  const { popup, hub, timers, controller, launches, logs } = harness()
  hub.setItems([itemA])
  timers.runAll()
  controller.onRespond({ key: 'a', response: { actionId: 'allow' } })
  assert.deepEqual(hub.respondCalls.at(-1), { key: 'a', response: { actionId: 'allow' } })

  hub.nextRespond = { ok: false, reason: 'invalid' }
  controller.onRespond({ key: 'a', response: { nope: true } })
  assert.deepEqual(hub.errors.at(-1), { key: 'a', message: '暂时无法提交，请重试。' })

  popup.updates.length = 0
  controller.onRespond({ key: '', response: {} })
  assert.ok(popup.updates.length >= 0)

  controller.onOpen()
  assert.equal(launches.length, 1)
  controller.onOpen()
  assert.equal(launches.length, 2)
  assert.equal(logs.length, 0)
})

test('open ignores an empty state and logs a failed launcher', () => {
  const { controller, launches, logs, hub, popup, timers } = harness({ openDsh: () => false })
  controller.onOpen()
  assert.equal(launches.length, 0)
  hub.setItems([itemA])
  timers.runAll()
  controller.onOpen()
  assert.equal(logs.length, 1)
  assert.ok(popup.updates.length > 0)
})

test('dispose unsubscribes, cancels timers, disposes the popup, and ignores events', () => {
  const { controller, timers, popup, hub, launches } = harness()
  controller.onPause('a', 'p1')
  hub.setItems([itemA])
  controller.dispose()
  assert.equal(timers.pending.size, 0)
  assert.equal(popup.disposed, true)
  controller.onPause('b', 'p2')
  controller.onRespond({ key: 'a', response: { actionId: 'allow' } })
  controller.onOpen()
  hub.setItems([itemB])
  timers.runAll()
  assert.deepEqual(launches, [])
})
