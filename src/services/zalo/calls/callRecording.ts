/**
 * Call recording files on the Boss machine (Deplao Zalo calls): the call window streams MediaRecorder chunks, this module
 * appends them to a temp WebM, remuxes it with the bundled ffmpeg so seeking works, saves a local message row and tells
 * the windows (event:callRecording). Never sent to Zalo.
 */
import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import Logger from '../../../utils/Logger';
import FileStorageService from '../../file/FileStorageService';
import DatabaseService from '../../database/DatabaseService';
import EventBroadcaster from '../../event/EventBroadcaster';
import { ffmpegBinary } from '../../media/ffmpegPath';
import { CALL_RECORDING_MSG_TYPE, CALL_RECORDING_MSG_PREFIX, type ZaloCallRecordingContent } from '../../../shared/zalo/zaloCallRecording';

export interface CallRecordingSession {
    zaloId: string;
    threadId: string;
    callId: number;
    role: 'caller' | 'callee';
    video: boolean;
    peerId: string;
    msgId: string;
    startedAt: number;
    tempPath: string;
    finalPath: string;
    bytes: number;
    chunks: number;
    /** Employee machine: the file/message live on the Boss (uploaded after the call); the call itself runs locally. */
    remote: boolean;
}

export interface CallRecordingFinish {
    durationMs: number;
    endReason: string | null;
}

/** Folder of recording files: media/<account>/calls/ (same root as pictures and files). */
export function callRecordingsDir(zaloId: string): string {
    return path.join(FileStorageService.getBaseDir(), zaloId, 'calls');
}

export function startCallRecording(opts: {
    zaloId: string; threadId: string; callId: number; role: 'caller' | 'callee'; video: boolean; peerId: string; startedAt?: number; remote?: boolean;
}): CallRecordingSession {
    const startedAt = opts.startedAt && opts.startedAt > 0 ? opts.startedAt : Date.now();
    const dir = callRecordingsDir(opts.zaloId);
    fs.mkdirSync(dir, { recursive: true });
    const base = `call_${opts.callId}_${startedAt}`;
    const finalPath = path.join(dir, `${base}.webm`);
    const tempPath = path.join(dir, `${base}.webm.part`);
    // Start empty: the first MediaRecorder chunk is the WebM header.
    fs.writeFileSync(tempPath, Buffer.alloc(0));
    return {
        zaloId: opts.zaloId,
        threadId: opts.threadId,
        callId: opts.callId,
        role: opts.role,
        video: opts.video,
        peerId: opts.peerId,
        msgId: `${CALL_RECORDING_MSG_PREFIX}${opts.callId}_${startedAt}`,
        startedAt,
        tempPath,
        finalPath,
        bytes: 0,
        chunks: 0,
        remote: opts.remote === true,
    };
}

/** Appends one MediaRecorder chunk (kept synchronous: small chunks every ~2 s, ordering matters more than a few ms). */
export function appendCallRecording(session: CallRecordingSession, chunk: Buffer): void {
    if (!chunk.length) return;
    try {
        fs.appendFileSync(session.tempPath, chunk);
        session.bytes += chunk.length;
        session.chunks++;
    } catch (err: any) {
        Logger.warn(`[CallRecording] append error: ${err?.message || err}`);
    }
}

function runFfmpeg(args: string[], timeoutMs = 60_000): Promise<boolean> {
    return new Promise((resolve) => {
        let done = false;
        let stderr = '';
        let child: any;
        try {
            child = spawn(ffmpegBinary(), args, { windowsHide: true });
        } catch (err: any) {
            Logger.warn(`[CallRecording] ffmpeg spawn error: ${err?.message || err}`);
            resolve(false);
            return;
        }
        const timer = setTimeout(() => {
            if (done) return;
            done = true;
            try { child.kill(); } catch { /* gone */ }
            Logger.warn('[CallRecording] ffmpeg timeout');
            resolve(false);
        }, timeoutMs);
        child.stderr?.on('data', (d: any) => {
            stderr = (stderr + String(d)).slice(-1000);
        });
        child.on('error', (err: any) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            Logger.warn(`[CallRecording] ffmpeg error: ${err?.message || err}`);
            resolve(false);
        });
        child.on('close', (code: number) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (code === 0) resolve(true);
            else {
                Logger.warn(`[CallRecording] ffmpeg exit ${code}: ${stderr.trim()}`);
                resolve(false);
            }
        });
    });
}

