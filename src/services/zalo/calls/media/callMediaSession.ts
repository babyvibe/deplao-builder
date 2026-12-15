/**
 * One 1-1 call's media path: InitZRTP to the candidate relays, pick the fastest, keep pinging, send and receive SRTP audio and
 * video, and the RTCP feedback. Pure: no socket and no timer. The runner (callMediaRunner.ts) feeds it datagrams and the clock, sends
 * what it returns and calls tick() at nextDeadline(). Times are monotonic milliseconds (performance.now()).
 *
 * - prepare: InitZRTP to every server (retry each 1 s, 3 tries); after the first answer wait 600 ms (or until every server
 *   answered) and pick the lowest RTT. While the phone rings, Ping every 6 s every server that gave a token.
 * - start(server): keep the server the peer chose (`rtpSerIp`), EndCall the others, Ping it now and every 6 s, ReqForward
 *   status every 1 s, ReqForward sub 8 once, transport-cc every 50 ms, SR every second.
 * - stop: EndCall to the kept server.
 * - video: our frames go out as type 13 (8 packets per 1 ms tick when a frame is big); the peer's come as type 14 and are
 *   reassembled (video.ts); holes are NACKed, a broken frame asks the peer for a key frame (PLI, at most once a second).
 *
 * Ported from zcall-web `service/src/session.rs` (BSD-3-Clause), which follows zalo-for-linux `backends/zrtc-media.js`
 * (BSD-3-Clause). See ../NOTICE.
 */
import * as crypto from 'crypto';
import { parseRelayAddress, type RelayAddress } from './relayAddress';
import { asksKeyFrame, buildNack, Feedback } from './rtcp';
import { AUDIO_FRAME_SAMPLES, audioRtpHeader, rtpHeader, VIDEO_DELTA_PT, VIDEO_KEY_PT } from './rtp';
import {
    parseRtp, RocTracker, srtpKeysFromString, srtpProtect, srtpUnprotect, type SrtpSessionKeys, type SrtpUnprotected,
} from './srtp';
import {
    buildEndCall, buildInitZrtp, buildPing, buildReqForward, parseZrtp, REQ_FORWARD_8_PAYLOAD, reqForwardStatusPayload, wrapMedia,
    ZRTP_MSG, type ZaloCallRole,
} from './zrtp';
import { packetizeVideo, VideoAssembler, type VideoAssemblerOutput } from './video';

export const CALL_MEDIA_TIMING = {
    initWaitMs: 600,
    initRetryMs: 1000,
    initTries: 3,
    pingMs: 6000,
    statusMs: 1000,
    fwd8Ms: 200,
    twccMs: 50,
    reportMs: 1000,
};

/** Largest Opus packet (RFC 6716). */
export const MAX_OPUS = 1275;
export const MAX_RELAYS = 16;
const MAX_SESS_ID = 512;
/** Video packets sent per pacer tick, and the tick. */
export const VIDEO_BURST = 8;
export const VIDEO_TICK_MS = 1;
/** Key frame requests to the peer: at most one per second. */
export const PLI_MIN_GAP_MS = 1000;
/** Largest frame accepted from the call window. */
export const MAX_VIDEO_FRAME = 1 << 20;
/** Video packets waiting for the pacer; past this the queue is dropped (and a key frame asked). */
export const MAX_VIDEO_QUEUE = 4096;

/** Parameters of a call, from the signalling. */
export interface CallMediaParams {
    role: ZaloCallRole;
    callId: number;
    /** Our media UID (`fromId` of requestcall / `uidTo` of an incoming request). */
    localUid: number;
    /** The peer's media UID (`toId` / `uidFrom`). */
    peerUid: number;
    sessId: string;
    /** "ip:port" of the relays (public IPv4). */
    servers: string[];
    /**
     * `zrtc_config.srtpKey` of the call setup (30 bytes or more): the SRTP master of the call, as in ZaloCall's parseCallConfig.
     * The `sessId` key is then the fallback, taken once a packet of the peer authenticates with it.
     */
    srtpKey?: string | null;
}

