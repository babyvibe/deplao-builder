/**
 * Zalo calls, main-process side (docs/plan-zalo-voice-video-calls.md).
 *
 * - Every zca-js instance gets the voicecall API and the voip event tap (attachToApi).
 * - Steps 1-2: 1-1 voice and video calls. One call at a time: a ZaloCallSession (signalling) + a CallMediaHost (the call media
 *   process) + the call window (electron/app/calls, reached through ZaloCallWindowHost). Incoming `request` events ring on every
 *   connected Zalo account, except the echoes of our own calls (see incomingVerdict).
 * - Step 0 is kept: the probe (DevTools `__zaloCallProbe`) and the event log.
 *
 * Diagnostics: the last events (shape only, see describeVoipEvent), the events the filter dropped, the incoming calls that were
 * ignored and why, the last calls (role, voice / video, end reason, duration, media counters) and the last probe are written to
 * `<userData>/diagnostics/zalo-calls.json`. Never the session key, never a phone number or a name.
 */
import * as fs from 'fs';
import * as path from 'path';
import Logger from '../../../utils/Logger';
import ConnectionManager from '../../../utils/connection/ConnectionManager';
import DatabaseService from '../../database/DatabaseService';
import { tr } from '../../../shared/i18n';
import { ZALO_CALL_ENDED_BY_US, type ZaloCallView } from '../../../shared/zalo/zaloCall';
import { installZaloCallApi, zaloVoiceCall } from './zaloCallApi';
import {
    attachVoipEventListener, describeVoipEvent, VoipEventFilter, voipCallIdOf, voipEventTsMs, type WsFrameNote, type ZaloVoipEvent,
} from './zaloVoipEvents';
import { runZaloCallProbe, type ZaloCallProbeOptions, type ZaloCallProbeReport } from './zaloCallProbe';
import { ZALO_CALL_PATHS } from './callProtocol';
import { incomingVerdict, shouldRing, type IncomingVerdict } from './incomingCall';
import { ZaloCallSession, type ZaloCallApiResult, type ZaloCallSessionDeps } from './ZaloCallSession';
import { CallMediaHost } from './media/CallMediaHost';
import type { CallMediaStats } from './media/callMediaSession';

const RECENT_EVENTS = 30;
const MAX_FRAME_NOTES = 400;
const RECENT_CALLS = 20;
/** Our own outgoing call ids are remembered this long (their `request` / `cancel` echoes come back to us). */
const OWN_CALL_KEEP_MS = 10 * 60_000;
/** The window stays on the end screen this long: we ended it / the other side or Zalo did. */
const CLOSE_AFTER_OWN_END_MS = 1000;
const CLOSE_AFTER_OTHER_END_MS = 3000;

interface RecordedEvent {
    zaloId: string;
    at: number;
    event: ZaloVoipEvent;
}

type FrameNote = WsFrameNote & { t: number };
type EventWaiter = { callId: string; acts: string[]; resolve: (e: ZaloVoipEvent | null) => void; timer: NodeJS.Timeout };
export type ZaloCallProbeResult = ZaloCallProbeReport & { frameCounts?: Record<string, number> };

/** What ZaloCallService needs of the call window (electron/app/calls/callWindow.ts, wired in zaloCallIpc.ts). */
export interface ZaloCallWindowHost {
    /** Open a fresh window for a call (an older one goes away). `onClosed`: the window was closed. */
    open(opts: { title: string; incoming: boolean; video: boolean }, onClosed: () => void): void;
    /** The current window's page said it is ready (and has not reloaded since). */
    isPageReady(): boolean;
    send(view: ZaloCallView): void;
    contents(): { postMessage(channel: string, message: unknown, transfer?: unknown[]): void } | null;
    setRinging(on: boolean): void;
    focus(): void;
    close(delayMs: number): void;
}

export type ZaloCallWindowAction = 'accept' | 'decline' | 'hangup' | 'mute' | 'camera' | 'mediaReady' | 'mediaError' | 'log' | 'close';

interface ActiveCall {
    zaloId: string;
    session: ZaloCallSession | null;
    host: CallMediaHost;
    view: ZaloCallView | null;
    /** The page got this call's port. */
    portSent: boolean;
}

