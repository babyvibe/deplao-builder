/**
 * What the rest of Deplao asks of a Facebook Page (IPC, workflow, CRM, API): one payload object in, a plain object out,
 * BridgeError on failure. Whatever is said in a comment conversation (`cmt_<post>_<customer>`) goes under the post, in public.
 */
import { isFbpCommentThread } from '../../../shared/facebookPage/ids';
import { markCommentsRead } from '../comments/commentPosts';
import * as comments from '../comments/commentSend';
import type { FbpLoadResult } from '../history/fbpHistory';
import * as chats from './fbpChats';
import * as messages from './fbpSend';

export * from './fbpSend';
export * from './fbpChats';
export * from '../comments/commentPosts';
export { chatSource, messageSource } from '../comments/messageSource';
export { customerCard } from '../contacts/fbpCard';
export {
  answerComment, commentOnPost, deleteComment, editComment, hideComment, reactToComment, replyPrivately, type CommentPayload,
} from '../comments/commentSend';

const either = <P extends { threadId: string }, R>(chat: (p: P) => Promise<R>, comment: (p: P) => Promise<R>) =>
  (p: P): Promise<R> => (isFbpCommentThread(p?.threadId) ? comment(p) : chat(p));

export const sendText = either(messages.sendText, comments.answerText);
export const sendMedia = either(messages.sendMedia, comments.answerMedia);
export const sendAlbum = either(messages.sendAlbum, comments.answerPhotos);
export const sendVoice = either(messages.sendVoice, comments.noVoice);
export const react = either(messages.react, (p) => comments.reactToComment({ accountId: p.accountId, commentId: p.msgId, emoji: p.emoji }));
export const markRead = either(chats.markRead, async (p) => {
  await markCommentsRead(messages.chatOf(p, { comments: true }).accountId, p.threadId);
  return {} as Record<string, never>;
});

/** Comments come with their post: there is nothing more to ask for in one conversation. */
const allHere = async (): Promise<FbpLoadResult> => ({ inserted: 0, hasMore: false });
export const openThread = either(chats.openThread, allHere);
export const loadMoreHistory = either(chats.loadMoreHistory, allHere);