export interface CallMediaReply {
    server: string;
    token: number;
    rttMs: number;
    /** Our address as the relay sees it, "ip|port". */
    publicAddr: string | null;
}

/** What `prepared` tells the signalling (no token). */
export interface CallMediaBest {
    server: string;
    rttMs: number;
    publicAddr: string | null;
}

export type CallMediaEvent =
    | { type: 'prepared'; best: CallMediaBest | null; answered: number; refused: number }
    /** Decrypted Opus from the peer. */
    | { type: 'audio'; seq: number; payload: Buffer }
    /** A whole H.264 access unit (Annex-B) from the peer. */
    | { type: 'video'; key: boolean; ts: number; data: Buffer }
    /** The peer (PLI / FIR) or the start of our video needs a key frame from us. */
    | { type: 'keyFrame'; why: string }
    /** The first audio of the peer arrived (through `server`): it answered, even if the `answer` event got lost. */
    | { type: 'peerMedia'; server: string }
    /** A line for the call log (never key material). */
    | { type: 'diag'; line: string };

export interface CallMediaStats {
    txAudio: number;
    rxAudio: number;
    rxBadAuth: number;
    rxControl: number;
    /** Datagrams from an address that is not a relay of this call (dropped). */
    rxForeign: number;
    txVideoFrames: number;
    txVideoPackets: number;
    rxVideoPackets: number;
    rxVideoFrames: number;
    rxVideoGaps: number;
    /** PLI / FIR of the peer (it asked us for a key frame). */
    keyRequests: number;
    pliSent: number;
    nackSent: number;
    twccSent: number;
}

export interface CallMediaPacket {
    to: RelayAddress;
    data: Buffer;
}

export interface CallMediaResult {
    out: CallMediaPacket[];
    events: CallMediaEvent[];
}

export interface CallMediaOptions {
    /** Monotonic ms when the session is made (the RTCP clock maps it to `wallNow`). */
    now: number;
    /** Wall clock ms (Date.now()). */
    wallNow?: number;
    /** Tests talk to fake relays on loopback. */
    allowLocal?: boolean;
    /** Random uint32 (tests make it fixed). */
    random32?: () => number;
}

interface InitState {
    packet: Buffer;
    sentAt: number;
    tries: number;
    nextRetry: number;
    finishAt: number | null;
}

const randomUint32 = (): number => crypto.randomBytes(4).readUInt32BE(0);

export class CallMediaSession {
    readonly stats: CallMediaStats = {
        txAudio: 0, rxAudio: 0, rxBadAuth: 0, rxControl: 0, rxForeign: 0, txVideoFrames: 0, txVideoPackets: 0, rxVideoPackets: 0,
        rxVideoFrames: 0, rxVideoGaps: 0, keyRequests: 0, pliSent: 0, nackSent: 0, twccSent: 0,
    };

    private keys: SrtpSessionKeys;
    private altKeys: SrtpSessionKeys | null;
    private diagSent = false;
    private readonly servers: RelayAddress[] = [];
    private replies: CallMediaReply[] = [];
    private refused = 0;
    private init: InitState | null = null;
    private active: { server: RelayAddress; token: number } | null = null;
    private readonly clock: { base: number; wall: number };
    private ringPingAt: number | null = null;
    private pingAt: number | null = null;
    private statusAt: number | null = null;
    private fwd8At: number | null = null;
    private twccAt: number | null = null;
    private reportAt: number | null = null;
    // audio out: start below 0x8000 like zcall / WebRTC, so the peer's SRTP never sees a wrap before it learned the sequence
    private txSeq: number;
    private txRoc = 0;
    private txTs: number;
    private audioOctets = 0;
    private twSeq = 1;
    private fwdSeq = 0;
    // video out (same SSRC and transport-wide sequence as audio, its own RTP sequence)
    private vSeq: number;
    private vRoc = 0;
    private vTsBase: number;
    private vStart: number | null = null;
    private vKeySent = false;
    private vQueue: CallMediaPacket[] = [];
    private vDrainAt: number | null = null;
    // in
    private readonly rxRoc = new RocTracker();
    private readonly vRxRoc = new RocTracker();
    private readonly assembler = new VideoAssembler();
    private readonly feedback: Feedback;
    private lastPli: number | null = null;
    private rxLastSecond = 0;
    private mediaFrom: string | null = null;