/** Remuxes the MediaRecorder WebM so players can seek in it. Falls back to the raw file when ffmpeg fails. */
async function finalizeFile(session: CallRecordingSession): Promise<boolean> {
    try {
        if (!fs.existsSync(session.tempPath) || fs.statSync(session.tempPath).size === 0) return false;
    } catch {
        return false;
    }
    const outTemp = `${session.finalPath}.tmp.webm`;
    try { if (fs.existsSync(outTemp)) fs.unlinkSync(outTemp); } catch { /* ignore */ }
    const ok = await runFfmpeg([
        '-y', '-hide_banner', '-loglevel', 'error', '-fflags', '+genpts',
        '-i', session.tempPath, '-vn', '-c:a', 'copy', '-f', 'webm', outTemp,
    ]);
    try {
        if (ok && fs.existsSync(outTemp) && fs.statSync(outTemp).size > 0) {
            fs.renameSync(outTemp, session.finalPath);
            try { fs.unlinkSync(session.tempPath); } catch { /* ignore */ }
            return true;
        }
    } catch (err: any) {
        Logger.warn(`[CallRecording] finalize rename error: ${err?.message || err}`);
    }
    try {
        fs.renameSync(session.tempPath, session.finalPath);
        if (fs.existsSync(outTemp)) fs.unlinkSync(outTemp);
        return true;
    } catch (err: any) {
        Logger.warn(`[CallRecording] finalize fallback error: ${err?.message || err}`);
        return false;
    }
}

/** Inserts the local message row (for the already-final file) and broadcasts it. */
function persistRecording(session: CallRecordingSession, info: CallRecordingFinish, endedAt: number): { msgId: string; filePath: string; row: Record<string, unknown> } {
    const durationSec = Math.max(1, Math.round((Number(info.durationMs) || 0) / 1000));
    const content: ZaloCallRecordingContent = {
        v: 1,
        callId: session.callId,
        role: session.role,
        video: session.video,
        durationSec,
        startedAt: session.startedAt,
        endedAt,
        peerId: session.peerId,
    };
    const contentText = JSON.stringify(content);
    const localPaths = JSON.stringify({ main: session.finalPath });
    DatabaseService.getInstance().saveCallRecordingMessage(session.zaloId, session.threadId, session.msgId, contentText, session.finalPath, endedAt);
    // Same folder / same backup as every other media file of the account.
    try { FileStorageService.noteMediaWritten(session.finalPath); } catch { /* backup module not ready */ }
    const row = {
        msg_id: session.msgId,
        cli_msg_id: '',
        owner_zalo_id: session.zaloId,
        thread_id: session.threadId,
        thread_type: 0,
        channel: 'zalo',
        sender_id: 'system',
        content: contentText,
        msg_type: CALL_RECORDING_MSG_TYPE,
        timestamp: endedAt,
        is_sent: 0,
        attachments: '[]',
        local_paths: localPaths,
        status: 'received',
    };
    try {
        EventBroadcaster.emit('event:callRecording', { zaloId: session.zaloId, threadId: session.threadId, message: row });
    } catch (err: any) {
        Logger.warn(`[CallRecording] broadcast error: ${err?.message || err}`);
    }
    Logger.info(`[CallRecording] saved call ${session.callId}: ${session.bytes} bytes, ${durationSec}s, reason=${info.endReason || ''}`);
    return { msgId: session.msgId, filePath: session.finalPath, row };
}

/**
 * Employee machine: the recording file is uploaded to the Boss and the Boss writes the message row (so every window /
 * employee sees it); the local copy is removed when the Boss confirms the save.
 */
async function finishRemoteRecording(
    session: CallRecordingSession,
    info: CallRecordingFinish,
): Promise<{ msgId: string; filePath: string; row: Record<string, unknown> } | null> {
    try {
        // Lazy require: only the employee machine uses the proxy helper (and tests of the local path do not load Electron).
        const proxy = require('../../../../electron/ipc/network/proxyHelper');
        const uploaded = await proxy.uploadEmployeeMedia([session.finalPath], session.zaloId);
        const bossPath = uploaded?.[0];
        if (!bossPath) throw new Error('upload returned no path');
        const res: any = await proxy.proxyToBossWithResult('zaloCall:saveRecording', {
            zaloId: session.zaloId,
            threadId: session.threadId,
            callId: session.callId,
            role: session.role,
            video: session.video,
            durationMs: info.durationMs,
            startedAt: session.startedAt,
            peerId: session.peerId,
            endReason: info.endReason || null,
            filePath: bossPath,
        }, { timeoutMs: 60_000 });
        if (!res?.success) throw new Error(String(res?.error || 'save failed'));
        try { fs.unlinkSync(session.finalPath); } catch { /* keep a local copy when removal fails */ }
        Logger.info(`[CallRecording] remote call ${session.callId} → Boss ${res.msgId || session.msgId}`);
        return {
            msgId: String(res.msgId || session.msgId),
            filePath: String(res.filePath || bossPath),
            row: res.row && typeof res.row === 'object' ? res.row : {},
        };
    } catch (err: any) {
        Logger.warn(`[CallRecording] remote save error (call ${session.callId}): ${err?.message || err}`);
        return null;
    }
}

