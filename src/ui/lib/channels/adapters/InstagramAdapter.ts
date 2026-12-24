/**
 * InstagramAdapter: ChannelAdapter of Instagram DM (Go bridge on instameow, 'ig:*' IPC through lib/instagram/igIpc).
 * Operations Instagram has no equivalent for (forward, polls) answer tr('Kênh này chưa hỗ trợ').
 */
import { BaseChannelAdapter } from './BaseChannelAdapter';
import type {
  ActionResult, BlockParams, ConnectParams, DisconnectParams, EditParams, ForwardParams, GetMessagesParams, GetThreadsParams,
  GroupNameParams, HealthParams, HealthResult, MarkReadParams, MessagesResult, PollParams, ReactionParams, SendAttachmentParams,
  SendAttachmentsParams, SendMessageParams, SendVideoParams, ThreadsResult, TypingParams, UnsendParams,
} from './ChannelAdapter';
import { Channel } from '../../../../configs/channels/channelConfig';
import { tr } from '../../../../shared/i18n';
import { igIpc, type IgReplyArg, type IgResult } from '../../instagram/igIpc';

/** Reply target of a quote payload (JSON string from buildQuotePayload, or the object). The service reads the rest from the DB. */
function replyOf(quote: unknown, replyToMsgId?: string): IgReplyArg | undefined {
  let q: any = quote;
  if (typeof q === 'string' && q) {
    try { q = JSON.parse(q); } catch { q = null; }
  }
  const msgId = String(q?.msgId ?? q?.msg_id ?? replyToMsgId ?? '');
  if (!msgId) return undefined;
  const senderId = String(q?.uidFrom ?? q?.sender_id ?? q?.senderId ?? '');
  return { msgId, ...(senderId ? { senderId } : {}) };
}

/** Error text of a failed answer (without strict null checks the union does not narrow by `success`). */
function errorOf(res: IgResult<any>): string {
  return (res as { error?: string }).error || tr('Kênh này chưa sẵn sàng');
}

function outcome(res: IgResult<any> | undefined): ActionResult {
  if (!res) return { success: false, error: tr('Kênh này chưa sẵn sàng') };
  if (!res.success) return { success: false, error: errorOf(res) };
  const id = (res as any).messageId ?? (res as any).msgId;
  return { success: true, ...(id ? { msgId: String(id), messageId: String(id) } : {}) };
}

async function guard(fn: () => Promise<ActionResult>): Promise<ActionResult> {
  try { return await fn(); } catch (err: any) { return { success: false, error: err?.message || String(err) }; }
}

export class InstagramAdapter extends BaseChannelAdapter {
  readonly channel: Channel = 'instagram';

  protected notSupported(_action: string): ActionResult {
    return { success: false, error: tr('Kênh này chưa hỗ trợ') };
  }

  // ─── Sending ───────────────────────────────────────────────────────────