    constructor(readonly params: CallMediaParams, opts: CallMediaOptions) {
        if (typeof params.sessId !== 'string' || params.sessId.length > MAX_SESS_ID) throw new Error('sessId too long');
        const sessKeys = srtpKeysFromString(params.sessId);
        if (!sessKeys) throw new Error('sessId shorter than 30 bytes');
        const key = typeof params.srtpKey === 'string' && params.srtpKey.length <= MAX_SESS_ID ? params.srtpKey : null;
        const configKeys = key && key.slice(0, 30) !== params.sessId.slice(0, 30) ? srtpKeysFromString(key) : null;
        this.keys = configKeys ?? sessKeys;
        this.altKeys = configKeys ? sessKeys : null;
        for (const s of (params.servers || []).slice(0, MAX_RELAYS)) {
            const relay = parseRelayAddress(s, opts.allowLocal);
            if (relay && !this.servers.some((x) => x.key === relay.key)) this.servers.push(relay);
        }
        if (!this.servers.length) throw new Error('no usable relay (public IPv4 "ip:port")');
        this.clock = { base: opts.now, wall: opts.wallNow ?? Date.now() };
        const random32 = opts.random32 ?? randomUint32;
        this.txSeq = random32() & 0x7fff;
        this.txTs = (random32() & 0x7fffffff) >>> 0;
        this.vSeq = random32() & 0x7fff;
        this.vTsBase = (random32() & 0x7fffffff) >>> 0;
        this.feedback = new Feedback(params.localUid >>> 0);
    }

    private get uid(): number {
        return this.params.localUid >>> 0;
    }

    /** The relays of this call ("ip:port"), as validated. */
    get relays(): string[] {
        return this.servers.map((s) => s.key);
    }

    get activeServer(): string | null {
        return this.active?.server.key ?? null;
    }

    /** Wall-clock ms for `now` (RTCP times are NTP based). */
    private ms(now: number): number {
        return this.clock.wall + (now - this.clock.base);
    }

    private best(): CallMediaReply | null {
        return this.replies.reduce<CallMediaReply | null>((a, r) => (!a || r.rttMs < a.rttMs ? r : a), null);
    }

    /** Start InitZRTP. Returns the packets to send now. */
    prepare(now: number): CallMediaPacket[] {
        const p = this.params;
        const packet = buildInitZrtp(p.role, p.localUid, p.peerUid, p.callId, p.sessId);
        this.init = { packet, sentAt: now, tries: 1, nextRetry: now + CALL_MEDIA_TIMING.initRetryMs, finishAt: null };
        return this.servers.map((to) => ({ to, data: packet }));
    }

    /** Keep `server` (the peer's choice), else the relay its media already comes through, else our best one, and start media. */
    start(server: string | null | undefined, now: number): { server: string; out: CallMediaPacket[] } {
        // a relay that answers after this no longer matters (and must not re-arm the ringing pings)
        this.init = null;
        this.ringPingAt = null;
        const wanted = (server ? parseRelayAddress(server, true)?.key : null) ?? this.mediaFrom;
        const chosen = (wanted ? this.replies.find((r) => r.server === wanted) : null) ?? this.best();
        if (!chosen) throw new Error('no relay answered InitZRTP');
        const relay = this.servers.find((s) => s.key === chosen.server)!;
        this.active = { server: relay, token: chosen.token };
        const out: CallMediaPacket[] = this.replies
            .filter((r) => r.server !== chosen.server)
            .map((r) => ({ to: this.servers.find((s) => s.key === r.server)!, data: buildEndCall(this.uid, r.token, this.params.callId) }));
        out.push({ to: relay, data: buildPing(this.uid, chosen.token, this.params.sessId) });
        this.pingAt = now + CALL_MEDIA_TIMING.pingMs;
        this.statusAt = now + CALL_MEDIA_TIMING.statusMs;
        this.fwd8At = now + CALL_MEDIA_TIMING.fwd8Ms;
        this.twccAt = now + CALL_MEDIA_TIMING.twccMs;
        this.reportAt = now + CALL_MEDIA_TIMING.reportMs;
        return { server: relay.key, out };
    }

