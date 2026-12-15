/**
 * RTCP the receiver owes the peer, and the peer's key frame requests.
 *
 * Without feedback the phone's send-side bandwidth estimator sees a dead return path. What Zalo's client sends, plain (no
 * SRTCP):
 * - audio channel (relay type 0x05): transport-cc every ~50 ms (audio and video share one transport-wide sequence), SR + SDES
 *   about once a second;
 * - video channel (relay type 0x0f): RR + SDES, NACK, PLI.
 *
 * Sender SSRC = our media UID, media SSRC = the peer's. Ported from zcall-web `service/src/rtcp.rs` (BSD-3-Clause), itself
 * ported from zalo-for-linux `native/engines/zcall/native-engine/rtcp.js` (BSD-3-Clause). See ../NOTICE.
 */

const TWCC_EXT_ID = 5;
const NTP_EPOCH_OFFSET = 2_208_988_800;
const MAX_TWCC_PACKETS = 400;

const be16 = (b: Buffer, at: number): number | null => (at + 2 <= b.length ? b.readUInt16BE(at) : null);
const be32 = (b: Buffer, at: number): number | null => (at + 4 <= b.length ? b.readUInt32BE(at) : null);
const u16 = (n: number): number => n & 0xffff;

/** Transport-wide sequence number (one-byte header extension id 5) of an RTP packet. */
export function readTwSeq(rtp: Buffer): number | null {
    if (rtp.length < 16 || (rtp[0] & 0x10) === 0) return null;
    let o = 12 + 4 * (rtp[0] & 0x0f);
    if (be16(rtp, o) !== 0xbede) return null;
    const words = be16(rtp, o + 2);
    if (words === null) return null;
    const end = Math.min(rtp.length, o + 4 + 4 * words);
    o += 4;
    while (o < end) {
        const b = rtp[o];
        if (b === 0) {
            o += 1;
            continue;
        }
        const id = b >> 4;
        const len = (b & 0x0f) + 1;
        if (id === 15) return null;
        if (id === TWCC_EXT_ID && len === 2 && o + 3 <= end) return be16(rtp, o + 1);
        o += 1 + len;
    }
    return null;
}

// ---- transport-cc ----------------------------------------------------------------------------------------------------

/** Arrival times of the peer's packets, by unwrapped transport-wide sequence (in 250 µs units). */
export class TwccRecorder {
    private arrivals = new Map<number, number>();
    private top: number | null = null;
    private next: number | null = null;
    private fbCount = 0;

    private unwrap(seq: number): number {
        if (this.top === null) return seq;
        let u = seq + (this.top - (this.top & 0xffff));
        if (u - this.top > 0x8000) u -= 0x10000;
        else if (this.top - u > 0x8000) u += 0x10000;
        return u;
    }

    add(seq: number, nowMs: number): void {
        const u = this.unwrap(seq);
        if (this.next === null) this.next = u;
        if (u < this.next || this.arrivals.has(u)) return;
        this.arrivals.set(u, Math.round(nowMs * 4));
        if (this.top === null || u > this.top) this.top = u;
    }

    /** Feedback packets for what arrived since the last call. */
    build(senderSsrc: number, mediaSsrc: number): Buffer[] {
        const out: Buffer[] = [];
        while (this.next !== null && this.top !== null && this.top >= this.next) {
            const base = this.next;
            const end = Math.min(this.top, base + MAX_TWCC_PACKETS - 1);
            let any = false;
            for (let s = base; s <= end && !any; s++) any = this.arrivals.has(s);
            if (!any) {
                this.next = end + 1;
                continue;
            }
            out.push(encodeTwcc(senderSsrc, mediaSsrc, base, end, this.arrivals, this.fbCount));
            this.fbCount = (this.fbCount + 1) & 0xff;
            for (let s = base; s <= end; s++) this.arrivals.delete(s);
            this.next = end + 1;
        }
        return out;
    }
}

const floorDiv = (a: number, b: number): number => Math.floor(a / b);

