import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, isSupportedRuntime, name } from '../index.js'

const fakeDesktop = 'C:/fake/DeepSeek Harness.exe'
const syncUrl = 'http://localhost/api/attention-popup/sync'

function withEnv(updates, run) {
  const previous = new Map()
  for (const [key, value] of Object.entries(updates)) {
    previous.set(key, process.env[key])
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    return run()
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function createContext() {
  const registered = []
  const removed = []
  const effects = []
  const routes = []
  const scopedCleanups = []
  const ctx = {
    on(event, handler, options) {
      registered.push({ event, handler, options })
      return () => { removed.push(event) }
    },
    effect(factory) {
      const cleanup = factory()
      if (typeof cleanup === 'function') effects.push(cleanup)
    },
    inject(deps, callback) {
      assert.deepEqual(deps, ['connection'])
      callback({
        connection: {
          fetch: {
            register(route) {
              routes.push(route)
              return async () => {}
            },
          },
        },
        effect(factory) {
          const cleanup = factory()
          if (typeof cleanup === 'function') scopedCleanups.push(cleanup)
        },
      })
    },
  }
  return { ctx, registered, removed, effects, routes, scopedCleanups }
}

function request(body, headers = { 'content-type': 'application/json' }) {
  return new Request(syncUrl, { method: 'POST', headers, body })
}

test('recognizes packaged Desktop and rejects Node or web runtimes', () => {
  assert.equal(name, 'attention-popup')
  assert.equal(isSupportedRuntime('win32', fakeDesktop, undefined), true)
  assert.equal(isSupportedRuntime('win32', 'C:/Program Files/DSH/electron.exe', undefined), true)
  assert.equal(isSupportedRuntime('win32', 'D:/nodejs/node.exe', undefined), false)
  assert.equal(isSupportedRuntime('win32', fakeDesktop, 'web'), false)
  assert.equal(isSupportedRuntime('linux', '/usr/bin/electron', undefined), false)
  assert.equal(isSupportedRuntime('win32', '', undefined), false)
})

test('is inactive for web profiles and Node runtimes', () => {
  withEnv({ DSH_PROFILE: 'web', DSH_NODE_EXECUTABLE: fakeDesktop }, () => {
    let called = false
    apply({ effect: () => { called = true }, on: () => { called = true }, inject: () => { called = true } })
    assert.equal(called, false)
  })
  withEnv({ DSH_PROFILE: undefined, DSH_NODE_EXECUTABLE: undefined }, () => {
    let called = false
    apply({ effect: () => { called = true }, on: () => { called = true }, inject: () => { called = true } })
    assert.equal(called, false)
  })
})

test('registers global wait observers, the sync route, and expiry; unload removes them', { skip: process.platform !== 'win32' }, async () => {
  await withEnv({ DSH_PROFILE: undefined, DSH_NODE_EXECUTABLE: fakeDesktop }, async () => {
    const fake = createContext()
    apply(fake.ctx)
    assert.deepEqual(fake.registered.map((item) => item.event), ['agent/paused', 'agent/resumed', 'agent/disposed'])
    assert.ok(fake.registered.every((item) => item.options?.global === true))
    assert.equal(fake.routes.length, 1)
    assert.equal(fake.routes[0].path, '/api/attention-popup/sync')
    assert.deepEqual(fake.routes[0].methods, ['POST'])
    assert.equal(fake.routes[0].requestBody, 'buffered')

    const route = fake.routes[0]
    const wrongType = await route.fetch(request('{}', { 'content-type': 'text/plain' }))
    assert.equal(wrongType.status, 415)
    const invalidJson = await route.fetch(request('{'))
    assert.equal(invalidJson.status, 400)
    const invalidShape = await route.fetch(request('[]'))
    assert.equal(invalidShape.status, 400)
    const missingClient = await route.fetch(request('{"items":[]}'))
    assert.equal(missingClient.status, 400)
    const tooBig = await route.fetch(request(JSON.stringify({ clientId: 'c', padding: 'x'.repeat(140 * 1024) })))
    assert.equal(tooBig.status, 413)

    const ok = await route.fetch(request(JSON.stringify({
      v: 1,
      clientId: 'client-1',
      items: [{
        key: 'k1',
        version: 'v1',
        kind: 'approval',
        eyebrow: '需要授权',
        title: '允许运行？',
        mode: 'actions',
        actions: [{ id: 'allow', label: '允许一次', style: 'primary' }],
      }],
      results: [],
    })))
    assert.equal(ok.status, 200)
    assert.equal(ok.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await ok.json(), { ok: true, actions: [] })

    for (const cleanup of fake.effects) cleanup()
    for (const cleanup of fake.scopedCleanups) await cleanup()
    assert.deepEqual(fake.removed.sort(), ['agent/disposed', 'agent/paused', 'agent/resumed'])
  })
})

test('malformed event payloads do not throw and cleanup is safe', { skip: process.platform !== 'win32' }, () => {
  withEnv({ DSH_PROFILE: undefined, DSH_NODE_EXECUTABLE: fakeDesktop }, () => {
    const fake = createContext()
    apply(fake.ctx)
    const handlers = new Map(fake.registered.map((item) => [item.event, item.handler]))
    assert.doesNotThrow(() => handlers.get('agent/paused')({}))
    assert.doesNotThrow(() => handlers.get('agent/resumed')({}))
    assert.doesNotThrow(() => handlers.get('agent/disposed')({}))
    for (const cleanup of fake.effects) cleanup()
  })
})
