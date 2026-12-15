/**
 * Keeps GramJS's GPL-3.0 dependency @cryptography/aes out of the Deplao process. GramJS 2.26.22 loads it from two modules:
 * - telegram/crypto/IGE.js: AES-256-IGE of every MTProto packet;
 * - telegram/crypto/crypto.js: GramJS's browser crypto, which telegram/crypto/CTR.js also uses in Node (AES-CTR of the
 *   obfuscated and MTProxy transports). telegram/tl/AllTLObjects and require('telegram') load it with the rest of GramJS.
 * Both modules are put into the Node module cache BEFORE GramJS loads them, with the same exports built on Deplao's
 * aesIge.ts and node:crypto (same technique as telegramApiLayer.ts), so the GPL library never runs. node_modules is not
 * edited and it works in the packaged app. GramJS reads `IGE_1.IGE` and `crypto.createCipheriv` at each call, so
 * mtprotoCryptoPatch.ts can still swap the IGE class later.
 *
 * Must run before anything requires a telegram module, including installTelegramApiLayer: electron/bootstrap.ts calls it
 * first.
 */
import * as nodeCrypto from 'crypto';
import Module = require('module');
import { aesIgeDecrypt, aesIgeEncrypt } from './aesIge';

/** Same interface as GramJS's IGE class (telegram/crypto/IGE.js, GramJS 2.26.22). */
export class GramjsIge {
    private readonly key: Uint8Array;
    private readonly iv: Uint8Array;

    constructor(key: Uint8Array, iv: Uint8Array) {
        this.key = key;
        this.iv = iv;
    }

    decryptIge(cipherText: Uint8Array): Buffer {
        return aesIgeDecrypt(this.key, this.iv, cipherText);
    }

    /** Like GramJS: random bytes up to a multiple of 16 (MTProto bodies arrive already padded). */
    encryptIge(plainText: Uint8Array): Buffer {
        const rest = plainText.length % 16;
        const padded = rest ? Buffer.concat([plainText, nodeCrypto.randomBytes(16 - rest)]) : plainText;
        return aesIgeEncrypt(this.key, this.iv, padded);
    }
}

/** GramJS's Counter (telegram/crypto/crypto.js): a 16-byte big-endian counter. */
export class GramjsCounter {
    _counter: Buffer;

    constructor(initialValue: Uint8Array) {
        this._counter = Buffer.from(initialValue);
    }

    increment(): void {
        for (let i = 15; i >= 0; i--) {
            if (this._counter[i] === 255) {
                this._counter[i] = 0;
            } else {
                this._counter[i]++;
                break;
            }
        }
    }
}

const CTR_BY_KEY_LENGTH: Record<number, string> = { 16: 'aes-128-ctr', 24: 'aes-192-ctr', 32: 'aes-256-ctr' };

/**
 * GramJS's CTR (telegram/crypto/crypto.js) on node:crypto: AES in counter mode with a 128-bit big-endian counter, and the key
 * stream goes on across calls. Same bytes as GramJS, which runs @cryptography/aes on each counter block.
 */
export class GramjsCtr {
    private readonly cipher: nodeCrypto.Cipher;

    constructor(key: Uint8Array, counter: Uint8Array | GramjsCounter) {
        const algorithm = CTR_BY_KEY_LENGTH[key.length];
        if (!algorithm) throw new RangeError(`AES-CTR key must be 16, 24 or 32 bytes, got ${key.length}`);
        const iv = counter instanceof GramjsCounter ? counter._counter : Buffer.from(counter);
        this.cipher = nodeCrypto.createCipheriv(algorithm, key, iv);
    }

    update(plainText: Uint8Array): Buffer {
        return this.encrypt(plainText);
    }

    encrypt(plainText: Uint8Array): Buffer {
        return this.cipher.update(plainText);
    }
}

/** GramJS's Hash (telegram/crypto/crypto.js): update keeps only the last chunk, digest is async. */
export class GramjsHash {
    algorithm: string;
    data?: Uint8Array;

    constructor(algorithm: string) {
        this.algorithm = algorithm;
    }

