import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { chmod, copyFile, mkdtemp, open, realpath, rename, rm, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);
const APPIMAGE_MAGIC = Buffer.from([0x41, 0x49, 0x02]);

export function desktopPackage({ platform, arch, env, resourcesPath }) {
  if (platform === 'win32') return arch === 'x64' ? 'nsis' : null;
  if (arch !== 'x64' && arch !== 'arm64') return null;
  if (platform === 'darwin') return 'dmg';
  if (platform !== 'linux') return null;
  // The extracted AppImage's AppRun script sets APPIMAGE to itself.
  if (env.APPIMAGE && isAbsolute(env.APPIMAGE) && env.APPIMAGE !== join(env.APPDIR ?? '', 'AppRun')) {
    return 'appimage';
  }
  try {
    return readFileSync(join(resourcesPath, 'package-type'), 'utf8').trim() === 'deb' ? 'deb' : null;
  } catch {
    return null;
  }
}

async function verifyFile(path, { size, sha256 }) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += chunk.length;
    hash.update(chunk);
  }
  if (bytes !== size || hash.digest('hex') !== sha256) {
    throw new Error('The downloaded update failed verification. Check for updates again to retry.');
  }
}

async function replaceAppImage(path, update) {
  const destination = await realpath(path);
  const header = Buffer.alloc(11);
  const current = await open(destination, 'r');
  try {
    await current.read(header);
  } finally {
    await current.close();
  }
  if (!header.subarray(0, 4).equals(ELF_MAGIC) || !header.subarray(8).equals(APPIMAGE_MAGIC)) {
    throw new Error('AcroChat could not locate its running AppImage.');
  }
  const { mode } = await stat(destination);
  const staging = await mkdtemp(join(dirname(destination), '.acrochat-update-'));
  try {
    const replacement = join(staging, 'AcroChat.AppImage');
    await copyFile(update.path, replacement);
    await verifyFile(replacement, update);
    await chmod(replacement, mode & 0o777);
    // A same-filesystem rename keeps the existing filename and makes the swap atomic.
    await rename(replacement, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function installDesktopUpdate({ app, shell }, update, { appImage }) {
  if (update.packageType === 'appimage') {
    await replaceAppImage(appImage, update);
    await rm(update.path, { force: true });
    return 'The update is installed. Close and reopen AcroChat when you are ready.';
  }

  await verifyFile(update.path, update);
  const error = await shell.openPath(update.path);
  if (error) {
    if (update.packageType === 'deb') {
      shell.showItemInFolder(update.path);
      return 'Your system could not open the package installer. AcroChat showed the verified .deb in its folder. Open it with your package manager.';
    }
    throw new Error('AcroChat could not open the installer. Check for updates again to retry.');
  }
  if (update.packageType !== 'deb') app.quit();
}
