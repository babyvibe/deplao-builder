/**
 * Zalo's libzproto: the library that encrypts what the phone sends in sync v2 (zca-js `syncMessages`). Zalo Web downloads it as a
 * WebAssembly module built with wasm-bindgen; this file is the glue between that module and JavaScript.
 *
 * Why not the glue inside zca-js: Zalo replaces the module whenever it likes, and zca-js 2.4.0 cannot use the one served since
 * December 2026 (zca-js issue 407):
 *  - it imports one more function, `__wbindgen_error_new`;
 *  - its memory functions, exported only as `__wbindgen_export_<n>`, were renumbered. Called by number, "free" runs in place of
 *    "malloc" and the module crashes once the phone's data arrives. Here they are told apart by their number of inputs.
 *
 * To outlive the next change: imports are matched without the hash wasm-bindgen adds to their names (every rebuild changes it),
 * and a module is tried out as soon as it is loaded (`selfTest`), so one that changed in another way is found before the phone
 * is asked for anything (MobileSyncService then goes on with the backup way).
 *
 * Ported from zca-js 2.4.0 `sync/zproto`, MIT License, Copyright (c) 2024 - 2025 RFS-ADRENO, truong9c2208, JustKemForFun (see
 * THIRD_PARTY_NOTICES.md). Nothing from Zalo is part of Deplao.
 */
import { randomFillSync } from 'crypto';

export interface ZprotoKeyPair {
    publicKey: Uint8Array;
    privateKey: Uint8Array;
}

/** What zca-js expects from its `loadZProto`. */
export interface Zproto {
    generateKeyPair(): ZprotoKeyPair;
    decryptMetadata(
        ciphertext: Uint8Array, identityKey: ZprotoKeyPair, ephemeralPrivateKey: Uint8Array,
    ): Record<'sessionId' | 'plaintext' | 'senderIdentity' | 'sessionRecord', Uint8Array>;
    decryptMessage(ciphertext: Uint8Array, sessionRecord: Uint8Array): Record<'sessionId' | 'plaintext', Uint8Array>;
}

/** libzproto cannot be used right now: Zalo changed it, it could not be downloaded, or it failed on what it was given. */
export class ZprotoError extends Error {
    constructor(detail: string) {
        super(`libzproto: ${detail}`);
        this.name = 'ZprotoError';
    }
}

type AnyFunction = (...args: any[]) => any;
type ModuleExports = Record<string, any>;

/** TypeScript keeps these types with the browser's, which the main process is compiled without. */
declare const WebAssembly: {
    compile(bytes: Uint8Array): Promise<object>;
    instantiate(module: object, imports: Record<string, Record<string, AnyFunction>>): Promise<{ exports: ModuleExports }>;
    Module: { imports(module: object): Array<{ module: string; name: string; kind: string }> };
};

const REQUIRED_EXPORTS = [
    'memory',
    '__wbindgen_add_to_stack_pointer',
    'zprotoEd25519GenerateKeyPair',
    'zprotoed25519keypair_publicKey',
    'zprotoed25519keypair_privateKey',
    '__wbg_zprotoed25519keypair_free',
    'zprotoSync2DecryptMetadata',
    'zprotosyncmetadatadecrypted_sessionId',
    'zprotosyncmetadatadecrypted_plaintext',
    'zprotosyncmetadatadecrypted_senderIdentity',
    'zprotosyncmetadatadecrypted_sessionRecord',
    '__wbg_zprotosyncmetadatadecrypted_free',
    'zprotoSync2DecryptMessage',
    'zprotosyncmessagedecrypted_sessionId',
    'zprotosyncmessagedecrypted_plaintext',
    '__wbg_zprotosyncmessagedecrypted_free',
];

/** The first numbers of the object table are fixed: 128 unused ones, then undefined, null, true, false. */
const FIXED_OBJECTS = 132;

/** JS values the module works with: it only holds their numbers. */
export class ObjectTable {
    private readonly slots: any[] = [...new Array(128).fill(undefined), undefined, null, true, false];
    private free = FIXED_OBJECTS;

    get(index: number): any {
        return this.slots[index];
    }

    add(value: any): number {
        if (this.free === this.slots.length) this.slots.push(this.slots.length + 1);
        const index = this.free;
        this.free = this.slots[index];
        this.slots[index] = value;
        return index;
    }

