/**
 * What WhatsApp does not push by itself after pairing, fetched from the bridge once the account is connected:
 *  - address-book names: whatsmeow saves the contact names of the first app state sync without sending events, so they come from
 *    getContacts (name order: address book > business name > push name > +phone, see personName);
 *  - verified business names of 1:1 chats nobody named (getUserInfo), so business numbers do not stay "+44…";
 *  - the account's own name and picture: the push name is unknown at pairing, so accounts.full_name started as the phone number;
 *  - pictures of conversations created by the history import (saveWaMessage only asks for the picture of a new conversation, and the
 *    history creates the conversation row before its first message);
 *  - members and settings of the groups the history import created (getJoinedGroups).
 *
 * repairWaAccountData (once per account and WA_REPAIR_VERSION) fixes rows written by older versions: history notices stored as sent by
 * the account, business / verification notices that are now hidden, previews made of notices, business messages that could not be read
 * (asked again from the phone, which sends them back as a normal message: saveWaMessage fills the row in).
 */
import path from 'path';
import { encodedLocalMediaUrl } from '../../../shared/media/localMediaUrl';
import { isWaGroupJid, normalizeWaJid, waAccountPhoneDigits, waPhoneJid } from '../../../shared/whatsapp/jid';
import { tr } from '../../../shared/i18n';
import { isSelfId, openWaDb, personId, selfIds } from './waIdentity';
import { conversationExists, queueAvatar, refreshPeopleRows, senderName, upsertPerson } from './waContacts';
import { saveWaGroup } from '../groups/waGroups';
import { requestWaHistoryBefore, type WaHistoryAnchor } from '../history/waHistory';
import { isQuietWaSystem, keepsQuietWaSystem, waPreview, waSystemText } from '../ingest/waMessageMap';
import { safeEmit, waDeps, waLog, waWarn, type WaDb } from '../ingest/waIngestDeps';
import { whenStartupSettled } from '../../../utils/startup/startupSettle';

/** Bump when repairWaAccountData learns a new fix: every account runs it once more. */
export const WA_REPAIR_VERSION = 2;
const repairKey = (accountId: string) => `wa_repair_v${WA_REPAIR_VERSION}:${accountId}`;

/** Business messages asked again from the phone by one repair (newest first). */
const REPAIR_REREQUEST_MAX = 60;
/** Rests between two requests (waDeps().rest is 15 ms, instant in tests): about 0.4 s. */
const REPAIR_REREQUEST_RESTS = 25;
/** Conversations without a picture asked per sync (the queue downloads one at a time). */
const MISSING_AVATARS_MAX = 400;

// ─── Address-book names ───────────────────────────────────────────────────

/** Saves every contact name the bridge knows and renames the conversations that change. Returns how many conversations changed. */
export async function syncWaContacts(accountId: string): Promise<number> {
  const res: any = await waDeps().rpc(accountId, 'getContacts', {}, 60_000);
  const list: any[] = Array.isArray(res?.contacts) ? res.contacts : [];
  const db = openWaDb();
  if (!db || !list.length) return 0;
  const ids: string[] = [];
  const end = db.beginWriteBatch();
  try {
    for (const c of list) {
      if (!c?.fullName && !c?.firstName && !c?.pushName && !c?.businessName) continue;
      const id = personId(accountId, c.jid, c.lid, c.phone);
      if (!id || isSelfId(accountId, id)) continue;
      upsertPerson(accountId, id, {
        phone: c.phone, fullName: c.fullName, firstName: c.firstName, pushName: c.pushName, businessName: c.businessName,
        ...(c.isBusiness ? { isBusiness: true } : {}),
      });
      ids.push(id);
    }
  } finally {
    end();
  }
  const changed = refreshPeopleRows(accountId, ids);
  waLog(`${accountId}: ${ids.length} contact names, ${changed} conversations renamed`);
  return changed;
}

// ─── Business names ───────────────────────────────────────────────────────

/** People asked per getUserInfo call. */
const USER_INFO_BATCH = 50;

/**
 * 1:1 conversations still named by their number (not in the address book, no push name): businesses answer getUserInfo with
 * their verified name, which becomes the conversation name. Returns how many conversations were renamed.
 */
