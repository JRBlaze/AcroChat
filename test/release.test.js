import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { smokeExecutable } from '../.github/scripts/smoke.mjs';

async function readYaml(path) {
  return parse(await readFile(new URL(path, import.meta.url), 'utf8'));
}

test('desktop installers bundle the game and icon and select per-platform formats', async () => {
  const config = await readYaml('../electron-builder.yml');
  assert.equal(config.appId, 'com.jrblaze.acrochat');
  assert.equal(config.productName, 'AcroChat');
  assert.deepEqual(config.files, ['desktop/**/*', 'lib/**/*', 'public/**/*', 'package.json']);
  assert.deepEqual(config.extraResources, [{ from: 'build/icon.png', to: 'icon.png' }]);
  assert.deepEqual([config.win.target, config.mac.target, config.linux.target], ['nsis', 'dmg', ['AppImage', 'deb']]);
  for (const platform of [config.win, config.mac, config.linux]) {
    assert.equal(platform.icon, 'build/icon.png');
    assert.match(platform.artifactName, /\$\{version\}.*\$\{arch\}/);
  }
  assert.equal(config.nsis.perMachine, false);
  assert.equal(config.nsis.runAfterFinish, false);
  assert.equal(config.mac.identity, '-');
  assert.equal(config.mac.notarize, false);
  assert.equal(config.linux.executableName, 'acrochat');
});

test('Windows setup preserves shortcuts on manual upgrades and offers a directory choice for fresh installs', async () => {
  const { nsis } = await readYaml('../electron-builder.yml');
  // Electron-builder enables KeepShortcuts for manual setup when its directory override is off.
  assert.equal(nsis.allowToChangeInstallationDirectory, false);
  assert.equal(nsis.include, 'build/installer.nsh');
  const script = await readFile(new URL(`../${nsis.include}`, import.meta.url), 'utf8');
  assert.match(script, /!macro customPageAfterChangeDir\b[\s\S]*!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipDirectoryForUpgrade\s+!insertmacro MUI_PAGE_DIRECTORY/);
  assert.match(script, /Function SkipDirectoryForUpgrade\s+ReadRegStr \$0 SHELL_CONTEXT "\$\{INSTALL_REGISTRY_KEY\}" InstallLocation\s+\$\{If\} \$0 != ""\s+StrCpy \$INSTDIR \$0\s+Abort/);
  assert.match(script, /Function PrepareFreshInstallDirectory\s+ReadRegStr \$0 SHELL_CONTEXT "\$\{INSTALL_REGISTRY_KEY\}" InstallLocation\s+\$\{If\} \$0 == ""[\s\S]*StrCpy \$INSTDIR "\$INSTDIR\\\$\{APP_FILENAME\}"/);
  assert.match(script, /!define MUI_PAGE_CUSTOMFUNCTION_PRE PrepareFreshInstallDirectory/);
});

