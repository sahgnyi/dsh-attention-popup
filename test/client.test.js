import test from 'node:test'
import assert from 'node:assert/strict'

let loaded
globalThis.window = {
  __ModuleLoader__: {
    load(definition) { loaded = definition },
  },
}
await import('../client.js')
const plugin = loaded.factory()

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(predicate, timeout = 6000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (predicate()) return
    await wait(10)
  }
  throw new Error('Timed out waiting for condition')
}

function makeObservable(entries = []) {
  const map = new Map(entries)
  const listeners = new Set()
  return {
    getSnapshot: () => map,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(entries) {
      map.clear()
      for (const [key, value] of entries) map.set(key, value)
      for (const listener of [...listeners]) listener()
    },
  }
}

async function setup(initial, handler = () => []) {
  const observable = makeObservable(initial)
  const requests = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    requests.push(body)
    const actions = await handler(body, requests.length)
    return { ok: true, status: 200, json: async () => ({ ok: true, actions: actions ?? [] }) }
  }
  let cleanup
  plugin.apply({
    locale: { getSnapshot: () => ({ active: 'zh' }) },
    uiSession: { pendingInteractions: observable },
    effect(factory) { cleanup = factory() },
  })
  return {
    observable,
    requests,
    async dispose() {
      try { cleanup?.() } catch {}
      await wait(10)
      globalThis.fetch = originalFetch
    },
  }
}

function approval(overrides = {}) {
  return {
    kind: 'approval',
    key: 'approval:1',
    sessionId: 's1',
    toolName: 'pwsh',
    callId: 'call-1',
    reason: 'run a command',
    displayReason: { en: 'Run command?', zh: '允许运行命令？' },
    answerable: true,
    calls: [],
    answer(outcome) {
      this.calls.push(outcome)
      this.answerable = false
      return Promise.resolve()
    },
    ...overrides,
  }
}

function question(questions, overrides = {}) {
  const pending = {
    kind: 'question',
    key: 'question:1',
    sessionId: 's1',
    callId: 'call-q',
    questions,
    answers: [],
    dismissCalls: 0,
    channel: 'waterfall',
    state: 'open',
    countdown: undefined,
    closed: false,
    review: undefined,
    snapshot() {
      return { channel: this.channel, state: this.state, closed: this.closed, countdown: this.countdown }
    },
    async answer(answer) {
      this.answers.push(answer)
      if (this.onAnswer) await this.onAnswer(answer)
    },
    async dismiss() {
      this.dismissCalls += 1
      if (this.onAnswer) await this.onAnswer({ dismissed: true })
    },
    ...overrides,
  }
  return pending
}

test('client module has the expected id and service injections', () => {
  assert.equal(loaded.id, 'dsh-attention-popup')
  assert.deepEqual(plugin.inject, ['uiSession', 'locale'])
})

test('reports an approval with allow-once and reject actions and submits the decision', async () => {
  const pending = approval()
  let item
  let actionServed = false
  const h = await setup([['approval:1', pending]], (body) => {
    if (body.items.length > 0 && !actionServed) {
      actionServed = true
      item = body.items[0]
      return [{ actionId: 'act-1', key: item.key, version: item.version, response: { actionId: 'allow' } }]
    }
    return []
  })
  pending.onAnswer = () => h.observable.set([])
  try {
    await waitFor(() => h.requests.length >= 2 && h.requests.some((body) => body.results.length > 0))
    assert.ok(item)
    assert.equal(item.kind, 'approval')
    assert.equal(item.mode, 'actions')
    assert.equal(item.eyebrow, '需要授权')
    assert.equal(item.title, '允许运行命令？')
    assert.equal(item.message, '工具「pwsh」正在请求你的允许。')
    assert.deepEqual(item.actions, [
      { id: 'reject', label: '拒绝', style: 'secondary' },
      { id: 'allow', label: '允许一次', style: 'primary' },
    ])
    assert.deepEqual(pending.calls, ['allowed-once'])
    const last = h.requests.filter((body) => body.results.length > 0).at(-1)
    assert.deepEqual(last.items, [])
    assert.deepEqual(last.results, [{ actionId: 'act-1', key: item.key, ok: true }])
  } finally {
    await h.dispose()
  }
})

test('reject action submits rejected and never sends extra content', async () => {
  const pending = approval({ displayReason: undefined, reason: undefined, toolName: 'bash' })
  let actionServed = false
  const h = await setup([['approval:1', pending]], (body) => {
    if (body.items.length > 0 && !actionServed) {
      actionServed = true
      const item = body.items[0]
      return [{ actionId: 'act-1', key: item.key, version: item.version, response: { actionId: 'reject' } }]
    }
    return []
  })
  pending.onAnswer = () => h.observable.set([])
  try {
    await waitFor(() => pending.calls.length === 1)
    assert.equal(h.requests[0].items[0].title, '允许「bash」执行？')
    assert.deepEqual(pending.calls, ['rejected'])
  } finally {
    await h.dispose()
  }
})

