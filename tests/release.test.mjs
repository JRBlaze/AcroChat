import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, appendFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { assets, digest, prepare, sign } from '../tools/prepare-release.mjs'

test('update feed maps every installer to its own versioned GitHub URL and signature', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'acro-release-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const out = join(root, 'release')
  const version = '1.20.3'
  assert.throws(() => assets('1.20.4-rc.1'), /stable/)
  for (const [runner, name] of assets(version)) {
    const dir = join(root, runner)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, name)
    writeFileSync(file, name)
    appendFileSync(join(dir, runner + '.sha256'), digest(file) + '  ' + name + '\r\n')
  }
  prepare(root, out, version, (f, v) => v + ' ' + basename(f))
  const manifest = JSON.parse(readFileSync(join(out, 'latest.json'), 'utf8'))
  assert.equal(manifest.version, version)
  const expected = {
    'windows-x86_64': 'AcroChat_1.20.3_x64-setup.exe',
    'darwin-x86_64': 'AcroChat_1.20.3_x86_64.app.tar.gz',
    'darwin-aarch64': 'AcroChat_1.20.3_arm64.app.tar.gz',
    'linux-x86_64-deb': 'AcroChat_1.20.3_amd64.deb',
    'linux-x86_64-rpm': 'AcroChat-1.20.3-1.x86_64.rpm',
  }
  assert.equal(Object.keys(manifest.platforms).length, 5)
  for (const [target, name] of Object.entries(expected)) {
    assert.deepEqual(manifest.platforms[target], {
      url: 'https://github.com/JRBlaze/AcroChat/releases/download/v1.20.3/' + name,
      signature: version + ' ' + name,
    })
  }
  const lines = readFileSync(join(out, 'SHA256SUMS.txt'), 'utf8').trim().split('\n')
  assert.equal(lines.length, 9)
  for (const line of lines) {
    const [sha, name] = line.split('  ')
    assert.equal(sha, digest(join(out, name)))
  }
  assert.throws(() => prepare(root, out, version), /new output/)
  assert.throws(() => prepare(root, join(root, 'empty'), version, () => ''), /No signature/)
  appendFileSync(join(root, 'Linux-x64', expected['linux-x86_64-rpm']), 'changed')
  assert.throws(() => prepare(root, join(root, 'bad'), version), /Checksum mismatch/)
})
test('no fallback to an unsigned update when the signing key is missing', () => {
  const saved = process.env
  try {
    process.env = { ...saved, TAURI_SIGNING_PRIVATE_KEY: '', TAURI_SIGNING_PRIVATE_KEY_PATH: '' }
    assert.throws(() => sign('missing', '1.2.0'), /signing key/)
  } finally {
    process.env = saved
  }
})
