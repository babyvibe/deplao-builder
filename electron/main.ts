import { app, autoUpdater as nativeAutoUpdater, BrowserWindow, ipcMain, shell, Tray, Menu, nativeImage, protocol, net, Notification, safeStorage, powerMonitor, webContents } from 'electron';
// Public API v1: record every IPC handler so the API/plugins call the same logic as the UI (must come before the IPC imports).
import { ipcHandlerRegistry } from './ipc/handlerRegistry';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { Readable } from 'stream';
import { autoUpdater } from 'electron-updater';
import * as cron from 'node-cron';
import DatabaseService from '../src/services/database/DatabaseService';
import { registerLoginIpc } from './ipc/zalo/loginIpc';
import { registerZaloIpc } from './ipc/zalo/zaloIpc';
import { registerDatabaseIpc } from './ipc/database/databaseIpc';
import { registerFileIpc } from './ipc/file/fileIpc';
import { registerCRMIpc } from './ipc/crm/crmIpc';
import { registerWorkflowIpc } from './ipc/workflow/workflowIpc';
import { registerIntegrationIpc } from './ipc/integrations/integrationIpc';
import { registerMapsIpc } from './ipc/maps/mapsIpc';
import { registerAIAssistantIpc } from './ipc/ai/aiAssistantIpc';
import { registerUtilIpc } from './ipc/util/utilIpc';
import { registerEmployeeIpc } from './ipc/employee/employeeIpc';
import { registerRelayIpc } from './ipc/network/relayIpc';
import { registerWorkspaceIpc } from './ipc/workspace/workspaceIpc';
import { registerChannelIpcs, registerDefaultChannelRuntimes } from './app/channelRuntimes';
import { startAppUpdates } from './app/appUpdate';
import { notifyChannelsResume, quitChannelRuntimes, startChannelConnectors } from '../src/services/accounts/channelRuntime';
import type { Channel } from '../src/configs/channels/channelConfig';
import { registerProxyIpc } from './ipc/network/proxyIpc';
import { registerErpTaskIpc } from './ipc/erp/erpTaskIpc';
import { registerErpCalendarIpc } from './ipc/erp/erpCalendarIpc';
import { registerErpNoteIpc } from './ipc/erp/erpNoteIpc';
import { registerErpNotificationIpc } from './ipc/erp/erpNotificationIpc';
import { registerErpHrmIpc } from './ipc/erp/erpHrmIpc';
import { registerLockScreenIpc } from './ipc/security/lockScreenIpc';
import { registerLibraryIpc } from './ipc/library/libraryIpc';
import { registerMobileSyncIpc } from './ipc/zalo/mobileSyncIpc';
import { registerZaloCallIpc } from './ipc/zalo/zaloCallIpc';
import { registerCallSettingsIpc } from './ipc/zalo/callSettingsIpc';
import { registerApiIpc } from './ipc/api/apiIpc';
import { registerMcpIpc } from './ipc/mcp/mcpIpc';
import { initMcpRuntime, stopMcpRuntime } from '../src/services/mcp/mcpRuntime';
import { registerPluginIpc } from './ipc/plugins/pluginIpc';
import { registerI18nIpc } from './ipc/i18n/i18nIpc';
import { registerChatIpc } from './ipc/chat/chatIpc';
import { registerCloudflareIpc } from './ipc/cloud/cloudflareIpc';
import ApiPlatform from '../src/services/api/ApiPlatform';
import WorkspaceManager from '../src/utils/app/WorkspaceManager';
import HttpConnectionManager from '../src/services/http/HttpConnectionManager';
import { installBossFileAuthHook, setPreferredBossWorkspace } from '../src/services/http/bossSessionAuth';
import WorkflowEngineService from '../src/services/workflow/WorkflowEngineService';
import WebhookGatewayService from '../src/services/workflow/WebhookGatewayService';
import IntegrationRegistry from '../src/services/integrations/IntegrationRegistry';
import EventBroadcaster from '../src/services/event/EventBroadcaster';
import CRMQueueService from '../src/services/crm/CRMQueueService';
import FileStorageService from '../src/services/file/FileStorageService';
import TrackingService from '../src/services/tracking/TrackingService';
import { SHOW_DEV_TOOLS, IS_DEV_BUILD } from '../src/configs/app/BuildConfig';
import Logger from '../src/utils/Logger';
import { armStartupSettleFallback, settleWhenMainIdle } from '../src/utils/startup/startupSettle';
import { startMainThreadWatchdog } from '../src/utils/startup/mainThreadWatchdog';
import { lastSystemWakeAt, noteSystemPower, onSystemPower, startWakeWatch } from '../src/utils/startup/systemIdle';
import { classifyDevLoadFailure, devRecoveryExpired, devRendererRetryDelay } from './app/devRendererRecovery';
import { WAKE_PAINT_DONE, createWakePaintCheck, disabledChromiumFeatures } from './app/wakeRepaint';
import { createHungWindowGuard } from './app/hungWindow';
import {
  BLANK_ANSWER_GRACE_MS, BLANK_CHECK_EVERY_MS, BLANK_FRAMES, BLANK_USER_IDLE_S, PAINT_TICK_MS,
  createBlankWindowGuard, paintProbeScript, type PagePaint,
} from './app/blankWindow';
import {
  USER_RELOAD_FRAMES, USER_RELOAD_GRACE_MS, USER_RELOAD_TICKS, createRendererReplacer, reloadShortcut,
} from './app/rendererReplace';
import { answerWithin, describePageMemory, processUsage } from './app/pageHealth';
import { BOOT_PROBE_TIMEOUT_MS, createBootWatchdog } from './app/bootWatchdog';
import { createProcessLabeler } from './app/processLabels';
import { noteWindowHidden, noteWindowShown, startMemoryMonitor } from '../src/utils/startup/memoryMonitor';
import { dbReads } from '../src/services/database/read/DbReadClient';
import { walCheckpoints } from '../src/services/database/checkpoint/WalCheckpointClient';
import { telegramCrypto } from '../src/services/telegram/crypto/TelegramCryptoWorker';
import { installTelegramCryptoOffload } from '../src/services/telegram/crypto/mtprotoCryptoPatch';
import { startRendererStartupProfile } from '../src/utils/startup/startupProfiler';
import { newerInstallToRelaunch, type LaunchInfo } from './app/singleInstanceRelaunch';
import { rendererCspHeaders } from './app/rendererCsp';
import { relaxCdnResourcePolicy } from './app/cdnResourcePolicy';
import { localMediaUrlToPath } from '../src/shared/media/localMediaUrl';
import { isFacebookVideoStreamUrl } from '../src/shared/facebook/facebookVideoStream';
import { facebookAccountAgent, streamFacebookVideo } from '../src/services/facebook/media/facebookVideoStream';
import { isExternalUrl, isInAppChatLink, mainFrameNavigation } from './app/mainWindowLinks';
import { watchMiniAppFrame } from './app/miniAppFrame';
import { createAutoLaunch, type AutoLaunch } from '../src/utils/startup/autoLaunch';
import { tr } from '../src/shared/i18n';


/**
 * Decrypt cookies from DB — mirror of DatabaseService.decryptCookies().
 * startupAllWorkspaces reads raw rows via queryOtherDb, so we must decrypt
 * before passing to loginService.connectUser().
 */
function decryptCookiesForStartup(encrypted: string): string {
  if (!encrypted) return encrypted;
  const trimmed = encrypted.trimStart();
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) return encrypted;
  if (/^\d+:[A-Za-z0-9_-]+$/.test(trimmed)) return encrypted;

  // Try safeStorage — works for any encrypted format (DPAPI, U2Fsd, etc.)
  // GramJS sessions are NOT encrypted → safeStorage.decryptString throws → return as-is
  try {
    if (safeStorage.isEncryptionAvailable()) {
      const decrypted = safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
      if (decrypted.startsWith('[') || decrypted.startsWith('{')) {
        JSON.parse(decrypted); // validate
        return decrypted;
      }
      return decrypted;
    }
  } catch {
    // safeStorage failed → likely GramJS session or corrupted data → return as-is
  }
  return encrypted;
}

const isDev = IS_DEV_BUILD;
let isQuitting = false;

// ─── Hardware acceleration ────────────────────────────────────────────────────
// Keep GPU acceleration ON: turning off hardware acceleration makes the CPU render the whole UI,
// which makes the renderer unresponsive → black screen after a while of use.
// app.disableHardwareAcceleration(); // ← REMOVED: caused freeze / black screen

// ─── Cached icons ──────────────────────────────────────────────────────────────
let cachedNormalIcon: Electron.NativeImage | null = null;
let cachedDotIcon:    Electron.NativeImage | null = null;
let cachedOverlayDot: Electron.NativeImage | null = null;   // 16×16 red dot overlay cho Windows taskbar
let currentIconIsDot = false;
let dockBounceId: number | null = null;  // macOS: bounce request ID so it can be cancelled correctly

/** Cancel the dock bounce / taskbar flash on both macOS and Windows */
function cancelDockBounce() {
  if (process.platform === 'darwin') {
    // macOS: cancel the bounce using the saved ID
    if (dockBounceId !== null && app.dock) {
      app.dock.cancelBounce(dockBounceId);
      dockBounceId = null;
    }
  } else {
    mainWindow?.flashFrame(false);
  }
}

/** Start the taskbar flash / dock bounce (the opposite of cancelDockBounce: focusing or showing the window stops it). Never raises the window. */
function startDockBounce() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (process.platform === 'darwin') {
    if (app.dock && dockBounceId === null) dockBounceId = app.dock.bounce('informational');
  } else {
    mainWindow.flashFrame(true);
  }
}

function resolveIconPath(relativePath: string): string {
  const fromDir = path.join(__dirname, '../../', relativePath);
  const unpackedPath = fromDir.replace('app.asar', 'app.asar.unpacked');
  if (fs.existsSync(unpackedPath)) return unpackedPath;
  return fromDir;
}

/** Load the icon: prefer _128.png (128x128), fall back to the original .png and resize */
function loadIcon(baseName: string): Electron.NativeImage {
  const png128 = resolveIconPath(`resources/icons/${baseName}_128.png`);
  if (fs.existsSync(png128)) {
    const img = nativeImage.createFromPath(png128);
    if (!img.isEmpty()) return img;
  }
  const pngOrig = resolveIconPath(`resources/icons/${baseName}.png`);
  if (fs.existsSync(pngOrig)) {
    const raw = nativeImage.createFromPath(pngOrig);
    if (!raw.isEmpty()) return raw.resize({ width: 128, height: 128 });
  }
  return nativeImage.createEmpty();
}

function loadIcons() {
  cachedNormalIcon = loadIcon('icon');
  cachedDotIcon    = loadIcon('icon_dot');
  // 16×16 red dot cho Windows taskbar overlay
  const overlayPath = resolveIconPath('resources/icons/overlay_dot.png');
  if (fs.existsSync(overlayPath)) {
    cachedOverlayDot = nativeImage.createFromPath(overlayPath);
    if (cachedOverlayDot.isEmpty()) cachedOverlayDot = null;
  }
}


// ─── Force the Vietnamese locale → input[type="date"] shows dd/mm/yyyy ────────
app.commandLine.appendSwitch('lang', 'vi-VN');
app.commandLine.appendSwitch('accept-lang', 'vi-VN,vi;q=0.9');

// Set the app name (shown on the taskbar, tray, macOS dock)
app.setName('Deplao');

// Windows: set the AppUserModelId so the taskbar / notifications show the right icon & name
// Dev: a unique AUMID every run → Windows creates a new icon cache → the right icon shows
// Production: fixed AUMID (matches the electron-builder appId; the exe has the icon embedded via afterPack)
if (process.platform === 'win32') {
  app.setAppUserModelId(isDev ? `com.Deplao.dev.${Date.now()}` : 'com.Deplao.app');
}