    /** The value, and its number becomes free. */
    take(index: number): any {
        const value = this.slots[index];
        if (index >= FIXED_OBJECTS) {
            this.slots[index] = this.free;
            this.free = index;
        }
        return value;
    }
}

interface MemoryFunctions {
    malloc(size: number, align: number): number;
    free(ptr: number, size: number, align: number): void;
    /** Hands the module a JS exception it asks for later. */
    storeException(object: number): void;
}

/** The module names its memory functions `__wbindgen_export_<n>` with numbers that change: the number of inputs tells which is which. */
export function findMemoryFunctions(wasm: ModuleExports): MemoryFunctions {
    const only = (inputs: number, what: string): AnyFunction => {
        const found = Object.keys(wasm)
            .filter(name => /^__wbindgen_export_\d+$/.test(name) && typeof wasm[name] === 'function' && wasm[name].length === inputs);
        if (found.length !== 1) throw new ZprotoError(`${found.length} exports look like ${what}`);
        return wasm[found[0]];
    };
    return { storeException: only(1, 'the exception store'), malloc: only(2, 'malloc'), free: only(3, 'free') };
}

function describeThrown(thrown: any): string {
    if (thrown instanceof Error) return thrown.message;
    return typeof thrown === 'object' && thrown !== null ? JSON.stringify(thrown) : String(thrown);
}

/** One loaded module: its memory, the JS values it holds, and how its functions are called. */
export class ZprotoGlue {
    readonly objects = new ObjectTable();
    wasm: ModuleExports = {};
    /** The module describes a crash right before it happens. */
    panic = '';
    private memory: MemoryFunctions | null = null;

    attach(wasm: ModuleExports): void {
        const missing = REQUIRED_EXPORTS.find(name => !(name in wasm));
        if (missing) throw new ZprotoError(`missing export ${missing}`);
        this.memory = findMemoryFunctions(wasm);
        this.wasm = wasm;
    }

    text(ptr: number, length: number): string {
        return Buffer.from(this.wasm.memory.buffer, ptr >>> 0, length).toString('utf8');
    }

    /** Copies bytes into the module's memory: the two inputs that stand for them. The function they are passed to frees them. */
    pass(bytes: Uint8Array): [ptr: number, length: number] {
        const ptr = this.memory.malloc(bytes.length, 1) >>> 0;
        new Uint8Array(this.wasm.memory.buffer).set(bytes, ptr);
        return [ptr, bytes.length];
    }

    free(ptr: number, length: number): void {
        this.memory.free(ptr, length, 1);
    }

    /** For imports the module expects to fail at times: it gets the exception instead of being interrupted. */
    guarded(run: () => any): any {
        try {
            return run();
        } catch (err) {
            this.memory.storeException(this.objects.add(err));
            return 0;
        }
    }

    /** Runs an export that leaves [result, error, failed] at the address it is given: the result, a pointer. */
    call(run: (ret: number) => void): number {
        const ret = this.wasm.__wbindgen_add_to_stack_pointer(-16);
        try {
            try {
                run(ret);
            } catch (err: any) {
                const reason = this.panic || err?.message || String(err);
                this.panic = '';
                throw new ZprotoError(`crashed (${reason})`);
            }
            const view = new DataView(this.wasm.memory.buffer);
            if (view.getInt32(ret + 8, true)) throw new ZprotoError(describeThrown(this.objects.take(view.getInt32(ret + 4, true))));
            return view.getInt32(ret, true) >>> 0;
        } finally {
            this.wasm.__wbindgen_add_to_stack_pointer(16);
        }
    }

    /** `call` for an export that makes a struct of byte fields: reads the fields, then frees the struct. */
    struct<Field extends string>(type: string, fields: readonly Field[], run: (ret: number) => void): Record<Field, Uint8Array> {
        const ptr = this.call(run);
        try {
            const out = {} as Record<Field, Uint8Array>;
            for (const field of fields) out[field] = this.objects.take(this.wasm[`${type}_${field}`](ptr)).slice();
            return out;
        } finally {
            this.wasm[`__wbg_${type}_free`](ptr, 0);
        }
    }
}

/** All the module gets of the world outside is random numbers: it is code downloaded at run time, so it never sees the real globals. */
const OUTSIDE = { crypto: {} };

