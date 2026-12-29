/**
 * WhatsApp people and conversations (spec 2.11, 3.3):
 *  - wa_people keeps push name, address-book name, business name, about, picture of everyone seen (group senders too),
 *    without turning them into conversations;
 *  - upsertConversation writes the shared contacts row (channel 'whatsapp', contacts.phone = international digits);
 *  - lidMapping fills contacts.phone and merges an old phone-JID conversation into the LID one (rule 4), every table
 *    that points at the old id included;
 *  - avatars are downloaded through the bridge into media/<accountId>/avatars and shown with local-media://.
 */
import path from 'path';
import { tr } from '../../../shared/i18n';
import { encodedLocalMediaUrl } from '../../../shared/media/localMediaUrl';
import {
  isWaGroupJid, isWaNewsletterJid, isWaStatusJid, normalizeWaJid, parseWaJid, waPhoneJid, waThreadType, WA_STATUS_JID,
} from '../../../shared/whatsapp/jid';
import {
  openWaDb, personId, phoneDigitsOf, phoneOfPerson, recordLidMapping, isSelfId,
} from './waIdentity';
import { safeEmit, safeEmitWa, waDeps, waLog, waWarn, type WaDb } from '../ingest/waIngestDeps';
import { forgetPhoneSender, moveThreadMessages, scheduleSenderMove } from './waSenderMove';

export const WA_CHANNEL = 'whatsapp';

export interface WaPersonPatch {
  phone?: string;
  pushName?: string;
  fullName?: string;
  firstName?: string;
  businessName?: string;
  about?: string;
  pictureId?: string;
  avatar?: string;
  isBusiness?: boolean;
  blocked?: boolean;
}

interface PersonRow {
  person_id: string; phone: string; push_name: string; full_name: string; first_name: string;
  business_name: string; about: string; picture_id: string; avatar: string; blocked: number; is_business: number;
}

export function getPerson(accountId: string, id: string): PersonRow | null {
  const db = openWaDb();
  if (!db || !id) return null;
  return db.queryOne<PersonRow>(`SELECT * FROM wa_people WHERE owner_zalo_id = ? AND person_id = ?`, [accountId, id]) || null;
}

/** Saves what is known about a person; empty values keep the stored ones (except `blocked` / `isBusiness`). */
export function upsertPerson(accountId: string, id: string, patch: WaPersonPatch): void {
  const db = openWaDb();
  if (!db || !id) return;
  const phone = phoneDigitsOf(patch.phone) || phoneOfPerson(accountId, id);
  db.run(
    `INSERT INTO wa_people (owner_zalo_id, person_id, phone, push_name, full_name, first_name, business_name, about, picture_id, avatar, is_business, blocked, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner_zalo_id, person_id) DO UPDATE SET
       phone = CASE WHEN excluded.phone <> '' THEN excluded.phone ELSE wa_people.phone END,
       push_name = CASE WHEN excluded.push_name <> '' THEN excluded.push_name ELSE wa_people.push_name END,
       full_name = CASE WHEN excluded.full_name <> '' THEN excluded.full_name ELSE wa_people.full_name END,
       first_name = CASE WHEN excluded.first_name <> '' THEN excluded.first_name ELSE wa_people.first_name END,
       business_name = CASE WHEN excluded.business_name <> '' THEN excluded.business_name ELSE wa_people.business_name END,
       about = CASE WHEN ? = 1 THEN excluded.about ELSE wa_people.about END,
       picture_id = CASE WHEN ? = 1 THEN excluded.picture_id ELSE wa_people.picture_id END,
       avatar = CASE WHEN ? = 1 THEN excluded.avatar ELSE wa_people.avatar END,
       is_business = CASE WHEN ? = 1 THEN excluded.is_business ELSE wa_people.is_business END,
       blocked = CASE WHEN ? = 1 THEN excluded.blocked ELSE wa_people.blocked END,
       updated_at = excluded.updated_at`,
    [
      accountId, id, phone, patch.pushName || '', patch.fullName || '', patch.firstName || '', patch.businessName || '',
      patch.about || '', patch.pictureId || '', patch.avatar || '', patch.isBusiness ? 1 : 0, patch.blocked ? 1 : 0, waDeps().now(),
      patch.about !== undefined ? 1 : 0, patch.pictureId !== undefined ? 1 : 0, patch.avatar !== undefined ? 1 : 0,
      patch.isBusiness !== undefined ? 1 : 0, patch.blocked !== undefined ? 1 : 0,
    ],
  );
}

