import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { launchDesktop } from '../desktop/main.js';

const HOME = 'http://127.0.0.1:48788/';
const OVERLAY = new URL('overlay', HOME).href;
const TWITCH_CODE = 'https://www.twitch.tv/activate?user_code=ABC123';
const TWITCH_CONSOLE = 'https://dev.twitch.tv/console/apps';

function event(url) {
  return { url, prevented: false, preventDefault() { this.prevented = true; } };
}

function fixture({ lock = true, isPackaged = false, startError, closeError, ready, startGate, closeGate } = {}) {
  const calls = [];
  const windows = [];
  const errors = [];
  const launches = [];
  const updateDialogs = [];
  const dialogResponses = [];
  const quitting = [];
  let menu;
  const app = new EventEmitter();
  Object.assign(app, {
    isPackaged,
    getVersion() { return '1.1.1'; },
    requestSingleInstanceLock() { calls.push(['lock']); return lock; },
    setAppUserModelId(id) { calls.push(['appId', id]); },
    setPath(key, path) { calls.push(['setPath', key, path]); },
    whenReady() { return ready ?? Promise.resolve(); },
    quit() {
      const e = event();
      quitting.push(e);
      this.emit('before-quit', e);
    },
  });

  let failedLink;
  let failedLoad;
  const runtime = {
    app,
    dialog: {
      showErrorBox: (...error) => errors.push(error),
      async showMessageBox(...args) {
        updateDialogs.push(args.at(-1));
        return { response: dialogResponses.shift() ?? 0 };
      },
    },
    Menu: {
      buildFromTemplate(template) { return template; },
      setApplicationMenu(template) { menu = template; },
    },
    shell: {
      async openPath(path) { launches.push(path); return ''; },
      async openExternal(url) {
        launches.push(url);
        if (failedLink === url) throw new Error('No browser');
      },
    },
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super();
        windows.push(this);
        this.options = options;
        this.minimized = false;
        this.webContents = new EventEmitter();
        this.webContents.setWindowOpenHandler = (open) => { this.open = open; };
        this.webContents.session = {
          setPermissionCheckHandler: (check) => { this.checkPermission = check; },
          setPermissionRequestHandler: (request) => { this.requestPermission = request; },
        };
      }

      isMinimized() { return this.minimized; }
      restore() { this.minimized = false; calls.push(['restore']); }
      focus() { calls.push(['focus']); }
      show() { calls.push(['show']); }
      setProgressBar(progress) { calls.push(['progress', progress]); }
      isDestroyed() { return false; }

      async loadURL(url) {
        calls.push(['load', url]);
        if (failedLoad) throw new Error('Renderer unavailable');
      }
    },
  };

  function launch(options = {}) {
    return launchDesktop(runtime, {
      async startServer({ port }) {
        calls.push(['start', port]);
        await startGate;
        if (startError) throw startError;
        return {
          server: { address: () => ({ port: 48788 }) },
          async close() {
            calls.push(['close']);
            await closeGate;
            if (closeError) throw closeError;
          },
        };
      },
      env: {},
      platform: 'linux',
      ...options,
    });
  }

  return {
    app, launch, calls, errors, launches, windows, quitting,
    updateDialogs, dialogResponses, getMenu: () => menu,
    failLink: (url) => { failedLink = url; },
    failLoad: () => { failedLoad = true; },
  };
}

