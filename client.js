window.__ModuleLoader__.load({
  id: 'dsh-attention-popup',
  factory() {
    const SYNC_URL = '/api/attention-popup/sync'
    const POLL_MS = 400
    const MAX_TEXT = 2000

    function singleLine(value, max) {
      return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
    }

    function multiLine(value, max) {
      return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim().slice(0, max) : ''
    }

    function hash(text) {
      let h = 0x811c9dc5
      for (let i = 0; i < text.length; i += 1) {
        h ^= text.charCodeAt(i)
        h = Math.imul(h, 0x01000193)
      }
      return (h >>> 0).toString(36)
    }

    function makeId() {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
      } catch {}
      return `client-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
    }

    function localizedText(display, locale) {
      if (!display || typeof display !== 'object') return ''
      const active = String(locale || '').toLowerCase()
      const preferred = active.startsWith('en')
        ? ['en', 'zh', 'zh-cn', 'zh-hans']
        : ['zh', 'zh-cn', 'zh-hans', 'en']
      for (const key of preferred) {
        if (typeof display[key] === 'string' && display[key].trim()) return display[key].trim()
      }
      for (const value of Object.values(display)) {
        if (typeof value === 'string' && value.trim()) return value.trim()
      }
      return ''
    }

    function plainMarkdown(markdown) {
      return String(markdown || '')
        .replace(/\r\n?/g, '\n')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/^\s{0,3}#{1,6}\s+/gm, '')
        .replace(/^\s{0,3}>\s?/gm, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/[*_~]/g, '')
    }

    function summarizePlan(markdown) {
      const lines = plainMarkdown(markdown)
        .split('\n')
        .map((line) => line.replace(/^\s*[-+*]\s+/, '').trim())
        .filter(Boolean)
      if (lines.length === 0) return { badge: '', text: '' }
      const title = singleLine(lines[0], 40)
      const rest = singleLine(lines.slice(1).join(' '), 320)
      return { badge: title, text: rest ? `${title}：${rest}` : title }
    }

    function versionOf(item) {
      return hash(JSON.stringify({
        kind: item.kind,
        eyebrow: item.eyebrow,
        title: item.title,
        message: item.message || '',
        badge: item.badge || '',
        mode: item.mode,
        actions: item.actions || [],
        questions: item.questions || [],
        submitLabel: item.submitLabel || '',
      }))
    }

    function normalizeOptions(rawOptions) {
      if (!Array.isArray(rawOptions)) return []
      const used = new Set()
      const options = []
      for (let index = 0; index < rawOptions.length && options.length < 12; index += 1) {
        const raw = rawOptions[index]
        if (!raw || typeof raw !== 'object') continue
        const label = singleLine(raw.label, 160)
        if (!label) continue
        let id = singleLine(raw.id, 40) || `o${index}`
        while (used.has(id)) id = `${id}_${index}`
        used.add(id)
        const description = singleLine(raw.description, 240)
        options.push(description ? { id, label, description } : { id, label })
      }
      return options
    }

    function normalizeQuestions(rawQuestions) {
      if (!Array.isArray(rawQuestions)) return []
      const used = new Set()
      const questions = []
      for (let index = 0; index < rawQuestions.length && questions.length < 12; index += 1) {
        const raw = rawQuestions[index]
        if (!raw || typeof raw !== 'object') continue
        const prompt = multiLine(raw.question, 400)
        if (!prompt) continue
        let id = singleLine(raw.id, 80) || `q${index}`
        while (used.has(id)) id = `${id}_${index}`
        used.add(id)
        const options = normalizeOptions(raw.options)
        const rawIntent = raw.intent && typeof raw.intent === 'object' ? raw.intent : undefined
        const intent = rawIntent
          ? {
              kind: singleLine(rawIntent.kind, 30),
              approve: singleLine(rawIntent.approve, 100),
              reject: singleLine(rawIntent.reject, 100),
              display: rawIntent.display,
              subject: rawIntent.subject,
            }
          : undefined
        questions.push({
          id,
          prompt,
          detail: multiLine(raw.detail, 600),
          header: singleLine(raw.header, 80),
          multi: Boolean(raw.multiSelect),
          options,
          intent,
        })
      }
      return questions
    }

    function questionSuffix(callId, questions) {
      if (callId) return callId
      const shape = questions.map((q) => ({
        id: q.id,
        prompt: q.prompt,
        multi: q.multi,
        options: q.options.map((o) => [o.label, o.description || '']),
        intent: q.intent ? [q.intent.kind, q.intent.approve, q.intent.reject] : [],
      }))
      return hash(JSON.stringify(shape))
    }

    function buildApproval(pending, locale) {
      if (typeof pending.answer !== 'function' || pending.answerable === false) return null
      const sessionId = singleLine(String(pending.sessionId || ''), 120)
      const callId = singleLine(String(pending.callId || ''), 120)
      const toolName = singleLine(pending.toolName, 80) || '工具'
      const localized = singleLine(localizedText(pending.displayReason, locale), 220)
      const reason = multiLine(pending.reason, 220)
      const title = localized || reason || `允许「${toolName}」执行？`
      const message = localized ? `工具「${toolName}」正在请求你的允许。` : '此操作需要你的允许才能继续。'
      const item = {
        key: `approval:${sessionId}:${hash([toolName, callId, localized, reason].join('|'))}`,
        version: '',
        kind: 'approval',
        eyebrow: '需要授权',
        title: singleLine(title, 200),
        message: singleLine(message, 300),
        mode: 'actions',
        actions: [
          { id: 'reject', label: '拒绝', style: 'secondary' },
          { id: 'allow', label: '允许一次', style: 'primary' },
        ],
      }
      item.version = versionOf(item)
      return {
        item,
        apply: async (response) => {
          const actionId = response?.actionId
          if (actionId !== 'allow' && actionId !== 'reject') throw new Error('无法识别的授权选项。')
          if (pending.answerable === false) throw new Error('该请求已失效。')
          await pending.answer(actionId === 'allow' ? 'allowed-once' : 'rejected')
        },
      }
    }

    function buildPlan(pending, q, sessionId, callId, locale) {
      const intent = q.intent
      const rawApproveLabel = typeof intent?.approve === 'string' && intent.approve
        ? intent.approve
        : q.options[0]?.label
      if (!rawApproveLabel) return null
      const summary = summarizePlan(q.detail)
      const approveText = singleLine(localizedText(intent?.display?.approve, locale), 60) || singleLine(rawApproveLabel, 60)
      const item = {
        key: `plan:${sessionId}:${callId || hash(JSON.stringify({ id: q.id, prompt: q.prompt, detail: q.detail, approve: rawApproveLabel }))}`,
        version: '',
        kind: 'plan',
        eyebrow: '计划审批',
        title: singleLine(q.prompt || '请确认是否批准该计划', 200),
        message: summary.text ? `计划摘要：${summary.text}` : '请确认是否批准该计划。',
        badge: summary.badge || '',
        mode: 'actions',
        actions: [
          { id: 'plan:discuss', label: '请求修改', style: 'secondary' },
          { id: 'plan:approve', label: approveText || '批准', style: 'primary' },
        ],
      }
      item.version = versionOf(item)
      return {
        item,
        apply: async (response) => {
          if (response?.actionId === 'plan:approve') {
            await pending.answer({ answers: [{ id: q.id, selected: [rawApproveLabel] }] })
            return
          }
          if (response?.actionId === 'plan:discuss') {
            if (typeof pending.dismiss !== 'function') throw new Error('当前无法请求修改。')
            await pending.dismiss()
            return
          }
          throw new Error('无法识别的计划选项。')
        },
      }
    }

    function buildPermissionQuestion(pending, q, sessionId, callId, locale) {
      const intent = q.intent
      if (!intent || intent.kind !== 'approval' || !intent.approve || !intent.reject) return null
      const approveIndex = q.options.findIndex((option) => option.label === intent.approve)
      const rejectIndex = q.options.findIndex((option) => option.label === intent.reject)
      if (approveIndex < 0 || rejectIndex < 0) return null
      const display = intent.display && typeof intent.display === 'object' ? intent.display : {}
      const title = singleLine(localizedText(display.question, locale), 200) || singleLine(q.prompt, 200) || '需要你的允许'
      const message = multiLine(localizedText(display.detail, locale), 600) || q.detail || '此操作需要你的允许才能继续。'
      const approveText = singleLine(localizedText(display.approve, locale), 60) || singleLine(intent.approve, 60) || q.options[approveIndex].label
      const rejectText = singleLine(localizedText(display.reject, locale), 60) || singleLine(intent.reject, 60) || q.options[rejectIndex].label
      const subject = intent.subject && typeof intent.subject === 'object' ? singleLine(intent.subject.name, 32) : ''
      const item = {
        key: `permission:${sessionId}:${callId || hash(JSON.stringify({ id: q.id, prompt: q.prompt, approve: intent.approve, reject: intent.reject }))}`,
        version: '',
        kind: 'question',
        eyebrow: '需要授权',
        title,
        message,
        badge: subject,
        mode: 'actions',
        actions: [
          { id: `opt:${rejectIndex}`, label: rejectText, style: 'secondary' },
          { id: `opt:${approveIndex}`, label: approveText, style: 'primary' },
        ],
      }
      item.version = versionOf(item)
      return {
        item,
        apply: async (response) => {
          const match = /^opt:(\d+)$/.exec(String(response?.actionId || ''))
          if (!match) throw new Error('无法识别的权限选项。')
          const option = q.options[Number(match[1])]
          if (!option) throw new Error('无法识别的权限选项。')
          await pending.answer({ answers: [{ id: q.id, selected: [option.label] }] })
        },
      }
    }

    function buildForm(pending, questions, sessionId, callId, snapshot) {
      const formDefs = questions.map((q) => ({
        id: q.id,
        multi: q.multi,
        options: q.options,
      }))
      const item = {
        key: `question:${sessionId}:${questionSuffix(callId, questions)}`,
        version: '',
        kind: 'question',
        eyebrow: '需要你的回答',
        title: questions.length === 1 && questions[0].header
          ? singleLine(questions[0].header, 100)
          : (questions.length === 1 ? '请选择你的回答' : '请回答以下问题'),
        message: '',
        badge: snapshot?.countdown ? '限时' : '',
        mode: 'form',
        questions: questions.map((q) => ({
          id: q.id,
          prompt: q.prompt,
          ...(q.header ? { header: q.header } : {}),
          ...(q.detail ? { detail: q.detail } : {}),
          multi: q.multi,
          options: q.options.map((option, index) => ({
            id: `o${index}`,
            label: option.label,
            ...(option.description ? { description: option.description } : {}),
          })),
        })),
        submitLabel: '提交',
      }
      item.version = versionOf(item)
      return {
        item,
        apply: async (response) => {
          if (!response || !Array.isArray(response.answers)) throw new Error('回答格式无效。')
          const byId = new Map()
          for (const answer of response.answers) {
            if (answer && typeof answer.id === 'string') byId.set(answer.id, answer)
          }
          const answers = []
          for (const question of formDefs) {
            const raw = byId.get(question.id) || {}
            const selectedIds = Array.isArray(raw.selected) ? raw.selected : []
            const labels = []
            for (const optionId of selectedIds) {
              const option = question.options.find((candidate) => candidate.id === optionId)
              if (option && !labels.includes(option.label)) labels.push(option.label)
            }
            const custom = multiLine(raw.custom, MAX_TEXT)
            if (!question.multi) {
              if (custom) answers.push({ id: question.id, selected: [], custom })
              else if (labels.length > 0) answers.push({ id: question.id, selected: [labels[0]] })
              else throw new Error('请完成所有问题后再提交。')
            } else {
              if (labels.length === 0 && !custom) throw new Error('请完成所有问题后再提交。')
              answers.push(custom ? { id: question.id, selected: labels, custom } : { id: question.id, selected: labels })
            }
          }
          await pending.answer({ answers })
        },
      }
    }

    function buildQuestion(pending, locale, snapshot) {
      const rawQuestions = pending.questions
      const questions = normalizeQuestions(rawQuestions)
      if (questions.length === 0) return null
      const sessionId = singleLine(String(pending.sessionId || ''), 120)
      const callId = singleLine(String(pending.callId || ''), 120)

      if (pending.kind === 'plan-review' && questions.length === 1) {
        return buildPlan(pending, questions[0], sessionId, callId, locale)
      }
      if (questions.length === 1) {
        const permission = buildPermissionQuestion(pending, questions[0], sessionId, callId, locale)
        if (permission) return permission
      }
      return buildForm(pending, questions, sessionId, callId, snapshot)
    }

    function describePending(pending, locale) {
      if (!pending || typeof pending !== 'object') return null
      if (pending.kind === 'approval') return buildApproval(pending, locale)
      if (pending.kind !== 'question' && pending.kind !== 'plan-review') return null
      if (Array.isArray(pending.review) || !Array.isArray(pending.questions)) return null
      let snapshot
      try { snapshot = typeof pending.snapshot === 'function' ? pending.snapshot() : undefined } catch { snapshot = undefined }
      if (snapshot) {
        if (snapshot.closed === true) return null
        if (snapshot.channel !== 'waterfall') {
          // The card is registered before its waterfall attaches. Keep polling
          // briefly; continued/RPC-only cards are not blocking the agent.
          if (snapshot.channel === 'none' && snapshot.state !== 'continued') return { transient: true }
          return null
        }
      }
      return buildQuestion(pending, locale, snapshot)
    }

    function humanize(error) {
      const message = error && typeof error.message === 'string' ? error.message : ''
      if (/no channel accepts|no longer answerable|already settled|has been settled|timed out|invalid state/i.test(message)) {
        return '请求已结束，请重试或在 DSH 中处理。'
      }
      const cleaned = singleLine(message, 120)
      return cleaned ? `提交失败：${cleaned}` : '提交失败，请重试。'
    }

    return {
      inject: ['uiSession', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          const ui = ctx.uiSession
          const locale = ctx.locale
          const clientId = makeId()
          const observable = ui.pendingInteractions
          let stopped = false
          let timer
          let inflight = false
          let abortController
          let needsImmediate = false
          let lastHadItems = false
          let failures = 0
          let outgoing = []

          function currentLocale() {
            try { return locale?.getSnapshot?.().active || 'zh' } catch { return 'zh' }
          }

          function collect() {
            const activeLocale = currentLocale()
            const built = []
            const map = new Map()
            let transient = false
            const snapshot = observable.getSnapshot()
            for (const pending of snapshot.values()) {
              let described
              try { described = describePending(pending, activeLocale) } catch { described = null }
              if (described === 'transient' || described?.transient === true) { transient = true; continue }
              if (!described) continue
              const { item, apply } = described
              if (map.has(item.key)) continue
              map.set(item.key, { pending, record: described })
              built.push(item)
            }
            return { items: built, map, transient }
          }

          function schedule(delay) {
            if (stopped) return
            if (timer !== undefined) clearTimeout(timer)
            timer = setTimeout(() => {
              timer = undefined
              void tick()
            }, delay)
          }

          function onChange() {
            needsImmediate = true
            if (!inflight && !stopped) schedule(0)
          }

          async function tick() {
            if (stopped || inflight) return
            const collected = collect()
            // This tick already snapshots the latest observable state; only a
            // change arriving during the request should trigger another pass.
            needsImmediate = false
            const results = outgoing.splice(0)
            const mustSend = collected.items.length > 0 || lastHadItems || results.length > 0
            if (!mustSend) {
              if (collected.transient) schedule(250)
              return
            }

            inflight = true
            abortController = typeof AbortController === 'function' ? new AbortController() : undefined
            let response
            try {
              const reply = await fetch(SYNC_URL, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                cache: 'no-store',
                signal: abortController?.signal,
                body: JSON.stringify({
                  v: 1,
                  clientId,
                  items: collected.items,
                  results,
                }),
              })
              if (!reply.ok) throw new Error(`sync failed (${reply.status})`)
              response = await reply.json()
            } catch {
              inflight = false
              abortController = undefined
              outgoing = results.concat(outgoing)
              if (stopped) return
              failures += 1
              const shouldRetry = collected.items.length > 0 || collected.transient || (lastHadItems && failures < 4)
              if (shouldRetry) schedule(Math.min(1500, 300 * failures))
              return
            }
            abortController = undefined
            if (stopped) { inflight = false; return }
            failures = 0
            lastHadItems = collected.items.length > 0

            const actions = Array.isArray(response?.actions) ? response.actions : []
            for (const action of actions) {
              if (stopped) break
              const fresh = collect()
              const hit = fresh.map.get(action.key)
              let result
              if (!hit) {
                result = { actionId: action.actionId, key: action.key, ok: false, error: '请求已结束。' }
              } else if (String(hit.record.item.version) !== String(action.version)) {
                result = { actionId: action.actionId, key: action.key, ok: false, error: '请求内容已更新，请重试。' }
              } else {
                try {
                  await hit.record.apply(action.response)
                  result = { actionId: action.actionId, key: action.key, ok: true }
                } catch (error) {
                  result = { actionId: action.actionId, key: action.key, ok: false, error: humanize(error) }
                }
              }
              outgoing.push(result)
            }
            inflight = false
            if (stopped) return

            const after = collect()
            if (outgoing.length > 0) { schedule(0); return }
            if (needsImmediate) { needsImmediate = false; schedule(0); return }
            if (after.items.length > 0 || after.transient || lastHadItems) {
              schedule(actions.length > 0 ? 120 : POLL_MS)
            }
          }

          const unsubscribe = observable.subscribe(onChange)
          onChange()

          return () => {
            stopped = true
            unsubscribe()
            if (timer !== undefined) clearTimeout(timer)
            timer = undefined
            try { abortController?.abort() } catch {}
            // Best-effort clear so a plugin unload does not leave stale cards
            // in the Host until its TTL expires.
            try {
              fetch(SYNC_URL, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                cache: 'no-store',
                keepalive: true,
                body: JSON.stringify({ v: 1, clientId, items: [], results: [] }),
              }).catch(() => {})
            } catch {}
          }
        }, 'attention-popup: interactive pending sync')
      },
    }
  },
})
