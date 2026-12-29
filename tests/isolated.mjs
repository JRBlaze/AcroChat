// Native Windows test harness. Keep WebView2 and the app database in a new profile.
import { chromium } from 'playwright'
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'

export function isolated(suite) {
  const root = resolve('evidence', suite)
  const dir = resolve(root, 'session-' + Date.now())
  mkdirSync(dir, { recursive: true })
  const binary = resolve(process.argv[2] || 'src-tauri/target/release/acrochat.exe')
  async function boot(test) {
    // Never attach to a pre-existing debugging session or browser source.
    if (suite !== 'recovery') {
      const check = createServer()
      await new Promise((ok, bad) => check.on('error', bad).listen(8787, '127.0.0.1', ok))
      await new Promise((ok) => check.close(ok))
    }
    const probe = createServer()
    await new Promise((ok, bad) => probe.on('error', bad).listen(0, '127.0.0.1', ok))
    const port = probe.address().port
    await new Promise((ok) => probe.close(ok))
    const child = spawn(binary, [], {
      windowsHide: true,
      env: {
        ...process.env,
        ACROCHAT_DATA_DIR: dir,
        WEBVIEW2_USER_DATA_FOLDER: resolve(dir, 'webview'),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
          `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
      },
    })
    let connection
    try {
      for (let i = 0; i < 60 && !connection; i++) {
        await pause(200)
        try {
          connection = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 1500 })
        } catch {}
      }
      assert(connection)
      const ctx = connection.contexts()[0]
      const page = ctx.pages()[0] ?? (await ctx.waitForEvent('page', { timeout: 4000 }))
      page.setDefaultTimeout(5500)
      await page.waitForSelector('.shell')
      const click = async (name) => {
        await page.getByRole('button', { name, exact: true }).first().click()
        await pause(100)
      }
      try {
        await test(page, click)
      } catch (e) {
        console.error((await page.locator('body').innerText()).slice(0, 620))
        throw e
      }
    } finally {
      await connection?.close()
      try {
        execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            resolve('tests/native.ps1'),
            child.pid.toString(),
            'close',
          ],
          { windowsHide: true, timeout: 10000 },
        )
      } finally {
        if (child.exitCode === null) child.kill()
      }
    }
  }
  return { root, boot }
}
