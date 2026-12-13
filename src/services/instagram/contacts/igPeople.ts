/**
 * People of an Instagram account: everyone seen as a sender, participant, mention or profile (ig_people), keyed by
 * FB id (the id of senders and participants; a DM conversation id is the other person's FB id) with the IG id kept for
 * getProfile. Instagram gives no phone number (contacts.phone stays empty).
 *
 * Pictures stay CDN links (like the Messenger account picture rule): every thread / message brings a fresh signed link,
 * which replaces the stored one; refreshIgPersonProfile asks the bridge when a link failed in the UI.
 */
import type { IgParticipant } from '../../../models/instagram';
import { IG, igDeps, igWarn, requireDb, safeEmit, safeEmitIg, type IgDb } from '../ingest/igIngestDeps';
import { ensureIgTables, igSelfId, rememberIgSelfId } from '../ingest/igSchema';

export interface IgPersonInput {
  id?: string;
  igid?: string;
  username?: string;
  fullName?: string;
  avatarUrl?: string;
  isSelf?: boolean;
  isVerified?: boolean;
}

export interface IgPersonRow {
  person_id: string;
  igid: string;
  username: string;
  full_name: string;
  avatar: string;
}

/** Display name of a person: full name, else @username, else ''. */
export function igPersonName(p: { full_name?: string; username?: string } | null | undefined): string {
  return String(p?.full_name || '').trim() || (p?.username ? `@${p.username}` : '');
}

/**
 * Saves a person (empty fields never erase known ones) and refreshes the DM conversation row of that person (name when
 * still empty / the id, fresh picture). The own account: remembers the own FB id and renews the account picture.
 */
export function upsertIgPerson(db: IgDb, accountId: string, p: IgPersonInput | null | undefined): void {
  const id = String(p?.id || '').trim();
  if (!id) return;
  const now = igDeps().now();
  db.run(
    `INSERT INTO ig_people (owner_zalo_id, person_id, igid, username, full_name, avatar, is_verified, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner_zalo_id, person_id) DO UPDATE SET
       igid = CASE WHEN excluded.igid != '' THEN excluded.igid ELSE ig_people.igid END,
       username = CASE WHEN excluded.username != '' THEN excluded.username ELSE ig_people.username END,
       full_name = CASE WHEN excluded.full_name != '' THEN excluded.full_name ELSE ig_people.full_name END,
       avatar = CASE WHEN excluded.avatar != '' THEN excluded.avatar ELSE ig_people.avatar END,
       is_verified = CASE WHEN excluded.is_verified = 1 THEN 1 ELSE ig_people.is_verified END,
       updated_at = excluded.updated_at`,
    [accountId, id, String(p?.igid || ''), String(p?.username || ''), String(p?.fullName || ''), String(p?.avatarUrl || ''),
      p?.isVerified ? 1 : 0, now],
  );
  if (p?.isSelf) {
    rememberIgSelfId(db, accountId, id);
    renewOwnAvatar(db, accountId, String(p.avatarUrl || ''));
    return;
  }
  const name = String(p?.fullName || '').trim() || (p?.username ? `@${p.username}` : '');
  const avatar = String(p?.avatarUrl || '');
  if (!name && !avatar) return;
  // DM conversation of this person: the conversation id is the person's FB id.
  db.run(
    `UPDATE contacts SET
       display_name = CASE WHEN ? != '' AND (display_name = '' OR display_name = contact_id OR display_name != ?) THEN ? ELSE display_name END,
       avatar_url = CASE WHEN ? != '' THEN ? ELSE avatar_url END
     WHERE owner_zalo_id = ? AND contact_id = ? AND channel = '${IG}' AND contact_type = 'user'`,
    [name, name, name, avatar, avatar, accountId, id],
  );
}

export function upsertIgPeople(db: IgDb, accountId: string, list: Array<IgPersonInput | IgParticipant> | null | undefined): void {
  for (const p of list || []) upsertIgPerson(db, accountId, p as IgPersonInput);
}

export function igPerson(db: IgDb, accountId: string, personId: string): IgPersonRow | null {
  if (!personId) return null;
  return db.queryOne<IgPersonRow>(
    `SELECT person_id, igid, username, full_name, avatar FROM ig_people WHERE owner_zalo_id = ? AND person_id = ?`,
    [accountId, personId],
  ) ?? null;
}

/** Names of several people for a system line ("Lan, Hoa"); unknown ids fall back to `fallback`. */
export function igPeopleNames(db: IgDb, accountId: string, ids: string[], fallback: string): string {
  const names = ids.map((id) => igPersonName(igPerson(db, accountId, id))).filter(Boolean);
  return names.length ? names.join(', ') : fallback;
}

/** The account picture is a CDN link (never a file): replaced when Instagram sends a different one. */
function renewOwnAvatar(db: IgDb, accountId: string, avatarUrl: string): void {
  if (!avatarUrl) return;
  try {
    const changed = db.runChanges(
      `UPDATE accounts SET avatar_url = ? WHERE zalo_id = ? AND COALESCE(avatar_url, '') != ?`,
      [avatarUrl, accountId, avatarUrl],
    );
    if (changed > 0) safeEmit('event:accountProfile', { zaloId: accountId, avatar_url: avatarUrl });
  } catch {
    // accounts table missing (tests) or locked: the next thread brings the link again
  }
}

const profileLookups = new Map<string, number>();
const PROFILE_LOOKUP_GAP_MS = 60_000;

/**
 * Fresh name / picture of a person from Instagram (getProfile by IG id). Used when a picture link failed in the UI (CDN links
 * expire). `personId` = the account id means the account itself: its own picture is renewed too. At most one lookup per person
 * per minute. Returns the saved row, null when unknown or refused.
 */
export async function refreshIgPersonProfile(accountId: string, personIdInput: string): Promise<IgPersonRow | null> {
  const db = requireDb();
  ensureIgTables(db);
  const selfId = igSelfId(db, accountId);
  const personId = personIdInput === accountId && selfId ? selfId : personIdInput;
  const known = igPerson(db, accountId, personId);
  const igid = known?.igid || '';
  if (!igid) return known;
  const key = `${accountId}|${personId}`;
  const now = igDeps().now();
  if (now - (profileLookups.get(key) || 0) < PROFILE_LOOKUP_GAP_MS) return known;
  profileLookups.set(key, now);
  try {
    const res: any = await igDeps().rpc(accountId, 'getProfile', { igid });
    const p = res?.participant;
    if (!p) return known;
    upsertIgPerson(db, accountId, { ...p, id: personId, ...(selfId && personId === selfId ? { isSelf: true } : {}) });
    const row = igPerson(db, accountId, personId);
    safeEmitIg('profileUpdated', accountId, {
      userId: personId, name: igPersonName(row), username: row?.username || '', avatarUrl: row?.avatar || '',
    });
    return row;
  } catch (err: any) {
    igWarn(`getProfile ${personId} failed: ${err?.code || err?.message || err}`);
    return known;
  }
}