    /** EndCall to the server in use (or to every server that answered, before start). */
    stop(): CallMediaPacket[] {
        const { callId } = this.params;
        const out = this.active
            ? [{ to: this.active.server, data: buildEndCall(this.uid, this.active.token, callId) }]
            : this.replies.map((r) => ({ to: this.servers.find((s) => s.key === r.server)!, data: buildEndCall(this.uid, r.token, callId) }));
        this.active = null;
        this.init = null;
        this.ringPingAt = null;
        this.pingAt = null;
        this.statusAt = null;
        this.fwd8At = null;
        this.twccAt = null;
        this.reportAt = null;
        this.vQueue = [];
        this.vDrainAt = null;
        return out;
    }

    /** One 20 ms Opus frame from the call window. Null when media is not started or the frame is not a sane Opus packet. */
    sendAudio(opus: Buffer): CallMediaPacket | null {
        const active = this.active;
        if (!active || !opus.length || opus.length > MAX_OPUS) return null;
        const header = audioRtpHeader(this.txSeq, this.txTs, this.uid, this.twSeq, false);
        const srtp = srtpProtect(this.keys, header, opus, this.txSeq, this.uid, this.txRoc);
        this.txSeq = (this.txSeq + 1) & 0xffff;
        if (this.txSeq === 0) this.txRoc = (this.txRoc + 1) >>> 0;
        this.txTs = (this.txTs + AUDIO_FRAME_SAMPLES) >>> 0;
        this.twSeq = (this.twSeq + 1) & 0xffff;
        this.audioOctets = (this.audioOctets + opus.length) >>> 0;
        this.stats.txAudio++;
        return { to: active.server, data: wrapMedia(ZRTP_MSG.AUDIO_RTP, active.token, srtp) };
    }

    /**
     * One H.264 access unit (Annex-B) from the call window. Packets to send now; the rest of a big frame goes out from tick(),
     * VIDEO_BURST per ms. Before the first key frame, and after the queue overflowed, a delta frame is refused with a keyFrame
     * event (the peer cannot decode anything before a key frame).
     */
    sendVideo(key: boolean, annexB: Buffer, now: number): CallMediaResult {
        const out: CallMediaPacket[] = [];
        const events: CallMediaEvent[] = [];
        const active = this.active;
        if (!active || !annexB.length || annexB.length > MAX_VIDEO_FRAME) return { out, events };
        if (this.vQueue.length > MAX_VIDEO_QUEUE) {
            // the network cannot keep up: start over from a key frame
            this.vQueue = [];
            this.vKeySent = false;
            if (!key) {
                events.push({ type: 'keyFrame', why: 'congestion' });
                return { out, events };
            }
        }
        if (!key && !this.vKeySent) {
            events.push({ type: 'keyFrame', why: 'start' });
            return { out, events };
        }
        this.vKeySent ||= key;
        if (this.vStart === null) this.vStart = now;
        const elapsedMs = Math.max(0, Math.floor(now - this.vStart));
        const ts = (this.vTsBase + elapsedMs * 90) >>> 0;
        const pt = key ? VIDEO_KEY_PT : VIDEO_DELTA_PT;
        const chunks = packetizeVideo(annexB);
        const n = chunks.length;
        const paced = n > VIDEO_BURST || this.vQueue.length > 0;
        chunks.forEach((chunk, i) => {
            const header = rtpHeader(pt, this.vSeq, ts, this.uid, this.twSeq, i + 1 === n);
            const srtp = srtpProtect(this.keys, header, chunk, this.vSeq, this.uid, this.vRoc);
            const pkt = { to: active.server, data: wrapMedia(ZRTP_MSG.VIDEO_RTP, active.token, srtp) };
            if (paced) this.vQueue.push(pkt);
            else out.push(pkt);
            this.vSeq = (this.vSeq + 1) & 0xffff;
            if (this.vSeq === 0) this.vRoc = (this.vRoc + 1) >>> 0;
            this.twSeq = (this.twSeq + 1) & 0xffff;
            this.stats.txVideoPackets++;
        });
        this.stats.txVideoFrames++;
        if (paced && this.vDrainAt === null) this.vDrainAt = now;
        return { out, events };
    }

