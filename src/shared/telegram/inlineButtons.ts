/**
 * Inline keyboard of a Telegram bot message, shared by main and renderer. The `messages.inline_buttons` column holds the
 * button rows as JSON. A callback button is pressed by [row][column], so positions must never change on the way.
 */
export interface TelegramInlineButton {
  text: string;
  /** url_auth = log in with Telegram: messages.requestUrlAuth needs a buttonId. */
  type: 'url' | 'url_auth' | 'webview' | 'callback';
  url?: string;
  buttonId?: number;
  /** Fingerprint of what a callback button does: two buttons with the same label may act on different things. */
  key?: string;
}

/** Stored column (JSON string) or an array → button rows. Empty rows and unknown buttons are kept in place. */
export function parseInlineButtonRows(column: unknown): TelegramInlineButton[][] {
  let rows: unknown = column;
  if (typeof column === 'string') {
    try { rows = JSON.parse(column); } catch { return []; }
  }
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => (Array.isArray(row)
    ? row.map((button) => (button && typeof button === 'object' ? button : { text: '', type: 'callback' }) as TelegramInlineButton)
    : []));
}

export function hasInlineButtons(rows: TelegramInlineButton[][]): boolean {
  return rows.some((row) => row.length > 0);
}

/** Whether the button on screen still is the callback button now at its position. */
export function sameInlineButton(shown: { text: string; key?: string }, current: TelegramInlineButton): boolean {
  return current.type === 'callback' && current.text === shown.text
    && (!shown.key || !current.key || shown.key === current.key);
}

/** The column has to be checked against Telegram: unknown, or saved by a version that stored no button keys. */
export function needsInlineButtonCheck(column: unknown): boolean {
  if (column === null || column === undefined || column === '') return true;
  return parseInlineButtonRows(column).some((row) => row.some((button) => button.type === 'callback' && !button.key));
}
