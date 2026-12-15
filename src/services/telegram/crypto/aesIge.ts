/**
 * AES-256-IGE, the cipher of MTProto packets, written for Deplao in plain TypeScript: a table-driven AES-256 (FIPS-197) and
 * the IGE chaining MTProto uses. The 32-byte IV holds the "previous ciphertext" block (first half) and the "previous
 * plaintext" block (second half):
 *
 *   encrypt: y[i] = E(x[i] ^ y[i-1]) ^ x[i-1]        decrypt: x[i] = D(y[i] ^ x[i-1]) ^ y[i-1]
 *
 * Why not a library: GramJS uses @cryptography/aes, which is GPL-3.0, and GPL code must not run inside Deplao (LICENSE,
 * THIRD_PARTY_NOTICES.md). Why not node:crypto: IGE chains every block, so AES-256-ECB from node:crypto costs one native call
 * per 16 bytes, about 5 times slower than this file (100 ms against 20 ms per MB on a laptop).
 *
 * Users: gramjsCrypto.ts (GramJS's IGE class) and igeOps.ts (the worker thread). This folder is unpacked from app.asar (the worker
 * cannot read asar), so this file must not import anything outside node built-ins.
 */

const ROUNDS = 14;
const KEY_WORDS = 4 * (ROUNDS + 1);

const SBOX = new Uint8Array(256);
const INV_SBOX = new Uint8Array(256);
const TE0 = new Uint32Array(256);
const TE1 = new Uint32Array(256);
const TE2 = new Uint32Array(256);
const TE3 = new Uint32Array(256);
const TD0 = new Uint32Array(256);
const TD1 = new Uint32Array(256);
const TD2 = new Uint32Array(256);
const TD3 = new Uint32Array(256);

/** Multiply by x (that is 2) in GF(2^8) with the AES polynomial. */
function xtime(b: number): number {
    return ((b << 1) ^ (b & 0x80 ? 0x1b : 0)) & 0xff;
}

function rotl8(b: number, shift: number): number {
    return ((b << shift) | (b >>> (8 - shift))) & 0xff;
}

function rotr32(w: number, shift: number): number {
    return ((w >>> shift) | (w << (32 - shift))) >>> 0;
}

(function buildTables() {
    // S-box: multiplicative inverse in GF(2^8), then the affine map. p walks the powers of 3, q stays its inverse.
    let p = 1;
    let q = 1;
    do {
        p = (p ^ (p << 1) ^ (p & 0x80 ? 0x1b : 0)) & 0xff;
        q = (q ^ (q << 1)) & 0xff;
        q = (q ^ (q << 2)) & 0xff;
        q = (q ^ (q << 4)) & 0xff;
        if (q & 0x80) q ^= 0x09;
        SBOX[p] = (q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4) ^ 0x63) & 0xff;
    } while (p !== 1);
    SBOX[0] = 0x63;
    for (let i = 0; i < 256; i++) INV_SBOX[SBOX[i]] = i;

    for (let i = 0; i < 256; i++) {
        // Encryption: SubBytes + MixColumns column (2, 1, 1, 3); the other tables are byte rotations of it
        const s = SBOX[i];
        const s2 = xtime(s);
        const te = ((s2 << 24) | (s << 16) | (s << 8) | (s2 ^ s)) >>> 0;
        TE0[i] = te;
        TE1[i] = rotr32(te, 8);
        TE2[i] = rotr32(te, 16);
        TE3[i] = rotr32(te, 24);

        // Decryption: InvSubBytes + InvMixColumns column (14, 9, 13, 11)
        const v = INV_SBOX[i];
        const v2 = xtime(v);
        const v4 = xtime(v2);
        const v8 = xtime(v4);
        const td = (((v8 ^ v4 ^ v2) << 24) | ((v8 ^ v) << 16) | ((v8 ^ v4 ^ v) << 8) | (v8 ^ v2 ^ v)) >>> 0;
        TD0[i] = td;
        TD1[i] = rotr32(td, 8);
        TD2[i] = rotr32(td, 16);
        TD3[i] = rotr32(td, 24);
    }
})();

