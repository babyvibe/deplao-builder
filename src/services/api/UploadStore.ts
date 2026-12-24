/**
 * UploadStore: temporary files uploaded by an API client (or downloaded from a URL) to send into a chat.
 *
 * Security:
 *  - The client NEVER passes a file path on the machine; it only uses upload_id.
 *  - upload_id is bound to the principal that uploaded it (another key cannot use it).
 *  - Download from a URL: http/https only, blocks internal / loopback IPs (SSRF), limits size + time.
 *  - Expires after 24 hours; cleaned up at startup and every hour.
 */
import * as fs from 'fs';
import * as path from 'path';
import { guardedOpen, GuardedStream, BlockedAddressError, GuardTimeoutError, isPrivateAddress } from './http/netGuard';
import { randomUUID } from 'crypto';
import type { IncomingMessage } from 'http';
import { ApiError } from './types';
import { mediaBaseDir } from './runtime';
import { tr } from '../../shared/i18n';
import { createNamedLibraryCopy, sanitizeFileName } from '../library/libraryCopy';

export { isPrivateAddress, sanitizeFileName };

export type UploadKind = 'image' | 'video' | 'audio' | 'file';

export interface UploadRecord {
    id: string;
    path: string;
    name: string;
    mime: string;
    size: number;
    kind: UploadKind;
    principal_id: string;
    created_at: number;
    expires_at: number;
}

const TTL_MS = 24 * 3600_000;
const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'];
const VIDEO_EXT = ['mp4', 'mov', 'avi', 'mkv', 'webm', 'flv', 'm4v', '3gp'];
const AUDIO_EXT = ['mp3', 'm4a', 'aac', 'ogg', 'wav', 'flac', 'opus', 'amr'];

const MIME_BY_EXT: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
    mp4: 'video/mp4', mov: 'video/quicktime', avi: 'video/x-msvideo', mkv: 'video/x-matroska', webm: 'video/webm',
    mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', wav: 'audio/wav',
    pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', zip: 'application/zip',
    doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

export function kindFromName(name: string, mime = ''): UploadKind {
    const ext = path.extname(name).slice(1).toLowerCase();
    if (IMAGE_EXT.includes(ext) || mime.startsWith('image/')) return 'image';
    if (VIDEO_EXT.includes(ext) || mime.startsWith('video/')) return 'video';
    if (AUDIO_EXT.includes(ext) || mime.startsWith('audio/')) return 'audio';
    return 'file';
}

export function mimeFromName(name: string, fallback = 'application/octet-stream'): string {
    return MIME_BY_EXT[path.extname(name).slice(1).toLowerCase()] || fallback;
}

function safeDecode(value: string): string {
    try { return decodeURIComponent(value); } catch { return value; }
}

/** File name in Content-Disposition (filename*=UTF-8''... takes priority over filename="..."). */
export function filenameFromDisposition(header: string | undefined): string {
    const v = String(header || '');
    const star = /filename\*\s*=\s*(?:UTF-8|utf-8)?''([^;]+)/.exec(v);
    if (star) return safeDecode(star[1].trim().replace(/^"|"$/g, ''));
    const plain = /filename\s*=\s*"([^"]*)"|filename\s*=\s*([^;]+)/.exec(v);
    if (plain) return (plain[1] ?? plain[2] ?? '').trim();
    return '';
}

function mapFetchError(err: any): ApiError {
    if (err instanceof ApiError) return err;
    if (err instanceof BlockedAddressError || err?.code === 'PRIVATE_ADDRESS') {
        return new ApiError(400, 'VALIDATION_ERROR', tr('URL trỏ vào mạng nội bộ — bị chặn. Hãy upload file qua POST /media/uploads (hoặc bật api_allow_private_urls).'));
    }
    if (err instanceof GuardTimeoutError || err?.code === 'TIMEOUT') return new ApiError(504, 'TIMEOUT', tr('Tải URL quá thời gian'));
    if (err?.code === 'ENOTFOUND' || err?.code === 'EAI_AGAIN') return new ApiError(400, 'VALIDATION_ERROR', tr('Không phân giải được tên miền của URL'));
    return new ApiError(502, 'UPSTREAM_ERROR', tr('Tải URL thất bại: {{v1}}', { v1: String(err?.message || err).slice(0, 300) }));
}

export class UploadStore {
    private records = new Map<string, UploadRecord>();
    private lastCleanup = 0;

    constructor(private readonly baseDirProvider: () => string = () => path.join(mediaBaseDir(), '_api_uploads')) {}

    dir(): string {
        const d = this.baseDirProvider();
        if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
        return d;
    }

    private newTarget(name: string): { id: string; filePath: string } {
        const id = `upl_${randomUUID().replace(/-/g, '')}`;
        const folder = path.join(this.dir(), id);
        fs.mkdirSync(folder, { recursive: true });
        return { id, filePath: path.join(folder, sanitizeFileName(name)) };
    }

    private remember(rec: UploadRecord): UploadRecord {
        this.records.set(rec.id, rec);
        this.cleanup();
        return rec;
    }

