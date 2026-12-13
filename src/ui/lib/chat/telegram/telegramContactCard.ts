/**
 * telegramContactCard.ts - data + peer lookup for a Telegram shared contact (MessageMediaContact, msg_type 'telegram.contact').
 * The stored row keeps the contact in `attachments` (type 'contact') and the name in `content`; the avatar / whether the
 * person is already a Telegram contact is only known by asking Telegram, so it is memoised for 10 minutes.
 */
import ipc from '@/lib/ipc';

export interface TelegramContactInfo {
  /** Decimal Telegram user id; '' when the shared card is only a phone number / name. */
  userId: string;
  name: string;
  firstName: string;
  lastName: string;
  phone: string;
}

export interface ContactCardPeerInfo {
  avatarUrl?: string;
  /** undefined = Telegram could not say (offline / error); only true / false are cached. */
  isContact?: boolean;
}

const PEER_TTL_MS = 10 * 60 * 1000;
const peerCache = new Map<string, { at: number; value: ContactCardPeerInfo }>();
const peerInFlight = new Map<string, Promise<ContactCardPeerInfo>>();

function attachmentList(raw: unknown): any[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** The shared contact inside a message row; always returns an object so the card can draw something. */
export function telegramContactFromMessage(msg: any): TelegramContactInfo {
  const item = attachmentList(msg?.attachments).find(a => a && a.type === 'contact');
  const rawUserId = String(item?.user_id ?? item?.userId ?? '').trim();
  let userId = rawUserId;
  if (!userId || userId === '0') userId = '';
  const phone = String(item?.phone ?? '').trim();
  const content = String(msg?.content ?? '').trim();
  const name = String(item?.name ?? '').trim() || content || phone;
  const firstName = String(item?.first_name ?? '').trim();
  const lastName = String(item?.last_name ?? '').trim();
  return {
    userId,
    name,
    firstName: firstName || (!lastName ? name : ''),
    lastName,
    phone,
  };
}

/** Turns a raw IPC answer into a cacheable value: '' avatar and no isContact means nothing was learned. */
function normalizePeerResult(res: any): ContactCardPeerInfo {
  const isContact = res && (res.isContact === true || res.isContact === false) ? res.isContact : undefined;
  return {
    avatarUrl: typeof res?.avatarUrl === 'string' && res.avatarUrl ? res.avatarUrl : undefined,
    isContact,
  };
}

/**
 * Avatar + "already a contact" state of a Telegram user, shared by every card of that person.
 * Concurrent cards of the same user share one IPC call; a failed answer (offline) is not cached.
 */
export function loadContactCardPeer(accountId: string, userId: string): Promise<ContactCardPeerInfo> {
  if (!accountId || !userId) return Promise.resolve({});
  const key = `${accountId}:${userId}`;
  const cached = peerCache.get(key);
  if (cached && Date.now() - cached.at < PEER_TTL_MS) return Promise.resolve(cached.value);
  const running = peerInFlight.get(key);
  if (running) return running;
  const api = (ipc as any)?.telegramUser;
  if (typeof api?.getContactCardPeer !== 'function') return Promise.resolve({});
  const pending = api.getContactCardPeer({ accountId, userId })
    .then((res: any) => {
      const value = normalizePeerResult(res);
      // Only a real answer is cached: success with isContact true/false (an offline lookup sends isContact undefined).
      if (res?.success && value.isContact !== undefined) peerCache.set(key, { at: Date.now(), value });
      return value;
    })
    .catch((): ContactCardPeerInfo => ({}))
    .finally(() => {
      peerInFlight.delete(key);
    });
  peerInFlight.set(key, pending);
  return pending;
}

/** After "Thêm liên hệ" (Add contact) succeeded: the cards of this person hide the button right away. */
export function markContactCardAdded(accountId: string, userId: string): void {
  if (!accountId || !userId) return;
  const key = `${accountId}:${userId}`;
  const cached = peerCache.get(key);
  peerCache.set(key, {
    at: cached ? cached.at : Date.now(),
    value: { ...(cached?.value || {}), isContact: true },
  });
}

/** Drops the memo. Tests only: production keeps it for the session. */
export function resetContactCardPeerCache(): void {
  peerCache.clear();
  peerInFlight.clear();
}
