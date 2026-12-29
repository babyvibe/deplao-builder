/**
 * Public API actions of WhatsApp (ChannelActionModule, listed in ./modules.ts). Flows go through the same 'wa:*' IPC
 * handlers the UI adapter uses (ctx.call), never the service directly. Actions WhatsApp has no equivalent for are not listed:
 * the API answers them with 422 CHANNEL_UNSUPPORTED (sticker by id, link cards: a link goes out as plain text).
 */
import { tr } from '../../../shared/i18n';
import { forwardFileKind } from '../../workflow/forwardSource';
import { ApiError } from '../types';
import type { ChannelActionModule } from './registry';
import type { Mention } from './ChannelActions';
import { fetchOnDemand } from './mediaOnDemand';

const richMentions = (mentions?: Mention[]) =>
  mentions?.length ? mentions.map((m) => ({ uid: String(m.user_id), pos: Number(m.offset) || 0, len: Number(m.length) || 0 })) : undefined;

/** The quoted stored message; the service reads sender, text and type from its own row. */
const replyTo = (quoteRow: any) =>
  quoteRow?.msg_id ? { msgId: String(quoteRow.msg_id), ...(quoteRow.sender_id ? { senderId: String(quoteRow.sender_id) } : {}) } : undefined;

const rowRef = (acc: { id: string }, row: any) => ({ accountId: acc.id, threadId: String(row.thread_id), msgId: String(row.msg_id) });

export const whatsappActions: ChannelActionModule = {
  channel: 'whatsapp',

  // One file per message. One WhatsApp said is gone is not asked for again: every question makes the phone search for it
  fetchMedia: async (ctx, acc, row, index) => {
    if (index > 0 || row.is_recalled === 1 || !forwardFileKind(row)) return '';
    if (row.media_expired === 1) throw new ApiError(404, 'NOT_FOUND', tr('Không tải được tệp. Có thể tệp đã hết hạn trên WhatsApp.'));
    return fetchOnDemand(ctx, acc, 'wa:downloadMedia', row);
  },

  actions: {
    sendText: (ctx, acc, input) => ctx.call('wa:sendText', {
      accountId: acc.id, threadId: input.threadId, text: input.text,
      mentions: richMentions(input.mentions), replyTo: replyTo(input.quoteRow),
    }),

    sendFile: (ctx, acc, input) => ctx.call('wa:sendMedia', {
      accountId: acc.id, threadId: input.threadId, filePath: input.filePath, kind: input.kind,
      caption: input.caption || undefined, replyTo: replyTo(input.quoteRow),
    }, { timeoutMs: 300_000 }),

    // WhatsApp has no album message: the service sends the images one after another (first one captioned and replying)
    sendImages: (ctx, acc, input) => ctx.call('wa:sendAlbum', {
      accountId: acc.id, threadId: input.threadId, filePaths: input.filePaths, kind: 'image',
      caption: input.caption || undefined, replyTo: replyTo(input.quoteRow),
    }, { timeoutMs: 300_000 }),

    // The service revokes for everyone and marks the stored message as recalled
    recall: async (ctx, acc, row) => {
      await ctx.call('wa:revokeMessage', { ...rowRef(acc, row), fromMe: !!row.is_sent, senderId: row.sender_id || undefined });
    },

    react: async (ctx, acc, row, emoji) => {
      await ctx.call('wa:react', { ...rowRef(acc, row), fromMe: !!row.is_sent, senderId: row.sender_id || undefined, emoji: emoji || '' });
    },

    // The module replaces the whole flow: local mark first, then the receipts to WhatsApp (secondary)
    markRead: async (ctx, acc, threadId) => {
      await ctx.call('db:markAsRead', { zaloId: acc.id, contactId: threadId });
      if (!acc.online) return;
      try {
        await ctx.call('wa:markRead', { accountId: acc.id, threadId });
      } catch {
        // Reporting "read" to WhatsApp is secondary: the DB is already marked
      }
    },

    typing: async (ctx, acc, threadId) => {
      await ctx.call('wa:sendTyping', { accountId: acc.id, threadId, state: 'composing' });
    },

    forward: async (ctx, acc, row, targets) => {
      const res = await ctx.call('wa:forwardMessage', {
        accountId: acc.id, threadId: String(row.thread_id), msgId: String(row.msg_id), targetThreadIds: targets.map((t) => t.thread_id),
      }, { timeoutMs: 300_000 });
      return Array.isArray(res?.results) ? res.results : [res];
    },

    editMessage: (ctx, acc, row, text) => ctx.call('wa:editMessage', { ...rowRef(acc, row), text }),
  },
};
