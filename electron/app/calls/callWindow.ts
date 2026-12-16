/**
 * The Zalo call window: one small window per call, loaded from call.html (a Vite page; the dev server in the dev build). It
 * shows the call and runs the microphone, the speaker and (video calls) the camera and the peer's picture; the signalling stays
 * in main (ZaloCallService) and the media in the call media process, which the page reaches through its own MessagePort.
 *
 * Shown once the page reported its root font size (the window is sized like the rest of the app's UI), or after a short
 * fallback, never larger than the screen. A video call gets a taller window that can be maximized. While an incoming call rings
 * it stays on top and flashes in the taskbar. A new call replaces the old window.
 */
import { BrowserWindow, screen, type WebContents } from 'electron';
import * as path from 'path';
import { IS_DEV_BUILD, SHOW_DEV_TOOLS } from '../../../src/configs/app/BuildConfig';

const DEV_URL = 'http://localhost:27799/call.html';
/** Size at the default 16 px root (DIP); scaled with the user's font size. */
const BASE_SIZE = { width: 360, height: 580 };
const VIDEO_SIZE = { width: 400, height: 680 };
/** Incoming-call corner card (Settings → Cuộc gọi → Thông báo ở góc màn hình). */
const MINI_SIZE = { width: 360, height: 132 };
const SHOW_FALLBACK_MS = 2500;

interface CallWin {
    w: BrowserWindow;
    onClosed: (() => void) | null;
    pageReady: boolean;
    ringing: boolean;
    video: boolean;
    mini: boolean;
    showTimer: NodeJS.Timeout | null;
    closeTimer: NodeJS.Timeout | null;
}

let cur: CallWin | null = null;

function live(): CallWin | null {
    return cur && !cur.w.isDestroyed() ? cur : null;
}