test('maps form option ids back to verbatim labels and carries custom and multi-select answers', async () => {
  const makePending = (onAnswer) => question([
    { id: 'q1', header: '部署', question: '选择部署环境', options: [{ label: '测试环境' }, { label: '生产环境', description: '线上环境' }] },
    { id: 'q2', question: '补充说明', options: [] },
    { id: 'q3', question: '附加项', multiSelect: true, options: [{ label: '通知团队' }, { label: '更新文档' }] },
  ], { onAnswer })
  let pending
  let actionServed = false
  const h = await setup([], (body) => {
    if (body.items.length > 0 && !actionServed) {
      actionServed = true
      const item = body.items[0]
      return [{
        actionId: 'act-form',
        key: item.key,
        version: item.version,
        response: {
          answers: [
            { id: 'q1', selected: ['o1'] },
            { id: 'q2', selected: [], custom: '  尽快上线 ' },
            { id: 'q3', selected: ['o0', 'o1'], custom: '额外说明' },
          ],
        },
      }]
    }
    return []
  })
  try {
    pending = makePending(() => h.observable.set([]))
    h.observable.set([[pending.key, pending]])
    await waitFor(() => h.requests.length >= 2 && h.requests.some((body) => body.results.length > 0))
    const item = h.requests[0].items[0]
    assert.ok(item)
    assert.equal(item.kind, 'question')
    assert.equal(item.mode, 'form')
    assert.equal(item.eyebrow, '需要你的回答')
    assert.equal(item.title, '请回答以下问题')
    assert.equal(item.questions.length, 3)
    assert.equal(item.questions[0].header, '部署')
    assert.equal(item.questions[0].prompt, '选择部署环境')
    assert.deepEqual(item.questions[0].options.map((option) => option.id), ['o0', 'o1'])
    assert.equal(item.questions[1].options.length, 0)
    assert.equal(item.questions[2].multi, true)
    assert.deepEqual(pending.answers[0], {
      answers: [
        { id: 'q1', selected: ['生产环境'] },
        { id: 'q2', selected: [], custom: '尽快上线' },
        { id: 'q3', selected: ['通知团队', '更新文档'], custom: '额外说明' },
      ],
    })
    assert.equal(h.requests.filter((body) => body.results.length > 0).at(-1).results[0].ok, true)
  } finally {
    await h.dispose()
  }
})

test('rejects an incomplete form answer and leaves the request open for a retry', async () => {
  let pending
  let served = false
  const h = await setup([], (body) => {
    if (body.items.length > 0 && !served) {
      served = true
      const item = body.items[0]
      return [{ actionId: 'act-bad', key: item.key, version: item.version, response: { answers: [{ id: 'q2', selected: [] }] } }]
    }
    return []
  })
  try {
    pending = question([
      { id: 'q1', question: '第一题', options: [{ label: 'A' }, { label: 'B' }] },
      { id: 'q2', question: '第二题', options: [{ label: 'C' }] },
    ])
    h.observable.set([[pending.key, pending]])
    await waitFor(() => h.requests.length >= 2 && h.requests.some((body) => body.results.length > 0))
    assert.equal(pending.answers.length, 0)
    const result = h.requests.filter((body) => body.results.length > 0).at(-1).results[0]
    assert.equal(result.ok, false)
    assert.match(result.error, /请完成所有问题/)
  } finally {
    await h.dispose()
  }
})

test('shows a fixed approval question as two direct actions and answers with the original option label', async () => {
  let pending
  let served = false
  let createdItem
  const h = await setup([], (body) => {
    if (body.items.length > 0 && !served) {
      served = true
      createdItem = body.items[0]
      const approve = createdItem.actions.find((action) => action.style === 'primary')
      return [{ actionId: 'act-perm', key: createdItem.key, version: createdItem.version, response: { actionId: approve.id } }]
    }
    return []
  })
  try {
    pending = question([{
      id: 'q1',
      question: '是否允许访问屏幕？',
      detail: '需要读取当前窗口内容。',
      options: [{ label: 'allow-raw' }, { label: 'reject-raw' }, { label: 'always-allow' }, { label: 'always-reject' }],
      intent: {
        kind: 'approval',
        approve: 'allow-raw',
        reject: 'reject-raw',
        remember: { approve: 'always-allow', reject: 'always-reject' },
        subject: { name: '示例应用' },
        display: {
          question: { en: 'Allow screen access?', zh: '是否允许访问屏幕？' },
          detail: { en: 'Reads window content.', zh: '需要读取窗口内容。' },
          approve: { en: 'Allow', zh: '允许' },
          reject: { en: 'Reject', zh: '拒绝' },
        },
      },
    }])
    h.observable.set([[pending.key, pending]])
    await waitFor(() => h.requests.length >= 2 && h.requests.some((body) => body.results.length > 0))
    assert.ok(createdItem)
    assert.equal(createdItem.eyebrow, '需要授权')
    assert.equal(createdItem.title, '是否允许访问屏幕？')
    assert.equal(createdItem.message, '需要读取窗口内容。')
    assert.equal(createdItem.badge, '示例应用')
    assert.deepEqual(createdItem.actions.map((action) => action.label), ['拒绝', '允许'])
    assert.deepEqual(pending.answers, [{ answers: [{ id: 'q1', selected: ['allow-raw'] }] }])
  } finally {
    await h.dispose()
  }
})

