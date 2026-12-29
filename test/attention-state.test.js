import test from 'node:test'
import assert from 'node:assert/strict'
import { AttentionState } from '../src/attention-state.js'

test('counts overlapping pauses by pause id and ignores duplicates', () => {
  const state = new AttentionState()
  assert.equal(state.pause('agent-a', 'p1').changed, true)
  assert.equal(state.pause('agent-a', 'p1').changed, false)
  assert.equal(state.pause('agent-b', 'p2').changed, true)
  assert.equal(state.count, 2)
  assert.equal(state.pause('agent-a', '').changed, false)
  assert.equal(state.suppressed, false)

  assert.equal(state.resume('p1').changed, true)
  assert.equal(state.resume('p1').changed, false)
  assert.equal(state.count, 1)
  assert.equal(state.resume('p2').changed, true)
  assert.equal(state.count, 0)
})

test('disposeAgent removes only the disposed agent pauses', () => {
  const state = new AttentionState()
  state.pause('agent-a', 'p1')
  state.pause('agent-a', 'p2')
  state.pause('agent-b', 'p3')
  const removed = state.disposeAgent('agent-a')
  assert.deepEqual(removed, { changed: true, count: 1, removed: 2 })
  assert.equal(state.resume('p1').changed, false)
  assert.equal(state.resume('p3').changed, true)
  assert.equal(state.count, 0)
})

test('dismiss suppresses the current burst and a new pause clears suppression', () => {
  const state = new AttentionState()
  assert.equal(state.dismiss().changed, false)
  state.pause('agent-a', 'p1')
  assert.equal(state.dismiss().changed, true)
  assert.equal(state.dismiss().changed, false)
  assert.equal(state.suppressed, true)

  const second = state.pause('agent-a', 'p2')
  assert.equal(second.wasSuppressed, true)
  assert.equal(state.suppressed, false)
  assert.equal(state.count, 2)

  state.dismiss()
  state.resume('p1')
  state.resume('p2')
  assert.equal(state.count, 0)
  assert.equal(state.suppressed, false)
})

test('resume accepts a pause id without an agent id', () => {
  const state = new AttentionState()
  state.pause('agent-a', 'p1')
  assert.equal(state.resume('p1').changed, true)
  assert.equal(state.count, 0)
})
