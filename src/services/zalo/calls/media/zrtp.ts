/**
 * Zalo relay ("ZRTP") packet framing over UDP :4200. Not RFC 6189 ZRTP: no key exchange, only Zalo's own framing.
 *
 * - Media (types 3/5/7/13/15, client → server): 1 byte type, u32 LE server token, payload.
 * - Media down (types 4/14, server → client): 1 byte type, RTP right after.
 * - Control (type 1) and server reply (type 2): 21-byte header
 *   `type | magic | u32 0 | u32 seq | u32 uid | u32 token | u16 cmd | u8 subCmd`, then the payload.
 *
 * Ported from zcall-web `service/src/zrtp.rs` (BSD-3-Clause), itself ported from zalo-for-linux
 * `native/engines/zcall/native-engine/zrtp-packet.js` (BSD-3-Clause): what a 1-1 call needs. See ../NOTICE.
 */

export const ZRTP_MSG = {
    CONTROL: 0x01,
    SERVER_REPLY: 0x02,
    AUDIO_RTP: 0x03,
    AUDIO_RTP_DOWN: 0x04,
    AUDIO_RTCP_A: 0x05,
    AUDIO_RTCP: 0x07,
    VIDEO_RTP: 0x0d,
    VIDEO_DOWN: 0x0e,
    VIDEO_RTCP: 0x0f,
    P2P_EXT: 0x7f,
} as const;

export const ZRTP_CMD = {
    PING: 2,
    END_CALL: 3,
    INIT_CALL_CALLER: 11,
    INIT_CALL_CALLEE: 12,
    REQ_FORWARD: 32,
} as const;

export const ZRTP_MAGIC = 0x7e;
export const CONTROL_HEADER_LEN = 21;
export const MEDIA_HEADER_LEN = 5;

export type ZaloCallRole = 'caller' | 'callee';

function controlHeader(magic: number, uid: number, token: number, cmd: number, subCmd: number, seq = 0): Buffer {
    const out = Buffer.alloc(CONTROL_HEADER_LEN);
    out[0] = ZRTP_MSG.CONTROL;
    out[1] = magic;
    // bytes 2..5 stay 0
    out.writeUInt32LE(seq >>> 0, 6);
    out.writeUInt32LE(uid >>> 0, 10);
    out.writeUInt32LE(token >>> 0, 14);
    out.writeUInt16LE(cmd, 18);
    out[20] = subCmd;
    return out;
}

function u16String(data: Buffer): Buffer {
    const n = Math.min(data.length, 0xffff);
    const out = Buffer.alloc(2 + n);
    out.writeUInt16LE(n, 0);
    data.copy(out, 2, 0, n);
    return out;
}

/** RequestInitZRTP: cmd 11 (caller) / 12 (callee), subCmd 2, sent to every candidate server. */
export function buildInitZrtp(role: ZaloCallRole, uid: number, peerUid: number, callId: number, sessId: string): Buffer {
    const cmd = role === 'caller' ? ZRTP_CMD.INIT_CALL_CALLER : ZRTP_CMD.INIT_CALL_CALLEE;
    const ids = Buffer.alloc(8);
    ids.writeUInt32LE(callId >>> 0, 0);
    ids.writeUInt32LE(peerUid >>> 0, 4);
    return Buffer.concat([controlHeader(ZRTP_MAGIC, uid, 0, cmd, 0x02), ids, u16String(Buffer.from(sessId, 'latin1'))]);
}

/** Ping (cmd 2): magic 1, subCmd 1, u16 string sessId. Every 6 s to the server(s) in use. */
export function buildPing(uid: number, token: number, sessId: string): Buffer {
    return Buffer.concat([controlHeader(0x01, uid, token, ZRTP_CMD.PING, 0x01), u16String(Buffer.from(sessId, 'latin1'))]);
}

/** EndCall (cmd 3): to the kept server on hangup, and to every other server once one is chosen. */
export function buildEndCall(uid: number, token: number, callId: number): Buffer {
    const id = Buffer.alloc(4);
    id.writeUInt32LE(callId >>> 0, 0);
    return Buffer.concat([controlHeader(ZRTP_MAGIC, uid, token, ZRTP_CMD.END_CALL, 0), id]);
}