/** The functions the module may import, by name without the hash (`__wbg_new_a12002a7f91c75be` → `__wbg_new`). */
function importsOf(glue: ZprotoGlue): Map<string, AnyFunction> {
    const { objects } = glue;
    const get = (index: number) => objects.get(index);
    const add = (value: any) => objects.add(value);
    const refuse = () => { throw new Error('it asked for more than random numbers'); };
    return new Map<string, AnyFunction>(Object.entries({
        // Values
        __wbindgen_string_new: (ptr: number, length: number) => add(glue.text(ptr, length)),
        __wbindgen_number_new: (value: number) => add(value),
        __wbindgen_error_new: (ptr: number, length: number) => add(new Error(glue.text(ptr, length))),
        __wbindgen_object_clone_ref: (index: number) => add(get(index)),
        __wbindgen_object_drop_ref: (index: number) => { objects.take(index); },
        __wbindgen_is_function: (index: number) => typeof get(index) === 'function',
        __wbindgen_is_object: (index: number) => typeof get(index) === 'object' && get(index) !== null,
        __wbindgen_is_string: (index: number) => typeof get(index) === 'string',
        __wbindgen_is_undefined: (index: number) => get(index) === undefined,
        // One input: a copy of bytes. None: an object (its error details), a list or an Error (its log lines); one object does for all
        __wbg_new: (...args: number[]) => add(args.length ? new Uint8Array(get(args[0])) : {}),
        __wbg_set: (target: number, a: number, b: number) => {
            const into = get(target);
            if (into instanceof Uint8Array) into.set(get(a), b >>> 0);
            else into[objects.take(a)] = objects.take(b);
        },
        __wbg_push: () => 0, // a log line
        // Bytes
        __wbindgen_memory: () => add(glue.wasm.memory),
        __wbg_buffer: (index: number) => add(get(index).buffer),
        __wbg_newwithbyteoffsetandlength: (buffer: number, offset: number, length: number) => add(new Uint8Array(get(buffer), offset >>> 0, length >>> 0)),
        __wbg_newwithlength: (length: number) => add(new Uint8Array(length >>> 0)),
        __wbg_subarray: (array: number, from: number, to: number) => add(get(array).subarray(from >>> 0, to >>> 0)),
        // Random numbers, the browser way: globalThis.crypto.getRandomValues
        __wbg_static_accessor_GLOBAL_THIS: () => add(OUTSIDE),
        __wbg_static_accessor_GLOBAL: () => 0,
        __wbg_static_accessor_SELF: () => 0,
        __wbg_static_accessor_WINDOW: () => 0,
        __wbg_crypto: (index: number) => add(get(index).crypto),
        __wbg_getRandomValues: (_crypto: number, bytes: number) => glue.guarded(() => { randomFillSync(get(bytes)); }),
        // The Node.js way it checks for first: not there
        __wbg_process: () => add(undefined),
        __wbg_versions: () => add(undefined),
        __wbg_node: () => add(undefined),
        __wbg_msCrypto: () => add(undefined),
        __wbg_randomFillSync: refuse,
        __wbg_require: refuse,
        // Running JavaScript
        __wbg_newnoargs: refuse,
        __wbg_call: refuse,
        __wbg_apply: refuse,
        // Crashes
        __wbindgen_throw: (ptr: number, length: number) => { throw new Error(glue.text(ptr, length)); },
        __wbg_error: (ptr: number, length: number) => {
            glue.panic = glue.text(ptr, length);
            glue.free(ptr, length);
        },
        __wbg_stack: (ret: number, index: number) => {
            const [ptr, length] = glue.pass(Buffer.from(String(get(index).stack ?? '')));
            const view = new DataView(glue.wasm.memory.buffer);
            view.setInt32(ret, ptr, true);
            view.setInt32(ret + 4, length, true);
        },
    }));
}