    private rtcpOut(video: boolean, payload: Buffer): CallMediaPacket | null {
        const active = this.active;
        if (!active) return null;
        return { to: active.server, data: wrapMedia(video ? ZRTP_MSG.VIDEO_RTCP : ZRTP_MSG.AUDIO_RTCP_A, active.token, payload) };
    }

    /** Ask the peer for a key frame (at most once a second; nothing before its first video packet). */
    requestKeyFrame(now: number): CallMediaPacket[] {
        if (this.lastPli !== null && now - this.lastPli < PLI_MIN_GAP_MS) return [];
        const pli = this.feedback.pli();
        if (!pli) return [];
        const pkt = this.rtcpOut(true, pli);
        if (!pkt) return [];
        this.lastPli = now;
        this.stats.pliSent++;
        return [pkt];
    }

    private deliver(asm: VideoAssemblerOutput, now: number, out: CallMediaPacket[], events: CallMediaEvent[]): void {
        if (asm.gap) {
            this.stats.rxVideoGaps++;
            out.push(...this.requestKeyFrame(now));
        }
        for (const f of asm.frames) {
            this.stats.rxVideoFrames++;
            events.push({ type: 'video', key: f.key, ts: f.ts, data: f.data });
        }
    }

    /**
     * Authenticate and decrypt a packet of the peer. Tries the expected rollover counter, then 0 and its neighbours (the peer
     * restarted its sequence), as zalo-for-linux does; then the same with the other key (`sessId` when the call has an
     * `srtpKey`), which becomes the key of the call in both directions once a packet authenticates with it.
     */
    private open(rtp: Buffer, video: boolean, events: CallMediaEvent[]): { p: SrtpUnprotected; roc: number } | null {
        const view = parseRtp(rtp);
        if (!view) return null;
        const guess = (video ? this.vRxRoc : this.rxRoc).guess(view.seq);
        const rocs = [...new Set([guess, 0, (guess + 1) >>> 0, ...(guess > 0 ? [guess - 1] : [])])];
        for (const roc of rocs) {
            const p = srtpUnprotect(this.keys, rtp, roc);
            if (p) return { p, roc };
        }
        const alt = this.altKeys;
        if (!alt) return null;
        for (const roc of rocs) {
            const p = srtpUnprotect(alt, rtp, roc);
            if (p) {
                this.keys = alt;
                this.altKeys = null;
                events.push({ type: 'diag', line: 'the peer uses the sessId key, not zrtc_config.srtpKey: switched to it' });
                return { p, roc };
            }
        }
        return null;
    }

    /** Once per call: what the first packet that did not authenticate looked like (the RTP header is not encrypted). */
    private diagBadAuth(kind: string, rtp: Buffer, events: CallMediaEvent[]): void {
        if (this.diagSent) return;
        this.diagSent = true;
        const head = rtp.subarray(0, 20).toString('hex');
        const v = parseRtp(rtp);
        const line = v
            ? `${kind} packet does not authenticate: ${rtp.length} bytes, header ${v.headerLen}, pt ${v.payloadType}, seq ${v.seq}, `
                + `ssrc ${v.ssrc} (${v.ssrc === this.params.peerUid >>> 0 ? 'peer' : v.ssrc === this.uid ? 'self' : 'other'}), `
                + `srtpKey ${this.altKeys ? 'and sessId tried' : 'none'}, head ${head}`
            : `${kind} packet is not RTP: ${rtp.length} bytes, head ${head}`;
        events.push({ type: 'diag', line });
    }

