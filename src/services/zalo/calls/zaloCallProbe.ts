/**
 * Step 0 of docs/plan-zalo-voice-video-calls.md: check, with real accounts, that this zca-js session may start a Zalo call and
 * reach Zalo's relays. Runs only when the owner asks for it (DevTools `__zaloCallProbe()` in a dev build).
 *
 *   requestcall → InitZRTP to every relay (UDP 4200) → [ring: request, wait for ring_ring, let it ring a moment]
 *   → EndCall to the relays → cancel → [ring: logendcall "not connected"]
 *
 * No media is sent. The report names fields and lengths only: never the session id, the SRTP key or our full public address.
 */
import * as dgram from 'dgram';
import {
    buildZaloExtendData, newZaloCallId, parseMaybeJson, ZALO_CALL_CODEC, ZALO_CALL_EMPTY_CODEC, ZALO_CALL_LOG_STATUS,
    ZALO_CALL_PATHS, zaloCallType, zaloTypeRequest,
} from './callProtocol';
import type { ZaloCallApiResult } from './zaloCallApi';
import type { ZaloVoipEvent } from './zaloVoipEvents';
import { describeVoipEvent } from './zaloVoipEvents';
import { parseRelayAddress, type RelayAddress } from './media/relayAddress';
import { initRelays, RELAY_INIT_TIMING, sendUdp, type RelayInitTiming, type RelayReply } from './media/relayInit';
import { buildEndCall, buildInitZrtp, buildPing } from './media/zrtp';

export interface ZaloCallProbeOptions {
    peerId: string;
    video?: boolean;
    /** Also send `request` so the peer's phone rings, then cancel. Without it the peer notices nothing. */
    ring?: boolean;
    /** How long to let it ring after ring_ring before cancelling (ms). */
    holdMs?: number;
}

export interface ZaloCallProbeDeps {
    call: (path: string, params: Record<string, unknown>) => Promise<ZaloCallApiResult>;
    /** Resolves with the first voip event of this call whose act is in `acts`, or null after `timeoutMs`. */
    waitForEvent: (callId: number, acts: string[], timeoutMs: number) => Promise<ZaloVoipEvent | null>;
    /** Voip events of this call seen so far (for the report). */
    eventsOf: (callId: number) => ZaloVoipEvent[];
    createSocket?: () => dgram.Socket;
    timing?: RelayInitTiming;
    allowLocalRelays?: boolean;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
}

export interface ApiSummary {
    ok: boolean;
    errorCode?: number | null;
    errorMessage?: string;
    dataKeys?: string[];
    /** `status` / `msg` of the answer's data: Zalo's own result code and text, no secret. */
    status?: unknown;
    msg?: string;
}

export interface ZaloCallProbeReport {
    callId: number;
    video: boolean;
    ring: boolean;
    /** Epoch ms of the start; `marks` are ms after it. */
    startedAt?: number;
    marks?: Record<string, number>;
    domain?: string;
    requestCall?: ApiSummary & {
        status?: unknown;
        servers: string[];
        sessIdLength: number;
        srtpKeyLength: number;
        zrtcConfigKeys: string[];
        mediaUidsOk: boolean;
    };
    relays?: Array<Omit<RelayReply, 'token' | 'publicAddr'> & { tokenOk: boolean; publicAddr: string | null }>;
    unusableServers?: string[];
    best?: string | null;
    request?: ApiSummary;
    ringRing?: { received: boolean; afterMs: number | null };
    cancel?: ApiSummary;
    logEndCall?: ApiSummary;
    events?: Array<Record<string, unknown>>;
    durationMs: number;
    verdict: string;
}

const DEFAULT_HOLD_MS = 3000;
const RING_WAIT_MS = 15_000;
const RING_PING_MS = 6000;