test('renders plan review as approve/request-changes actions and maps both outcomes', async () => {
  const makePlan = (onAnswer) => question([{
    id: 'plan-1',
    question: '是否批准这个计划？',
    detail: '# 新方案\n\n第一段摘要。\n第二段细节。',
    options: [{ label: '批准并继续' }, { label: '需要调整' }],
    intent: { kind: 'plan-review', approve: '批准并继续' },
  }], { kind: 'plan-review', callId: 'call-q', onAnswer })

  // Discuss path.
  let pending = makePlan(() => h.observable.set([]))
  let served = false
  let planItem
  let h = await setup([], (body) => {
    if (body.items.length > 0 && !served) {
      served = true
      planItem = body.items[0]
      return [{ actionId: 'act-plan', key: planItem.key, version: planItem.version, response: { actionId: 'plan:discuss' } }]
    }
    return []
  })
  try {
    h.observable.set([[pending.key, pending]])
    await waitFor(() => h.requests.length >= 2 && h.requests.some((body) => body.results.length > 0))
    assert.equal(planItem.kind, 'plan')
    assert.equal(planItem.eyebrow, '计划审批')
    assert.equal(planItem.title, '是否批准这个计划？')
    assert.equal(planItem.badge, '新方案')
    assert.match(planItem.message, /第一段摘要/)
    assert.deepEqual(planItem.actions.map((action) => action.label), ['请求修改', '批准并继续'])
    assert.equal(pending.dismissCalls, 1)
    assert.equal(pending.answers.length, 0)
  } finally {
    await h.dispose()
  }

  // Approve path.
  pending = makePlan(() => h.observable.set([]))
  served = false
  h = await setup([], (body) => {
    if (body.items.length > 0 && !served) {
      served = true
      const item = body.items[0]
      return [{ actionId: 'act-plan-2', key: item.key, version: item.version, response: { actionId: 'plan:approve' } }]
    }
    return []
  })
  try {
    h.observable.set([[pending.key, pending]])
    await waitFor(() => h.requests.length >= 2 && h.requests.some((body) => body.results.length > 0))
    assert.deepEqual(pending.answers, [{ answers: [{ id: 'plan-1', selected: ['批准并继续'] }] }])
  } finally {
    await h.dispose()
  }
})

test('keeps polling a card that is registered just before its waterfall attaches', async () => {
  let pending
  const h = await setup([])
  try {
    pending = question([{ id: 'q1', question: '稍后出现', options: [{ label: '好' }] }], { channel: 'none', state: 'open' })
    h.observable.set([[pending.key, pending]])
    await wait(60)
    assert.equal(h.requests.length, 0)
    pending.channel = 'waterfall'
    // No observable notification: the transient poll must discover it.
    await waitFor(() => h.requests.length >= 1, 3000)
    assert.equal(h.requests[0].items[0].questions[0].prompt, '稍后出现')
  } finally {
    await h.dispose()
  }
})

test('ignores continued rpc cards, read-only review cards, and non-answerable approvals', async () => {
  const continued = question([{ id: 'q1', question: '已超时', options: [{ label: '好' }] }], { channel: 'rpc', state: 'continued' })
  const review = question([{ id: 'q1', question: '回看', options: [{ label: '好' }] }], { channel: 'none', review: [{ id: 'q1', selected: ['好'] }] })
  const closed = approval({ answerable: false })
  const h = await setup([
    ['c', continued],
    ['r', review],
    ['a', closed],
  ])
  try {
    await wait(80)
    assert.equal(h.requests.length, 0)
  } finally {
    await h.dispose()
  }
})

test('reports a rejected submit as a failed result and clears state on unload', async () => {
  let pending
  let served = false
  const h = await setup([], (body) => {
    if (body.items.length > 0 && !served) {
      served = true
      const item = body.items[0]
      return [{ actionId: 'act-fail', key: item.key, version: item.version, response: { actionId: 'allow' } }]
    }
    return []
  })
  try {
    pending = approval({ answer() { return Promise.reject(new Error('this question is no longer answerable')) } })
    h.observable.set([[pending.key, pending]])
    await waitFor(() => h.requests.length >= 2 && h.requests.some((body) => body.results.length > 0))
    const result = h.requests.filter((body) => body.results.length > 0).at(-1).results[0]
    assert.equal(result.ok, false)
    assert.match(result.error, /请求已结束/)
  } finally {
    await h.dispose()
  }
  assert.ok(h.requests.some((body) => body.items.length === 0))
})
