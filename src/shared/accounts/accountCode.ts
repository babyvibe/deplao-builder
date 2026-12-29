/**
 * Account code: what deplaoapp.com gets in place of an account id (main + renderer).
 *
 * The id of an account names a person or a shop: a WhatsApp id is the phone number itself, a Facebook Page id opens the Page.
 * Counting the accounts in use needs none of that, only the same value for the same account every day. So the id is hashed on
 * this machine and only the code leaves it.
 *
 * - Same account → same code, on any day, any machine and after a reinstall: one account is one row on the server.
 * - The key below is public (the source is public), so the code alone could still be matched against a list of guessed ids. The
 *   server hashes the code once more with a secret of its own before storing it (backend: src/lib/accountId.ts).
 * - The server computes the same code from the plain ids that versions before 26.12.7 send, so an account that updates the app
 *   keeps its row. Never change the key, the text that is hashed or the length: every account would count again as a new one.
 */
const ACCOUNT_CODE_KEY = 'deplaoapp.com/account-code/v1';
const ACCOUNT_CODE_PREFIX = 'acc1_';
const ACCOUNT_CODE_LENGTH = 32;

/** Code of one account. `id` is the text older versions sent: see `trackedPages` in TrackingService. */
export async function accountCode(id: string): Promise<string> {
  const { subtle } = globalThis.crypto;
  const bytes = new TextEncoder();
  const key = await subtle.importKey('raw', bytes.encode(ACCOUNT_CODE_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = new Uint8Array(await subtle.sign('HMAC', key, bytes.encode(id.trim())));
  const base64url = btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_');
  return ACCOUNT_CODE_PREFIX + base64url.slice(0, ACCOUNT_CODE_LENGTH);
}
