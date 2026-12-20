/**
 * text.ts: cleaning of the strings that reach the approval card, the agent and the logs.
 *
 * Everything the service shows or returns passes through here. Message text is the one thing it does not touch (the person
 * must see the whole message) and the one thing nobody logs.
 */
import type { McpApprovalAttachmentView } from '../../../shared/mcp/types';

/** A card preview is a small image the tool already encoded; anything else (an http URL, a script) is dropped. */
const PREVIEW_RE = /^data:image\/(?:png|jpe?g|gif|webp);base64,/i;
const MAX_PREVIEW_CHARS = 512_000;

/** One line: control characters and runs of whitespace become one space, cut to `max`. */
export function oneLine(value: unknown, max: number): string {
    if (value === undefined || value === null) return '';
    return String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** The person's reason for declining, as the agent will read it. undefined when empty. */
export function cleanNote(value: unknown): string | undefined {
    const note = oneLine(value, 500);
    return note || undefined;
}

/** A failure message from the sender, safe to show: no file paths, one line, at most 300 characters. */
export function cleanError(err: unknown, max = 300): string {
    const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
    const noPaths = raw
        .replace(/[A-Za-z]:[\\/][^\s"'`)]*/g, '<path>')
        .replace(/(^|[\s("'`])\/(?:Users|home|var|tmp|opt|etc|usr|private|mnt|root)\/[^\s"'`)]*/g, '$1<path>');
    return oneLine(noPaths, max);
}

/** Card data of one attachment. The opaque payload is not part of it. */
export function toAttachmentView(att: unknown): McpApprovalAttachmentView {
    const a = (att && typeof att === 'object' ? att : {}) as Record<string, unknown>;
    const size = Number(a.size);
    const view: McpApprovalAttachmentView = {
        name: oneLine(a.name, 200) || 'attachment',
        mime: oneLine(a.mime, 100) || 'application/octet-stream',
        size: Number.isFinite(size) && size > 0 ? Math.floor(size) : 0,
    };
    const preview = a.previewDataUrl;
    if (typeof preview === 'string' && preview.length <= MAX_PREVIEW_CHARS && PREVIEW_RE.test(preview)) {
        view.previewDataUrl = preview;
    }
    return view;
}
