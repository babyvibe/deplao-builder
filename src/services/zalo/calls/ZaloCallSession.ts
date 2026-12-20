/**
 * The signalling of one Zalo 1-1 call (main process), following zcall-web `extension/src/call.js` (BSD-3-Clause, see NOTICE):
 *
 * - Outgoing: the call window opens the microphone → requestcall → InitZRTP (call media process) → request → ring_ring (else
 *   cancel after 30 s) → answer → media on the relay the peer picked → answerack → connected. No answer while ringing for 45 s:
 *   cancel. The peer's first audio also starts the call when its `answer` event got lost (1.2 s grace).
 * - Incoming (`request` event): ringring, ring for 45 s → accept: microphone, InitZRTP as callee, answer 0, media → connected;
 *   decline: answer 3.
 * - Ending: endcall (connected) or cancel (before), then logendcall, which writes the call message into the conversation.
 * - Video calls: requestcall typeRequest 3 and callType 1. Our camera starts on for our call; an incoming one is answered with
 *   or without it. `conf` tells the peer the camera state when the call connects and on every switch; its `onoff_camera`
 *   events tell us its own.
 *
 * Every dependency is injected (the voicecall API, the media process, timers) so tests drive it without Zalo or sockets.
 */
import type { ZaloCallEndReason, ZaloCallPhase, ZaloCallRefusal, ZaloCallView } from '../../../shared/zalo/zaloCall';
import {
    buildZaloExtendData, newZaloCallId, parseMaybeJson, srtpKeyOf, ZALO_CALL_CODEC, ZALO_CALL_EMPTY_CODEC, ZALO_CALL_LOG_STATUS,
    ZALO_CALL_PATHS, zaloCallType, zaloTypeRequest, type ZaloRelayServer,
} from './callProtocol';
import type { CallMediaBest, CallMediaParams, CallMediaStats } from './media/callMediaSession';

export const ZALO_CALL_TIMING = {
    /** Our call: no ring_ring this long after `request` → unreachable. */
    setupMs: 30_000,
    /** Ringing (both ways) this long → no answer / missed. */
    ringMs: 45_000,
    /** The peer's audio came but no `answer` event: start on it after this. */
    peerMediaGraceMs: 1200,
    /** The call window must open the microphone within this. */
    micMs: 60_000,
    /** logendcall retries (Zalo PC retries it too: it writes the call message). */
    logRetryMs: [0, 1000, 2000, 3000],
};

export interface ZaloCallApiResult {
    ok: boolean;
    data: any;
    errorCode?: number | string | null;
    errorMessage?: string | null;
    /** Employee machine: the step failed on the way through the Boss machine, before or without Zalo. */
    host?: 'offline' | 'refused' | 'unreachable';
}

const HOST_REFUSAL: Record<NonNullable<ZaloCallApiResult['host']>, ZaloCallRefusal> = {
    offline: 'host_offline',
    refused: 'host_refused',
    unreachable: 'host_unreachable',
};

/** Why a requestcall answer that gave no call failed (`d` = its data). */
export function requestCallRefusal(r: ZaloCallApiResult, d: any): ZaloCallRefusal {
    if (r.host) return HOST_REFUSAL[r.host];
    if (!r.ok) return r.errorCode !== null && r.errorCode !== undefined && r.errorCode !== '' ? 'zalo_error' : 'no_response';
    if (d && typeof d === 'object' && Number(d.status || 0) !== 0) return 'zalo_error';
    // A plain answer without relays or session (or one Deplao could not read): Zalo opens no call now.
    return 'no_relay';
}

/**
 * Diagnostics text of a refused step: the answer's shape and a short error, never its values (the session key is in
 * them). `servers` = usable relays of a requestcall answer (left out for other steps).
 */
