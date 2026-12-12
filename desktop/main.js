import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../lib/server.js';
import { desktopPackage, installDesktopUpdate } from './update-platform.js';
import { createUpdateService } from './update-service.js';
import { installUpdateMenu } from './update-ui.js';

const APP_ID = 'com.jrblaze.acrochat';
const LOCAL_HOST = '127.0.0.1';
const TWITCH_ACTIVATION = 'https://www.twitch.tv/activate';

export function launchDesktop(electron, {
  startServer = start,
  createUpdater = createUpdateService,
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  resourcesPath = process.resourcesPath,
} = {}) {
  const { app, BrowserWindow, dialog, shell } = electron;
  if (!app) return;

  const packageType = app.isPackaged && desktopPackage({ platform, arch, env, resourcesPath });
  const port = env.PORT ?? 4173;
  let server;
  let window;
  let ready;
  let quitting = false;
  let canQuit = false;

  function startupFailed(error) {
    if (quitting) return;
    const message = error.code === 'EADDRINUSE'
      ? `Port ${port} is already in use. Close the other AcroChat window or local server, then open AcroChat again.`
      : 'AcroChat could not open the control room. Try closing and opening AcroChat again.';
    dialog.showErrorBox('AcroChat could not start', message);
    app.quit();
  }

  if (env.ACROCHAT_USER_DATA_DIR) {
    try {
      const directory = resolve(env.ACROCHAT_USER_DATA_DIR);
      mkdirSync(directory, { recursive: true });
      app.setPath('userData', directory);
    } catch (error) {
      startupFailed(error);
      return;
    }
  }

  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  if (platform === 'win32') app.setAppUserModelId(APP_ID);

  async function openWindow() {
    const home = `http://${LOCAL_HOST}:${server.server.address().port}/`;
    const overlay = new URL('overlay', home).href;
    const icon = app.isPackaged
      ? join(resourcesPath, 'icon.png')
      : fileURLToPath(new URL('../build/icon.png', import.meta.url));
    window = new BrowserWindow({
      title: 'AcroChat',
      width: 1360,
      height: 940,
      minWidth: 760,
      minHeight: 540,
      icon,
      backgroundColor: '#151226',
      autoHideMenuBar: !packageType,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });

    function openInBrowser(target) {
      if (!URL.canParse(target)) return;
      const url = new URL(target);
      if (url.username || url.password) return;
      if (url.href === overlay || url.origin + url.pathname === TWITCH_ACTIVATION) {
        void shell.openExternal(url.href).catch(() => {
          dialog.showErrorBox('Could not open your browser', 'Open the link in your browser and try again.');
        });
      }
    }

    const { webContents } = window;
    webContents.session.setPermissionCheckHandler(() => false);
    webContents.session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    webContents.setWindowOpenHandler(({ url }) => {
      openInBrowser(url);
      return { action: 'deny' };
    });
    webContents.on('will-navigate', (event) => {
      if (event.url === home) return;
      event.preventDefault();
      openInBrowser(event.url);
    });
    webContents.on('will-redirect', (event) => {
      if (event.url !== home) event.preventDefault();
    });
    const currentWindow = window;
    currentWindow.once('ready-to-show', () => currentWindow.show());
    currentWindow.once('closed', () => { window = null; });
    await currentWindow.loadURL(home);
  }

  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('activate', () => {
    if (server && !window && !quitting) void openWindow().catch(startupFailed);
  });
  app.on('window-all-closed', () => {
    if (platform !== 'darwin') app.quit();
  });
  app.on('before-quit', (event) => {
    if (canQuit) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    void ready.then(() => server?.close()).catch(() => {
      dialog.showErrorBox('AcroChat could not shut down cleanly', 'The local AcroChat server could not be closed.');
    }).finally(() => {
      canQuit = true;
      app.quit();
    });
  });

  ready = app.whenReady().then(async () => {
    server = await startServer({ port });
    if (quitting) return;
    if (packageType) {
      const version = app.getVersion();
      const { check, prepare } = createUpdater({ version, platform, arch, packageType });
      installUpdateMenu(electron, {
        platform, version, check, prepare,
        install: (update) => installDesktopUpdate(electron, update, { appImage: env.APPIMAGE }),
        getWindow: () => window,
      });
    }
    await openWindow();
  }).catch(startupFailed);
  return ready;
}

const require = createRequire(import.meta.url);
void launchDesktop(require('electron'));