export async function syncWaBusinessNames(accountId: string): Promise<number> {
  const db = openWaDb();
  if (!db) return 0;
  const rows = db.query<{ contact_id: string; phone: string | null }>(
    `SELECT c.contact_id, c.phone FROM contacts c
       LEFT JOIN wa_people p ON p.owner_zalo_id = c.owner_zalo_id AND p.person_id = c.contact_id
     WHERE c.owner_zalo_id = ? AND c.channel = 'whatsapp' AND c.contact_type = 'user'
       AND COALESCE(p.full_name, '') = '' AND COALESCE(p.business_name, '') = '' AND COALESCE(p.push_name, '') = ''`,
    [accountId]);
  // Asked by phone JID (what the server indexes business profiles by); answers are matched back by phone or LID
  const byPhone = new Map<string, string>();
  for (const r of rows) {
    const digits = String(r.phone || '').replace(/\D/g, '');
    if (digits.length < 5 || isSelfId(accountId, r.contact_id)) continue;
    byPhone.set(digits, r.contact_id);
  }
  if (!byPhone.size) return 0;
  const named: string[] = [];
  const phones = [...byPhone.keys()];
  for (let i = 0; i < phones.length; i += USER_INFO_BATCH) {
    const jids = phones.slice(i, i + USER_INFO_BATCH).map((d) => waPhoneJid(d));
    const res: any = await waDeps().rpc(accountId, 'getUserInfo', { jids }, 30_000);
    for (const u of Array.isArray(res?.users) ? res.users : []) {
      const name = String(u?.verifiedName || '').trim();
      if (!name) continue;
      const digits = String(u.phone || '').replace(/\D/g, '') || String(normalizeWaJid(u.jid)).split('@')[0];
      const id = byPhone.get(digits) || (u.lid && rows.some((r) => r.contact_id === normalizeWaJid(u.lid)) ? normalizeWaJid(u.lid) : '');
      if (!id) continue;
      upsertPerson(accountId, id, { businessName: name, isBusiness: true });
      named.push(id);
    }
  }
  const changed = named.length ? refreshPeopleRows(accountId, named) : 0;
  waLog(`${accountId}: ${named.length}/${byPhone.size} business names, ${changed} conversations renamed`);
  return changed;
}

// ─── Groups ───────────────────────────────────────────────────────────────

/**
 * Members, settings and pictures of the groups the history import created (it only knows their names). One server call for
 * every group; groups that have no conversation here are left out (no empty rows added to the chat list).
 */
export async function syncWaGroups(accountId: string): Promise<number> {
  const res: any = await waDeps().rpc(accountId, 'getJoinedGroups', {}, 60_000);
  const groups: any[] = Array.isArray(res?.groups) ? res.groups : [];
  let saved = 0;
  for (const g of groups) {
    const id = g?.jid ? normalizeWaJid(String(g.jid)) : '';
    if (!id || !conversationExists(accountId, id)) continue;
    if (saveWaGroup(accountId, g)) saved += 1;
  }
  if (saved) waLog(`${accountId}: ${saved}/${groups.length} groups refreshed`);
  return saved;
}

// ─── The account itself ───────────────────────────────────────────────────

/** Own push name -> accounts.full_name, own picture -> media/<account>/avatars/self.jpg -> accounts.avatar_url. */
export async function refreshWaAccountProfile(accountId: string): Promise<void> {
  const db = openWaDb();
  if (!db) return;
  const profile: any = await waDeps().rpc(accountId, 'getProfile', {}, 15_000).catch(() => null);
  const name = String(profile?.pushName || profile?.businessName || '').trim();
  if (name) {
    const changed = db.runChanges(`UPDATE accounts SET full_name = ? WHERE zalo_id = ? AND COALESCE(full_name, '') <> ?`, [name, accountId, name]);
    if (changed > 0) safeEmit('event:accountProfile', { zaloId: accountId, full_name: name });
  }
  const digits = waAccountPhoneDigits(accountId);
  if (!digits) return;
  renameSelfChat(db, accountId, name || `+${digits}`);
  const row = db.queryOne<{ avatar_url: string }>(`SELECT avatar_url FROM accounts WHERE zalo_id = ?`, [accountId]);
  const stored = String(row?.avatar_url || '');
  const storedId = /[?&]v=([^&]+)/.exec(stored)?.[1];
  const file = path.join(waDeps().mediaBaseDir(), accountId, 'avatars', 'self.jpg');
  try {
    const res: any = await waDeps().rpc(accountId, 'downloadAvatar', {
      jid: waPhoneJid(digits), path: file, ...(storedId && stored.startsWith('local-media:') ? { existingId: decodeURIComponent(storedId) } : {}),
    }, 30_000);
    if (res?.unchanged || !res?.path) return;
    const url = `${encodedLocalMediaUrl(res.path)}?v=${encodeURIComponent(String(res.pictureId || waDeps().now()))}`;
    const changed = db.runChanges(`UPDATE accounts SET avatar_url = ? WHERE zalo_id = ? AND COALESCE(avatar_url, '') <> ?`, [url, accountId, url]);
    if (changed > 0) safeEmit('event:accountProfile', { zaloId: accountId, avatar_url: url });
  } catch (err: any) {
    // NOT_FOUND = no picture (or hidden by privacy): keep whatever is stored
    if (err?.code !== 'NOT_FOUND') waWarn(`${accountId}: own picture failed: ${err?.code || err?.message || err}`);
  }
}

