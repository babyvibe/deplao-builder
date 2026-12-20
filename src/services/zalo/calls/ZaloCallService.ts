/**
 * Zalo calls, main-process side (docs/plan-zalo-voice-video-calls.md).
 *
 * - Every zca-js instance gets the voicecall API and the voip event tap (attachToApi).
 * - Steps 1-2: 1-1 voice and video calls. One call at a time: a ZaloCallSession (signalling) + a CallMediaHost (the call media
 *   process) + the call window (electron/app/calls, reached through ZaloCallWindowHost). Incoming `request` events ring according
 *   to Settings → Cuộc gọi (Boss and/or employees), except the echoes of our own calls (see incomingVerdict).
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
import WorkspaceManager from '../../../utils/app/WorkspaceManager';
import EventBroadcaster from '../../event/EventBroadcaster';
import HttpConnectionManager from '../../http/HttpConnectionManager';
import DatabaseService from '../../database/DatabaseService';
import { tr } from '../../../shared/i18n';
import { callPeerName, ZALO_CALL_ENDED_BY_US, type ZaloCallRefusal, type ZaloCallView } from '../../../shared/zalo/zaloCall';
import { CALL_API_TIMEOUT_MS, installZaloCallApi, settleWithin, zaloVoiceCallWithTimeout } from './zaloCallApi';
import {
    attachVoipEventListener, describeVoipEvent, VoipEventFilter, voipCallIdOf, voipEventTsMs, type WsFrameNote, type ZaloVoipEvent,
} from './zaloVoipEvents';
import { runZaloCallProbe, type ZaloCallProbeOptions, type ZaloCallProbeReport } from './zaloCallProbe';
import { ZALO_CALL_PATHS } from './callProtocol';
import { incomingVerdict, shouldRing, type IncomingVerdict } from './incomingCall';
import { ZaloCallSession, type ZaloCallApiResult, type ZaloCallSessionDeps } from './ZaloCallSession';
import { CallMediaHost } from './media/CallMediaHost';
import type { CallMediaStats } from './media/callMediaSession';
import { zaloCallRecordingViewSettings } from './callRecordingSettings';
import { appendCallRecording, finishCallRecording, finishCallRecordingSync, startCallRecording, type CallRecordingSession } from './callRecording';
import { getZaloCallSettings, zaloCallRingtoneView } from './callSettings';
import EmployeeService from '../../employee/EmployeeService';
import { DEFAULT_ZALO_CALL_SETTINGS, type ZaloCallSettings } from '../../../shared/zalo/zaloCallSettings';
import type { ZaloCallRecordingSettings } from '../../../shared/zalo/zaloCallRecording';
const RECENT_EVENTS = 30;
const MAX_FRAME_NOTES = 400;
const RECENT_CALLS = 20;
/** Our own outgoing call ids are remembered this long (their `request` / `cancel` echoes come back to us). */
const OWN_CALL_KEEP_MS = 10 * 60_000;
/** The window stays on the end screen this long: we ended it / the other side or Zalo did. */
const CLOSE_AFTER_OWN_END_MS = 1000;
const CLOSE_AFTER_OTHER_END_MS = 3000;
/** Voip acts that end a call; its employee routing entry can be forgotten after forwarding them. */
const CALL_TERMINAL_ACTS = new Set(['end_call', 'cancel', 'reject', 'busy', 'timeout', 'answered_elsewhere']);
/**
 * Employee machine: how long to wait for the Boss machine to answer one proxied voicecall step. The Boss gives up on Zalo
 * after CALL_API_TIMEOUT_MS and answers; the margin lets that answer ("Zalo did not answer") arrive first.
 */