    async saveBuffer(buf: Buffer, name: string, mime: string, principalId: string): Promise<UploadRecord> {
        if (buf.length === 0) throw new ApiError(400, 'VALIDATION_ERROR', tr('File rỗng'));
        const safeName = sanitizeFileName(name);
        const { id, filePath } = this.newTarget(safeName);
        await fs.promises.writeFile(filePath, buf);
        const now = Date.now();
        return this.remember({
            id, path: filePath, name: safeName, mime: mime || mimeFromName(safeName), size: buf.length,
            kind: kindFromName(safeName, mime), principal_id: principalId, created_at: now, expires_at: now + TTL_MS,
        });
    }

    /** Copies a file that is already on this machine, without reading it into RAM. `source` is chosen by the server, never by a client. */
    async saveFile(source: string, name: string, mime: string, principalId: string, maxBytes: number): Promise<UploadRecord> {
        const stat = await fs.promises.stat(source).catch(() => null);
        if (!stat || !stat.isFile()) throw new ApiError(404, 'NOT_FOUND', tr('File không còn trên máy'));
        if (stat.size === 0) throw new ApiError(400, 'VALIDATION_ERROR', tr('File rỗng'));
        if (stat.size > maxBytes) throw new ApiError(413, 'PAYLOAD_TOO_LARGE', tr('File tối đa {{v1}} MB', { v1: Math.round(maxBytes / 1024 / 1024) }));
        const safeName = sanitizeFileName(name);
        const { id, filePath } = this.newTarget(safeName);
        try {
            await fs.promises.copyFile(source, filePath, fs.constants.COPYFILE_FICLONE);
        } catch (err) {
            await fs.promises.rm(path.dirname(filePath), { recursive: true, force: true }).catch(() => {});
            throw err;
        }
        const now = Date.now();
        return this.remember({
            id, path: filePath, name: safeName, mime: mime || mimeFromName(safeName), size: stat.size,
            kind: kindFromName(safeName, mime), principal_id: principalId, created_at: now, expires_at: now + TTL_MS,
        });
    }

    /**
     * A copy of a library file under the name people should see. Delegates to the shared
     * libraryCopy helper so the chat composer, employee relay, and public API behave identically.
     */
    async namedCopy(itemId: string, source: string, name: string): Promise<string> {
        const target = await createNamedLibraryCopy(this.dir(), itemId, source, name);
        this.cleanup();
        return target;
    }

    /** Writes the raw request body straight to disk, without keeping the whole file in RAM. */
    saveStream(req: IncomingMessage, name: string, mime: string, maxBytes: number, principalId: string): Promise<UploadRecord> {
        const safeName = sanitizeFileName(name);
        const declared = Number(req.headers['content-length'] || 0);
        if (declared && declared > maxBytes) {
            req.resume();
            return Promise.reject(new ApiError(413, 'PAYLOAD_TOO_LARGE', tr('File tối đa {{v1}} MB', { v1: Math.round(maxBytes / 1024 / 1024) })));
        }
        const { id, filePath } = this.newTarget(safeName);
        return new Promise((resolve, reject) => {
            const out = fs.createWriteStream(filePath);
            let size = 0;
            let failed = false;
            const fail = (err: any) => {
                if (failed) return;
                failed = true;
                out.destroy();
                fs.promises.rm(path.dirname(filePath), { recursive: true, force: true }).catch(() => {});
                reject(err);
            };
            req.on('data', (chunk: Buffer) => {
                size += chunk.length;
                if (size > maxBytes) {
                    req.unpipe(out);
                    req.resume();
                    fail(new ApiError(413, 'PAYLOAD_TOO_LARGE', tr('File tối đa {{v1}} MB', { v1: Math.round(maxBytes / 1024 / 1024) })));
                }
            });
            req.on('error', fail);
            out.on('error', fail);
            out.on('finish', () => {
                if (failed) return;
                if (size === 0) return fail(new ApiError(400, 'VALIDATION_ERROR', tr('File rỗng')));
                const now = Date.now();
                resolve(this.remember({
                    id, path: filePath, name: safeName, mime: mime || mimeFromName(safeName), size,
                    kind: kindFromName(safeName, mime), principal_id: principalId, created_at: now, expires_at: now + TTL_MS,
                }));
            });
            req.pipe(out);
        });
    }

