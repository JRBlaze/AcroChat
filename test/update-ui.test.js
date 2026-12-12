import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installUpdateMenu } from '../desktop/update-ui.js';

const version = '1.1.1';
const available = { version: '1.2.0', packageType: 'nsis' };

function fixture({ platform = 'win32', window = true, responses = [], check, prepare, install } = {}) {
  const calls = [];
  const dialogs = [];
  const errors = [];
  const progress = [];
  let destroyed = false;
  let menu;
  const owner = {
    setProgressBar(value) { progress.push(value); },
    isDestroyed() { return destroyed; },
  };
  const electron = {
    Menu: {
      buildFromTemplate(template) { return template; },
      setApplicationMenu(template) { menu = template; },
    },
    dialog: {
      async showMessageBox(...args) {
        dialogs.push(args);
        return { response: responses.shift() ?? 0 };
      },
      showErrorBox(...args) { errors.push(args); },
    },
  };
  installUpdateMenu(electron, {
    platform,
    version,
    getWindow: () => window ? owner : null,
    check: async () => {
      calls.push(['check']);
      return check ? check() : available;
    },
    prepare: async (update) => {
      calls.push(['prepare', update]);
      return prepare ? prepare(update) : { ...update, path: './verified-update' };
    },
    install: async (update) => {
      calls.push(['install', update]);
      return install?.(update);
    },
  });
  const action = menu.find(({ role }) => role === 'help').submenu[0];
  return {
    action, calls, dialogs, errors, progress, menu, owner,
    click: () => action.click(action),
    destroyWindow: () => { destroyed = true; },
  };
}

test('native Help menu adds an update check alongside standard menu roles', () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const { menu, action } = fixture({ platform });
    const roles = ['fileMenu', 'editMenu', 'viewMenu', 'windowMenu', 'help'];
    if (platform === 'darwin') roles.unshift('appMenu');
    assert.deepEqual(menu.map(({ role }) => role), roles);
    assert.equal(action.label, 'Check for Updates…');
    assert.equal(action.accelerator, 'CmdOrCtrl+Shift+U');
  }
});

test('checking updates reports the installed version and suppresses repeated checks', async () => {
  const pending = Promise.withResolvers();
  const { action, calls, click, dialogs, errors, owner, progress } = fixture({ check: () => pending.promise });
  const firstCheck = click();
  assert.equal(action.enabled, false);
  await click();
  assert.deepEqual(calls, [['check']]);
  pending.resolve(null);
  await firstCheck;
  assert.equal(action.enabled, true);
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0][0], owner);
  assert.match(dialogs[0][1].message, /up to date/i);
  assert.match(dialogs[0][1].detail, /1\.1\.1/);
  assert.deepEqual(progress, [2, -1]);
  assert.deepEqual(errors, []);
});

test('declining an available update does not download or open it', async () => {
  const { calls, click, dialogs } = fixture({ responses: [1] });
  await click();
  assert.deepEqual(calls, [['check']]);
  const options = dialogs[0][1];
  assert.match(options.message, /1\.2\.0/);
  assert.match(options.detail, /Finish your game before updating/);
  assert.match(options.detail, /Windows installer/);
  assert.equal(options.buttons[0], 'Download and Install');
  assert.equal(options.defaultId, 1);
  assert.equal(options.cancelId, 1);
});

test('an approved update is prepared before it is handed off for platform installation', async () => {
  const descriptions = [
    ['nsis', /Windows installer/, undefined],
    ['dmg', /Applications/, undefined],
    ['deb', /package installer/, 'Open the verified package with your package installer.'],
    ['appimage', /close and reopen AcroChat/, 'Update saved. Close and reopen AcroChat.'],
  ];
  for (const [packageType, instructions, notice] of descriptions) {
    const update = { ...available, packageType };
    const { click, calls, dialogs, errors, progress } = fixture({ check: () => update, install: () => notice });
    await click();
    assert.match(dialogs[0][1].detail, instructions);
    assert.deepEqual(calls, [['check'], ['prepare', update], ['install', { ...update, path: './verified-update' }]]);
    assert.deepEqual(progress, [2, -1, 2, -1]);
    assert.equal(dialogs.length, notice ? 2 : 1);
    if (notice) assert.equal(dialogs[1][1].detail, notice);
    assert.deepEqual(errors, []);
  }
});

test('checking works in the Mac application menu without an open window', async () => {
  const { click, dialogs, progress } = fixture({ platform: 'darwin', window: false, check: () => null });
  await click();
  assert.equal(dialogs[0].length, 1);
  assert.match(dialogs[0][0].message, /up to date/i);
  assert.deepEqual(progress, []);
});

test('the update check avoids using a window that closes during the request', async () => {
  const pending = Promise.withResolvers();
  const { click, destroyWindow, dialogs, progress } = fixture({ check: () => pending.promise });
  const checking = click();
  destroyWindow();
  pending.resolve(null);
  await checking;
  assert.equal(dialogs[0].length, 1);
  assert.deepEqual(progress, [2]);
});

test('network, verification, and installer failures tell the user the failed step and allow retry', async () => {
  for (const [step, message, expected] of [
    ['check', /could not check for updates/i, ['check']],
    ['prepare', /could not download or verify/i, ['check', 'prepare']],
    ['install', /could not open the update/i, ['check', 'prepare', 'install']],
  ]) {
    const options = { [step]: () => { throw new Error('Technical details'); } };
    const { action, click, calls, errors, progress } = fixture(options);
    await click();
    assert.deepEqual(calls.map(([name]) => name), expected);
    assert.equal(errors.length, 1);
    assert.match(errors[0][1], message);
    assert.doesNotMatch(errors[0][1], /Technical details/);
    assert.equal(progress.at(-1), -1);
    assert.equal(action.enabled, true);
  }
});