// ─── Register custom protocol BEFORE app ready (required by Electron) ─────────
// local-media://abs-path  →  serve file from absolute path on disk
// Usage in renderer: local-media:///D:/path/to/file.jpg
//
// deplao://openChat?accountId=xxx&threadId=yyy&threadType=0&channel=zalo
//   → deep link: opens the app + activates the right conversation
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'local-media',
    privileges: {
      // Standard: over a non-standard custom scheme Chromium does not read a media file from the middle reliably, so
      // seeking in a video (and opening an MP4 whose index sits at the end) failed. Chromium then sends URLs in host form
      // ("local-media://d/dir/a.mp4"): the handler rebuilds the path with shared/media/localMediaUrl.
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
      corsEnabled: true,
      stream: true,
    },
  },
  {
    scheme: 'deplao',
    privileges: {
      secure: true,
      bypassCSP: true,
      corsEnabled: true,
      stream: false,
    },
  },
  {
    // Plugin UI: each plugin gets its own origin deplao-plugin://<id> (does not bypass CSP).
    scheme: 'deplao-plugin',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: false,
      stream: true,
    },
  },
]);

// ─── Chromium features turned off (app/wakeRepaint): Autofill noise in DevTools, and on Windows the native occlusion
// tracker that dropped the window's picture while the screen was off, so the window stayed dark for a long time after
// the laptop woke. ONE value: a second appendSwitch('disable-features') replaces the first. ──
app.commandLine.appendSwitch('disable-features', disabledChromiumFeatures(process.platform));

// ─── Single Instance Lock ──────────────────────────────────────────────────────
// The build just launched sends its version + run path: an old build still running in the background (hidden to the tray) that sees a newer build quits itself
// and opens the new build (singleInstanceRelaunch.ts). Before, after installing a new build and clicking open, nothing appeared until the old build was closed.
const launchInfo: LaunchInfo = {
  version: app.getVersion(),
  packaged: app.isPackaged,
  // AppImage: process.execPath is inside the temporary mount folder of the .AppImage file itself
  execPath: process.env.APPIMAGE || process.execPath,
};
const gotLock = app.requestSingleInstanceLock(launchInfo as unknown as Record<string, unknown>);
if (!gotLock) {
  // An instance is already running → focus that instance and quit
  // ⚡ FIX: app.quit() is async - the code below keeps running if it does not exit right away.
  // If it does not exit, the second instance still registers protocols and IPC handlers and creates the tray icon,
  // and runs in the background with no window → the process hangs in Task Manager.
  app.quit();
  process.exit(0);
}

let mainWindow: BrowserWindow | null = null;
let inAppBrowserWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
/** Unread count in the tray tooltip (Windows only, as before) and the AI send requests waiting for approval (MCP, all platforms). */
let trayUnreadCount = 0;
let mcpPendingApprovals = 0;
/** "Deplao - 3 tin chưa đọc · 2 tin AI chờ duyệt": the unread part as it always was, the approvals part only while some wait. */
function refreshTrayTooltip() {
  const base = trayUnreadCount > 0 ? tr('Deplao - {{count}} tin chưa đọc', { count: trayUnreadCount }) : 'Deplao';
  tray?.setToolTip(mcpPendingApprovals > 0 ? `${base} · ${tr('{{count}} tin AI chờ duyệt', { count: mcpPendingApprovals })}` : base);
}
let rendererReportedReady = false;
/** Reloads a page whose app module never ran (app/bootWatchdog); set in createWindow. */
let bootWatchdog: ReturnType<typeof createBootWatchdog> | null = null;

// ─── Launch at login (src/utils/startup/autoLaunch.ts) ─────────────────────────────────
// Create when needed: userData is only correct after app.setName('Deplao').
let autoLaunchInstance: AutoLaunch | null = null;
function getAutoLaunch(): AutoLaunch {
  autoLaunchInstance ??= createAutoLaunch({
    platform: process.platform,
    packaged: app.isPackaged,
    // AppImage: process.execPath is inside the temporary mount folder of the .AppImage file
    launchPath: process.env.APPIMAGE || process.execPath,
    homeDir: app.getPath('home'),
    xdgConfigHome: process.env.XDG_CONFIG_HOME,
    loginItems: {
      set: (settings) => app.setLoginItemSettings(settings as any),
      get: (options) => app.getLoginItemSettings(options as any),
    },
    configPath: path.join(app.getPath('userData'), 'deplao-config.json'),
  });
  return autoLaunchInstance;
}
/** The OS launched the app at sign-in and the user chose to run in the background: the first window is not shown */
let startHiddenAtLogin = false;
let onRendererReportedReady: (() => void) | null = null;

// In development the renderer is served by Vite. Windows can suspend the
// localhost socket while the laptop is asleep, leaving the main process alive
// but the renderer with a blank page and ERR_NETWORK_IO_SUSPENDED. Keep this
// recovery isolated to dev: packaged builds load local files and must retain
// their current UI state on resume.
const DEV_RENDERER_URL = 'http://localhost:27799';
/** A recovery attempt is scheduled or its reachability check is running: one at a time. */
let devRendererRecoveryBusy = false;
let devRendererReloadAttempts = 0;
/** When the current recovery started (0 = none); it gives up after DEV_RENDERER_RECOVERY_WINDOW_MS. */
let devRendererRecoveryStartedAt = 0;
let devRendererSuspended = false;
let devRendererSystemSuspended = false;
/** A main-frame load of the dev page failed and no load has finished since: the next wake loads it again. */
let devRendererLoadPending = false;
/** When loadDevRenderer last asked for the page (a second wake report must not abort a load still running). */
let devRendererLastLoadAt = 0;
const DEV_RENDERER_LOAD_GRACE_MS = 15_000;

/** html[data-deplao-app] of the app page ('' = the app module has not run yet); null when the page does not answer in time. */
async function probeAppStarted(): Promise<string | null> {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  const answer = mainWindow.webContents
    .executeJavaScript("document.documentElement.dataset.deplaoApp || ''", true)
    .then((value: unknown) => String(value ?? ''));
  return answerWithin(answer, BOOT_PROBE_TIMEOUT_MS);
}

/** The main window's page as it is now; null when the window is closed or the page crashed. */
function mainPage() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isCrashed()) return null;
  return mainWindow.webContents.mainFrame;
}

/** Process id of the main window's page; 0 = it has none (crashed, or just ended by us). */
const mainPagePid = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.getOSProcessId() : 0);

/** Whether the main window's page still draws (app/blankWindow, PagePaint). */
async function probePagePaint(ticks: number, frames: number, graceMs: number): Promise<PagePaint> {
  try {
    // mainFrame: webContents.executeJavaScript waits for the page to finish loading, which a stuck page never does
    const page = mainPage();
    if (!page) return 'gone';
    const token = page.frameToken;
    const answer = page.executeJavaScript(paintProbeScript(ticks, frames)) as Promise<PagePaint>;
    const paint = await answerWithin(answer, ticks * PAINT_TICK_MS + graceMs);
    return paint ?? (mainPage()?.frameToken === token ? null : 'gone');
  } catch {
    return 'gone'; // the page went away in the meantime
  }
}

/** Whether the main window's page answers anything within `ms`; null = closed, crashed or loaded again in the meantime. */
async function pageAnswers(ms: number): Promise<boolean | null> {
  try {
    const page = mainPage();
    if (!page) return null;
    const token = page.frameToken;
    const answered = await answerWithin(page.executeJavaScript('1').then(() => true, () => true), ms);
    return mainPage()?.frameToken === token ? answered === true : null;
  } catch {
    return null;
  }
}

/** Free RAM and how much of the page is in RAM, for the log (app/pageHealth). */
function pageMemory(): string {
  try {
    return describePageMemory(app.getAppMetrics(), mainPagePid(), os.freemem(), os.totalmem());
  } catch {
    return 'không đọc được bộ nhớ';
  }
}

/** Loads the app page again after its process ended (dev: as soon as the dev server answers). */
function loadMainPage(reason: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (isDev) {
    devRendererReloadAttempts = 0;
    devRendererRecoveryStartedAt = 0;
    loadDevRenderer(reason, 0);
    return;
  }
  mainWindow.loadFile(path.join(__dirname, '../../dist/index.html')).catch((err: any) => {
    Logger.warn(`[main] Tải lại giao diện lỗi: ${err?.message || err}`);
  });
}

/** Moves a page that hangs or draws nothing to a new process; a reload would keep the broken one (app/rendererReplace). */
const rendererReplacer = createRendererReplacer({
  now: () => Date.now(),
  log: (message) => Logger.log(message),
  warn: (message) => Logger.warn(message),
  setTimer: (fn, ms) => { setTimeout(fn, ms); },
  rendererPid: mainPagePid,
  endProcess: (pid) => { process.kill(pid, 'SIGKILL'); },
  loadPage: loadMainPage,
  probe: () => probePagePaint(USER_RELOAD_TICKS, USER_RELOAD_FRAMES, USER_RELOAD_GRACE_MS),
  memory: pageMemory,
  reload: (ignoreCache) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (ignoreCache) mainWindow.webContents.reloadIgnoringCache();
    else mainWindow.webContents.reload();
  },
});

/** Notices a main window that is in use but black or frozen, whether its page still runs or not (app/blankWindow). */
const blankWindow = createBlankWindowGuard({
  now: () => Date.now(),
  log: (message) => Logger.log(message),
  warn: (message) => Logger.warn(message),
  setTimer: (fn, ms) => { (setTimeout(fn, ms) as any).unref?.(); },
  inFront: () => !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized() && mainWindow.isFocused(),
  userPresent: () => ['active', 'unknown'].includes(powerMonitor.getSystemIdleState(BLANK_USER_IDLE_S)),
  lastWakeAt: lastSystemWakeAt,
  probe: (ticks) => probePagePaint(ticks, BLANK_FRAMES, BLANK_ANSWER_GRACE_MS),
  answers: pageAnswers,
  usage: () => processUsage(app.getAppMetrics(), mainPagePid(), Date.now()),
  memory: pageMemory,
  debugging: () => !!mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.isDevToolsFocused(),
  repaint: () => mainWindow?.webContents.invalidate(),
  replace: (reason) => rendererReplacer.replace(reason),
});

