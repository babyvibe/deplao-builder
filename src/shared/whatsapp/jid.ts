/**
 * WhatsApp JIDs (pure, shared by main + renderer). Rules: docs/whatsapp/whatsapp-channel-spec.md 3.1 - 3.3.
 *
 * - Stored ids (contacts.contact_id, messages.thread_id) are the JID without the device / agent part, server kept
 *   (`84901234567@s.whatsapp.net`, `1234@lid`, `1203@g.us`, `1203@newsletter`, `status@broadcast`).
 * - Legacy `@c.us` becomes `@s.whatsapp.net`.
 * - Private chats are keyed by the LID when it is known (stable key), the phone stays in contacts.phone for CRM.
 * - Phones are international digits, never rewritten the Vietnamese way (no 0 / 84 guessing).
 */

export const WA_USER_SERVER = 's.whatsapp.net';
export const WA_LEGACY_USER_SERVER = 'c.us';
export const WA_LID_SERVER = 'lid';
export const WA_GROUP_SERVER = 'g.us';
export const WA_NEWSLETTER_SERVER = 'newsletter';
export const WA_BROADCAST_SERVER = 'broadcast';
export const WA_STATUS_JID = 'status@broadcast';
export const WA_ACCOUNT_PREFIX = 'wa_';

/** Servers Deplao ignores (bots, hosted, interop...). */
const IGNORED_SERVERS = new Set(['bot', 'hosted', 'hosted.lid', 'msgr', 'interop']);

export type WaJidKind = 'user' | 'lid' | 'group' | 'newsletter' | 'status' | 'broadcast' | 'ignored' | 'unknown';

export interface ParsedWaJid {
  /** User part without device / agent. */
  user: string;
  /** Agent number (`user.<agent>:device`), 0 when absent. */
  agent: number;
  /** Device number, 0 when absent. */
  device: number;
  server: string;
  kind: WaJidKind;
}

function kindOf(user: string, server: string): WaJidKind {
  switch (server) {
    case WA_USER_SERVER: return 'user';
    case WA_LID_SERVER: return 'lid';
    case WA_GROUP_SERVER: return 'group';
    case WA_NEWSLETTER_SERVER: return 'newsletter';
    case WA_BROADCAST_SERVER: return user === 'status' ? 'status' : 'broadcast';
    default: return IGNORED_SERVERS.has(server) ? 'ignored' : 'unknown';
  }
}

/** Parse a JID string (device / agent parts accepted); null when it is not a JID. */
export function parseWaJid(input: unknown): ParsedWaJid | null {
  const raw = String(input ?? '').trim();
  const at = raw.lastIndexOf('@');
  if (at <= 0 || at === raw.length - 1) return null;
  let server = raw.slice(at + 1).toLowerCase();
  let userPart = raw.slice(0, at);
  if (server === WA_LEGACY_USER_SERVER) server = WA_USER_SERVER;
  let device = 0;
  let agent = 0;
  const colon = userPart.indexOf(':');
  if (colon >= 0) {
    device = Number(userPart.slice(colon + 1)) || 0;
    userPart = userPart.slice(0, colon);
  }
  // Agent suffix only exists on user-like servers (`84901234567.0:12@s.whatsapp.net`); group ids never contain a dot.
  if (server === WA_USER_SERVER || server === WA_LID_SERVER) {
    const dot = userPart.indexOf('.');
    if (dot >= 0) {
      agent = Number(userPart.slice(dot + 1)) || 0;
      userPart = userPart.slice(0, dot);
    }
  }
  if (!userPart || /\s/.test(userPart)) return null;
  return { user: userPart, agent, device, server, kind: kindOf(userPart, server) };
}

/** JID without device / agent part (whatsmeow ToNonAD), legacy server normalised; '' when not a JID. */
export function normalizeWaJid(input: unknown): string {
  const p = parseWaJid(input);
  return p ? `${p.user}@${p.server}` : '';
}

export function waJidKind(input: unknown): WaJidKind {
  return parseWaJid(input)?.kind ?? 'unknown';
}

export const isWaUserJid = (jid: unknown): boolean => waJidKind(jid) === 'user';
export const isWaLidJid = (jid: unknown): boolean => waJidKind(jid) === 'lid';
export const isWaGroupJid = (jid: unknown): boolean => waJidKind(jid) === 'group';
export const isWaNewsletterJid = (jid: unknown): boolean => waJidKind(jid) === 'newsletter';
export const isWaStatusJid = (jid: unknown): boolean => waJidKind(jid) === 'status';
/** Person chat (phone JID or LID). */
export const isWaPrivateJid = (jid: unknown): boolean => { const k = waJidKind(jid); return k === 'user' || k === 'lid'; };

/** International digits of a phone JID or a typed number ('+1 (415) 555-0100' -> '14155550100'); '' for LID / group JIDs. */
export function waPhoneDigits(input: unknown): string {
  const raw = String(input ?? '').trim();
  if (raw.includes('@')) {
    const p = parseWaJid(raw);
    return p && p.kind === 'user' && /^\d+$/.test(p.user) ? p.user : '';
  }
  return raw.replace(/\D/g, '');
}

/** '+<digits>' as accounts.phone keeps it; '' when unknown. */
export function waInternationalPhone(input: unknown): string {
  const digits = waPhoneDigits(input);
  return digits ? `+${digits}` : '';
}

/** Phone JID of an international number ('' when it has no digits). */
export function waPhoneJid(phone: unknown): string {
  const digits = waPhoneDigits(phone);
  return digits ? `${digits}@${WA_USER_SERVER}` : '';
}

/** accounts.zalo_id of a WhatsApp account: 'wa_' + digits of the (non-AD) phone JID. */
export function waAccountIdFromJid(jidOrPhone: unknown): string {
  const digits = waPhoneDigits(jidOrPhone);
  return digits ? `${WA_ACCOUNT_PREFIX}${digits}` : '';
}

export function isWaAccountId(id: unknown): boolean {
  return /^wa_\d{5,20}$/.test(String(id ?? ''));
}

/** Phone digits of an account id ('wa_84901234567' -> '84901234567'). */
export function waAccountPhoneDigits(accountId: unknown): string {
  return isWaAccountId(accountId) ? String(accountId).slice(WA_ACCOUNT_PREFIX.length) : '';
}

/**
 * Conversation id (messages.thread_id / contacts.contact_id) of a chat or a person (spec 3.2 / 3.3):
 * - private chat: the LID when known, else the phone JID;
 * - group / newsletter / status: the normalised JID;
 * - broadcast lists and ignored servers: '' (not stored in the first round).
 */
export function waConversationId(chat: unknown, lid?: unknown): string {
  const p = parseWaJid(chat);
  if (!p) return '';
  switch (p.kind) {
    case 'user': {
      const l = lid ? parseWaJid(lid) : null;
      return l?.kind === 'lid' ? `${l.user}@${l.server}` : `${p.user}@${p.server}`;
    }
    case 'lid':
    case 'group':
    case 'newsletter':
    case 'status':
      return `${p.user}@${p.server}`;
    default:
      return '';
  }
}

/** Contract chat type of a conversation id (null for ignored / unknown servers). */
export function waChatType(chat: unknown): 'user' | 'lid' | 'group' | 'newsletter' | 'status' | 'broadcast' | null {
  const k = waJidKind(chat);
  return k === 'ignored' || k === 'unknown' ? null : k;
}

/** Deplao thread type: groups and newsletters are "group" threads (1), person chats and status are 0. */
export function waThreadType(chat: unknown): 0 | 1 {
  const k = waJidKind(chat);
  return k === 'group' || k === 'newsletter' ? 1 : 0;
}