/** Ends the recording: remuxes, inserts the local system message and broadcasts it. Returns the saved row or null. */
export async function finishCallRecording(
    session: CallRecordingSession,
    info: CallRecordingFinish,
): Promise<{ msgId: string; filePath: string; row: Record<string, unknown> } | null> {
    const saved = await finalizeFile(session);
    if (!saved) {
        Logger.warn(`[CallRecording] no file for call ${session.callId} (${session.chunks} chunks, ${session.bytes} bytes)`);
        try { fs.unlinkSync(session.tempPath); } catch { /* ignore */ }
        return null;
    }
    if (session.remote) return finishRemoteRecording(session, info);
    return persistRecording(session, info, Date.now());
}

/** Boss handler for `zaloCall:saveRecording`: places the uploaded file under media/<account>/calls and saves the message. */
export function saveUploadedCallRecording(info: {
    zaloId: string;
    threadId: string;
    callId: number;
    role: 'caller' | 'callee';
    video: boolean;
    durationMs: number;
    startedAt: number;
    peerId: string;
    endReason?: string | null;
    filePath: string;
}): { msgId: string; filePath: string; row: Record<string, unknown> } | null {
    try {
        const zaloId = String(info.zaloId || '');
        const callId = Number(info.callId) || 0;
        const startedAt = Number(info.startedAt) || Date.now();
        const uploaded = String(info.filePath || '');
        if (!zaloId || !callId || !uploaded) return null;
        const mediaRoot = path.resolve(FileStorageService.getBaseDir());
        const abs = path.resolve(uploaded);
        if (!abs.startsWith(mediaRoot + path.sep)) {
            Logger.warn(`[CallRecording] uploaded file outside media folder: ${abs}`);
            return null;
        }
        if (!fs.existsSync(abs) || fs.statSync(abs).size === 0) return null;
        const finalPath = path.join(callRecordingsDir(zaloId), `call_${callId}_${startedAt}.webm`);
        fs.mkdirSync(path.dirname(finalPath), { recursive: true });
        if (abs !== path.resolve(finalPath)) {
            try {
                fs.renameSync(abs, finalPath);
            } catch {
                fs.copyFileSync(abs, finalPath);
                try { fs.unlinkSync(abs); } catch { /* ignore */ }
            }
        }
        const size = fs.statSync(finalPath).size;
        const session: CallRecordingSession = {
            zaloId,
            threadId: String(info.threadId || info.peerId || ''),
            callId,
            role: info.role === 'callee' ? 'callee' : 'caller',
            video: info.video === true,
            peerId: String(info.peerId || info.threadId || ''),
            msgId: `${CALL_RECORDING_MSG_PREFIX}${callId}_${startedAt}`,
            startedAt,
            tempPath: '',
            finalPath,
            bytes: size,
            chunks: 0,
            remote: false,
        };
        return persistRecording(session, { durationMs: Number(info.durationMs) || 0, endReason: info.endReason || null }, Date.now());
    } catch (err: any) {
        Logger.warn(`[CallRecording] saveUploaded error: ${err?.message || err}`);
        return null;
    }
}

/**
 * App quitting with a recording still open: no time to wait for ffmpeg or IPC, so move the raw WebM into place
 * (playable, seeks may be limited) and write the local message row; the row is there on the next launch.
 */
export function finishCallRecordingSync(
    session: CallRecordingSession,
    info: CallRecordingFinish,
): { msgId: string; filePath: string; row: Record<string, unknown> } | null {
    if (session.remote) {
        // Employee machine quitting: keep the raw file locally (no time to upload), but do not write a local message
        // (the conversation lives in the Boss DB); the recording cannot be recovered into Boss after the app is gone.
        try {
            if (fs.existsSync(session.tempPath) && fs.statSync(session.tempPath).size > 0) fs.renameSync(session.tempPath, session.finalPath);
        } catch { /* ignore */ }
        return null;
    }
    try {
        if (fs.existsSync(session.tempPath) && fs.statSync(session.tempPath).size > 0) {
            fs.renameSync(session.tempPath, session.finalPath);
        } else {
            return null;
        }
    } catch (err: any) {
        Logger.warn(`[CallRecording] sync finalize error: ${err?.message || err}`);
        return null;
    }
    return persistRecording(session, info, Date.now());
}
