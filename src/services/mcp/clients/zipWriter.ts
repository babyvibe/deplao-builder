/**
 * zipWriter.ts: a small ZIP writer with no dependency (docs/mcp/plan.md C5). mcpbBundle.ts uses it to build the Claude Desktop
 * package (.mcpb is a ZIP) at the moment the person asks for it, so the version inside is always the version of the running app.
 *
 * It writes the plain, widest-read subset of the format and nothing else:
 *   - per file: a local header + the data (size and CRC are known up front, so there are no data descriptors);
 *   - then the central directory and the end record;
 *   - deflate when that makes the file smaller, stored otherwise (PNG does not shrink);
 *   - no ZIP64, no encryption, no extra fields, no comments, no directory entries (files only: extractors create the folders);
 *   - names are UTF-8 (flag bit 11) and every entry carries the same fixed time (1980-01-01 00:00, the first moment a DOS
 *     timestamp can hold), so the same input always gives the same bytes.
 */
import * as zlib from 'zlib';

export interface ZipEntry {
    /** Path inside the archive: forward slashes, no leading slash, no "." or ".." part, not a folder. */
    name: string;
    data: Buffer;
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;

/** 2.0: deflate, no ZIP64, no encryption. Also the "made by" version, with host 0 (MS-DOS / FAT) in its high byte. */
const VERSION = 20;
/** Bit 11: the name is UTF-8. */
const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
/** 1980-01-01 00:00:00 as DOS time and date: year 0 (= 1980), month 1, day 1. */
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

const MAX_ENTRIES = 0xffff;
const MAX_BYTES = 0xffffffff;

// ─── CRC-32 ──────────────────────────────────────────────────────────────────

let crcTable: Uint32Array | null = null;

function table(): Uint32Array {
    if (crcTable) return crcTable;
    const made = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        made[n] = c >>> 0;
    }
    crcTable = made;
    return made;
}

/** CRC-32 (IEEE, the one ZIP uses) with a lookup table: the fallback of crc32() on a Node that has no zlib.crc32. */
export function crc32Table(data: Uint8Array): number {
    const t = table();
    let crc = 0xffffffff;
    for (let i = 0; i < data.length; i++) crc = t[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

/** CRC-32 of the bytes as an unsigned number. zlib.crc32 where Node has it (20.15+, 22.2+), else the table. */
export function crc32(data: Uint8Array): number {
    const native = (zlib as unknown as { crc32?: (data: Uint8Array) => number }).crc32;
    return typeof native === 'function' ? native(data) >>> 0 : crc32Table(data);
}

// ─── Archive ─────────────────────────────────────────────────────────────────

function checkName(name: unknown): string {
    if (typeof name !== 'string' || name.length === 0) throw new Error('zip: an entry needs a name');
    const bad = name.startsWith('/') || name.endsWith('/') || name.includes('\\') || name.includes('\0')
        || name.split('/').some(part => part === '' || part === '.' || part === '..');
    if (bad) throw new Error(`zip: unsafe entry name "${name.replace(/[^\x20-\x7e]/g, '?')}"`);
    return name;
}

/** The archive as one buffer. Throws on an unsafe or duplicate name, or when a limit of the plain format is passed. */
export function buildZip(entries: readonly ZipEntry[]): Buffer {
    if (entries.length > MAX_ENTRIES) throw new Error('zip: too many entries');
    const names = new Set<string>();
    const body: Buffer[] = [];
    const directory: Buffer[] = [];
    let offset = 0;

    for (const entry of entries) {
        const name = checkName(entry.name);
        if (names.has(name)) throw new Error(`zip: duplicate entry "${name}"`);
        names.add(name);
        const nameBytes = Buffer.from(name, 'utf8');
        if (nameBytes.length > 0xffff) throw new Error('zip: entry name too long');
        if (!Buffer.isBuffer(entry.data)) throw new Error('zip: entry data must be a Buffer');
        const raw = entry.data;
        if (raw.length > MAX_BYTES) throw new Error('zip: entry too large');

        const packed = raw.length > 0 ? zlib.deflateRawSync(raw, { level: 9 }) : raw;
        const deflated = raw.length > 0 && packed.length < raw.length;
        const data = deflated ? packed : raw;
        const method = deflated ? METHOD_DEFLATE : METHOD_STORE;
        const crc = crc32(raw);

        const local = Buffer.alloc(30 + nameBytes.length);
        local.writeUInt32LE(SIG_LOCAL, 0);
        local.writeUInt16LE(VERSION, 4);
        local.writeUInt16LE(FLAG_UTF8, 6);
        local.writeUInt16LE(method, 8);
        local.writeUInt16LE(DOS_TIME, 10);
        local.writeUInt16LE(DOS_DATE, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(raw.length, 22);
        local.writeUInt16LE(nameBytes.length, 26);
        local.writeUInt16LE(0, 28);
        nameBytes.copy(local, 30);

        const central = Buffer.alloc(46 + nameBytes.length);
        central.writeUInt32LE(SIG_CENTRAL, 0);
        central.writeUInt16LE(VERSION, 4);
        central.writeUInt16LE(VERSION, 6);
        central.writeUInt16LE(FLAG_UTF8, 8);
        central.writeUInt16LE(method, 10);
        central.writeUInt16LE(DOS_TIME, 12);
        central.writeUInt16LE(DOS_DATE, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(raw.length, 24);
        central.writeUInt16LE(nameBytes.length, 28);
        // extra field, comment, disk number, internal and external attributes: 0
        central.writeUInt32LE(offset, 42);
        nameBytes.copy(central, 46);

        body.push(local, data);
        directory.push(central);
        offset += local.length + data.length;
        if (offset > MAX_BYTES) throw new Error('zip: archive too large');
    }

    const directorySize = directory.reduce((sum, part) => sum + part.length, 0);
    if (offset + directorySize > MAX_BYTES) throw new Error('zip: archive too large');
    const end = Buffer.alloc(22);
    end.writeUInt32LE(SIG_END, 0);
    // this disk and the disk of the directory: 0
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(directorySize, 12);
    end.writeUInt32LE(offset, 16);
    // comment length: 0
    return Buffer.concat([...body, ...directory, end]);
}