    /** A UDP datagram from `from` ("ip:port"): packets to send back and events. */
    onPacket(from: string, buf: Buffer, now: number): CallMediaResult {
        const out: CallMediaPacket[] = [];
        const events: CallMediaEvent[] = [];
        if (!this.servers.some((s) => s.key === from)) {
            this.stats.rxForeign++;
            return { out, events };
        }
        const ms = this.ms(now);
        const msg = parseZrtp(buf);
        if (!msg) return { out, events };
        if (msg.kind === 'initReply') {
            const init = this.init;
            if (!init || this.replies.some((r) => r.server === from)) return { out, events };
            if (msg.res === 0) {
                this.replies.push({ server: from, token: msg.token, rttMs: Math.max(0, Math.floor(now - init.sentAt)), publicAddr: msg.publicAddr });
            } else {
                this.refused++;
            }
            if (this.replies.length + this.refused >= this.servers.length) init.finishAt = now;
            else if (init.finishAt === null) init.finishAt = now + CALL_MEDIA_TIMING.initWaitMs;
        } else if (msg.kind === 'media' && msg.msgType === ZRTP_MSG.AUDIO_RTP_DOWN) {
            const opened = this.open(msg.rtp, false, events);
            if (!opened) {
                this.stats.rxBadAuth++;
                this.diagBadAuth('audio', msg.rtp, events);
            } else {
                this.rxRoc.accept(opened.p.seq, opened.roc);
                this.feedback.onRtp(false, msg.rtp, ms);
                this.stats.rxAudio++;
                this.rxLastSecond++;
                if (this.mediaFrom === null) {
                    this.mediaFrom = from;
                    events.push({ type: 'peerMedia', server: from });
                }
                events.push({ type: 'audio', seq: opened.p.seq, payload: opened.p.payload });
            }
        } else if (msg.kind === 'media' && msg.msgType === ZRTP_MSG.VIDEO_DOWN) {
            const opened = this.open(msg.rtp, true, events);
            if (!opened) {
                this.stats.rxBadAuth++;
                this.diagBadAuth('video', msg.rtp, events);
            } else {
                const { p, roc } = opened;
                this.vRxRoc.accept(p.seq, roc);
                this.feedback.onRtp(true, msg.rtp, ms);
                this.stats.rxVideoPackets++;
                const lost = this.feedback.nack.note(p.seq, ms);
                if (lost.length) {
                    const nack = this.rtcpOut(true, buildNack(this.uid, p.ssrc, lost));
                    if (nack) {
                        out.push(nack);
                        this.stats.nackSent++;
                    }
                }
                const marker = (msg.rtp[1] & 0x80) !== 0;
                const ts = msg.rtp.readUInt32BE(4);
                const idx = roc * 0x10000 + p.seq;
                this.deliver(this.assembler.push(ts, p.payloadType, marker, p.payload, idx, ms), now, out, events);
            }
        } else if (msg.kind === 'rtcp') {
            this.feedback.onRtcp(msg.video, msg.data, ms);
            if (msg.video && asksKeyFrame(msg.data, this.uid)) {
                this.stats.keyRequests++;
                events.push({ type: 'keyFrame', why: 'pli' });
            }
        } else if (msg.kind === 'control') {
            this.stats.rxControl++;
        }
        return { out, events };
    }

    /** The next moment tick() has work to do (monotonic ms), or null. */
    nextDeadline(): number | null {
        const init = this.init ? (this.init.finishAt ?? this.init.nextRetry) : null;
        const all = [init, this.ringPingAt, this.pingAt, this.statusAt, this.fwd8At, this.twccAt, this.reportAt, this.vDrainAt]
            .filter((t): t is number => t !== null);
        return all.length ? Math.min(...all) : null;
    }

