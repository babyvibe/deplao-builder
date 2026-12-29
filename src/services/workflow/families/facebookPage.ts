/**
 * Facebook Page workflow node family ('fbp.*' nodes, channel 'facebook_page'). Registered once at startup by
 * registerChannelWorkflowFamilies (./index.ts). Actions call the send services (src/services/facebookPage/send); a failed send
 * throws, so the engine marks the node as an error.
 */
import type { WorkflowNodeFamily } from '../WorkflowEngineService';
import type { FbpCommentState } from '../../../models/facebookPage/comments';
import { phoneIn } from '../../../shared/chat/phoneInText';
import { FBP_ENTRY, isFbpCommentThread } from '../../../shared/facebookPage/ids';
import { tr } from '../../../shared/i18n';
import { flattenChannelMessage, matchesChannelMessage, messageIdOf, requireFile, requireText, splitList, targetOf } from './common';

const send = () => require('../../facebookPage/send') as typeof import('../../facebookPage/send');

const FILE_NODES = new Set(['fbp.action.sendImage', 'fbp.action.sendVideo', 'fbp.action.sendFile', 'fbp.action.sendAudio']);

const COMMENT_TRIGGER = 'fbp.trigger.comment';
const COMMENT_NODES = new Set(['fbp.action.replyComment', 'fbp.action.privateReply', 'fbp.action.likeComment', 'fbp.action.hideComment', 'fbp.action.deleteComment']);

const outcome = (res: any) => ({ success: true, messageId: String(res?.messageId || ''), timestamp: res?.timestamp });

const entryOf = (attachments: unknown, type: string): any => (Array.isArray(attachments) ? attachments.find((a: any) => a?.type === type) : null);

/** What the customer pressed instead of typing: a button of a card or a quick reply, with the data the shop put behind it. */
function pressedOf(attachments: unknown): { isButton: boolean; buttonPayload: string } {
  const entry = entryOf(attachments, FBP_ENTRY.pressed);
  return { isButton: !!entry, buttonPayload: String(entry?.payload || '') };
}

/**
 * What the customer wrote or pressed; never a line Facebook puts into the chat itself (where the customer came from…).
 * cfg.pressed: 'typed' = not the presses, 'button' = only the presses, anything else = both.
 */
function takes(cfg: Record<string, any>, data: any): boolean {
  const { msgType, attachments } = flattenChannelMessage(data, 'facebook_page');
  if (msgType === 'system') return false;
  if (cfg.pressed !== 'typed' && cfg.pressed !== 'button') return true;
  return pressedOf(attachments).isButton === (cfg.pressed === 'button');
}

/** $trigger.* of a comment: a message event with the post it is under and what is to be known of it. */
function flattenComment(data: any): Record<string, any> {
  const flat = flattenChannelMessage(data, 'facebook_page');
  const state: Partial<FbpCommentState> = entryOf(flat.attachments, FBP_ENTRY.comment) || {};
  const phone = phoneIn(flat.content);
  return {
    ...flat, commentId: flat.messageId, commentLink: state.link || '', parentId: state.parentId || '', depth: state.depth || 0,
    postId: String(state.postId || data?.post?.id || ''), postText: String(data?.post?.text || ''), postLink: String(data?.post?.link || ''),
    // The number somebody leaves in a comment is what the look-up steps ask for.
    phone, hasPhone: !!phone, fromPhone: phone || flat.fromPhone, isFirst: (data?.message?.data ?? data?.data)?.first === true,
  };
}

/**
 * Comments of customers, never those of the Page itself. cfg.postIds: only under these posts (empty = all). cfg.level:
 * 'root' = written under the post, 'answer' = answers to a comment. cfg.phone: 'has' | 'none'. cfg.firstOnly: only the first
 * comment of each customer under a post.
 */
function matchesComment(cfg: Record<string, any>, data: any): boolean {
  const c = flattenComment(data);
  const posts = splitList(cfg.postIds);
  if (posts.length && !posts.includes(c.postId)) return false;
  if ((cfg.level === 'root' && c.parentId) || (cfg.level === 'answer' && !c.parentId)) return false;
  if ((cfg.phone === 'has' && !c.hasPhone) || (cfg.phone === 'none' && c.hasPhone)) return false;
  if (cfg.firstOnly && !c.isFirst) return false;
  return matchesChannelMessage({ ...cfg, ignoreOwn: true }, data);
}