/** Display name: address book > business name > push name > +phone (contract 5, Contact). '' when nothing is known. */
export function personName(accountId: string, id: string, fallbackPushName?: string): string {
  const row = getPerson(accountId, id);
  const name = row?.full_name || row?.business_name || row?.push_name || fallbackPushName || '';
  if (name) return name;
  const phone = row?.phone || phoneOfPerson(accountId, id);
  return phone ? `+${phone}` : '';
}

/** Name of anyone in a message (self = the account's own name is not needed: bubbles know isSelf). */
export function senderName(accountId: string, id: string, pushName?: string): string {
  if (!id) return '';
  return personName(accountId, id, pushName) || (parseWaJid(id)?.user ?? id);
}

// ─── Conversations ────────────────────────────────────────────────────────

export interface ConversationUpsert {
  name?: string;
  /** Overwrite the stored name (WhatsApp names follow the phone / group subject). */
  forceName?: boolean;
  lastMessage?: string;
  lastMessageTime?: number;
  unreadInc?: number;
  /** Exact unread count (history / chat list), replaces the stored one. */
  unreadExact?: number;
  hasMention?: boolean;
}

function defaultConversationName(accountId: string, threadId: string): string {
  if (isWaStatusJid(threadId)) return tr('Trạng thái');
  if (isWaGroupJid(threadId) || isWaNewsletterJid(threadId)) return '';
  return personName(accountId, threadId);
}

/** Creates / updates the shared contacts row of a conversation. */
export function upsertConversation(accountId: string, threadId: string, opts: ConversationUpsert = {}): void {
  const db = openWaDb();
  if (!db || !threadId) return;
  const group = waThreadType(threadId) === 1;
  const name = opts.name || defaultConversationName(accountId, threadId);
  const phone = group || isWaStatusJid(threadId) ? '' : phoneOfPerson(accountId, threadId);
  const hasLast = opts.lastMessageTime !== undefined && opts.lastMessage !== undefined;
  db.run(
    `INSERT INTO contacts (owner_zalo_id, contact_id, display_name, avatar_url, phone, is_friend, contact_type, unread_count,
       last_message, last_message_time, channel, has_mention)
     VALUES (?, ?, ?, '', ?, 0, ?, ?, ?, ?, 'whatsapp', ?)
     ON CONFLICT(owner_zalo_id, contact_id) DO UPDATE SET
       display_name = CASE WHEN excluded.display_name <> '' AND (contacts.display_name = '' OR ? = 1
           OR (contacts.display_name = '+' || COALESCE(contacts.phone, '') AND excluded.display_name NOT LIKE '+%'))
         THEN excluded.display_name ELSE contacts.display_name END,
       phone = CASE WHEN excluded.phone <> '' THEN excluded.phone ELSE contacts.phone END,
       contact_type = excluded.contact_type,
       last_message = CASE WHEN ? = 1 AND excluded.last_message_time >= COALESCE(contacts.last_message_time, 0) THEN excluded.last_message ELSE contacts.last_message END,
       last_message_time = CASE WHEN ? = 1 AND excluded.last_message_time >= COALESCE(contacts.last_message_time, 0) THEN excluded.last_message_time ELSE contacts.last_message_time END,
       unread_count = CASE WHEN ? = 1 THEN ? ELSE COALESCE(contacts.unread_count, 0) + ? END,
       has_mention = MAX(COALESCE(contacts.has_mention, 0), excluded.has_mention),
       channel = 'whatsapp'`,
    [
      accountId, threadId, name, phone, group ? 'group' : 'user',
      opts.unreadExact ?? opts.unreadInc ?? 0, hasLast ? opts.lastMessage : '', hasLast ? opts.lastMessageTime : 0, opts.hasMention ? 1 : 0,
      opts.forceName ? 1 : 0, hasLast ? 1 : 0, hasLast ? 1 : 0,
      opts.unreadExact !== undefined ? 1 : 0, opts.unreadExact ?? 0, opts.unreadInc ?? 0,
    ],
  );
}