    /** Run the timers that are due. */
    tick(now: number): CallMediaResult {
        const out: CallMediaPacket[] = [];
        const events: CallMediaEvent[] = [];
        const uid = this.uid;
        const sess = this.params.sessId;
        const ms = this.ms(now);
        const relayOf = (key: string) => this.servers.find((s) => s.key === key)!;

        const init = this.init;
        if (init) {
            if (init.finishAt !== null && init.finishAt <= now) {
                this.init = null;
                if (this.replies.length) this.ringPingAt = now + CALL_MEDIA_TIMING.pingMs;
                const best = this.best();
                events.push({
                    type: 'prepared',
                    best: best ? { server: best.server, rttMs: best.rttMs, publicAddr: best.publicAddr } : null,
                    answered: this.replies.length,
                    refused: this.refused,
                });
            } else if (init.finishAt === null && init.nextRetry <= now) {
                if (init.tries >= CALL_MEDIA_TIMING.initTries) {
                    this.init = null;
                    events.push({ type: 'prepared', best: null, answered: 0, refused: this.refused });
                } else {
                    init.tries++;
                    init.sentAt = now;
                    init.nextRetry = now + CALL_MEDIA_TIMING.initRetryMs;
                    for (const to of this.servers) out.push({ to, data: init.packet });
                }
            }
        }
        if (this.ringPingAt !== null && this.ringPingAt <= now) {
            for (const r of this.replies) out.push({ to: relayOf(r.server), data: buildPing(uid, r.token, sess) });
            this.ringPingAt = now + CALL_MEDIA_TIMING.pingMs;
        }
        const active = this.active;
        if (active) {
            const { server, token } = active;
            if (this.pingAt !== null && this.pingAt <= now) {
                out.push({ to: server, data: buildPing(uid, token, sess) });
                this.pingAt = now + CALL_MEDIA_TIMING.pingMs;
            }
            if (this.statusAt !== null && this.statusAt <= now) {
                const status = reqForwardStatusPayload(this.rxLastSecond);
                this.rxLastSecond = 0;
                out.push({ to: server, data: buildReqForward(uid, token, this.fwdSeq, 10, status) });
                this.fwdSeq = (this.fwdSeq + 1) >>> 0;
                this.statusAt = now + CALL_MEDIA_TIMING.statusMs;
            }
            if (this.fwd8At !== null && this.fwd8At <= now) {
                out.push({ to: server, data: buildReqForward(uid, token, 0, 8, REQ_FORWARD_8_PAYLOAD) });
                this.fwd8At = null;
            }
            if (this.twccAt !== null && this.twccAt <= now) {
                for (const pk of this.feedback.twccPackets()) {
                    this.stats.twccSent++;
                    out.push({ to: server, data: wrapMedia(ZRTP_MSG.AUDIO_RTCP_A, token, pk) });
                }
                this.twccAt = now + CALL_MEDIA_TIMING.twccMs;
                // frames held only by the reorder timer
                this.deliver(this.assembler.poll(ms), now, out, events);
            }
            if (this.reportAt !== null && this.reportAt <= now) {
                const sr = this.feedback.audioReport(ms, this.txTs, this.stats.txAudio, this.audioOctets);
                out.push({ to: server, data: wrapMedia(ZRTP_MSG.AUDIO_RTCP_A, token, sr) });
                const rr = this.feedback.videoReport(ms);
                if (rr) out.push({ to: server, data: wrapMedia(ZRTP_MSG.VIDEO_RTCP, token, rr) });
                this.reportAt = now + CALL_MEDIA_TIMING.reportMs;
            }
        }
        if (this.vDrainAt !== null && this.vDrainAt <= now) {
            out.push(...this.vQueue.splice(0, VIDEO_BURST));
            this.vDrainAt = this.vQueue.length ? now + VIDEO_TICK_MS : null;
        }
        return { out, events };
    }
}
