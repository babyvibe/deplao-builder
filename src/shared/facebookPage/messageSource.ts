/**
 * Facebook's notice lines that say where a conversation came from (pure, main + renderer): the customer answered an ad or a post, or the Page
 * answered a comment in private. The words of the line tell which of them; the thing itself is behind a link that comes beside the line. The
 * link, and what was found behind it, are kept with the line in the attachments entry FBP_ENTRY.source.
 */
import { FBP_ENTRY } from './ids';

export type FbpSourceKind = 'ad' | 'post' | 'comment';

/** The ad's own words and picture: they may differ from those of its post. */
export interface FbpSourceAd { title: string; subtitle: string; picture: string }

/** Has no field `id` on purpose: a system line whose first entry has one is read as a list of group members. */
export interface FbpSourceEntry {
  type: typeof FBP_ENTRY.source;
  /** '' = a link that leads to no post ("Tin nhắn gửi từ <app>"). */
  kind: FbpSourceKind | '';
  /** '' = Facebook gave none, or Deplao stored the line before it read them. */
  url: string;
  /** Facebook's words for the link. */
  title?: string;
  /** The post behind the link, once it was found. */
  postId?: string;
  ad?: FbpSourceAd;
  /** When Facebook did not show the post the last time. */
  missedAt?: number;
}

/** A post Facebook did not show is asked for again after this time, or when the user says so. */
const AGAIN_MS = 24 * 3_600_000;
export const missedLately = (entry: Pick<FbpSourceEntry, 'missedAt'> | null, now: number): boolean => !!entry?.missedAt && now - entry.missedAt < AGAIN_MS;

/** Facebook's own sentences, in the languages an admin of a Vietnamese shop uses: data, never translated. */
const WORDS: Array<[FbpSourceKind, RegExp]> = [
  ['ad', /đã trả lời (một )?quảng cáo|\b(replied|responded) to (an|your) ad\b/i],
  ['post', /đã trả lời (về )?(một )?bài viết|\b(replied|responded) (to|about) (a|your) post\b/i],
  ['comment', /phản hồi bình luận của người dùng|\bresponding to a user comment\b/i],
];

/** `link`: what came beside the line, with Facebook's name for its kind ("admin_msg_ad_reply"). '' = it is about no post. */
export function sourceKindOf(text: unknown, link: { url?: string; type?: string } = {}): FbpSourceKind | '' {
  if (/(^|_)ads?(_|$)/.test(link.type || '')) return 'ad';
  const said = WORDS.find(([, words]) => words.test(String(text ?? '')))?.[0];
  if (said) return said;
  if (commentOfLink(link.url)) return 'comment';
  return isPostLink(link.url) ? 'post' : '';
}

/** Facebook writes "Customer" where it leaves out the name. */
export const noticeWords = (words: unknown, name: string | undefined): string => {
  const said = String(words ?? '');
  return name ? said.replace(/^Customer\b/, () => name) : said;
};

/** An address of Facebook the way a signed-in browser opens it (its short ones lead there); '' = it is none. */
export function facebookAddress(link: unknown): string {
  try {
    const url = new URL(String(link ?? ''));
    if (!/^https?:$/.test(url.protocol)) return '';
    const host = /^fb\.(me|watch)$/i.test(url.hostname) ? url.hostname : /(^|\.)(facebook|fb)\.com$/i.test(url.hostname) ? 'www.facebook.com' : '';
    return host && `https://${host}${url.pathname}${url.search}`;
  } catch { return ''; }
}

const partsOf = (link: unknown): { path: string; query: URLSearchParams } | null => {
  const address = facebookAddress(link);
  if (!address) return null;
  const url = new URL(address);
  return { path: url.pathname, query: url.searchParams };
};

export function isPostLink(link: unknown): boolean {
  const parts = partsOf(link);
  return !!parts && (['story_fbid', 'fbid'].some((name) => parts.query.has(name)) || /\/(posts|videos|photos?|reel|watch|share|permalink)(\/|\.php|$)/.test(parts.path));
}

/** The post as the link names it: its number, or the code Facebook puts in its place (`pfbid…`). '' = it names a photo, a video, or nothing. */
export function postOfLink(link: unknown): string {
  const parts = partsOf(link);
  if (!parts) return '';
  const named = parts.query.get('story_fbid') || /\/posts\/(?:[^/]+\/)?(\d+|pfbid\w+)\/?$/.exec(parts.path)?.[1] || /^\/\d+_(\d+)\/?$/.exec(parts.path)?.[1] || '';
  return /^(\d{5,25}|pfbid\w+)$/.test(named) ? named : '';
}

/** Number of the comment a link points at (an answer before the comment it stands under); '' = none. */
export function commentOfLink(link: unknown): string {
  const query = partsOf(link)?.query;
  const id = query?.get('reply_comment_id') || query?.get('comment_id') || '';
  if (/^\d{5,25}$/.test(id)) return id;
  // Newer addresses carry the name of the comment: base64 of comment:<post>_<number>
  try { return /^comment:\d+_(\d{5,25})$/.exec(atob(id))?.[1] || ''; } catch { return ''; }
}

/** The entry of a line; null = it has none. Takes the column as it is stored, or the list. */
export function sourceEntryOf(attachments: unknown): FbpSourceEntry | null {
  let list = attachments;
  if (typeof list === 'string') {
    if (!list.includes(FBP_ENTRY.source)) return null;
    try { list = JSON.parse(list); } catch { return null; }
  }
  return Array.isArray(list) ? (list.find((a) => a?.type === FBP_ENTRY.source) as FbpSourceEntry | undefined) ?? null : null;
}