/** One transport-cc feedback (RTPFB fmt 15) for sequences base..end; `arrivals` in 250 µs units. */
export function encodeTwcc(
    senderSsrc: number, mediaSsrc: number, base: number, end: number, arrivals: Map<number, number>, fbCount: number,
): Buffer {
    const count = end - base + 1;
    let firstQ: number | null = null;
    for (let s = base; s <= end && firstQ === null; s++) {
        const q = arrivals.get(s);
        if (q !== undefined) firstQ = q;
    }
    if (firstQ === null) throw new Error('encodeTwcc: no arrival in range');
    const refUnits = floorDiv(firstQ, 256);
    let prevQ = refUnits * 256;
    const symbols: number[] = [];
    const deltas: number[] = [];
    for (let s = base; s <= end; s++) {
        const q = arrivals.get(s);
        if (q === undefined) {
            symbols.push(0);
            continue;
        }
        const d = q - prevQ;
        prevQ = q;
        if (d >= 0 && d <= 255) {
            symbols.push(1);
            deltas.push(d);
        } else {
            symbols.push(2);
            deltas.push(Math.max(-32768, Math.min(32767, d)));
        }
    }
    const chunks: number[] = [];
    let i = 0;
    while (i < symbols.length) {
        let run = 1;
        while (i + run < symbols.length && symbols[i + run] === symbols[i] && run < 0x1fff) run++;
        if (run >= 8) {
            chunks.push((symbols[i] << 13) | run);
            i += run;
            continue;
        }
        let v = 0xc000;
        for (let k = 0; k < 7; k++) v |= (symbols[i + k] ?? 0) << (12 - 2 * k);
        chunks.push(v);
        i += 7;
    }
    const deltaBytes = symbols.reduce((a, s) => a + s, 0);
    const len = 20 + 2 * chunks.length + deltaBytes;
    const padded = (len + 3) & ~3;
    const b = Buffer.alloc(padded);
    b[0] = 0x8f;
    b[1] = 205;
    b.writeUInt16BE(padded / 4 - 1, 2);
    b.writeUInt32BE(senderSsrc >>> 0, 4);
    b.writeUInt32BE(mediaSsrc >>> 0, 8);
    b.writeUInt16BE(u16(base), 12);
    b.writeUInt16BE(count & 0xffff, 14);
    const ref24 = ((refUnits % 0x1000000) + 0x1000000) % 0x1000000;
    b.writeUIntBE(ref24, 16, 3);
    b[19] = fbCount & 0xff;
    let o = 20;
    for (const c of chunks) {
        b.writeUInt16BE(c & 0xffff, o);
        o += 2;
    }
    let di = 0;
    for (const s of symbols) {
        if (s === 1) {
            b[o] = deltas[di++] & 0xff;
            o += 1;
        } else if (s === 2) {
            b.writeInt16BE(deltas[di++], o);
            o += 2;
        }
    }
    return b;
}

// ---- reports -------------------------------------------------------------------------------------------------------

function ntp(nowMs: number): [number, number] {
    const sec = Math.floor(nowMs / 1000);
    const frac = Math.floor(((nowMs % 1000) / 1000) * 4_294_967_296);
    return [(sec + NTP_EPOCH_OFFSET) % 0x1_0000_0000, frac >>> 0];
}

export interface ReportBlock {
    ssrc: number;
    fractionLost: number;
    cumLost: number;
    extHighSeq: number;
    jitter: number;
    lsr: number;
    dlsr: number;
}

function putBlock(b: Buffer, o: number, blk: ReportBlock): void {
    b.writeUInt32BE(blk.ssrc >>> 0, o);
    b[o + 4] = blk.fractionLost & 0xff;
    b.writeUIntBE((blk.cumLost >>> 0) & 0xffffff, o + 5, 3);
    b.writeUInt32BE(blk.extHighSeq >>> 0, o + 8);
    b.writeUInt32BE(blk.jitter >>> 0, o + 12);
    b.writeUInt32BE(blk.lsr >>> 0, o + 16);
    b.writeUInt32BE(blk.dlsr >>> 0, o + 20);
}

