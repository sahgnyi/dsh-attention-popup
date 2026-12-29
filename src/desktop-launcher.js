import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

/**
 * Focuses the running Desktop app by starting the same executable again.
 * DSH's single-instance handler restores and focuses the existing window,
 * including a window hidden in the tray. ELECTRON_RUN_AS_NODE must not leak
 * into this launch or the executable would start as Node instead of the app.
 */
export function createDesktopLauncher({
  executable,
  platform = process.platform,
  env = process.env,
  spawnImpl = spawn,
  existsSyncImpl = existsSync,
  log = () => {},
}) {
  return function openDsh() {
    if (platform !== 'win32' || typeof executable !== 'string' || executable.length === 0) return false
    if (!existsSyncImpl(executable)) return false

    const cleanEnv = { ...env }
    delete cleanEnv.ELECTRON_RUN_AS_NODE

    try {
      const child = spawnImpl(executable, [], {
        detached: true,
        stdio: 'ignore',
        env: cleanEnv,
        windowsHide: false,
      })
      if (child && typeof child.once === 'function') {
        child.once('error', (error) => {
          log(`could not launch DeepSeek Harness: ${error instanceof Error ? error.message : String(error)}`)
        })
      }
      if (child && typeof child.unref === 'function') child.unref()
      return true
    } catch (error) {
      log(`could not launch DeepSeek Harness: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }
}