/** ReqForward (cmd 32): relayed to the peer. Sub 10 once a second (status), sub 8 once after start. */
export function buildReqForward(uid: number, token: number, seq: number, subCmd: number, payload: Buffer): Buffer {
    return Buffer.concat([controlHeader(0x01, uid, token, ZRTP_CMD.REQ_FORWARD, subCmd, seq), payload]);
}

/** Payload of ReqForward sub 10: `[20, 0, 1, 1, audio packets received in the last second, 0]` as u32 LE. */
export function reqForwardStatusPayload(rxPerSecond: number): Buffer {
    const out = Buffer.alloc(24);
    [20, 0, 1, 1, rxPerSecond >>> 0, 0].forEach((v, i) => out.writeUInt32LE(v >>> 0, i * 4));
    return out;
}

/** Payload of ReqForward sub 8, sent once after media starts. */
export const REQ_FORWARD_8_PAYLOAD = Buffer.from([4, 0, 0, 0, 0, 0, 0, 0]);

/** Wrap an outgoing media packet: type byte + server token + payload. */
export function wrapMedia(msgType: number, token: number, payload: Buffer): Buffer {
    const head = Buffer.alloc(MEDIA_HEADER_LEN);
    head[0] = msgType;
    head.writeUInt32LE(token >>> 0, 1);
    return Buffer.concat([head, payload]);
}

/** A packet received from a relay server, decoded as far as a 1-1 call needs. */
export type ZrtpIncoming =
    /** Media from the server: type 4 (audio) / 14 (video) carry RTP right after the type byte. */
    | { kind: 'media'; msgType: number; rtp: Buffer }
    /** Plain RTCP of the peer: type 5 (audio channel) / 15 (video channel), 5-byte header. */
    | { kind: 'rtcp'; video: boolean; data: Buffer }
    /** Answer to InitZRTP. `res` 0 = accepted, with the media token and our public address ("ip|port"). */
    | { kind: 'initReply'; res: number; callId: number; token: number; publicAddr: string | null }
    /** Any other control or reply packet. */
    | { kind: 'control'; msgType: number; uid: number; cmd: number; subCmd: number; data: Buffer }
    /** P2P or unknown. */
    | { kind: 'other'; msgType: number };

export function parseZrtp(buf: Buffer): ZrtpIncoming | null {
    if (!buf.length) return null;
    const msgType = buf[0];
    if (msgType === ZRTP_MSG.AUDIO_RTP_DOWN || msgType === ZRTP_MSG.VIDEO_DOWN) {
        return { kind: 'media', msgType, rtp: buf.subarray(1) };
    }
    if ((msgType === ZRTP_MSG.AUDIO_RTCP_A || msgType === ZRTP_MSG.VIDEO_RTCP) && buf.length > MEDIA_HEADER_LEN) {
        return { kind: 'rtcp', video: msgType === ZRTP_MSG.VIDEO_RTCP, data: buf.subarray(MEDIA_HEADER_LEN) };
    }
    if ((msgType === ZRTP_MSG.CONTROL || msgType === ZRTP_MSG.SERVER_REPLY) && buf.length >= CONTROL_HEADER_LEN) {
        const cmd = buf.readUInt16LE(18);
        const subCmd = buf[20];
        const data = buf.subarray(CONTROL_HEADER_LEN);
        const init = cmd === ZRTP_CMD.INIT_CALL_CALLER || cmd === ZRTP_CMD.INIT_CALL_CALLEE;
        if (init && msgType === ZRTP_MSG.SERVER_REPLY && data.length >= 4) {
            const res = data.readUInt32LE(0);
            let callId = 0;
            let token = 0;
            let publicAddr: string | null = null;
            if (res === 0 && data.length >= 12) {
                callId = data.readUInt32LE(4);
                token = data.readUInt32LE(8);
                if (data.length >= 14) {
                    const n = data.readUInt16LE(12);
                    publicAddr = data.length >= 14 + n ? data.subarray(14, 14 + n).toString('latin1') : '';
                }
            }
            return { kind: 'initReply', res, callId, token, publicAddr };
        }
        return { kind: 'control', msgType, uid: buf.readUInt32LE(10), cmd, subCmd, data };
    }
    return { kind: 'other', msgType };
}
