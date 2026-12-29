/**
 * A customer of a Page can have several rows in `contacts`: the Messenger chat, and one for each post they commented on. What the user
 * writes about the person (phone number, birthday, gender) is the same in all of them: a number noted under a comment has to be
 * there when that person becomes a customer in the CRM.
 */
import type { PersonField } from '../../../shared/crm/personDetails';
import { fbpPersonOf } from '../../../shared/facebookPage/ids';
import type { FbpDb } from '../fbpDeps';

const OTHERS = `owner_zalo_id = ? AND contact_id != ?
  AND contact_id IN (SELECT ? UNION SELECT thread_id FROM fbp_comments WHERE owner_zalo_id = ? AND author_id = ? AND thread_id != '')`;

function others(accountId: string, contactId: string): string[] {
  const person = fbpPersonOf(contactId);
  return [accountId, contactId, person, accountId, person];
}

/** A conversation has just begun: it starts with what is known of the person. */
export function takePersonDetails(db: FbpDb, accountId: string, contactId: string): void {
  const known = db.queryOne<{ phone: string; gender: number | null; birthday: string | null }>(
    `SELECT phone, gender, birthday FROM contacts WHERE ${OTHERS} AND (COALESCE(phone, '') != '' OR gender IS NOT NULL OR COALESCE(birthday, '') != '') LIMIT 1`,
    others(accountId, contactId),
  );
  if (!known) return;
  db.run(`UPDATE contacts SET phone = ?, gender = ?, birthday = ? WHERE owner_zalo_id = ? AND contact_id = ?`, [known.phone || '', known.gender, known.birthday, accountId, contactId]);
}

/**
 * They were written down in this conversation: the others follow. `byHand`: the fields a person has edited, also emptied. Any other that is
 * empty only means that this row does not know it, and must not take it from the others.
 */
export function sharePersonDetails(db: FbpDb, accountId: string, contactId: string, byHand: readonly PersonField[]): void {
  const own = db.queryOne<{ phone: string; gender: number | null; birthday: string | null }>(
    `SELECT phone, gender, birthday FROM contacts WHERE owner_zalo_id = ? AND contact_id = ?`, [accountId, contactId],
  );
  if (!own) return;
  const known: Record<PersonField, string> = {
    phone: `COALESCE(NULLIF(?, ''), phone)`, gender: 'COALESCE(?, gender)', birthday: `COALESCE(NULLIF(?, ''), birthday)`,
  };
  const value = (field: PersonField) => `${field} = ${byHand.includes(field) ? '?' : known[field]}`;
  db.run(`UPDATE contacts SET ${value('phone')}, ${value('gender')}, ${value('birthday')} WHERE ${OTHERS}`, [own.phone || '', own.gender, own.birthday, ...others(accountId, contactId)]);
}
