/**
 * Call cards: a call is stored as a `chat.recommended` message with one of the two actions below on every channel that
 * reports calls (Zalo itself; Telegram and Facebook are saved in the same form). The spelling "recommened" is Zalo's own.
 */
export const CALL_ANSWERED_ACTION = 'recommened.calltime';
export const CALL_MISSED_ACTION = 'recommened.misscall';

const CARD_TYPES = new Set(['chat.recommended', 'chat.recommend']);

/** True for a call somebody answered: the two sides talked, whoever called. `content` = stored content, JSON text or object. */
export function isAnsweredCall(msgType: unknown, content: unknown): boolean {
  if (!CARD_TYPES.has(String(msgType ?? ''))) return false;
  if (content && typeof content === 'object') return (content as Record<string, unknown>).action === CALL_ANSWERED_ACTION;
  if (typeof content !== 'string' || !content.includes(CALL_ANSWERED_ACTION)) return false;
  try { return JSON.parse(content)?.action === CALL_ANSWERED_ACTION; } catch { return false; }
}

/** The same test as a SQL condition on a row of `messages` (alias `alias`), without parsing the JSON. */
export function answeredCallSql(alias: string): string {
  return `(${alias}.msg_type IN ('chat.recommended', 'chat.recommend') AND ${alias}.content LIKE '%"${CALL_ANSWERED_ACTION}"%')`;
}
