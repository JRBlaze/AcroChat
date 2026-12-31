// Portable bundle contract plus an offline test of the executable on a clean runner.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { createServer } from 'node:net'

const json = path => JSON.parse(readFileSync(path, 'utf8'))
test('each platform ships the same version, icons, font license and instructions', () => {
  const app = json('src-tauri/tauri.conf.json')
  assert.equal(app.version, json('package.json').version)
  assert.equal(app.version, json('package-lock.json').version)
  assert.equal(app.version, json('package-lock.json').packages[''].version)
  assert.ok(readFileSync('src-tauri/Cargo.lock', 'utf8').replaceAll('\r\n', '\n').includes('name = "acrochat"\nversion = "' + app.version + '"'))
  assert.ok(readFileSync('src-tauri/Cargo.toml', 'utf8').includes('version = "' + app.version + '"'))
  assert.deepEqual(app.bundle.targets, ['nsis'])
  const mac = json('src-tauri/tauri.macos.conf.json').bundle
  const linux = json('src-tauri/tauri.linux.conf.json').bundle
  assert.equal(mac.macOS.minimumSystemVersion, '14.5')
  assert.ok(linux.linux.deb.depends.includes('libwebkit2gtk-4.1-0'))
  assert.deepEqual(mac.targets, ['app'])
  assert.deepEqual(linux.targets, ['deb', 'rpm'])
  for (const bundle of [app.bundle, mac, linux]) {
    for (const icon of bundle.icon) assert.ok(existsSync(join('src-tauri', icon)))
  }
  for (const file of ['../src/OFL.txt', '../docs/QUICK_START.md']) {
    assert.ok(app.bundle.resources[file])
    assert.ok(existsSync(join('src-tauri', file)))
  }
  const workflow = readFileSync('.github/workflows/packages.yml', 'utf8')
  for (const target of ['Windows-x64', 'Linux-x64', 'macOS-arm64', 'macOS-x64']) {
    assert.ok(workflow.includes('target: ' + target))
  }
  const updater = app.plugins.updater
  assert.deepEqual(updater.endpoints, ['https://github.com/JRBlaze/AcroChat/releases/latest/download/latest.json'])
  assert.equal(updater.requireSignedVersion, true)
  assert.ok(!updater.allowDowngrades)
  assert.match(Buffer.from(updater.pubkey, 'base64').toString(), /minisign public key/)
  // Each Mac package must run on the architecture published in the update feed.
  assert.match(workflow, /os: macos-26\s+target: macOS-arm64/)
  assert.match(workflow, /os: macos-15-intel\s+target: macOS-x64/)
  assert.ok(workflow.includes('codesign --verify --deep --strict unpacked/AcroChat.app'))
  assert.ok(workflow.includes('contents: read'))
  assert.ok(!workflow.includes('contents: write'))
})

if (process.env.ACROCHAT_BINARY) {
  test('packaged process serves the offline lobby and its local assets', { timeout: 60000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acrochat-smoke-'))
    const probe = createServer()
    await new Promise((ok, bad) => probe.once('error', bad).listen(8787, '127.0.0.1', ok))
    await new Promise(ok => probe.close(ok))
    const proc = spawn(resolve(process.env.ACROCHAT_BINARY), [], {
      env: { ...process.env, ACROCHAT_DATA_DIR: dir, WEBVIEW2_USER_DATA_FOLDER: join(dir, 'webview') },
      stdio: 'inherit',
    })
    const base = 'http://127.0.0.1:8787'
    try {
      let page
      for (let i = 0; i < 150 && !page; i++) {
        assert.equal(proc.exitCode, null)
        await pause(250)
        page = await fetch(base + '/overlay').catch(() => null)
      }
      assert.equal(page?.status, 200)
      const assets = [...(await page.text()).matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g)]
      assert.ok(assets.length >= 2)
      for (const [, path] of assets) assert.equal((await fetch(base + path)).status, 200)
      const stylesheet = assets.find(([, path]) => path.endsWith('.css'))
      const css = await (await fetch(base + stylesheet[1])).text()
      const font = css.match(/\/assets\/[^"'()\s]+\.ttf/)
      assert.ok(font)
      const fontResponse = await fetch(base + font[0])
      assert.equal(fontResponse.status, 200)
      assert.ok((await fontResponse.arrayBuffer()).byteLength > 10000)
      const events = await fetch(base + '/events', { signal: AbortSignal.timeout(5000) })
      let message = ''
      for await (const chunk of events.body) {
        message += Buffer.from(chunk).toString()
        if (message.includes('\n\n')) break
      }
      const frame = JSON.parse(message.split('\n')[0].replace(/^data:\s*/, ''))
      assert.equal(frame.view.phase, 'lobby')
      assert.equal(frame.version, 1)
      assert.equal('settings' in frame.view, false)
      assert.equal(proc.exitCode, null)
    } finally {
      proc.kill()
    }
  })
}