const HOST_CALL_API_TIMEOUT_MS = CALL_API_TIMEOUT_MS + 5_000;
/** A proxied step the Boss did not answer in time (compared by identity). */
const HOST_TIMED_OUT = Object.freeze({ hostTimedOut: true });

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
    open(opts: { title: string; incoming: boolean; video: boolean; mini?: boolean }, onClosed: () => void): void;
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
    /** Recording settings read when the call started (Cài đặt → Cuộc gọi). */
    recordingSettings?: ZaloCallRecordingSettings;
    /** Full call settings of this call (local, or the Boss snapshot for an employee call). */
    callSettings?: ZaloCallSettings;
    /** Incoming call showing the small corner card (instead of the full call window). */
    miniWindow?: boolean;
    /** Window title to reopen the full window after accepting a corner notification. */
    windowTitle?: string;
    /** Recording in progress (call window streams the chunks here). */
    recording?: CallRecordingSession;
    /** Recording actions are serialised (chunk → stop order matters). */
    recordingChain?: Promise<void>;
    /** The call window / media run here (employee machine) while Zalo's session and voip events live on the Boss. */
    remote?: boolean;
}

interface CallRecord {
    at: string;
    role: 'caller' | 'callee';
    video: boolean;
    endReason: string | null;
    durationS: number;
    errorCode: string | null;
    /** Why the call could not start, and the shape of the answer that said so (no values). */
    refusal?: ZaloCallRefusal | null;
    refusalDetail?: string | null;
    /** Packet / frame counters of the media process (numbers only). */
    media: CallMediaStats | null;
}

/**
 * The Boss machine's answer to a proxied voicecall step, as a call API result (employee machine). The Boss handler
 * answers like zaloVoiceCall (`ok`, `data`…); the relay itself answers `{ success: false, error }` when it refuses the
 * request (no access, old version without the handler).
 */