function pageUrlOk(url: string): boolean {
    const bare = url.split(/[?#]/)[0];
    return IS_DEV_BUILD ? bare === DEV_URL : bare.startsWith('file:') && bare.endsWith('/call.html');
}

function clearTimers(rec: CallWin): void {
    if (rec.showTimer) clearTimeout(rec.showTimer);
    if (rec.closeTimer) clearTimeout(rec.closeTimer);
    rec.showTimer = null;
    rec.closeTimer = null;
}

function showNow(rec: CallWin): void {
    if (rec.w.isDestroyed() || rec.w.isVisible()) return;
    if (rec.showTimer) clearTimeout(rec.showTimer);
    rec.showTimer = null;
    rec.w.show();
    rec.w.focus();
    if (rec.ringing) rec.w.flashFrame(true);
}

/**
 * Open the window of a new call (an older call window goes away without calling its onClosed). `incoming`: it rings, so it
 * stays on top and asks for attention. `onClosed` runs when the window is closed (by the user or by closeCallWindow).
 */
export function openCallWindow(opts: { title: string; incoming: boolean; video?: boolean; mini?: boolean }, onClosed: () => void): void {
    const old = cur;
    cur = null;
    if (old) {
        old.onClosed = null;
        clearTimers(old);
        if (!old.w.isDestroyed()) old.w.destroy();
    }
    const video = opts.video === true;
    const mini = opts.mini === true;
    const base = mini ? MINI_SIZE : (video ? VIDEO_SIZE : BASE_SIZE);
    const w = new BrowserWindow({
        width: base.width,
        height: base.height,
        minWidth: mini ? base.width : 300,
        minHeight: mini ? base.height : 440,
        title: opts.title,
        show: false,
        frame: !mini,
        resizable: !mini,
        minimizable: !mini,
        maximizable: mini ? false : video,
        fullscreenable: mini ? false : video,
        skipTaskbar: mini,
        movable: true,
        backgroundColor: '#131518',
        autoHideMenuBar: true,
        alwaysOnTop: mini || opts.incoming,
        webPreferences: {
            preload: path.join(__dirname, 'callPreload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            spellcheck: false,
            backgroundThrottling: false,
            autoplayPolicy: 'no-user-gesture-required',
            devTools: SHOW_DEV_TOOLS,
        },
    });
    const rec: CallWin = { w, onClosed, pageReady: false, ringing: opts.incoming, video, mini, showTimer: null, closeTimer: null };
    cur = rec;
    w.setMenu(null);
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', (event, url) => {
        if (!pageUrlOk(url)) event.preventDefault();
    });
    w.webContents.on('did-start-loading', () => {
        rec.pageReady = false;
    });
    if (SHOW_DEV_TOOLS) {
        w.webContents.on('before-input-event', (event, input) => {
            if (input.type === 'keyDown' && input.key === 'F12') {
                w.webContents.toggleDevTools();
                event.preventDefault();
            }
        });
    }
    w.on('focus', () => w.flashFrame(false));
    w.on('closed', () => {
        clearTimers(rec);
        if (cur === rec) cur = null;
        const done = rec.onClosed;
        rec.onClosed = null;
        done?.();
    });
    if (IS_DEV_BUILD) void w.loadURL(`${DEV_URL}${mini ? '?mini=1' : ''}`).catch(() => { /* the fallback below still shows the window */ });
    else void w.loadFile(path.join(__dirname, '../../../../dist/call.html'), mini ? { query: { mini: '1' } } : undefined).catch(() => { /* same */ });
    rec.showTimer = setTimeout(() => showNow(rec), SHOW_FALLBACK_MS);
}

/**
 * The page is up and knows its root font size: size the window like the rest of the UI (first time) and show it. False when
 * `sender` is not the current call window.
 */
export function callWindowReady(sender: WebContents, rootPx: number): boolean {
    const rec = live();
    if (!rec || rec.w.webContents !== sender) return false;
    rec.pageReady = true;
    if (!rec.w.isVisible()) {
        const k = Number.isFinite(rootPx) && rootPx > 0 ? Math.min(2, Math.max(0.75, rootPx / 16)) : 1;
        const base = rec.mini ? MINI_SIZE : (rec.video ? VIDEO_SIZE : BASE_SIZE);
        let width = base.width * k;
        let height = base.height * k;
        let workArea: { x: number; y: number; width: number; height: number } | null = null;
        try {
            // a large font size on a small screen: keep the whole window on the screen
            const display = rec.mini ? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) : screen.getDisplayMatching(rec.w.getBounds());
            workArea = display.workArea;
            const fit = Math.min(1, (workArea.width * 0.95) / width, (workArea.height * 0.9) / height);
            width *= fit;
            height *= fit;
        } catch { /* no screen info: the computed size */ }
        rec.w.setContentSize(Math.round(width), Math.round(height));
        if (rec.mini && workArea) {
            // Zalo-like corner card: bottom-right of the screen where the call is answered.
            const margin = Math.round(16 * k);
            rec.w.setPosition(
                Math.round(workArea.x + workArea.width - width - margin),
                Math.round(workArea.y + workArea.height - height - margin),
            );
        } else if (!rec.mini) {
            rec.w.center();
        }
    }
    showNow(rec);
    return true;
}

export function isCallWindowPageReady(): boolean {
    return Boolean(live()?.pageReady);
}

export function setCallWindowRinging(on: boolean): void {
    const rec = live();
    if (!rec || rec.ringing === on) return;
    rec.ringing = on;
    // The corner notification stays on top while it shows the incoming call.
    rec.w.setAlwaysOnTop(on || rec.mini);
    if (!on) rec.w.flashFrame(false);
    else if (rec.w.isVisible() && !rec.w.isFocused()) rec.w.flashFrame(true);
}

export function callWindowContents(): WebContents | null {
    return live()?.w.webContents ?? null;
}

export function isCallWindowSender(sender: WebContents | null | undefined): boolean {
    const rec = live();
    return Boolean(sender && rec && sender === rec.w.webContents);
}

export function focusCallWindow(): void {
    const rec = live();
    if (!rec) return;
    if (rec.w.isMinimized()) rec.w.restore();
    rec.w.show();
    rec.w.focus();
}

/** Close after `delayMs` (the end of the call stays on screen a moment); 0 = now. */
export function closeCallWindow(delayMs = 0): void {
    const rec = live();
    if (!rec) return;
    if (rec.closeTimer) clearTimeout(rec.closeTimer);
    rec.closeTimer = setTimeout(() => {
        rec.closeTimer = null;
        if (!rec.w.isDestroyed()) rec.w.close();
    }, Math.max(0, delayMs));
}
