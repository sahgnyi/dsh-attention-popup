import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createDesktopLauncher } from '../src/desktop-launcher.js'

test('launches the DSH executable detached with no Node-mode environment', () => {
  const calls = []
  let unrefCalled = false
  let errorHandler = null
  const fakeSpawn = (file, args, options) => {
    calls.push({ file, args, options })
    const child = new EventEmitter()
    child.unref = () => { unrefCalled = true }
    child.once = (event, handler) => { if (event === 'error') errorHandler = handler }
    return child
  }
  const open = createDesktopLauncher({
    executable: 'C:/DSH/DeepSeek Harness.exe',
    platform: 'win32',
    env: { ELECTRON_RUN_AS_NODE: '1', DSH_PROFILE: 'desktop', PATH: 'C:/Windows' },
    spawnImpl: fakeSpawn,
    existsSyncImpl: () => true,
  })

  assert.equal(open(), true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].file, 'C:/DSH/DeepSeek Harness.exe')
  assert.deepEqual(calls[0].args, [])
  assert.equal(calls[0].options.detached, true)
  assert.equal(calls[0].options.stdio, 'ignore')
  assert.equal(calls[0].options.env.ELECTRON_RUN_AS_NODE, undefined)
  assert.equal(calls[0].options.env.DSH_PROFILE, 'desktop')
  assert.equal(unrefCalled, true)

  const logs = []
  const openWithLog = createDesktopLauncher({
    executable: 'C:/DSH/DeepSeek Harness.exe',
    platform: 'win32',
    env: {},
    spawnImpl: (file, args, options) => {
      const child = new EventEmitter()
      child.unref = () => {}
      return child
    },
    existsSyncImpl: () => true,
    log: (message) => logs.push(message),
  })
  openWithLog()
  // The real listener shape is covered by the shared launcher; this checks
  // synchronous containment separately.
  const failing = createDesktopLauncher({
    executable: 'C:/DSH/DeepSeek Harness.exe',
    platform: 'win32',
    env: {},
    spawnImpl: () => { throw new Error('broken') },
    existsSyncImpl: () => true,
    log: (message) => logs.push(message),
  })
  assert.equal(failing(), false)
  assert.match(logs.at(-1), /broken/)
  void errorHandler
})

test('declines to launch on other platforms, without a path, or when the executable is missing', () => {
  let called = 0
  const base = {
    executable: 'C:/DSH/DeepSeek Harness.exe',
    spawnImpl: () => { called += 1 },
    existsSyncImpl: () => true,
  }
  assert.equal(createDesktopLauncher({ ...base, platform: 'linux' })(), false)
  assert.equal(createDesktopLauncher({ ...base, platform: 'win32', executable: '' })(), false)
  assert.equal(createDesktopLauncher({ ...base, platform: 'win32', existsSyncImpl: () => false })(), false)
  assert.equal(called, 0)
})