    /**
     * Downloads a file from a URL (http/https) into the temporary store, writing straight to disk.
     * Internal networks are blocked at connection time (even when a public URL redirects to 127.0.0.1/LAN),
     * unless `allowPrivate` (the request comes from this machine itself, or the user turned on api_allow_private_urls).
     */
    async saveFromUrl(rawUrl: string, principalId: string, maxBytes: number, opts: { allowPrivate?: boolean; timeoutMs?: number } = {}): Promise<UploadRecord> {
        let url: URL;
        try { url = new URL(rawUrl); } catch { throw new ApiError(400, 'VALIDATION_ERROR', 'URL không hợp lệ'); }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
            throw new ApiError(400, 'VALIDATION_ERROR', tr('Chỉ nhận URL http/https'));
        }
        let r: GuardedStream;
        try {
            r = await guardedOpen(url.toString(), {
                allowPrivate: !!opts.allowPrivate,
                timeoutMs: opts.timeoutMs || 60_000,
                maxRedirects: 5,
                headers: { 'User-Agent': 'Deplao-API/1', Accept: '*/*' },
            });
        } catch (err) {
            throw mapFetchError(err);
        }
        try {
            if (r.status < 200 || r.status >= 300) {
                r.stream.resume();
                throw new ApiError(502, 'UPSTREAM_ERROR', tr('Tải URL thất bại: HTTP {{status}}', { status: r.status }));
            }
            const mime = String(r.headers['content-type'] || '').split(';')[0].trim();
            const fromHeader = filenameFromDisposition(r.headers['content-disposition'] as string | undefined);
            const fromPath = safeDecode(path.basename(new URL(r.url).pathname || '')) || 'file';
            const base = fromHeader || fromPath;
            const name = path.extname(base) ? base : `${base}${extForMime(mime)}`;
            return await this.saveStream(r.stream, name, mime, maxBytes, principalId);
        } catch (err) {
            throw mapFetchError(err);
        } finally {
            r.finish();
        }
    }

    get(id: string, principalId: string): UploadRecord {
        const rec = this.records.get(id);
        if (!rec || rec.expires_at < Date.now() || !fs.existsSync(rec.path)) {
            throw new ApiError(404, 'NOT_FOUND', tr('upload_id {{id}} không tồn tại hoặc đã hết hạn', { id }));
        }
        if (rec.principal_id !== principalId) {
            throw new ApiError(403, 'FORBIDDEN_SCOPE', tr('upload_id thuộc về key khác'));
        }
        return rec;
    }

    delete(id: string, principalId: string): boolean {
        const rec = this.records.get(id);
        if (!rec || rec.principal_id !== principalId) return false;
        this.records.delete(id);
        fs.promises.rm(path.dirname(rec.path), { recursive: true, force: true }).catch(() => {});
        return true;
    }

    cleanup(force = false): void {
        const now = Date.now();
        if (!force && now - this.lastCleanup < 3600_000) return;
        this.lastCleanup = now;
        for (const [id, rec] of this.records) {
            if (rec.expires_at < now) {
                this.records.delete(id);
                fs.promises.rm(path.dirname(rec.path), { recursive: true, force: true }).catch(() => {});
            }
        }
        // Orphan files from a previous session (the index is only in RAM).
        try {
            const dir = this.baseDirProvider();
            if (!fs.existsSync(dir)) return;
            for (const entry of fs.readdirSync(dir)) {
                if (this.records.has(entry)) continue;
                const full = path.join(dir, entry);
                try {
                    const st = fs.statSync(full);
                    if (now - st.mtimeMs > TTL_MS) fs.rmSync(full, { recursive: true, force: true });
                } catch { /* ignore */ }
            }
        } catch { /* ignore */ }
    }
}

function extForMime(mime: string): string {
    for (const [ext, m] of Object.entries(MIME_BY_EXT)) if (m === mime) return `.${ext}`;
    return '';
}

/** Splits out the first file part of multipart/form-data (enough for n8n, Make, curl -F). */
export function parseMultipartFile(buf: Buffer, contentType: string): { name: string; mime: string; data: Buffer; fields: Record<string, string> } | null {
    const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
    if (!m) return null;
    const boundary = Buffer.from(`--${(m[1] || m[2]).trim()}`);
    const fields: Record<string, string> = {};
    let file: { name: string; mime: string; data: Buffer } | null = null;
    let pos = buf.indexOf(boundary);
    while (pos >= 0) {
        const start = pos + boundary.length;
        if (buf.slice(start, start + 2).toString() === '--') break;
        const headerEnd = buf.indexOf(Buffer.from('\r\n\r\n'), start);
        if (headerEnd < 0) break;
        const headers = buf.slice(start, headerEnd).toString('utf8');
        const next = buf.indexOf(boundary, headerEnd + 4);
        if (next < 0) break;
        let body = buf.slice(headerEnd + 4, next);
        if (body.slice(-2).toString() === '\r\n') body = body.slice(0, -2);
        const dispLine = /content-disposition:([^\r\n]*)/i.exec(headers)?.[1] || '';
        // Anchor after the start of a line or a ";" so that "filename=" is not mistaken for "name=".
        const fieldName = /(?:^|;)\s*name="([^"]*)"/i.exec(dispLine)?.[1];
        const fileName = /(?:^|;)\s*filename\*?="?([^";]*)"?/i.exec(dispLine)?.[1];
        const typeMatch = /content-type:\s*([^\r\n]+)/i.exec(headers);
        if (fieldName !== undefined) {
            if (fileName !== undefined && !file) {
                let decoded = fileName;
                if (/^utf-8''/i.test(decoded)) {
                    try { decoded = decodeURIComponent(decoded.replace(/^utf-8''/i, '')); } catch { /* keep as is */ }
                }
                file = { name: decoded || 'file', mime: typeMatch ? typeMatch[1].trim() : '', data: body };
            } else if (fileName === undefined) {
                fields[fieldName] = body.toString('utf8');
            }
        }
        pos = next;
    }
    return file ? { ...file, fields } : null;
}