test('Windows starts a sandboxed control room, restores the primary instance, and closes the server once', async () => {
  const pendingClose = Promise.withResolvers();
  const { app, calls, launch, windows, quitting } = fixture({ closeGate: pendingClose.promise });
  const ready = launch({ platform: 'win32' });
  app.emit('second-instance');
  app.emit('activate');
  await ready;
  assert.deepEqual(calls, [
    ['lock'], ['appId', 'com.jrblaze.acrochat'], ['start', 4173], ['load', HOME],
  ]);
  assert.equal(windows.length, 1);
  const [window] = windows;
  assert.equal(window.options.title, 'AcroChat');
  assert.equal(window.options.show, false);
  assert.equal(basename(window.options.icon), 'icon.png');
  assert.deepEqual(window.options.webPreferences, { sandbox: true, contextIsolation: true, nodeIntegration: false });
  window.emit('ready-to-show');
  app.emit('second-instance');
  window.minimized = true;
  app.emit('second-instance');
  app.emit('activate');
  assert.equal(windows.length, 1);
  assert.deepEqual(calls.slice(-4), [['show'], ['focus'], ['restore'], ['focus']]);
  window.emit('closed');
  app.emit('window-all-closed');
  app.quit();
  await setImmediate();
  assert.deepEqual(quitting.map(({ prevented }) => prevented), [true, true]);
  assert.deepEqual(calls.filter(([name]) => name === 'close'), [['close']]);
  pendingClose.resolve();
  await setImmediate();
  assert.deepEqual(quitting.map(({ prevented }) => prevented), [true, true, false]);
});

test('packaged startup isolates smoke user data and opens only approved links in the system browser', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'acrochat-desktop-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const profile = join(dir, 'desktop-test');
  const { launch, calls, launches, app, windows, failLink, errors } = fixture({ isPackaged: true });
  await launch({ env: { PORT: '0', ACROCHAT_USER_DATA_DIR: profile }, resourcesPath: dir });
  assert.equal(existsSync(profile), true);
  assert.deepEqual(calls.slice(0, 3), [['setPath', 'userData', profile], ['lock'], ['start', '0']]);
  const [window] = windows;
  assert.equal(window.options.icon, join(dir, 'icon.png'));
  assert.equal(window.checkPermission(), false);
  window.requestPermission({}, 'notifications', (allow) => assert.equal(allow, false));

  for (const url of [
    OVERLAY, TWITCH_CODE, TWITCH_CONSOLE, 'about:blank', 'not a URL', 'http://www.twitch.tv/activate',
    'https://www.twitch.tv.example.invalid/activate', 'https://login@www.twitch.tv/activate',
    'https://:password@www.twitch.tv/activate', 'https://www.twitch.tv:444/activate', HOME + 'api/state',
    'http://127.0.0.1:4173/overlay', 'https://www.twitch.tv/another-page',
  ]) assert.deepEqual(window.open({ url }), { action: 'deny' });
  assert.deepEqual(launches, [OVERLAY, TWITCH_CODE]);

  for (const type of ['will-navigate', 'will-redirect']) {
    const home = event(HOME);
    window.webContents.emit(type, home);
    assert.equal(home.prevented, false);
    const away = event(TWITCH_CODE);
    window.webContents.emit(type, away);
    assert.equal(away.prevented, true);
  }
  const consoleNavigation = event(TWITCH_CONSOLE);
  window.webContents.emit('will-navigate', consoleNavigation);
  assert.equal(consoleNavigation.prevented, true);
  assert.deepEqual(launches, [OVERLAY, TWITCH_CODE, TWITCH_CODE]);
  failLink(TWITCH_CODE);
  assert.deepEqual(window.open({ url: TWITCH_CODE }), { action: 'deny' });
  await setImmediate();
  assert.match(errors.at(-1)[0], /browser/);
  app.quit();
  await setImmediate();
});

test('macOS keeps the server alive after closing the last window and reopens it on activation', async () => {
  const { app, launch, windows, calls, quitting, failLoad, errors } = fixture();
  await launch({ platform: 'darwin' });
  windows[0].emit('closed');
  app.emit('window-all-closed');
  app.emit('second-instance');
  assert.equal(quitting.length, 0);
  app.emit('activate');
  await setImmediate();
  assert.equal(windows.length, 2);
  assert.equal(calls.filter(([name]) => name === 'start').length, 1);

  windows[1].emit('closed');
  failLoad();
  app.emit('activate');
  await setImmediate();
  assert.equal(windows.length, 3);
  assert.match(errors.at(-1)[1], /could not open the control room/);
  assert.deepEqual(quitting.map(({ prevented }) => prevented), [true, false]);
  assert.deepEqual(calls.filter(([name]) => name === 'close'), [['close']]);
});

