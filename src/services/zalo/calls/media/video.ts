/**
 * H.264 over Zalo's relay, 1-1 calls.
 *
 * The phone's own packetization (when h264 is announced and HEVC is not):
 * - PT 98 key frames (SPS/PPS/IDR), PT 97 the others, one RTP sequence for both;
 * - payload: an Annex-B access unit, whole when it fits, else fragments with a 2-byte header `1c 80` (first), `1c 00`
 *   (middle), `1c 40` (last);
 * - the marker bit ends a frame; all its packets share the timestamp (90 kHz).
 *
 * Ported from zcall-web `service/src/video.rs` (BSD-3-Clause), itself from zalo-for-linux
 * `native/engines/zcall/native-engine/video.js` (BSD-3-Clause). See ../NOTICE. The group-call variant of the assembler comes
 * with group calls.
 */
import { VIDEO_DELTA_PT, VIDEO_KEY_PT } from './rtp';

/** The phone's fragments carry 1068 bytes (1070 with the header). */
export const VIDEO_MAX_CHUNK = 1068;

const REORDER_FRAMES = 3;
const REORDER_MS = 200;
const MAX_PENDING = 30;
/** Packets kept for one frame (a 1 MB frame is ~1000). */
const MAX_PARTS = 2048;

/** One access unit → RTP payloads (the caller sets the marker on the last). */
export function packetizeVideo(annexB: Buffer, maxChunk = VIDEO_MAX_CHUNK): Buffer[] {
    if (annexB.length <= maxChunk) return [annexB];
    const out: Buffer[] = [];
    for (let off = 0; off < annexB.length; off += maxChunk) {
        const end = Math.min(off + maxChunk, annexB.length);
        const flag = off === 0 ? 0x80 : end === annexB.length ? 0x40 : 0x00;
        out.push(Buffer.concat([Buffer.from([0x1c, flag]), annexB.subarray(off, end)]));
    }
    return out;
}

/** A fragment header; a whole Annex-B unit starts with a start code (0x00). */
function isFragment(p: Buffer): boolean {
    return p.length >= 2 && p[0] === 0x1c && (p[1] & 0x3f) === 0;
}

/** A whole received frame (Annex-B). */
export interface VideoAccessUnit {
    key: boolean;
    /** RTP timestamp (90 kHz). */
    ts: number;
    data: Buffer;
}

export interface VideoAssemblerOutput {
    frames: VideoAccessUnit[];
    /** A frame went out with packets missing before it: ask the peer for a key frame. */
    gap: boolean;
}

export interface VideoAssemblerStats {
    frames: number;
    keys: number;
    dropped: number;
    gaps: number;
}

interface Pending {
    parts: Map<number, Buffer>;
    key: boolean;
    end: number | null;
}

interface Ready {
    key: boolean;
    ts: number;
    data: Buffer;
    last: number;
    since: number;
}

/**
 * RTP payloads → whole access units, in order. A frame that is complete but not next waits a little for late packets; then the
 * gap is skipped (the decoder conceals it; waiting for the phone's rare key frames would freeze the picture). Only the very
 * first frame must be a key frame.
 *
 * `idx` is the extended sequence number of a packet (rollover counter × 65536 + seq), `nowMs` any monotonic clock.
 */
export class VideoAssembler {
    readonly stats: VideoAssemblerStats = { frames: 0, keys: 0, dropped: 0, gaps: 0 };
    /** Frames still missing packets, by RTP timestamp. */
    private readonly pending = new Map<number, Pending>();
    private pendingOrder: number[] = [];
    /** Complete frames, by the index of their first packet. */
    private readonly ready = new Map<number, Ready>();
    private lastIdx: number | null = null;
    private started = false;

    push(ts: number, pt: number, marker: boolean, payload: Buffer, idx: number, nowMs: number): VideoAssemblerOutput {
        const out: VideoAssemblerOutput = { frames: [], gap: false };
        if ((pt !== VIDEO_KEY_PT && pt !== VIDEO_DELTA_PT) || !payload.length) return out;
        if (this.lastIdx !== null && idx <= this.lastIdx) return out; // late or duplicate
        let f = this.pending.get(ts);
        if (!f) {
            f = { parts: new Map(), key: false, end: null };
            this.pending.set(ts, f);
            this.pendingOrder.push(ts);
            if (this.pendingOrder.length > MAX_PENDING) {
                const old = this.pendingOrder.shift()!;
                if (this.pending.delete(old)) this.stats.dropped++;
            }
        }
        if (f.parts.size >= MAX_PARTS) return out;
        f.parts.set(idx, payload);
        if (pt === VIDEO_KEY_PT) f.key = true;
        if (marker) f.end = idx;
        if (f.end !== null) this.complete(ts, nowMs);
        this.flush(nowMs, out);
        return out;
    }

    /** Frames waiting only on the reorder timer. */
    poll(nowMs: number): VideoAssemblerOutput {
        const out: VideoAssemblerOutput = { frames: [], gap: false };
        this.flush(nowMs, out);
        return out;
    }

    private complete(ts: number, nowMs: number): void {
        const f = this.pending.get(ts);
        if (!f || f.end === null) return;
        const idxs = [...f.parts.keys()].sort((a, b) => a - b);
        const first = f.parts.get(idxs[0])!;
        if (isFragment(first) && first[1] !== 0x80) return;
        for (let i = 1; i < idxs.length; i++) if (idxs[i] !== idxs[i - 1] + 1) return;
        if (idxs[idxs.length - 1] !== f.end) return;
        this.pending.delete(ts);
        this.pendingOrder = this.pendingOrder.filter((t) => t !== ts);
        const data = Buffer.concat(idxs.map((i) => {
            const p = f.parts.get(i)!;
            return isFragment(p) ? p.subarray(2) : p;
        }));
        this.ready.set(idxs[0], { key: f.key, ts, data, last: f.end, since: nowMs });
    }

    private firstReady(): number | null {
        let first: number | null = null;
        for (const k of this.ready.keys()) if (first === null || k < first) first = k;
        return first;
    }

    private flush(nowMs: number, out: VideoAssemblerOutput): void {
        for (;;) {
            const firstIdx = this.firstReady();
            if (firstIdx === null) return;
            const oldest = this.ready.get(firstIdx)!;
            if (this.lastIdx !== null) {
                if (firstIdx === this.lastIdx + 1) {
                    this.emit(firstIdx, out);
                    continue;
                }
                if (this.ready.size <= REORDER_FRAMES && nowMs - oldest.since < REORDER_MS) return;
            }
            if (!this.started && !oldest.key) {
                this.ready.delete(firstIdx);
                this.stats.dropped++;
                continue;
            }
            if (this.lastIdx !== null) {
                this.stats.gaps++;
                out.gap = true;
            }
            this.emit(firstIdx, out);
        }
    }

    private emit(firstIdx: number, out: VideoAssemblerOutput): void {
        const fr = this.ready.get(firstIdx)!;
        this.ready.delete(firstIdx);
        this.lastIdx = fr.last;
        // frames still waiting for packets that are now behind us can never go out
        for (const [t, f] of this.pending) {
            let max = -1;
            for (const k of f.parts.keys()) if (k > max) max = k;
            if (max >= 0 && max <= fr.last) {
                this.pending.delete(t);
                this.pendingOrder = this.pendingOrder.filter((x) => x !== t);
                this.stats.dropped++;
            }
        }
        this.started ||= fr.key;
        this.stats.frames++;
        if (fr.key) this.stats.keys++;
        out.frames.push({ key: fr.key, ts: fr.ts, data: fr.data });
    }
}
