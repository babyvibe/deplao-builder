import { app, ipcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import Logger from '../../../src/utils/Logger';
import WorkspaceManager from '../../../src/utils/app/WorkspaceManager';
import ZaloCallService, { type ZaloCallWindowAction } from '../../../src/services/zalo/calls/ZaloCallService';
import DatabaseService from '../../../src/services/database/DatabaseService';
import EventBroadcaster from '../../../src/services/event/EventBroadcaster';
import ConnectionManager from '../../../src/utils/connection/ConnectionManager';
import { zaloVoiceCallWithTimeout } from '../../../src/services/zalo/calls/zaloCallApi';
import { ZALO_CALL_PATHS } from '../../../src/services/zalo/calls/callProtocol';
import { callRecordingsDir, saveUploadedCallRecording } from '../../../src/services/zalo/calls/callRecording';
import { proxyToBossWithResult } from '../network/proxyHelper';
import { CALL_RECORDING_MSG_TYPE } from '../../../src/shared/zalo/zaloCallRecording';
import {
    callWindowContents, callWindowReady, closeCallWindow, focusCallWindow, isCallWindowPageReady, isCallWindowSender, openCallWindow,
    setCallWindowRinging,
} from '../../app/calls/callWindow';

/**
 * Zalo calls run from this app's own window: never from the Public API, a plugin, a workflow or an API key. An employee
 * machine may place an outgoing call (the call window and media run there, signalling is proxied to Boss's Zalo session);
 * incoming calls follow the Boss policy in Settings → Cuộc gọi (ring on Boss and/or forward to chosen employees). The
 * `zaloCall:` prefix is an admin channel in IpcInvoker.
 */
function refusal(event: any, allowEmployee = false): string | null {
    if (!event || !event.sender || event.fromApi) return 'in_app_only';
    if (isCallWindowSender(event.sender)) return 'in_app_only';
    if (!allowEmployee) {
        try {
            if (WorkspaceManager.getInstance().getActiveWorkspace()?.type === 'remote') return 'employee_mode';
        } catch { /* no workspace info: local */ }
    }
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
        // Employees may place a call: their own call window/media run locally while signalling is proxied to Boss (see callApi).
        const refused = refusal(event, true);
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
    // Call recording stream: start / chunks / stop in order (same channel, so Electron keeps their order).
    ipcMain.on('zaloCall:win:recording', (event, payload) => {
        if (!isCallWindowSender(event.sender)) return;
        const body = payload && typeof payload === 'object' ? payload : {};
        void service.recordingAction(body).catch((err: any) => Logger.warn(`[zaloCallIpc] recording: ${err?.message}`));
    });
    app.on('before-quit', () => service.shutdown());

    // ─── Delete a local call recording (row + file + transcript) ───────────────────────────────────────────────────────
    // Employees may delete a recording too; the file lives on Boss, so their call is proxied there (event = null there).
    ipcMain.handle('zaloCall:deleteRecording', async (event, { zaloId, msgId, threadId } = {} as any) => {
        try {
            if (event) {
                try {
                    if (WorkspaceManager.getInstance().getActiveWorkspace()?.type === 'remote') {
                        return await proxyToBossWithResult('zaloCall:deleteRecording', { zaloId, msgId, threadId });
                    }
                } catch { /* local */ }
            }
            const owner = String(zaloId || '');
            const mid = String(msgId || '');
            const tid = threadId ? String(threadId) : '';
            if (!owner || !mid) return { success: false, error: 'missing_message' };
            const db = DatabaseService.getInstance();
            const row: any = db.getMessageById(owner, mid, tid || undefined);
            if (!row || row.msg_type !== CALL_RECORDING_MSG_TYPE) return { success: false, error: 'not_found' };
            let filePath = '';
            try {
                const lp = typeof row.local_paths === 'string' ? JSON.parse(row.local_paths || '{}') : (row.local_paths || {});
                filePath = String(lp.main || lp.file || '');
            } catch { /* no local path */ }
            if (filePath) {
                try {
                    // Only files inside this account's calls folder may be deleted by this action.
                    const dir = path.resolve(callRecordingsDir(owner));
                    if (path.resolve(filePath).startsWith(dir)) fs.unlinkSync(filePath);
                } catch { /* already gone */ }
                try { fs.unlinkSync(`${filePath}.tmp.webm`); } catch { /* ignore */ }
            }
            db.deleteCallRecordingMessage(owner, mid, tid || undefined);
            try {
                EventBroadcaster.emit('event:delete', {
                    zaloId: owner, threadIds: tid ? [tid] : [], msgIds: [mid], threadId: tid, scope: 'app',
                });
            } catch { /* no window */ }
            return { success: true };
        } catch (err: any) {
            Logger.warn(`[zaloCallIpc] deleteRecording: ${err?.message}`);
            return { success: false, error: String(err?.message || err) };
        }
    });

    // ─── Employee call bridge (Boss handlers called through /api/proxy/action; event = null there) ─────────────────────
    // One Zalo voicecall API step (params come from the employee's own ZaloCallSession; whitelist of call paths only).
    ipcMain.handle('zaloCall:api', async (_event, { zaloId, path: apiPath, params, _fromRelayEmployeeId } = {} as any) => {
        try {
            const allowed = new Set<string>(Object.values(ZALO_CALL_PATHS));
            if (!allowed.has(String(apiPath))) return { ok: false, data: null, errorMessage: 'bad_path' };
            const conn = ConnectionManager.getConnection(String(zaloId || ''));
            if (!conn?.api || !conn.connected) return { ok: false, data: null, errorMessage: 'account offline' };
            // `_fromRelayEmployeeId` is stamped by HttpRelayService (the authenticated caller), not sent by the client.
            const employeeId = typeof _fromRelayEmployeeId === 'string' ? _fromRelayEmployeeId : '';
            // Time-limited like the Boss's own calls: the employee then hears "Zalo did not answer", not "cannot reach the Boss".
            const r = await zaloVoiceCallWithTimeout(conn.api, String(apiPath), params && typeof params === 'object' ? params : {});
            if (String(apiPath) === ZALO_CALL_PATHS.requestCall && r.ok) {
                const callId = Number(r.data?.callId ?? (params as any)?.callId);
                if (callId > 0) service.noteRemoteCall(String(zaloId), callId, r.data?.fromId, employeeId);
            }
            if (String(apiPath) === ZALO_CALL_PATHS.answer && r.ok && Number((params as any)?.status) === 0 && (params as any)?.callId !== undefined) {
                // An employee answered a routed incoming call: stop the other employee rings / Boss window here.
                service.announceCallAnswered(String(zaloId), String((params as any).callId), employeeId);
            }
            return r;
        } catch (err: any) {
            Logger.warn(`[zaloCallIpc] api: ${err?.message}`);
            return { ok: false, data: null, errorMessage: String(err?.message || err) };
        }
    });

    // A recording notice sent by an employee's call window (the Zalo session is here on Boss).
    ipcMain.handle('zaloCall:sendNotice', async (_event, { zaloId, peerId, text } = {} as any) => {
        try {
            const notice = String(text || '').trim().slice(0, 500);
            if (!notice || !/^\d{5,25}$/.test(String(peerId || ''))) return { success: false, error: 'bad_request' };
            const api = ConnectionManager.getConnection(String(zaloId || ''))?.api;
            if (!api?.sendMessage) return { success: false, error: 'account_offline' };
            await api.sendMessage({ msg: notice }, String(peerId), 0);
            return { success: true };
        } catch (err: any) {
            Logger.warn(`[zaloCallIpc] sendNotice: ${err?.message}`);
            return { success: false, error: String(err?.message || err) };
        }
    });

    // An employee's finished call recording (already uploaded to this machine): move it under media/<account>/calls,
    // save the local message (broadcast to every window/employee) and run automatic transcription when enabled here.
    ipcMain.handle('zaloCall:saveRecording', async (_event, payload: any = {}) => {
        try {
            const saved = saveUploadedCallRecording({
                zaloId: String(payload?.zaloId || ''),
                threadId: String(payload?.threadId || ''),
                callId: Number(payload?.callId) || 0,
                role: payload?.role === 'callee' ? 'callee' : 'caller',
                video: payload?.video === true,
                durationMs: Number(payload?.durationMs) || 0,
                startedAt: Number(payload?.startedAt) || 0,
                peerId: String(payload?.peerId || ''),
                endReason: payload?.endReason ? String(payload.endReason) : null,
                filePath: String(payload?.filePath || ''),
            });
            if (!saved) return { success: false, error: 'recording_failed' };
            return { success: true, ...saved };
        } catch (err: any) {
            Logger.warn(`[zaloCallIpc] saveRecording: ${err?.message}`);
            return { success: false, error: String(err?.message || err) };
        }
    });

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