async function runOnComment(type: string, cfg: Record<string, any>, ctx: any): Promise<Record<string, any>> {
  const accountId = targetOf(cfg, ctx, type, { needChat: false }).accountId;
  const commentId = String(cfg.commentId || ctx?.trigger?.commentId || '').trim();
  if (!commentId) throw new Error(tr('Bước này cần một bình luận: dùng trong workflow bắt đầu bằng "Khi khách bình luận bài viết"'));
  const s = send();
  const comment = { accountId, commentId };
  switch (type) {
    case 'fbp.action.replyComment': {
      const filePath = String(cfg.filePath || '').trim();
      const text = filePath ? String(cfg.message ?? '') : requireText(cfg.message, type);
      const written = await s.answerComment({ ...comment, text, ...(filePath ? { filePath } : {}) });
      return { ...outcome(written), commentId: written.commentId, threadId: written.threadId };
    }
    case 'fbp.action.privateReply':
      return { success: true, threadId: (await s.replyPrivately({ ...comment, text: requireText(cfg.message, type) })).threadId };
    case 'fbp.action.likeComment':
      await s.reactToComment({ ...comment, emoji: String(cfg.emoji || '👍') });
      return { success: true, commentId };
    case 'fbp.action.hideComment':
      await s.hideComment({ ...comment, hidden: cfg.mode !== 'unhide' });
      return { success: true, commentId, hidden: cfg.mode !== 'unhide' };
    default:
      await s.deleteComment(comment);
      return { success: true, commentId };
  }
}

export const facebookPageWorkflowFamily: WorkflowNodeFamily = {
  prefix: 'fbp.',
  channel: 'facebook_page',
  messageTrigger: 'fbp.trigger.message',
  commentTrigger: COMMENT_TRIGGER,
  matchesTrigger: (type, cfg, data) => (type === COMMENT_TRIGGER ? matchesComment(cfg, data) : takes(cfg, data) && matchesChannelMessage(cfg, data)),
  flattenTrigger: (type, data) => {
    if (type === COMMENT_TRIGGER) return flattenComment(data);
    const flat = flattenChannelMessage(data, 'facebook_page');
    return { ...flat, ...pressedOf(flat.attachments) };
  },
  async execute(node, cfg, ctx) {
    const type = String(node.type);
    if (type === 'fbp.trigger.message' || type === COMMENT_TRIGGER) return { ...ctx.trigger };
    if (COMMENT_NODES.has(type)) return runOnComment(type, cfg, ctx);

    const s = send();
    const target = targetOf(cfg, ctx, type);
    // In a comment conversation a message would go under the post, for everybody to read.
    if (isFbpCommentThread(target.threadId) && !['fbp.action.react', 'fbp.action.markAsRead'].includes(type)) {
      throw new Error(tr('Bước này gửi vào hội thoại tin nhắn, không dùng được cho bình luận. Dùng "Trả lời bình luận" hoặc "Nhắn riêng người bình luận".'));
    }
    const replyId = String(cfg.replyToMessageId || '').trim();
    if (type === 'fbp.action.sendMessage' || type === 'fbp.action.reply') {
      const replyTo = type === 'fbp.action.reply' ? messageIdOf(cfg, ctx, type) : replyId;
      return outcome(await s.sendText({ ...target, text: requireText(cfg.message ?? cfg.text, type), ...(replyTo ? { replyTo } : {}) }));
    }
    if (FILE_NODES.has(type) || type === 'fbp.action.sendVoice') {
      const file = { ...target, filePath: requireFile(cfg.filePath, type), ...(replyId ? { replyTo: replyId } : {}) };
      return outcome(type === 'fbp.action.sendVoice' ? await s.sendVoice(file) : await s.sendMedia({ ...file, caption: String(cfg.caption || '') }));
    }
    if (type === 'fbp.action.react') {
      await s.react({ ...target, msgId: messageIdOf(cfg, ctx, type), emoji: String(cfg.emoji ?? '❤️') });
      return { success: true };
    }
    if (type === 'fbp.action.markAsRead') {
      await s.markRead(target);
      return { success: true };
    }
    throw new Error(`Unknown Facebook Page workflow node: ${type}`);
  },
};