  async sendMessage(params: SendMessageParams): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.sendText({
      accountId: params.accountId, threadId: params.threadId, text: params.body,
      mentions: params.mentions, replyTo: replyOf(params.quote),
    })));
  }

  /** A caption goes out as a separate text message after the media (the service keeps that order). */
  async sendAttachment(params: SendAttachmentParams): Promise<ActionResult> {
    return guard(async () => {
      if (params.fileType === 'voice') {
        return outcome(await igIpc.sendVoice({
          accountId: params.accountId, threadId: params.threadId, filePath: params.filePath,
          replyTo: replyOf(params.quote, params.replyToMsgId),
          ...(params.libraryUuid ? { _libraryUuid: params.libraryUuid } : {}),
        }));
      }
      return outcome(await igIpc.sendMedia({
        accountId: params.accountId, threadId: params.threadId, filePath: params.filePath,
        kind: params.fileType, caption: params.body || undefined,
        replyTo: replyOf(params.quote, params.replyToMsgId),
        ...(params.libraryUuid ? { _libraryUuid: params.libraryUuid } : {}),
      }));
    });
  }

  /** No album message on Instagram: the service sends the files one after another, then the caption. */
  async sendAttachments(params: SendAttachmentsParams): Promise<ActionResult> {
    return guard(async () => {
      const res = await igIpc.sendAlbum({
        accountId: params.accountId, threadId: params.threadId, filePaths: params.filePaths,
        kind: params.fileType, caption: params.body || undefined, replyTo: replyOf(params.quote, params.replyToMsgId),
      });
      const base = outcome(res);
      return res?.success ? { ...base, ...({ messageIds: (res as any).messageIds } as object) } : base;
    });
  }

  async sendVideo(params: SendVideoParams): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.sendMedia({
      accountId: params.accountId, threadId: params.threadId, filePath: params.filePath, kind: 'video',
      caption: params.body || undefined, width: params.width, height: params.height,
      replyTo: replyOf(params.quote, params.replyToMsgId),
      ...(params.libraryUuid ? { _libraryUuid: params.libraryUuid } : {}),
    })));
  }

  async createPoll(_params: PollParams): Promise<ActionResult> {
    return this.notSupported('createPoll');
  }

  async forwardMessage(_params: ForwardParams): Promise<ActionResult> {
    return this.notSupported('forwardMessage');
  }

  // ─── Actions on a message ──────────────────────────────────────────────

  async unsendMessage(params: UnsendParams): Promise<ActionResult> {
    if (!params.threadId) return { success: false, error: tr('Thiếu cuộc trò chuyện') };
    const threadId = params.threadId;
    return guard(async () => outcome(await igIpc.unsendMessage({ accountId: params.accountId, threadId, msgId: params.messageId })));
  }

  async addReaction(params: ReactionParams): Promise<ActionResult> {
    if (!params.threadId) return { success: false, error: tr('Thiếu cuộc trò chuyện') };
    const threadId = params.threadId;
    return guard(async () => outcome(await igIpc.react({
      accountId: params.accountId, threadId, msgId: params.messageId, emoji: params.action === 'remove' ? '' : params.emoji,
    })));
  }

  /** Own text message, at most 5 edits within 15 minutes of sending (the service explains a refusal). */
  async editMessage(params: EditParams): Promise<ActionResult> {
    if (!params.threadId) return { success: false, error: tr('Thiếu cuộc trò chuyện') };
    const threadId = params.threadId;
    return guard(async () => outcome(await igIpc.editMessage({ accountId: params.accountId, threadId, msgId: params.messageId, text: params.text })));
  }

  async pinMessage(params: { accountId: string; threadId: string; messageId: string; pin?: boolean; replaceOldest?: boolean }): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.pinMessage({
      accountId: params.accountId, threadId: params.threadId, msgId: params.messageId, pin: params.pin, replaceOldest: params.replaceOldest,
    })));
  }

  // ─── Threads, messages, read state ─────────────────────────────────────

  /** Conversations live in the shared DB (ingest keeps them current); nothing to fetch from the channel. */
  async getThreads(_params: GetThreadsParams): Promise<ThreadsResult> {
    return { success: true, threads: [] };
  }

  async getMessages(_params: GetMessagesParams): Promise<MessagesResult> {
    return { success: true, messages: [] };
  }

  /** "Tải thêm tin cũ": the page before the oldest stored message. */
  async loadMoreHistory(params: { accountId: string; threadId: string; limit?: number }): Promise<ActionResult & { inserted?: number; hasMore?: boolean }> {
    try {
      const res = await igIpc.loadMoreHistory(params);
      if (!res.success) return { success: false, error: errorOf(res) };
      return { success: true, inserted: res.inserted, hasMore: res.hasMore };
    } catch (err: any) {
      return { success: false, error: err?.message || String(err) };
    }
  }

  async markAsRead(params: MarkReadParams): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.markRead({ accountId: params.accountId, threadId: params.threadId })));
  }

  async sendTyping(params: TypingParams): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.sendTyping({ accountId: params.accountId, threadId: params.threadId, typing: params.isTyping })));
  }

  /** Message request -> inbox. */
  async acceptRequest(params: { accountId: string; threadId: string }): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.acceptRequest(params)));
  }

  // ─── Chat settings ─────────────────────────────────────────────────────

  async pinChat(params: { accountId: string; threadId: string; pin?: boolean }): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.pinChat(params)));
  }

  async muteChat(params: { accountId: string; threadId: string; mute?: boolean; durationSec?: number; until?: number }): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.muteChat(params)));
  }

  /** Deplao copy only by default; `deleteOnInstagram` also deletes the chat on Instagram. */
  async deleteChat(params: { accountId: string; threadId: string; deleteOnInstagram?: boolean; markSpam?: boolean }): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.deleteChat(params)));
  }

  // ─── Account ───────────────────────────────────────────────────────────

  async connectAccount(params: ConnectParams): Promise<ActionResult> {
    return guard(async () => {
      const res = await igIpc.connect({ accountId: params.accountId });
      return { success: !!res?.success, error: res?.success ? undefined : res?.error };
    });
  }

  async disconnectAccount(params: DisconnectParams): Promise<ActionResult> {
    return guard(async () => {
      const res = await igIpc.disconnect({ accountId: params.accountId });
      return { success: !!res?.success, error: res?.success ? undefined : res?.error };
    });
  }

  async checkHealth(params: HealthParams): Promise<HealthResult> {
    try {
      const res = await igIpc.getStatus({ accountId: params.accountId });
      if (!res?.success) return { success: false, alive: false, error: res?.error };
      return { success: true, alive: !!res.status?.online, ...(res.status?.message ? { error: res.status.message } : {}) };
    } catch (err: any) {
      return { success: false, alive: false, error: err?.message || String(err) };
    }
  }

  // ─── People ────────────────────────────────────────────────────────────

  async blockUser(params: BlockParams): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.blockUser({ accountId: params.accountId, userId: params.userId })));
  }

  async unblockUser(params: BlockParams): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.unblockUser({ accountId: params.accountId, userId: params.userId })));
  }

  async searchUsers(params: { accountId: string; query: string }): Promise<ActionResult & { users?: any[] }> {
    try {
      const res = await igIpc.searchUsers(params);
      if (!res.success) return { success: false, error: errorOf(res) };
      return { success: true, users: res.users };
    } catch (err: any) {
      return { success: false, error: err?.message || String(err) };
    }
  }

  /** Opens (or prepares) a DM with a person; a new DM is created by the first message. */
  async startChat(params: { accountId: string; userId?: string; username?: string }): Promise<ActionResult & { threadId?: string }> {
    try {
      const res = await igIpc.startChat(params);
      if (!res.success) return { success: false, error: errorOf(res) };
      return { success: true, threadId: res.threadId };
    } catch (err: any) {
      return { success: false, error: err?.message || String(err) };
    }
  }

  // ─── Groups (same method names as the Telegram / Messenger adapters: GroupInfoPanel calls them) ──────

  async createGroup(params: { accountId: string; userIds: string[]; name?: string }): Promise<ActionResult & { threadId?: string }> {
    try {
      const res = await igIpc.createGroup(params);
      if (!res.success) return { success: false, error: errorOf(res) };
      return { success: true, threadId: res.threadId };
    } catch (err: any) {
      return { success: false, error: err?.message || String(err) };
    }
  }

  async changeGroupName(params: GroupNameParams): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.updateGroupTitle({ accountId: params.accountId, threadId: params.threadId, name: params.name })));
  }

  /** JPEG or PNG only. */
  async setGroupAvatar(params: { accountId: string; threadId: string; photoPath?: string; filePath?: string }): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.updateGroupAvatar({
      accountId: params.accountId, threadId: params.threadId, filePath: params.filePath ?? params.photoPath,
    })));
  }

  async addMember(params: { accountId: string; threadId: string; userId: string }): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.addMembers({ accountId: params.accountId, threadId: params.threadId, userIds: [params.userId] })));
  }

  async removeMember(params: { accountId: string; threadId: string; userId: string }): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.removeMember({ accountId: params.accountId, threadId: params.threadId, userId: params.userId })));
  }

  async promoteMember(params: { accountId: string; threadId: string; userId: string; isAdmin: boolean }): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.updateAdmins({
      accountId: params.accountId, threadId: params.threadId, userIds: [params.userId], admin: params.isAdmin,
    })));
  }

  async leaveGroup(params: { accountId: string; threadId: string }): Promise<ActionResult> {
    return guard(async () => outcome(await igIpc.leaveGroup(params)));
  }
}
