import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn as nodeSpawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { PopupProcess } from '../src/popup-process.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const helperPath = path.resolve(here, '..', 'bin', 'attention-popup.exe')

const sampleItem = {
  key: 'approval:s1:h',
  version: 'v1',
  kind: 'approval',
  eyebrow: '需要授权',
  title: '允许运行？',
  mode: 'actions',
  actions: [
    { id: 'reject', label: '拒绝', style: 'secondary' },
    { id: 'allow', label: '允许一次', style: 'primary' },
  ],
}
const sampleQuestion = {
  key: 'question:s1:h',
  version: 'v2',
  kind: 'question',
  eyebrow: '需要你的回答',
  title: '请选择你的回答',
  mode: 'form',
  submitLabel: '提交',
  questions: [{ id: 'q1', prompt: '继续吗？', multi: false, options: [{ id: 'o0', label: '继续' }] }],
}

class FakeChild extends EventEmitter {
  constructor() {
    super()
    this.stdin = new PassThrough()
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
    this.writes = []
    this.ended = false
    this.killed = false
    this.exitCode = null
    this.signalCode = null
    const originalWrite = this.stdin.write.bind(this.stdin)
    this.stdin.write = (chunk, ...rest) => {
      this.writes.push(String(chunk))
      return originalWrite(chunk, ...rest)
    }
    const originalEnd = this.stdin.end.bind(this.stdin)
    this.stdin.end = (...args) => {
      this.ended = true
      return originalEnd(...args)
    }
  }

  kill() {
    this.killed = true
    this.exitCode = 0
    this.emit('exit', 0, null)
  }

  sendMessage(message) {
    this.stdout.write(JSON.stringify(message) + '\n')
  }

  stateMessages() {
    return this.writes.join('').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  }
}

function setup(overrides = {}) {
  const children = []
  const spawnCalls = []
  const logs = []
  const spawnImpl = (file, args, options) => {
    spawnCalls.push({ file, args, options })
    const child = new FakeChild()
    children.push(child)
    return child
  }
  const popup = new PopupProcess({
    helperPath: 'C:/fake/attention-popup.exe',
    targetExecutable: 'C:/DSH/DeepSeek Harness.exe',
    platform: 'win32',
    spawnImpl,
    existsSyncImpl: () => true,
    setTimeoutFn: () => ({ unref() {} }),
    log: (message) => logs.push(message),
    ...overrides,
  })
  return { popup, children, spawnCalls, logs }
}