interface CallRecord {
    at: string;
    role: 'caller' | 'callee';
    video: boolean;
    endReason: string | null;
    durationS: number;
    errorCode: string | null;
    /** Packet / frame counters of the media process (numbers only). */
    media: CallMediaStats | null;
}

/** "601/0": 3 … : how many frames of each command came during a probe. */
function countFrames(notes: FrameNote[]): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const n of notes) {
        const key = `${n.cmd}/${n.subCmd}`;
        counts[key] = (counts[key] || 0) + 1;
    }
    return counts;
}

/**
 * macOS: ask for the microphone (and the camera) before the call window opens them (Chromium alone would fail without the system
 * prompt).
 */
async function askMediaAccess(camera = false): Promise<void> {
    if (process.platform !== 'darwin') return;
    const kinds: Array<'microphone' | 'camera'> = camera ? ['microphone', 'camera'] : ['microphone'];
    for (const kind of kinds) {
        try {
            const { systemPreferences } = require('electron');
            if (systemPreferences.getMediaAccessStatus(kind) === 'not-determined') await systemPreferences.askForMediaAccess(kind);
        } catch { /* the window reports a microphone / camera error itself */ }
    }
}

class ZaloCallService {
    private static instance: ZaloCallService;
    private detachers = new Map<string, () => void>();
    private filters = new Map<string, VoipEventFilter>();
    private recent: RecordedEvent[] = [];
    private dropped: Array<RecordedEvent & { reason: string }> = [];
    private ignoredIncoming: Array<{ at: string } & IncomingVerdict> = [];
    private calls: CallRecord[] = [];
    private waiters: EventWaiter[] = [];
    private probing = false;
    private frameLog: { zaloId: string; startedAt: number; notes: FrameNote[] } | null = null;
    private lastProbe: (ZaloCallProbeResult & { zaloId: string; at: number; frames?: FrameNote[] }) | null = null;

    private window: ZaloCallWindowHost | null = null;
    /** The live call (null once it ended). */
    private current: ActiveCall | null = null;
    /** The call the window shows (stays on the end screen for a moment after `current` is gone). */
    private shown: ActiveCall | null = null;
    /** Our recent outgoing call ids per account → when they started. */
    private ownCallIds = new Map<string, Map<string, number>>();
    /** Our media uid per account (`fromId` of our requestcall), to recognise the echo of our own `request`. */
    private ownMediaUids = new Map<string, string>();

    public static getInstance(): ZaloCallService {
        if (!ZaloCallService.instance) ZaloCallService.instance = new ZaloCallService();
        return ZaloCallService.instance;
    }

    public setWindowHost(host: ZaloCallWindowHost): void {
        this.window = host;
    }

    /** Called for every new zca-js instance of an account (each reconnect creates a new one). */
    public attachToApi(zaloId: string, api: any): void {
        this.detachers.get(zaloId)?.();
        this.detachers.delete(zaloId);
        try {
            installZaloCallApi(api);
            if (!this.filters.has(zaloId)) this.filters.set(zaloId, new VoipEventFilter());
            this.detachers.set(zaloId, attachVoipEventListener(
                api,
                (event) => this.onEvent(zaloId, event),
                (note) => this.onFrame(zaloId, note),
            ));
        } catch (err: any) {
            Logger.warn(`[ZaloCall] ${zaloId}: không gắn được listener cuộc gọi: ${err?.message}`);
        }
    }

    /** Frames are only noted while a probe of this account runs. */
    private onFrame(zaloId: string, note: WsFrameNote): void {
        const log = this.frameLog;
        if (!log || log.zaloId !== zaloId || log.notes.length >= MAX_FRAME_NOTES) return;
        log.notes.push({ t: Date.now() - log.startedAt, ...note });
    }

