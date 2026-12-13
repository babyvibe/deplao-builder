/**
 * Image files of conversation notes (crm_notes.attachments): written to media/<account>/notes/, removed with the note or
 * when an edit drops them. Only files in that folder are ever deleted: on an employee machine a note can point to a file
 * uploaded elsewhere under media/, which is not the note's own.
 */
import * as fs from 'fs';
import * as path from 'path';
import imageSize from 'image-size';
import FileStorageService from '../file/FileStorageService';
import Logger from '../../utils/Logger';
import {
    normalizeNoteImagePath, noteImages, parseNoteAttachments, type NoteAttachment, type NoteImageAttachment,
} from '../../shared/crm/noteAttachments';

/** Largest image a note accepts (a pasted 4K screenshot is a few MB). */
export const NOTE_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

/** Account id as a folder name: what the media folder already uses (digits, letters, "_", "-", "."), never "." / "..". */
export function isSafeAccountSegment(value: unknown): value is string {
    return typeof value === 'string' && /^[\w.-]{1,100}$/.test(value) && !/^\.+$/.test(value);
}

function ascii(buf: Uint8Array, start: number, length: number): string {
    return String.fromCharCode(...Array.from(buf.subarray(start, start + length)));
}

/** Image type from the first bytes (what Chromium can show); null for anything else. */
export function detectNoteImageType(buf: Uint8Array): { ext: string; mime: string } | null {
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
    if (buf.length >= 8 && buf[0] === 0x89 && ascii(buf, 1, 3) === 'PNG') return { ext: 'png', mime: 'image/png' };
    if (buf.length >= 6 && ascii(buf, 0, 4) === 'GIF8') return { ext: 'gif', mime: 'image/gif' };
    if (buf.length >= 12 && ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 4) === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
    if (buf.length >= 12 && ascii(buf, 4, 4) === 'ftyp' && /^avi[fs]$/.test(ascii(buf, 8, 4))) return { ext: 'avif', mime: 'image/avif' };
    if (buf.length >= 26 && ascii(buf, 0, 2) === 'BM') return { ext: 'bmp', mime: 'image/bmp' };
    return null;
}

/** A path the UI sent (relative "media/…", or an absolute path on this machine such as an employee upload) → stored form. */
export function toNoteStoredPath(value: unknown): string {
    if (typeof value !== 'string' || !value.trim()) return '';
    let filePath = value.trim();
    if (path.isAbsolute(filePath) || /^[a-z]:[\\/]/i.test(filePath)) filePath = FileStorageService.toRelativePath(filePath);
    return normalizeNoteImagePath(filePath);
}

/**
 * Attachments as the UI / API sent them (array or JSON) → what is stored: image paths relative to the data folder and inside
 * the note account's own media folder (media/<account>/…: its note images, or an employee upload for that account), invalid
 * items dropped.
 */
export function prepareNoteAttachments(raw: unknown, ownerZaloId: string): NoteAttachment[] {
    let list: unknown = raw;
    if (typeof raw === 'string') {
        if (!raw.trim()) return [];
        try { list = JSON.parse(raw); } catch { return []; }
    }
    if (!Array.isArray(list) || !isSafeAccountSegment(ownerZaloId)) return [];
    const accountPrefix = `media/${ownerZaloId}/`;
    return parseNoteAttachments(list.map((item) => {
        if (!item || typeof item !== 'object' || (item as any).type !== 'image') return item;
        const stored = toNoteStoredPath((item as any).path);
        return { ...item, path: stored.startsWith(accountPrefix) ? stored : '' };
    }));
}

/** Whether a stored image path is a file this account's notes own (media/<account>/notes/…). */
export function isOwnNoteImagePath(storedPath: string, ownerZaloId: string): boolean {
    const normalized = normalizeNoteImagePath(storedPath);
    return !!normalized && isSafeAccountSegment(ownerZaloId) && normalized.startsWith(`media/${ownerZaloId}/notes/`);
}

/** Deletes the note's own image files, except the paths in `keep` (still used after an edit). */
export function deleteNoteImageFiles(attachments: readonly NoteAttachment[], ownerZaloId: string, keep: ReadonlySet<string> = new Set()): void {
    for (const image of noteImages(attachments)) {
        if (keep.has(image.path) || !isOwnNoteImagePath(image.path, ownerZaloId)) continue;
        const absolute = FileStorageService.resolveAbsolutePath(image.path);
        fs.promises.unlink(absolute).catch((err: any) => {
            if (err?.code !== 'ENOENT') Logger.warn(`[noteImages] could not delete ${image.path}: ${err?.message || err}`);
        });
    }
}

function cleanName(name: unknown): string {
    if (typeof name !== 'string') return '';
    return name.replace(/[\\/\0]/g, '_').trim().slice(0, 200);
}

export type SaveNoteImageResult = { success: true; attachment: NoteImageAttachment } | { success: false; error: string };

/**
 * Writes an image for a note from its bytes (pasted, dropped, picked, or read from a chat message by the UI) and returns the
 * attachment to store with the note. The note itself is saved afterwards (crm:saveNote).
 */
export async function saveNoteImage(params: { zaloId?: unknown; base64?: unknown; name?: unknown }): Promise<SaveNoteImageResult> {
    if (!isSafeAccountSegment(params.zaloId)) return { success: false, error: 'Invalid account' };
    if (typeof params.base64 !== 'string' || !params.base64) return { success: false, error: 'No image data' };
    const base64 = params.base64.replace(/^data:[^,]*,/, '');
    if (base64.length > Math.ceil(NOTE_IMAGE_MAX_BYTES / 3) * 4 + 4) return { success: false, error: 'IMAGE_TOO_LARGE' };
    const buffer = Buffer.from(base64, 'base64');
    if (!buffer.length) return { success: false, error: 'No image data' };
    if (buffer.length > NOTE_IMAGE_MAX_BYTES) return { success: false, error: 'IMAGE_TOO_LARGE' };
    const type = detectNoteImageType(buffer);
    if (!type) return { success: false, error: 'NOT_AN_IMAGE' };
    const storedPath = await FileStorageService.saveNoteImage(params.zaloId, buffer, type.ext);
    const attachment: NoteImageAttachment = { type: 'image', path: storedPath, size: buffer.length, mime: type.mime };
    const name = cleanName(params.name);
    if (name) attachment.name = name;
    try {
        const dims = imageSize(buffer);
        if (dims.width && dims.height) {
            // EXIF orientation 5-8 swaps the sides as shown
            const swap = (dims.orientation ?? 1) >= 5;
            attachment.width = swap ? dims.height : dims.width;
            attachment.height = swap ? dims.width : dims.height;
        }
    } catch { /* size is optional */ }
    return { success: true, attachment };
}