function header(b: Buffer, count: number, pt: number): void {
    b[0] = 0x80 | count;
    b[1] = pt;
    b.writeUInt16BE(b.length / 4 - 1, 2);
}

/** Sender report (PT 200) with reception blocks. */
export function buildSr(ssrc: number, nowMs: number, rtpTs: number, packets: number, octets: number, blocks: ReportBlock[]): Buffer {
    const b = Buffer.alloc(28 + 24 * blocks.length);
    header(b, blocks.length, 200);
    b.writeUInt32BE(ssrc >>> 0, 4);
    const [msw, lsw] = ntp(nowMs);
    b.writeUInt32BE(msw, 8);
    b.writeUInt32BE(lsw, 12);
    b.writeUInt32BE(rtpTs >>> 0, 16);
    b.writeUInt32BE(packets >>> 0, 20);
    b.writeUInt32BE(octets >>> 0, 24);
    blocks.forEach((blk, i) => putBlock(b, 28 + 24 * i, blk));
    return b;
}

/** Receiver report (PT 201). */
export function buildRr(ssrc: number, blocks: ReportBlock[]): Buffer {
    const b = Buffer.alloc(8 + 24 * blocks.length);
    header(b, blocks.length, 201);
    b.writeUInt32BE(ssrc >>> 0, 4);
    blocks.forEach((blk, i) => putBlock(b, 8 + 24 * i, blk));
    return b;
}

/** SDES with an empty CNAME (the 12 bytes Zalo's client appends). */
export function buildSdes(ssrc: number): Buffer {
    const b = Buffer.from([0x81, 202, 0, 2, 0, 0, 0, 0, 1, 0, 0, 0]);
    b.writeUInt32BE(ssrc >>> 0, 4);
    return b;
}

