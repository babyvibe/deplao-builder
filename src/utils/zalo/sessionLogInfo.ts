/**
 * What a log line may say about a stored login session: its kind and its length, never a piece of it. Logs end up in bug
 * reports and screenshots, and whoever holds the session is signed in to the account.
 */
export function sessionLogInfo(session: string | null | undefined): string {
  const text = String(session ?? '').trim();
  if (!text) return 'empty';
  return `${text.startsWith('[') || text.startsWith('{') ? 'JSON' : 'not JSON'}, ${text.length} chars`;
}