/** The "message yourself" chat (own phone JID or own LID) is named after the account, marked as the account. */
function renameSelfChat(db: WaDb, accountId: string, accountName: string): void {
  const label = tr('{{name}} (bạn)', { name: accountName });
  let changed = 0;
  for (const id of selfIds(accountId)) {
    if (!id.includes('@')) continue;
    changed += db.runChanges(
      `UPDATE contacts SET display_name = ? WHERE owner_zalo_id = ? AND contact_id = ? AND channel = 'whatsapp' AND display_name <> ?`,
      [label, accountId, id, label]);
  }
  if (changed) safeEmit('db:unreadChanged', { zaloId: accountId, source: 'whatsapp_profile' });
}

// ─── Pictures of imported conversations ───────────────────────────────────

/** Queues the picture download of the newest conversations that have none (people, groups, channels). */
export function queueMissingWaAvatars(accountId: string, max = MISSING_AVATARS_MAX): number {
  const db = openWaDb();
  if (!db) return 0;
  const rows = db.query<{ contact_id: string }>(
    `SELECT contact_id FROM contacts WHERE owner_zalo_id = ? AND channel = 'whatsapp' AND COALESCE(avatar_url, '') = ''
     ORDER BY COALESCE(last_message_time, 0) DESC LIMIT ?`,
    [accountId, max]);
  for (const r of rows) queueAvatar(accountId, r.contact_id);
  return rows.length;
}

// ─── Scheduling ───────────────────────────────────────────────────────────

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const forced = new Set<string>();
const running = new Set<string>();
const lastRun = new Map<string, number>();
/** A reconnect within this time after the last run does not run it again (the end of a history import always does). */
const RERUN_GAP_MS = 30 * 60_000;

/**
 * Runs the repair (first time only), the contact-name sync, the groups, the own profile and the missing pictures `delayMs` from
 * now. Calls within the delay collapse into one run (connected, then the end of the history import). `force` = new data to
 * apply (history import); otherwise a run in the last 30 minutes is enough.
 */
export function scheduleWaProfileSync(accountId: string, delayMs: number, force = false): void {
  const old = timers.get(accountId);
  if (old) clearTimeout(old);
  if (force) forced.add(accountId);
  const timer = setTimeout(() => {
    timers.delete(accountId);
    const wanted = forced.delete(accountId) || waDeps().now() - (lastRun.get(accountId) || 0) >= RERUN_GAP_MS;
    if (!wanted) return;
    // Not while the app is still opening: the repair and the picture queue compete with the first screens
    whenStartupSettled(() => { void runWaProfileSync(accountId); });
  }, delayMs);
  (timer as any).unref?.();
  timers.set(accountId, timer);
}

export async function runWaProfileSync(accountId: string): Promise<void> {
  if (running.has(accountId)) return;
  running.add(accountId);
  lastRun.set(accountId, waDeps().now());
  try {
    await repairWaAccountData(accountId).catch((err: any) => waWarn(`${accountId}: repair failed: ${err?.message || err}`));
    await syncWaContacts(accountId).catch((err: any) => waWarn(`${accountId}: contacts failed: ${err?.code || err?.message || err}`));
    await syncWaBusinessNames(accountId).catch((err: any) => waWarn(`${accountId}: business names failed: ${err?.code || err?.message || err}`));
    await syncWaGroups(accountId).catch((err: any) => waWarn(`${accountId}: groups failed: ${err?.code || err?.message || err}`));
    await refreshWaAccountProfile(accountId).catch((err: any) => waWarn(`${accountId}: profile failed: ${err?.message || err}`));
    queueMissingWaAvatars(accountId);
  } finally {
    running.delete(accountId);
  }
}

/** Tests: drop pending timers. */
export function resetWaProfileSyncForTests(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  forced.clear();
  running.clear();
  lastRun.clear();
}