    private onEvent(zaloId: string, event: ZaloVoipEvent): void {
        const at = Date.now();
        const verdict = this.filters.get(zaloId)?.check(event) ?? 'ok';
        if (verdict !== 'ok') {
            this.dropped.push({ zaloId, at, event, reason: verdict });
            if (this.dropped.length > RECENT_EVENTS) this.dropped.shift();
            Logger.info(`[ZaloCall] ${zaloId} bỏ qua sự kiện (${verdict}) ${JSON.stringify(describeVoipEvent(event, at))}`);
            this.writeDiagnostics();
            return;
        }
        this.recent.push({ zaloId, at, event });
        if (this.recent.length > RECENT_EVENTS) this.recent.shift();
        const fromSelf = String(event.data.uidN ?? '') === zaloId;
        Logger.info(`[ZaloCall] ${zaloId} sự kiện ${JSON.stringify({ ...describeVoipEvent(event, at), fromSelf })}`);
        const callId = voipCallIdOf(event);
        for (const w of [...this.waiters]) {
            if (w.callId === callId && w.acts.includes(event.act)) {
                clearTimeout(w.timer);
                this.waiters = this.waiters.filter((x) => x !== w);
                w.resolve(event);
            }
        }
        try {
            this.routeEvent(zaloId, event, at, fromSelf);
        } catch (err: any) {
            Logger.warn(`[ZaloCall] ${zaloId} xử lý sự kiện ${event.act} lỗi: ${err?.message}`);
        }
        this.writeDiagnostics();
    }

    private routeEvent(zaloId: string, event: ZaloVoipEvent, at: number, fromSelf: boolean): void {
        if (event.act === 'request') {
            this.onIncomingRequest(zaloId, event, at);
            return;
        }
        const cur = this.current;
        const session = cur?.session;
        if (!cur || !session || cur.zaloId !== zaloId || String(session.callId) !== voipCallIdOf(event)) return;
        // Our own mute / camera switch echoed back must not show up as the peer's
        if (fromSelf && (event.act === 'mute_audio' || event.act === 'onoff_camera')) return;
        session.onVoipEvent(event.act, event.data);
    }

    private waitForEvent(callId: number, acts: string[], timeoutMs: number): Promise<ZaloVoipEvent | null> {
        return new Promise((resolve) => {
            const waiter: EventWaiter = {
                callId: String(callId),
                acts,
                resolve,
                timer: setTimeout(() => {
                    this.waiters = this.waiters.filter((x) => x !== waiter);
                    resolve(null);
                }, timeoutMs),
            };
            this.waiters.push(waiter);
        });
    }

    // ---- calls ----------------------------------------------------------------------------------------------------------

    private accountName(zaloId: string): string {
        try {
            const row = DatabaseService.getInstance().queryOne<{ full_name?: string }>('SELECT full_name FROM accounts WHERE zalo_id = ?', [zaloId]);
            return String(row?.full_name || '');
        } catch {
            return '';
        }
    }

    private peerInfo(zaloId: string, peerId: string): { name: string; avatar: string } {
        try {
            const c = DatabaseService.getInstance().getContactById(zaloId, peerId);
            return { name: String(c?.alias || c?.display_name || ''), avatar: String(c?.avatar_url || '') };
        } catch {
            return { name: '', avatar: '' };
        }
    }

    private rememberOwnCall(zaloId: string, callId: number): void {
        const now = Date.now();
        for (const ids of this.ownCallIds.values()) {
            for (const [id, at] of ids) if (now - at > OWN_CALL_KEEP_MS) ids.delete(id);
        }
        const ids = this.ownCallIds.get(zaloId) ?? new Map<string, number>();
        ids.set(String(callId), now);
        this.ownCallIds.set(zaloId, ids);
    }

    /** The voicecall API of the account's current zca-js instance (a reconnect replaces it during the call). */
    private async callApi(zaloId: string, apiPath: string, params: Record<string, unknown>): Promise<ZaloCallApiResult> {
        const conn = ConnectionManager.getConnection(zaloId);
        if (!conn?.api) return { ok: false, data: null, errorMessage: 'account offline' };
        const r = await zaloVoiceCall(conn.api, apiPath, params);
        if (apiPath === ZALO_CALL_PATHS.requestCall && r.ok && r.data?.fromId) this.ownMediaUids.set(zaloId, String(r.data.fromId));
        return r;
    }