test('another instance and a bad user data path exit without starting a server', async (t) => {
  const existing = fixture({ lock: false });
  assert.equal(existing.launch(), undefined);
  assert.deepEqual(existing.calls, [['lock']]);
  assert.deepEqual(existing.quitting.map(({ prevented }) => prevented), [false]);
  const dir = mkdtempSync(join(tmpdir(), 'acrochat-desktop-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'test-file');
  writeFileSync(file, '');
  const invalid = fixture();
  assert.equal(invalid.launch({ env: { ACROCHAT_USER_DATA_DIR: file } }), undefined);
  assert.equal(invalid.calls.length, 0);
  assert.match(invalid.errors[0][1], /could not open the control room/);
  assert.deepEqual(invalid.quitting.map(({ prevented }) => prevented), [false]);
});

test('desktop diagnoses a port collision and still exits after a server close error', async () => {
  const occupied = fixture({ startError: Object.assign(new Error('occupied by test'), { code: 'EADDRINUSE' }) });
  await occupied.launch({ env: { PORT: '5000' } });
  await setImmediate();
  assert.match(occupied.errors[0][1], /Port 5000 is already in use/);
  assert.equal(occupied.windows.length, 0);
  assert.deepEqual(occupied.quitting.map(({ prevented }) => prevented), [true, false]);

  const failure = fixture({ closeError: new Error('server close failed') });
  await failure.launch();
  failure.app.quit();
  await setImmediate();
  assert.match(failure.errors[0][0], /could not shut down cleanly/);
  assert.deepEqual(failure.quitting.map(({ prevented }) => prevented), [true, false]);
});

test('a quit during startup waits for the result and never creates a late window', async () => {
  for (const startError of [undefined, new Error('cancelled startup')]) {
    const startup = Promise.withResolvers();
    const { app, calls, errors, launch, windows, quitting } = fixture({ startGate: startup.promise, startError });
    const ready = launch();
    await setImmediate();
    app.quit();
    startup.resolve();
    await ready;
    app.emit('activate');
    await setImmediate();
    assert.equal(errors.length, 0);
    assert.equal(windows.length, 0);
    assert.deepEqual(calls.filter(([name]) => name === 'close'), startError ? [] : [['close']]);
    assert.deepEqual(quitting.map(({ prevented }) => prevented), [true, false]);
  }
});

test('the packaged Windows menu installs updates and shuts down the game through its normal quit handler', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'acrochat-update-menu-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const path = join(directory, 'AcroChat-1.2.0-windows-x64-setup.exe');
  const binary = 'test installer';
  writeFileSync(path, binary);
  const update = { name: basename(path), version: '1.2.0', packageType: 'nsis' };
  const { launch, windows, launches, updateDialogs, dialogResponses, getMenu, quitting, calls } = fixture({ isPackaged: true });
  await launch({
    platform: 'win32',
    arch: 'x64',
    resourcesPath: directory,
    createUpdater(options) {
      assert.deepEqual(options, { version: '1.1.1', platform: 'win32', arch: 'x64', packageType: 'nsis' });
      return {
        async check() { return update; },
        async prepare(selected) {
          assert.equal(selected, update);
          return { ...update, path, size: binary.length, sha256: createHash('sha256').update(binary).digest('hex') };
        },
      };
    },
  });
  assert.equal(windows[0].options.autoHideMenuBar, false);
  const help = getMenu().find(item => item.role === 'help' || item.label === 'Help');
  const action = help.submenu.find(item => item.label.startsWith('Check for Updates'));
  dialogResponses.push(0);
  await action.click(action);
  await setImmediate();
  assert.ok(updateDialogs.some(dialog => /1\.2\.0/.test(dialog.message + dialog.detail)));
  assert.deepEqual(launches, [path]);
  assert.deepEqual(quitting.map(({ prevented }) => prevented), [true, false]);
  assert.deepEqual(calls.filter(([name]) => name === 'close'), [['close']]);
});
