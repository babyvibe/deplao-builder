/**
 * Pure helpers of the WhatsApp chat window: read the stored message shape (services/whatsapp/ingest/waMessageMap.ts) and
 * decide how a message is drawn, plus the real WhatsApp limits of the message actions. No React here (tests import it).
 */

import { tr } from '../../../../shared/i18n';

/** Text edit window of WhatsApp. */
export const WA_EDIT_WINDOW_MS = 15 * 60 * 1000;
/** "Delete for everyone" window for your own messages. */
export const WA_REVOKE_WINDOW_MS = 48 * 60 * 60 * 1000;
/** Longest text WhatsApp accepts in one message. */
export const WA_TEXT_LIMIT = 65536;

export interface WaMediaItem {
  type?: string;
  mimetype?: string;
  name?: string;
  fileName?: string;
  size?: number;
  width?: number;
  height?: number;
  duration?: number;
  waveform?: string;
  thumbnail?: string;
  animated?: boolean;
  mediaRef?: unknown;
}

export interface WaPollAnswerView { text: string; option: string; voters: number; chosen: boolean }
export interface WaPollView {
  id: string;
  question: string;
  multiple_choice: boolean;
  selectable_count: number;
  total_voters: number;
  answers: WaPollAnswerView[];
}

export interface WaMetaView {
  type: 'wa';
  quote?: { id: string; sender?: string; text?: string };
  mentions?: string[];
  mentionAll?: boolean;
  forwarded?: boolean;
  viewOnce?: boolean;
  ephemeral?: boolean;
  expirationSec?: number;
  expiresAt?: number;
  edited?: boolean;
  linkPreview?: { url: string; title?: string; description?: string; thumbnail?: string };
  location?: { latitude: number; longitude: number; name?: string; address?: string; url?: string; live?: boolean };
  contacts?: Array<{ displayName: string; vcard: string }>;
  event?: Record<string, any>;
  system?: { kind?: string; data?: Record<string, any> };
  /** Business message: title above the body, footer and buttons / list rows below. */
  template?: {
    kind?: string;
    title?: string;
    footer?: string;
    buttons?: Array<{ kind?: string; text: string; url?: string; phone?: string; code?: string }>;
    rows?: Array<{ title: string; description?: string; section?: string }>;
  };
  newsletter?: { serverId: number; views?: number; reactions?: Record<string, number> };
  unsupported?: string;
}

