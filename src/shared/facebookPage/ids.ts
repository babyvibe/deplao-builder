/**
 * Facebook Page ids and limits (pure, main + renderer). Channel 'facebook_page': one account = one Page
 * (accounts.zalo_id = `fbp_<Page id>`), one conversation = one customer (thread id = their Facebook id), or one customer
 * under one post (`cmt_<post>_<customer>`: their comments and the Page's answers). All ids are text: they are longer than a
 * JS number holds.
 */
export const FBP_CHANNEL = 'facebook_page';
export const FBP_ACCOUNT_PREFIX = 'fbp_';

/** Longest text in one message, as the official API of Pages has it. */
export const FBP_MAX_TEXT = 2000;
/** Longest comment, counted in bytes (UTF-8): a Vietnamese letter with its marks takes two or three. */
export const FBP_MAX_COMMENT_BYTES = 8000;
/** Largest file Messenger takes. */
export const FBP_MAX_FILE_BYTES = 25 * 1024 * 1024;

/** Entries of the attachments column that only this channel writes. */
export const FBP_ENTRY = {
  /** Button or quick reply the customer pressed: { pressType, payload?, messageId? } */
  pressed: 'fbp.pressed',
  /** Quick replies offered under a message of the Page: { choices: [{ title, type?, image? }] } */
  choices: 'fbp.choices',
  /** Who answered: { name } an admin on another screen, { appId } an app through the official API */
  by: 'fbp.by',
  forwarded: 'fbp.forwarded',
  /** Facebook does not show this content to the Page */
  unavailable: 'fbp.unavailable',
  /** The message is a comment under a post: FbpCommentState (src/models/facebookPage/comments.ts) */
  comment: 'fbp.comment',
  /** A line of Facebook with a link, most of all to the ad, post or comment a chat came from: FbpSourceEntry (./messageSource) */
  source: 'fbp.source',
} as const;

const isId = (value: string): boolean => /^[1-9]\d{4,24}$/.test(value);

/** `fbp_<Page id>`; '' when it is not an id. */
export function fbpAccountId(pageId: unknown): string {
  const id = String(pageId ?? '').trim();
  return isId(id) ? `${FBP_ACCOUNT_PREFIX}${id}` : '';
}

/** Page id of an account id; '' when it is not an account of this channel. */
export function fbpPageId(accountId: unknown): string {
  const id = String(accountId ?? '').trim();
  const page = id.startsWith(FBP_ACCOUNT_PREFIX) ? id.slice(FBP_ACCOUNT_PREFIX.length) : '';
  return isId(page) ? page : '';
}

export const isFbpAccountId = (accountId: unknown): boolean => fbpPageId(accountId) !== '';

/** The conversation of one customer under one post. */
export const fbpCommentThreadId = (postId: string, customerId: string): string => `cmt_${postId}_${customerId}`;

/** Post and customer of a comment conversation; null for a chat. */
export function fbpCommentThread(threadId: unknown): { postId: string; customerId: string } | null {
  const found = /^cmt_(\d{5,25})_(\d{5,25})$/.exec(String(threadId ?? ''));
  return found ? { postId: found[1], customerId: found[2] } : null;
}

export const isFbpCommentThread = (threadId: unknown): boolean => fbpCommentThread(threadId) !== null;

/** The customer of a conversation, whichever kind it is. */
export const fbpPersonOf = (threadId: unknown): string => fbpCommentThread(threadId)?.customerId || String(threadId ?? '');

/** Leads to the personal profile of a customer as long as Facebook has not told its address. */
export const fbpProfileLink = (personId: string): string => (isId(personId) ? `https://www.facebook.com/profile.php?id=${personId}` : '');

/** Business Suite with this chat open, for what Facebook gives nobody else. */
export function suiteChatUrl(accountId: unknown, threadId: unknown): string {
  const page = fbpPageId(accountId);
  return `https://business.facebook.com/latest/inbox/all?asset_id=${page}&mailbox_id=${page}&selected_item_id=${encodeURIComponent(String(threadId ?? ''))}&thread_type=FB_MESSAGE`;
}

export const commentBytes = (text: string): number => new TextEncoder().encode(text).length;

/** Page id from what a user pastes: the id itself, or a Business Suite link (…?asset_id=123). '' when there is none. */
export function pageIdFromInput(text: unknown): string {
  const value = String(text ?? '').trim();
  if (isId(value)) return value;
  return ['asset_id', 'page_id', 'mailbox_id'].map((name) => new RegExp(`[?&#]${name}=(\\d+)`).exec(value)?.[1] ?? '').find(isId) ?? '';
}
