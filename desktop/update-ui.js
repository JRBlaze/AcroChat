const TITLE = 'AcroChat Updates';
const INSTALL_DETAILS = {
  nsis: 'AcroChat will close after the download. Follow the Windows installer to finish updating.',
  dmg: 'AcroChat will close and open the disk image. Drag the new copy of AcroChat to Applications to finish updating.',
  deb: 'Finish updating in your Linux package installer. It may ask for your password.',
  appimage: 'The update replaces your AppImage. After it finishes, close and reopen AcroChat to use the new version.',
};

export function installUpdateMenu(electron, { platform, version, check, prepare, install, getWindow }) {
  const { Menu, dialog } = electron;

  function getOwner() {
    const window = getWindow();
    return window && !window.isDestroyed() ? window : undefined;
  }

  function show(options) {
    const owner = getOwner();
    const message = { title: TITLE, noLink: true, ...options };
    return owner ? dialog.showMessageBox(owner, message) : dialog.showMessageBox(message);
  }

  async function withProgress(operation) {
    const owner = getOwner();
    owner?.setProgressBar(2);
    try {
      return await operation();
    } finally {
      if (owner && !owner.isDestroyed()) owner.setProgressBar(-1);
    }
  }

  async function checkForUpdates(item) {
    if (item.enabled === false) return;
    item.enabled = false;
    let failure = 'Could not check for updates. Check your internet connection and try again.';
    try {
      const update = await withProgress(check);
      if (!update) {
        await show({
          type: 'info',
          message: 'AcroChat is up to date.',
          detail: 'Installed version ' + version + '.',
        });
        return;
      }

      const { response } = await show({
        type: 'question',
        message: 'AcroChat ' + update.version + ' is available.',
        detail: 'You’re running AcroChat ' + version + '. Finish your game before updating. ' + INSTALL_DETAILS[update.packageType],
        buttons: ['Download and Install', 'Not Now'],
        defaultId: 1,
        cancelId: 1,
      });
      if (response !== 0) return;

      failure = 'Could not download or verify the update. Try again in a moment.';
      const prepared = await withProgress(() => prepare(update));
      failure = 'Could not open the update. Try again in a moment.';
      const notice = await install(prepared);
      if (notice) await show({ type: 'info', message: 'AcroChat update ready.', detail: notice });
    } catch {
      dialog.showErrorBox(TITLE, failure);
    } finally {
      item.enabled = true;
    }
  }

  const template = [
    ...(platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [{
        label: 'Check for Updates…',
        accelerator: 'CmdOrCtrl+Shift+U',
        click: checkForUpdates,
      }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
