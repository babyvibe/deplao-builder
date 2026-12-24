/**
 * savedFiles.ts: the files a shop keeps ready in Deplao (docs/mcp/tools.md §3.2, §3.3): the media library (price lists, product
 * pictures, documents) and the pictures / videos of saved quick replies.
 *
 * list_quick_replies gives each of them a file_id; send_message and get_attachment take it back. An id only names a row (a
 * library item, or the n-th file of a quick reply). The agent never sees or passes a path on this machine, and the row is read
 * again through the API whenever the id is used, so the account limits of the connection and anything deleted or switched off
 * in the meantime count.
 */
import { toZaloJpgUrl } from '../../../utils/zalo/zaloImageUrl';
import type { QuickReplyFileRef } from '../contracts';

export type SavedFileKind = 'image' | 'video' | 'audio' | 'file';

export type SavedFileRef =
    | { library: string }
    | { quickReply: QuickReplyFileRef };

const LIBRARY_ID = /^lib:([\w-]{1,100})$/;
const QUICK_REPLY_ID = /^(z?qr):(\d{1,15}):(\d{1,3}):(\S{1,200})$/;

export function libraryFileId(uuid: string): string {
    return `lib:${uuid}`;
}

/** The account goes last: it is the only part whose characters differ per channel. */
export function quickReplyFileId(ref: QuickReplyFileRef): string {
    return `${ref.onZalo ? 'zqr' : 'qr'}:${ref.replyId}:${ref.index}:${ref.accountId}`;
}

/** What a file_id names, or null for anything list_quick_replies never gave out. */
export function parseFileId(value: string): SavedFileRef | null {
    const text = String(value ?? '').trim();
    const library = LIBRARY_ID.exec(text);
    if (library) return { library: library[1] };
    const reply = QUICK_REPLY_ID.exec(text);
    if (!reply) return null;
    return { quickReply: { onZalo: reply[1] === 'zqr', replyId: Number(reply[2]), index: Number(reply[3]), accountId: reply[4] } };
}

export interface QuickReplyFile {
    index: number;
    name: string;
    kind: 'image' | 'video';
    /** Internal: where the bytes are. Never part of a tool result. */
    source: { path: string } | { url: string };
}

/**
 * The files of one quick reply, in every shape the API gives them: files picked on this machine (`media` of listQuickMessages:
 * { localFiles: [{ path, type }] }), and pictures on Zalo's server (`media` of a quick reply that was copied from Zalo:
 * { items: [{ hdUrl, ... }] }, or `images` of listZaloQuickMessages: [{ url }]). `index` is the position in the stored list, so it
 * stays the same when a neighbour cannot be used.
 */
export function quickReplyFiles(media: unknown): QuickReplyFile[] {
    const holder = (media && typeof media === 'object' ? media : {}) as { localFiles?: unknown; items?: unknown };
    const out: QuickReplyFile[] = [];

    (Array.isArray(holder.localFiles) ? holder.localFiles : []).forEach((file: any, index: number) => {
        const path = typeof file?.path === 'string' ? file.path.trim() : '';
        if (path) out.push({ index, name: path.split(/[\\/]/).pop() || 'file', kind: file.type === 'video' ? 'video' : 'image', source: { path } });
    });
    if (out.length > 0) return out;

    const pictures: any[] = Array.isArray(media) ? media : Array.isArray(holder.items) ? holder.items : [];
    pictures.forEach((picture, index) => {
        const url = [picture?.url, picture?.hdUrl, picture?.rawUrl, picture?.normalUrl, picture?.thumbUrl]
            .find(candidate => typeof candidate === 'string' && /^https:\/\//i.test(candidate));
        if (url) out.push({ index, name: `picture-${index + 1}.jpg`, kind: 'image', source: { url: toZaloJpgUrl(url) } });
    });
    return out;
}

/**
 * What a file really holds, from its first bytes: a picture or a video, null for anything else. The path of a quick reply file
 * comes from a stored row, and a file that is neither (a document, a database, a key) must never leave the machine through it.
 */
export function sniffMedia(head: Uint8Array): { kind: 'image' | 'video'; mime: string } | null {
    const text = (start: number, length: number): string => String.fromCharCode(...Array.from(head.subarray(start, start + length)));
    if (head.length < 12) return null;
    if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return { kind: 'image', mime: 'image/jpeg' };
    if (head[0] === 0x89 && text(1, 3) === 'PNG') return { kind: 'image', mime: 'image/png' };
    if (text(0, 4) === 'GIF8') return { kind: 'image', mime: 'image/gif' };
    if (text(0, 4) === 'RIFF' && text(8, 4) === 'WEBP') return { kind: 'image', mime: 'image/webp' };
    if (text(0, 4) === 'RIFF' && text(8, 4) === 'AVI ') return { kind: 'video', mime: 'video/x-msvideo' };
    if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return { kind: 'video', mime: 'video/webm' };
    if (text(4, 4) === 'ftyp') {
        const brand = text(8, 4);
        if (/^avi[fs]$/.test(brand)) return { kind: 'image', mime: 'image/avif' };
        if (/^(?:hei[cxms]|hev[cx]|mif1|msf1)$/.test(brand)) return { kind: 'image', mime: 'image/heic' };
        if (brand === 'qt  ') return { kind: 'video', mime: 'video/quicktime' };
        return { kind: 'video', mime: 'video/mp4' };
    }
    // Older QuickTime files start with one of their boxes instead of 'ftyp'
    if (/^(?:moov|mdat|wide)$/.test(text(4, 4))) return { kind: 'video', mime: 'video/quicktime' };
    return null;
}
