/**
 * Preload of the Zalo call window (callWindow.ts). Sandboxed: it may require only 'electron', no other file at runtime.
 *
 * window.deplaoCall: the page tells main it is ready (and its root font size, for the window size), gets the call view, and
 * sends the buttons (accept with or without the camera, decline, hang up, mute, camera) and the microphone state. The MessagePort to the call media process
 * comes on 'zaloCall:win:port' and is handed to the page with window.postMessage({ deplaoCallPort: true }) (a port cannot
 * cross contextBridge).
 */
import { contextBridge, ipcRenderer } from 'electron';
import type { ZaloCallView } from '../../../src/shared/zalo/zaloCall';

// Same i18n boot as electron/preload.ts: the page translates with window.deplaoI18n.
try {
    const boot = ipcRenderer.sendSync('i18n:boot');
    if (boot && typeof boot.lang === 'string') contextBridge.exposeInMainWorld('deplaoI18n', boot);
} catch {
    /* no i18n handler in main: the page stays Vietnamese */
}

// The electron tsconfig has no DOM lib: reach the page through globalThis
ipcRenderer.on('zaloCall:win:port', (event) => {
    (globalThis as any).postMessage({ deplaoCallPort: true }, '*', event.ports);
});

contextBridge.exposeInMainWorld('deplaoCall', {
    ready: (info: { rootPx: number }) => ipcRenderer.send('zaloCall:win:ready', { rootPx: Number(info?.rootPx) || 16 }),
    onView: (callback: (view: ZaloCallView) => void): (() => void) => {
        const listener = (_event: unknown, view: ZaloCallView) => callback(view);
        ipcRenderer.on('zaloCall:win:view', listener);
        return () => {
            ipcRenderer.removeListener('zaloCall:win:view', listener);
        };
    },
    accept: (opts?: { camera?: boolean }) => ipcRenderer.send('zaloCall:win:accept', { camera: opts?.camera === true }),
    decline: () => ipcRenderer.send('zaloCall:win:decline'),
    hangup: () => ipcRenderer.send('zaloCall:win:hangup'),
    setMuted: (muted: boolean) => ipcRenderer.send('zaloCall:win:mute', { muted: Boolean(muted) }),
    setCamera: (on: boolean) => ipcRenderer.send('zaloCall:win:camera', { on: on === true }),
    mediaReady: () => ipcRenderer.send('zaloCall:win:mediaReady'),
    mediaError: (reason: string) => ipcRenderer.send('zaloCall:win:mediaError', { reason: String(reason || '').slice(0, 200) }),
    /** One line for the main log (audio start, decoder errors…): no call data. */
    log: (line: string) => ipcRenderer.send('zaloCall:win:log', { line: String(line || '').slice(0, 300) }),
    /** Call recording: start (a file on the Boss), stream MediaRecorder chunks, stop and save the message. */
    recordingStart: (info: { startedAt: number }) => ipcRenderer.send('zaloCall:win:recording', { op: 'start', startedAt: Number(info?.startedAt) || 0 }),
    recordingChunk: (data: Uint8Array) => ipcRenderer.send('zaloCall:win:recording', { op: 'chunk', data }),
    recordingStop: (info: { durationMs: number }) => ipcRenderer.send('zaloCall:win:recording', { op: 'stop', durationMs: Math.max(0, Number(info?.durationMs) || 0) }),
    close: () => ipcRenderer.send('zaloCall:win:close'),
});