export function hostCallResult(r: any): ZaloCallApiResult {
    if (!r || typeof r !== 'object') return { ok: false, data: null, errorMessage: 'bad_response', host: 'unreachable' };
    if ('ok' in r) {
        const result: ZaloCallApiResult = { ok: Boolean(r.ok), data: r.data ?? null, errorCode: r.errorCode, errorMessage: r.errorMessage };
        if (!result.ok && r.errorMessage === 'account offline') result.host = 'offline';
        return result;
    }
    return { ok: false, data: null, errorMessage: String(r.error || 'refused'), host: 'refused' };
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
    /** Calls whose voip events are forwarded to employees: key `${zaloId}:${callId}` → eligible employee ids. */
    private callRoutes = new Map<string, string[]>();
    /** Call settings snapshot of the last forwarded voip event (employee machine uses it for an incoming call). */
    private remoteCallSettings: ZaloCallSettings | null = null;
    /** Employee machine: the caller's name / avatar the Boss saved, per relayed incoming call (`${zaloId}:${callId}`). */
    private remotePeers = new Map<string, { name: string; avatar: string }>();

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
        this.processEvent(zaloId, event, true);
    }

    /**
     * Employee machine: the call window / window state of an incoming call relayed from the Boss. `viaWorkspaceId` is the
     * employee workspace whose relay connection delivered the event.
     */
    public onRemoteVoipEvent(zaloId: string, event: ZaloVoipEvent, callSettings?: ZaloCallSettings | null, peer?: unknown, viaWorkspaceId = ''): void {
        // Boss and an employee workspace open in this same app (trying the employee features on one machine): the
        // account's Zalo session lives here, so this process already handled every voip event of it as the Boss, and
        // the relayed copy would only be dropped as a repeat. It just decides whether this app rings for the employee.
        if (ConnectionManager.getConnection(zaloId)?.api) {
            if (event?.act === 'request') this.ringRelayedInSameApp(zaloId, event, callSettings, viaWorkspaceId);
            return;
        }
        if (callSettings && typeof callSettings === 'object') this.remoteCallSettings = callSettings;
        if (event?.act === 'request' && peer && typeof peer === 'object') {
            const name = String((peer as any).name || '').trim().slice(0, 200);
            const avatar = String((peer as any).avatar || '');
            if (this.remotePeers.size >= 20) this.remotePeers.clear();
            this.remotePeers.set(this.callRouteKey(zaloId, voipCallIdOf(event)), { name, avatar: /^https:\/\//.test(avatar) ? avatar : '' });
        }
        this.processEvent(zaloId, event, false);
    }

    /**
     * Same app as the Boss: rings a call the Boss sent to this employee workspace, only while the UI shows that
     * workspace. The Boss side of this process already rang or not by its own setting, so a call already on screen
     * (busy) is not shown twice.
     */
    private ringRelayedInSameApp(zaloId: string, event: ZaloVoipEvent, callSettings: ZaloCallSettings | null | undefined, viaWorkspaceId: string): void {
        const callId = voipCallIdOf(event);
        let shownId = '';
        try {
            shownId = String(WorkspaceManager.getInstance().getActiveWorkspace()?.id || '');
        } catch { /* no workspace info */ }
        if (!viaWorkspaceId || shownId !== viaWorkspaceId) {
            Logger.info(`[ZaloCall] ${zaloId} #${callId} đã chuyển cho workspace nhân viên trong app này nhưng app đang mở workspace khác, không đổ chuông`);
            return;
        }
        const at = Date.now();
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
            Logger.info(`[ZaloCall] ${zaloId} #${callId} không đổ chuông cho workspace nhân viên: ${JSON.stringify(verdict)}`);
            return;
        }
        Logger.info(`[ZaloCall] ${zaloId} #${callId} đổ chuông cho workspace nhân viên (cùng app với Boss)`);
        // The Zalo session is in this process, so the call runs on it directly like a Boss call (signalling, recording).
        this.ringIncomingLocally(zaloId, event, callSettings && typeof callSettings === 'object' ? callSettings : getZaloCallSettings(), false);
    }

    private callRouteKey(zaloId: string, callId: string): string {
        return `${zaloId}:${callId}`;
    }

    /** Employees that may receive a call of this account: active, chat permission, account assigned. */
    private eligibleEmployeeIds(zaloId: string): string[] {
        try {
            const employees = EmployeeService.getInstance().getEmployees();
            return employees
                .filter((e) => e.is_active === 1 && e.role !== 'boss')
                .filter((e) => (e.permissions || []).some((p) => p.module === 'chat' && p.can_access))
                .filter((e) => (e.assigned_accounts || []).map(String).includes(zaloId))
                .map((e) => String(e.employee_id));
        } catch {
            return [];
        }
    }

    private emitCallToEmployees(zaloId: string, event: ZaloVoipEvent, settings: ZaloCallSettings, targetEmployeeIds?: string[]): void {
        const payload: Record<string, unknown> = { zaloId, event, callSettings: settings };
        if (targetEmployeeIds) payload.targetEmployeeIds = targetEmployeeIds;
        // An incoming call: the caller's name / avatar saved here, so employees see the Boss's alias, not a bare id.
        if (event.act === 'request') {
            const peer = this.peerInfo(zaloId, String(event.data?.uidN ?? ''));
            if (peer.name || peer.avatar) payload.peer = peer;
        }
        try {
            EventBroadcaster.emit('event:zaloCall', payload);
        } catch { /* relay not ready */ }
    }

    private processEvent(zaloId: string, event: ZaloVoipEvent, forward: boolean): void {
        const at = Date.now();
        const verdict = this.filters.get(zaloId)?.check(event) ?? 'ok';
        if (verdict !== 'ok') {
            this.dropped.push({ zaloId, at, event, reason: verdict });
            if (this.dropped.length > RECENT_EVENTS) this.dropped.shift();
            Logger.info(`[ZaloCall] ${zaloId} bỏ qua sự kiện (${verdict}) ${JSON.stringify(describeVoipEvent(event, at))}`);
            this.writeDiagnostics();
            return;
        }
        const callId = voipCallIdOf(event);
        // Forward to employees only for calls routed to them (an employee's outgoing call or an incoming call the Boss
        // policy sent to employees). Incoming `request` events are forwarded by onIncomingRequest after the policy.
        const routeKey = this.callRouteKey(zaloId, callId);
        const route = this.callRoutes.get(routeKey);
        if (forward && event.act !== 'request' && route && route.length > 0) {
            this.emitCallToEmployees(zaloId, event, getZaloCallSettings(), route);
            if (CALL_TERMINAL_ACTS.has(event.act)) this.callRoutes.delete(routeKey);
        }
        this.recent.push({ zaloId, at, event });
        if (this.recent.length > RECENT_EVENTS) this.recent.shift();
        const fromSelf = String(event.data.uidN ?? '') === zaloId;
        Logger.info(`[ZaloCall] ${zaloId} sự kiện ${JSON.stringify({ ...describeVoipEvent(event, at), fromSelf })}`);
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

    /** The name (alias first) and avatar saved on this machine; a placeholder row named by the id gives no name. */
    private peerInfo(zaloId: string, peerId: string): { name: string; avatar: string } {
        try {
            const c = DatabaseService.getInstance().getContactById(zaloId, peerId);
            return { name: callPeerName(peerId, c?.alias, c?.display_name), avatar: String(c?.avatar_url || '') };
        } catch {
            return { name: '', avatar: '' };
        }
    }

    /**
     * The app shows a Boss's data (employee workspace): this machine's database is only a cache there, so the name and
     * avatar the UI sends come first.
     */
    private activeWorkspaceIsRemote(): boolean {
        try {
            return WorkspaceManager.getInstance().getActiveWorkspace()?.type === 'remote';
        } catch {
            return false;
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

    /** Employee machine: the active workspace is remote and this account has no Zalo session here (it lives on the Boss). */
    private isEmployeeCall(zaloId: string): boolean {
        try {
            if (WorkspaceManager.getInstance().getActiveWorkspace()?.type !== 'remote') return false;
            return !ConnectionManager.getConnection(zaloId)?.api;
        } catch {
            return false;
        }
    }

    /** Boss: an employee just placed a call through the proxy — remember it so its own `request` echo does not ring here. */
    public noteRemoteCall(zaloId: string, callId: number, mediaUid?: string, employeeId?: string): void {
        if (Number.isFinite(callId) && callId > 0) {
            this.rememberOwnCall(zaloId, callId);
            // A proxy call carries the authenticated employee id from the relay: route its events only to that employee.
            // Boss's own calls never reach this function, so an id is the employee machine that started the call.
            const ids = employeeId ? [String(employeeId)] : this.eligibleEmployeeIds(zaloId);
            if (ids.length) this.callRoutes.set(this.callRouteKey(zaloId, String(callId)), ids);
        }
        if (mediaUid) this.ownMediaUids.set(zaloId, String(mediaUid));
    }

    /**
     * One device accepted an incoming call that was routed to employees: stop the other rings (Boss window and other
     * employees), and route the rest of the call's events only to the employee that answered (or nobody when Boss
     * answered). Zalo only knows one device per account, so the other virtual employee sessions need this local event.
     */
    public announceCallAnswered(zaloId: string, callId: string | number, answeringEmployeeId = ''): void {
        const id = String(callId || '');
        if (!id || this.isEmployeeCall(zaloId)) return;
        const routeKey = this.callRouteKey(zaloId, id);
        const route = this.callRoutes.get(routeKey);
        const settings = getZaloCallSettings();
        const cur = this.current;
        const snap = cur?.session?.snapshot();
        if (cur && cur.zaloId === zaloId && snap && String(snap.callId) === id && snap.phase === 'incoming') {
            cur.session?.onVoipEvent('answer', {});
        }
        if (route && route.length > 0) {
            this.emitCallToEmployees(zaloId, { act: 'answer', data: { callId: id } }, settings, route);
            const by = String(answeringEmployeeId || '');
            if (by && route.includes(by)) this.callRoutes.set(routeKey, [by]);
            else if (!by) this.callRoutes.delete(routeKey);
        }
    }

    /**
     * The voicecall API of the account's current zca-js instance (a reconnect replaces it during the call). Every step has a
     * time limit, so a request that hangs ends the call instead of leaving it (and every later call) stuck.
     */
    private async callApi(zaloId: string, apiPath: string, params: Record<string, unknown>): Promise<ZaloCallApiResult> {
        if (this.isEmployeeCall(zaloId)) {
            try {
                const r: any = await settleWithin<any>(
                    HttpConnectionManager.getInstance().proxyActiveWorkspace('zaloCall:api', { zaloId, path: apiPath, params }),
                    HOST_CALL_API_TIMEOUT_MS,
                    () => HOST_TIMED_OUT,
                );
                if (r === HOST_TIMED_OUT) {
                    return { ok: false, data: null, errorMessage: `timeout ${HOST_CALL_API_TIMEOUT_MS} ms`, host: 'unreachable' };
                }
                const result = hostCallResult(r);
                if (apiPath === ZALO_CALL_PATHS.requestCall && result.ok && result.data?.fromId) {
                    this.ownMediaUids.set(zaloId, String(result.data.fromId));
                }
                return result;
            } catch (err: any) {
                return { ok: false, data: null, errorMessage: String(err?.message || err), host: 'unreachable' };
            }
        }
        const conn = ConnectionManager.getConnection(zaloId);
        if (!conn?.api) return { ok: false, data: null, errorMessage: 'account offline' };
        const r = await zaloVoiceCallWithTimeout(conn.api, apiPath, params);
        if (apiPath === ZALO_CALL_PATHS.requestCall && r.ok && r.data?.fromId) this.ownMediaUids.set(zaloId, String(r.data.fromId));
        if (apiPath === ZALO_CALL_PATHS.answer && r.ok && Number((params as any)?.status) === 0 && (params as any)?.callId !== undefined) {
            this.announceCallAnswered(zaloId, String((params as any).callId));
        }
        return r;
    }

    /** A call record with its media process; `create` builds the session with the deps wired to it. */
    private newCall(zaloId: string, create: (deps: ZaloCallSessionDeps) => ZaloCallSession | null): ActiveCall | null {
        const initialSettings = getZaloCallSettings();
        const active: ActiveCall = {
            zaloId, session: null, host: null as unknown as CallMediaHost, view: null, portSent: false,
            callSettings: initialSettings, recordingSettings: initialSettings.recording,
        };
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
        // Recording / ringtone preferences travel with the call view (the call window starts / stops the recorder and
        // plays the incoming ringtone itself).
        const cs = active.callSettings ?? getZaloCallSettings();
        active.callSettings = cs;
        active.recordingSettings = cs.recording;
        const out: ZaloCallView = {
            ...view,
            recording: zaloCallRecordingViewSettings(cs.recording),
            ringtone: zaloCallRingtoneView(cs),
        };
        active.view = out;
        if (this.shown !== active || !this.window) return;
        if (out.phase !== 'incoming') this.window.setRinging(false);
        if (this.window.isPageReady()) {
            this.window.send(out);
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
            errorCode: view.errorCode, refusal: view.refusal ?? null, refusalDetail: active.session?.refusalDetail ?? null,
            media: stats ? { ...stats } : null,
        });
        if (this.calls.length > RECENT_CALLS) this.calls.shift();
        if (this.shown === active && this.window) {
            this.window.setRinging(false);
            const byUs = view.endReason !== null && ZALO_CALL_ENDED_BY_US.has(view.endReason);
            // A recording needs a moment to stop and send its last chunk through the call window IPC.
            const delay = byUs ? CLOSE_AFTER_OWN_END_MS : CLOSE_AFTER_OTHER_END_MS;
            this.window.close(active.recording ? Math.max(delay, 2500) : delay);
        }
        this.writeDiagnostics();
    }

    /** Opens a fresh window for the call (full call window, or the small incoming corner card when `mini`). */
    private openWindow(active: ActiveCall, title: string, incoming: boolean, mini: boolean): void {
        if (!this.window) return;
        this.shown = active;
        active.windowTitle = title;
        active.miniWindow = mini;
        active.portSent = false;
        const video = Boolean(active.session?.snapshot().video);
        this.window.open({ title, incoming, video, mini }, () => {
            if (this.shown === active) this.shown = null;
            // The window went away while recording (app quit / forced close): keep what was already written.
            if (active.recording) {
                const rec = active.recording;
                active.recording = undefined;
                const durationMs = active.view?.connectedAt ? Math.max(0, Date.now() - active.view.connectedAt) : 0;
                void finishCallRecording(rec, { durationMs, endReason: active.view?.endReason || null }).catch((err: any) =>
                    Logger.warn(`[ZaloCall] ${active.zaloId} lưu bản ghi khi đóng cửa sổ lỗi: ${err?.message || err}`));
            }
            const s = active.session;
            if (s && !s.isEnded) s.hangup();
        });
    }

    /** Shows a call in a fresh window; closing the window hangs it up. Incoming calls may use the corner card. */
    private showWindow(active: ActiveCall, title: string, incoming: boolean): void {
        const mini = incoming && Boolean(active.callSettings?.cornerNotify);
        this.openWindow(active, title, incoming, mini);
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
        const remote = this.isEmployeeCall(zaloId);
        if (!remote) {
            const conn = ConnectionManager.getConnection(zaloId);
            if (!conn?.api || !conn.connected) return { success: false, error: 'account_offline' };
        }
        // Employee machine: call settings (recording, employee-permission, ringtone) are the Boss's.
        let remoteSettings: ZaloCallSettings | undefined;
        if (remote) {
            try {
                const res: any = await HttpConnectionManager.getInstance().proxyActiveWorkspace('zaloCall:getSettings', {});
                if (res?.success && res.settings) remoteSettings = res.settings as ZaloCallSettings;
            } catch { /* default settings */ }
            if (remoteSettings && remoteSettings.employeeCanCall === false) {
                return { success: false, error: 'calls_disabled' };
            }
        }

        // Employee workspace: the UI's name and avatar come from the Boss, this machine may only hold a row named by the id.
        // Boss: the alias saved here comes first. An id is never shown as the name.
        const known = this.peerInfo(zaloId, peerId);
        const uiAvatar = String(req.peerAvatar || '');
        const uiFirst = this.activeWorkspaceIsRemote();
        const peerName = uiFirst ? callPeerName(peerId, req.peerName, known.name) : callPeerName(peerId, known.name, req.peerName);
        const peerAvatar = uiFirst ? (uiAvatar || known.avatar) : (known.avatar || uiAvatar);
        const accountName = this.accountName(zaloId);
        const active = this.newCall(zaloId, (deps) => ZaloCallSession.outgoing(deps, { zaloId, accountName, peerId, peerName, peerAvatar }, { video }));
        if (!active?.session) return { success: false, error: 'failed' };
        active.remote = remote;
        if (remote) {
            // Never use the employee machine's local settings for a call whose recording/ringtone live on Boss.
            active.callSettings = remoteSettings ?? DEFAULT_ZALO_CALL_SETTINGS;
            active.recordingSettings = active.callSettings.recording;
            if (active.view) {
                active.view = {
                    ...active.view,
                    recording: zaloCallRecordingViewSettings(active.recordingSettings),
                    ringtone: zaloCallRingtoneView(active.callSettings),
                };
            }
        }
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
        const base = {
            zaloId,
            data: event.data,
            ageMs: ts ? at - ts : 0,
            ownCallIds: new Set(this.ownCallIds.get(zaloId)?.keys() ?? []),
            ownMediaUid: this.ownMediaUids.get(zaloId),
            probing: this.probing,
        };
        const verdict = incomingVerdict({ ...base, busy: Boolean(this.current) });
        const remote = this.isEmployeeCall(zaloId);
        const settings = remote ? (this.remoteCallSettings ?? getZaloCallSettings()) : getZaloCallSettings();
        const callId = voipCallIdOf(event);
        if (remote) {
            if (!shouldRing(verdict)) {
                Logger.info(`[ZaloCall] ${zaloId} không đổ chuông cho request ${JSON.stringify(verdict)}`);
                this.ignoredIncoming.push({ at: new Date(at).toISOString(), ...verdict });
                if (this.ignoredIncoming.length > RECENT_EVENTS) this.ignoredIncoming.shift();
                return;
            }
            // The Boss already decided to send this call to this employee machine; ring / show the corner card here.
            this.ringIncomingLocally(zaloId, event, settings, true);
            return;
        }

        // Boss: forwarding to employees is not blocked by a call already running on this machine; only our own
        // echoes, stale events and probing are. The Boss window ring still respects busy.
        const forwardVerdict = incomingVerdict({ ...base, busy: false });
        if (!shouldRing(forwardVerdict)) {
            Logger.info(`[ZaloCall] ${zaloId} không đổ chuông cho request ${JSON.stringify(forwardVerdict)}`);
            this.ignoredIncoming.push({ at: new Date(at).toISOString(), ...forwardVerdict });
            if (this.ignoredIncoming.length > RECENT_EVENTS) this.ignoredIncoming.shift();
            return;
        }

        // Boss policy: which employees receive this call (all eligible, selected, or none).
        let targets: string[] = [];
        if (settings.employeeRingMode === 'all') {
            targets = this.eligibleEmployeeIds(zaloId);
        } else if (settings.employeeRingMode === 'selected') {
            const eligible = new Set(this.eligibleEmployeeIds(zaloId));
            targets = settings.employeeRingIds.filter((id) => eligible.has(id));
        }
        if (targets.length > 0) {
            const routeKey = this.callRouteKey(zaloId, callId);
            this.callRoutes.set(routeKey, targets);
            this.emitCallToEmployees(zaloId, event, settings, targets);
            Logger.info(`[ZaloCall] ${zaloId} #${callId} chuyển cuộc gọi đến cho ${targets.length} nhân viên`);
        } else if (settings.employeeRingMode !== 'none') {
            Logger.warn(`[ZaloCall] ${zaloId} #${callId} không có nhân viên hợp lệ nhận cuộc gọi (${settings.employeeRingMode})`);
        }

        if (!settings.ringOnBoss) {
            Logger.info(`[ZaloCall] ${zaloId} #${callId} máy Boss tắt đổ chuông cuộc gọi đến`);
            return;
        }
        if (!shouldRing(verdict)) {
            Logger.info(`[ZaloCall] ${zaloId} không đổ chuông trên máy Boss: ${JSON.stringify(verdict)}`);
            this.ignoredIncoming.push({ at: new Date(at).toISOString(), ...verdict });
            if (this.ignoredIncoming.length > RECENT_EVENTS) this.ignoredIncoming.shift();
            return;
        }
        this.ringIncomingLocally(zaloId, event, settings, false);
    }

    /** Shows the incoming call on this machine (full call window, or the small corner card). */
    private ringIncomingLocally(zaloId: string, event: ZaloVoipEvent, settings: ZaloCallSettings, remote: boolean): void {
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
        active.remote = remote;
        active.callSettings = settings;
        active.recordingSettings = settings.recording;
        if (active.view) {
            active.view = {
                ...active.view,
                recording: zaloCallRecordingViewSettings(settings.recording),
                ringtone: zaloCallRingtoneView(settings),
            };
        }
        // Prefer the name and avatar saved in Deplao (alias first) over the ones in the event; on an employee machine the
        // Boss's (sent with the relayed call) come before this machine's cache.
        const peerId = session.snapshot().peerId;
        const routeKey = this.callRouteKey(zaloId, voipCallIdOf(event));
        const fromBoss = remote ? this.remotePeers.get(routeKey) : undefined;
        this.remotePeers.delete(routeKey);
        const known = this.peerInfo(zaloId, peerId);
        const savedName = callPeerName(peerId, fromBoss?.name, known.name);
        const savedAvatar = fromBoss?.avatar || known.avatar;
        if (savedName || savedAvatar) session.setPeerInfo(savedName, savedAvatar);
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
                // The corner card is replaced by the full call window once the call is accepted.
                if (a.miniWindow) {
                    this.openWindow(a, a.windowTitle || tr('Cuộc gọi Zalo'), false, false);
                }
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

    /** Messages of the call window's recorder (start / chunk / stop), serialised because their order matters. */
    public recordingAction(payload: { op?: string; data?: unknown; startedAt?: number; durationMs?: number }): Promise<void> {
        const a = this.shown ?? this.current;
        if (!a || !this.window) return Promise.resolve();
        a.recordingChain = (a.recordingChain ?? Promise.resolve())
            .then(() => this.handleRecordingAction(a, payload))
            .catch((err: any) => {
                Logger.warn(`[ZaloCall] ${a.zaloId} ghi âm lỗi: ${err?.message || err}`);
            });
        return a.recordingChain;
    }

    private async handleRecordingAction(a: ActiveCall, payload: { op?: string; data?: unknown; startedAt?: number; durationMs?: number }): Promise<void> {
        const op = String(payload?.op || '');
        const session = a.session;
        if (op === 'start') {
            if (!session || session.isEnded) return;
            if (a.recording) return;
            const snap = session.snapshot();
            const rec = startCallRecording({
                zaloId: a.zaloId, threadId: snap.peerId, callId: snap.callId,
                role: snap.role, video: snap.video, peerId: snap.peerId,
                startedAt: Number(payload?.startedAt) || Date.now(),
                remote: Boolean(a.remote),
            });
            a.recording = rec;
            const settings = a.recordingSettings ?? DEFAULT_ZALO_CALL_SETTINGS.recording;
            const notice = settings.noticeText.trim();
            if (settings.noticeEnabled && notice) {
                const text = notice.slice(0, 500);
                if (a.remote) {
                    void HttpConnectionManager.getInstance()
                        .proxyActiveWorkspace('zaloCall:sendNotice', { zaloId: a.zaloId, peerId: snap.peerId, text })
                        .catch((err: any) => Logger.warn(`[ZaloCall] ${a.zaloId} gửi thông báo ghi âm lỗi: ${err?.message || err}`));
                } else {
                    try {
                        const api = ConnectionManager.getConnection(a.zaloId)?.api;
                        if (api?.sendMessage) {
                            void Promise.resolve(api.sendMessage({ msg: text }, snap.peerId, 0)).catch((err: any) =>
                                Logger.warn(`[ZaloCall] ${a.zaloId} gửi thông báo ghi âm lỗi: ${err?.message || err}`));
                        }
                    } catch (err: any) {
                        Logger.warn(`[ZaloCall] ${a.zaloId} gửi thông báo ghi âm lỗi: ${err?.message || err}`);
                    }
                }
            }
            Logger.info(`[ZaloCall] ${a.zaloId} #${snap.callId} bắt đầu ghi âm (${snap.video ? 'video' : 'thoại'})`);
            return;
        }
        if (op === 'chunk') {
            if (!a.recording) return;
            const raw = payload?.data;
            let buf: Buffer | null = null;
            if (Buffer.isBuffer(raw)) buf = raw;
            else if (raw instanceof Uint8Array) buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
            else if (raw instanceof ArrayBuffer) buf = Buffer.from(raw);
            if (buf && buf.length) appendCallRecording(a.recording, buf);
            return;
        }
        if (op === 'stop') {
            const rec = a.recording;
            if (!rec) return;
            a.recording = undefined;
            const durationMs = Number(payload?.durationMs) ||
                (a.view?.connectedAt ? Math.max(0, Date.now() - a.view.connectedAt) : 0);
            const saved = await finishCallRecording(rec, { durationMs, endReason: a.view?.endReason || null });
            if (saved) {
                Logger.info(`[ZaloCall] ${a.zaloId} #${rec.callId} đã lưu bản ghi ${saved.msgId}`);
            }
        }
    }

    /** App quits: end the call (best effort) and stop the media process. */
    public shutdown(): void {
        const a = this.current;
        if (!a?.session) return;
        // App quits with a recording open: keep the already written WebM and insert its message row (seen next launch).
        if (a.recording) {
            const rec = a.recording;
            a.recording = undefined;
            const durationMs = a.view?.connectedAt ? Math.max(0, Date.now() - a.view.connectedAt) : 0;
            try { finishCallRecordingSync(rec, { durationMs, endReason: a.view?.endReason || null }); } catch { /* quitting */ }
        }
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
                    const r = await zaloVoiceCallWithTimeout(api, p, params);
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