export function conversationExists(accountId: string, threadId: string): boolean {
  const db = openWaDb();
  return !!db?.queryOne(`SELECT 1 AS x FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, threadId]);
}

/** Writes a person's current name / phone into their conversation row and group member rows. true = the conversation changed. */
function writePersonRows(db: WaDb, accountId: string, id: string): boolean {
  const name = personName(accountId, id);
  const phone = phoneOfPerson(accountId, id);
  const changed = db.runChanges(
    `UPDATE contacts SET
       display_name = CASE WHEN ? <> '' THEN ? ELSE display_name END,
       phone = CASE WHEN ? <> '' THEN ? ELSE phone END
     WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'whatsapp'
       AND (display_name <> ? OR COALESCE(phone, '') <> ?)`,
    [name, name, phone, phone, accountId, id, name, phone],
  );
  if (name) {
    db.run(`UPDATE page_group_member SET display_name = ? WHERE owner_zalo_id = ? AND member_id = ? AND display_name <> ?`,
      [name, accountId, id, name]);
  }
  return changed > 0;
}

/** A person's name / phone changed: refresh their conversation row (if any) and their group member rows. */
export function refreshPersonRows(accountId: string, id: string): void {
  const db = openWaDb();
  if (!db || !id || !writePersonRows(db, accountId, id)) return;
  const displayName = personName(accountId, id);
  const phone = phoneOfPerson(accountId, id);
  safeEmit('db:contactProfileUpdated', {
    ownerZaloId: accountId, contacts: [{ contactId: id, ...(displayName ? { displayName } : {}), ...(phone ? { phone } : {}) }],
  });
}

/** refreshPersonRows for many people in one write batch, with one list reload at the end. Returns how many conversations changed. */
export function refreshPeopleRows(accountId: string, ids: Iterable<string>): number {
  const db = openWaDb();
  if (!db) return 0;
  let changed = 0;
  const end = db.beginWriteBatch();
  try {
    for (const id of new Set(ids)) {
      if (id && writePersonRows(db, accountId, id)) changed += 1;
    }
  } finally {
    end();
  }
  if (changed > 0) safeEmit('db:unreadChanged', { zaloId: accountId, source: 'whatsapp_contact' });
  return changed;
}

// ─── LID merge (spec 3.3 rule 4) ──────────────────────────────────────────

const refTablesCache = new Map<string, Array<{ table: string; column: string }>>();

/** Tables (besides contacts / messages) whose rows point at a conversation: owner_zalo_id + contact_id / thread_id. */
function conversationRefTables(db: WaDb): Array<{ table: string; column: string }> {
  const key = String((db as any).getDbPath?.() ?? 'default');
  const cached = refTablesCache.get(key);
  if (cached) return cached;
  const out: Array<{ table: string; column: string }> = [];
  const tables = db.query<{ name: string; sql: string | null }>(`SELECT name, sql FROM sqlite_master WHERE type = 'table'`);
  for (const t of tables) {
    if (!t?.name || /^(messages|contacts|sqlite_|wa_lid_map|wa_people|wa_groups)/.test(t.name)) continue;
    if (/^\s*CREATE\s+VIRTUAL/i.test(String(t.sql || ''))) continue;
    if (/_fts/i.test(t.name)) continue;
    const cols = db.query<{ name: string }>(`PRAGMA table_info("${t.name.replace(/"/g, '""')}")`).map((c) => c.name);
    if (!cols.includes('owner_zalo_id')) continue;
    for (const column of ['contact_id', 'thread_id']) if (cols.includes(column)) out.push({ table: t.name, column });
  }
  refTablesCache.set(key, out);
  return out;
}

/** Messages of a conversation moved at once when it is merged (what the chat shows first); the rest follows in the background. */
const MERGE_NOW_MESSAGES = 50;