    /** A call record with its media process; `create` builds the session with the deps wired to it. */
    private newCall(zaloId: string, create: (deps: ZaloCallSessionDeps) => ZaloCallSession | null): ActiveCall | null {
        const active: ActiveCall = { zaloId, session: null, host: null as unknown as CallMediaHost, view: null, portSent: false };
        const tag = () => `[ZaloCall] ${zaloId} #${active.view?.callId ?? '?'}`;
        active.host = new CallMediaHost({
            onPeerMedia: (server) => active.session?.onPeerMedia(server),
            onDiag: (line) => Logger.info(`${tag()} ${line}`),
            onCrash: (detail) => {
                Logger.warn(`${tag()} tiến trình media dừng: ${detail}`);
                if (active.session && !active.session.isEnded) void active.session.finish('media_failed');
            },
        });
        const session = create({
            call: (apiPath, params) => this.callApi(zaloId, apiPath, params),
            media: active.host,
            onView: (view) => this.onView(active, view),
            onEnded: (view, stats) => this.onEnded(active, view, stats),
            log: (line) => Logger.info(`${tag()} ${line}`),
        });
        if (!session) {
            active.host.kill();
            return null;
        }
        active.session = session;
        return active;
    }

    private onView(active: ActiveCall, view: ZaloCallView): void {
        active.view = view;
        if (this.shown !== active || !this.window) return;
        if (view.phase !== 'incoming') this.window.setRinging(false);
        if (this.window.isPageReady()) {
            this.window.send(view);
            this.sendPort(active);
        }
    }

    private sendPort(active: ActiveCall): void {
        if (active.portSent || !this.window || active.session?.isEnded) return;
        const contents = this.window.contents();
        if (contents && active.host.connectWindow(contents)) active.portSent = true;
    }

    private onEnded(active: ActiveCall, view: ZaloCallView, stats: CallMediaStats | null): void {
        active.view = view;
        if (this.current === active) this.current = null;
        active.host.kill();
        const duration = view.connectedAt ? Math.max(0, Math.round((Date.now() - view.connectedAt) / 1000)) : 0;
        this.calls.push({
            at: new Date().toISOString(), role: view.role, video: view.video, endReason: view.endReason, durationS: duration,
            errorCode: view.errorCode, media: stats ? { ...stats } : null,
        });
        if (this.calls.length > RECENT_CALLS) this.calls.shift();
        if (this.shown === active && this.window) {
            this.window.setRinging(false);
            const byUs = view.endReason !== null && ZALO_CALL_ENDED_BY_US.has(view.endReason);
            this.window.close(byUs ? CLOSE_AFTER_OWN_END_MS : CLOSE_AFTER_OTHER_END_MS);
        }
        this.writeDiagnostics();
    }

    /** Shows a call in a fresh window; closing the window hangs it up. */
    private showWindow(active: ActiveCall, title: string, incoming: boolean): void {
        if (!this.window) return;
        this.shown = active;
        const video = Boolean(active.session?.snapshot().video);
        this.window.open({ title, incoming, video }, () => {
            if (this.shown === active) this.shown = null;
            const s = active.session;
            if (s && !s.isEnded) s.hangup();
        });
    }

    /** Our call (voice, or video with `video`) from a 1-1 conversation of `zaloId` to `peerId`. */
    public async startOutgoing(req: { zaloId: string; peerId: string; peerName?: string; peerAvatar?: string; video?: boolean }): Promise<{ success: boolean; callId?: number; error?: string }> {
        const zaloId = String(req.zaloId || '');
        const peerId = String(req.peerId || '');
        const video = req.video === true;
        if (this.current) {
            this.window?.focus();
            return { success: false, error: 'busy' };
        }
        if (!this.window) return { success: false, error: 'no_window' };
        if (this.probing) return { success: false, error: 'probe_running' };
        if (!/^\d{5,25}$/.test(peerId) || peerId === zaloId) return { success: false, error: 'bad_peer_id' };
        const conn = ConnectionManager.getConnection(zaloId);
        if (!conn?.api || !conn.connected) return { success: false, error: 'account_offline' };

        const known = this.peerInfo(zaloId, peerId);
        const peerName = known.name || String(req.peerName || '');
        const peerAvatar = known.avatar || String(req.peerAvatar || '');
        const accountName = this.accountName(zaloId);
        const active = this.newCall(zaloId, (deps) => ZaloCallSession.outgoing(deps, { zaloId, accountName, peerId, peerName, peerAvatar }, { video }));
        if (!active?.session) return { success: false, error: 'failed' };
        this.current = active;
        this.rememberOwnCall(zaloId, active.session.callId);
        Logger.info(`[ZaloCall] ${zaloId} #${active.session.callId} gọi đi (${video ? 'video' : 'thoại'})`);
        await askMediaAccess(video);
        if (active.session.isEnded) return { success: false, error: 'failed' };
        this.showWindow(active, peerName ? tr('Gọi {{name}}', { name: peerName }) : tr('Cuộc gọi Zalo'), false);
        return { success: true, callId: active.session.callId };
    }

