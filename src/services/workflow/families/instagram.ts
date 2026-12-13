/**
 * Instagram workflow node family ('ig.*' nodes, channel 'instagram'). Registered once at startup by registerChannelWorkflowFamilies
 * (./index.ts). Actions call the send services (src/services/instagram/send); a failed send throws, so the engine marks the node as an error.
 */
import type { WorkflowNodeFamily } from '../WorkflowEngineService';
import { flattenChannelMessage, matchesChannelMessage, messageIdOf, requireFile, requireText, targetOf } from './common';

const send = () => require('../../instagram/send') as typeof import('../../instagram/send');

const MEDIA_KIND: Record<string, string> = {
  'ig.action.sendImage': 'image', 'ig.action.sendVideo': 'video', 'ig.action.sendAudio': 'audio', 'ig.action.sendVoice': 'voice',
};

const outcome = (res: any) => ({ success: true, messageId: String(res?.messageId || res?.msgId || ''), timestamp: res?.timestamp });

export const instagramWorkflowFamily: WorkflowNodeFamily = {
  prefix: 'ig.',
  channel: 'instagram',
  messageTrigger: 'ig.trigger.message',
  matchesTrigger: (_type, cfg, data) => matchesChannelMessage(cfg, data),
  flattenTrigger: (_type, data) => flattenChannelMessage(data, 'instagram'),
  async execute(node, cfg, ctx) {
    const type = String(node.type);
    const tag = type;
    const s = send();
    if (type === 'ig.trigger.message') return { ...ctx.trigger };

    if (type === 'ig.action.sendMessage' || type === 'ig.action.reply') {
      const { accountId, threadId } = targetOf(cfg, ctx, tag);
      const replyId = type === 'ig.action.reply' ? messageIdOf(cfg, ctx, tag) : String(cfg.replyToMessageId || '').trim();
      return outcome(await s.sendText({ accountId, threadId, text: requireText(cfg.message ?? cfg.text, tag), ...(replyId ? { replyTo: replyId } : {}) }));
    }
    if (MEDIA_KIND[type]) {
      const { accountId, threadId } = targetOf(cfg, ctx, tag);
      const replyId = String(cfg.replyToMessageId || '').trim();
      const filePath = requireFile(cfg.filePath, tag);
      const common = { accountId, threadId, filePath, ...(replyId ? { replyTo: replyId } : {}) };
      const res = MEDIA_KIND[type] === 'voice'
        ? await s.sendVoice(common)
        : await s.sendMedia({ ...common, kind: MEDIA_KIND[type], caption: String(cfg.caption || '') });
      return outcome(res);
    }
    if (type === 'ig.action.react') {
      const { accountId, threadId } = targetOf(cfg, ctx, tag);
      await s.react({ accountId, threadId, msgId: messageIdOf(cfg, ctx, tag), emoji: String(cfg.emoji ?? '❤️') });
      return { success: true };
    }
    if (type === 'ig.action.markAsRead') {
      const { accountId, threadId } = targetOf(cfg, ctx, tag);
      await s.markRead({ accountId, threadId });
      return { success: true };
    }
    if (type === 'ig.action.acceptRequest') {
      const { accountId, threadId } = targetOf(cfg, ctx, tag);
      const res: any = await s.acceptRequest({ accountId, threadId });
      return { success: true, folder: res?.folder || 'inbox' };
    }
    if (type === 'ig.action.sendTyping') {
      const { accountId, threadId } = targetOf(cfg, ctx, tag);
      await s.sendTyping({ accountId, threadId, typing: true });
      return { success: true };
    }
    throw new Error(`Unknown Instagram workflow node: ${type}`);
  },
};
