import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDesktopLauncher } from './src/desktop-launcher.js'
import { InteractionHub } from './src/interaction-hub.js'
import { PopupProcess } from './src/popup-process.js'
import { ReminderController } from './src/reminder-controller.js'

const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url))
const NODE_EXECUTABLES = new Set(['node', 'node.exe', 'nodejs', 'nodejs.exe'])
const SYNC_PATH = '/api/attention-popup/sync'
const MAX_SYNC_BODY = 128 * 1024

export const name = 'attention-popup'

/**
 * The Host process does not necessarily receive DSH_PROFILE or
 * DSH_NODE_EXECUTABLE from the desktop shell. Packaged Desktop exposes its own
 * executable as process.execPath, while a plain Node/Web Host exposes node.exe.
 * Only the former can own a Desktop window that a helper may bring forward.
 */
export function isSupportedRuntime(platform, executable, profile) {
  if (platform !== 'win32' || profile === 'web') return false
  if (typeof executable !== 'string' || executable.length === 0) return false
  return !NODE_EXECUTABLES.has(path.basename(executable).toLowerCase())
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

/**
 * Host-only DSH plugin. It observes blocking waits and exposes a small
 * same-origin sync route for its Client half. Answers always pass through the
 * page's existing pending interaction objects; this plugin never decides an
 * approval or user question itself.
 */
export function apply(ctx) {
  const executable = process.env.DSH_NODE_EXECUTABLE || process.execPath || ''
  if (!isSupportedRuntime(process.platform, executable, process.env.DSH_PROFILE)) return

  const helperPath = path.join(PACKAGE_DIR, 'bin', 'attention-popup.exe')
  const log = (message) => {
    try {
      console.warn(`[attention-popup] ${message}`)
    } catch {}
  }

  const openDsh = createDesktopLauncher({ executable, log })
  const hub = new InteractionHub()
  const popup = new PopupProcess({
    helperPath,
    targetExecutable: executable,
    platform: process.platform,
    log,
  })
  const controller = new ReminderController({
    popup,
    hub,
    delayMs: 300,
    fallbackDelayMs: 1000,
    canOpen: () => existsSync(executable),
    openDsh,
    log,
  })

  popup.on('action', (action, payload) => {
    if (action === 'dismiss') controller.onDismiss()
    else if (action === 'open') controller.onOpen()
    else if (action === 'respond') controller.onRespond(payload)
  })

  ctx.inject(['connection'], (scope) => {
    scope.effect(() => scope.connection.fetch.register({
      path: SYNC_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
          return jsonResponse({ ok: false, error: 'invalid_content_type' }, 415)
        }
        const declared = Number(request.headers.get('content-length') ?? '0')
        if (Number.isFinite(declared) && declared > MAX_SYNC_BODY) {
          return jsonResponse({ ok: false, error: 'payload_too_large' }, 413)
        }
        let text
        try {
          text = await request.text()
        } catch {
          return jsonResponse({ ok: false, error: 'invalid_body' }, 400)
        }
        if (text.length > MAX_SYNC_BODY) return jsonResponse({ ok: false, error: 'payload_too_large' }, 413)
        let payload
        try {
          payload = JSON.parse(text)
        } catch {
          return jsonResponse({ ok: false, error: 'invalid_json' }, 400)
        }
        if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
          return jsonResponse({ ok: false, error: 'invalid_request' }, 400)
        }
        try {
          const result = hub.sync(payload)
          return jsonResponse({ ok: true, actions: result.actions })
        } catch (error) {
          if (error instanceof TypeError) return jsonResponse({ ok: false, error: 'invalid_request' }, 400)
          log(`client sync failed: ${error instanceof Error ? error.message : String(error)}`)
          return jsonResponse({ ok: false, error: 'sync_failed' }, 500)
        }
      },
    }), 'attention-popup: client sync route')
  })

  ctx.effect(() => {
    const disposers = []
    disposers.push(ctx.on('agent/paused', (payload) => {
      controller.onPause(payload?.agent?.id, payload?.id)
    }, { global: true }))
    disposers.push(ctx.on('agent/resumed', (payload) => {
      controller.onResume(payload?.id)
    }, { global: true }))
    disposers.push(ctx.on('agent/disposed', (payload) => {
      controller.onAgentDisposed(payload?.agent?.id)
    }, { global: true }))

    return () => {
      controller.dispose()
      hub.dispose()
      for (const off of disposers) {
        try {
          if (typeof off === 'function') off()
        } catch {}
      }
    }
  }, 'attention-popup: pending-wait reminders')

  ctx.effect(() => {
    const interval = setInterval(() => hub.expire(), 2000)
    if (typeof interval?.unref === 'function') interval.unref()
    return () => clearInterval(interval)
  }, 'attention-popup: client expiry')
}
