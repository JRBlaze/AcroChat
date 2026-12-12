import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { createUpdateService } from '../desktop/update-service.js';

const latestURL = 'https://api.github.com/repos/JRBlaze/AcroChat/releases/latest';
const downloadBase = 'https://github.com/JRBlaze/AcroChat/releases/download/';
const cdn = 'https://release-assets.githubusercontent.com/acropackage';
const windowsName = 'AcroChat-1.2.3-windows-x64-setup.exe';
const content = 'verified installer bytes';
const sha256 = createHash('sha256').update(content).digest('hex');

function asset(name = windowsName, overrides = {}) {
  return {
    name,
    browser_download_url: downloadBase + 'v1.2.3/' + name,
    state: 'uploaded',
    digest: 'sha256:' + sha256,
    size: Buffer.byteLength(content),
    ...overrides,
  };
}

function release(overrides) {
  return { tag_name: 'v1.2.3', draft: false, prerelease: false, assets: [asset()], ...overrides };
}

function create(options) {
  return createUpdateService({ platform: 'win32', arch: 'x64', version: '1.1.1', ...options });
}

async function tempFolder(t) {
  const folder = await mkdtemp(join(tmpdir(), 'acrochat-update-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

test('checks the fixed GitHub release API and selects only the package for the installation', async () => {
  const platforms = [
    ['win32', 'x64', undefined, 'windows-x64-setup.exe', 'nsis'],
    ['darwin', 'arm64', undefined, 'macos-arm64.dmg', 'dmg'],
    ['darwin', 'x64', undefined, 'macos-x64.dmg', 'dmg'],
    ['linux', 'x64', 'deb', 'linux-amd64.deb', 'deb'],
    ['linux', 'arm64', 'deb', 'linux-arm64.deb', 'deb'],
    ['linux', 'x64', 'appimage', 'linux-x86_64.AppImage', 'appimage'],
    ['linux', 'arm64', 'appimage', 'linux-arm64.AppImage', 'appimage'],
  ];
  const assets = [null, ...platforms.map(([, , , suffix]) => asset('AcroChat-1.2.3-' + suffix))];
  const fetchImpl = async (url, options) => {
    assert.equal(url, latestURL);
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['X-GitHub-Api-Version'], '2022-11-28');
    assert.equal(options.signal.aborted, false);
    return Response.json(release({ assets }));
  };
  for (const [platform, arch, packageType, suffix, expectedType] of platforms) {
    const updater = create({ platform, arch, packageType, fetchImpl });
    const update = await updater.check();
    assert.equal(update.version, '1.2.3');
    assert.equal(update.name, 'AcroChat-1.2.3-' + suffix);
    assert.equal(update.packageType, expectedType);
    assert.equal(update.sha256, sha256);
    assert.equal(Object.isFrozen(update), true);
  }
});

test('rejects invalid installed versions and unsupported platform or format combinations', () => {
  assert.throws(() => create({ version: '1.01.2' }), /version is invalid/);
  assert.throws(() => create({ version: '1.1.1\n' }), /version is invalid/);
  assert.throws(() => create({ version: 1 }), /version is invalid/);
  assert.throws(() => create({ arch: 'arm64' }), /unavailable/);
  assert.throws(() => create({ platform: 'linux', packageType: 'rpm' }), /unavailable/);
});

test('only upgrades to a newer stable version, comparing each version component numerically', async () => {
  const absent = [
    null,
    release({ draft: true }),
    release({ prerelease: true }),
    release({ tag_name: null }),
    release({ tag_name: '2026' }),
    release({ tag_name: 'v1.2.3-beta.1' }),
    release({ tag_name: 'v1.0.9' }),
    release({ tag_name: 'v1.1.0' }),
    release({ tag_name: 'v0.99.99' }),
    release({ tag_name: 'v1.1.1' }),
  ];
  for (const data of absent) {
    assert.equal(await create({ fetchImpl: async () => Response.json(data) }).check(), null);
  }
  for (const version of ['1.2.2', '1.1.9', '0.99.99']) {
    assert.equal((await create({ version, fetchImpl: async () => Response.json(release()) }).check()).version, '1.2.3');
  }
  const next = '1.10.0';
  const name = 'AcroChat-' + next + '-windows-x64-setup.exe';
  const data = release({ tag_name: 'v' + next, assets: [asset(name, { browser_download_url: downloadBase + 'v' + next + '/' + name })] });
  assert.equal((await create({ version: '1.9.99', fetchImpl: async () => Response.json(data) }).check()).version, next);
});

test('an API error and missing or ambiguous packages surface actionable errors', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  await assert.rejects(create().check(), /HTTP 503/);

  for (const assets of [undefined, [], [asset(), asset()]]) {
    const updater = create({ fetchImpl: async () => Response.json(release({ assets })) });
    await assert.rejects(updater.check(), /no matching installer/);
  }
});

test('refuses a package with untrusted URL or missing integrity metadata before downloading', async () => {
  const invalid = [
    { state: 'new' },
    { browser_download_url: 'https://example.com/' + windowsName },
    { browser_download_url: downloadBase + 'v1.2.4/' + windowsName },
    { size: 1.5 },
    { size: 0 },
    { digest: null },
    { digest: 'sha256:' + 'g'.repeat(64) },
    { digest: 'sha256:' + sha256 + '\n' },
  ];
  for (const overrides of invalid) {
    const updater = create({ fetchImpl: async () => Response.json(release({ assets: [asset(windowsName, overrides)] })) });
    await assert.rejects(updater.check(), /could not be verified/);
  }
});

test('downloads to a fresh folder and verifies the bytes from GitHub and its release CDN', async (t) => {
  const tempDir = await tempFolder(t);
  const calls = [];
  const updater = create({
    tempDir,
    fetchImpl: async (url, options) => {
      calls.push([String(url), options]);
      if (url === latestURL) return Response.json(release());
      if (calls.length === 2) return Response.redirect(cdn, 302);
      return new Response(content);
    },
  });
  const update = await updater.check();
  const first = await updater.prepare(update);
  const second = await updater.prepare(update);
  assert.notEqual(first.path, second.path);
  for (const prepared of [first, second]) {
    assert.equal(dirname(dirname(prepared.path)), tempDir);
    assert.equal(basename(prepared.path), windowsName);
    assert.equal(prepared.packageType, 'nsis');
    assert.equal(await readFile(prepared.path, 'utf8'), content);
  }
  assert.deepEqual(calls.map(([url, options]) => [url, options.redirect]), [
    [latestURL, 'error'], [update.url, 'manual'], [cdn, 'error'], [update.url, 'manual'],
  ]);
  assert.equal(calls[1][1].signal, calls[2][1].signal);
  await assert.rejects(updater.prepare({ ...update }), /Check for this AcroChat update/);
});

test('rejects unexpected redirects and missing installer responses without writing a package', async (t) => {
  const tempDir = await tempFolder(t);
  const invalid = [
    ['no redirect destination', new Response(null, { status: 302 }), /unexpected location/],
    ['insecure CDN', Response.redirect(cdn.replace('https:', 'http:'), 302), /unexpected location/],
    ['different origin', Response.redirect('https://bad.example/package', 302), /unexpected location/],
    ['username', new Response(null, { status: 302, headers: { location: cdn.replace('//', '//name@') } }), /unexpected location/],
    ['password', new Response(null, { status: 302, headers: { location: cdn.replace('//', '//:pass@') } }), /unexpected location/],
    ['HTTP error', new Response(null, { status: 404 }), /Could not download/],
    ['empty response', new Response(null), /Could not download/],
  ];
  for (const [caseName, response, failure] of invalid) {
    const fetchImpl = async (url) => {
      if (url === latestURL) return Response.json(release());
      assert.equal(url, downloadBase + 'v1.2.3/' + windowsName, caseName);
      return response;
    };
    const updater = create({ tempDir, fetchImpl });
    await assert.rejects(updater.prepare(await updater.check()), failure, caseName);
    assert.deepEqual(await readdir(tempDir), []);
  }
});

test('short, oversized or modified update downloads are removed and can be retried', async (t) => {
  const tempDir = await tempFolder(t);
  const failedBodies = [
    ['a', /wrong size/],
    [content + 'more', /wrong size/],
    ['!'.repeat(content.length), /failed its checksum/],
  ];
  let body;
  const updater = create({
    tempDir,
    fetchImpl: async (url) => (url === latestURL ? Response.json(release()) : new Response(body)),
  });
  const update = await updater.check();
  for (const [badContent, error] of failedBodies) {
    body = badContent;
    await assert.rejects(updater.prepare(update), error);
    assert.deepEqual(await readdir(tempDir), []);
  }
  body = content;
  assert.equal(await readFile((await updater.prepare(update)).path, 'utf8'), content);
});
