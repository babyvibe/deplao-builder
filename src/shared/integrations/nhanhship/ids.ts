/**
 * App order ids and page-id helpers for Nhanh Ship.
 * `appOrderId` is a Deplao-side id (`dpl_` + ULID) so a retry after a network drop never creates a second order.
 */
import { SHIP_CARD_MSG_PREFIX } from './constants';

const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function encodeTime(time: number, length: number): string {
  let value = Math.max(0, Math.floor(time));
  let out = '';
  for (let i = length - 1; i >= 0; i--) {
    const mod = value % 32;
    out = ENCODING[mod] + out;
    value = (value - mod) / 32;
  }
  return out;
}

interface RandomProvider {
  getRandomValues?: (array: Uint8Array) => Uint8Array;
}

function encodeRandom(length: number): string {
  const bytes = new Uint8Array(length);
  const provider = (globalThis as { crypto?: RandomProvider }).crypto;
  if (provider?.getRandomValues) provider.getRandomValues(bytes);
  else for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256);
  let out = '';
  for (let i = 0; i < length; i++) out += ENCODING[bytes[i] & 31];
  return out;
}

/** 26-character Crockford base32 ULID: 10 characters of time then 16 of randomness. */
export function newUlid(now: number = Date.now()): string {
  return encodeTime(now, 10) + encodeRandom(16);
}

export function newAppOrderId(now: number = Date.now()): string {
  return 'dpl_' + newUlid(now);
}

const APP_ORDER_ID_RE = /^dpl_[0-9A-HJKMNP-TV-Z]{26}$/;

export function isAppOrderId(value: unknown): boolean {
  return typeof value === 'string' && APP_ORDER_ID_RE.test(value);
}

export type ShipPageChannel = 'zalo' | 'facebook' | 'telegram' | 'whatsapp' | 'instagram';

/** Page channel of an account channel (`accounts.channel`). */
export function shipChannelOf(accountChannel: unknown): ShipPageChannel {
  const channel = String(accountChannel ?? '').trim().toLowerCase();
  if (channel.startsWith('facebook')) return 'facebook';
  if (channel.startsWith('telegram')) return 'telegram';
  if (channel === 'whatsapp' || channel === 'instagram') return channel;
  return 'zalo';
}

/**
 * Page id sent to the Deplao server. Every channel uses the account id; Telegram pages carry the
 * `telegram:` prefix (same shape as TrackingService.trackedPageIds).
 */
export function pageIdOf(accountId: string, accountChannel?: unknown): string {
  const id = String(accountId ?? '').trim();
  return shipChannelOf(accountChannel) === 'telegram' ? `telegram:${id}` : id;
}

export function accountIdOfPage(pageId: unknown): string {
  const id = String(pageId ?? '').trim();
  return id.startsWith('telegram:') ? id.slice('telegram:'.length) : id;
}

export function shipCardMsgId(appOrderId: string): string {
  return SHIP_CARD_MSG_PREFIX + appOrderId;
}

/** `dplship_dpl_…` → `dpl_…`; anything else → null. */
export function appOrderIdOfCard(msgId: unknown): string | null {
  const id = String(msgId ?? '');
  if (!id.startsWith(SHIP_CARD_MSG_PREFIX)) return null;
  const appOrderId = id.slice(SHIP_CARD_MSG_PREFIX.length);
  return appOrderId ? appOrderId : null;
}
