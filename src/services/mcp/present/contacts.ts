/**
 * contacts.ts: people and groups of the CRM as lines for the agent, plus the same facts as JSON.
 *
 *   Nguyen A · Zalo · Shop Hoa · friend · phone 0901234567 · last message 2026-12-19 09:12 (+07:00) · contact_id=123 · account_id=8436
 *
 * Names, phone numbers and notes come from other people: the caller puts them inside an untrusted_content block.
 */
import { clipMessage, collapse, preview, shortName } from './truncate';
import { formatLocalTime, toEpochMs, type TimeFormat } from './time';
import { channelName } from './conversations';

export interface PresentedContact {
    account_id: string;
    account_name: string;
    channel: string;
    /** For a 1-1 chat the same value as thread_id. */
    contact_id: string;
    name: string;
    alias?: string;
    type: 'user' | 'group';
    is_friend?: boolean;
    phone?: string;
    last_message_time: number;
    last_message_at: string;
}

export function presentContact(row: any, ctx: { accountName: string; tz?: TimeFormat }): PresentedContact {
    const name = shortName(row?.display_name) || shortName(row?.alias) || String(row?.thread_id ?? '');
    const time = toEpochMs(row?.last_message_time);
    const out: PresentedContact = {
        account_id: String(row?.account_id ?? ''),
        account_name: ctx.accountName,
        channel: String(row?.channel || 'zalo'),
        contact_id: String(row?.thread_id ?? ''),
        name,
        type: row?.type === 'group' ? 'group' : 'user',
        last_message_time: time,
        last_message_at: formatLocalTime(time, ctx.tz),
    };
    const alias = shortName(row?.alias);
    if (alias && alias !== name) out.alias = alias;
    if (out.type === 'user') out.is_friend = !!row?.is_friend;
    const phone = collapse(row?.phone);
    if (phone) out.phone = phone;
    return out;
}

export function formatContactLine(c: PresentedContact, opts: { showAccount: boolean }): string {
    const parts: string[] = [c.alias ? `${c.name} (alias: ${c.alias})` : c.name, channelName(c.channel)];
    if (opts.showAccount && c.account_name) parts.push(c.account_name);
    if (c.type === 'group') parts.push('group');
    else parts.push(c.is_friend ? 'friend' : 'not a friend');
    if (c.phone) parts.push(`phone ${c.phone}`);
    if (c.last_message_time > 0) parts.push(`last message ${c.last_message_at}`);
    parts.push(`contact_id=${c.contact_id}`, `account_id=${c.account_id}`);
    return parts.join(' \u00b7 ');
}

export interface PresentedNote {
    id: string;
    at: number;
    time: string;
    text: string;
    /** Names of images and quoted messages attached to the note (never their files). */
    attachments: string[];
}

/** A CRM note (listCrmNotes / getCrmContact `notes`, already free of file paths). */
export function presentNote(note: any, tz?: TimeFormat): PresentedNote {
    const at = toEpochMs(note?.updated_at ?? note?.created_at);
    const attachments: string[] = [];
    for (const att of Array.isArray(note?.attachments) ? note.attachments : []) {
        if (!att || typeof att !== 'object') continue;
        if (att.type === 'image') attachments.push(`image${att.name ? ` ${shortName(att.name)}` : ''}`);
        else if (att.type === 'message') attachments.push(`quoted message${att.sender ? ` from ${shortName(att.sender)}` : ''}`);
    }
    return {
        id: String(note?.id ?? ''),
        at,
        time: formatLocalTime(at, tz),
        text: clipMessage(note?.content ?? '').text,
        attachments,
    };
}

export function formatNoteLine(n: PresentedNote): string {
    const extra = n.attachments.length > 0 ? ` [${n.attachments.join(', ')}]` : '';
    return `- ${n.time}: ${preview(n.text, 400)}${extra}`;
}
