/**
 * Moves the AES-256-IGE step of big MTProto packets off the Electron main thread. GramJS encrypts and decrypts every packet with
 * a pure-JavaScript AES (about 20 ms per MB on a fast laptop, several times that on slow ones), so a file download or upload held
 * up IPC and the UI for the whole transfer. Both MTProtoState methods are already async and awaited one packet at a time per
 * connection, so waiting on a worker keeps the packet order.
 *
 * - Decrypt: the worker decrypts first, then GramJS's own decryptMessageData runs unchanged; its IGE call returns the prepared
 *   plaintext (IGE subclass below). GramJS's msg_key check then verifies the worker's output: on a mismatch the packet is
 *   decrypted again on the main thread and decrypt offload is switched off.
 * - Encrypt: a copy of GramJS's encryptMessageData with only the IGE step in the worker, enabled for the GramJS version it was
 *   copied from (VERIFIED_GRAMJS_VERSIONS) when its source still matches.
 *
 * Packets under minBytes (almost all updates and messages) stay on the main thread: the hop costs more than the cipher.
 */
import type { IgeRunner } from './TelegramCryptoWorker';

export const DEFAULT_MIN_BYTES = 32 * 1024;
/** GramJS versions whose encryptMessageData the copy below was checked against (telegram/network/MTProtoState.js). */
export const VERIFIED_GRAMJS_VERSIONS = new Set(['2.26.22']);

const DECRYPT_MARKERS = [
    'const msgKey = body.slice(8, 24);',
    'await this._calcKey(authKey, msgKey, false)',
    'new IGE_1.IGE(key, iv).decryptIge(body.slice(24))',
    "doesn't match with expected one",
];
const ENCRYPT_MARKERS = [
    'toSignedLittleBuffer)(this.salt, 8)',
    'toSignedLittleBuffer)(this.id, 8)',
    'data = Buffer.concat([Buffer.concat([s, i]), data]);',
    'generateRandomBytes(__1.helpers.mod(-(data.length + 12), 16) + 12)',
    'sha256)(Buffer.concat([authKey.slice(88, 88 + 32), data, padding]))',
    'msgKeyLarge.slice(8, 24)',
    'await this._calcKey(authKey, msgKey, true)',
    'readBufferFromBigInt(this.authKey.keyId, 8)',
    'new IGE_1.IGE(key, iv).encryptIge(Buffer.concat([data, padding]))',
];

const INSTALLED = Symbol.for('deplao.telegramCryptoOffload');

export interface CryptoOffloadHandle {
    decrypt: boolean;
    encrypt: boolean;
    /** Tests: restores GramJS's own methods. */
    uninstall(): void;
}

interface Prepared {
    plain: Buffer;
    used: boolean;
}

export interface CryptoOffloadOptions {
    runner: IgeRunner;
    minBytes?: number;
    log?: (msg: string) => void;
    /** Tests: the GramJS modules (default: required from 'telegram'). */
    gramjs?: { MTProtoState: any; igeModule: any; helpers: any; version: string };
}

function loadGramJs(): NonNullable<CryptoOffloadOptions['gramjs']> {
    /* eslint-disable @typescript-eslint/no-var-requires */
    return {
        MTProtoState: require('telegram/network/MTProtoState').MTProtoState,
        igeModule: require('telegram/crypto/IGE'),
        helpers: require('telegram/Helpers'),
        version: String(require('telegram/package.json').version || ''),
    };
    /* eslint-enable @typescript-eslint/no-var-requires */
}

function hasAll(source: string, markers: string[]): boolean {
    return markers.every(m => source.includes(m));
}

function preparedKey(key: Uint8Array, iv: Uint8Array, length: number): string {
    return `${Buffer.from(key.buffer, key.byteOffset, key.byteLength).toString('hex')}${Buffer.from(iv.buffer, iv.byteOffset, iv.byteLength).toString('hex')}:${length}`;
}

const OFF: CryptoOffloadHandle = { decrypt: false, encrypt: false, uninstall: () => undefined };

/** Installs once per process (later calls return the first handle). Never throws: anything unexpected keeps GramJS as is. */
export function installTelegramCryptoOffload(opts: CryptoOffloadOptions): CryptoOffloadHandle {
    try {
        return install(opts);
    } catch (err: any) {
        opts.log?.(`[TelegramCrypto] Không bật được (${err?.message || err}): giữ mã hoá Telegram trên luồng chính`);
        return OFF;
    }
}

/** GramJS's IGE class, except that decryptIge returns a plaintext the worker already prepared for this key / iv / length. */
function makePreparedIge(OriginalIGE: any, prepared: Map<string, Prepared>): any {
    return class PreparedIGE extends OriginalIGE {
        private readonly igeKey: Uint8Array;
        private readonly igeIv: Uint8Array;
        constructor(key: Uint8Array, iv: Uint8Array) {
            super(key, iv);
            this.igeKey = key;
            this.igeIv = iv;
        }
        decryptIge(cipherText: Uint8Array): Buffer {
            // Only a packet patchedDecrypt prepared matches (same key, iv and length); everything else is GramJS's own IGE
            if (prepared.size) {
                const hit = prepared.get(preparedKey(this.igeKey, this.igeIv, cipherText.length));
                if (hit) {
                    hit.used = true;
                    return hit.plain;
                }
            }
            return super.decryptIge(cipherText);
        }
    };
}