export function refusalDetail(r: ZaloCallApiResult, d: any, servers?: number): string {
    const answer = d && typeof d === 'object' ? `keys ${Object.keys(d).slice(0, 12).join(',') || '-'}` : `type ${d === null ? 'null' : typeof d}`;
    const message = String(r.errorMessage || '')
        .replace(/https?:\/\/[^\s?]+\?\S*/g, (url) => `${url.split('?')[0]}?…`)
        .replace(/\s+/g, ' ')
        .slice(0, 120);
    const status = d && typeof d === 'object' && d.status !== undefined ? String(d.status) : '-';
    return [
        `ok ${r.ok ? 1 : 0}`,
        `code ${r.errorCode ?? '-'}`,
        `status ${status}`,
        ...(servers === undefined ? [] : [`${servers} relay`, `session ${d?.sessId ? 1 : 0}`]),
        answer,
        ...(r.host ? [`host ${r.host}`] : []),
        ...(message ? [message] : []),
    ].join(', ');
}

export interface CallMediaPrepared {
    best: CallMediaBest | null;
    answered: number;
    refused: number;
}

/** The call media process, as the signalling sees it (CallMediaHost in the app). */
export interface CallMediaControl {
    prepare(params: CallMediaParams): Promise<CallMediaPrepared>;
    /** Resolves with the relay kept. */
    start(server: string | null): Promise<string>;
    /** EndCall to the relay, then the media process goes away. Resolves with its counters. */
    stop(): Promise<CallMediaStats | null>;
}

export interface ZaloCallSessionDeps {
    call(path: string, params: Record<string, unknown>): Promise<ZaloCallApiResult>;
    media: CallMediaControl;
    onView(view: ZaloCallView): void;
    /** The call ended; `stats` are the media counters (null when the media never started or did not answer). */
    onEnded(view: ZaloCallView, stats: CallMediaStats | null): void;
    log(line: string): void;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (timer: unknown) => void;
    now?: () => number;
    timing?: Partial<typeof ZALO_CALL_TIMING>;
}

export interface ZaloCallParty {
    zaloId: string;
    accountName?: string;
    peerId: string;
    peerName?: string;
    peerAvatar?: string;
}

/** The fields of an incoming `request` event a callee needs (its `params` hold the session key: never log it). */
interface IncomingSetup {
    uidFrom: number;
    uidTo: number;
    rtpAddress: string;
    rtcpAddress: string;
    zrtcConfig: unknown;
}

const LIVE_BEFORE_CONNECT: ReadonlySet<ZaloCallPhase> = new Set<ZaloCallPhase>(['calling', 'ringing']);

export class ZaloCallSession {
    private readonly view: ZaloCallView;
    private readonly timing: typeof ZALO_CALL_TIMING;
    private readonly timers = new Set<unknown>();
    private sessId = '';
    private incoming: IncomingSetup | null = null;
    private ended = false;
    private micReady = false;
    /** Diagnostics text when the call could not start (answer shape, no values). */
    private refusalNote: string | null = null;

    private constructor(private readonly deps: ZaloCallSessionDeps, view: ZaloCallView) {
        this.view = view;
        this.timing = { ...ZALO_CALL_TIMING, ...(deps.timing || {}) };
    }

    get callId(): number {
        return this.view.callId;
    }

    get zaloId(): string {
        return this.view.zaloId;
    }

    get role(): 'caller' | 'callee' {
        return this.view.role;
    }

    get isEnded(): boolean {
        return this.ended;
    }

    get refusalDetail(): string | null {
        return this.refusalNote;
    }

    snapshot(): ZaloCallView {
        return { ...this.view };
    }