/** The dev server answers HTTP. Loading the page before it does fails and leaves an empty dark window. */
async function devServerReachable(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3_000);
  try {
    const res = await net.fetch(DEV_RENDERER_URL, { method: 'HEAD', signal: controller.signal });
    return res.status < 500;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reload the dev renderer once the dev server answers (app/devRendererRecovery): retries 1.5 s, 3 s, 5 s, then every
 * 10 s for up to 10 minutes. It used to give up after 4 attempts made right after waking, while the dev server was still
 * paged out, which left a dark window until F5.
 */
function loadDevRenderer(reason: string, delayMs = 0): void {
  if (!isDev || devRendererRecoveryBusy || !mainWindow || mainWindow.isDestroyed()) return;
  if (!devRendererRecoveryStartedAt) devRendererRecoveryStartedAt = Date.now();
  if (devRecoveryExpired(devRendererRecoveryStartedAt, Date.now())) {
    Logger.error(`[main] Dev renderer recovery stopped after ${devRendererReloadAttempts} attempts (${reason}): start the dev server, then press F5`);
    return;
  }
  devRendererRecoveryBusy = true;
  const timer = setTimeout(() => {
    void (async () => {
      let retryIn: number | null = null;
      try {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (!(await devServerReachable())) {
          retryIn = devRendererRetryDelay(devRendererReloadAttempts++);
          return;
        }
        devRendererReloadAttempts++;
        devRendererLastLoadAt = Date.now();
        Logger.warn(`[main] Reloading the dev renderer after ${reason} (attempt ${devRendererReloadAttempts})`);
        void mainWindow.loadURL(DEV_RENDERER_URL).catch((err: any) => {
          Logger.warn(`[main] Dev renderer reload failed: ${err?.message || err}`);
        });
      } finally {
        devRendererRecoveryBusy = false;
        if (retryIn !== null) loadDevRenderer(reason, retryIn);
      }
    })();
  }, delayMs);
  (timer as any).unref?.();
}

/**
 * Any wake signal (powerMonitor resume / unlock, or the 30-second wake watch when Modern Standby sends none): a dev page
 * whose load failed is loaded again with a fresh retry budget. This used to run on powerMonitor 'resume' only, and the
 * 10-minute retry budget ran out during a long sleep: a window opened right as the machine went to sleep stayed dark
 * until F5.
 */
function recoverDevRendererAfterWake(source: string): void {
  if (!isDev) return;
  devRendererSystemSuspended = false;
  if (!devRendererSuspended && !devRendererLoadPending) {
    console.log(`[main] ${source} detected; Vite renderer was healthy, no reload needed`);
    return;
  }
  // powerMonitor and the wake watch can both report one wake: leave a recovery that is scheduled or still loading
  if (devRendererRecoveryBusy || Date.now() - devRendererLastLoadAt < DEV_RENDERER_LOAD_GRACE_MS) return;
  devRendererReloadAttempts = 0;
  devRendererRecoveryStartedAt = 0;
  // Let Vite's Node process and Windows loopback socket resume first.
  console.log(`[main] ${source} detected; checking Vite renderer in 1500ms`);
  loadDevRenderer(`${source.toLowerCase()} after a failed load`, 1500);
}

/**
 * No paint 20 s after a wake (app/wakeRepaint): when the app never started on the page (blank page or boot screen:
 * html[data-deplao-app] empty) there is no UI to lose, so the page is loaded again. A running app and a page that does not
 * answer are up to the blank-window guard (app/blankWindow).
 */
async function reloadIfAppNotStarted(reason: string): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if ((await probeAppStarted()) !== '') return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  Logger.warn(`[Khởi động] ${reason}: app chưa chạy trên trang, tự tải lại`);
  if (isDev) loadMainPage(reason);
  else rendererReplacer.replace(reason);
}

function createWindow() {
  const isMac = process.platform === 'darwin';

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: 'Deplao',
    // Windows: frameless → custom title bar
    // macOS: hiddenInset → hides the title bar, keeps the traffic light buttons
    frame: isMac,
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: isMac ? { x: 12, y: 12 } : undefined,
    backgroundColor: '#131518',
    icon: cachedNormalIcon && !cachedNormalIcon.isEmpty()
      ? cachedNormalIcon
      : (process.platform === 'win32'
        ? resolveIconPath('resources/icons/icon.ico')
        : resolveIconPath('resources/icons/icon.png')),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
    show: false,
  });
  // CPU profile of the UI at app launch: only when requested (flag file diagnostics/profile-next-startup, see utils/startup/startupProfiler)
  startRendererStartupProfile(mainWindow.webContents);

  // Load Vite dev server or built files
  if (isDev) {
    mainWindow.loadURL('http://localhost:27799');
  } else {
    mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'));
  }

  // DevTools: only open in the dev build
  if (SHOW_DEV_TOOLS) {
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.webContents.on('before-input-event', (_event, input) => {
      if (input.type !== 'keyDown') return;
      const blocked =
        input.key === 'F12' ||
        (input.control && input.shift && ['I', 'J', 'C', 'K'].includes(input.key.toUpperCase()));
      if (blocked) _event.preventDefault();
    });
    mainWindow.webContents.on('devtools-opened', () => {
      mainWindow?.webContents.closeDevTools();
    });
    mainWindow.webContents.on('context-menu', (e) => e.preventDefault());
  }

  // Ctrl+R / F5: caught before the page and Electron's default menu, so the keys also bring back a page that hangs or is black
  mainWindow.webContents.on('before-input-event', (event, input) => {
    const shortcut = reloadShortcut(input, process.platform);
    if (!shortcut) return;
    event.preventDefault();
    if (!input.isAutoRepeat) void rendererReplacer.userReload(shortcut.ignoreCache);
  });

  let initialWindowShown = false;
  mainWindow.once('ready-to-show', () => {
    initialWindowShown = true;
    if (cachedNormalIcon && !cachedNormalIcon.isEmpty()) {
      mainWindow?.setIcon(cachedNormalIcon);
    }
    // Launch at login with "Chạy ngầm ở khay" on: stays in the tray, notifies once (click the tray or open Deplao again to show the window).
    // Otherwise the window opens like a normal start.
    if (startHiddenAtLogin) {
      startHiddenAtLogin = false;
      showTrayNotification(tr('Deplao đã mở cùng máy'), tr('Đang chạy ngầm để nhận tin nhắn. Bấm biểu tượng Deplao ở khay để mở.'));
      return;
    }
    mainWindow?.show();
  });

  // Vite can take longer than Chromium's normal paint deadline after a cold
  // start. Do not show an unpainted Chromium surface forever: the old fallback
  // only called show(), which is exactly the blank blue screen users saw after
  // Electron's network service restarted.
  setTimeout(() => {
    if (!initialWindowShown && mainWindow && !mainWindow.isDestroyed()) {
      console.warn('[main] Renderer did not emit ready-to-show in time; recovering renderer');
      mainWindow.show();
      if (isDev) {
        loadDevRenderer('ready-to-show timeout', 250);
      } else {
        mainWindow.webContents.reload();
      }
    }
  }, 8_000).unref();

  // Links / navigation (app/mainWindowLinks): the preload attaches electronAPI to every page of this window → the main window only stays in the
  // Deplao UI. Web links (link not caught by a click, window.open, target="_blank", middle click, Telegram mini apps) open
  // in the machine's browser to keep the login session; no Electron window is opened.
  const linkOptions = { isDev, devOrigin: 'http://localhost:27799', entryFile: path.join(__dirname, '../../dist/index.html') };
  // Telegram / Zalo group links: the UI opens the conversation / Mini App inside the app (app:openChatLink), not in the browser
  const openLinkOutside = (url: string) => {
    if (isInAppChatLink(url) && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:openChatLink', url);
    else if (isExternalUrl(url)) shell.openExternal(url).catch(() => {});
  };
  mainWindow.webContents.on('will-navigate', (details: any) => {
    const url = String(details?.url || '');
    const decision = mainFrameNavigation(url, linkOptions);
    if (decision.allow) return;
    details.preventDefault();
    if (decision.openExternal || isInAppChatLink(url)) openLinkOutside(url);
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openLinkOutside(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-frame-navigate', (details: any) => {
    try {
      if (details.isMainFrame) return;
      const current = String(details.frame?.url || '');
      const target = String(details.url || '');
      const { shouldBlockPluginFrameNavigation } = require('../src/services/plugins/PluginProtocol');
      if (shouldBlockPluginFrameNavigation(current, target)) details.preventDefault();
    } catch {}
  });
  // Telegram Mini App page that refuses to be shown, or does not load: the UI only sees a blank frame, so it is told why
  watchMiniAppFrame(mainWindow.webContents);

  // A successful full page load means Vite is reachable again. Reset the
  // bounded retry budget so a later laptop suspend can recover independently.
  mainWindow.webContents.on('did-finish-load', () => {
    if (!isDev) return;
    devRendererReloadAttempts = 0;
    devRendererRecoveryStartedAt = 0;
    devRendererSuspended = false;
    devRendererLoadPending = false;
  });

  // ── Renderer crash recovery ────────────────────────────────────────────
  // When the renderer process crashes or the OS kills it (OOM) → white screen,
  // the X button is blocked by the close handler → the user has to open Task Manager.
  // Fix: automatically reload the renderer; if it still crashes → quit completely.
  let crashCount = 0;
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    hungWindow.pageGone();
    if (rendererReplacer.processGone()) return; // ended by us: the page loads again, not a crash
    // Logger (not console): visible in Settings → Logs of the installed build
    Logger.error(`[main] Renderer process gone: ${details.reason} (exitCode=${details.exitCode})`);
    crashCount++;
    if (crashCount <= 2 && mainWindow && !mainWindow.isDestroyed()) {
      Logger.warn(`[main] Attempting renderer reload (attempt ${crashCount})...`);
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (isDev) {
            mainWindow.loadURL('http://localhost:27799');
          } else {
            mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'));
          }
        }
      }, 1500);
    } else {
      console.error(`[main] Renderer crashed ${crashCount} times - quitting app`);
      isQuitting = true;
      app.quit();
    }
  });

  // Window hung (unresponsive): wait for 'responsive', move the page to a new process only if it stays hung (app/hungWindow).
  // Right after the laptop wakes a paged-out renderer can be busy for tens of seconds and then recover with its UI.
  const hungWindow = createHungWindowGuard({
    now: () => Date.now(),
    log: (message) => Logger.log(message),
    warn: (message) => Logger.warn(message),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    alive: () => !!mainWindow && !mainWindow.isDestroyed(),
    replace: (reason) => rendererReplacer.replace(reason),
  });
  mainWindow.on('unresponsive', () => hungWindow.unresponsive());
  mainWindow.on('responsive', () => hungWindow.responsive());

  // Page loaded but the app never started (a stalled module request after the laptop wakes): reload it (app/bootWatchdog)
  bootWatchdog = createBootWatchdog({
    now: () => Date.now(),
    log: (message) => Logger.log(message),
    warn: (message) => Logger.warn(message),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    alive: () => !!mainWindow && !mainWindow.isDestroyed(),
    probe: () => probeAppStarted(),
    reload: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload(); },
  });
  mainWindow.webContents.on('dom-ready', () => bootWatchdog?.pageLoaded());

  // Loading the HTML failed (file missing, Vite dev server not running, ...)
  // → the window exists but is blank, ready-to-show still fires → the user sees a blank window
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    console.error(`[main] did-fail-load: ${errorCode} ${errorDescription} - ${validatedURL}`);
    if (!isDev) return;
    // Only the main frame: an app page / Mini App iframe failing during sleep used to reload the whole UI
    const action = classifyDevLoadFailure(errorCode, errorDescription, isMainFrame);
    if (action === 'ignore') return;
    devRendererLoadPending = true;
    Logger.warn(`[main] Dev renderer failed to load: ${errorCode} ${errorDescription}`);

    if (action === 'suspended') {
      // Do not keep issuing localhost requests while Windows has suspended the
      // network stack. powerMonitor.resume will reload once Node/Vite can run.
      devRendererSuspended = true;
      // The failed request may be reported just after the OS has emitted
      // `resume`; in that ordering there will be no second resume event.
      if (!devRendererSystemSuspended) {
        loadDevRenderer('late suspended Vite request', 1500);
      }
      return;
    }

    // Vite may still be starting (or has just resumed): retry once it answers.
    loadDevRenderer(`load failure ${errorDescription}`, 1500);
  });

  // Production: the renderer's console.* is turned off (terser drop_console + obfuscator) → only errors from Chromium remain
  // report themselves (uncaught exception, unhandled rejection, CSP…). Put those warn/error entries into the Log (prefix [renderer]).
  // Not needed in dev (DevTools + the renderer Logger already sends it via 'log:append' → avoids duplicate writes).
  if (!isDev) {
    mainWindow.webContents.on('console-message', (details: any) => {
      try {
        const level = details?.level;
        if (level !== 'error' && level !== 'warning') return;
        if (details?.frame?.parent) return; // plugin iframe → ignored
        const message = String(details?.message ?? '');
        if (!message || message.startsWith('Failed to load resource')) return; // broken images / CDN: too noisy
        // source 'console': Logger drops quoted strings (they may contain data), truncates them, adds the [console] prefix
        Logger.appendFromRenderer(level === 'error' ? 'error' : 'warn', message, 'console');
      } catch { /* frame already disposed */ }
    });
  }

  const mainContentsId = (): number | null => {
    try { return mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.id : null; } catch { return null; }
  };

  // CSP: blocks external inline scripts in production, applies only to Deplao's own content (app/rendererCsp). The internal browser
  // and Telegram mini apps that share the session stay as in the dev build; deplao-plugin:// app pages keep their own CSP.
  // ⚠️ Also only ONE onHeadersReceived listener for this session (see the note below): the Instagram CDN fix
  // (app/cdnResourcePolicy) runs in the same listener, in the dev build too.
  mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    const contentsId = mainContentsId();
    const csp = isDev ? null : rendererCspHeaders(details, contentsId);
    const responseHeaders = relaxCdnResourcePolicy(details, csp, contentsId) || csp;
    callback(responseHeaders ? { responseHeaders } : {});
  });

  // Employee: <img>/<video> point straight at Boss's files (/api/media, /api/library). Boss requires an Authorization header that
  // tags cannot send → attach the employee session token here: only for registered Boss, only for this window's main frame.
  // ⚠️ Electron keeps only ONE listener per webRequest event of a session: this is the ONLY onBeforeSendHeaders of the
  // main window's session (the internal browser shares the session and is excluded by webContentsId) → to add more, merge them into this hook.
  installBossFileAuthHook(mainWindow.webContents.session, mainContentsId);
  setPreferredBossWorkspace(() => {
    try { return WorkspaceManager.getInstance().getActiveWorkspaceId(); } catch { return undefined; }
  });
  HttpConnectionManager.getInstance().seedBossSessions();

  // The OS frame's X button (not used because frame=false) - still handled for safety
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
      showTrayNotification();
    }
  });

  mainWindow.on('closed', () => { mainWindow = null; });

  // Broadcast window focus/blur/hide to renderer for accurate unread tracking
  mainWindow.on('focus', () => {
    // macOS: cancel dock bounce via stored ID; Windows/Linux: cancel flashFrame
    cancelDockBounce();
    mainWindow?.webContents.send('app:windowFocus', true);
    blankWindow.checkSoon();
  });
  mainWindow.on('blur', () => mainWindow?.webContents.send('app:windowFocus', false));
  // Hidden / minimized for a long time: release the window's image cache + write RAM to the Log (utils/startup/memoryMonitor.ts)
  mainWindow.on('minimize', () => {
    mainWindow?.webContents.send('app:windowFocus', false);
    if (mainWindow) noteWindowHidden(mainWindow);
  });
  mainWindow.on('restore', () => {
    cancelDockBounce();
    mainWindow?.webContents.send('app:windowFocus', true);
    noteWindowShown();
  });
  mainWindow.on('hide', () => {
    mainWindow?.webContents.send('app:windowFocus', false);
    if (mainWindow) noteWindowHidden(mainWindow);
  });
  mainWindow.on('show', () => {
    cancelDockBounce();
    mainWindow?.webContents.send('app:windowFocus', true);
    noteWindowShown();
    // Re-apply the overlay after showing again
    if (process.platform === 'win32' && currentIconIsDot && cachedOverlayDot && !cachedOverlayDot.isEmpty()) {
      mainWindow?.setOverlayIcon(cachedOverlayDot, tr('Tin chưa đọc'));
    }
  });

  // Set EventBroadcaster window reference
  EventBroadcaster.setWindow(mainWindow);

  // Set HttpConnectionManager window reference for status push events
  HttpConnectionManager.getInstance().setMainWindow(mainWindow);

  // When a second instance tries to open → focus the current instance
  // On Windows: deep link from the browser → argv contains the URL to parse
  app.on('second-instance', (_event, argv, _workingDirectory, additionalData) => {
    // A newer build was just installed and opened while this build runs in the background → quit, open the new build (with the deep link if any)
    const newer = newerInstallToRelaunch(launchInfo, additionalData);
    if (newer) {
      Logger.log(`[main] Bản ${newer.version} vừa được mở (đang chạy ${launchInfo.version}) → thoát để mở bản mới`);
      const deepLink = argv.find((arg: string) => arg.startsWith('deplao://'));
      app.relaunch({ execPath: newer.execPath, args: deepLink ? [deepLink] : [] });
      isQuitting = true;
      app.quit();
      // Cleanup when quitting gets stuck: app.exit still opens the new build (process.exit does not)
      setTimeout(() => app.exit(0), 8000).unref();
      return;
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.focus();
    }

    // Parse the deep link URL from the command line (Windows protocol handler)
    const deepLinkUrl = argv.find((arg: string) => arg.startsWith('deplao://'));
    if (deepLinkUrl) {
      handleDeepLink(deepLinkUrl);
    }
  });

  // macOS: open-url event khi click deep link
  app.on('open-url', (_event, url) => {
    if (url.startsWith('deplao://')) {
      handleDeepLink(url);
    }
  });

  return mainWindow;
}

