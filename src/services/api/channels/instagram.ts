/**
 * Public API actions of Instagram (ChannelActionModule, listed in ./modules.ts). Flows go through the same 'ig:*' IPC
 * handlers the UI adapter uses (ctx.call), never the service directly. Actions Instagram has no equivalent for are not listed:
 * the API answers them with 422 CHANNEL_UNSUPPORTED (sticker by id, link cards: a link goes out as plain text, forward).
 * A media caption goes out as a separate text message after the media (Instagram has no caption).
 */
import { forwardFileIndexes } from '../../workflow/forwardSource';
import type { ChannelActionModule } from './registry';
import type { Mention } from './ChannelActions';
import { fetchOnDemand } from './mediaOnDemand';

const richMentions = (mentions?: Mention[]) =>
  mentions?.length ? mentions.map((m) => ({ uid: String(m.user_id), pos: Number(m.offset) || 0, len: Number(m.length) || 0 })) : undefined;

/** The quoted stored message; the service reads sender, text and type from its own row. */
const replyTo = (quoteRow: any) =>
  quoteRow?.msg_id ? { msgId: String(quoteRow.msg_id), ...(quoteRow.sender_id ? { senderId: String(quoteRow.sender_id) } : {}) } : undefined;

const rowRef = (acc: { id: string }, row: any) => ({ accountId: acc.id, threadId: String(row.thread_id), msgId: String(row.msg_id) });

export const instagramActions: ChannelActionModule = {
  channel: 'instagram',

  // Asked without a number = the first file, also when a shared post comes before it
  fetchMedia: async (ctx, acc, row, index) => {
    const files = row.is_recalled === 1 ? [] : forwardFileIndexes(row);
    const at = files.includes(index) ? index : index === 0 ? files[0] : undefined;
    return at === undefined ? '' : fetchOnDemand(ctx, acc, 'ig:downloadMedia', row, at);
  },

  actions: {
    sendText: (ctx, acc, input) => ctx.call('ig:sendText', {
      accountId: acc.id, threadId: input.threadId, text: input.text,
      mentions: richMentions(input.mentions), replyTo: replyTo(input.quoteRow),
    }, { timeoutMs: 120_000 }),

    // A generic 'file' has no Instagram form: the service picks image / video / audio from the extension or refuses it
    sendFile: (ctx, acc, input) => ctx.call('ig:sendMedia', {
      accountId: acc.id, threadId: input.threadId, filePath: input.filePath, kind: input.kind === 'file' ? undefined : input.kind,
      caption: input.caption || undefined, replyTo: replyTo(input.quoteRow),
    }, { timeoutMs: 300_000 }),

    // No album message on Instagram: the service sends the images one after another (first one replying), then the caption
    sendImages: (ctx, acc, input) => ctx.call('ig:sendAlbum', {
      accountId: acc.id, threadId: input.threadId, filePaths: input.filePaths, kind: 'image',
      caption: input.caption || undefined, replyTo: replyTo(input.quoteRow),
    }, { timeoutMs: 300_000 }),

    // Own messages only; the service marks the stored message as recalled
    recall: async (ctx, acc, row) => {
      await ctx.call('ig:unsendMessage', rowRef(acc, row));
    },

    react: async (ctx, acc, row, emoji) => {
      await ctx.call('ig:react', { ...rowRef(acc, row), emoji: emoji || '' });
    },

    // The module replaces the whole flow: local mark first, then the read mark to Instagram (secondary)
    markRead: async (ctx, acc, threadId) => {
      await ctx.call('db:markAsRead', { zaloId: acc.id, contactId: threadId });
      if (!acc.online) return;
      try {
        await ctx.call('ig:markRead', { accountId: acc.id, threadId });
      } catch {
        // Reporting "read" to Instagram is secondary: the DB is already marked
      }
    },

    typing: async (ctx, acc, threadId) => {
      await ctx.call('ig:sendTyping', { accountId: acc.id, threadId, typing: true });
    },

    // Own text message, 5 edits within 15 minutes: the service answers a refusal with a clear message
    editMessage: (ctx, acc, row, text) => ctx.call('ig:editMessage', { ...rowRef(acc, row), text }),
  },
};
