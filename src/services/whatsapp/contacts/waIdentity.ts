/**
 * WhatsApp identities on the Deplao side (spec 3.2 / 3.3):
 *  - a person is keyed by the LID when it is known, else by the phone JID (`digits@s.whatsapp.net`);
 *  - groups / newsletters / status keep their normalised JID;
 *  - wa_lid_map remembers LID <-> phone so later events that only name the phone JID land in the LID conversation;
 *  - the account's own LID (from pairSuccess / connected) is kept there with is_self = 1.
 */
import {
  normalizeWaJid, parseWaJid, waAccountPhoneDigits, waConversationId, waPhoneDigits, waPhoneJid,
} from '../../../shared/whatsapp/jid';
import { ensureWaTables } from '../ingest/waSchema';
import { waDeps, type WaDb } from '../ingest/waIngestDeps';

/** The DB with the WhatsApp side tables ready, or null when there is no DB. */
export function openWaDb(): WaDb | null {
  const db = waDeps().db();
  if (!db) return null;
  ensureWaTables(db);
  return db;
}

const lidOf = (value: unknown): string => {
  const p = parseWaJid(value);
  return p?.kind === 'lid' ? `${p.user}@${p.server}` : '';
};

/** Digits of a phone given as digits, '+digits' or a phone JID. */
export function phoneDigitsOf(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (raw.includes('@')) return waPhoneDigits(raw);
  return raw.replace(/\D/g, '');
}

export interface LidMappingResult {
  lid: string;
  phone: string;
  /** The mapping is new or its phone changed. */
  changed: boolean;
}

/** Stores LID <-> phone (never rewrites contact ids itself). */
export function recordLidMapping(accountId: string, lidInput: unknown, phoneInput: unknown, isSelf = false): LidMappingResult | null {
  const db = openWaDb();
  const lid = lidOf(lidInput);
  const phone = phoneDigitsOf(phoneInput);
  if (!db || !lid) return null;
  const row = db.queryOne<{ phone: string; is_self: number }>(
    `SELECT phone, is_self FROM wa_lid_map WHERE owner_zalo_id = ? AND lid = ?`, [accountId, lid]);
  if (row && (row.phone === phone || !phone) && (!isSelf || row.is_self)) return { lid, phone: row.phone, changed: false };
  db.run(
    `INSERT INTO wa_lid_map (owner_zalo_id, lid, phone, is_self, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(owner_zalo_id, lid) DO UPDATE SET
       phone = CASE WHEN excluded.phone <> '' THEN excluded.phone ELSE wa_lid_map.phone END,
       is_self = MAX(wa_lid_map.is_self, excluded.is_self),
       updated_at = excluded.updated_at`,
    [accountId, lid, phone, isSelf ? 1 : 0, waDeps().now()],
  );
  return { lid, phone: phone || row?.phone || '', changed: !!phone && row?.phone !== phone };
}

export function lidForPhone(accountId: string, phoneInput: unknown): string {
  const phone = phoneDigitsOf(phoneInput);
  const db = openWaDb();
  if (!db || !phone) return '';
  return db.queryOne<{ lid: string }>(
    `SELECT lid FROM wa_lid_map WHERE owner_zalo_id = ? AND phone = ? ORDER BY updated_at DESC LIMIT 1`, [accountId, phone])?.lid || '';
}

export function phoneForLid(accountId: string, lidInput: unknown): string {
  const lid = lidOf(lidInput);
  const db = openWaDb();
  if (!db || !lid) return '';
  return db.queryOne<{ phone: string }>(
    `SELECT phone FROM wa_lid_map WHERE owner_zalo_id = ? AND lid = ?`, [accountId, lid])?.phone || '';
}

/**
 * Deplao id of a person: the LID when known (given, or found through the map), else the phone JID. Records the mapping
 * when both halves are given. '' for ignored servers.
 */
export function personId(accountId: string, jid: unknown, lid?: unknown, phone?: unknown): string {
  const p = parseWaJid(jid);
  const givenLid = lidOf(lid) || (p?.kind === 'lid' ? `${p.user}@${p.server}` : '');
  const digits = phoneDigitsOf(phone) || (p?.kind === 'user' ? p.user : '');
  if (givenLid) {
    if (digits) recordLidMapping(accountId, givenLid, digits);
    return givenLid;
  }
  if (p?.kind === 'user') return lidForPhone(accountId, digits) || waPhoneJid(digits);
  if (!p && digits) return lidForPhone(accountId, digits) || waPhoneJid(digits);
  return waConversationId(jid);
}

/** Conversation id (contacts.contact_id / messages.thread_id) of a chat. */
export function threadIdFor(accountId: string, chat: unknown, chatLid?: unknown, chatPhone?: unknown): string {
  const kind = parseWaJid(chat)?.kind;
  if (kind === 'user' || kind === 'lid') return personId(accountId, chat, chatLid, chatPhone);
  return waConversationId(chat);
}

/** Phone digits known for a person id (phone JID digits, or the LID map). */
export function phoneOfPerson(accountId: string, id: string): string {
  return waPhoneDigits(id) || phoneForLid(accountId, id);
}

// ─── The account itself ───────────────────────────────────────────────────

export function setSelfIdentity(accountId: string, account: { jid?: string; lid?: string; phone?: string } | null | undefined): void {
  if (!account) return;
  const phone = phoneDigitsOf(account.phone) || waPhoneDigits(account.jid) || waAccountPhoneDigits(accountId);
  if (account.lid) recordLidMapping(accountId, account.lid, phone, true);
}

/** Every id that means "this account": own phone JID and own LID(s). */
export function selfIds(accountId: string): Set<string> {
  const ids = new Set<string>();
  const digits = waAccountPhoneDigits(accountId);
  if (digits) ids.add(waPhoneJid(digits));
  const db = openWaDb();
  if (db) {
    for (const row of db.query<{ lid: string }>(`SELECT lid FROM wa_lid_map WHERE owner_zalo_id = ? AND is_self = 1`, [accountId])) {
      ids.add(row.lid);
    }
    if (digits) {
      for (const row of db.query<{ lid: string }>(`SELECT lid FROM wa_lid_map WHERE owner_zalo_id = ? AND phone = ?`, [accountId, digits])) {
        ids.add(row.lid);
      }
    }
  }
  return ids;
}

export function isSelfId(accountId: string, id: unknown): boolean {
  const norm = normalizeWaJid(id);
  return !!norm && selfIds(accountId).has(norm);
}
