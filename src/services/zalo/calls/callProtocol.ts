/**
 * Constants and small builders of Zalo's call signalling, as Zalo's own clients send them.
 * Values follow zcall-web `extension/src/call.js` / `call-ui.js` (BSD-3-Clause, see NOTICE).
 */

/** The audio codec line of `request` / `answer` (jsonCpp style: one JSON line ending with "\n"). */
export const ZALO_CALL_CODEC = '[{"dynamicFptime":0,"frmPtime":20,"name":"opus/16000/1","payload":112}]\n';
/** The codec field of `requestcall` and of a refusing `answer`. */
export const ZALO_CALL_EMPTY_CODEC = '[]\n';

/** `status` of logendcall: what Zalo writes into the conversation as the call message. */
export const ZALO_CALL_LOG_STATUS = { CONNECTED: 50, NOT_CONNECTED: 103, DECLINED: 160 } as const;

/** `typeRequest` of requestcall (1 voice / 3 video) - not the same numbers as `callType` (0 voice / 1 video). */
export const zaloTypeRequest = (video: boolean): number => (video ? 3 : 1);
export const zaloCallType = (video: boolean): number => (video ? 1 : 0);

/** Every API path of a 1-1 call. */
export const ZALO_CALL_PATHS = {
    requestCall: '/api/voicecall/requestcall',
    request: '/api/voicecall/request',
    ringRing: '/api/voicecall/ringring',
    answer: '/api/voicecall/answer',
    answerAck: '/api/voicecall/answerack',
    conf: '/api/voicecall/conf',
    cancel: '/api/voicecall/cancel',
    endCall: '/api/voicecall/endcall',
    logEndCall: '/api/voicecall/logendcall',
    shareScreen: '/api/voicecall/requestsharescreen',
} as const;

/** Paths whose params carry no `imei` (zcall-web call.js passes `false` for these). */
const NO_IMEI_PATHS = new Set<string>([ZALO_CALL_PATHS.answer, ZALO_CALL_PATHS.conf, ZALO_CALL_PATHS.shareScreen]);
export const zaloCallPathTakesImei = (path: string): boolean => !NO_IMEI_PATHS.has(path) && !path.startsWith('/api/voicecall/group/');

/** A call id like Zalo's clients pick: 1 000 000 000 ≤ id < 2^31 - 1. */
export function newZaloCallId(random: () => number = Math.random): number {
    return 1_000_000_000 + Math.floor(random() * (0x7fffffff - 1_000_000_000));
}

/** JSON with every object's keys sorted, ending with "\n" (the jsonCpp writer Zalo's clients use). */
export function jsonCpp(value: unknown): string {
    const sort = (x: any): any => (Array.isArray(x)
        ? x.map(sort)
        : x && typeof x === 'object'
            ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sort(x[k])]))
            : x);
    return `${JSON.stringify(sort(value))}\n`;
}

export function parseMaybeJson(value: unknown): Record<string, any> {
    if (value && typeof value === 'object') return value as Record<string, any>;
    if (typeof value !== 'string' || !value) return {};
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

/** `zrtc_config.srtpKey` when it is long enough to be the SRTP master (30 bytes or more). */
export function srtpKeyOf(zrtcConfig: unknown): string | undefined {
    const key = parseMaybeJson(zrtcConfig).srtpKey;
    return typeof key === 'string' && key.length >= 30 ? key : undefined;
}

export interface ZaloRelayServer {
    rtpaddr: string;
    rtcpaddr: string;
    rtpIPv6?: string;
    rtcpIPv6?: string;
}

/**
 * The `extendData` of `request` (caller) and of an accepting `answer` (callee, with `extra`
 * `{ numServers: 0, select2side: 1, supportCallBusy: 0 }`). `publicAddr` is our address as the relay saw it ("ip|port").
 */
export function buildZaloExtendData(video: boolean, server: ZaloRelayServer, publicAddr: string | null | undefined, extra: Record<string, unknown> = {}): string {
    const p2p: Array<{ ip: string; port: number; type: number }> = [];
    if (publicAddr && publicAddr.includes('|')) {
        const [ip, port] = publicAddr.split('|');
        p2p.push({ ip, port: Number(port), type: 1 });
    }
    return jsonCpp({
        callType: zaloCallType(video), fecTP: 0, gccAudio: 1, gccEarlyCall: 0, gccMode: 1, gccSVLR: 1, maxFT: 60, newZrtc: 1,
        p2p, packetMode: 2, platform: 2, sP2P: 0,
        serverAddr: [{ rtcp: server.rtcpaddr, rtcpIPv6: server.rtcpIPv6 || '', rtp: server.rtpaddr, rtpIPv6: server.rtpIPv6 || '', tpType: 0 }],
        spTcp: 1, srtcp: 0, srtpMode: 1, supportCallBusy: 1, supportHevcDecode: 0, tpType: 0,
        video: { codec: [{ name: 'h264', payload: 97 }] },
        ...extra,
    });
}