/** Tray menu. Rebuilt when the UI language changes, so the labels follow tr() (see registerI18nIpc below). */
function buildTrayMenu(): Menu {
  return Menu.buildFromTemplate([
    {
      label: tr('Mở Deplao'),
      click: () => { mainWindow?.show(); mainWindow?.focus(); },
    },
    { type: 'separator' },
    {
      label: tr('Thoát hoàn toàn'),
      click: () => {
        isQuitting = true;
        app.quit();
        setTimeout(() => {
          console.warn('[main] Force-exit after 5s timeout (tray)');
          process.exit(0);
        }, 5000).unref();
      },
    },
  ]);
}

function createTray() {
  let icon = cachedNormalIcon && !cachedNormalIcon.isEmpty()
    ? cachedNormalIcon
    : nativeImage.createFromPath(resolveIconPath(
        process.platform === 'win32' ? 'resources/icons/icon.ico' : 'resources/icons/icon.png'
      ));

  // macOS menu bar: the tray icon must be small (~18×18 points). A 128px icon would show up very large.
  // Resize to 18×18 so it displays at the right size in the macOS menu bar.
  if (process.platform === 'darwin' && !icon.isEmpty()) {
    icon = icon.resize({ width: 18, height: 18 });
  }

  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);

  tray.setToolTip('Deplao');
  tray.setContextMenu(buildTrayMenu());

  // Double-click the tray → open the app
  tray.on('double-click', () => { mainWindow?.show(); mainWindow?.focus(); });
  // Single click tray → toggle
  tray.on('click', () => {
    if (mainWindow?.isVisible()) {
      mainWindow.hide();
    } else {
      mainWindow?.show();
      mainWindow?.focus();
    }
  });
}

/** Show a system tray notification when the app is hidden to the tray */
function showTrayNotification(
  title = tr('Deplao đang chạy ngầm'),
  body = tr('Ứng dụng vẫn đang hoạt động và nhận tin nhắn bình thường. Nhấn vào biểu tượng tray để mở lại.'),
) {
  if (!Notification.isSupported()) return;
  const notif = new Notification({
    title,
    body,
    silent: false,
  });
  notif.show();
  // Close automatically after 5 seconds
  setTimeout(() => notif.close(), 5000);
}

// Window control IPC handlers
function registerWindowControls() {
  ipcMain.on('window:minimize', () => mainWindow?.minimize());
  ipcMain.on('window:maximize', () => {
    if (mainWindow?.isMaximized()) mainWindow.unmaximize();
    else mainWindow?.maximize();
  });

  // The X button on the custom title bar → hides to the tray (does not fully quit)
  ipcMain.on('window:close', () => {
    mainWindow?.hide();
    showTrayNotification();
  });

  // Full quit from the tray menu or the renderer
  ipcMain.on('window:quit', () => {
    isQuitting = true;
    app.quit();
    // Force-exit: the DB close() already ran in before-quit (sync, ~1ms).
    // 5s is enough for the socket disconnect + service stop. If it still hangs → force kill.
    setTimeout(() => {
      console.warn('[main] Force-exit after 5s timeout — background service may be stuck');
      process.exit(0);
    }, 5000).unref();
  });

  ipcMain.handle('window:isMaximized', () => mainWindow?.isMaximized() ?? false);

  // ─── Log (Logger) → renderer ─────────────────────────────────
  // Hook the global console so that direct console.* calls (not through Logger) also go into the buffer
  Logger.installConsoleHook();
  // Forward each new log entry to the Log tab (no throttling, the buffer is capped at 2000 lines)
  Logger.onEntry((entry) => {
    try {
      // A page whose process is gone reads nothing, and Electron would write an error line for every line sent to it
      if (mainWindow && !mainWindow.webContents.isCrashed()) mainWindow.webContents.send('log:entry', entry);
    } catch { /* window already closed */ }
  });
  ipcMain.handle('log:getBuffer', () => Logger.getBuffer());
  ipcMain.handle('log:clear', () => { Logger.clearBuffer(); return true; });
  // Renderer → Log: the renderer console is stripped in production, so the renderer Logger sends warn/error/notice
  // through this channel. appendFromRenderer checks the types itself, masks tokens/cookies, limits to 20 lines/s + merges duplicate lines within 2 s.
  ipcMain.on('log:append', (_event, payload: { level?: unknown; msg?: unknown } | undefined) => {
    Logger.appendFromRenderer(payload?.level, payload?.msg);
  });

  // Open external link in browser
  // Only http, https, mailto (app/mainWindowLinks): links taken from messages, unknown links (file:, ms-msdt:…) can run programs.
  ipcMain.on('shell:openExternal', (_event, url: string) => {
    if (isExternalUrl(url)) shell.openExternal(url).catch(() => {});
  });

  ipcMain.handle('shell:openPath', async (_event, filePath: string) => {
    try {
      const resolved = FileStorageService.resolveAbsolutePath(filePath);
      if (!resolved || !fs.existsSync(resolved)) {
        return { success: false, error: tr('Không tìm thấy tệp đính kèm') };
      }
      const error = await shell.openPath(resolved);
      return error ? { success: false, error } : { success: true };
    } catch (error: any) {
      return { success: false, error: error?.message || tr('Không thể mở tệp') };
    }
  });

  ipcMain.handle('shell:openInApp', async (_event, url: string) => {
    try {
      if (!/^https?:\/\//i.test(url)) {
        return { success: false, error: tr('Chỉ hỗ trợ liên kết web http/https') };
      }

      if (!inAppBrowserWindow || inAppBrowserWindow.isDestroyed()) {
        inAppBrowserWindow = new BrowserWindow({
          width: 1180,
          height: 820,
          minWidth: 860,
          minHeight: 620,
          title: tr('Trình duyệt nội bộ'),
          autoHideMenuBar: true,
          parent: mainWindow ?? undefined,
          backgroundColor: '#131518',
          webPreferences: {
            contextIsolation: true,
            sandbox: true,
          },
        });
        inAppBrowserWindow.on('closed', () => {
          inAppBrowserWindow = null;
        });
      }

      await inAppBrowserWindow.loadURL(url);
      if (inAppBrowserWindow.isMinimized()) inAppBrowserWindow.restore();
      inAppBrowserWindow.show();
      inAppBrowserWindow.focus();
      return { success: true };
    } catch (error: any) {
      return { success: false, error: error?.message || tr('Không thể mở liên kết trong app') };
    }
  });

  // ── Administrator rights (Windows) ─────────────────────────────────────
  // If the app runs as "Run as administrator", Windows (UIPI) blocks dragging files from File Explorer into the app: all channels
  // cannot drag images / files. The UI asks once when the app opens to warn; `net session` only works when you have the rights.
  let elevatedCheck: Promise<boolean> | null = null;
  ipcMain.handle('app:isElevated', () => {
    if (process.platform !== 'win32') return false;
    elevatedCheck ??= new Promise<boolean>((resolve) => {
      require('child_process').execFile('net', ['session'], { windowsHide: true, timeout: 5000 }, (err: unknown) => resolve(!err));
    }).then((elevated) => {
      if (elevated) {
        Logger.warn('[Kéo thả] Deplao đang chạy bằng quyền quản trị (Run as administrator) — Windows chặn kéo-thả file '
          + 'từ File Explorer vào app. Mở lại Deplao bình thường để kéo-thả được.');
      }
      return elevated;
    });
    return elevatedCheck;
  });

  // ── Launch at login (Settings → Notifications → Start with the OS), saved per machine ──────────────
  ipcMain.handle('app:getAutoLaunch', () => getAutoLaunch().status());
  ipcMain.handle('app:setAutoLaunch', (_event, patch: { enabled?: boolean; hidden?: boolean }) => {
    try {
      return { success: true, ...getAutoLaunch().update(patch || {}) };
    } catch (error: any) {
      return { success: false, error: error?.message || String(error), ...getAutoLaunch().status() };
    }
  });

  // ── Badge / taskbar unread count ─────────────────────────────────
  ipcMain.on('app:setBadge', (_event, count: number) => {
    if (!mainWindow) return;
    if (process.platform === 'darwin') {
      app.setBadgeCount(count > 0 ? count : 0);
    } else if (process.platform === 'win32') {
      if (count > 0) {
        if (!currentIconIsDot) {
          currentIconIsDot = true;
          // Overlay dot on the taskbar (Windows native API - not affected by the icon cache)
          if (cachedOverlayDot && !cachedOverlayDot.isEmpty()) {
            mainWindow.setOverlayIcon(cachedOverlayDot, tr('{{count}} tin chưa đọc', { count }));
          }
          // The tray icon uses icon_dot (the tray is not cached)
          if (cachedDotIcon && !cachedDotIcon.isEmpty()) {
            tray?.setImage(cachedDotIcon);
          }
        }
        trayUnreadCount = count;
        refreshTrayTooltip();
      } else {
        if (currentIconIsDot) {
          currentIconIsDot = false;
          mainWindow.setOverlayIcon(null, '');
          if (cachedNormalIcon && !cachedNormalIcon.isEmpty()) {
            tray?.setImage(cachedNormalIcon);
          }
        }
        trayUnreadCount = 0;
        refreshTrayTooltip();
      }
    } else {
      try { app.setBadgeCount(count > 0 ? count : 0); } catch {}
    }
  });

  ipcMain.removeAllListeners('app:badgeImage');

  // ── Flash taskbar icon (blink notification) ──────────────────────
  ipcMain.on('app:flashFrame', (_event, { active }: { active: boolean }) => {
    if (!mainWindow) return;
    if (process.platform === 'darwin') {
      // macOS: uses dock.bounce('informational') → one gentle bounce
      // Store bounceId so cancelDockBounce() can cancel it when the window regains focus
      if (active && app.dock) {
        dockBounceId = app.dock.bounce('informational');
      } else if (!active) {
        cancelDockBounce();
      }
    } else {
      mainWindow.flashFrame(active);
    }
  });

  // ── Notification click → focus window + open thread ───────────────
  ipcMain.on('app:openThread', (_event, { zaloId, threadId, threadType }: { zaloId: string; threadId: string; threadType: number }) => {
    if (!mainWindow) return;

    // Restore + focus: on Windows, focus() is not always reliable when minimized
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.setAlwaysOnTop(true);
    mainWindow.focus();
    // Remove alwaysOnTop after 200ms - only needed to "kick" the window to the foreground
    setTimeout(() => { try { mainWindow?.setAlwaysOnTop(false); } catch {} }, 200);

    // Short delay to make sure the renderer is ready to receive IPC
    setTimeout(() => {
      try {
        mainWindow?.webContents.send('app:openThread', { zaloId, threadId, threadType });
      } catch {}
    }, 80);
  });
}