/** Picture loss indication (PSFB fmt 1). */
export function buildPli(senderSsrc: number, mediaSsrc: number): Buffer {
    const b = Buffer.from([0x81, 206, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
    b.writeUInt32BE(senderSsrc >>> 0, 4);
    b.writeUInt32BE(mediaSsrc >>> 0, 8);
    return b;
}

/** Generic NACK (RTPFB fmt 1); `seqs` oldest first. */
export function buildNack(senderSsrc: number, mediaSsrc: number, seqs: number[]): Buffer {
    const items: Array<[number, number]> = [];
    let i = 0;
    while (i < seqs.length) {
        const pid = seqs[i];
        let blp = 0;
        let j = i + 1;
        while (j < seqs.length) {
            const d = u16(seqs[j] - pid);
            if (d < 1 || d > 16) break;
            blp |= 1 << (d - 1);
            j++;
        }
        items.push([pid, blp]);
        i = j;
    }
    const b = Buffer.alloc(12 + 4 * items.length);
    b[0] = 0x81;
    b[1] = 205;
    b.writeUInt16BE(b.length / 4 - 1, 2);
    b.writeUInt32BE(senderSsrc >>> 0, 4);
    b.writeUInt32BE(mediaSsrc >>> 0, 8);
    items.forEach(([pid, blp], k) => {
        b.writeUInt16BE(u16(pid), 12 + 4 * k);
        b.writeUInt16BE(blp & 0xffff, 14 + 4 * k);
    });
    return b;
}

/** Does this compound RTCP ask `ourSsrc` for a key frame (PLI or FIR)? */
export function asksKeyFrame(buf: Buffer, ourSsrc: number): boolean {
    let o = 0;
    while (o + 12 <= buf.length) {
        if (buf[o] >> 6 !== 2) return false;
        const words = be16(buf, o + 2);
        if (words === null) return false;
        const len = (words + 1) * 4;
        const fmt = buf[o] & 0x1f;
        if (buf[o + 1] === 206) {
            const target = fmt === 1 ? be32(buf, o + 8) : fmt === 4 && o + 16 <= buf.length ? be32(buf, o + 12) : null;
            if (target === ourSsrc >>> 0) return true;
        }
        o += len;
    }
    return false;
}

// ---- NACK -----------------------------------------------------------------------------------------------------------

const NACK_MAX_HOLE = 64;
const NACK_RETRY_MS = 40;
const NACK_MAX_TRIES = 5;
const NACK_DROP_MS = 400;
const NACK_KEEP = 128;

/** Lost video packets of one sender: asked at once, then every 40 ms, 5 times, forgotten after 400 ms. A jump over 64 is a seek. */
export class NackTracker {
    private highest: number | null = null;
    private miss: Array<{ seq: number; at: number; tries: number }> = [];

    /** One received sequence number. Returns the sequence numbers to NACK now. */
    note(seq: number, nowMs: number): number[] {
        if (this.highest === null) {
            this.highest = seq;
            return [];
        }
        const high = this.highest;
        const ahead = u16(seq - high);
        if (ahead === 0) return this.due(nowMs);
        if (ahead >= 0x8000) {
            this.miss = this.miss.filter((m) => m.seq !== seq);
            return this.due(nowMs);
        }
        if (ahead > NACK_MAX_HOLE) {
            this.highest = seq;
            this.miss = [];
            return [];
        }
        for (let d = 1; d < ahead; d++) {
            const missing = u16(high + d);
            if (!this.miss.some((m) => m.seq === missing)) this.miss.push({ seq: missing, at: nowMs, tries: 0 });
        }
        this.highest = seq;
        this.miss = this.miss.filter((m) => m.seq !== seq);
        while (this.miss.length > NACK_KEEP) this.miss.shift();
        return this.due(nowMs);
    }

    private due(nowMs: number): number[] {
        this.miss = this.miss.filter((m) => nowMs - m.at <= NACK_DROP_MS);
        const seqs: number[] = [];
        for (const m of this.miss) {
            if (m.tries >= NACK_MAX_TRIES || nowMs < m.at + m.tries * NACK_RETRY_MS) continue;
            m.tries++;
            seqs.push(m.seq);
        }
        const high = this.highest ?? 0;
        return seqs.sort((a, b) => u16(high - b) - u16(high - a));
    }
}

// ---- reception statistics (RFC 3550 A.1 / A.3) -----------------------------------------------------------------------

export class RxStats {
    ssrc = 0;
    started = false;
    received = 0;
    private baseSeq = 0;
    private maxSeq = 0;
    private cycles = 0;
    private expectedPrior = 0;
    private receivedPrior = 0;
    private jitter = 0;
    private transit: number | null = null;
    private seen = new Set<number>();
    private seenOrder: number[] = [];
    private lsr = 0;
    private lsrAt: number | null = null;

    constructor(private readonly clockHz: number) {}

    onPacket(rtp: Buffer, nowMs: number): void {
        const seq = be16(rtp, 2);
        const ts = be32(rtp, 4);
        const ssrc = be32(rtp, 8);
        if (seq === null || ts === null || ssrc === null) return;
        if (this.started) {
            const d = u16(seq - this.maxSeq);
            if (d !== 0 && d < 0x8000) {
                if (seq < this.maxSeq) this.cycles = (this.cycles + 0x10000) >>> 0;
                this.maxSeq = seq;
            }
        } else {
            this.started = true;
            this.ssrc = ssrc;
            this.baseSeq = seq;
            this.maxSeq = seq;
        }
        const ext = (this.cycles + seq) >>> 0;
        if (this.seen.has(ext)) return;
        this.seen.add(ext);
        this.seenOrder.push(ext);
        if (this.seenOrder.length > 512) this.seen.delete(this.seenOrder.shift()!);
        this.received++;
        const transit = (nowMs * this.clockHz) / 1000 - ts;
        if (this.transit !== null) this.jitter += (Math.abs(transit - this.transit) - this.jitter) / 16;
        this.transit = transit;
    }

    onSr(sr: Buffer, nowMs: number): void {
        const msw = be32(sr, 8);
        const lsw = be32(sr, 12);
        if (msw === null || lsw === null) return;
        this.lsr = (((msw & 0xffff) << 16) | (lsw >>> 16)) >>> 0;
        this.lsrAt = nowMs;
    }

    block(nowMs: number): ReportBlock | null {
        if (!this.started) return null;
        const extHigh = (this.cycles + this.maxSeq) >>> 0;
        const expected = (extHigh - this.baseSeq + 1) >>> 0;
        const lost = expected - this.received;
        const expInt = expected - this.expectedPrior;
        const recInt = this.received - this.receivedPrior;
        this.expectedPrior = expected;
        this.receivedPrior = this.received;
        const lostInt = expInt - recInt;
        const fraction = expInt <= 0 || lostInt <= 0 ? 0 : Math.min(255, Math.floor((lostInt * 256) / expInt));
        return {
            ssrc: this.ssrc,
            fractionLost: fraction,
            cumLost: Math.max(-0x800000, Math.min(0x7fffff, lost)),
            extHighSeq: extHigh,
            jitter: Math.round(this.jitter),
            lsr: this.lsr,
            dlsr: this.lsrAt === null ? 0 : Math.max(0, Math.round(((nowMs - this.lsrAt) * 65536) / 1000)),
        };
    }
}

/** Everything for one call: feed it the peer's RTP and RTCP, ask what to send. */
export class Feedback {
    peerSsrc = 0;
    readonly twcc = new TwccRecorder();
    readonly audio = new RxStats(16_000);
    readonly video = new RxStats(90_000);
    readonly nack = new NackTracker();
    readonly counters = { twcc: 0, reports: 0, pli: 0 };

    constructor(readonly localSsrc: number) {}

    /** Any RTP of the peer (the header is not encrypted by SRTP). */
    onRtp(video: boolean, rtp: Buffer, nowMs: number): void {
        if (rtp.length < 12) return;
        if (this.peerSsrc === 0) this.peerSsrc = rtp.readUInt32BE(8);
        const tw = readTwSeq(rtp);
        if (tw !== null) this.twcc.add(tw, nowMs);
        (video ? this.video : this.audio).onPacket(rtp, nowMs);
    }

    /** Compound RTCP of the peer: remember its SR time for our DLSR. */
    onRtcp(video: boolean, buf: Buffer, nowMs: number): void {
        const st = video ? this.video : this.audio;
        let o = 0;
        while (o + 4 <= buf.length) {
            if (buf[o] >> 6 !== 2) return;
            const words = be16(buf, o + 2);
            if (words === null) return;
            const len = (words + 1) * 4;
            if (buf[o + 1] === 200 && o + len <= buf.length) st.onSr(buf.subarray(o, o + len), nowMs);
            o += len;
        }
    }

    twccPackets(): Buffer[] {
        if (this.peerSsrc === 0) return [];
        const packets = this.twcc.build(this.localSsrc, this.peerSsrc);
        this.counters.twcc += packets.length;
        return packets;
    }

    audioReport(nowMs: number, rtpTs: number, packets: number, octets: number): Buffer {
        const blk = this.audio.block(nowMs);
        this.counters.reports++;
        return Buffer.concat([buildSr(this.localSsrc, nowMs, rtpTs, packets, octets, blk ? [blk] : []), buildSdes(this.localSsrc)]);
    }

    videoReport(nowMs: number): Buffer | null {
        const blk = this.video.block(nowMs);
        if (!blk) return null;
        this.counters.reports++;
        return Buffer.concat([buildRr(this.localSsrc, [blk]), buildSdes(this.localSsrc)]);
    }

    pli(): Buffer | null {
        if (!this.video.started) return null;
        this.counters.pli++;
        return buildPli(this.localSsrc, this.video.ssrc);
    }
}