    private onIncomingRequest(zaloId: string, event: ZaloVoipEvent, at: number): void {
        const ts = voipEventTsMs(event);
        const verdict = incomingVerdict({
            zaloId,
            data: event.data,
            ageMs: ts ? at - ts : 0,
            ownCallIds: new Set(this.ownCallIds.get(zaloId)?.keys() ?? []),
            ownMediaUid: this.ownMediaUids.get(zaloId),
            busy: Boolean(this.current),
            probing: this.probing,
        });
        if (!shouldRing(verdict)) {
            Logger.info(`[ZaloCall] ${zaloId} không đổ chuông cho request ${JSON.stringify(verdict)}`);
            this.ignoredIncoming.push({ at: new Date(at).toISOString(), ...verdict });
            if (this.ignoredIncoming.length > RECENT_EVENTS) this.ignoredIncoming.shift();
            return;
        }
        if (!this.window) {
            Logger.warn(`[ZaloCall] ${zaloId} có cuộc gọi đến nhưng chưa có cửa sổ cuộc gọi`);
            return;
        }
        const accountName = this.accountName(zaloId);
        const active = this.newCall(zaloId, (deps) => ZaloCallSession.incoming(deps, { zaloId, accountName }, event.data));
        const session = active?.session;
        if (!active || !session) {
            Logger.warn(`[ZaloCall] ${zaloId} request thiếu dữ liệu cuộc gọi, bỏ qua`);
            return;
        }
        // Prefer the name and avatar saved in Deplao (alias first) over the ones in the event
        const known = this.peerInfo(zaloId, session.snapshot().peerId);
        if (known.name || known.avatar) session.setPeerInfo(known.name, known.avatar);
        this.current = active;
        Logger.info(`[ZaloCall] ${zaloId} #${session.callId} cuộc gọi đến (${session.snapshot().video ? 'video' : 'thoại'})`);
        const name = session.snapshot().peerName;
        this.showWindow(active, name ? tr('{{name}} đang gọi', { name }) : tr('Cuộc gọi Zalo đến'), true);
        // the call media process starts while it rings, so answering is quick
        active.host.warmUp();
    }

    /** The call window's page loaded: give it the call and the port to the media process. */
    public onWindowReady(): void {
        const a = this.shown;
        if (!a || !this.window || !a.view) return;
        a.portSent = false;
        this.window.send(a.view);
        this.sendPort(a);
    }

    public async windowAction(action: ZaloCallWindowAction, payload: Record<string, unknown> = {}): Promise<void> {
        if (action === 'close') {
            this.window?.close(0);
            return;
        }
        const a = this.shown;
        const s = a?.session;
        if (!a || !s) return;
        switch (action) {
            case 'accept': {
                const camera = payload.camera === true;
                await askMediaAccess(camera);
                s.accept({ camera });
                break;
            }
            case 'decline':
                s.decline();
                break;
            case 'hangup':
                s.hangup();
                break;
            case 'mute':
                s.setMuted(Boolean(payload.muted));
                break;
            case 'camera': {
                const on = payload.on === true;
                if (on) await askMediaAccess(true);
                s.setCamera(on);
                break;
            }
            case 'mediaReady':
                s.mediaReady();
                break;
            case 'mediaError':
                s.mediaFailed(String(payload.reason || 'error').slice(0, 200));
                break;
            case 'log':
                Logger.info(`[ZaloCall] ${a.zaloId} #${s.callId} cửa sổ: ${String(payload.line || '').slice(0, 300)}`);
                break;
        }
    }