    /** Our call to `peer`. Nothing goes to Zalo before the call window has the microphone (mediaReady). */
    static outgoing(deps: ZaloCallSessionDeps, party: ZaloCallParty, opts: { video?: boolean; callId?: number } = {}): ZaloCallSession {
        const s = new ZaloCallSession(deps, {
            callId: opts.callId ?? newZaloCallId(),
            zaloId: party.zaloId,
            accountName: party.accountName || '',
            peerId: party.peerId,
            peerName: party.peerName || '',
            peerAvatar: party.peerAvatar || '',
            role: 'caller',
            video: Boolean(opts.video),
            phase: 'starting',
            muted: false,
            peerMuted: false,
            cameraOn: Boolean(opts.video),
            peerCameraOff: false,
            connectedAt: null,
            endReason: null,
            errorCode: null,
            micWanted: true,
        });
        s.after(s.timing.micMs, () => {
            if (!s.micReady && s.view.phase === 'starting') void s.finish('mic_error');
        });
        s.emit();
        return s;
    }

    /** A `request` event of a call to us. Null when the event lacks what a callee needs. */
    static incoming(deps: ZaloCallSessionDeps, account: { zaloId: string; accountName?: string }, data: Record<string, any>): ZaloCallSession | null {
        const p = parseMaybeJson(data.params);
        const callId = Number(data.callId);
        const peerId = String(data.uidN ?? '');
        const sessId = String(data.session || p.sessId || '');
        if (!Number.isInteger(callId) || callId <= 0 || !/^\d{1,25}$/.test(peerId) || !sessId || !data.rtpAddress) return null;
        const s = new ZaloCallSession(deps, {
            callId,
            zaloId: account.zaloId,
            accountName: account.accountName || '',
            peerId,
            peerName: typeof p.Dname === 'string' ? p.Dname : '',
            peerAvatar: typeof p.avatar === 'string' && /^https:\/\//.test(p.avatar) ? p.avatar : '',
            role: 'callee',
            video: parseMaybeJson(p.extendData).callType === 1,
            phase: 'incoming',
            muted: false,
            peerMuted: false,
            cameraOn: false,
            peerCameraOff: false,
            connectedAt: null,
            endReason: null,
            errorCode: null,
            micWanted: false,
        });
        s.sessId = sessId;
        s.incoming = {
            uidFrom: Number(data.uidFrom),
            uidTo: Number(data.uidTo),
            rtpAddress: String(data.rtpAddress),
            rtcpAddress: String(data.rtcpAddress || ''),
            zrtcConfig: p.zrtc_config ?? data.zrtc_config,
        };
        s.api(ZALO_CALL_PATHS.ringRing, { callerId: peerId, callId, status: 0 });
        s.after(s.timing.ringMs, () => {
            if (s.view.phase === 'incoming') void s.finish('missed');
        });
        s.emit();
        return s;
    }

    // ---- helpers ------------------------------------------------------------------------------------------------------

    private now(): number {
        return (this.deps.now ?? Date.now)();
    }

    private after(ms: number, fn: () => void): void {
        const set = this.deps.setTimer ?? ((f: () => void, t: number) => setTimeout(f, t));
        const timer = set(() => {
            this.timers.delete(timer);
            fn();
        }, ms);
        this.timers.add(timer);
    }

    private clearTimers(): void {
        const clear = this.deps.clearTimer ?? ((t: unknown) => clearTimeout(t as NodeJS.Timeout));
        for (const t of this.timers) clear(t);
        this.timers.clear();
    }

    private emit(): void {
        this.deps.onView({ ...this.view });
    }

    private setPhase(phase: ZaloCallPhase): void {
        this.view.phase = phase;
        this.emit();
    }

    /** Fire and forget: a failed call is logged, never thrown. */
    private api(path: string, params: Record<string, unknown>): Promise<ZaloCallApiResult> {
        return this.deps.call(path, params).then((r) => {
            if (!r.ok) this.deps.log(`${path}: lỗi ${r.errorCode ?? ''} ${r.errorMessage ?? ''}`.trim());
            return r;
        }, (err: any) => {
            this.deps.log(`${path}: ${err?.message || err}`);
            return { ok: false, data: null, errorMessage: String(err?.message || err) };
        });
    }