/** The attachments column as an array (JSON string or already parsed). */
export function parseWaAttachments(raw: unknown): any[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function getWaMeta(msg: { attachments?: unknown }): WaMetaView | null {
  const found = parseWaAttachments(msg?.attachments).find((a) => a && a.type === 'wa');
  return (found as WaMetaView) || null;
}

export function getWaPoll(msg: { attachments?: unknown }): WaPollView | null {
  const found = parseWaAttachments(msg?.attachments).find((a) => a && a.type === 'poll');
  if (!found) return null;
  return {
    id: String(found.id || ''),
    question: String(found.question || ''),
    multiple_choice: found.multiple_choice !== false,
    selectable_count: Number(found.selectable_count) || 0,
    total_voters: Number(found.total_voters) || 0,
    answers: (Array.isArray(found.answers) ? found.answers : []).map((a: any) => ({
      text: String(a?.text ?? ''), option: String(a?.option ?? a?.text ?? ''), voters: Number(a?.voters) || 0, chosen: !!a?.chosen,
    })),
  };
}

export function getWaMedia(msg: { attachments?: unknown }): WaMediaItem | null {
  const found = parseWaAttachments(msg?.attachments).find((a) => a && a.mediaRef);
  return (found as WaMediaItem) || null;
}

/** Kinds that have their own WhatsApp bubble (the shared bubbles cannot draw them). null = the shared path draws it. */
export type WaBubbleKind = 'poll' | 'location' | 'contact' | 'event' | 'unavailable' | 'unsupported' | 'viewOnce' | 'decorated';

const OWN_TYPES: Record<string, WaBubbleKind> = {
  poll: 'poll', location: 'location', contact: 'contact', event: 'event', unavailable: 'unavailable', unsupported: 'unsupported',
};
const MEDIA_TYPES = new Set(['image', 'video', 'gif', 'voice', 'audio', 'sticker']);

export function waBubbleKind(msg: { channel?: string; msg_type?: string; attachments?: unknown; is_recalled?: unknown }): WaBubbleKind | null {
  if (!msg || msg.channel !== 'whatsapp') return null;
  const type = String(msg.msg_type || '');
  if (OWN_TYPES[type]) return OWN_TYPES[type];
  const meta = getWaMeta(msg);
  if (meta?.viewOnce && MEDIA_TYPES.has(type)) return 'viewOnce';
  if (type === 'text' && meta && (meta.forwarded || meta.linkPreview || meta.expiresAt || meta.newsletter || meta.template)) return 'decorated';
  return null;
}

/**
 * Footer, list rows and buttons of a business message whose header is a photo / video / file: the media bubble draws the
 * picture and caption, these go right under it. Null for text messages (their bubble shows the template itself) and other channels.
 */
export function waMediaTemplate(msg: { channel?: string; msg_type?: string; attachments?: unknown; is_recalled?: unknown }): WaMetaView['template'] | null {
  if (!msg || msg.channel !== 'whatsapp' || msg.is_recalled === 1) return null;
  const type = String(msg.msg_type || '');
  if (type === 'text' || OWN_TYPES[type]) return null;
  const tpl = getWaMeta(msg)?.template;
  return tpl && (tpl.footer || tpl.buttons?.length || tpl.rows?.length) ? tpl : null;
}

/** Own text messages can be edited for 15 minutes after they were sent. */
export function canEditWaMessage(
  msg: { is_sent?: unknown; msg_type?: string; timestamp?: number | string | null; is_recalled?: unknown },
  now: number = Date.now(),
): boolean {
  if (!msg || !(msg.is_sent === 1 || msg.is_sent === true)) return false;
  if (msg.is_recalled === 1 || msg.is_recalled === true) return false;
  if (msg.msg_type && msg.msg_type !== 'text') return false;
  const sentAt = Number(msg.timestamp) || 0;
  return sentAt > 0 && now - sentAt <= WA_EDIT_WINDOW_MS && now >= sentAt - 60_000;
}

/**
 * "Delete for everyone": your own message within 48 hours; someone else's message only as a group admin
 * (admins can remove members' messages without the time limit).
 */
export function canRevokeWaMessage(
  msg: { is_sent?: unknown; timestamp?: number | string | null; is_recalled?: unknown; thread_type?: number },
  opts: { isGroupAdmin?: boolean; now?: number } = {},
): boolean {
  if (!msg || msg.is_recalled === 1 || msg.is_recalled === true) return false;
  const now = opts.now ?? Date.now();
  if (msg.is_sent === 1 || msg.is_sent === true) {
    const sentAt = Number(msg.timestamp) || 0;
    return sentAt > 0 && now - sentAt <= WA_REVOKE_WINDOW_MS;
  }
  return !!opts.isGroupAdmin && msg.thread_type === 1;
}

/** WhatsApp waveform (base64 of 0..100 bytes) as bar heights 0..1, resampled to `bars` bars. */
export function waWaveformBars(waveform: string | undefined, bars = 24): number[] | null {
  if (!waveform) return null;
  let bytes: number[] = [];
  try {
    const bin = typeof atob === 'function' ? atob(waveform) : Buffer.from(waveform, 'base64').toString('binary');
    bytes = Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  if (!bytes.length) return null;
  const out: number[] = [];
  for (let i = 0; i < bars; i++) {
    const from = Math.floor((i * bytes.length) / bars);
    const to = Math.max(from + 1, Math.floor(((i + 1) * bytes.length) / bars));
    let peak = 0;
    for (let j = from; j < to && j < bytes.length; j++) peak = Math.max(peak, bytes[j]);
    out.push(Math.min(1, peak / 100));
  }
  return out;
}

/** Browser link of a shared location (opened in the OS browser). */
export function waLocationUrl(loc: { latitude: number; longitude: number; url?: string }): string {
  if (loc.url && /^https?:\/\//i.test(loc.url)) return loc.url;
  return `https://www.google.com/maps?q=${loc.latitude},${loc.longitude}`;
}

/** Name + number of a vCard (TEL line); other lines are ignored. */
export function parseWaVCard(vcard: string): { name: string; phones: string[]; org: string } {
  const lines = String(vcard || '').split(/\r?\n/);
  const phones: string[] = [];
  let name = '';
  let org = '';
  for (const line of lines) {
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).split(';')[0].toUpperCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'FN' && !name) name = value;
    else if (key === 'ORG' && !org) org = value.replace(/;/g, ' ').trim();
    else if (key === 'TEL' && value) {
      const waid = /waid=(\d+)/i.exec(line.slice(0, idx));
      phones.push(waid ? `+${waid[1]}` : value);
    }
  }
  return { name, phones: [...new Set(phones)], org };
}

/** 0..1 share of a poll option. */
export function pollShare(voters: number, total: number): number {
  return total > 0 ? Math.max(0, Math.min(1, voters / total)) : 0;
}

/** The answers after one tap: single choice replaces, multiple choice toggles (limited by selectable_count when set). */
export function nextPollSelection(poll: Pick<WaPollView, 'multiple_choice' | 'selectable_count'>, current: string[], option: string): string[] {
  const has = current.includes(option);
  if (!poll.multiple_choice || poll.selectable_count === 1) return has ? [] : [option];
  if (has) return current.filter((o) => o !== option);
  if (poll.selectable_count > 1 && current.length >= poll.selectable_count) return current;
  return [...current, option];
}

/** WhatsApp channels (newsletters) and the Status feed cannot be written to from here; '' = a normal chat. */
export function waReadOnlyReason(threadId: string | null | undefined): string {
  const id = String(threadId || '');
  if (id.endsWith('@newsletter')) return tr('Kênh WhatsApp chỉ để đọc. Bạn theo dõi hoặc bỏ theo dõi ở thông tin kênh.');
  if (id === 'status@broadcast') return tr('Trạng thái chỉ để xem');
  return '';
}

export const isWaNewsletter = (threadId: string | null | undefined): boolean => String(threadId || '').endsWith('@newsletter');
export const isWaStatusThread = (threadId: string | null | undefined): boolean => String(threadId || '') === 'status@broadcast';
