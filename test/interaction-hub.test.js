import test from 'node:test'
import assert from 'node:assert/strict'
import { InteractionHub, sanitizeClientItem, sanitizeResponse } from '../src/interaction-hub.js'

const approvalItem = {
  key: 'approval:s1:hash',
  version: 'v1',
  kind: 'approval',
  eyebrow: '需要授权',
  title: '允许运行工具？',
  message: '此操作需要你的允许才能继续。',
  mode: 'actions',
  actions: [
    { id: 'reject', label: '拒绝', style: 'secondary' },
    { id: 'allow', label: '允许一次', style: 'primary' },
  ],
}

function createHub(overrides = {}) {
  let nextId = 1
  let nextTimerId = 1
  const timers = new Map()
  const notifications = { count: 0 }
  const hub = new InteractionHub({
    now: () => 1000,
    createId: () => `action-${nextId++}`,
    setTimeoutFn: (fn, delay) => {
      const id = `timer-${nextTimerId++}`
      timers.set(id, { fn, delay })
      return id
    },
    clearTimeoutFn: (id) => { timers.delete(id) },
    ...overrides,
  })
  hub.subscribe(() => { notifications.count += 1 })
  return { hub, timers, notifications }
}

test('sanitizes items and responses with hard limits', () => {
  const item = sanitizeClientItem({
    key: 'k',
    version: 7,
    kind: 'question',
    eyebrow: 'x'.repeat(100),
    title: 'T'.repeat(500),
    message: 'M'.repeat(2000),
    mode: 'form',
    submitLabel: 'S'.repeat(50),
    questions: Array.from({ length: 20 }, (_, index) => ({
      id: 'q',
      prompt: `Prompt ${index}`,
      multi: index % 2 === 0,
      options: Array.from({ length: 20 }, (_, option) => ({ id: 'o', label: `Option ${option}`, description: 'd'.repeat(500) })),
    })),
    error: 'client cannot set this',
  })
  assert.equal(item.key, 'k')
  assert.equal(item.version, '7')
  assert.equal(item.eyebrow.length, 40)
  assert.equal(item.title.length, 220)
  assert.equal(item.message.length, 800)
  assert.equal(item.submitLabel.length, 20)
  assert.equal(item.questions.length, 12)
  assert.equal(item.questions[0].options.length, 12)
  assert.equal(new Set(item.questions.map((question) => question.id)).size, 12)
  assert.equal(new Set(item.questions[0].options.map((option) => option.id)).size, 12)
  assert.equal(item.error, undefined)

  assert.equal(sanitizeClientItem(null), null)
  assert.equal(sanitizeClientItem({ ...approvalItem, kind: 'other' }), null)
  assert.equal(sanitizeClientItem({ ...approvalItem, kind: 'notice' }).kind, 'notice')
  assert.equal(sanitizeClientItem({ ...approvalItem, actions: [] }), null)
  assert.equal(sanitizeClientItem({ ...approvalItem, key: '' }), null)

  assert.deepEqual(sanitizeResponse({ actionId: 'allow' }), { actionId: 'allow' })
  assert.equal(sanitizeResponse({ actionId: '' }), null)
  assert.deepEqual(sanitizeResponse({ answers: [{ id: 'q1', selected: ['o0'], custom: ' hi ' }] }), {
    answers: [{ id: 'q1', selected: ['o0'], custom: 'hi' }],
  })
  assert.equal(sanitizeResponse({ answers: [{ id: 'q1', selected: [] }] }), null)
  assert.equal(sanitizeResponse({ answers: [{ id: 'q1', selected: 'o0' }] }), null)
  assert.equal(sanitizeResponse({ answers: [] }), null)
})

test('queues one action per item, delivers it once, and records errors while preserving them across syncs', () => {
  const { hub, timers, notifications } = createHub()
  hub.sync({ clientId: 'c1', items: [approvalItem], results: [] })
  const queued = hub.respond(approvalItem.key, { actionId: 'allow' })
  assert.deepEqual(queued, { ok: true, actionId: 'action-1' })
  assert.deepEqual(hub.respond(approvalItem.key, { actionId: 'reject' }), { ok: false, reason: 'pending' })
  assert.equal(timers.size, 1)

  const delivered = hub.sync({ clientId: 'c1', items: [approvalItem], results: [] })
  assert.equal(delivered.actions.length, 1)
  assert.deepEqual(delivered.actions[0], {
    actionId: 'action-1',
    key: approvalItem.key,
    version: 'v1',
    response: { actionId: 'allow' },
  })
  assert.equal(hub.sync({ clientId: 'c1', items: [approvalItem], results: [] }).actions.length, 0)

  hub.sync({
    clientId: 'c1',
    items: [approvalItem],
    results: [{ actionId: 'action-1', key: approvalItem.key, ok: false, error: 'no channel accepts an answer yet' }],
  })
  assert.equal(hub.getItems()[0].error, 'no channel accepts an answer yet')
  assert.equal(timers.size, 0)
  // The next periodic sync still carries the item without error, but the
  // Host keeps the error until the user retries.
  hub.sync({ clientId: 'c1', items: [approvalItem], results: [] })
  assert.equal(hub.getItems()[0].error, 'no channel accepts an answer yet')

  const retry = hub.respond(approvalItem.key, { actionId: 'allow' })
  assert.equal(retry.actionId, 'action-2')
  assert.equal(hub.getItems()[0].error, undefined)
  hub.sync({ clientId: 'c1', items: [approvalItem], results: [] })
  hub.sync({ clientId: 'c1', items: [], results: [{ actionId: 'action-2', key: approvalItem.key, ok: true }] })
  assert.deepEqual(hub.getItems(), [])
  assert.ok(notifications.count >= 4)
})