test('installer version metadata matches the locked package version', async () => {
  const [manifest, lock] = await Promise.all(['../package.json', '../package-lock.json'].map(async (path) =>
    JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'))));
  assert.equal(manifest.version, lock.version);
  assert.equal(manifest.version, lock.packages[''].version);
});

test('the release matrix gates native builds on coverage and uploads only smoke-tested packages', async () => {
  const workflow = await readYaml('../.github/workflows/release.yml');
  assert.deepEqual(workflow.on.push.branches, ['main']);
  assert.ok(Object.hasOwn(workflow.on, 'workflow_dispatch'));
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  const { strategy, steps } = workflow.jobs.build;
  const jobs = strategy.matrix.include;
  assert.deepEqual(jobs.map(({ runner, arch }) => [runner, arch]), [
    ['windows-2025', 'x64'], ['macos-15-intel', 'x64'], ['macos-15', 'arm64'],
    ['ubuntu-24.04', 'x64'], ['ubuntu-24.04-arm', 'arm64'],
  ]);
  assert.equal(new Set(jobs.map(({ artifact }) => artifact)).size, jobs.length);
  assert.deepEqual(jobs.flatMap(({ files }) => files.trim().split('\n')), [
    'dist/AcroChat-*-windows-x64-setup.exe',
    'dist/AcroChat-*-macos-x64.dmg',
    'dist/AcroChat-*-macos-arm64.dmg',
    'dist/AcroChat-*-linux-x86_64.AppImage',
    'dist/AcroChat-*-linux-amd64.deb',
    'dist/AcroChat-*-linux-arm64.AppImage',
    'dist/AcroChat-*-linux-arm64.deb',
  ]);
  const actions = steps.filter(({ uses }) => uses);
  assert.deepEqual(actions.map(({ uses }) => uses.split('@')[0]), [
    'actions/checkout', 'actions/setup-node', 'actions/upload-artifact',
  ]);
  for (const { uses } of actions) assert.match(uses, /@[0-9a-f]{40}$/);
  assert.equal(actions[0].with['persist-credentials'], false);
  assert.equal(actions[1].with['node-version'], 24);
  const coverage = steps.findIndex(({ run }) => run === 'npm run coverage');
  const build = steps.findIndex(({ run }) => run?.includes('electron-builder --config'));
  assert.ok(coverage >= 0 && coverage < build);
  assert.match(steps[build].run, /--publish never/);
  const smoke = steps.filter(({ run }) => run?.includes('SMOKE_SCRIPT'));
  assert.deepEqual(smoke.map(step => step.if), ["runner.os == 'Windows'", "runner.os == 'macOS'", "runner.os == 'Linux'"]);
  assert.match(smoke[0].run, /Start-Process.+ '\/S'/);
  assert.match(smoke[1].run, /hdiutil attach[\s\S]*ditto "\$mount\/AcroChat\.app" "\$install\/AcroChat\.app"\nhdiutil detach "\$mount"[\s\S]*codesign --verify --deep --strict "\$install\/AcroChat\.app"[\s\S]*node --input-type=module/);
  assert.match(smoke[2].run, /--appimage-extract/);
  assert.match(smoke[2].run, /dpkg-deb --extract/);
  assert.equal(steps.at(-1), actions.at(-1));
  assert.equal(steps.at(-1).with['if-no-files-found'], 'error');
});

const nodeCommand = (script) => [process.execPath, '--input-type=module', '-e', script];

test('packaged smoke isolates the process and checks the real server routes on an ephemeral port', async () => {
  const server = new URL('../lib/server.js', import.meta.url).href;
  const command = nodeCommand(`
    import assert from 'node:assert/strict';
    import { stat } from 'node:fs/promises';
    import { start } from '${server}';
    assert.ok(process.env.PORT > 0);
    assert.match(process.env.ACROCHAT_USER_DATA_DIR, /acrochat-smoke-/);
    assert.ok((await stat(process.env.ACROCHAT_USER_DATA_DIR)).isDirectory());
    assert.equal(process.env.TWITCH_CHAT_TOKEN, undefined);
    await start({ log() {} });
  `);
  process.env.TWITCH_CHAT_TOKEN = 'local-test-token';
  try {
    await smokeExecutable(command);
  } finally {
    delete process.env.TWITCH_CHAT_TOKEN;
  }
});

test('packaged smoke reports a missing executable and an early exit', async () => {
  await assert.rejects(smokeExecutable([]), /Pass a packaged AcroChat executable/);
  const missing = fileURLToPath(new URL('./missing-acrochat-executable', import.meta.url));
  await assert.rejects(smokeExecutable([missing]), { code: 'ENOENT' });
  await assert.rejects(smokeExecutable(nodeCommand('process.exit(9)')), /pages were ready \(9\)/);
});

test('packaged smoke times out and terminates a process with an unhealthy server', async () => {
  const command = nodeCommand(`
    import { createServer } from 'node:http';
    createServer((_request, response) => {
      response.writeHead(503).end('not ready');
    }).listen(Number(process.env.PORT), '127.0.0.1');
  `);
  await assert.rejects(smokeExecutable(command, 1_000), (error) => {
    assert.match(error.message, /smoke test timeout/);
    assert.ok(error.cause);
    return true;
  });
});