    /** App quits: end the call (best effort) and stop the media process. */
    public shutdown(): void {
        const a = this.current;
        if (!a?.session) return;
        try {
            a.session.hangup();
        } catch { /* quitting */ }
        a.host.kill();
    }

    // ---- step 0 / diagnostics -------------------------------------------------------------------------------------------

    /** The last voip events of one account (or of all accounts), shape only. */
    public recentEvents(zaloId?: string): Array<Record<string, unknown>> {
        return this.recent
            .filter((r) => !zaloId || r.zaloId === zaloId)
            .map((r) => ({ zaloId: r.zaloId, at: new Date(r.at).toISOString(), ...describeVoipEvent(r.event, r.at) }));
    }

    private droppedEvents(): Array<Record<string, unknown>> {
        return this.dropped.map((r) => ({
            zaloId: r.zaloId, at: new Date(r.at).toISOString(), reason: r.reason, ...describeVoipEvent(r.event, r.at),
        }));
    }

    public async probe(zaloId: string, opts: ZaloCallProbeOptions): Promise<{ success: boolean; report?: ZaloCallProbeResult; error?: string }> {
        const conn = ConnectionManager.getConnection(zaloId);
        if (!conn?.api || !conn.connected) return { success: false, error: 'account_offline' };
        if (!/^\d{5,25}$/.test(String(opts.peerId || ''))) return { success: false, error: 'bad_peer_id' };
        if (this.probing) return { success: false, error: 'probe_running' };
        if (this.current) return { success: false, error: 'busy' };
        this.probing = true;
        const api = conn.api;
        const frameLog = { zaloId, startedAt: Date.now(), notes: [] as FrameNote[] };
        this.frameLog = frameLog;
        try {
            Logger.info(`[ZaloCall] ${zaloId} thử gọi (bước 0): ring=${Boolean(opts.ring)} video=${Boolean(opts.video)}`);
            const report = await runZaloCallProbe({
                call: async (p, params) => {
                    const r = await zaloVoiceCall(api, p, params);
                    if (p === ZALO_CALL_PATHS.requestCall && params.callId) this.rememberOwnCall(zaloId, Number(params.callId));
                    return r;
                },
                waitForEvent: (callId, acts, timeoutMs) => this.waitForEvent(callId, acts, timeoutMs),
                eventsOf: (callId) => this.recent.filter((r) => voipCallIdOf(r.event) === String(callId)).map((r) => r.event),
            }, opts);
            const result: ZaloCallProbeResult = { ...report, frameCounts: countFrames(frameLog.notes) };
            // frame times relative to the probe's own start, like its marks
            const shift = frameLog.startedAt - (report.startedAt ?? frameLog.startedAt);
            this.lastProbe = { ...result, zaloId, at: Date.now(), frames: frameLog.notes.map((n) => ({ ...n, t: n.t + shift })) };
            Logger.info(`[ZaloCall] ${zaloId} kết quả thử gọi: ${report.verdict}`);
            this.writeDiagnostics();
            return { success: true, report: result };
        } catch (err: any) {
            Logger.error(`[ZaloCall] ${zaloId} thử gọi lỗi: ${err?.message}`);
            return { success: false, error: String(err?.message || err) };
        } finally {
            this.frameLog = null;
            this.probing = false;
        }
    }

    private writeDiagnostics(): void {
        try {
            const { app } = require('electron');
            const dir = path.join(app.getPath('userData'), 'diagnostics');
            fs.mkdirSync(dir, { recursive: true });
            const body = {
                updatedAt: new Date().toISOString(),
                calls: this.calls,
                ignoredIncoming: this.ignoredIncoming,
                lastProbe: this.lastProbe,
                events: this.recentEvents(),
                dropped: this.droppedEvents(),
            };
            fs.writeFileSync(path.join(dir, 'zalo-calls.json'), JSON.stringify(body, null, 2));
        } catch {
            /* diagnostics only: no Electron (tests) or no disk space must not break anything */
        }
    }
}

export default ZaloCallService;
