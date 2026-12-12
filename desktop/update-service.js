import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const RELEASE_REPO = 'JRBlaze/AcroChat';
const LATEST_RELEASE = 'https://api.github.com/repos/' + RELEASE_REPO + '/releases/latest';
const RELEASE_DOWNLOAD = 'https://github.com/' + RELEASE_REPO + '/releases/download/';
const ASSET_ORIGIN = 'https://release-assets.githubusercontent.com';
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const DEFAULT_FORMATS = { win32: 'nsis', darwin: 'dmg' };
const ASSET_SUFFIXES = new Map([
  ['win32:x64:nsis', 'windows-x64-setup.exe'],
  ['darwin:x64:dmg', 'macos-x64.dmg'],
  ['darwin:arm64:dmg', 'macos-arm64.dmg'],
  ['linux:x64:appimage', 'linux-x86_64.AppImage'],
  ['linux:arm64:appimage', 'linux-arm64.AppImage'],
  ['linux:x64:deb', 'linux-amd64.deb'],
  ['linux:arm64:deb', 'linux-arm64.deb'],
]);

function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = VERSION_PATTERN.exec(value);
  return match ? match.slice(1).map(BigInt) : null;
}

function isNewer(candidate, current) {
  for (let index = 0; index < current.length; index += 1) {
    if (candidate[index] !== current[index]) return candidate[index] > current[index];
  }
  return false;
}

export function createUpdateService({
  version, platform, arch, packageType = DEFAULT_FORMATS[platform],
  fetchImpl = globalThis.fetch, tempDir = tmpdir(),
}) {
  const current = parseVersion(version);
  if (!current) throw new Error('The installed AcroChat version is invalid.');
  const suffix = ASSET_SUFFIXES.get(platform + ':' + arch + ':' + packageType);
  if (!suffix) throw new Error('In-app updates are unavailable for this installation.');

  const checked = new WeakSet();

  async function check() {
    const response = await fetchImpl(LATEST_RELEASE, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'AcroChat',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error('Could not check for updates. GitHub returned HTTP ' + response.status + '.');

    const release = await response.json();
    if (release?.draft !== false || release.prerelease !== false) return null;
    const tag = release.tag_name;
    if (typeof tag !== 'string' || !tag.startsWith('v')) return null;
    const updateVersion = tag.slice(1);
    const candidate = parseVersion(updateVersion);
    if (!candidate || !isNewer(candidate, current)) return null;

    const name = 'AcroChat-' + updateVersion + '-' + suffix;
    const url = RELEASE_DOWNLOAD + tag + '/' + name;
    const assets = Array.isArray(release.assets) ? release.assets.filter(asset => asset?.name === name) : [];
    if (assets.length !== 1) throw new Error('This AcroChat update has no matching installer for your system.');
    const [asset] = assets;
    if (
      asset.state !== 'uploaded' ||
      asset.browser_download_url !== url ||
      !Number.isSafeInteger(asset.size) ||
      asset.size <= 0 ||
      typeof asset.digest !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/u.test(asset.digest)
    ) {
      throw new Error('This AcroChat installer could not be verified.');
    }

    const update = Object.freeze({ version: updateVersion, name, url, size: asset.size, sha256: asset.digest.slice(7), packageType });
    checked.add(update);
    return update;
  }

  async function prepare(update) {
    if (!checked.has(update)) throw new Error('Check for this AcroChat update before downloading it.');
    const signal = AbortSignal.timeout(10 * 60_000);
    let response = await fetchImpl(update.url, { redirect: 'manual', signal });
    if (response.status === 302) {
      const location = response.headers.get('location');
      const destination = URL.canParse(location) ? new URL(location) : null;
      if (destination?.origin !== ASSET_ORIGIN || destination.username || destination.password) {
        throw new Error('GitHub returned an unexpected location for the AcroChat download.');
      }
      response = await fetchImpl(destination, { redirect: 'error', signal });
    }
    if (!response.ok || !response.body) throw new Error('Could not download the AcroChat installer.');

    const directory = await mkdtemp(join(tempDir, 'acrochat-update-'));
    const path = join(directory, update.name);
    try {
      let size = 0;
      const hash = createHash('sha256');
      const verify = new Transform({
        transform(chunk, _encoding, done) {
          size += chunk.length;
          if (size > update.size) {
            done(new Error('The downloaded AcroChat installer has the wrong size.'));
            return;
          }
          hash.update(chunk);
          done(null, chunk);
        },
      });
      await pipeline(response.body, verify, createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal });
      if (size !== update.size) throw new Error('The downloaded AcroChat installer has the wrong size.');
      if (hash.digest('hex') !== update.sha256) throw new Error('The downloaded AcroChat installer failed its checksum.');
      return { ...update, path };
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  return { check, prepare };
}