    update(data: Uint8Array): void {
        this.data = new Uint8Array(data);
    }

    async digest(): Promise<Buffer> {
        if (this.data && (this.algorithm === 'sha1' || this.algorithm === 'sha256')) {
            return nodeCrypto.createHash(this.algorithm).update(this.data).digest();
        }
        return Buffer.alloc(0);
    }
}

function ctrOnly(algorithm: string, key: Uint8Array, iv: Uint8Array): GramjsCtr {
    if (algorithm.includes('ECB')) throw new Error('Not supported');
    return new GramjsCtr(key, iv);
}

/** Exports of telegram/crypto/crypto.js: same names and behaviour, without @cryptography/aes. */
export function gramjsCryptoExports(): Record<string, unknown> {
    return {
        __esModule: true,
        Counter: GramjsCounter,
        CTR: GramjsCtr,
        Hash: GramjsHash,
        createCipheriv: ctrOnly,
        createDecipheriv: ctrOnly,
        randomBytes: (count: number): Uint8Array => nodeCrypto.randomFillSync(new Uint8Array(count)),
        // GramJS's version is async and always derives 64 bytes with SHA-512, whatever else is passed
        pbkdf2Sync: async (password: Uint8Array, salt: Uint8Array, iterations: number): Promise<Buffer> =>
            nodeCrypto.pbkdf2Sync(password, salt, iterations, 64, 'sha512'),
        createHash: (algorithm: string): GramjsHash => new GramjsHash(algorithm),
    };
}

/** The GramJS modules replaced, in the order they are installed. */
export const GRAMJS_CRYPTO_MODULES: ReadonlyArray<{ request: string; exports: () => Record<string, unknown> }> = [
    { request: 'telegram/crypto/IGE.js', exports: () => ({ __esModule: true, IGE: GramjsIge }) },
    { request: 'telegram/crypto/crypto.js', exports: gramjsCryptoExports },
];

export interface GramjsCryptoState {
    /** GramJS uses Deplao's modules (every module was switched). */
    installed: boolean;
    /** GramJS had already loaded one of its own modules (and with it @cryptography/aes) before the switch. */
    late?: boolean;
    reason?: string;
}

export interface GramjsCryptoDeps {
    resolve: (request: string) => string;
    cache: Record<string, any>;
    createModule: (filename: string) => any;
}

const defaultDeps = (): GramjsCryptoDeps => ({
    resolve: (request) => require.resolve(request),
    cache: require.cache as Record<string, any>,
    createModule: (filename) => new Module(filename),
});

let state: GramjsCryptoState | null = null;

/** Switch GramJS to Deplao's crypto modules. Several calls are harmless (only the first has an effect). Never throws. */
export function installGramjsCrypto(deps: GramjsCryptoDeps = defaultDeps()): GramjsCryptoState {
    if (state) return state;
    let installed = true;
    let late = false;
    const reasons: string[] = [];
    for (const replacement of GRAMJS_CRYPTO_MODULES) {
        try {
            const filename = deps.resolve(replacement.request);
            const loaded = deps.cache[filename];
            if (loaded) {
                // GramJS came first: give its module object our exports (GramJS reads them at each call). __esModule is
                // read-only on a compiled module, so it is left alone.
                const { __esModule: _esModule, ...exports } = replacement.exports();
                if (loaded.exports && typeof loaded.exports === 'object') Object.assign(loaded.exports, exports);
                late = true;
                reasons.push(`${replacement.request} was loaded first`);
                continue;
            }
            const injected = deps.createModule(filename);
            injected.filename = filename;
            injected.loaded = true;
            injected.exports = replacement.exports();
            deps.cache[filename] = injected;
        } catch (err: any) {
            installed = false;
            reasons.push(`${replacement.request}: ${err?.message || String(err)}`);
        }
    }
    state = { installed };
    if (late) state.late = true;
    if (reasons.length) state.reason = reasons.join('; ');
    return state;
}

/** State of the install (null = not called yet). */
export function gramjsCryptoState(): GramjsCryptoState | null {
    return state;
}

/** Tests only: forget the install state. */
export function resetGramjsCryptoForTests(): void {
    state = null;
}
