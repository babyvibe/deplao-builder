/**
 * What a person does with a comment of a Facebook Page, wherever it is shown: in the right-click menu of its conversation and in the
 * post with all its comments. Each action tells how it went; the screens follow through 'fbp:event' comments. No React here.
 */
import { showConfirm } from '@/components/common/ConfirmDialog';
import { writeClipboardText } from '@/lib/app/clipboard';
import { openConversation } from '@/lib/chat/conversations/openConversation';
import { openExternalLink } from '@/lib/chat/links/externalLink';
import { commentStateOf } from '@/lib/facebookPage/fbpComments';
import { fbpIpc, type FbpResult } from '@/lib/facebookPage/fbpIpc';
import { extractAttachments } from '@/lib/media/mediaResolver';
import { useAppStore } from '@/store/app/appStore';
import { useChatStore } from '@/store/chat/chatStore';
import { fbpThreadKey, useFbpPostStore } from '@/store/facebookPage/fbpPostStore';
import type { FbpStoredComment } from '../../../../../models/facebookPage/comments';
import { commentFiles } from '../../../../../shared/facebookPage/commentMessage';
import { FBP_ENTRY, fbpCommentThread } from '../../../../../shared/facebookPage/ids';
import { tr } from '../../../../../shared/i18n';

/** A comment, as far as the actions care. */
export interface CommentTarget {
  accountId: string;
  id: string;
  postId: string;
  /** '' = written by the Page directly under the post: in no conversation. */
  threadId: string;
  fromPage: boolean;
  /** It stands directly under the post: Facebook deletes its answers along with it. */
  isRoot: boolean;
  link: string;
  hidden: boolean;
  privateReply: 'can' | 'done' | '';
  /** The Page's own words. With a sticker, a GIF or a video Facebook lets nobody but its own page change them. */
  canEdit: boolean;
}

const wordsCanChange = (files: Array<{ type?: string; id?: string }>): boolean => !files.length || (files[0].type === 'image' && !!files[0].id);

/** null = deleted. */
export function targetOfComment(accountId: string, one: FbpStoredComment): CommentTarget | null {
  if (one.deleted) return null;
  return {
    accountId, id: one.id, postId: one.postId, threadId: one.threadId, fromPage: one.fromPage, isRoot: !one.parentId, link: one.link,
    hidden: !!one.hidden, privateReply: (!one.fromPage && one.privateReply) || '', canEdit: one.fromPage && wordsCanChange(commentFiles(one)),
  };
}

/** null = the message is no comment, one that is still being sent, or a deleted one. */
export function targetOfMessage(msg: any): CommentTarget | null {
  const state = commentStateOf(msg);
  if (!state || msg.is_recalled) return null;
  const fromPage = Number(msg.is_sent) === 1;
  const files = (extractAttachments(msg) as any[]).filter((a) => a && a.type !== FBP_ENTRY.comment);
  return {
    accountId: String(msg.owner_zalo_id), id: String(msg.msg_id), postId: state.postId, threadId: String(msg.thread_id), fromPage, isRoot: !state.parentId,
    link: state.link, hidden: !!state.hidden, privateReply: (!fromPage && state.privateReply) || '', canEdit: fromPage && wordsCanChange(files),
  };
}

const say = (text: string, type: 'success' | 'error' | 'info' = 'success'): void => useAppStore.getState().showNotification(text, type);

/** The answer of a call, or null after telling why it failed. */
async function ask<T>(asked: Promise<FbpResult<T>>, failed: (reason: string) => string): Promise<({ success: true } & T) | null> {
  const res = await asked.catch((err: any) => ({ success: false as const, error: String(err?.message || err) }));
  if ('error' in res) {
    say(failed(res.error || tr('Lỗi không xác định')), 'error');
    return null;
  }
  return res;
}

export function copyCommentLink(target: CommentTarget): void {
  writeClipboardText(target.link).then(() => say(tr('Đã sao chép liên kết')), () => say(tr('Không sao chép được link'), 'error'));
}

export const openOnFacebook = (link: string): boolean => !!link && openExternalLink(link);

export async function hideComment(target: CommentTarget, hidden: boolean): Promise<void> {
  const res = await ask(fbpIpc.hideComment({ accountId: target.accountId, commentId: target.id, hidden }), (reason) => (hidden
    ? tr('Chưa ẩn được bình luận: {{reason}}', { reason }) : tr('Chưa bỏ ẩn được bình luận: {{reason}}', { reason })));
  if (res) say(hidden ? tr('Đã ẩn bình luận. Khách và bạn bè của họ vẫn thấy.') : tr('Đã bỏ ẩn bình luận'));
}