test('spawns lazily with the DSH target and forwards items without redundant writes', () => {
  const { popup, spawnCalls, children } = setup()
  popup.update({ items: [], suppressed: false, canOpen: true })
  assert.equal(spawnCalls.length, 0)

  popup.update({ items: [sampleItem], suppressed: false, canOpen: true })
  assert.equal(spawnCalls.length, 1)
  assert.deepEqual(spawnCalls[0].args, ['--target', 'C:/DSH/DeepSeek Harness.exe'])
  assert.deepEqual(spawnCalls[0].options, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  assert.deepEqual(children[0].stateMessages(), [{ type: 'state', items: [sampleItem], suppressed: false, canOpen: true }])

  popup.update({ items: [sampleItem], suppressed: false, canOpen: true })
  assert.equal(children[0].stateMessages().length, 1)

  popup.update({ items: [sampleItem, sampleQuestion], suppressed: false, canOpen: true })
  assert.equal(children[0].stateMessages().length, 2)
  assert.equal(children[0].stateMessages().at(-1).items.length, 2)

  popup.update({ items: [sampleItem, sampleQuestion], suppressed: true, canOpen: true })
  assert.deepEqual(children[0].stateMessages().at(-1), {
    type: 'state',
    items: [sampleItem, sampleQuestion],
    suppressed: true,
    canOpen: true,
  })
  assert.equal(spawnCalls.length, 1)
  popup.dispose()
})

test('a suppressed item list without a running helper does not spawn; clearing suppression does', () => {
  const { popup, spawnCalls, children } = setup()
  popup.update({ items: [sampleItem], suppressed: true, canOpen: true })
  assert.equal(spawnCalls.length, 0)
  popup.update({ items: [sampleItem], suppressed: false, canOpen: true })
  assert.equal(spawnCalls.length, 1)
  assert.deepEqual(children[0].stateMessages().at(-1).items, [sampleItem])
  popup.dispose()
})

test('helper actions are parsed with their payload and malformed messages are ignored', () => {
  const { popup, children } = setup()
  const actions = []
  popup.on('action', (action, message) => actions.push({ action, message }))
  popup.update({ items: [sampleItem], suppressed: false, canOpen: true })
  const child = children[0]
  child.stdout.write('not json\n')
  child.sendMessage({ type: 'action', action: 'respond', key: 'k', response: { actionId: 'allow' } })
  child.sendMessage({ type: 'action', action: 'dismiss' })
  child.sendMessage({ type: 'action', action: 'open' })
  child.sendMessage({ type: 'action', action: 'approve' })
  child.sendMessage({ type: 'ready' })
  return new Promise((resolve) => setTimeout(() => {
    assert.deepEqual(actions.map((entry) => entry.action), ['respond', 'dismiss', 'open'])
    assert.deepEqual(actions[0].message.response, { actionId: 'allow' })
    popup.dispose()
    resolve()
  }, 20))
})

test('an empty item list ends the helper input and the next burst spawns a fresh helper', () => {
  const { popup, children, spawnCalls } = setup()
  popup.update({ items: [sampleItem], suppressed: false, canOpen: true })
  popup.update({ items: [], suppressed: false, canOpen: true })
  const first = children[0]
  assert.equal(first.ended, true)
  assert.deepEqual(first.stateMessages().at(-1), { type: 'state', items: [], suppressed: false, canOpen: true })
  first.exitCode = 0
  first.emit('exit', 0, null)

  popup.update({ items: [sampleQuestion], suppressed: false, canOpen: true })
  assert.equal(spawnCalls.length, 2)
  assert.deepEqual(children[1].stateMessages().at(-1).items, [sampleQuestion])
  popup.dispose()
})

test('missing helper logs once and does not break the caller', () => {
  const { popup, logs, spawnCalls } = setup({ existsSyncImpl: () => false })
  popup.update({ items: [sampleItem], suppressed: false, canOpen: true })
  popup.update({ items: [sampleQuestion], suppressed: false, canOpen: true })
  assert.equal(spawnCalls.length, 0)
  assert.equal(logs.length, 1)
  assert.match(logs[0], /helper not found/)
})

test('spawn failures are contained and reported once', () => {
  const logs = []
  const popup = new PopupProcess({
    helperPath: 'C:/fake/helper.exe',
    platform: 'win32',
    existsSyncImpl: () => true,
    spawnImpl: () => { throw new Error('denied') },
    log: (message) => logs.push(message),
  })
  popup.update({ items: [sampleItem], suppressed: false, canOpen: true })
  popup.update({ items: [sampleQuestion], suppressed: false, canOpen: true })
  assert.equal(logs.length, 1)
  assert.match(logs[0], /denied/)
})

test('dispose ends the helper input and kills it if it does not exit in time', () => {
  const timers = []
  const { popup, children } = setup({ setTimeoutFn: (fn) => { timers.push(fn); return { unref() {} } } })
  popup.update({ items: [sampleItem], suppressed: false, canOpen: true })
  popup.dispose()
  assert.equal(children[0].ended, true)
  assert.equal(timers.length, 1)
  timers[0]()
  assert.equal(children[0].killed, true)
  popup.dispose()
})

test('real helper shows interactive items, hides on suppression or empty items, and exits on stdin EOF', { skip: process.platform !== 'win32' || !existsSync(helperPath) }, async () => {
  const child = nodeSpawn(helperPath, ['--target', '', '--ignore-focus', '--debug'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const lines = []
  const waiters = []
  const reader = createInterface({ input: child.stdout })
  reader.on('line', (line) => {
    let message
    try { message = JSON.parse(line) } catch { return }
    lines.push(message)
    for (const waiter of [...waiters]) {
      if (waiter.match(message)) {
        waiters.splice(waiters.indexOf(waiter), 1)
        waiter.resolve(message)
      }
    }
  })
  const waitForNext = (match, timeout = 8000) => new Promise((resolve, reject) => {
    const waiter = { match, resolve }
    waiters.push(waiter)
    const timer = setTimeout(() => {
      const index = waiters.indexOf(waiter)
      if (index >= 0) waiters.splice(index, 1)
      reject(new Error(`Timed out waiting for helper message; saw ${JSON.stringify(lines)}`))
    }, timeout)
    const originalResolve = waiter.resolve
    waiter.resolve = (value) => { clearTimeout(timer); originalResolve(value) }
  })
  const send = (state) => child.stdin.write(JSON.stringify({ type: 'state', ...state }) + '\n')
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)))

  try {
    await new Promise((resolve) => setTimeout(resolve, 500))
    send({ items: [sampleQuestion], suppressed: false, canOpen: true })
    await waitForNext((m) => m.type === 'visibility' && m.visible === true && m.reason === 'pending')

    send({ items: [sampleQuestion], suppressed: true, canOpen: true })
    await waitForNext((m) => m.type === 'visibility' && m.visible === false && m.reason === 'suppressed')

    send({ items: [sampleQuestion, sampleItem], suppressed: false, canOpen: true })
    await waitForNext((m) => m.type === 'visibility' && m.visible === true && m.reason === 'pending')

    send({ items: [], suppressed: false, canOpen: true })
    await new Promise((resolve) => setTimeout(resolve, 200))
    child.stdin.end()
    const code = await Promise.race([
      exited,
      new Promise((_, reject) => setTimeout(() => reject(new Error('helper did not exit after EOF')), 3000)),
    ])
    assert.equal(code, 0)
  } finally {
    if (child.exitCode === null) child.kill()
  }
})