    private cancel(): Promise<ZaloCallApiResult> {
        const { peerId, callId, video } = this.view;
        return this.api(ZALO_CALL_PATHS.cancel, { callerId: peerId, callId, callType: zaloCallType(video), status: 0 });
    }

    private endCall(): Promise<ZaloCallApiResult> {
        return this.api(ZALO_CALL_PATHS.endCall, { uidTo: this.view.peerId, callId: this.view.callId, status: 3 });
    }

    /** isOnCam 1 = camera on, isOnMic 1 = muted; -1 = unchanged. */
    private conf(isOnCam: number, isOnMic: number): void {
        void this.api(ZALO_CALL_PATHS.conf, { calleeId: this.view.peerId, callId: this.view.callId, isOnCam, isOnMic, data: '' });
    }

    // ---- from the call window --------------------------------------------------------------------------------------------

    /** The call window opened the microphone. */
    mediaReady(): void {
        if (this.ended || this.micReady) return;
        this.micReady = true;
        if (this.view.role === 'caller' && this.view.phase === 'starting') void this.runOutgoing();
        else if (this.view.role === 'callee' && this.view.phase === 'connecting') void this.runAccept();
    }

    /** The call window could not open the microphone. */
    mediaFailed(reason: string): void {
        if (this.ended || !this.view.micWanted) return;
        this.deps.log(`micro: ${reason}`);
        // The error name (NotReadableError, AudioSetupError…) goes into diagnostics/zalo-calls.json
        this.view.errorCode = reason.slice(0, 60) || null;
        if (this.view.role === 'callee') void this.answerWith(3);
        void this.finish('mic_error');
    }

    /** Answer; a video call with our camera on (`camera`) or off. */
    accept(opts: { camera?: boolean } = {}): void {
        if (this.ended || this.view.phase !== 'incoming') return;
        this.view.micWanted = true;
        if (this.view.video) this.view.cameraOn = Boolean(opts.camera);
        this.setPhase('connecting');
        this.after(this.timing.micMs, () => {
            if (!this.micReady && !this.ended) {
                void this.answerWith(3);
                void this.finish('mic_error');
            }
        });
        if (this.micReady) void this.runAccept();
    }

    decline(): void {
        if (this.ended || this.view.phase !== 'incoming') return;
        void this.answerWith(3);
        void this.finish('declined', ZALO_CALL_LOG_STATUS.DECLINED);
    }

    hangup(): void {
        if (this.ended) return;
        if (this.view.role === 'callee' && this.view.phase === 'incoming') {
            this.decline();
            return;
        }
        if (this.view.phase === 'connected') void this.endCall();
        // 'starting': nothing reached Zalo yet (no microphone), there is nothing to cancel
        else if (this.view.phase !== 'starting') void this.cancel();
        void this.finish('hangup');
    }

    /** The name / avatar saved in Deplao, shown instead of the ones in Zalo's event. */
    setPeerInfo(name: string, avatar: string): void {
        if (this.ended) return;
        if (name) this.view.peerName = name;
        if (/^(https:\/\/|local-media:)/.test(avatar)) this.view.peerAvatar = avatar;
        this.emit();
    }

    setMuted(muted: boolean): void {
        if (this.ended || this.view.muted === muted) return;
        this.view.muted = muted;
        this.emit();
        if (this.view.phase === 'connected') this.conf(-1, muted ? 1 : 0);
    }

    /** Our camera on / off (video calls only): the button, or the call window could not open it. */
    setCamera(on: boolean): void {
        if (this.ended || !this.view.video || this.view.cameraOn === on) return;
        this.view.cameraOn = on;
        this.emit();
        if (this.view.phase === 'connected') this.conf(on ? 1 : 0, -1);
    }

    // ---- outgoing -----------------------------------------------------------------------------------------------------

