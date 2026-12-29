// Run locally after verifying the native build. The CI runners never need signing credentials.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const digest = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
export function assets(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))
    throw Error('Expected a stable version')
  const base = 'AcroChat_' + version
  return [
    ['Windows-x64', base + '_x64-setup.exe', 'windows-x86_64'],
    ['Windows-x64', base + '_x64-portable.zip'],
    ['macOS-arm64', base + '_arm64.dmg'],
    ['macOS-arm64', base + '_arm64.app.tar.gz', 'darwin-aarch64'],
    ['macOS-x64', base + '_x86_64.dmg'],
    ['macOS-x64', base + '_x86_64.app.tar.gz', 'darwin-x86_64'],
    ['Linux-x64', base + '_amd64.deb', 'linux-x86_64-deb'],
    ['Linux-x64', 'AcroChat-' + version + '-1.x86_64.rpm', 'linux-x86_64-rpm'],
  ]
}

export function sign(file, version) {
  if (!process.env.TAURI_SIGNING_PRIVATE_KEY && !process.env.TAURI_SIGNING_PRIVATE_KEY_PATH)
    throw Error('Provide a signing key through the Tauri signing environment')
  execFileSync(
    process.execPath,
    ['node_modules/@tauri-apps/cli/tauri.js', 'signer', 'sign', '--app-version', version, resolve(file)],
    { stdio: 'ignore' },
  )
  const signature = readFileSync(file + '.sig', 'utf8').trim()
  unlinkSync(file + '.sig')
  return signature
}

export function prepare(root, out, version, signer = sign) {
  const files = assets(version)
  const platforms = {}
  if (existsSync(out)) throw Error('Choose a new output directory')
  for (const [runner, name] of files) {
    const hashes = readFileSync(join(root, runner, runner + '.sha256'), 'utf8').split(/\r?\n/)
    if (!hashes.includes(digest(join(root, runner, name)) + '  ' + name))
      throw Error('Checksum mismatch for ' + name)
  }
  mkdirSync(out, { recursive: true })
  const sums = []
  for (const [runner, name, platform] of files) {
    const file = join(out, name)
    copyFileSync(join(root, runner, name), file)
    sums.push(digest(file) + '  ' + name)
    if (!platform) continue
    const signature = signer(file, version)
    if (!signature) throw Error('No signature for ' + name)
    platforms[platform] = {
      url: 'https://github.com/JRBlaze/AcroChat/releases/download/v' + version + '/' + name,
      signature,
    }
  }
  const manifest = join(out, 'latest.json')
  writeFileSync(manifest, JSON.stringify({ version, platforms }, null, 2) + '\n')
  sums.push(digest(manifest) + '  latest.json')
  writeFileSync(join(out, 'SHA256SUMS.txt'), sums.sort().join('\n') + '\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , root, out] = process.argv
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  prepare(root, out, version)
}
