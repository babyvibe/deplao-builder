/**
 * messages.ts: one message of a conversation as a line for the agent, plus the same facts as JSON.
 *
 *   [09:12] Nguyen A: Shop con hoa hong do khong? (id=1234)
 *   [09:13] me: [photo, id=1235, index=0]
 *   [09:14] Nguyen A: [file bao-gia.pdf 1.2 MB] (id=1236)
 *   [09:20] Nguyen A: [missed voice call] (id=1237)
 *
 * The input is a message as the API returns it (routes/common.ts mapMessage, already free of file paths). Names, text and
 * quotes are untrusted: the caller puts the lines inside an untrusted_content block.
 */
import { MESSAGE_CARD_KINDS, messageCard, type MessageCard, type MessageCardKind } from '../../../shared/chat/messageCard';
import { publicMessage } from '../../api/routes/common';
import { cardText } from './cards';
import { clipMessage, collapse, indentContinuation, preview, shortName } from './truncate';
import { formatLocalClock, formatLocalTime, toEpochMs, type TimeFormat } from './time';

export type AttachmentKind = 'photo' | 'video' | 'file' | 'voice' | 'sticker' | 'link' | 'other';
export type MessageKind = AttachmentKind | MessageCardKind | 'text' | 'recalled' | 'system';

/** Every kind of message a tool can answer with (the output schema of get_conversation). */
export const MESSAGE_KINDS = [
    'text', 'photo', 'video', 'file', 'voice', 'sticker', 'other', 'recalled', 'system', ...MESSAGE_CARD_KINDS,
] as const satisfies readonly MessageKind[];

export interface PresentedAttachment {
    index: number;
    kind: AttachmentKind;
    name?: string;
    size_bytes?: number;
    mime_type?: string;
}

export interface PresentedMessage {
    message_id: string;
    timestamp: number;
    time: string;
    sender: string;
    sender_id?: string;
    is_self: boolean;
    /** Name of the AI agent connection that sent this message of the owner; absent when a person or another tool sent it. */
    sent_by_agent?: string;
    kind: MessageKind;
    text: string;
    attachments: PresentedAttachment[];
    edited?: boolean;
    topic_id?: string;
    reply_to?: { sender: string; text: string };
    reactions?: Array<{ emoji: string; count: number }>;
    status?: string;
}

export interface MessageFormatOptions {
    detailed: boolean;
    /** The other person of a 1-1 chat: the sender name of their messages when the row has none. */
    peerName: string;
    isGroup: boolean;
    tz?: TimeFormat;
    /** Per-conversation marks of the other side (contacts.peer_*_ts), for delivered / seen of my own messages. */
    peerDeliveredTs?: number;
    peerReadTs?: number;
}

const IMAGE_TYPES = new Set(['photo', 'image', 'chat.photo', 'chat.doodle', 'chat.gif', 'gif', 'animated_image', 'sticker.animated_image']);
const VIDEO_TYPES = new Set(['video', 'chat.video.msg', 'chat.video', 'video_note']);
const FILE_TYPES = new Set(['file', 'share.file', 'document']);
const VOICE_TYPES = new Set(['chat.voice', 'voice', 'audio']);
const STICKER_TYPES = new Set(['chat.sticker', 'sticker', 'fb.sticker']);
const RECALL_TYPES = new Set(['chat.undo', 'recalled']);
const LINK_TYPE = /^(?:chat\.recommend|chat\.link|fb\.template|ig\.share|share|link)/;
/** Types that hold what a person typed. Any other type with words of its own is labelled, so nobody seems to have typed them. */
const TYPED_TYPES = new Set(['', 'text', 'webchat', 'message', 'chat.message']);

function kindOfType(type: string): AttachmentKind | null {
    const t = type.toLowerCase();
    if (IMAGE_TYPES.has(t)) return 'photo';
    if (VIDEO_TYPES.has(t)) return 'video';
    if (FILE_TYPES.has(t)) return 'file';
    if (VOICE_TYPES.has(t)) return 'voice';
    if (STICKER_TYPES.has(t)) return 'sticker';
    if (LINK_TYPE.test(t)) return 'link';
    return null;
}