    private async runOutgoing(): Promise<void> {
        const { peerId, callId, video } = this.view;
        this.setPhase('calling');
        const r = await this.api(ZALO_CALL_PATHS.requestCall, { calleeId: peerId, callId, codec: ZALO_CALL_EMPTY_CODEC, typeRequest: zaloTypeRequest(video) });
        if (this.ended) return;
        const d = r.data || {};
        const servers: ZaloRelayServer[] = Array.isArray(d.servers) ? d.servers.filter((s: any) => s && typeof s.rtpaddr === 'string') : [];
        if (!r.ok || Number(d.status || 0) !== 0 || !servers.length || !d.sessId) {
            const refusal = requestCallRefusal(r, d);
            // Only Zalo's own code is shown: an empty answer has none ("0" would read like an error code).
            this.view.errorCode = refusal === 'zalo_error' ? (String(r.errorCode ?? d.status ?? '') || null) : null;
            this.view.refusal = refusal;
            this.refusalNote = `requestcall ${refusal}: ${refusalDetail(r, d, servers.length)}`;
            this.deps.log(`không gọi được: ${this.refusalNote}`);
            await this.finish('call_refused');
            return;
        }
        this.sessId = String(d.sessId);
        const prepared = await this.deps.media.prepare({
            role: 'caller', callId, localUid: Number(d.fromId), peerUid: Number(d.toId), sessId: this.sessId,
            servers: servers.map((s) => s.rtpaddr), srtpKey: srtpKeyOf(d.zrtc_config),
        }).catch((err: any) => {
            this.deps.log(`relay: ${err?.message || err}`);
            return null;
        });
        if (this.ended) return;
        if (!prepared?.best) {
            this.deps.log(`relay: không relay nào trả lời (${prepared?.answered ?? 0}/${servers.length}, từ chối ${prepared?.refused ?? 0})`);
            void this.cancel();
            await this.finish('relay_failed');
            return;
        }
        this.deps.log(`relay: ${prepared.best.rttMs} ms, ${prepared.answered}/${servers.length}`);
        const server = servers.find((s) => s.rtpaddr === prepared.best!.server) || servers[0];
        const req = await this.api(ZALO_CALL_PATHS.request, {
            calleeId: peerId, rtcpAddress: server.rtcpaddr, rtpAddress: server.rtpaddr, codec: ZALO_CALL_CODEC, session: this.sessId, callId,
            extendData: buildZaloExtendData(video, server, prepared.best.publicAddr), subCommand: 3,
        });
        if (this.ended) {
            // hung up while `request` was on its way: the cancel sent then may have reached Zalo first
            void this.cancel();
            return;
        }
        if (!req.ok) {
            // The Boss machine's own failure, a Zalo code ("Zalo không chuyển được cuộc gọi"), or no answer at all (timeout,
            // network): the last one reads as Zalo not answering, not as Zalo refusing the call.
            this.view.refusal = requestCallRefusal(req, req.data);
            this.refusalNote = `request: ${refusalDetail(req, req.data)}`;
            this.deps.log(`không gọi được: ${this.refusalNote}`);
            await this.finish('request_refused');
            return;
        }
        this.after(this.timing.setupMs, () => {
            if (this.view.phase === 'calling') {
                void this.cancel();
                void this.finish('unreachable');
            }
        });
    }

    private async callerStart(server: string | null): Promise<void> {
        if (!LIVE_BEFORE_CONNECT.has(this.view.phase)) return;
        this.setPhase('connecting');
        try {
            const kept = await this.deps.media.start(server);
            this.deps.log(`media: ${kept}`);
        } catch (err: any) {
            this.deps.log(`media: ${err?.message || err}`);
            if (!this.ended) {
                void this.endCall();
                await this.finish('media_failed');
            }
            return;
        }
        if (this.ended) return;
        void this.api(ZALO_CALL_PATHS.answerAck, { calleeId: this.view.peerId, callId: this.view.callId, status: 0 });
        this.connected();
    }