test('a changed or removed item cancels its queued action', () => {
  const { hub, timers } = createHub()
  hub.sync({ clientId: 'c1', items: [approvalItem], results: [] })
  hub.respond(approvalItem.key, { actionId: 'allow' })
  hub.sync({ clientId: 'c1', items: [{ ...approvalItem, version: 'v2', title: '新的请求' }], results: [] })
  assert.equal(timers.size, 0)
  assert.equal(hub.getItems()[0].version, 'v2')
  assert.equal(hub.sync({ clientId: 'c1', items: [{ ...approvalItem, version: 'v2', title: '新的请求' }], results: [] }).actions.length, 0)
})

test('a submission timeout becomes a visible retryable error', () => {
  const { hub, timers } = createHub()
  hub.sync({ clientId: 'c1', items: [approvalItem], results: [] })
  hub.respond(approvalItem.key, { actionId: 'allow' })
  const [timerId, timer] = [...timers][0]
  assert.ok(timer.delay > 0)
  timers.delete(timerId)
  timer.fn()
  assert.match(hub.getItems()[0].error, /提交超时/)
  const retry = hub.respond(approvalItem.key, { actionId: 'reject' })
  assert.equal(retry.ok, true)
  assert.equal(hub.getItems()[0].error, undefined)
})

test('deduplicates the same item across owner clients and fails over to the next client', () => {
  const { hub } = createHub()
  hub.sync({ clientId: 'first', items: [approvalItem], results: [] }, 1000)
  hub.sync({ clientId: 'second', items: [approvalItem], results: [] }, 1001)
  assert.equal(hub.getItems().length, 1)

  hub.respond(approvalItem.key, { actionId: 'allow' })
  assert.equal(hub.sync({ clientId: 'second', items: [approvalItem], results: [] }, 1002).actions.length, 0)
  const firstDelivered = hub.sync({ clientId: 'first', items: [approvalItem], results: [] }, 1003)
  assert.equal(firstDelivered.actions.length, 1)

  hub.sync({ clientId: 'first', items: [], results: [{ actionId: firstDelivered.actions[0].actionId, ok: true }] }, 1004)
  assert.equal(hub.getItems().length, 1)
  hub.respond(approvalItem.key, { actionId: 'reject' })
  const secondDelivered = hub.sync({ clientId: 'second', items: [approvalItem], results: [] }, 1005)
  assert.equal(secondDelivered.actions.length, 1)
  assert.deepEqual(secondDelivered.actions[0].response, { actionId: 'reject' })
})

test('expires stale clients, their items, and pending actions', () => {
  const { hub, timers } = createHub()
  hub.sync({ clientId: 'c1', items: [approvalItem], results: [] }, 1000)
  hub.respond(approvalItem.key, { actionId: 'allow' })
  assert.equal(timers.size, 1)
  assert.equal(hub.expire(1100), false)
  assert.equal(hub.expire(14000), true)
  assert.deepEqual(hub.getItems(), [])
  assert.equal(timers.size, 0)
  assert.equal(hub.respond(approvalItem.key, { actionId: 'allow' }).reason, 'missing')
})

test('validates payloads and exposes setError for invalid helper responses', () => {
  const { hub } = createHub()
  assert.throws(() => hub.sync(null), TypeError)
  assert.throws(() => hub.sync({ clientId: '' }), TypeError)
  hub.sync({ clientId: 'c1', items: [approvalItem], results: [] })
  assert.deepEqual(hub.respond(approvalItem.key, { nope: true }), { ok: false, reason: 'invalid' })
  assert.equal(hub.setError(approvalItem.key, '重试一下'), true)
  assert.equal(hub.getItems()[0].error, '重试一下')
  assert.equal(hub.setError('missing', 'x'), false)
})