/** 1.2 MB, 35 KB, 900 B */
export function formatBytes(bytes: number): string {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return '';
    if (n < 1024) return `${Math.round(n)} B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function jsonObject(raw: unknown): Record<string, any> | null {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, any>;
    if (typeof raw !== 'string') return null;
    const text = raw.trim();
    if (!text.startsWith('{')) return null;
    try {
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/** Name and size of a file: Zalo keeps them in the content JSON, the other channels in the attachment. */
function fileInfo(msg: any, att: any): { name: string; size: number; mime?: string } {
    const content = jsonObject(msg?.content);
    let params: Record<string, any> = {};
    if (content) params = jsonObject(content.params) || {};
    const name = shortName(att?.name || att?.file_name || att?.fileName || att?.title || content?.title || '');
    const size = Number(att?.fileSize ?? att?.file_size ?? att?.size ?? params.fileSize ?? 0) || 0;
    const mime = typeof att?.mime_type === 'string' ? att.mime_type : typeof att?.mimeType === 'string' ? att.mimeType : undefined;
    return { name, size, ...(mime ? { mime } : {}) };
}

interface Described {
    kind: MessageKind;
    attachments: PresentedAttachment[];
    /** What was typed; for a card (call, contact, location...) what it holds, in words. */
    text: string;
}

/** The card the API put in the message; read from the row for a message of an older answer. */
function cardOf(msg: any): MessageCard | null {
    return msg?.card === undefined ? messageCard(msg) : msg.card;
}

/** What kind of message this is, which attachments it has (index = position for get_attachment) and its own words. */
export function describeMessage(msg: any, tz?: TimeFormat): Described {
    const type = String(msg?.msg_type || '');
    const text = typeof msg?.text === 'string' ? msg.text : '';

    if (msg?.is_recalled || RECALL_TYPES.has(type.toLowerCase())) return { kind: 'recalled', attachments: [], text: '' };
    if (type.toLowerCase() === 'system') return { kind: 'system', attachments: [], text };

    const raw: any[] = Array.isArray(msg?.attachments) ? msg.attachments : [];
    const attachments: PresentedAttachment[] = [];
    raw.forEach((att, position) => {
        if (!att || typeof att !== 'object') return;
        const kind = kindOfType(String(att.type || ''));
        if (!kind || kind === 'link') return;
        const entry: PresentedAttachment = { index: position, kind };
        if (kind === 'file') {
            const info = fileInfo(msg, att);
            if (info.name) entry.name = info.name;
            if (info.size > 0) entry.size_bytes = info.size;
            if (info.mime) entry.mime_type = info.mime;
        } else if (typeof att.mime_type === 'string') {
            entry.mime_type = att.mime_type;
        }
        attachments.push(entry);
    });

    if (attachments.length > 0) {
        const first = attachments[0];
        // A file message's own text is its name (sometimes after a paperclip): not a caption.
        const caption = first.kind === 'file' && first.name && collapse(text).endsWith(first.name) ? '' : text;
        return { kind: first.kind, attachments, text: caption };
    }

    const card = cardOf(msg);
    if (card) return { kind: card.kind, attachments: [], text: cardText(card, text, tz) };

    const own = kindOfType(type);
    if (own && own !== 'link') {
        const entry: PresentedAttachment = { index: 0, kind: own };
        if (own === 'file') {
            const info = fileInfo(msg, null);
            if (info.name) entry.name = info.name;
            if (info.size > 0) entry.size_bytes = info.size;
            return { kind: 'file', attachments: [entry], text: '' };
        }
        return { kind: own, attachments: own === 'sticker' ? [] : [entry], text: own === 'sticker' ? '' : text };
    }
    if (own === 'link') return { kind: 'link', attachments: [], text };
    return { kind: TYPED_TYPES.has(type.toLowerCase()) ? 'text' : 'other', attachments: [], text };
}

function typeLabel(type: string): string {
    const label = type.replace(/^(?:chat|telegram|deplao|fb|ig)\./, '').replace(/[._]+/g, ' ').trim();
    return label || 'message';
}

function tagOf(att: PresentedAttachment, messageId: string, multiple: boolean): { tag: string; hasId: boolean } {
    const where = multiple ? `, index=${att.index}` : '';
    switch (att.kind) {
        case 'photo': return { tag: `[photo, id=${messageId}, index=${att.index}]`, hasId: true };
        case 'video': return { tag: `[video, id=${messageId}, index=${att.index}]`, hasId: true };
        case 'voice': return { tag: `[voice message, id=${messageId}, index=${att.index}]`, hasId: true };
        case 'file': {
            const parts = ['file', att.name || 'file'];
            if (att.size_bytes) parts.push(formatBytes(att.size_bytes));
            return { tag: `[${parts.join(' ')}${where}]`, hasId: false };
        }
        case 'sticker': return { tag: '[sticker]', hasId: false };
        default: return { tag: `[attachment${where}]`, hasId: false };
    }
}

export function senderLabel(msg: any, opts: Pick<MessageFormatOptions, 'peerName' | 'isGroup'>): string {
    if (msg?.is_self) return 'me';
    const name = shortName(msg?.sender_name);
    if (name) return name;
    if (!opts.isGroup && opts.peerName) return opts.peerName;
    return collapse(msg?.sender_id) || 'unknown';
}

function quoteView(quote: any): { sender: string; text: string } | null {
    if (!quote || typeof quote !== 'object') return null;
    const sender = shortName(quote.fromD || quote.sender_name || quote.senderName || quote.from_name || quote.name || '');
    let text: unknown = quote.msg ?? quote.text ?? quote.content ?? quote.title ?? '';
    if (typeof text === 'string') {
        const inner = jsonObject(text);
        if (inner) text = inner.msg ?? inner.title ?? inner.text ?? '';
    }
    const line = typeof text === 'string' ? preview(text) : '';
    return { sender, text: line || '[attachment]' };
}

function reactionList(reactions: any): Array<{ emoji: string; count: number }> {
    const emoji = reactions && typeof reactions === 'object' ? reactions.emoji : null;
    if (!emoji || typeof emoji !== 'object') return [];
    return Object.entries(emoji as Record<string, any>)
        .map(([key, value]) => ({ emoji: String(key).slice(0, 16), count: Number(value?.total) || 1 }))
        .filter(item => item.count > 0)
        .sort((a, b) => b.count - a.count)
        .slice(0, 8);
}

/** sending / failed from the row itself; sent / delivered / seen from the conversation's marks of the other side. */
function deliveryStatus(msg: any, opts: MessageFormatOptions): string | undefined {
    if (!msg?.is_self) return undefined;
    const raw = String(msg?.status || '').toLowerCase();
    if (raw === 'sending' || raw === 'failed') return raw;
    const ts = toEpochMs(msg?.timestamp);
    const read = Number(opts.peerReadTs) || 0;
    const delivered = Number(opts.peerDeliveredTs) || 0;
    if (!ts || (!read && !delivered)) return undefined;
    if (read && ts <= read) return 'seen';
    if (delivered && ts <= delivered) return 'delivered';
    return 'sent';
}

export interface FormattedMessage {
    /** The line (several when the message has several lines or detail lines), starting with [hh:mm]. */
    line: string;
    view: PresentedMessage;
    /** Day of the message in local time, for the separators of a conversation. */
    timestamp: number;
    /** The line mentions at least one attachment the agent can open with get_attachment. */
    hasOpenableAttachment: boolean;
}

export function formatMessage(raw: any, opts: MessageFormatOptions): FormattedMessage {
    // The route already did this; doing it again here keeps a message from a future route free of machine paths too.
    const msg = publicMessage(raw);
    const messageId = String(msg?.msg_id ?? '');
    const timestamp = toEpochMs(msg?.timestamp);
    const sender = senderLabel(msg, opts);
    const agent = msg?.is_self ? shortName(msg?.sent_by_agent) : '';
    const described = describeMessage(msg, opts.tz);
    const clipped = clipMessage(described.text);
    const multiple = described.attachments.length > 1;

    const tags: string[] = [];
    let hasId = false;
    let openable = false;
    for (const att of described.attachments) {
        const { tag, hasId: tagHasId } = tagOf(att, messageId, multiple);
        tags.push(tag);
        hasId = hasId || tagHasId;
        if (att.kind === 'photo' || att.kind === 'video' || att.kind === 'voice' || att.kind === 'file') openable = true;
    }

    let body: string;
    switch (described.kind) {
        case 'recalled':
            body = '[message recalled]';
            break;
        case 'system':
            body = `[system] ${collapse(described.text) || 'notice'}`;
            break;
        case 'other':
            body = `[${typeLabel(String(msg?.msg_type || ''))}] ${clipped.text}`.trimEnd();
            break;
        case 'link':
        case 'template':
            body = `[${described.kind}] ${clipped.text}`.trimEnd();
            break;
        case 'call':
        case 'call_recording':
        case 'contact':
        case 'bank_account':
        case 'location':
        case 'poll':
        case 'news':
        case 'notice':
        case 'reminder':
        case 'event':
            // Nobody typed these: the brackets say so.
            body = `[${collapse(clipped.text)}]`;
            break;
        default: {
            const parts = [...tags];
            // A sticker of Zalo has no attachment entry: the kind alone says what it is.
            if (described.kind === 'sticker' && tags.length === 0) parts.push('[sticker]');
            if (clipped.text) parts.push(clipped.text);
            body = parts.join(' ') || '[empty message]';
        }
    }
    if (msg?.is_edited && described.kind !== 'recalled') body += ' (edited)';

    const clock = formatLocalClock(timestamp, opts.tz);
    const prefix = described.kind === 'system' ? `[${clock}] ` : `[${clock}] ${sender}${agent ? ' (AI agent)' : ''}: `;
    let line = `${prefix}${indentContinuation(body)}${hasId ? '' : ` (id=${messageId})`}`;

    const view: PresentedMessage = {
        message_id: messageId,
        timestamp,
        time: formatLocalTime(timestamp, opts.tz),
        sender,
        is_self: !!msg?.is_self,
        ...(agent ? { sent_by_agent: agent } : {}),
        kind: described.kind,
        text: described.kind === 'system' ? collapse(described.text) : clipped.text,
        attachments: described.attachments,
    };
    if (msg?.is_edited) view.edited = true;

    if (opts.detailed) {
        const meta: string[] = [];
        const quote = quoteView(msg?.quote);
        if (quote) {
            view.reply_to = quote;
            meta.push(`reply to ${quote.sender || 'a message'}: "${quote.text}"`);
        }
        const reactions = reactionList(msg?.reactions);
        if (reactions.length > 0) {
            view.reactions = reactions;
            meta.push(`reactions: ${reactions.map(r => `${r.emoji}x${r.count}`).join(' ')}`);
        }
        const status = deliveryStatus(msg, opts);
        if (status) {
            view.status = status;
            meta.push(`status: ${status}`);
        }
        if (!msg?.is_self && msg?.sender_id) {
            view.sender_id = String(msg.sender_id);
            if (opts.isGroup) meta.push(`sender_id=${msg.sender_id}`);
        }
        if (msg?.topic_id) {
            view.topic_id = String(msg.topic_id);
            meta.push(`topic_id=${msg.topic_id}`);
        }
        if (meta.length > 0) line += `\n    ${meta.join(' | ')}`;
    }

    return { line, view, timestamp, hasOpenableAttachment: openable };
}
