import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { desktopPackage, installDesktopUpdate } from '../desktop/update-platform.js';

const image = Buffer.from('7f454c460201010041490200', 'hex');

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), 'acrochat-update-platform-'));
  t.after(async () => {
    const { rm } = await import('node:fs/promises');
    await rm(directory, { recursive: true, force: true });
  });
  const calls = [];
  let error = '';
  const electron = {
    app: { quit() { calls.push(['quit']); } },
    shell: {
      async openPath(path) { calls.push(['open', path]); return error; },
      showItemInFolder(path) { calls.push(['show', path]); },
    },
  };
  const path = join(directory, 'verified.package');
  await writeFile(path, image);
  const prepared = { path, size: image.length, sha256: createHash('sha256').update(image).digest('hex') };
  return { directory, electron, calls, prepared, failOpen() { error = 'No associated application'; } };
}

test('selects the installed platform package and excludes source and extracted AppImage launches', async (t) => {
  const { directory } = await setup(t);
  const resourcesPath = directory;
  for (const [platform, arch, env, expected] of [
    ['win32', 'x64', {}, 'nsis'],
    ['win32', 'arm64', {}, null],
    ['darwin', 'x64', {}, 'dmg'],
    ['darwin', 'arm64', {}, 'dmg'],
    ['freebsd', 'x64', {}, null],
    ['linux', 'ia32', {}, null],
    ['linux', 'x64', {}, null],
    ['linux', 'x64', { APPIMAGE: 'relative.AppImage' }, null],
    ['linux', 'arm64', { APPIMAGE: join(directory, 'AppRun'), APPDIR: directory }, null],
    ['linux', 'x64', { APPIMAGE: join(directory, 'custom name') }, 'appimage'],
    ['linux', 'arm64', { APPIMAGE: join(directory, 'AcroChat.AppImage'), APPDIR: directory }, 'appimage'],
  ]) assert.equal(desktopPackage({ platform, arch, env, resourcesPath }), expected);

  const marker = join(directory, 'package-type');
  await writeFile(marker, 'rpm');
  assert.equal(desktopPackage({ platform: 'linux', arch: 'x64', env: {}, resourcesPath }), null);
  await writeFile(marker, 'deb\n');
  assert.equal(desktopPackage({ platform: 'linux', arch: 'arm64', env: {}, resourcesPath }), 'deb');
});

test('opens only verified native installers and closes AcroChat for NSIS and DMG handoff', async (t) => {
  const { electron, calls, prepared, failOpen } = await setup(t);
  for (const packageType of ['nsis', 'dmg', 'deb']) {
    assert.equal(await installDesktopUpdate(electron, { ...prepared, packageType }, {}), undefined);
  }
  assert.deepEqual(calls.splice(0), [
    ['open', prepared.path], ['quit'],
    ['open', prepared.path], ['quit'],
    ['open', prepared.path],
  ]);
  await assert.rejects(installDesktopUpdate(electron, { ...prepared, packageType: 'nsis', size: 1 }, {}), /verification/);
  await assert.rejects(installDesktopUpdate(electron, { ...prepared, packageType: 'dmg', sha256: 'different' }, {}), /verification/);
  assert.deepEqual(calls, []);

  failOpen();
  await assert.rejects(installDesktopUpdate(electron, { ...prepared, packageType: 'dmg' }, {}), /could not open/i);
  assert.match(await installDesktopUpdate(electron, { ...prepared, packageType: 'deb' }, {}), /package.*folder/i);
  assert.deepEqual(calls, [['open', prepared.path], ['open', prepared.path], ['show', prepared.path]]);
});

test('AppImage replaces the verified package at the existing path and retains the old image on verification failure', async (t) => {
  const { directory, electron, calls, prepared } = await setup(t);
  const existing = join(directory, 'my launcher.AppImage');
  const previous = Buffer.concat([image, Buffer.from('previous')]);
  await writeFile(existing, previous, { mode: 0o755 });
  const appImage = process.platform === 'win32' ? existing : join(directory, 'acrochat-link');
  if (appImage !== existing) await symlink(existing, appImage);
  const permissions = (await stat(existing)).mode;

  await assert.rejects(installDesktopUpdate(electron, { ...prepared, packageType: 'appimage', sha256: 'incorrect' }, { appImage }), /verification/);
  assert.deepEqual(await readFile(existing), previous);
  assert.match(await installDesktopUpdate(electron, { ...prepared, packageType: 'appimage' }, { appImage }), /reopen AcroChat/);
  assert.deepEqual(await readFile(appImage), image);
  assert.equal((await stat(existing)).mode, permissions);
  assert.deepEqual(calls, []);
  assert.equal((await readdir(directory)).some(name => name.startsWith('.acrochat-update-')), false);
});

test('AppImage update refuses to replace an extracted launcher or an unrelated file', async (t) => {
  const { directory, electron, prepared } = await setup(t);
  const appImage = resolve(directory, 'AppRun');
  await writeFile(appImage, '#!/bin/sh');
  await assert.rejects(installDesktopUpdate(electron, { ...prepared, packageType: 'appimage' }, { appImage }), /running AppImage/);
  assert.equal(await readFile(appImage, 'utf8'), '#!/bin/sh');
});