/**
 * Handle the deep link URL from the custom protocol deplao://
 *
 * Format:
 *   deplao://openChat?accountId=xxx&threadId=yyy&threadType=0&channel=zalo
 *
 * Add a new action by extending the switch(action) below.
 */
function handleDeepLink(url: string): void {
  try {
    const parsed = new URL(url);
    const action = parsed.hostname || parsed.pathname.replace(/^\//, '').split('?')[0];
    const params = Object.fromEntries(parsed.searchParams.entries());

    console.log(`[handleDeepLink] action="${action}" params=`, params);

    switch (action) {
      case 'openChat': {
        const accountId = params.accountId || params.zaloId || '';
        const threadId = params.threadId || '';
        const threadType = parseInt(params.threadType || '0', 10);
        const channel = (params.channel || 'zalo') as Channel;

        if (!accountId || !threadId) {
          console.warn('[handleDeepLink] Missing accountId or threadId');
          return;
        }

        // Call the same logic as the notification click → focus + send IPC
        if (!mainWindow) return;

        if (mainWindow.isMinimized()) mainWindow.restore();
        if (!mainWindow.isVisible()) mainWindow.show();
        mainWindow.setAlwaysOnTop(true);
        mainWindow.focus();
        setTimeout(() => { try { mainWindow?.setAlwaysOnTop(false); } catch {} }, 200);

        setTimeout(() => {
          try {
            mainWindow?.webContents.send('app:openThread', {
              zaloId: accountId,
              threadId,
              threadType,
            });
          } catch {}
        }, 80);
        break;
      }

      default:
        console.warn(`[handleDeepLink] Unknown action: "${action}"`);
    }
  } catch (err: any) {
    console.error('[handleDeepLink] Failed to parse URL:', url, err.message);
  }
}

/**
 * Ordered startup: scan all workspaces, start relays + connect Zalo for local workspaces FIRST,
 * THEN connect remote/employee workspaces. Ensures Boss is ready before employees connect.
 */
async function startupAllWorkspaces(): Promise<void> {
  const wsMgr = WorkspaceManager.getInstance();
  const db = DatabaseService.getInstance();
  const allWorkspaces = wsMgr.listWorkspaces();
  const localWorkspaces = allWorkspaces.filter(w => w.type === 'local');
  const remoteWorkspaces = allWorkspaces.filter(w => w.type === 'remote' && w.autoConnect);

  // ── Phase 1: Start relay servers for ALL local workspaces with relayAutoStart ──
  for (const ws of localWorkspaces) {
    if (!ws.relayAutoStart) continue;
    try {
      const HttpRelayService = (await import('../src/services/http/HttpRelayService')).default;
      const relay = HttpRelayService.getInstance();
      const port = ws.relayPort || 9900;
      const res = await relay.start(port); // start() is idempotent - skips if already running
      if (res?.success) {
        console.log(`[startupAllWorkspaces] Relay started on port ${res.port} for workspace "${ws.name}"`);
      }
    } catch (err: any) {
      console.error(`[startupAllWorkspaces] Relay start failed for "${ws.name}":`, err.message);
    }
  }

  // ── Phase 2: Auto-connect Zalo accounts for ALL local workspaces ──
  const LoginService = (await import('../src/services/login/LoginService')).default;
  const loginService = new LoginService();
  const connectedZaloIds = new Set<string>();

  for (const ws of localWorkspaces) {
    try {
      const dbPath = wsMgr.resolveDbPath(ws.dbPath || 'deplao-tool.db');
      if (!dbPath || !require('fs').existsSync(dbPath)) continue;

      // Read accounts from this workspace's DB (without switching active DB)
      const accounts = db.queryOtherDb<any[]>(dbPath, (otherDb) => {
        const rows = otherDb.prepare("SELECT * FROM accounts WHERE is_active = 1 AND (channel = 'zalo' OR channel IS NULL)").all();
        return rows;
      });

      for (const acc of accounts) {
        if (connectedZaloIds.has(acc.zalo_id)) continue; // already connected
        try {
          const decryptedCookies = decryptCookiesForStartup(acc.cookies || '');
          console.log(`[startupAllWorkspaces] ${acc.zalo_id}: raw prefix="${(acc.cookies || '').substring(0, 20)}" → decrypted prefix="${decryptedCookies.substring(0, 40)}" len=${decryptedCookies.length}`);
          const connected = await loginService.connectUser({
            cookies: decryptedCookies,
            imei: acc.imei || '',
            userAgent: acc.user_agent || acc.userAgent || '',
          });
          if (!connected) {
            console.warn(`[startupAllWorkspaces] Zalo ${acc.zalo_id} did not connect from workspace "${ws.name}"; its saved session may need to be signed in again.`);
            continue;
          }
          connectedZaloIds.add(acc.zalo_id);
          console.log(`[startupAllWorkspaces] Connected Zalo ${acc.zalo_id} from workspace "${ws.name}"`);
        } catch (err: any) {
          console.warn(`[startupAllWorkspaces] Failed to connect ${acc.zalo_id} from "${ws.name}":`, err.message);
        }
      }
    } catch (err: any) {
      console.warn(`[startupAllWorkspaces] Failed to load accounts from "${ws.name}":`, err.message);
    }
  }

  // ── Phase 3: Connect remote/employee workspaces (Boss must be ready first) ──
  if (remoteWorkspaces.length > 0) {
    console.log(`[startupAllWorkspaces] Connecting ${remoteWorkspaces.length} remote workspace(s)...`);
    await HttpConnectionManager.getInstance().connectAutoWorkspaces();
  }
  HttpConnectionManager.getInstance().startHealthCheck(60_000);
}

// ─── Cloudflare (fixed address, R2 media, DB sync): optional, off by default ─────────────────
// The module is required late: a load / init error in one module does not break app startup.
type CloudLifecycleModule = { init(): Promise<void>; shutdown(): Promise<void> };
let cloudModulesStarted = false;
let cloudShutdownState: 'idle' | 'running' | 'done' = 'idle';

/** Cloudflare only runs on the host machine (not on an employee machine). */
function cloudAllowedHere(): boolean {
  try {
    return require('../src/utils/app/AppModeManager').default.getInstance().getMode() !== 'employee';
  } catch {
    return true;
  }
}

function loadCloudModules(): Array<{ name: string; mod: CloudLifecycleModule }> {
  const loaders: Array<[string, () => CloudLifecycleModule]> = [
    ['tunnel', () => (require('../src/services/cloudflare/tunnel') as typeof import('../src/services/cloudflare/tunnel')).cloudTunnel],
    ['media', () => (require('../src/services/cloudflare/media') as typeof import('../src/services/cloudflare/media')).cloudMedia],
    ['db', () => (require('../src/services/cloudflare/dbsync') as typeof import('../src/services/cloudflare/dbsync')).cloudDb],
    // Usage counter for storage (R2 / Google Drive): written to disk on quit (normally written in batches every ~15 s)
    ['usage', () => {
      const { cloudflare } = require('../src/services/cloudflare/CloudflareService') as typeof import('../src/services/cloudflare/CloudflareService');
      return { init: async () => undefined, shutdown: async () => { cloudflare.usage.flush(); } };
    }],
  ];
  const out: Array<{ name: string; mod: CloudLifecycleModule }> = [];
  for (const [name, load] of loaders) {
    try {
      const mod = load();
      if (mod) out.push({ name, mod });
    } catch (err: any) {
      console.error(`[main] Cloudflare ${name}: không nạp được module:`, err?.message || err);
    }
  }
  return out;
}

/** Start the Cloudflare module (re-enables the tunnel / R2 queue / DB sync if they were on). Does not throw. */
async function startCloudModules(): Promise<void> {
  if (cloudModulesStarted || !cloudAllowedHere()) return;
  cloudModulesStarted = true;
  for (const { name, mod } of loadCloudModules()) {
    try {
      await mod.init();
    } catch (err: any) {
      console.error(`[main] Cloudflare ${name} init error:`, err?.message || err);
    }
  }
}

/** Stop the Cloudflare module on quit (deletes nothing on Cloudflare), waiting at most timeoutMs. */
async function shutdownCloudModules(timeoutMs: number): Promise<void> {
  const tasks = loadCloudModules().map(({ name, mod }) => Promise.resolve()
    .then(() => mod.shutdown())
    .catch((err: any) => console.warn(`[main] Cloudflare ${name} shutdown error:`, err?.message || err)));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), timeoutMs); });
  const result = await Promise.race([Promise.all(tasks).then(() => 'done' as const), timeout]);
  clearTimeout(timer);
  if (result === 'timeout') console.warn(`[main] Cloudflare shutdown quá ${timeoutMs} ms — thoát tiếp`);
}

