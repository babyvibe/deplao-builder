/**
 * What the composer does in a comment conversation of a Facebook Page. What it sends is a comment that everybody can read, to the quoted
 * comment or to the customer's newest one, or a private message to the author of one comment, in Messenger. No React here.
 */
import * as channelIpc from '@/lib/channels/channelIpc';
import { CHANNEL } from '@/lib/channels/channelHelper';
import { generateTempId, messageQueue } from '@/lib/chat/send/MessageQueue';
import { commentCounter } from '@/lib/facebookPage/fbpComments';
import ipc from '@/lib/ipc';
import { useChatStore, type MessageItem } from '@/store/chat/chatStore';
import { fbpThreadKey, useFbpPostStore } from '@/store/facebookPage/fbpPostStore';
import { FBP_MAX_TEXT } from '../../../../../shared/facebookPage/ids';
import { tr } from '../../../../../shared/i18n';
import type { ClipboardImage } from '../../composer/ClipboardImageStrip';
import { fbpTextCounter } from '../fbpMessageView';
import { replyInPrivate, targetOfMessage } from './fbpCommentActions';

export interface CommentPicture {
  /** On this computer; '' = an employee took it from the library of the shop, whose computer has the file. */
  path: string;
  libraryUuid?: string;
  /** Shown while a picture without a path is on its way. */
  preview?: string;
}

/** What stands in the way of sending this; '' = nothing. */
export function commentRefusal(text: string, pictures: number, inPrivate: boolean): string {
  if (!inPrivate) return commentCounter(text).over ? tr('Bình luận dài quá, bạn viết ngắn lại giúp nhé') : '';
  if (pictures) return tr('Nhắn riêng chỉ gửi được chữ. Bạn bỏ ảnh ra rồi gửi lại.');
  return fbpTextCounter(text).over ? tr('Tin nhắn quá dài: Facebook Page nhận tối đa {{max}} ký tự', { max: FBP_MAX_TEXT }) : '';
}

/** Pasted and dropped pictures become files. Fails when one cannot be written: half of an answer is not sent. */
export async function saveCommentPictures(images: ClipboardImage[]): Promise<CommentPicture[]> {
  const pictures: CommentPicture[] = [];
  for (const { path, libraryUuid, blob, dataUrl } of images) {
    if (path || libraryUuid) { pictures.push({ path: path || '', libraryUuid, preview: dataUrl }); continue; }
    const saved = await ipc.file?.saveTempBlob({ base64: dataUrl, ext: blob?.type.split('/')[1] || 'png' });
    if (!saved?.success || !saved.filePath) throw new Error(tr('Không lưu được ảnh để gửi'));
    pictures.push({ path: saved.filePath });
  }
  return pictures;
}

export interface CommentAnswer {
  accountId: string;
  threadId: string;
  text: string;
  pictures: CommentPicture[];
  /** The quoted comment, as the composer hands it to every channel. */
  quote: string | null;
}

/** Puts an answer on its way. A comment holds one picture: the text goes with the first one, the others follow as comments of their own. */
export function sendComments({ text, pictures, ...where }: CommentAnswer): void {
  if (!pictures.length) sendComment(where, text);
  pictures.forEach((picture, i) => sendComment(where, i ? '' : text, picture));
}

function sendComment({ accountId, threadId, quote }: Pick<CommentAnswer, 'accountId' | 'threadId' | 'quote'>, text: string, picture?: CommentPicture): void {
  const tempId = generateTempId();
  const type = picture ? 'image' : 'text';
  const channel = CHANNEL.FACEBOOK_PAGE;
  useChatStore.getState().addMessage(accountId, threadId, {
    msg_id: tempId, temp_id: tempId, owner_zalo_id: accountId, thread_id: threadId, thread_type: 0, sender_id: accountId, channel,
    content: text, msg_type: type, media_type: type, timestamp: Date.now(), is_sent: 1, status: 'sending', send_status: 'pending',
    ...(picture ? {
      attachments: JSON.stringify([{ type: 'image', localPath: picture.path || picture.preview }]),
      local_paths: JSON.stringify(picture.path ? { main: picture.path } : {}),
    } : {}),
    ...(quote ? { quote_data: quote } : {}),
  });
  messageQueue.enqueue({
    tempId, zaloId: accountId, threadId, threadType: 0, channel,
    sendFn: async () => {
      const to = { accountId, threadId, threadType: 0, body: text, quote };
      const { success, messageId, uncertain, error } = picture
        ? await channelIpc.sendAttachment(channel, { ...to, filePath: picture.path, fileType: 'image', ...(picture.libraryUuid ? { libraryUuid: picture.libraryUuid } : {}) })
        : await channelIpc.sendMessage(channel, to);
      return { success, msgId: messageId, uncertain, error };
    },
    onSuccess: () => useChatStore.getState().markReplied(accountId, threadId),
  });
}

/** Afterwards the composer answers in public again. false = not sent; the user has been told why. */
export async function sendInPrivate(accountId: string, threadId: string, commentId: string, text: string): Promise<boolean> {
  const underWay = (on: boolean) => useFbpPostStore.setState((s) => ({ privateSending: { ...s.privateSending, [fbpThreadKey(accountId, threadId)]: on } }));
  underWay(true);
  const sent = !!await replyInPrivate({ accountId, id: commentId }, text);
  underWay(false);
  if (!sent) return false;
  useFbpPostStore.getState().setPrivate(accountId, threadId, null);
  // Somebody who never wrote to the Page has a Messenger chat with it now
  void useFbpPostStore.getState().loadThread(accountId, threadId);
  return true;
}

export interface PrivateChoice {
  /** The comment a private message would answer; '' = Facebook allows none here. */
  target: string;
  /** One of the customer's comments has been answered in private. */
  done: boolean;
}

/** Which comment of a conversation a private message answers: the quoted one, else the newest that still can be. */
export function privateChoice(messages: readonly MessageItem[] | undefined, quotedId = ''): PrivateChoice {
  const comments = [...(messages || [])].sort((a, b) => b.timestamp - a.timestamp).map(targetOfMessage);
  const open = comments.filter((comment) => comment?.privateReply === 'can').map((comment) => comment!.id);
  return { target: open.includes(quotedId) ? quotedId : open[0] || '', done: comments.some((comment) => comment?.privateReply === 'done') };
}