/** The Page's reaction, '' takes it back. false = refused; the user has been told why. */
export async function reactToComment(target: Pick<CommentTarget, 'accountId' | 'id'>, emoji: string): Promise<boolean> {
  return !!await ask(fbpIpc.reactToComment({ accountId: target.accountId, commentId: target.id, emoji }), (reason) => tr('Chưa thả được cảm xúc: {{reason}}', { reason }));
}

/** Asks first: Facebook gives nothing back. */
export async function deleteComment(target: CommentTarget): Promise<void> {
  const sure = await showConfirm({
    title: tr('Xoá bình luận này?'),
    message: target.isRoot
      ? tr('Bình luận và mọi trả lời bên dưới bị xoá hẳn khỏi Facebook, không lấy lại được.')
      : tr('Bình luận bị xoá hẳn khỏi Facebook, không lấy lại được.'),
    confirmText: tr('Xoá bình luận'), variant: 'danger',
  });
  if (!sure) return;
  const res = await ask(fbpIpc.deleteComment({ accountId: target.accountId, commentId: target.id }), (reason) => tr('Chưa xoá được bình luận: {{reason}}', { reason }));
  if (res) say(tr('Đã xoá bình luận'));
}

/** false = not changed; the user has been told why. */
export async function editComment(target: Pick<CommentTarget, 'accountId' | 'id'>, text: string): Promise<boolean> {
  const res = await ask(fbpIpc.editComment({ accountId: target.accountId, commentId: target.id, text }), (reason) => tr('Chưa sửa được bình luận: {{reason}}', { reason }));
  if (res) say(tr('Đã sửa bình luận'));
  return !!res;
}

/** Returns the Messenger chat the message went to; '' = not sent, and the user has been told why. */
export async function replyInPrivate(target: Pick<CommentTarget, 'accountId' | 'id'>, text: string): Promise<string> {
  const res = await ask(fbpIpc.replyPrivately({ accountId: target.accountId, commentId: target.id, text }), (reason) => tr('Chưa nhắn riêng được: {{reason}}', { reason }));
  if (res) say(tr('Đã nhắn riêng cho khách'));
  return res ? res.threadId : '';
}

/** From now on the composer of the conversation writes to the author of this comment in private (FbpCommentComposerBar). */
export function writeInPrivate(target: Pick<CommentTarget, 'accountId' | 'threadId' | 'id'>): void {
  useChatStore.getState().setReplyTo(null);
  useFbpPostStore.getState().setPrivate(target.accountId, target.threadId, target.id);
}

/**
 * The Messenger chat of a commenter, in the small window "Nhắn tin nhanh" over what is on the screen: closed again, the person goes on with
 * the next comment where they were. The window has a button to the conversation itself.
 */
export function openPrivateChat(accountId: string, customerId: string, who: { name?: string; picture?: string } = {}): void {
  if (!accountId || !customerId) return;
  const known = useChatStore.getState().contacts[accountId]?.find((c) => c.contact_id === customerId);
  useAppStore.getState().openQuickChat({
    zaloId: accountId,
    target: {
      userId: customerId, threadType: 0, phone: known?.phone || '',
      displayName: known?.alias || known?.display_name || who.name || tr('Người dùng Facebook'),
      avatarUrl: known?.avatar_url || who.picture || '',
    },
  });
}

/** The same, from a conversation of comments. */
export function openPrivateChatOf(accountId: string, threadId: string): void {
  const row = useChatStore.getState().contacts[accountId]?.find((c) => c.contact_id === threadId);
  openPrivateChat(accountId, fbpCommentThread(threadId)?.customerId || '', { name: row?.alias || row?.display_name, picture: row?.avatar_url });
}

/** The post a conversation of comments is about, with the newest comment of the customer in view; from any other conversation: the list. */
export function openPostOfThread(accountId: string, threadId: string): void {
  const { threads, openPosts } = useFbpPostStore.getState();
  const about = fbpCommentThread(threadId);
  if (!about) { openPosts(accountId); return; }
  const key = fbpThreadKey(accountId, threadId);
  const newest = [...(useChatStore.getState().messages[key] || [])].reverse().find((msg) => !msg.is_sent && !msg.is_recalled);
  openPosts(accountId, about.postId, { post: threads[key]?.post, commentId: newest?.msg_id });
}

/** The whole post, with this comment in view. */
export function showInPost(target: Pick<CommentTarget, 'accountId' | 'postId' | 'threadId' | 'id'>): void {
  const { threads, openPosts } = useFbpPostStore.getState();
  openPosts(target.accountId, target.postId, { post: threads[fbpThreadKey(target.accountId, target.threadId)]?.post, commentId: target.id });
}

/** The conversation of a commenter about this post. */
export function openCommentThread(accountId: string, threadId: string): void {
  useFbpPostStore.getState().closePosts();
  openConversation({ accountId, threadId, threadType: 0 });
}
