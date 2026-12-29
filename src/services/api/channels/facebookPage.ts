/**
 * Public API actions of Facebook Pages (ChannelActionModule, listed in ./modules.ts), through the same 'fbp:*' IPC handlers as
 * the UI. What a Page cannot do is not listed: the API answers 422 CHANNEL_UNSUPPORTED (unsend, edit, typing, sticker by id,
 * link cards: a link goes out as plain text, forward). A text with files goes out as a message of its own after them.
 */
import { forwardFileIndexes } from '../../workflow/forwardSource';
import type { ChannelActionModule } from './registry';

/** The quoted stored message; the service reads sender and text from its own row. */
const replyTo = (quoteRow: any) => (quoteRow?.msg_id ? String(quoteRow.msg_id) : undefined);

export const facebookPageActions: ChannelActionModule = {
  channel: 'facebook_page',

  fetchMedia: async (ctx, acc, row, index) => {
    if (!forwardFileIndexes(row).includes(index)) return '';
    const file = await ctx.call('fbp:downloadMedia', { accountId: acc.id, threadId: String(row.thread_id), msgId: String(row.msg_id), index },
      { timeoutMs: 300_000, codeMap: { NOT_FOUND: [404, 'NOT_FOUND'] } });
    return String(file?.localPath || '');
  },

  actions: {
    sendText: (ctx, acc, input) => ctx.call('fbp:sendText', {
      accountId: acc.id, threadId: input.threadId, text: input.text, replyTo: replyTo(input.quoteRow),
    }, { timeoutMs: 120_000 }),

    sendFile: (ctx, acc, input) => ctx.call('fbp:sendMedia', {
      accountId: acc.id, threadId: input.threadId, filePath: input.filePath,
      caption: input.caption || undefined, replyTo: replyTo(input.quoteRow),
    }, { timeoutMs: 300_000 }),

    // Photos go out as one message
    sendImages: (ctx, acc, input) => ctx.call('fbp:sendAlbum', {
      accountId: acc.id, threadId: input.threadId, filePaths: input.filePaths,
      caption: input.caption || undefined, replyTo: replyTo(input.quoteRow),
    }, { timeoutMs: 300_000 }),

    react: async (ctx, acc, row, emoji) => {
      await ctx.call('fbp:react', { accountId: acc.id, threadId: String(row.thread_id), msgId: String(row.msg_id), emoji: emoji || '' });
    },

    // The module replaces the whole flow: local mark first, then the read mark to Facebook (secondary)
    markRead: async (ctx, acc, threadId) => {
      await ctx.call('db:markAsRead', { zaloId: acc.id, contactId: threadId });
      if (!acc.online) return;
      try {
        await ctx.call('fbp:markRead', { accountId: acc.id, threadId });
      } catch {
        // Reporting "read" to Facebook is secondary: the DB is already marked
      }
    },
  },
};