    /** The first audio of the peer arrived: it answered, even if its `answer` event got lost. */
    onPeerMedia(server: string): void {
        if (this.ended || this.view.role !== 'caller' || !LIVE_BEFORE_CONNECT.has(this.view.phase)) return;
        this.after(this.timing.peerMediaGraceMs, () => {
            if (!this.ended && LIVE_BEFORE_CONNECT.has(this.view.phase)) {
                this.deps.log('không có sự kiện answer: bắt đầu theo âm thanh của bên kia');
                void this.callerStart(server);
            }
        });
    }

    // ---- incoming -----------------------------------------------------------------------------------------------------

    private answerWith(status: number, more: Record<string, unknown> = {}): Promise<ZaloCallApiResult> {
        return this.api(ZALO_CALL_PATHS.answer, {
            callerId: this.view.peerId, callId: this.view.callId, status, session_id: this.sessId,
            codec: ZALO_CALL_EMPTY_CODEC, extendData: '{}\n', rtcpAddress: '', rtpAddress: '', ...more,
        });
    }

    private async runAccept(): Promise<void> {
        const inc = this.incoming;
        if (!inc) return;
        const { callId, video } = this.view;
        const prepared = await this.deps.media.prepare({
            role: 'callee', callId, localUid: inc.uidTo, peerUid: inc.uidFrom, sessId: this.sessId, servers: [inc.rtpAddress],
            srtpKey: srtpKeyOf(inc.zrtcConfig),
        }).catch((err: any) => {
            this.deps.log(`relay: ${err?.message || err}`);
            return null;
        });
        if (this.ended) return;
        if (!prepared?.best) this.deps.log('relay: InitZRTP của bên nhận không có trả lời');
        const server: ZaloRelayServer = { rtpaddr: inc.rtpAddress, rtcpaddr: inc.rtcpAddress };
        await this.answerWith(0, {
            codec: ZALO_CALL_CODEC, rtcpAddress: inc.rtcpAddress, rtpAddress: inc.rtpAddress, subCommand: 3,
            extendData: buildZaloExtendData(video, server, prepared?.best?.publicAddr, { numServers: 0, select2side: 1, supportCallBusy: 0 }),
        });
        if (this.ended) return;
        try {
            await this.deps.media.start(inc.rtpAddress);
        } catch (err: any) {
            this.deps.log(`media: ${err?.message || err}`);
            if (!this.ended) {
                void this.endCall();
                await this.finish('media_failed');
            }
            return;
        }
        if (this.ended) return;
        this.connected();
    }

    // ---- events from Zalo ---------------------------------------------------------------------------------------------

    /** A voip event of this call (the caller already matched account and call id). */
    onVoipEvent(act: string, data: Record<string, any>): void {
        if (this.ended) return;
        const phase = this.view.phase;
        if (act === 'end_call' || act === 'cancel' || act === 'reject' || act === 'busy') {
            let reason: ZaloCallEndReason = 'peer_hangup';
            if (act === 'busy') reason = 'busy';
            else if (phase === 'incoming') reason = 'missed';
            else if (act === 'reject' && this.view.role === 'caller' && phase !== 'connected') reason = 'peer_declined';
            void this.finish(reason);
        } else if (act === 'mute_audio') {
            const p = parseMaybeJson(data.params);
            const peerMuted = Number(p.type !== undefined ? p.type : p.status) === 1;
            if (peerMuted !== this.view.peerMuted) {
                this.view.peerMuted = peerMuted;
                this.emit();
            }
        } else if (act === 'onoff_camera') {
            const p = parseMaybeJson(data.params);
            const value = Number(p.type !== undefined ? p.type : p.status);
            const peerCameraOff = value === 0;
            if (Number.isFinite(value) && peerCameraOff !== this.view.peerCameraOff) {
                this.view.peerCameraOff = peerCameraOff;
                this.emit();
            }
        } else if (this.view.role === 'caller') {
            if (act === 'ring_ring' && phase === 'calling') {
                this.setPhase('ringing');
                this.after(this.timing.ringMs, () => {
                    if (this.view.phase === 'ringing') {
                        void this.cancel();
                        void this.finish('no_answer');
                    }
                });
            } else if (act === 'answer') {
                const p = parseMaybeJson(data.params);
                const status = Number(data.status || p.status || 0);
                if (status !== 0) {
                    void this.finish(status === 3 ? 'peer_declined' : 'peer_unavailable', ZALO_CALL_LOG_STATUS.DECLINED);
                } else {
                    void this.callerStart(typeof p.rtpSerIp === 'string' && p.rtpSerIp ? p.rtpSerIp : null);
                }
            }
        } else if (act === 'answer' && phase === 'incoming') {
            void this.finish('answered_elsewhere');
        }
    }

