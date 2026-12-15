import { app, ipcMain } from 'electron';
import Logger from '../../../src/utils/Logger';
import WorkspaceManager from '../../../src/utils/app/WorkspaceManager';
import ZaloCallService, { type ZaloCallWindowAction } from '../../../src/services/zalo/calls/ZaloCallService';
import {
    callWindowContents, callWindowReady, closeCallWindow, focusCallWindow, isCallWindowPageReady, isCallWindowSender, openCallWindow,
    setCallWindowRinging,
} from '../../app/calls/callWindow';

/**
 * Zalo calls run only on the machine that holds the Zalo connection, and only from this app's own window: never from the Public
 * API, a plugin, a workflow or an employee (the `zaloCall:` prefix is also an admin channel in IpcInvoker).
 */
function refusal(event: any): string | null {
    if (!event || !event.sender || event.fromApi) return 'in_app_only';
    if (isCallWindowSender(event.sender)) return 'in_app_only';
    try {
        if (WorkspaceManager.getInstance().getActiveWorkspace()?.type === 'remote') return 'employee_mode';
    } catch { /* no workspace info: local */ }
    return null;
}

/** Messages of the call window (electron/app/calls/callPreload.ts) → ZaloCallService. Only that window may send them. */
const WINDOW_ACTIONS: Record<string, ZaloCallWindowAction> = {
    'zaloCall:win:accept': 'accept',
    'zaloCall:win:decline': 'decline',
    'zaloCall:win:hangup': 'hangup',
    'zaloCall:win:mute': 'mute',
    'zaloCall:win:camera': 'camera',
    'zaloCall:win:mediaReady': 'mediaReady',
    'zaloCall:win:mediaError': 'mediaError',
    'zaloCall:win:log': 'log',
    'zaloCall:win:close': 'close',
};

export function registerZaloCallIpc() {
    const service = ZaloCallService.getInstance();

    service.setWindowHost({
        open: (opts, onClosed) => openCallWindow(opts, onClosed),
        isPageReady: () => isCallWindowPageReady(),
        send: (view) => {
            try {
                callWindowContents()?.send('zaloCall:win:view', view);
            } catch { /* window closing */ }
        },
        contents: () => callWindowContents(),
        setRinging: (on) => setCallWindowRinging(on),
        focus: () => focusCallWindow(),
        close: (delayMs) => closeCallWindow(delayMs),
    });

    // ─── Start a 1-1 voice or video call from a conversation (the call window does the rest) ─────────────────────────────
    ipcMain.handle('zaloCall:start', async (event, { zaloId, peerId, peerName, peerAvatar, video } = {} as any) => {
        const refused = refusal(event);
        if (refused) return { success: false, error: refused };
        if (!zaloId) return { success: false, error: 'missing_account' };
        try {
            return await service.startOutgoing({
                zaloId: String(zaloId),
                peerId: String(peerId || ''),
                peerName: typeof peerName === 'string' ? peerName.slice(0, 200) : '',
                peerAvatar: typeof peerAvatar === 'string' ? peerAvatar.slice(0, 2000) : '',
                video: video === true,
            });
        } catch (err: any) {
            Logger.error(`[zaloCallIpc] start error: ${err?.message}`);
            return { success: false, error: 'failed' };
        }
    });

    // ─── The call window ─────────────────────────────────────────────────────────────────────────────────────────────────
    ipcMain.on('zaloCall:win:ready', (event, info) => {
        if (!callWindowReady(event.sender, Number(info?.rootPx))) return;
        service.onWindowReady();
    });
    for (const [channel, action] of Object.entries(WINDOW_ACTIONS)) {
        ipcMain.on(channel, (event, payload) => {
            if (!isCallWindowSender(event.sender)) return;
            const body = payload && typeof payload === 'object' ? payload : {};
            service.windowAction(action, body).catch((err: any) => Logger.warn(`[zaloCallIpc] ${action}: ${err?.message}`));
        });
    }
    app.on('before-quit', () => service.shutdown());

    // ─── Step 0: try requestcall + the relays (and optionally let the peer's phone ring), then cancel ──────────────────────
    ipcMain.handle('zaloCall:probe', async (event, { zaloId, peerId, video, ring, holdMs } = {} as any) => {
        const refused = refusal(event);
        if (refused) return { success: false, error: refused };
        if (!zaloId) return { success: false, error: 'missing_account' };
        try {
            return await service.probe(String(zaloId), { peerId: String(peerId || ''), video: Boolean(video), ring: Boolean(ring), holdMs });
        } catch (err: any) {
            Logger.error(`[zaloCallIpc] probe error: ${err?.message}`);
            return { success: false, error: String(err?.message || err) };
        }
    });

    // ─── The last call events seen (shape only, no session keys) ─────────────────────────────────────────────────────────
    ipcMain.handle('zaloCall:recentEvents', async (event, { zaloId } = {} as any) => {
        const refused = refusal(event);
        if (refused) return { success: false, error: refused };
        return { success: true, events: service.recentEvents(zaloId ? String(zaloId) : undefined) };
    });
}
