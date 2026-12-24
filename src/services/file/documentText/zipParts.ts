/**
 * zipParts.ts: the parts of an Office file (docx, xlsx, ods are zip files), read without trusting it.
 *
 * Unlike the reader of plugin packages (services/plugins/zip.ts), which refuses a package at the first odd entry, this one only
 * opens the parts it is asked for and ignores the rest: a price list with a strangely named picture inside is still a price
 * list. What it does not give up is the limit: every part is inflated with a hard cap, so a zip bomb that lies about its size
 * stops there too.
 */
import * as zlib from 'zlib';
import { DocumentError, MAX_UNPACKED_BYTES } from './types';

interface Entry {
    name: string;
    method: number;
    encrypted: boolean;
    packed: number;
    offset: number;
}

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_LOCATOR64 = 0x07064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const MAX_ENTRIES = 20_000;

const broken = (): DocumentError => new DocumentError('BROKEN', 'broken zip');

/** Sizes and offsets that do not fit in 32 bits stand in the extra field 0x0001, in this order, only when the entry needs them. */
function zip64Values(extra: Buffer, needed: boolean[]): Array<number | undefined> {
    for (let p = 0; p + 4 <= extra.length;) {
        const id = extra.readUInt16LE(p);
        const size = extra.readUInt16LE(p + 2);
        if (id === 0x0001) {
            let q = p + 4;
            const end = Math.min(extra.length, q + size);
            return needed.map(need => {
                if (!need || q + 8 > end) return undefined;
                const value = Number(extra.readBigUInt64LE(q));
                q += 8;
                return value;
            });
        }
        p += 4 + size;
    }
    return needed.map(() => undefined);
}

export class ZipParts {
    /** Lower-case name → entry: part names are not case sensitive in Office files. */
    private readonly entries = new Map<string, Entry>();
    private left: number;

    constructor(private readonly buf: Buffer, private readonly maxBytes = MAX_UNPACKED_BYTES) {
        this.left = maxBytes;
        this.readDirectory();
    }

    /** Names as written in the file, with "/" between folders. */
    names(): string[] {
        return [...this.entries.values()].map(entry => entry.name);
    }

    has(name: string): boolean {
        return this.entries.has(name.toLowerCase());
    }

    /** One part, or null when the file has none of this name. */
    read(name: string): Buffer | null {
        const entry = this.entries.get(name.toLowerCase());
        if (!entry) return null;
        if (entry.encrypted) throw new DocumentError('PASSWORD');
        const { buf } = this;
        const at = entry.offset;
        if (at + 30 > buf.length || buf.readUInt32LE(at) !== SIG_LOCAL) throw broken();
        const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
        const data = buf.subarray(start, start + entry.packed);
        if (data.length < entry.packed) throw broken();
        const cap = Math.min(this.left, Math.floor(this.maxBytes / 2));
        const out = this.unpack(entry.method, data, cap);
        this.left -= out.length;
        return out;
    }

    private unpack(method: number, data: Buffer, cap: number): Buffer {
        if (method === 0) {
            if (data.length > cap) throw new DocumentError('TOO_LARGE');
            return data;
        }
        if (method !== 8) throw broken();
        if (cap <= 0) throw new DocumentError('TOO_LARGE');
        try {
            return zlib.inflateRawSync(data, { maxOutputLength: cap });
        } catch (err: any) {
            throw err?.code === 'ERR_BUFFER_TOO_LARGE' ? new DocumentError('TOO_LARGE') : broken();
        }
    }

    private readDirectory(): void {
        const { buf } = this;
        const end = this.findEnd();
        let count = buf.readUInt16LE(end + 10);
        let p = buf.readUInt32LE(end + 16);
        if ((count === 0xffff || p === 0xffffffff) && end >= 20 && buf.readUInt32LE(end - 20) === SIG_LOCATOR64) {
            const at = Number(buf.readBigUInt64LE(end - 12));
            if (at + 56 > buf.length || buf.readUInt32LE(at) !== SIG_EOCD64) throw broken();
            count = Number(buf.readBigUInt64LE(at + 32));
            p = Number(buf.readBigUInt64LE(at + 48));
        }
        if (count > MAX_ENTRIES) throw new DocumentError('TOO_LARGE');

        for (let i = 0; i < count; i++) {
            if (p + 46 > buf.length || buf.readUInt32LE(p) !== SIG_CENTRAL) throw broken();
            const flags = buf.readUInt16LE(p + 8);
            const nameEnd = p + 46 + buf.readUInt16LE(p + 28);
            const extraEnd = nameEnd + buf.readUInt16LE(p + 30);
            const name = buf.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, nameEnd).replace(/\\/g, '/').replace(/^\/+/, '');
            const packed = buf.readUInt32LE(p + 20);
            const size = buf.readUInt32LE(p + 24);
            const offset = buf.readUInt32LE(p + 42);
            const wide = zip64Values(buf.subarray(nameEnd, extraEnd), [size, packed, offset].map(value => value === 0xffffffff));
            if (name && !name.endsWith('/') && !this.entries.has(name.toLowerCase())) {
                this.entries.set(name.toLowerCase(), {
                    name, method: buf.readUInt16LE(p + 10), encrypted: (flags & 1) === 1, packed: wide[1] ?? packed, offset: wide[2] ?? offset,
                });
            }
            p = extraEnd + buf.readUInt16LE(p + 32);
        }
    }

    private findEnd(): number {
        const { buf } = this;
        for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
            if (buf.readUInt32LE(i) === SIG_EOCD) return i;
        }
        throw broken();
    }
}