function summarize(r: ZaloCallApiResult): ApiSummary {
    const data = r.data && typeof r.data === 'object' ? r.data : null;
    return {
        ok: r.ok,
        ...(r.ok ? {} : { errorCode: r.errorCode ?? null, errorMessage: r.errorMessage }),
        ...(data ? { dataKeys: Object.keys(data).sort() } : {}),
        ...(data && (typeof data.status === 'number' || typeof data.status === 'string') ? { status: data.status } : {}),
        ...(data && typeof data.msg === 'string' && data.msg ? { msg: data.msg.slice(0, 200) } : {}),
    };
}

/** "113.161.22.5|54321" → "113.x.x.x|54321": enough to see that the relay answered, without our full address. */
export function maskPublicAddr(addr: string | null): string | null {
    if (!addr) return addr;
    const [ip, port] = addr.split('|');
    const first = ip.split('.')[0];
    return `${first}.x.x.x${port !== undefined ? `|${port}` : ''}`;
}

function verdictOf(report: ZaloCallProbeReport): string {
    if (!report.requestCall?.ok) return 'requestcall bị từ chối: phiên này chưa gọi được';
    if (report.requestCall.status) return `requestcall trả status ${String(report.requestCall.status)}: Zalo không cho gọi người này`;
    if (!report.requestCall.servers.length) return 'requestcall không cấp máy chủ relay';
    if (!report.best) return 'không relay nào trả lời InitZRTP: mạng chặn UDP 4200?';
    if (!report.ring) return 'OK: gọi được requestcall và tới được relay (chưa thử đổ chuông)';
    if (!report.request?.ok) return 'request bị từ chối';
    if (!report.ringRing?.received) return 'đã gửi request nhưng không nhận ring_ring trong 15 s';
    return 'OK: máy bên kia đã đổ chuông, sự kiện ring_ring về tới Deplao';
}

