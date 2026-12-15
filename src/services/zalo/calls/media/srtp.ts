/**
 * SRTP `AES_CM_128_HMAC_SHA1_80` as Zalo's relay calls use it (plain Node crypto, no native addon).
 *
 * Master key + salt are the first 30 bytes of the call config's `srtpKey`, or of the call's `sessId` when the config carries none;
 * session keys come from the RFC 3711 key derivation. AES-CM is AES-128-CTR started at the packet IV (the low 16 bits count the
 * blocks, and a packet never needs 2^16 blocks).
 *
 * Ported from zcall-web `service/src/srtp.rs` (BSD-3-Clause), itself ported from zalo-for-linux
 * `native/engines/zcall/native-engine/srtp-aes.js` (BSD-3-Clause). See ../NOTICE.
 */
import * as crypto from 'crypto';

/** Length of the authentication tag appended to every SRTP packet. */
export const SRTP_TAG_LEN = 10;
/** Bytes of master key (16) + master salt (14). */
export const SRTP_MASTER_LEN = 30;

export interface SrtpSessionKeys {
    enc: Buffer;   // 16 bytes
    auth: Buffer;  // 20 bytes
    salt: Buffer;  // 14 bytes
}

/** A decrypted RTP packet. */
export interface SrtpUnprotected {
    seq: number;
    ssrc: number;
    payloadType: number;
    payload: Buffer;
}

/** The fixed fields of an RTP packet and where its payload starts. */
export interface RtpView {
    seq: number;
    ssrc: number;
    payloadType: number;
    marker: boolean;
    timestamp: number;
    headerLen: number;
}

function aesCm(key: Buffer, iv: Buffer, length: number): Buffer {
    const cipher = crypto.createCipheriv('aes-128-ctr', key, iv);
    return cipher.update(Buffer.alloc(length));
}

function kdf(masterKey: Buffer, masterSalt: Buffer, label: number, length: number): Buffer {
    const x = Buffer.alloc(16);
    masterSalt.copy(x, 0, 0, 14);
    x[7] ^= label;
    return aesCm(masterKey, x, length);
}

/** Session keys from 30 bytes of master key (16) + master salt (14). */
export function srtpKeysFromMaster(master: Buffer): SrtpSessionKeys {
    if (master.length < SRTP_MASTER_LEN) throw new Error('SRTP master shorter than 30 bytes');
    const mk = master.subarray(0, 16);
    const ms = master.subarray(16, 30);
    return { enc: kdf(mk, ms, 0x00, 16), auth: kdf(mk, ms, 0x01, 20), salt: kdf(mk, ms, 0x02, 14) };
}

/**
 * Keys from a string whose first 30 bytes are the master (`sessId` of a 1-1 call, or `zrtc_config.srtpKey`).
 * Null when the string is shorter than 30 bytes.
 */
export function srtpKeysFromString(value: string | null | undefined): SrtpSessionKeys | null {
    if (typeof value !== 'string') return null;
    const bytes = Buffer.from(value, 'latin1');
    if (bytes.length < SRTP_MASTER_LEN) return null;
    return srtpKeysFromMaster(bytes.subarray(0, SRTP_MASTER_LEN));
}

function packetIv(keys: SrtpSessionKeys, ssrc: number, seq: number, roc: number): Buffer {
    const iv = Buffer.alloc(16);
    iv.writeUInt32BE(ssrc >>> 0, 4);
    const index = (BigInt(roc >>> 0) << 16n) | BigInt(seq & 0xffff);
    iv.writeBigUInt64BE(index << 16n, 8);
    for (let i = 0; i < 14; i++) iv[i] ^= keys.salt[i];
    return iv;
}

function authTag(keys: SrtpSessionKeys, header: Buffer, body: Buffer, roc: number): Buffer {
    const rocBuf = Buffer.alloc(4);
    rocBuf.writeUInt32BE(roc >>> 0);
    return crypto.createHmac('sha1', keys.auth).update(header).update(body).update(rocBuf).digest().subarray(0, SRTP_TAG_LEN);
}

function xorInto(data: Buffer, keystream: Buffer): Buffer {
    const out = Buffer.allocUnsafe(data.length);
    for (let i = 0; i < data.length; i++) out[i] = data[i] ^ keystream[i];
    return out;
}

/** Encrypt `payload` behind `header` (RTP header + extension) and append the tag. */
export function srtpProtect(keys: SrtpSessionKeys, header: Buffer, payload: Buffer, seq: number, ssrc: number, roc: number): Buffer {
    const body = xorInto(payload, aesCm(keys.enc, packetIv(keys, ssrc, seq, roc), payload.length));
    return Buffer.concat([header, body, authTag(keys, header, body, roc)]);
}

/** Parse the fixed RTP fields; null when the buffer is not RTP. */
export function parseRtp(buf: Buffer): RtpView | null {
    if (buf.length < 12) return null;
    const csrc = buf[0] & 0x0f;
    const hasExt = (buf[0] & 0x10) !== 0;
    let off = 12 + 4 * csrc;
    if (hasExt) {
        if (off + 4 > buf.length) return null;
        off += 4 + 4 * buf.readUInt16BE(off + 2);
    }
    if (off > buf.length) return null;
    return {
        seq: buf.readUInt16BE(2),
        ssrc: buf.readUInt32BE(8),
        payloadType: buf[1] & 0x7f,
        marker: (buf[1] & 0x80) !== 0,
        timestamp: buf.readUInt32BE(4),
        headerLen: off,
    };
}

/** Check the tag and decrypt one SRTP packet. Null when it does not authenticate. */
export function srtpUnprotect(keys: SrtpSessionKeys, packet: Buffer, roc: number): SrtpUnprotected | null {
    const rtp = parseRtp(packet);
    if (!rtp) return null;
    const payload = packet.subarray(rtp.headerLen);
    if (payload.length < SRTP_TAG_LEN) return null;
    const body = payload.subarray(0, payload.length - SRTP_TAG_LEN);
    const tag = payload.subarray(payload.length - SRTP_TAG_LEN);
    const want = authTag(keys, packet.subarray(0, rtp.headerLen), body, roc);
    if (!crypto.timingSafeEqual(want, tag)) return null;
    const plain = xorInto(body, aesCm(keys.enc, packetIv(keys, rtp.ssrc, rtp.seq, roc), body.length));
    return { seq: rtp.seq, ssrc: rtp.ssrc, payloadType: rtp.payloadType, payload: plain };
}

/** Rollover counter estimate for incoming packets (RFC 3711 section 3.3.1, simplified). */
export class RocTracker {
    private lastSeq: number | null = null;
    private roc = 0;

    /** The ROC to try for `seq`; call accept() once it authenticated. */
    guess(seq: number): number {
        if (this.lastSeq === null) return this.roc;
        if (this.lastSeq > 0xc000 && seq < 0x4000) return (this.roc + 1) >>> 0;
        if (this.lastSeq < 0x4000 && seq > 0xc000) return (this.roc - 1) >>> 0;
        return this.roc;
    }

    accept(seq: number, roc: number): void {
        const newer = this.lastSeq === null
            || roc > this.roc
            || (roc === this.roc && ((seq - this.lastSeq) & 0xffff) < 0x8000);
        if (newer) {
            this.roc = roc >>> 0;
            this.lastSeq = seq & 0xffff;
        }
    }
}
