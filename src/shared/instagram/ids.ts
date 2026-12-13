/**
 * Instagram id helpers (pure, main + renderer).
 *
 * - Account id in Deplao: `ig_<igid>` (accounts.zalo_id); igid = Instagram user id (ds_user_id).
 * - Thread / user ids are large numbers: always kept as strings, never passed through Number().
 * - Message ids look like `mid.$cAAB...`: contain dots, never numeric, never split on '_' or '.'.
 */

export const IG_ACCOUNT_PREFIX = 'ig_';

/** Any id value (string, number, bigint) as a trimmed string; '' when empty. Numbers above 2^53 must arrive as strings. */
export function igIdString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return Number.isFinite(value) ? String(Math.trunc(value)) : '';
  return String(value).trim();
}

export function isNumericId(value: unknown): boolean {
  return /^\d+$/.test(igIdString(value));
}

/** `ig_<igid>` from an igid (an id that already has the prefix is returned as is). */
export function igAccountId(igid: unknown): string {
  const id = igIdString(igid);
  if (!id) return '';
  return id.startsWith(IG_ACCOUNT_PREFIX) ? id : `${IG_ACCOUNT_PREFIX}${id}`;
}

/** igid of a Deplao account id (`ig_123` → `123`); '' when it is not an Instagram account id. */
export function igidFromAccountId(accountId: unknown): string {
  const id = igIdString(accountId);
  if (!id.startsWith(IG_ACCOUNT_PREFIX)) return '';
  const igid = id.slice(IG_ACCOUNT_PREFIX.length);
  return isNumericId(igid) ? igid : '';
}

export function isInstagramAccountId(accountId: unknown): boolean {
  return igidFromAccountId(accountId) !== '';
}

/** Message id of Instagram (`mid.…`). */
export function isMid(value: unknown): boolean {
  return /^mid\.\S+$/.test(igIdString(value));
}

/** Thread id as stored (string of digits); '' when invalid. */
export function igThreadId(value: unknown): string {
  const id = igIdString(value);
  return isNumericId(id) ? id : '';
}

/** User id (fbid or igid) as stored; '' when invalid. */
export function igUserId(value: unknown): string {
  const id = igIdString(value);
  return isNumericId(id) ? id : '';
}

/** Compare two ids as strings (123 and "123" are equal; never compares as numbers). */
export function sameIgId(a: unknown, b: unknown): boolean {
  const x = igIdString(a);
  return x !== '' && x === igIdString(b);
}

/** Dedupe key of a message: (account, thread, message id). */
export function igMessageKey(accountId: string, threadId: unknown, messageId: unknown): string {
  return `${accountId}\u0000${igIdString(threadId)}\u0000${igIdString(messageId)}`;
}

/** offline_threading_id for an optimistic send: a string of digits (ms timestamp + random tail). */
export function makeIgOtid(now: number = Date.now(), random: () => number = Math.random): string {
  const tail = Math.floor(random() * 4_194_304).toString().padStart(7, '0');
  return `${Math.trunc(now)}${tail}`;
}
