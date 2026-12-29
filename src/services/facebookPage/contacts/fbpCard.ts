/**
 * What Facebook tells the admins of a Page about a customer: the address of their personal profile, what they show everybody there (where they live,
 * work…), and contact details an admin noted in Business Suite. It is asked for when somebody has that customer before them, never for a whole list, and
 * kept for a week. All conversations of a person share it.
 */
import type { FbpCustomerCard } from '../../../models/facebookPage';
import { fbpPageId, fbpPersonOf, fbpProfileLink } from '../../../shared/facebookPage/ids';
import { ensureFbpTables } from '../accounts/fbpTables';
import { askCustomerCard } from '../comments/commentDocs';
import { readFacebook } from '../comments/commentGraph';
import { readCustomerCard } from '../comments/commentParse';
import { fbpDeps, fbpWarn, reasonOf, requireDb, type FbpDb } from '../fbpDeps';
import { askAdNumber } from '../ingest/fbpAds';
import { chatOf, type FbpChatPayload } from '../send/fbpSend';

const FRESH_MS = 7 * 24 * 3_600_000;

/** Questions on their way: a second screen waits for the same answer. */
const asking = new Map<string, Promise<FbpCustomerCard>>();

/**
 * `known`: only what is here, however old, and null when Facebook was never asked. `again`: ask Facebook even if the card is fresh. Without an answer
 * the older card is still good.
 */
export async function customerCard(p: FbpChatPayload & { known?: boolean; again?: boolean }): Promise<{ card: FbpCustomerCard | null }> {
  const { accountId, threadId } = chatOf(p, { comments: true });
  const db = requireDb();
  ensureFbpTables(db);
  const personId = fbpPersonOf(threadId);
  const known = storedCard(db, accountId, personId);
  if (p.known) return { card: known };
  // Somebody looks at this customer: the moment to learn which ad brought them. The lists and the panel hear of it by the row
  void askAdNumber(accountId, threadId, { look: true }).catch((err) => fbpWarn(`the ad of a chat stayed without a number: ${reasonOf(err)}`));
  if (known && !p.again && fbpDeps().now() - known.readAt < FRESH_MS) return { card: known };
  const key = `${accountId}|${personId}`;
  let answer = asking.get(key);
  if (!answer) {
    answer = ask(accountId, personId).finally(() => asking.delete(key));
    asking.set(key, answer);
  }
  try {
    return { card: await answer };
  } catch (err) {
    if (!known) throw err;
    fbpWarn(`the card of a customer stays as it was: ${reasonOf(err)}`);
    return { card: known };
  }
}

async function ask(accountId: string, personId: string): Promise<FbpCustomerCard> {
  const lines = await readFacebook(accountId, askCustomerCard(fbpPageId(accountId), personId));
  // Somebody Facebook has no card of still has a profile
  const told = readCustomerCard(lines, fbpDeps().serverNow(accountId)) ?? { link: '', lines: [], utcOffset: null };
  const card: FbpCustomerCard = { ...told, link: told.link || fbpProfileLink(personId), readAt: fbpDeps().now() };
  requireDb().run(
    `INSERT INTO fbp_people (owner_zalo_id, person_id, link, lines, utc_offset, read_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner_zalo_id, person_id) DO UPDATE SET link = excluded.link, lines = excluded.lines, utc_offset = excluded.utc_offset, read_at = excluded.read_at`,
    [accountId, personId, card.link, JSON.stringify(card.lines), card.utcOffset, card.readAt],
  );
  return card;
}

function storedCard(db: FbpDb, accountId: string, personId: string): FbpCustomerCard | null {
  const row = db.queryOne<any>(`SELECT link, lines, utc_offset, read_at FROM fbp_people WHERE owner_zalo_id = ? AND person_id = ?`, [accountId, personId]);
  if (!row) return null;
  let lines: FbpCustomerCard['lines'] = [];
  try { lines = JSON.parse(row.lines || '[]'); } catch { /* asked for again when it is old */ }
  return { link: String(row.link || ''), lines: Array.isArray(lines) ? lines : [], utcOffset: row.utc_offset == null ? null : Number(row.utc_offset), readAt: Number(row.read_at) || 0 };
}

export function resetFbpCardsForTests(): void {
  asking.clear();
}
