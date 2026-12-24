/**
 * WhatsApp workflow node family ('wa.*' nodes, channel 'whatsapp'). Registered once at startup by registerChannelWorkflowFamilies
 * (./index.ts). Actions call the send services (src/services/whatsapp/send); a failed send throws, so the engine marks the node as an error.
 */
import type { WorkflowNodeFamily } from '../WorkflowEngineService';
import { flattenChannelMessage, matchesChannelMessage, messageIdOf, requireFile, requireText, splitList, targetOf } from './common';

const send = () => require('../../whatsapp/send') as typeof import('../../whatsapp/send');
const identity = () => require('../../whatsapp/contacts/waIdentity') as typeof import('../../whatsapp/contacts/waIdentity');

/** File kind sent by each media node. */
const MEDIA_KIND: Record<string, string> = {
  'wa.action.sendImage': 'image', 'wa.action.sendVideo': 'video', 'wa.action.sendFile': 'document',
  'wa.action.sendAudio': 'audio', 'wa.action.sendVoice': 'voice', 'wa.action.sendSticker': 'sticker',
};

const outcome = (res: any) => ({ success: true, messageId: String(res?.messageId || res?.msgId || ''), timestamp: res?.timestamp });

export const whatsappWorkflowFamily: WorkflowNodeFamily = {
  prefix: 'wa.',
  channel: 'whatsapp',
  messageTrigger: 'wa.trigger.message',
  matchesTrigger: (_type, cfg, data) => matchesChannelMessage(cfg, data),
  flattenTrigger: (_type, data) => flattenChannelMessage(data, 'whatsapp'),
  // People who only write in groups have no contact row: their number is the id itself or sits in the LID map
  senderPhone: (accountId, senderId) => identity().phoneOfPerson(accountId, senderId),
  async execute(node, cfg, ctx) {
    const type = String(node.type);
    const tag = type;
    const s = send();
    const ephemeralSec = Number(cfg.ephemeralSec) > 0 ? Number(cfg.ephemeralSec) : undefined;
    if (type === 'wa.trigger.message') return { ...ctx.trigger };

    if (type === 'wa.action.sendMessage' || type === 'wa.action.reply') {
      const { accountId, threadId } = targetOf(cfg, ctx, tag);
      const replyId = type === 'wa.action.reply' ? messageIdOf(cfg, ctx, tag) : String(cfg.replyToMessageId || '').trim();
      return outcome(await s.sendText({
        accountId, threadId, text: requireText(cfg.message ?? cfg.text, tag), ...(replyId ? { replyTo: replyId } : {}),
        ...(cfg.mentionAll ? { mentionAll: true } : {}), ...(ephemeralSec ? { ephemeralSec } : {}),
      }));
    }
    if (MEDIA_KIND[type]) {
      const { accountId, threadId } = targetOf(cfg, ctx, tag);
      const replyId = String(cfg.replyToMessageId || '').trim();
      const kind = MEDIA_KIND[type];
      const payload = {
        accountId, threadId, filePath: requireFile(cfg.filePath, tag), kind, caption: String(cfg.caption || ''),
        ...(cfg.viewOnce ? { viewOnce: true } : {}), ...(replyId ? { replyTo: replyId } : {}), ...(ephemeralSec ? { ephemeralSec } : {}),
      };
      return outcome(await (kind === 'voice' ? s.sendVoice(payload) : kind === 'sticker' ? s.sendSticker(payload) : s.sendMedia(payload)));
    }
    if (type === 'wa.action.sendLocation') {
      const { accountId, threadId } = targetOf(cfg, ctx, tag);
      return outcome(await s.sendLocation({
        accountId, threadId, latitude: Number(cfg.latitude), longitude: Number(cfg.longitude),
        ...(cfg.name ? { name: String(cfg.name) } : {}), ...(cfg.address ? { address: String(cfg.address) } : {}),
        ...(ephemeralSec ? { ephemeralSec } : {}),
      }));
    }
    if (type === 'wa.action.sendPoll') {
      const { accountId, threadId } = targetOf(cfg, ctx, tag);
      return outcome(await s.sendPoll({
        accountId, threadId, question: requireText(cfg.question, tag, 'question'), options: splitList(cfg.options),
        selectableCount: cfg.multiple ? 0 : 1, ...(ephemeralSec ? { ephemeralSec } : {}),
      }));
    }
    if (type === 'wa.action.react') {
      const { accountId, threadId } = targetOf(cfg, ctx, tag);
      await s.react({ accountId, threadId, msgId: messageIdOf(cfg, ctx, tag), emoji: String(cfg.emoji ?? '👍') });
      return { success: true };
    }
    if (type === 'wa.action.markAsRead') {
      const { accountId, threadId } = targetOf(cfg, ctx, tag);
      const res: any = await s.markRead({ accountId, threadId });
      return { success: true, count: res?.count ?? 0 };
    }
    if (type === 'wa.action.forward') {
      const { accountId, threadId } = targetOf(cfg, ctx, tag);
      const targets = splitList(cfg.targetThreadIds ?? cfg.toThreadId);
      if (!targets.length) throw new Error(`[${tag}] targetThreadIds required`);
      const res: any = await s.forwardMessage({ accountId, threadId, msgId: messageIdOf(cfg, ctx, tag), targetThreadIds: targets });
      return { success: true, messageId: String(res?.messageId || ''), results: res?.results || [] };
    }
    if (type === 'wa.action.addMember' || type === 'wa.action.removeMember') {
      const { accountId, threadId } = targetOf(cfg, ctx, tag);
      const participants = splitList(cfg.userIds ?? cfg.members);
      if (!participants.length) throw new Error(`[${tag}] userIds required`);
      const fn = type === 'wa.action.addMember' ? s.addGroupMembers : s.removeGroupMembers;
      await fn({ accountId, threadId, participants });
      return { success: true, count: participants.length };
    }
    if (type === 'wa.action.setDisappearing') {
      const { accountId, threadId } = targetOf(cfg, ctx, tag);
      const res: any = await s.setDisappearing({ accountId, threadId, seconds: Number(cfg.seconds) || 0 });
      return { success: true, timerSec: res?.timerSec ?? 0 };
    }
    if (type === 'wa.action.sendTyping') {
      const { accountId, threadId } = targetOf(cfg, ctx, tag);
      await s.sendTyping({ accountId, threadId, state: cfg.state === 'recording' ? 'recording' : 'composing' });
      return { success: true };
    }
    throw new Error(`Unknown WhatsApp workflow node: ${type}`);
  },
};