function readWord(b: Uint8Array, o: number): number {
    return (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
}

function writeWord(b: Uint8Array, o: number, w: number): void {
    b[o] = w >>> 24;
    b[o + 1] = (w >>> 16) & 0xff;
    b[o + 2] = (w >>> 8) & 0xff;
    b[o + 3] = w & 0xff;
}

function subWord(w: number): number {
    return ((SBOX[w >>> 24] << 24) | (SBOX[(w >>> 16) & 0xff] << 16) | (SBOX[(w >>> 8) & 0xff] << 8) | SBOX[w & 0xff]) >>> 0;
}

/** Round keys for encryption (FIPS-197 key expansion, Nk = 8). */
function encryptionKeys(key: Uint8Array): Uint32Array {
    if (!key || key.length !== 32) throw new RangeError(`AES-256 needs a 32-byte key (got ${key?.length ?? 0})`);
    const rk = new Uint32Array(KEY_WORDS);
    for (let i = 0; i < 8; i++) rk[i] = readWord(key, i * 4);
    let rcon = 1;
    for (let i = 8; i < KEY_WORDS; i++) {
        let t = rk[i - 1];
        if (i % 8 === 0) {
            t = subWord(rotr32(t, 24)) ^ (rcon << 24);
            rcon = xtime(rcon);
        } else if (i % 8 === 4) {
            t = subWord(t);
        }
        rk[i] = rk[i - 8] ^ t;
    }
    return rk;
}

/** Round keys for the equivalent inverse cipher: rounds reversed, InvMixColumns applied to the middle ones. */
function decryptionKeys(key: Uint8Array): Uint32Array {
    const ek = encryptionKeys(key);
    const dk = new Uint32Array(KEY_WORDS);
    for (let r = 0; r <= ROUNDS; r++) {
        for (let j = 0; j < 4; j++) {
            const w = ek[(ROUNDS - r) * 4 + j];
            dk[r * 4 + j] = r === 0 || r === ROUNDS
                ? w
                : TD0[SBOX[w >>> 24]] ^ TD1[SBOX[(w >>> 16) & 0xff]] ^ TD2[SBOX[(w >>> 8) & 0xff]] ^ TD3[SBOX[w & 0xff]];
        }
    }
    return dk;
}

/** Output of the last block operation (no allocation per block). */
const BLOCK = new Uint32Array(4);

function encryptBlock(rk: Uint32Array, s0: number, s1: number, s2: number, s3: number): void {
    s0 ^= rk[0];
    s1 ^= rk[1];
    s2 ^= rk[2];
    s3 ^= rk[3];
    let k = 4;
    for (let round = 1; round < ROUNDS; round++) {
        const t0 = TE0[s0 >>> 24] ^ TE1[(s1 >>> 16) & 0xff] ^ TE2[(s2 >>> 8) & 0xff] ^ TE3[s3 & 0xff] ^ rk[k];
        const t1 = TE0[s1 >>> 24] ^ TE1[(s2 >>> 16) & 0xff] ^ TE2[(s3 >>> 8) & 0xff] ^ TE3[s0 & 0xff] ^ rk[k + 1];
        const t2 = TE0[s2 >>> 24] ^ TE1[(s3 >>> 16) & 0xff] ^ TE2[(s0 >>> 8) & 0xff] ^ TE3[s1 & 0xff] ^ rk[k + 2];
        const t3 = TE0[s3 >>> 24] ^ TE1[(s0 >>> 16) & 0xff] ^ TE2[(s1 >>> 8) & 0xff] ^ TE3[s2 & 0xff] ^ rk[k + 3];
        s0 = t0;
        s1 = t1;
        s2 = t2;
        s3 = t3;
        k += 4;
    }
    BLOCK[0] = ((SBOX[s0 >>> 24] << 24) | (SBOX[(s1 >>> 16) & 0xff] << 16) | (SBOX[(s2 >>> 8) & 0xff] << 8) | SBOX[s3 & 0xff]) ^ rk[k];
    BLOCK[1] = ((SBOX[s1 >>> 24] << 24) | (SBOX[(s2 >>> 16) & 0xff] << 16) | (SBOX[(s3 >>> 8) & 0xff] << 8) | SBOX[s0 & 0xff]) ^ rk[k + 1];
    BLOCK[2] = ((SBOX[s2 >>> 24] << 24) | (SBOX[(s3 >>> 16) & 0xff] << 16) | (SBOX[(s0 >>> 8) & 0xff] << 8) | SBOX[s1 & 0xff]) ^ rk[k + 2];
    BLOCK[3] = ((SBOX[s3 >>> 24] << 24) | (SBOX[(s0 >>> 16) & 0xff] << 16) | (SBOX[(s1 >>> 8) & 0xff] << 8) | SBOX[s2 & 0xff]) ^ rk[k + 3];
}

function decryptBlock(rk: Uint32Array, s0: number, s1: number, s2: number, s3: number): void {
    s0 ^= rk[0];
    s1 ^= rk[1];
    s2 ^= rk[2];
    s3 ^= rk[3];
    let k = 4;
    for (let round = 1; round < ROUNDS; round++) {
        const t0 = TD0[s0 >>> 24] ^ TD1[(s3 >>> 16) & 0xff] ^ TD2[(s2 >>> 8) & 0xff] ^ TD3[s1 & 0xff] ^ rk[k];
        const t1 = TD0[s1 >>> 24] ^ TD1[(s0 >>> 16) & 0xff] ^ TD2[(s3 >>> 8) & 0xff] ^ TD3[s2 & 0xff] ^ rk[k + 1];
        const t2 = TD0[s2 >>> 24] ^ TD1[(s1 >>> 16) & 0xff] ^ TD2[(s0 >>> 8) & 0xff] ^ TD3[s3 & 0xff] ^ rk[k + 2];
        const t3 = TD0[s3 >>> 24] ^ TD1[(s2 >>> 16) & 0xff] ^ TD2[(s1 >>> 8) & 0xff] ^ TD3[s0 & 0xff] ^ rk[k + 3];
        s0 = t0;
        s1 = t1;
        s2 = t2;
        s3 = t3;
        k += 4;
    }
    BLOCK[0] = ((INV_SBOX[s0 >>> 24] << 24) | (INV_SBOX[(s3 >>> 16) & 0xff] << 16) | (INV_SBOX[(s2 >>> 8) & 0xff] << 8) | INV_SBOX[s1 & 0xff]) ^ rk[k];
    BLOCK[1] = ((INV_SBOX[s1 >>> 24] << 24) | (INV_SBOX[(s0 >>> 16) & 0xff] << 16) | (INV_SBOX[(s3 >>> 8) & 0xff] << 8) | INV_SBOX[s2 & 0xff]) ^ rk[k + 1];
    BLOCK[2] = ((INV_SBOX[s2 >>> 24] << 24) | (INV_SBOX[(s1 >>> 16) & 0xff] << 16) | (INV_SBOX[(s0 >>> 8) & 0xff] << 8) | INV_SBOX[s3 & 0xff]) ^ rk[k + 2];
    BLOCK[3] = ((INV_SBOX[s3 >>> 24] << 24) | (INV_SBOX[(s2 >>> 16) & 0xff] << 16) | (INV_SBOX[(s1 >>> 8) & 0xff] << 8) | INV_SBOX[s0 & 0xff]) ^ rk[k + 3];
}

function checkIv(iv: Uint8Array): void {
    if (!iv || iv.length !== 32) throw new RangeError(`AES-IGE needs a 32-byte IV (got ${iv?.length ?? 0})`);
}

/**
 * Encrypt with AES-256-IGE. The data must be a multiple of 16 bytes (MTProto pads before encrypting). The result has its own
 * ArrayBuffer, so a worker can transfer it.
 */
export function aesIgeEncrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Buffer {
    checkIv(iv);
    if (data.length % 16) throw new RangeError(`AES-IGE encrypts whole 16-byte blocks (got ${data.length} bytes)`);
    const rk = encryptionKeys(key);
    const out = Buffer.allocUnsafeSlow(data.length);
    let y0 = readWord(iv, 0), y1 = readWord(iv, 4), y2 = readWord(iv, 8), y3 = readWord(iv, 12);
    let x0 = readWord(iv, 16), x1 = readWord(iv, 20), x2 = readWord(iv, 24), x3 = readWord(iv, 28);
    for (let o = 0; o < data.length; o += 16) {
        const p0 = readWord(data, o), p1 = readWord(data, o + 4), p2 = readWord(data, o + 8), p3 = readWord(data, o + 12);
        encryptBlock(rk, p0 ^ y0, p1 ^ y1, p2 ^ y2, p3 ^ y3);
        y0 = BLOCK[0] ^ x0;
        y1 = BLOCK[1] ^ x1;
        y2 = BLOCK[2] ^ x2;
        y3 = BLOCK[3] ^ x3;
        writeWord(out, o, y0);
        writeWord(out, o + 4, y1);
        writeWord(out, o + 8, y2);
        writeWord(out, o + 12, y3);
        x0 = p0;
        x1 = p1;
        x2 = p2;
        x3 = p3;
    }
    return out;
}

/**
 * Decrypt with AES-256-IGE. MTProto data is always whole 16-byte blocks; a malformed tail comes back as zero bytes (output
 * length = input length), so GramJS's msg_key check rejects the packet as it did with the old library. Own ArrayBuffer, as above.
 */
export function aesIgeDecrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Buffer {
    checkIv(iv);
    const rk = decryptionKeys(key);
    const out = Buffer.allocUnsafeSlow(data.length);
    const whole = data.length - (data.length % 16);
    let y0 = readWord(iv, 0), y1 = readWord(iv, 4), y2 = readWord(iv, 8), y3 = readWord(iv, 12);
    let x0 = readWord(iv, 16), x1 = readWord(iv, 20), x2 = readWord(iv, 24), x3 = readWord(iv, 28);
    for (let o = 0; o < whole; o += 16) {
        const c0 = readWord(data, o), c1 = readWord(data, o + 4), c2 = readWord(data, o + 8), c3 = readWord(data, o + 12);
        decryptBlock(rk, c0 ^ x0, c1 ^ x1, c2 ^ x2, c3 ^ x3);
        x0 = BLOCK[0] ^ y0;
        x1 = BLOCK[1] ^ y1;
        x2 = BLOCK[2] ^ y2;
        x3 = BLOCK[3] ^ y3;
        writeWord(out, o, x0);
        writeWord(out, o + 4, x1);
        writeWord(out, o + 8, x2);
        writeWord(out, o + 12, x3);
        y0 = c0;
        y1 = c1;
        y2 = c2;
        y3 = c3;
    }
    out.fill(0, whole);
    return out;
}