export async function runZaloCallProbe(deps: ZaloCallProbeDeps, opts: ZaloCallProbeOptions): Promise<ZaloCallProbeReport> {
    const now = deps.now ?? Date.now;
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const started = now();
    const video = Boolean(opts.video);
    const ring = Boolean(opts.ring);
    const peerId = String(opts.peerId || '').trim();
    const callId = newZaloCallId();
    const report: ZaloCallProbeReport = { callId, video, ring, startedAt: started, marks: {}, durationMs: 0, verdict: '' };
    const mark = (step: string) => { report.marks![step] = now() - started; };
    const done = () => {
        report.events = deps.eventsOf(callId).map((e) => describeVoipEvent(e, now()));
        report.durationMs = now() - started;
        report.verdict = verdictOf(report);
        return report;
    };

    // 1. requestcall: relays + session for this call
    const rc = await deps.call(ZALO_CALL_PATHS.requestCall, {
        calleeId: peerId, callId, codec: ZALO_CALL_EMPTY_CODEC, typeRequest: zaloTypeRequest(video),
    });
    mark('requestCall');
    report.domain = rc.domain;
    const d = rc.data && typeof rc.data === 'object' ? rc.data : {};
    const cfg = parseMaybeJson(d.zrtc_config);
    const serverList: Array<{ rtpaddr: string; rtcpaddr: string }> = Array.isArray(d.servers) ? d.servers.filter((s: any) => s && s.rtpaddr) : [];
    report.requestCall = {
        ...summarize(rc),
        status: d.status,
        servers: serverList.map((s) => String(s.rtpaddr)),
        sessIdLength: typeof d.sessId === 'string' ? d.sessId.length : 0,
        srtpKeyLength: typeof cfg.srtpKey === 'string' ? cfg.srtpKey.length : 0,
        zrtcConfigKeys: Object.keys(cfg).sort(),
        mediaUidsOk: /^\d{1,10}$/.test(String(d.fromId ?? '')) && /^\d{1,10}$/.test(String(d.toId ?? '')),
    };
    if (!rc.ok || d.status || !serverList.length || typeof d.sessId !== 'string') return done();

    const cancel = async () => {
        report.cancel = summarize(await deps.call(ZALO_CALL_PATHS.cancel, {
            callerId: peerId, callId, callType: zaloCallType(video), status: 0,
        }));
        mark('cancel');
    };

    // 2. InitZRTP to every relay
    const relays: RelayAddress[] = [];
    report.unusableServers = [];
    for (const s of serverList) {
        const relay = parseRelayAddress(s.rtpaddr, deps.allowLocalRelays);
        if (relay && !relays.some((r) => r.key === relay.key)) relays.push(relay);
        else if (!relay) report.unusableServers.push(String(s.rtpaddr));
    }
    const fromId = Number(d.fromId) >>> 0;
    const toId = Number(d.toId) >>> 0;
    const socket = (deps.createSocket ?? (() => dgram.createSocket('udp4')))();
    let pingTimer: NodeJS.Timeout | null = null;
    try {
        await new Promise<void>((resolve, reject) => {
            socket.once('error', reject);
            socket.bind(0, () => { socket.off('error', reject); resolve(); });
        });
        socket.on('error', () => { /* a late ICMP error must not crash main */ });
        const init = await initRelays(socket, relays, buildInitZrtp('caller', fromId, toId, callId, d.sessId), deps.timing ?? RELAY_INIT_TIMING, now);
        mark('relays');
        report.relays = init.replies.map((r) => ({
            server: r.server, res: r.res, rttMs: r.rttMs, tokenOk: r.token !== 0, publicAddr: maskPublicAddr(r.publicAddr),
        }));
        report.best = init.best?.server ?? null;
        const accepted = init.replies.filter((r) => r.res === 0);
        const relayOf = (key: string) => relays.find((r) => r.key === key)!;

        // 3. Let the peer's phone ring (optional)
        if (ring && init.best) {
            const server = serverList.find((s) => s.rtpaddr === init.best!.server) || serverList[0];
            const req = await deps.call(ZALO_CALL_PATHS.request, {
                calleeId: peerId, rtcpAddress: server.rtcpaddr, rtpAddress: server.rtpaddr, codec: ZALO_CALL_CODEC,
                session: d.sessId, callId, extendData: buildZaloExtendData(video, server, init.best.publicAddr), subCommand: 3,
            });
            mark('request');
            report.request = summarize(req);
            if (req.ok) {
                // keep the relays' slots alive while it rings, as Zalo's clients do
                pingTimer = setInterval(() => {
                    for (const r of accepted) void sendUdp(socket, relayOf(r.server), buildPing(fromId, r.token, d.sessId));
                }, RING_PING_MS);
                const askedAt = now();
                const rang = await deps.waitForEvent(callId, ['ring_ring', 'answer', 'reject', 'busy', 'end_call'], RING_WAIT_MS);
                mark('ringWaitEnd');
                report.ringRing = { received: rang?.act === 'ring_ring', afterMs: rang ? now() - askedAt : null };
                if (rang?.act === 'ring_ring') await sleep(Math.max(0, Math.min(opts.holdMs ?? DEFAULT_HOLD_MS, 10_000)));
            }
        }

        // 4. Free the relay slots
        for (const r of accepted) await sendUdp(socket, relayOf(r.server), buildEndCall(fromId, r.token, callId));
    } finally {
        if (pingTimer) clearInterval(pingTimer);
        try { socket.close(); } catch { /* already closed */ }
        // requestcall opened a call on Zalo's side: always cancel it, even when a step above failed
        await cancel();
    }
    if (report.request?.ok) {
        report.logEndCall = summarize(await deps.call(ZALO_CALL_PATHS.logEndCall, {
            call_id: callId, partner_id: peerId, status: ZALO_CALL_LOG_STATUS.NOT_CONNECTED, duration: 0, role: true,
            logdata: JSON.stringify({ Codec: ['opus/16000/1', '20'], NewZRTC: 1, RxTotalPkt: 0, SrtpMode: 1, TxTotalPkt: 0, sysInfo: 'zalo-web-call' }),
        }));
        mark('logEndCall');
    }
    return done();
}