    // ---- end ----------------------------------------------------------------------------------------------------------

    private connected(): void {
        this.view.connectedAt = this.now();
        this.setPhase('connected');
        // a video call: tell the peer whether our camera is on (answered without it, or it would not open)
        if (this.view.video) this.conf(this.view.cameraOn ? 1 : 0, -1);
        if (this.view.muted) this.conf(-1, 1);
    }

    /**
     * End the call: phase `ended`, stop the media, then logendcall. `logStatus` defaults to CONNECTED after a connected call,
     * NOT_CONNECTED for our call that got a session but never connected, nothing for a missed incoming call.
     */
    async finish(reason: ZaloCallEndReason, logStatus?: number): Promise<void> {
        if (this.ended) return;
        this.ended = true;
        const was = this.view.phase;
        this.clearTimers();
        const duration = was === 'connected' && this.view.connectedAt ? Math.round((this.now() - this.view.connectedAt) / 1000) : 0;
        const status = logStatus !== undefined ? logStatus
            : was === 'connected' ? ZALO_CALL_LOG_STATUS.CONNECTED
                : this.view.role === 'caller' && this.sessId ? ZALO_CALL_LOG_STATUS.NOT_CONNECTED : null;
        this.view.phase = 'ended';
        this.view.endReason = reason;
        this.view.micWanted = false;
        this.view.cameraOn = false;
        this.emit();
        this.deps.log(`kết thúc: ${reason} (sau ${was}${duration ? `, ${duration} s` : ''})`);
        const stats = await this.deps.media.stop().catch(() => null);
        if (stats && this.view.video) {
            this.deps.log(`video: gửi ${stats.txVideoFrames} khung (${stats.txVideoPackets} gói), nhận ${stats.rxVideoFrames} khung `
                + `(${stats.rxVideoPackets} gói, ${stats.rxVideoGaps} lần thiếu), NACK ${stats.nackSent}, PLI ${stats.pliSent}, `
                + `bên kia xin khung khoá ${stats.keyRequests}`);
        }
        if (status !== null) void this.logEndCall(status, duration, stats);
        this.deps.onEnded({ ...this.view }, stats);
    }

    private async logEndCall(status: number, duration: number, stats: CallMediaStats | null): Promise<void> {
        const params = {
            call_id: this.view.callId, partner_id: this.view.peerId, status, duration, role: this.view.role === 'caller',
            logdata: JSON.stringify({
                Codec: ['opus/16000/1', '20'], NewZRTC: 1, RxTotalPkt: stats?.rxAudio || 0, SrtpMode: 1,
                TxTotalPkt: stats?.txAudio || 0, sysInfo: 'zalo-web-call',
            }),
        };
        const set = this.deps.setTimer ?? ((f: () => void, t: number) => setTimeout(f, t));
        for (const wait of this.timing.logRetryMs) {
            if (wait) await new Promise<void>((resolve) => { set(resolve, wait); });
            const r = await this.deps.call(ZALO_CALL_PATHS.logEndCall, params).catch(() => ({ ok: false } as ZaloCallApiResult));
            if (r.ok) return;
        }
        this.deps.log('logendcall: không ghi được tin nhắn cuộc gọi');
    }
}