function install(opts: CryptoOffloadOptions): CryptoOffloadHandle {
    const log = opts.log || (() => undefined);
    let gram: NonNullable<CryptoOffloadOptions['gramjs']>;
    try {
        gram = opts.gramjs || loadGramJs();
    } catch (err: any) {
        log(`[TelegramCrypto] Không nạp được GramJS (${err?.message || err}): giữ giải mã trên luồng chính`);
        return OFF;
    }
    const proto = gram.MTProtoState?.prototype;
    if (!proto) return OFF;
    if (proto?.[INSTALLED]) return proto[INSTALLED] as CryptoOffloadHandle;

    const { runner, minBytes = DEFAULT_MIN_BYTES } = opts;
    const { igeModule, helpers } = gram;
    const OriginalIGE = igeModule?.IGE;
    const originalDecrypt = proto?.decryptMessageData;
    const originalEncrypt = proto?.encryptMessageData;
    const baseOk = typeof OriginalIGE === 'function' && typeof proto?._calcKey === 'function';

    let decryptOn = baseOk && typeof originalDecrypt === 'function' && hasAll(String(originalDecrypt), DECRYPT_MARKERS);
    const helpersOk = !!helpers && ['toSignedLittleBuffer', 'generateRandomBytes', 'mod', 'sha256', 'readBufferFromBigInt']
        .every(name => typeof helpers[name] === 'function');
    const encryptOn = baseOk && helpersOk && typeof originalEncrypt === 'function'
        && VERIFIED_GRAMJS_VERSIONS.has(gram.version) && hasAll(String(originalEncrypt), ENCRYPT_MARKERS);
    if (!decryptOn) log('[TelegramCrypto] Mã GramJS khác bản đã kiểm tra: giải mã gói lớn vẫn chạy trên luồng chính');
    if (!encryptOn) log(`[TelegramCrypto] GramJS ${gram.version || '?'} chưa kiểm tra: mã hoá gói lớn vẫn chạy trên luồng chính`);

    const prepared = new Map<string, Prepared>();
    const PreparedIGE = decryptOn ? makePreparedIge(OriginalIGE, prepared) : null;

    const patchedDecrypt = async function (this: any, body: Buffer) {
        let id: string | null = null;
        let entry: Prepared | null = null;
        if (decryptOn && runner.available && body && body.length - 24 >= minBytes) {
            try {
                const authKey = this.authKey?.getKey?.();
                if (authKey) {
                    const { key, iv } = await this._calcKey(authKey, body.subarray(8, 24), false);
                    const plain = await runner.run('decrypt', key, iv, body.subarray(24));
                    if (plain && plain.length === body.length - 24) {
                        id = preparedKey(key, iv, plain.length);
                        entry = { plain, used: false };
                        prepared.set(id, entry);
                    }
                }
            } catch {
                // GramJS decrypts on the main thread as before
            }
        }
        try {
            return await originalDecrypt.call(this, body);
        } catch (err: any) {
            if (!entry?.used || !String(err?.message || '').includes('msg_key')) throw err;
            // The worker's plaintext failed GramJS's check (no state changed before it): decrypt here and stop using the worker
            prepared.delete(id!);
            entry = null;
            decryptOn = false;
            log('[TelegramCrypto] Kết quả giải mã từ luồng phụ sai: chuyển về luồng chính');
            return await originalDecrypt.call(this, body);
        } finally {
            if (id && entry && prepared.get(id) === entry) prepared.delete(id);
        }
    };

    // Same steps as GramJS 2.26.22 MTProtoState.encryptMessageData, only the IGE call runs in the worker.
    const patchedEncrypt = async function (this: any, data: Buffer) {
        if (!runner.available || !data || data.length + 16 < minBytes) return originalEncrypt.call(this, data);
        if (!this.authKey) throw new Error('Auth key unset');
        await this.authKey.waitForKey();
        const authKey = this.authKey.getKey();
        if (!authKey) throw new Error('Auth key unset');
        if (!this.salt || !this.id || !authKey || !this.authKey.keyId) throw new Error('Unset params');
        const s = helpers.toSignedLittleBuffer(this.salt, 8);
        const i = helpers.toSignedLittleBuffer(this.id, 8);
        data = Buffer.concat([Buffer.concat([s, i]), data]);
        const padding = helpers.generateRandomBytes(helpers.mod(-(data.length + 12), 16) + 12);
        const msgKeyLarge = await helpers.sha256(Buffer.concat([authKey.slice(88, 88 + 32), data, padding]));
        const msgKey = msgKeyLarge.slice(8, 24);
        const { iv, key } = await this._calcKey(authKey, msgKey, true);
        const keyId = helpers.readBufferFromBigInt(this.authKey.keyId, 8);
        const plain = Buffer.concat([data, padding]);
        let cipher: Buffer | null = null;
        try {
            cipher = await runner.run('encrypt', key, iv, plain);
        } catch {
            cipher = null;
        }
        if (!cipher || cipher.length !== plain.length) cipher = new OriginalIGE(key, iv).encryptIge(plain) as Buffer;
        return Buffer.concat([keyId, msgKey, cipher]);
    };

    if (decryptOn && PreparedIGE) {
        igeModule.IGE = PreparedIGE;
        proto.decryptMessageData = patchedDecrypt;
    }
    if (encryptOn) proto.encryptMessageData = patchedEncrypt;

    const handle: CryptoOffloadHandle = {
        decrypt: decryptOn,
        encrypt: encryptOn,
        uninstall() {
            if (PreparedIGE && igeModule.IGE === PreparedIGE) igeModule.IGE = OriginalIGE;
            if (proto.decryptMessageData === patchedDecrypt) proto.decryptMessageData = originalDecrypt;
            if (proto.encryptMessageData === patchedEncrypt) proto.encryptMessageData = originalEncrypt;
            prepared.clear();
            delete proto[INSTALLED];
        },
    };
    if (handle.decrypt || handle.encrypt) proto[INSTALLED] = handle;
    return handle;
}
