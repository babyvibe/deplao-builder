/**
 * conversations.ts: one conversation of the list as a line for the agent, plus the same facts as JSON.
 *
 *   Nguyen A · Zalo · Shop Hoa · 1-1 · 3 unread · last from them · 2026-12-19 09:12 (+07:00) · labels: VIP · "Shop con hoa khong?" · thread_id=123 · account_id=8436
 *
 * Names and previews are untrusted: the caller puts the lines inside an untrusted_content block.
 */
import { collapse, preview, shortName } from './truncate';
import { formatLocalTime, toEpochMs, type TimeFormat } from './time';

/** Readable channel name for the agent. */
export function channelName(channel: string | null | undefined): string {
    switch (String(channel || '')) {
        case 'zalo': return 'Zalo';
        case 'facebook': return 'Facebook Messenger';
        case 'telegram_user': return 'Telegram';
        case 'telegram_bot': return 'Telegram bot';
        case 'whatsapp': return 'WhatsApp';
        case 'instagram': return 'Instagram';
        default: return String(channel || 'unknown channel');
    }
}

export interface PresentedConversation {
    account_id: string;
    account_name: string;
    channel: string;
    thread_id: string;
    name: string;
    alias?: string;
    type: 'user' | 'group';
    unread_count: number;
    /** Who wrote the newest message. Absent when Deplao does not know (no messages, or an older row). */
    last_sender?: 'them' | 'me';
    last_message_time: number;
    last_message_at: string;
    preview: string;
    labels: string[];
    phone?: string;
    muted?: boolean;
}

export interface ConversationContext {
    accountName: string;
    labels: string[];
    tz?: TimeFormat;
}

/** A row of listConversations (routes/chat.ts, with is_replied) as the agent sees it. */
export function presentConversation(row: any, ctx: ConversationContext): PresentedConversation {
    const name = shortName(row?.display_name) || shortName(row?.alias) || String(row?.thread_id ?? '');
    const time = toEpochMs(row?.last_message_time);
    const out: PresentedConversation = {
        account_id: String(row?.account_id ?? ''),
        account_name: ctx.accountName,
        channel: String(row?.channel || 'zalo'),
        thread_id: String(row?.thread_id ?? ''),
        name,
        type: row?.type === 'group' ? 'group' : 'user',
        unread_count: Number(row?.unread_count) || 0,
        last_message_time: time,
        last_message_at: formatLocalTime(time, ctx.tz),
        preview: preview(row?.last_message),
        labels: ctx.labels,
    };
    const alias = shortName(row?.alias);
    if (alias && alias !== name) out.alias = alias;
    // is_replied: false = the other person wrote last and nobody answered, true = we answered (or marked it answered).
    if (row?.is_replied === false) out.last_sender = 'them';
    else if (row?.is_replied === true) out.last_sender = 'me';
    const phone = collapse(row?.phone);
    if (phone) out.phone = phone;
    if (row?.is_muted) out.muted = true;
    return out;
}

export function formatConversationLine(c: PresentedConversation, opts: { showAccount: boolean }): string {
    const parts: string[] = [c.alias ? `${c.name} (alias: ${c.alias})` : c.name, channelName(c.channel)];
    if (opts.showAccount && c.account_name) parts.push(c.account_name);
    parts.push(c.type === 'group' ? 'group' : '1-1');
    if (c.unread_count > 0) parts.push(`${c.unread_count} unread`);
    if (c.last_sender) parts.push(`last from ${c.last_sender}`);
    if (c.last_message_time > 0) parts.push(c.last_message_at);
    if (c.muted) parts.push('muted');
    if (c.labels.length > 0) parts.push(`labels: ${c.labels.join(', ')}`);
    if (c.preview) parts.push(`"${c.preview}"`);
    parts.push(`thread_id=${c.thread_id}`, `account_id=${c.account_id}`);
    return parts.join(' \u00b7 ');
}
