/**
 * RTP header of outgoing 1-1 media, as Zalo's client writes it:
 *   `90 <pt> | seq | ts | ssrc | be de 00 01 | 51 <tw seq> 00`
 * V=2, X=1, SSRC = local media UID (audio and video share it), one-byte extension id 5 = transport-wide sequence number (one
 * space for audio + video). Audio: PT 112 (opus/16000/1), ts +320 per 20 ms frame. Video: PT 98 key / 97 other, 90 kHz clock,
 * marker on the last packet of a frame.
 *
 * Ported from zcall-web `service/src/rtp.rs` (BSD-3-Clause), itself from zalo-for-linux `native-engine/rtp.js`. See ../NOTICE.
 */

export const AUDIO_PT = 112;
export const VIDEO_KEY_PT = 98;
export const VIDEO_DELTA_PT = 97;
/** RTP timestamp step of one 20 ms Opus frame (16 kHz clock, as announced in the codec line). */
export const AUDIO_FRAME_SAMPLES = 320;
const TWCC_EXT_ID = 5;
export const RTP_HEADER_LEN = 20;

export function rtpHeader(pt: number, seq: number, ts: number, ssrc: number, twSeq: number, marker: boolean): Buffer {
    const h = Buffer.alloc(RTP_HEADER_LEN);
    h[0] = 0x90;
    h[1] = (marker ? 0x80 : 0) | (pt & 0x7f);
    h.writeUInt16BE(seq & 0xffff, 2);
    h.writeUInt32BE(ts >>> 0, 4);
    h.writeUInt32BE(ssrc >>> 0, 8);
    h.writeUInt16BE(0xbede, 12);
    h.writeUInt16BE(1, 14);
    h[16] = (TWCC_EXT_ID << 4) | 1;
    h.writeUInt16BE(twSeq & 0xffff, 17);
    // h[19] stays 0 (padding of the extension word)
    return h;
}

export function audioRtpHeader(seq: number, ts: number, ssrc: number, twSeq: number, marker = false): Buffer {
    return rtpHeader(AUDIO_PT, seq, ts, ssrc, twSeq, marker);
}