/** The functions sync v2 needs. Each takes more inputs than it is given here: the rest is optional, and left out counts as "none". */
export function zprotoOf(glue: ZprotoGlue): Zproto {
    const { wasm } = glue;
    return {
        generateKeyPair: () => glue.struct('zprotoed25519keypair', ['publicKey', 'privateKey'], ret => wasm.zprotoEd25519GenerateKeyPair(ret)),
        decryptMetadata: (ciphertext, identityKey, ephemeralPrivateKey) => glue.struct(
            'zprotosyncmetadatadecrypted', ['sessionId', 'plaintext', 'senderIdentity', 'sessionRecord'],
            ret => wasm.zprotoSync2DecryptMetadata(ret,
                ...glue.pass(ciphertext), ...glue.pass(identityKey.publicKey), ...glue.pass(identityKey.privateKey), ...glue.pass(ephemeralPrivateKey)),
        ),
        decryptMessage: (ciphertext, sessionRecord) => glue.struct(
            'zprotosyncmessagedecrypted', ['sessionId', 'plaintext'],
            ret => wasm.zprotoSync2DecryptMessage(ret, ...glue.pass(ciphertext), ...glue.pass(sessionRecord)),
        ),
    };
}

/** The phone's side, with the module's own functions: used to try a module out. */
export function phoneSideOf(glue: ZprotoGlue) {
    const { wasm } = glue;
    return {
        /** Zalo Web only ever decrypts: these may go one day, and there is nothing to try the module with then. */
        available: ['zprotoSync2CreateMetadataCipher', 'zprotoSync2EncryptMessage'].every(name => typeof wasm[name] === 'function'),
        encryptMetadata: (plaintext: Uint8Array, phoneKey: ZprotoKeyPair, identityPublicKey: Uint8Array, ephemeralPublicKey: Uint8Array) => glue.struct(
            'zprotosyncmetadataencrypted', ['ciphertext', 'sessionRecord'],
            ret => wasm.zprotoSync2CreateMetadataCipher(ret,
                ...glue.pass(plaintext), ...glue.pass(phoneKey.publicKey), ...glue.pass(phoneKey.privateKey), ...glue.pass(identityPublicKey), ...glue.pass(ephemeralPublicKey)),
        ),
        encryptMessage: (plaintext: Uint8Array, sessionRecord: Uint8Array) => glue.struct(
            'zprotosyncmessageencrypted', ['ciphertext'],
            ret => wasm.zprotoSync2EncryptMessage(ret, ...glue.pass(plaintext), ...glue.pass(sessionRecord)),
        ).ciphertext,
    };
}

/** Encrypts made-up data the way the phone does and reads it back, so a module that no longer fits fails here and not in the middle of a sync. */
export function selfTest(glue: ZprotoGlue, zproto: Zproto): void {
    const phone = phoneSideOf(glue);
    if (!phone.available) return;
    const identity = zproto.generateKeyPair();
    const ephemeral = zproto.generateKeyPair();
    const metadata = Buffer.from('deplao: keys');
    const message = Buffer.from('deplao: message');
    const sent = phone.encryptMetadata(metadata, zproto.generateKeyPair(), identity.publicKey, ephemeral.publicKey);
    const received = zproto.decryptMetadata(sent.ciphertext, identity, ephemeral.privateKey);
    const read = zproto.decryptMessage(phone.encryptMessage(message, sent.sessionRecord), received.sessionRecord);
    const same = (sentBytes: Buffer, readBytes: unknown) => readBytes instanceof Uint8Array && sentBytes.equals(readBytes);
    if (!same(metadata, received.plaintext) || !same(message, read.plaintext)) throw new ZprotoError('it does not read back what it encrypted');
}

/**
 * Starts the module.
 * @throws {ZprotoError} it is not the module this file knows how to use
 */
export async function instantiateZproto(bytes: Uint8Array): Promise<{ zproto: Zproto; glue: ZprotoGlue }> {
    const glue = new ZprotoGlue();
    const known = importsOf(glue);
    try {
        const module = await WebAssembly.compile(bytes);
        const imports: Record<string, Record<string, AnyFunction>> = {};
        for (const { module: from, name, kind } of WebAssembly.Module.imports(module)) {
            const implementation = kind === 'function' ? known.get(name.replace(/_[0-9a-f]{16}$/, '')) : undefined;
            if (!implementation) throw new ZprotoError(`unknown import ${from}.${name}`);
            (imports[from] ??= {})[name] = implementation;
        }
        glue.attach((await WebAssembly.instantiate(module, imports)).exports);
        const zproto = zprotoOf(glue);
        selfTest(glue, zproto);
        return { zproto, glue };
    } catch (err: any) {
        throw err instanceof ZprotoError ? err : new ZprotoError(err?.message || String(err));
    }
}