/**
 * local-media://: a file that is not on the machine → asks the R2 media module (null when R2 is off / the file is not on R2). Does not throw.
 * Short wait (4 s) when the UI still has the channel's CDN link to show instead: the image appears at once, and R2 keeps downloading in the background for next time;
 * long wait (45 s) when the UI says R2 is the only source (CDN link expired / missing: `?cw=long`).
 */
const CLOUD_MEDIA_WAIT_SHORT_MS = 4_000;
const CLOUD_MEDIA_WAIT_LONG_MS = 45_000;
async function resolveMissingMediaFromCloud(absPath: string, waitMs: number): Promise<string | null> {
  if (!cloudAllowedHere()) return null;
  try {
    const { cloudMedia } = require('../src/services/cloudflare/media') as typeof import('../src/services/cloudflare/media');
    const resolved = await cloudMedia.resolveMissingMediaFile(absPath, { waitMs });
    if (!resolved) return null;
    return (await fs.promises.stat(resolved).then(() => true, () => false)) ? resolved : null;
  } catch {
    return null;
  }
}

/**
 * local-media:// on macOS / Linux: the host form of a standard URL lower-cases the first folder of the path ("/Users/me/a.jpg"
 * arrives as "/users/me/a.jpg"). A case-insensitive disk finds it anyway; on a case-sensitive one, use the real name of
 * that folder from "/". null when there is no other spelling.
 */
async function withRealRootFolderCase(absPath: string): Promise<string | null> {
  const match = /^\/([^/]+)(\/.*)?$/.exec(absPath);
  if (!match) return null;
  const names = await fs.promises.readdir('/').catch(() => [] as string[]);
  const real = names.find((name) => name !== match[1] && name.toLowerCase() === match[1].toLowerCase());
  return real ? `/${real}${match[2] || ''}` : null;
}

/**
 * Video diagnostics for video served via local-media: HEVC (Chromium cannot play it), moov not within the first 64 KB (not
 * faststart, so <video> cannot read the info). Once per file per session, read asynchronously in the background. Before, it opened and read
 * 64 KB synchronously on the main process for EVERY Range request of the video player.
 */
const checkedVideoContainers = new Set<string>();
function checkVideoContainerOnce(absPath: string, fileSize: number): void {
  if (checkedVideoContainers.has(absPath)) return;
  if (checkedVideoContainers.size >= 2000) checkedVideoContainers.clear();
  checkedVideoContainers.add(absPath);
  void (async () => {
    const handle = await fs.promises.open(absPath, 'r');
    try {
      const scanBuf = Buffer.alloc(Math.min(fileSize, 64 * 1024));
      const { bytesRead } = await handle.read(scanBuf, 0, scanBuf.length, 0);
      if (bytesRead < 12) return;
      const brand = scanBuf.toString('ascii', 8, 12);
      if (brand.includes('hvc1') || brand.includes('hev1')) {
        console.warn(`[local-media] WARNING: HEVC/H.265 codec detected (brand=${brand}) - may not play in Chromium!`);
      }
      let offset = 0;
      let moovFound = false;
      while (offset < bytesRead - 8) {
        const boxSize = scanBuf.readUInt32BE(offset);
        if (scanBuf.toString('ascii', offset + 4, offset + 8) === 'moov') { moovFound = true; break; }
        if (boxSize < 8) break; // invalid box
        offset += boxSize;
      }
      if (!moovFound) {
        console.warn(`[local-media] WARNING: moov atom NOT found in first 64KB of ${path.basename(absPath)} - file is NOT faststart.`);
      }
    } finally {
      await handle.close().catch(() => {});
    }
  })().catch((err: any) => console.warn(`[local-media] Could not read video header: ${err?.message || err}`));
}

/**
 * before-quit: delays quitting by up to ~3 s so the Cloudflare module can stop cleanly (cloudflared, R2 queue, DB sync) while the DB
 * is still open, then calls app.quit() again: the second before-quit run does the cleanup as before. true = quit was delayed.
 */
function deferQuitForCloudShutdown(event: { preventDefault(): void }): boolean {
  if (!cloudModulesStarted || cloudShutdownState === 'done') return false;
  event.preventDefault();
  if (cloudShutdownState === 'running') return true;
  cloudShutdownState = 'running';
  shutdownCloudModules(3000).finally(() => {
    cloudShutdownState = 'done';
    app.quit();
  });
  return true;
}