// ─── One-time repair of older rows ────────────────────────────────────────

function parseAtts(raw: unknown): any[] {
  try {
    const v = JSON.parse(String(raw || '[]'));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function getSetting(db: WaDb, key: string): string {
  try {
    return db.queryOne<{ value: string }>(`SELECT value FROM app_settings WHERE key = ?`, [key])?.value || '';
  } catch {
    return '';
  }
}

function setSetting(db: WaDb, key: string, value: string): void {
  try {
    db.run(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, [key, value]);
  } catch { /* no app_settings table (tests): the repair simply runs again */ }
}

interface SysRow { msg_id: string; thread_id: string; sender_id: string; is_sent: number; attachments: string; content: string; timestamp: number }

/**
 * Fixes what older versions stored. Safe to run twice (each step only touches rows that still need it). Returns the number of
 * rows changed or removed.
 */
export async function repairWaAccountData(accountId: string): Promise<number> {
  const db = openWaDb();
  if (!db || getSetting(db, repairKey(accountId)) === 'done') return 0;
  const ctx = {
    nameOf: (jid: string) => senderName(accountId, personId(accountId, jid)) || '',
    isSelf: (jid: string) => isSelfId(accountId, jid),
  };
  let changed = 0;
  const touched = new Set<string>();
  const rows = db.query<SysRow>(
    `SELECT msg_id, thread_id, sender_id, is_sent, attachments, content, timestamp FROM messages
     WHERE owner_zalo_id = ? AND channel = 'whatsapp' AND msg_type = 'system' AND attachments LIKE '%"stubType"%'`,
    [accountId]);
  const end = db.beginWriteBatch();
  try {
    for (const r of rows) {
      const atts = parseAtts(r.attachments);
      const meta = atts.find((a) => a?.type === 'wa');
      const system = meta?.system;
      if (!system?.data?.stubType) continue;
      if (isQuietWaSystem(system) && !keepsQuietWaSystem(system)) {
        db.run(`DELETE FROM messages WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp'`, [accountId, r.thread_id, r.msg_id]);
        touched.add(r.thread_id);
        changed += 1;
        continue;
      }
      if (system.kind === 'revoked') {
        db.run(`UPDATE messages SET msg_type = 'recalled', status = 'recalled', is_recalled = 1, content = ''
                WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp'`, [accountId, r.thread_id, r.msg_id]);
        touched.add(r.thread_id);
        changed += 1;
        continue;
      }
      // The stub's own "from me" stays for older-history anchors; the row itself was never a message we sent
      const addKey = system.data.keyFromMe === undefined;
      if (addKey) system.data.keyFromMe = r.is_sent === 1;
      const actor = system.data.actor ? String(system.data.actor) : '';
      const senderId = actor ? (isSelfId(accountId, actor) ? accountId : personId(accountId, actor)) : (isWaGroupJid(r.thread_id) ? '' : r.thread_id);
      const content = waSystemText(system, ctx);
      if (addKey || r.is_sent === 1 || r.content !== content || r.sender_id !== senderId) {
        db.run(`UPDATE messages SET is_sent = 0, status = 'received', sender_id = ?, content = ?, attachments = ?
                WHERE owner_zalo_id = ? AND thread_id = ? AND msg_id = ? AND channel = 'whatsapp'`,
          [senderId, content, JSON.stringify(atts), accountId, r.thread_id, r.msg_id]);
        touched.add(r.thread_id);
        changed += 1;
      }
    }
    for (const threadId of touched) refreshThreadPreview(db, accountId, threadId);
  } finally {
    end();
  }
  if (touched.size) safeEmit('db:unreadChanged', { zaloId: accountId, source: 'whatsapp_repair' });
  const asked = await rerequestUnsupported(db, accountId) + await refetchUnsupportedThreads(db, accountId);
  setSetting(db, repairKey(accountId), 'done');
  waLog(`${accountId}: repair v${WA_REPAIR_VERSION}: ${changed} notice rows fixed, ${asked} unreadable messages asked again`);
  return changed;
}

/** Recomputes a conversation's preview from its newest row that may be one (notices that are quiet never are). */
function refreshThreadPreview(db: WaDb, accountId: string, threadId: string): void {
  const recent = db.query<{ msg_id: string; msg_type: string; content: string; attachments: string; is_sent: number; sender_id: string; timestamp: number }>(
    `SELECT msg_id, msg_type, content, attachments, is_sent, sender_id, timestamp FROM messages
     WHERE owner_zalo_id = ? AND thread_id = ? AND channel = 'whatsapp' ORDER BY timestamp DESC LIMIT 20`,
    [accountId, threadId]);
  const latest = recent.find((m) => {
    if (m.msg_type !== 'system') return true;
    return !isQuietWaSystem(parseAtts(m.attachments).find((a) => a?.type === 'wa')?.system);
  });
  if (!latest) {
    db.run(`UPDATE contacts SET last_message = '' WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, threadId]);
    return;
  }
  const atts = parseAtts(latest.attachments);
  const preview = waPreview(latest.msg_type, latest.content, atts);
  const group = isWaGroupJid(threadId);
  const dName = group && latest.is_sent !== 1 && latest.msg_type !== 'system' && latest.sender_id ? senderName(accountId, latest.sender_id) : '';
  db.run(`UPDATE contacts SET last_message = ?, last_message_time = ? WHERE owner_zalo_id = ? AND contact_id = ?`,
    [dName ? `${dName}: ${preview}` : preview, latest.timestamp, accountId, threadId]);
}

/** Chats whose unreadable business messages are asked again as a history page, per repair. */
const REPAIR_REFETCH_THREADS = 10;

/**
 * The phone does not answer "send this message again" for every old message, so the chats holding unreadable business messages
 * also ask for the history page before their newest message (ON_DEMAND): the phone sends those messages again and
 * saveWaMessage fills the rows in. The newest message itself stays with the per-message request above.
 */
async function refetchUnsupportedThreads(db: WaDb, accountId: string): Promise<number> {
  const threads = db.query<{ thread_id: string; n: number }>(
    `SELECT thread_id, COUNT(*) AS n FROM messages
     WHERE owner_zalo_id = ? AND channel = 'whatsapp' AND msg_type = 'unsupported'
     GROUP BY thread_id ORDER BY MAX(timestamp) DESC LIMIT ?`,
    [accountId, REPAIR_REFETCH_THREADS]);
  let asked = 0;
  for (const t of threads) {
    const newest = db.queryOne<WaHistoryAnchor>(
      `SELECT msg_id, sender_id, is_sent, timestamp, msg_type, attachments FROM messages
       WHERE owner_zalo_id = ? AND thread_id = ? AND channel = 'whatsapp' AND msg_id NOT LIKE 'wa_sys_%'
       ORDER BY timestamp DESC LIMIT 1`,
      [accountId, t.thread_id]);
    if (!newest) continue;
    try {
      const res = await requestWaHistoryBefore(accountId, t.thread_id, newest, Math.min(50, Number(t.n) + 10));
      if (res.requested) asked += 1;
    } catch (err: any) {
      waWarn(`${accountId}: asking again for a history page failed: ${err?.code || err?.message || err}`);
      if (err?.code === 'NOT_CONNECTED' || err?.code === 'NOT_LOGGED_IN') break;
    }
    for (let i = 0; i < REPAIR_REREQUEST_RESTS; i++) await waDeps().rest();
  }
  return asked;
}

/** Asks the phone to send again the newest messages an older version could not read (business templates, buttons, lists...). */
async function rerequestUnsupported(db: WaDb, accountId: string): Promise<number> {
  const rows = db.query<{ msg_id: string; thread_id: string; sender_id: string; is_sent: number }>(
    `SELECT msg_id, thread_id, sender_id, is_sent FROM messages
     WHERE owner_zalo_id = ? AND channel = 'whatsapp' AND msg_type = 'unsupported' ORDER BY timestamp DESC LIMIT ?`,
    [accountId, REPAIR_REREQUEST_MAX]);
  let asked = 0;
  for (const r of rows) {
    const chat = normalizeWaJid(r.thread_id);
    const group = isWaGroupJid(chat);
    try {
      await waDeps().rpc(accountId, 'requestUnavailable', {
        chat, id: r.msg_id, ...(group && r.is_sent !== 1 && r.sender_id ? { sender: normalizeWaJid(r.sender_id) } : {}),
      }, 15_000);
      asked += 1;
    } catch (err: any) {
      waWarn(`${accountId}: asking again for an unreadable message failed: ${err?.code || err?.message || err}`);
      if (err?.code === 'NOT_CONNECTED' || err?.code === 'NOT_LOGGED_IN') break;
    }
    // The phone answers each request with a full message: leave it a moment
    for (let i = 0; i < REPAIR_REREQUEST_RESTS; i++) await waDeps().rest();
  }
  return asked;
}