/**
 * Moves the phone-JID conversation of a person into their LID conversation: messages (duplicates dropped), the contacts
 * row (unread added, newest preview kept), people / members / every table keyed by the conversation. true = something moved.
 * The person's messages in groups, and the older ones of a long conversation, follow in the background (waSenderMove).
 */
export function mergePhoneConversation(accountId: string, lid: string, phone: string): boolean {
  const db = openWaDb();
  const oldId = waPhoneJid(phone);
  if (!db || !oldId || !lid || oldId === lid) return false;
  const person = mergePersonRow(db, accountId, oldId, lid);
  const oldRow = db.queryOne<any>(`SELECT * FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, oldId]);
  const hasMessages = !!db.queryOne(
    `SELECT 1 AS x FROM messages WHERE owner_zalo_id = ? AND thread_id = ? LIMIT 1`, [accountId, oldId]);
  if (person || hasMessages) scheduleSenderMove(accountId);
  // Most mappings name somebody who was never stored under the phone id
  if (!person && !oldRow && !hasMessages
    && !db.queryOne(`SELECT 1 AS x FROM page_group_member WHERE owner_zalo_id = ? AND member_id = ? LIMIT 1`, [accountId, oldId])) return false;
  const end = db.beginWriteBatch();
  try {
    db.run(`UPDATE page_group_member SET member_id = ? WHERE owner_zalo_id = ? AND member_id = ?
              AND NOT EXISTS (SELECT 1 FROM page_group_member p2 WHERE p2.owner_zalo_id = page_group_member.owner_zalo_id
                AND p2.group_id = page_group_member.group_id AND p2.member_id = ?)`, [lid, accountId, oldId, lid]);
    db.run(`DELETE FROM page_group_member WHERE owner_zalo_id = ? AND member_id = ?`, [accountId, oldId]);
    if (!oldRow && !hasMessages) return false;
    moveThreadMessages(db, accountId, oldId, lid, MERGE_NOW_MESSAGES);
    const newRow = db.queryOne<any>(`SELECT * FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, lid]);
    if (oldRow && newRow) {
      const oldNewer = Number(oldRow.last_message_time || 0) > Number(newRow.last_message_time || 0);
      db.run(
        `UPDATE contacts SET
           unread_count = COALESCE(unread_count, 0) + ?,
           last_message = CASE WHEN ? = 1 THEN ? ELSE last_message END,
           last_message_time = MAX(COALESCE(last_message_time, 0), ?),
           display_name = CASE WHEN display_name = '' THEN ? ELSE display_name END,
           avatar_url = CASE WHEN COALESCE(avatar_url, '') = '' THEN ? ELSE avatar_url END,
           phone = ?
         WHERE owner_zalo_id = ? AND contact_id = ?`,
        [Number(oldRow.unread_count || 0), oldNewer ? 1 : 0, oldRow.last_message || '', Number(oldRow.last_message_time || 0),
          oldRow.display_name || '', oldRow.avatar_url || '', phone, accountId, lid],
      );
      db.run(`DELETE FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, oldId]);
    } else if (oldRow) {
      db.run(`UPDATE contacts SET contact_id = ?, phone = ? WHERE owner_zalo_id = ? AND contact_id = ?`, [lid, phone, accountId, oldId]);
    }
    for (const { table, column } of conversationRefTables(db)) {
      try {
        db.run(`UPDATE OR IGNORE "${table}" SET ${column} = ? WHERE owner_zalo_id = ? AND ${column} = ?`, [lid, accountId, oldId]);
      } catch (err: any) {
        waWarn(`LID merge skipped ${table}.${column}: ${err?.message || err}`);
      }
    }
  } finally {
    end();
  }
  waLog(`${accountId}: merged phone conversation into LID conversation`);
  // `mergedInto`: the screens move the conversation to its new id instead of closing it
  safeEmit('db:conversationDeleted', { ownerZaloId: accountId, contactId: oldId, threadId: oldId, mergedInto: lid });
  safeEmit('db:unreadChanged', { zaloId: accountId, source: 'whatsapp_lid_merge' });
  safeEmitWa('conversationMerged', accountId, { accountId, from: oldId, to: lid });
  return true;
}

/** Adds what is known about the phone id to the LID row. false = the phone id was never seen. */
function mergePersonRow(db: WaDb, accountId: string, oldId: string, lid: string): boolean {
  const old = db.queryOne<PersonRow>(`SELECT * FROM wa_people WHERE owner_zalo_id = ? AND person_id = ?`, [accountId, oldId]);
  if (!old) return false;
  upsertPerson(accountId, lid, {
    phone: old.phone, pushName: old.push_name, fullName: old.full_name, firstName: old.first_name, businessName: old.business_name,
    ...(old.about ? { about: old.about } : {}), ...(old.picture_id ? { pictureId: old.picture_id } : {}), ...(old.avatar ? { avatar: old.avatar } : {}),
  });
  db.run(`DELETE FROM wa_people WHERE owner_zalo_id = ? AND person_id = ?`, [accountId, oldId]);
  forgetPhoneSender(accountId, oldId);
  return true;
}

// ─── Events ───────────────────────────────────────────────────────────────

/** lidMapping { lid, phoneJid, phone }: fills contacts.phone, merges the phone conversation into the LID one. */
export function handleLidMapping(accountId: string, data: any): void {
  const phone = phoneDigitsOf(data?.phone) || phoneDigitsOf(data?.phoneJid);
  const res = recordLidMapping(accountId, data?.lid, phone);
  if (!res || !res.phone) return;
  mergePhoneConversation(accountId, res.lid, res.phone);
  if (res.changed) refreshPersonRows(accountId, res.lid);
}

export function handlePushName(accountId: string, data: any): void {
  const id = personId(accountId, data?.jid, data?.lid, data?.phone);
  if (!id || !data?.pushName || isSelfId(accountId, id)) return;
  upsertPerson(accountId, id, { pushName: String(data.pushName), phone: data?.phone });
  refreshPersonRows(accountId, id);
}

export function handleContact(accountId: string, data: any): void {
  const id = personId(accountId, data?.jid, data?.lid, data?.phone);
  if (!id) return;
  upsertPerson(accountId, id, {
    phone: data?.phone, fullName: data?.fullName, firstName: data?.firstName, pushName: data?.pushName,
    businessName: data?.businessName, ...(data?.about !== undefined ? { about: String(data.about) } : {}),
    ...(data?.isBusiness !== undefined ? { isBusiness: !!data.isBusiness } : {}),
    ...(data?.blocked !== undefined ? { blocked: !!data.blocked } : {}),
  });
  refreshPersonRows(accountId, id);
  if (data?.pictureId) queueAvatar(accountId, id, String(data.pictureId));
}

export function handleAbout(accountId: string, data: any): void {
  const id = personId(accountId, data?.jid, data?.lid, data?.phone);
  if (!id) return;
  upsertPerson(accountId, id, { about: String(data?.about ?? '') });
  safeEmitWa('about', accountId, { accountId, personId: id, about: String(data?.about ?? '') });
}

export function handleBlocklist(accountId: string, data: any): void {
  const changes: any[] = Array.isArray(data?.changes) ? data.changes : [];
  const db = openWaDb();
  if (data?.action === 'set' && db) db.run(`UPDATE wa_people SET blocked = 0 WHERE owner_zalo_id = ?`, [accountId]);
  const out: Array<{ personId: string; blocked: boolean }> = [];
  for (const c of changes) {
    const id = personId(accountId, c?.jid, c?.lid, c?.phone);
    if (!id) continue;
    const blocked = c?.action === 'block';
    upsertPerson(accountId, id, { blocked });
    out.push({ personId: id, blocked });
  }
  safeEmitWa('blocklist', accountId, { accountId, action: data?.action || 'modify', changes: out });
}

/** picture { jid, removed, pictureId }: download the new avatar (or clear it). */
export function handlePicture(accountId: string, data: any): void {
  const jid = normalizeWaJid(data?.jid);
  if (!jid) return;
  const id = isWaGroupJid(jid) || isWaNewsletterJid(jid) ? jid : personId(accountId, jid, data?.lid, data?.phone);
  if (data?.removed) {
    setAvatar(accountId, id, '', '');
    return;
  }
  queueAvatar(accountId, id, String(data?.pictureId || ''), true);
}

// ─── Avatars ──────────────────────────────────────────────────────────────

const avatarQueue: Array<{ accountId: string; id: string; pictureId: string; force: boolean }> = [];
const avatarQueued = new Set<string>();
let avatarRunning = false;
/** Ids whose avatar was already checked in this run (refreshed again only by a picture event). */
const avatarChecked = new Set<string>();

function safeFileName(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function setAvatar(accountId: string, id: string, url: string, pictureId: string): void {
  const db = openWaDb();
  if (!db) return;
  upsertPerson(accountId, id, { avatar: url, pictureId });
  const changed = db.runChanges(
    `UPDATE contacts SET avatar_url = ? WHERE owner_zalo_id = ? AND contact_id = ? AND COALESCE(avatar_url, '') <> ?`,
    [url, accountId, id, url]);
  db.run(`UPDATE page_group_member SET avatar = ? WHERE owner_zalo_id = ? AND member_id = ?`, [url, accountId, id]);
  // The row alone: an import fetches hundreds of pictures one after another. That event brings no picture for one that was removed
  if (changed > 0 && url) safeEmit('db:contactProfileUpdated', { ownerZaloId: accountId, contacts: [{ contactId: id, avatarUrl: url }] });
  else if (changed > 0) safeEmit('db:unreadChanged', { zaloId: accountId, source: 'whatsapp_avatar' });
  if (isWaGroupJid(id) || isWaNewsletterJid(id)) {
    safeEmit('event:groupInfoUpdate', { zaloId: accountId, groupId: id, avatar: url, channel: WA_CHANNEL });
  }
}

/**
 * Queue an avatar download (one at a time per app, like Telegram avatars). `force` = a picture event: download even when
 * this run already checked the id.
 */
export function queueAvatar(accountId: string, id: string, pictureId = '', force = false): void {
  if (!id || isWaStatusJid(id) || id === WA_STATUS_JID) return;
  const key = `${accountId}|${id}`;
  if (!force && avatarChecked.has(key)) return;
  if (avatarQueued.has(key)) return;
  avatarQueued.add(key);
  avatarQueue.push({ accountId, id, pictureId, force });
  if (!avatarRunning) void runAvatarQueue();
}

async function runAvatarQueue(): Promise<void> {
  avatarRunning = true;
  try {
    while (avatarQueue.length) {
      const job = avatarQueue.shift()!;
      const key = `${job.accountId}|${job.id}`;
      avatarQueued.delete(key);
      avatarChecked.add(key);
      await downloadAvatarNow(job.accountId, job.id, job.pictureId).catch(() => undefined);
    }
  } finally {
    avatarRunning = false;
  }
}

async function downloadAvatarNow(accountId: string, id: string, pictureId: string): Promise<void> {
  const stored = getPerson(accountId, id);
  if (pictureId && stored?.picture_id === pictureId && stored.avatar) return;
  const file = path.join(waDeps().mediaBaseDir(), accountId, 'avatars', `${safeFileName(id)}.jpg`);
  try {
    const res: any = await waDeps().rpc(accountId, 'downloadAvatar', {
      jid: id, path: file, ...(stored?.picture_id && stored.avatar ? { existingId: stored.picture_id } : {}),
    });
    if (res?.unchanged) return;
    if (res?.path) setAvatar(accountId, id, `${encodedLocalMediaUrl(res.path)}?v=${encodeURIComponent(res.pictureId || pictureId || String(waDeps().now()))}`, String(res.pictureId || pictureId || ''));
  } catch (err: any) {
    if (err?.code === 'NOT_FOUND' && stored?.avatar) setAvatar(accountId, id, '', '');
  }
}

/** Tests: clear the avatar queue state. */
export function resetWaAvatarsForTests(): void {
  avatarQueue.length = 0;
  avatarQueued.clear();
  avatarChecked.clear();
  refTablesCache.clear();
}