app.whenReady().then(async () => {
  // Main thread blocked ≥ 1 s (sync SQLite, long loops…) → Log "[Hiệu năng] …" (performance) to find the cause of "Not Responding".
  startMainThreadWatchdog();
  // RAM per process (main, windows by name, GPU…) → Log "[Hiệu năng] RAM Deplao …" (performance) every 30 minutes, and
  // "[Hiệu năng] RAM cao …" as soon as one process passes 1.5 GB
  startMemoryMonitor(() => app.getAppMetrics(), {
    labels: createProcessLabeler({
      mainContents: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null),
      inAppBrowserContents: () => (inAppBrowserWindow && !inAppBrowserWindow.isDestroyed() ? inAppBrowserWindow.webContents : null),
      allContents: () => webContents.getAllWebContents(),
    }),
  });
  // Heavy DB reads (opening a conversation, searching messages, lists of images / files / conversations) run in the read worker, not blocking the main thread
  dbReads.enable({ log: (msg) => Logger.warn(msg) });
  // Copying the SQLite WAL back into the DB file runs in a worker: saving messages never waits for a busy disk on the main thread
  walCheckpoints.enable({ log: (msg) => Logger.warn(msg) });
  // Telegram file downloads / uploads: the AES-IGE cipher of big MTProto packets runs in a worker thread, not on the main thread
  telegramCrypto.enable({ log: (msg) => Logger.warn(msg) });
  installTelegramCryptoOffload({ runner: telegramCrypto, log: (msg) => Logger.warn(msg) });
  // A resume wakes the Electron main process and background sync services, but
  // Chromium's requests to Vite can remain suspended. The blank screen in dev
  // is therefore a renderer recovery problem, not a stopped message listener.
  // Heavy background work (DB base snapshot, media scan, Telegram message catch-up) waits until the machine wakes / unlocks, and stops when the machine
  // goes to sleep midway: running it right at boot pushes the disk to 100 % and the app freezes (utils/startup/systemIdle.ts).
  // powerMonitor does not report on some machines (Modern Standby): a 30-second tick detects that the machine just woke up
  startWakeWatch();
  // Sleep / wake in Settings → Logs, to line them up with "[Hiệu năng] Giao diện bận …" and "Luồng chính bị chặn …".
  // On wake / unlock the main window is asked for a fresh picture and the time until it paints is logged (app/wakeRepaint).
  const wakePaint = createWakePaintCheck({
    now: () => Date.now(),
    log: (message) => Logger.log(message),
    warn: (message) => Logger.warn(message),
    setTimer: (fn, ms) => { (setTimeout(fn, ms) as any).unref?.(); },
    onNoPaint: () => {
      void reloadIfAppNotStarted('Không vẽ lại sau khi máy thức dậy');
      void blankWindow.check();
    },
  });
  // A window that goes black or freezes while it stays focused sends no event
  setInterval(() => { void blankWindow.check(); }, BLANK_CHECK_EVERY_MS).unref();
  ipcMain.on(WAKE_PAINT_DONE, (event, id) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;
    wakePaint.painted(id);
  });
  let lastPowerLog = '';
  onSystemPower((ev) => {
    if (ev !== lastPowerLog) { // powerMonitor and the wake watch can both report the same wake
      lastPowerLog = ev;
      Logger.log(`[Hiệu năng] ${ev === 'suspend' ? 'Máy ngủ' : ev === 'unlock' ? 'Mở khoá màn hình' : 'Máy thức dậy'}`);
    }
    if (ev === 'suspend') return;
    wakePaint.start(mainWindow);
    // Here, not in powerMonitor 'resume': Modern Standby often sends no resume, only the wake watch notices the wake
    recoverDevRendererAfterWake(ev === 'unlock' ? 'Screen unlock' : 'System resume');
  });
  // A GPU / utility process that crashed or was killed (e.g. the GPU process lost at wake) in Settings → Logs
  app.on('child-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return;
    Logger.warn(`[main] Child process gone: ${details.type}${details.name ? ` (${details.name})` : ''} ${details.reason} exitCode=${details.exitCode}`);
  });
  powerMonitor.on('suspend', () => {
    noteSystemPower('suspend');
    if (isDev) {
      devRendererSystemSuspended = true;
      console.log('[main] System suspend detected; monitoring Vite renderer on resume');
    }
  });
  // Channel connections that cannot notice a sleep by themselves (Telegram user MTProto, Go bridges) are probed on wake,
  // in production as well as dev: see the onResume of each channel runtime (electron/app/channelRuntimes.ts).
  powerMonitor.on('unlock-screen', () => {
    noteSystemPower('unlock');
    notifyChannelsResume('unlock-screen');
  });
  powerMonitor.on('resume', () => {
    // The dev page recovery runs in the onSystemPower listener above (it also hears the wake watch)
    noteSystemPower('resume');
    notifyChannelsResume('resume');
  });

  // ── Register local-media:// protocol handler ───────────────────────────
  // Supports Range requests for video/audio streaming (seeking, partial load)
  protocol.handle('local-media', async (request) => {
    try {
      // local-media returns ACAO * and bypasses CSP: only the app's own pages may read it. Plugins, the internal browser,
      // Telegram Mini apps… (Origin other than the app) are blocked so they cannot read any file on the machine.
      if (require('../src/services/plugins/PluginProtocol').isBlockedMediaRequest(request.headers, (request as any).referrer, 'http://localhost:27799')) {
        return new Response('Forbidden', { status: 403 });
      }
      // Facebook CDN video (shared reels): fetched with the Referer the CDN requires and streamed (facebookVideoStream)
      if (isFacebookVideoStreamUrl(request.url)) return await streamFacebookVideo(request, { agentFor: facebookAccountAgent });
      const requestUrl = new URL(request.url);
      // Host form from Chromium ("local-media://d/dir/a.mp4") or slash form → "D:/dir/a.mp4", "media/…" (Windows), "/…"
      let filePath = localMediaUrlToPath(request.url, { windows: process.platform === 'win32' });
      // The UI's hint for when the file must come from R2: 'long' = no other source is left (channel CDN expired / missing).
      const cloudWaitMs = requestUrl.searchParams.get('cw') === 'long' ? CLOUD_MEDIA_WAIT_LONG_MS : CLOUD_MEDIA_WAIT_SHORT_MS;

      const configFolder = path.dirname(FileStorageService.getBaseDir());
      // console.log(`[local-media] Request: url=${request.url} → filePath=${filePath} configFolder=${configFolder}`);

      // Asynchronous file checks: existsSync / statSync / reading the start of the video on the main process for each image and each request
      // video Range requests froze the whole app when the disk was busy (machine short on RAM for pagefile writes, other apps reading and writing a lot).
      const statFile = (p: string) => fs.promises.stat(p).then((s) => (s.isFile() ? s : null), () => null);
      let stat: fs.Stats | null;
      if (!path.isAbsolute(filePath)) {
        // Relative path: "media/zaloId/date/img.jpg" → configFolder/media/zaloId/...
        filePath = path.join(configFolder, filePath);
        stat = await statFile(filePath);
      } else {
        stat = await statFile(filePath);
        if (!stat && process.platform !== 'win32') {
          // Host form lower-cases the first folder ("/Users/…" arrives as "/users/…"): match it on a case-sensitive disk
          const realCase = await withRealRootFolderCase(filePath);
          const found = realCase ? await statFile(realCase) : null;
          if (found) { filePath = realCase!; stat = found; }
        }
        if (!stat) {
          // Absolute path but file not found (old drive/folder after move).
          const normalized = filePath.replace(/\\/g, '/');
          const mediaIdx = normalized.lastIndexOf('/media/');
          if (mediaIdx >= 0) {
            const relativePart = normalized.slice(mediaIdx + 1); // "media/zaloId/..."
            filePath = path.join(configFolder, relativePart);
            stat = await statFile(filePath);
          }
        }
      }

      if (!stat) {
        // Fallback: file might be missing extension (DB migration bug)
        const dir = path.dirname(filePath);
        const base = path.basename(filePath);
        for (const candidateExt of ['.jpg', '.png', '.webp', '.mp4', '.ogg', '.mp3']) {
          const candidate = path.join(dir, base + candidateExt);
          const found = await statFile(candidate);
          if (found) { filePath = candidate; stat = found; break; }
        }
      }

      if (!stat) {
        // Fallback: check old Telegram media location (userData/telegram_media/)
        const oldTelegramPath = path.join(app.getPath('userData'), 'telegram_media', path.basename(filePath));
        const found = await statFile(oldTelegramPath);
        if (found) { filePath = oldTelegramPath; stat = found; }
      }

      if (!stat) {
        // R2 media (optional, off by default): files cleaned off the machine / a newly restored machine → download them again from R2.
        const fromCloud = await resolveMissingMediaFromCloud(path.resolve(filePath), cloudWaitMs);
        if (fromCloud) { filePath = fromCloud; stat = await statFile(filePath); }
      }

      if (!stat) {
        // A stale DB reference is expected after media cleanup or moving the
        // storage folder. Return 404 for the renderer fallback without flooding
        // the Electron log once per visible avatar/message.
        return new Response('Not Found', { status: 404 });
      }

      const absPath = path.resolve(filePath);
      const fileSize = stat.size;
      const ext = path.extname(absPath).toLowerCase();

      // Video diagnostics (HEVC, not faststart): once per file, read in the background, the response is not kept
      if (ext === '.mp4' || ext === '.mov') checkVideoContainerOnce(absPath, fileSize);
      const mimeTypes: Record<string, string> = {
        '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
        '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
        '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
        '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
        '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
      };
      const contentType = mimeTypes[ext] || 'application/octet-stream';

      // ── Range request support (needed for <video> seeking/streaming) ──
      const rangeHeader = request.headers.get('range');
      const corsHeaders = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range',
        'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
      };

      // Handle CORS preflight
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders });
      }

      // Asynchronous file streaming. Before, readFileSync read the WHOLE file on the main process for each request, and with video
      // every Range request (the player sends many requests), so opening a conversation with many images / videos blocked the main
      // process: IPC (messages, pinned messages…) and other images had to queue up and wait.
      const fileBody = (range?: { start: number; end: number }) =>
        Readable.toWeb(fs.createReadStream(absPath, range)) as unknown as ReadableStream;

      if (rangeHeader) {
        // Parse "bytes=start-end" or "bytes=start-"
        const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
        if (match) {
          const start = match[1] ? parseInt(match[1], 10) : 0;
          const end = Math.min(match[2] ? parseInt(match[2], 10) : fileSize - 1, fileSize - 1);
          if (start > end) {
            return new Response(null, {
              status: 416,
              headers: { 'Content-Range': `bytes */${fileSize}`, ...corsHeaders },
            });
          }
          const chunkSize = end - start + 1;

          // console.log(`[local-media] Range request: bytes=${start}-${end}/${fileSize} (chunk=${chunkSize})`);

          return new Response(fileBody({ start, end }), {
            status: 206,
            headers: {
              'Content-Type': contentType,
              'Content-Length': String(chunkSize),
              'Content-Range': `bytes ${start}-${end}/${fileSize}`,
              'Accept-Ranges': 'bytes',
              ...corsHeaders,
            },
          });
        }
      }

      // ── Full file response (no Range header) ──
      return new Response(fileBody(), {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(fileSize),
          'Accept-Ranges': 'bytes',
          ...corsHeaders,
        },
      });
    } catch (err: any) {
      console.error('[local-media] Protocol handler error:', err.message);
      return new Response('Internal Error', { status: 500 });
    }
  });

  // Initialize workspace manager (must be BEFORE database init)
  WorkspaceManager.getInstance().initialize();

  // Initialize database
  await DatabaseService.getInstance().initialize();

  // ── Migrate absolute local_paths → relative ──────────────────────────────
  // Defer this compatibility work until the renderer has had time to paint.
  // DatabaseService records completion, so it never scans the message table on
  // every app launch again.
  let startupPathMigrationScheduled = false;
  const runStartupPathMigration = () => {
    if (startupPathMigrationScheduled) return;
    startupPathMigrationScheduled = true;
    setTimeout(() => {
      try {
        const migrated = DatabaseService.getInstance().migrateAllAbsolutePathsToRelative();
        if (migrated > 0) {
          console.log(`[main] Startup migration: converted ${migrated} message(s) to relative paths`);
        }
      } catch (e: any) {
        console.warn(`[main] Startup path migration failed: ${e.message}`);
      }
    }, 30_000).unref();
  };

  // ── Anti-debug: check whether a debugger is attached (production / staging only) ──────────
  if (!isDev) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const inspector = require('inspector') as typeof import('inspector');
    if (inspector.url()) {
      app.quit();
      process.exit(1);
    }
    setInterval(() => {
      if (inspector.url()) {
        app.quit();
      }
    }, 30_000);
  }


  loadIcons();

  // ── Register deplao:// as default protocol client ─────────────────────
  // Let the OS open the app when a deplao:// link is clicked in the browser
  //
  // ⚠️ Production: the app is packaged → setAsDefaultProtocolClient works correctly.
  // ⚠️ Development: do NOT call setAsDefaultProtocolClient - use the manual registration script
  //    (see the guide in agents/references/deep-link-feature.md)
  if (app.isPackaged) {
    if (!app.isDefaultProtocolClient('deplao')) {
      app.setAsDefaultProtocolClient('deplao');
    }
  }

  // The OS launches the app at sign-in: runs in the background if the user chose that
  try { startHiddenAtLogin = getAutoLaunch().startHidden(process.argv); } catch { startHiddenAtLogin = false; }
  createWindow();
  createTray();
  registerWindowControls();
  // Launch at login: on by default (machines updated from an old build too), keeps the current run path
  try {
    const autoLaunch = getAutoLaunch().syncAtStartup();
    Logger.log(`[main] Tự mở cùng máy: ${!autoLaunch.supported ? 'không áp dụng (bản dev)' : autoLaunch.enabled ? 'bật' : 'tắt'}`
      + `${autoLaunch.blocked ? ' (hệ điều hành đang chặn)' : ''}`);
  } catch (err: any) {
    Logger.warn(`[main] Tự mở cùng máy lỗi: ${err?.message || err}`);
  }

  // `ready-to-show` is a Chromium paint signal, not proof that React has
  // mounted. Start network recovery only after the renderer itself reports a
  // committed frame, otherwise a slow cold Vite load competes with Telegram,
  // Zalo and Facebook recovery on the main process.
  ipcMain.on('app:rendererReady', (event) => {
    if (event.sender !== mainWindow?.webContents) return;
    rendererReportedReady = true;
    bootWatchdog?.ready();
    console.log('[main] Renderer app mounted');
    onRendererReportedReady?.();
  });
  // Boot screen still up after a while (preload): one line for Settings → Logs, so the next stuck start can be explained
  ipcMain.on('app:bootSlow', (event, info: { waitedMs?: number; readyState?: string; appStarted?: boolean; online?: boolean } = {}) => {
    if (event.sender !== mainWindow?.webContents) return;
    Logger.warn(`[Khởi động] Giao diện chưa hiện sau ${Math.round(Number(info.waitedMs || 0) / 1000)} s`
      + ` (trang: ${String(info.readyState || '?')}, app: ${info.appStarted ? 'đang chạy' : 'chưa chạy'}, mạng: ${info.online === false ? 'mất' : 'có'})`);
  });
  // The user pressed Tải lại on the boot screen
  ipcMain.on('app:bootRetry', (event, info: { waitedMs?: number } = {}) => {
    if (event.sender !== mainWindow?.webContents || !mainWindow || mainWindow.isDestroyed()) return;
    Logger.warn(`[Khởi động] Người dùng bấm Tải lại sau ${Math.round(Number(info.waitedMs || 0) / 1000)} s`);
    void rendererReplacer.userReload();
  });
  // Once the UI has loaded the conversation list → heavy background work only starts when the main thread is idle (catch-up sync of old messages
  // Telegram…) - see src/utils/startup/startupSettle.ts. Running it right at app launch makes the app stutter.
  ipcMain.on('app:uiSettled', (event) => {
    if (event.sender !== mainWindow?.webContents) return;
    console.log('[main] Renderer UI settled');
    settleWhenMainIdle('renderer UI loaded');
  });

  // ── Handle the deep link from the initial launch (first instance) ──────────
  // When a deplao:// link is clicked for the first time:
  //   - Production (correct): the URL is in process.argv[1] or after a `--`
  //   - Dev / wrong config: Electron receives the URL in argv[1] instead of the main script path
  const initialDeepLink = process.argv.find((arg) => arg.startsWith('deplao://'));
  if (initialDeepLink) {
    setTimeout(() => handleDeepLink(initialDeepLink), 3000);
  }

  // Register all IPC handlers
  registerDefaultChannelRuntimes();
  registerLoginIpc(mainWindow);
  registerZaloIpc();
  registerDatabaseIpc();
  registerChatIpc();
  registerFileIpc();
  registerCRMIpc();
  registerWorkflowIpc();
  registerIntegrationIpc();
  registerMapsIpc();
  registerAIAssistantIpc();
  registerUtilIpc();
  registerEmployeeIpc();
  registerRelayIpc();
  registerWorkspaceIpc(mainWindow);
  registerChannelIpcs();
  registerProxyIpc();
  registerErpTaskIpc();
  registerErpCalendarIpc();
  registerErpNoteIpc();
  registerErpNotificationIpc();
  registerErpHrmIpc();
  registerLockScreenIpc();
  registerLibraryIpc();
  registerMobileSyncIpc();
  registerZaloCallIpc();
