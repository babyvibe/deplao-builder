/**
 * Comments under the posts of a Facebook Page, as the chat window needs them (no React). A comment conversation is shown like a chat; what a
 * comment has beside its text (hidden, private message sent, its link) stands in the attachments entry FBP_ENTRY.comment of its message.
 */
import { extractAttachments } from '@/lib/media/mediaResolver';
import type { MessageItem } from '@/store/chat/chatStore';
import type { FbpCommentState, FbpPost, FbpStoredComment } from '../../../models/facebookPage/comments';
import { commentEntry, commentFiles, commentReactions, commentWords } from '../../../shared/facebookPage/commentMessage';
import { FBP_ENTRY, FBP_MAX_COMMENT_BYTES, commentBytes, fbpCommentThread, isFbpCommentThread } from '../../../shared/facebookPage/ids';
import { dateTimeFormat, formatNumber, tr } from '../../../shared/i18n';

export { isFbpCommentThread };

const personOf = (threadId: string): string => fbpCommentThread(threadId)?.customerId || threadId;

/**
 * This conversation and the others with the same person: the Messenger chat, one for each post they commented on. A phone number written down in
 * one of them is that of all (services/facebookPage/contacts/fbpPerson). Any other channel: only the conversation itself.
 */
export function threadsOfPerson(rows: ReadonlyArray<{ contact_id: string }>, threadId: string): string[] {
  const person = personOf(threadId);
  return [threadId, ...rows.map((row) => row.contact_id).filter((id) => id !== threadId && personOf(id) === person)];
}

/** What a message is as a comment; null = it is none. */
export function commentStateOf(msg: any): FbpCommentState | null {
  if (!msg?.attachments || !isFbpCommentThread(msg.thread_id)) return null;
  return ((extractAttachments(msg) as any[]).find((a) => a?.type === FBP_ENTRY.comment) as FbpCommentState | undefined) ?? null;
}

/** Brings the message of an open conversation up to date with its comment. New links of its files come with 'mediaRefreshed'. */
export function commentMessagePatch(accountId: string, msg: MessageItem, one: FbpStoredComment): Partial<MessageItem> {
  const stored = (extractAttachments(msg) as any[]).filter((a) => a && a.type !== FBP_ENTRY.comment);
  const files = commentFiles(one);
  const same = stored.length === files.length && files.every((f, i) => !f.id || String(stored[i].id) === f.id);
  const media = same ? stored : files.map(({ type, url, previewUrl, id, width, height }) => ({ type, url, previewUrl, id, width, height }));
  return {
    content: commentWords(one), attachments: JSON.stringify([...media, commentEntry(one)]), reactions: commentReactions(accountId, one) as MessageItem['reactions'],
    // Without its photo it is a text; the other way round Facebook does not allow
    ...(files.length || !stored.length ? {} : { msg_type: 'text' }),
  };
}

/** Length of the comment being typed: shown from 80 % of what Facebook takes. It counts bytes, so the rest is told in Vietnamese letters (about two each). */
export function commentCounter(text: string): { show: boolean; remaining: number; over: boolean } {
  const rest = FBP_MAX_COMMENT_BYTES - (text.length > FBP_MAX_COMMENT_BYTES / 4 ? commentBytes(text) : 0);
  return { show: rest < FBP_MAX_COMMENT_BYTES * 0.2, remaining: Math.floor(rest / 2), over: rest < 0 };
}

/** First words of a post, for one line; '' = it has none (only a picture). */
export const postTitle = (post: Pick<FbpPost, 'text'> | null | undefined, max = 140): string => {
  const text = (post?.text || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
};

const THIS_YEAR: Intl.DateTimeFormatOptions = { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
const OLDER: Intl.DateTimeFormatOptions = { day: '2-digit', month: '2-digit', year: 'numeric' };

/** When a post or a comment was written, as short as it can be told. */
export const postDate = (at: number): string => (at ? dateTimeFormat(new Date(at).getFullYear() === new Date().getFullYear() ? THIS_YEAR : OLDER).format(at) : '');

/** `{{count}}` with the separators of the language; the bare number next to it picks "comment" or "comments". */
export const counted = (n: number): { count: string; n: number } => ({ count: formatNumber(n), n });

/** How many comments a post has; until somebody counted them, when the last one came. '' = nothing is known. */
function commentFact({ comments, uncounted, changedAt = 0 }: Pick<FbpPost, 'comments' | 'uncounted'> & Partial<Pick<FbpPost, 'changedAt'>>): string {
  if (comments > 0) return tr('{{count}} bình luận', counted(comments));
  if (!uncounted) return tr('Chưa có bình luận');
  return changedAt ? tr('Bình luận mới nhất {{time}}', { time: postDate(changedAt) }) : '';
}

/** "20:15 26-12 · 13 bình luận · 5 cảm xúc" */
export const postFacts = (post: Pick<FbpPost, 'at' | 'comments' | 'reactions' | 'uncounted'> & Partial<Pick<FbpPost, 'changedAt'>>): string => [
  postDate(post.at),
  commentFact(post),
  post.reactions > 0 ? tr('{{count}} cảm xúc', counted(post.reactions)) : '',
].filter(Boolean).join(' · ');
