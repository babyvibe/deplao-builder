/**
 * In-app updates: look at GitHub releases, download when the person agrees, install and start again.
 * The popup is UpdateNotification.tsx + updateStore.ts; electron/main.ts wires this. Tested.
 *
 * macOS (Squirrel) differs from Windows and Linux:
 *  - it only takes a build whose signature fits the rule of the running one (scripts/after-pack.js, afterSign);
 *  - it unpacks and checks the update after "install" was pressed: the app closes some seconds later, and what goes wrong
 *    there arrives as an 'error' event;
 *  - it closes every window before the app gets 'before-quit', so a window that hides instead of closing would hold the
 *    update back for ever: allowQuit() runs first;
 *  - it cannot replace an app on a read-only disk (opened from the .dmg, or from Downloads, where macOS runs a read-only
 *    copy): the person hears it before the download, not after.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { IpcMain } from 'electron';
import { CancellationToken, type AppUpdater } from 'electron-updater';

/** The page normally asks for the first check; without a word from it, check anyway. */
const FIRST_CHECK_FALLBACK_MS = 10_000;
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

export interface AppUpdateDeps {
  updater: Pick<AppUpdater, 'autoDownload' | 'autoInstallOnAppQuit' | 'on' | 'checkForUpdates' | 'downloadUpdate' | 'quitAndInstall'>;
  ipc: Pick<IpcMain, 'on' | 'once'>;
  /** To the main window's page. */
  send: (channel: string, data?: unknown) => void;
  /** Electron's own updater: 'before-quit-for-update', sent right before it closes the windows. */
  onBeforeQuitForUpdate: (listener: () => void) => void;
  /** From now on the main window really closes instead of hiding. */
  allowQuit: () => void;
  platform?: NodeJS.Platform;
  execPath?: string;
}

export function startAppUpdates(deps: AppUpdateDeps): void {
  const { updater, ipc, send, platform = process.platform, execPath = process.execPath } = deps;
  /** A download or an install the person asked for is under way: the only time a failure concerns them. */
  let working = false;
  let download: { token: CancellationToken; done: Promise<unknown> } | null = null;

  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  if (platform === 'darwin') deps.onBeforeQuitForUpdate(deps.allowQuit);

  const fail = (message: string, reason?: 'read-only') => {
    working = false;
    send('update:error', { message, platform, reason });
  };

  // ── Checks: silent. One that fails (offline, GitHub down) is only logged, the next one tries again. ──
  const check = () => {
    if (!working) updater.checkForUpdates().catch(() => {});
  };
  const fallback = setTimeout(check, FIRST_CHECK_FALLBACK_MS);
  ipc.once('update:renderer-ready', () => {
    clearTimeout(fallback);
    console.log('[AutoUpdate] Renderer ready — checking for updates');
    check();
  });
  setInterval(check, CHECK_EVERY_MS);
  ipc.on('update:check', check);

  // ── What the person asks for in the popup ──
  ipc.on('update:download', async () => {
    working = true;
    if (platform === 'darwin' && isOnReadOnlyDisk(execPath)) {
      fail('Cannot update an app that runs from a read-only disk', 'read-only');
      return;
    }
    // A download that hangs never fails by itself, and the updater hands out the same one again: drop it and start over
    download?.token.cancel();
    await download?.done;
    const token = new CancellationToken();
    download = { token, done: updater.downloadUpdate(token).catch(() => {}) };
  });
  ipc.on('update:install', () => {
    working = true;
    updater.quitAndInstall(false, true);
  });

  // ── What the updater reports ──
  updater.on('update-available', (info) => {
    send('update:available', { version: info.version, releaseNotes: info.releaseNotes });
  });
  updater.on('update-not-available', () => send('update:not-available'));
  updater.on('download-progress', (progress) => {
    send('update:progress', {
      percent: Math.round(progress.percent),
      bytesPerSecond: progress.bytesPerSecond,
      total: progress.total,
      transferred: progress.transferred,
    });
  });
  updater.on('update-downloaded', (info) => {
    working = false;
    send('update:downloaded', { version: info.version });
  });
  updater.on('error', (err) => {
    console.error('[AutoUpdate] Error:', err.message);
    if (working) fail(err.message);
  });
}

function isOnReadOnlyDisk(execPath: string): boolean {
  try {
    // <name>.app/Contents/MacOS/<name>
    fs.accessSync(path.posix.join(execPath, '../../..'), fs.constants.W_OK);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EROFS';
  }
}