registerCallSettingsIpc();
  registerCloudflareIpc();
  registerApiIpc();
  // AI agents (MCP): the IPC now; the listener only opens after the app has settled and only while its switch is on (mcpRuntime).
  registerMcpIpc();
  initMcpRuntime({
    isWindowFocused: () => !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused(),
    flashWindow: startDockBounce,
    pendingApprovalsChanged: (count) => { mcpPendingApprovals = count; refreshTrayTooltip(); },
  });
  ApiPlatform.getInstance().configure({
    handlers: ipcHandlerRegistry,
    onBeforeSend: (channel, cb) => EventBroadcaster.onBeforeSend(channel, cb),
    serverUrls: () => {
      try {
        const HttpRelayService = require('../src/services/http/HttpRelayService').default;
        const st = HttpRelayService.getInstance().getStatus();
        const urls = [`http://127.0.0.1:${st.port}/api`];
        if (st.tunnelUrl) urls.unshift(`${String(st.tunnelUrl).replace(/\/+$/, '')}/api`);
        return urls;
      } catch {
        return [];
      }
    },
  });
  // Events for the API/plugins: only registers the hook; writes nothing until someone uses the API.
  ApiPlatform.getInstance().startEvents();
  // Plugins: IPC + protocol deplao-plugin://; enabled plugins start after the window is shown.
  registerPluginIpc();
  // UI language: language picker IPC. A change rebuilds the tray menu (its labels are translated).
  registerI18nIpc({ onLanguageChanged: () => { if (tray) tray.setContextMenu(buildTrayMenu()); } });
  try {
    const PluginsPlatform = require('../src/services/plugins/PluginsPlatform').default;
    const { forkElectron } = require('../src/services/plugins/PluginSandbox');
    const { handlePluginRequest } = require('../src/services/plugins/PluginProtocol');
    PluginsPlatform.getInstance().init({
      fork: forkElectron,
      notifyRenderer: (channel: string, payload: any) => {
        try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload); } catch {}
      },
    });
    protocol.handle('deplao-plugin', (request) => handlePluginRequest(request as any, {
      activeRecord: (id: string) => PluginsPlatform.getInstance().activeRecord(id),
      devOrigin: 'http://localhost:27799',
    }));
    setTimeout(() => {
      PluginsPlatform.getInstance().start().catch((err: any) => console.error('[main] plugins start:', err?.message || err));
    }, 4500);
  } catch (err: any) {
    console.error('[main] plugins init error:', err?.message || err);
  }
  // Show the renderer before starting network listeners. At startup this account
  // can have a large Telegram recovery queue and a Zalo WebSocket login; doing
  // both while Chromium is still loading leaves the window hidden and makes the
  // app appear stuck even though the main process is busy.
  let connectorStartupStarted = false;
  const startConnectorServices = () => {
    if (connectorStartupStarted) return;
    connectorStartupStarted = true;
    console.log('[main] Renderer visible; starting channel connectors');
    // If the renderer does not report that the UI has finished loading (app:uiSettled), start the background work anyway after 60 seconds
    armStartupSettleFallback(60_000);

    // Each channel runtime: reconnect its saved accounts, then its watchdogs (Facebook wake reconnect, Telegram bot health
    // check), in registration order. Zalo connects through startupAllWorkspaces below.
    startChannelConnectors();
    // One-time: Telegram messages sent before 26.10.3 carry the machine's clock time → re-sort them by the adjacent message on Telegram (after the app has settled).
    // An employee machine only keeps a copy of Boss's DB → do not modify it.
    try {
      if (require('../src/utils/app/AppModeManager').default.getInstance().getMode() !== 'employee') {
        require('../src/services/telegram/messages/telegramSentTimestampRepair').scheduleTelegramSentTimestampRepair();
      }
    } catch (err: any) {
      console.error('[main] telegram sent timestamp repair schedule error:', err?.message || err);
    }
    try {
      if (require('../src/utils/app/AppModeManager').default.getInstance().getMode() !== 'employee') {
        require('../src/services/ai/assistantFileRepair').scheduleAssistantFileRepair();
      }
    } catch (err: any) {
      console.error('[main] assistant file repair schedule error:', err?.message || err);
    }
    // Ordered startup: relay + Zalo for local workspaces, then remote workspaces.
    setTimeout(() => startupAllWorkspaces().catch(err => {
      console.error('[main] startupAllWorkspaces error:', err.message);
    }), 500);
    // Cloudflare (optional, off by default): after the DB + relay have started; does not block startup.
    setTimeout(() => { void startCloudModules(); }, 5000);
  };
  onRendererReportedReady = () => {
    startConnectorServices();
    runStartupPathMigration();
  };
  if (rendererReportedReady) onRendererReportedReady();
  // Keep a late fallback for a broken renderer, but give the renderer enough
  // time to recover first. Starting all listeners at 8 seconds kept a blank
  // window busy with recovery work and obscured the actual renderer failure.
  setTimeout(() => {
    if (!connectorStartupStarted) {
      console.warn('[main] Connector startup fallback: renderer did not report ready');
      startConnectorServices();
      runStartupPathMigration();
    }
  }, 30_000).unref();
  // Resume any active CRM campaigns after restart
  setTimeout(() => CRMQueueService.getInstance().resumeActiveCampaigns(), 3000);
  // Initialize ERP Calendar reminders scheduler
  setTimeout(() => {
    try {
      const ErpCalendarService = require('../src/services/erp/ErpCalendarService').default;
      ErpCalendarService.getInstance().initSchedulers();
    } catch (err: any) { console.error('[main] ErpCalendar scheduler init error:', err.message); }
  }, 3500);
  // Initialize ERP Notification cron (due-soon + overdue)
  setTimeout(() => {
    try {
      const ErpNotificationService = require('../src/services/erp/ErpNotificationService').default;
      ErpNotificationService.getInstance().startSchedulers();
    } catch (err: any) { console.error('[main] ErpNotification scheduler init error:', err.message); }
  }, 3700);
  // Initialize Workflow Engine after a short delay to ensure DB is ready
  setTimeout(() => WorkflowEngineService.getInstance().initialize(), 2000);
  // Initialize Integration Registry. integration:payment → trigger.payment is registered automatically by WorkflowEngineService
  // (rehookEvents): adding a hook here would run every payment workflow twice.
  setTimeout(() => IntegrationRegistry.initialize(), 2500);
  // Public API v1: auto-starts the API server if the user turned on "Tự bật khi mở app" (start when the app opens) (off by default).
  setTimeout(async () => {
    try {
      const { getApiSettingBool } = require('../src/services/api/settings');
      if (!getApiSettingBool('api_server_autostart')) return;
      const AppModeManager = require('../src/utils/app/AppModeManager').default;
      if (AppModeManager.getInstance().getMode() === 'employee') return;
      const HttpRelayService = (await import('../src/services/http/HttpRelayService')).default;
      const relay = HttpRelayService.getInstance();
      if (relay.getStatus().running) return;
      const res = await relay.start();
      console.log('[main] API server autostart:', res?.success ? `port ${res.port}` : res?.error);
    } catch (err: any) {
      console.error('[main] API server autostart error:', err?.message || err);
    }
  }, 3600);

  // Initialize Webhook Gateway (port 9889)
  setTimeout(() => {
    WebhookGatewayService.getInstance().start().then(result => {
      if (result.success) {
        console.log('[main] WebhookGateway started on port ' + result.port);
      }
    });
  }, 3000);

  // Initialize Tracking Service (runs only in the production build)
  setTimeout(() => {
    try {
      TrackingService.getInstance().start();
    } catch (err: any) {
      console.error('[main] TrackingService init error:', err.message);
    }
  }, 5000);

  // ─── Media cleanup scheduler (automatically deletes old media) ─────────────────────
  // Runs every day at 3:00 AM and checks all accounts that have auto-delete configured
  const mediaCleanupJob = cron.schedule('0 3 * * *', async () => {
    console.log('[MediaCleanup] Running daily scheduled cleanup...');
    try {
      const DatabaseService = require('../src/services/database/DatabaseService').default;
      const FileStorageService = require('../src/services/file/FileStorageService').default;
      const db = DatabaseService.getInstance();
      const accounts = db.getAccounts();

      for (const acc of accounts) {
        const config = db.getMediaAutoDeleteConfig(acc.zalo_id);
        if (config?.enabled && config.days > 0) {
          const deleted = FileStorageService.cleanupOldMedia(acc.zalo_id, config.days);
          if (deleted > 0) {
            console.log(`[MediaCleanup] Cleaned ${deleted} dirs for ${acc.zalo_id}`);
          }
        }
      }
      console.log('[MediaCleanup] Daily cleanup completed');
    } catch (err: any) {
      console.error('[MediaCleanup] Error:', err.message);
    }
  });
  console.log('[MediaCleanup] Scheduler initialized - runs daily at 3:00 AM');

  if (!isDev) {
    startAppUpdates({
      updater: autoUpdater,
      ipc: ipcMain,
      send: (channel, data) => mainWindow?.webContents.send(channel, data),
      onBeforeQuitForUpdate: (listener) => { nativeAutoUpdater.on('before-quit-for-update', listener); },
      allowQuit: () => { isQuitting = true; },
    });
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
    setTimeout(() => {
      console.warn('[main] Force-exit after 5s timeout (window-all-closed)');
      process.exit(0);
    }, 5000).unref();
  }
});

app.on('activate', () => {
  if (mainWindow === null) createWindow();
  else { mainWindow.show(); mainWindow.focus(); }
});

app.on('before-quit', (event) => {
  // Cloudflare: stop the tunnel / R2 queue / DB sync first (≤ ~3 s), then quit again and run the rest below as before.
  if (deferQuitForCloudShutdown(event)) return;
  isQuitting = true;

  // Stop the plugin processes (deactivate ≤ 5 s in the background; the utilityProcess closes by itself when the app quits).
  try {
    const PluginsPlatform = require('../src/services/plugins/PluginsPlatform').default;
    void PluginsPlatform.getInstance().stop();
  } catch {}

  // AI agents (MCP): writes the audit log now (before the DB closes below) and closes the listener in the background.
  try { void stopMcpRuntime(); } catch {}

  // ── Clean up background services that keep the event loop alive ──────────────────────
  // If they are not cleaned up, CRM timers / cron / the webhook server keep the process alive,
  // the app "quits" but keeps running in the background in Task Manager.
  try {
    // Stop all CRM queue timers
    const crmTimers = CRMQueueService.getInstance() as any;
    if (crmTimers?.timers) {
      for (const [zaloId, timer] of crmTimers.timers) {
        clearInterval(timer);
      }
      crmTimers.timers.clear();
    }
  } catch {}

  try {
    // Stop all workflow cron jobs
    const wfe = WorkflowEngineService.getInstance() as any;
    if (wfe?.cronJobs) {
      for (const [, job] of wfe.cronJobs) {
        try { job.stop(); } catch {}
      }
      wfe.cronJobs.clear();
    }
  } catch {}

  try {
    // Stop the webhook HTTP server
    IntegrationRegistry.stopWebhookServer();
  } catch {}

  try {
    // Stop the webhook gateway
    WebhookGatewayService.getInstance().stop();
  } catch {}

  try {
    // Zalo: until when each account received messages (the next start reminds to sync from the phone from there)
    require('../src/services/zalo/zaloOfflineGaps').flushZaloLiveMarks();
  } catch {}

  try {
    // Close DB completely — releases file handles so NSIS installer can update safely.
    // forceFlush() only does WAL checkpoint; close() also releases locks on .db/.wal/.shm.
    DatabaseService.getInstance().close();
  } catch {}

  try {
    // Disconnect all workspace socket connections
    HttpConnectionManager.getInstance().disconnectAll();
  } catch {}

  // Channel runtimes: stop Telegram bot polling + user listeners and the Go bridges (in parallel, ≤ 6 s; the synchronous
  // stops finish right here as before).
  void quitChannelRuntimes();
  try {
    const { stopAllPollers } = require('../src/services/workflow/TelegramBotPollingService');
    stopAllPollers();
  } catch {}
});

// ─── Last-resort: ensure DB is closed before process exits ──────────────────
// Covers edge cases where before-quit didn't fire (e.g. process.kill, NSIS force-quit)
app.on('will-quit', () => {
  try { require('../src/services/zalo/zaloOfflineGaps').flushZaloLiveMarks(); } catch {}
  try { DatabaseService.getInstance().close(); } catch {}
});

// ─── Global error handlers ──────────────────────────────────────────────────
// With no handlers → an unhandled error in the main process = a silent hang,
// the app keeps running in the background while the renderer has died → the user sees a blank window / nothing displayed.
process.on('uncaughtException', (error) => {
  console.error('[main] Uncaught exception:', error);
  // Do not crash the app - log it and continue
});

process.on('unhandledRejection', (reason) => {
  console.error('[main] Unhandled rejection:', reason);
});
